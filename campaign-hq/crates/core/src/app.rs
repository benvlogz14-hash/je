//! Putting the program together: opening the data folder, running migrations, starting modules and the job worker,
//! and building the router with the kernel's routes, every module and the safety layers.
//!
//! ```ignore
//! let state = hq_core::app::boot(cfg, &modules).await?;      // database ready, start hooks run
//! let router = hq_core::app::router(&state, &modules, fallback);
//! hq_core::app::start(&state);                                // the job worker
//! // ... serve ...
//! hq_core::app::shutdown(&state).await;
//! ```

use std::sync::Arc;

use axum::extract::{Query, Request, State};
use axum::handler::Handler;
use axum::http::{header, HeaderValue, Method, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Redirect, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::json;

use crate::auth::{
    self, presence::Presence, ratelimit::RateLimiter, routes as ar, Role, SessionInfo, User,
};
use crate::db::Db;
use crate::error::{AppError, Result};
use crate::events::{self, EventBus};
use crate::jobs::{JobQueue, JobRegistry};
use crate::module::ModuleDef;
use crate::services::Services;
use crate::settings::{self, Secrets, Settings};
use crate::state::{AppState, Config, Inner};
use crate::{files, links, migrate, time, web};

/// The header every non-GET request under `/api` must carry (`X-HQ-Request: 1`).
pub const REQUEST_HEADER: &str = "x-hq-request";

/// Makes the data folder readable by this computer account only (other accounts on the same machine could otherwise
/// read every donor), whatever the install guide did.
fn keep_private(cfg: &Config) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let set = |p: &std::path::Path, mode: u32| {
            if p.exists() {
                if let Err(e) = std::fs::set_permissions(p, std::fs::Permissions::from_mode(mode)) {
                    tracing::warn!("could not make {} private: {e}", p.display());
                }
            }
        };
        set(&cfg.data_dir, 0o700);
        set(&cfg.files_dir(), 0o700);
        let db = cfg.db_path();
        set(&db, 0o600);
        for suffix in ["-wal", "-shm"] {
            set(&std::path::PathBuf::from(format!("{}{suffix}", db.display())), 0o600);
        }
    }
    #[cfg(not(unix))]
    let _ = cfg;
}

/// Opens the data folder: creates it, opens the database, runs the kernel's migrations, loads the secret key.
/// Modules are not started (see [`boot`]).
pub async fn open(cfg: Config) -> Result<AppState> {
    std::fs::create_dir_all(&cfg.data_dir)?;
    std::fs::create_dir_all(cfg.files_dir())?;
    let db = Db::open(&cfg.db_path())?;
    {
        let mut c = db.conn()?;
        migrate::run(&mut c, migrate::CORE)?;
    }
    keep_private(&cfg);
    let key = settings::load_secret_key(&cfg.data_dir)?;
    let bus = EventBus::new();
    let http = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .user_agent(format!("CampaignHQ/{}", cfg.version))
        .build()
        .map_err(|e| crate::error::internal(format!("could not build the web client: {e}")))?;
    let state = AppState(Arc::new(Inner {
        jobs: JobQueue::new(db.clone()),
        settings: Settings::new(db.clone(), bus.clone()),
        secrets: Secrets::new(db.clone(), key),
        services: Services::default(),
        http,
        cfg,
        presence: Presence::default(),
        limiter: RateLimiter::default(),
        setup_code: crate::auth::new_setup_code(),
        stopping: tokio::sync::watch::channel(false).0,
        bus,
        db,
    }));
    state.settings.load_cache().await?;
    Ok(state)
}

/// Opens the data folder and starts every module: their migrations (after the kernel's, in the order given), the
/// job handlers, then each start hook. Repeating jobs are scheduled and jobs left running by a restart are queued
/// again. Call [`start`] afterwards to run jobs.
pub async fn boot(cfg: Config, modules: &[ModuleDef]) -> Result<AppState> {
    let state = open(cfg).await?;
    prepare(&state, modules).await?;
    Ok(state)
}

/// The module half of [`boot`], for a state that is already open.
pub async fn prepare(state: &AppState, modules: &[ModuleDef]) -> Result<()> {
    let mut seen = std::collections::HashSet::new();
    for m in modules {
        if !seen.insert(m.name) {
            return Err(crate::error::internal(format!(
                "module {} is listed twice",
                m.name
            )));
        }
        for (id, _) in m.migrations {
            if !id.starts_with(&format!("{}_", m.name)) {
                return Err(crate::error::internal(format!(
                    "migration {id} of module {} must start with \"{}_\"",
                    m.name, m.name
                )));
            }
        }
        let list = m.migrations;
        state
            .db
            .call(move |c| migrate::run(c, list).map(|_| ()))
            .await?;
    }
    let mut reg = JobRegistry::new();
    crate::jobs::core_jobs(&mut reg);
    for m in modules {
        if let Some(f) = m.jobs {
            f(&mut reg);
        }
    }
    state.jobs.set_registry(reg);
    for m in modules {
        if let Some(hook) = &m.start {
            hook(state.clone()).await.map_err(|e| {
                crate::error::internal(format!("module {} did not start: {}", m.name, e.reason()))
            })?;
        }
    }
    state.jobs.prepare().await?;
    Ok(())
}

/// Starts the job worker.
pub fn start(state: &AppState) {
    state.jobs.start(state.clone());
}

/// Tells open event streams to close. Call it as soon as the stop signal arrives, before waiting for connections
/// to finish (every signed-in browser holds a stream open, which would otherwise keep the server waiting forever).
pub fn stopping(state: &AppState) {
    let _ = state.stopping.send(true);
}

/// A future that resolves once [`stopping`] was called.
pub async fn stopped(state: &AppState) {
    let mut rx = state.stopping.subscribe();
    let _ = rx.wait_for(|v| *v).await;
}

/// Stops the job worker (running jobs get up to 10 seconds to finish) and closes open event streams.
pub async fn shutdown(state: &AppState) {
    stopping(state);
    state.jobs.shutdown().await;
}

/// The kernel's own routes (without the safety layers; [`router`] adds those).
pub fn core_routes() -> Router<AppState> {
    Router::new()
        .route("/healthz", get(|| async { "ok" }))
        .route("/api/auth/login", post(ar::login))
        .route("/api/auth/logout", post(ar::logout))
        .route("/api/auth/setup", post(ar::setup))
        .route("/api/auth/accept-invite", post(ar::accept_invite))
        .route("/api/auth/password", post(ar::change_password))
        .route("/api/auth/me", get(ar::me))
        .route("/api/auth/invite/{token}", get(ar::invite_info))
        .route(
            "/auth/link/{token}",
            get(ar::login_link).post(ar::login_link_use),
        )
        .route("/api/bootstrap", get(ar::bootstrap))
        .route("/api/events", get(events::sse))
        .route(
            "/api/settings/campaign",
            get(ar::get_campaign).patch(ar::patch_campaign),
        )
        .route(
            "/api/settings/appearance",
            get(ar::get_appearance).patch(ar::patch_appearance),
        )
        .route("/api/notifications", get(notifications_list))
        .route("/api/notifications/read", post(notifications_read))
        .route("/api/jobs/{id}", get(job_get))
        .route("/l/{code}", get(links::follow))
        .merge(files::routes())
        .merge(crate::restore::routes())
}

/// Every route of the program: the kernel's, each module's own under `/api/<name>` (signed-in people only) and their
/// public routes at the root, the dev sign-in when `cfg.dev`, `fallback` for everything else, and the layers that
/// check the request header, resolve the session, add security headers, compress and log.
pub fn router<H, T>(state: &AppState, modules: &[ModuleDef], fallback: H) -> Router
where
    H: Handler<T, AppState>,
    T: 'static,
{
    let mut r = core_routes();
    for m in modules {
        let inner = (m.routes)().layer(middleware::from_fn(require_signed_in));
        r = r.nest(&format!("/api/{}", m.name), inner);
        if let Some(p) = m.public_routes {
            r = r.merge(p());
        }
    }
    if state.cfg.dev {
        r = r.merge(dev_routes());
    }
    r.fallback(fallback)
        .layer(middleware::from_fn_with_state(state.clone(), session_layer))
        .layer(middleware::from_fn(request_header_check))
        .layer(middleware::from_fn_with_state(
            state.clone(),
            web::security_headers,
        ))
        .layer(tower_http::compression::CompressionLayer::new())
        .layer(
            // One line per request at info level (method, path, status, time). Query strings are left out of
            // the log because sign-in and invite addresses carry secret tokens in the path or query.
            tower_http::trace::TraceLayer::new_for_http()
                .make_span_with(|req: &Request| {
                    let shown = mask_tokens(req.uri().path());
                    tracing::info_span!("request", method = %req.method(), path = %shown)
                })
                .on_request(())
                .on_response(
                    tower_http::trace::DefaultOnResponse::new()
                        .level(tracing::Level::INFO)
                        .latency_unit(tower_http::LatencyUnit::Millis),
                ),
        )
        .with_state(state.clone())
}

/// The request path for the access log, with anything that looks like a secret token (a path segment of 20 or more
/// letters, digits, `-` or `_`, like the ones in invite, sign-in and calendar feed links) replaced by `<token>`.
/// Record ids (`don_01jy...`) are kept, since they are not secrets and help reading the log.
pub fn mask_tokens(path: &str) -> String {
    fn is_id(seg: &str) -> bool {
        match seg.split_once('_') {
            Some((p, rest)) => {
                !p.is_empty()
                    && p.len() <= 8
                    && p.bytes().all(|b| b.is_ascii_lowercase())
                    && rest.len() == 26
                    && rest.bytes().all(|b| b.is_ascii_digit() || b.is_ascii_lowercase())
            }
            None => false,
        }
    }
    path.split('/')
        .map(|seg| {
            let (stem, ext) = match seg.rsplit_once('.') {
                Some((a, b)) if !a.is_empty() && b.len() <= 5 => (a, Some(b)),
                _ => (seg, None),
            };
            let tokenish = stem.len() >= 20
                && stem.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
                && !is_id(stem);
            match (tokenish, ext) {
                (true, Some(e)) => format!("<token>.{e}"),
                (true, None) => "<token>".to_string(),
                (false, _) => seg.to_string(),
            }
        })
        .collect::<Vec<_>>()
        .join("/")
}

#[cfg(test)]
mod mask_tests {
    #[test]
    fn masks_tokens_in_paths() {
        use super::mask_tokens as m;
        assert_eq!(m("/invite/q5WEkFobAbCdEfGhIjKlMnOpQ"), "/invite/<token>");
        assert_eq!(m("/ical/NAfYku9PxxxxxxxxxxxxxxxxxxXX.ics"), "/ical/<token>.ics");
        assert_eq!(m("/auth/link/abcdefghijklmnopqrstuvwxyz012345"), "/auth/link/<token>");
        assert_eq!(m("/fundraising/donors/don_01jybzw7jr5amp1e7c77hk31eq"), "/fundraising/donors/don_01jybzw7jr5amp1e7c77hk31eq");
        assert_eq!(m("/api/home/summary"), "/api/home/summary");
    }
}

/// Refuses non-GET requests under `/api` without `X-HQ-Request: 1` (a page on another site cannot add it).
pub async fn request_header_check(req: Request, next: Next) -> Response {
    let path = req.uri().path();
    let safe = matches!(*req.method(), Method::GET | Method::HEAD | Method::OPTIONS);
    if !safe && (path == "/api" || path.starts_with("/api/")) {
        let ok = req
            .headers()
            .get(REQUEST_HEADER)
            .and_then(|v| v.to_str().ok())
            .map(|v| v.trim() == "1")
            .unwrap_or(false);
        if !ok {
            return AppError::Forbidden(
                "This request was refused to keep your account safe. Please reload the page and try again.".into(),
            )
            .into_response();
        }
    }
    next.run(req).await
}

/// Looks up the session once per request (for `/api` and `/files`), and sends the cookie again when it was renewed.
async fn session_layer(State(state): State<AppState>, mut req: Request, next: Next) -> Response {
    let path = req.uri().path();
    let wants = path.starts_with("/api/") || path.starts_with("/files/");
    let mut renewed: Option<String> = None;
    if wants {
        if let Some(token) = auth::cookie_token(req.headers()) {
            let t = token.clone();
            match state
                .db
                .call(move |c| auth::session_user(c, &t, time::now_utc()))
                .await
            {
                Ok(Some((user, fresh))) => {
                    req.extensions_mut().insert(SessionInfo { user });
                    if fresh {
                        renewed = Some(token);
                    }
                }
                Ok(None) => {}
                Err(e) => return e.into_response(),
            }
        }
    }
    let mut res = next.run(req).await;
    if let Some(token) = renewed {
        if !res.headers().contains_key(header::SET_COOKIE) {
            res.headers_mut().append(
                header::SET_COOKIE,
                auth::session_cookie(&token, state.cfg.https()),
            );
        }
    }
    res
}

/// Module routes are for signed-in people only.
async fn require_signed_in(req: Request, next: Next) -> Response {
    if req.extensions().get::<SessionInfo>().is_none() {
        return AppError::Unauthorized.into_response();
    }
    next.run(req).await
}

// ----- small shared endpoints -------------------------------------------------------------------------------------

/// `GET /api/notifications`: `{ items, unread }` for the bell.
async fn notifications_list(
    State(state): State<AppState>,
    auth::AuthUser(user): auth::AuthUser,
) -> Result<Json<serde_json::Value>> {
    let out = state
        .db
        .call(move |c| {
            let items = crate::notify::list(c, &user, 50)?;
            let unread = crate::notify::unread_count(c, &user)?;
            Ok(json!({ "items": items, "unread": unread }))
        })
        .await?;
    Ok(Json(out))
}

#[derive(Deserialize, Default)]
struct ReadBody {
    #[serde(default)]
    ids: Vec<String>,
}

/// `POST /api/notifications/read` with `{ ids }` (empty = all).
async fn notifications_read(
    State(state): State<AppState>,
    auth::AuthUser(user): auth::AuthUser,
    Json(b): Json<ReadBody>,
) -> Result<Json<serde_json::Value>> {
    let ids: Vec<String> = b.ids.into_iter().take(500).collect();
    let n = state
        .db
        .call(move |c| crate::notify::mark_read(c, &user, &ids))
        .await?;
    Ok(Json(json!({ "marked": n })))
}

/// `GET /api/jobs/{id}`: a job's status and progress (for progress bars). The error detail is for owners and
/// admins only (it can name internals).
async fn job_get(
    State(state): State<AppState>,
    auth::AuthUser(user): auth::AuthUser,
    axum::extract::Path(id): axum::extract::Path<String>,
) -> Result<Json<serde_json::Value>> {
    let id2 = id.clone();
    let row = state
        .db
        .call(move |c| {
            crate::db::row(
                c,
                "SELECT id, kind, status, progress, note, attempts, max_attempts, last_error, run_at, started_at,
                        finished_at FROM jobs WHERE id = ?1",
                [id2],
            )
        })
        .await?;
    let mut row = row.ok_or_else(|| crate::error::not_found("job"))?;
    if !user.can(auth::Perm::ManageSettings) {
        if let Some(o) = row.as_object_mut() {
            o.remove("last_error");
        }
    }
    Ok(Json(row))
}

// ----- dev mode ---------------------------------------------------------------------------------------------------

/// The five sample people dev mode signs in as: `(role, name, email, title)`. All made up.
pub const SAMPLE_PEOPLE: &[(Role, &str, &str, &str)] = &[
    (Role::Owner, "Morgan Lee", "owner@example.org", "Founder"),
    (Role::Admin, "Riley Chen", "admin@example.org", "Founder"),
    (
        Role::Staff,
        "Casey Brooks",
        "staff@example.org",
        "Campaign staffer",
    ),
    (
        Role::Candidate,
        "Jane Doe",
        "candidate@example.org",
        "Candidate",
    ),
    (
        Role::Viewer,
        "Taylor Quinn",
        "viewer@example.org",
        "Treasurer",
    ),
];

/// Makes sure the five sample people exist (dev mode and tests only). Returns them in the order above.
pub async fn ensure_sample_people(state: &AppState) -> Result<Vec<User>> {
    state
        .db
        .tx(|tx| {
            let mut out = Vec::new();
            for (i, (role, name, email, title)) in SAMPLE_PEOPLE.iter().enumerate() {
                let existing = auth::user_by_email(tx, email)?;
                let u = match existing {
                    Some(u) => u,
                    None => auth::insert_user(
                        tx,
                        auth::NewUser {
                            email: email.to_string(),
                            name: name.to_string(),
                            role: Some(*role),
                            title: Some(title.to_string()),
                            tone: Some(
                                ["sky", "mint", "peach", "lavender", "butter"][i].to_string(),
                            ),
                            password_hash: None,
                            simple_view: None,
                            created_by: None,
                        },
                    )?,
                };
                out.push(u);
            }
            Ok(out)
        })
        .await
}

#[derive(Deserialize)]
struct DevLogin {
    #[serde(rename = "as", default)]
    role: String,
    next: Option<String>,
}

/// `GET /dev/login?as=owner|admin|staff|candidate|viewer`: signs the browser in as that sample person.
/// Only mounted in dev mode, and refuses to work otherwise.
async fn dev_login(State(state): State<AppState>, Query(q): Query<DevLogin>) -> Result<Response> {
    if !state.cfg.dev {
        return Err(crate::error::not_found("page"));
    }
    let role: Role = if q.role.is_empty() {
        Role::Owner
    } else {
        q.role.parse()?
    };
    let people = ensure_sample_people(&state).await?;
    let user = people
        .into_iter()
        .find(|u| u.role == role)
        .ok_or_else(|| crate::error::not_found("person"))?;
    let uid = user.id.clone();
    let token = state
        .db
        .call(move |c| auth::create_session(c, &uid, Some("dev login"), None))
        .await?;
    let next = q
        .next
        .filter(|n| n.starts_with('/') && !n.starts_with("//") && !n.contains('\\'))
        .unwrap_or_else(|| "/".into());
    let mut res = Redirect::to(&next).into_response();
    res.headers_mut().append(
        header::SET_COOKIE,
        auth::session_cookie(&token, state.cfg.https()),
    );
    res.headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(res)
}

/// `GET /dev`: a list of the dev sign-in links.
async fn dev_index(State(state): State<AppState>) -> Response {
    if !state.cfg.dev {
        return StatusCode::NOT_FOUND.into_response();
    }
    let links: String = SAMPLE_PEOPLE
        .iter()
        .map(|(r, n, _, _)| {
            format!(
                "<li><a href=\"/dev/login?as={}\">Sign in as {} ({})</a></li>",
                r.as_str(),
                n,
                r.label()
            )
        })
        .collect();
    let mut res = axum::response::Html(format!(
        "<!doctype html><meta charset=utf-8><title>Dev sign-in</title><h1>Dev sign-in</h1><ul>{links}</ul>"
    ))
    .into_response();
    res.headers_mut().insert(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static("default-src 'none'; frame-ancestors 'none'"),
    );
    res
}

/// The dev-only routes. Never mounted unless `cfg.dev` is on.
pub fn dev_routes() -> Router<AppState> {
    Router::new()
        .route("/dev", get(dev_index))
        .route("/dev/login", get(dev_login))
}
