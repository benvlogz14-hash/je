//! Conversations: the list, one thread, replies, notes, assignment, open and closed, snooze, automation pause, read.

use std::collections::HashMap;

use chrono::{DateTime, Duration as ChronoDuration, Utc};
use hq_core::messaging::{Content, Origin, OutMessage, QuickReply, SendStatus};
use hq_core::notify::{Notice, To};
use hq_core::prelude::*;
use rusqlite::types::Value as Sql;

use crate::util::{self, after, clean, contact_name, like, limit, read_cursor, short};

/// Columns for a conversation row (a person with their last message), from `msg_contacts c`.
pub const ROW_COLS: &str = "c.id, c.name, c.username, c.avatar_url, c.channel_id, ch.kind AS channel_kind,
    ch.name AS channel_name, c.last_message_at, c.last_message_text, c.last_message_dir, c.unread, c.status,
    c.snoozed_until, c.assigned_to, u.name AS assigned_name, c.automation_paused_until, c.opted_out_at, c.blocked_at,
    c.is_follower, c.follower_count, c.last_inbound_at, c.donated_cents, c.donor_id, c.source, c.first_seen_at,
    c.email, c.phone, c.zip";
pub const ROW_FROM: &str =
    "msg_contacts c LEFT JOIN msg_channels ch ON ch.id = c.channel_id LEFT JOIN users u ON u.id = c.assigned_to";

/// Adds what is worked out rather than stored (window, pause, display name), tags, and blanks giving for people
/// without ViewDonors. `rows` are objects selected with [`ROW_COLS`].
pub fn finish_rows(c: &Connection, rows: &mut [Value], user: &User, now: DateTime<Utc>) -> Result<()> {
    let ids: Vec<String> = rows
        .iter()
        .filter_map(|r| r["id"].as_str().map(str::to_string))
        .collect();
    let tags = util::tags_for(c, &ids)?;
    let donors = user.can(Perm::ViewDonors);
    for r in rows.iter_mut() {
        let id = r["id"].as_str().unwrap_or_default().to_string();
        let name = contact_name(r["name"].as_str(), r["username"].as_str());
        let opted = !r["opted_out_at"].is_null();
        let blocked = !r["blocked_at"].is_null();
        let last_in = r["last_inbound_at"].as_str().and_then(time::parse);
        let open_until = last_in.map(|t| t + ChronoDuration::hours(24));
        let reply_until = last_in.map(|t| t + ChronoDuration::days(7));
        let window_open = !opted && !blocked && open_until.map(|t| t > now).unwrap_or(false);
        let reply_open = !opted && !blocked && reply_until.map(|t| t > now).unwrap_or(false);
        let paused = after(r["automation_paused_until"].as_str(), now);
        let o = r.as_object_mut().expect("row is an object");
        o.insert("display_name".into(), json!(name));
        o.insert("tags".into(), json!(tags.get(&id).cloned().unwrap_or_default()));
        o.insert("window_open".into(), json!(window_open));
        o.insert(
            "window_closes_at".into(),
            json!(open_until.map(time::fmt)),
        );
        o.insert("reply_open".into(), json!(reply_open));
        o.insert("automation_paused".into(), json!(paused));
        o.insert("opted_out".into(), json!(opted));
        o.insert("is_donor".into(), json!(donors && !o["donor_id"].is_null()));
        if !donors {
            o.insert("donated_cents".into(), Value::Null);
            o.insert("donor_id".into(), Value::Null);
        }
    }
    Ok(())
}

// ----- the list ------------------------------------------------------------------------------------------------------

#[derive(Deserialize, Default)]
pub struct ListQuery {
    /// open | mine | unassigned | snoozed | closed | all
    pub view: Option<String>,
    pub channel: Option<String>,
    pub tag: Option<String>,
    pub q: Option<String>,
    pub unread: Option<String>,
    pub limit: Option<i64>,
    pub cursor: Option<String>,
}

/// The filters apart from the view, as SQL over `msg_contacts c`.
fn filter_sql(q: &ListQuery, parts: &mut Vec<String>, p: &mut Vec<Sql>) {
    parts.push("c.last_message_at IS NOT NULL".into());
    if let Some(ch) = clean(q.channel.as_deref()) {
        parts.push("c.channel_id = ?".into());
        p.push(Sql::Text(ch));
    }
    if let Some(tag) = clean(q.tag.as_deref()) {
        parts.push(
            "EXISTS (SELECT 1 FROM msg_contact_tags ct JOIN msg_tags t ON t.id = ct.tag_id
                     WHERE ct.contact_id = c.id AND (t.id = ? OR t.name = ?))"
                .into(),
        );
        p.push(Sql::Text(tag.clone()));
        p.push(Sql::Text(tag));
    }
    if let Some(text) = clean(q.q.as_deref()) {
        let text: String = text.chars().take(100).collect();
        let pat = like(text.trim_start_matches('@'));
        parts.push(
            "(c.name LIKE ? ESCAPE '\\' OR c.username LIKE ? ESCAPE '\\' OR c.email LIKE ? ESCAPE '\\'
              OR EXISTS (SELECT 1 FROM msg_messages m WHERE m.contact_id = c.id AND m.text LIKE ? ESCAPE '\\'))"
                .into(),
        );
        for _ in 0..4 {
            p.push(Sql::Text(pat.clone()));
        }
    }
    if matches!(q.unread.as_deref(), Some("1") | Some("true")) {
        parts.push("c.unread > 0".into());
    }
}

fn view_sql(view: &str, me: &str, parts: &mut Vec<String>, p: &mut Vec<Sql>) {
    match view {
        "mine" => {
            parts.push("c.status = 'open' AND c.assigned_to = ?".into());
            p.push(Sql::Text(me.to_string()));
        }
        "unassigned" => parts.push("c.status = 'open' AND c.assigned_to IS NULL".into()),
        "snoozed" => parts.push("c.status = 'snoozed'".into()),
        "closed" => parts.push("c.status = 'closed'".into()),
        "all" => {}
        _ => parts.push("c.status = 'open'".into()),
    }
}

/// `GET /api/inbox/conversations`: newest first, with counts for each view.
pub async fn list(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Query(q): Query<ListQuery>,
) -> Result<Json<Value>> {
    user.need(Perm::ViewInbox)?;
    let view = q.view.clone().unwrap_or_else(|| "open".into());
    if !["open", "mine", "unassigned", "snoozed", "closed", "all"].contains(&view.as_str()) {
        return Err(bad("That inbox view does not exist."));
    }
    let n = limit(q.limit, 40, 100);
    let now = time::now_utc();
    let out = state
        .db
        .call(move |c| {
            let mut parts = Vec::new();
            let mut p = Vec::new();
            filter_sql(&q, &mut parts, &mut p);
            let mut counts = serde_json::Map::new();
            for v in ["open", "mine", "unassigned", "snoozed", "closed", "all"] {
                let mut vp = parts.clone();
                let mut pp = p.clone();
                view_sql(v, &user.id, &mut vp, &mut pp);
                let sql = format!("SELECT COUNT(*) FROM msg_contacts c WHERE {}", vp.join(" AND "));
                counts.insert(v.into(), json!(util::one_i64(c, &sql, &pp)?));
            }
            let unread: i64 = db::one(
                c,
                "SELECT COUNT(*) FROM msg_contacts WHERE status = 'open' AND unread > 0",
                [],
            )?;
            counts.insert("unread".into(), json!(unread));

            view_sql(&view, &user.id, &mut parts, &mut p);
            if let Some((at, id)) = read_cursor(q.cursor.as_deref()) {
                parts.push("(c.last_message_at < ? OR (c.last_message_at = ? AND c.id < ?))".into());
                p.push(Sql::Text(at.clone()));
                p.push(Sql::Text(at));
                p.push(Sql::Text(id));
            }
            let sql = format!(
                "SELECT {ROW_COLS} FROM {ROW_FROM} WHERE {} ORDER BY c.last_message_at DESC, c.id DESC LIMIT {}",
                parts.join(" AND "),
                n + 1
            );
            let mut rows = util::rows_sql(c, &sql, &p)?;
            let next = if rows.len() as i64 > n {
                rows.truncate(n as usize);
                rows.last().map(|r| {
                    util::cursor(
                        r["last_message_at"].as_str().unwrap_or_default(),
                        r["id"].as_str().unwrap_or_default(),
                    )
                })
            } else {
                None
            };
            finish_rows(c, &mut rows, &user, now)?;
            Ok(json!({ "items": rows, "next": next, "counts": counts }))
        })
        .await?;
    Ok(Json(out))
}

// ----- one conversation ----------------------------------------------------------------------------------------------

#[derive(Deserialize)]
pub struct ThreadQuery {
    pub before: Option<String>,
    pub limit: Option<i64>,
}

/// An image address from a message's content, when it has one we may show (http or https only).
fn image_of(content: &Value) -> Option<String> {
    let cands = [
        content.get("url"),
        content.get("image_url"),
        content.pointer("/card/image_url"),
        content.pointer("/attachments/0/payload/url"),
        content.pointer("/0/payload/url"),
    ];
    cands
        .into_iter()
        .flatten()
        .filter_map(|v| v.as_str())
        .find(|u| u.starts_with("https://") || u.starts_with("http://") || u.starts_with("/files/"))
        .map(str::to_string)
}

/// Messages for one person, newest page first in the database, returned oldest first.
pub fn messages(c: &Connection, contact_id: &str, before: Option<(String, String)>, n: i64) -> Result<(Vec<Value>, Option<String>)> {
    let mut p: Vec<Sql> = vec![Sql::Text(contact_id.to_string())];
    let mut extra = String::new();
    if let Some((at, id)) = before {
        extra = " AND (m.at < ? OR (m.at = ? AND m.id < ?))".into();
        p.push(Sql::Text(at.clone()));
        p.push(Sql::Text(at));
        p.push(Sql::Text(id));
    }
    let sql = format!(
        "SELECT m.id, m.direction, m.kind, m.text, m.content_json, m.payload, m.origin, m.user_id, u.name AS user_name,
                m.flow_id, f.name AS flow_name, m.broadcast_id, b.name AS broadcast_name, m.comment_id, m.status, m.error, m.at
         FROM msg_messages m
         LEFT JOIN users u ON u.id = m.user_id
         LEFT JOIN flow_flows f ON f.id = m.flow_id
         LEFT JOIN bc_broadcasts b ON b.id = m.broadcast_id
         WHERE m.contact_id = ?{extra}
         ORDER BY m.at DESC, m.id DESC LIMIT {}",
        n + 1
    );
    let mut rows = util::rows_sql(c, &sql, &p)?;
    let next = if rows.len() as i64 > n {
        rows.truncate(n as usize);
        rows.last().map(|r| {
            util::cursor(
                r["at"].as_str().unwrap_or_default(),
                r["id"].as_str().unwrap_or_default(),
            )
        })
    } else {
        None
    };
    rows.reverse();
    for r in rows.iter_mut() {
        let img = r.get("content").and_then(image_of);
        if let Some(o) = r.as_object_mut() {
            o.insert("image_url".into(), json!(img));
        }
    }
    Ok((rows, next))
}

/// One person's row (as in the list) or 404.
pub fn conversation_row(c: &Connection, id: &str, user: &User, now: DateTime<Utc>) -> Result<Value> {
    let sql = format!("SELECT {ROW_COLS} FROM {ROW_FROM} WHERE c.id = ?1");
    let row = db::row(c, &sql, [id])?.ok_or_else(|| not_found("conversation"))?;
    let mut rows = vec![row];
    finish_rows(c, &mut rows, user, now)?;
    Ok(rows.pop().expect("one row"))
}

/// `GET /api/inbox/conversations/{id}`: the person, the windows and a page of messages and notes.
pub async fn get_one(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
    Query(q): Query<ThreadQuery>,
) -> Result<Json<Value>> {
    user.need(Perm::ViewInbox)?;
    let n = limit(q.limit, 50, 200);
    let now = time::now_utc();
    // Meta fetches pictures from the app's own web address.
    let online = state.cfg.public_url.as_deref().is_some_and(|u| u.starts_with("https://"));
    let mut out = state
        .db
        .call(move |c| {
            let convo = conversation_row(c, &id, &user, now)?;
            let contact = contacts::get(c, &id)?.ok_or_else(|| not_found("conversation"))?;
            let (items, next) = messages(c, &id, read_cursor(q.before.as_deref()), n)?;
            Ok(json!({
                "conversation": convo,
                "window": contacts::window(&contact, now),
                "human_window": contacts::human_window(&contact, now),
                "items": items,
                "next": next,
            }))
        })
        .await?;
    out["online"] = json!(online);
    Ok(Json(out))
}

// ----- replying --------------------------------------------------------------------------------------------------------

#[derive(Deserialize)]
pub struct ReplyBody {
    #[serde(default)]
    pub text: String,
    pub image_url: Option<String>,
    #[serde(default)]
    pub quick_replies: Vec<String>,
}

/// How long automation stays quiet after a teammate replies (`messaging.pause_hours`, default 12).
pub async fn pause_hours(state: &AppState) -> Result<i64> {
    let h: i64 = state.settings.get_or("messaging.pause_hours", 12).await?;
    Ok(h.clamp(0, 24 * 365))
}

/// `POST /api/inbox/conversations/{id}/reply`: a teammate's own reply, through the Sender with the human-agent
/// allowance. Refuses with a plain reason when the window is closed.
pub async fn reply(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
    Json(b): Json<ReplyBody>,
) -> Result<Json<Value>> {
    user.need(Perm::ReplyInbox)?;
    let text = b.text.trim().to_string();
    let image = clean(b.image_url.as_deref());
    if text.is_empty() && image.is_none() {
        return Err(invalid("Type a message first."));
    }
    if text.chars().count() > 1000 {
        return Err(invalid("Instagram and Messenger take at most 1,000 characters in one message."));
    }
    if b.quick_replies.len() > messaging::MAX_QUICK_REPLIES {
        return Err(invalid("A message can have at most 13 quick replies."));
    }
    if let Some(u) = &image {
        if !(u.starts_with("https://") || u.starts_with("http://")) {
            return Err(invalid("That picture could not be attached. Try uploading it again."));
        }
    }
    let now = time::now_utc();
    let cid = id.clone();
    let contact = state
        .db
        .call(move |c| contacts::get(c, &cid))
        .await?
        .ok_or_else(|| not_found("conversation"))?;
    let w = contacts::human_window(&contact, now);
    if !w.open {
        return Err(invalid(format!("You cannot reply right now. {}", w.reason)));
    }
    let sender = state.services.sender()?;

    let mut sent_ids = Vec::new();
    let mut last_status = json!({ "status": "sent" });
    let mut contents = Vec::new();
    if let Some(url) = image {
        contents.push(Content::Image { url, caption: None });
    }
    if !text.is_empty() {
        let qr = b
            .quick_replies
            .iter()
            .map(|t| t.trim())
            .filter(|t| !t.is_empty())
            .map(|t| QuickReply {
                title: short(t, 20).trim_end_matches("...").to_string(),
                payload: format!("agent:{}", short(t, 40)),
            })
            .collect();
        contents.push(Content::Text {
            text: text.clone(),
            quick_replies: qr,
            buttons: Vec::new(),
        });
    }
    for content in contents {
        content.validate()?;
        let out = sender
            .send(
                &state,
                OutMessage {
                    contact_id: id.clone(),
                    content,
                    origin: Origin::Agent {
                        user_id: user.id.clone(),
                    },
                    human_agent: true,
                    reply_to_comment: None,
                    typing_seconds: None,
                },
            )
            .await?;
        sent_ids.push(out.message_id.clone());
        match out.status {
            SendStatus::Sent => {}
            SendStatus::Blocked { reason } => {
                state
                    .bus
                    .publish("inbox.message.new", json!({ "id": out.message_id, "contact_id": id }));
                return Err(invalid(format!("That message was not sent. {reason}")));
            }
            SendStatus::Failed { reason } => {
                state
                    .bus
                    .publish("inbox.message.new", json!({ "id": out.message_id, "contact_id": id }));
                return Err(upstream(format!("That message did not go through. {reason}")));
            }
        }
        last_status = json!({ "status": "sent", "message_id": out.message_id });
    }

    // A person took over: keep automation quiet, take an unassigned conversation, mark it read.
    let hours = pause_hours(&state).await?;
    let until = time::fmt(now + ChronoDuration::hours(hours));
    let (cid, uid) = (id.clone(), user.id.clone());
    state
        .db
        .call(move |c| {
            c.execute(
                "UPDATE msg_contacts SET
                   automation_paused_until = CASE WHEN automation_paused_until IS NULL OR automation_paused_until < ?2
                                                  THEN ?2 ELSE automation_paused_until END,
                   assigned_to = COALESCE(assigned_to, ?3),
                   status = CASE WHEN status = 'closed' THEN 'open' ELSE status END,
                   unread = 0, updated_at = ?4
                 WHERE id = ?1",
                params![cid, until, uid, time::now()],
            )?;
            Ok(())
        })
        .await?;
    for mid in &sent_ids {
        state
            .bus
            .publish("inbox.message.new", json!({ "id": mid, "contact_id": id }));
    }
    state
        .bus
        .publish("inbox.conversation.changed", json!({ "id": id }));
    Ok(Json(json!({ "ok": true, "message_ids": sent_ids, "result": last_status })))
}

// ----- notes -----------------------------------------------------------------------------------------------------------

#[derive(Deserialize)]
pub struct NoteBody {
    pub text: String,
    #[serde(default)]
    pub mentions: Vec<String>,
}

/// `POST /api/inbox/conversations/{id}/notes`: a team note (never sent); @mentioned teammates get a bell notice.
pub async fn add_note(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
    Json(b): Json<NoteBody>,
) -> Result<Json<Value>> {
    user.need(Perm::ReplyInbox)?;
    let text = b.text.trim().to_string();
    if text.is_empty() {
        return Err(invalid("Write the note first."));
    }
    if text.chars().count() > 4000 {
        return Err(invalid("Please keep notes under 4,000 characters."));
    }
    let mid = ids::new_id("msg");
    let (cid, m, t, uid) = (id.clone(), mid.clone(), text.clone(), user.id.clone());
    let wanted = b.mentions.clone();
    let (contact_label, mentioned) = state
        .db
        .tx(move |tx| {
            let row: Option<(String, Option<String>, Option<String>)> = tx
                .query_row(
                    "SELECT channel_id, name, username FROM msg_contacts WHERE id = ?1",
                    [&cid],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .optional()?;
            let (channel, name, username) = row.ok_or_else(|| not_found("conversation"))?;
            tx.execute(
                "INSERT INTO msg_messages (id, contact_id, channel_id, direction, kind, text, origin, user_id, status, at)
                 VALUES (?1, ?2, ?3, 'note', 'text', ?4, 'agent', ?5, 'sent', ?6)",
                params![m, cid, channel, t, uid, time::now()],
            )?;
            // Mentions: the ids the composer picked, plus any "@First" that matches one teammate's first name.
            let mut found: Vec<(String, String)> = Vec::new();
            let team: Vec<(String, String)> = {
                let mut st = tx.prepare(
                    "SELECT id, name FROM users WHERE disabled_at IS NULL AND role != 'viewer'",
                )?;
                let v = st
                    .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
                    .collect::<rusqlite::Result<Vec<_>>>()?;
                v
            };
            let lower = t.to_lowercase();
            for (tid, tname) in &team {
                if tid == &uid {
                    continue;
                }
                let first = tname.split_whitespace().next().unwrap_or("").to_lowercase();
                let by_text = !first.is_empty()
                    && (lower.contains(&format!("@{}", tname.to_lowercase()))
                        || lower
                            .match_indices(&format!("@{first}"))
                            .any(|(i, s)| {
                                lower[i + s.len()..]
                                    .chars()
                                    .next()
                                    .map(|ch| !ch.is_alphanumeric())
                                    .unwrap_or(true)
                            }));
                if wanted.contains(tid) || by_text {
                    found.push((tid.clone(), tname.clone()));
                }
            }
            tx.execute(
                "UPDATE msg_contacts SET updated_at = ?2 WHERE id = ?1",
                params![cid, time::now()],
            )?;
            Ok((contact_name(name.as_deref(), username.as_deref()), found))
        })
        .await?;
    for (to, _) in &mentioned {
        let mut n = Notice::new(
            To::User(to.clone()),
            "inbox",
            &format!("{} mentioned you in a note about {}", user.first_name(), contact_label),
        );
        n.body = Some(short(&text, 140));
        n.route = Some(format!("/inbox/{id}"));
        n.tone = Some("peach".into());
        notify::send(&state, n).await?;
    }
    state
        .bus
        .publish("inbox.message.new", json!({ "id": mid, "contact_id": id }));
    Ok(Json(json!({
        "id": mid,
        "mentioned": mentioned.iter().map(|(i, n)| json!({ "id": i, "name": n })).collect::<Vec<_>>(),
    })))
}

// ----- assign, open, close, snooze, pause, read --------------------------------------------------------------------

async fn label_of(state: &AppState, id: &str) -> Result<String> {
    let cid = id.to_string();
    state
        .db
        .call(move |c| {
            let row: Option<(Option<String>, Option<String>)> = c
                .query_row(
                    "SELECT name, username FROM msg_contacts WHERE id = ?1",
                    [&cid],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()?;
            let (n, u) = row.ok_or_else(|| not_found("conversation"))?;
            Ok(contact_name(n.as_deref(), u.as_deref()))
        })
        .await
}

async fn changed(state: &AppState, id: &str) {
    state
        .bus
        .publish("inbox.conversation.changed", json!({ "id": id }));
}

#[derive(Deserialize)]
pub struct AssignBody {
    pub user_id: Option<String>,
}

/// `POST /api/inbox/conversations/{id}/assign` with `{ user_id }` (null = nobody).
pub async fn assign(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
    Json(b): Json<AssignBody>,
) -> Result<Json<Value>> {
    user.need(Perm::ReplyInbox)?;
    let label = label_of(&state, &id).await?;
    let to = clean(b.user_id.as_deref());
    let (cid, t) = (id.clone(), to.clone());
    let to_name = state
        .db
        .call(move |c| {
            let name = match &t {
                Some(uid) => Some(
                    util::inbox_user(c, uid)?
                        .ok_or_else(|| invalid("That teammate cannot see the inbox."))?
                        .0,
                ),
                None => None,
            };
            c.execute(
                "UPDATE msg_contacts SET assigned_to = ?2,
                   status = CASE WHEN ?2 IS NOT NULL AND status = 'closed' THEN 'open' ELSE status END,
                   updated_at = ?3 WHERE id = ?1",
                params![cid, t, time::now()],
            )?;
            Ok(name)
        })
        .await?;
    let summary = match &to_name {
        Some(n) if to.as_deref() == Some(user.id.as_str()) => {
            format!("{} took the conversation with {}", user.first_name(), label)
        }
        Some(n) => format!("{} gave the conversation with {} to {}", user.first_name(), label, n),
        None => format!("{} unassigned the conversation with {}", user.first_name(), label),
    };
    audit::log(&state, Some(&user), "inbox.conversation.assigned", &summary, Some(("contact", &id)), json!({})).await?;
    if let Some(uid) = to.filter(|u| u != &user.id) {
        let mut n = Notice::new(
            To::User(uid),
            "inbox",
            &format!("{} gave you the conversation with {}", user.first_name(), label),
        );
        n.route = Some(format!("/inbox/{id}"));
        n.tone = Some("peach".into());
        notify::send(&state, n).await?;
    }
    changed(&state, &id).await;
    Ok(Json(json!({ "ok": true, "assigned_to": b.user_id, "assigned_name": to_name })))
}

#[derive(Deserialize)]
pub struct StatusBody {
    pub status: String,
}

/// `POST /api/inbox/conversations/{id}/status` with `{ status: "open" | "closed" }`.
pub async fn set_status(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
    Json(b): Json<StatusBody>,
) -> Result<Json<Value>> {
    user.need(Perm::ReplyInbox)?;
    let status = b.status.trim().to_string();
    if status != "open" && status != "closed" {
        return Err(invalid("A conversation is either open or closed."));
    }
    let label = label_of(&state, &id).await?;
    let (cid, s) = (id.clone(), status.clone());
    state
        .db
        .call(move |c| {
            c.execute(
                "UPDATE msg_contacts SET status = ?2, snoozed_until = NULL,
                   unread = CASE WHEN ?2 = 'closed' THEN 0 ELSE unread END, updated_at = ?3 WHERE id = ?1",
                params![cid, s, time::now()],
            )?;
            Ok(())
        })
        .await?;
    let verb = if status == "open" { "reopened" } else { "closed" };
    audit::log(
        &state,
        Some(&user),
        &format!("inbox.conversation.{verb}"),
        &format!("{} {} the conversation with {}", user.first_name(), verb, label),
        Some(("contact", &id)),
        json!({}),
    )
    .await?;
    changed(&state, &id).await;
    Ok(Json(json!({ "ok": true, "status": status })))
}

#[derive(Deserialize)]
pub struct SnoozeBody {
    pub until: Option<String>,
    pub hours: Option<i64>,
}

/// `POST /api/inbox/conversations/{id}/snooze` with `{ until }` (a UTC time) or `{ hours }`.
pub async fn snooze(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
    Json(b): Json<SnoozeBody>,
) -> Result<Json<Value>> {
    user.need(Perm::ReplyInbox)?;
    let now = time::now_utc();
    let until = match (clean(b.until.as_deref()), b.hours) {
        (Some(u), _) => time::parse(&u).ok_or_else(|| invalid("Pick when to bring this conversation back."))?,
        (None, Some(h)) if h > 0 => now + ChronoDuration::hours(h.min(24 * 90)),
        _ => return Err(invalid("Pick when to bring this conversation back.")),
    };
    if until <= now {
        return Err(invalid("Pick a time in the future."));
    }
    if until > now + ChronoDuration::days(90) {
        return Err(invalid("You can snooze a conversation for up to 90 days."));
    }
    let label = label_of(&state, &id).await?;
    let us = time::fmt(until);
    let (cid, u2) = (id.clone(), us.clone());
    state
        .db
        .call(move |c| {
            c.execute(
                "UPDATE msg_contacts SET status = 'snoozed', snoozed_until = ?2, updated_at = ?3 WHERE id = ?1",
                params![cid, u2, time::now()],
            )?;
            Ok(())
        })
        .await?;
    let tz = time::tz(&state);
    let when = until.with_timezone(&tz).format("%b %-d at %-I:%M %p").to_string();
    audit::log(
        &state,
        Some(&user),
        "inbox.conversation.snoozed",
        &format!("{} snoozed the conversation with {} until {}", user.first_name(), label, when),
        Some(("contact", &id)),
        json!({}),
    )
    .await?;
    changed(&state, &id).await;
    Ok(Json(json!({ "ok": true, "snoozed_until": us })))
}

/// Brings back snoozed conversations whose time has come. Safe to run twice. Returns how many.
pub async fn wake_snoozed(state: &AppState, now: DateTime<Utc>) -> Result<Vec<(String, Option<String>, String)>> {
    let now_s = time::fmt(now);
    let woke = state
        .db
        .tx(move |tx| {
            let mut st = tx.prepare(
                "SELECT id, assigned_to, name, username FROM msg_contacts
                 WHERE status = 'snoozed' AND snoozed_until IS NOT NULL AND snoozed_until <= ?1",
            )?;
            let v: Vec<(String, Option<String>, String)> = st
                .query_map([&now_s], |r| {
                    let n: Option<String> = r.get(2)?;
                    let u: Option<String> = r.get(3)?;
                    Ok((r.get(0)?, r.get(1)?, contact_name(n.as_deref(), u.as_deref())))
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            drop(st);
            for (id, _, _) in &v {
                tx.execute(
                    "UPDATE msg_contacts SET status = 'open', snoozed_until = NULL, updated_at = ?2 WHERE id = ?1",
                    params![id, now_s],
                )?;
            }
            Ok(v)
        })
        .await?;
    for (id, assignee, label) in &woke {
        if let Some(uid) = assignee {
            let mut n = Notice::new(
                To::User(uid.clone()),
                "inbox",
                &format!("The conversation with {label} is back"),
            );
            n.body = Some("You snoozed it until now.".into());
            n.route = Some(format!("/inbox/{id}"));
            n.tone = Some("peach".into());
            notify::send(state, n).await?;
        }
        changed(state, id).await;
    }
    Ok(woke)
}

#[derive(Deserialize)]
pub struct AutomationBody {
    pub paused: bool,
    /// How long; missing = until someone resumes it.
    pub hours: Option<i64>,
}

/// `POST /api/inbox/conversations/{id}/automation` with `{ paused, hours }`.
pub async fn automation(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
    Json(b): Json<AutomationBody>,
) -> Result<Json<Value>> {
    user.need(Perm::ReplyInbox)?;
    let label = label_of(&state, &id).await?;
    let now = time::now_utc();
    let until = if b.paused {
        Some(match b.hours {
            Some(h) if h > 0 => time::fmt(now + ChronoDuration::hours(h.min(24 * 365))),
            _ => "9999-12-31T00:00:00Z".to_string(),
        })
    } else {
        None
    };
    let (cid, u2) = (id.clone(), until.clone());
    state
        .db
        .call(move |c| {
            c.execute(
                "UPDATE msg_contacts SET automation_paused_until = ?2, updated_at = ?3 WHERE id = ?1",
                params![cid, u2, time::now()],
            )?;
            Ok(())
        })
        .await?;
    let summary = if b.paused {
        format!("{} paused automated replies for {}", user.first_name(), label)
    } else {
        format!("{} turned automated replies back on for {}", user.first_name(), label)
    };
    audit::log(&state, Some(&user), "inbox.automation.changed", &summary, Some(("contact", &id)), json!({})).await?;
    changed(&state, &id).await;
    Ok(Json(json!({ "ok": true, "automation_paused_until": until })))
}

/// `POST /api/inbox/conversations/{id}/read`
pub async fn mark_read(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
) -> Result<Json<Value>> {
    user.need(Perm::ViewInbox)?;
    let cid = id.clone();
    let n = state
        .db
        .call(move |c| {
            let exists: i64 = db::one(c, "SELECT COUNT(*) FROM msg_contacts WHERE id = ?1", [&cid])?;
            if exists == 0 {
                return Err(not_found("conversation"));
            }
            Ok(c.execute(
                "UPDATE msg_contacts SET unread = 0 WHERE id = ?1 AND unread > 0",
                [&cid],
            )?)
        })
        .await?;
    if n > 0 {
        changed(&state, &id).await;
    }
    Ok(Json(json!({ "ok": true })))
}

// ----- the summary -------------------------------------------------------------------------------------------------

/// The median of minutes from a person writing (after our last message, or first) to a teammate's reply,
/// over messages in `[since, ..)`. `rows` are `(contact_id, direction, origin, at)` in time order per contact.
pub fn median_first_reply(rows: &[(String, String, String, String)]) -> Option<f64> {
    let mut waits: Vec<f64> = Vec::new();
    let mut by: HashMap<&str, Option<DateTime<Utc>>> = HashMap::new();
    for (cid, dir, origin, at) in rows {
        let Some(t) = time::parse(at) else { continue };
        let pending = by.entry(cid.as_str()).or_insert(None);
        match dir.as_str() {
            "in" => {
                if pending.is_none() {
                    *pending = Some(t);
                }
            }
            "out" if origin == "agent" => {
                if let Some(start) = pending.take() {
                    waits.push((t - start).num_seconds().max(0) as f64 / 60.0);
                }
            }
            _ => {}
        }
    }
    if waits.is_empty() {
        return None;
    }
    waits.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let mid = waits.len() / 2;
    let m = if waits.len() % 2 == 1 {
        waits[mid]
    } else {
        (waits[mid - 1] + waits[mid]) / 2.0
    };
    Some((m * 10.0).round() / 10.0)
}

/// `GET /api/inbox/summary`: `{ open, unread, mine, unassigned, automation_share_7d, median_first_reply_minutes }`.
pub async fn summary(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    let now = time::now_utc();
    let since7 = time::fmt(now - ChronoDuration::days(7));
    let since30 = time::fmt(now - ChronoDuration::days(30));
    let out = state
        .db
        .call(move |c| {
            let open: i64 = db::one(c, "SELECT COUNT(*) FROM msg_contacts WHERE status = 'open' AND last_message_at IS NOT NULL", [])?;
            let unread: i64 = db::one(c, "SELECT COUNT(*) FROM msg_contacts WHERE status = 'open' AND unread > 0", [])?;
            let mine: i64 = db::one(
                c,
                "SELECT COUNT(*) FROM msg_contacts WHERE status = 'open' AND assigned_to = ?1",
                [&user.id],
            )?;
            let unassigned: i64 = db::one(
                c,
                "SELECT COUNT(*) FROM msg_contacts WHERE status = 'open' AND assigned_to IS NULL AND last_message_at IS NOT NULL",
                [],
            )?;
            let (auto, total): (i64, i64) = c.query_row(
                "SELECT COALESCE(SUM(CASE WHEN origin != 'agent' THEN 1 ELSE 0 END), 0), COUNT(*)
                 FROM msg_messages WHERE direction = 'out' AND status NOT IN ('failed','blocked') AND at >= ?1",
                [&since7],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?;
            let mut st = c.prepare(
                "SELECT contact_id, direction, origin, at FROM msg_messages
                 WHERE at >= ?1 AND direction IN ('in','out') AND status NOT IN ('failed','blocked')
                 ORDER BY contact_id, at, id",
            )?;
            let rows = st
                .query_map([&since30], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?
                .collect::<rusqlite::Result<Vec<(String, String, String, String)>>>()?;
            let share = if total > 0 {
                ((auto as f64 / total as f64) * 1000.0).round() / 1000.0
            } else {
                0.0
            };
            Ok(json!({
                "open": open,
                "unread": unread,
                "mine": mine,
                "unassigned": unassigned,
                "automation_share_7d": share,
                "median_first_reply_minutes": median_first_reply(&rows),
            }))
        })
        .await?;
    Ok(Json(out))
}

// ----- teammates and channels --------------------------------------------------------------------------------------

/// `GET /api/inbox/teammates`: who a conversation can be given to or mentioned.
pub async fn teammates(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    user.need(Perm::ViewInbox)?;
    let items = state
        .db
        .call(|c| {
            db::rows(
                c,
                "SELECT id, name, role, title, tone FROM users WHERE disabled_at IS NULL AND role != 'viewer'
                 ORDER BY name COLLATE NOCASE",
                [],
            )
        })
        .await?;
    Ok(Json(json!({ "items": items, "me": user.id })))
}

/// `GET /api/inbox/channels`: the connected accounts, for the channel filter.
pub async fn channels(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    user.need(Perm::ViewInbox)?;
    let items = state
        .db
        .call(|c| {
            db::rows(
                c,
                "SELECT id, kind, name, username, status FROM msg_channels ORDER BY created_at",
                [],
            )
        })
        .await?;
    Ok(Json(json!({ "items": items })))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn r(c: &str, d: &str, o: &str, at: &str) -> (String, String, String, String) {
        (c.into(), d.into(), o.into(), at.into())
    }

    #[test]
    fn median_counts_only_teammate_replies_after_a_person_writes() {
        let rows = vec![
            r("a", "in", "contact", "2026-12-20T10:00:00Z"),
            r("a", "in", "contact", "2026-12-20T10:01:00Z"),
            r("a", "out", "flow", "2026-12-20T10:02:00Z"),
            r("a", "out", "agent", "2026-12-20T10:10:00Z"), // 10 minutes after the first
            r("b", "in", "contact", "2026-12-20T11:00:00Z"),
            r("b", "out", "agent", "2026-12-20T11:30:00Z"), // 30
            r("c", "in", "contact", "2026-12-20T12:00:00Z"),
            r("c", "out", "agent", "2026-12-20T12:04:00Z"), // 4
            r("c", "out", "agent", "2026-12-20T12:05:00Z"), // not a first reply
        ];
        assert_eq!(median_first_reply(&rows), Some(10.0));
        assert_eq!(median_first_reply(&[]), None);
    }

    #[test]
    fn images_only_from_safe_addresses() {
        assert_eq!(
            image_of(&json!({ "type": "image", "url": "https://x/a.jpg" })).as_deref(),
            Some("https://x/a.jpg")
        );
        assert_eq!(image_of(&json!({ "url": "javascript:alert(1)" })), None);
        assert_eq!(
            image_of(&json!({ "attachments": [{ "payload": { "url": "https://cdn/b.png" } }] })).as_deref(),
            Some("https://cdn/b.png")
        );
    }
}
