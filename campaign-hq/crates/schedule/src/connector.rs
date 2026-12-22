//! Google Calendar's card on Settings, Connections (see `hq_core::connectors`). Connecting stays on
//! `/settings/connections/google`; this tells the hub where things stand and asks Google for one calendar (read only).

use hq_core::async_trait::async_trait;
use hq_core::connectors::{mask, ConnStatus, Connector, ConnectorInfo, KeyMask, Level};
use hq_core::prelude::*;

use crate::google;

pub struct GoogleCalendar;

#[async_trait]
impl Connector for GoogleCalendar {
    fn info(&self) -> ConnectorInfo {
        ConnectorInfo {
            id: "google",
            group: "calendar",
            name: "Google Calendar",
            about: "The candidate's Google Calendar, kept in step with the Schedule both ways (nobody is ever invited).",
            icon: "calendar-days",
            tone: "rose",
            page: Some("/settings/connections/google"),
            per_person: false,
            steps: &[
                "In Google Cloud, make a project for the campaign and turn on the Google Calendar API.",
                "Under APIs and services, Credentials, make an OAuth client of type Web application.",
                "Add the redirect address the Google Calendar card shows, then copy the client ID and secret.",
                "Paste both on the Google Calendar card and press Connect, signed in as the candidate.",
            ],
            link: Some("https://console.cloud.google.com/apis/credentials"),
            link_label: Some("Google Cloud credentials"),
            order: 0,
        }
    }

    fn can_check(&self) -> bool {
        true
    }

    async fn status(&self, state: &AppState, _user: Option<&User>) -> Result<ConnStatus> {
        let c = google::conn(state).await?;
        let last: Option<String> = state
            .db
            .call(|c| db::one(c, "SELECT MAX(last_sync_at) FROM sch_calendars WHERE provider = 'google'", []))
            .await
            .unwrap_or(None);
        let secret = state.secrets.get("schedule.google.client_secret").await?;
        let masks = secret.map(|s| vec![KeyMask { label: "Client secret".into(), mask: mask(&s) }]).unwrap_or_default();
        Ok(match c.status.as_str() {
            "connected" => ConnStatus {
                last_sync_at: last,
                masks,
                ..ConnStatus::new(
                    Level::Connected,
                    match &c.account { Some(a) => format!("Connected as {a}"), None => "Connected".into() },
                )
            },
            "needs_reconnect" => ConnStatus {
                last_sync_at: last,
                masks,
                last_error: c.error.clone().or(Some("Google asked for the sign-in again.".into())),
                ..ConnStatus::new(Level::Attention, "Needs signing in again")
            },
            _ => ConnStatus { masks, ..ConnStatus::off() },
        })
    }

    async fn check(&self, state: &AppState) -> Result<Option<ConnStatus>> {
        if google::conn(state).await?.status != "connected" {
            return Ok(None);
        }
        let r = google::api(state, reqwest::Method::GET, "/users/me/calendarList?maxResults=1", None, None).await;
        let mut s = self.status(state, None).await?;
        match r {
            Ok((st, _)) if st.is_success() => {}
            Ok((st, _)) => {
                s.level = Level::Attention;
                s.summary = "Google Calendar did not answer the test".into();
                s.last_error = Some(format!("Google answered with an error ({}). Try Sync now on the card.", st.as_u16()));
            }
            Err(e) => {
                s.level = Level::Attention;
                s.summary = "Google Calendar did not answer the test".into();
                s.last_error = Some(e.reason());
            }
        }
        Ok(Some(s))
    }
}
