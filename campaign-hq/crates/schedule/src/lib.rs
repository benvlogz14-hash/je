//! The `schedule` module: events, requests, briefings, Google Calendar and iCal.
//!
//! This is the stub the kernel builder left: it only answers `GET /api/schedule/ping`. The module's builder replaces
//! it (see `crates/core/README.md` for how a module is written).

use hq_core::prelude::*;

/// The module, as the server and the dev kit mount it.
pub fn module() -> ModuleDef {
    ModuleDef::new("schedule", routes)
}

/// Mounted at `/api/schedule`, for signed-in people only.
pub fn routes() -> Router<AppState> {
    Router::new().route("/ping", get(ping))
}

async fn ping() -> Json<Value> {
    Json(json!({ "module": "schedule", "ok": true }))
}
