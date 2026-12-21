//! The people we message: the People table, a person's profile, editing fields and tags, bulk tags, merging,
//! and CSV export and import.

use std::collections::{BTreeSet, HashMap};

use axum::http::{header, HeaderValue};
use axum::response::{IntoResponse, Response};
use hq_core::prelude::*;
use rusqlite::types::Value as Sql;

use crate::convo::{finish_rows, ROW_COLS, ROW_FROM};
use crate::util::{self, clean, contact_name, like};

// ----- the People table --------------------------------------------------------------------------------------------

#[derive(Deserialize, Default, Clone)]
pub struct PeopleQuery {
    pub q: Option<String>,
    pub tag: Option<String>,
    /// yes | no | unknown
    pub follower: Option<String>,
    pub channel: Option<String>,
    /// dm | comment | keyword | ref | story | import (the part before the colon)
    pub source: Option<String>,
    pub segment: Option<String>,
    /// gave | not_gave
    pub gave: Option<String>,
    pub sort: Option<String>,
    pub dir: Option<String>,
    pub limit: Option<i64>,
    pub cursor: Option<String>,
    /// Only these people (comma separated ids, at most 5,000): the export of ticked rows.
    pub ids: Option<String>,
}

/// The WHERE parts for the People filters. A segment adds its rules through `hq_core::audience`.
fn people_where(c: &Connection, q: &PeopleQuery, user: &User) -> Result<(Vec<String>, Vec<Sql>)> {
    let mut parts: Vec<String> = Vec::new();
    let mut p: Vec<Sql> = Vec::new();
    if let Some(ids) = clean(q.ids.as_deref()) {
        let list: Vec<&str> = ids.split(',').map(str::trim).filter(|s| !s.is_empty()).collect();
        if list.len() > 5000 {
            return Err(invalid("Pick at most 5,000 people at a time."));
        }
        if list.is_empty() {
            parts.push("0".into());
        } else {
            parts.push(format!("c.id IN ({})", util::marks(list.len())));
            for id in list {
                p.push(Sql::Text(id.to_string()));
            }
        }
    }
    if let Some(text) = clean(q.q.as_deref()) {
        let text: String = text.chars().take(100).collect();
        let pat = like(text.trim_start_matches('@'));
        parts.push(
            "(c.name LIKE ? ESCAPE '\\' OR c.username LIKE ? ESCAPE '\\' OR c.email LIKE ? ESCAPE '\\' OR c.phone LIKE ? ESCAPE '\\')"
                .into(),
        );
        for _ in 0..4 {
            p.push(Sql::Text(pat.clone()));
        }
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
    match q.follower.as_deref() {
        Some("yes") => parts.push("c.is_follower = 1".into()),
        Some("no") => parts.push("c.is_follower = 0".into()),
        Some("unknown") => parts.push("c.is_follower IS NULL".into()),
        _ => {}
    }
    if let Some(ch) = clean(q.channel.as_deref()) {
        parts.push("c.channel_id = ?".into());
        p.push(Sql::Text(ch));
    }
    if let Some(src) = clean(q.source.as_deref()) {
        parts.push("(c.source = ? OR c.source LIKE ? ESCAPE '\\')".into());
        p.push(Sql::Text(src.clone()));
        let mut pat = util::like(&src);
        pat.remove(0); // "src%" style: starts with
        pat.pop();
        p.push(Sql::Text(format!("{pat}:%")));
    }
    if user.can(Perm::ViewDonors) {
        match q.gave.as_deref() {
            Some("gave") => parts.push("c.donated_cents > 0".into()),
            Some("not_gave") => parts.push("c.donated_cents = 0".into()),
            _ => {}
        }
    }
    if let Some(seg) = clean(q.segment.as_deref()) {
        let raw: Option<String> = c
            .query_row("SELECT filter_json FROM msg_segments WHERE id = ?1", [&seg], |r| r.get(0))
            .optional()?;
        let raw = raw.ok_or_else(|| not_found("segment"))?;
        let rules: audience::RuleSet = serde_json::from_str(&raw).unwrap_or_default();
        let (w, wp) = audience::where_sql(&rules);
        parts.push(format!("({w})"));
        p.extend(wp);
    }
    if parts.is_empty() {
        parts.push("1".into());
    }
    Ok((parts, p))
}

fn sort_sql(q: &PeopleQuery, user: &User) -> String {
    let dir = if q.dir.as_deref() == Some("asc") { "ASC" } else { "DESC" };
    let col = match q.sort.as_deref() {
        Some("name") => "COALESCE(NULLIF(c.name, ''), c.username) COLLATE NOCASE",
        Some("first_seen_at") => "c.first_seen_at",
        Some("gave") | Some("donated_cents") if user.can(Perm::ViewDonors) => "c.donated_cents",
        _ => "COALESCE(c.last_message_at, c.first_seen_at)",
    };
    format!("{col} {dir}, c.id {dir}")
}

/// `GET /api/inbox/contacts`: the People table (searchable, filterable, sortable, paged by offset).
pub async fn list(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Query(q): Query<PeopleQuery>,
) -> Result<Json<Value>> {
    user.need(Perm::ViewInbox)?;
    let n = util::limit(q.limit, 50, 200);
    let offset: i64 = q
        .cursor
        .as_deref()
        .and_then(|s| s.parse().ok())
        .unwrap_or(0)
        .clamp(0, 1_000_000);
    let now = time::now_utc();
    let out = state
        .db
        .call(move |c| {
            let (parts, p) = people_where(c, &q, &user)?;
            let w = parts.join(" AND ");
            let total = util::one_i64(c, &format!("SELECT COUNT(*) FROM msg_contacts c WHERE {w}"), &p)?;
            let sql = format!(
                "SELECT {ROW_COLS} FROM {ROW_FROM} WHERE {w} ORDER BY {} LIMIT {} OFFSET {}",
                sort_sql(&q, &user),
                n,
                offset
            );
            let mut rows = util::rows_sql(c, &sql, &p)?;
            finish_rows(c, &mut rows, &user, now)?;
            let next = (offset + n < total).then(|| (offset + n).to_string());
            Ok(json!({ "items": rows, "next": next, "total": total }))
        })
        .await?;
    Ok(Json(out))
}

// ----- one person -----------------------------------------------------------------------------------------------------

/// `GET /api/inbox/contacts/{id}`: everything the person panel shows.
pub async fn profile(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
) -> Result<Json<Value>> {
    user.need(Perm::ViewInbox)?;
    let now = time::now_utc();
    let out = state
        .db
        .call(move |c| {
            let sql = format!(
                "SELECT {ROW_COLS}, c.fields_json, c.notes, c.last_outbound_at, c.disclosed_at, c.external_id, c.created_at
                 FROM {ROW_FROM} WHERE c.id = ?1"
            );
            let row = db::row(c, &sql, [&id])?.ok_or_else(|| not_found("person"))?;
            let mut rows = vec![row];
            finish_rows(c, &mut rows, &user, now)?;
            let mut person = rows.pop().expect("row");
            let contact = contacts::get(c, &id)?.ok_or_else(|| not_found("person"))?;
            let counts: (i64, i64, i64) = c.query_row(
                "SELECT COALESCE(SUM(direction = 'in'), 0), COALESCE(SUM(direction = 'out'), 0),
                        COALESCE(SUM(direction = 'note'), 0)
                 FROM msg_messages WHERE contact_id = ?1",
                [&id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )?;
            let flows = db::rows(
                c,
                "SELECT r.id, r.flow_id, f.name AS flow_name, r.status, r.trigger_kind, r.started_at, r.ended_at, r.end_reason
                 FROM flow_runs r LEFT JOIN flow_flows f ON f.id = r.flow_id
                 WHERE r.contact_id = ?1 ORDER BY r.started_at DESC LIMIT 25",
                [&id],
            )?;
            let broadcasts = db::rows(
                c,
                "SELECT b.id, b.name, r.status, r.reason, r.at FROM bc_recipients r
                 JOIN bc_broadcasts b ON b.id = r.broadcast_id
                 WHERE r.contact_id = ?1 ORDER BY COALESCE(r.at, b.created_at) DESC LIMIT 25",
                [&id],
            )?;
            let sequences = db::rows(
                c,
                "SELECT s.id, q.name, s.status, s.step, s.started_at FROM seq_subscriptions s
                 JOIN seq_sequences q ON q.id = s.sequence_id
                 WHERE s.contact_id = ?1 ORDER BY s.started_at DESC LIMIT 25",
                [&id],
            )?;
            let fields = db::rows(
                c,
                "SELECT key, label, type, options_json FROM msg_fields ORDER BY label COLLATE NOCASE",
                [],
            )?;
            let giving = if user.can(Perm::ViewDonors) {
                let donor = db::row(
                    c,
                    "SELECT id, first_name, last_name, email, city, state, total_cents, gift_count, largest_cents,
                            first_gift_at, last_gift_at, recurring_active, recurring_cents, first_refcode, last_refcode
                     FROM ab_donors WHERE id = ?1 OR contact_id = ?2
                     ORDER BY (id = ?1) DESC LIMIT 1",
                    params![contact.donor_id.clone().unwrap_or_default(), id],
                )?;
                let gifts = match donor.as_ref().and_then(|d| d["id"].as_str()) {
                    Some(did) => db::rows(
                        c,
                        "SELECT lineitem_id, paid_at, amount_cents, recurring, refcode, form_name, status
                         FROM ab_contributions WHERE donor_id = ?1 ORDER BY paid_at DESC LIMIT 25",
                        [did],
                    )?,
                    None => Vec::new(),
                };
                let attributions = db::rows(
                    c,
                    "SELECT a.lineitem_id, a.amount_cents, a.at, a.source_type, a.source_id, a.refcode,
                            COALESCE(f.name, b.name) AS source_name
                     FROM attributions a
                     LEFT JOIN flow_flows f ON a.source_type = 'flow' AND f.id = a.source_id
                     LEFT JOIN bc_broadcasts b ON a.source_type = 'broadcast' AND b.id = a.source_id
                     WHERE a.contact_id = ?1 ORDER BY a.at DESC LIMIT 25",
                    [&id],
                )?;
                json!({ "donor": donor, "gifts": gifts, "attributions": attributions })
            } else {
                Value::Null
            };
            if let Some(o) = person.as_object_mut() {
                if !user.can(Perm::ViewDonors) {
                    o.remove("external_id");
                }
            }
            Ok(json!({
                "person": person,
                "window": contacts::window(&contact, now),
                "human_window": contacts::human_window(&contact, now),
                "counts": { "in": counts.0, "out": counts.1, "notes": counts.2 },
                "flows": flows,
                "broadcasts": broadcasts,
                "sequences": sequences,
                "field_defs": fields,
                "giving": giving,
            }))
        })
        .await?;
    Ok(Json(out))
}

#[derive(Deserialize)]
pub struct EditBody {
    pub name: Option<String>,
    pub email: Option<String>,
    pub phone: Option<String>,
    pub zip: Option<String>,
    pub notes: Option<String>,
    /// Custom fields by key; null clears one.
    #[serde(default)]
    pub fields: serde_json::Map<String, Value>,
}

/// Checks a typed value against a custom field's type. Returns the value to store.
fn field_value(kind: &str, options: &Value, label: &str, v: &Value) -> Result<Value> {
    if v.is_null() || v.as_str().map(|s| s.trim().is_empty()).unwrap_or(false) {
        return Ok(Value::Null);
    }
    let text = match v {
        Value::String(s) => s.trim().to_string(),
        other => other.to_string(),
    };
    match kind {
        "number" => text
            .replace(',', "")
            .parse::<f64>()
            .map(|n| json!(n))
            .map_err(|_| invalid(format!("{label} needs a number."))),
        "date" => time::parse_date(&text)
            .map(|_| json!(text))
            .map_err(|_| invalid(format!("{label} needs a date like 2026-12-31."))),
        "yes_no" => match text.to_lowercase().as_str() {
            "yes" | "true" | "1" | "y" => Ok(json!(true)),
            "no" | "false" | "0" | "n" => Ok(json!(false)),
            _ => Err(invalid(format!("{label} is yes or no."))),
        },
        "choice" => {
            let opts: Vec<String> = options
                .as_array()
                .map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect())
                .unwrap_or_default();
            if opts.is_empty() || opts.iter().any(|o| o == &text) {
                Ok(json!(text))
            } else {
                Err(invalid(format!("{label} must be one of: {}.", opts.join(", "))))
            }
        }
        _ => {
            if text.chars().count() > 500 {
                Err(invalid(format!("Please keep {label} under 500 characters.")))
            } else {
                Ok(json!(text))
            }
        }
    }
}

/// `PATCH /api/inbox/contacts/{id}`: name, email, phone, ZIP, notes and custom fields.
pub async fn edit(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
    Json(b): Json<EditBody>,
) -> Result<Json<Value>> {
    user.need(Perm::ReplyInbox)?;
    if let Some(e) = b.email.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        if !(e.contains('@') && e.contains('.') && e.len() <= 200 && !e.contains(' ')) {
            return Err(invalid("That email address does not look right."));
        }
    }
    if let Some(p) = b.phone.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let digits = p.chars().filter(|c| c.is_ascii_digit()).count();
        if !(7..=15).contains(&digits) || p.len() > 30 {
            return Err(invalid("That phone number does not look right."));
        }
    }
    if let Some(z) = b.zip.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        if z.len() > 10 || !z.chars().all(|c| c.is_ascii_digit() || c == '-') {
            return Err(invalid("A ZIP code has 5 digits, like 06103."));
        }
    }
    if b.name.as_deref().map(|n| n.chars().count() > 120).unwrap_or(false) {
        return Err(invalid("Please keep the name under 120 characters."));
    }
    if b.notes.as_deref().map(|n| n.chars().count() > 4000).unwrap_or(false) {
        return Err(invalid("Please keep notes under 4,000 characters."));
    }
    let cid = id.clone();
    let label = state
        .db
        .tx(move |tx| {
            let c = contacts::get(tx, &cid)?.ok_or_else(|| not_found("person"))?;
            for (key, v) in [("name", &b.name), ("email", &b.email), ("phone", &b.phone), ("zip", &b.zip)] {
                if let Some(v) = v {
                    contacts::set_field(tx, &cid, key, &json!(v))?;
                }
            }
            if let Some(n) = &b.notes {
                let n = n.trim();
                tx.execute(
                    "UPDATE msg_contacts SET notes = ?2, updated_at = ?3 WHERE id = ?1",
                    params![cid, if n.is_empty() { None } else { Some(n) }, time::now()],
                )?;
            }
            for (key, v) in &b.fields {
                let def: Option<(String, String, Option<String>)> = tx
                    .query_row(
                        "SELECT label, type, options_json FROM msg_fields WHERE key = ?1",
                        [key],
                        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                    )
                    .optional()?;
                let (flabel, kind, opts) =
                    def.ok_or_else(|| invalid("One of those fields does not exist any more. Reload and try again."))?;
                let opts: Value = opts.and_then(|s| serde_json::from_str(&s).ok()).unwrap_or(Value::Null);
                let value = field_value(&kind, &opts, &flabel, v)?;
                contacts::set_field(tx, &cid, key, &value)?;
            }
            Ok(c.display_name())
        })
        .await?;
    audit::log(
        &state,
        Some(&user),
        "inbox.contact.edited",
        &format!("{} updated the details for {}", user.first_name(), label),
        Some(("contact", &id)),
        json!({}),
    )
    .await?;
    state.bus.publish("inbox.conversation.changed", json!({ "id": id }));
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
pub struct TagBody {
    pub name: String,
}

#[derive(Deserialize)]
pub struct TagQuery {
    pub name: String,
}

/// `POST /api/inbox/contacts/{id}/tags` with `{ name }` (makes the tag when it is new).
pub async fn add_tag(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
    Json(b): Json<TagBody>,
) -> Result<Json<Value>> {
    user.need(Perm::ReplyInbox)?;
    let name = b.name.trim().to_string();
    let (cid, n, uid) = (id.clone(), name.clone(), user.id.clone());
    let (label, added) = state
        .db
        .tx(move |tx| {
            let c = contacts::get(tx, &cid)?.ok_or_else(|| not_found("person"))?;
            let added = contacts::add_tag(tx, &cid, &n, &uid)?;
            Ok((c.display_name(), added))
        })
        .await?;
    if added {
        audit::log(
            &state,
            Some(&user),
            "inbox.contact.tagged",
            &format!("{} tagged {} as {}", user.first_name(), label, name),
            Some(("contact", &id)),
            json!({}),
        )
        .await?;
        state.bus.publish("inbox.conversation.changed", json!({ "id": id }));
        state.bus.publish("inbox.tag.changed", json!({}));
    }
    Ok(Json(json!({ "ok": true, "added": added })))
}

/// `DELETE /api/inbox/contacts/{id}/tags?name=`
pub async fn remove_tag(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
    Query(q): Query<TagQuery>,
) -> Result<Json<Value>> {
    user.need(Perm::ReplyInbox)?;
    let name = q.name.trim().to_string();
    let (cid, n) = (id.clone(), name.clone());
    let (label, removed) = state
        .db
        .tx(move |tx| {
            let c = contacts::get(tx, &cid)?.ok_or_else(|| not_found("person"))?;
            Ok((c.display_name(), contacts::remove_tag(tx, &cid, &n)?))
        })
        .await?;
    if removed {
        audit::log(
            &state,
            Some(&user),
            "inbox.contact.untagged",
            &format!("{} took the {} tag off {}", user.first_name(), name, label),
            Some(("contact", &id)),
            json!({}),
        )
        .await?;
        state.bus.publish("inbox.conversation.changed", json!({ "id": id }));
        state.bus.publish("inbox.tag.changed", json!({}));
    }
    Ok(Json(json!({ "ok": true, "removed": removed })))
}

#[derive(Deserialize)]
pub struct BulkTagBody {
    pub ids: Vec<String>,
    pub tag: String,
    #[serde(default)]
    pub remove: bool,
}

/// `POST /api/inbox/contacts/bulk-tag` with `{ ids, tag, remove }`.
pub async fn bulk_tag(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Json(b): Json<BulkTagBody>,
) -> Result<Json<Value>> {
    user.need(Perm::ReplyInbox)?;
    if b.ids.is_empty() {
        return Err(invalid("Pick some people first."));
    }
    if b.ids.len() > 5000 {
        return Err(invalid("Please tag at most 5,000 people at a time."));
    }
    let tag = b.tag.trim().to_string();
    let (ids, t, uid, remove) = (b.ids.clone(), tag.clone(), user.id.clone(), b.remove);
    let changed = state
        .db
        .tx(move |tx| {
            if !remove {
                contacts::ensure_tag(tx, &t)?;
            }
            let mut n = 0usize;
            for id in &ids {
                let exists: i64 = db::one(tx, "SELECT COUNT(*) FROM msg_contacts WHERE id = ?1", [id])?;
                if exists == 0 {
                    continue;
                }
                let did = if remove {
                    contacts::remove_tag(tx, id, &t)?
                } else {
                    contacts::add_tag(tx, id, &t, &uid)?
                };
                if did {
                    n += 1;
                }
            }
            Ok(n)
        })
        .await?;
    if changed > 0 {
        let summary = if b.remove {
            format!("{} took the {} tag off {} {}", user.first_name(), tag, changed, plural(changed))
        } else {
            format!("{} tagged {} {} as {}", user.first_name(), changed, plural(changed), tag)
        };
        audit::log(&state, Some(&user), "inbox.contact.bulk_tagged", &summary, None, json!({ "count": changed })).await?;
        state.bus.publish("inbox.tag.changed", json!({}));
        state.bus.publish("inbox.conversation.changed", json!({ "bulk": true }));
    }
    Ok(Json(json!({ "ok": true, "changed": changed })))
}

fn plural(n: usize) -> &'static str {
    if n == 1 {
        "person"
    } else {
        "people"
    }
}

// ----- merge -----------------------------------------------------------------------------------------------------------

#[derive(Deserialize)]
pub struct MergeBody {
    pub keep_id: String,
    pub merge_id: String,
}

/// Moves everything from `merge` onto `keep` and removes `merge`. `keep`'s own values win.
pub fn merge_into(tx: &Transaction, keep: &str, merge: &str) -> Result<()> {
    let k = contacts::get(tx, keep)?.ok_or_else(|| not_found("person"))?;
    let m = contacts::get(tx, merge)?.ok_or_else(|| not_found("person"))?;
    let now = time::now();
    for sql in [
        "UPDATE msg_messages SET contact_id = ?1 WHERE contact_id = ?2",
        "INSERT OR IGNORE INTO msg_contact_tags (contact_id, tag_id, at, by)
           SELECT ?1, tag_id, at, by FROM msg_contact_tags WHERE contact_id = ?2",
        "UPDATE flow_runs SET contact_id = ?1 WHERE contact_id = ?2",
        "UPDATE flow_events SET contact_id = ?1 WHERE contact_id = ?2",
        "UPDATE OR IGNORE bc_recipients SET contact_id = ?1 WHERE contact_id = ?2",
        "UPDATE OR IGNORE seq_subscriptions SET contact_id = ?1 WHERE contact_id = ?2",
        "UPDATE attributions SET contact_id = ?1 WHERE contact_id = ?2",
        "UPDATE ab_donors SET contact_id = ?1 WHERE contact_id = ?2",
        "UPDATE links SET contact_id = ?1 WHERE contact_id = ?2",
        "UPDATE link_clicks SET contact_id = ?1 WHERE contact_id = ?2",
        "UPDATE msg_comments SET contact_id = ?1 WHERE contact_id = ?2",
    ] {
        tx.execute(sql, params![keep, merge])?;
    }
    // Rows that could not move because the kept person already had one.
    tx.execute("DELETE FROM bc_recipients WHERE contact_id = ?1", [merge])?;
    tx.execute("DELETE FROM seq_subscriptions WHERE contact_id = ?1", [merge])?;

    let mut fields = k.fields.as_object().cloned().unwrap_or_default();
    if let Some(mf) = m.fields.as_object() {
        for (key, v) in mf {
            fields.entry(key.clone()).or_insert_with(|| v.clone());
        }
    }
    let notes = match (k.notes.as_deref(), m.notes.as_deref()) {
        (Some(a), Some(b)) if !b.trim().is_empty() && a.trim() != b.trim() => Some(format!("{a}\n\n{b}")),
        (Some(a), _) => Some(a.to_string()),
        (None, b) => b.map(str::to_string),
    };
    let earliest = |a: &Option<String>, b: &Option<String>, pick_max: bool| -> Option<String> {
        match (a, b) {
            (Some(x), Some(y)) => Some(if (x > y) == pick_max { x.clone() } else { y.clone() }),
            (x, y) => x.clone().or_else(|| y.clone()),
        }
    };
    let first_seen = if m.first_seen_at < k.first_seen_at { m.first_seen_at.clone() } else { k.first_seen_at.clone() };
    tx.execute(
        "UPDATE msg_contacts SET
           name = COALESCE(name, ?2), username = COALESCE(username, ?3), avatar_url = COALESCE(avatar_url, ?4),
           email = COALESCE(email, ?5), phone = COALESCE(phone, ?6), zip = COALESCE(zip, ?7),
           is_follower = COALESCE(is_follower, ?8), fields_json = ?9, notes = ?10, first_seen_at = ?11,
           last_inbound_at = ?12, last_outbound_at = ?13,
           opted_out_at = COALESCE(opted_out_at, ?14), blocked_at = COALESCE(blocked_at, ?15),
           disclosed_at = COALESCE(disclosed_at, ?16), donor_id = COALESCE(donor_id, ?17),
           donated_cents = MAX(donated_cents, ?18), unread = unread + ?19,
           source = COALESCE(source, ?20), assigned_to = COALESCE(assigned_to, ?21), updated_at = ?22
         WHERE id = ?1",
        params![
            keep,
            m.name,
            m.username,
            m.avatar_url,
            m.email,
            m.phone,
            m.zip,
            m.is_follower.map(|b| b as i64),
            serde_json::to_string(&fields)?,
            notes,
            first_seen,
            earliest(&k.last_inbound_at, &m.last_inbound_at, true),
            earliest(&k.last_outbound_at, &m.last_outbound_at, true),
            m.opted_out_at,
            m.blocked_at,
            m.disclosed_at,
            m.donor_id,
            m.donated_cents,
            m.unread,
            m.source,
            m.assigned_to,
            now
        ],
    )?;
    // The last message line comes from the messages themselves.
    let last: Option<(String, Option<String>, String)> = tx
        .query_row(
            "SELECT at, text, direction FROM msg_messages WHERE contact_id = ?1 AND direction != 'note'
             ORDER BY at DESC, id DESC LIMIT 1",
            [keep],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?;
    if let Some((at, text, dir)) = last {
        tx.execute(
            "UPDATE msg_contacts SET last_message_at = ?2, last_message_text = ?3, last_message_dir = ?4 WHERE id = ?1",
            params![keep, at, text, dir],
        )?;
    }
    tx.execute("DELETE FROM msg_contacts WHERE id = ?1", [merge])?;
    Ok(())
}

/// `POST /api/inbox/contacts/merge` with `{ keep_id, merge_id }`.
pub async fn merge(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Json(b): Json<MergeBody>,
) -> Result<Json<Value>> {
    user.need(Perm::EditAutomations)?;
    let (keep, gone) = (b.keep_id.trim().to_string(), b.merge_id.trim().to_string());
    if keep == gone {
        return Err(invalid("Pick two different people to merge."));
    }
    let (k2, g2) = (keep.clone(), gone.clone());
    let (kl, gl) = state
        .db
        .tx(move |tx| {
            let k = contacts::get(tx, &k2)?.ok_or_else(|| not_found("person"))?;
            let g = contacts::get(tx, &g2)?.ok_or_else(|| not_found("person"))?;
            let labels = (k.display_name(), g.display_name());
            merge_into(tx, &k2, &g2)?;
            Ok(labels)
        })
        .await?;
    audit::log(
        &state,
        Some(&user),
        "inbox.contact.merged",
        &format!("{} merged {} into {}", user.first_name(), gl, kl),
        Some(("contact", &keep)),
        json!({ "merged": gone }),
    )
    .await?;
    state.bus.publish("inbox.conversation.changed", json!({ "id": keep }));
    state.bus.publish("inbox.conversation.changed", json!({ "id": gone, "removed": true }));
    Ok(Json(json!({ "ok": true, "id": keep })))
}

// ----- export --------------------------------------------------------------------------------------------------------

/// `GET /api/inbox/contacts/export` (same filters as the table): a CSV download.
pub async fn export(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Query(q): Query<PeopleQuery>,
) -> Result<Response> {
    user.need(Perm::ExportData)?;
    let u2 = user.clone();
    let (bytes, n) = state
        .db
        .call(move |c| {
            let (parts, p) = people_where(c, &q, &u2)?;
            let sql = format!(
                "SELECT c.id, c.name, c.username, ch.kind AS channel, c.email, c.phone, c.zip, c.is_follower, c.source,
                        c.first_seen_at, c.last_message_at, c.opted_out_at, c.donated_cents, c.fields_json
                 FROM msg_contacts c LEFT JOIN msg_channels ch ON ch.id = c.channel_id
                 WHERE {} ORDER BY {}",
                parts.join(" AND "),
                sort_sql(&q, &u2)
            );
            let rows = util::rows_sql(c, &sql, &p)?;
            let ids: Vec<String> = rows.iter().filter_map(|r| r["id"].as_str().map(str::to_string)).collect();
            let tags = util::tags_for(c, &ids)?;
            let defs: Vec<(String, String)> = {
                let mut st = c.prepare("SELECT key, label FROM msg_fields ORDER BY label COLLATE NOCASE")?;
                let v = st
                    .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
                    .collect::<rusqlite::Result<Vec<_>>>()?;
                v
            };
            let donors = u2.can(Perm::ViewDonors);
            let mut w = csv::Writer::from_writer(Vec::new());
            let mut head: Vec<String> = [
                "Name", "Username", "Channel", "Email", "Phone", "ZIP", "Follows us", "Came from", "First seen",
                "Last message", "Tags", "Opted out",
            ]
            .iter()
            .map(|s| s.to_string())
            .collect();
            if donors {
                head.push("Gave".into());
            }
            head.extend(defs.iter().map(|(_, l)| l.clone()));
            w.write_record(&head).map_err(|e| internal(e.to_string()))?;
            let txt = |v: &Value| -> String {
                match v {
                    Value::Null => String::new(),
                    Value::String(s) => util::csv_safe(s),
                    Value::Bool(b) => if *b { "yes".into() } else { "no".into() },
                    other => util::csv_safe(&other.to_string()),
                }
            };
            for r in &rows {
                let id = r["id"].as_str().unwrap_or_default();
                let tag_names: Vec<String> = tags
                    .get(id)
                    .map(|v| v.iter().filter_map(|t| t["name"].as_str().map(str::to_string)).collect())
                    .unwrap_or_default();
                let follower = match r["is_follower"].as_i64() {
                    Some(1) => "yes",
                    Some(0) => "no",
                    _ => "",
                };
                let mut rec = vec![
                    txt(&r["name"]),
                    txt(&r["username"]),
                    txt(&r["channel"]),
                    txt(&r["email"]),
                    txt(&r["phone"]),
                    txt(&r["zip"]),
                    follower.to_string(),
                    txt(&r["source"]),
                    txt(&r["first_seen_at"]),
                    txt(&r["last_message_at"]),
                    util::csv_safe(&tag_names.join("; ")),
                    if r["opted_out_at"].is_null() { "no".into() } else { "yes".into() },
                ];
                if donors {
                    rec.push(money::fmt(r["donated_cents"].as_i64().unwrap_or(0)));
                }
                for (k, _) in &defs {
                    rec.push(txt(r["fields"].get(k).unwrap_or(&Value::Null)));
                }
                w.write_record(&rec).map_err(|e| internal(e.to_string()))?;
            }
            let bytes = w.into_inner().map_err(|e| internal(e.to_string()))?;
            Ok((bytes, rows.len()))
        })
        .await?;
    audit::log(
        &state,
        Some(&user),
        "inbox.contact.exported",
        &format!("{} exported {} {} as a spreadsheet", user.first_name(), n, plural(n)),
        None,
        json!({ "count": n }),
    )
    .await?;
    let name = format!("people-{}.csv", time::today(time::tz(&state)));
    let mut res = bytes.into_response();
    let h = res.headers_mut();
    h.insert(header::CONTENT_TYPE, HeaderValue::from_static("text/csv; charset=utf-8"));
    h.insert(
        header::CONTENT_DISPOSITION,
        HeaderValue::from_str(&format!("attachment; filename=\"{name}\"")).map_err(|e| internal(e.to_string()))?,
    );
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(res)
}

// ----- import ----------------------------------------------------------------------------------------------------------

pub const IMPORT_MAX_BYTES: usize = 5 * 1024 * 1024;
pub const IMPORT_MAX_ROWS: usize = 20_000;

/// Reads CSV text into a header row and data rows (trimmed; blank rows dropped).
pub fn read_csv(text: &str) -> Result<(Vec<String>, Vec<Vec<String>>)> {
    if text.len() > IMPORT_MAX_BYTES {
        return Err(invalid("That file is bigger than 5 MB. Split it into smaller files."));
    }
    let text = text.trim_start_matches('\u{feff}');
    let mut rdr = csv::ReaderBuilder::new()
        .flexible(true)
        .has_headers(false)
        .from_reader(text.as_bytes());
    let mut all: Vec<Vec<String>> = Vec::new();
    for rec in rdr.records() {
        let rec = rec.map_err(|_| invalid("We could not read that file as a spreadsheet (CSV). Save it as CSV and try again."))?;
        let row: Vec<String> = rec.iter().map(|s| s.trim().to_string()).collect();
        if row.iter().all(|s| s.is_empty()) {
            continue;
        }
        all.push(row);
        if all.len() > IMPORT_MAX_ROWS + 1 {
            return Err(invalid("That file has more than 20,000 rows. Split it into smaller files."));
        }
    }
    if all.is_empty() {
        return Err(invalid("That file is empty."));
    }
    let head = all.remove(0);
    if head.iter().all(|h| h.is_empty()) {
        return Err(invalid("The first row should name the columns."));
    }
    Ok((head, all))
}

/// What a column probably holds, from its name.
pub fn guess_target(header: &str, field_keys: &[String]) -> String {
    let h = header.trim().to_lowercase().replace(['_', '-'], " ");
    let has = |words: &[&str]| words.iter().any(|w| h == *w || h.contains(w));
    let t = if h == "first name" || h == "first" || h == "given name" {
        "first_name"
    } else if h == "last name" || h == "last" || h == "surname" || h == "family name" {
        "last_name"
    } else if has(&["email", "e mail"]) {
        "email"
    } else if has(&["phone", "mobile", "cell"]) {
        "phone"
    } else if has(&["zip", "postal"]) {
        "zip"
    } else if has(&["instagram", "handle", "username", "user name", "ig"]) {
        "username"
    } else if has(&["tag"]) {
        "tags"
    } else if h == "name" || h == "full name" || h == "contact" {
        "name"
    } else {
        let key: String = h
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
            .collect::<String>()
            .trim_matches('_')
            .to_string();
        if field_keys.contains(&key) {
            return format!("field.{key}");
        }
        "skip"
    };
    t.to_string()
}

#[derive(Deserialize)]
pub struct PreviewBody {
    pub csv: String,
}

/// `POST /api/inbox/contacts/import/preview` with `{ csv }`: the columns, a few rows and a suggested mapping.
pub async fn import_preview(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Json(b): Json<PreviewBody>,
) -> Result<Json<Value>> {
    user.need(Perm::EditAutomations)?;
    let (head, rows) = read_csv(&b.csv)?;
    let keys: Vec<String> = state
        .db
        .call(|c| {
            let mut st = c.prepare("SELECT key FROM msg_fields")?;
            let v = st.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<Vec<String>>>()?;
            Ok(v)
        })
        .await?;
    let suggested: serde_json::Map<String, Value> = head
        .iter()
        .map(|h| (h.clone(), json!(guess_target(h, &keys))))
        .collect();
    Ok(Json(json!({
        "headers": head,
        "rows": rows.iter().take(5).collect::<Vec<_>>(),
        "total": rows.len(),
        "suggested": suggested,
    })))
}

#[derive(Deserialize)]
pub struct ImportBody {
    pub csv: String,
    /// column name → name | first_name | last_name | username | email | phone | zip | tags | field.<key> | skip
    pub mapping: HashMap<String, String>,
    pub tag: Option<String>,
    pub channel_id: Option<String>,
}

/// `POST /api/inbox/contacts/import`: matches people by email, then username; adds the rest as people who have not
/// messaged us yet (they cannot be messaged until they write to us first).
pub async fn import(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Json(b): Json<ImportBody>,
) -> Result<Json<Value>> {
    user.need(Perm::EditAutomations)?;
    let (head, rows) = read_csv(&b.csv)?;
    let mut cols: Vec<(usize, String)> = Vec::new();
    for (i, h) in head.iter().enumerate() {
        let t = b.mapping.get(h).map(|s| s.trim().to_string()).unwrap_or_else(|| "skip".into());
        let ok = matches!(
            t.as_str(),
            "name" | "first_name" | "last_name" | "username" | "email" | "phone" | "zip" | "tags" | "skip"
        ) || t
            .strip_prefix("field.")
            .map(contacts::valid_field_key)
            .unwrap_or(false);
        if !ok {
            return Err(invalid(format!("We do not know where to put the column \"{h}\".")));
        }
        if t != "skip" {
            cols.push((i, t));
        }
    }
    let targets: BTreeSet<&str> = cols.iter().map(|(_, t)| t.as_str()).collect();
    if !targets.contains("email") && !targets.contains("username") && !targets.contains("phone") {
        return Err(invalid("Pick at least one column with an email, a phone number or an Instagram username, so we can tell people apart."));
    }
    let extra_tag = clean(b.tag.as_deref());
    let channel = clean(b.channel_id.as_deref());
    let uid = user.id.clone();
    let (created, updated, skipped, problems) = state
        .db
        .tx(move |tx| {
            let channel_id: String = match channel {
                Some(ch) => tx
                    .query_row("SELECT id FROM msg_channels WHERE id = ?1", [&ch], |r| r.get(0))
                    .optional()?
                    .ok_or_else(|| invalid("That account is not connected any more."))?,
                None => tx
                    .query_row("SELECT id FROM msg_channels ORDER BY created_at LIMIT 1", [], |r| r.get(0))
                    .optional()?
                    .ok_or_else(|| invalid("Connect Instagram or Facebook first (Settings, Connections), so we know where these people are."))?,
            };
            // New custom fields named in the mapping get a definition.
            for (i, t) in &cols {
                if let Some(key) = t.strip_prefix("field.") {
                    tx.execute(
                        "INSERT OR IGNORE INTO msg_fields (key, label, type, created_at) VALUES (?1, ?2, 'text', ?3)",
                        params![key, head[*i].chars().take(60).collect::<String>(), time::now()],
                    )?;
                }
            }
            let (mut created, mut updated, mut skipped) = (0usize, 0usize, 0usize);
            let mut problems: Vec<String> = Vec::new();
            for (line, row) in rows.iter().enumerate() {
                let get = |t: &str| -> Option<String> {
                    cols.iter()
                        .find(|(_, x)| x == t)
                        .and_then(|(i, _)| row.get(*i))
                        .map(|s| s.trim().to_string())
                        .filter(|s| !s.is_empty())
                };
                let email = get("email").map(|e| e.to_lowercase());
                let phone = get("phone");
                let username = get("username").map(|u| u.trim_start_matches('@').to_string());
                if let Some(e) = &email {
                    if !(e.contains('@') && e.contains('.') && !e.contains(' ')) {
                        skipped += 1;
                        if problems.len() < 10 {
                            problems.push(format!("Row {}: \"{}\" is not an email address.", line + 2, util::short(e, 40)));
                        }
                        continue;
                    }
                }
                if email.is_none() && username.is_none() && phone.is_none() {
                    skipped += 1;
                    if problems.len() < 10 {
                        problems.push(format!("Row {}: no email, phone or username, so it was skipped.", line + 2));
                    }
                    continue;
                }
                let name = get("name").or_else(|| {
                    let f = get("first_name").unwrap_or_default();
                    let l = get("last_name").unwrap_or_default();
                    let full = format!("{f} {l}").trim().to_string();
                    (!full.is_empty()).then_some(full)
                });
                let existing: Option<String> = {
                    let mut found = None;
                    if let Some(e) = &email {
                        found = tx
                            .query_row("SELECT id FROM msg_contacts WHERE email = ?1 LIMIT 1", [e], |r| r.get(0))
                            .optional()?;
                    }
                    if found.is_none() {
                        if let Some(u) = &username {
                            found = tx
                                .query_row(
                                    "SELECT id FROM msg_contacts WHERE username = ?1 COLLATE NOCASE LIMIT 1",
                                    [u],
                                    |r| r.get(0),
                                )
                                .optional()?;
                        }
                    }
                    if found.is_none() {
                        if let Some(p) = &phone {
                            found = tx
                                .query_row("SELECT id FROM msg_contacts WHERE phone = ?1 LIMIT 1", [p], |r| r.get(0))
                                .optional()?;
                        }
                    }
                    found
                };
                let id = match existing {
                    Some(id) => {
                        // Fill in what we did not know; never overwrite what we had.
                        tx.execute(
                            "UPDATE msg_contacts SET name = COALESCE(name, ?2), email = COALESCE(email, ?3),
                               phone = COALESCE(phone, ?4), username = COALESCE(username, ?5), updated_at = ?6 WHERE id = ?1",
                            params![id, name, email, phone, username, time::now()],
                        )?;
                        updated += 1;
                        id
                    }
                    None => {
                        let id = ids::new_id("con");
                        let ext = format!("import:{}", ids::new_id("imp"));
                        let now = time::now();
                        tx.execute(
                            "INSERT INTO msg_contacts (id, channel_id, external_id, name, username, email, phone, source,
                               first_seen_at, created_at, updated_at)
                             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'import', ?8, ?8, ?8)",
                            params![id, channel_id, ext, name, username, email, phone, now],
                        )?;
                        created += 1;
                        id
                    }
                };
                for (i, t) in &cols {
                    let Some(v) = row.get(*i).map(|s| s.trim()).filter(|s| !s.is_empty()) else { continue };
                    match t.as_str() {
                        "zip" => {
                            let z: String = v.chars().filter(|c| c.is_ascii_digit() || *c == '-').take(10).collect();
                            if !z.is_empty() {
                                tx.execute(
                                    "UPDATE msg_contacts SET zip = COALESCE(zip, ?2) WHERE id = ?1",
                                    params![id, z],
                                )?;
                            }
                        }
                        "tags" => {
                            for tag in v.split([';', ',', '|']).map(str::trim).filter(|s| !s.is_empty()).take(20) {
                                let tag: String = tag.chars().take(60).collect();
                                contacts::add_tag(tx, &id, &tag, "import")?;
                            }
                        }
                        f if f.starts_with("field.") => {
                            let v: String = v.chars().take(500).collect();
                            contacts::set_field(tx, &id, &f[6..], &json!(v))?;
                        }
                        _ => {}
                    }
                }
                if let Some(t) = &extra_tag {
                    contacts::add_tag(tx, &id, t, "import")?;
                }
            }
            let _ = &uid;
            Ok((created, updated, skipped, problems))
        })
        .await?;
    audit::log(
        &state,
        Some(&user),
        "inbox.contact.imported",
        &format!(
            "{} imported a spreadsheet: {} new, {} updated, {} skipped",
            user.first_name(),
            created,
            updated,
            skipped
        ),
        None,
        json!({ "created": created, "updated": updated, "skipped": skipped }),
    )
    .await?;
    state.bus.publish("inbox.conversation.changed", json!({ "bulk": true }));
    state.bus.publish("inbox.tag.changed", json!({}));
    Ok(Json(json!({ "created": created, "updated": updated, "skipped": skipped, "problems": problems })))
}

/// The name a person shows under, for the merge picker.
pub fn label(name: Option<&str>, username: Option<&str>) -> String {
    contact_name(name, username)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn csv_reads_quotes_and_bom() {
        let (h, rows) = read_csv("\u{feff}Name,Email\n\"Doe, Sam\",sam@example.com\n,\n").unwrap();
        assert_eq!(h, vec!["Name", "Email"]);
        assert_eq!(rows, vec![vec!["Doe, Sam".to_string(), "sam@example.com".to_string()]]);
        assert!(read_csv("").is_err());
    }

    #[test]
    fn guesses_columns() {
        let keys = vec!["volunteer_shift".to_string()];
        assert_eq!(guess_target("E-mail address", &keys), "email");
        assert_eq!(guess_target("First Name", &keys), "first_name");
        assert_eq!(guess_target("Instagram", &keys), "username");
        assert_eq!(guess_target("Mobile", &keys), "phone");
        assert_eq!(guess_target("Volunteer shift", &keys), "field.volunteer_shift");
        assert_eq!(guess_target("Favourite colour", &keys), "skip");
    }

    #[test]
    fn field_values_are_checked() {
        assert_eq!(field_value("number", &Value::Null, "Age", &json!("1,200")).unwrap(), json!(1200.0));
        assert!(field_value("number", &Value::Null, "Age", &json!("lots")).is_err());
        assert_eq!(field_value("yes_no", &Value::Null, "Volunteer", &json!("Yes")).unwrap(), json!(true));
        assert!(field_value("choice", &json!(["A", "B"]), "Shirt", &json!("C")).is_err());
        assert_eq!(field_value("text", &Value::Null, "X", &json!("")).unwrap(), Value::Null);
    }
}
