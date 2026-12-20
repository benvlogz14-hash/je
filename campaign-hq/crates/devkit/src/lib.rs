//! Run one module by itself, and the helpers for API tests.
//!
//! ```ignore
//! // crates/finance/examples/dev.rs
//! fn main() {
//!     hq_devkit::serve(vec![hq_finance::module()]);
//! }
//! ```
//!
//! `HQ_PORT` (default 4300), `HQ_DATA` (default: a fresh folder), `HQ_DEMO=1` (sample data), `HQ_PUBLIC_URL`,
//! `HQ_WEB_DIR` (default: this repository's `campaign-hq/web`). Dev mode is always on here, so
//! `GET /dev/login?as=owner|admin|staff|candidate|viewer` signs the browser in.

use std::net::SocketAddr;
use std::path::PathBuf;

use axum::extract::State;
use axum::http::{Method, Uri};
use axum::response::Response;
use hq_core::app;
use hq_core::prelude::*;
use hq_core::web::DiskWeb;

pub mod test;

/// The `web/` folder: `HQ_WEB_DIR`, else the one next to this crate.
pub fn web_dir() -> PathBuf {
    std::env::var("HQ_WEB_DIR")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../../web")))
}

/// The fallback handler that serves `web/` from disk with the single-page fallback.
pub async fn web_fallback(State(state): State<AppState>, method: Method, uri: Uri) -> Response {
    let _ = &state;
    DiskWeb::new(web_dir()).serve(&method, uri.path()).await
}

/// The campaign basics a dev server starts with when none are set (made up, so pages have something to show).
pub async fn ensure_dev_campaign(state: &AppState) -> Result<()> {
    if Campaign::load(state).await?.name.trim().is_empty() {
        state
            .settings
            .set_many(
                vec![
                    ("campaign.name".into(), json!("Jane Doe for State Senate")),
                    ("campaign.candidate_name".into(), json!("Jane Doe")),
                    ("campaign.office".into(), json!("State Senate")),
                    ("campaign.timezone".into(), json!("America/New_York")),
                    (
                        "campaign.committee_name".into(),
                        json!("Friends of Jane Doe"),
                    ),
                    (
                        "campaign.paid_for_by".into(),
                        json!("Paid for by Friends of Jane Doe"),
                    ),
                ],
                None,
            )
            .await?;
    }
    Ok(())
}

fn init_logging() {
    let _ = tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "info,tower_http=warn,hyper=warn".into()),
        )
        .try_init();
}

/// Serves the kernel, the given modules and `web/` on `HQ_PORT`, in dev mode, until Ctrl+C. Blocks.
pub fn serve(modules: Vec<ModuleDef>) {
    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .expect("could not start the async runtime");
    if let Err(e) = rt.block_on(serve_async(modules)) {
        eprintln!("Campaign HQ dev server stopped: {}", e.reason());
        std::process::exit(1);
    }
}

/// The async form of [`serve`].
pub async fn serve_async(modules: Vec<ModuleDef>) -> Result<()> {
    init_logging();
    let port: u16 = std::env::var("HQ_PORT")
        .ok()
        .and_then(|p| p.trim().parse().ok())
        .unwrap_or(4300);
    let data = match std::env::var("HQ_DATA")
        .ok()
        .filter(|s| !s.trim().is_empty())
    {
        Some(d) => PathBuf::from(d),
        None => std::env::temp_dir().join(format!(
            "campaign-hq-dev-{}",
            ulid::Ulid::new().to_string().to_lowercase()
        )),
    };
    let mut cfg = Config::new(&data);
    cfg.dev = true;
    cfg.port = port;
    cfg.public_url = std::env::var("HQ_PUBLIC_URL")
        .ok()
        .and_then(|u| hq_core::state::clean_public_url(&u));
    let state = app::boot(cfg, &modules).await?;
    ensure_dev_campaign(&state).await?;
    let people = app::ensure_sample_people(&state).await?;
    if std::env::var("HQ_DEMO")
        .map(|v| v.trim() == "1")
        .unwrap_or(false)
    {
        let report = hq_demo::seed(&state).await?;
        tracing::info!(?report, "sample data added");
    }
    let router = app::router(&state, &modules, web_fallback);
    app::start(&state);

    let names: Vec<&str> = modules.iter().map(|m| m.name).collect();
    println!();
    println!(
        "Campaign HQ dev server ({}).",
        if names.is_empty() {
            "kernel only".to_string()
        } else {
            names.join(", ")
        }
    );
    println!("Data folder: {}", data.display());
    println!("Open {}", state.cfg.url("/"));
    println!("Sign in as:");
    for u in &people {
        let uid = u.id.clone();
        let cfg = state.cfg.clone();
        let link = state
            .db
            .call(move |c| {
                hq_core::auth::create_login_link(c, &cfg, &uid, None, Some(chrono_days(30)))
            })
            .await?;
        println!(
            "  {:<10} {}  (or {})",
            u.role.as_str(),
            state.cfg.url(&format!("/dev/login?as={}", u.role.as_str())),
            link.url
        );
    }
    println!();

    let addr = SocketAddr::from(([0, 0, 0, 0], port));
    let listener = tokio::net::TcpListener::bind(addr).await.map_err(|e| {
        invalid(format!(
            "Port {port} is busy or not allowed ({e}). Set HQ_PORT to another port."
        ))
    })?;
    axum::serve(
        listener,
        router.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown({
        let st = state.clone();
        async move {
            let _ = tokio::signal::ctrl_c().await;
            app::stopping(&st);
        }
    })
    .await?;
    app::shutdown(&state).await;
    Ok(())
}

fn chrono_days(n: i64) -> hq_core::chrono::Duration {
    hq_core::chrono::Duration::days(n)
}
