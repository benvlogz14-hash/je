//! Campaign HQ, the program people run: the kernel, every module and the web files in one binary.

use std::net::SocketAddr;
use std::path::PathBuf;

use axum::extract::State;
use axum::http::{Method, StatusCode, Uri};
use axum::response::Response;
use hq_core::app;
use hq_core::prelude::*;
use hq_core::web::{self, DiskWeb};

/// Every module, in the order they start.
pub fn modules() -> Vec<ModuleDef> {
    vec![
        hq_team::module(),
        hq_actblue::module(),
        hq_fundraising::module(),
        hq_finance::module(),
        hq_channels::module(),
        hq_inbox::module(),
        hq_flows::module(),
        hq_broadcasts::module(),
        hq_growth::module(),
        hq_schedule::module(),
        hq_ai::module(),
        hq_home::module(),
    ]
}

/// The web files built into the binary (`HQ_WEB_DIR` serves them from disk instead).
#[derive(rust_embed::Embed)]
#[folder = "../../web/"]
#[exclude = "dev/*"]
#[exclude = "*.map"]
struct WebFiles;

/// How the server was asked to run (command-line flags win over environment variables).
#[derive(Clone, Debug, PartialEq)]
pub struct Options {
    pub data: PathBuf,
    pub port: u16,
    pub bind: String,
    pub public_url: Option<String>,
    pub dev: bool,
    /// Fill the app with the made-up sample campaign at start and print one-time sign-in links (`--demo`, `HQ_DEMO=1`).
    pub demo: bool,
    pub web_dir: Option<PathBuf>,
}

pub const HELP: &str = "Campaign HQ

Usage: campaign-hq [--data <folder>] [--port <number>] [--public-url <https://...>] [--dev] [--demo]

  --data <folder>       Where the database, uploaded files and secret key live (HQ_DATA, default ./data)
  --port <number>       The port to listen on (HQ_PORT, default 4300)
  --public-url <url>    The address people and Meta use to reach this server, e.g. https://hq.example.org
                        (HQ_PUBLIC_URL; needed for webhooks and tracked links)
  --dev                 Dev mode: adds /dev/login sign-in links. Never use it on a real campaign (HQ_DEV=1)
  --demo                Fill the app with the made-up sample campaign (Jane Doe for State Senate) and print
                        one-time sign-in links for the sample team (HQ_DEMO=1). For trying it out only

Other settings: HQ_SECRET_KEY (base64, 32 bytes; otherwise <data>/secret.key), HQ_WEB_DIR (serve the web files
from a folder instead of the copy built in), HQ_BIND (default 0.0.0.0).";

/// Reads the flags and the environment. `Err` carries a message for the person running it.
pub fn parse_args(
    args: &[String],
    env: impl Fn(&str) -> Option<String>,
) -> std::result::Result<Options, String> {
    let get = |k: &str| {
        env(k)
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
    };
    let mut o = Options {
        data: get("HQ_DATA")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from("./data")),
        port: match get("HQ_PORT") {
            Some(p) => p
                .parse()
                .map_err(|_| format!("HQ_PORT must be a port number, not \"{p}\"."))?,
            None => 4300,
        },
        bind: get("HQ_BIND").unwrap_or_else(|| "0.0.0.0".into()),
        public_url: get("HQ_PUBLIC_URL").and_then(|u| hq_core::state::clean_public_url(&u)),
        dev: get("HQ_DEV")
            .map(|v| v == "1" || v.eq_ignore_ascii_case("true"))
            .unwrap_or(false),
        demo: get("HQ_DEMO")
            .map(|v| v == "1" || v.eq_ignore_ascii_case("true"))
            .unwrap_or(false),
        web_dir: get("HQ_WEB_DIR").map(PathBuf::from),
    };
    let mut it = args.iter();
    while let Some(a) = it.next() {
        let (flag, inline) = match a.split_once('=') {
            Some((f, v)) if f.starts_with("--") => (f.to_string(), Some(v.to_string())),
            _ => (a.clone(), None),
        };
        let mut value = |name: &str| -> std::result::Result<String, String> {
            inline
                .clone()
                .or_else(|| it.next().cloned())
                .ok_or_else(|| format!("{name} needs a value. Run campaign-hq --help to see how."))
        };
        match flag.as_str() {
            "--data" => o.data = PathBuf::from(value("--data")?),
            "--port" => {
                let p = value("--port")?;
                o.port = p
                    .parse()
                    .map_err(|_| format!("--port must be a number, not \"{p}\"."))?;
            }
            "--public-url" => {
                o.public_url = hq_core::state::clean_public_url(&value("--public-url")?)
            }
            "--dev" => o.dev = true,
            "--demo" => o.demo = true,
            "--help" | "-h" => return Err(HELP.to_string()),
            other => {
                return Err(format!(
                    "\"{other}\" is not an option we know. Run campaign-hq --help to see them."
                ))
            }
        }
    }
    if let Some(u) = &o.public_url {
        if !(u.starts_with("https://") || u.starts_with("http://")) {
            return Err("--public-url must start with https:// (or http:// for a test).".into());
        }
    }
    Ok(o)
}

/// Answers a request no route matched: the web files (from `web_dir` when given, else the copy built in), with the
/// single-page fallback.
pub async fn serve_web(web_dir: Option<&std::path::Path>, method: &Method, path: &str) -> Response {
    match web_dir {
        Some(dir) => DiskWeb::new(dir).serve(method, path).await,
        None => serve_embedded(method, path),
    }
}

fn serve_embedded(method: &Method, path: &str) -> Response {
    use axum::response::IntoResponse;
    if web::is_reserved(path) {
        return web::not_found_response(path);
    }
    let head = method == Method::HEAD;
    if method != Method::GET && !head {
        return AppError::BadRequest("This address only answers page requests.".into())
            .into_response();
    }
    if path != "/" && web::safe_rel_path(path).is_none() {
        return web::not_found_response(path);
    }
    if let Some(rel) = web::safe_rel_path(path) {
        let key = rel.to_string_lossy().replace('\\', "/");
        if let Some(f) = WebFiles::get(&key) {
            return web::file_response(&key, f.data.into_owned(), head);
        }
        if key
            .rsplit('/')
            .next()
            .map(|l| l.contains('.'))
            .unwrap_or(false)
        {
            return web::not_found_response(path);
        }
    }
    match WebFiles::get("index.html") {
        Some(f) => web::file_response("index.html", f.data.into_owned(), head),
        None => hq_core::auth::routes::plain_response(
            StatusCode::NOT_FOUND,
            "The screens are missing",
            "This copy of Campaign HQ was built without its web files.",
        ),
    }
}

/// Opens the data folder, starts every module and builds the router (the job worker is not started yet).
pub async fn build(o: &Options) -> Result<(AppState, axum::Router)> {
    let mut cfg = Config::new(&o.data);
    cfg.port = o.port;
    cfg.public_url = o.public_url.clone();
    cfg.dev = o.dev;
    let mods = modules();
    let state = app::boot(cfg, &mods).await?;
    let web_dir = std::sync::Arc::new(o.web_dir.clone());
    let fallback = move |State(_): State<AppState>, method: Method, uri: Uri| {
        let web_dir = web_dir.clone();
        async move { serve_web(web_dir.as_deref(), &method, uri.path()).await }
    };
    let router = app::router(&state, &mods, fallback);
    Ok((state, router))
}

/// Runs the server until Ctrl+C (or a stop signal), then stops the job worker cleanly.
pub async fn run(o: Options) -> Result<()> {
    let (state, router) = build(&o).await?;
    let demo_people = if o.demo { Some(seed_demo(&state).await?) } else { None };
    app::start(&state);
    let addr: SocketAddr = format!("{}:{}", o.bind, o.port).parse().map_err(|_| {
        invalid(format!(
            "HQ_BIND \"{}\" is not an address we can listen on.",
            o.bind
        ))
    })?;
    let listener = tokio::net::TcpListener::bind(addr).await.map_err(|e| {
        invalid(format!(
            "Could not listen on port {} ({e}). Is another program using it?",
            o.port
        ))
    })?;
    let people = state.db.call(|c| hq_core::auth::count_users(c)).await?;
    if let Some(links) = &demo_people {
        print_demo_links(&state, links);
    }
    if o.dev {
        tracing::warn!("Dev mode is on: anyone who can reach this server can sign in through /dev/login. Never use it for a real campaign.");
    }
    if people == 0 {
        let code = hq_core::auth::setup_code(&state);
        tracing::info!(
            "Campaign HQ is running. Open {} to create the first account. Setup code: {code}",
            state.cfg.url(&format!("/setup?code={code}"))
        );
    } else {
        tracing::info!("Campaign HQ is running. Open {}", state.cfg.url("/"));
    }
    tracing::info!("Data folder: {}", o.data.display());
    axum::serve(
        listener,
        router.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown({
        let st = state.clone();
        async move {
            shutdown_signal().await;
            // Close the browsers' event streams first, or the server would wait for them forever.
            app::stopping(&st);
        }
    })
    .await?;
    tracing::info!("Stopping: letting running jobs finish");
    app::shutdown(&state).await;
    Ok(())
}

/// Fills the app with the sample campaign and makes a one-time sign-in link for each sample person.
/// Returns `(role, name, link)`.
pub async fn seed_demo(state: &AppState) -> Result<Vec<(String, String, String)>> {
    let report = hq_demo::seed(state).await?;
    tracing::info!(millis = report.millis as u64, "sample campaign added");
    let people = app::ensure_sample_people(state).await?;
    let mut out = Vec::new();
    for u in people {
        let uid = u.id.clone();
        let cfg = state.cfg.clone();
        let link = state
            .db
            .call(move |c| {
                hq_core::auth::create_login_link(
                    c,
                    &cfg,
                    &uid,
                    None,
                    Some(hq_core::chrono::Duration::hours(24)),
                )
            })
            .await?;
        out.push((u.role.as_str().to_string(), u.name.clone(), link.url));
    }
    Ok(out)
}

fn print_demo_links(state: &AppState, links: &[(String, String, String)]) {
    println!();
    println!("Campaign HQ is running with the made-up sample campaign (Jane Doe for State Senate).");
    println!("Nothing here sends real messages: the sample channels are the built-in phone simulator.");
    println!("Open {}", state.cfg.url("/"));
    println!("One-time sign-in links (each works once, for 24 hours):");
    for (role, name, url) in links {
        println!("  {role:<10} {name:<14} {url}");
    }
    println!();
}

async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };
    #[cfg(unix)]
    let term = async {
        match tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            Ok(mut s) => {
                s.recv().await;
            }
            Err(_) => std::future::pending::<()>().await,
        }
    };
    #[cfg(not(unix))]
    let term = std::future::pending::<()>();
    tokio::select! {
        _ = ctrl_c => {}
        _ = term => {}
    }
}
