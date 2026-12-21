//! The shared state every handler, job and hook receives.

use std::ops::Deref;
use std::path::PathBuf;
use std::sync::Arc;

use crate::auth::{presence::Presence, ratelimit::RateLimiter};
use crate::db::Db;
use crate::events::EventBus;
use crate::jobs::JobQueue;
use crate::services::Services;
use crate::settings::{Secrets, Settings};

#[derive(Clone)]
pub struct AppState(pub Arc<Inner>);

impl Deref for AppState {
    type Target = Inner;
    fn deref(&self) -> &Inner {
        &self.0
    }
}

pub struct Inner {
    pub db: Db,
    pub bus: EventBus,
    pub jobs: JobQueue,
    pub settings: Settings,
    pub secrets: Secrets,
    pub services: Services,
    /// 30 s timeout, rustls.
    pub http: reqwest::Client,
    pub cfg: Config,
    pub(crate) presence: Presence,
    pub(crate) limiter: RateLimiter,
    /// The one-time code that creating the first owner needs (printed in the server log, or `HQ_SETUP_CODE`).
    pub(crate) setup_code: String,
    /// Flips to true when the server begins to stop (open event streams close so the server can exit).
    pub(crate) stopping: tokio::sync::watch::Sender<bool>,
}

#[derive(Clone, Debug)]
pub struct Config {
    /// Database, files, secret.key.
    pub data_dir: PathBuf,
    /// e.g. `https://hq.example.org` (no trailing slash); needed for webhooks and links.
    pub public_url: Option<String>,
    pub dev: bool,
    pub version: String,
    /// The port the server listens on (used for addresses when there is no public address).
    pub port: u16,
}

impl Config {
    /// A config with the usual defaults for a data folder.
    pub fn new(data_dir: impl Into<PathBuf>) -> Config {
        Config {
            data_dir: data_dir.into(),
            public_url: None,
            dev: false,
            version: env!("CARGO_PKG_VERSION").to_string(),
            port: 4300,
        }
    }

    /// `public_url + path`, or `http://localhost:<port> + path` when there is no public address.
    pub fn url(&self, path: &str) -> String {
        let base = match &self.public_url {
            Some(u) if !u.is_empty() => u.trim_end_matches('/').to_string(),
            _ => format!("http://localhost:{}", self.port),
        };
        if path.is_empty() || path.starts_with('/') {
            format!("{base}{path}")
        } else {
            format!("{base}/{path}")
        }
    }

    /// True when people reach the app over https (cookies get the Secure flag, HSTS is sent).
    pub fn https(&self) -> bool {
        self.public_url
            .as_deref()
            .map(|u| u.starts_with("https://"))
            .unwrap_or(false)
    }

    pub fn files_dir(&self) -> PathBuf {
        self.data_dir.join("files")
    }

    pub fn db_path(&self) -> PathBuf {
        self.data_dir.join("campaign-hq.db")
    }
}

/// Normalises a public address typed by a person or set in the environment.
pub fn clean_public_url(u: &str) -> Option<String> {
    let t = u.trim().trim_end_matches('/');
    if t.is_empty() {
        None
    } else {
        Some(t.to_string())
    }
}
