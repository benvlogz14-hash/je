//! Team chat. Rooms: `general`, direct messages `dm:<userA>:<userB>` (ids sorted) and a thread on any thing
//! `thread:<type>:<id>` (a flow, a broadcast, an event, a donor...). @mentions put a line under the bell.
//! Live: `team.chat.new` for a new message, `team.chat.changed` for an edit or a delete (ids only).

use std::collections::HashMap;

use hq_core::auth::{self, presence, User};
use hq_core::notify::{Notice, To};
use hq_core::prelude::*;

use crate::util;

pub const MAX_BODY: usize = 4000;
pub const MAX_ATTACHMENTS: usize = 10;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/chat/rooms", get(rooms))
        .route("/chat/unread", get(unread))
        .route("/chat/rooms/{room}/messages", get(messages).post(post_message))
        .route("/chat/rooms/{room}/read", post(mark_read))
        .route("/chat/messages/{id}", patch(edit).delete(remove))
}

/// A chat room, checked.
#[derive(Clone, Debug, PartialEq)]
pub enum Room {
    General,
    Dm(String, String),
    Thread(String, String),
}

impl Room {
    pub fn key(&self) -> String {
        match self {
            Room::General => "general".into(),
            Room::Dm(a, b) => format!("dm:{a}:{b}"),
            Room::Thread(t, i) => format!("thread:{t}:{i}"),
        }
    }
}

/// The room name for a direct message between two people (ids sorted).
pub fn dm_room(a: &str, b: &str) -> String {
    if a <= b {
        format!("dm:{a}:{b}")
    } else {
        format!("dm:{b}:{a}")
    }
}

fn word_ok(s: &str, max: usize, extra: &[char]) -> bool {
    !s.is_empty()
        && s.len() <= max
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || extra.contains(&c))
}

/// Reads a room name. Anything else is refused with a plain message.
pub fn parse_room(s: &str) -> Result<Room> {
    let bad_room = || invalid("We could not find that conversation.");
    if s == "general" {
        return Ok(Room::General);
    }
    let mut parts = s.splitn(3, ':');
    match (parts.next(), parts.next(), parts.next()) {
        (Some("dm"), Some(a), Some(b))
            if ids::is_id(a, "usr") && ids::is_id(b, "usr") && a < b =>
        {
            Ok(Room::Dm(a.to_string(), b.to_string()))
        }
        (Some("thread"), Some(t), Some(i))
            if word_ok(t, 24, &[]) && t.chars().all(|c| !c.is_ascii_uppercase())
                && word_ok(i, 80, &['-', '.']) =>
        {
            Ok(Room::Thread(t.to_string(), i.to_string()))
        }
        _ => Err(bad_room()),
    }
}

/// May this person read and write in this room?
fn check_access(c: &Connection, user: &User, room: &Room) -> Result<()> {
    user.need(Perm::UseTeam)?;
    match room {
        Room::General => Ok(()),
        Room::Dm(a, b) => {
            if user.id != *a && user.id != *b {
                return Err(not_found("conversation"));
            }
            let other = if user.id == *a { b } else { a };
            if auth::get_user(c, other)?.is_none() {
                return Err(not_found("conversation"));
            }
            Ok(())
        }
        Room::Thread(t, _) => {
            if matches!(t.as_str(), "donor" | "contact" | "person") {
                user.need(Perm::ViewDonors)?;
            }
            Ok(())
        }
    }
}

/// A readable label for a thread's type.
fn thing_label(t: &str) -> String {
    match t {
        "flow" => "a flow".into(),
        "broadcast" => "a broadcast".into(),
        "event" => "an event".into(),
        "donor" => "a donor".into(),
        "contact" | "person" => "a person".into(),
        "task" => "a task".into(),
        "approval" => "an approval".into(),
        "sequence" => "a sequence".into(),
        "transaction" => "a transaction".into(),
        "goal" => "a goal".into(),
        other => format!("a {}", other.replace('_', " ")),
    }
}

/// Title and address of a room for one person.
fn room_meta(c: &Connection, me: &User, room: &Room) -> Result<(String, Option<String>)> {
    Ok(match room {
        Room::General => ("Everyone".into(), None),
        Room::Dm(a, b) => {
            let other = if me.id == *a { b } else { a };
            let name = util::user_name(c, other)?.unwrap_or_else(|| "Former teammate".into());
            (name, None)
        }
        Room::Thread(t, _) => {
            let found: Option<(Option<String>, Option<String>)> = c
                .query_row(
                    "SELECT title, href FROM team_threads WHERE room = ?1",
                    [room.key()],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()?;
            let (title, href) = found.unwrap_or((None, None));
            (
                title.unwrap_or_else(|| format!("Discussion about {}", thing_label(t))),
                href,
            )
        }
    })
}

/// Unread counts per room for one person. Threads only count once the person has opened or written in them.
fn unread_counts(c: &Connection, me: &User) -> Result<HashMap<String, i64>> {
    let mut st = c.prepare(
        "SELECT m.room, COUNT(*), MAX(r.last_read_at IS NOT NULL)
         FROM chat_messages m
         LEFT JOIN chat_reads r ON r.room = m.room AND r.user_id = ?1
         WHERE m.deleted_at IS NULL AND (m.user_id IS NULL OR m.user_id <> ?1)
           AND (r.last_read_at IS NULL OR m.at > r.last_read_at)
         GROUP BY m.room",
    )?;
    let rows = st
        .query_map([&me.id], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, i64>(1)?,
                r.get::<_, Option<i64>>(2)?.unwrap_or(0),
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut out = HashMap::new();
    for (room, n, followed) in rows {
        match parse_room(&room) {
            Ok(Room::General) => {
                out.insert(room, n);
            }
            Ok(Room::Dm(a, b)) if a == me.id || b == me.id => {
                out.insert(room, n);
            }
            Ok(Room::Thread(..)) if followed == 1 => {
                out.insert(room, n);
            }
            _ => {}
        }
    }
    Ok(out)
}

/// `GET /api/team/chat/unread`: `{ total, rooms: { "<room>": n } }`.
async fn unread(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    user.need(Perm::UseTeam)?;
    let counts = state.db.call(move |c| unread_counts(c, &user)).await?;
    let total: i64 = counts.values().sum();
    Ok(Json(json!({ "total": total, "rooms": counts })))
}

/// `GET /api/team/chat/rooms`: `{ items: [{ room, kind, title, href, user, unread, last }] }`: Everyone first, then a
/// direct message for every active teammate, then threads (the 40 most recent).
async fn rooms(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    user.need(Perm::UseTeam)?;
    let online = presence::online(&state);
    let me = user.clone();
    let items = state
        .db
        .call(move |c| {
            let counts = unread_counts(c, &me)?;
            // The newest message in every room this person can see.
            let lasts = db::rows(
                c,
                "SELECT m.room, m.body, m.at, m.attachments_json, u.name AS user_name, m.user_id
                 FROM chat_messages m LEFT JOIN users u ON u.id = m.user_id
                 WHERE m.deleted_at IS NULL AND m.id IN (
                   SELECT (SELECT id FROM chat_messages x WHERE x.room = g.room AND x.deleted_at IS NULL
                           ORDER BY x.at DESC, x.id DESC LIMIT 1)
                   FROM (SELECT DISTINCT room FROM chat_messages) g)",
                [],
            )?;
            let mut last: HashMap<String, Value> = HashMap::new();
            for r in lasts {
                let room = r["room"].as_str().unwrap_or_default().to_string();
                let body = r["body"].as_str().unwrap_or_default();
                let preview = if body.trim().is_empty() {
                    "Sent a file".to_string()
                } else {
                    util::clip(body, 90)
                };
                let who = if r["user_id"].as_str() == Some(me.id.as_str()) {
                    "You".to_string()
                } else {
                    r["user_name"]
                        .as_str()
                        .map(|n| util::first_name(n).to_string())
                        .unwrap_or_else(|| "Campaign HQ".into())
                };
                last.insert(
                    room,
                    json!({ "text": preview, "at": r["at"], "by": who }),
                );
            }
            let mut out = Vec::new();
            out.push(json!({
                "room": "general", "kind": "general", "title": "Everyone", "href": null, "user": null,
                "unread": counts.get("general").copied().unwrap_or(0),
                "last": last.get("general"),
            }));
            let people = db::rows(
                c,
                "SELECT id, name, role, title, tone FROM users WHERE disabled_at IS NULL AND id <> ?1
                 ORDER BY name COLLATE NOCASE",
                [&me.id],
            )?;
            let mut dms = Vec::new();
            for p in people {
                let pid = p["id"].as_str().unwrap_or_default().to_string();
                let room = dm_room(&me.id, &pid);
                // A viewer cannot use chat: only an old conversation with them stays listed.
                if p["role"] == "viewer" && !last.contains_key(&room) {
                    continue;
                }
                let mut person = p.clone();
                person["online"] = Value::Bool(online.contains(&pid));
                dms.push(json!({
                    "room": room, "kind": "dm", "title": p["name"], "href": null, "user": person,
                    "unread": counts.get(&room).copied().unwrap_or(0),
                    "last": last.get(&room),
                }));
            }
            // Conversations with recent messages first, then the rest by name.
            dms.sort_by(|a, b| {
                let la = a["last"]["at"].as_str().unwrap_or("");
                let lb = b["last"]["at"].as_str().unwrap_or("");
                lb.cmp(la)
            });
            out.extend(dms);
            let threads = db::rows(
                c,
                "SELECT m.room, MAX(m.at) AS last_at, t.title, t.href
                 FROM chat_messages m LEFT JOIN team_threads t ON t.room = m.room
                 WHERE m.room LIKE 'thread:%' AND m.deleted_at IS NULL
                 GROUP BY m.room ORDER BY last_at DESC LIMIT 40",
                [],
            )?;
            for t in threads {
                let key = t["room"].as_str().unwrap_or_default().to_string();
                let Ok(room) = parse_room(&key) else { continue };
                let Room::Thread(ty, id) = &room else { continue };
                if matches!(ty.as_str(), "donor" | "contact" | "person") && !me.can(Perm::ViewDonors) {
                    continue;
                }
                let title = t["title"]
                    .as_str()
                    .map(str::to_string)
                    .unwrap_or_else(|| format!("Discussion about {}", thing_label(ty)));
                out.push(json!({
                    "room": key, "kind": "thread", "title": title, "href": t["href"], "user": null,
                    "ref_type": ty, "ref_id": id,
                    "unread": counts.get(&key).copied().unwrap_or(0),
                    "last": last.get(&key),
                }));
            }
            Ok(out)
        })
        .await?;
    Ok(Json(json!({ "items": items })))
}

#[derive(Deserialize)]
struct ListQuery {
    before: Option<String>,
    limit: Option<i64>,
}

const MSG_COLS: &str = "m.id, m.room, m.user_id, u.name AS user_name, u.tone AS user_tone, m.body, m.mentions_json,
    m.attachments_json, m.reply_to, m.at, m.edited_at, m.deleted_at,
    p.body AS reply_body, pu.name AS reply_user_name, p.deleted_at AS reply_deleted_at";
const MSG_FROM: &str = "FROM chat_messages m LEFT JOIN users u ON u.id = m.user_id
    LEFT JOIN chat_messages p ON p.id = m.reply_to LEFT JOIN users pu ON pu.id = p.user_id";

/// One message as the screens show it (a deleted message keeps its place but loses its words).
fn shape(mut r: Value, me: &str) -> Value {
    let deleted = !r["deleted_at"].is_null();
    let mine = r["user_id"].as_str() == Some(me);
    if deleted {
        r["body"] = Value::from("");
        r["attachments"] = json!([]);
        r["mentions"] = json!([]);
    }
    let reply = if r["reply_to"].is_null() {
        Value::Null
    } else {
        let rdel = !r["reply_deleted_at"].is_null();
        json!({
            "id": r["reply_to"],
            "user_name": r["reply_user_name"].as_str().unwrap_or("Former teammate"),
            "text": if rdel { "This message was deleted".to_string() }
                    else { util::clip(r["reply_body"].as_str().unwrap_or(""), 120) },
            "deleted": rdel,
        })
    };
    if r["user_name"].is_null() && !r["user_id"].is_null() {
        r["user_name"] = Value::from("Former teammate");
        r["user_tone"] = Value::from("slate");
    }
    let obj = r.as_object_mut().expect("a row is an object");
    obj.remove("reply_body");
    obj.remove("reply_user_name");
    obj.remove("reply_deleted_at");
    obj.insert("reply".into(), reply);
    obj.insert("deleted".into(), Value::Bool(deleted));
    obj.insert("mine".into(), Value::Bool(mine));
    r
}

/// `GET /api/team/chat/rooms/{room}/messages?before&limit`: `{ room, title, href, items (oldest first), next }`.
/// `next` is the cursor for older messages.
async fn messages(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(room): Path<String>,
    Query(q): Query<ListQuery>,
) -> Result<Json<Value>> {
    let room = parse_room(&room)?;
    let n = util::limit(q.limit, 50, 200);
    let cursor = util::split_cursor(q.before.as_deref());
    let me = user.clone();
    let out = state
        .db
        .call(move |c| {
            check_access(c, &me, &room)?;
            let (title, href) = room_meta(c, &me, &room)?;
            let key = room.key();
            let rows = match &cursor {
                Some((at, id)) => db::rows(
                    c,
                    &format!(
                        "SELECT {MSG_COLS} {MSG_FROM} WHERE m.room = ?1 AND (m.at < ?2 OR (m.at = ?2 AND m.id < ?3))
                         ORDER BY m.at DESC, m.id DESC LIMIT ?4"
                    ),
                    params![key, at, id, n + 1],
                )?,
                None => db::rows(
                    c,
                    &format!(
                        "SELECT {MSG_COLS} {MSG_FROM} WHERE m.room = ?1 ORDER BY m.at DESC, m.id DESC LIMIT ?2"
                    ),
                    params![key, n + 1],
                )?,
            };
            let more = rows.len() as i64 > n;
            let mut items: Vec<Value> = rows
                .into_iter()
                .take(n as usize)
                .map(|r| shape(r, &me.id))
                .collect();
            let next = if more {
                items.last().map(|m| {
                    format!(
                        "{}|{}",
                        m["at"].as_str().unwrap_or(""),
                        m["id"].as_str().unwrap_or("")
                    )
                })
            } else {
                None
            };
            items.reverse();
            let other = match &room {
                Room::Dm(a, b) => {
                    let o = if me.id == *a { b } else { a };
                    db::row(
                        c,
                        "SELECT id, name, role, title, tone, last_seen_at FROM users WHERE id = ?1",
                        [o],
                    )?
                }
                _ => None,
            };
            Ok(json!({ "room": key, "title": title, "href": href, "user": other, "items": items, "next": next }))
        })
        .await?;
    Ok(Json(out))
}

#[derive(Deserialize)]
struct PostBody {
    #[serde(default)]
    body: String,
    reply_to: Option<String>,
    #[serde(default)]
    attachments: Vec<String>,
    /// Ids of people mentioned (the composer adds them); `@Name` in the text is found too.
    #[serde(default)]
    mentions: Vec<String>,
    /// For a thread: what it is about and where it lives (kept from the first message that gives them).
    title: Option<String>,
    href: Option<String>,
}

/// People mentioned with `@First` or `@First Last` in the text (case does not matter). A first name shared by two
/// people only counts when the full name is written.
pub fn find_mentions(body: &str, people: &[(String, String)]) -> Vec<String> {
    let lower = body.to_lowercase();
    let mut out: Vec<String> = Vec::new();
    let boundary = |s: &str, end: usize| {
        s[end..]
            .chars()
            .next()
            .map(|c| !c.is_alphanumeric())
            .unwrap_or(true)
    };
    for (i, _) in lower.match_indices('@') {
        let rest = &lower[i + 1..];
        // Longest full name first.
        let mut best: Option<(&str, usize)> = None;
        for (id, name) in people {
            let n = name.to_lowercase();
            if rest.starts_with(&n) && boundary(rest, n.len()) && best.map(|b| n.len() > b.1).unwrap_or(true) {
                best = Some((id, n.len()));
            }
        }
        if best.is_none() {
            let matches: Vec<&String> = people
                .iter()
                .filter(|(_, name)| {
                    let f = util::first_name(name).to_lowercase();
                    !f.is_empty() && rest.starts_with(&f) && boundary(rest, f.len())
                })
                .map(|(id, _)| id)
                .collect();
            if matches.len() == 1 {
                best = Some((matches[0], 0));
            }
        }
        if let Some((id, _)) = best {
            if !out.iter().any(|x| x == id) {
                out.push(id.to_string());
            }
        }
    }
    out
}

/// `POST /api/team/chat/rooms/{room}/messages` with `{ body, reply_to, attachments: [file ids], mentions, title, href }`.
async fn post_message(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(room): Path<String>,
    Json(b): Json<PostBody>,
) -> Result<Json<Value>> {
    let room = parse_room(&room)?;
    let body = b.body.trim().to_string();
    if body.chars().count() > MAX_BODY {
        return Err(invalid(format!(
            "Please keep a message under {MAX_BODY} characters."
        )));
    }
    if body.is_empty() && b.attachments.is_empty() {
        return Err(invalid("Please write a message first."));
    }
    if b.attachments.len() > MAX_ATTACHMENTS {
        return Err(invalid("Please attach at most 10 files to one message."));
    }
    let title = util::opt_text(b.title.as_deref(), 120, "title")?;
    let href = util::app_href(b.href.as_deref())?;
    let id = ids::new_id("msg");
    let me = user.clone();
    let cfg = state.cfg.clone();
    let mid = id.clone();
    let room2 = room.clone();
    let (msg, notices) = state
        .db
        .tx(move |tx| {
            check_access(tx, &me, &room2)?;
            let key = room2.key();
            if let Some(r) = &b.reply_to {
                let same: Option<String> = tx
                    .query_row("SELECT room FROM chat_messages WHERE id = ?1", [r], |x| x.get(0))
                    .optional()?;
                if same.as_deref() != Some(key.as_str()) {
                    return Err(invalid("That reply is to a message that is not in this conversation."));
                }
            }
            if let Room::Dm(a, bb) = &room2 {
                let other = if me.id == *a { bb } else { a };
                if auth::get_user(tx, other)?.is_some_and(|u| !u.can(Perm::UseTeam)) {
                    return Err(invalid("They can only look, so they would never see this message."));
                }
            }
            let mut files = Vec::new();
            for fid in &b.attachments {
                let f = hq_core::files::get(tx, &cfg, fid)?
                    .filter(|f| hq_core::files::may_read(&me, f))
                    .ok_or_else(|| invalid("One of the attached files could not be found. Please attach it again."))?;
                files.push(json!({ "id": f.id, "name": f.name, "mime": f.mime, "size": f.size, "url": f.url }));
            }
            // Who is mentioned: ids the composer sent (checked) plus @names in the text.
            let people: Vec<(String, String)> = {
                let mut st = tx.prepare("SELECT id, name FROM users WHERE disabled_at IS NULL")?;
                let v = st
                    .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
                    .collect::<rusqlite::Result<Vec<_>>>()?;
                v
            };
            let mut mentions = find_mentions(&body, &people);
            for m in &b.mentions {
                if people.iter().any(|(id, _)| id == m) && !mentions.contains(m) {
                    mentions.push(m.clone());
                }
            }
            // In a direct message only the two people can read it.
            if let Room::Dm(a, bb) = &room2 {
                mentions.retain(|m| m == a || m == bb);
            }
            // Only people who may open this conversation hear about it (a viewer is never sent a donor thread's note).
            mentions.retain(|m| match auth::get_user(tx, m) {
                Ok(Some(u)) => check_access(tx, &u, &room2).is_ok(),
                _ => false,
            });
            let now = time::now();
            tx.execute(
                "INSERT INTO chat_messages (id, room, user_id, body, mentions_json, attachments_json, reply_to, at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                params![
                    mid,
                    key,
                    me.id,
                    body,
                    db::json_text(&mentions)?,
                    db::json_text(&files)?,
                    b.reply_to,
                    now
                ],
            )?;
            if let Room::Thread(..) = &room2 {
                tx.execute(
                    "INSERT INTO team_threads (room, title, href, created_by, created_at) VALUES (?1, ?2, ?3, ?4, ?5)
                     ON CONFLICT(room) DO UPDATE SET title = COALESCE(team_threads.title, excluded.title),
                       href = COALESCE(team_threads.href, excluded.href)",
                    params![key, title, href, me.id, now],
                )?;
            }
            tx.execute(
                "INSERT INTO chat_reads (room, user_id, last_read_at) VALUES (?1, ?2, ?3)
                 ON CONFLICT(room, user_id) DO UPDATE SET last_read_at = excluded.last_read_at",
                params![key, me.id, now],
            )?;
            // Bell lines.
            let (room_title, room_href) = room_meta(tx, &me, &room2)?;
            let route = room_href.unwrap_or_else(|| format!("/team?room={key}"));
            let excerpt = if body.is_empty() { "Sent a file".to_string() } else { util::clip(&body, 140) };
            let mut notices: Vec<(String, Vec<String>)> = Vec::new();
            let mut told: Vec<String> = Vec::new();
            for m in mentions.iter().filter(|m| **m != me.id) {
                let mut n = Notice::new(
                    To::User(m.clone()),
                    "team",
                    &match &room2 {
                        Room::Dm(..) => format!("{} mentioned you", me.first_name()),
                        Room::General => format!("{} mentioned you in Everyone", me.first_name()),
                        Room::Thread(..) => format!("{} mentioned you in {}", me.first_name(), room_title),
                    },
                );
                n.body = Some(excerpt.clone());
                n.route = Some(route.clone());
                n.tone = Some("butter".into());
                notices.push(("mention".into(), hq_core::notify::write(tx, &n)?));
                told.push(m.clone());
            }
            if let Room::Dm(a, bb) = &room2 {
                let other = if me.id == *a { bb } else { a };
                if !told.contains(other) {
                    let mut n = Notice::new(
                        To::User(other.clone()),
                        "team",
                        &format!("New message from {}", me.first_name()),
                    );
                    n.body = Some(excerpt.clone());
                    n.route = Some(route.clone());
                    n.tone = Some("butter".into());
                    notices.push(("dm".into(), hq_core::notify::write(tx, &n)?));
                }
            }
            let row = db::row(tx, &format!("SELECT {MSG_COLS} {MSG_FROM} WHERE m.id = ?1"), [&mid])?
                .ok_or_else(|| hq_core::internal("message vanished after insert"))?;
            Ok((shape(row, &me.id), notices))
        })
        .await?;
    for (_, ids) in notices {
        if !ids.is_empty() {
            state
                .bus
                .publish("notify.new", json!({ "ids": ids, "kind": "team", "to": "user" }));
        }
    }
    state
        .bus
        .publish("team.chat.new", json!({ "room": room.key(), "id": id }));
    Ok(Json(msg))
}

#[derive(Deserialize)]
struct EditBody {
    #[serde(default)]
    body: String,
}

/// `PATCH /api/team/chat/messages/{id}` with `{ body }`: only your own message.
async fn edit(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
    Json(b): Json<EditBody>,
) -> Result<Json<Value>> {
    user.need(Perm::UseTeam)?;
    let body = b.body.trim().to_string();
    if body.is_empty() {
        return Err(invalid("Please write something, or delete the message instead."));
    }
    if body.chars().count() > MAX_BODY {
        return Err(invalid(format!(
            "Please keep a message under {MAX_BODY} characters."
        )));
    }
    let me = user.clone();
    let mid = id.clone();
    let (room, msg) = state
        .db
        .tx(move |tx| {
            let found: Option<(String, Option<String>, Option<String>)> = tx
                .query_row(
                    "SELECT room, user_id, deleted_at FROM chat_messages WHERE id = ?1",
                    [&mid],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .optional()?;
            let Some((room, owner, deleted)) = found else {
                return Err(not_found("message"));
            };
            let parsed = parse_room(&room)?;
            check_access(tx, &me, &parsed)?;
            if owner.as_deref() != Some(me.id.as_str()) {
                return Err(forbidden("You can only change your own messages."));
            }
            if deleted.is_some() {
                return Err(conflict("That message was deleted."));
            }
            tx.execute(
                "UPDATE chat_messages SET body = ?2, edited_at = ?3 WHERE id = ?1",
                params![mid, body, time::now()],
            )?;
            let row = db::row(tx, &format!("SELECT {MSG_COLS} {MSG_FROM} WHERE m.id = ?1"), [&mid])?
                .ok_or_else(|| not_found("message"))?;
            Ok((room, shape(row, &me.id)))
        })
        .await?;
    state.bus.publish(
        "team.chat.changed",
        json!({ "room": room, "id": id, "change": "edited" }),
    );
    Ok(Json(msg))
}

/// `DELETE /api/team/chat/messages/{id}`: your own message (owners and admins may remove anyone's). The words are
/// wiped; the place in the conversation stays as "This message was deleted".
async fn remove(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
) -> Result<Json<Value>> {
    user.need(Perm::UseTeam)?;
    let me = user.clone();
    let mid = id.clone();
    let (room, by_moderator, author) = state
        .db
        .tx(move |tx| {
            let found: Option<(String, Option<String>, Option<String>)> = tx
                .query_row(
                    "SELECT room, user_id, deleted_at FROM chat_messages WHERE id = ?1",
                    [&mid],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .optional()?;
            let Some((room, owner, deleted)) = found else {
                return Err(not_found("message"));
            };
            let parsed = parse_room(&room)?;
            check_access(tx, &me, &parsed)?;
            let mine = owner.as_deref() == Some(me.id.as_str());
            if !mine && !me.can(Perm::ManagePeople) {
                return Err(forbidden("You can only delete your own messages."));
            }
            if deleted.is_none() {
                tx.execute(
                    "UPDATE chat_messages SET body = '', attachments_json = '[]', mentions_json = '[]', deleted_at = ?2
                     WHERE id = ?1",
                    params![mid, time::now()],
                )?;
            }
            let author = match owner.filter(|_| !mine) {
                Some(o) => util::user_name(tx, &o)?,
                None => None,
            };
            Ok((room, !mine, author))
        })
        .await?;
    if by_moderator {
        audit::log(
            &state,
            Some(&user),
            "team.chat.removed",
            &format!(
                "{} removed a chat message from {}",
                user.first_name(),
                author.unwrap_or_else(|| "a former teammate".into())
            ),
            Some(("chat_message", &id)),
            json!({}),
        )
        .await?;
    }
    state.bus.publish(
        "team.chat.changed",
        json!({ "room": room, "id": id, "change": "deleted" }),
    );
    Ok(Json(json!({ "ok": true })))
}

/// `POST /api/team/chat/rooms/{room}/read`: everything in the room so far counts as read for me.
async fn mark_read(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(room): Path<String>,
) -> Result<Json<Value>> {
    let room = parse_room(&room)?;
    let me = user.clone();
    let seen = state
        .db
        .call(move |c| {
            check_access(c, &me, &room)?;
            c.execute(
                "INSERT INTO chat_reads (room, user_id, last_read_at) VALUES (?1, ?2, ?3)
                 ON CONFLICT(room, user_id) DO UPDATE SET last_read_at = excluded.last_read_at",
                params![room.key(), me.id, time::now()],
            )?;
            // A mention that has now been read is no longer new under the bell either.
            Ok(c.execute(
                "INSERT OR IGNORE INTO notification_reads (notification_id, user_id, read_at)
                 SELECT n.id, ?1, ?2 FROM notifications n WHERE n.user_id = ?1 AND n.route = ?3",
                params![me.id, time::now(), format!("/team?room={}", room.key())],
            )?)
        })
        .await?;
    if seen > 0 {
        state.bus.publish("notify.new", json!({ "ids": [], "kind": "team", "to": user.id }));
    }
    Ok(Json(json!({ "ok": true })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rooms_parse() {
        assert_eq!(parse_room("general").unwrap(), Room::General);
        let a = ids::new_id("usr");
        let b = ids::new_id("usr");
        let room = dm_room(&a, &b);
        assert!(matches!(parse_room(&room).unwrap(), Room::Dm(..)));
        // Unsorted ids, odd types and anything with quotes are refused.
        let (lo, hi) = if a < b { (&a, &b) } else { (&b, &a) };
        assert!(parse_room(&format!("dm:{hi}:{lo}")).is_err());
        assert!(parse_room("thread:flow:flw_01abc").is_ok());
        assert!(parse_room("thread:Flow:x").is_err());
        assert!(parse_room("thread:flow:x' OR 1=1 --").is_err());
        assert!(parse_room("dm:usr_x:usr_y").is_err());
        assert!(parse_room("everyone").is_err());
        assert!(parse_room("thread:flow").is_err());
    }

    #[test]
    fn mentions_are_found() {
        let people = vec![
            ("usr_1".to_string(), "Jane Doe".to_string()),
            ("usr_2".to_string(), "Casey Brooks".to_string()),
            ("usr_3".to_string(), "Casey Lin".to_string()),
            ("usr_4".to_string(), "Riley Chen".to_string()),
        ];
        assert_eq!(find_mentions("@jane can you look?", &people), vec!["usr_1"]);
        assert_eq!(find_mentions("@Jane Doe and @riley", &people), vec!["usr_1", "usr_4"]);
        // Two Caseys: only the full name counts.
        assert!(find_mentions("@casey hi", &people).is_empty());
        assert_eq!(find_mentions("@Casey Lin hi", &people), vec!["usr_3"]);
        // Part of a longer word is not a mention.
        assert!(find_mentions("@janet", &people).is_empty());
        assert!(find_mentions("email me at jane@example.org", &people).is_empty());
    }
}
