//! The `actblue` module: every gift into Campaign HQ, kept current.
//!
//! Three ways in, one ingest:
//! 1. a CSV a person downloads from the ActBlue dashboard and uploads on the ActBlue data page;
//! 2. ActBlue's CSV API, every 15 minutes, plus a month-by-month history load;
//! 3. ActBlue webhooks at `POST /hooks/actblue` (HTTP basic auth).
//!
//! Each path turns its input into [`model::Record`]s and hands them to [`ingest::ingest`], which upserts by line item
//! id and keeps donors, recurring pledges and forms current. See `README.md` in this crate.

use hq_core::prelude::*;

pub mod api;
pub mod connector;
pub mod csvfile;
pub mod ingest;
pub mod jobs;
pub mod model;
pub mod routes;
pub mod run;
pub mod standin;
pub mod webhook;

pub use model::{Cancel, Gift, Record, Source};

/// Columns and one table the core schema does not have (core migration 002 is never edited).
pub const MIGRATIONS: &[(&str, &str)] = &[(
    "actblue_001_ingest",
    "ALTER TABLE ab_contributions ADD COLUMN csv_seen_at TEXT;
     ALTER TABLE ab_contributions ADD COLUMN recurring_amount_cents INTEGER;
     ALTER TABLE ab_contributions ADD COLUMN webhook_event_id TEXT;
     ALTER TABLE ab_recurring ADD COLUMN cancel_reason TEXT;
     ALTER TABLE ab_imports ADD COLUMN file_id TEXT;
     ALTER TABLE ab_imports ADD COLUMN job_id TEXT;
     ALTER TABLE ab_imports ADD COLUMN detected TEXT;
     ALTER TABLE ab_imports ADD COLUMN note TEXT;
     ALTER TABLE ab_imports ADD COLUMN progress REAL NOT NULL DEFAULT 0;
     ALTER TABLE ab_imports ADD COLUMN rows_unchanged INTEGER NOT NULL DEFAULT 0;
     ALTER TABLE ab_webhook_events ADD COLUMN result TEXT;
     ALTER TABLE ab_webhook_events ADD COLUMN processed_at TEXT;
     ALTER TABLE ab_webhook_events ADD COLUMN lineitem_ids TEXT;
     ALTER TABLE ab_webhook_events ADD COLUMN amount_cents INTEGER;
     CREATE TABLE ab_import_skips (
       import_id   TEXT NOT NULL,
       row_number  INTEGER,
       lineitem_id TEXT,
       receipt_id  TEXT,
       reason      TEXT NOT NULL
     );
     CREATE INDEX ab_is_import ON ab_import_skips(import_id);
     CREATE INDEX ab_imports_started ON ab_imports(started_at);
     CREATE INDEX ab_we_received ON ab_webhook_events(received_at);
     CREATE INDEX ab_c_csvseen ON ab_contributions(csv_seen_at);",
)];

/// The module, as the server and the dev kit mount it.
pub fn module() -> ModuleDef {
    ModuleDef::new("actblue", routes::routes)
        .migrations(MIGRATIONS)
        .public_routes(routes::public_routes)
        .jobs(jobs::register)
        .start(|state| {
            Box::pin(async move {
                state.services.add_connector(std::sync::Arc::new(connector::ActBlue));
                // Old webhook deliveries that were processed fine are not kept forever (the gifts themselves are).
                let cutoff = time::fmt(time::now_utc() - chrono::Duration::days(90));
                state
                    .db
                    .call(move |c| {
                        c.execute(
                            "DELETE FROM ab_webhook_events WHERE status = 'done' AND received_at < ?1",
                            [cutoff],
                        )?;
                        Ok(())
                    })
                    .await?;
                Ok(())
            })
        })
}

/// Mounted at `/api/actblue`, for signed-in people only.
pub fn routes() -> Router<AppState> {
    routes::routes()
}
