//! Cards the hub adds itself: the voter file (Field keeps its own screens; this only reads how many voters are
//! loaded) and the tools with no connection yet.

use hq_core::async_trait::async_trait;
use hq_core::connectors::{ConnStatus, Connector, ConnectorInfo, Level};
use hq_core::prelude::*;

/// The state voter file loaded on Field. Reads `fld_voters` / `fld_imports` when the Field module is there.
pub struct VoterFile;

#[async_trait]
impl Connector for VoterFile {
    fn info(&self) -> ConnectorInfo {
        ConnectorInfo {
            id: "voterfile",
            group: "voters",
            name: "Colorado voter file",
            about: "The state's voter list and vote history, for target lists and door knocking on Field.",
            icon: "door-open",
            tone: "sand",
            page: Some("/field/voters"),
            per_person: false,
            steps: &[
                "Order the statewide voter file (EX-002 with vote history, or EX-003) from the Colorado Secretary of State.",
                "It arrives as a download link or files on a disc. Save the files on this computer.",
                "Open Field, Voter file, and press Upload the voter file. Then the vote history file.",
                "Order a fresh copy now and then; uploading again updates the voters already there.",
            ],
            link: Some("https://www.coloradosos.gov/voter/pages/pub/olvr/findVoterReg.xhtml"),
            link_label: Some("Colorado Secretary of State"),
            order: 1,
        }
    }

    async fn status(&self, state: &AppState, _user: Option<&User>) -> Result<ConnStatus> {
        let r: Option<(i64, Option<String>, i64)> = state
            .db
            .call(|c| {
                let has: i64 = db::one(c, "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'fld_voters'", [])?;
                if has == 0 {
                    return Ok(None);
                }
                let n: i64 = db::one(c, "SELECT COUNT(*) FROM fld_voters", [])?;
                let last: Option<String> = db::one(c, "SELECT MAX(done_at) FROM fld_imports WHERE status = 'done'", []).unwrap_or(None);
                let failed: i64 = db::one(
                    c,
                    "SELECT COUNT(*) FROM fld_imports WHERE status = 'failed' AND created_at > COALESCE((SELECT MAX(done_at) FROM fld_imports WHERE status = 'done'), '')",
                    [],
                )
                .unwrap_or(0);
                Ok(Some((n, last, failed)))
            })
            .await?;
        Ok(match r {
            None => ConnStatus::off(),
            Some((_, _, failed)) if failed > 0 => ConnStatus {
                last_error: Some("The last voter file upload did not finish. Open Field, Voter file to see why.".into()),
                ..ConnStatus::new(Level::Attention, "The last upload did not work")
            },
            Some((0, _, _)) => ConnStatus::new(Level::Off, "No voter file loaded yet"),
            Some((n, last, _)) => ConnStatus { last_sync_at: last, ..ConnStatus::new(Level::Connected, format!("{} voters loaded", fmt_n(n))) },
        })
    }
}

fn fmt_n(n: i64) -> String {
    let s = n.to_string();
    let mut out = String::new();
    for (i, c) in s.chars().enumerate() {
        if i > 0 && (s.len() - i) % 3 == 0 {
            out.push(',');
        }
        out.push(c);
    }
    out
}

/// A tool with no connection yet. Shown as "Coming soon"; the only button is Import files.
#[derive(Serialize)]
pub struct Soon {
    pub id: &'static str,
    pub group: &'static str,
    pub name: &'static str,
    pub icon: &'static str,
    /// What a connection would do.
    pub about: &'static str,
    /// What can be done today.
    pub today: &'static str,
}

pub const SOON: &[Soon] = &[
    Soon { id: "pingdex", group: "money", name: "Pingdex", icon: "phone",
        about: "Would bring call-time results and pledges in by themselves.",
        today: "Pingdex has no public API. Export its results (or let it sync to VAN) and import the file." },
    Soon { id: "switchboard", group: "messaging", name: "Switchboard", icon: "message-circle",
        about: "Would bring texting replies and opt-outs into the Inbox.",
        today: "Export a Switchboard report and import it: texts show on each person's timeline." },
    Soon { id: "scaletowin", group: "messaging", name: "Scale to Win", icon: "message-circle",
        about: "Would bring texts and calls in by themselves.",
        today: "Scale to Win has no public API. Export its results and import the file." },
    Soon { id: "callhub", group: "messaging", name: "CallHub", icon: "phone",
        about: "Would bring calls, texts and notes in through CallHub's API.",
        today: "Export a CallHub report and import it." },
    Soon { id: "zoom", group: "calendar", name: "Zoom", icon: "video",
        about: "Would add meeting links to Schedule events and list town hall sign-ups.",
        today: "Paste the Zoom link into the event's notes. Registrant lists can be exported and imported." },
    Soon { id: "daisychain", group: "data", name: "Daisychain", icon: "workflow",
        about: "Would send sign-ups and pledges to Daisychain so its automations start.",
        today: "Export a Daisychain list and import it." },
];

#[cfg(test)]
mod tests {
    #[test]
    fn numbers_read_well() {
        assert_eq!(super::fmt_n(2034), "2,034");
        assert_eq!(super::fmt_n(1234567), "1,234,567");
        assert_eq!(super::fmt_n(12), "12");
    }
}
