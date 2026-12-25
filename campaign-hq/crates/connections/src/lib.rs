//! Campaign HQ module `connections`: Settings, Connections as one page.
//!
//! - Every module that talks to an outside service registers a `hq_core::connectors::Connector` in its start hook;
//!   `GET /api/connections` asks each one where it stands and returns one card per connector, grouped. Existing
//!   screens (ActBlue, Instagram and Facebook, Google Calendar, Claude, VAN, imports, email) are opened from their
//!   card, not rebuilt.
//! - New connectors that are only a key and a Test (OpenFEC, Mobilize, Action Network, Slack, Twilio) live in
//!   `keyed.rs` and are connected on the hub itself.
//! - Cards for tools with no connection yet (Daisychain, Switchboard, Scale to Win, Zoom, Pingdex) say what
//!   they would do and point at Import files.
//! - A check every hour runs each connected service's read-only Test once a day and rings the bell (and Slack, when
//!   that alert is on) when one starts needing attention. `GET /api/connections/health` feeds the Home banner.
//!
//! Owners and admins only (`manage_connections`); per-person connections (email) show the asking person's own.
//! Secrets are never sent back: the cards show "saved, ends in 4f2a".

pub mod builtin;
pub mod hub;
pub mod keyed;
pub mod pull;
pub mod sample;
pub mod slack;
pub mod standin;

use hq_core::prelude::*;

pub fn module() -> ModuleDef {
    ModuleDef::new("connections", hub::routes).migrations(pull::MIGRATIONS).jobs(jobs).start(|state| {
        Box::pin(async move {
            for d in keyed::DEFS {
                state.services.add_connector(std::sync::Arc::new(keyed::Keyed(d)));
            }
            state.services.add_connector(std::sync::Arc::new(builtin::VoterFile));
            if state.cfg.dev && std::env::var("HQ_CONNECTIONS_STANDIN").map(|v| v == "1").unwrap_or(false) {
                let at = standin::start();
                tracing::info!(%at, "connections stand-in ready (OpenFEC, Mobilize, Action Network, Slack, Twilio)");
            }
            slack::listen(&state);
            Ok(())
        })
    })
}

fn jobs(r: &mut JobRegistry) {
    r.on("connections.check", |state: AppState, _job: Job| async move {
        hub::daily_check(&state, false).await.map(|_| ())
    });
    r.every("connections.check", Duration::from_secs(60 * 60));
    for (kind, id, minutes) in [("connections.pull.mobilize", "mobilize", 30), ("connections.pull.actionnetwork", "actionnetwork", 60)] {
        r.on(kind, move |state: AppState, _job: Job| async move { pull::run(&state, id).await.map(|_| ()) });
        r.every(kind, Duration::from_secs(minutes * 60));
    }
    r.on("connections.slack.post", |state: AppState, job: Job| async move { slack::post_job(&state, &job).await });
}
