//! The migration runner. Each migration runs once, inside a transaction, and is remembered in `_migrations`.
//! Order: the kernel's seven files, in order, then each module's own (ids prefixed with the module name).

use rusqlite::{Connection, OptionalExtension};

use crate::error::{internal, Result};
use crate::time;

/// The kernel's migrations: `(id, sql)`.
pub const CORE: &[(&str, &str)] = &[
    ("core_001_core", include_str!("../migrations/001_core.sql")),
    (
        "core_002_fundraising",
        include_str!("../migrations/002_fundraising.sql"),
    ),
    ("core_003_finance", include_str!("../migrations/003_finance.sql")),
    (
        "core_004_messaging",
        include_str!("../migrations/004_messaging.sql"),
    ),
    (
        "core_005_automation",
        include_str!("../migrations/005_automation.sql"),
    ),
    ("core_006_schedule", include_str!("../migrations/006_schedule.sql")),
    ("core_007_team_ai", include_str!("../migrations/007_team_ai.sql")),
];

/// Applies every migration in `list` that has not run yet. Returns the ids applied now.
pub fn run(c: &mut Connection, list: &[(&str, &str)]) -> Result<Vec<String>> {
    c.execute_batch(
        "CREATE TABLE IF NOT EXISTS _migrations (
           id         TEXT PRIMARY KEY,
           applied_at TEXT NOT NULL
         );",
    )?;
    let mut applied = Vec::new();
    for (id, sql) in list {
        let done: Option<String> = c
            .query_row("SELECT id FROM _migrations WHERE id = ?1", [id], |r| {
                r.get(0)
            })
            .optional()?;
        if done.is_some() {
            continue;
        }
        let tx = c.transaction()?;
        tx.execute_batch(sql)
            .map_err(|e| internal(format!("migration {id} failed: {e}")))?;
        tx.execute(
            "INSERT INTO _migrations (id, applied_at) VALUES (?1, ?2)",
            rusqlite::params![id, time::now()],
        )?;
        tx.commit()?;
        tracing::info!(migration = %id, "applied migration");
        applied.push(id.to_string());
    }
    Ok(applied)
}
