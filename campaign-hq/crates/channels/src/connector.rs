//! Instagram and Facebook's card on Settings, Connections (see `hq_core::connectors`). Connecting, the Meta app and
//! the review kit stay on `/settings/connections/meta`; this only tells the hub where things stand.

use hq_core::async_trait::async_trait;
use hq_core::connectors::{ConnStatus, Connector, ConnectorInfo, Level};
use hq_core::prelude::*;

use crate::store;

pub struct Meta;

#[async_trait]
impl Connector for Meta {
    fn info(&self) -> ConnectorInfo {
        ConnectorInfo {
            id: "meta",
            group: "messaging",
            name: "Instagram and Facebook",
            about: "Instagram and Facebook messages and comments, answered from the Inbox and the automations.",
            icon: "instagram",
            tone: "peach",
            page: Some("/settings/connections/meta"),
            per_person: false,
            steps: &[
                "Make sure the campaign's Instagram is a professional account linked to its Facebook Page.",
                "Open the Instagram and Facebook card here and press Connect.",
                "Sign in with a Facebook account that is an admin of the Page, and allow the permissions asked for.",
                "Pick the Page and Instagram account to connect. Messages start arriving in the Inbox.",
            ],
            link: Some("https://developers.facebook.com/apps/"),
            link_label: Some("Meta for Developers"),
            order: 0,
        }
    }

    async fn status(&self, state: &AppState, _user: Option<&User>) -> Result<ConnStatus> {
        let (all, last) = state
            .db
            .call(|c| {
                let all = store::channels(c)?;
                let last: Option<String> = db::one(
                    c,
                    "SELECT MAX(m.at) FROM msg_messages m JOIN msg_channels ch ON ch.id = m.channel_id
                     WHERE ch.kind != 'simulator' AND m.direction = 'in'",
                    [],
                )
                .unwrap_or(None);
                Ok((all, last))
            })
            .await?;
        let real: Vec<_> = all.iter().filter(|c| !c.is_simulator() && c.status != "disconnected").collect();
        if let Some(bad) = real.iter().find(|c| c.status == "needs_attention") {
            return Ok(ConnStatus {
                last_error: bad.last_error.clone().or(Some(format!("{} needs reconnecting.", bad.label()))),
                last_sync_at: last,
                ..ConnStatus::new(Level::Attention, format!("{} needs a look", bad.name))
            });
        }
        if real.is_empty() {
            let sim = all.iter().any(|c| c.is_simulator());
            return Ok(ConnStatus::new(Level::Off, if sim { "Not connected (the phone simulator works for practice)" } else { "Not connected" }));
        }
        let ids: Vec<String> = real.iter().map(|c| c.id.clone()).collect();
        let (checked, check_error) = state
            .db
            .call(move |c| {
                let (mut at, mut err) = (None::<String>, None::<String>);
                for id in ids {
                    let mut v = json!({});
                    store::add_check(c, &id, &mut v)?;
                    at = at.max(v["last_checked_at"].as_str().map(str::to_string));
                    err = err.or_else(|| v["check_error"].as_str().map(str::to_string));
                }
                Ok((at, err))
            })
            .await?;
        if let Some(e) = check_error {
            return Ok(ConnStatus { last_error: Some(e), last_sync_at: checked, ..ConnStatus::new(Level::Attention, "Could not fetch the latest messages") });
        }
        let last = last.max(checked);
        let names: Vec<String> = real.iter().map(|c| c.name.clone()).collect();
        Ok(ConnStatus { last_sync_at: last, ..ConnStatus::new(Level::Connected, format!("Connected: {}", names.join(", "))) })
    }
}
