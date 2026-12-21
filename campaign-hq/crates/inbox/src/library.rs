//! The inbox's shared lists: tags, custom fields, segments (saved audiences), saved replies, and audience counts.

use hq_core::prelude::*;

use crate::util::{self, clean};

// ----- tags --------------------------------------------------------------------------------------------------------------

/// `GET /api/inbox/tags`: `{ items: [{ id, name, tone, count, created_at }] }`
pub async fn tags(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    user.need(Perm::ViewInbox)?;
    let items = state
        .db
        .call(|c| {
            db::rows(
                c,
                "SELECT t.id, t.name, t.tone, t.created_at,
                        (SELECT COUNT(*) FROM msg_contact_tags ct WHERE ct.tag_id = t.id) AS count
                 FROM msg_tags t ORDER BY t.name COLLATE NOCASE",
                [],
            )
        })
        .await?;
    Ok(Json(json!({ "items": items })))
}

#[derive(Deserialize)]
pub struct TagIn {
    pub name: Option<String>,
    pub tone: Option<String>,
}

/// `POST /api/inbox/tags` with `{ name, tone }`.
pub async fn add_tag(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Json(b): Json<TagIn>,
) -> Result<Json<Value>> {
    user.need(Perm::ReplyInbox)?;
    let name = clean(b.name.as_deref()).ok_or_else(|| invalid("A tag needs a name."))?;
    let tone = util::tone(b.tone.as_deref());
    let (n, t) = (name.clone(), tone.clone());
    let id = state
        .db
        .tx(move |tx| {
            let exists: Option<String> = tx
                .query_row("SELECT id FROM msg_tags WHERE name = ?1", [&n], |r| r.get(0))
                .optional()?;
            if exists.is_some() {
                return Err(conflict(format!("There is already a tag called {n}.")));
            }
            let id = contacts::ensure_tag(tx, &n)?;
            tx.execute("UPDATE msg_tags SET tone = ?2 WHERE id = ?1", params![id, t])?;
            Ok(id)
        })
        .await?;
    audit::log(
        &state,
        Some(&user),
        "inbox.tag.added",
        &format!("{} made a new tag: {}", user.first_name(), name),
        Some(("tag", &id)),
        json!({}),
    )
    .await?;
    state.bus.publish("inbox.tag.changed", json!({ "id": id }));
    Ok(Json(json!({ "id": id, "name": name, "tone": tone })))
}

/// `PATCH /api/inbox/tags/{id}` with `{ name, tone }`.
pub async fn edit_tag(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
    Json(b): Json<TagIn>,
) -> Result<Json<Value>> {
    user.need(Perm::EditAutomations)?;
    let name = clean(b.name.as_deref());
    if name.as_deref().map(|n| n.chars().count() > 60).unwrap_or(false) {
        return Err(invalid("Please keep tag names under 60 characters."));
    }
    let tone = b.tone.as_deref().map(|t| util::tone(Some(t)));
    let tid = id.clone();
    let old = state
        .db
        .tx(move |tx| {
            let old: String = tx
                .query_row("SELECT name FROM msg_tags WHERE id = ?1", [&tid], |r| r.get(0))
                .optional()?
                .ok_or_else(|| not_found("tag"))?;
            if let Some(n) = &name {
                let clash: Option<String> = tx
                    .query_row("SELECT id FROM msg_tags WHERE name = ?1 AND id != ?2", params![n, tid], |r| r.get(0))
                    .optional()?;
                if clash.is_some() {
                    return Err(conflict(format!("There is already a tag called {n}.")));
                }
                tx.execute("UPDATE msg_tags SET name = ?2 WHERE id = ?1", params![tid, n])?;
            }
            if let Some(t) = tone {
                tx.execute("UPDATE msg_tags SET tone = ?2 WHERE id = ?1", params![tid, t])?;
            }
            Ok(old)
        })
        .await?;
    audit::log(
        &state,
        Some(&user),
        "inbox.tag.edited",
        &format!("{} changed the {} tag", user.first_name(), old),
        Some(("tag", &id)),
        json!({}),
    )
    .await?;
    state.bus.publish("inbox.tag.changed", json!({ "id": id }));
    Ok(Json(json!({ "ok": true })))
}

/// `DELETE /api/inbox/tags/{id}`: removes the tag from everyone who had it.
pub async fn delete_tag(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
) -> Result<Json<Value>> {
    user.need(Perm::EditAutomations)?;
    let tid = id.clone();
    let (name, had) = state
        .db
        .tx(move |tx| {
            let name: String = tx
                .query_row("SELECT name FROM msg_tags WHERE id = ?1", [&tid], |r| r.get(0))
                .optional()?
                .ok_or_else(|| not_found("tag"))?;
            let had: i64 = db::one(tx, "SELECT COUNT(*) FROM msg_contact_tags WHERE tag_id = ?1", [&tid])?;
            tx.execute("DELETE FROM msg_contact_tags WHERE tag_id = ?1", [&tid])?;
            tx.execute("DELETE FROM msg_tags WHERE id = ?1", [&tid])?;
            Ok((name, had))
        })
        .await?;
    audit::log(
        &state,
        Some(&user),
        "inbox.tag.deleted",
        &format!("{} deleted the {} tag ({} had it)", user.first_name(), name, had),
        Some(("tag", &id)),
        json!({}),
    )
    .await?;
    state.bus.publish("inbox.tag.changed", json!({ "id": id }));
    state.bus.publish("inbox.conversation.changed", json!({ "bulk": true }));
    Ok(Json(json!({ "ok": true })))
}

// ----- custom fields ---------------------------------------------------------------------------------------------------

const FIELD_TYPES: &[&str] = &["text", "number", "date", "yes_no", "choice"];
const RESERVED: &[&str] = &["name", "email", "phone", "zip", "first_name", "username"];

/// `GET /api/inbox/fields`: `{ items: [{ key, label, type, options, created_at, used }] }`
pub async fn fields(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    user.need(Perm::ViewInbox)?;
    let items = state
        .db
        .call(|c| {
            let mut rows = db::rows(
                c,
                "SELECT key, label, type, options_json, created_at FROM msg_fields ORDER BY label COLLATE NOCASE",
                [],
            )?;
            for r in rows.iter_mut() {
                let key = r["key"].as_str().unwrap_or_default().to_string();
                let used: i64 = db::one(
                    c,
                    "SELECT COUNT(*) FROM msg_contacts WHERE json_extract(fields_json, ?1) IS NOT NULL",
                    [format!("$.{key}")],
                )?;
                if let Some(o) = r.as_object_mut() {
                    o.insert("used".into(), json!(used));
                }
            }
            Ok(rows)
        })
        .await?;
    Ok(Json(json!({ "items": items })))
}

#[derive(Deserialize)]
pub struct FieldIn {
    pub key: Option<String>,
    pub label: Option<String>,
    #[serde(rename = "type")]
    pub kind: Option<String>,
    pub options: Option<Vec<String>>,
}

/// A field key from a label: "Volunteer shift" → "volunteer_shift".
pub fn key_from(label: &str) -> String {
    let mut out = String::new();
    for ch in label.trim().to_lowercase().chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch);
        } else if !out.ends_with('_') && !out.is_empty() {
            out.push('_');
        }
    }
    out.trim_matches('_').chars().take(40).collect()
}

fn clean_options(kind: &str, options: Option<Vec<String>>) -> Result<Option<String>> {
    if kind != "choice" {
        return Ok(None);
    }
    let opts: Vec<String> = options
        .unwrap_or_default()
        .into_iter()
        .map(|o| o.trim().chars().take(60).collect::<String>())
        .filter(|o| !o.is_empty())
        .take(30)
        .collect();
    if opts.len() < 2 {
        return Err(invalid("A choice field needs at least two choices."));
    }
    Ok(Some(serde_json::to_string(&opts)?))
}

/// `POST /api/inbox/fields` with `{ label, type, options, key }`.
pub async fn add_field(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Json(b): Json<FieldIn>,
) -> Result<Json<Value>> {
    user.need(Perm::EditAutomations)?;
    let label = clean(b.label.as_deref()).ok_or_else(|| invalid("Give the field a name."))?;
    if label.chars().count() > 60 {
        return Err(invalid("Please keep field names under 60 characters."));
    }
    let key = clean(b.key.as_deref()).unwrap_or_else(|| key_from(&label));
    if !contacts::valid_field_key(&key) {
        return Err(invalid("Give the field a name with at least one letter or number."));
    }
    if RESERVED.contains(&key.as_str()) {
        return Err(invalid(format!("Every person already has {label}. Pick another name.")));
    }
    let kind = clean(b.kind.as_deref()).unwrap_or_else(|| "text".into());
    if !FIELD_TYPES.contains(&kind.as_str()) {
        return Err(invalid("Pick what kind of field it is."));
    }
    let options = clean_options(&kind, b.options)?;
    let (k, l, t) = (key.clone(), label.clone(), kind.clone());
    state
        .db
        .tx(move |tx| {
            let exists: i64 = db::one(tx, "SELECT COUNT(*) FROM msg_fields WHERE key = ?1", [&k])?;
            if exists > 0 {
                return Err(conflict("There is already a field with that name."));
            }
            tx.execute(
                "INSERT INTO msg_fields (key, label, type, options_json, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
                params![k, l, t, options, time::now()],
            )?;
            Ok(())
        })
        .await?;
    audit::log(
        &state,
        Some(&user),
        "inbox.field.added",
        &format!("{} added a field for people: {}", user.first_name(), label),
        Some(("field", &key)),
        json!({}),
    )
    .await?;
    state.bus.publish("inbox.field.changed", json!({ "key": key }));
    Ok(Json(json!({ "key": key, "label": label, "type": kind })))
}

/// `PATCH /api/inbox/fields/{key}` with `{ label, options }`.
pub async fn edit_field(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(key): Path<String>,
    Json(b): Json<FieldIn>,
) -> Result<Json<Value>> {
    user.need(Perm::EditAutomations)?;
    let label = clean(b.label.as_deref());
    if label.as_deref().map(|l| l.chars().count() > 60).unwrap_or(false) {
        return Err(invalid("Please keep field names under 60 characters."));
    }
    let k = key.clone();
    let opts_in = b.options;
    let name = state
        .db
        .tx(move |tx| {
            let (old, kind): (String, String) = tx
                .query_row("SELECT label, type FROM msg_fields WHERE key = ?1", [&k], |r| Ok((r.get(0)?, r.get(1)?)))
                .optional()?
                .ok_or_else(|| not_found("field"))?;
            if let Some(l) = &label {
                tx.execute("UPDATE msg_fields SET label = ?2 WHERE key = ?1", params![k, l])?;
            }
            if opts_in.is_some() {
                let o = clean_options(&kind, opts_in)?;
                tx.execute("UPDATE msg_fields SET options_json = ?2 WHERE key = ?1", params![k, o])?;
            }
            Ok(label.unwrap_or(old))
        })
        .await?;
    audit::log(
        &state,
        Some(&user),
        "inbox.field.edited",
        &format!("{} changed the {} field", user.first_name(), name),
        Some(("field", &key)),
        json!({}),
    )
    .await?;
    state.bus.publish("inbox.field.changed", json!({ "key": key }));
    Ok(Json(json!({ "ok": true })))
}

/// `DELETE /api/inbox/fields/{key}`: removes the field and everyone's value for it.
pub async fn delete_field(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(key): Path<String>,
) -> Result<Json<Value>> {
    user.need(Perm::EditAutomations)?;
    if !contacts::valid_field_key(&key) {
        return Err(not_found("field"));
    }
    let k = key.clone();
    let label = state
        .db
        .tx(move |tx| {
            let label: String = tx
                .query_row("SELECT label FROM msg_fields WHERE key = ?1", [&k], |r| r.get(0))
                .optional()?
                .ok_or_else(|| not_found("field"))?;
            tx.execute(
                "UPDATE msg_contacts SET fields_json = json_remove(fields_json, ?1)
                 WHERE json_extract(fields_json, ?1) IS NOT NULL",
                [format!("$.{k}")],
            )?;
            tx.execute("DELETE FROM msg_fields WHERE key = ?1", [&k])?;
            Ok(label)
        })
        .await?;
    audit::log(
        &state,
        Some(&user),
        "inbox.field.deleted",
        &format!("{} deleted the {} field", user.first_name(), label),
        Some(("field", &key)),
        json!({}),
    )
    .await?;
    state.bus.publish("inbox.field.changed", json!({ "key": key }));
    Ok(Json(json!({ "ok": true })))
}

// ----- audiences and segments ------------------------------------------------------------------------------------------

/// `{ total, can_message_now, opted_out }` for a rule set.
pub fn audience_counts(c: &Connection, rules: &audience::RuleSet) -> Result<Value> {
    let total = audience::count(c, rules)?;
    let (w, p) = audience::where_sql(rules);
    let extra = |field: &str| -> Result<i64> {
        let x = audience::RuleSet::all(vec![audience::Rule::new(field, "is", json!(true))]);
        let (w2, p2) = audience::where_sql(&x);
        let mut all = p.clone();
        all.extend(p2);
        util::one_i64(c, &format!("SELECT COUNT(*) FROM msg_contacts c WHERE ({w}) AND ({w2})"), &all)
    };
    Ok(json!({ "total": total, "can_message_now": extra("can_message_now")?, "opted_out": extra("opted_out")? }))
}

fn check_rules(rules: &audience::RuleSet) -> Result<()> {
    let problems = audience::validate(rules);
    if let Some(p) = problems.first() {
        return Err(invalid(p.clone()));
    }
    if rules.rules.len() > 30 {
        return Err(invalid("Please use at most 30 rules."));
    }
    Ok(())
}

#[derive(Deserialize)]
pub struct CountBody {
    #[serde(default)]
    pub rules: audience::RuleSet,
}

/// `POST /api/inbox/audience/count` with `{ rules }`: `{ total, can_message_now, opted_out }`.
pub async fn audience_count(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Json(b): Json<CountBody>,
) -> Result<Json<Value>> {
    user.need(Perm::ViewInbox)?;
    check_rules(&b.rules)?;
    let rules = b.rules;
    let out = state.db.call(move |c| audience_counts(c, &rules)).await?;
    Ok(Json(out))
}

/// `GET /api/inbox/segments`: `{ items: [{ id, name, rules, description, total, can_message_now, opted_out }] }`
pub async fn segments(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    user.need(Perm::ViewInbox)?;
    let items = state
        .db
        .call(|c| {
            let rows = db::rows(
                c,
                "SELECT s.id, s.name, s.filter_json, s.created_at, u.name AS created_by_name
                 FROM msg_segments s LEFT JOIN users u ON u.id = s.created_by ORDER BY s.name COLLATE NOCASE",
                [],
            )?;
            let mut out = Vec::new();
            for mut r in rows {
                let rules: audience::RuleSet = serde_json::from_value(r["filter"].clone()).unwrap_or_default();
                let counts = audience_counts(c, &rules)?;
                if let Some(o) = r.as_object_mut() {
                    o.insert("description".into(), json!(audience::describe(&rules)));
                    o.insert("rules".into(), serde_json::to_value(&rules)?);
                    o.remove("filter");
                    for k in ["total", "can_message_now", "opted_out"] {
                        o.insert(k.into(), counts[k].clone());
                    }
                }
                out.push(r);
            }
            Ok(out)
        })
        .await?;
    Ok(Json(json!({ "items": items })))
}

#[derive(Deserialize)]
pub struct SegmentIn {
    pub name: Option<String>,
    pub rules: Option<audience::RuleSet>,
}

/// `POST /api/inbox/segments` with `{ name, rules }`.
pub async fn add_segment(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Json(b): Json<SegmentIn>,
) -> Result<Json<Value>> {
    user.need(Perm::EditAutomations)?;
    let name = clean(b.name.as_deref()).ok_or_else(|| invalid("Give the group a name."))?;
    if name.chars().count() > 80 {
        return Err(invalid("Please keep the name under 80 characters."));
    }
    let rules = b.rules.unwrap_or_default();
    check_rules(&rules)?;
    if rules.rules.is_empty() {
        return Err(invalid("Add at least one rule, so the group is not simply everyone."));
    }
    let id = ids::new_id("seg");
    let (sid, n, by, raw) = (id.clone(), name.clone(), user.id.clone(), serde_json::to_string(&rules)?);
    state
        .db
        .call(move |c| {
            c.execute(
                "INSERT INTO msg_segments (id, name, filter_json, created_by, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
                params![sid, n, raw, by, time::now()],
            )?;
            Ok(())
        })
        .await?;
    audit::log(
        &state,
        Some(&user),
        "inbox.segment.added",
        &format!("{} saved a group of people: {}", user.first_name(), name),
        Some(("segment", &id)),
        json!({}),
    )
    .await?;
    state.bus.publish("inbox.segment.changed", json!({ "id": id }));
    Ok(Json(json!({ "id": id, "name": name, "description": audience::describe(&rules) })))
}

/// `PATCH /api/inbox/segments/{id}` with `{ name, rules }`.
pub async fn edit_segment(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
    Json(b): Json<SegmentIn>,
) -> Result<Json<Value>> {
    user.need(Perm::EditAutomations)?;
    let name = clean(b.name.as_deref());
    if let Some(r) = &b.rules {
        check_rules(r)?;
        if r.rules.is_empty() {
            return Err(invalid("Add at least one rule, so the group is not simply everyone."));
        }
    }
    let raw = b.rules.as_ref().map(serde_json::to_string).transpose()?;
    let sid = id.clone();
    let old = state
        .db
        .call(move |c| {
            let old: String = c
                .query_row("SELECT name FROM msg_segments WHERE id = ?1", [&sid], |r| r.get(0))
                .optional()?
                .ok_or_else(|| not_found("group"))?;
            c.execute(
                "UPDATE msg_segments SET name = COALESCE(?2, name), filter_json = COALESCE(?3, filter_json) WHERE id = ?1",
                params![sid, name, raw],
            )?;
            Ok(old)
        })
        .await?;
    audit::log(
        &state,
        Some(&user),
        "inbox.segment.edited",
        &format!("{} changed the group {}", user.first_name(), old),
        Some(("segment", &id)),
        json!({}),
    )
    .await?;
    state.bus.publish("inbox.segment.changed", json!({ "id": id }));
    Ok(Json(json!({ "ok": true })))
}

/// `DELETE /api/inbox/segments/{id}` (the people stay; only the saved filter goes).
pub async fn delete_segment(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
) -> Result<Json<Value>> {
    user.need(Perm::EditAutomations)?;
    let sid = id.clone();
    let name = state
        .db
        .call(move |c| {
            let name: String = c
                .query_row("SELECT name FROM msg_segments WHERE id = ?1", [&sid], |r| r.get(0))
                .optional()?
                .ok_or_else(|| not_found("group"))?;
            c.execute("DELETE FROM msg_segments WHERE id = ?1", [&sid])?;
            Ok(name)
        })
        .await?;
    audit::log(
        &state,
        Some(&user),
        "inbox.segment.deleted",
        &format!("{} deleted the group {}", user.first_name(), name),
        Some(("segment", &id)),
        json!({}),
    )
    .await?;
    state.bus.publish("inbox.segment.changed", json!({ "id": id }));
    Ok(Json(json!({ "ok": true })))
}

// ----- saved replies ---------------------------------------------------------------------------------------------------

/// `GET /api/inbox/replies`: `{ items: [{ id, title, body, shortcut }] }`
pub async fn replies(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    user.need(Perm::ViewInbox)?;
    let items = state
        .db
        .call(|c| {
            db::rows(
                c,
                "SELECT r.id, r.title, r.body, r.shortcut, r.created_at, u.name AS created_by_name
                 FROM msg_canned r LEFT JOIN users u ON u.id = r.created_by
                 ORDER BY COALESCE(r.shortcut, r.title) COLLATE NOCASE",
                [],
            )
        })
        .await?;
    Ok(Json(json!({ "items": items })))
}

#[derive(Deserialize)]
pub struct ReplyIn {
    pub title: Option<String>,
    pub body: Option<String>,
    pub shortcut: Option<String>,
}

fn clean_shortcut(s: Option<&str>) -> Result<Option<String>> {
    let Some(s) = clean(s) else { return Ok(None) };
    let s = s.trim_start_matches('/').to_lowercase();
    if s.is_empty() {
        return Ok(None);
    }
    if s.len() > 24 || !s.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return Err(invalid("A shortcut is one short word, like donate or volunteer."));
    }
    Ok(Some(s))
}

/// `POST /api/inbox/replies` with `{ title, body, shortcut }`.
pub async fn add_reply(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Json(b): Json<ReplyIn>,
) -> Result<Json<Value>> {
    user.need(Perm::ReplyInbox)?;
    let title = clean(b.title.as_deref()).ok_or_else(|| invalid("Give the saved reply a name."))?;
    let body = clean(b.body.as_deref()).ok_or_else(|| invalid("Write the reply."))?;
    if title.chars().count() > 80 || body.chars().count() > 1000 {
        return Err(invalid("Keep the name under 80 characters and the reply under 1,000."));
    }
    let shortcut = clean_shortcut(b.shortcut.as_deref())?;
    let id = ids::new_id("cnd");
    let (rid, t, bd, sc, by) = (id.clone(), title.clone(), body, shortcut.clone(), user.id.clone());
    state
        .db
        .tx(move |tx| {
            if let Some(s) = &sc {
                let clash: i64 = db::one(tx, "SELECT COUNT(*) FROM msg_canned WHERE shortcut = ?1", [s])?;
                if clash > 0 {
                    return Err(conflict(format!("Another saved reply already uses /{s}.")));
                }
            }
            tx.execute(
                "INSERT INTO msg_canned (id, title, body, shortcut, created_by, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![rid, t, bd, sc, by, time::now()],
            )?;
            Ok(())
        })
        .await?;
    audit::log(
        &state,
        Some(&user),
        "inbox.reply.added",
        &format!("{} saved a reply: {}", user.first_name(), title),
        Some(("saved_reply", &id)),
        json!({}),
    )
    .await?;
    state.bus.publish("inbox.reply.changed", json!({ "id": id }));
    Ok(Json(json!({ "id": id, "shortcut": shortcut })))
}

/// `PATCH /api/inbox/replies/{id}`
pub async fn edit_reply(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
    Json(b): Json<ReplyIn>,
) -> Result<Json<Value>> {
    user.need(Perm::ReplyInbox)?;
    let title = clean(b.title.as_deref());
    let body = clean(b.body.as_deref());
    if title.as_deref().map(|t| t.chars().count() > 80).unwrap_or(false)
        || body.as_deref().map(|t| t.chars().count() > 1000).unwrap_or(false)
    {
        return Err(invalid("Keep the name under 80 characters and the reply under 1,000."));
    }
    let shortcut_given = b.shortcut.is_some();
    let shortcut = clean_shortcut(b.shortcut.as_deref())?;
    let rid = id.clone();
    let old = state
        .db
        .tx(move |tx| {
            let old: String = tx
                .query_row("SELECT title FROM msg_canned WHERE id = ?1", [&rid], |r| r.get(0))
                .optional()?
                .ok_or_else(|| not_found("saved reply"))?;
            if let Some(s) = &shortcut {
                let clash: i64 =
                    db::one(tx, "SELECT COUNT(*) FROM msg_canned WHERE shortcut = ?1 AND id != ?2", params![s, rid])?;
                if clash > 0 {
                    return Err(conflict(format!("Another saved reply already uses /{s}.")));
                }
            }
            tx.execute(
                "UPDATE msg_canned SET title = COALESCE(?2, title), body = COALESCE(?3, body),
                   shortcut = CASE WHEN ?5 THEN ?4 ELSE shortcut END WHERE id = ?1",
                params![rid, title, body, shortcut, shortcut_given],
            )?;
            Ok(old)
        })
        .await?;
    audit::log(
        &state,
        Some(&user),
        "inbox.reply.edited",
        &format!("{} changed the saved reply {}", user.first_name(), old),
        Some(("saved_reply", &id)),
        json!({}),
    )
    .await?;
    state.bus.publish("inbox.reply.changed", json!({ "id": id }));
    Ok(Json(json!({ "ok": true })))
}

/// `DELETE /api/inbox/replies/{id}`
pub async fn delete_reply(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
) -> Result<Json<Value>> {
    user.need(Perm::ReplyInbox)?;
    let rid = id.clone();
    let title = state
        .db
        .call(move |c| {
            let t: String = c
                .query_row("SELECT title FROM msg_canned WHERE id = ?1", [&rid], |r| r.get(0))
                .optional()?
                .ok_or_else(|| not_found("saved reply"))?;
            c.execute("DELETE FROM msg_canned WHERE id = ?1", [&rid])?;
            Ok(t)
        })
        .await?;
    audit::log(
        &state,
        Some(&user),
        "inbox.reply.deleted",
        &format!("{} deleted the saved reply {}", user.first_name(), title),
        Some(("saved_reply", &id)),
        json!({}),
    )
    .await?;
    state.bus.publish("inbox.reply.changed", json!({ "id": id }));
    Ok(Json(json!({ "ok": true })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keys_from_labels() {
        assert_eq!(key_from("Volunteer shift"), "volunteer_shift");
        assert_eq!(key_from("  T-shirt size!! "), "t_shirt_size");
        assert_eq!(key_from("???"), "");
    }

    #[test]
    fn shortcuts() {
        assert_eq!(clean_shortcut(Some("/Donate")).unwrap().as_deref(), Some("donate"));
        assert!(clean_shortcut(Some("two words")).is_err());
        assert_eq!(clean_shortcut(Some("  ")).unwrap(), None);
    }
}
