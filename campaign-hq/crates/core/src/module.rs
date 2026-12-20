//! A module: its routes (mounted at `/api/<name>`, signed-in people only), optional public routes, migrations,
//! jobs and a start hook.
//!
//! ```ignore
//! pub fn module() -> ModuleDef {
//!     ModuleDef::new("finance", routes)          // routes(): Router<AppState>
//!         .migrations(MIGRATIONS)                // &[("finance_001_notes", include_str!("../migrations/001_notes.sql"))]
//!         .public_routes(public_routes)          // mounted at the root exactly as written: /hooks/finance/...
//!         .jobs(jobs)                            // fn jobs(r: &mut JobRegistry)
//!         .start(|state| Box::pin(async move { Ok(()) }))
//! }
//! ```

use std::sync::Arc;

use axum::Router;
use futures::future::BoxFuture;

use crate::error::Result;
use crate::jobs::JobRegistry;
use crate::state::AppState;

pub type StartHook = Arc<dyn Fn(AppState) -> BoxFuture<'static, Result<()>> + Send + Sync>;

#[derive(Clone)]
pub struct ModuleDef {
    pub name: &'static str,
    pub routes: fn() -> Router<AppState>,
    pub migrations: &'static [(&'static str, &'static str)],
    pub public_routes: Option<fn() -> Router<AppState>>,
    pub jobs: Option<fn(&mut JobRegistry)>,
    pub start: Option<StartHook>,
}

impl ModuleDef {
    pub fn new(name: &'static str, routes: fn() -> Router<AppState>) -> ModuleDef {
        ModuleDef {
            name,
            routes,
            migrations: &[],
            public_routes: None,
            jobs: None,
            start: None,
        }
    }

    /// Module-owned migrations, `(id, sql)`; ids are prefixed with the module name.
    pub fn migrations(mut self, m: &'static [(&'static str, &'static str)]) -> Self {
        self.migrations = m;
        self
    }

    /// Mounted at the root exactly as written (`/hooks/<module>/...`, `/oauth/<module>/...`, `/legal/...`).
    pub fn public_routes(mut self, f: fn() -> Router<AppState>) -> Self {
        self.public_routes = Some(f);
        self
    }

    pub fn jobs(mut self, f: fn(&mut JobRegistry)) -> Self {
        self.jobs = Some(f);
        self
    }

    /// Runs once at startup, after migrations and before the job worker starts.
    pub fn start<F>(mut self, f: F) -> Self
    where
        F: Fn(AppState) -> BoxFuture<'static, Result<()>> + Send + Sync + 'static,
    {
        self.start = Some(Arc::new(f));
        self
    }
}
