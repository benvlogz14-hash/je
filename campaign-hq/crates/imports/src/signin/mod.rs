//! Sign-in and sync: read the tables on a page of a tool that has no export or API, with the person's own login.
//!
//! 1. Add a source: a name and the address to start at (checked with the private-network guard; VAN, NGP and
//!    EveryAction addresses are refused, because party data rules say voter-file data goes through file export or
//!    VAN's official API).
//! 2. Open it: a browser window (Chrome or Edge on this computer) with its own saved profile in the data folder.
//!    The person signs in and goes to the page with the data.
//! 3. "Use this page": the tables on that page (and any CSV the page downloaded) are copied; the person picks one and
//!    maps its columns like any import.
//! 4. "Sync every day at 7:00": the browser opens the saved page on its own, hidden, with the same profile, and
//!    imports the table again (lines seen before are not doubled). If the site signed out or the table changed, it
//!    stops, says so in plain words and posts a notice. It never guesses.
//!
//! Read only: the connector never clicks, types or submits. It only goes to the saved addresses and reads text.
//! This needs Campaign HQ running on a computer with Chrome or Edge (the desktop or home-PC install).

pub mod cdp;

use std::collections::HashMap;
use std::path::{Path as FsPath, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use chrono::NaiveTime;
use hq_core::notify::{Notice, To};
use hq_core::prelude::*;
use tokio::process::{Child, Command};

use crate::routes::{create_batch, finish_import, load_batch};
use crate::table::Table;
use crate::{detect, need_connections, need_import, table};
use cdp::Cdp;

/// Hosts the connector refuses (and every address under them).
pub const REFUSED_HOSTS: &[&str] = &["votebuilder.com", "ngpvan.com", "everyaction.com", "securevan.com", "ngpweb.com"];

pub fn refused_host(u: &url::Url) -> bool {
    let h = u.host_str().unwrap_or("").trim_end_matches('.').to_ascii_lowercase();
    REFUSED_HOSTS.iter().any(|r| h == *r || h.ends_with(&format!(".{r}")))
}

const REFUSED: &str = "VAN and NGP pages cannot be read this way. Party data rules say voter-file data must come from an export or VAN's official connection. Use Import files or the VAN connection instead.";

fn env_on(k: &str) -> bool {
    std::env::var(k).map(|v| v == "1" || v.eq_ignore_ascii_case("true")).unwrap_or(false)
}

/// Checks an address a person typed or a page went to.
pub async fn check_address(u: &str) -> Result<url::Url> {
    let parsed = url::Url::parse(u.trim()).map_err(|_| invalid("Please paste a full web address, starting with https://."))?;
    if refused_host(&parsed) {
        return Err(invalid(REFUSED));
    }
    if env_on("HQ_SIGNIN_ALLOW_LOCAL") {
        // Tests only: a page served by the test on this computer.
        if !matches!(parsed.scheme(), "http" | "https") {
            return Err(invalid("Only web addresses starting with https:// or http:// can be used."));
        }
        return Ok(parsed);
    }
    http::check_public_url(u).await
}

// ------------------------------------------------------------------------------------------------- the browser

/// Chrome or Edge on this computer. `HQ_BROWSER_PATH` wins (tests point it at a test Chromium).
pub fn find_browser() -> Option<PathBuf> {
    if let Ok(p) = std::env::var("HQ_BROWSER_PATH") {
        let p = PathBuf::from(p);
        return p.exists().then_some(p);
    }
    let mut c: Vec<PathBuf> = Vec::new();
    if cfg!(windows) {
        for var in ["PROGRAMFILES", "PROGRAMFILES(X86)", "LOCALAPPDATA"] {
            if let Ok(base) = std::env::var(var) {
                let b = PathBuf::from(base);
                c.push(b.join("Google").join("Chrome").join("Application").join("chrome.exe"));
                c.push(b.join("Microsoft").join("Edge").join("Application").join("msedge.exe"));
            }
        }
    } else if cfg!(target_os = "macos") {
        c.push("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome".into());
        c.push("/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge".into());
        c.push("/Applications/Chromium.app/Contents/MacOS/Chromium".into());
    } else if let Ok(path) = std::env::var("PATH") {
        for dir in std::env::split_paths(&path) {
            for n in ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge", "microsoft-edge-stable"] {
                c.push(dir.join(n));
            }
        }
    }
    c.into_iter().find(|p| p.is_file())
}

fn running_as_root() -> bool {
    std::fs::read_to_string("/proc/self/status")
        .ok()
        .and_then(|s| s.lines().find(|l| l.starts_with("Uid:")).map(|l| l.split_whitespace().nth(1) == Some("0")))
        .unwrap_or(false)
}

pub fn profile_dir(state: &AppState, id: &str) -> PathBuf {
    state.cfg.data_dir.join("signin").join(id).join("profile")
}
pub fn downloads_dir(state: &AppState, id: &str) -> PathBuf {
    state.cfg.data_dir.join("signin").join(id).join("downloads")
}

pub struct Running {
    child: Child,
    port: u16,
    path: String,
    profile: PathBuf,
}

fn windows() -> &'static Mutex<HashMap<String, Running>> {
    static W: OnceLock<Mutex<HashMap<String, Running>>> = OnceLock::new();
    W.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Starts the browser with the source's own profile. Waits for its DevTools address.
async fn launch(state: &AppState, id: &str, headless: bool) -> Result<Running> {
    let exe = find_browser().ok_or_else(|| {
        invalid("We could not find Chrome or Edge on the computer Campaign HQ runs on. Sign-in and sync works in the desktop or home-PC version, with Chrome or Edge installed.")
    })?;
    let profile = profile_dir(state, id);
    std::fs::create_dir_all(&profile).map_err(internal)?;
    std::fs::create_dir_all(downloads_dir(state, id)).map_err(internal)?;
    let _ = std::fs::remove_file(profile.join("DevToolsActivePort"));
    let mut cmd = Command::new(&exe);
    cmd.arg(format!("--user-data-dir={}", profile.display()))
        .arg("--remote-debugging-port=0")
        .arg("--remote-debugging-address=127.0.0.1")
        .arg("--no-first-run")
        .arg("--no-default-browser-check")
        .arg("--disable-features=Translate");
    if headless || env_on("HQ_SIGNIN_HEADLESS") {
        cmd.arg("--headless=new").arg("--disable-gpu");
    }
    if running_as_root() {
        cmd.arg("--no-sandbox");
    }
    if let Ok(extra) = std::env::var("HQ_SIGNIN_ARGS") {
        cmd.args(extra.split_whitespace());
    }
    cmd.arg("about:blank").stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null()).kill_on_drop(true);
    let mut child = cmd.spawn().map_err(|_| invalid("Chrome or Edge would not start on this computer."))?;
    if let Some(pid) = child.id() {
        let _ = std::fs::write(pid_file(&profile), pid.to_string());
    }
    // A busy computer can take a while to start a browser: up to a minute, checking every 100 ms.
    for _ in 0..600 {
        if let Some((port, path)) = cdp::active_port(&profile) {
            return Ok(Running { child, port, path, profile });
        }
        if let Ok(Some(_)) = child.try_wait() {
            return Err(invalid("The browser closed straight away. If the same profile is open in another window, close it and try again."));
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    let _ = child.kill().await;
    Err(invalid("The browser did not start in time. Try again."))
}

async fn stop(mut r: Running) {
    if let Ok(mut c) = Cdp::connect(r.port, &r.path).await {
        let _ = c.call("Browser.close", json!({}), None, 3).await;
    }
    if tokio::time::timeout(Duration::from_secs(5), r.child.wait()).await.is_err() {
        let _ = r.child.kill().await;
        let _ = r.child.wait().await;
    }    let _ = std::fs::remove_file(pid_file(&r.profile));
}

/// Where a running browser's process id is written, so one left behind by a stopped server can be closed.
fn pid_file(profile: &std::path::Path) -> PathBuf {
    profile.with_file_name("browser.pid")
}

/// A window opened for signing in closes itself after this long.
const WINDOW_MINUTES: u64 = 30;

/// Closes browsers a previous run left open (the server was stopped while a sign-in window was up). Only a process
/// whose command line names that source's own profile folder is stopped; elsewhere the note is just removed.
fn close_leftovers(state: &AppState) {
    let Ok(dirs) = std::fs::read_dir(state.cfg.data_dir.join("signin")) else { return };
    for d in dirs.flatten() {
        let profile = d.path().join("profile");
        let file = pid_file(&profile);
        let Ok(pid) = std::fs::read_to_string(&file) else { continue };
        #[cfg(target_os = "linux")]
        {
            let pid = pid.trim();
            let cmdline = std::fs::read(format!("/proc/{pid}/cmdline")).unwrap_or_default();
            let want = format!("--user-data-dir={}", profile.display());
            if !pid.is_empty() && pid.bytes().all(|b| b.is_ascii_digit()) && String::from_utf8_lossy(&cmdline).split('\0').any(|a| a == want) {
                let _ = std::process::Command::new("kill").arg(pid).status();
            }
        }
        #[cfg(not(target_os = "linux"))]
        let _ = pid;
        let _ = std::fs::remove_file(&file);
    }
}

/// Closes the window opened for a source, if it is open.
pub async fn close_window(id: &str) {
    let r = windows().lock().ok().and_then(|mut w| w.remove(id));
    if let Some(r) = r {
        stop(r).await;
    }
}

fn window_of(id: &str) -> Option<(u16, String)> {
    let mut w = windows().lock().ok()?;
    let r = w.get_mut(id)?;
    if let Ok(Some(_)) = r.child.try_wait() {
        w.remove(id);
        return None;
    }
    Some((r.port, r.path.clone()))
}

// ------------------------------------------------------------------------------------------------- reading a page

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct Captured {
    pub url: String,
    pub title: String,
    #[serde(rename = "hasPassword", default)]
    pub has_password: bool,
    #[serde(default)]
    pub ready: String,
    #[serde(default)]
    pub tables: Vec<PageTable>,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct PageTable {
    pub headers: Vec<String>,
    pub rows: Vec<Vec<String>>,
    #[serde(default)]
    pub label: String,
}

impl PageTable {
    pub fn table(&self) -> Table {
        let mut headers = self.headers.clone();
        for (i, h) in headers.iter_mut().enumerate() {
            if h.trim().is_empty() {
                *h = format!("Column {}", i + 1);
            }
        }
        Table { headers, rows: self.rows.clone() }
    }
}

async fn read_page(c: &mut Cdp, session: &str) -> Result<Captured> {
    let v = c.eval(session, cdp::CAPTURE_JS).await.map_err(|e| invalid(format!("We could not read the page: {e}.")))?;
    serde_json::from_value(v).map_err(|_| invalid("We could not read the page."))
}

/// CSV / TSV / XLSX files the page downloaded into the source's own downloads folder.
fn downloaded(dir: &FsPath) -> Vec<PageTable> {
    let mut out = Vec::new();
    let Ok(rd) = std::fs::read_dir(dir) else { return out };
    for e in rd.flatten() {
        let p = e.path();
        let name = p.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
        let ext = p.extension().map(|x| x.to_string_lossy().to_lowercase()).unwrap_or_default();
        if !matches!(ext.as_str(), "csv" | "tsv" | "txt" | "xlsx") {
            continue;
        }
        if let Ok(bytes) = std::fs::read(&p) {
            if let Ok(t) = table::read(&name, &bytes) {
                out.push(PageTable { headers: t.headers, rows: t.rows, label: format!("Downloaded file: {name}") });
            }
        }
    }
    out
}

// ------------------------------------------------------------------------------------------------- sync

pub fn jobs(r: &mut JobRegistry) {
    r.on("imports.signin.sync", |state: AppState, job: Job| async move {
        let id = job.payload["source"].as_str().unwrap_or("").to_string();
        let _ = sync(&state, &id).await;
        schedule(&state, &id).await?;
        Ok(())
    });
}

/// The next daily sync time for every source that syncs.
pub async fn schedule_all(state: &AppState) -> Result<()> {
    close_leftovers(state);
    let ids: Vec<String> = state
        .db
        .call(|c| {
            let mut st = c.prepare("SELECT id FROM imp_sources WHERE sync_on = 1")?;
            let r = st.query_map([], |r| r.get(0))?.collect::<std::result::Result<Vec<String>, _>>()?;
            Ok(r)
        })
        .await?;
    for id in ids {
        schedule(state, &id).await?;
    }
    Ok(())
}

pub async fn schedule(state: &AppState, id: &str) -> Result<()> {
    let key = format!("imports.signin:{id}");
    let i2 = id.to_string();
    let src = state.db.call(move |c| db::row(c, "SELECT sync_on, sync_time FROM imp_sources WHERE id = ?1", [i2])).await?;
    let Some(src) = src else {
        state.jobs.cancel_key(&key).await?;
        return Ok(());
    };
    state.jobs.cancel_key(&key).await?;
    if src["sync_on"].as_i64() != Some(1) {
        return Ok(());
    }
    let tz = time::tz(state);
    let t = NaiveTime::parse_from_str(src["sync_time"].as_str().unwrap_or("07:00"), "%H:%M").unwrap_or(NaiveTime::from_hms_opt(7, 0, 0).expect("time"));
    let now = time::now_utc();
    let today = now.with_timezone(&tz).date_naive();
    let mut at = time::local_to_utc(today, t, tz);
    if at <= now {
        at = time::local_to_utc(today.succ_opt().unwrap_or(today), t, tz);
    }
    state.jobs.enqueue_unique("imports.signin.sync", &key, json!({ "source": id }), at).await?;
    Ok(())
}

async fn set_status(state: &AppState, id: &str, status: &str, err: Option<String>, rows: Option<i64>, new: Option<i64>) -> Result<()> {
    let (i2, s2) = (id.to_string(), status.to_string());
    state
        .db
        .call(move |c| {
            c.execute(
                "UPDATE imp_sources SET status = ?2, last_error = ?3, last_sync_at = ?4, last_rows = COALESCE(?5, last_rows),
                   last_new = COALESCE(?6, last_new), updated_at = ?4 WHERE id = ?1",
                params![i2, s2, err, time::now(), rows, new],
            )?;
            Ok(())
        })
        .await?;
    state.bus.publish("imports.signin.changed", json!({ "id": id }));
    Ok(())
}

async fn problem(state: &AppState, id: &str, name: &str, status: &str, msg: &str) -> Result<Value> {
    set_status(state, id, status, Some(msg.to_string()), None, None).await?;
    let mut n = Notice::new(To::Perm(Perm::EditFundraising), "problem", &format!("{name}: sync stopped"));
    n.body = Some(msg.to_string());
    n.route = Some("/settings/connections/signin".into());
    n.tone = Some("warn".into());
    hq_core::notify::send(state, n).await?;
    Ok(json!({ "ok": false, "status": status, "message": msg }))
}

/// Opens the saved page hidden, with the source's profile, and imports its table again.
pub async fn sync(state: &AppState, id: &str) -> Result<Value> {
    let i2 = id.to_string();
    let src = state.db.call(move |c| db::row(c, "SELECT * FROM imp_sources WHERE id = ?1", [i2])).await?.ok_or_else(|| not_found("source"))?;
    let name = src["name"].as_str().unwrap_or("A sign-in source").to_string();
    let Some(page) = src["page_url"].as_str().map(str::to_string) else {
        return problem(state, id, &name, "needs_signin", "Open it, sign in, go to the page with the data and press Use this page first.").await;
    };
    let Some(layout) = src["layout_key"].as_str().map(str::to_string) else {
        return problem(state, id, &name, "needs_signin", "Pick the table to bring in first: open it and press Use this page.").await;
    };
    let lk = layout.clone();
    let mapped: i64 = state.db.call(move |c| db::one(c, "SELECT COUNT(*) FROM imp_layouts WHERE key = ?1", [lk])).await?;
    if mapped == 0 {
        return problem(state, id, &name, "needs_signin", "Finish the first import of this page's table (check its columns, then Import) before it can sync.").await;
    }
    if check_address(&page).await.is_err() {
        return problem(state, id, &name, "error", "The saved page address is not allowed any more.").await;
    }
    // The visible window holds the profile: close it first.
    close_window(id).await;
    let run = match launch(state, id, true).await {
        Ok(r) => r,
        Err(e) => return problem(state, id, &name, "error", &e.reason()).await,
    };
    let result = sync_in(state, &run, &page, &layout).await;
    stop(run).await;
    match result {
        Ok(Found::Table(pt)) => {
            let t = pt.table();
            let rows = t.rows.len() as i64;
            let fname = format!("{name} {}.csv", time::today(time::tz(state)));
            let bid = create_batch(state, "signin", Some(id), &fname, None, &t, None).await?;
            let b2 = bid.clone();
            let (b, _) = state.db.call(move |c| load_batch(c, &b2)).await?.ok_or_else(|| not_found("import"))?;
            let out = finish_import(state, &b, None, false).await?;
            set_status(state, id, "ready", None, Some(rows), Some(out.rows_new)).await?;
            Ok(json!({ "ok": true, "status": "ready", "rows": rows, "new": out.rows_new, "batch": bid,
                       "message": if out.rows_new == 0 { format!("Read {rows} rows; nothing new.") } else { format!("Read {rows} rows; new: {}.", crate::ingest::describe_counts(&out.counts)) } }))
        }
        Ok(Found::SignedOut) => {
            problem(state, id, &name, "signed_out", "The site signed Campaign HQ out, so nothing was imported. Open it, sign in again, then press Use this page.").await
        }
        Ok(Found::Changed) => {
            problem(state, id, &name, "layout_changed", "The table on the page has changed, so nothing was imported. Open it and pick the table again.").await
        }
        Err(e) => problem(state, id, &name, "error", &format!("The sync did not finish: {}", e.reason())).await,
    }
}

enum Found {
    Table(PageTable),
    SignedOut,
    Changed,
}

async fn sync_in(_state: &AppState, run: &Running, page: &str, layout: &str) -> Result<Found> {
    let mut c = Cdp::connect(run.port, &run.path).await.map_err(|e| invalid(format!("We could not reach the browser: {e}.")))?;
    let (_, session) = c.page_session().await.map_err(invalid)?;
    let _ = c.call("Page.enable", json!({}), Some(&session), 10).await;
    c.navigate(&session, page).await.map_err(invalid)?;
    let want_host = url::Url::parse(page).ok().and_then(|u| u.host_str().map(str::to_string));
    let mut last = Captured::default();
    // Pages that draw their tables after loading get up to 20 seconds.
    for _ in 0..40 {
        tokio::time::sleep(Duration::from_millis(500)).await;
        let Ok(cap) = read_page(&mut c, &session).await else { continue };
        if let Ok(u) = url::Url::parse(&cap.url) {
            if refused_host(&u) {
                return Err(invalid(REFUSED));
            }
        }
        if let Some(t) = cap.tables.iter().find(|t| detect::layout_key(&t.table().headers) == layout) {
            return Ok(Found::Table(t.clone()));
        }
        last = cap;
        if last.ready == "complete" && last.has_password {
            return Ok(Found::SignedOut);
        }
    }
    let moved = url::Url::parse(&last.url).ok().and_then(|u| u.host_str().map(str::to_string)) != want_host;
    if last.has_password || moved || last.tables.is_empty() && last.url.to_lowercase().contains("login") {
        Ok(Found::SignedOut)
    } else {
        Ok(Found::Changed)
    }
}

// ------------------------------------------------------------------------------------------------- routes

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/signin", get(list).post(add))
        .route("/signin/{id}", patch(edit).delete(remove))
        .route("/signin/{id}/open", post(open))
        .route("/signin/{id}/close", post(close))
        .route("/signin/{id}/capture", post(capture))
        .route("/signin/{id}/use", post(use_table))
        .route("/signin/{id}/sync", post(sync_now))
}

async fn list(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    need_import(&user)?;
    let items = state
        .db
        .call(|c| {
            db::rows(
                c,
                "SELECT id, name, start_url, page_url, status, sync_on, sync_time, last_sync_at, last_rows, last_new, last_error,
                        table_headers_json, sample, created_at FROM imp_sources ORDER BY created_at",
                [],
            )
        })
        .await?;
    let items: Vec<Value> = items
        .into_iter()
        .map(|mut v| {
            let id = v["id"].as_str().unwrap_or("").to_string();
            v["window_open"] = json!(window_of(&id).is_some());
            v
        })
        .collect();
    let browser = find_browser();
    Ok(Json(json!({
        "items": items, "browser_found": browser.is_some(),
        "browser": browser.and_then(|p| p.file_stem().map(|s| s.to_string_lossy().to_string())),
        "refused_hosts": REFUSED_HOSTS,
    })))
}

#[derive(Deserialize)]
struct AddBody {
    name: String,
    start_url: String,
}

async fn add(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<AddBody>) -> Result<Json<Value>> {
    need_connections(&user)?;
    let name = b.name.trim().to_string();
    if name.is_empty() || name.chars().count() > 80 {
        return Err(invalid("Please give it a short name, like Scale to Win replies."));
    }
    let u = check_address(&b.start_url).await?;
    let id = ids::new_id("isr");
    let (i2, n2, u2, by) = (id.clone(), name.clone(), u.to_string(), user.id.clone());
    state
        .db
        .call(move |c| {
            let now = time::now();
            c.execute(
                "INSERT INTO imp_sources (id, name, start_url, status, created_by, created_at, updated_at) VALUES (?1, ?2, ?3, 'needs_signin', ?4, ?5, ?5)",
                params![i2, n2, u2, by, now],
            )?;
            Ok(())
        })
        .await?;
    let first = user.name.split_whitespace().next().unwrap_or("Someone").to_string();
    audit::log(&state, Some(&user), "imports.signin.added", &format!("{first} added the sign-in source {name}"), Some(("signin", &id)), json!({})).await?;
    state.bus.publish("imports.signin.changed", json!({ "id": id }));
    Ok(Json(json!({ "id": id })))
}

#[derive(Deserialize)]
struct EditBody {
    name: Option<String>,
    sync_on: Option<bool>,
    sync_time: Option<String>,
}

async fn edit(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>, Json(b): Json<EditBody>) -> Result<Json<Value>> {
    need_connections(&user)?;
    if let Some(n) = &b.name {
        if n.trim().is_empty() || n.chars().count() > 80 {
            return Err(invalid("Please give it a short name."));
        }
    }
    let time_s = match b.sync_time {
        Some(t) => Some(NaiveTime::parse_from_str(t.trim(), "%H:%M").map_err(|_| invalid("Please pick a time like 07:00."))?.format("%H:%M").to_string()),
        None => None,
    };
    let (i2, name, on) = (id.clone(), b.name.map(|n| n.trim().to_string()), b.sync_on.map(|x| x as i64));
    let n = state
        .db
        .call(move |c| {
            Ok(c.execute(
                "UPDATE imp_sources SET name = COALESCE(?2, name), sync_on = COALESCE(?3, sync_on), sync_time = COALESCE(?4, sync_time), updated_at = ?5 WHERE id = ?1",
                params![i2, name, on, time_s, time::now()],
            )?)
        })
        .await?;
    if n == 0 {
        return Err(not_found("source"));
    }
    schedule(&state, &id).await?;
    state.bus.publish("imports.signin.changed", json!({ "id": id }));
    Ok(Json(json!({ "ok": true })))
}

async fn remove(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    need_connections(&user)?;
    close_window(&id).await;
    let i2 = id.clone();
    let n = state.db.call(move |c| Ok(c.execute("DELETE FROM imp_sources WHERE id = ?1", [&i2])?)).await?;
    if n == 0 {
        return Err(not_found("source"));
    }
    state.jobs.cancel_key(&format!("imports.signin:{id}")).await?;
    if ids::is_id(&id, "isr") {
        let _ = tokio::fs::remove_dir_all(state.cfg.data_dir.join("signin").join(&id)).await;
    }
    state.bus.publish("imports.signin.changed", json!({ "id": id }));
    Ok(Json(json!({ "ok": true })))
}

async fn source_url(state: &AppState, id: &str) -> Result<String> {
    let i2 = id.to_string();
    let v = state.db.call(move |c| db::row(c, "SELECT start_url, page_url FROM imp_sources WHERE id = ?1", [i2])).await?.ok_or_else(|| not_found("source"))?;
    Ok(v["page_url"].as_str().or(v["start_url"].as_str()).unwrap_or("").to_string())
}

/// Opens the source's own browser window at its page (or start address) for the person to sign in.
async fn open(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    need_connections(&user)?;
    let url = source_url(&state, &id).await?;
    check_address(&url).await?;
    close_window(&id).await;
    let run = launch(&state, &id, false).await?;
    let (port, path) = (run.port, run.path.clone());
    if let Ok(mut w) = windows().lock() {
        w.insert(id.clone(), run);
    }
    let mut c = Cdp::connect(port, &path).await.map_err(|e| invalid(format!("We could not reach the browser: {e}.")))?;
    let (_, session) = c.page_session().await.map_err(invalid)?;
    let dl = downloads_dir(&state, &id);
    let _ = c.call("Browser.setDownloadBehavior", json!({ "behavior": "allow", "downloadPath": dl.to_string_lossy() }), None, 5).await;
    // Close it by itself after a while, if it is still the same window.
    let (st2, id2) = (state.clone(), id.clone());
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_secs(WINDOW_MINUTES * 60)).await;
        let same = windows().lock().map(|w| w.get(&id2).map(|r| r.port) == Some(port)).unwrap_or(false);
        if same {
            close_window(&id2).await;
            st2.bus.publish("imports.signin.changed", json!({ "id": id2 }));
        }
    });
    if let Err(e) = c.navigate(&session, &url).await {
        // The window stays open: the person can type the address or sign in there.
        state.bus.publish("imports.signin.changed", json!({ "id": id }));
        return Err(invalid(format!("The window opened, but the page did not load ({e}). Check the address, or type it in the window.")));
    }
    state.bus.publish("imports.signin.changed", json!({ "id": id }));
    Ok(Json(json!({ "open": true })))
}

async fn close(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    need_connections(&user)?;
    close_window(&id).await;
    state.bus.publish("imports.signin.changed", json!({ "id": id }));
    Ok(Json(json!({ "open": false })))
}

/// "Use this page": copies the tables on the page open in the source's window (and files it downloaded).
async fn capture(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    need_connections(&user)?;
    let (port, path) = window_of(&id).ok_or_else(|| invalid("The browser window for this source is not open. Press Open first."))?;
    let mut c = Cdp::connect(port, &path).await.map_err(|e| invalid(format!("We could not reach the browser: {e}.")))?;
    let (_, session) = c.page_session().await.map_err(invalid)?;
    // A page still loading (or drawing its table after loading) gets up to 15 seconds before it is copied.
    let mut cap = read_page(&mut c, &session).await?;
    for _ in 0..30 {
        if !cap.tables.is_empty() || cap.ready == "complete" {
            break;
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
        cap = read_page(&mut c, &session).await?;
    }
    let u = url::Url::parse(&cap.url).map_err(|_| invalid("Go to the page with the data first."))?;
    if refused_host(&u) {
        return Err(invalid(REFUSED));
    }
    check_address(&cap.url).await?;
    cap.tables.extend(downloaded(&downloads_dir(&state, &id)));
    cap.tables.retain(|t| !t.rows.is_empty());
    let cid = ids::new_id("icp");
    let (c2, i2, url_s, title, tables) = (cid.clone(), id.clone(), cap.url.clone(), cap.title.clone(), serde_json::to_string(&cap.tables)?);
    state
        .db
        .call(move |c| {
            c.execute(
                "INSERT INTO imp_captures (id, source_id, at, page_url, page_title, tables_json) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![c2, i2, time::now(), url_s, title, tables],
            )?;
            // Older captures of this source are not needed.
            c.execute("DELETE FROM imp_captures WHERE source_id = ?1 AND id != ?2", params![i2, c2])?;
            Ok(())
        })
        .await?;
    let tables: Vec<Value> = cap
        .tables
        .iter()
        .enumerate()
        .map(|(i, t)| json!({ "index": i, "label": t.label, "headers": t.headers, "rows": t.rows.len(), "sample": t.rows.iter().take(3).collect::<Vec<_>>() }))
        .collect();
    Ok(Json(json!({ "capture_id": cid, "url": cap.url, "title": cap.title, "signed_out": cap.has_password && tables.is_empty(), "tables": tables })))
}

#[derive(Deserialize)]
struct UseBody {
    capture_id: String,
    index: usize,
}

/// Picks one captured table: saves the page and the table's layout on the source and makes an import to map.
async fn use_table(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>, Json(b): Json<UseBody>) -> Result<Json<Value>> {
    need_connections(&user)?;
    let (cid, sid) = (b.capture_id.clone(), id.clone());
    let cap = state
        .db
        .call(move |c| db::row(c, "SELECT page_url, tables_json FROM imp_captures WHERE id = ?1 AND source_id = ?2", [cid, sid]))
        .await?
        .ok_or_else(|| not_found("page"))?;
    let tables: Vec<PageTable> = serde_json::from_value(cap["tables"].clone()).unwrap_or_default();
    let pt = tables.get(b.index).ok_or_else(|| invalid("Pick one of the tables."))?;
    let t = pt.table();
    let page_url = cap["page_url"].as_str().unwrap_or("").to_string();
    check_address(&page_url).await?;
    let key = detect::layout_key(&t.headers);
    let (i2, headers, k2) = (id.clone(), serde_json::to_string(&t.headers)?, key.clone());
    let name: String = state
        .db
        .call(move |c| {
            c.execute(
                "UPDATE imp_sources SET page_url = ?2, table_headers_json = ?3, layout_key = ?4, status = 'ready', last_error = NULL, updated_at = ?5 WHERE id = ?1",
                params![i2, page_url, headers, k2, time::now()],
            )?;
            Ok(c.query_row("SELECT name FROM imp_sources WHERE id = ?1", [&i2], |r| r.get(0))?)
        })
        .await?;
    let bid = create_batch(&state, "signin", Some(&id), &format!("{name}.csv"), None, &t, Some(&user.id)).await?;
    state.bus.publish("imports.signin.changed", json!({ "id": id }));
    Ok(Json(json!({ "batch_id": bid })))
}

async fn sync_now(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    need_import(&user)?;
    let r = sync(&state, &id).await?;
    Ok(Json(r))
}
