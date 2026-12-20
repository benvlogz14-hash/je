//! Anything that waits for a yes from a person. When a person decides, the job named in `on_approve_job` or
//! `on_decline_job` is queued with `job_payload` plus `approval_id` and `decided_by`.

use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::audit;
use crate::auth::{Perm, Role, User};
use crate::db;
use crate::error::{conflict, forbidden, invalid, not_found, Result};
use crate::ids;
use crate::jobs;
use crate::notify::{self, Notice, To};
use crate::state::AppState;
use crate::time;

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct NewApproval {
    /// broadcast | flow_publish | schedule_request | expense | answer | custom
    pub kind: String,
    pub title: String,
    pub summary: Option<String>,
    /// What to show the person deciding.
    pub preview: Value,
    pub ref_type: Option<String>,
    pub ref_id: Option<String>,
    pub requested_by: Option<String>,
    /// Who may decide: `Some(Role::Candidate)`, `Some(Role::Admin)` (owners count as admins) or `None`
    /// (anyone with the Approve permission: an owner, an admin or the candidate).
    pub for_role: Option<Role>,
    pub on_approve_job: Option<String>,
    pub on_decline_job: Option<String>,
    pub job_payload: Value,
}

/// Asks for a decision. Notifies the people who may decide and publishes `team.approval.changed`.
pub async fn request(state: &AppState, a: NewApproval) -> Result<String> {
    if a.title.trim().is_empty() {
        return Err(invalid("An approval needs a title."));
    }
    let id = ids::new_id("apr");
    let aid = id.clone();
    let title = a.title.clone();
    let for_role = a.for_role;
    state
        .db
        .call(move |c| {
            c.execute(
                "INSERT INTO approvals (id, kind, title, summary, preview_json, ref_type, ref_id, requested_by,
                   requested_at, for_role, status, on_approve_job, on_decline_job, job_payload)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 'pending', ?11, ?12, ?13)",
                rusqlite::params![
                    aid,
                    a.kind,
                    a.title,
                    a.summary,
                    serde_json::to_string(&a.preview)?,
                    a.ref_type,
                    a.ref_id,
                    a.requested_by,
                    time::now(),
                    a.for_role.map(|r| r.as_str()),
                    a.on_approve_job,
                    a.on_decline_job,
                    serde_json::to_string(&a.job_payload)?,
                ],
            )?;
            Ok(())
        })
        .await?;
    state.bus.publish(
        "team.approval.changed",
        json!({ "id": id, "status": "pending" }),
    );
    let to = match for_role {
        Some(Role::Candidate) => vec![To::Role(Role::Candidate)],
        Some(_) => vec![To::Role(Role::Owner), To::Role(Role::Admin)],
        None => vec![
            To::Role(Role::Owner),
            To::Role(Role::Admin),
            To::Role(Role::Candidate),
        ],
    };
    for t in to {
        let mut n = Notice::new(t, "approval", &format!("Waiting for your yes: {title}"));
        n.route = Some("/team/approvals".into());
        n.tone = Some("butter".into());
        notify::send(state, n).await?;
    }
    Ok(id)
}

/// May this person decide an approval meant for `for_role`?
pub fn may_decide(user: &User, for_role: Option<Role>) -> bool {
    if !user.can(Perm::Approve) {
        return false;
    }
    match for_role {
        Some(Role::Candidate) => user.role == Role::Candidate,
        Some(Role::Admin) | Some(Role::Owner) => matches!(user.role, Role::Owner | Role::Admin),
        _ => true,
    }
}

/// One approval as the screens show it.
pub fn get(c: &Connection, id: &str) -> Result<Option<Value>> {
    db::row(
        c,
        "SELECT a.id, a.kind, a.title, a.summary, a.preview_json, a.ref_type, a.ref_id, a.requested_by,
                u.name AS requested_by_name, a.requested_at, a.for_role, a.status, a.decided_by,
                d.name AS decided_by_name, a.decided_at, a.note
         FROM approvals a LEFT JOIN users u ON u.id = a.requested_by LEFT JOIN users d ON d.id = a.decided_by
         WHERE a.id = ?1",
        [id],
    )
}

/// Approvals with a status (`pending`, `approved`, `declined`, `cancelled`), newest first.
pub fn list(c: &Connection, status: &str, limit: i64) -> Result<Vec<Value>> {
    db::rows(
        c,
        "SELECT a.id, a.kind, a.title, a.summary, a.preview_json, a.ref_type, a.ref_id,
                u.name AS requested_by_name, a.requested_at, a.for_role, a.status, a.decided_at, a.note
         FROM approvals a LEFT JOIN users u ON u.id = a.requested_by
         WHERE a.status = ?1 ORDER BY a.requested_at DESC LIMIT ?2",
        rusqlite::params![status, limit.clamp(1, 500)],
    )
}

/// Records a decision (`"approve"` or `"decline"`), queues the named job and writes the activity feed.
/// Returns the approval as [`get`] shows it.
pub async fn decide(
    state: &AppState,
    id: &str,
    user: &User,
    decision: &str,
    note: Option<String>,
) -> Result<Value> {
    let approve = match decision {
        "approve" => true,
        "decline" => false,
        _ => return Err(invalid("Please choose approve or decline.")),
    };
    user.need(Perm::Approve)?;
    let aid = id.to_string();
    let u = user.clone();
    let (title, job_queued) = state
        .db
        .tx(move |tx| {
            let row: Option<(String, String, Option<String>, Option<String>, Option<String>, Option<String>)> = tx
                .query_row(
                    "SELECT title, status, for_role, on_approve_job, on_decline_job, job_payload
                     FROM approvals WHERE id = ?1",
                    [&aid],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)),
                )
                .optional()?;
            let Some((title, status, for_role, on_yes, on_no, payload)) = row else {
                return Err(not_found("approval"));
            };
            if status != "pending" {
                return Err(conflict("Someone already decided this one."));
            }
            let for_role = for_role.and_then(|r| r.parse::<Role>().ok());
            if !may_decide(&u, for_role) {
                return Err(forbidden(match for_role {
                    Some(Role::Candidate) => "Only the candidate can decide this one.",
                    _ => "Only an owner or admin can decide this one.",
                }));
            }
            tx.execute(
                "UPDATE approvals SET status = ?2, decided_by = ?3, decided_at = ?4, note = ?5 WHERE id = ?1",
                rusqlite::params![
                    aid,
                    if approve { "approved" } else { "declined" },
                    u.id,
                    time::now(),
                    note
                ],
            )?;
            let job = if approve { on_yes } else { on_no };
            let mut queued = false;
            if let Some(kind) = job.filter(|k| !k.trim().is_empty()) {
                let mut p: Value = payload
                    .as_deref()
                    .and_then(|s| serde_json::from_str(s).ok())
                    .unwrap_or_else(|| json!({}));
                if !p.is_object() {
                    p = json!({ "value": p });
                }
                p["approval_id"] = Value::from(aid.clone());
                p["decided_by"] = Value::from(u.id.clone());
                jobs::insert(tx, &kind, None, &p, time::now_utc(), None)?;
                queued = true;
            }
            Ok((title, queued))
        })
        .await?;
    if job_queued {
        state.jobs.wake();
    }
    let verb = if approve { "approved" } else { "declined" };
    audit::log(
        state,
        Some(user),
        &format!("team.approval.{verb}"),
        &format!("{} {verb} {}", user.first_name(), lower_first(&title)),
        Some(("approval", id)),
        json!({}),
    )
    .await?;
    state
        .bus
        .publish("team.approval.changed", json!({ "id": id, "status": verb }));
    let aid = id.to_string();
    state
        .db
        .call(move |c| get(c, &aid)?.ok_or_else(|| not_found("approval")))
        .await
}

/// Withdraws a pending approval (for example when the thing it was about was deleted).
pub async fn cancel(state: &AppState, id: &str) -> Result<bool> {
    let aid = id.to_string();
    let n = state
        .db
        .call(move |c| {
            Ok(c.execute(
                "UPDATE approvals SET status = 'cancelled', decided_at = ?2 WHERE id = ?1 AND status = 'pending'",
                rusqlite::params![aid, time::now()],
            )?)
        })
        .await?;
    if n > 0 {
        state.bus.publish(
            "team.approval.changed",
            json!({ "id": id, "status": "cancelled" }),
        );
    }
    Ok(n > 0)
}

fn lower_first(s: &str) -> String {
    let mut c = s.chars();
    match c.next() {
        Some(f) if c.clone().next().map(|n| n.is_lowercase()).unwrap_or(true) => {
            f.to_lowercase().collect::<String>() + c.as_str()
        }
        Some(f) => f.to_string() + c.as_str(),
        None => String::new(),
    }
}
