//! HTTP: the ActBlue data page (`/api/actblue/...`, staff and up), the ActBlue card under Settings, Connections
//! (owners and admins) and the webhook receiver (`/hooks/actblue`, HTTP basic auth).

use axum::body::Body;
use axum::extract::Request;
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use base64::Engine;
use chrono::{Datelike, NaiveDate};
use hq_core::prelude::*;

use crate::api::{self, Creds};
use crate::csvfile;
use crate::jobs::{self, SECRET_ID, SECRET_KEY};
use crate::run;
use crate::webhook::{self, HookKind};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/status", get(status))
        .route("/imports", get(imports))
        .route("/imports/{id}", get(import_detail))
        .route("/imports/{id}/skipped.csv", get(skipped_csv))
        .route("/imports/{id}/stop", post(stop_import))
        .route("/uploads/preview", post(preview))
        .route("/uploads/import", post(start_import))
        .route("/sync", post(sync_now))
        .route("/backfill", post(backfill))
        .route("/webhooks", get(webhooks))
        .route("/webhooks/{id}/retry", post(retry_webhook))
        .route("/check", get(check))
        .route("/connection", get(connection))
        .route("/connection/api", post(connect_api).delete(disconnect_api))
        .route("/connection/api/test", post(test_api))
        .route("/connection/webhook", post(make_webhook).delete(remove_webhook))
        .route("/settings", patch(patch_settings))
}

pub fn public_routes() -> Router<AppState> {
    Router::new()
        .route("/hooks/actblue", post(hook_any))
        .route("/hooks/actblue/{kind}", post(hook_kind))
}

fn need_data(user: &User) -> Result<()> {
    if user.can(Perm::EditFundraising) || user.can(Perm::ManageConnections) {
        Ok(())
    } else {
        Err(forbidden("Only the campaign's staff and admins can see the ActBlue data page."))
    }
}

fn need_conn(user: &User) -> Result<()> {
    if user.can(Perm::ManageConnections) {
        Ok(())
    } else {
        Err(forbidden("Only an owner or admin can change the ActBlue connection."))
    }
}

fn need_edit(user: &User) -> Result<()> {
    if user.can(Perm::EditFundraising) {
        Ok(())
    } else {
        Err(forbidden("Only the campaign's staff and admins can bring in ActBlue data."))
    }
}

/// What the card remembers about the connection (setting `actblue.connection`). Never holds a secret.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct ConnMeta {
    pub api_connected_at: Option<String>,
    pub api_by: Option<String>,
    pub api_hint: Option<String>,
    pub last_test_at: Option<String>,
    pub last_test_ok: Option<bool>,
    pub last_test_message: Option<String>,
    pub webhook_user: Option<String>,
    pub webhook_created_at: Option<String>,
}

async fn meta(state: &AppState) -> Result<ConnMeta> {
    Ok(state.settings.get("actblue.connection").await?.unwrap_or_default())
}

const HOOK_HASH: &str = "actblue.webhook_password_hash";

fn hook_url(state: &AppState) -> String {
    state.cfg.url("/hooks/actblue")
}

// ---------------------------------------------------------------------------------------------------------------
// Status.

async fn status(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    need_data(&user)?;
    let st = jobs::sync_state(&state).await?;
    let m = meta(&state).await?;
    let connected = state.secrets.has(SECRET_ID).await? && state.secrets.has(SECRET_KEY).await?;
    let hook_on = state.secrets.has(HOOK_HASH).await?;
    let auto_sync: bool = state.settings.get_or("actblue.auto_sync", true).await?;
    let big: i64 = state.settings.get_or("actblue.big_gift_cents", 50_000).await?;
    let day_ago = time::fmt(time::now_utc() - chrono::Duration::hours(24));
    let data = state
        .db
        .call(move |c| {
            let totals = db::row(
                c,
                "SELECT COUNT(*) AS gifts, COALESCE(SUM(amount_cents - COALESCE(refund_cents, 0)), 0) AS net_cents,
                   MIN(paid_at) AS first_gift_at, MAX(paid_at) AS last_gift_at,
                   SUM(source = 'csv') AS from_upload, SUM(source = 'api') AS from_api,
                   SUM(source = 'webhook') AS from_webhook, SUM(source = 'demo') AS from_sample
                 FROM ab_contributions",
                [],
            )?;
            // People who gave, counted as the Donors page counts them (someone refunded in full did not give).
            let donors: i64 = db::one(c, "SELECT COUNT(*) FROM ab_donors WHERE total_cents > 0", [])?;
            let last_upload = db::row(
                c,
                "SELECT id, filename, finished_at, started_at, status, rows_new, rows_updated, rows_skipped
                 FROM ab_imports WHERE kind = 'csv_upload' ORDER BY started_at DESC LIMIT 1",
                [],
            )?;
            let hooks = db::row(
                c,
                "SELECT MAX(received_at) AS last_received_at,
                   COALESCE(SUM(received_at >= ?1), 0) AS received_24h,
                   COALESCE(SUM(received_at >= ?1 AND status = 'failed'), 0) AS failed_24h,
                   COALESCE(SUM(status = 'new'), 0) AS waiting
                 FROM ab_webhook_events",
                [&day_ago],
            )?;
            let running = db::rows(
                c,
                "SELECT id, kind, filename, status, progress, note, started_at, detected, date_from FROM ab_imports
                 WHERE status IN ('queued', 'running', 'waiting') ORDER BY started_at DESC LIMIT 10",
                [],
            )?;
            Ok((totals, donors, last_upload, hooks, running))
        })
        .await?;
    let (totals, donors, last_upload, hooks, running) = data;
    let next_run = st
        .last_run_at
        .as_deref()
        .and_then(time::parse)
        .map(|t| time::fmt(t + chrono::Duration::minutes(15)));
    let url = hook_url(&state);
    Ok(Json(json!({
        "totals": { "donors": donors, "gifts": totals.as_ref().map(|t| t["gifts"].clone()), "net_cents": totals.as_ref().map(|t| t["net_cents"].clone()),
                    "first_gift_at": totals.as_ref().map(|t| t["first_gift_at"].clone()), "last_gift_at": totals.as_ref().map(|t| t["last_gift_at"].clone()),
                    "from_upload": totals.as_ref().map(|t| t["from_upload"].clone()), "from_api": totals.as_ref().map(|t| t["from_api"].clone()),
                    "from_webhook": totals.as_ref().map(|t| t["from_webhook"].clone()), "from_sample": totals.as_ref().map(|t| t["from_sample"].clone()) },
        "upload": { "last": last_upload },
        "api": {
            "connected": connected, "auto_sync": auto_sync, "connected_at": m.api_connected_at,
            "last_run_at": st.last_run_at, "last_ok_at": st.last_ok_at, "last_error": st.last_error,
            "last_new": st.last_new, "paused_until": st.paused_until, "next_run_at": if connected && auto_sync { next_run } else { None },
        },
        "webhook": {
            "configured": hook_on, "url": url, "https_ok": url.starts_with("https://"),
            "last_received_at": hooks.as_ref().map(|h| h["last_received_at"].clone()),
            "received_24h": hooks.as_ref().map(|h| h["received_24h"].clone()),
            "failed_24h": hooks.as_ref().map(|h| h["failed_24h"].clone()),
            "waiting": hooks.as_ref().map(|h| h["waiting"].clone()),
        },
        "running": running,
        "big_gift_cents": big,
        "can": { "manage_connection": user.can(Perm::ManageConnections), "edit": user.can(Perm::EditFundraising) },
    })))
}

// ---------------------------------------------------------------------------------------------------------------
// Import history.

#[derive(Deserialize)]
struct ListQ {
    limit: Option<i64>,
    cursor: Option<String>,
    kind: Option<String>,
}

fn kind_label(k: &str) -> &'static str {
    match k {
        "csv_upload" => "File upload",
        "csv_api" => "ActBlue sync",
        "webhook_backfill" | "backfill" => "History load",
        "demo" => "Sample data",
        _ => "Import",
    }
}

const IMPORT_COLS: &str = "i.id, i.kind, i.filename, i.csv_type, i.date_from, i.date_to, i.started_at, i.finished_at,
    i.rows_total, i.rows_new, i.rows_updated, i.rows_unchanged, i.rows_skipped, i.status, i.error, i.note, i.progress,
    i.detected, u.name AS by_name";

fn label_import(mut v: Value) -> Value {
    let k = v["kind"].as_str().unwrap_or("").to_string();
    v["kind_label"] = json!(kind_label(&k));
    v
}

async fn imports(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Query(q): Query<ListQ>,
) -> Result<Json<Value>> {
    need_data(&user)?;
    let limit = q.limit.unwrap_or(25).clamp(1, 100);
    let offset: i64 = q.cursor.as_deref().and_then(|c| c.parse().ok()).unwrap_or(0).max(0);
    let kind = q.kind.filter(|k| matches!(k.as_str(), "csv_upload" | "csv_api" | "backfill"));
    let (items, total) = state
        .db
        .call(move |c| {
            let sql = format!(
                "SELECT {IMPORT_COLS} FROM ab_imports i LEFT JOIN users u ON u.id = i.by_user
                 WHERE (?1 IS NULL OR i.kind = ?1) ORDER BY i.started_at DESC, i.id DESC LIMIT ?2 OFFSET ?3"
            );
            let items = db::rows(c, &sql, params![kind, limit + 1, offset])?;
            let total: i64 = db::one(c, "SELECT COUNT(*) FROM ab_imports WHERE (?1 IS NULL OR kind = ?1)", params![kind])?;
            Ok((items, total))
        })
        .await?;
    let more = items.len() as i64 > limit;
    let items: Vec<Value> = items.into_iter().take(limit as usize).map(label_import).collect();
    Ok(Json(json!({
        "items": items,
        "next": if more { Some((offset + limit).to_string()) } else { None },
        "total": total,
    })))
}

async fn import_detail(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
) -> Result<Json<Value>> {
    need_data(&user)?;
    let (row, reasons) = state
        .db
        .call(move |c| {
            let sql = format!("SELECT {IMPORT_COLS} FROM ab_imports i LEFT JOIN users u ON u.id = i.by_user WHERE i.id = ?1");
            let row = db::row(c, &sql, [&id])?;
            let reasons = db::rows(
                c,
                "SELECT reason, COUNT(*) AS rows, MIN(row_number) AS first_row FROM ab_import_skips
                 WHERE import_id = ?1 GROUP BY reason ORDER BY rows DESC LIMIT 20",
                [&id],
            )?;
            Ok((row, reasons))
        })
        .await?;
    let row = row.ok_or_else(|| not_found("import"))?;
    Ok(Json(json!({ "import": label_import(row), "skip_reasons": reasons })))
}

/// Keeps a spreadsheet program from treating a cell as a formula.
fn cell(s: &str) -> String {
    let t = s.replace(['\r', '\n'], " ");
    if t.starts_with(['=', '+', '-', '@', '\t']) {
        format!("'{t}")
    } else {
        t
    }
}

async fn skipped_csv(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
) -> Result<Response> {
    need_data(&user)?;
    let iid = id.clone();
    let (exists, rows) = state
        .db
        .call(move |c| {
            let exists: i64 = db::one(c, "SELECT COUNT(*) FROM ab_imports WHERE id = ?1", [&iid])?;
            let mut st = c.prepare(
                "SELECT row_number, lineitem_id, receipt_id, reason FROM ab_import_skips WHERE import_id = ?1
                 ORDER BY row_number, rowid",
            )?;
            let rows = st
                .query_map([&iid], |r| {
                    Ok((
                        r.get::<_, Option<i64>>(0)?,
                        r.get::<_, Option<String>>(1)?,
                        r.get::<_, Option<String>>(2)?,
                        r.get::<_, String>(3)?,
                    ))
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            Ok((exists, rows))
        })
        .await?;
    if exists == 0 {
        return Err(not_found("import"));
    }
    let mut w = csv::WriterBuilder::new().terminator(csv::Terminator::CRLF).from_writer(Vec::new());
    let _ = w.write_record(["Row in the file", "Lineitem ID", "Receipt ID", "Why it was skipped"]);
    for (line, li, rc, reason) in rows {
        let _ = w.write_record([
            line.map(|l| l.to_string()).unwrap_or_default(),
            cell(&li.unwrap_or_default()),
            cell(&rc.unwrap_or_default()),
            cell(&reason),
        ]);
    }
    let bytes = w.into_inner().unwrap_or_default();
    let safe: String = id.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '_').collect();
    let mut res = Response::new(Body::from(bytes));
    res.headers_mut().insert(header::CONTENT_TYPE, "text/csv; charset=utf-8".parse().expect("header"));
    res.headers_mut().insert(
        header::CONTENT_DISPOSITION,
        format!("attachment; filename=\"skipped-rows-{safe}.csv\"").parse().expect("header"),
    );
    res.headers_mut().insert(header::CACHE_CONTROL, "no-store".parse().expect("header"));
    Ok(res)
}

async fn stop_import(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
) -> Result<Json<Value>> {
    need_edit(&user)?;
    let iid = id.clone();
    let row: Option<(String, String)> = state
        .db
        .call(move |c| Ok(c.query_row("SELECT status, kind FROM ab_imports WHERE id = ?1", [&iid], |r| Ok((r.get(0)?, r.get(1)?))).optional()?))
        .await?;
    let (status, kind) = row.ok_or_else(|| not_found("import"))?;
    if !matches!(status.as_str(), "queued" | "running" | "waiting") {
        return Err(conflict("That import has already finished."));
    }
    run::set_import(&state, &id, "failed", Some(&format!("Stopped by {}.", user.first_name())), None).await?;
    audit::log(
        &state,
        Some(&user),
        "actblue.import.stopped",
        &format!("{} stopped an ActBlue {}", user.first_name(), kind_label(&kind).to_lowercase()),
        Some(("import", &id)),
        json!({}),
    )
    .await?;
    Ok(Json(json!({ "ok": true })))
}

// ---------------------------------------------------------------------------------------------------------------
// Upload.

#[derive(Deserialize)]
struct FileBody {
    file_id: String,
}

/// The upload must be an import file this person uploaded (owners and admins may use anyone's).
async fn own_upload(state: &AppState, user: &User, file_id: &str) -> Result<(String, Vec<u8>)> {
    if !ids::is_id(file_id, "fil") {
        return Err(not_found("file"));
    }
    let fid = file_id.to_string();
    let cfg = state.cfg.clone();
    let f = state
        .db
        .call(move |c| hq_core::files::get(c, &cfg, &fid))
        .await?
        .ok_or_else(|| not_found("file"))?;
    let mine = f.uploaded_by.as_deref() == Some(user.id.as_str()) || user.can(Perm::ManageSettings);
    if !mine || f.purpose.as_deref() != Some("import") {
        return Err(not_found("file"));
    }
    jobs::file_bytes(state, file_id).await
}

async fn preview(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Json(b): Json<FileBody>,
) -> Result<Json<Value>> {
    need_edit(&user)?;
    let (name, bytes) = own_upload(&state, &user, &b.file_id).await?;
    let parsed = csvfile::parse(&bytes).map_err(invalid)?;
    let show_people = user.can(Perm::ViewDonors);
    let sample = csvfile::sample(&parsed, 6, show_people);
    let columns = parsed.layout.columns();
    let kind = parsed.layout.kind;
    let mut ok = 0i64;
    let mut skipped = Vec::new();
    let mut ids: Vec<String> = Vec::new();
    let mut total_cents = 0i64;
    let (mut first, mut last): (Option<String>, Option<String>) = (None, None);
    for r in &parsed.rows {
        match &r.result {
            Ok(crate::model::Record::Gift(g)) => {
                ok += 1;
                total_cents += g.amount_cents;
                ids.push(g.lineitem_id.clone());
                let d = time::fmt(g.paid_at);
                if first.as_ref().map(|f| &d < f).unwrap_or(true) {
                    first = Some(d.clone());
                }
                if last.as_ref().map(|l| &d > l).unwrap_or(true) {
                    last = Some(d);
                }
            }
            Ok(crate::model::Record::Cancel(c)) => {
                ok += 1;
                ids.push(c.receipt_id.clone());
            }
            Err(e) => skipped.push(json!({ "line": r.line, "reason": e, "lineitem_id": r.lineitem_id })),
        }
    }
    let cancels = kind == csvfile::FileKind::Cancellations;
    let already: i64 = state
        .db
        .call(move |c| {
            let mut n = 0i64;
            let sql = if cancels {
                "SELECT COUNT(*) FROM ab_recurring WHERE id = ?1 AND status IN ('cancelled', 'lapsed')"
            } else {
                "SELECT COUNT(*) FROM ab_contributions WHERE lineitem_id = ?1"
            };
            let mut st = c.prepare_cached(sql)?;
            for id in &ids {
                n += st.query_row([id], |r| r.get::<_, i64>(0))?;
            }
            Ok(n)
        })
        .await?;
    Ok(Json(json!({
        "file_id": b.file_id,
        "filename": name,
        "kind": kind.as_str(),
        "kind_label": kind.label(),
        "rows": parsed.rows.len(),
        "ok_rows": ok,
        "skipped_rows": skipped.len(),
        "skipped_sample": skipped.into_iter().take(8).collect::<Vec<_>>(),
        "already_here": already,
        "total_cents": total_cents,
        "first_at": first,
        "last_at": last,
        "columns": columns,
        "sample": sample,
    })))
}

async fn start_import(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Json(b): Json<FileBody>,
) -> Result<Json<Value>> {
    need_edit(&user)?;
    let (name, bytes) = own_upload(&state, &user, &b.file_id).await?;
    let layout = csvfile::layout(&bytes).map_err(invalid)?;
    let import_id = run::create_import(
        &state,
        run::NewImport {
            kind: "csv_upload",
            filename: Some(name.clone()),
            csv_type: None,
            date_from: None,
            date_to: None,
            by: Some(user.id.clone()),
            file_id: Some(b.file_id.clone()),
            detected: Some(layout.kind.as_str().into()),
            note: Some("Waiting to start".into()),
        },
    )
    .await?;
    let job_id = state
        .jobs
        .enqueue_unique(
            "actblue.import.csv",
            &format!("actblue.import:{import_id}"),
            json!({ "import_id": import_id, "file_id": b.file_id, "by": user.id }),
            time::now_utc(),
        )
        .await?;
    let iid = import_id.clone();
    let jid = job_id.clone();
    state
        .db
        .call(move |c| {
            c.execute("UPDATE ab_imports SET job_id = ?2 WHERE id = ?1", params![iid, jid])?;
            Ok(())
        })
        .await?;
    audit::log(
        &state,
        Some(&user),
        "actblue.import.started",
        &format!("{} started adding an ActBlue file ({})", user.first_name(), name),
        Some(("import", &import_id)),
        json!({}),
    )
    .await?;
    Ok(Json(json!({ "import_id": import_id, "job_id": job_id })))
}

// ---------------------------------------------------------------------------------------------------------------
// CSV API: sync and backfill.

async fn sync_now(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    need_edit(&user)?;
    if jobs::creds(&state).await?.is_none() {
        return Err(invalid(
            "ActBlue's API is not connected yet. An owner or admin can connect it on Settings, Connections, ActBlue.",
        ));
    }
    let st = jobs::sync_state(&state).await?;
    if let Some(p) = st.paused_until.as_deref().and_then(time::parse) {
        if p > time::now_utc() {
            return Err(AppError::TooMany(
                "ActBlue asked us to slow down. Please try again in a few minutes.".into(),
            ));
        }
    }
    let job_id = state
        .jobs
        .enqueue_unique("actblue.sync", "actblue.sync.manual", json!({ "manual": true, "by": user.id }), time::now_utc())
        .await?;
    audit::log(&state, Some(&user), "actblue.sync.requested", &format!("{} asked ActBlue for the newest gifts", user.first_name()), None, json!({})).await?;
    Ok(Json(json!({ "job_id": job_id })))
}

#[derive(Deserialize)]
struct BackfillBody {
    from: String,
}

async fn backfill(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Json(b): Json<BackfillBody>,
) -> Result<Json<Value>> {
    need_edit(&user)?;
    if jobs::creds(&state).await?.is_none() {
        return Err(invalid(
            "ActBlue's API is not connected yet. An owner or admin can connect it on Settings, Connections, ActBlue. \
             You can also upload a file from ActBlue's Downloads page instead.",
        ));
    }
    let from = time::parse_date(&b.from)?;
    let today = time::parse_date(&time::today(time::tz(&state)))?;
    if from > today {
        return Err(invalid("Please pick a start date that is not in the future."));
    }
    if from < NaiveDate::from_ymd_opt(2004, 1, 1).unwrap_or(from) {
        return Err(invalid("Please pick a start date after 2004, when ActBlue began."));
    }
    let busy: i64 = state
        .db
        .call(|c| db::one(c, "SELECT COUNT(*) FROM ab_imports WHERE kind = 'backfill' AND status IN ('queued', 'running', 'waiting')", []))
        .await?;
    if busy > 0 {
        return Err(conflict("A history load is already running. Please wait for it to finish or stop it first."));
    }
    let months = (today.year() - from.year()) * 12 + today.month() as i32 - from.month() as i32 + 1;
    let fs = from.format("%Y-%m-%d").to_string();
    let import_id = run::create_import(
        &state,
        run::NewImport {
            kind: "backfill",
            filename: None,
            csv_type: Some(jobs::SYNC_TYPES.join(",")),
            date_from: Some(fs.clone()),
            date_to: Some(time::today(time::tz(&state))),
            by: Some(user.id.clone()),
            file_id: None,
            detected: None,
            note: Some(format!("Waiting to start ({months} months)")),
        },
    )
    .await?;
    let job_id = state
        .jobs
        .enqueue("actblue.backfill", json!({ "import_id": import_id, "cursor": fs, "by": user.id }))
        .await?;
    audit::log(
        &state,
        Some(&user),
        "actblue.backfill.started",
        &format!("{} started loading ActBlue history from {}", user.first_name(), from.format("%B %-d, %Y")),
        Some(("import", &import_id)),
        json!({}),
    )
    .await?;
    Ok(Json(json!({ "import_id": import_id, "job_id": job_id, "months": months })))
}

// ---------------------------------------------------------------------------------------------------------------
// Webhook deliveries.

async fn webhooks(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Query(q): Query<ListQ>,
) -> Result<Json<Value>> {
    need_data(&user)?;
    let limit = q.limit.unwrap_or(20).clamp(1, 100);
    let items = state
        .db
        .call(move |c| {
            db::rows(
                c,
                "SELECT id, received_at, kind, status, error, result, lineitem_ids, amount_cents, processed_at
                 FROM ab_webhook_events ORDER BY received_at DESC, id DESC LIMIT ?1",
                [limit],
            )
        })
        .await?;
    Ok(Json(json!({ "items": items, "next": null })))
}

async fn retry_webhook(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
) -> Result<Json<Value>> {
    need_edit(&user)?;
    let wid = id.clone();
    let n: i64 = state
        .db
        .call(move |c| db::one(c, "SELECT COUNT(*) FROM ab_webhook_events WHERE id = ?1", [&wid]))
        .await?;
    if n == 0 {
        return Err(not_found("delivery"));
    }
    jobs::process_webhook(&state, &id).await?;
    let wid = id.clone();
    let row = state
        .db
        .call(move |c| db::row(c, "SELECT id, status, error, result FROM ab_webhook_events WHERE id = ?1", [&wid]))
        .await?;
    Ok(Json(row.unwrap_or(Value::Null)))
}

// ---------------------------------------------------------------------------------------------------------------
// Data check.

async fn check(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    need_data(&user)?;
    let tz = time::tz(&state);
    let today = time::parse_date(&time::today(tz))?;
    let month_start = NaiveDate::from_ymd_opt(today.year(), today.month(), 1).unwrap_or(today);
    let (ms, me) = time::range_bounds_utc(&month_start.format("%Y-%m-%d").to_string(), &today.format("%Y-%m-%d").to_string(), tz)?;
    let stale = time::fmt(time::now_utc() - chrono::Duration::days(2));
    let people = user.can(Perm::ViewDonors);
    let out = state
        .db
        .call(move |c| {
            let no_ref = db::row(
                c,
                "SELECT COUNT(*) AS count, COALESCE(SUM(amount_cents), 0) AS cents,
                   COALESCE(SUM(paid_at >= ?1 AND paid_at < ?2), 0) AS month_count,
                   COALESCE(SUM(CASE WHEN paid_at >= ?1 AND paid_at < ?2 THEN amount_cents ELSE 0 END), 0) AS month_cents
                 FROM ab_contributions WHERE (refcode IS NULL OR refcode = '') AND status != 'refunded'",
                params![ms, me],
            )?;
            let refunds = db::row(
                c,
                "SELECT COUNT(*) AS count, COALESCE(SUM(COALESCE(refund_cents, amount_cents)), 0) AS cents
                 FROM ab_contributions WHERE status IN ('refunded', 'partially_refunded') AND refunded_at >= ?1 AND refunded_at < ?2",
                params![ms, me],
            )?;
            let refund_list = db::rows(
                c,
                "SELECT lineitem_id, refunded_at, COALESCE(refund_cents, amount_cents) AS cents, donor_id, first_name, last_name, refcode
                 FROM ab_contributions WHERE status IN ('refunded', 'partially_refunded') AND refunded_at >= ?1 AND refunded_at < ?2
                 ORDER BY refunded_at DESC LIMIT 20",
                params![ms, me],
            )?;
            let groups = db::rows(
                c,
                "SELECT lower(first_name) AS f, lower(last_name) AS l, COUNT(*) AS n FROM ab_donors
                 WHERE first_name IS NOT NULL AND last_name IS NOT NULL AND first_name != '' AND last_name != ''
                 GROUP BY lower(first_name), lower(last_name) HAVING COUNT(*) > 1 ORDER BY n DESC LIMIT 25",
                [],
            )?;
            let mut dups = Vec::new();
            for g in &groups {
                let donors = db::rows(
                    c,
                    "SELECT id, first_name, last_name, email, city, state, zip, gift_count, total_cents, last_gift_at
                     FROM ab_donors WHERE lower(first_name) = ?1 AND lower(last_name) = ?2 ORDER BY total_cents DESC LIMIT 6",
                    params![g["f"].as_str(), g["l"].as_str()],
                )?;
                dups.push(donors);
            }
            let dup_groups: i64 = db::one(
                c,
                "SELECT COUNT(*) FROM (SELECT 1 FROM ab_donors WHERE first_name IS NOT NULL AND last_name IS NOT NULL
                   AND first_name != '' AND last_name != '' GROUP BY lower(first_name), lower(last_name) HAVING COUNT(*) > 1)",
                [],
            )?;
            let unconfirmed: i64 = db::one(
                c,
                "SELECT COUNT(*) FROM ab_contributions WHERE csv_seen_at IS NULL AND source = 'webhook' AND paid_at < ?1",
                [&stale],
            )?;
            let failed_hooks: i64 = db::one(c, "SELECT COUNT(*) FROM ab_webhook_events WHERE status = 'failed'", [])?;
            let top_forms_no_ref = db::rows(
                c,
                "SELECT COALESCE(form_name, '') AS form_name, COUNT(*) AS count, SUM(amount_cents) AS cents
                 FROM ab_contributions WHERE (refcode IS NULL OR refcode = '') AND status != 'refunded'
                 GROUP BY form_name ORDER BY cents DESC LIMIT 5",
                [],
            )?;
            Ok((no_ref, refunds, refund_list, dups, dup_groups, unconfirmed, failed_hooks, top_forms_no_ref))
        })
        .await?;
    let (no_ref, refunds, mut refund_list, mut dups, dup_groups, unconfirmed, failed_hooks, top_forms) = out;
    if !people {
        for r in refund_list.iter_mut() {
            r["first_name"] = Value::Null;
            r["last_name"] = Value::Null;
        }
        dups.clear();
    }
    Ok(Json(json!({
        "month_start": month_start.format("%Y-%m-%d").to_string(),
        "no_refcode": no_ref,
        "no_refcode_forms": top_forms,
        "refunds_month": refunds,
        "refunds": refund_list,
        "duplicates": dups,
        "duplicate_groups": dup_groups,
        "unconfirmed": unconfirmed,
        "failed_webhooks": failed_hooks,
    })))
}

// ---------------------------------------------------------------------------------------------------------------
// The ActBlue card (Settings, Connections).

async fn connection(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    need_conn(&user)?;
    let m = meta(&state).await?;
    let connected = state.secrets.has(SECRET_ID).await? && state.secrets.has(SECRET_KEY).await?;
    let hook_on = state.secrets.has(HOOK_HASH).await?;
    let st = jobs::sync_state(&state).await?;
    let auto_sync: bool = state.settings.get_or("actblue.auto_sync", true).await?;
    let big: i64 = state.settings.get_or("actblue.big_gift_cents", 50_000).await?;
    let last_hook: Option<String> = state
        .db
        .call(|c| db::one(c, "SELECT MAX(received_at) FROM ab_webhook_events", []))
        .await?;
    let url = hook_url(&state);
    Ok(Json(json!({
        "api": {
            "connected": connected, "client_id_hint": if connected { m.api_hint.clone() } else { None },
            "connected_at": if connected { m.api_connected_at.clone() } else { None },
            "last_test_at": m.last_test_at, "last_test_ok": m.last_test_ok, "last_test_message": m.last_test_message,
            "last_ok_at": st.last_ok_at, "last_error": st.last_error, "auto_sync": auto_sync,
        },
        "webhook": {
            "configured": hook_on, "url": url, "https_ok": url.starts_with("https://"),
            "username": if hook_on { m.webhook_user.clone() } else { None },
            "created_at": if hook_on { m.webhook_created_at.clone() } else { None },
            "last_received_at": last_hook,
            "addresses": {
                "contributions": state.cfg.url("/hooks/actblue/contributions"),
                "refunds": state.cfg.url("/hooks/actblue/refunds"),
                "cancellations": state.cfg.url("/hooks/actblue/cancellations"),
            },
        },
        "big_gift_cents": big,
    })))
}

#[derive(Deserialize)]
struct ApiBody {
    client_id: String,
    client_secret: String,
}

fn hint(id: &str) -> String {
    let tail: String = id.chars().rev().take(4).collect::<Vec<_>>().into_iter().rev().collect();
    format!("ends in {tail}")
}

async fn connect_api(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Json(b): Json<ApiBody>,
) -> Result<Json<Value>> {
    need_conn(&user)?;
    let id = b.client_id.trim().to_string();
    let secret = b.client_secret.trim().to_string();
    if id.is_empty() || secret.is_empty() {
        return Err(invalid("Please paste both the client id and the client secret from ActBlue."));
    }
    if id.len() > 200 || secret.len() > 500 || id.contains(':') || id.chars().any(char::is_whitespace) || secret.chars().any(char::is_control) {
        return Err(invalid("That does not look like an ActBlue API client id. Please copy it again from ActBlue (Admin, API Credentials)."));
    }
    let c = Creds { client_id: id.clone(), client_secret: secret.clone() };
    if let Err(e) = api::test(&state, &c).await {
        let mut m = meta(&state).await?;
        m.last_test_at = Some(time::now());
        m.last_test_ok = Some(false);
        m.last_test_message = Some(e.message());
        state.settings.set("actblue.connection", &m, Some(&user.id)).await?;
        return Err(e.into());
    }
    state.secrets.set(SECRET_ID, &id).await?;
    state.secrets.set(SECRET_KEY, &secret).await?;
    let mut m = meta(&state).await?;
    m.api_connected_at = Some(time::now());
    m.api_by = Some(user.id.clone());
    m.api_hint = Some(hint(&id));
    m.last_test_at = Some(time::now());
    m.last_test_ok = Some(true);
    m.last_test_message = Some("ActBlue accepted the credentials.".into());
    state.settings.set("actblue.connection", &m, Some(&user.id)).await?;
    let mut st = jobs::sync_state(&state).await?;
    st.creds_bad = false;
    st.last_error = None;
    state.settings.set("actblue.sync", &st, None).await?;
    audit::log(&state, Some(&user), "actblue.api.connected", &format!("{} connected ActBlue's API", user.first_name()), None, json!({})).await?;
    state.bus.publish("actblue.connection.changed", json!({}));
    // The first sync starts straight away.
    let job_id = state
        .jobs
        .enqueue_unique("actblue.sync", "actblue.sync.manual", json!({ "manual": true, "by": user.id }), time::now_utc())
        .await?;
    Ok(Json(json!({ "ok": true, "message": "ActBlue accepted the credentials. The first sync has started.", "job_id": job_id })))
}

async fn test_api(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    need_conn(&user)?;
    let c = jobs::creds(&state).await?.ok_or_else(|| invalid("ActBlue's API is not connected yet. Please paste the credentials first."))?;
    let r = api::test(&state, &c).await;
    let mut m = meta(&state).await?;
    m.last_test_at = Some(time::now());
    m.last_test_ok = Some(r.is_ok());
    m.last_test_message = Some(match &r {
        Ok(()) => "ActBlue accepted the credentials.".into(),
        Err(e) => e.message(),
    });
    state.settings.set("actblue.connection", &m, Some(&user.id)).await?;
    state.bus.publish("actblue.connection.changed", json!({}));
    Ok(Json(json!({ "ok": r.is_ok(), "message": m.last_test_message })))
}

async fn disconnect_api(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    need_conn(&user)?;
    state.secrets.delete(SECRET_ID).await?;
    state.secrets.delete(SECRET_KEY).await?;
    let mut m = meta(&state).await?;
    m.api_connected_at = None;
    m.api_hint = None;
    m.api_by = None;
    m.last_test_ok = None;
    m.last_test_message = None;
    state.settings.set("actblue.connection", &m, Some(&user.id)).await?;
    audit::log(&state, Some(&user), "actblue.api.disconnected", &format!("{} disconnected ActBlue's API", user.first_name()), None, json!({})).await?;
    state.bus.publish("actblue.connection.changed", json!({}));
    Ok(Json(json!({ "ok": true })))
}

async fn make_webhook(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    need_conn(&user)?;
    let username = format!("campaignhq-{}", ids::short_code(6).to_lowercase());
    let password = ids::token();
    state.secrets.set(HOOK_HASH, &hook_digest(&username, &password)).await?;
    let mut m = meta(&state).await?;
    let renewed = m.webhook_user.is_some();
    m.webhook_user = Some(username.clone());
    m.webhook_created_at = Some(time::now());
    state.settings.set("actblue.connection", &m, Some(&user.id)).await?;
    audit::log(
        &state,
        Some(&user),
        "actblue.webhook.credentials",
        &format!(
            "{} {} the ActBlue webhook username and password",
            user.first_name(),
            if renewed { "made a new" } else { "made" }
        ),
        None,
        json!({}),
    )
    .await?;
    state.bus.publish("actblue.connection.changed", json!({}));
    // The password is shown this once (it is stored only as a fingerprint); a new one can be made any time.
    Ok(Json(json!({ "url": hook_url(&state), "username": username, "password": password })))
}

async fn remove_webhook(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    need_conn(&user)?;
    state.secrets.delete(HOOK_HASH).await?;
    let mut m = meta(&state).await?;
    m.webhook_user = None;
    m.webhook_created_at = None;
    state.settings.set("actblue.connection", &m, Some(&user.id)).await?;
    audit::log(&state, Some(&user), "actblue.webhook.removed", &format!("{} turned off ActBlue webhooks", user.first_name()), None, json!({})).await?;
    state.bus.publish("actblue.connection.changed", json!({}));
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
struct SettingsBody {
    big_gift_cents: Option<i64>,
    auto_sync: Option<bool>,
}

async fn patch_settings(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Json(b): Json<SettingsBody>,
) -> Result<Json<Value>> {
    need_conn(&user)?;
    let mut said = Vec::new();
    if let Some(c) = b.big_gift_cents {
        if !(0..=100_000_000).contains(&c) {
            return Err(invalid("Please enter an amount between $0 and $1,000,000 (0 turns the alert off)."));
        }
        state.settings.set("actblue.big_gift_cents", &c, Some(&user.id)).await?;
        said.push(if c == 0 {
            "turned off big-gift alerts".to_string()
        } else {
            format!("set big-gift alerts to {} and up", money::fmt_whole(c))
        });
    }
    if let Some(a) = b.auto_sync {
        state.settings.set("actblue.auto_sync", &a, Some(&user.id)).await?;
        said.push(if a { "turned on the 15-minute ActBlue sync".into() } else { "paused the 15-minute ActBlue sync".into() });
    }
    if !said.is_empty() {
        audit::log(&state, Some(&user), "actblue.settings.changed", &format!("{} {}", user.first_name(), said.join(" and ")), None, json!({})).await?;
        state.bus.publish("actblue.connection.changed", json!({}));
    }
    Ok(Json(json!({ "ok": true })))
}

// ---------------------------------------------------------------------------------------------------------------
// Webhook receiver.

/// The stored fingerprint of the username and password ActBlue sends (the password itself is never stored).
pub fn hook_digest(user: &str, password: &str) -> String {
    use sha2::Digest;
    let mut h = sha2::Sha256::new();
    h.update(b"campaign-hq-actblue-webhook\0");
    h.update(user.as_bytes());
    h.update(b"\0");
    h.update(password.as_bytes());
    hex::encode(h.finalize())
}

fn same(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// Checks HTTP basic auth against the stored fingerprint, in constant time.
async fn hook_auth_ok(state: &AppState, headers: &HeaderMap) -> bool {
    let Ok(Some(stored)) = state.secrets.get(HOOK_HASH).await else { return false };
    let Some(v) = headers.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok()) else { return false };
    let Some(b64) = v.strip_prefix("Basic ").or_else(|| v.strip_prefix("basic ")) else { return false };
    let Ok(raw) = base64::engine::general_purpose::STANDARD.decode(b64.trim()) else { return false };
    let Ok(pair) = String::from_utf8(raw) else { return false };
    let Some((u, p)) = pair.split_once(':') else { return false };
    same(hook_digest(u, p).as_bytes(), stored.as_bytes())
}

async fn hook_any(State(state): State<AppState>, req: Request) -> Response {
    receive(state, None, req).await
}

async fn hook_kind(State(state): State<AppState>, Path(kind): Path<String>, req: Request) -> Response {
    match HookKind::from_path(&kind) {
        Some(k) => receive(state, Some(k), req).await,
        None => (StatusCode::NOT_FOUND, Json(json!({ "error": { "code": "not_found", "message": "Unknown address." } }))).into_response(),
    }
}

/// Stores each delivery and answers 200 at once; a job processes it. Auth is checked before the body is read.
/// A body we cannot understand still gets 200 (ActBlue does not retry a 4xx) and is flagged for a person.
async fn receive(state: AppState, kind: Option<HookKind>, req: Request) -> Response {
    let unauthorized = || {
        let mut r = (
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": { "code": "unauthorized", "message": "Sign-in required." } })),
        )
            .into_response();
        r.headers_mut().insert(header::WWW_AUTHENTICATE, "Basic realm=\"Campaign HQ\"".parse().expect("header"));
        r
    };
    if !hook_auth_ok(&state, req.headers()).await {
        return unauthorized();
    }
    let bytes = match axum::body::to_bytes(req.into_body(), 1024 * 1024).await {
        Ok(b) => b,
        Err(_) => {
            return (StatusCode::PAYLOAD_TOO_LARGE, Json(json!({ "error": { "code": "too_large", "message": "Too large." } }))).into_response()
        }
    };
    let text = String::from_utf8_lossy(&bytes).into_owned();
    let parsed: Option<Value> = serde_json::from_slice(&bytes).ok();
    let k = kind.unwrap_or_else(|| parsed.as_ref().map(webhook::kind_of).unwrap_or(HookKind::Unknown));
    let (ids_list, amount) = parsed.as_ref().map(webhook::summary).unwrap_or_default();
    let id = ids::new_id("abw");
    let (wid, kstr, ok_json) = (id.clone(), k.as_str().to_string(), parsed.is_some());
    let ids_txt = ids_list.join(",");
    let stored = state
        .db
        .call(move |c| {
            c.execute(
                "INSERT INTO ab_webhook_events (id, received_at, kind, payload, status, error, lineitem_ids, amount_cents)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                params![
                    wid,
                    time::now(),
                    kstr,
                    text,
                    if ok_json { "new" } else { "failed" },
                    if ok_json { None } else { Some("The delivery was not JSON.") },
                    if ids_txt.is_empty() { None } else { Some(ids_txt) },
                    if amount > 0 { Some(amount) } else { None }
                ],
            )?;
            Ok(())
        })
        .await;
    if stored.is_err() {
        // Let ActBlue retry later.
        return (StatusCode::SERVICE_UNAVAILABLE, Json(json!({ "ok": false }))).into_response();
    }
    if ok_json {
        let _ = state
            .jobs
            .enqueue_unique("actblue.webhook.process", &format!("actblue.webhook:{id}"), json!({ "id": id }), time::now_utc())
            .await;
    }
    state.bus.publish("actblue.webhook.received", json!({ "id": id }));
    (StatusCode::OK, Json(json!({ "ok": true }))).into_response()
}
