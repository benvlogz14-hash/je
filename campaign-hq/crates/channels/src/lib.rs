//! The `channels` module: Instagram, Messenger and the built-in phone simulator: webhooks in, messages out.
//!
//! * `hooks`: Meta's webhook (handshake, signature check before parsing, storing, turning deliveries into events),
//!   the data deletion and deauthorize callbacks and the deletion status page.
//! * `ingest`: one inbound event in our words: the person, the message, STOP / START / HUMAN, the inbound handlers.
//! * `poll`: fetching messages and comments every minute, for a computer no webhook can reach.
//! * `sender`: the Sender service every module sends through, with the sending rules.
//! * `setup`: the Meta card under Settings, Connections (app details, sign-in, tests, token refresh).
//! * `api`: the channel list, posts, ice breakers, the menu and the per-comment delivery log.
//! * `sim`: the phone simulator.
//! * `legal`: the public privacy policy, terms and data deletion pages, and their contact details.
//! * `privacy`: deleting a person's data (Meta's callback and the team's Data requests tool), and the daily clean-up.
//! * `review`: "Getting approved" on the Meta card: the App Review steps, addresses and texts to paste.

pub mod api;
pub mod connector;
pub mod graph;
pub mod hooks;
pub mod ingest;
pub mod legal;
pub mod poll;
pub mod privacy;
pub mod review;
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
                state.services.add_connector(std::sync::Arc::new(connector::Meta));
                // On someone's own computer the pretend account is only made when they open the simulator page.
                let own = state.settings.get::<i64>("demo.launch_sample").await?.is_some();
                if !own || state.settings.get_or("campaign.sample_data", false).await? {
                    sim::ensure(&state).await?;
                }
                // Raw webhook copies are kept 30 days (also daily, by `channels.cleanup`).
                let cutoff = time::fmt(time::now_utc() - chrono::Duration::days(privacy::WEBHOOK_KEEP_DAYS));
                state
                    .db
                    .call(move |c| {
                        c.execute("DELETE FROM msg_webhook_events WHERE source = 'meta' AND received_at < ?1", [cutoff])?;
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
        .route("/meta/review", get(review::get_review))
        .route("/meta/review/tick", post(review::tick))
        .route("/refresh", post(poll::refresh))
        .route("/legal", get(legal::get_legal).post(legal::save_legal))
        .route("/data-requests", get(privacy::list).post(privacy::erase_one))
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
        .route("/legal/privacy", get(legal::privacy_page))
        .route("/legal/terms", get(legal::terms_page))
        .route("/legal/data-deletion", get(legal::deletion_page))
}

fn jobs(r: &mut JobRegistry) {
    r.on("channels.webhook", hooks::webhook_job);
    r.on("channels.echo", hooks::echo_job);
    r.on("channels.send", sender::retry_job);
    r.on("channels.poll", poll::job);
    r.every("channels.poll", Duration::from_secs(poll::EVERY_SECONDS));
    r.on("channels.profile", ingest::profile_job);
    r.on("channels.refresh_tokens", setup::refresh_job);
    r.every("channels.refresh_tokens", Duration::from_secs(12 * 3600));
    r.on("channels.cleanup", privacy::cleanup_job);
    r.every("channels.cleanup", Duration::from_secs(24 * 3600));
}
