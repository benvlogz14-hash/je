//! Approvals: anything waiting for a yes. Other modules ask through `hq_core::approvals::request`; deciding here
//! queues the job named on the approval (`hq_core::approvals::decide`). Teammates can also ask for a yes on anything
//! themselves (kind `custom`, no job).

use hq_core::approvals::{self as core_approvals, NewApproval};
use hq_core::auth::{Role, User};
use hq_core::notify::{Notice, To};
use hq_core::prelude::*;

use crate::util;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/approvals", get(list).post(ask))
        .route("/approvals/count", get(count))
        .route("/approvals/{id}", get(one))
        .route("/approvals/{id}/decide", post(decide))
        .route("/approvals/{id}/cancel", post(cancel))
}

fn role_of(v: &Value) -> Option<Role> {
    v.as_str().and_then(|s| s.parse().ok())
}

/// Adds `can_decide` (for this person) and a plain `waiting_for` line.
fn decorate(mut a: Value, user: &User) -> Value {
    let for_role = role_of(&a["for_role"]);
    let pending = a["status"].as_str() == Some("pending");
    a["can_decide"] = Value::Bool(pending && core_approvals::may_decide(user, for_role));
    a["waiting_for"] = Value::from(match for_role {
        Some(Role::Candidate) => "The candidate",
        Some(Role::Admin) | Some(Role::Owner) => "An owner or admin",
        _ => "The candidate, an owner or an admin",
    });
    a
}

#[derive(Deserialize)]
struct ListQuery {
    /// pending (default) | approved | declined | cancelled | decided (approved and declined)
    status: Option<String>,
    /// `me`: only the ones this person may decide
    #[serde(rename = "for")]
    for_who: Option<String>,
    limit: Option<i64>,
}

/// `GET /api/team/approvals?status=pending`: `{ items: [{ id, kind, title, summary, preview, requested_by_name,
/// requested_at, for_role, status, can_decide, ... }] }`.
async fn list(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Query(q): Query<ListQuery>,
) -> Result<Json<Value>> {
    user.need(Perm::UseTeam)?;
    let status = q.status.unwrap_or_else(|| "pending".into());
    let n = util::limit(q.limit, 100, 500);
    let rows = match status.as_str() {
        "pending" | "approved" | "declined" | "cancelled" => {
            let s = status.clone();
            state
                .db
                .call(move |c| {
                    db::rows(
                        c,
                        "SELECT a.id, a.kind, a.title, a.summary, a.preview_json, a.ref_type, a.ref_id,
                                a.requested_by, u.name AS requested_by_name, a.requested_at, a.for_role, a.status,
                                a.decided_by, d.name AS decided_by_name, a.decided_at, a.note
                         FROM approvals a LEFT JOIN users u ON u.id = a.requested_by
                         LEFT JOIN users d ON d.id = a.decided_by
                         WHERE a.status = ?1
                         ORDER BY CASE WHEN ?1 = 'pending' THEN a.requested_at END ASC,
                                  COALESCE(a.decided_at, a.requested_at) DESC
                         LIMIT ?2",
                        params![s, n],
                    )
                })
                .await?
        }
        "decided" => {
            state
                .db
                .call(move |c| {
                    db::rows(
                        c,
                        "SELECT a.id, a.kind, a.title, a.summary, a.preview_json, a.ref_type, a.ref_id,
                                a.requested_by, u.name AS requested_by_name, a.requested_at, a.for_role, a.status,
                                a.decided_by, d.name AS decided_by_name, a.decided_at, a.note
                         FROM approvals a LEFT JOIN users u ON u.id = a.requested_by
                         LEFT JOIN users d ON d.id = a.decided_by
                         WHERE a.status IN ('approved', 'declined')
                         ORDER BY a.decided_at DESC LIMIT ?1",
                        params![n],
                    )
                })
                .await?
        }
        _ => return Err(invalid("Please pick waiting, approved, declined or cancelled.")),
    };
    let mine_only = q.for_who.as_deref() == Some("me");
    let items: Vec<Value> = rows
        .into_iter()
        .map(|a| decorate(a, &user))
        .filter(|a| !mine_only || a["can_decide"] == Value::Bool(true))
        .collect();
    Ok(Json(json!({ "items": items, "next": null })))
}

/// `GET /api/team/approvals/count`: `{ pending, for_me }`.
async fn count(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    user.need(Perm::UseTeam)?;
    let rows = state
        .db
        .call(|c| {
            let mut st = c.prepare("SELECT for_role FROM approvals WHERE status = 'pending'")?;
            let v = st
                .query_map([], |r| r.get::<_, Option<String>>(0))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            Ok(v)
        })
        .await?;
    let for_me = rows
        .iter()
        .filter(|r| core_approvals::may_decide(&user, r.as_deref().and_then(|s| s.parse().ok())))
        .count();
    Ok(Json(json!({ "pending": rows.len(), "for_me": for_me })))
}

/// `GET /api/team/approvals/{id}`
async fn one(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
) -> Result<Json<Value>> {
    user.need(Perm::UseTeam)?;
    let a = state
        .db
        .call(move |c| core_approvals::get(c, &id)?.ok_or_else(|| not_found("approval")))
        .await?;
    Ok(Json(decorate(a, &user)))
}

#[derive(Deserialize)]
struct DecideBody {
    #[serde(default)]
    decision: String,
    note: Option<String>,
}

/// `POST /api/team/approvals/{id}/decide` with `{ decision: "approve" | "decline", note }`: the approval.
async fn decide(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
    Json(b): Json<DecideBody>,
) -> Result<Json<Value>> {
    user.need(Perm::Approve)?;
    let note = util::opt_text(b.note.as_deref(), 1000, "note")?;
    let decided = core_approvals::decide(&state, &id, &user, b.decision.trim(), note.clone()).await?;
    // Tell the person who asked (when it was a person, and not the one deciding).
    if let Some(by) = decided["requested_by"].as_str().filter(|by| *by != user.id) {
        let approved = decided["status"].as_str() == Some("approved");
        let mut n = Notice::new(
            To::User(by.to_string()),
            "approval",
            &format!(
                "{} {} {}",
                user.first_name(),
                if approved { "approved" } else { "declined" },
                util::clip(decided["title"].as_str().unwrap_or("your request"), 80)
            ),
        );
        n.body = note;
        n.route = Some("/team/approvals?show=decided".into());
        n.tone = Some(if approved { "mint" } else { "rose" }.into());
        hq_core::notify::send(&state, n).await?;
    }
    Ok(Json(decorate(decided, &user)))
}

#[derive(Deserialize)]
struct AskBody {
    #[serde(default)]
    title: String,
    summary: Option<String>,
    /// The words to approve (a statement, a post, a reply).
    text: Option<String>,
    /// candidate | admin | anyone (the default)
    for_role: Option<String>,
    ref_type: Option<String>,
    ref_id: Option<String>,
}

/// `POST /api/team/approvals` with `{ title, summary, text, for_role }`: a teammate asks for a yes on anything.
/// Nothing runs when it is decided; the person who asked is told.
async fn ask(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Json(b): Json<AskBody>,
) -> Result<Json<Value>> {
    user.need(Perm::UseTeam)?;
    let title = util::text(&b.title, 140, "title")?;
    if title.is_empty() {
        return Err(invalid("Please say what needs a yes."));
    }
    let summary = util::opt_text(b.summary.as_deref(), 600, "short description")?;
    let text = util::opt_text(b.text.as_deref(), 4000, "text")?;
    let for_role = match b.for_role.as_deref().map(str::trim) {
        None | Some("") | Some("anyone") => None,
        Some("candidate") => Some(Role::Candidate),
        Some("admin") => Some(Role::Admin),
        Some(_) => return Err(invalid("Please pick who should decide.")),
    };
    let (ref_type, ref_id) = match (
        b.ref_type.as_deref().filter(|s| !s.is_empty()),
        b.ref_id.as_deref().filter(|s| !s.is_empty()),
    ) {
        (Some(t), Some(i))
            if t.len() <= 24
                && t.chars().all(|c| c.is_ascii_lowercase() || c == '_')
                && i.len() <= 80
                && i.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.')) =>
        {
            (Some(t.to_string()), Some(i.to_string()))
        }
        (None, None) => (None, None),
        _ => return Err(invalid("That link to another part of the app is not valid.")),
    };
    let preview = match &text {
        Some(t) => json!({ "text": t }),
        None => json!({}),
    };
    let id = core_approvals::request(
        &state,
        NewApproval {
            kind: "custom".into(),
            title: title.clone(),
            summary,
            preview,
            ref_type,
            ref_id,
            requested_by: Some(user.id.clone()),
            for_role,
            on_approve_job: None,
            on_decline_job: None,
            job_payload: json!({}),
        },
    )
    .await?;
    audit::log(
        &state,
        Some(&user),
        "team.approval.requested",
        &format!(
            "{} asked for a yes on {}",
            user.first_name(),
            util::clip(&title, 80)
        ),
        Some(("approval", &id)),
        json!({}),
    )
    .await?;
    let a = state
        .db
        .call(move |c| core_approvals::get(c, &id)?.ok_or_else(|| not_found("approval")))
        .await?;
    Ok(Json(decorate(a, &user)))
}

/// `POST /api/team/approvals/{id}/cancel`: the person who asked (or an owner or admin) takes it back.
async fn cancel(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
) -> Result<Json<Value>> {
    user.need(Perm::UseTeam)?;
    let aid = id.clone();
    let (title, requested_by, status) = state
        .db
        .call(move |c| {
            c.query_row(
                "SELECT title, requested_by, status FROM approvals WHERE id = ?1",
                [&aid],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?, r.get::<_, String>(2)?)),
            )
            .optional()?
            .ok_or_else(|| not_found("approval"))
        })
        .await?;
    if requested_by.as_deref() != Some(user.id.as_str()) && !user.can(Perm::ManagePeople) {
        return Err(forbidden(
            "Only the person who asked, or an owner or admin, can take this back.",
        ));
    }
    if status != "pending" || !core_approvals::cancel(&state, &id).await? {
        return Err(conflict("Someone already decided this one."));
    }
    audit::log(
        &state,
        Some(&user),
        "team.approval.cancelled",
        &format!("{} took back the request: {}", user.first_name(), util::clip(&title, 80)),
        Some(("approval", &id)),
        json!({}),
    )
    .await?;
    Ok(Json(json!({ "ok": true })))
}
