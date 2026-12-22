//! The imports module's cards on Settings, Connections (see `hq_core::connectors`): Import files, the watched folder,
//! Sign-in and sync, and VAN's official API. Their screens stay where they were; this tells the hub where they stand.

use hq_core::async_trait::async_trait;
use hq_core::connectors::{mask, ConnStatus, Connector, ConnectorInfo, KeyMask, Level};
use hq_core::prelude::*;

use crate::{folder, van};

pub fn register(state: &AppState) {
    state.services.add_connector(std::sync::Arc::new(Files));
    state.services.add_connector(std::sync::Arc::new(Folder));
    state.services.add_connector(std::sync::Arc::new(SignIn));
    state.services.add_connector(std::sync::Arc::new(Van));
}

pub struct Files;
pub struct Folder;
pub struct SignIn;
pub struct Van;

#[async_trait]
impl Connector for Files {
    fn info(&self) -> ConnectorInfo {
        ConnectorInfo {
            id: "imports",
            group: "data",
            name: "Import files",
            about: "Exports from NGP, VAN, Switchboard, Scale to Win and others: door knocks, calls, texts and gifts.",
            icon: "file-up",
            tone: "sky",
            page: Some("/settings/connections/imports"),
            per_person: false,
            steps: &[
                "In the other tool, export the list or report as a CSV or Excel file.",
                "Open Import files here and drop the file in.",
                "Check the columns Campaign HQ guessed, fix any that are wrong, and press Import.",
                "Next time a file with the same columns comes in, it is read the same way.",
            ],
            link: None,
            link_label: None,
            order: 0,
        }
    }

    async fn status(&self, state: &AppState, _user: Option<&User>) -> Result<ConnStatus> {
        let (n, last): (i64, Option<String>) = state
            .db
            .call(|c| {
                Ok((
                    db::one(c, "SELECT COUNT(*) FROM imp_batches WHERE status = 'done' AND sample = 0", [])?,
                    db::one(c, "SELECT MAX(imported_at) FROM imp_batches WHERE status = 'done'", [])?,
                ))
            })
            .await?;
        Ok(if last.is_some() {
            ConnStatus {
                last_sync_at: last,
                ..ConnStatus::new(Level::Connected, if n == 0 { "Sample files imported".to_string() } else { format!("{n} {} imported", if n == 1 { "file" } else { "files" }) })
            }
        } else {
            ConnStatus::new(Level::Off, "Nothing imported yet: drop a file in any time")
        })
    }
}

#[async_trait]
impl Connector for Folder {
    fn info(&self) -> ConnectorInfo {
        ConnectorInfo {
            id: "folder",
            group: "data",
            name: "Watched folder",
            about: "Exports saved to a folder on this computer (Downloads by default) are picked up by themselves.",
            icon: "folder-open",
            tone: "sky",
            page: Some("/settings/connections/imports"),
            per_person: false,
            steps: &[
                "Use the desktop version of Campaign HQ on the computer where exports are downloaded.",
                "Open Import files and switch on Pick up exports from a folder.",
                "Keep the Downloads folder or pick another one.",
                "Import one file of each kind by hand first, so its columns are known.",
            ],
            link: None,
            link_label: None,
            order: 1,
        }
    }

    async fn status(&self, state: &AppState, _user: Option<&User>) -> Result<ConnStatus> {
        let s = folder::settings(state).await?;
        if !s.on {
            return Ok(ConnStatus::off());
        }
        let (last, failed): (Option<String>, i64) = state
            .db
            .call(|c| {
                Ok((
                    db::one(c, "SELECT MAX(done_at) FROM imp_folder_files WHERE status = 'imported'", [])?,
                    db::one(c, "SELECT COUNT(*) FROM imp_folder_files WHERE status = 'failed'", [])?,
                ))
            })
            .await?;
        let mut st = ConnStatus { last_sync_at: last, ..ConnStatus::new(Level::Connected, "Picking up exports") };
        if failed > 0 {
            st.level = Level::Attention;
            st.summary = format!("{failed} {} could not be imported", if failed == 1 { "file" } else { "files" });
            st.last_error = Some("Open Import files to see which and why.".into());
        }
        Ok(st)
    }
}

#[async_trait]
impl Connector for SignIn {
    fn info(&self) -> ConnectorInfo {
        ConnectorInfo {
            id: "signin",
            group: "data",
            name: "Sign-in and sync",
            about: "For a tool with no export: sign in once and Campaign HQ reads its table every day. Not for VAN or NGP.",
            icon: "log-in",
            tone: "slate",
            page: Some("/settings/connections/signin"),
            per_person: false,
            steps: &[
                "Open Sign-in and sync and press Add a source.",
                "Paste the address of the page with the table, and sign in in the window that opens.",
                "Pick the table and the time of day to read it.",
            ],
            link: None,
            link_label: None,
            order: 2,
        }
    }

    async fn status(&self, state: &AppState, _user: Option<&User>) -> Result<ConnStatus> {
        let rows: Vec<(String, Option<String>, Option<String>)> = state
            .db
            .call(|c| {
                let mut st = c.prepare("SELECT status, last_sync_at, last_error FROM imp_sources")?;
                let v = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
                Ok(v)
            })
            .await?;
        if rows.is_empty() {
            return Ok(ConnStatus::off());
        }
        let last = rows.iter().filter_map(|r| r.1.clone()).max();
        let bad: Vec<_> = rows.iter().filter(|r| r.0 != "ready").collect();
        Ok(if bad.is_empty() {
            ConnStatus { last_sync_at: last, ..ConnStatus::new(Level::Connected, format!("{} ready", rows.len())) }
        } else {
            ConnStatus {
                last_sync_at: last,
                last_error: bad.iter().find_map(|r| r.2.clone()).or(Some("A source needs signing in again.".into())),
                ..ConnStatus::new(Level::Attention, format!("{} {} a look", bad.len(), if bad.len() == 1 { "needs" } else { "need" }))
            }
        })
    }
}

#[async_trait]
impl Connector for Van {
    fn info(&self) -> ConnectorInfo {
        ConnectorInfo {
            id: "van",
            group: "voters",
            name: "VAN / EveryAction",
            about: "VAN's own connection, with a key from your VAN administrator. Read only: saved lists and people.",
            icon: "key-round",
            tone: "butter",
            page: Some("/settings/connections/van"),
            per_person: false,
            steps: &[
                "Ask your state party's or campaign's VAN administrator for an API key for Campaign HQ.",
                "They request it from NGP VAN; the key and the application name arrive by email.",
                "Open the VAN card here, paste the application name and key, pick My Campaign or My Voters.",
                "Press Test. New keys can often only send data in at first; reading needs VAN's approval.",
            ],
            link: Some("https://docs.ngpvan.com/"),
            link_label: Some("NGP VAN developer docs"),
            order: 0,
        }
    }

    fn can_check(&self) -> bool {
        true
    }

    async fn status(&self, state: &AppState, _user: Option<&User>) -> Result<ConnStatus> {
        let s: van::VanSettings = state.settings.get("van").await?.unwrap_or_default();
        let Some(key) = state.secrets.get(van::SECRET).await? else {
            return Ok(ConnStatus::off());
        };
        let masks = vec![KeyMask { label: "API key".into(), mask: mask(&key) }];
        let t = s.last_test.clone().unwrap_or(Value::Null);
        let at = t["at"].as_str().map(str::to_string);
        Ok(match t["ok"].as_bool() {
            Some(true) => ConnStatus { masks, last_sync_at: at, ..ConnStatus::new(Level::Connected, format!("Connected as {}", s.app_name)) },
            Some(false) => ConnStatus {
                masks,
                last_error: t["lines"].as_array().and_then(|l| l.iter().find(|x| x["ok"] == false)).and_then(|x| x["text"].as_str()).map(str::to_string),
                ..ConnStatus::new(Level::Attention, "The last test did not work")
            },
            None => ConnStatus { masks, ..ConnStatus::new(Level::Attention, "Saved, not tested yet") },
        })
    }

    async fn check(&self, state: &AppState) -> Result<Option<ConnStatus>> {
        if !state.secrets.has(van::SECRET).await? {
            return Ok(None);
        }
        let mut s = self.status(state, None).await?;
        match van::call(state, reqwest::Method::GET, "/apiKeyProfiles", None).await {
            Ok(_) => {
                if s.level == Level::Attention && s.summary.starts_with("Saved") {
                    s.level = Level::Connected;
                    s.summary = "VAN accepted the key".into();
                }
            }
            Err(e) => {
                s.level = Level::Attention;
                s.summary = "VAN did not accept the test".into();
                s.last_error = Some(e.reason());
            }
        }
        Ok(Some(s))
    }
}
