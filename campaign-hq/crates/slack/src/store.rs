//! The module's own tables: picked channels, their messages, the Slack people named in them, what each person has
//! read, and the little memories that stop anything happening twice.

use std::collections::HashMap;

use hq_core::auth::{self, User};
use hq_core::prelude::*;

use crate::text::{self, Names};

pub const MIGRATIONS: &[(&str, &str)] = &[(
    "slack_001_rooms",
    "CREATE TABLE sl_channels (
       id              TEXT PRIMARY KEY,         -- Slack's channel id
       name            TEXT NOT NULL,
       private         INTEGER NOT NULL DEFAULT 0,
       audience        TEXT NOT NULL CHECK (audience IN ('team','leads')),
       sample          INTEGER NOT NULL DEFAULT 0,
       picked_at       TEXT NOT NULL,
       picked_ts       TEXT NOT NULL,            -- unread counts from here until a person opens the room
       last_ts         TEXT,                     -- the newest message caught up to
       synced_at       TEXT,
       backfill_cursor TEXT,                     -- where to carry on reading older messages
       backfill_oldest TEXT,
       error           TEXT
     );
     CREATE TABLE sl_messages (
       id             TEXT PRIMARY KEY,
       channel        TEXT NOT NULL,
       ts             TEXT,                      -- Slack's id of the message; none until Slack has it
       sort           TEXT NOT NULL,
       thread_ts      TEXT,
       slack_user     TEXT,
       user_id        TEXT,                      -- the Campaign HQ person who wrote it here
       name           TEXT NOT NULL DEFAULT '',  -- for apps that post under a name of their own
       text           TEXT NOT NULL DEFAULT '',  -- as Slack has it (mrkdwn)
       files_json     TEXT NOT NULL DEFAULT '[]',
       reactions_json TEXT NOT NULL DEFAULT '{}',
       client_id      TEXT,
       status         TEXT NOT NULL DEFAULT 'ok' CHECK (status IN ('ok','sending','failed')),
       error          TEXT,
       at             TEXT NOT NULL,
       edited_at      TEXT,
       deleted_at     TEXT
     );
     CREATE UNIQUE INDEX sl_m_ts ON sl_messages(channel, ts) WHERE ts IS NOT NULL;
     CREATE UNIQUE INDEX sl_m_client ON sl_messages(user_id, client_id) WHERE client_id IS NOT NULL;
     CREATE INDEX sl_m_room ON sl_messages(channel, sort);
     CREATE TABLE sl_reacts (message_id TEXT NOT NULL, name TEXT NOT NULL, user_id TEXT NOT NULL, PRIMARY KEY (message_id, name, user_id));
     CREATE TABLE sl_users (id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT, bot INTEGER NOT NULL DEFAULT 0, fetched_at TEXT NOT NULL);
     CREATE TABLE sl_reads (channel TEXT NOT NULL, user_id TEXT NOT NULL, last_sort TEXT NOT NULL, PRIMARY KEY (channel, user_id));
     CREATE TABLE sl_seen (id TEXT PRIMARY KEY, at TEXT NOT NULL);    -- Slack events already handled
     CREATE TABLE sl_posted (key TEXT PRIMARY KEY, at TEXT NOT NULL); -- things already posted or rung",
)];

#[derive(Clone, Debug, Default, Serialize)]
pub struct Channel {
    pub id: String,
    pub name: String,
    pub private: bool,
    pub audience: String,
    pub sample: bool,
    pub picked_ts: String,
    pub last_ts: Option<String>,
    pub synced_at: Option<String>,
    pub backfill_cursor: Option<String>,
    pub backfill_oldest: Option<String>,
    pub error: Option<String>,
}

const CH_COLS: &str = "id, name, private, audience, sample, picked_ts, last_ts, synced_at, backfill_cursor, backfill_oldest, error";

fn channel_row(r: &rusqlite::Row) -> rusqlite::Result<Channel> {
    Ok(Channel {
        id: r.get(0)?,
        name: r.get(1)?,
        private: r.get::<_, i64>(2)? != 0,
        audience: r.get(3)?,
        sample: r.get::<_, i64>(4)? != 0,
        picked_ts: r.get(5)?,
        last_ts: r.get(6)?,
        synced_at: r.get(7)?,
        backfill_cursor: r.get(8)?,
        backfill_oldest: r.get(9)?,
        error: r.get(10)?,
    })
}

/// The picked channels of the world we are in (sample or real), by name.
pub fn channels(c: &Connection, sample: bool) -> Result<Vec<Channel>> {
    let mut st = c.prepare(&format!("SELECT {CH_COLS} FROM sl_channels WHERE sample = ?1 ORDER BY name COLLATE NOCASE, id"))?;
    let v = st.query_map([sample as i64], channel_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(v)
}

pub fn channel(c: &Connection, id: &str) -> Result<Option<Channel>> {
    Ok(c.query_row(&format!("SELECT {CH_COLS} FROM sl_channels WHERE id = ?1"), [id], channel_row).optional()?)
}

/// May this person see this channel at all? The one rule every door asks.
pub fn may_see(user: &User, ch: &Channel) -> bool {
    user.can(Perm::UseTeam)
        && match ch.audience.as_str() {
            "team" => true,
            _ => matches!(user.role, Role::Owner | Role::Admin | Role::Staff),
        }
}

/// The channel, when this person may see it. A hidden one looks exactly like one that does not exist.
pub fn open_channel(c: &Connection, user: &User, id: &str, sample: bool) -> Result<Channel> {
    user.need(Perm::UseTeam)?;
    channel(c, id)?.filter(|ch| ch.sample == sample && may_see(user, ch)).ok_or_else(|| not_found("conversation"))
}

/// Everything about a channel goes, including the bell lines that quote it.
pub fn drop_channel(c: &Connection, id: &str) -> Result<()> {
    c.execute("DELETE FROM sl_reacts WHERE message_id IN (SELECT id FROM sl_messages WHERE channel = ?1)", [id])?;
    c.execute("DELETE FROM sl_messages WHERE channel = ?1", [id])?;
    c.execute("DELETE FROM sl_reads WHERE channel = ?1", [id])?;
    c.execute("DELETE FROM sl_channels WHERE id = ?1", [id])?;
    c.execute("DELETE FROM notifications WHERE route = ?1", [format!("/team?room=slack:{id}")])?;
    Ok(())
}

// ------------------------------------------------------------------------------------------------- time

/// The moment a Slack `ts` stands for.
pub fn ts_time(ts: &str) -> String {
    let secs: i64 = ts.split('.').next().and_then(|s| s.parse().ok()).unwrap_or(0);
    hq_core::chrono::DateTime::from_timestamp(secs, 0).map(time::fmt).unwrap_or_else(time::now)
}

/// A `ts` for a moment (seconds, a dot, six digits: they sort as text).
pub fn ts_at(secs: i64, micros: u32) -> String {
    format!("{secs:010}.{micros:06}")
}

pub fn ts_now() -> String {
    let n = time::now_utc();
    ts_at(n.timestamp(), n.timestamp_subsec_micros().min(999_999))
}

/// Where a message not yet in Slack sits: after everything already there, whatever this computer's clock says.
pub fn next_sort(c: &Connection, channel: &str) -> Result<String> {
    let last: Option<String> = c.query_row("SELECT MAX(sort) FROM sl_messages WHERE channel = ?1", [channel], |r| r.get(0))?;
    let now = ts_now();
    Ok(match last {
        Some(l) if l >= now => {
            let (s, m) = l.split_once('.').unwrap_or((&l, "0"));
            let (s, m): (i64, u32) = (s.parse().unwrap_or(0), m.parse().unwrap_or(0));
            if m >= 999_999 { ts_at(s + 1, 0) } else { ts_at(s, m + 1) }
        }
        _ => now,
    })
}

/// Slack ids are capitals and digits; anything else is refused before it reaches a query or an address.
pub fn slack_id(s: &str) -> bool {
    (2..=40).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_uppercase() || b.is_ascii_digit())
}

pub fn good_ts(s: &str) -> bool {
    s.len() <= 24 && s.split_once('.').is_some_and(|(a, b)| !a.is_empty() && !b.is_empty() && a.bytes().chain(b.bytes()).all(|c| c.is_ascii_digit()))
}

// ------------------------------------------------------------------------------------------------- messages

/// A message as Slack sends it (history, events and replies share the shape).
#[derive(Clone, Debug, Default)]
pub struct Incoming {
    pub ts: String,
    pub thread_ts: Option<String>,
    pub user: Option<String>,
    pub bot_id: Option<String>,
    pub name: String,
    pub text: String,
    pub files: Vec<Value>,
    pub reactions: Option<Value>,
    /// Our own id, carried in the message's metadata.
    pub hq_id: Option<String>,
    pub edited: bool,
    pub reply_count: i64,
    pub latest_reply: Option<String>,
}

fn cut(v: &Value, n: usize) -> String {
    v.as_str().unwrap_or("").chars().take(n).collect()
}

/// Reads one Slack message. `None` for the ones that are not someone saying something (joins, topic changes...).
pub fn incoming(m: &Value) -> Option<Incoming> {
    let sub = m["subtype"].as_str().unwrap_or("");
    if !matches!(sub, "" | "bot_message" | "file_share" | "thread_broadcast" | "me_message") {
        return None;
    }
    let ts = m["ts"].as_str().filter(|t| good_ts(t))?.to_string();
    let files = m["files"]
        .as_array()
        .map(|a| {
            a.iter()
                .filter(|f| f["mode"] != "tombstone" && f["url_private"].is_string())
                .take(10)
                .map(|f| json!({ "name": cut(&f["name"], 120), "mime": cut(&f["mimetype"], 80), "size": f["size"].as_i64().unwrap_or(0), "url": cut(&f["url_private"], 1000) }))
                .collect()
        })
        .unwrap_or_default();
    let reactions = m["reactions"].as_array().map(|a| {
        let mut map = serde_json::Map::new();
        for r in a.iter().take(30) {
            let users: Vec<&str> = r["users"].as_array().map(|u| u.iter().filter_map(|x| x.as_str()).take(200).collect()).unwrap_or_default();
            map.insert(cut(&r["name"], 60), json!(users));
        }
        Value::Object(map)
    });
    let user = m["user"].as_str().filter(|u| slack_id(u)).map(str::to_string);
    let mut name = cut(&m["username"], 80);
    if name.is_empty() && user.is_none() {
        name = cut(&m["bot_profile"]["name"], 80);
    }
    let meta = &m["metadata"];
    Some(Incoming {
        thread_ts: m["thread_ts"].as_str().filter(|t| good_ts(t) && *t != ts).map(str::to_string),
        user,
        bot_id: m["bot_id"].as_str().map(str::to_string),
        name,
        text: cut(&m["text"], text::MAX_TEXT),
        files,
        reactions,
        hq_id: (meta["event_type"] == "campaign_hq_message").then(|| cut(&meta["event_payload"]["id"], 40)).filter(|s| !s.is_empty()),
        edited: m["edited"].is_object(),
        reply_count: m["reply_count"].as_i64().unwrap_or(0),
        latest_reply: m["latest_reply"].as_str().filter(|t| good_ts(t)).map(str::to_string),
        ts,
    })
}

/// Puts a Slack message into its channel, once. A message written here comes back from Slack: it is matched by its
/// Slack id, then by our own id in the metadata, then (from our app, while it is still on its way) by its words,
/// so it is never shown twice. Returns true when it is new.
pub fn upsert(c: &Connection, channel: &str, m: &Incoming, our_bot: &str) -> Result<bool> {
    let files = serde_json::to_string(&m.files)?;
    let ours = m.bot_id.as_deref() == Some(our_bot) && !our_bot.is_empty();
    let mut row: Option<(String, Option<String>)> = None;
    if let Some(id) = &m.hq_id {
        row = c
            .query_row("SELECT id, ts FROM sl_messages WHERE id = ?1 AND channel = ?2", params![id, channel], |r| Ok((r.get(0)?, r.get(1)?)))
            .optional()?;
    }
    if row.is_none() {
        row = c
            .query_row("SELECT id, ts FROM sl_messages WHERE channel = ?1 AND ts = ?2", params![channel, m.ts], |r| Ok((r.get(0)?, r.get(1)?)))
            .optional()?;
    }
    if row.is_none() && ours {
        row = c
            .query_row(
                "SELECT id, ts FROM sl_messages WHERE channel = ?1 AND ts IS NULL AND status <> 'ok' AND text = ?2 ORDER BY sort LIMIT 1",
                params![channel, m.text],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
    }
    let edited = m.edited.then(time::now);
    if let Some((id, ts)) = row {
        if ts.as_deref() != Some(m.ts.as_str()) {
            c.execute("DELETE FROM sl_messages WHERE channel = ?1 AND ts = ?2 AND id <> ?3", params![channel, m.ts, id])?;
        }
        // A message deleted here stays deleted.
        c.execute(
            "UPDATE sl_messages SET ts = ?2, sort = ?2, at = ?3, status = 'ok', error = NULL,
               text = CASE WHEN deleted_at IS NULL THEN ?4 ELSE '' END,
               files_json = CASE WHEN deleted_at IS NULL THEN ?5 ELSE '[]' END,
               edited_at = CASE WHEN ?6 IS NULL THEN edited_at WHEN edited_at IS NULL OR text <> ?4 THEN ?6 ELSE edited_at END,
               thread_ts = COALESCE(?7, thread_ts), slack_user = COALESCE(?8, slack_user)
             WHERE id = ?1",
            params![id, m.ts, ts_time(&m.ts), m.text, files, edited, m.thread_ts, m.user],
        )?;
        if let Some(r) = &m.reactions {
            c.execute("UPDATE sl_messages SET reactions_json = ?2 WHERE id = ?1", params![id, r.to_string()])?;
        }
        return Ok(false);
    }
    c.execute(
        "INSERT INTO sl_messages (id, channel, ts, sort, thread_ts, slack_user, name, text, files_json, reactions_json, at, edited_at)
         VALUES (?1, ?2, ?3, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
        params![
            ids::new_id("slm"),
            channel,
            m.ts,
            m.thread_ts,
            m.user,
            m.name,
            m.text,
            files,
            m.reactions.clone().unwrap_or_else(|| json!({})).to_string(),
            ts_time(&m.ts),
            edited
        ],
    )?;
    Ok(true)
}

/// The words and files are wiped; the place stays as "This message was deleted".
pub fn delete_ts(c: &Connection, channel: &str, ts: &str) -> Result<()> {
    c.execute(
        "UPDATE sl_messages SET text = '', files_json = '[]', reactions_json = '{}', deleted_at = ?3
         WHERE channel = ?1 AND ts = ?2 AND deleted_at IS NULL",
        params![channel, ts, time::now()],
    )?;
    Ok(())
}

pub fn names(c: &Connection) -> Result<Names> {
    let mut n = Names::default();
    let mut st = c.prepare("SELECT id, name FROM sl_users")?;
    for r in st.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))? {
        let (id, name) = r?;
        n.users.insert(id, name);
    }
    let mut st = c.prepare("SELECT id, name FROM sl_channels")?;
    for r in st.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))? {
        let (id, name) = r?;
        n.channels.insert(id, name);
    }
    Ok(n)
}

/// Remembers a key once. True the first time.
pub fn once(c: &Connection, table: &'static str, key: &str) -> Result<bool> {
    let sql = match table {
        "sl_seen" => "INSERT OR IGNORE INTO sl_seen (id, at) VALUES (?1, ?2)",
        _ => "INSERT OR IGNORE INTO sl_posted (key, at) VALUES (?1, ?2)",
    };
    Ok(c.execute(sql, params![key, time::now()])? > 0)
}

pub const MSG_COLS: &str = "id, channel, ts, sort, thread_ts, slack_user, user_id, name, text, files_json, reactions_json, status, error, at, edited_at, deleted_at, client_id";

/// What one person sees of the messages in `rows` (from `db::rows` with `MSG_COLS`).
pub struct Shaper {
    names: Names,
    people: HashMap<String, (String, String)>,
    me: User,
    my_slack: Option<String>,
    our_bot_user: String,
}

impl Shaper {
    pub fn new(c: &Connection, me: &User, our_bot_user: &str) -> Result<Shaper> {
        let mut people = HashMap::new();
        for u in auth::list_users(c)? {
            people.insert(u.id.clone(), (u.name.clone(), u.tone.clone()));
        }
        let my_slack = c.query_row("SELECT id FROM sl_users WHERE lower(email) = lower(?1) AND bot = 0", [&me.email], |r| r.get(0)).optional()?;
        Ok(Shaper { names: names(c)?, people, me: me.clone(), my_slack, our_bot_user: our_bot_user.to_string() })
    }

    fn author(&self, r: &Value) -> (String, String) {
        if let Some((name, tone)) = r["user_id"].as_str().and_then(|u| self.people.get(u)) {
            return (name.clone(), tone.clone());
        }
        let slack = r["slack_user"].as_str().unwrap_or("");
        let posted = r["name"].as_str().unwrap_or("");
        let name = if !posted.is_empty() {
            posted.to_string()
        } else {
            self.names.users.get(slack).cloned().unwrap_or_else(|| "Someone in Slack".into())
        };
        (name, "slate".into())
    }

    pub fn words(&self, r: &Value) -> String {
        text::plain(r["text"].as_str().unwrap_or(""), &self.names)
    }

    pub fn shape(&self, c: &Connection, r: &Value) -> Result<Value> {
        let id = r["id"].as_str().unwrap_or_default();
        let deleted = !r["deleted_at"].is_null();
        let mine = r["user_id"].as_str() == Some(self.me.id.as_str())
            || (r["user_id"].is_null() && self.my_slack.is_some() && r["slack_user"].as_str() == self.my_slack.as_deref());
        let hq_mine = r["user_id"].as_str() == Some(self.me.id.as_str());
        let (name, tone) = self.author(r);
        let body = if deleted { String::new() } else { self.words(r) };
        let parts = if deleted { Vec::new() } else { text::parse(r["text"].as_str().unwrap_or(""), &self.names) };
        // `rows` hands back `files_json` as `files`.
        let files: Vec<Value> = r["files"]
            .as_array()
            .map(|a| {
                a.iter()
                    .enumerate()
                    .map(|(n, f)| json!({ "id": format!("{id}-{n}"), "name": f["name"], "mime": f["mime"], "size": f["size"], "url": format!("/api/slack/files/{id}/{n}") }))
                    .collect()
            })
            .unwrap_or_default();
        let mut reactions = Vec::new();
        if !deleted {
            let mut here: HashMap<String, Vec<String>> = HashMap::new();
            let mut st = c.prepare_cached("SELECT name, user_id FROM sl_reacts WHERE message_id = ?1")?;
            for x in st.query_map([id], |x| Ok((x.get::<_, String>(0)?, x.get::<_, String>(1)?)))? {
                let (n, u) = x?;
                here.entry(n).or_default().push(u);
            }
            let slack = r["reactions"].as_object().cloned().unwrap_or_default();
            let mut keys: Vec<String> = slack.keys().cloned().chain(here.keys().cloned()).collect();
            keys.sort();
            keys.dedup();
            for k in keys {
                // Our app's one reaction in Slack stands for the people here, who are counted one by one.
                let there = slack.get(&k).and_then(|v| v.as_array()).map(|a| a.iter().filter(|u| u.as_str() != Some(self.our_bot_user.as_str()) || self.our_bot_user.is_empty()).count()).unwrap_or(0);
                let mine_here = here.get(&k).is_some_and(|v| v.contains(&self.me.id));
                let count = there + here.get(&k).map(Vec::len).unwrap_or(0);
                if count > 0 {
                    reactions.push(json!({ "name": k, "emoji": text::emoji(&k).map(str::to_string).unwrap_or_else(|| format!(":{k}:")), "count": count, "mine": mine_here }));
                }
            }
        }
        let reply = match r["thread_ts"].as_str() {
            Some(t) => {
                let p = db::row(c, &format!("SELECT {MSG_COLS} FROM sl_messages WHERE channel = ?1 AND ts = ?2"), params![r["channel"].as_str(), t])?;
                p.map(|p| {
                    let gone = !p["deleted_at"].is_null();
                    let quoted = if gone { "This message was deleted".to_string() } else { self.words(&p) };
                    json!({ "id": p["id"], "user_name": self.author(&p).0, "text": quoted.chars().take(120).collect::<String>(), "deleted": gone })
                })
            }
            None => None,
        };
        let ok = r["status"] == "ok";
        Ok(json!({
            "id": id, "room": format!("slack:{}", r["channel"].as_str().unwrap_or("")), "slack": true,
            "user_id": r["user_id"], "user_name": name, "user_tone": tone,
            "body": body, "parts": parts, "at": r["at"], "edited_at": r["edited_at"], "deleted": deleted,
            "mine": mine, "reply": reply, "attachments": files, "mentions": [], "reactions": reactions,
            "status": r["status"], "error": r["error"],
            "can_edit": ok && !deleted && hq_mine,
            "can_delete": !deleted && !r["user_id"].is_null() && (hq_mine || self.me.can(Perm::ManagePeople)),
        }))
    }
}
