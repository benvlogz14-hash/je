//! The bell: short notices for one person, a role or everyone. Publishes `notify.new`.

use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::auth::{Perm, Role, User};
use crate::db;
use crate::error::Result;
use crate::ids;
use crate::state::AppState;
use crate::time;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub enum To {
    Everyone,
    User(String),
    Role(Role),
    /// Everyone whose role has this permission (one line per person). Use it for anything that quotes the inbox,
    /// donors or team chat, so a viewer's bell never shows what their role cannot open.
    Perm(Perm),
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Notice {
    pub to: To,
    /// money | inbox | automation | schedule | team | approval | problem | system
    pub kind: String,
    pub title: String,
    pub body: Option<String>,
    /// Where "Open" goes, e.g. `/inbox/con_...`.
    pub route: Option<String>,
    pub tone: Option<String>,
}

impl Notice {
    pub fn new(to: To, kind: &str, title: &str) -> Notice {
        Notice {
            to,
            kind: kind.to_string(),
            title: title.to_string(),
            body: None,
            route: None,
            tone: None,
        }
    }
}

/// Puts a line under the bell and publishes `notify.new` with `{ ids, kind, to }` (`to` is a user id, a role
/// name or `everyone`). Returns the notification ids (one per person for a role).
pub async fn send(state: &AppState, n: Notice) -> Result<Vec<String>> {
    let kind = n.kind.clone();
    let to_label = match &n.to {
        To::Everyone => "everyone".to_string(),
        To::User(id) => id.clone(),
        To::Role(r) => r.as_str().to_string(),
        To::Perm(p) => p.as_str().to_string(),
    };
    let ids = state.db.call(move |c| write(c, &n)).await?;
    if !ids.is_empty() {
        state.bus.publish(
            "notify.new",
            json!({ "ids": ids, "kind": kind, "to": to_label }),
        );
    }
    Ok(ids)
}

/// The same inside a transaction you hold (publish `notify.new` yourself after it commits).
pub fn write(c: &Connection, n: &Notice) -> Result<Vec<String>> {
    let targets: Vec<Option<String>> = match &n.to {
        To::Everyone => vec![None],
        To::User(id) => vec![Some(id.clone())],
        To::Role(r) => {
            let mut st =
                c.prepare("SELECT id FROM users WHERE role = ?1 AND disabled_at IS NULL")?;
            let v = st
                .query_map([r.as_str()], |row| row.get::<_, String>(0))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            v.into_iter().map(Some).collect()
        }
        To::Perm(p) => {
            let roles: Vec<&str> = Role::ALL
                .iter()
                .filter(|r| r.can(*p))
                .map(|r| r.as_str())
                .collect();
            let mut st = c.prepare("SELECT id, role FROM users WHERE disabled_at IS NULL ORDER BY id")?;
            let v = st
                .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            v.into_iter()
                .filter(|(_, role)| roles.contains(&role.as_str()))
                .map(|(id, _)| Some(id))
                .collect()
        }
    };
    let now = time::now();
    let mut out = Vec::new();
    for t in targets {
        let id = ids::new_id("ntf");
        c.execute(
            "INSERT INTO notifications (id, at, user_id, kind, title, body, route, tone)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            rusqlite::params![id, now, t, n.kind, n.title, n.body, n.route, n.tone],
        )?;
        out.push(id);
    }
    Ok(out)
}

/// The newest notices a person can see, with `read` 0 or 1.
pub fn list(c: &Connection, user: &User, limit: i64) -> Result<Vec<Value>> {
    db::rows(
        c,
        "SELECT n.id, n.at, n.kind, n.title, n.body, n.route, n.tone,
                CASE WHEN r.read_at IS NULL THEN 0 ELSE 1 END AS read
         FROM notifications n
         LEFT JOIN notification_reads r ON r.notification_id = n.id AND r.user_id = ?1
         WHERE n.user_id IS NULL OR n.user_id = ?1
         ORDER BY n.at DESC, n.id DESC LIMIT ?2",
        rusqlite::params![user.id, limit.clamp(1, 200)],
    )
}

pub fn unread_count(c: &Connection, user: &User) -> Result<i64> {
    db::one(
        c,
        "SELECT COUNT(*) FROM notifications n
         LEFT JOIN notification_reads r ON r.notification_id = n.id AND r.user_id = ?1
         WHERE (n.user_id IS NULL OR n.user_id = ?1) AND r.read_at IS NULL",
        [&user.id],
    )
}

/// Marks notices read for a person (all of them when `ids` is empty).
pub fn mark_read(c: &Connection, user: &User, ids: &[String]) -> Result<usize> {
    let now = time::now();
    if ids.is_empty() {
        return Ok(c.execute(
            "INSERT OR IGNORE INTO notification_reads (notification_id, user_id, read_at)
             SELECT n.id, ?1, ?2 FROM notifications n WHERE n.user_id IS NULL OR n.user_id = ?1",
            rusqlite::params![user.id, now],
        )?);
    }
    let mut n = 0;
    for id in ids {
        n += c.execute(
            "INSERT OR IGNORE INTO notification_reads (notification_id, user_id, read_at)
             SELECT n.id, ?2, ?3 FROM notifications n WHERE n.id = ?1 AND (n.user_id IS NULL OR n.user_id = ?2)",
            rusqlite::params![id, user.id, now],
        )?;
    }
    Ok(n)
}
