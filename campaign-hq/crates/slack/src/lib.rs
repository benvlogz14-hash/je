//! Campaign HQ's Slack: picked Slack channels are rooms in Team chat, both ways; `/hq` answers in Slack; and a few
//! short posts Campaign HQ makes there. Everything works from a computer with no public address (Socket Mode, with
//! reading the history as the fallback). While the sample campaign is on nothing leaves this computer.

pub mod api;
pub mod commands;
pub mod conn;
pub mod posts;
pub mod routes;
pub mod runtime;
pub mod socket;
pub mod standin;
pub mod store;
pub mod sync;
pub mod text;

use hq_core::prelude::*;

pub fn module() -> ModuleDef {
    ModuleDef::new("slack", routes::routes)
        .migrations(store::MIGRATIONS)
        .jobs(posts::jobs)
        .start(|state| {
            Box::pin(async move {
                if state.cfg.dev && std::env::var("HQ_CONNECTIONS_STANDIN").is_ok_and(|v| v == "1") {
                    let at = standin::start();
                    tracing::info!("Slack stand-in running at {at}");
                }
                state.services.add_connector(std::sync::Arc::new(conn::SlackCard));
                socket::spawn(state.clone());
                sync::spawn(state.clone());
                posts::listen(state);
                Ok(())
            })
        })
}

/// The sample campaign is showing: nothing may leave this computer.
pub(crate) async fn practice(state: &AppState) -> Result<bool> {
    state.settings.get_or("campaign.sample_data", false).await
}
