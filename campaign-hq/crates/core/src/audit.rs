//! The activity feed: plain English, past tense, starting with the person's first name
//! ("Morgan added a $240 expense for yard signs"). Publishes `team.activity.new`.

use rusqlite::Connection;
use serde_json::{json, Value};

use crate::auth::User;
use crate::error::Result;
use crate::ids;
use crate::state::AppState;
use crate::time;

/// Writes one line of the activity feed and publishes `team.activity.new`. Returns the activity id.
///
/// ```ignore
/// audit::log(&state, Some(&user), "finance.expense.added", "Morgan added a $240 expense for yard signs",
///            Some(("transaction", &id)), json!({})).await?;
/// ```
pub async fn log(
    state: &AppState,
    actor: Option<&User>,
    kind: &str,
    summary: &str,
    target: Option<(&str, &str)>,
    detail: Value,
) -> Result<String> {
    let actor = actor.cloned();
    let kind_s = kind.to_string();
    let summary = summary.to_string();
    let target = target.map(|(t, i)| (t.to_string(), i.to_string()));
    let id = state
        .db
        .call(move |c| {
            write(
                c,
                actor.as_ref(),
                &kind_s,
                &summary,
                target.as_ref().map(|(t, i)| (t.as_str(), i.as_str())),
                &detail,
            )
        })
        .await?;
    published(state, &id, kind);
    Ok(id)
}

/// The same inside a transaction you already hold. Call [`published`] after it commits.
pub fn write(
    c: &Connection,
    actor: Option<&User>,
    kind: &str,
    summary: &str,
    target: Option<(&str, &str)>,
    detail: &Value,
) -> Result<String> {
    let id = ids::new_id("act");
    let detail = if detail.is_null() || detail.as_object().map(|m| m.is_empty()).unwrap_or(false) {
        None
    } else {
        Some(serde_json::to_string(detail)?)
    };
    c.execute(
        "INSERT INTO activity (id, at, actor_id, actor_name, kind, summary, target_type, target_id, detail)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
        rusqlite::params![
            id,
            time::now(),
            actor.map(|u| u.id.clone()),
            actor.map(|u| u.name.clone()),
            kind,
            summary,
            target.map(|t| t.0),
            target.map(|t| t.1),
            detail
        ],
    )?;
    Ok(id)
}

/// Publishes `team.activity.new` for a line written with [`write`].
pub fn published(state: &AppState, id: &str, kind: &str) {
    state
        .bus
        .publish("team.activity.new", json!({ "id": id, "kind": kind }));
}
