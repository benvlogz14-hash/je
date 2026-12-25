//! Backup and restore of the whole campaign in one file.
//!
//! - `GET /api/settings/backup` (owner): a copy of the database with the uploaded files packed inside it.
//! - `POST /api/settings/restore` (owner, multipart `file`): checks the file and keeps it beside the records. Nothing
//!   changes until the program is closed and opened again ([`apply_pending`], run before the database is opened).
//!
//! A restore is careful about sending: every saved key is taken out (accounts must be connected again), scheduled
//! broadcasts go back to drafts, and mass texts and emails, running automations and waiting one-off jobs are stopped, so
//! nothing old goes out by itself and nobody gets the same message twice.

use std::path::{Path, PathBuf};
use std::time::Duration;

use axum::body::Body;
use axum::extract::{DefaultBodyLimit, Multipart, State};
use axum::http::{header, HeaderValue};
use axum::response::Response;
use axum::routing::{get, post};
use axum::{Json, Router};
use rusqlite::{params, Connection, OpenFlags};
use serde_json::{json, Value};
use tokio::io::AsyncWriteExt;

use crate::audit;
use crate::auth::{AuthUser, Role, User};
use crate::error::{forbidden, invalid, Result};
use crate::ids;
use crate::state::AppState;
use crate::time;

/// The file waiting to be put in place at the next start.
const PENDING: &str = "restore-pending.sqlite";
/// The table a backup carries the uploaded files in.
const FILES: &str = "_backup_files";

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/settings/backup", get(backup))
        .route(
            "/api/settings/restore",
            post(restore).layer(DefaultBodyLimit::disable()),
        )
}

fn owner_only(user: &User) -> Result<()> {
    if user.role != Role::Owner {
        return Err(forbidden(
            "Only the campaign's owner can download or restore a full backup.",
        ));
    }
    Ok(())
}

fn has_table(c: &Connection, name: &str) -> Result<bool> {
    Ok(c.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1")?
        .exists([name])?)
}

/// Writes a copy of the database, uploaded files included, to `to`.
pub fn write_backup(c: &Connection, files_dir: &Path, to: &Path) -> Result<()> {
    c.backup(rusqlite::MAIN_DB, to, None)?;
    let copy = Connection::open(to)?;
    // One file, with nothing left beside it.
    copy.query_row("PRAGMA journal_mode = DELETE", [], |_| Ok(()))?;
    copy.execute_batch(&format!(
        "CREATE TABLE IF NOT EXISTS {FILES} (id TEXT PRIMARY KEY, bytes BLOB NOT NULL);"
    ))?;
    let ids: Vec<String> = copy
        .prepare("SELECT id FROM files")?
        .query_map([], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    for id in ids.iter().filter(|i| ids::is_id(i, "fil")) {
        if let Ok(bytes) = std::fs::read(files_dir.join(id)) {
            copy.execute(
                &format!("INSERT OR REPLACE INTO {FILES} (id, bytes) VALUES (?1, ?2)"),
                params![id, bytes],
            )?;
        }
    }
    Ok(())
}

async fn backup(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Response> {
    owner_only(&user)?;
    let dir = state.cfg.data_dir.join("tmp");
    tokio::fs::create_dir_all(&dir).await?;
    let path = dir.join(format!("backup-{}.sqlite", ids::short_code(16)));
    let (p, files) = (path.clone(), state.cfg.files_dir());
    let made = state.db.call(move |c| write_backup(c, &files, &p)).await;
    let bytes = match made {
        Ok(()) => tokio::fs::read(&path).await,
        Err(e) => {
            let _ = tokio::fs::remove_file(&path).await;
            return Err(e);
        }
    };
    let _ = tokio::fs::remove_file(&path).await;
    let bytes = bytes?;
    audit::log(
        &state,
        Some(&user),
        "data.backup.made",
        &format!("{} downloaded a backup copy", user.first_name()),
        None,
        json!({ "bytes": bytes.len() }),
    )
    .await?;
    let day = time::local_date(time::now_utc(), time::tz(&state));
    let mut res = Response::new(Body::from(bytes));
    let h = res.headers_mut();
    h.insert(header::CONTENT_TYPE, HeaderValue::from_static("application/vnd.sqlite3"));
    if let Ok(v) = HeaderValue::from_str(&format!(
        "attachment; filename=\"campaign-hq-backup-{day}.sqlite\""
    )) {
        h.insert(header::CONTENT_DISPOSITION, v);
    }
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(res)
}

/// Says in plain words why a file cannot be restored. `known` are the migrations this program has run.
pub fn check_backup(path: &Path, known: &[String]) -> Result<()> {
    let not_ours = || {
        invalid("That file is not a Campaign HQ backup, or it is damaged. Pick the file that \"Download a backup\" made.")
    };
    let c = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(|_| not_ours())?;
    let ok: String = c
        .query_row("PRAGMA quick_check(1)", [], |r| r.get(0))
        .map_err(|_| not_ours())?;
    if ok != "ok" || !has_table(&c, "_migrations").map_err(|_| not_ours())? || !has_table(&c, "users")? {
        return Err(not_ours());
    }
    let owners: i64 = c.query_row(
        "SELECT COUNT(*) FROM users WHERE role = 'owner' AND disabled_at IS NULL",
        [],
        |r| r.get(0),
    )?;
    if owners == 0 {
        return Err(not_ours());
    }
    let ids: Vec<String> = c
        .prepare("SELECT id FROM _migrations")?
        .query_map([], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    if ids.iter().any(|i| !known.contains(i)) {
        return Err(invalid(
            "That backup was made by a newer Campaign HQ. Update this one first, then restore.",
        ));
    }
    Ok(())
}

async fn restore(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    mut mp: Multipart,
) -> Result<Json<Value>> {
    owner_only(&user)?;
    let bad_form = || invalid("We could not read that file. Please try again.");
    let dir = state.cfg.data_dir.join("tmp");
    tokio::fs::create_dir_all(&dir).await?;
    let tmp = dir.join(format!("restore-{}.sqlite", ids::short_code(16)));
    let got: Result<bool> = async {
        while let Some(mut field) = mp.next_field().await.map_err(|_| bad_form())? {
            if field.name() != Some("file") {
                continue;
            }
            let mut out = tokio::fs::File::create(&tmp).await?;
            while let Some(chunk) = field.chunk().await.map_err(|_| bad_form())? {
                out.write_all(&chunk).await?;
            }
            out.sync_all().await?;
            return Ok(true);
        }
        Ok(false)
    }
    .await;
    let checked = match got {
        Ok(true) => {
            let p = tmp.clone();
            let pending = state.cfg.data_dir.join(PENDING);
            state
                .db
                .call(move |c| {
                    let known: Vec<String> = c
                        .prepare("SELECT id FROM _migrations")?
                        .query_map([], |r| r.get(0))?
                        .collect::<rusqlite::Result<_>>()?;
                    check_backup(&p, &known)?;
                    std::fs::rename(&p, &pending)?;
                    Ok(())
                })
                .await
        }
        Ok(false) => Err(invalid("Please choose a backup file first.")),
        Err(e) => Err(e),
    };
    if let Err(e) = checked {
        let _ = tokio::fs::remove_file(&tmp).await;
        return Err(e);
    }
    audit::log(
        &state,
        Some(&user),
        "data.restore.ready",
        &format!("{} chose a backup to restore", user.first_name()),
        None,
        json!({}),
    )
    .await?;
    Ok(Json(json!({ "ok": true, "restart": true })))
}

fn beside(path: &Path, suffix: &str) -> PathBuf {
    PathBuf::from(format!("{}{suffix}", path.display()))
}

/// Puts a waiting backup in place of the records. Call before the database is opened. The records that were there are
/// kept as `before-restore <time>.sqlite`. Returns true when a restore happened.
pub fn apply_pending(data_dir: &Path, db: &Path, files_dir: &Path) -> Result<bool> {
    let pending = data_dir.join(PENDING);
    if !pending.exists() {
        return Ok(false);
    }
    // Get the chosen copy ready first, so a stop half way leaves either the old records or the whole new ones.
    {
        let c = Connection::open(&pending)?;
        c.busy_timeout(Duration::from_secs(10))?;
        if has_table(&c, FILES)? {
            std::fs::create_dir_all(files_dir)?;
            let mut st = c.prepare(&format!("SELECT id, bytes FROM {FILES}"))?;
            let mut rows = st.query([])?;
            while let Some(r) = rows.next()? {
                let id: String = r.get(0)?;
                if ids::is_id(&id, "fil") {
                    let bytes: Vec<u8> = r.get(1)?;
                    std::fs::write(files_dir.join(&id), bytes)?;
                }
            }
        }
        c.execute_batch(&format!("DROP TABLE IF EXISTS {FILES};"))?;
        for table in ["secrets", "sessions", "invites"] {
            if has_table(&c, table)? {
                c.execute(&format!("DELETE FROM {table}"), [])?;
            }
        }
        if has_table(&c, "bc_broadcasts")? {
            c.execute(
                "UPDATE bc_broadcasts SET status = 'draft', approval_id = NULL
                 WHERE status IN ('scheduled', 'sending', 'needs_approval')",
                [],
            )?;
        }
        // People may have been written to since the backup was made, so nothing half sent carries on.
        for (table, sql) in [
            ("out_blasts", "UPDATE out_blasts SET status = 'cancelled' WHERE status IN ('waiting', 'scheduled', 'sending', 'paused')"),
            ("out_messages", "UPDATE out_messages SET status = 'failed', error = 'Not sent: the campaign was restored from a backup.' WHERE status IN ('queued', 'sending')"),
            ("flow_runs", "UPDATE flow_runs SET status = 'stopped' WHERE status IN ('active', 'waiting')"),
            ("seq_subscriptions", "UPDATE seq_subscriptions SET status = 'stopped' WHERE status = 'active'"),
        ] {
            if has_table(&c, table)? {
                c.execute(sql, [])?;
            }
        }
        if has_table(&c, "jobs")? {
            c.execute(
                "UPDATE jobs SET status = 'cancelled' WHERE status IN ('queued', 'running')
                 AND (key IS NULL OR key NOT LIKE 'every:%')",
                [],
            )?;
        }
    }
    if db.exists() {
        let stamp = time::now_utc().format("%Y-%m-%d %H%M%S");
        let kept = data_dir.join(format!("before-restore {stamp}.sqlite"));
        // A copy made by SQLite takes in what is still in the write-ahead file.
        match Connection::open(db).and_then(|c| c.backup(rusqlite::MAIN_DB, &kept, None)) {
            Ok(()) => {
                std::fs::remove_file(db)?;
            }
            // Damaged records cannot be copied: keep the file itself.
            Err(_) => std::fs::rename(db, &kept)?,
        }
    }
    for s in ["-wal", "-shm"] {
        let _ = std::fs::remove_file(beside(db, s));
    }
    std::fs::rename(&pending, db)?;
    Ok(true)
}
