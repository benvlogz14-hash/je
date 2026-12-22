//! ActBlue's card on Settings, Connections (see `hq_core::connectors`). The card itself is
//! `/settings/connections/actblue`; this only tells the hub where things stand and runs a read-only test.

use hq_core::async_trait::async_trait;
use hq_core::connectors::{mask, ConnStatus, Connector, ConnectorInfo, KeyMask, Level};
use hq_core::prelude::*;

use crate::{api, jobs};

pub struct ActBlue;

#[async_trait]
impl Connector for ActBlue {
    fn info(&self) -> ConnectorInfo {
        ConnectorInfo {
            id: "actblue",
            group: "money",
            name: "ActBlue",
            about: "Every gift, donor and monthly pledge, copied in from the campaign's ActBlue account.",
            icon: "hand-coins",
            tone: "mint",
            page: Some("/settings/connections/actblue"),
            per_person: false,
            steps: &[
                "Sign in to ActBlue as an admin of the campaign's entity.",
                "Open Admin, then API Credentials, and press Create API credentials.",
                "Copy the client id and the client secret (the secret is shown only once).",
                "Open the ActBlue card here, paste both and press Connect.",
                "For gifts within seconds, add the webhook address the card shows in ActBlue (the Integrations tab).",
            ],
            link: Some("https://secure.actblue.com/"),
            link_label: Some("Open ActBlue"),
            order: 0,
        }
    }

    fn can_check(&self) -> bool {
        true
    }

    async fn status(&self, state: &AppState, _user: Option<&User>) -> Result<ConnStatus> {
        let creds = jobs::creds(state).await?;
        let hook = state.secrets.has("actblue.webhook_password_hash").await?;
        let st = jobs::sync_state(state).await?;
        let last_hook: Option<String> = state
            .db
            .call(|c| db::one(c, "SELECT MAX(received_at) FROM ab_webhook_events", []))
            .await?;
        let Some(c) = creds else {
            if hook {
                return Ok(ConnStatus {
                    last_sync_at: last_hook,
                    ..ConnStatus::new(Level::Attention, "Webhook only: add the API credentials to catch missed gifts")
                });
            }
            return Ok(ConnStatus::off());
        };
        let last = [st.last_ok_at.clone(), last_hook].into_iter().flatten().max();
        let mut out = ConnStatus {
            masks: vec![KeyMask { label: "Client secret".into(), mask: mask(&c.client_secret) }],
            last_sync_at: last,
            ..ConnStatus::new(Level::Connected, if hook { "Connected both ways" } else { "Connected (sync every 15 minutes)" })
        };
        if st.creds_bad || st.last_error.is_some() {
            out.level = Level::Attention;
            out.summary = "The last ActBlue sync did not work".into();
            out.last_error = st.last_error.clone();
        }
        Ok(out)
    }

    async fn check(&self, state: &AppState) -> Result<Option<ConnStatus>> {
        let Some(c) = jobs::creds(state).await? else { return Ok(None) };
        let mut s = self.status(state, None).await?;
        match api::test(state, &c).await {
            Ok(()) => {
                if jobs::sync_state(state).await?.creds_bad {
                    s.level = Level::Connected;
                    s.summary = "The key works again; the next sync brings in anything missed".into();
                }
            }
            Err(e) => {
                s.level = Level::Attention;
                s.summary = "ActBlue did not accept the test".into();
                s.last_error = Some(e.message());
            }
        }
        Ok(Some(s))
    }
}
