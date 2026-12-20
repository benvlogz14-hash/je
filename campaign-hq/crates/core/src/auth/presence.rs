//! Who is online: a person is online while at least one of their browsers holds the event stream open.
//! Coming and going publishes `presence.changed` and stamps `users.last_seen_at`.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use serde_json::json;

use crate::state::AppState;
use crate::time;

#[derive(Default)]
pub struct Presence {
    counts: Arc<Mutex<HashMap<String, usize>>>,
}

/// Held by an open event stream; dropping it counts the connection as closed.
pub struct PresenceGuard {
    state: AppState,
    user_id: String,
}

impl Presence {
    pub fn connect(&self, state: &AppState, user_id: &str) -> PresenceGuard {
        let first = {
            let mut m = self.counts.lock().unwrap();
            let n = m.entry(user_id.to_string()).or_insert(0);
            *n += 1;
            *n == 1
        };
        if first {
            changed(state, user_id, true);
        }
        PresenceGuard {
            state: state.clone(),
            user_id: user_id.to_string(),
        }
    }

    fn disconnect(&self, state: &AppState, user_id: &str) {
        let last = {
            let mut m = self.counts.lock().unwrap();
            match m.get_mut(user_id) {
                Some(n) if *n > 1 => {
                    *n -= 1;
                    false
                }
                Some(_) => {
                    m.remove(user_id);
                    true
                }
                None => false,
            }
        };
        if last {
            changed(state, user_id, false);
        }
    }

    /// Ids of the people online now.
    pub fn online(&self) -> Vec<String> {
        let mut v: Vec<String> = self.counts.lock().unwrap().keys().cloned().collect();
        v.sort();
        v
    }

    pub fn is_online(&self, user_id: &str) -> bool {
        self.counts.lock().unwrap().contains_key(user_id)
    }
}

impl Drop for PresenceGuard {
    fn drop(&mut self) {
        let state = self.state.clone();
        state.presence.disconnect(&state, &self.user_id);
    }
}

fn changed(state: &AppState, user_id: &str, online: bool) {
    let now = time::now();
    let db = state.db.clone();
    let uid = user_id.to_string();
    let at = now.clone();
    // Stamp last_seen_at without blocking the caller (which may be a Drop).
    if let Ok(handle) = tokio::runtime::Handle::try_current() {
        handle.spawn(async move {
            let _ = db
                .call(move |c| {
                    c.execute(
                        "UPDATE users SET last_seen_at = ?2 WHERE id = ?1",
                        rusqlite::params![uid, at],
                    )?;
                    Ok(())
                })
                .await;
        });
    }
    state.bus.publish(
        "presence.changed",
        json!({ "user_id": user_id, "online": online, "at": now }),
    );
}

/// Ids of the people online now.
pub fn online(state: &AppState) -> Vec<String> {
    state.presence.online()
}

pub fn is_online(state: &AppState, user_id: &str) -> bool {
    state.presence.is_online(user_id)
}
