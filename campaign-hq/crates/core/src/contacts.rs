//! The people we message (`msg_contacts`), their tags and fields, and Meta's 24 hour window.

use chrono::{DateTime, Duration, Utc};
use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::error::{internal, invalid, Result};
use crate::ids;
use crate::time;

/// Meta's standard messaging window after the person's last message.
pub const WINDOW_HOURS: i64 = 24;
/// The human-agent allowance (a teammate's own reply) and the private-reply limit for comments.
pub const HUMAN_WINDOW_DAYS: i64 = 7;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Contact {
    pub id: String,
    pub channel_id: String,
    pub external_id: String,
    pub name: Option<String>,
    pub username: Option<String>,
    pub avatar_url: Option<String>,
    pub email: Option<String>,
    pub phone: Option<String>,
    pub zip: Option<String>,
    pub is_follower: Option<bool>,
    pub follower_count: Option<i64>,
    pub fields: Value,
    pub source: Option<String>,
    pub first_seen_at: String,
    pub last_inbound_at: Option<String>,
    pub last_outbound_at: Option<String>,
    pub last_message_at: Option<String>,
    pub last_message_text: Option<String>,
    pub last_message_dir: Option<String>,
    pub unread: i64,
    pub status: String,
    pub snoozed_until: Option<String>,
    pub assigned_to: Option<String>,
    pub automation_paused_until: Option<String>,
    pub opted_out_at: Option<String>,
    pub blocked_at: Option<String>,
    pub disclosed_at: Option<String>,
    pub donor_id: Option<String>,
    pub donated_cents: i64,
    pub notes: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

impl Contact {
    pub fn from_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<Contact> {
        let fields: String = r.get("fields_json")?;
        Ok(Contact {
            id: r.get("id")?,
            channel_id: r.get("channel_id")?,
            external_id: r.get("external_id")?,
            name: r.get("name")?,
            username: r.get("username")?,
            avatar_url: r.get("avatar_url")?,
            email: r.get("email")?,
            phone: r.get("phone")?,
            zip: r.get("zip")?,
            is_follower: r.get::<_, Option<i64>>("is_follower")?.map(|v| v != 0),
            follower_count: r.get("follower_count")?,
            fields: serde_json::from_str(&fields).unwrap_or_else(|_| Value::Object(Map::new())),
            source: r.get("source")?,
            first_seen_at: r.get("first_seen_at")?,
            last_inbound_at: r.get("last_inbound_at")?,
            last_outbound_at: r.get("last_outbound_at")?,
            last_message_at: r.get("last_message_at")?,
            last_message_text: r.get("last_message_text")?,
            last_message_dir: r.get("last_message_dir")?,
            unread: r.get("unread")?,
            status: r.get("status")?,
            snoozed_until: r.get("snoozed_until")?,
            assigned_to: r.get("assigned_to")?,
            automation_paused_until: r.get("automation_paused_until")?,
            opted_out_at: r.get("opted_out_at")?,
            blocked_at: r.get("blocked_at")?,
            disclosed_at: r.get("disclosed_at")?,
            donor_id: r.get("donor_id")?,
            donated_cents: r.get("donated_cents")?,
            notes: r.get("notes")?,
            created_at: r.get("created_at")?,
            updated_at: r.get("updated_at")?,
        })
    }

    /// The name to show: the name, else `@username`, else "Someone".
    pub fn display_name(&self) -> String {
        if let Some(n) = self.name.as_deref().filter(|s| !s.trim().is_empty()) {
            return n.to_string();
        }
        if let Some(u) = self.username.as_deref().filter(|s| !s.trim().is_empty()) {
            return format!("@{u}");
        }
        "Someone".into()
    }

    pub fn first_name(&self) -> Option<String> {
        self.name
            .as_deref()
            .and_then(|n| n.split_whitespace().next())
            .map(|s| s.to_string())
    }

    /// Is automation paused for this person (a teammate took over) at `now`?
    pub fn automation_paused(&self, now: DateTime<Utc>) -> bool {
        self.automation_paused_until
            .as_deref()
            .and_then(time::parse)
            .map(|t| t > now)
            .unwrap_or(false)
    }
}

pub fn get(c: &Connection, id: &str) -> Result<Option<Contact>> {
    Ok(c.query_row(
        "SELECT * FROM msg_contacts WHERE id = ?1",
        [id],
        Contact::from_row,
    )
    .optional()?)
}

pub fn by_external(c: &Connection, channel_id: &str, external_id: &str) -> Result<Option<Contact>> {
    Ok(c.query_row(
        "SELECT * FROM msg_contacts WHERE channel_id = ?1 AND external_id = ?2",
        [channel_id, external_id],
        Contact::from_row,
    )
    .optional()?)
}

/// What we know about a person when they first write (or when a profile lookup comes back).
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct ContactSeed {
    pub name: Option<String>,
    pub username: Option<String>,
    pub avatar_url: Option<String>,
    pub is_follower: Option<bool>,
    pub follower_count: Option<i64>,
    /// How they first arrived: `comment:<post>` | `keyword:<word>` | `ref:<ref>` | `story` | `dm` | `import`.
    pub source: Option<String>,
}

/// Finds or creates the contact for a platform user. Known values are filled in where we had none (a newer
/// name, username or avatar replaces the old one). Returns the contact and whether it is new.
pub fn upsert_external(
    c: &Connection,
    channel_id: &str,
    external_id: &str,
    seed: ContactSeed,
) -> Result<(Contact, bool)> {
    let now = time::now();
    if let Some(existing) = by_external(c, channel_id, external_id)? {
        c.execute(
            "UPDATE msg_contacts SET
               name = COALESCE(?2, name), username = COALESCE(?3, username), avatar_url = COALESCE(?4, avatar_url),
               is_follower = COALESCE(?5, is_follower), follower_count = COALESCE(?6, follower_count),
               updated_at = ?7
             WHERE id = ?1",
            rusqlite::params![
                existing.id,
                seed.name.filter(|s| !s.trim().is_empty()),
                seed.username.filter(|s| !s.trim().is_empty()),
                seed.avatar_url,
                seed.is_follower.map(|b| b as i64),
                seed.follower_count,
                now
            ],
        )?;
        let fresh = get(c, &existing.id)?.ok_or_else(|| internal("contact vanished"))?;
        return Ok((fresh, false));
    }
    let id = ids::new_id("con");
    c.execute(
        "INSERT INTO msg_contacts (id, channel_id, external_id, name, username, avatar_url, is_follower,
           follower_count, source, first_seen_at, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10, ?10)",
        rusqlite::params![
            id,
            channel_id,
            external_id,
            seed.name,
            seed.username,
            seed.avatar_url,
            seed.is_follower.map(|b| b as i64),
            seed.follower_count,
            seed.source,
            now
        ],
    )?;
    let fresh = get(c, &id)?.ok_or_else(|| internal("contact vanished"))?;
    Ok((fresh, true))
}

/// Finds a tag by name (any case) or creates it. Returns the tag id.
pub fn ensure_tag(c: &Connection, name: &str) -> Result<String> {
    let name = name.trim();
    if name.is_empty() {
        return Err(invalid("A tag needs a name."));
    }
    if name.chars().count() > 60 {
        return Err(invalid("Please keep tag names under 60 characters."));
    }
    if let Some(id) = c
        .query_row("SELECT id FROM msg_tags WHERE name = ?1", [name], |r| {
            r.get::<_, String>(0)
        })
        .optional()?
    {
        return Ok(id);
    }
    let id = ids::new_id("tag");
    c.execute(
        "INSERT INTO msg_tags (id, name, created_at) VALUES (?1, ?2, ?3)",
        rusqlite::params![id, name, time::now()],
    )?;
    Ok(id)
}

/// Tags a person (creating the tag when needed). `by` is a user id, `flow:<id>` or `import`.
/// Returns true when the tag was new for them.
pub fn add_tag(c: &Connection, contact_id: &str, tag_name: &str, by: &str) -> Result<bool> {
    let tag = ensure_tag(c, tag_name)?;
    Ok(c.execute(
        "INSERT OR IGNORE INTO msg_contact_tags (contact_id, tag_id, at, by) VALUES (?1, ?2, ?3, ?4)",
        rusqlite::params![contact_id, tag, time::now(), by],
    )? == 1)
}

/// Removes a tag from a person. Returns true when they had it.
pub fn remove_tag(c: &Connection, contact_id: &str, tag_name: &str) -> Result<bool> {
    Ok(c.execute(
        "DELETE FROM msg_contact_tags WHERE contact_id = ?1
           AND tag_id IN (SELECT id FROM msg_tags WHERE name = ?2)",
        rusqlite::params![contact_id, tag_name.trim()],
    )? > 0)
}

/// A person's tag names, A to Z.
pub fn tags(c: &Connection, contact_id: &str) -> Result<Vec<String>> {
    let mut st = c.prepare(
        "SELECT t.name FROM msg_contact_tags ct JOIN msg_tags t ON t.id = ct.tag_id
         WHERE ct.contact_id = ?1 ORDER BY t.name COLLATE NOCASE",
    )?;
    let v = st
        .query_map([contact_id], |r| r.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(v)
}

/// Sets a value. `email`, `phone`, `zip` and `name` go to their own columns, anything else to `fields_json`.
/// A null (or empty text) value clears it. Field keys are lower-case letters, digits and underscores.
pub fn set_field(c: &Connection, contact_id: &str, key: &str, value: &Value) -> Result<()> {
    let key = key.trim();
    let text = match value {
        Value::Null => None,
        Value::String(s) if s.trim().is_empty() => None,
        Value::String(s) => Some(s.trim().to_string()),
        other => Some(other.to_string()),
    };
    let now = time::now();
    match key {
        "email" | "phone" | "zip" | "name" => {
            let sql = format!("UPDATE msg_contacts SET {key} = ?2, updated_at = ?3 WHERE id = ?1");
            c.execute(&sql, rusqlite::params![contact_id, text, now])?;
        }
        _ => {
            if !valid_field_key(key) {
                return Err(invalid(
                    "Field names may use lower-case letters, numbers and underscores only.",
                ));
            }
            let raw: Option<String> = c
                .query_row(
                    "SELECT fields_json FROM msg_contacts WHERE id = ?1",
                    [contact_id],
                    |r| r.get(0),
                )
                .optional()?;
            let Some(raw) = raw else {
                return Err(crate::error::not_found("person"));
            };
            let mut obj: Map<String, Value> = serde_json::from_str(&raw).unwrap_or_default();
            match value {
                Value::Null => {
                    obj.remove(key);
                }
                Value::String(s) if s.trim().is_empty() => {
                    obj.remove(key);
                }
                Value::String(s) => {
                    obj.insert(key.to_string(), Value::String(s.trim().to_string()));
                }
                other => {
                    obj.insert(key.to_string(), other.clone());
                }
            }
            c.execute(
                "UPDATE msg_contacts SET fields_json = ?2, updated_at = ?3 WHERE id = ?1",
                rusqlite::params![contact_id, serde_json::to_string(&obj)?, now],
            )?;
        }
    }
    Ok(())
}

pub fn valid_field_key(key: &str) -> bool {
    !key.is_empty()
        && key.len() <= 40
        && key
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
}

/// Whether an automated message may go to this person now (Meta's 24 hour rule).
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Window {
    pub open: bool,
    pub closes_at: Option<String>,
    /// Plain English: why it is open or closed.
    pub reason: String,
}

fn window_for(contact: &Contact, now: DateTime<Utc>, length: Duration, what: &str) -> Window {
    if contact.opted_out_at.is_some() {
        return Window {
            open: false,
            closes_at: None,
            reason: "They asked us to stop messaging them.".into(),
        };
    }
    if contact.blocked_at.is_some() {
        return Window {
            open: false,
            closes_at: None,
            reason: "They blocked this account.".into(),
        };
    }
    let Some(last) = contact.last_inbound_at.as_deref().and_then(time::parse) else {
        return Window {
            open: false,
            closes_at: None,
            reason: "They have not messaged us yet.".into(),
        };
    };
    let closes = last + length;
    if now < closes {
        Window {
            open: true,
            closes_at: Some(time::fmt(closes)),
            reason: format!("They messaged us in the last {what}."),
        }
    } else {
        Window {
            open: false,
            closes_at: Some(time::fmt(closes)),
            reason: format!(
                "Their last message was more than {what} ago, so Meta only allows a reply after they write again."
            ),
        }
    }
}

/// Meta's 24 hour rule for automated messages: open while `now` is before their last message plus 24 hours.
pub fn window(contact: &Contact, now: DateTime<Utc>) -> Window {
    window_for(contact, now, Duration::hours(WINDOW_HOURS), "24 hours")
}

/// The human-agent allowance: a teammate's own reply may go out up to 7 days after their last message.
pub fn human_window(contact: &Contact, now: DateTime<Utc>) -> Window {
    window_for(contact, now, Duration::days(HUMAN_WINDOW_DAYS), "7 days")
}
