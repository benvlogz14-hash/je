//! Jobs: importing an uploaded CSV, the 15-minute CSV API sync, the month-by-month backfill and processing webhook
//! deliveries. Every handler is safe to run twice (the ingest upserts by line item id).

use chrono::{Datelike, Duration as ChronoDuration, NaiveDate, Utc};
use hq_core::prelude::*;

use crate::api::{self, ApiError, Creds, Export};
use crate::csvfile;
use crate::ingest::Ctx;
use crate::model::{Source, ACTBLUE_TZ};
use crate::run::{self, futures_lite::BoxFut, Item};
use crate::webhook::{self, HookKind};

pub const SECRET_ID: &str = "actblue.api_client_id";
pub const SECRET_KEY: &str = "actblue.api_client_secret";
pub const SYNC_TYPES: &[&str] = &[api::PAID, api::REFUNDED, api::CANCELLED];

/// What the CSV API sync remembers (setting `actblue.sync`).
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct SyncState {
    pub last_run_at: Option<String>,
    pub last_ok_at: Option<String>,
    pub last_error: Option<String>,
    pub last_import_id: Option<String>,
    pub last_new: i64,
    pub last_updated: i64,
    /// The last day each csv_type was fetched up to (exclusive end), Eastern dates.
    pub watermarks: std::collections::BTreeMap<String, String>,
    /// ActBlue asked us to wait (429) until this time.
    pub paused_until: Option<String>,
    /// The credential was refused (so the bell is rung once, not every 15 minutes).
    pub creds_bad: bool,
}

pub async fn sync_state(state: &AppState) -> Result<SyncState> {
    Ok(state.settings.get("actblue.sync").await?.unwrap_or_default())
}

async fn save_sync(state: &AppState, s: &SyncState) -> Result<()> {
    state.settings.set("actblue.sync", s, None).await
}

pub async fn creds(state: &AppState) -> Result<Option<Creds>> {
    let id = state.secrets.get(SECRET_ID).await?;
    let secret = state.secrets.get(SECRET_KEY).await?;
    Ok(match (id, secret) {
        (Some(client_id), Some(client_secret)) => Some(Creds {
            client_id,
            client_secret,
        }),
        _ => None,
    })
}

pub fn register(r: &mut JobRegistry) {
    r.on("actblue.import.csv", |state: AppState, job: Job| async move { import_csv(&state, &job).await });
    r.on("actblue.sync", |state: AppState, job: Job| async move { sync(&state, &job).await });
    r.every("actblue.sync", Duration::from_secs(15 * 60));
    r.on("actblue.backfill", |state: AppState, job: Job| async move { backfill(&state, &job).await });
    r.on("actblue.webhook.process", |state: AppState, job: Job| async move {
        let id = job.payload["id"].as_str().unwrap_or("").to_string();
        process_webhook(&state, &id).await
    });
}

fn progress_cb(state: &AppState, import_id: &str, job: &Job, from: f64, span: f64) -> impl FnMut(f64) -> BoxFut {
    let (st, imp, jb) = (state.clone(), import_id.to_string(), job.clone());
    move |p: f64| {
        let (st, imp, jb) = (st.clone(), imp.clone(), jb.clone());
        let share = from + p * span;
        Box::pin(async move {
            let _ = run::import_progress(&st, &imp, share).await;
            let _ = jb.progress(&st, share, "Adding gifts").await;
        }) as BoxFut
    }
}

/// Reads a stored upload's bytes.
pub async fn file_bytes(state: &AppState, file_id: &str) -> Result<(String, Vec<u8>)> {
    if !ids::is_id(file_id, "fil") {
        return Err(not_found("file"));
    }
    let fid = file_id.to_string();
    let found: Option<(String, String)> = state
        .db
        .call(move |c| {
            Ok(c
                .query_row("SELECT name, path FROM files WHERE id = ?1", [&fid], |r| Ok((r.get(0)?, r.get(1)?)))
                .optional()?)
        })
        .await?;
    let (name, path) = found.ok_or_else(|| not_found("file"))?;
    if !ids::is_id(&path, "fil") {
        return Err(not_found("file"));
    }
    let bytes = tokio::fs::read(state.cfg.files_dir().join(&path))
        .await
        .map_err(|_| not_found("file"))?;
    Ok((name, bytes))
}

pub fn items_from(parsed: csvfile::Parsed) -> Vec<Item> {
    parsed
        .rows
        .into_iter()
        .map(|r| Item {
            line: Some(r.line),
            lineitem_id: r.lineitem_id,
            receipt_id: r.receipt_id,
            result: r.result,
        })
        .collect()
}

async fn import_csv(state: &AppState, job: &Job) -> Result<()> {
    let import_id = job.payload["import_id"].as_str().unwrap_or("").to_string();
    let file_id = job.payload["file_id"].as_str().unwrap_or("").to_string();
    let iid = import_id.clone();
    let status: Option<String> = state
        .db
        .call(move |c| Ok(c.query_row("SELECT status FROM ab_imports WHERE id = ?1", [&iid], |r| r.get(0)).optional()?))
        .await?;
    match status.as_deref() {
        None | Some("done") => return Ok(()), // removed, or already finished (safe to run twice)
        Some("running") => {
            // A restart cut an earlier run short: clear its partial counts and skips and start again.
            let iid = import_id.clone();
            state
                .db
                .call(move |c| {
                    c.execute("DELETE FROM ab_import_skips WHERE import_id = ?1", [&iid])?;
                    c.execute(
                        "UPDATE ab_imports SET rows_total = 0, rows_new = 0, rows_updated = 0, rows_skipped = 0,
                           rows_unchanged = 0 WHERE id = ?1",
                        [&iid],
                    )?;
                    Ok(())
                })
                .await?;
        }
        _ => {}
    }
    run::set_import(state, &import_id, "running", Some("Reading the file"), Some(0.0)).await?;
    let (_, bytes) = match file_bytes(state, &file_id).await {
        Ok(b) => b,
        Err(_) => {
            run::set_import(state, &import_id, "failed", Some("The uploaded file is gone. Please upload it again."), None).await?;
            return Ok(());
        }
    };
    let parsed = match csvfile::parse(&bytes) {
        Ok(p) => p,
        Err(msg) => {
            run::set_import(state, &import_id, "failed", Some(&msg), None).await?;
            return Ok(());
        }
    };
    let kind = parsed.layout.kind;
    let items = items_from(parsed);
    let mut ctx = Ctx::new(time::tz(state), Source::Csv);
    ctx.import_id = Some(import_id.clone());
    let cb = progress_cb(state, &import_id, job, 0.0, 1.0);
    let t = run::apply(state, ctx, items, cb).await?;
    let note = summary_line(&t, kind == csvfile::FileKind::Cancellations);
    run::set_import(state, &import_id, "done", Some(&note), Some(1.0)).await?;
    let by = job.payload["by"].as_str().map(str::to_string);
    let by_user = match by {
        Some(uid) => {
            state
                .db
                .call(move |c| Ok(hq_core::auth::get_user(c, &uid).ok().flatten()))
                .await?
        }
        None => None,
    };
    let who = by_user.as_ref().map(|u| u.first_name().to_string()).unwrap_or_else(|| "Someone".into());
    audit::log(
        state,
        by_user.as_ref(),
        "actblue.import.finished",
        &format!("{who}'s ActBlue file was added: {note}"),
        Some(("import", &import_id)),
        json!({ "new": t.new, "updated": t.updated, "skipped": t.skipped }),
    )
    .await?;
    Ok(())
}

pub fn summary_line(t: &run::Tally, cancellations: bool) -> String {
    let what = if cancellations { "cancelled monthly gift" } else { "gift" };
    let mut parts = vec![format!("{} new {}{}", t.new, what, if t.new == 1 { "" } else { "s" })];
    if t.updated > 0 {
        parts.push(format!("{} updated", t.updated));
    }
    if t.unchanged > 0 {
        parts.push(format!("{} already here", t.unchanged));
    }
    if t.skipped > 0 {
        parts.push(format!("{} skipped", t.skipped));
    }
    parts.join(", ")
}

/// Today's date in ActBlue's zone (the CSV API's dates are cut in Eastern time, as far as anyone knows).
fn eastern_today() -> NaiveDate {
    Utc::now().with_timezone(&ACTBLUE_TZ).date_naive()
}

/// One export from start to finish: create, wait, download, read. Polls every `actblue.poll_ms` (default 3 s) and
/// gives up after 15 minutes.
async fn fetch_export(state: &AppState, c: &Creds, csv_type: &str, from: &str, to: &str) -> std::result::Result<Vec<u8>, ApiError> {
    let id = api::create(state, c, csv_type, from, to).await?;
    let poll_ms: u64 = state.settings.get_or("actblue.poll_ms", 3000u64).await.unwrap_or(3000);
    let started = std::time::Instant::now();
    let mut expired_retry = false;
    loop {
        match api::status(state, c, &id).await? {
            Export::Working => {
                if started.elapsed() > std::time::Duration::from_secs(15 * 60) {
                    return Err(ApiError::Other(
                        "ActBlue took more than 15 minutes to make the file. We will try again later.".into(),
                    ));
                }
                tokio::time::sleep(std::time::Duration::from_millis(poll_ms.max(1))).await;
            }
            Export::Failed(m) => return Err(ApiError::Other(m)),
            Export::Ready(url) => match api::download(state, &url).await {
                Ok(bytes) => return Ok(bytes),
                // The address lasts 10 minutes; ask for a fresh one once.
                Err(ApiError::Other(m)) if m == "expired" && !expired_retry => expired_retry = true,
                Err(ApiError::Other(m)) if m == "expired" => {
                    return Err(ApiError::Other("ActBlue's download address expired. We will try again.".into()))
                }
                Err(e) => return Err(e),
            },
        }
    }
}

/// Reads one export's bytes into items (an empty file is fine: nothing new).
fn export_items(bytes: &[u8]) -> std::result::Result<Vec<Item>, String> {
    let s = String::from_utf8_lossy(bytes);
    if s.trim().trim_start_matches('\u{feff}').is_empty() {
        return Ok(vec![]);
    }
    csvfile::parse(bytes).map(items_from)
}

/// The 15-minute sync: the newest paid, refunded and cancelled records for a window overlapping the last sync.
async fn sync(state: &AppState, job: &Job) -> Result<()> {
    let manual = job.payload["manual"].as_bool().unwrap_or(false);
    let Some(c) = creds(state).await? else { return Ok(()) };
    if !manual && !state.settings.get_or("actblue.auto_sync", true).await? {
        return Ok(());
    }
    let mut st = sync_state(state).await?;
    let now = time::now_utc();
    if let Some(p) = st.paused_until.as_deref().and_then(time::parse) {
        if p > now {
            return Ok(());
        }
    }
    // A run right after another (the scheduled one after Sync now, or a double press) has nothing new to ask for.
    if let Some(last) = st.last_run_at.as_deref().and_then(time::parse) {
        let gap = if manual { ChronoDuration::seconds(10) } else { ChronoDuration::minutes(5) };
        if now - last < gap {
            return Ok(());
        }
    }
    let today = eastern_today();
    let to = (today + ChronoDuration::days(1)).format("%Y-%m-%d").to_string();
    let first_from = (today - ChronoDuration::days(30)).format("%Y-%m-%d").to_string();
    let from_of = |t: &str, st: &SyncState| -> String {
        st.watermarks
            .get(t)
            .and_then(|w| NaiveDate::parse_from_str(w, "%Y-%m-%d").ok())
            // Overlap the last sync by two days (gifts are upserted, so overlap is free).
            .map(|w| (w - ChronoDuration::days(3)).format("%Y-%m-%d").to_string())
            .unwrap_or_else(|| first_from.clone())
    };
    let earliest = SYNC_TYPES.iter().map(|t| from_of(t, &st)).min().unwrap_or(first_from.clone());
    let import_id = run::create_import(
        state,
        run::NewImport {
            kind: "csv_api",
            filename: None,
            csv_type: Some(SYNC_TYPES.join(",")),
            date_from: Some(earliest),
            date_to: Some(to.clone()),
            by: job.payload["by"].as_str().map(str::to_string),
            file_id: None,
            detected: Some(if manual { "manual".into() } else { "scheduled".into() }),
            note: Some(if manual { "Sync now".into() } else { "Automatic sync".into() }),
        },
    )
    .await?;
    run::set_import(state, &import_id, "running", Some("Asking ActBlue for the newest gifts"), Some(0.0)).await?;
    st.last_run_at = Some(time::fmt(now));
    let mut total = run::Tally::default();
    let mut error: Option<ApiError> = None;
    for (k, t) in SYNC_TYPES.iter().enumerate() {
        let from = from_of(t, &st);
        let span = 1.0 / SYNC_TYPES.len() as f64;
        match fetch_export(state, &c, t, &from, &to).await {
            Ok(bytes) => match export_items(&bytes) {
                Ok(items) => {
                    let mut ctx = Ctx::new(time::tz(state), Source::Api);
                    ctx.import_id = Some(import_id.clone());
                    let cb = progress_cb(state, &import_id, job, k as f64 * span, span);
                    let tally = run::apply(state, ctx, items, cb).await?;
                    total.new += tally.new;
                    total.updated += tally.updated;
                    total.unchanged += tally.unchanged;
                    total.skipped += tally.skipped;
                    st.watermarks.insert(t.to_string(), today.format("%Y-%m-%d").to_string());
                }
                Err(m) => {
                    error = Some(ApiError::Other(format!("ActBlue's {} file could not be read: {m}", api::type_label(t))));
                    break;
                }
            },
            Err(e) => {
                error = Some(e);
                break;
            }
        }
    }
    let note = summary_line(&total, false);
    match &error {
        None => {
            st.last_ok_at = Some(time::now());
            st.last_error = None;
            st.last_new = total.new;
            st.last_updated = total.updated;
            st.creds_bad = false;
            st.last_import_id = Some(import_id.clone());
            run::set_import(state, &import_id, "done", Some(&note), Some(1.0)).await?;
            // A quiet automatic sync (nothing new, changed or skipped) leaves no line in the history.
            if !manual && total.new == 0 && total.updated == 0 && total.skipped == 0 {
                let iid = import_id.clone();
                state
                    .db
                    .call(move |c| {
                        c.execute("DELETE FROM ab_imports WHERE id = ?1", [&iid])?;
                        Ok(())
                    })
                    .await?;
                st.last_import_id = None;
                state.bus.publish("actblue.import.changed", json!({ "id": import_id }));
            }
        }
        Some(e) => {
            let msg = e.message();
            st.last_error = Some(msg.clone());
            if *e == ApiError::Slow {
                st.paused_until = Some(time::fmt(time::now_utc() + ChronoDuration::minutes(10)));
            }
            if *e == ApiError::BadCreds && !st.creds_bad {
                st.creds_bad = true;
                let mut n = hq_core::notify::Notice::new(
                    hq_core::notify::To::Role(Role::Owner),
                    "problem",
                    "ActBlue stopped accepting our sign-in",
                );
                n.body = Some("New gifts are not being copied. Please paste the API credentials again.".into());
                n.route = Some("/settings/connections/actblue".into());
                notify::send(state, n.clone()).await?;
                n.to = hq_core::notify::To::Role(Role::Admin);
                notify::send(state, n).await?;
            }
            let failed_note = if total.new + total.updated > 0 {
                format!("{msg} (before that: {note})")
            } else {
                msg
            };
            run::set_import(state, &import_id, "failed", Some(&failed_note), None).await?;
        }
    }
    save_sync(state, &st).await?;
    state.bus.publish("actblue.status.changed", json!({}));
    Ok(())
}

/// First day of the month after `d`.
fn next_month(d: NaiveDate) -> NaiveDate {
    let (y, m) = if d.month() == 12 { (d.year() + 1, 1) } else { (d.year(), d.month() + 1) };
    NaiveDate::from_ymd_opt(y, m, 1).unwrap_or(d)
}

/// The backfill: one month-sized window per run (paid, refunded, cancelled), oldest first, then the next month is
/// queued. Payload `{ import_id, from, cursor }`.
async fn backfill(state: &AppState, job: &Job) -> Result<()> {
    let import_id = job.payload["import_id"].as_str().unwrap_or("").to_string();
    let Some(c) = creds(state).await? else {
        run::set_import(state, &import_id, "failed", Some("ActBlue's API is not connected any more."), None).await?;
        return Ok(());
    };
    let iid = import_id.clone();
    let row: Option<(String, Option<String>)> = state
        .db
        .call(move |c| {
            Ok(c.query_row("SELECT status, date_from FROM ab_imports WHERE id = ?1", [&iid], |r| Ok((r.get(0)?, r.get(1)?)))
                .optional()?)
        })
        .await?;
    let Some((status, from)) = row else { return Ok(()) };
    if status == "done" || status == "failed" {
        return Ok(());
    }
    let start = from
        .as_deref()
        .and_then(|f| NaiveDate::parse_from_str(f, "%Y-%m-%d").ok())
        .unwrap_or_else(eastern_today);
    let cursor = job.payload["cursor"]
        .as_str()
        .and_then(|f| NaiveDate::parse_from_str(f, "%Y-%m-%d").ok())
        .unwrap_or(start);
    let end = eastern_today() + ChronoDuration::days(1);
    if cursor >= end {
        return finish_backfill(state, &import_id, job).await;
    }
    let win_end = next_month(cursor).min(end);
    let (f, t) = (cursor.format("%Y-%m-%d").to_string(), win_end.format("%Y-%m-%d").to_string());
    let months_total = ((end - start).num_days() as f64 / 30.4).max(1.0);
    let done_share = ((cursor - start).num_days() as f64 / 30.4) / months_total;
    let span = (1.0 / months_total).min(1.0 - done_share).max(0.0);
    run::set_import(
        state,
        &import_id,
        "running",
        Some(&format!("Fetching {}", cursor.format("%B %Y"))),
        Some(done_share.min(0.99)),
    )
    .await?;
    for (k, ty) in SYNC_TYPES.iter().enumerate() {
        match fetch_export(state, &c, ty, &f, &t).await {
            Ok(bytes) => {
                let items = match export_items(&bytes) {
                    Ok(i) => i,
                    Err(m) => {
                        run::set_import(state, &import_id, "failed", Some(&format!("ActBlue's file could not be read: {m}")), None).await?;
                        return Ok(());
                    }
                };
                let mut ctx = Ctx::new(time::tz(state), Source::Api);
                ctx.import_id = Some(import_id.clone());
                let part = span / SYNC_TYPES.len() as f64;
                let cb = progress_cb(state, &import_id, job, done_share + part * k as f64, part);
                run::apply(state, ctx, items, cb).await?;
            }
            Err(ApiError::Slow) => {
                // Wait the ten minutes ActBlue asks for, then carry on with this same month.
                let mut st = sync_state(state).await?;
                let when = time::now_utc() + ChronoDuration::minutes(10);
                st.paused_until = Some(time::fmt(when));
                save_sync(state, &st).await?;
                run::set_import(state, &import_id, "waiting", Some("ActBlue asked us to slow down. Carrying on in 10 minutes."), None).await?;
                state
                    .jobs
                    .enqueue_at("actblue.backfill", json!({ "import_id": import_id, "cursor": f, "by": job.payload["by"] }), when)
                    .await?;
                return Ok(());
            }
            Err(e) => {
                if job.last_attempt() || e == ApiError::BadCreds {
                    run::set_import(state, &import_id, "failed", Some(&e.message()), None).await?;
                    return Ok(());
                }
                run::set_import(state, &import_id, "running", Some(&format!("{} Trying again soon.", e.message())), None).await?;
                return Err(upstream(e.message()));
            }
        }
    }
    let gap: u64 = state.settings.get_or("actblue.backfill_gap_ms", 25_000u64).await?;
    let next = t.clone();
    let when = time::now_utc() + ChronoDuration::milliseconds(gap as i64);
    state
        .jobs
        .enqueue_at("actblue.backfill", json!({ "import_id": import_id, "cursor": next, "by": job.payload["by"] }), when)
        .await?;
    Ok(())
}

async fn finish_backfill(state: &AppState, import_id: &str, job: &Job) -> Result<()> {
    let iid = import_id.to_string();
    let t: run::Tally = state
        .db
        .call(move |c| {
            Ok(c.query_row(
                "SELECT rows_total, rows_new, rows_updated, rows_unchanged, rows_skipped FROM ab_imports WHERE id = ?1",
                [&iid],
                |r| {
                    Ok(run::Tally {
                        total: r.get(0)?,
                        new: r.get(1)?,
                        updated: r.get(2)?,
                        unchanged: r.get(3)?,
                        skipped: r.get(4)?,
                        ..Default::default()
                    })
                },
            )?)
        })
        .await?;
    let note = summary_line(&t, false);
    run::set_import(state, import_id, "done", Some(&note), Some(1.0)).await?;
    let by = job.payload["by"].as_str().map(str::to_string);
    let user = match by {
        Some(uid) => state.db.call(move |c| Ok(hq_core::auth::get_user(c, &uid).ok().flatten())).await?,
        None => None,
    };
    let who = user.as_ref().map(|u| u.first_name().to_string()).unwrap_or_else(|| "The".into());
    let summary = if user.is_some() {
        format!("{who}'s ActBlue history load finished: {note}")
    } else {
        format!("The ActBlue history load finished: {note}")
    };
    audit::log(state, user.as_ref(), "actblue.backfill.finished", &summary, Some(("import", import_id)), json!({})).await?;
    state.bus.publish("actblue.status.changed", json!({}));
    Ok(())
}

/// Processes one stored webhook delivery (safe to run twice).
pub async fn process_webhook(state: &AppState, id: &str) -> Result<()> {
    let wid = id.to_string();
    let row: Option<(Option<String>, String, String)> = state
        .db
        .call(move |c| {
            Ok(c.query_row("SELECT kind, payload, status FROM ab_webhook_events WHERE id = ?1", [&wid], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?))
            })
            .optional()?)
        })
        .await?;
    let Some((kind, payload, _status)) = row else { return Ok(()) };
    let body: Value = match serde_json::from_str(&payload) {
        Ok(v) => v,
        Err(_) => {
            mark_webhook(state, id, "failed", Some("The delivery was not JSON."), None).await?;
            return Ok(());
        }
    };
    let k = match kind.as_deref() {
        Some("contribution") => HookKind::Contribution,
        Some("refund") => HookKind::Refund,
        Some("cancellation") => HookKind::Cancellation,
        _ => HookKind::Unknown,
    };
    let items: Vec<Item> = webhook::records(&body, k)
        .into_iter()
        .map(|(lineitem_id, result)| Item {
            line: None,
            lineitem_id,
            receipt_id: body.pointer("/contribution/orderNumber").and_then(Value::as_str).map(str::to_string),
            result,
        })
        .collect();
    let mut ctx = Ctx::new(time::tz(state), Source::Webhook);
    ctx.webhook_event_id = Some(id.to_string());
    let t = run::apply(state, ctx, items, |_| run::futures_lite::ready()).await?;
    let result = if t.new > 0 {
        "new"
    } else if t.updated > 0 {
        "updated"
    } else if t.unchanged > 0 {
        "unchanged"
    } else {
        "skipped"
    };
    let status = if result == "skipped" && t.first_skip.as_deref().map(|s| s.contains("did not look")).unwrap_or(false) {
        "failed"
    } else {
        "done"
    };
    mark_webhook(state, id, status, t.first_skip.as_deref(), Some(result)).await?;
    Ok(())
}

async fn mark_webhook(state: &AppState, id: &str, status: &str, error: Option<&str>, result: Option<&str>) -> Result<()> {
    let (wid, st, er, rs) = (id.to_string(), status.to_string(), error.map(str::to_string), result.map(str::to_string));
    state
        .db
        .call(move |c| {
            c.execute(
                "UPDATE ab_webhook_events SET status = ?2, error = ?3, result = ?4, processed_at = ?5 WHERE id = ?1",
                params![wid, st, er, rs, time::now()],
            )?;
            Ok(())
        })
        .await?;
    state.bus.publish("actblue.webhook.processed", json!({ "id": id }));
    Ok(())
}
