//! The `team` module: people and invites, chat, tasks, shared notes and sticky notes, approvals, the activity feed,
//! profiles and the Data tools (export, backup, jobs, sample data). The campaign and appearance settings themselves are kernel routes
//! (`/api/settings/campaign`, `/api/settings/appearance`); this module owns their screens.
//!
//! Everything is mounted at `/api/team` for signed-in people; each handler checks its own permission.
//! See `crates/team/README.md` for the endpoint list.

use hq_core::prelude::*;

pub mod activity;
pub mod approvals;
pub mod chat;
pub mod data;
pub mod notes;
pub mod people;
pub mod tasks;
pub mod util;
pub mod zip;

/// Module-owned tables and indexes (the core tables for chat, tasks and approvals live in `007_team_ai.sql`).
pub const MIGRATIONS: &[(&str, &str)] = &[(
    "team_001_threads",
    "CREATE TABLE team_threads (
       room       TEXT PRIMARY KEY,          -- 'thread:<type>:<id>'
       title      TEXT,                      -- what the thread is about, e.g. 'Year-end match flow'
       href       TEXT,                      -- where the thing lives in the app, e.g. '/automations/flows/flw_...'
       created_by TEXT,
       created_at TEXT NOT NULL
     );
     CREATE TABLE team_task_reminders (
       task_id TEXT NOT NULL,
       day     TEXT NOT NULL,                -- the campaign-zone date the reminder went out
       PRIMARY KEY (task_id, day)
     );
     CREATE INDEX team_tasks_assignee ON tasks(assignee_id, status);
     CREATE INDEX team_chat_reply ON chat_messages(reply_to);
     CREATE INDEX team_activity_kind ON activity(kind, at);",
)];

/// The module, as the server and the dev kit mount it.
pub fn module() -> ModuleDef {
    ModuleDef::new("team", routes)
        .migrations(MIGRATIONS)
        .jobs(jobs)
}

/// Mounted at `/api/team`, for signed-in people only.
pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/ping", get(ping))
        .merge(people::routes())
        .merge(chat::routes())
        .merge(tasks::routes())
        .merge(notes::routes())
        .merge(approvals::routes())
        .merge(activity::routes())
        .merge(data::routes())
}

async fn ping() -> Json<Value> {
    Json(json!({ "module": "team", "ok": true }))
}

fn jobs(r: &mut JobRegistry) {
    r.on("team.task_reminders", |state: AppState, _job: Job| async move {
        tasks::send_reminders(&state, time::now_utc()).await?;
        Ok::<(), AppError>(())
    });
    r.every("team.task_reminders", Duration::from_secs(30 * 60));
}
