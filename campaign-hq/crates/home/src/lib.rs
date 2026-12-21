//! The `home` module: the Home overview, search across the app, and the bell.
//!
//! Home reads the other areas' tables directly (fundraising, finance, inbox, schedule, team) with plain SQL, so it
//! works whichever other modules are running, and shows a calm empty part when an area has no data yet.
//!
//! Routes (mounted at `/api/home`, signed-in people only):
//! - `GET  /overview`                     everything the Home screen shows, in one reply
//! - `GET  /search?q=`                    people, donors, events, flows, tasks and pages, grouped
//! - `GET  /bell?limit=`                  the bell: `{ items, unread }`
//! - `POST /bell/read` with `{ ids }`     marks those read
//! - `POST /bell/read-all`                marks everything read
//! - `POST /approvals/{id}/decide` with `{ decision, note }`  Home's Approve and Decline buttons

use hq_core::prelude::*;

pub mod bell;
pub mod overview;
pub mod search;

/// The module, as the server and the dev kit mount it.
pub fn module() -> ModuleDef {
    ModuleDef::new("home", routes)
}

/// Mounted at `/api/home`, for signed-in people only.
pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/overview", get(overview::handler))
        .route("/search", get(search::handler))
        .route("/bell", get(bell::list))
        .route("/bell/read", post(bell::read))
        .route("/bell/read-all", post(bell::read_all))
        .route("/approvals/{id}/decide", post(decide))
}

#[derive(Deserialize)]
struct DecideBody {
    decision: String,
    #[serde(default)]
    note: Option<String>,
}

/// `POST /api/home/approvals/{id}/decide` with `{ decision: "approve" | "decline", note }`: the same decision the
/// Team approvals page makes (through the kernel), so Home's buttons work even when Team is not running.
async fn decide(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
    Json(b): Json<DecideBody>,
) -> Result<Json<Value>> {
    user.need(Perm::Approve)?;
    if !ids::is_id(&id, "apr") {
        return Err(not_found("approval"));
    }
    let note = b
        .note
        .map(|n| n.trim().chars().take(1000).collect::<String>())
        .filter(|n| !n.is_empty());
    let out = approvals::decide(&state, &id, &user, b.decision.trim(), note).await?;
    Ok(Json(out))
}
