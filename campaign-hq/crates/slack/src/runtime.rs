//! What the running program remembers about Slack without writing it down: whether the live connection is up, when
//! Slack asked us to wait, and the signals that wake the connection and the catch-up.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use hq_core::prelude::*;
use tokio::sync::{watch, Notify};

pub struct Runtime {
    /// The Socket Mode connection said hello and is still open.
    pub live: AtomicBool,
    /// How many sockets are open right now. Never more than one.
    pub sockets: AtomicUsize,
    /// How many times a socket was opened.
    pub opened: AtomicUsize,
    /// Bumped on connect, disconnect and change: the connection starts over.
    pub changed: watch::Sender<u64>,
    /// Wakes the catch-up.
    pub kick: Notify,
    /// One catch-up at a time.
    pub syncing: tokio::sync::Mutex<()>,
    slow: Mutex<HashMap<String, Instant>>,
    sent: Mutex<HashMap<String, Vec<Instant>>>,
}

impl Runtime {
    pub fn must_wait(&self, method: &str) -> Option<u64> {
        let m = self.slow.lock().unwrap();
        m.get(method).and_then(|t| t.checked_duration_since(Instant::now())).map(|d| d.as_secs() + 1)
    }

    pub fn wait(&self, method: &str, secs: u64) {
        self.slow.lock().unwrap().insert(method.to_string(), Instant::now() + Duration::from_secs(secs));
    }

    /// At most `max` messages a minute from one person.
    pub fn may_send(&self, who: &str, max: usize) -> bool {
        let mut m = self.sent.lock().unwrap();
        let list = m.entry(who.to_string()).or_default();
        list.retain(|t| t.elapsed() < Duration::from_secs(60));
        let ok = list.len() < max;
        if ok {
            list.push(Instant::now());
        }
        ok
    }

    pub fn is_live(&self) -> bool {
        self.live.load(Ordering::SeqCst)
    }

    /// The saved keys or channels changed.
    pub fn restart(&self) {
        self.changed.send_modify(|n| *n += 1);
        self.kick.notify_one();
    }
}

/// One per data folder (a test run opens many).
pub fn of(state: &AppState) -> Arc<Runtime> {
    static ALL: OnceLock<Mutex<HashMap<PathBuf, Arc<Runtime>>>> = OnceLock::new();
    ALL.get_or_init(Default::default)
        .lock()
        .unwrap()
        .entry(state.cfg.data_dir.clone())
        .or_insert_with(|| {
            Arc::new(Runtime {
                live: AtomicBool::new(false),
                sockets: AtomicUsize::new(0),
                opened: AtomicUsize::new(0),
                changed: watch::channel(0).0,
                kick: Notify::new(),
                syncing: tokio::sync::Mutex::new(()),
                slow: Mutex::default(),
                sent: Mutex::default(),
            })
        })
        .clone()
}
