//! Campaign HQ, the program people run: the kernel, every module and the web files in one binary.

use std::net::SocketAddr;
use std::path::PathBuf;

use axum::extract::State;
use axum::http::{Method, StatusCode, Uri};
use axum::response::Response;
use hq_core::app;
use hq_core::prelude::*;
use hq_core::web::{self, DiskWeb};

pub mod launch;

/// Every module, in the order they start.
pub fn modules() -> Vec<ModuleDef> {
    vec![
        hq_team::module(),
        hq_actblue::module(),
        hq_fundraising::module(),
        hq_imports::module(),
        hq_field::module(),
        hq_finance::module(),
        hq_channels::module(),
        hq_inbox::module(),
        hq_flows::module(),
        hq_broadcasts::module(),
        hq_growth::module(),
        hq_schedule::module(),
        hq_mail::module(),
        hq_brief::module(),
        hq_ai::module(),
        hq_home::module(),
        hq_connections::module(),
        hq_slack::module(),
        hq_outreach::people_module(),
        hq_outreach::outreach_module(),
        hq_followups::module(),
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
    /// The candidate the sample campaign is about (`--demo-candidate`, `HQ_DEMO_CANDIDATE`); none = Jane Doe.
    pub demo_candidate: Option<String>,
    /// The name of the sample owner, the person a demo is signed in as (`--demo-owner`).
    pub demo_owner: Option<String>,
    /// Double-click mode (`--open`, or no arguments in a demo build): see [`launch`].
    pub launch: bool,
}

pub const HELP: &str = "Campaign HQ

Usage: campaign-hq [--data <folder>] [--port <number>] [--public-url <https://...>] [--dev] [--demo]
                   [--demo-candidate <name>] [--open]

  --data <folder>       Where the database, uploaded files and secret key live (HQ_DATA, default ./data)
  --port <number>       The port to listen on (HQ_PORT, default 4300)
  --public-url <url>    The address people and Meta use to reach this server, e.g. https://hq.example.org
                        (HQ_PUBLIC_URL; needed for webhooks and tracked links)
  --dev                 Dev mode: adds /dev/login sign-in links. Never use it on a real campaign (HQ_DEV=1)
  --demo                Fill the app with the made-up sample campaign (Jane Doe for State Senate) and print
                        one-time sign-in links for the sample team (HQ_DEMO=1). For trying it out only
  --demo-candidate <name>  Make the sample campaign about this candidate instead of Jane Doe: their name, a
                        neutral office line and no made-up district, record or positions (HQ_DEMO_CANDIDATE)
  --demo-owner <name>   Name the sample owner, the person the demo is signed in as (HQ_DEMO_OWNER)
  --open                Double-click mode: the sample campaign in a private folder in your app data (filled the
                        first time only), on this computer only, and the browser opens signed in as the owner.
                        Opening it again while it runs just opens the browser again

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
        // Render tells the program its own address, so a one-click copy there needs no typing.
        public_url: get("HQ_PUBLIC_URL").or_else(|| get("RENDER_EXTERNAL_URL")).and_then(|u| hq_core::state::clean_public_url(&u)),
        dev: get("HQ_DEV")
            .map(|v| v == "1" || v.eq_ignore_ascii_case("true"))
            .unwrap_or(false),
        demo: get("HQ_DEMO")
            .map(|v| v == "1" || v.eq_ignore_ascii_case("true"))
            .unwrap_or(false),
        web_dir: get("HQ_WEB_DIR").map(PathBuf::from),
        demo_candidate: get("HQ_DEMO_CANDIDATE"),
        demo_owner: get("HQ_DEMO_OWNER"),
        launch: false,
    };
    let data_given = get("HQ_DATA").is_some() || args.iter().any(|a| a == "--data" || a.starts_with("--data="));
    let port_given = get("HQ_PORT").is_some() || args.iter().any(|a| a == "--port" || a.starts_with("--port="));
    // A demo build opened with no arguments (a double-click on Windows) starts in double-click mode.
    o.launch = args.is_empty() && launch::BUILD_CANDIDATE.is_some();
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
            "--demo-candidate" => {
                let v = value("--demo-candidate")?;
                o.demo_candidate = Some(v.trim().to_string()).filter(|s| !s.is_empty());
            }
            "--demo-owner" => {
                let v = value("--demo-owner")?;
                o.demo_owner = Some(v.trim().to_string()).filter(|s| !s.is_empty());
            }
            "--open" => o.launch = true,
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
    if o.launch {
        // The sample campaign, on this computer only, in the person's own app-data folder unless told otherwise.
        o.demo = true;
        o.dev = false;
        o.bind = "127.0.0.1".into();
        o.public_url = None;
        if !data_given {
            o.data = launch::default_dir(&|k: &str| env(k));
        }
        if !port_given {
            o.port = 0;
        }
        if o.demo_owner.is_none() {
            o.demo_owner = launch::BUILD_OWNER.map(str::to_string).filter(|s| !s.trim().is_empty());
        }
        if o.demo_candidate.is_none() {
            o.demo_candidate = launch::BUILD_CANDIDATE.map(str::to_string).filter(|s| !s.trim().is_empty());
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

/// How the program on someone's own computer (double-click mode) starts. Up to 2 it was filled with the sample campaign;
/// from 3 it starts real and empty, and a copy an older program filled has the sample taken out once; 4 also takes out
/// what 3 left behind. The sample can still be put in by hand in Settings, Data.
const LAUNCH_REAL: i64 = 4;

/// Turns the data folder into a real one, once. A folder with the sample in it is not touched without a safety copy: it
/// stops there. When taking the sample out goes wrong nothing of that step is kept, the program still opens, and the next
/// start tries again; so does a folder without the sample that could not be copied. A sample put in by hand since version
/// 3 is the person's own choice and stays until they take it out.
pub async fn launch_real(state: &AppState, candidate: &str, owner: &str, timezone: Option<&str>) -> Result<()> {
    let at = state.settings.get_or("demo.launch_sample", 0i64).await?;
    if at >= LAUNCH_REAL {
        return Ok(());
    }
    if at < 3 || !state.settings.get_or("campaign.sample_data", false).await? {
        hq_demo::set_candidate(state, candidate).await?;
        hq_demo::set_owner(state, owner).await?;
        if let Err(e) = hq_demo::back_up(state).await {
            if state.settings.get_or("campaign.sample_data", false).await? {
                return Err(e);
            }
            tracing::error!("No safety copy could be made, so nothing was tidied up; trying again at the next start: {}", e.reason());
            return Ok(());
        }
        if let Err(e) = hq_demo::start_real(state, timezone).await {
            tracing::error!("The sample data could not be taken out; trying again at the next start: {}", e.reason());
            return Ok(());
        }
    }
    state.settings.set("demo.launch_sample", &LAUNCH_REAL, None).await
}

/// The separate demo program (desktop/main.js, `DEMO`): its folder is filled with the sample campaign the first time it
/// opens, and what somebody does in it stays until they start the demo over.
pub async fn sample_copy(state: &AppState, candidate: &str, owner: &str, timezone: Option<&str>) -> Result<()> {
    if state.settings.get_or("demo.sample_copy", false).await? {
        return Ok(());
    }
    // A folder that is somebody's real campaign is never filled.
    if state.settings.get_or("demo.launch_sample", 0i64).await? != 0 {
        return Err(invalid("This folder holds a real campaign, so the demo does not open in it."));
    }
    hq_demo::set_candidate(state, candidate).await?;
    hq_demo::set_owner(state, owner).await?;
    // On this computer's own clock, so "10 AM" in the sample is 10 AM on the wall.
    if let Some(tz) = timezone.map(str::trim).filter(|t| hq_core::time::parse_tz(t).is_some()) {
        state.settings.set("campaign.timezone", &tz, None).await?;
    }
    seed_demo(state).await?;
    state.settings.set("demo.sample_copy", &true, None).await
}

/// Runs the server until Ctrl+C (or a stop signal), then stops the job worker cleanly.
pub async fn run(mut o: Options) -> Result<()> {
    // Double-click mode takes its port before anything else, so no other program can slip in while it gets ready.
    let early = if o.launch { Some(launch::listen(&mut o.port).await?) } else { None };
    // One program at a time on a data folder: two would both run the waiting jobs.
    let _lock = match launch::lock(&o.data) {
        Ok(l) => l,
        // Two double-clicks at the same moment: the other copy got there first, so open that one.
        Err(e) if o.launch => {
            return match launch::prepare(&o.data, None) {
                Ok(launch::Prepared::AlreadyRunning) => Ok(()),
                _ => Err(e),
            };
        }
        Err(e) => return Err(e),
    };
    let cfg = Config::new(&o.data);
    if hq_core::restore::apply_pending(&o.data, &cfg.db_path(), &cfg.files_dir())? {
        tracing::info!("The chosen backup was restored");
    }
    let (state, router) = build(&o).await?;
    let mut demo_people = None;
    if o.demo {
        let (cand, owner) = (o.demo_candidate.as_deref().unwrap_or(""), o.demo_owner.as_deref().unwrap_or(""));
        if o.launch && std::env::var("HQ_SAMPLE_COPY").is_ok_and(|v| v == "1") {
            sample_copy(&state, cand, owner, std::env::var("HQ_TIMEZONE").ok().as_deref()).await?;
        } else if o.launch {
            launch_real(&state, cand, owner, std::env::var("HQ_TIMEZONE").ok().as_deref()).await?;
        } else {
            hq_demo::set_candidate(&state, cand).await?;
            hq_demo::set_owner(&state, owner).await?;
            demo_people = Some(seed_demo(&state).await?);
        }
    }
    let router = if o.launch { launch::routes(router, &state) } else { router };
    app::start(&state);
    let addr: SocketAddr = format!("{}:{}", o.bind, o.port).parse().map_err(|_| {
        invalid(format!(
            "HQ_BIND \"{}\" is not an address we can listen on.",
            o.bind
        ))
    })?;
    let listener = match early {
        Some(l) => l,
        None => tokio::net::TcpListener::bind(addr).await.map_err(|e| {
            invalid(format!(
                "Could not listen on port {} ({e}). Is another program using it?",
                o.port
            ))
        })?,
    };
    let people = state.db.call(|c| hq_core::auth::count_users(c)).await?;
    if o.launch {
        let campaign = Campaign::load(&state).await?;
        let who = if campaign.candidate_name.trim().is_empty() {
            String::new()
        } else {
            format!(" for {}", campaign.candidate_name.trim())
        };
        launch::started(&state, &o.data, o.port, &who).await?;
    } else if let Some(links) = &demo_people {
        print_demo_links(&state, links).await;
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
    if o.launch {
        launch::stopped(&o.data);
    }
    Ok(())
}

/// Fills the app with the sample campaign and makes a one-time sign-in link for each sample person.
/// Returns `(role, name, link)`.
pub async fn seed_demo(state: &AppState) -> Result<Vec<(String, String, String)>> {
    let report = hq_demo::seed(state).await?;
    hq_imports::sample::seed(state).await?;
    tracing::info!(millis = report.millis as u64, "sample campaign added");
    let people = app::ensure_sample_people(state).await?;
    hq_field::sample::seed(state).await?;
    hq_mail::sample::seed(state).await?;
    hq_brief::sample::seed(state).await?;
    hq_connections::sample::seed(state).await?;
    hq_outreach::sample::seed(state).await?;
    hq_followups::sample::seed(state).await?;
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

async fn print_demo_links(state: &AppState, links: &[(String, String, String)]) {
    let name = Campaign::load(state)
        .await
        .map(|c| c.name)
        .unwrap_or_else(|_| hq_demo::CAMPAIGN_NAME.to_string());
    println!();
    println!("Campaign HQ is running with the made-up sample campaign ({name}).");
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
        _ = launch::window_closed() => {}
    }
}
