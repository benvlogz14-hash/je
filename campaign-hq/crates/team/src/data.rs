//! Settings, Data: what is stored, export everything as CSV files in a zip, a backup copy of the database (made with
//! SQLite's backup API), the job list with Retry, and sample data on or off.

use axum::body::Body;
use axum::http::{header, HeaderValue, StatusCode};
use axum::response::Response;
use hq_core::prelude::*;
use rusqlite::types::ValueRef;

use crate::zip::ZipWriter;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/data/summary", get(summary))
        .route("/data/export", get(export))
        .route("/data/backup", get(backup))
        .route("/data/jobs", get(jobs))
        .route("/data/jobs/{id}/retry", post(retry_job))
        .route("/data/jobs/{id}/cancel", post(cancel_job))
        .route("/data/sample", get(sample_state).post(set_sample))
}

/// Tables never exported: sign-in secrets and machine bookkeeping.
const SKIP_TABLES: &[&str] = &[
    "secrets",
    "sessions",
    "invites",
    "jobs",
    "chat_reads",
    "notification_reads",
    "team_task_reminders",
    "ab_webhook_events",
    "msg_webhook_events",
    "channels_oauth",
];

/// Columns never exported.
const SKIP_COLUMNS: &[&str] = &[
    "password_hash",
    "token_hash",
    "ip_hash",
    "ip",
    "user_agent",
    "nonce",
];

/// What people call the main tables (the rest keep their own names).
fn table_label(t: &str) -> Option<&'static str> {
    Some(match t {
        "users" => "Team members",
        "activity" => "Activity feed",
        "notifications" => "Notices under the bell",
        "settings" => "Settings",
        "files" => "Uploaded files (details only)",
        "links" => "Tracked links",
        "link_clicks" => "Link clicks",
        "attributions" => "Gifts tied to links",
        "ab_contributions" => "ActBlue gifts",
        "ab_donors" => "Donors",
        "ab_recurring" => "Recurring gifts",
        "ab_imports" => "ActBlue imports",
        "ab_forms" => "ActBlue forms",
        "fr_refcodes" => "Ref codes",
        "fr_goals" => "Fundraising goals",
        "fr_call_sheets" => "Call sheets",
        "fr_call_items" => "Call time calls",
        "fr_pledges" => "Pledges",
        "fin_accounts" => "Bank accounts",
        "fin_categories" => "Spending categories",
        "fin_vendors" => "Vendors",
        "fin_transactions" => "Money in and out",
        "fin_budgets" => "Budget",
        "fin_debts" => "Debts",
        "msg_channels" => "Instagram and Facebook accounts",
        "msg_contacts" => "People we message",
        "msg_tags" => "Tags",
        "msg_messages" => "Messages",
        "msg_comments" => "Comments",
        "msg_segments" => "Segments",
        "msg_canned" => "Saved replies",
        "flow_flows" => "Flows",
        "flow_runs" => "Flow runs",
        "bc_broadcasts" => "Broadcasts",
        "seq_sequences" => "Sequences",
        "gr_tools" => "Growth tools",
        "sch_events" => "Schedule events",
        "chat_messages" => "Team chat",
        "team_threads" => "Chat threads",
        "tasks" => "Tasks",
        "approvals" => "Approvals",
        "kb_articles" => "Approved answers",
        "ai_usage" => "Assistant usage",
        _ => return None,
    })
}

fn quote_ident(s: &str) -> String {
    format!("\"{}\"", s.replace('"', "\"\""))
}

/// A cell for the CSV. Text that a spreadsheet would run as a formula gets a leading apostrophe.
fn cell(v: ValueRef<'_>) -> String {
    match v {
        ValueRef::Null => String::new(),
        ValueRef::Integer(i) => i.to_string(),
        ValueRef::Real(f) => f.to_string(),
        ValueRef::Text(t) => safe_text(&String::from_utf8_lossy(t)),
        ValueRef::Blob(b) => format!("({} bytes)", b.len()),
    }
}

/// Spreadsheet programs treat `=`, `+`, `-`, `@`, tab and carriage return at the start of a cell as a formula.
pub fn safe_text(s: &str) -> String {
    match s.chars().next() {
        Some('=' | '+' | '-' | '@' | '\t' | '\r') => format!("'{s}"),
        _ => s.to_string(),
    }
}

/// Every exportable table as `(file name, csv bytes, rows)`, plus the read-me. Runs on a database thread.
pub fn export_tables(c: &Connection) -> Result<Vec<(String, Vec<u8>, usize, Option<&'static str>)>> {
    let tables: Vec<String> = {
        let mut st = c.prepare(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
             AND substr(name, 1, 1) <> '_' ORDER BY name",
        )?;
        let v = st
            .query_map([], |r| r.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        v
    };
    let mut out = Vec::new();
    for t in tables {
        if SKIP_TABLES.contains(&t.as_str()) {
            continue;
        }
        let cols: Vec<String> = {
            let mut st = c.prepare(&format!("PRAGMA table_info({})", quote_ident(&t)))?;
            let v = st
                .query_map([], |r| r.get::<_, String>(1))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            v.into_iter()
                .filter(|col| !SKIP_COLUMNS.contains(&col.as_str()))
                .collect()
        };
        if cols.is_empty() {
            continue;
        }
        let select = cols.iter().map(|c| quote_ident(c)).collect::<Vec<_>>().join(", ");
        // Secret-like settings (the Meta verify token and the like) stay out of the download.
        let filter = if t == "settings" {
            " WHERE key NOT LIKE '%token%' AND key NOT LIKE '%secret%' AND key NOT LIKE '%password%'"
        } else {
            ""
        };
        let mut st = c.prepare(&format!("SELECT {select} FROM {}{filter}", quote_ident(&t)))?;
        let mut w = csv::Writer::from_writer(Vec::new());
        w.write_record(&cols)
            .map_err(|e| hq_core::internal(format!("csv: {e}")))?;
        let mut rows = st.query([])?;
        let mut n = 0usize;
        while let Some(r) = rows.next()? {
            let mut rec = Vec::with_capacity(cols.len());
            for i in 0..cols.len() {
                rec.push(cell(r.get_ref(i)?));
            }
            w.write_record(&rec)
                .map_err(|e| hq_core::internal(format!("csv: {e}")))?;
            n += 1;
        }
        let bytes = w
            .into_inner()
            .map_err(|e| hq_core::internal(format!("csv: {e}")))?;
        out.push((format!("{t}.csv"), bytes, n, table_label(&t)));
    }
    Ok(out)
}

fn download(bytes: Vec<u8>, mime: &'static str, file_name: &str) -> Response {
    let mut res = Response::new(Body::from(bytes));
    *res.status_mut() = StatusCode::OK;
    let h = res.headers_mut();
    h.insert(header::CONTENT_TYPE, HeaderValue::from_static(mime));
    if let Ok(v) = HeaderValue::from_str(&format!("attachment; filename=\"{file_name}\"")) {
        h.insert(header::CONTENT_DISPOSITION, v);
    }
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    h.insert("x-content-type-options", HeaderValue::from_static("nosniff"));
    res
}

fn slug(s: &str) -> String {
    let mut out = String::new();
    for c in s.chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c.to_ascii_lowercase());
        } else if !out.ends_with('-') && !out.is_empty() {
            out.push('-');
        }
        if out.len() >= 40 {
            break;
        }
    }
    let t = out.trim_matches('-').to_string();
    if t.is_empty() {
        "campaign-hq".into()
    } else {
        t
    }
}

/// `GET /api/team/data/export` (ExportData): a zip with one CSV file per table and a read-me. Passwords, sign-in
/// tokens and saved secrets are never in it.
async fn export(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Response> {
    user.need(Perm::ExportData)?;
    let campaign = Campaign::load(&state).await?;
    let files = state.db.call(|c| export_tables(c)).await?;
    let now = time::now_utc();
    let mut readme = format!(
        "Campaign HQ export for {}\r\nMade {} by {}.\r\n\r\nOne CSV file per kind of record. Money is in cents (12345 = $123.45). Times are UTC.\r\n\
         Passwords, sign-in links and saved keys for ActBlue, Meta, Google and Claude are not included.\r\n\
         Text that starts with = + - or @ has an apostrophe in front so spreadsheets do not run it.\r\n\r\nFiles:\r\n",
        if campaign.name.is_empty() { "your campaign" } else { &campaign.name },
        time::fmt(now),
        user.name
    );
    let mut zip = ZipWriter::new(now);
    let mut total = 0usize;
    for (name, bytes, rows, label) in &files {
        readme.push_str(&format!(
            "  {name}: {}{rows} rows\r\n",
            label.map(|l| format!("{l}, ")).unwrap_or_default()
        ));
        total += rows;
        zip.add(&format!("campaign-hq-export/{name}"), bytes);
    }
    zip.add("campaign-hq-export/READ-ME.txt", readme.as_bytes());
    let bytes = zip.finish();
    audit::log(
        &state,
        Some(&user),
        "data.export.made",
        &format!("{} downloaded an export of everything ({} records)", user.first_name(), total),
        None,
        json!({ "files": files.len() }),
    )
    .await?;
    let name = format!(
        "{}-export-{}.zip",
        slug(&campaign.name),
        time::local_date(now, time::tz(&state))
    );
    Ok(download(bytes, "application/zip", &name))
}

/// `GET /api/team/data/backup` (ExportData): a copy of the whole database file, made with SQLite's backup API (safe
/// while the app is running). Saved keys stay encrypted; they need this server's secret key to read.
async fn backup(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Response> {
    user.need(Perm::ExportData)?;
    // The file holds every account's password check, so only the owner takes it away.
    if user.role != hq_core::auth::Role::Owner {
        return Err(hq_core::forbidden(
            "Only the campaign's owner can download a full backup. You can still download everything as spreadsheets.",
        ));
    }
    let dir = state.cfg.data_dir.join("tmp");
    tokio::fs::create_dir_all(&dir).await?;
    let path = dir.join(format!("backup-{}.sqlite", ids::short_code(16)));
    let p = path.clone();
    let made = state
        .db
        .call(move |c| {
            c.backup(rusqlite::MAIN_DB, &p, None)?;
            Ok(())
        })
        .await;
    let bytes = match made {
        Ok(()) => tokio::fs::read(&path).await,
        Err(e) => {
            let _ = tokio::fs::remove_file(&path).await;
            return Err(e);
        }
    };
    let _ = tokio::fs::remove_file(&path).await;
    let bytes = bytes?;
    let campaign = Campaign::load(&state).await?;
    let now = time::now_utc();
    audit::log(
        &state,
        Some(&user),
        "data.backup.made",
        &format!("{} downloaded a backup copy of the database", user.first_name()),
        None,
        json!({ "bytes": bytes.len() }),
    )
    .await?;
    let name = format!(
        "{}-backup-{}.sqlite",
        slug(&campaign.name),
        time::local_date(now, time::tz(&state))
    );
    Ok(download(bytes, "application/vnd.sqlite3", &name))
}

/// `GET /api/team/data/summary` (ManageSettings): `{ groups: [{ label, count }], tables, db_bytes, sample_data,
/// failed_jobs }`.
async fn summary(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    user.need(Perm::ManageSettings)?;
    let sample: bool = state.settings.get_or("campaign.sample_data", false).await?;
    let out = state
        .db
        .call(|c| {
            let count = |t: &str| -> Result<i64> {
                let exists: Option<i64> = c
                    .query_row(
                        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1",
                        [t],
                        |r| r.get(0),
                    )
                    .optional()?;
                if exists.is_none() {
                    return Ok(0);
                }
                db::one(c, &format!("SELECT COUNT(*) FROM {}", quote_ident(t)), [])
            };
            let groups = vec![
                json!({ "key": "people", "label": "Team members", "icon": "users", "count": count("users")? }),
                json!({ "key": "gifts", "label": "ActBlue gifts", "icon": "hand-coins", "count": count("ab_contributions")? }),
                json!({ "key": "donors", "label": "Donors", "icon": "heart", "count": count("ab_donors")? }),
                json!({ "key": "money", "label": "Money in and out", "icon": "landmark", "count": count("fin_transactions")? }),
                json!({ "key": "contacts", "label": "People we message", "icon": "messages-square", "count": count("msg_contacts")? }),
                json!({ "key": "messages", "label": "Messages", "icon": "message-circle", "count": count("msg_messages")? }),
                json!({ "key": "flows", "label": "Flows", "icon": "workflow", "count": count("flow_flows")? }),
                json!({ "key": "events", "label": "Schedule events", "icon": "calendar-days", "count": count("sch_events")? }),
                json!({ "key": "tasks", "label": "Tasks", "icon": "list-checks", "count": count("tasks")? }),
                json!({ "key": "chat", "label": "Team chat messages", "icon": "message-circle", "count": count("chat_messages")? }),
                json!({ "key": "activity", "label": "Activity lines", "icon": "clock", "count": count("activity")? }),
            ];
            let pages: i64 = db::one(c, "PRAGMA page_count", [])?;
            let size: i64 = db::one(c, "PRAGMA page_size", [])?;
            let failed: i64 = db::one(c, "SELECT COUNT(*) FROM jobs WHERE status = 'failed'", [])?;
            Ok(json!({ "groups": groups, "db_bytes": pages * size, "failed_jobs": failed }))
        })
        .await?;
    let mut out = out;
    out["sample_data"] = Value::Bool(sample);
    Ok(Json(out))
}

/// A plain name for a job kind ("actblue.sync" becomes "ActBlue sync").
pub fn job_label(kind: &str) -> String {
    let known = match kind {
        "actblue.sync" => Some("Copying gifts from ActBlue"),
        "schedule.sync" => Some("Syncing the Google Calendar"),
        "core.cleanup" => Some("Tidying up old sign-ins"),
        "team.task_reminders" => Some("Task reminders"),
        _ => None,
    };
    if let Some(k) = known {
        return k.into();
    }
    let words = kind.replace(['.', '_'], " ");
    let words = words
        .split_whitespace()
        .map(|w| match w {
            "actblue" => "ActBlue".to_string(),
            "ai" => "assistant".to_string(),
            "dm" => "DM".to_string(),
            "ig" => "Instagram".to_string(),
            other => other.to_string(),
        })
        .collect::<Vec<_>>()
        .join(" ");
    let mut c = words.chars();
    match c.next() {
        Some(f) => f.to_uppercase().collect::<String>() + c.as_str(),
        None => "A background job".into(),
    }
}

#[derive(Deserialize)]
struct JobsQuery {
    status: Option<String>,
    limit: Option<i64>,
}

/// `GET /api/team/data/jobs?status=failed|queued|running|done`: `{ items, counts }` (ManageSettings). Payloads are
/// never sent.
async fn jobs(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Query(q): Query<JobsQuery>,
) -> Result<Json<Value>> {
    user.need(Perm::ManageSettings)?;
    let status = q.status.unwrap_or_else(|| "failed".into());
    if !matches!(status.as_str(), "failed" | "queued" | "running" | "done" | "cancelled") {
        return Err(invalid("Please pick failed, waiting, running or done."));
    }
    let n = q.limit.unwrap_or(50).clamp(1, 200);
    let (items, counts) = state
        .db
        .call(move |c| {
            let items = hq_core::jobs::recent(c, &status, n)?;
            let counts = db::row(
                c,
                "SELECT COALESCE(SUM(status = 'queued'), 0) AS queued, COALESCE(SUM(status = 'running'), 0) AS running,
                        COALESCE(SUM(status = 'failed'), 0) AS failed, COALESCE(SUM(status = 'done'), 0) AS done
                 FROM jobs",
                [],
            )?;
            Ok((items, counts))
        })
        .await?;
    let items: Vec<Value> = items
        .into_iter()
        .map(|mut j| {
            j["label"] = Value::from(job_label(j["kind"].as_str().unwrap_or("")));
            j
        })
        .collect();
    Ok(Json(json!({ "items": items, "counts": counts })))
}

/// `POST /api/team/data/jobs/{id}/retry` (ManageSettings): runs a failed job again.
async fn retry_job(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
) -> Result<Json<Value>> {
    user.need(Perm::ManageSettings)?;
    let job = state.jobs.get(&id).await?.ok_or_else(|| not_found("job"))?;
    if !state.jobs.retry(&id).await? {
        return Err(conflict("Only a job that failed can be tried again."));
    }
    let label = job_label(job["kind"].as_str().unwrap_or(""));
    audit::log(
        &state,
        Some(&user),
        "data.job.retried",
        &format!("{} tried a failed job again: {}", user.first_name(), label.to_lowercase()),
        Some(("job", &id)),
        json!({}),
    )
    .await?;
    state
        .bus
        .publish("jobs.progress", json!({ "id": id, "status": "queued" }));
    Ok(Json(json!({ "ok": true })))
}

/// `POST /api/team/data/jobs/{id}/cancel` (ManageSettings): a waiting job will not run.
async fn cancel_job(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
) -> Result<Json<Value>> {
    user.need(Perm::ManageSettings)?;
    let job = state.jobs.get(&id).await?.ok_or_else(|| not_found("job"))?;
    if !state.jobs.cancel(&id).await? {
        return Err(conflict("Only a waiting job can be cancelled."));
    }
    let label = job_label(job["kind"].as_str().unwrap_or(""));
    audit::log(
        &state,
        Some(&user),
        "data.job.cancelled",
        &format!("{} cancelled a waiting job: {}", user.first_name(), label.to_lowercase()),
        Some(("job", &id)),
        json!({}),
    )
    .await?;
    state
        .bus
        .publish("jobs.progress", json!({ "id": id, "status": "cancelled" }));
    Ok(Json(json!({ "ok": true })))
}

/// `GET /api/team/data/sample` (ManageSettings): `{ on }`.
async fn sample_state(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    user.need(Perm::ManageSettings)?;
    let on: bool = state.settings.get_or("campaign.sample_data", false).await?;
    Ok(Json(json!({ "on": on })))
}

#[derive(Deserialize)]
struct SampleBody {
    on: Option<bool>,
}

/// `POST /api/team/data/sample` with `{ on: true }` (fill the app with the made-up "Jane Doe for State Senate"
/// records) or `{ on: false }` (remove them and the label). ManageSettings.
async fn set_sample(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Json(b): Json<SampleBody>,
) -> Result<Json<Value>> {
    user.need(Perm::ManageSettings)?;
    let on = b.on.ok_or_else(|| invalid("Please switch sample data on or off."))?;
    let report = if on {
        Some(hq_demo::seed(&state).await?)
    } else {
        hq_demo::clear(&state).await?;
        None
    };
    audit::log(
        &state,
        Some(&user),
        if on { "data.sample.added" } else { "data.sample.cleared" },
        &if on {
            format!("{} added the sample data", user.first_name())
        } else {
            format!("{} removed the sample data", user.first_name())
        },
        None,
        json!({}),
    )
    .await?;
    Ok(Json(json!({ "on": on, "report": report })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formulas_are_defused() {
        assert_eq!(safe_text("=HYPERLINK(\"x\")"), "'=HYPERLINK(\"x\")");
        assert_eq!(safe_text("@SUM(A1)"), "'@SUM(A1)");
        assert_eq!(safe_text("Jane"), "Jane");
        assert_eq!(cell(ValueRef::Integer(-500)), "-500");
        assert_eq!(slug("Jane Doe for State Senate"), "jane-doe-for-state-senate");
        assert_eq!(job_label("actblue.sync"), "Copying gifts from ActBlue");
        assert_eq!(job_label("flows.resume"), "Flows resume");
    }
}
