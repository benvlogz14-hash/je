//! The file importer's API (mounted at `/api/imports`), plus the routes of the other parts of the hub.
//!
//! An import is a batch: made from a file (upload, watched folder, VAN export, a page the sign-in connector read),
//! shown as a preview with the guessed mapping, fixed by the person if needed, then imported. Everything that
//! shows a person's details needs `view_donors`; bringing files in needs `edit_fundraising`.

use std::collections::BTreeMap;

use hq_core::prelude::*;

use crate::detect::{self, Mapping};
use crate::ingest::{self, Outcome, Plan};
use crate::table::{self, Table};
use crate::{need_import, timeline};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/meta", get(meta))
        .route("/batches", get(list_batches).post(new_batch))
        .route("/batches/{id}", get(get_batch).patch(edit_batch).delete(remove_batch))
        .route("/batches/{id}/import", post(import_batch))
        .route("/unmatched", get(unmatched))
        .route("/people/{id}/link", post(link_person))
        .merge(timeline::routes())
        .merge(crate::folder::routes())
        .merge(crate::van::routes())
        .merge(crate::signin::routes())
}

async fn meta(AuthUser(_): AuthUser) -> Json<Value> {
    let kinds: Vec<Value> = detect::KINDS.iter().map(|(v, l)| json!({ "value": v, "label": l })).collect();
    let tools: Vec<Value> = detect::TOOLS.iter().map(|(v, l)| json!({ "value": v, "label": l })).collect();
    let fields: Vec<Value> = detect::FIELDS.iter().map(|(v, l, _)| json!({ "value": v, "label": l, "person": PERSON_FIELDS.contains(v) })).collect();
    Json(json!({ "kinds": kinds, "tools": tools, "fields": fields }))
}

/// Fields that name or reach a person: hidden from people who may not see donors.
pub const PERSON_FIELDS: &[&str] = &["van_id", "first_name", "last_name", "full_name", "email", "phone", "zip", "message", "subject", "notes"];

/// A batch row as stored.
#[derive(Clone, Debug)]
pub struct Batch {
    pub id: String,
    pub source: String,
    pub filename: String,
    pub file_id: Option<String>,
    pub kind: String,
    pub tool: String,
    pub layout_key: String,
    pub headers: Vec<String>,
    pub mapping: Mapping,
    pub status: String,
    pub sample: bool,
}

pub fn load_batch(c: &Connection, id: &str) -> Result<Option<(Batch, Value)>> {
    let Some(v) = db::row(c, "SELECT * FROM imp_batches WHERE id = ?1", [id])? else { return Ok(None) };
    let s = |k: &str| v.get(k).and_then(|x| x.as_str()).unwrap_or("").to_string();
    let headers: Vec<String> = serde_json::from_value(v["headers"].clone()).unwrap_or_default();
    let mapping: Mapping = serde_json::from_value(v["mapping"].clone()).unwrap_or_default();
    Ok(Some((
        Batch {
            id: s("id"),
            source: s("source"),
            filename: s("filename"),
            file_id: v["file_id"].as_str().map(str::to_string),
            kind: s("kind"),
            tool: s("tool"),
            layout_key: s("layout_key"),
            headers,
            mapping,
            status: s("status"),
            sample: v["sample"].as_i64() == Some(1),
        },
        v,
    )))
}

/// The bytes of a stored file (any purpose; callers check who may use it).
pub async fn file_bytes(state: &AppState, file_id: &str) -> Result<(String, Vec<u8>)> {
    if !ids::is_id(file_id, "fil") {
        return Err(not_found("file"));
    }
    let fid = file_id.to_string();
    let found: Option<(String, String)> = state
        .db
        .call(move |c| Ok(c.query_row("SELECT name, path FROM files WHERE id = ?1", [&fid], |r| Ok((r.get(0)?, r.get(1)?))).optional()?))
        .await?;
    let (name, path) = found.ok_or_else(|| not_found("file"))?;
    if !ids::is_id(&path, "fil") {
        return Err(not_found("file"));
    }
    let bytes = tokio::fs::read(state.cfg.files_dir().join(&path)).await.map_err(|_| not_found("file"))?;
    Ok((name, bytes))
}

pub async fn batch_table(state: &AppState, b: &Batch) -> Result<Table> {
    let fid = b.file_id.clone().ok_or_else(|| invalid("This import has no file any more. Please bring the file in again."))?;
    let (name, bytes) = file_bytes(state, &fid).await?;
    table::read(&name, &bytes).map_err(invalid)
}

/// Makes a batch from a table: the remembered layout when this file layout was mapped before, else the guess.
/// The table is kept as a file (CSV for tables that did not come from a file).
pub async fn create_batch(
    state: &AppState,
    source: &str,
    source_ref: Option<&str>,
    filename: &str,
    file_id: Option<String>,
    t: &Table,
    by: Option<&str>,
) -> Result<String> {
    let file_id = match file_id {
        Some(f) => f,
        None => {
            let name = if filename.to_lowercase().ends_with(".csv") { filename.to_string() } else { format!("{filename}.csv") };
            hq_core::files::store(state, &name, Some("text/csv"), table::to_csv(t), Some("import"), by).await?.id
        }
    };
    let key = detect::layout_key(&t.headers);
    let k2 = key.clone();
    let saved = state
        .db
        .call(move |c| db::row(c, "SELECT kind, tool, mapping_json FROM imp_layouts WHERE key = ?1", [k2]))
        .await?;
    let (kind, tool, mapping) = match saved {
        Some(v) => (
            v["kind"].as_str().unwrap_or("list").to_string(),
            v["tool"].as_str().unwrap_or("other").to_string(),
            serde_json::from_value::<Mapping>(v["mapping"].clone()).unwrap_or_default(),
        ),
        None => {
            let d = detect::detect(&t.headers);
            (d.kind, d.tool, d.mapping)
        }
    };
    let id = ids::new_id("imb");
    let (id2, source, source_ref, filename, by) =
        (id.clone(), source.to_string(), source_ref.map(str::to_string), filename.to_string(), by.map(str::to_string));
    let headers = serde_json::to_string(&t.headers)?;
    let mapping = serde_json::to_string(&mapping)?;
    let total = t.rows.len() as i64;
    state
        .db
        .call(move |c| {
            c.execute(
                "INSERT INTO imp_batches (id, source, source_ref, filename, file_id, kind, tool, layout_key, headers_json, mapping_json, rows_total, created_by, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
                params![id2, source, source_ref, filename, file_id, kind, tool, key, headers, mapping, total, by, time::now()],
            )?;
            Ok(())
        })
        .await?;
    state.bus.publish("imports.batch.changed", json!({ "id": id }));
    Ok(id)
}

/// Runs the import. `dry` rolls everything back (the preview's numbers).
pub async fn run(state: &AppState, b: &Batch, t: Table, dry: bool) -> Result<Outcome> {
    let tz = time::tz(state);
    let (bid, kind, tool, mapping, sample) = (b.id.clone(), b.kind.clone(), b.tool.clone(), b.mapping.clone(), b.sample);
    state
        .db
        .call(move |c| {
            let tx = c.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
            let out = ingest::apply(
                &tx,
                &t,
                &Plan { batch_id: &bid, kind: &kind, tool: &tool, mapping: &mapping, tz, sample, now: time::now_utc() },
            )?;
            if dry {
                tx.rollback()?;
            } else {
                tx.execute(
                    "UPDATE imp_batches SET status = 'done', rows_new = ?2, rows_dupe = ?3, rows_skipped = ?4, people_matched = ?5,
                       people_unmatched = ?6, counts_json = ?7, skips_json = ?8, imported_at = ?9, error = NULL WHERE id = ?1",
                    params![
                        bid, out.rows_new, out.rows_dupe, out.rows_skipped, out.people_matched, out.people_unmatched,
                        serde_json::to_string(&out.counts)?, serde_json::to_string(&out.skips)?, time::now()
                    ],
                )?;
                tx.commit()?;
            }
            Ok(out)
        })
        .await
}

/// Saves the batch's mapping as the remembered one for its file layout.
pub async fn remember_layout(state: &AppState, b: &Batch, by: Option<&str>) -> Result<()> {
    let (key, kind, tool, mapping, headers, by) = (
        b.layout_key.clone(),
        b.kind.clone(),
        b.tool.clone(),
        serde_json::to_string(&b.mapping)?,
        serde_json::to_string(&b.headers)?,
        by.map(str::to_string),
    );
    state
        .db
        .call(move |c| {
            c.execute(
                "INSERT INTO imp_layouts (key, kind, tool, mapping_json, headers_json, saved_by, saved_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
                 ON CONFLICT(key) DO UPDATE SET kind = excluded.kind, tool = excluded.tool, mapping_json = excluded.mapping_json,
                   headers_json = excluded.headers_json, saved_by = excluded.saved_by, saved_at = excluded.saved_at",
                params![key, kind, tool, mapping, headers, by, time::now()],
            )?;
            Ok(())
        })
        .await
}

/// "VAN export" / "Switchboard export" / "NGP export".
pub fn source_label(tool: &str, source: &str) -> String {
    let t = detect::tool_label(tool);
    match source {
        "signin" => format!("{t}, read by sign-in and sync"),
        "van_api" => "VAN, through the official connection".into(),
        _ if tool == "other" => "an imported file".into(),
        _ => format!("{t} export"),
    }
}

// ------------------------------------------------------------------------------------------------- handlers

#[derive(Deserialize)]
struct NewBatch {
    file_id: String,
}

async fn new_batch(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<NewBatch>) -> Result<Json<Value>> {
    need_import(&user)?;
    if !ids::is_id(&b.file_id, "fil") {
        return Err(not_found("file"));
    }
    let fid = b.file_id.clone();
    let cfg = state.cfg.clone();
    let f = state.db.call(move |c| hq_core::files::get(c, &cfg, &fid)).await?.ok_or_else(|| not_found("file"))?;
    let mine = f.uploaded_by.as_deref() == Some(user.id.as_str()) || user.can(Perm::ManageSettings);
    if !mine || f.purpose.as_deref() != Some("import") {
        return Err(not_found("file"));
    }
    let (name, bytes) = file_bytes(&state, &b.file_id).await?;
    let t = table::read(&name, &bytes).map_err(invalid)?;
    if t.rows.is_empty() {
        return Err(invalid("That file has column names but no rows under them."));
    }
    let id = create_batch(&state, "upload", None, &name, Some(b.file_id.clone()), &t, Some(&user.id)).await?;
    batch_view(&state, &user, &id).await.map(Json)
}

async fn get_batch(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    need_import(&user)?;
    batch_view(&state, &user, &id).await.map(Json)
}

/// Everything the mapping screen shows: the columns with the field each fills, a few rows (people's details only
/// for those who may see donors), and what importing would do right now (a dry run).
pub async fn batch_view(state: &AppState, user: &User, id: &str) -> Result<Value> {
    let id2 = id.to_string();
    let (b, row) = state.db.call(move |c| load_batch(c, &id2)).await?.ok_or_else(|| not_found("import"))?;
    let lk = b.layout_key.clone();
    let layout = state.db.call(move |c| db::row(c, "SELECT saved_at FROM imp_layouts WHERE key = ?1", [lk])).await?;
    let t = batch_table(state, &b).await?;
    let show = user.can(Perm::ViewDonors);
    let field_of = |h: &str| b.mapping.iter().find(|(_, v)| v.as_str() == h).map(|(k, _)| k.clone());
    let hidden: Vec<bool> = t
        .headers
        .iter()
        .map(|h| !show && field_of(h).map(|f| PERSON_FIELDS.contains(&f.as_str())).unwrap_or(true))
        .collect();
    let columns: Vec<Value> = t
        .headers
        .iter()
        .enumerate()
        .map(|(i, h)| {
            json!({
                "name": h, "field": field_of(h),
                "samples": if hidden[i] { Vec::<String>::new() } else {
                    t.rows.iter().map(|r| Table::cell(r, Some(i)).to_string()).filter(|s| !s.is_empty()).take(3).collect()
                },
            })
        })
        .collect();
    let rows: Vec<Vec<String>> = t
        .rows
        .iter()
        .take(8)
        .map(|r| (0..t.headers.len()).map(|i| if hidden[i] { "Hidden".into() } else { Table::cell(r, Some(i)).chars().take(80).collect() }).collect())
        .collect();
    let preview = if b.status == "preview" { Some(run(state, &b, t.clone(), true).await?) } else { None };
    let mut problems = Vec::new();
    let has = |f: &str| b.mapping.contains_key(f);
    if !(has("van_id") || has("email") || has("phone") || has("first_name") || has("last_name") || has("full_name")) {
        problems.push("Pick the column that says who each row is about (a VAN ID, email, phone or name).");
    }
    if b.kind != "list" && !has("date") {
        problems.push("Pick the date column.");
    }
    if matches!(b.kind.as_str(), "contributions" | "pledges") && !has("amount") {
        problems.push("Pick the amount column.");
    }
    if b.kind == "messages" && !has("message") && !has("subject") {
        problems.push("Pick the column with the message.");
    }
    Ok(json!({
        "id": b.id, "filename": b.filename, "source": b.source, "source_label": source_label(&b.tool, &b.source),
        "kind": b.kind, "kind_label": detect::kind_label(&b.kind), "tool": b.tool, "tool_label": detect::tool_label(&b.tool),
        "status": b.status, "rows_total": t.rows.len(), "columns": columns, "rows": rows, "people_hidden": !show,
        "layout_remembered": layout.is_some(), "layout_saved_at": layout.as_ref().and_then(|l| l["saved_at"].as_str().map(str::to_string)),
        "preview": preview, "problems": problems,
        "result": if b.status == "done" { json!({
            "rows_new": row["rows_new"], "rows_dupe": row["rows_dupe"], "rows_skipped": row["rows_skipped"],
            "people_matched": row["people_matched"], "people_unmatched": row["people_unmatched"], "counts": row["counts"],
            "skips": row["skips"], "imported_at": row["imported_at"],
        }) } else { Value::Null },
    }))
}

#[derive(Deserialize)]
struct EditBatch {
    kind: Option<String>,
    tool: Option<String>,
    /// field id -> header name, or null / "" to clear that field.
    mapping: Option<BTreeMap<String, Option<String>>>,
}

async fn edit_batch(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>, Json(e): Json<EditBatch>) -> Result<Json<Value>> {
    need_import(&user)?;
    let id2 = id.clone();
    let (mut b, _) = state.db.call(move |c| load_batch(c, &id2)).await?.ok_or_else(|| not_found("import"))?;
    if b.status != "preview" {
        return Err(conflict("This file was already imported. Bring it in again to change how it is read."));
    }
    if let Some(k) = e.kind {
        if !detect::KINDS.iter().any(|x| x.0 == k) {
            return Err(invalid("Please pick what the file holds from the list."));
        }
        b.kind = k;
    }
    if let Some(t) = e.tool {
        if !detect::TOOLS.iter().any(|x| x.0 == t) {
            return Err(invalid("Please pick the tool from the list."));
        }
        b.tool = t;
    }
    if let Some(m) = e.mapping {
        for (field, header) in m {
            if !detect::FIELDS.iter().any(|f| f.0 == field) {
                return Err(invalid("That is not a field we know."));
            }
            match header.filter(|h| !h.is_empty()) {
                Some(h) => {
                    if !b.headers.contains(&h) {
                        return Err(invalid("That column is not in the file."));
                    }
                    // One column fills one field.
                    b.mapping.retain(|_, v| v != &h);
                    b.mapping.insert(field, h);
                }
                None => {
                    b.mapping.remove(&field);
                }
            }
        }
    }
    let (bid, kind, tool, mapping) = (b.id.clone(), b.kind.clone(), b.tool.clone(), serde_json::to_string(&b.mapping)?);
    state
        .db
        .call(move |c| {
            c.execute("UPDATE imp_batches SET kind = ?2, tool = ?3, mapping_json = ?4 WHERE id = ?1", params![bid, kind, tool, mapping])?;
            Ok(())
        })
        .await?;
    batch_view(&state, &user, &id).await.map(Json)
}

#[derive(Deserialize, Default)]
struct ImportBody {
    #[serde(default = "yes")]
    remember: bool,
}
fn yes() -> bool {
    true
}

async fn import_batch(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>, body: Option<Json<ImportBody>>) -> Result<Json<Value>> {
    need_import(&user)?;
    let remember = body.map(|b| b.0.remember).unwrap_or(true);
    let id2 = id.clone();
    let (b, _) = state.db.call(move |c| load_batch(c, &id2)).await?.ok_or_else(|| not_found("import"))?;
    if b.status == "done" {
        return Err(conflict("This file was already imported."));
    }
    let out = finish_import(&state, &b, Some(&user), remember).await?;
    Ok(Json(json!({ "outcome": out, "batch": batch_view(&state, &user, &id).await? })))
}

/// Imports a batch for real: the rows, the remembered layout, the activity feed and the live event.
pub async fn finish_import(state: &AppState, b: &Batch, user: Option<&User>, remember: bool) -> Result<Outcome> {
    let t = batch_table(state, b).await?;
    let out = run(state, b, t, false).await?;
    if remember {
        remember_layout(state, b, user.map(|u| u.id.as_str())).await?;
    }
    let what = ingest::describe_counts(&out.counts);
    let who = user.map(|u| u.name.split_whitespace().next().unwrap_or("Someone").to_string());
    let summary = match who {
        Some(n) => format!("{n} imported {} from {} ({what})", b.filename, source_label(&b.tool, &b.source)),
        None => format!("Campaign HQ imported {} from {} ({what})", b.filename, source_label(&b.tool, &b.source)),
    };
    audit::log(state, user, "imports.batch.imported", &summary, Some(("import", &b.id)), json!({ "rows_new": out.rows_new })).await?;
    state.bus.publish("imports.batch.changed", json!({ "id": b.id }));
    state.bus.publish("imports.events.changed", json!({ "batch": b.id }));
    Ok(out)
}

#[derive(Deserialize)]
struct ListQ {
    limit: Option<i64>,
}

async fn list_batches(State(state): State<AppState>, AuthUser(user): AuthUser, Query(q): Query<ListQ>) -> Result<Json<Value>> {
    need_import(&user)?;
    let limit = q.limit.unwrap_or(30).clamp(1, 200);
    let items = state
        .db
        .call(move |c| {
            db::rows(
                c,
                "SELECT b.id, b.source, b.filename, b.kind, b.tool, b.status, b.rows_total, b.rows_new, b.rows_dupe, b.rows_skipped,
                        b.people_matched, b.people_unmatched, b.counts_json, b.created_at, b.imported_at, b.sample, u.name AS by_name
                 FROM imp_batches b LEFT JOIN users u ON u.id = b.created_by ORDER BY b.created_at DESC, b.id DESC LIMIT ?1",
                [limit],
            )
        })
        .await?;
    let items: Vec<Value> = items
        .into_iter()
        .map(|mut v| {
            let tool = v["tool"].as_str().unwrap_or("other").to_string();
            let source = v["source"].as_str().unwrap_or("upload").to_string();
            let kind = v["kind"].as_str().unwrap_or("list").to_string();
            v["source_label"] = json!(source_label(&tool, &source));
            v["kind_label"] = json!(detect::kind_label(&kind));
            v
        })
        .collect();
    Ok(Json(json!({ "items": items, "next": null })))
}

async fn remove_batch(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    need_import(&user)?;
    let id2 = id.clone();
    let (b, _) = state.db.call(move |c| load_batch(c, &id2)).await?.ok_or_else(|| not_found("import"))?;
    let bid = b.id.clone();
    let removed = state
        .db
        .tx(move |tx| {
            let n = tx.execute("DELETE FROM imp_events WHERE batch_id = ?1", [&bid])?;
            tx.execute("DELETE FROM imp_people WHERE id NOT IN (SELECT DISTINCT person_id FROM imp_events)", [])?;
            tx.execute("DELETE FROM imp_batches WHERE id = ?1", [&bid])?;
            Ok(n)
        })
        .await?;
    if b.status == "done" {
        let first = user.name.split_whitespace().next().unwrap_or("Someone").to_string();
        audit::log(&state, Some(&user), "imports.batch.undone", &format!("{first} took back the import of {} ({removed} lines)", b.filename), Some(("import", &b.id)), json!({})).await?;
    }
    state.bus.publish("imports.batch.changed", json!({ "id": id }));
    state.bus.publish("imports.events.changed", json!({ "batch": id }));
    Ok(Json(json!({ "removed": removed })))
}

async fn unmatched(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    user.need(Perm::ViewDonors)?;
    let (items, total) = state
        .db
        .call(|c| {
            let items = db::rows(
                c,
                "SELECT p.id, p.van_id, p.email, p.phone, p.first_name, p.last_name, p.zip,
                        COUNT(e.id) AS lines, MAX(e.at) AS last_at,
                        GROUP_CONCAT(DISTINCT e.kind) AS kinds
                 FROM imp_people p LEFT JOIN imp_events e ON e.person_id = p.id
                 WHERE p.donor_id IS NULL AND p.contact_id IS NULL
                 GROUP BY p.id ORDER BY last_at DESC LIMIT 200",
                [],
            )?;
            let total: i64 = db::one(c, "SELECT COUNT(*) FROM imp_people WHERE donor_id IS NULL AND contact_id IS NULL", [])?;
            Ok((items, total))
        })
        .await?;
    Ok(Json(json!({ "items": items, "total": total, "next": null })))
}

#[derive(Deserialize)]
struct LinkBody {
    donor_id: String,
}

async fn link_person(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>, Json(b): Json<LinkBody>) -> Result<Json<Value>> {
    need_import(&user)?;
    user.need(Perm::ViewDonors)?;
    let (pid, did) = (id.clone(), b.donor_id.clone());
    let ok = state
        .db
        .call(move |c| {
            let donor: Option<Option<String>> = c.query_row("SELECT contact_id FROM ab_donors WHERE id = ?1", [&did], |r| r.get(0)).optional()?;
            let Some(contact) = donor else { return Ok(false) };
            let n = c.execute(
                "UPDATE imp_people SET donor_id = ?2, contact_id = COALESCE(contact_id, ?3), match_how = 'by_hand', updated_at = ?4 WHERE id = ?1",
                params![pid, did, contact, time::now()],
            )?;
            Ok(n == 1)
        })
        .await?;
    if !ok {
        return Err(not_found("person"));
    }
    state.bus.publish("imports.events.changed", json!({ "person": id }));
    Ok(Json(json!({ "ok": true })))
}
