//! The sample campaign's connection statuses (setting `connections.sample`), so the hub and the Home banner have
//! something to show: ActBlue connected, Google Calendar needing its sign-in again, everything else not connected.
//! Labelled "Sample" on the cards. No keys are stored and nothing is called. A real connection always wins over
//! its sample status.

use std::collections::BTreeMap;

use hq_core::connectors::{ConnStatus, Level};
use hq_core::prelude::*;

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct SampleStatus {
    pub level: String,
    pub summary: String,
    pub last_sync_at: Option<String>,
    pub last_error: Option<String>,
}

impl SampleStatus {
    pub fn to_status(&self) -> ConnStatus {
        let level = match self.level.as_str() {
            "connected" => Level::Connected,
            "attention" => Level::Attention,
            _ => Level::Off,
        };
        ConnStatus { last_sync_at: self.last_sync_at.clone(), last_error: self.last_error.clone(), ..ConnStatus::new(level, self.summary.clone()) }
    }
}

pub async fn statuses(state: &AppState) -> Result<BTreeMap<String, SampleStatus>> {
    Ok(state.settings.get("connections.sample").await?.unwrap_or_default())
}

pub async fn seed(state: &AppState) -> Result<()> {
    let mut m = BTreeMap::new();
    m.insert(
        "actblue".to_string(),
        SampleStatus {
            level: "connected".into(),
            summary: "Connected both ways".into(),
            last_sync_at: Some(time::fmt(time::now_utc() - chrono::Duration::minutes(7))),
            last_error: None,
        },
    );
    m.insert(
        "google".to_string(),
        SampleStatus {
            level: "attention".into(),
            summary: "Needs signing in again".into(),
            last_sync_at: Some(time::fmt(time::now_utc() - chrono::Duration::days(2))),
            last_error: Some("Google asked for the candidate's sign-in again. Open Google Calendar and press Reconnect.".into()),
        },
    );
    state.settings.set("connections.sample", &m, None).await
}
