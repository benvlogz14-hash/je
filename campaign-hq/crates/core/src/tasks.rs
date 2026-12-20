//! Team tasks that other modules create (the Team module owns the screens).

use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::error::{invalid, Result};
use crate::ids;
use crate::state::AppState;
use crate::time;

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct NewTask {
    pub title: String,
    pub notes: Option<String>,
    pub assignee_id: Option<String>,
    /// `YYYY-MM-DD`
    pub due_date: Option<String>,
    pub ref_type: Option<String>,
    pub ref_id: Option<String>,
    pub created_by: Option<String>,
}

/// Creates a task and publishes `team.task.changed`. Returns the task id.
pub async fn create(state: &AppState, t: NewTask) -> Result<String> {
    let title = t.title.trim().to_string();
    if title.is_empty() {
        return Err(invalid("Please give the task a title."));
    }
    if let Some(d) = &t.due_date {
        time::parse_date(d)?;
    }
    let id = ids::new_id("tsk");
    let tid = id.clone();
    state
        .db
        .call(move |c| {
            let now = time::now();
            let sort: f64 = c.query_row("SELECT COALESCE(MAX(sort), 0) + 1 FROM tasks", [], |r| r.get(0))?;
            c.execute(
                "INSERT INTO tasks (id, title, notes, status, assignee_id, due_date, ref_type, ref_id, sort,
                   created_by, created_at, updated_at)
                 VALUES (?1, ?2, ?3, 'todo', ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10)",
                rusqlite::params![
                    tid,
                    title,
                    t.notes,
                    t.assignee_id,
                    t.due_date,
                    t.ref_type,
                    t.ref_id,
                    sort,
                    t.created_by,
                    now
                ],
            )?;
            Ok(())
        })
        .await?;
    state
        .bus
        .publish("team.task.changed", json!({ "id": id }));
    Ok(id)
}
