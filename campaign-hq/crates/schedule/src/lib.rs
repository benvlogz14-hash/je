//! The `schedule` module: the campaign calendar, requests, briefings, Google Calendar both ways and iCal.
//!
//! - [`routes`]: `/api/schedule/...` (events, today, types, quick add, day sheet, key dates, feed, calendars) and the
//!   public `/ical/<token>.ics` feed;
//! - [`requests`]: scheduling requests that go through the shared approvals list;
//! - [`google`]: sign-in, two-way sync, push channels and the `/hooks/schedule/google` webhook;
//! - [`jobs`]: reminders under the bell and reading other calendars by their iCal address;
//! - [`model`], [`quick`], [`ical`]: the rows, quick add's reader, the iCal writer and reader;
//! - [`repeat`], [`series`]: repeat rules and repeating events (made as ordinary rows; this one, following or all);
//! - [`routines`]: named repeating blocks with a checklist that becomes that day's to-dos;
//! - [`push`]: putting to-dos, pledges, call-sheet people and conversations on the schedule (`push::push`);
//! - [`calls`]: the full-screen call time that opens ActBlue's Call Time, and what the team sees of it;
//! - [`rules`]: schedule automations ("when this happens, put this on the schedule").
//!
//! See `README.md` in this crate.

use hq_core::prelude::*;

pub mod calls;
pub mod connector;
pub mod google;
pub mod ical;
pub mod jobs;
pub mod model;
pub mod push;
pub mod quick;
pub mod repeat;
pub mod requests;
pub mod routes;
pub mod routines;
pub mod rules;
pub mod series;
pub mod standin;

pub const MIGRATIONS: &[(&str, &str)] = &[
    ("schedule_001_schedule", include_str!("../migrations/001_schedule.sql")),
    ("schedule_002_series", include_str!("../migrations/002_series.sql")),
    ("schedule_003_calls", include_str!("../migrations/003_calls.sql")),
    // "Only in Campaign HQ": never sent to Google, however often Google is connected.
    ("schedule_004_only_here", "ALTER TABLE sch_events ADD COLUMN only_here INTEGER NOT NULL DEFAULT 0"),
    // Up to 1.1.4, deleting an event made in Google only hid it here and left it marked as waiting. Writing those
    // out now would delete them from the real Google Calendar without anyone asking, so the marks are cleared.
    ("schedule_005_old_google_deletes", "UPDATE sch_events SET sync_state = 'synced' WHERE source = 'google' AND deleted_at IS NOT NULL AND sync_state IN ('dirty','error')"),
];

/// The module, as the server and the dev kit mount it.
pub fn module() -> ModuleDef {
    ModuleDef::new("schedule", routes::routes)
        .migrations(MIGRATIONS)
        .public_routes(routes::public_routes)
        .jobs(jobs::register)
        .start(|state| {
            Box::pin(async move {
                state.services.add_connector(std::sync::Arc::new(connector::GoogleCalendar));
                model::seed_types(&state).await?;
                rules::seed(&state).await?;
                calls::seed(&state).await?;
                series::fill_all(&state).await?;
                Ok(())
            })
        })
}
