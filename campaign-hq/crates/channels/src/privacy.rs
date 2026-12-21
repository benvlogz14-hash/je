//! Deleting a person's data: one `erase` shared by Meta's data deletion callback and the team's own "Data requests"
//! tool on the Meta card, the list of past requests, and the daily clean-up of raw webhook copies.
//!
//! What goes: the contact record (and with it their messages and tags), their comments and the replies we posted
//! under them, the activity log about them, their automation runs and answers, broadcast and sequence deliveries,
//! link clicks, unanswered-question notes, and raw webhook copies that mention their Meta id. Records the law makes
//! a committee keep (ActBlue gifts and donors) and spending records stay; only their tie to the deleted contact is
//! cut.

use hq_core::prelude::*;

/// Tables whose rows about the person are deleted outright. Any other table with a `contact_id` column only loses
/// the tie (set to NULL), unless the column cannot be empty, in which case the row goes too.
const DELETE_ROWS: &[&str] = &[
    "channels_log",
    "msg_messages",
    "msg_contact_tags",
    "msg_comments",
    "flow_runs",
    "flow_events",
    "bc_recipients",
    "seq_subscriptions",
    "bc_seq_deliveries",
    "link_clicks",
    "kb_gaps",
];

/// How long raw copies of Meta's webhook deliveries are kept.
pub const WEBHOOK_KEEP_DAYS: i64 = 30;

#[derive(Debug, Default, Clone, Serialize)]
pub struct Erased {
    pub people: i64,
    pub messages: i64,
    pub comments: i64,
}

impl Erased {
    /// The sentence shown on the status page and to the team.
    pub fn summary(&self) -> String {
        if self.people == 0 && self.comments == 0 {
            return "We looked and held no messages, comments or contact details about you.".into();
        }
        let n = |v: i64, one: &str, many: &str| format!("{v} {}", if v == 1 { one } else { many });
        format!(
            "We deleted {}, {} and {} about you.",
            n(self.people, "contact record", "contact records"),
            n(self.messages, "message", "messages"),
            n(self.comments, "comment", "comments")
        )
    }
}

fn tables_with_contact_id(c: &Connection) -> Result<Vec<(String, bool)>> {
    let names: Vec<String> = {
        let mut st = c.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")?;
        let v = st.query_map([], |r| r.get::<_, String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
        v
    };
    let mut out = Vec::new();
    for t in names {
        if t == "msg_contacts" || !t.chars().all(|ch| ch.is_ascii_alphanumeric() || ch == '_') {
            continue;
        }
        let mut st = c.prepare(&format!("PRAGMA table_info(\"{t}\")"))?;
        let cols = st
            .query_map([], |r| Ok((r.get::<_, String>(1)?, r.get::<_, i64>(3)? != 0)))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        if let Some((_, notnull)) = cols.into_iter().find(|(n, _)| n == "contact_id") {
            out.push((t, notnull));
        }
    }
    Ok(out)
}

/// Deletes what we hold about one person: the contacts with these ids and anyone whose Meta id is in `externals`.
/// Call inside a transaction.
pub fn erase(tx: &Connection, contact_ids: &[String], externals: &[String]) -> Result<Erased> {
    let mut ids: Vec<String> = contact_ids.to_vec();
    let mut ext: Vec<String> = externals.iter().filter(|e| !e.trim().is_empty()).cloned().collect();
    for e in externals {
        let mut st = tx.prepare("SELECT id FROM msg_contacts WHERE external_id = ?1")?;
        for id in st.query_map([e], |r| r.get::<_, String>(0))? {
            let id = id?;
            if !ids.contains(&id) {
                ids.push(id);
            }
        }
    }
    for id in contact_ids {
        if let Some(x) = tx.query_row("SELECT external_id FROM msg_contacts WHERE id = ?1", [id], |r| r.get::<_, String>(0)).optional()? {
            if !ext.contains(&x) {
                ext.push(x);
            }
        }
    }
    let mut out = Erased::default();
    for id in &ids {
        out.people += db::one::<i64>(tx, "SELECT COUNT(*) FROM msg_contacts WHERE id = ?1", [id])?;
        out.messages += db::one::<i64>(tx, "SELECT COUNT(*) FROM msg_messages WHERE contact_id = ?1", [id])?;
    }
    // Their comments, and the public replies we posted under them.
    let mut comment_ids: Vec<String> = Vec::new();
    for id in &ids {
        let mut st = tx.prepare("SELECT external_id FROM msg_comments WHERE contact_id = ?1")?;
        for r in st.query_map([id], |r| r.get::<_, String>(0))? {
            comment_ids.push(r?);
        }
    }
    for e in &ext {
        let mut st = tx.prepare("SELECT external_id FROM msg_comments WHERE from_external_id = ?1")?;
        for r in st.query_map([e], |r| r.get::<_, String>(0))? {
            comment_ids.push(r?);
        }
    }
    comment_ids.sort();
    comment_ids.dedup();
    out.comments = comment_ids.len() as i64;
    for cid in &comment_ids {
        tx.execute("DELETE FROM channels_public_replies WHERE comment_id = ?1", [cid])?;
        tx.execute("DELETE FROM channels_log WHERE comment_id = ?1", [cid])?;
        tx.execute("DELETE FROM msg_comments WHERE external_id = ?1", [cid])?;
    }
    for e in &ext {
        tx.execute("DELETE FROM msg_comments WHERE from_external_id = ?1", [e])?;
        let pattern = format!("%\"{}\"%", e.replace('\\', "").replace('%', "").replace('_', "\\_"));
        tx.execute("DELETE FROM msg_webhook_events WHERE payload LIKE ?1 ESCAPE '\\'", [pattern])?;
    }
    let tables = tables_with_contact_id(tx)?;
    for id in &ids {
        for (t, notnull) in &tables {
            if DELETE_ROWS.contains(&t.as_str()) || *notnull {
                tx.execute(&format!("DELETE FROM \"{t}\" WHERE contact_id = ?1"), [id])?;
            } else {
                tx.execute(&format!("UPDATE \"{t}\" SET contact_id = NULL WHERE contact_id = ?1"), [id])?;
            }
        }
        tx.execute("DELETE FROM msg_contacts WHERE id = ?1", [id])?;
    }
    Ok(out)
}

/// Records a finished request and returns its confirmation code.
pub fn record(tx: &Connection, external_hash: &str, erased: &Erased, source: &str, by: Option<&str>) -> Result<String> {
    let code = ids::short_code(10).to_uppercase();
    let status = if erased.people > 0 || erased.comments > 0 { "done" } else { "nothing_found" };
    tx.execute(
        "INSERT INTO channels_deletions (code, external_user, status, summary, requested_at, done_at, source, requested_by)
         VALUES (?1, ?2, ?3, ?4, ?5, ?5, ?6, ?7)",
        params![code, external_hash, status, erased.summary(), time::now(), source, by],
    )?;
    Ok(code)
}

// ---------------------------------------------------------------------------------------------------------------
// The team's "Data requests" tool on the Meta card.

#[derive(Deserialize)]
pub struct FindQ {
    q: Option<String>,
}

/// `GET /api/channels/data-requests?q=`: people matching a name, username or Meta id, and the past requests.
pub async fn list(State(state): State<AppState>, AuthUser(user): AuthUser, Query(q): Query<FindQ>) -> Result<Json<Value>> {
    user.need(Perm::ManageSettings)?;
    let needle = q.q.unwrap_or_default().trim().to_string();
    if needle.chars().count() > 100 {
        return Err(invalid("Search for a name, username or Meta id of up to 100 letters."));
    }
    let base = state.cfg.url("/legal/deletion-status?code=");
    let (people, recent) = state
        .db
        .call(move |c| {
            let people = if needle.is_empty() {
                Vec::new()
            } else {
                let like = format!("%{}%", needle.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_"));
                db::rows(
                    c,
                    "SELECT p.id, COALESCE(NULLIF(p.name, ''), p.username, 'Someone') AS name, p.username, p.external_id,
                            ch.kind AS channel_kind, ch.name AS channel_name, p.last_message_at, p.opted_out_at,
                            (SELECT COUNT(*) FROM msg_messages m WHERE m.contact_id = p.id) AS messages
                     FROM msg_contacts p JOIN msg_channels ch ON ch.id = p.channel_id
                     WHERE p.name LIKE ?1 ESCAPE '\\' OR p.username LIKE ?1 ESCAPE '\\' OR p.external_id = ?2 OR p.email = ?2
                     ORDER BY p.last_message_at DESC NULLS LAST LIMIT 20",
                    params![like, needle],
                )?
            };
            let recent = db::rows(
                c,
                "SELECT d.code, d.status, d.summary, d.requested_at, COALESCE(d.source, 'meta') AS source,
                        COALESCE(NULLIF(u.name, ''), u.email) AS requested_by
                 FROM channels_deletions d LEFT JOIN users u ON u.id = d.requested_by
                 ORDER BY d.requested_at DESC LIMIT 30",
                [],
            )?;
            Ok((people, recent))
        })
        .await?;
    let recent: Vec<Value> = recent
        .into_iter()
        .map(|mut r| {
            let code = r["code"].as_str().unwrap_or_default().to_string();
            r["status_url"] = json!(format!("{base}{code}"));
            r
        })
        .collect();
    Ok(Json(json!({ "people": people, "recent": recent })))
}

#[derive(Deserialize)]
pub struct EraseIn {
    contact_id: String,
}

/// `POST /api/channels/data-requests { contact_id }`: deletes that person's data now.
pub async fn erase_one(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<EraseIn>) -> Result<Json<Value>> {
    user.need(Perm::ManageSettings)?;
    let cid = b.contact_id.trim().to_string();
    if cid.is_empty() || cid.len() > 80 {
        return Err(invalid("Pick the person whose data you want to delete."));
    }
    let by = user.id.clone();
    let c2 = cid.clone();
    let (code, erased) = state
        .db
        .tx(move |tx| {
            let ext: Option<String> = tx.query_row("SELECT external_id FROM msg_contacts WHERE id = ?1", [&c2], |r| r.get(0)).optional()?;
            let Some(ext) = ext else {
                return Err(not_found("That person"));
            };
            let erased = erase(tx, std::slice::from_ref(&c2), std::slice::from_ref(&ext))?;
            let code = record(tx, &ids::sha256_hex(&ext), &erased, "team", Some(&by))?;
            Ok((code, erased))
        })
        .await?;
    audit::log(
        &state,
        Some(&user),
        "channels.data.deleted",
        &format!("{} deleted a person's messages and details because they asked", user.first_name()),
        None,
        json!({ "code": code }),
    )
    .await?;
    state.bus.publish("inbox.conversation.changed", json!({ "id": cid }));
    let url = state.cfg.url(&format!("/legal/deletion-status?code={code}"));
    Ok(Json(json!({ "code": code, "status_url": url, "summary": erased.summary(), "erased": erased })))
}

/// Daily: raw copies of Meta's webhook deliveries older than 30 days go, whatever happened to them.
pub async fn cleanup_job(state: AppState, _job: Job) -> Result<()> {
    let cutoff = time::fmt(time::now_utc() - chrono::Duration::days(WEBHOOK_KEEP_DAYS));
    state
        .db
        .call(move |c| {
            c.execute("DELETE FROM msg_webhook_events WHERE source = 'meta' AND received_at < ?1", [cutoff])?;
            Ok(())
        })
        .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn summaries_read_well() {
        assert!(Erased::default().summary().contains("held no messages"));
        let e = Erased { people: 1, messages: 3, comments: 1 };
        assert_eq!(e.summary(), "We deleted 1 contact record, 3 messages and 1 comment about you.");
        let e = Erased { people: 0, messages: 0, comments: 2 };
        assert!(e.summary().contains("2 comments"));
    }
}
