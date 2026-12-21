//! Pick up exports automatically, and the daily export reminder.
//!
//! **The watched folder** (desktop and home-PC installs): about every minute, files in one folder (the person's
//! Downloads folder by default) are looked at. A CSV, TSV or .xlsx file is imported by itself only when:
//! - it changed after the pick-up was switched on;
//! - its size held steady between two looks and it is at least 30 seconds old (a download still being written is
//!   left alone);
//! - its exact bytes were not imported before (a hash), and
//! - its column names match a file layout the person already mapped and imported once.
//!
//! Files that do not match a saved layout are listed as "Found, not imported" with a button to map them. The
//! person's files are never moved, changed or deleted. A notice says what came in ("12 door knocks came in from
//! VAN").
//!
//! **The reminder**: "Remind me every weekday at 9" puts a line under the person's bell on weekdays at that time.
//! The Schedule's routines were not in the tree when this was built, so it uses the jobs system (see
//! docs/INTEGRATION.md).

use std::path::{Path as FsPath, PathBuf};

use chrono::{Datelike, NaiveTime, Timelike};
use hq_core::notify::{Notice, To};
use hq_core::prelude::*;

use crate::routes::{create_batch, finish_import, load_batch};
use crate::{detect, ingest, need_connections, need_import, table};

const EXTS: &[&str] = &["csv", "tsv", "txt", "xlsx"];
/// How old a file must be before it is picked up.
pub const SETTLE_SECS: i64 = 30;

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct FolderSettings {
    #[serde(default)]
    pub on: bool,
    #[serde(default)]
    pub path: String,
    /// Files changed before this were there already when the pick-up was switched on.
    #[serde(default)]
    pub since: Option<String>,
}

/// The person's Downloads folder: `%USERPROFILE%\Downloads` on Windows, `~/Downloads` elsewhere.
pub fn default_folder() -> PathBuf {
    let get = |k: &str| std::env::var(k).ok().filter(|s| !s.trim().is_empty());
    if let Some(d) = get("HQ_IMPORTS_FOLDER") {
        return PathBuf::from(d);
    }
    if cfg!(windows) {
        if let Some(u) = get("USERPROFILE") {
            return PathBuf::from(u).join("Downloads");
        }
    }
    match get("HOME") {
        Some(h) => PathBuf::from(h).join("Downloads"),
        None => PathBuf::from("Downloads"),
    }
}

pub async fn settings(state: &AppState) -> Result<FolderSettings> {
    Ok(state.settings.get::<FolderSettings>("imports.folder").await?.unwrap_or_default())
}

fn folder_of(s: &FolderSettings) -> PathBuf {
    if s.path.trim().is_empty() {
        default_folder()
    } else {
        PathBuf::from(s.path.trim())
    }
}

pub fn jobs(r: &mut JobRegistry) {
    r.on("imports.folder.scan", |state: AppState, _job: Job| async move {
        scan(&state, time::now_utc()).await?;
        Ok(())
    });
    r.every("imports.folder.scan", Duration::from_secs(60));
    r.on("imports.reminder", |state: AppState, job: Job| async move { reminder_due(&state, &job).await });
}

/// What one look at the folder did.
#[derive(Clone, Debug, Default, Serialize, PartialEq)]
pub struct ScanReport {
    pub looked_at: usize,
    pub waiting: usize,
    pub imported: Vec<String>,
    pub no_layout: Vec<String>,
    pub duplicates: Vec<String>,
    pub failed: Vec<String>,
}

struct Seen {
    size: i64,
    modified: Option<String>,
    status: String,
    seen_at: String,
}

/// One look at the folder. `now` is passed in so tests can step time forward.
pub async fn scan(state: &AppState, now: chrono::DateTime<chrono::Utc>) -> Result<ScanReport> {
    let s = settings(state).await?;
    let mut report = ScanReport::default();
    if !s.on {
        return Ok(report);
    }
    let dir = folder_of(&s);
    let since = s.since.as_deref().and_then(time::parse);
    let listed = tokio::task::spawn_blocking(move || list_files(&dir)).await.map_err(|e| internal(e.to_string()))?;
    let Ok(files) = listed else { return Ok(report) };
    let mut summary: std::collections::BTreeMap<String, i64> = std::collections::BTreeMap::new();
    let mut tools: Vec<String> = Vec::new();
    for (path, size, modified) in files {
        if let (Some(since), Some(m)) = (since, modified) {
            if m < since {
                continue;
            }
        }
        report.looked_at += 1;
        let key = path.to_string_lossy().to_string();
        let k2 = key.clone();
        let seen: Option<Seen> = state
            .db
            .call(move |c| {
                Ok(c.query_row("SELECT size, modified, status, seen_at FROM imp_folder_files WHERE path = ?1", [&k2], |r| {
                    Ok(Seen { size: r.get(0)?, modified: r.get(1)?, status: r.get(2)?, seen_at: r.get(3)? })
                })
                .optional()?)
            })
            .await?;
        let mod_s = modified.map(time::fmt);
        let now_s = time::fmt(now);
        let changed = |sn: &Seen| sn.size != size || sn.modified != mod_s;
        let first_look = match &seen {
            None => true,
            Some(sn) if sn.status != "waiting" && changed(sn) => true, // a new file with the same name
            Some(sn) if sn.status == "waiting" && changed(sn) => true,
            _ => false,
        };
        if first_look {
            let (k2, m2, n2) = (key.clone(), mod_s.clone(), now_s.clone());
            state
                .db
                .call(move |c| {
                    c.execute(
                        "INSERT INTO imp_folder_files (path, size, modified, status, seen_at) VALUES (?1, ?2, ?3, 'waiting', ?4)
                         ON CONFLICT(path) DO UPDATE SET size = excluded.size, modified = excluded.modified, status = 'waiting',
                           sha = NULL, batch_id = NULL, note = NULL, seen_at = excluded.seen_at, done_at = NULL",
                        params![k2, size, m2, n2],
                    )?;
                    Ok(())
                })
                .await?;
            report.waiting += 1;
            continue;
        }
        let sn = seen.expect("seen");
        if sn.status != "waiting" {
            continue;
        }
        // Steady between two looks; now old enough?
        let age = modified.map(|m| (now - m).num_seconds()).unwrap_or(i64::MAX);
        let looked = time::parse(&sn.seen_at).map(|t| (now - t).num_seconds()).unwrap_or(0);
        if age < SETTLE_SECS || looked < 1 {
            report.waiting += 1;
            continue;
        }
        let name = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| "export.csv".into());
        let (status, batch, note) = match pick_up(state, &path, &name).await {
            Ok(Picked::Imported { batch, counts, tool }) => {
                for (k, n) in counts {
                    *summary.entry(k).or_insert(0) += n;
                }
                if !tools.contains(&tool) {
                    tools.push(tool);
                }
                report.imported.push(name.clone());
                ("imported", Some(batch), None)
            }
            Ok(Picked::NoLayout) => {
                report.no_layout.push(name.clone());
                ("no_layout", None, Some("Found, not imported: pick a layout".to_string()))
            }
            Ok(Picked::Duplicate) => {
                report.duplicates.push(name.clone());
                ("duplicate", None, Some("Already imported (the same file)".to_string()))
            }
            Err(e) => {
                report.failed.push(name.clone());
                ("failed", None, Some(e.reason()))
            }
        };
        let sha = tokio::fs::read(&path).await.ok().map(|b| hex::encode(<sha2::Sha256 as sha2::Digest>::digest(&b)));
        let (k2, n2) = (key.clone(), now_s.clone());
        state
            .db
            .call(move |c| {
                c.execute(
                    "UPDATE imp_folder_files SET status = ?2, batch_id = ?3, note = ?4, sha = COALESCE(?5, sha), done_at = ?6 WHERE path = ?1",
                    params![k2, status, batch, note, sha, n2],
                )?;
                Ok(())
            })
            .await?;
    }
    if !report.imported.is_empty() {
        let what = ingest::describe_counts(&summary);
        let from = tools.iter().map(|t| detect::tool_label(t)).collect::<Vec<_>>().join(" and ");
        let title = if what == "nothing new" {
            format!("{} picked up, nothing new in it", if report.imported.len() == 1 { "1 export" } else { "Exports" })
        } else {
            let mut t = format!("{what} came in from {from}");
            if let Some(f) = t.get_mut(0..1) {
                f.make_ascii_uppercase();
            }
            t
        };
        let mut n = Notice::new(To::Perm(Perm::EditFundraising), "team", &title);
        n.body = Some(format!("Picked up {} from the export folder.", report.imported.join(", ")));
        n.route = Some("/fundraising/field".into());
        n.tone = Some("good".into());
        hq_core::notify::send(state, n).await?;
        state.settings.set("imports.folder.last", &json!({ "at": time::fmt(now), "note": title }), None).await?;
    }
    if report.looked_at > 0 {
        state.bus.publish("imports.folder.changed", json!({}));
    }
    Ok(report)
}

enum Picked {
    Imported { batch: String, counts: std::collections::BTreeMap<String, i64>, tool: String },
    NoLayout,
    Duplicate,
}

async fn pick_up(state: &AppState, path: &FsPath, name: &str) -> Result<Picked> {
    let bytes = tokio::fs::read(path).await.map_err(|_| invalid("The file could not be read."))?;
    let sha = hex::encode(<sha2::Sha256 as sha2::Digest>::digest(&bytes));
    let s2 = sha.clone();
    let dupe: i64 = state
        .db
        .call(move |c| db::one(c, "SELECT COUNT(*) FROM imp_folder_files WHERE sha = ?1 AND status = 'imported'", [s2]))
        .await?;
    if dupe > 0 {
        return Ok(Picked::Duplicate);
    }
    let t = table::read(name, &bytes).map_err(invalid)?;
    let key = detect::layout_key(&t.headers);
    let known: i64 = state.db.call(move |c| db::one(c, "SELECT COUNT(*) FROM imp_layouts WHERE key = ?1", [key])).await?;
    if known == 0 {
        return Ok(Picked::NoLayout);
    }
    let mime = if name.to_lowercase().ends_with(".xlsx") { "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" } else { "text/csv" };
    let stored = hq_core::files::store(state, name, Some(mime), bytes, Some("import"), None).await?;
    let id = create_batch(state, "folder", Some(&path.to_string_lossy()), name, Some(stored.id), &t, None).await?;
    let id2 = id.clone();
    let (b, _) = state.db.call(move |c| load_batch(c, &id2)).await?.ok_or_else(|| not_found("import"))?;
    let out = finish_import(state, &b, None, false).await?;
    Ok(Picked::Imported { batch: id, counts: out.counts, tool: b.tool })
}

/// The supported files directly in the folder: (path, size, modified).
fn list_files(dir: &FsPath) -> std::io::Result<Vec<(PathBuf, i64, Option<chrono::DateTime<chrono::Utc>>)>> {
    let mut out = Vec::new();
    for e in std::fs::read_dir(dir)? {
        let Ok(e) = e else { continue };
        let p = e.path();
        let Ok(meta) = e.metadata() else { continue };
        if !meta.is_file() {
            continue;
        }
        let ext = p.extension().map(|x| x.to_string_lossy().to_lowercase()).unwrap_or_default();
        let name = p.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
        // Browsers' half-downloaded files (.crdownload, .part) have other extensions, so they are never read.
        if !EXTS.contains(&ext.as_str()) || name.starts_with('.') || name.starts_with("~$") || meta.len() > 25 * 1024 * 1024 {
            continue;
        }
        let modified = meta.modified().ok().map(chrono::DateTime::<chrono::Utc>::from);
        out.push((p, meta.len() as i64, modified));
    }
    out.sort();
    Ok(out)
}

// ------------------------------------------------------------------------------------------------- reminder

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct Reminder {
    #[serde(default)]
    pub on: bool,
    #[serde(default = "nine")]
    pub time: String,
    #[serde(default)]
    pub user_id: Option<String>,
}
fn nine() -> String {
    "09:00".into()
}

/// The next weekday (Monday to Friday) at `hh:mm` in the campaign's zone, after `now`.
pub fn next_weekday_at(now: chrono::DateTime<chrono::Utc>, hhmm: &str, tz: chrono_tz::Tz) -> Option<chrono::DateTime<chrono::Utc>> {
    let t = NaiveTime::parse_from_str(hhmm, "%H:%M").ok()?;
    let local = now.with_timezone(&tz);
    let mut day = local.date_naive();
    for _ in 0..8 {
        let wd = day.weekday().number_from_monday();
        if wd <= 5 {
            let at = time::local_to_utc(day, t, tz);
            if at > now {
                return Some(at);
            }
        }
        day = day.succ_opt()?;
    }
    None
}

pub async fn schedule_reminder(state: &AppState) -> Result<()> {
    let r: Reminder = state.settings.get("imports.reminder").await?.unwrap_or_default();
    if !r.on {
        return Ok(());
    }
    if let Some(at) = next_weekday_at(time::now_utc(), &r.time, time::tz(state)) {
        let key = format!("imports.reminder:{}", time::fmt(at));
        state.jobs.enqueue_unique("imports.reminder", &key, json!({ "time": r.time, "at": time::fmt(at) }), at).await?;
    }
    Ok(())
}

async fn reminder_due(state: &AppState, job: &Job) -> Result<()> {
    let r: Reminder = state.settings.get("imports.reminder").await?.unwrap_or_default();
    // A reminder for an older time (it was changed or switched off) does nothing.
    if !r.on || job.payload["time"].as_str() != Some(r.time.as_str()) {
        return Ok(());
    }
    if let Some(uid) = &r.user_id {
        let mut n = Notice::new(To::User(uid.clone()), "team", "Time for the daily VAN export");
        n.body = Some("In VAN, export your saved list with the saved format. Campaign HQ picks up the file from your Downloads folder.".into());
        n.route = Some("/settings/connections/imports".into());
        hq_core::notify::send(state, n).await?;
    }
    // The next one (a later time, so the key is new).
    let after = time::parse(job.payload["at"].as_str().unwrap_or("")).unwrap_or_else(time::now_utc).max(time::now_utc());
    if let Some(at) = next_weekday_at(after + chrono::Duration::seconds(1), &r.time, time::tz(state)) {
        let key = format!("imports.reminder:{}", time::fmt(at));
        state.jobs.enqueue_unique("imports.reminder", &key, json!({ "time": r.time, "at": time::fmt(at) }), at).await?;
    }
    Ok(())
}

// ------------------------------------------------------------------------------------------------- routes

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/folder", get(get_folder).put(put_folder))
        .route("/folder/scan", post(scan_now))
        .route("/folder/open", post(open_found))
        .route("/reminder", get(get_reminder).put(put_reminder))
}

async fn folder_view(state: &AppState) -> Result<Value> {
    let s = settings(state).await?;
    let dir = folder_of(&s);
    let exists = dir.is_dir();
    let last: Option<Value> = state.settings.get("imports.folder.last").await?;
    let files = state
        .db
        .call(|c| {
            db::rows(c, "SELECT path, size, status, note, batch_id, seen_at, done_at FROM imp_folder_files ORDER BY seen_at DESC LIMIT 40", [])
        })
        .await?;
    let files: Vec<Value> = files
        .into_iter()
        .map(|mut f| {
            let p = f["path"].as_str().unwrap_or("").to_string();
            f["name"] = json!(FsPath::new(&p).file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or(p));
            f
        })
        .collect();
    let layouts: i64 = state.db.call(|c| db::one(c, "SELECT COUNT(*) FROM imp_layouts", [])).await?;
    Ok(json!({
        "on": s.on, "path": dir.to_string_lossy(), "default_path": default_folder().to_string_lossy(), "exists": exists,
        "since": s.since, "last": last, "files": files, "layouts": layouts, "settle_seconds": SETTLE_SECS,
    }))
}

async fn get_folder(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    need_import(&user)?;
    folder_view(&state).await.map(Json)
}

#[derive(Deserialize)]
struct PutFolder {
    on: bool,
    path: Option<String>,
}

async fn put_folder(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<PutFolder>) -> Result<Json<Value>> {
    need_connections(&user)?;
    let mut s = settings(&state).await?;
    if let Some(p) = b.path {
        let p = p.trim().to_string();
        if !p.is_empty() && !FsPath::new(&p).is_absolute() {
            return Err(invalid("Please give the folder's full address, for example C:\\Users\\you\\Downloads."));
        }
        s.path = p;
    }
    let dir = folder_of(&s);
    if b.on && !dir.is_dir() {
        return Err(invalid(format!(
            "We could not find the folder {} on the computer Campaign HQ runs on. Picking up exports works in the desktop or home-PC version, where Campaign HQ runs on the same computer as your Downloads folder.",
            dir.display()
        )));
    }
    if b.on && !s.on {
        // Only files that arrive (or change) from now on, with a few minutes' grace for one just downloaded.
        s.since = Some(time::fmt(time::now_utc() - chrono::Duration::minutes(10)));
    }
    s.on = b.on;
    state.settings.set("imports.folder", &s, Some(&user.id)).await?;
    let first = user.name.split_whitespace().next().unwrap_or("Someone").to_string();
    audit::log(
        &state,
        Some(&user),
        "imports.folder.changed",
        &format!("{first} {} picking up exports from a folder", if s.on { "switched on" } else { "switched off" }),
        None,
        json!({}),
    )
    .await?;
    if s.on {
        let _ = state.jobs.enqueue_unique("imports.folder.scan", "imports.folder.scan:now", json!({}), time::now_utc()).await;
    }
    folder_view(&state).await.map(Json)
}

async fn scan_now(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    need_import(&user)?;
    let r = scan(&state, time::now_utc()).await?;
    Ok(Json(json!({ "report": r, "folder": folder_view(&state).await? })))
}

#[derive(Deserialize)]
struct OpenFound {
    path: String,
}

/// Makes an import (to map) from a file the folder pick-up found but could not import. Only files it listed.
async fn open_found(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<OpenFound>) -> Result<Json<Value>> {
    need_import(&user)?;
    let p = b.path.clone();
    let listed: i64 = state
        .db
        .call(move |c| db::one(c, "SELECT COUNT(*) FROM imp_folder_files WHERE path = ?1 AND status IN ('no_layout','failed')", [p]))
        .await?;
    if listed == 0 {
        return Err(not_found("file"));
    }
    let path = PathBuf::from(&b.path);
    let bytes = tokio::fs::read(&path).await.map_err(|_| invalid("That file is not in the folder any more."))?;
    let name = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| "export.csv".into());
    let t = table::read(&name, &bytes).map_err(invalid)?;
    let stored = hq_core::files::store(&state, &name, Some("text/csv"), bytes, Some("import"), Some(&user.id)).await?;
    let id = create_batch(&state, "upload", Some(&b.path), &name, Some(stored.id), &t, Some(&user.id)).await?;
    Ok(Json(json!({ "id": id })))
}

async fn reminder_view(state: &AppState) -> Result<Value> {
    let r: Reminder = state.settings.get("imports.reminder").await?.unwrap_or(Reminder { time: nine(), ..Default::default() });
    let next = if r.on { next_weekday_at(time::now_utc(), &r.time, time::tz(state)).map(time::fmt) } else { None };
    let name = match &r.user_id {
        Some(u) => {
            let u = u.clone();
            state.db.call(move |c| Ok(c.query_row("SELECT name FROM users WHERE id = ?1", [u], |r| r.get::<_, String>(0)).optional()?)).await?
        }
        None => None,
    };
    Ok(json!({ "on": r.on, "time": r.time, "next_at": next, "for_name": name, "kind": "jobs" }))
}

async fn get_reminder(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    need_import(&user)?;
    reminder_view(&state).await.map(Json)
}

#[derive(Deserialize)]
struct PutReminder {
    on: bool,
    time: Option<String>,
}

async fn put_reminder(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<PutReminder>) -> Result<Json<Value>> {
    need_import(&user)?;
    let time_s = b.time.unwrap_or_else(nine);
    let t = NaiveTime::parse_from_str(time_s.trim(), "%H:%M").map_err(|_| invalid("Please pick a time like 09:00."))?;
    let r = Reminder { on: b.on, time: format!("{:02}:{:02}", t.hour(), t.minute()), user_id: Some(user.id.clone()) };
    state.settings.set("imports.reminder", &r, Some(&user.id)).await?;
    schedule_reminder(&state).await?;
    reminder_view(&state).await.map(Json)
}
