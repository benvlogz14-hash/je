//! Outside services as one list, for Settings, Connections. Each module that talks to an outside service registers a
//! [`Connector`] in its `start` hook (`state.services.add_connector(Arc::new(MyConnector))`); the connections hub
//! (`hq-connections`) asks every registered connector where it stands and draws one card each.
//!
//! A connector never returns a secret: `status` gives masks only ("ends in 4f2a"), and `check` is read-only (it may
//! ask the service who the key belongs to, but never sends, posts or changes anything).

use async_trait::async_trait;
use serde::Serialize;

use crate::auth::User;
use crate::error::Result;
use crate::state::AppState;

/// Where a connection stands, as the status light on its card.
#[derive(Clone, Copy, Debug, Default, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Level {
    /// Working.
    Connected,
    /// Set up, but something is wrong (an expired sign-in, a key that stopped working).
    Attention,
    /// Not set up.
    #[default]
    Off,
    /// Not built yet; the card only explains what it would do.
    Soon,
}

impl Level {
    pub fn as_str(self) -> &'static str {
        match self {
            Level::Connected => "connected",
            Level::Attention => "attention",
            Level::Off => "off",
            Level::Soon => "soon",
        }
    }
}

/// A saved key shown as a mask, e.g. `{ label: "API key", mask: "ends in 4f2a" }`.
#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct KeyMask {
    pub label: String,
    pub mask: String,
}

/// "ends in 4f2a" for a secret (the last four characters; "saved" when it is too short to show any).
pub fn mask(secret: &str) -> String {
    let chars: Vec<char> = secret.trim().chars().collect();
    if chars.len() < 12 {
        return "saved".into();
    }
    let tail: String = chars[chars.len() - 4..].iter().collect();
    format!("saved, ends in {tail}")
}

/// What a connector says about itself right now. Plain words throughout; never a secret.
#[derive(Clone, Debug, Default, Serialize)]
pub struct ConnStatus {
    pub level: Level,
    /// One line, e.g. "Connected as Jane Doe for Senate" or "Not connected".
    pub summary: String,
    /// When data last came in (UTC), if the connection reads anything.
    pub last_sync_at: Option<String>,
    /// The last problem, in plain words.
    pub last_error: Option<String>,
    pub masks: Vec<KeyMask>,
}

impl ConnStatus {
    pub fn new(level: Level, summary: impl Into<String>) -> ConnStatus {
        ConnStatus { level, summary: summary.into(), ..Default::default() }
    }
    pub fn off() -> ConnStatus {
        ConnStatus::new(Level::Off, "Not connected")
    }
}

/// The fixed facts of a card.
#[derive(Clone, Debug, Serialize)]
pub struct ConnectorInfo {
    pub id: &'static str,
    /// money | messaging | calendar | voters | data | ai | team | compliance
    pub group: &'static str,
    pub name: &'static str,
    /// What it unlocks, in one line.
    pub about: &'static str,
    pub icon: &'static str,
    pub tone: &'static str,
    /// The existing screen that connects and changes it (e.g. `/settings/connections/actblue`).
    pub page: Option<&'static str>,
    /// Each person connects their own (email); never a campaign-wide key.
    pub per_person: bool,
    /// "How to get this key", step by step.
    pub steps: &'static [&'static str],
    /// The official page those steps start from.
    pub link: Option<&'static str>,
    pub link_label: Option<&'static str>,
    /// Sort order inside its group.
    pub order: i32,
}

#[async_trait]
pub trait Connector: Send + Sync {
    fn info(&self) -> ConnectorInfo;

    /// Where it stands, from what Campaign HQ already knows (no outside call). `user` is the person asking (for
    /// per-person connections), or None for the daily check.
    async fn status(&self, state: &AppState, user: Option<&User>) -> Result<ConnStatus>;

    /// True when [`Connector::check`] asks the outside service anything (the card then offers Test).
    fn can_check(&self) -> bool {
        false
    }

    /// A read-only check against the outside service (the Test button and the daily check). Never sends, posts or
    /// changes anything. `Ok(None)` when there is nothing to check beyond `status`.
    async fn check(&self, _state: &AppState) -> Result<Option<ConnStatus>> {
        Ok(None)
    }
}

/// The groups in the order the hub shows them.
pub const GROUPS: &[(&str, &str)] = &[
    ("money", "Money"),
    ("messaging", "Messaging"),
    ("calendar", "Calendar and email"),
    ("voters", "Voters and field"),
    ("data", "Data in"),
    ("ai", "AI"),
    ("team", "Team"),
    ("compliance", "Compliance"),
];

pub fn group_rank(g: &str) -> usize {
    GROUPS.iter().position(|(id, _)| *id == g).unwrap_or(GROUPS.len())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn masks_show_only_the_end() {
        assert_eq!(mask("sk-ant-0123456789abcd4f2a"), "saved, ends in 4f2a");
        assert_eq!(mask("short"), "saved");
        assert!(!mask("abcdefghijklmnop").contains("abcd"));
    }
}
