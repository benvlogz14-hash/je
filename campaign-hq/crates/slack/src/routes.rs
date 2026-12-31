//! `/api/slack`. Two sets of doors: the rooms everyone on the team uses, and the setup an owner or admin uses. Every
//! door that touches a channel asks `store::open_channel` (or `may_see`); a channel someone may not see looks exactly
//! like one that does not exist.

use std::collections::HashMap;
use std::sync::OnceLock;

use axum::body::Body;
use axum::http::{header, StatusCode};
use axum::response::Response;
use hq_connections::slack as alerts;
use hq_core::auth::{self, User};
use hq_core::connectors::mask;
use hq_core::http;
use hq_core::prelude::*;

use crate::store::{self, Channel, Shaper, MSG_COLS};
use crate::{api, conn, posts, runtime, sync, text};

const MAX_BODY: usize = 4000;
const MAX_FILE: usize = 15 * 1024 * 1024;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/rooms", get(rooms))
        .route("/unread", get(unread))
        .route("/rooms/{id}/messages", get(messages).post(send))
        .route("/rooms/{id}/read", post(mark_read))
        .route("/messages/{id}", patch(edit).delete(remove))
        .route("/messages/{id}/retry", post(retry))
        .route("/messages/{id}/reactions", post(react))
        .route("/files/{id}/{n}", get(file))
        .route("/setup", get(setup))
        .route("/connect", post(connect))
        .route("/test", post(test))
        .route("/disconnect", post(disconnect))
        .route("/channels", get(available))
        .route("/channels/{id}", put(pick).delete(unpick))
        .route("/posts", put(save_posts))
}

/// The bot's Slack user id (to leave its own reactions out of the count).
async fn our_user(state: &AppState) -> Result<String> {
    Ok(conn::workspace(state).await?.bot_user_id)
}

/// The channels that exist right now: the sample ones while the sample campaign is on, the real ones while Slack is
/// connected, else none.
async fn live_channels(state: &AppState) -> Result<(bool, Vec<Channel>)> {
    let sample = crate::practice(state).await?;
    if !sample && conn::keys(state).await?.is_none() {
        return Ok((false, Vec::new()));
    }
    let list = state.db.call(move |c| store::channels(c, sample)).await?;
    Ok((sample, list))
}

/// One channel for one person, or "we could not find that".
async fn open(state: &AppState, user: &User, id: &str) -> Result<Channel> {
    user.need(Perm::UseTeam)?;
    let (_, list) = live_channels(state).await?;
    list.into_iter().find(|c| c.id == id && store::may_see(user, c)).ok_or_else(|| not_found("conversation"))
}

fn counts(c: &Connection, user: &User, list: &[Channel]) -> Result<HashMap<String, i64>> {
    let my_slack: String = c
        .query_row("SELECT id FROM sl_users WHERE lower(email) = lower(?1) AND bot = 0", [&user.email], |r| r.get(0))
        .optional()?
        .unwrap_or_default();
    let mut out = HashMap::new();
    for ch in list {
        let n: i64 = c.query_row(
            "SELECT COUNT(*) FROM sl_messages WHERE channel = ?1 AND deleted_at IS NULL AND status = 'ok'
               AND sort > COALESCE((SELECT last_sort FROM sl_reads WHERE channel = ?1 AND user_id = ?2), ?3)
               AND COALESCE(user_id, '') <> ?2 AND COALESCE(slack_user, '-') <> ?4",
            params![ch.id, user.id, ch.picked_ts, my_slack],
            |r| r.get(0),
        )?;
        out.insert(format!("slack:{}", ch.id), n);
    }
    Ok(out)
}

async fn mine(state: &AppState, user: &User) -> Result<Vec<Channel>> {
    user.need(Perm::UseTeam)?;
    Ok(live_channels(state).await?.1.into_iter().filter(|c| store::may_see(user, c)).collect())
}

/// `GET /api/slack/unread`: `{ total, rooms: { "slack:<id>": n } }`.
async fn unread(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    let list = mine(&state, &user).await?;
    let rooms = state.db.call(move |c| counts(c, &user, &list)).await?;
    let total: i64 = rooms.values().sum();
    Ok(Json(json!({ "total": total, "rooms": rooms })))
}

/// `GET /api/slack/rooms`: `{ items, live, sample }`, shaped like the team chat's rooms.
async fn rooms(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    let list = mine(&state, &user).await?;
    let our = our_user(&state).await?;
    let sample = crate::practice(&state).await?;
    let me = user.clone();
    let items = state
        .db
        .call(move |c| {
            let n = counts(c, &me, &list)?;
            let shaper = Shaper::new(c, &me, &our)?;
            let mut out = Vec::new();
            for ch in &list {
                let last = db::row(
                    c,
                    &format!("SELECT {MSG_COLS} FROM sl_messages WHERE channel = ?1 AND deleted_at IS NULL AND status = 'ok' ORDER BY sort DESC LIMIT 1"),
                    [&ch.id],
                )?;
                let last = match last {
                    Some(r) => {
                        let shaped = shaper.shape(c, &r)?;
                        let words = shaped["body"].as_str().unwrap_or("");
                        let preview = if words.trim().is_empty() { "Sent a file".to_string() } else { words.replace('\n', " ").chars().take(90).collect() };
                        let by = if shaped["mine"] == true { "You".to_string() } else { shaped["user_name"].as_str().unwrap_or("").split_whitespace().next().unwrap_or("").to_string() };
                        json!({ "text": preview, "at": shaped["at"], "by": by })
                    }
                    None => Value::Null,
                };
                let room = format!("slack:{}", ch.id);
                out.push(json!({
                    "room": room, "kind": "slack", "title": format!("# {}", ch.name), "href": null, "user": null,
                    "unread": n.get(&room).copied().unwrap_or(0), "last": last, "private": ch.private,
                    "leads_only": ch.audience == "leads", "sample": ch.sample, "error": ch.error,
                }));
            }
            Ok(out)
        })
        .await?;
    Ok(Json(json!({ "items": items, "live": runtime::of(&state).is_live(), "sample": sample })))
}

#[derive(Deserialize)]
struct PageQ {
    before: Option<String>,
    limit: Option<i64>,
}

/// `GET /api/slack/rooms/{id}/messages?before=&limit=`: the newest page, oldest first; `next` asks for older ones.
async fn messages(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>, Query(q): Query<PageQ>) -> Result<Json<Value>> {
    let ch = open(&state, &user, &id).await?;
    let our = our_user(&state).await?;
    let limit = q.limit.unwrap_or(50).clamp(1, 100);
    let before = q.before.filter(|b| store::good_ts(b));
    let me = user.clone();
    let (items, next) = state
        .db
        .call(move |c| {
            let mut rows = db::rows(
                c,
                &format!("SELECT {MSG_COLS} FROM sl_messages WHERE channel = ?1 AND (?2 IS NULL OR sort < ?2) ORDER BY sort DESC LIMIT ?3"),
                params![ch.id, before, limit + 1],
            )?;
            let more = rows.len() as i64 > limit;
            rows.truncate(limit as usize);
            rows.reverse();
            let next = if more { rows.first().map(|r| r["sort"].clone()) } else { None };
            let shaper = Shaper::new(c, &me, &our)?;
            let items = rows.iter().map(|r| shaper.shape(c, r)).collect::<Result<Vec<_>>>()?;
            Ok((items, next))
        })
        .await?;
    let ch = open(&state, &user, &id).await?;
    Ok(Json(json!({
        "room": format!("slack:{id}"), "title": format!("# {}", ch.name), "href": null, "user": null,
        "items": items, "next": next, "sample": ch.sample, "error": ch.error, "leads_only": ch.audience == "leads",
    })))
}

async fn one(state: &AppState, user: &User, mid: &str) -> Result<Value> {
    let our = our_user(state).await?;
    let (me, mid) = (user.clone(), mid.to_string());
    state
        .db
        .call(move |c| {
            let r = db::row(c, &format!("SELECT {MSG_COLS} FROM sl_messages WHERE id = ?1"), [&mid])?.ok_or_else(|| not_found("message"))?;
            Shaper::new(c, &me, &our)?.shape(c, &r)
        })
        .await
}

/// The name Slack shows for something written here.
fn posting_name(user: &User) -> String {
    format!("{} (Campaign HQ)", user.name.trim()).chars().take(80).collect()
}

/// `<@U..>` for teammates named with @ whom we know in Slack; everything else stays words.
fn outgoing(c: &Connection, body: &str) -> Result<String> {
    let mut people = Vec::new();
    for u in auth::list_users(c)? {
        let slack: Option<String> = c
            .query_row("SELECT id FROM sl_users WHERE lower(email) = lower(?1) AND bot = 0", [&u.email], |r| r.get(0))
            .optional()?;
        if let Some(s) = slack {
            people.push((text::escape(&u.name), s.clone()));
            people.push((text::escape(u.first_name()), s));
        }
    }
    Ok(text::link_mentions(&text::escape(body), &people))
}

/// Hands a saved message to Slack. It ends as sent or as failed with the reason, never lost.
async fn deliver(state: &AppState, mid: &str, check_first: bool) -> Result<()> {
    let m = mid.to_string();
    let row = state
        .db
        .call(move |c| db::row(c, &format!("SELECT {MSG_COLS} FROM sl_messages WHERE id = ?1"), [&m]))
        .await?
        .ok_or_else(|| not_found("message"))?;
    let channel = row["channel"].as_str().unwrap_or("").to_string();
    let uid = row["user_id"].as_str().unwrap_or("").to_string();
    let Some(user) = state.db.call(move |c| auth::get_user(c, &uid)).await? else { return Err(not_found("message")) };
    let failed = |why: String| async move {
        let m = mid.to_string();
        state
            .db
            .call(move |c| Ok(c.execute("UPDATE sl_messages SET status = 'failed', error = ?2 WHERE id = ?1 AND ts IS NULL", params![m, why]).map(|_| ())?))
            .await
    };
    let Some(keys) = conn::keys(state).await? else { return failed("Slack is not connected. Ask an owner to connect it, then press Try again.".into()).await };
    // After an answer that never came, look before posting again: it may be there already.
    if check_first {
        let q = [("channel", channel.as_str()), ("limit", "50"), ("include_all_metadata", "true")];
        match api::get(state, &keys.bot, "conversations.history", &q).await {
            Ok(v) => {
                let found = v["messages"].as_array().and_then(|a| a.iter().filter_map(store::incoming).find(|x| x.hq_id.as_deref() == Some(mid)));
                if let Some(found) = found {
                    let ws = conn::workspace(state).await?;
                    let ch = channel.clone();
                    return state.db.tx(move |c| store::upsert(c, &ch, &found, &ws.bot_id).map(|_| ())).await;
                }
            }
            Err(f) => return failed(f.words()).await,
        }
    }
    let mut body = json!({
        "channel": channel,
        "text": row["text"],
        "username": posting_name(&user),
        "unfurl_links": false,
        "metadata": { "event_type": "campaign_hq_message", "event_payload": { "id": mid } },
    });
    if row["thread_ts"].is_string() {
        body["thread_ts"] = row["thread_ts"].clone();
    }
    match api::post(state, &keys.bot, "chat.postMessage", &body).await {
        Ok(v) => {
            let Some(ts) = v["ts"].as_str().filter(|t| store::good_ts(t)).map(str::to_string) else {
                return failed(api::Fail::Unknown.words()).await;
            };
            let (m, ch) = (mid.to_string(), channel.clone());
            state
                .db
                .tx(move |c| {
                    // Slack's echo may have got here first as its own line: keep one.
                    c.execute("DELETE FROM sl_messages WHERE channel = ?1 AND ts = ?2 AND id <> ?3", params![ch, ts, m])?;
                    c.execute(
                        "UPDATE sl_messages SET ts = ?2, sort = ?2, at = ?3, status = 'ok', error = NULL WHERE id = ?1",
                        params![m, ts, store::ts_time(&ts)],
                    )?;
                    Ok(())
                })
                .await
        }
        Err(f) => failed(f.words()).await,
    }
}

#[derive(Deserialize)]
struct SendBody {
    body: String,
    reply_to: Option<String>,
    /// The screen's own id for this message, so pressing send twice posts once.
    client_id: Option<String>,
}

/// `POST /api/slack/rooms/{id}/messages`.
async fn send(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>, Json(b): Json<SendBody>) -> Result<(StatusCode, Json<Value>)> {
    let ch = open(&state, &user, &id).await?;
    let body = b.body.trim().to_string();
    if body.is_empty() {
        return Err(invalid("Write a message first."));
    }
    if body.chars().count() > MAX_BODY {
        return Err(invalid("That message is very long. Please keep it under 4,000 characters."));
    }
    if !runtime::of(&state).may_send(&user.id, 30) {
        return Err(invalid("That is a lot of messages at once. Wait a minute and try again."));
    }
    let client_id = b.client_id.filter(|c| (8..=60).contains(&c.len()) && c.bytes().all(|x| x.is_ascii_alphanumeric() || x == b'-' || x == b'_'));
    let (uid, chan, reply_to, sample) = (user.id.clone(), ch.id.clone(), b.reply_to, ch.sample);
    let body_in = body.clone();
    let (mid, new) = state
        .db
        .tx(move |c| {
            if let Some(cid) = &client_id {
                let old: Option<String> = c
                    .query_row("SELECT id FROM sl_messages WHERE user_id = ?1 AND client_id = ?2 AND channel = ?3", params![uid, cid, chan], |r| r.get(0))
                    .optional()?;
                if let Some(old) = old {
                    return Ok((old, false));
                }
            }
            let thread: Option<String> = match &reply_to {
                Some(r) => c
                    .query_row("SELECT COALESCE(thread_ts, ts) FROM sl_messages WHERE id = ?1 AND channel = ?2", params![r, chan], |x| x.get(0))
                    .optional()?
                    .flatten(),
                None => None,
            };
            let mid = ids::new_id("slm");
            let sort = store::next_sort(c, &chan)?;
            let words = outgoing(c, &body_in)?;
            // In the sample campaign the message is kept here as practice and goes nowhere.
            let (ts, status) = if sample { (Some(sort.clone()), "ok") } else { (None, "sending") };
            c.execute(
                "INSERT INTO sl_messages (id, channel, ts, sort, thread_ts, user_id, text, client_id, status, at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
                params![mid, chan, ts, sort, thread, uid, words, client_id, status, time::now()],
            )?;
            Ok((mid, true))
        })
        .await?;
    if new {
        sync::ping(&state, &ch.id, &mid, true);
        if !ch.sample {
            deliver(&state, &mid, false).await?;
            sync::ping(&state, &ch.id, &mid, false);
        }
        mark(&state, &user, &ch.id).await?;
        let shaped = one(&state, &user, &mid).await?;
        if shaped["status"] == "ok" {
            tell_mentioned(&state, &user, &ch, &body).await?;
        }
        return Ok((StatusCode::CREATED, Json(shaped)));
    }
    Ok((StatusCode::OK, Json(one(&state, &user, &mid).await?)))
}

/// @Name in something written here rings that teammate's bell, when they can see the channel.
async fn tell_mentioned(state: &AppState, me: &User, ch: &Channel, body: &str) -> Result<()> {
    if !body.contains('@') {
        return Ok(());
    }
    let users = state.db.call(|c| auth::list_users(c)).await?;
    let people: Vec<(String, String)> = users.iter().map(|u| (u.id.clone(), u.name.clone())).collect();
    let mut bells = Vec::new();
    for id in hq_team::chat::find_mentions(body, &people) {
        if let Some(u) = users.iter().find(|u| u.id == id) {
            if u.id != me.id && store::may_see(u, ch) {
                bells.push((u.id.clone(), sync::bell(&u.id, ch, me.first_name(), body)));
            }
        }
    }
    sync::ring_all(state, bells).await
}

/// A message of this channel world that this person may see.
async fn held(state: &AppState, user: &User, mid: &str) -> Result<(Channel, Value)> {
    user.need(Perm::UseTeam)?;
    let m = mid.to_string();
    let row = state
        .db
        .call(move |c| db::row(c, &format!("SELECT {MSG_COLS} FROM sl_messages WHERE id = ?1"), [&m]))
        .await?
        .ok_or_else(|| not_found("message"))?;
    let ch = open(state, user, row["channel"].as_str().unwrap_or("")).await.map_err(|_| not_found("message"))?;
    Ok((ch, row))
}

/// `POST /api/slack/messages/{id}/retry`: Try again on a message that did not go.
async fn retry(State(state): State<AppState>, AuthUser(user): AuthUser, Path(mid): Path<String>) -> Result<Json<Value>> {
    let (ch, row) = held(&state, &user, &mid).await?;
    if row["user_id"].as_str() != Some(user.id.as_str()) {
        return Err(forbidden("Only the person who wrote it can send it again."));
    }
    let m = mid.clone();
    let stale = time::fmt(time::now_utc() - hq_core::chrono::Duration::minutes(1));
    // One retry at a time: only the press that turns it back to "sending" posts.
    let claimed = state
        .db
        .call(move |c| Ok(c.execute("UPDATE sl_messages SET status = 'sending', error = NULL, at = ?2 WHERE id = ?1 AND ts IS NULL AND (status = 'failed' OR (status = 'sending' AND at < ?3))", params![m, time::now(), stale])?))
        .await?;
    if claimed == 1 {
        sync::ping(&state, &ch.id, &mid, false);
        deliver(&state, &mid, true).await?;
        sync::ping(&state, &ch.id, &mid, false);
    }
    Ok(Json(one(&state, &user, &mid).await?))
}

#[derive(Deserialize)]
struct EditBody {
    body: String,
}

/// `PATCH /api/slack/messages/{id}`: the writer changes their words, here and in Slack.
async fn edit(State(state): State<AppState>, AuthUser(user): AuthUser, Path(mid): Path<String>, Json(b): Json<EditBody>) -> Result<Json<Value>> {
    let (ch, row) = held(&state, &user, &mid).await?;
    if row["user_id"].as_str() != Some(user.id.as_str()) {
        return Err(forbidden("You can only change your own messages."));
    }
    if !row["deleted_at"].is_null() || row["status"] != "ok" {
        return Err(invalid("That message cannot be changed."));
    }
    let body = b.body.trim().to_string();
    if body.is_empty() || body.chars().count() > MAX_BODY {
        return Err(invalid("Write a message of up to 4,000 characters."));
    }
    let words = state.db.call(move |c| outgoing(c, &body)).await?;
    if !ch.sample {
        let keys = conn::keys(&state).await?.ok_or_else(|| invalid("Slack is not connected."))?;
        let req = json!({ "channel": ch.id, "ts": row["ts"], "text": words });
        api::post(&state, &keys.bot, "chat.update", &req).await.map_err(|f| upstream(f.words()))?;
    }
    let m = mid.clone();
    state
        .db
        .call(move |c| Ok(c.execute("UPDATE sl_messages SET text = ?2, edited_at = ?3 WHERE id = ?1", params![m, words, time::now()]).map(|_| ())?))
        .await?;
    sync::ping(&state, &ch.id, &mid, false);
    Ok(Json(one(&state, &user, &mid).await?))
}

/// `DELETE /api/slack/messages/{id}`: your own (or, for an owner or admin, any written here). One that never reached
/// Slack is just thrown away.
async fn remove(State(state): State<AppState>, AuthUser(user): AuthUser, Path(mid): Path<String>) -> Result<Json<Value>> {
    let (ch, row) = held(&state, &user, &mid).await?;
    let writer = row["user_id"].as_str();
    if writer.is_none() || (writer != Some(user.id.as_str()) && !user.can(Perm::ManagePeople)) {
        return Err(forbidden("Only messages written in Campaign HQ can be deleted here, by the writer or an admin. Delete others in Slack."));
    }
    let m = mid.clone();
    if row["ts"].is_null() {
        state.db.call(move |c| Ok(c.execute("DELETE FROM sl_messages WHERE id = ?1 AND ts IS NULL", [m]).map(|_| ())?)).await?;
    } else {
        if !ch.sample {
            let keys = conn::keys(&state).await?.ok_or_else(|| invalid("Slack is not connected."))?;
            match api::post(&state, &keys.bot, "chat.delete", &json!({ "channel": ch.id, "ts": row["ts"] })).await {
                Ok(_) => {}
                // Already gone there.
                Err(api::Fail::Refused(c)) if c == "message_not_found" => {}
                Err(f) => return Err(upstream(f.words())),
            }
        }
        let (c_id, ts) = (ch.id.clone(), row["ts"].as_str().unwrap_or("").to_string());
        state.db.call(move |c| store::delete_ts(c, &c_id, &ts)).await?;
    }
    sync::ping(&state, &ch.id, &mid, false);
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
struct ReactBody {
    name: String,
    on: bool,
}

/// The reactions the screens offer.
const OFFERED: &[&str] = &["+1", "heart", "tada", "eyes", "white_check_mark", "joy"];

/// `POST /api/slack/messages/{id}/reactions` `{ name, on }`.
async fn react(State(state): State<AppState>, AuthUser(user): AuthUser, Path(mid): Path<String>, Json(b): Json<ReactBody>) -> Result<Json<Value>> {
    let (ch, row) = held(&state, &user, &mid).await?;
    let known = row["reactions"].as_object().is_some_and(|m| m.contains_key(&b.name));
    if !(OFFERED.contains(&b.name.as_str()) || known) || !row["deleted_at"].is_null() || row["ts"].is_null() {
        return Err(invalid("That reaction cannot be added."));
    }
    let (m, name, uid, on) = (mid.clone(), b.name.clone(), user.id.clone(), b.on);
    let before_after: (i64, i64) = state
        .db
        .tx(move |c| {
            let count = |c: &Connection| c.query_row("SELECT COUNT(*) FROM sl_reacts WHERE message_id = ?1 AND name = ?2", params![m, name], |r| r.get::<_, i64>(0));
            let before = count(c)?;
            if on {
                c.execute("INSERT OR IGNORE INTO sl_reacts (message_id, name, user_id) VALUES (?1, ?2, ?3)", params![m, name, uid])?;
            } else {
                c.execute("DELETE FROM sl_reacts WHERE message_id = ?1 AND name = ?2 AND user_id = ?3", params![m, name, uid])?;
            }
            Ok((before, count(c)?))
        })
        .await?;
    // Slack sees the app's one reaction while anyone here has it.
    let method = match before_after {
        (0, n) if n > 0 => Some("reactions.add"),
        (n, 0) if n > 0 => Some("reactions.remove"),
        _ => None,
    };
    if let (Some(method), false) = (method, ch.sample) {
        if let Some(keys) = conn::keys(&state).await? {
            let req = json!({ "channel": ch.id, "timestamp": row["ts"], "name": b.name });
            match api::post(&state, &keys.bot, method, &req).await {
                Ok(_) => {}
                Err(api::Fail::Refused(c)) if c == "already_reacted" || c == "no_reaction" => {}
                Err(f) => {
                    let (m, name, uid, on) = (mid.clone(), b.name.clone(), user.id.clone(), b.on);
                    state
                        .db
                        .call(move |c| {
                            if on {
                                c.execute("DELETE FROM sl_reacts WHERE message_id = ?1 AND name = ?2 AND user_id = ?3", params![m, name, uid])?;
                            } else {
                                c.execute("INSERT OR IGNORE INTO sl_reacts (message_id, name, user_id) VALUES (?1, ?2, ?3)", params![m, name, uid])?;
                            }
                            Ok(())
                        })
                        .await?;
                    return Err(upstream(f.words()));
                }
            }
        }
    }
    sync::ping(&state, &ch.id, &mid, false);
    Ok(Json(one(&state, &user, &mid).await?))
}

async fn mark(state: &AppState, user: &User, channel: &str) -> Result<()> {
    let (uid, ch) = (user.id.clone(), channel.to_string());
    state
        .db
        .tx(move |c| {
            let last: Option<String> = c.query_row("SELECT MAX(sort) FROM sl_messages WHERE channel = ?1 AND status = 'ok'", [&ch], |r| r.get(0))?;
            if let Some(last) = last {
                c.execute(
                    "INSERT INTO sl_reads (channel, user_id, last_sort) VALUES (?1, ?2, ?3)
                     ON CONFLICT(channel, user_id) DO UPDATE SET last_sort = MAX(last_sort, ?3)",
                    params![ch, uid, last],
                )?;
            }
            c.execute(
                "INSERT OR IGNORE INTO notification_reads (notification_id, user_id, read_at)
                 SELECT id, ?1, ?3 FROM notifications WHERE user_id = ?1 AND route = ?2",
                params![uid, format!("/team?room=slack:{ch}"), time::now()],
            )?;
            Ok(())
        })
        .await
}

/// `POST /api/slack/rooms/{id}/read`.
async fn mark_read(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    let ch = open(&state, &user, &id).await?;
    mark(&state, &user, &ch.id).await?;
    Ok(Json(json!({ "ok": true })))
}

/// Only files that live on Slack (or, in tests, on the stand-in) are ever fetched.
pub fn slack_file(address: &str) -> bool {
    if hq_connections::standin::active() && api::base() != "https://slack.com" && address.starts_with(&format!("{}/", api::base())) {
        return true;
    }
    let Ok(u) = url::Url::parse(address) else { return false };
    let host = u.host_str().unwrap_or("");
    u.scheme() == "https" && u.port().is_none() && u.username().is_empty() && u.password().is_none() && (host == "slack.com" || host.ends_with(".slack.com"))
}

fn file_client() -> reqwest::Client {
    static C: OnceLock<reqwest::Client> = OnceLock::new();
    C.get_or_init(|| reqwest::Client::builder().timeout(std::time::Duration::from_secs(30)).redirect(reqwest::redirect::Policy::none()).build().unwrap_or_default()).clone()
}

/// `GET /api/slack/files/{message}/{n}`: a picture or file from a message, fetched with the app's key. Only real
/// pictures show in the page; everything else (web pages and SVG included) downloads.
async fn file(State(state): State<AppState>, AuthUser(user): AuthUser, Path((mid, n)): Path<(String, usize)>) -> Result<Response> {
    let (ch, row) = held(&state, &user, &mid).await?;
    let f = row["files"].as_array().and_then(|a| a.get(n)).cloned().ok_or_else(|| not_found("file"))?;
    let address = f["url"].as_str().unwrap_or("");
    if ch.sample || crate::practice(&state).await? || !slack_file(address) {
        return Err(not_found("file"));
    }
    let keys = conn::keys(&state).await?.ok_or_else(|| not_found("file"))?;
    let gone = || upstream("Slack did not hand over that file.");
    let res = file_client().get(address).bearer_auth(&keys.bot).send().await.map_err(|_| gone())?;
    if res.status().as_u16() != 200 {
        return Err(gone());
    }
    let bytes = http::read_capped(res, MAX_FILE).await.map_err(|_| gone())?.ok_or_else(|| invalid("That file is too big to show here. Open it in Slack."))?;
    let (mime, inline) = match hq_core::files::sniff_image(&bytes) {
        Some(m) if m != "image/svg+xml" => (m, true),
        _ if bytes.starts_with(b"%PDF-") => ("application/pdf", false),
        _ => ("application/octet-stream", false),
    };
    let name: String = f["name"].as_str().unwrap_or("file").chars().filter(|c| c.is_ascii_alphanumeric() || " ._-".contains(*c)).take(80).collect();
    let name = if name.trim().is_empty() { "file".to_string() } else { name };
    Response::builder()
        .header(header::CONTENT_TYPE, mime)
        .header(header::CONTENT_DISPOSITION, format!("{}; filename=\"{name}\"", if inline { "inline" } else { "attachment" }))
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .header(header::CONTENT_SECURITY_POLICY, "default-src 'none'; sandbox")
        .header(header::CACHE_CONTROL, "private, max-age=300")
        .body(Body::from(bytes))
        .map_err(|_| gone())
}

// ------------------------------------------------------------------------------------------------- setup

/// `GET /api/slack/setup` (owners and admins): everything the Slack screen shows.
async fn setup(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    user.need(Perm::ManageConnections)?;
    let keys = conn::keys(&state).await?;
    let ws = conn::workspace(&state).await?;
    let sample = crate::practice(&state).await?;
    let (_, list) = live_channels(&state).await?;
    let webhook = hq_connections::keyed::vals(&state, hq_connections::keyed::def("slack").expect("slack")).await?;
    Ok(Json(json!({
        "connected": keys.is_some(),
        "team": keys.as_ref().map(|_| ws.team.clone()),
        "bot_mask": keys.as_ref().map(|k| mask(&k.bot)),
        "app_mask": keys.as_ref().map(|k| mask(&k.app)),
        "live": runtime::of(&state).is_live(),
        "problem": conn::problem(&state).await?,
        "sample": sample,
        "manifest_url": conn::manifest_url(),
        "channels": list,
        "alerts": alerts::alerts(&state).await?,
        "posts": posts::get(&state).await?,
        "post_channel": state.settings.get_or(posts::CHANNEL_KEY, String::new()).await?,
        "webhook": webhook.map(|v| mask(&v["webhook_url"])),
    })))
}

#[derive(Deserialize)]
struct ConnectBody {
    #[serde(default)]
    bot_token: String,
    #[serde(default)]
    app_token: String,
}

async fn connect(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<ConnectBody>) -> Result<Json<Value>> {
    user.need(Perm::ManageConnections)?;
    let ws = conn::connect(&state, &user, &b.bot_token, &b.app_token).await?;
    Ok(Json(json!({ "ok": true, "team": ws.team })))
}

/// Asks Slack whether both keys still work. Nothing is posted.
async fn test(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    user.need(Perm::ManageConnections)?;
    if conn::keys(&state).await?.is_none() {
        return Err(invalid("Connect Slack first."));
    }
    match conn::connect(&state, &user, "", "").await {
        Ok(ws) => Ok(Json(json!({ "ok": true, "message": format!("Both keys work (workspace {}). Nothing was posted.", ws.team) }))),
        Err(e) => {
            conn::set_problem(&state, Some(&e.reason())).await?;
            Ok(Json(json!({ "ok": false, "message": e.reason() })))
        }
    }
}

async fn disconnect(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    user.need(Perm::ManageConnections)?;
    conn::disconnect(&state, &user).await?;
    Ok(Json(json!({ "ok": true })))
}

/// Every channel the app can see in Slack (public ones, and private ones it was invited to).
async fn slack_channels(state: &AppState) -> Result<Vec<Value>> {
    let keys = conn::keys(state).await?.ok_or_else(|| invalid("Connect Slack first."))?;
    let mut out = Vec::new();
    let mut cursor = String::new();
    for _ in 0..10 {
        let mut q = vec![("types", "public_channel,private_channel"), ("exclude_archived", "true"), ("limit", "200")];
        if !cursor.is_empty() {
            q.push(("cursor", cursor.as_str()));
        }
        let v = api::get(state, &keys.bot, "conversations.list", &q).await.map_err(|f| upstream(f.words()))?;
        for c in v["channels"].as_array().into_iter().flatten() {
            let id = c["id"].as_str().unwrap_or("");
            if store::slack_id(id) {
                out.push(json!({
                    "id": id, "name": c["name"].as_str().unwrap_or("").chars().take(80).collect::<String>(),
                    "private": c["is_private"] == true, "member": c["is_member"] == true,
                }));
            }
        }
        cursor = v["response_metadata"]["next_cursor"].as_str().unwrap_or("").to_string();
        if cursor.is_empty() {
            break;
        }
    }
    out.sort_by_key(|c| c["name"].as_str().unwrap_or("").to_lowercase());
    Ok(out)
}

/// `GET /api/slack/channels`: what can be picked.
async fn available(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    user.need(Perm::ManageConnections)?;
    if crate::practice(&state).await? {
        return Ok(Json(json!({ "items": [] })));
    }
    Ok(Json(json!({ "items": slack_channels(&state).await? })))
}

#[derive(Deserialize)]
struct PickBody {
    audience: String,
}

/// `PUT /api/slack/channels/{id}` `{ audience: "team" | "leads" }`: show a channel, or change who sees it.
async fn pick(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>, Json(b): Json<PickBody>) -> Result<Json<Value>> {
    user.need(Perm::ManageConnections)?;
    if !matches!(b.audience.as_str(), "team" | "leads") || !store::slack_id(&id) {
        return Err(invalid("Choose who can see the channel."));
    }
    let sample = crate::practice(&state).await?;
    let cid = id.clone();
    let old = state.db.call(move |c| store::channel(c, &cid)).await?;
    let (name, private) = match &old {
        Some(ch) if ch.sample == sample => (ch.name.clone(), ch.private),
        _ => {
            if sample {
                return Err(not_found("channel"));
            }
            let found = slack_channels(&state).await?.into_iter().find(|c| c["id"] == id.as_str()).ok_or_else(|| not_found("channel"))?;
            let private = found["private"] == true;
            if found["member"] != true {
                if private {
                    return Err(invalid("This channel is private. In Slack, open it and type /invite @Campaign HQ, then add it here."));
                }
                let keys = conn::keys(&state).await?.ok_or_else(|| invalid("Connect Slack first."))?;
                api::post(&state, &keys.bot, "conversations.join", &json!({ "channel": id })).await.map_err(|f| upstream(f.words()))?;
            }
            (found["name"].as_str().unwrap_or("channel").to_string(), private)
        }
    };
    let (cid, audience, n2) = (id.clone(), b.audience.clone(), name.clone());
    state
        .db
        .tx(move |c| {
            c.execute(
                "INSERT INTO sl_channels (id, name, private, audience, picked_at, picked_ts) VALUES (?1, ?2, ?3, ?4, ?5, '0')
                 ON CONFLICT(id) DO UPDATE SET audience = ?4",
                params![cid, n2, private as i64, audience, time::now()],
            )?;
            // Someone who can no longer see it loses the bell lines that quote it too.
            if audience == "leads" {
                c.execute(
                    "DELETE FROM notifications WHERE route = ?1 AND user_id IN (SELECT id FROM users WHERE role NOT IN ('owner','admin','staff'))",
                    [format!("/team?room=slack:{cid}")],
                )?;
            }
            Ok(())
        })
        .await?;
    let who = if b.audience == "team" { "everyone on the team chat" } else { "owners, admins and staff" };
    hq_core::audit::log(&state, Some(&user), "slack.channel", &format!("{} showed the Slack channel #{name} to {who}", user.first_name()), None, json!({})).await?;
    state.bus.publish("team.chat.changed", json!({ "room": format!("slack:{id}") }));
    runtime::of(&state).kick.notify_one();
    Ok(Json(json!({ "ok": true })))
}

/// `DELETE /api/slack/channels/{id}`: stop showing it. The copy kept here is removed; Slack is not touched.
async fn unpick(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    user.need(Perm::ManageConnections)?;
    let cid = id.clone();
    state.db.tx(move |c| store::drop_channel(c, &cid)).await?;
    if state.settings.get_or(posts::CHANNEL_KEY, String::new()).await? == id {
        state.settings.delete(posts::CHANNEL_KEY).await?;
    }
    state.bus.publish("team.chat.changed", json!({ "room": format!("slack:{id}") }));
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
struct PostsBody {
    channel: String,
    posts: posts::Posts,
    alerts: alerts::Alerts,
}

/// `PUT /api/slack/posts`: which things Campaign HQ posts, and where. All switches start off.
async fn save_posts(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<PostsBody>) -> Result<Json<Value>> {
    user.need(Perm::ManageConnections)?;
    if !posts::good_time(&b.posts.morning_time) {
        return Err(invalid("Pick a time like 08:00."));
    }
    if !b.channel.is_empty() {
        let (_, list) = live_channels(&state).await?;
        if !list.iter().any(|c| c.id == b.channel) {
            return Err(invalid("Pick one of the channels shown in Campaign HQ."));
        }
    }
    state.settings.set(posts::CHANNEL_KEY, &b.channel, Some(&user.id)).await?;
    state.settings.set(posts::KEY, &b.posts, Some(&user.id)).await?;
    state.settings.set("connections.slack.alerts", &b.alerts, Some(&user.id)).await?;
    hq_core::audit::log(&state, Some(&user), "slack.posts", &format!("{} changed what Campaign HQ posts in Slack", user.first_name()), None, json!({})).await?;
    state.bus.publish("connections.changed", json!({ "id": "slack" }));
    Ok(Json(json!({ "ok": true })))
}
