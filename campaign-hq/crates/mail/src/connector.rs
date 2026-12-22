//! Email's card on Settings, Connections (see `hq_core::connectors`). Email is per person: the card shows the
//! signed-in person's own mailbox (never anyone else's address) and how many teammates have connected theirs, and
//! sends them to Inbox, Email to connect or change it.

use hq_core::async_trait::async_trait;
use hq_core::connectors::{ConnStatus, Connector, ConnectorInfo, Level};
use hq_core::prelude::*;

pub struct Email;

#[async_trait]
impl Connector for Email {
    fn info(&self) -> ConnectorInfo {
        ConnectorInfo {
            id: "email",
            group: "calendar",
            name: "Your email",
            about: "Your own email, read only and private to you. Each person connects their own on Inbox, Email.",
            icon: "mail",
            tone: "peach",
            page: Some("/inbox/email"),
            per_person: true,
            steps: &[
                "Gmail: open Inbox, Email and press Connect Gmail, then sign in (read only).",
                "Outlook, iCloud, Yahoo or other: make an app password in your email account's security settings.",
                "Open Inbox, Email, choose your provider, and paste your address and the app password.",
                "Only you can read your email here. Nothing is ever sent or deleted.",
            ],
            link: Some("https://myaccount.google.com/apppasswords"),
            link_label: Some("Google app passwords"),
            order: 1,
        }
    }

    async fn status(&self, state: &AppState, user: Option<&User>) -> Result<ConnStatus> {
        let uid = user.map(|u| u.id.clone());
        let (mine, team): (Option<(String, Option<String>, Option<String>, i64)>, i64) = state
            .db
            .call(move |c| {
                let mine = match uid {
                    Some(u) => c
                        .query_row(
                            "SELECT status, last_error, last_sync_at, sample FROM mail_accounts WHERE user_id = ?1",
                            [u],
                            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
                        )
                        .optional()?,
                    None => None,
                };
                let team: i64 = c.query_row("SELECT COUNT(*) FROM mail_accounts", [], |r| r.get(0))?;
                Ok((mine, team))
            })
            .await?;
        let others = format!(
            "{team} {} on the team connected",
            if team == 1 { "person has" } else { "people have" }
        );
        Ok(match mine {
            None => ConnStatus::new(Level::Off, format!("You have not connected yours ({others})")),
            Some((status, err, last, sample)) if status == "error" => ConnStatus {
                last_error: err.or(Some("Your mailbox stopped answering.".into())),
                last_sync_at: last,
                ..ConnStatus::new(Level::Attention, if sample == 1 { "Sample mailbox needs a look" } else { "Your mailbox needs a look" })
            },
            Some((_, _, last, sample)) => ConnStatus {
                last_sync_at: last,
                ..ConnStatus::new(Level::Connected, if sample == 1 { "Sample mailbox connected".to_string() } else { format!("Yours is connected ({others})") })
            },
        })
    }
}
