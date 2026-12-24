//! The module's own tables, the channel record and the activity log (what happened to each message and comment).

use hq_core::prelude::*;

pub const MIGRATIONS: &[(&str, &str)] = &[
    (
    "channels_001_log",
    "CREATE TABLE channels_log (
       id          TEXT PRIMARY KEY,
       channel_id  TEXT,
       contact_id  TEXT,
       comment_id  TEXT,                -- the platform's comment id (msg_comments.external_id)
       message_id  TEXT,                -- msg_messages.id
       kind        TEXT NOT NULL,       -- inbound | handled | unhandled | private_reply | public_reply | send | opt_out | opt_in | human | profile | echo | read | deleted
       status      TEXT NOT NULL,       -- ok | sent | blocked | failed | skipped | queued
       summary     TEXT NOT NULL,       -- plain English
       at          TEXT NOT NULL
     );
     CREATE INDEX channels_log_contact ON channels_log(contact_id, at);
     CREATE INDEX channels_log_comment ON channels_log(comment_id);
     CREATE INDEX channels_log_channel ON channels_log(channel_id, at);

     CREATE TABLE channels_oauth (
       state      TEXT PRIMARY KEY,
       kind       TEXT NOT NULL,        -- facebook | instagram
       user_id    TEXT NOT NULL,
       created_at TEXT NOT NULL
     );

     CREATE TABLE channels_deletions (
       code          TEXT PRIMARY KEY,
       external_user TEXT NOT NULL,
       status        TEXT NOT NULL,     -- done | nothing_found
       summary       TEXT NOT NULL,
       requested_at  TEXT NOT NULL,
       done_at       TEXT
     );

     CREATE TABLE channels_public_replies (
       id               TEXT PRIMARY KEY,
       channel_id       TEXT NOT NULL,
       post_external_id TEXT,
       comment_id       TEXT NOT NULL,
       text             TEXT NOT NULL,
       status           TEXT NOT NULL,  -- sent | skipped | failed
       reason           TEXT,
       at               TEXT NOT NULL
     );
     CREATE INDEX channels_pr_post ON channels_public_replies(post_external_id, at);",
    ),
    (
        "channels_002_deletions",
        "ALTER TABLE channels_deletions ADD COLUMN source TEXT;           -- meta | team
         ALTER TABLE channels_deletions ADD COLUMN requested_by TEXT;     -- users.id when the team did it
         CREATE INDEX channels_del_at ON channels_deletions(requested_at);",
    ),
    (
        "channels_003_poll",
        "CREATE TABLE channels_poll (
           channel_id          TEXT PRIMARY KEY,
           history_until       TEXT NOT NULL,   -- anything this old or older is history: no automations
           last_checked_at     TEXT,
           messages_ok_at      TEXT,
           comments_checked_at TEXT,
           comments_ok_at      TEXT,
           last_error          TEXT,            -- plain English
           next_try_at         TEXT,            -- set when Meta asks us to slow down
           backoff_minutes     INTEGER NOT NULL DEFAULT 0
         );
         -- Ids already taken in (or recognised as known), so a deleted person's messages are not fetched back.
         CREATE TABLE channels_seen (
           channel_id  TEXT NOT NULL,
           external_id TEXT NOT NULL,
           seen_at     TEXT NOT NULL,
           PRIMARY KEY (channel_id, external_id)
         );",
    ),
];

/// Adds `last_checked_at` and `check_error` (from the every-minute check) to an account's JSON.
pub fn add_check(c: &Connection, id: &str, v: &mut Value) -> Result<()> {
    let row = db::row(c, "SELECT last_checked_at, last_error, next_try_at FROM channels_poll WHERE channel_id = ?1", [id])?.unwrap_or(Value::Null);
    v["last_checked_at"] = row["last_checked_at"].clone();
    v["check_error"] = row["last_error"].clone();
    v["next_try_at"] = row["next_try_at"].clone();
    Ok(())
}

/// A connected account (a row of `msg_channels`). The token is never here: it lives in secrets.
#[derive(Clone, Debug, Serialize)]
pub struct Channel {
    pub id: String,
    pub kind: String,
    pub name: String,
    pub external_id: Option<String>,
    pub username: Option<String>,
    pub avatar_url: Option<String>,
    pub status: String,
    pub config: Value,
    pub last_error: Option<String>,
    pub connected_at: Option<String>,
}

impl Channel {
    fn from_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<Channel> {
        let cfg: String = r.get("config_json")?;
        Ok(Channel {
            id: r.get("id")?,
            kind: r.get("kind")?,
            name: r.get("name")?,
            external_id: r.get("external_id")?,
            username: r.get("username")?,
            avatar_url: r.get("avatar_url")?,
            status: r.get("status")?,
            config: serde_json::from_str(&cfg).unwrap_or_else(|_| json!({})),
            last_error: r.get("last_error")?,
            connected_at: r.get("connected_at")?,
        })
    }

    pub fn is_simulator(&self) -> bool {
        self.kind == "simulator"
    }

    /// "Instagram", "Facebook Messenger" or "the simulator", for messages people read.
    pub fn label(&self) -> &'static str {
        match self.kind.as_str() {
            "instagram" => "Instagram",
            "messenger" => "Facebook Messenger",
            "simulator" => "the phone simulator",
            _ => "this channel",
        }
    }

    pub fn cfg_str(&self, key: &str) -> Option<String> {
        self.config.get(key).and_then(|v| v.as_str()).map(|s| s.to_string())
    }

    /// Which API host this account talks to: `instagram` (Instagram Login) or `facebook` (Page token).
    pub fn api(&self) -> &str {
        self.config.get("api").and_then(|v| v.as_str()).unwrap_or("facebook")
    }

    /// The reply the contract fixes for `GET /api/channels`.
    pub fn public(&self) -> Value {
        json!({
            "id": self.id, "kind": self.kind, "name": self.name, "username": self.username,
            "avatar_url": self.avatar_url, "status": self.status, "last_error": self.last_error,
        })
    }
}

pub fn channel(c: &Connection, id: &str) -> Result<Option<Channel>> {
    Ok(c.query_row("SELECT * FROM msg_channels WHERE id = ?1", [id], Channel::from_row)
        .optional()?)
}

pub fn channel_by_external(c: &Connection, kinds: &[&str], external_id: &str) -> Result<Option<Channel>> {
    let mut st = c.prepare(
        "SELECT * FROM msg_channels WHERE external_id = ?1 AND status != 'disconnected' ORDER BY created_at",
    )?;
    let all = st
        .query_map([external_id], Channel::from_row)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(all.into_iter().find(|ch| kinds.contains(&ch.kind.as_str())))
}

pub fn channels(c: &Connection) -> Result<Vec<Channel>> {
    let mut st = c.prepare(
        "SELECT * FROM msg_channels ORDER BY CASE kind WHEN 'instagram' THEN 0 WHEN 'messenger' THEN 1 ELSE 2 END, created_at",
    )?;
    let v = st
        .query_map([], Channel::from_row)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(v)
}

pub fn simulator(c: &Connection) -> Result<Option<Channel>> {
    Ok(c.query_row(
        "SELECT * FROM msg_channels WHERE kind = 'simulator' ORDER BY created_at LIMIT 1",
        [],
        Channel::from_row,
    )
    .optional()?)
}

pub fn set_config(c: &Connection, id: &str, cfg: &Value) -> Result<()> {
    c.execute(
        "UPDATE msg_channels SET config_json = ?2 WHERE id = ?1",
        params![id, serde_json::to_string(cfg)?],
    )?;
    Ok(())
}

pub fn set_status(c: &Connection, id: &str, status: &str, error: Option<&str>) -> Result<()> {
    c.execute(
        "UPDATE msg_channels SET status = ?2, last_error = ?3 WHERE id = ?1",
        params![id, status, error],
    )?;
    Ok(())
}

/// One line in the activity log.
#[derive(Default)]
pub struct Line<'a> {
    pub channel_id: Option<&'a str>,
    pub contact_id: Option<&'a str>,
    pub comment_id: Option<&'a str>,
    pub message_id: Option<&'a str>,
    pub kind: &'a str,
    pub status: &'a str,
    pub summary: &'a str,
}

pub fn log(c: &Connection, l: Line<'_>) -> Result<String> {
    let id = ids::new_id("chl");
    c.execute(
        "INSERT INTO channels_log (id, channel_id, contact_id, comment_id, message_id, kind, status, summary, at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
        params![id, l.channel_id, l.contact_id, l.comment_id, l.message_id, l.kind, l.status, l.summary, time::now()],
    )?;
    Ok(id)
}

/// Shortens text to `max` characters (on a character boundary), adding "..." when it was cut.
pub fn clip(s: &str, max: usize) -> String {
    if s.chars().count() <= max {
        return s.to_string();
    }
    let keep: String = s.chars().take(max.saturating_sub(3)).collect();
    format!("{}...", keep.trim_end())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clip_counts_characters() {
        assert_eq!(clip("hello", 10), "hello");
        assert_eq!(clip("hello world", 8), "hello...");
        assert_eq!(clip("ééééé", 4), "é...");
    }
}
