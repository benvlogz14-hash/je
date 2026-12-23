//! Double-click mode: what happens when someone opens the program by double-clicking it (no arguments, in a demo
//! build) or starts it with `--open`.
//!
//! It keeps a private data folder in the person's own app-data folder, fills it with the sample campaign the first
//! time only, listens on this computer only (127.0.0.1, port 4300 or the next free one) and opens the browser on a
//! one-time sign-in link for the sample owner, so they land on Home already signed in. Opening it again while it is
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

/// Makes the data folder, and opens the browser on a copy that is already running. Otherwise picks the port: the one
/// asked for, else 4300 or the next free one.
pub fn prepare(data: &Path, asked_port: Option<u16>) -> std::result::Result<Prepared, String> {
    std::fs::create_dir_all(data)
        .map_err(|e| format!("Could not make the data folder {} ({e}).", data.display()))?;
    let running_port = std::fs::read(running_file(data))
        .ok()
        .and_then(|b| hq_core::serde_json::from_slice::<Value>(&b).ok())
        .and_then(|v| v.get("port").and_then(|p| p.as_u64()))
        .and_then(|p| u16::try_from(p).ok());
    if let Some(port) = running_port {
        if healthy(port) {
            let url = fresh_link(data, port)?;
            println!();
            println!("  Campaign HQ is already running. Opening it in your browser.");
            println!("  If the browser does not open, go to: {url}");
            println!();
            open_browser(&url);
            return Ok(Prepared::AlreadyRunning);
        }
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

/// True when Campaign HQ answers on this port.
fn healthy(port: u16) -> bool {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let Ok(mut s) = TcpStream::connect_timeout(&addr, Duration::from_millis(800)) else {
        return false;
    };
    let _ = s.set_read_timeout(Some(Duration::from_secs(2)));
    let _ = s.set_write_timeout(Some(Duration::from_secs(2)));
    if s
        .write_all(b"GET /healthz HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n")
        .is_err()
    {
        return false;
    }
    let mut buf = Vec::new();
    let _ = s.take(4096).read_to_end(&mut buf);
    let text = String::from_utf8_lossy(&buf);
    text.starts_with("HTTP/1.1 200") && text.trim_end().ends_with("ok")
}

/// The address the browser is sent to.
pub fn launch_url(port: u16, token: &str) -> String {
    format!("http://127.0.0.1:{port}/auth/launch/{token}")
}

/// A new one-time sign-in link for the sample owner, written straight into the running copy's database.
fn fresh_link(data: &Path, port: u16) -> std::result::Result<String, String> {
    let cfg = hq_core::state::Config::new(data);
    let fail = |e: String| format!("Campaign HQ is running, but a new sign-in link could not be made ({e}).");
    let c = hq_core::rusqlite::Connection::open(cfg.db_path()).map_err(|e| fail(e.to_string()))?;
    let _ = c.busy_timeout(Duration::from_secs(5));
    let owner = owner_id(&c).map_err(|e| fail(e.reason()))?;
    let link = hq_core::auth::create_login_link(&c, &cfg, &owner, Some(LAUNCHER), Some(hq_core::chrono::Duration::minutes(15)))
        .map_err(|e| fail(e.reason()))?;
    Ok(launch_url(port, &link.token))
}

/// The sample owner (or, failing that, the first owner).
fn owner_id(c: &Connection) -> Result<String> {
    c.query_row(
        "SELECT id FROM users WHERE role = 'owner' AND disabled_at IS NULL
           ORDER BY (email = 'owner@example.org') DESC, created_at LIMIT 1",
        [],
        |r| r.get(0),
    )
    .optional()?
    .ok_or_else(|| hq_core::error::not_found("owner"))
}

/// After the server is listening: notes the port for a second launch, makes the sign-in link, opens the browser and
/// tells the person in the console what is going on.
pub async fn started(state: &AppState, data: &Path, port: u16, who: &str) -> Result<()> {
    let r = json!({ "port": port, "pid": std::process::id() });
    if let Err(e) = std::fs::write(running_file(data), r.to_string()) {
        tracing::warn!("could not write running.json: {e}");
    }
    let cfg = state.cfg.clone();
    let link = state
        .db
        .call(move |c| {
            let owner = owner_id(c)?;
            hq_core::auth::create_login_link(c, &cfg, &owner, Some(LAUNCHER), Some(hq_core::chrono::Duration::minutes(15)))
        })
        .await?;
    let url = launch_url(port, &link.token);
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
    router.merge(see).route(
        "/auth/launch/{token}",
        axum::routing::get(move |headers: HeaderMap, UrlPath(token): UrlPath<String>| {
            let st = st.clone();
            async move { launch_page(&st, &headers, token).await }
        }),
    )
}

/// `GET /auth/see-as/candidate` (or `owner`), only in double-click mode: switches between the sample owner's screen and
/// the sample candidate's, so the sample campaign can be shown from both sides. Only between those two made-up accounts,
/// and only while the campaign runs on sample data.
async fn see_as(state: &AppState, headers: &HeaderMap, user: &User, who: &str) -> Result<Response> {
    let email = match who {
        "candidate" => "candidate@example.org",
        "owner" => "owner@example.org",
        _ => return Err(hq_core::error::not_found("page")),
    };
    let sample: bool = state.settings.get_or("campaign.sample_data", false).await?;
    let from_sample = matches!(user.email.as_str(), "owner@example.org" | "candidate@example.org");
    if !local_host(headers) || hq_core::auth::routes::cross_site(headers) || !sample || !from_sample {
        return Err(forbidden("This only works in the sample campaign on this computer."));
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

fn local_host(headers: &HeaderMap) -> bool {
    let host = headers.get(header::HOST).and_then(|v| v.to_str().ok()).unwrap_or("");
    let name = host.rsplit_once(':').map(|(h, _)| h).unwrap_or(host);
    matches!(name, "127.0.0.1" | "localhost" | "[::1]")
}

async fn launch_page(state: &AppState, headers: &HeaderMap, token: String) -> Response {
    let page = |status: StatusCode, title: &str, body: &str| hq_core::auth::routes::plain_response(status, title, body);
    if !local_host(headers) || hq_core::auth::routes::cross_site(headers) {
        return page(StatusCode::FORBIDDEN, "Open Campaign HQ from its program", "This address only works on the computer running Campaign HQ.");
    }
    let t = token.clone();
    let found = state
        .db
        .call(move |c| hq_core::auth::find_invite(c, &t, "login_link", hq_core::time::now_utc()))
        .await;
    let ok = matches!(&found, Ok(Some(inv)) if inv.created_by.as_deref() == Some(LAUNCHER));
    if !ok {
        return page(
            StatusCode::GONE,
            "This address has been used",
            "Each of these addresses signs you in once. If Campaign HQ is not open in another tab, open the Campaign HQ program again and it opens a new one.",
        );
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
