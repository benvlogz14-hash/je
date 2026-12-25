//! Campaign HQ kernel: database, sign-in, events, jobs, settings, shared types and helpers.
//!
//! Module builders start with `use hq_core::prelude::*;` and read `crates/core/README.md`.

pub mod app;
pub mod approvals;
pub mod audience;
pub mod audit;
pub mod auth;
pub mod campaign;
pub mod connectors;
pub mod contacts;
pub mod db;
pub mod error;
pub mod events;
pub mod files;
pub mod http;
pub mod ids;
pub mod jobs;
pub mod links;
pub mod messaging;
pub mod migrate;
pub mod module;
pub mod money;
pub mod notify;
pub mod restore;
pub mod services;
pub mod settings;
pub mod state;
pub mod tasks;
pub mod time;
pub mod web;

pub use auth::{AuthUser, MaybeUser, Perm, Role, User};
pub use campaign::Campaign;
pub use db::Db;
pub use error::{
    bad, conflict, forbidden, internal, invalid, not_found, upstream, AppError, Result,
};
pub use events::{Event, EventBus};
pub use jobs::{Job, JobQueue, JobRegistry};
pub use module::ModuleDef;
pub use services::Services;
pub use settings::{Secrets, Settings};
pub use state::{AppState, Config, Inner};

/// Re-exported so module crates use the same versions as the kernel without listing them.
pub use {
    anyhow, async_trait, axum, chrono, chrono_tz, futures, reqwest, rusqlite, serde, serde_json,
    tokio, tracing,
};

/// `use hq_core::prelude::*;` brings in what almost every module file needs.
pub mod prelude {
    pub use crate::auth::{AuthUser, MaybeUser, Perm, Role, User};
    pub use crate::campaign::Campaign;
    pub use crate::db::Db;
    pub use crate::error::{
        bad, conflict, forbidden, internal, invalid, not_found, upstream, AppError, Result,
    };
    pub use crate::events::EventBus;
    pub use crate::jobs::{Job, JobRegistry};
    pub use crate::module::ModuleDef;
    pub use crate::state::{AppState, Config};
    pub use crate::{
        approvals, audience, audit, contacts, db, http, ids, links, messaging, money, notify,
        tasks, time,
    };

    pub use axum::extract::{Path, Query, State};
    pub use axum::routing::{delete, get, patch, post, put};
    pub use axum::{Json, Router};
    pub use rusqlite::{named_params, params, Connection, OptionalExtension, Transaction};
    pub use serde::{Deserialize, Serialize};
    pub use serde_json::{json, Value};
    pub use std::time::Duration;
}
