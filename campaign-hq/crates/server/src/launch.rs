//! Double-click mode: what happens when someone opens the program by double-clicking it (no arguments, in a demo
//! build) or starts it with `--open`.
//!
//! It keeps a private data folder in the person's own app-data folder, listens on this computer only (127.0.0.1, port 4300 or the next free one) and opens the browser on a
//! one-time sign-in link for the person this computer is for (asked the first time), so they land on Home already signed in. Opening it again while it is
//! running just opens the browser again (with a fresh link). The console shows a short message; the log goes to a
//! file in the data folder.

use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::time::Duration;

use axum::extract::Path as UrlPath;
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::{Html, IntoResponse, Response};
use hq_core::prelude::*;

/// The candidate a demo build is made for (`HQ_BUILD_CANDIDATE` when it was compiled). A demo build starts in
/// double-click mode when it is opened with no arguments.
pub const BUILD_CANDIDATE: Option<&str> = option_env!("HQ_BUILD_CANDIDATE");

/// The name of the person a demo build is signed in as (`HQ_BUILD_OWNER` when it was compiled).
pub const BUILD_OWNER: Option<&str> = option_env!("HQ_BUILD_OWNER");

/// Marks the sign-in links the launcher makes: only those work through `/auth/launch/<token>`.
pub const LAUNCHER: &str = "launcher";

/// The folder's name inside the person's app-data folder.
const FOLDER: &str = "Campaign HQ Demo";

/// Where double-click mode keeps its data: `%LOCALAPPDATA%\Campaign HQ Demo` on Windows,
/// `~/Library/Application Support/Campaign HQ Demo` on a Mac, `$XDG_DATA_HOME/campaign-hq-demo` (or
/// `~/.local/share/campaign-hq-demo`) elsewhere.
pub fn default_dir(env: &dyn Fn(&str) -> Option<String>) -> PathBuf {
    let get = |k: &str| env(k).map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    if cfg!(windows) {
        if let Some(d) = get("LOCALAPPDATA") {
            return PathBuf::from(d).join(FOLDER);
        }
        if let Some(d) = get("USERPROFILE") {
            return PathBuf::from(d).join("AppData").join("Local").join(FOLDER);
        }
        return PathBuf::from(FOLDER);
    }
    if cfg!(target_os = "macos") {
        if let Some(h) = get("HOME") {
            return PathBuf::from(h).join("Library").join("Application Support").join(FOLDER);
        }
    }
    if let Some(x) = get("XDG_DATA_HOME") {
        return PathBuf::from(x).join("campaign-hq-demo");
    }
    match get("HOME") {
        Some(h) => PathBuf::from(h).join(".local").join("share").join("campaign-hq-demo"),
        None => PathBuf::from("campaign-hq-demo"),
    }
}

/// What `prepare` found.
pub enum Prepared {
    /// Nothing running yet: start here on this port.
    Start { port: u16 },
    /// Already running (and the browser was opened on it again).
    AlreadyRunning,
}


fn running_file(data: &Path) -> PathBuf {
    data.join("running.json")
}

/// This copy's own id, new every time it starts. It is in `running.json` and answered at `/auth/instance/<id>`, so a
/// second launch can tell this copy from any other Campaign HQ that happens to be on the same port.
pub fn instance() -> &'static str {
    static ID: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    ID.get_or_init(hq_core::ids::token)
}

/// Makes the data folder, and opens the browser on a copy that is already running. Otherwise picks the port: the one
/// asked for, else 4300 or the next free one.
pub fn prepare(data: &Path, asked_port: Option<u16>) -> std::result::Result<Prepared, String> {
    std::fs::create_dir_all(data)
        .map_err(|e| format!("Could not make the data folder {} ({e}).", data.display()))?;
    let mut running = running_port(data);
    // Opened twice in a hurry: the first copy holds the folder but is not answering yet, so wait for it.
    let start = std::time::Instant::now();
    while running.is_none() && lock(data).is_err() && start.elapsed() < Duration::from_secs(40) {
        std::thread::sleep(Duration::from_millis(500));
        running = running_port(data);
    }
    if let Some(port) = running {
        let url = fresh_link(data, port)?;
        println!();
        println!("  Campaign HQ is already running. Opening it in your browser.");
        println!("  If the browser does not open, go to: {url}");
        println!();
        open_browser(&url);
        return Ok(Prepared::AlreadyRunning);
    }
    if let Some(p) = asked_port {
        return Ok(Prepared::Start { port: p });
    }
    for p in 4300..=4399u16 {
        if std::net::TcpListener::bind(("127.0.0.1", p)).is_ok() {
            return Ok(Prepared::Start { port: p });
        }
    }
    Err("Every port from 4300 to 4399 is in use. Close some programs and try again.".into())
}

/// Holds the data folder while the program runs: the lock goes when the returned file is closed or the program ends,
/// however it ends.
pub fn lock(data: &Path) -> Result<std::fs::File> {
    std::fs::create_dir_all(data)?;
    let f = std::fs::OpenOptions::new().create(true).truncate(false).write(true).open(data.join("in-use.lock"))?;
    match f.try_lock() {
        Ok(()) => Ok(f),
        Err(std::fs::TryLockError::WouldBlock) => Err(invalid(
            "Campaign HQ is already running. Use the one that is open, or close it first.",
        )),
        // A folder that cannot be locked (some network drives) still works, as before.
        Err(std::fs::TryLockError::Error(_)) => Ok(f),
    }
}

/// The port of the copy that is running on this data folder, if one is. Another Campaign HQ on that port (another
/// folder, another Windows user) does not count: the person would be sent to a program that does not know them.
fn running_port(data: &Path) -> Option<u16> {
    let v: Value = hq_core::serde_json::from_slice(&std::fs::read(running_file(data)).ok()?).ok()?;
    let port = u16::try_from(v.get("port")?.as_u64()?).ok()?;
    let good = |r: &str| r.starts_with("HTTP/1.1 200");
    let ours = match v.get("instance").and_then(|i| i.as_str()) {
        Some(id) => good(&ask(port, &format!("/auth/instance/{}", urlencoding_path(id)))?),
        // Written by an older version, which had no id: ours if it knows a link made in this folder's database.
        None => {
            let health = ask(port, "/healthz")?;
            good(&health) && health.trim_end().ends_with("ok") && {
                let link = make_link(data, port).ok()?;
                good(&ask(port, &format!("/auth/launch/{}", link.0))?)
            }
        }
    };
    ours.then_some(port)
}

/// Asks the program on this port of this computer for a page. `None` when nothing is there. A program that is there but
/// slow (a busy computer) gets up to 20 seconds, so a second copy is not started on the same data.
fn ask(port: u16, path: &str) -> Option<String> {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let end = std::time::Instant::now() + Duration::from_secs(20);
    let mut s = TcpStream::connect_timeout(&addr, Duration::from_millis(800)).ok()?;
    s.set_read_timeout(Some(Duration::from_secs(20))).ok()?;
    s.set_write_timeout(Some(Duration::from_secs(5))).ok()?;
    s.write_all(format!("GET {path} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n").as_bytes()).ok()?;
    let (mut buf, mut part) = (Vec::new(), [0u8; 1024]);
    while buf.len() < 4096 && std::time::Instant::now() < end {
        match s.read(&mut part) {
            Ok(n) if n > 0 => buf.extend_from_slice(&part[..n]),
            _ => break,
        }
    }
    (!buf.is_empty()).then(|| String::from_utf8_lossy(&buf).into_owned())
}

/// The address the browser is sent to.
pub fn launch_url(port: u16, token: &str) -> String {
    format!("http://127.0.0.1:{port}/auth/launch/{token}")
}

/// A new one-time sign-in link, written straight into the running copy's database: its token and the address to open.
fn make_link(data: &Path, port: u16) -> std::result::Result<(String, String), String> {
    let cfg = hq_core::state::Config::new(data);
    let fail = |e: String| format!("Campaign HQ is running, but a new sign-in link could not be made ({e}).");
    let c = hq_core::rusqlite::Connection::open(cfg.db_path()).map_err(|e| fail(e.to_string()))?;
    let _ = c.busy_timeout(Duration::from_secs(5));
    new_link(&c, &cfg, port).map_err(|e| fail(e.reason()))
}

fn fresh_link(data: &Path, port: u16) -> std::result::Result<String, String> {
    make_link(data, port).map(|l| l.1)
}

/// "Who is this computer for?" may stay on the screen for days before anyone answers. It only ever works on this
/// computer, and stops working soon after it is answered. A link that signs straight in is used at once.
fn new_link(c: &Connection, cfg: &Config, port: u16) -> Result<(String, String)> {
    let valid = if must_ask(c)? { hq_core::chrono::Duration::days(30) } else { hq_core::chrono::Duration::minutes(15) };
    let link = hq_core::auth::create_login_link(c, cfg, &person_id(c)?, Some(LAUNCHER), Some(valid))?;
    let url = start_url(c, port, &link.token)?;
    Ok((link.token, url))
}

/// The setting that says whose computer this is: `candidate` or `owner`. Not set until someone picks.
const WHO: &str = "launch.who";
const CANDIDATE: &str = "candidate@example.org";
const OWNER: &str = "owner@example.org";

fn picked(c: &Connection) -> Result<Option<String>> {
    let v: Option<String> = c.query_row("SELECT value FROM settings WHERE key = ?1", [WHO], |r| r.get(0)).optional()?;
    Ok(v.and_then(|v| hq_core::serde_json::from_str::<String>(&v).ok()))
}

/// Who opening the program signs in: the person this computer is for (the candidate or the team), else the first owner.
fn person_id(c: &Connection) -> Result<String> {
    let first = if picked(c)?.as_deref() == Some("candidate") { CANDIDATE } else { OWNER };
    c.query_row(
        "SELECT id FROM users WHERE disabled_at IS NULL AND (role = 'owner' OR email = ?1)
           ORDER BY (email = ?1) DESC, (role = 'owner') DESC, created_at LIMIT 1",
        [first],
        |r| r.get(0),
    )
    .optional()?
    .ok_or_else(|| hq_core::error::not_found("owner"))
}

/// True until someone has said whose computer this is.
fn must_ask(c: &Connection) -> Result<bool> {
    let both: i64 = c.query_row("SELECT COUNT(*) FROM users WHERE disabled_at IS NULL AND email IN (?1, ?2)", params![OWNER, CANDIDATE], |r| r.get(0))?;
    Ok(both == 2 && picked(c)?.is_none())
}

/// The address the app opens: straight in, or first "Who is this computer for?" when nobody has said.
fn start_url(c: &Connection, port: u16, token: &str) -> Result<String> {
    Ok(if must_ask(c)? { format!("http://127.0.0.1:{port}/auth/who/{token}") } else { launch_url(port, token) })
}

/// After the server is listening: notes the port for a second launch, makes the sign-in link, opens the browser and
/// tells the person in the console what is going on.
pub async fn started(state: &AppState, data: &Path, port: u16, who: &str) -> Result<()> {
    let r = json!({ "port": port, "pid": std::process::id(), "instance": instance() });
    if let Err(e) = std::fs::write(running_file(data), r.to_string()) {
        tracing::warn!("could not write running.json: {e}");
    }
    let url = link_now(state, port).await?;
    listen_to_window(state, port);
    println!();
    println!("  Campaign HQ is running{who}.");
    println!("  Keep this window open; close it to stop.");
    println!();
    println!("  Your browser is opening it now. If it does not, go to:");
    println!("  {url}");
    println!("  (That address works once. To open Campaign HQ again later, open this program again.)");
    println!();
    println!("  Data and log: {}", data.display());
    println!();
    tracing::info!("Campaign HQ is running in double-click mode on port {port}");
    open_browser(&url);
    Ok(())
}

/// Takes the port that was picked, or the next free one when another program got it first.
pub async fn listen(port: &mut u16) -> Result<tokio::net::TcpListener> {
    let first = *port;
    for p in std::iter::once(first).chain(4300..=4399) {
        if let Ok(l) = tokio::net::TcpListener::bind(("127.0.0.1", p)).await {
            *port = p;
            return Ok(l);
        }
    }
    Err(invalid(format!("Could not listen on port {first}, and every port from 4300 to 4399 is in use. Close some programs and try again.")))
}

async fn link_now(state: &AppState, port: u16) -> Result<String> {
    let cfg = state.cfg.clone();
    state.db.call(move |c| new_link(c, &cfg, port).map(|l| l.1)).await
}

static WINDOW_CLOSED: tokio::sync::Notify = tokio::sync::Notify::const_new();

/// Resolves when the desktop app that started this program has closed (never, outside the desktop app).
pub async fn window_closed() {
    WINDOW_CLOSED.notified().await;
}

/// The desktop app keeps a pipe open to this program (`HQ_SHELL_PIPE=1`). A line saying `open` asks for a new one-time
/// address, answered like the first one. The pipe ending means the app closed or crashed: this program then stops in
/// good order instead of staying behind on the port.
fn listen_to_window(state: &AppState, port: u16) {
    if !std::env::var("HQ_SHELL_PIPE").is_ok_and(|v| v.trim() == "1") {
        return;
    }
    let (state, rt) = (state.clone(), tokio::runtime::Handle::current());
    std::thread::spawn(move || {
        for line in std::io::stdin().lines() {
            match line.as_deref().map(str::trim) {
                Ok("open") => match rt.block_on(link_now(&state, port)) {
                    Ok(url) => open_browser(&url),
                    Err(e) => tracing::warn!("could not make a new sign-in link: {}", e.reason()),
                },
                Ok(_) => {}
                Err(_) => break,
            }
        }
        WINDOW_CLOSED.notify_one();
    });
}

/// After a clean stop: nothing is running any more.
pub fn stopped(data: &Path) {
    let file = running_file(data);
    let mine = std::fs::read(&file)
        .ok()
        .and_then(|b| hq_core::serde_json::from_slice::<Value>(&b).ok())
        .is_some_and(|v| v["instance"] == instance());
    if mine {
        let _ = std::fs::remove_file(file);
    }
}

/// Opens the default browser (`HQ_OPEN_WITH` names another program to hand the address to, for tests).
pub fn open_browser(url: &str) {
    use std::process::{Command, Stdio};
    // Inside the desktop app (desktop/main.js): it reads this line and opens the address in its own window.
    if std::env::var("HQ_SHELL").is_ok_and(|v| v.trim() == "1") {
        println!("HQ_ADDRESS {url}");
        let _ = std::io::stdout().flush();
        return;
    }
    let mut cmd = match std::env::var("HQ_OPEN_WITH").ok().filter(|s| !s.trim().is_empty()) {
        Some(p) => {
            let mut c = Command::new(p);
            c.arg(url);
            c
        }
        None if cfg!(windows) => {
            let mut c = Command::new("rundll32");
            c.args(["url.dll,FileProtocolHandler", url]);
            c
        }
        None if cfg!(target_os = "macos") => {
            let mut c = Command::new("open");
            c.arg(url);
            c
        }
        None => {
            let mut c = Command::new("xdg-open");
            c.arg(url);
            c
        }
    };
    cmd.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    if let Err(e) = cmd.spawn() {
        tracing::warn!("could not open the browser: {e}");
        println!("  (The browser could not be opened by itself: copy the address above into it.)");
    }
}

/// `GET /auth/launch/<token>`, only in double-click mode and only on this computer: a page that signs the browser in
/// with a launcher-made sign-in link straight away (the normal link page waits for a click, so that link previews in
/// email and chat cannot use a link up; a launcher link never leaves this computer).
pub fn routes(router: axum::Router, state: &AppState) -> axum::Router {
    let st = state.clone();
    // Its own small router, because knowing who is signed in needs the app's state.
    let see = axum::Router::<AppState>::new()
        .route(
            "/auth/see-as/{who}",
            axum::routing::get(
                |State(st): State<AppState>, headers: HeaderMap, AuthUser(user): AuthUser, UrlPath(who): UrlPath<String>| async move {
                    see_as(&st, &headers, &user, &who).await
                },
            ),
        )
        .with_state(state.clone());
    let sw = state.clone();
    let sw2 = state.clone();
    let all = router
        .merge(see)
        .route(
            "/auth/instance/{id}",
            axum::routing::get(|headers: HeaderMap, UrlPath(id): UrlPath<String>| async move {
                if local_host(&headers) && id == instance() { (StatusCode::OK, "yes") } else { (StatusCode::NOT_FOUND, "no") }
            }),
        )
        .route(
            "/auth/who/{token}",
            axum::routing::get(move |headers: HeaderMap, UrlPath(token): UrlPath<String>| {
                let st = sw.clone();
                async move { who_page(&st, &headers, &token).await }
            }),
        )
        .route(
            "/auth/who/{token}/{who}",
            axum::routing::post(move |headers: HeaderMap, UrlPath((token, who)): UrlPath<(String, String)>| {
                let st = sw2.clone();
                async move { who_pick(&st, &headers, &token, &who).await }
            }),
        )
        .route(
        "/auth/launch/{token}",
        axum::routing::get(move |headers: HeaderMap, UrlPath(token): UrlPath<String>| {
            let st = st.clone();
            async move { launch_page(&st, &headers, token).await }
        }),
    );
    all.layer(axum::middleware::from_fn(this_computer_only))
}

/// The program on someone's own computer answers only when it was asked for by this computer's own name. A web page
/// elsewhere that points its own name at 127.0.0.1 gets nothing at all.
async fn this_computer_only(req: axum::extract::Request, next: axum::middleware::Next) -> Response {
    // The sign-in addresses under /auth make their own check and say their own thing.
    if !local_host(req.headers()) && !req.uri().path().starts_with("/auth/") {
        return hq_core::auth::routes::plain_response(
            StatusCode::FORBIDDEN,
            "Open Campaign HQ from its program",
            "This address only works on the computer running Campaign HQ.",
        );
    }
    next.run(req).await
}

/// `GET /auth/see-as/candidate` (or `owner`), only in double-click mode: switches between the team's screen and the
/// candidate's. Only between the two accounts the program itself made: whoever sits at this computer is signed in as the
/// team by opening it, so this gives away nothing they could not already open. Real accounts are never switched to.
async fn see_as(state: &AppState, headers: &HeaderMap, user: &User, who: &str) -> Result<Response> {
    let email = match who {
        "candidate" => CANDIDATE,
        "owner" => OWNER,
        _ => return Err(hq_core::error::not_found("page")),
    };
    let from_here = matches!(user.email.as_str(), OWNER | CANDIDATE);
    if !local_host(headers) || hq_core::auth::routes::cross_site(headers) || !from_here {
        return Err(forbidden("This only works in the Campaign HQ program on this computer."));
    }
    let cfg = state.cfg.clone();
    let link = state
        .db
        .call(move |c| {
            let id: String = c
                .query_row("SELECT id FROM users WHERE email = ?1 AND disabled_at IS NULL", [email], |r| r.get(0))
                .optional()?
                .ok_or_else(|| hq_core::error::not_found("person"))?;
            hq_core::auth::create_login_link(c, &cfg, &id, Some(LAUNCHER), Some(hq_core::chrono::Duration::minutes(5)))
        })
        .await?;
    Ok(axum::response::Redirect::to(&format!("/auth/launch/{}", urlencoding_path(&link.token))).into_response())
}

const USED: (&str, &str) = (
    "This address has been used",
    "Each of these addresses signs you in once. If Campaign HQ is not open in another tab, open the Campaign HQ program again and it opens a new one.",
);

/// True for a sign-in link this program made that has not been used.
async fn launcher_link(state: &AppState, token: &str) -> bool {
    let t = token.to_string();
    let found = state.db.call(move |c| hq_core::auth::find_invite(c, &t, "login_link", hq_core::time::now_utc())).await;
    matches!(&found, Ok(Some(inv)) if inv.created_by.as_deref() == Some(LAUNCHER))
}

/// The first time the program opens: "Who is this computer for?", two big buttons. It opens on that person's screen from
/// then on.
async fn who_page(state: &AppState, headers: &HeaderMap, token: &str) -> Response {
    if !local_host(headers) || !launcher_link(state, token).await {
        return hq_core::auth::routes::plain_response(StatusCode::GONE, USED.0, USED.1);
    }
    let name = state
        .db
        .call(|c| Ok(c.query_row("SELECT name FROM users WHERE email = ?1", [CANDIDATE], |r| r.get::<_, String>(0)).optional()?))
        .await
        .ok()
        .flatten()
        // The stand-in name a new copy starts with is not shown as if it were someone.
        .filter(|n| n != "Jane Doe")
        .unwrap_or_else(|| "The candidate".into());
    let name = name.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;");
    let t = urlencoding_path(token);
    let html = format!(
        r#"<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Campaign HQ</title>
<style>body{{margin:0;min-height:100vh;display:grid;place-items:center;background:#ebf6ff;color:#1d1d1f;font-family:"Segoe UI",system-ui,sans-serif}}main{{width:min(46rem,100% - 3rem);padding:2rem 0;text-align:center}}h1{{margin:0 0 2rem;font-size:2.5rem;line-height:1.15}}form{{margin:0 0 1rem}}button{{width:100%;min-height:7rem;padding:1.25rem 1.5rem;border:0;border-radius:2rem;font:inherit;font-size:1.75rem;font-weight:700;cursor:pointer}}button span{{display:block;margin-top:.25rem;font-size:1.15rem;font-weight:500}}.a{{background:#5ac49b;color:#03301f}}.b{{background:#fff;color:#1d1d1f}}button:focus-visible{{outline:4px solid #003c5d;outline-offset:4px}}button:hover{{filter:brightness(.97)}}</style></head>
<body><main><h1>Who is this computer for?</h1>
<form method="post" action="/auth/who/{t}/candidate"><button class="a" type="submit">{name}<span>The simple screen: calls, calendar, email</span></button></form>
<form method="post" action="/auth/who/{t}/owner"><button class="b" type="submit">The campaign team<span>Everything</span></button></form></main></body></html>"#
    );
    let mut res = Html(html).into_response();
    let h = res.headers_mut();
    h.insert(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static("default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'"),
    );
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    h.insert(header::REFERRER_POLICY, HeaderValue::from_static("same-origin"));
    h.insert(header::X_FRAME_OPTIONS, HeaderValue::from_static("DENY"));
    res
}

async fn who_pick(state: &AppState, headers: &HeaderMap, token: &str, who: &str) -> Response {
    let good = matches!(who, "candidate" | "owner");
    if !good || !local_host(headers) || hq_core::auth::routes::cross_site(headers) || !launcher_link(state, token).await {
        return hq_core::auth::routes::plain_response(StatusCode::GONE, USED.0, USED.1);
    }
    let made = async {
        state.settings.set(WHO, &who, None).await?;
        let (cfg, asked) = (state.cfg.clone(), hq_core::ids::sha256_hex(token));
        state
            .db
            .call(move |c| {
                // The question's own address stops working soon, but not at once: a double-click asks twice.
                c.execute(
                    "UPDATE invites SET expires_at = MIN(expires_at, ?2) WHERE token_hash = ?1",
                    params![asked, hq_core::time::fmt(hq_core::time::now_utc() + hq_core::chrono::Duration::minutes(1))],
                )?;
                let p = person_id(c)?;
                hq_core::auth::create_login_link(c, &cfg, &p, Some(LAUNCHER), Some(hq_core::chrono::Duration::minutes(5)))
            })
            .await
    };
    match made.await {
        Ok(link) => axum::response::Redirect::to(&format!("/auth/launch/{}", urlencoding_path(&link.token))).into_response(),
        Err(e) => {
            tracing::warn!("could not note whose computer this is: {}", e.reason());
            hq_core::auth::routes::plain_response(StatusCode::INTERNAL_SERVER_ERROR, "That did not work", "Close Campaign HQ and open it again.")
        }
    }
}

fn local_host(headers: &HeaderMap) -> bool {
    let host = headers.get(header::HOST).and_then(|v| v.to_str().ok()).unwrap_or("");
    let name = host.rsplit_once(':').map(|(h, _)| h).unwrap_or(host);
    name.eq_ignore_ascii_case("localhost") || matches!(name, "127.0.0.1" | "[::1]")
}

async fn launch_page(state: &AppState, headers: &HeaderMap, token: String) -> Response {
    let page = |status: StatusCode, title: &str, body: &str| hq_core::auth::routes::plain_response(status, title, body);
    if !local_host(headers) || hq_core::auth::routes::cross_site(headers) {
        return page(StatusCode::FORBIDDEN, "Open Campaign HQ from its program", "This address only works on the computer running Campaign HQ.");
    }
    if !launcher_link(state, &token).await {
        return page(StatusCode::GONE, USED.0, USED.1);
    }
    let nonce = hq_core::ids::token();
    let action = format!("/auth/link/{}", urlencoding_path(&token));
    let html = format!(
        "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"><title>Opening Campaign HQ</title></head><body style=\"font-family:-apple-system,system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 1.5rem;color:#1d1d1f;line-height:1.5\"><h1 style=\"font-size:1.6rem\">Opening Campaign HQ</h1><p>Signing you in&hellip;</p><form method=\"post\" action=\"{action}\"><button type=\"submit\" style=\"font:inherit;font-weight:600;padding:.7rem 1.4rem;border:0;border-radius:999px;background:#0a84ff;color:#fff;cursor:pointer\">Continue</button></form><script nonce=\"{nonce}\">document.forms[0].submit();</script></body></html>"
    );
    let mut res = (StatusCode::OK, Html(html)).into_response();
    let h = res.headers_mut();
    if let Ok(csp) = HeaderValue::from_str(&format!(
        "default-src 'none'; script-src 'nonce-{nonce}'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'"
    )) {
        h.insert(header::CONTENT_SECURITY_POLICY, csp);
    }
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    h.insert(header::REFERRER_POLICY, HeaderValue::from_static("same-origin"));
    h.insert(header::X_FRAME_OPTIONS, HeaderValue::from_static("DENY"));
    res
}

/// Tokens are URL-safe base64 already; anything else is dropped so the address stays plain.
fn urlencoding_path(token: &str) -> String {
    token
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .collect()
}
