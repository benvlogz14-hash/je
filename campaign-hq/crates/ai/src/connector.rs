//! Claude's card on Settings, Connections (see `hq_core::connectors`). The key, models and budget stay on
//! `/settings/connections/ai`. There is no daily check: every call to Claude costs money, so the hub shows the result
//! of the last Test pressed on the Claude card and whether the budget is used up.

use hq_core::async_trait::async_trait;
use hq_core::connectors::{mask, ConnStatus, Connector, ConnectorInfo, KeyMask, Level};
use hq_core::prelude::*;

use crate::client;

pub struct Claude;

#[async_trait]
impl Connector for Claude {
    fn info(&self) -> ConnectorInfo {
        ConnectorInfo {
            id: "ai",
            group: "ai",
            name: "Claude",
            about: "Drafts replies from your approved answers and writes summaries, within a monthly budget.",
            icon: "bot",
            tone: "lavender",
            page: Some("/settings/connections/ai"),
            per_person: false,
            steps: &[
                "Sign in to the Anthropic Console (make an account for the campaign if it has none).",
                "Add a payment method under Billing.",
                "Open API keys, press Create key, name it Campaign HQ and copy it (it starts with sk-ant-).",
                "Open the Claude card here, paste it, press Test, then Save.",
            ],
            link: Some("https://console.anthropic.com/settings/keys"),
            link_label: Some("Anthropic Console, API keys"),
            order: 0,
        }
    }

    async fn status(&self, state: &AppState, _user: Option<&User>) -> Result<ConnStatus> {
        let Some(key) = state.secrets.get(client::SECRET_KEY).await? else {
            return Ok(ConnStatus::off());
        };
        let st = client::status(state).await?;
        let last: Option<Value> = state.settings.get("ai.last_test").await?;
        let mut s = ConnStatus {
            masks: vec![KeyMask { label: "API key".into(), mask: mask(&key) }],
            ..ConnStatus::new(Level::Connected, "Connected")
        };
        if let Some(t) = last.as_ref().filter(|t| t["ok"] == false) {
            s.level = Level::Attention;
            s.summary = "The last test did not work".into();
            s.last_error = t["message"].as_str().map(str::to_string);
        } else if st["over_budget"] == true {
            s.level = Level::Attention;
            s.summary = "Paused: this month's budget is used up".into();
        }
        Ok(s)
    }
}
