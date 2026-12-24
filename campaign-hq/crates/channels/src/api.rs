//! The channel list, posts, ice breakers, the menu and the per-comment delivery log.

use chrono::Duration as CDuration;
use hq_core::prelude::*;

use crate::graph::{self, enc};
use crate::store::{self, clip, Channel};

/// `GET /api/channels`: `{ items: [{ id, kind, name, username, avatar_url, status, last_error }] }`
pub async fn list(State(state): State<AppState>, AuthUser(_user): AuthUser) -> Result<Json<Value>> {
    let items: Vec<Value> = state
        .db
        .call(|c| {
            let mut out = Vec::new();
            for ch in store::channels(c)? {
                let mut v = Channel::public(&ch);
                store::add_check(c, &ch.id, &mut v)?;
                out.push(v);
            }
            Ok(out)
        })
        .await?;
    Ok(Json(json!({ "items": items, "next": null })))
}

async fn load(state: &AppState, id: &str) -> Result<Channel> {
    let i = id.to_string();
    state.db.call(move |c| store::channel(c, &i)?.ok_or_else(|| not_found("account"))).await
}

#[derive(Deserialize)]
pub struct PostsQ {
    refresh: Option<String>,
}

/// `GET /api/channels/{id}/posts`: `{ items: [{ external_id, kind, caption, permalink, thumb_url, posted_at }] }`.
/// For a Meta account the list is read again from Meta at most every 10 minutes (or with `?refresh=1`).
pub async fn posts(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>, Query(q): Query<PostsQ>) -> Result<Json<Value>> {
    user.need(Perm::ViewInbox)?;
    let ch = load(&state, &id).await?;
    let mut warning: Option<String> = None;
    if !ch.is_simulator() && ch.status != "disconnected" {
        let fetched = ch.cfg_str("posts_fetched_at").and_then(|s| time::parse(&s));
        let stale = fetched.map(|t| time::now_utc() - t > CDuration::minutes(10)).unwrap_or(true);
        if stale || q.refresh.as_deref() == Some("1") {
            if let Err(e) = fetch_posts(&state, &ch).await {
                warning = Some(format!("Showing the posts we already knew about. {}", e.reason()));
            }
        }
    }
    let chid = ch.id.clone();
    let items = state
        .db
        .call(move |c| {
            db::rows(
                c,
                "SELECT external_id, kind, caption, permalink, thumb_url, posted_at FROM msg_posts WHERE channel_id = ?1
                 ORDER BY COALESCE(posted_at, '') DESC LIMIT 60",
                [chid],
            )
        })
        .await?;
    Ok(Json(json!({ "items": items, "next": null, "warning": warning })))
}

async fn fetch_posts(state: &AppState, ch: &Channel) -> Result<()> {
    let token = state.secrets.get(&format!("channel.{}.token", ch.id)).await?.ok_or_else(|| invalid("The account is not signed in."))?;
    let base = graph::base_for(ch);
    let (url, ig) = if ch.kind == "instagram" {
        (format!("{base}/{}/media?fields=id,caption,media_type,media_product_type,permalink,thumbnail_url,media_url,timestamp&limit=30", enc(ch.external_id.as_deref().unwrap_or("me"))), true)
    } else {
        (format!("{base}/{}/posts?fields=id,message,permalink_url,full_picture,created_time&limit=30", enc(&graph::send_node(ch))), false)
    };
    let v = graph::get(&state.http, &url, &token).await.map_err(|e| upstream(e.plain()))?;
    let list = v["data"].as_array().cloned().unwrap_or_default();
    let (chid, mut cfg) = (ch.id.clone(), ch.config.clone());
    state
        .db
        .call(move |c| {
            for p in list {
                let Some(ext) = p["id"].as_str() else { continue };
                let (kind, caption, permalink, thumb, at) = if ig {
                    let kind = match (p["media_product_type"].as_str(), p["media_type"].as_str()) {
                        (Some("REELS"), _) => "reel",
                        (Some("STORY"), _) => "story",
                        _ => "post",
                    };
                    let thumb = p["thumbnail_url"].as_str().or_else(|| if p["media_type"] == "VIDEO" { None } else { p["media_url"].as_str() });
                    (kind, p["caption"].as_str(), p["permalink"].as_str(), thumb, p["timestamp"].as_str())
                } else {
                    ("post", p["message"].as_str(), p["permalink_url"].as_str(), p["full_picture"].as_str(), p["created_time"].as_str())
                };
                let at = at.and_then(|s| chrono::DateTime::parse_from_str(s, "%Y-%m-%dT%H:%M:%S%z").ok()).map(|d| time::fmt(d.with_timezone(&chrono::Utc)));
                c.execute(
                    "INSERT INTO msg_posts (id, channel_id, external_id, kind, caption, permalink, thumb_url, posted_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
                     ON CONFLICT (channel_id, external_id) DO UPDATE SET kind = excluded.kind, caption = excluded.caption,
                       permalink = excluded.permalink, thumb_url = excluded.thumb_url, posted_at = COALESCE(excluded.posted_at, posted_at)",
                    params![ids::new_id("pst"), chid, ext, kind, caption, permalink, thumb, at],
                )?;
            }
            cfg["posts_fetched_at"] = json!(time::now());
            store::set_config(c, &chid, &cfg)
        })
        .await
}

#[derive(Deserialize)]
pub struct IceIn {
    items: Vec<IceItem>,
}
#[derive(Deserialize, Serialize, Clone)]
pub struct IceItem {
    question: String,
    #[serde(default)]
    payload: Option<String>,
}

/// Writes a messenger profile field for a Meta account (Instagram ones carry `platform=instagram`).
async fn write_profile(state: &AppState, ch: &Channel, field: &str, value: Value) -> Result<()> {
    if ch.is_simulator() {
        return Ok(());
    }
    let token = state
        .secrets
        .get(&format!("channel.{}.token", ch.id))
        .await?
        .ok_or_else(|| invalid("This account is not signed in. Reconnect it under Settings, Connections."))?;
    let base = graph::base_for(ch);
    let node = if ch.api() == "instagram" { "me".to_string() } else { graph::send_node(ch) };
    let platform = if ch.kind == "instagram" { "?platform=instagram" } else { "" };
    let url = format!("{base}/{}/messenger_profile{platform}", enc(&node));
    let empty = value.as_array().map(|a| a.is_empty()).unwrap_or(false);
    let r = if empty {
        graph::delete_call(&state.http, &url, &token, &json!({ "fields": [field] })).await
    } else {
        let mut body = json!({ field: value });
        if ch.kind == "instagram" {
            body["platform"] = json!("instagram");
        }
        graph::post(&state.http, &url, &token, &body).await
    };
    r.map(|_| ()).map_err(|e| upstream(e.plain()))
}

/// `POST /api/channels/{id}/ice-breakers` with `{ items: [{ question, payload }] }`: up to 4 questions people can tap
/// before they have written anything.
pub async fn ice_breakers(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>, Json(b): Json<IceIn>) -> Result<Json<Value>> {
    user.need(Perm::EditAutomations)?;
    let ch = load(&state, &id).await?;
    if b.items.len() > 4 {
        return Err(invalid("Meta allows up to 4 starter questions."));
    }
    let mut items = Vec::new();
    for (i, it) in b.items.iter().enumerate() {
        let q = it.question.trim();
        if q.is_empty() {
            return Err(invalid("Each starter question needs some words."));
        }
        if q.chars().count() > 80 {
            return Err(invalid("Please keep each starter question under 80 characters."));
        }
        let payload = it.payload.clone().filter(|p| !p.trim().is_empty()).unwrap_or_else(|| format!("ice_breaker:{}", i + 1));
        items.push(json!({ "question": q, "payload": clip(&payload, 1000) }));
    }
    let meta = if items.is_empty() { json!([]) } else { json!([{ "call_to_actions": items, "locale": "default" }]) };
    write_profile(&state, &ch, "ice_breakers", meta).await?;
    let mut cfg = ch.config.clone();
    cfg["ice_breakers"] = json!(items);
    let i = ch.id.clone();
    state.db.call(move |c| store::set_config(c, &i, &cfg)).await?;
    audit::log(&state, Some(&user), "channels.ice_breakers.saved", &format!("{} updated the starter questions on {}", user.first_name(), ch.name), Some(("channel", &ch.id)), json!({})).await?;
    state.bus.publish("settings.changed", json!({ "key": "channels.ice_breakers" }));
    Ok(Json(json!({ "items": items })))
}

#[derive(Deserialize)]
pub struct MenuIn {
    items: Vec<MenuItem>,
}
#[derive(Deserialize)]
pub struct MenuItem {
    title: String,
    #[serde(default)]
    url: Option<String>,
    #[serde(default)]
    payload: Option<String>,
}

/// `POST /api/channels/{id}/menu` with `{ items: [{ title, url } | { title, payload }] }`: the menu people see in the
/// conversation.
pub async fn menu(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>, Json(b): Json<MenuIn>) -> Result<Json<Value>> {
    user.need(Perm::EditAutomations)?;
    let ch = load(&state, &id).await?;
    if b.items.len() > 20 {
        return Err(invalid("A menu can have up to 20 items."));
    }
    let mut items = Vec::new();
    let mut ctas = Vec::new();
    for (i, it) in b.items.iter().enumerate() {
        let t = it.title.trim();
        if t.is_empty() {
            return Err(invalid("Each menu item needs a title."));
        }
        if t.chars().count() > 30 {
            return Err(invalid("Please keep menu titles under 30 characters."));
        }
        match it.url.as_deref().map(str::trim).filter(|u| !u.is_empty()) {
            Some(u) => {
                if !u.starts_with("https://") && !u.starts_with("http://") {
                    return Err(invalid("A menu link must start with https://"));
                }
                ctas.push(json!({ "type": "web_url", "title": t, "url": u }));
                items.push(json!({ "title": t, "url": u }));
            }
            None => {
                let p = it.payload.clone().filter(|p| !p.trim().is_empty()).unwrap_or_else(|| format!("menu:{}", i + 1));
                ctas.push(json!({ "type": "postback", "title": t, "payload": clip(&p, 1000) }));
                items.push(json!({ "title": t, "payload": p }));
            }
        }
    }
    let meta = if ctas.is_empty() { json!([]) } else { json!([{ "locale": "default", "composer_input_disabled": false, "call_to_actions": ctas }]) };
    write_profile(&state, &ch, "persistent_menu", meta).await?;
    let mut cfg = ch.config.clone();
    cfg["menu"] = json!(items);
    let i = ch.id.clone();
    state.db.call(move |c| store::set_config(c, &i, &cfg)).await?;
    audit::log(&state, Some(&user), "channels.menu.saved", &format!("{} updated the conversation menu on {}", user.first_name(), ch.name), Some(("channel", &ch.id)), json!({})).await?;
    state.bus.publish("settings.changed", json!({ "key": "channels.menu" }));
    Ok(Json(json!({ "items": items })))
}

#[derive(Deserialize)]
pub struct CommentsQ {
    post: Option<String>,
    outcome: Option<String>,
    limit: Option<i64>,
}

/// `GET /api/channels/{id}/comments?post=&outcome=&limit=`: every comment and exactly what happened to it (the
/// private message sent, blocked or failed and why, the public reply, or no automation matched).
pub async fn comments(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>, Query(q): Query<CommentsQ>) -> Result<Json<Value>> {
    user.need(Perm::ViewInbox)?;
    let ch = load(&state, &id).await?;
    let limit = q.limit.unwrap_or(100).clamp(1, 500);
    let (chid, post) = (ch.id.clone(), q.post.clone().filter(|p| !p.is_empty()));
    let rows = state
        .db
        .call(move |c| {
            let comments = db::rows(
                c,
                "SELECT external_id AS comment_id, post_external_id, contact_id, username, text, at, private_reply_at, public_reply
                 FROM msg_comments WHERE channel_id = ?1 AND (?2 IS NULL OR post_external_id = ?2) ORDER BY at DESC LIMIT ?3",
                params![chid, post, limit],
            )?;
            let mut out = Vec::new();
            for mut cm in comments {
                let cid = cm["comment_id"].as_str().unwrap_or_default().to_string();
                let steps = db::rows(c, "SELECT kind, status, summary, at FROM channels_log WHERE comment_id = ?1 ORDER BY at, id", [cid.as_str()])?;
                // A sent private reply is final; otherwise the latest attempt says what happened.
                let pr = steps
                    .iter()
                    .find(|s| s["kind"] == "private_reply" && s["status"] == "sent")
                    .or_else(|| steps.iter().rev().find(|s| s["kind"] == "private_reply"));
                let (outcome, reason) = match pr {
                    Some(s) if s["status"] == "sent" => ("dm_sent", None),
                    Some(s) if s["status"] == "blocked" => ("dm_blocked", s["summary"].as_str().map(|x| x.to_string())),
                    Some(s) if s["status"] == "queued" => ("dm_waiting", s["summary"].as_str().map(|x| x.to_string())),
                    Some(s) => ("dm_failed", s["summary"].as_str().map(|x| x.to_string())),
                    None if steps.iter().any(|s| s["kind"] == "unhandled") => ("no_match", steps.iter().find(|s| s["kind"] == "unhandled").and_then(|s| s["summary"].as_str().map(|x| x.to_string()))),
                    None if steps.iter().any(|s| s["kind"] == "handled") => ("handled", Some("An automation picked it up but did not send a private message.".to_string())),
                    None => ("waiting", None),
                };
                cm["outcome"] = json!(outcome);
                cm["reason"] = json!(reason);
                cm["steps"] = json!(steps);
                out.push(cm);
            }
            Ok(out)
        })
        .await?;
    let items: Vec<Value> = match q.outcome.as_deref() {
        Some(o) if !o.is_empty() => rows.into_iter().filter(|r| r["outcome"] == o).collect(),
        _ => rows,
    };
    let sent = items.iter().filter(|r| r["outcome"] == "dm_sent").count();
    let missed = items.iter().filter(|r| matches!(r["outcome"].as_str(), Some("dm_blocked") | Some("dm_failed"))).count();
    Ok(Json(json!({ "items": items, "next": null, "sent": sent, "missed": missed })))
}
