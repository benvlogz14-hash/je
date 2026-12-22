//! Dev server for the Fundraising module: the kernel, this module and `web/`, in dev mode, on `HQ_PORT`.
//! With `HQ_DEMO=1` it adds the shared sample data and, only if that left the ActBlue tables empty, made-up gifts
//! of its own for "Jane Doe for State Senate", so every screen has something to show. `HQ_FUNDRAISING_SAMPLE=own`
//! skips the shared sample data, so only this module's own made-up gifts are added (tests/e2e/fundraising.mjs expects them).
//!
//! export CARGO_TARGET_DIR=target/overnight; HQ_PORT=4312 HQ_DEMO=1 cargo run -p hq-fundraising --example fundraising-dev

#[path = "../tests/common/sample.rs"]
mod sample;

use std::net::SocketAddr;
use std::path::PathBuf;

use hq_core::app;
use hq_core::prelude::*;

fn main() {
    let rt = tokio::runtime::Builder::new_multi_thread().enable_all().build().expect("async runtime");
    if let Err(e) = rt.block_on(run()) {
        eprintln!("Fundraising dev server stopped: {}", e.reason());
        std::process::exit(1);
    }
}

async fn run() -> Result<()> {
    let _ = tracing_subscriber::fmt()
        .with_env_filter(tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "info,tower_http=warn,hyper=warn".into()))
        .try_init();
    let port: u16 = std::env::var("HQ_PORT").ok().and_then(|p| p.trim().parse().ok()).unwrap_or(4312);
    let data = match std::env::var("HQ_DATA").ok().filter(|s| !s.trim().is_empty()) {
        Some(d) => PathBuf::from(d),
        None => std::env::temp_dir().join(format!("campaign-hq-fundraising-{}", ulid::Ulid::new().to_string().to_lowercase())),
    };
    // Home is mounted too: the shell asks for its bell on every page, as in the full app. Imports too: the overview's
    // Field card and each donor's timeline read it.
    let modules = vec![hq_fundraising::module(), hq_imports::module(), hq_home::module()];
    let mut cfg = Config::new(&data);
    cfg.dev = true;
    cfg.port = port;
    cfg.public_url = std::env::var("HQ_PUBLIC_URL").ok().and_then(|u| hq_core::state::clean_public_url(&u));
    let state = app::boot(cfg, &modules).await?;
    hq_devkit::ensure_dev_campaign(&state).await?;
    let people = app::ensure_sample_people(&state).await?;
    if std::env::var("HQ_DEMO").map(|v| v.trim() == "1").unwrap_or(false) {
        let own_only = std::env::var("HQ_FUNDRAISING_SAMPLE").map(|v| v.trim() == "own").unwrap_or(false);
        if !own_only {
            let _ = hq_demo::seed(&state).await;
        }
        if Campaign::load(&state).await?.donate_url.trim().is_empty() {
            state
                .settings
                .set_many(
                    vec![
                        ("campaign.donate_url".into(), json!("https://secure.actblue.com/donate/janedoe")),
                        ("campaign.state".into(), json!("NY")),
                        ("campaign.district".into(), json!("44")),
                    ],
                    None,
                )
                .await?;
        }
        let empty: i64 = state.db.call(|c| Ok(db::one(c, "SELECT COUNT(*) FROM ab_contributions", [])?)).await?;
        if empty == 0 {
            let tz = time::tz(&state);
            let now = time::now_utc();
            let counts = state
                .db
                .call(move |c| sample::fill(c, tz, now, 2026, true).map_err(|e| invalid(format!("Sample data failed: {e}"))))
                .await?;
            println!("Added made-up ActBlue data: {} donors, {} gifts, {} monthly donors.", counts.donors, counts.gifts, counts.recurring);
        }
    }
    let router = app::router(&state, &modules, hq_devkit::web_fallback);
    app::start(&state);
    println!("\nFundraising dev server. Data folder: {}", data.display());
    for u in &people {
        println!("  {:<10} {}", u.role.as_str(), state.cfg.url(&format!("/dev/login?as={}", u.role.as_str())));
    }
    let addr = SocketAddr::from(([0, 0, 0, 0], port));
    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .map_err(|e| invalid(format!("Port {port} is busy or not allowed ({e}). Set HQ_PORT to another port.")))?;
    axum::serve(listener, router.into_make_service_with_connect_info::<SocketAddr>())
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
