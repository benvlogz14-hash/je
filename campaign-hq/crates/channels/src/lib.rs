//! The `channels` module: Instagram, Messenger and the built-in phone simulator: webhooks in, messages out.
//!
//! * `hooks`: Meta's webhook (handshake, signature check before parsing, storing, turning deliveries into events),
//!   the data deletion and deauthorize callbacks and the deletion status page.
//! * `ingest`: one inbound event in our words: the person, the message, STOP / START / HUMAN, the inbound handlers.
//! * `sender`: the Sender service every module sends through, with the sending rules.
//! * `setup`: the Meta card under Settings, Connections (app details, sign-in, tests, token refresh).
//! * `api`: the channel list, posts, ice breakers, the menu and the per-comment delivery log.
//! * `sim`: the phone simulator.

pub mod api;
pub mod graph;
pub mod hooks;
pub mod ingest;
pub mod sender;
pub mod setup;
pub mod sim;
pub mod store;

use hq_core::prelude::*;

/// The module, as the server and the dev kit mount it.
pub fn module() -> ModuleDef {
    ModuleDef::new("channels", routes)
        .migrations(store::MIGRATIONS)
        .public_routes(public_routes)
        .jobs(jobs)
        .start(|state| {
            Box::pin(async move {
                sender::register(&state);
                sim::ensure(&state).await?;
                // Old webhook deliveries that were processed fine are not kept forever.
                let cutoff = time::fmt(time::now_utc() - chrono::Duration::days(30));
                state
                    .db
                    .call(move |c| {
                        c.execute("DELETE FROM msg_webhook_events WHERE source = 'meta' AND status = 'done' AND received_at < ?1", [cutoff])?;
                        Ok(())
                    })
                    .await?;
                Ok(())
            })
        })
}

/// Mounted at `/api/channels`, for signed-in people only.
pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/", get(api::list))
        .route("/meta/setup", get(setup::get_setup).post(setup::save_setup))
        .route("/meta/verify-token", post(setup::rotate_token))
        .route("/simulator", get(sim::overview))
        .route("/simulator/thread", get(sim::thread))
        .route("/simulator/comment", post(sim::comment))
        .route("/simulator/message", post(sim::message))
        .route("/simulator/story-reply", post(sim::story_reply))
        .route("/simulator/story-mention", post(sim::story_mention))
        .route("/simulator/follow", post(sim::follow))
        .route("/simulator/team-reply", post(sim::team_reply))
        .route("/simulator/reset", post(sim::reset))
        .route("/{id}", delete(setup::disconnect))
        .route("/{id}/posts", get(api::posts))
        .route("/{id}/comments", get(api::comments))
        .route("/{id}/ice-breakers", post(api::ice_breakers))
        .route("/{id}/menu", post(api::menu))
        .route("/{id}/test", post(setup::test))
        .route("/{id}/subscribe", post(setup::subscribe))
}

/// Mounted at the root: Meta calls these, and the sign-in comes back here.
pub fn public_routes() -> Router<AppState> {
    Router::new()
        .route("/hooks/meta", get(hooks::verify).post(hooks::receive))
        .route("/hooks/meta/data-deletion", post(hooks::data_deletion))
        .route("/hooks/meta/deauthorize", post(hooks::deauthorize))
        .route("/oauth/meta/start", get(setup::oauth_start))
        .route("/oauth/meta/callback", get(setup::oauth_callback))
        .route("/legal/deletion-status", get(hooks::deletion_status))
}

fn jobs(r: &mut JobRegistry) {
    r.on("channels.webhook", hooks::webhook_job);
    r.on("channels.echo", hooks::echo_job);
    r.on("channels.send", sender::retry_job);
    r.on("channels.profile", ingest::profile_job);
    r.on("channels.refresh_tokens", setup::refresh_job);
    r.every("channels.refresh_tokens", Duration::from_secs(12 * 3600));
}
