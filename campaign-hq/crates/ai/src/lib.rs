//! The `ai` module: Claude: replies from approved answers, drafts, summaries, the monthly budget.
//!
//! This is the stub the kernel builder left: it only answers `GET /api/ai/ping`. The module's builder replaces
//! it (see `crates/core/README.md` for how a module is written).

use hq_core::prelude::*;

/// The module, as the server and the dev kit mount it.
pub fn module() -> ModuleDef {
    ModuleDef::new("ai", routes)
}

/// Mounted at `/api/ai`, for signed-in people only.
pub fn routes() -> Router<AppState> {
    Router::new().route("/ping", get(ping))
}

async fn ping() -> Json<Value> {
    Json(json!({ "module": "ai", "ok": true }))
}
