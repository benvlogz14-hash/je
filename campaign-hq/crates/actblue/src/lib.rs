//! The `actblue` module: ActBlue ingest: CSV upload, CSV API, webhooks; donors and recurring kept up to date.
//!
//! This is the stub the kernel builder left: it only answers `GET /api/actblue/ping`. The module's builder replaces
//! it (see `crates/core/README.md` for how a module is written).

use hq_core::prelude::*;

/// The module, as the server and the dev kit mount it.
pub fn module() -> ModuleDef {
    ModuleDef::new("actblue", routes)
}

/// Mounted at `/api/actblue`, for signed-in people only.
pub fn routes() -> Router<AppState> {
    Router::new().route("/ping", get(ping))
}

async fn ping() -> Json<Value> {
    Json(json!({ "module": "actblue", "ok": true }))
}
