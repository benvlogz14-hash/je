//! The `flows` module: the flow engine: triggers, runs, templates, per-step numbers.
//!
//! This is the stub the kernel builder left: it only answers `GET /api/flows/ping`. The module's builder replaces
//! it (see `crates/core/README.md` for how a module is written).

use hq_core::prelude::*;

/// The module, as the server and the dev kit mount it.
pub fn module() -> ModuleDef {
    ModuleDef::new("flows", routes)
}

/// Mounted at `/api/flows`, for signed-in people only.
pub fn routes() -> Router<AppState> {
    Router::new().route("/ping", get(ping))
}

async fn ping() -> Json<Value> {
    Json(json!({ "module": "flows", "ok": true }))
}
