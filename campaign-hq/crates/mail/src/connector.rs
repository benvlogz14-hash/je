//! Email's card on Settings, Connections (see `hq_core::connectors`). Email is per person: the card shows the
//! signed-in person's own mailboxes (never anyone else's address) and how many teammates have connected theirs, and
//! sends them to the Emails page to connect or change them.

use hq_core::async_trait::async_trait;
use hq_core::connectors::{ConnStatus, Connector, ConnectorInfo, Level};
use hq_core::prelude::*;

use crate::{store, sync};

pub struct Email;

#[async_trait]
impl Connector for Email {
    fn info(&self) -> ConnectorInfo {
        ConnectorInfo {
            id: "email",
            group: "calendar",
            name: "Your email",
            about: "Your own email addresses in one list, private to you. Each person connects their own on the Emails page.",
            icon: "mail",
            tone: "peach",
            page: Some("/inbox/email"),
            per_person: true,
            steps: &[
                "Make an app password in your email account's security settings (Gmail, Outlook, iCloud, Yahoo and others).",
                "Open Emails, choose your provider, and paste your address and the app password.",
                "Connect more of your addresses the same way: they all show in one list, and you answer from the one that got the email.",
                "Only you can read your email here, and nothing is sent unless you press Send.",
            ],
            link: Some("https://myaccount.google.com/apppasswords"),
            link_label: Some("Google app passwords"),
            order: 1,
        }
    }

    async fn status(&self, state: &AppState, user: Option<&User>) -> Result<ConnStatus> {
        let uid = user.map(|u| u.id.clone());
        type Mine = (String, Option<String>, Option<String>, bool);
        let (mine, team): (Vec<Mine>, i64) = state
            .db
            .call(move |c| {
                let mine = match uid {
                    Some(u) => sync::account_rows(c, &u)?.into_iter().map(|a| (a.status, a.last_error, a.last_sync_at, a.sample)).collect(),
                    None => Vec::new(),
                };
                let team: i64 = c.query_row(&format!("SELECT COUNT(DISTINCT {}) FROM mail_accounts", store::owner_sql("user_id")), [], |r| r.get(0))?;
                Ok((mine, team))
            })
            .await?;
        let count = mine.len();
        // One that stopped answering is what the card is about; otherwise the first.
        let bad = mine.iter().position(|m| m.0 == "error").unwrap_or(0);
        let mine = mine.into_iter().nth(bad);
        let others = format!(
            "{team} {} on the team connected",
            if team == 1 { "person has" } else { "people have" }
        );
        Ok(match mine {
            None => ConnStatus::new(Level::Off, format!("You have not connected yours ({others})")),
            Some((status, err, last, sample)) if status == "error" => ConnStatus {
                last_error: err.or(Some("Your mailbox stopped answering.".into())),
                last_sync_at: last,
                ..ConnStatus::new(Level::Attention, if sample { "Sample mailbox needs a look" } else { "Your mailbox needs a look" })
            },
            Some((_, _, last, sample)) => ConnStatus {
                last_sync_at: last,
                ..ConnStatus::new(Level::Connected, if sample { "Sample mailbox connected".to_string() } else { if count > 1 { format!("{count} of your addresses are connected ({others})") } else { format!("Yours is connected ({others})") } })
            },
        })
    }
}
