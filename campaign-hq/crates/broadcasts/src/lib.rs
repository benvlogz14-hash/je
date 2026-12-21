//! The `broadcasts` module: broadcasts, sequences and the automation insights.
//!
//! - Broadcasts (`/api/broadcasts`): a message or a flow sent to an audience (an `audience::RuleSet`), now or later,
//!   after a yes from the candidate or an admin (setting `automations.broadcast_approval`, on by default). A paced
//!   job sends it and records every person's result in `bc_recipients`.
//! - Sequences (`/api/broadcasts/sequences`): steps sent after waits; a job sends due steps inside Meta's window only.
//! - Insights (`/api/broadcasts/insights`): messages, reply times, new people, flows, growth tools, money and opt-outs.
//!
//! See `README.md` for the endpoints, jobs and settings.

use hq_core::prelude::*;

pub mod broadcasts;
pub mod insights;
pub mod send;
pub mod sequences;
pub mod util;

const MIGRATIONS: &[(&str, &str)] = &[(
    "broadcasts_001_seq_deliveries",
    "CREATE TABLE bc_seq_deliveries (
       id TEXT PRIMARY KEY,
       subscription_id TEXT NOT NULL,
       sequence_id TEXT NOT NULL,
       contact_id TEXT NOT NULL,
       step INTEGER NOT NULL,
       step_id TEXT,
       status TEXT NOT NULL,          -- sent | blocked | failed | skipped
       reason TEXT,
       message_id TEXT,
       at TEXT NOT NULL
     );
     CREATE INDEX bc_sd_seq ON bc_seq_deliveries(sequence_id, at);
     CREATE INDEX bc_sd_contact ON bc_seq_deliveries(contact_id, at);",
)];

/// The module, as the server and the dev kit mount it.
pub fn module() -> ModuleDef {
    ModuleDef::new("broadcasts", routes).migrations(MIGRATIONS).jobs(jobs)
}

/// Mounted at `/api/broadcasts`, for signed-in people only.
pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/", get(broadcasts::list).post(broadcasts::create))
        .route("/settings", get(broadcasts::get_settings).patch(broadcasts::set_settings))
        .route("/audience/preview", post(broadcasts::preview))
        .route("/insights", get(insights::insights))
        .route("/sequences", get(sequences::list).post(sequences::create))
        .route("/sequences/for-contact/{contact_id}", get(sequences::for_contact))
        .route(
            "/sequences/{id}",
            get(sequences::detail).patch(sequences::update).delete(sequences::remove),
        )
        .route("/sequences/{id}/subscribers", get(sequences::subscribers))
        .route("/sequences/{id}/subscribe", post(sequences::subscribe))
        .route("/sequences/{id}/unsubscribe", post(sequences::unsubscribe))
        .route(
            "/{id}",
            get(broadcasts::detail).patch(broadcasts::update).delete(broadcasts::remove),
        )
        .route("/{id}/duplicate", post(broadcasts::duplicate))
        .route("/{id}/send", post(broadcasts::send))
        .route("/{id}/decide", post(broadcasts::decide))
        .route("/{id}/cancel", post(broadcasts::cancel))
        .route("/{id}/recipients", get(broadcasts::recipients))
}

fn jobs(r: &mut JobRegistry) {
    send::register(r);
    sequences::register(r);
}
