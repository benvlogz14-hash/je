//! The connectors that are only a key and a Test button: OpenFEC, Mobilize, Action Network, Slack, Twilio and SendGrid.
//!
//! NOT TESTED WITH REAL ACCOUNTS. Each request was written from the service's public documentation
//! (`docs/research/integrations.md`) and tested only against the stand-in in `standin.rs`.
//!
//! Keys live in the campaign's secrets as `connections.<id>.<field>`; settings `connections.<id>` keeps only when it
//! was connected, by whom, plain values that are not secret (Mobilize's organization number) and the last test.
//! Nothing here sends, posts or changes anything in the outside service, with one exception a person asks for:
//! Slack's Test posts "Campaign HQ is connected" only after the person confirms it.

use std::collections::BTreeMap;
use std::sync::atomic::{AtomicU64, Ordering};

use hq_core::async_trait::async_trait;
use hq_core::connectors::{mask, ConnStatus, Connector, ConnectorInfo, KeyMask, Level};
use hq_core::prelude::*;

use crate::standin;

/// One box on the connect form.
#[derive(Clone, Debug, Serialize)]
pub struct FieldDef {
    pub id: &'static str,
    pub label: &'static str,
    /// Kept in secrets and never shown again (only "saved, ends in ...").
    pub secret: bool,
    pub placeholder: &'static str,
    pub hint: &'static str,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    OpenFec,
    Mobilize,
    ActionNetwork,
    Slack,
    Twilio,
    SendGrid,
}

pub struct Def {
    pub kind: Kind,
    pub info: ConnectorInfo,
    pub fields: &'static [FieldDef],
    /// The Test button sends something (Slack only): it needs the person's confirmation and is never run by the daily
    /// check.
    pub test_sends: bool,
    /// What it is used for today, in one line (shown under the card's status).
    pub use_today: &'static str,
}

pub type Vals = BTreeMap<String, String>;

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct TestRec {
    pub at: String,
    pub ok: bool,
    pub message: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Meta {
    pub connected_at: Option<String>,
    pub connected_by: Option<String>,
    /// Values that are not secret (shown back as typed).
    pub plain: BTreeMap<String, String>,
    pub last_test: Option<TestRec>,
}

pub static DEFS: &[Def] = &[
    Def {
        kind: Kind::OpenFec,
        info: ConnectorInfo {
            id: "openfec",
            group: "compliance",
            name: "OpenFEC",
            about: "Federal filings, opponents' totals and deadlines from the FEC, with a free api.data.gov key.",
            icon: "landmark",
            tone: "sage",
            page: None,
            per_person: false,
            steps: &[
                "Open api.data.gov's sign-up page (link below). It is free.",
                "Type a name and the campaign's email address, then press Sign up.",
                "The key arrives on screen and by email within a minute. Copy it.",
                "Paste it here and press Connect. Campaign HQ tries a candidate search to check it.",
            ],
            link: Some("https://api.data.gov/signup/"),
            link_label: Some("Get a free key at api.data.gov"),
            order: 0,
        },
        fields: &[FieldDef { id: "api_key", label: "api.data.gov key", secret: true, placeholder: "Paste the key", hint: "40 letters and numbers, from the api.data.gov email." }],
        test_sends: false,
        use_today: "Read only: look up what any federal candidate raised, spent and has left. It is never used to find donors to ask.",
    },
    Def {
        kind: Kind::Mobilize,
        info: ConnectorInfo {
            id: "mobilize",
            group: "voters",
            name: "Mobilize",
            about: "Your Mobilize events, and the people who sign up for them.",
            icon: "calendar-check",
            tone: "rose",
            page: None,
            per_person: false,
            steps: &[
                "Email support@mobilize.us from the campaign's Mobilize admin address and ask for an API key.",
                "Ask them for your organization's ID number too (it is also in your Mobilize dashboard address).",
                "Paste the key and the ID here and press Connect. Campaign HQ lists your events to check it.",
            ],
            link: Some("https://github.com/mobilizeamerica/api"),
            link_label: Some("Mobilize API reference"),
            order: 2,
        },
        fields: &[
            FieldDef { id: "org_id", label: "Organization ID", secret: false, placeholder: "e.g. 1234", hint: "A number. Mobilize support can tell you." },
            FieldDef { id: "api_key", label: "API key", secret: true, placeholder: "Paste the key", hint: "The key Mobilize support sent." },
        ],
        test_sends: false,
        use_today: "Read only: checks for new sign-ups every 30 minutes. Upcoming events show here, and one press copies one to the Schedule.",
    },
    Def {
        kind: Kind::ActionNetwork,
        info: ConnectorInfo {
            id: "actionnetwork",
            group: "voters",
            name: "Action Network",
            about: "The people in your Action Network group, and who unsubscribed there. Needs a paid partner account.",
            icon: "megaphone",
            tone: "lavender",
            page: None,
            per_person: false,
            steps: &[
                "Sign in to Action Network with an admin of the campaign's group (API access is for paying partners).",
                "Open Start Organizing, then Details, then API & Sync.",
                "Pick the group or list, press Generate key and copy it.",
                "Paste it here and press Connect. Campaign HQ checks the key with it.",
            ],
            link: Some("https://actionnetwork.org/docs"),
            link_label: Some("Action Network API docs"),
            order: 3,
        },
        fields: &[FieldDef { id: "api_key", label: "API key", secret: true, placeholder: "Paste the key", hint: "From API & Sync in Action Network." }],
        test_sends: false,
        use_today: "Read only: checks for new and changed people every hour. Anyone unsubscribed there is not emailed from here. Nothing is written to Action Network.",
    },
    Def {
        kind: Kind::Slack,
        info: ConnectorInfo {
            id: "slack",
            group: "team",
            name: "Slack",
            about: "The campaign's own alerts posted in a Slack channel: big gifts, approvals waiting, connection problems.",
            icon: "hash",
            tone: "butter",
            page: None,
            per_person: false,
            steps: &[
                "In Slack, open the channel for alerts and choose Add apps, or go to api.slack.com/apps.",
                "Make a new app From scratch for your workspace, open Incoming Webhooks and switch it on.",
                "Press Add New Webhook to Workspace, pick the channel, and copy the address (it starts with https://hooks.slack.com/).",
                "Paste it here and press Connect. Then pick which alerts to post.",
            ],
            link: Some("https://api.slack.com/apps"),
            link_label: Some("Slack apps"),
            order: 0,
        },
        fields: &[FieldDef { id: "webhook_url", label: "Incoming webhook address", secret: true, placeholder: "https://hooks.slack.com/services/...", hint: "Anyone with this address can post in the channel, so it is kept secret." }],
        test_sends: true,
        use_today: "Posts only the alerts a person switches on below. Never donor names or messages.",
    },
    Def {
        kind: Kind::Twilio,
        info: ConnectorInfo {
            id: "twilio",
            group: "messaging",
            name: "Text messages (Twilio)",
            about: "Texts and picture texts from the campaign's own number: mass, one to one, and replies.",
            icon: "smartphone",
            tone: "peach",
            page: None,
            per_person: false,
            steps: &[
                "Sign in to the Twilio Console with the campaign's account and buy a local phone number.",
                "Register the campaign for texting there (Messaging, Regulatory compliance: A2P 10DLC, with Campaign Verify). Phone companies block mass texts until this is approved.",
                "On the account dashboard, find Account SID and Auth Token (press Show to see the token).",
                "Paste both here with the phone number (or the Messaging Service SID, which starts with MG), then press Connect. Nothing is sent.",
                "In Twilio, open the number (or the Messaging Service) and set \"A message comes in\" to the address shown on the Texts page, so replies arrive here.",
            ],
            link: Some("https://console.twilio.com/"),
            link_label: Some("Twilio Console"),
            order: 2,
        },
        fields: &[
            FieldDef { id: "account_sid", label: "Account SID", secret: true, placeholder: "AC...", hint: "Starts with AC, 34 characters." },
            FieldDef { id: "auth_token", label: "Auth token", secret: true, placeholder: "Paste the token", hint: "32 letters and numbers." },
            FieldDef { id: "sender", label: "Phone number to text from", secret: false, placeholder: "+13035550100", hint: "The number you bought in Twilio, or a Messaging Service SID (MG...)." },
        ],
        test_sends: false,
        use_today: "Sends texts and picture texts only when a person presses Send, and brings replies into Inbox, Texts.",
    },
    Def {
        kind: Kind::SendGrid,
        info: ConnectorInfo {
            id: "sendgrid",
            group: "messaging",
            name: "Mass email (SendGrid)",
            about: "Emails to a whole list from the campaign's own address, with delivered, opened and unsubscribed counts.",
            icon: "mail",
            tone: "sky",
            page: None,
            per_person: false,
            steps: &[
                "Sign in to SendGrid with the campaign's account.",
                "Open Settings, Sender Authentication, and verify the campaign's website domain (or a single sender address).",
                "Open Settings, API Keys, press Create API Key, and allow Mail Send.",
                "Paste the key here with the address and name emails should come from, then press Connect. Nothing is sent.",
            ],
            link: Some("https://app.sendgrid.com/settings/api_keys"),
            link_label: Some("SendGrid API keys"),
            order: 3,
        },
        fields: &[
            FieldDef { id: "api_key", label: "API key", secret: true, placeholder: "SG....", hint: "Starts with SG. and is shown only once." },
            FieldDef { id: "from_email", label: "Emails come from", secret: false, placeholder: "hello@yourcampaign.com", hint: "The address you verified in SendGrid." },
            FieldDef { id: "from_name", label: "Name people see", secret: false, placeholder: "The campaign's name", hint: "Shown as the sender." },
        ],
        test_sends: false,
        use_today: "Sends mass email only when a person presses Send. Everyday email is separate, on the Emails page.",
    },
];

pub fn def(id: &str) -> Option<&'static Def> {
    DEFS.iter().find(|d| d.info.id == id)
}

// ------------------------------------------------------------------------------------------------- storage

fn secret_key(id: &str, field: &str) -> String {
    format!("connections.{id}.{field}")
}

pub async fn meta(state: &AppState, id: &str) -> Result<Meta> {
    Ok(state.settings.get(&format!("connections.{id}")).await?.unwrap_or_default())
}

pub async fn set_meta(state: &AppState, id: &str, m: &Meta, by: Option<&str>) -> Result<()> {
    state.settings.set(&format!("connections.{id}"), m, by).await
}

/// The saved values, when every box was filled. Never leaves the server.
pub async fn vals(state: &AppState, d: &Def) -> Result<Option<Vals>> {
    let m = meta(state, d.info.id).await?;
    let mut v = Vals::new();
    for f in d.fields {
        let got = if f.secret { state.secrets.get(&secret_key(d.info.id, f.id)).await? } else { m.plain.get(f.id).cloned() };
        match got {
            Some(x) if !x.is_empty() => {
                v.insert(f.id.to_string(), x);
            }
            _ => return Ok(None),
        }
    }
    Ok(Some(v))
}

/// Checks what a person typed and fills in the saved values for boxes left empty (Change keeps a key not retyped).
pub async fn merge_input(state: &AppState, d: &Def, input: &BTreeMap<String, String>) -> Result<Vals> {
    let saved = vals(state, d).await?.unwrap_or_default();
    let mut v = Vals::new();
    for f in d.fields {
        let typed = input.get(f.id).map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
        let val = match typed.or_else(|| saved.get(f.id).cloned()) {
            Some(x) => x,
            None => return Err(invalid(format!("Please fill in {}.", f.label.to_lowercase()))),
        };
        if val.len() > 500 || val.chars().any(char::is_control) {
            return Err(invalid(format!("That {} does not look right. Please copy it again.", f.label.to_lowercase())));
        }
        v.insert(f.id.to_string(), val);
    }
    // A number typed like "(303) 555-0100" is kept the way Twilio writes it.
    if let (Kind::Twilio, Some(n)) = (d.kind, v.get("sender").and_then(|s| crate::pull::e164(s)).filter(|_| !v["sender"].starts_with("MG"))) {
        v.insert("sender".into(), n);
    }
    validate(d.kind, &v)?;
    Ok(v)
}

pub async fn save(state: &AppState, d: &Def, v: &Vals, user: &User) -> Result<()> {
    let mut m = meta(state, d.info.id).await?;
    for f in d.fields {
        let val = &v[f.id];
        if f.secret {
            state.secrets.set(&secret_key(d.info.id, f.id), val).await?;
        } else {
            m.plain.insert(f.id.to_string(), val.clone());
        }
    }
    m.connected_at = Some(time::now());
    m.connected_by = Some(user.name.clone());
    set_meta(state, d.info.id, &m, Some(&user.id)).await
}

pub async fn remove(state: &AppState, d: &Def) -> Result<()> {
    state.secrets.delete_prefix(&format!("connections.{}.", d.info.id)).await?;
    state.settings.delete(&format!("connections.{}", d.info.id)).await?;
    Ok(())
}

pub async fn record_test(state: &AppState, d: &Def, ok: bool, message: &str) -> Result<()> {
    let mut m = meta(state, d.info.id).await?;
    if m.connected_at.is_none() {
        return Ok(());
    }
    m.last_test = Some(TestRec { at: time::now(), ok, message: message.to_string() });
    set_meta(state, d.info.id, &m, None).await
}

// ------------------------------------------------------------------------------------------------- checks

fn validate(kind: Kind, v: &Vals) -> Result<()> {
    let plain = |s: &str| s.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    match kind {
        Kind::OpenFec => {
            let k = &v["api_key"];
            if !(8..=80).contains(&k.len()) || !plain(k) {
                return Err(invalid("That does not look like an api.data.gov key. It is about 40 letters and numbers; copy it again from the email."));
            }
        }
        Kind::Mobilize => {
            if v["org_id"].is_empty() || v["org_id"].len() > 12 || !v["org_id"].chars().all(|c| c.is_ascii_digit()) {
                return Err(invalid("The organization ID is a number, like 1234."));
            }
            if v["api_key"].len() < 8 || v["api_key"].chars().any(char::is_whitespace) {
                return Err(invalid("That does not look like a Mobilize API key. Please copy it again."));
            }
        }
        Kind::ActionNetwork => {
            if v["api_key"].len() < 8 || v["api_key"].chars().any(char::is_whitespace) {
                return Err(invalid("That does not look like an Action Network API key. Please copy it again from API & Sync."));
            }
        }
        Kind::Slack => {
            slack_path(&v["webhook_url"])?;
        }
        Kind::Twilio => {
            let sid = &v["account_sid"];
            if !sid.starts_with("AC") || sid.len() != 34 || !plain(sid) {
                return Err(invalid("The Account SID starts with AC and is 34 characters long. Copy it again from the Twilio Console."));
            }
            let t = &v["auth_token"];
            if t.len() < 16 || !plain(t) {
                return Err(invalid("That does not look like a Twilio auth token. Press Show on the Twilio Console and copy it again."));
            }
            let n = &v["sender"];
            let number = n.starts_with('+') && (9..=16).contains(&n.len()) && n[1..].chars().all(|c| c.is_ascii_digit());
            let service = n.starts_with("MG") && n.len() == 34 && plain(n);
            if !number && !service {
                return Err(invalid("Type the whole phone number with its area code, like (303) 555-0100, or paste the Messaging Service SID that starts with MG."));
            }
        }
        Kind::SendGrid => {
            if !v["api_key"].starts_with("SG.") || v["api_key"].len() < 20 || v["api_key"].contains(char::is_whitespace) {
                return Err(invalid("A SendGrid key starts with SG. Please copy it again."));
            }
            let e = &v["from_email"];
            if !e.contains('@') || !e.contains('.') || e.contains(|c: char| c.is_whitespace() || c.is_control() || matches!(c, '<' | '>' | ',')) {
                return Err(invalid("Please type the email address messages should come from."));
            }
        }
    }
    Ok(())
}

/// Only Slack's own webhook addresses are accepted (so a typed address can never point anywhere else); the request
/// goes to `https://hooks.slack.com` plus this path.
pub fn slack_path(u: &str) -> Result<String> {
    let bad = || invalid("Please paste the incoming webhook address from Slack. It starts with https://hooks.slack.com/services/.");
    let p = url::Url::parse(u.trim()).map_err(|_| bad())?;
    if p.scheme() != "https" || p.host_str() != Some("hooks.slack.com") || p.port().is_some() || !p.path().starts_with("/services/") || p.query().is_some() {
        return Err(bad());
    }
    if !p.username().is_empty() || p.password().is_some() || p.path().len() > 200 {
        return Err(bad());
    }
    Ok(p.path().to_string())
}

static TIMEOUT_MS: AtomicU64 = AtomicU64::new(0);

/// How long a test waits for an answer (15 s; `HQ_CONNECTIONS_TIMEOUT_MS` changes it).
pub fn timeout() -> std::time::Duration {
    let mut ms = TIMEOUT_MS.load(Ordering::Relaxed);
    if ms == 0 {
        ms = std::env::var("HQ_CONNECTIONS_TIMEOUT_MS").ok().and_then(|s| s.parse().ok()).filter(|n| *n > 0).unwrap_or(15_000);
        TIMEOUT_MS.store(ms, Ordering::Relaxed);
    }
    std::time::Duration::from_millis(ms)
}

/// Tests only: a shorter wait.
pub fn set_timeout_ms(ms: u64) {
    TIMEOUT_MS.store(ms, Ordering::Relaxed);
}

pub(crate) fn net_err(name: &str, e: &reqwest::Error) -> String {
    if e.is_timeout() {
        format!("{name} took too long to answer. Check this computer's internet connection, then press Test again.")
    } else if e.is_connect() {
        format!("Campaign HQ could not reach {name}. Check the internet connection, or whether a firewall or network filter is blocking it.")
    } else {
        format!("Campaign HQ could not reach {name}. Please try again in a few minutes.")
    }
}

pub(crate) fn http_err(name: &str, status: u16, what: &str) -> String {
    match status {
        401 | 403 => format!("{name} did not accept the {what}. Please copy it again and paste it here."),
        429 => format!("{name} asked Campaign HQ to slow down. Wait a few minutes, then press Test again."),
        500..=599 => format!("{name} is having trouble right now ({status}). Please try again later."),
        s => format!("{name} answered with an error ({s}). Please check what you pasted and try again."),
    }
}

/// The ok message, or what went wrong in plain words.
pub async fn test(state: &AppState, kind: Kind, v: &Vals) -> std::result::Result<String, String> {
    let http = &state.http;
    let t = timeout();
    match kind {
        Kind::OpenFec => {
            let url = format!("{}/v1/candidates/search/", standin::base("OPENFEC", "https://api.open.fec.gov"));
            let res = http
                .get(url)
                .query(&[("q", "Smith"), ("per_page", "1"), ("api_key", v["api_key"].as_str())])
                .timeout(t)
                .send()
                .await
                .map_err(|e| net_err("OpenFEC", &e))?;
            let st = res.status().as_u16();
            if st != 200 {
                return Err(http_err("OpenFEC", st, "api.data.gov key"));
            }
            let body: Value = res.json().await.map_err(|_| "OpenFEC sent something Campaign HQ could not read.".to_string())?;
            let n = body["pagination"]["count"].as_i64().unwrap_or(0);
            Ok(format!("OpenFEC accepted the key (a test candidate search found {n} results)."))
        }
        Kind::Mobilize => {
            let (rows, total) = mobilize_events(state, v, 1).await?;
            let _ = rows;
            Ok(format!("Mobilize accepted the key and found {total} upcoming {}.", if total == 1 { "event" } else { "events" }))
        }
        Kind::ActionNetwork => {
            let url = format!("{}/api/v2/people", standin::base("ACTION_NETWORK", "https://actionnetwork.org"));
            let res = http
                .get(url)
                .query(&[("per_page", "1")])
                .header("OSDI-API-Token", v["api_key"].as_str())
                .timeout(t)
                .send()
                .await
                .map_err(|e| net_err("Action Network", &e))?;
            let st = res.status().as_u16();
            if st != 200 {
                return Err(http_err("Action Network", st, "API key"));
            }
            let body: Value = res.json().await.map_err(|_| "Action Network sent something Campaign HQ could not read.".to_string())?;
            // Action Network does not always say how many there are.
            Ok(match body["total_records"].as_i64() {
                Some(n) => format!("Action Network accepted the key ({n} {} in this group).", if n == 1 { "person" } else { "people" }),
                None => "Action Network accepted the key.".into(),
            })
        }
        Kind::Twilio => {
            let sid = v["account_sid"].as_str();
            let url = format!("{}/2010-04-01/Accounts/{}.json", standin::base("TWILIO_API", "https://api.twilio.com"), urlencoding::encode(sid));
            let res = http
                .get(url)
                .basic_auth(sid, Some(v["auth_token"].as_str()))
                .timeout(t)
                .send()
                .await
                .map_err(|e| net_err("Twilio", &e))?;
            let st = res.status().as_u16();
            if st == 404 {
                return Err("Twilio does not know that Account SID. Please copy it again from the Twilio Console.".into());
            }
            if st != 200 {
                return Err(http_err("Twilio", st, "Account SID and auth token"));
            }
            let body: Value = res.json().await.map_err(|_| "Twilio sent something Campaign HQ could not read.".to_string())?;
            let name = body["friendly_name"].as_str().unwrap_or("your account").chars().take(80).collect::<String>();
            let status = body["status"].as_str().unwrap_or("");
            if status == "suspended" || status == "closed" {
                return Err(format!("Twilio says the account \"{name}\" is {status}."));
            }
            Ok(format!("Twilio accepted the keys (account \"{name}\"). Nothing was sent."))
        }
        Kind::SendGrid => {
            let url = format!("{}/v3/scopes", standin::base("SENDGRID_API", "https://api.sendgrid.com"));
            let res = http.get(url).bearer_auth(v["api_key"].as_str()).timeout(t).send().await.map_err(|e| net_err("SendGrid", &e))?;
            let st = res.status().as_u16();
            if st != 200 {
                return Err(http_err("SendGrid", st, "API key"));
            }
            let body: Value = res.json().await.map_err(|_| "SendGrid sent something Campaign HQ could not read.".to_string())?;
            if !body["scopes"].as_array().is_some_and(|a| a.iter().any(|s| s == "mail.send")) {
                return Err("SendGrid accepted the key, but it is not allowed to send mail. Make a new key with Mail Send switched on.".into());
            }
            Ok("SendGrid accepted the key. Nothing was sent.".into())
        }
        Kind::Slack => {
            post_slack(state, &v["webhook_url"], "Campaign HQ is connected. Alerts you switch on will be posted here.").await?;
            Ok("Posted \"Campaign HQ is connected\" in your Slack channel.".into())
        }
    }
}

/// Posts one message through the saved Slack webhook.
pub async fn post_slack(state: &AppState, webhook: &str, text: &str) -> std::result::Result<(), String> {
    let path = slack_path(webhook).map_err(|e| e.reason())?;
    let url = format!("{}{}", standin::base("SLACK_HOOKS", "https://hooks.slack.com"), path);
    let res = state
        .http
        .post(url)
        .json(&json!({ "text": text }))
        .timeout(timeout())
        .send()
        .await
        .map_err(|e| net_err("Slack", &e))?;
    let st = res.status().as_u16();
    let body = res.text().await.unwrap_or_default();
    match st {
        200 => Ok(()),
        404 if body.contains("no_service") || body.contains("no_team") => {
            Err("Slack does not know that webhook address (it may have been removed). Make a new one and paste it here.".into())
        }
        410 => Err("The Slack channel for this webhook was archived. Make a webhook for another channel.".into()),
        403 => Err("Slack did not accept the webhook address. Make a new one and paste it here.".into()),
        s => Err(http_err("Slack", s, "webhook address")),
    }
}

/// Federal candidates matching a name, newest cycle first, with their totals. Public filings, candidates only.
pub async fn fec_totals(state: &AppState, v: &Vals, q: &str) -> std::result::Result<Vec<Value>, String> {
    let url = format!("{}/v1/candidates/totals/", standin::base("OPENFEC", "https://api.open.fec.gov"));
    let res = state
        .http
        .get(url)
        .query(&[("q", q), ("per_page", "10"), ("sort", "-cycle"), ("api_key", v["api_key"].as_str())])
        .timeout(timeout())
        .send()
        .await
        .map_err(|e| net_err("OpenFEC", &e))?;
    let st = res.status().as_u16();
    if st != 200 {
        return Err(http_err("OpenFEC", st, "api.data.gov key"));
    }
    let body: Value = res.json().await.map_err(|_| "OpenFEC sent something Campaign HQ could not read.".to_string())?;
    let cut = |v: &Value| v.as_str().map(|s| s.chars().take(120).collect::<String>());
    let cents = |v: &Value| v.as_f64().map(|n| (n * 100.0).round() as i64);
    Ok(body["results"]
        .as_array()
        .cloned()
        .unwrap_or_default()
        .iter()
        .map(|c| {
            json!({ "id": cut(&c["candidate_id"]), "name": cut(&c["name"]), "party": cut(&c["party_full"]).or_else(|| cut(&c["party"])),
                "office": cut(&c["office_full"]), "state": cut(&c["state"]), "district": cut(&c["district"]), "cycle": c["cycle"].as_i64(),
                "raised_cents": cents(&c["receipts"]), "spent_cents": cents(&c["disbursements"]), "cash_cents": cents(&c["cash_on_hand_end_period"]) })
        })
        .collect())
}

/// Upcoming Mobilize events (read only): `(events, total)`.
pub async fn mobilize_events(state: &AppState, v: &Vals, n: usize) -> std::result::Result<(Vec<Value>, i64), String> {
    let url = format!(
        "{}/v1/organizations/{}/events",
        standin::base("MOBILIZE_API", "https://api.mobilize.us"),
        urlencoding::encode(&v["org_id"])
    );
    let per = n.clamp(1, 25).to_string();
    let res = state
        .http
        .get(url)
        .query(&[("timeslot_start", "gte_now"), ("per_page", per.as_str())])
        .bearer_auth(v["api_key"].as_str())
        .timeout(timeout())
        .send()
        .await
        .map_err(|e| net_err("Mobilize", &e))?;
    let st = res.status().as_u16();
    if st == 404 {
        return Err("Mobilize does not know that organization ID. Please check the number.".into());
    }
    if st != 200 {
        return Err(http_err("Mobilize", st, "API key"));
    }
    let body: Value = res.json().await.map_err(|_| "Mobilize sent something Campaign HQ could not read.".to_string())?;
    let total = body["count"].as_i64().unwrap_or(0);
    let cut = |v: &Value, n: usize| v.as_str().map(|s| s.chars().take(n).collect::<String>());
    let events = body["data"]
        .as_array()
        .cloned()
        .unwrap_or_default()
        .iter()
        .take(n)
        .map(|e| {
            let at = |k: &str| e["timeslots"][0][k].as_i64().and_then(|s| chrono::DateTime::from_timestamp(s, 0)).map(time::fmt);
            let (start, end) = (at("start_date"), at("end_date"));
            let place = [cut(&e["location"]["venue"], 80), cut(&e["location"]["locality"], 60)].into_iter().flatten().filter(|s| !s.is_empty()).collect::<Vec<_>>().join(", ");
            let link = cut(&e["browser_url"], 300).filter(|u| u.starts_with("https://"));
            json!({ "id": e["id"], "title": cut(&e["title"], 200).unwrap_or_default(), "start_at": start, "end_at": end, "place": place, "url": link })
        })
        .collect();
    Ok((events, total))
}

// ------------------------------------------------------------------------------------------------- the trait

pub struct Keyed(pub &'static Def);

#[async_trait]
impl Connector for Keyed {
    fn info(&self) -> ConnectorInfo {
        self.0.info.clone()
    }

    fn can_check(&self) -> bool {
        !self.0.test_sends
    }

    async fn status(&self, state: &AppState, _user: Option<&User>) -> Result<ConnStatus> {
        let d = self.0;
        let m = meta(state, d.info.id).await?;
        let Some(v) = vals(state, d).await? else { return Ok(ConnStatus::off()) };
        let masks = d
            .fields
            .iter()
            .map(|f| KeyMask { label: f.label.to_string(), mask: if f.secret { mask(&v[f.id]) } else { v[f.id].clone() } })
            .collect();
        let mut s = ConnStatus { masks, ..ConnStatus::new(Level::Connected, "Connected") };
        match &m.last_test {
            Some(t) if !t.ok => {
                s.level = Level::Attention;
                s.summary = "The last test did not work".into();
                s.last_error = Some(t.message.clone());
            }
            Some(t) => s.summary = t.message.clone(),
            None if d.test_sends => s.summary = "Saved. Press Test to post a hello message.".into(),
            None => {}
        }
        if crate::pull::pulls(d.kind) {
            let r = crate::pull::rec(state, d.info.id).await?;
            s.last_sync_at = r.ok_at;
            if let Some(e) = r.error {
                // Busy or briefly unreachable is noted; only a refused key or a broken read needs a person.
                if r.refused {
                    s.level = Level::Attention;
                    s.summary = "New people could not be read".into();
                }
                s.last_error = Some(e);
            }
            let n = crate::pull::waiting(state, d.info.id).await?;
            if n > 0 && s.level == Level::Connected {
                s.summary = format!("{n} new {} waiting for People", if n == 1 { "person is" } else { "people are" });
            }
        }
        Ok(s)
    }

    async fn check(&self, state: &AppState) -> Result<Option<ConnStatus>> {
        let d = self.0;
        if d.test_sends {
            return Ok(None);
        }
        let Some(v) = vals(state, d).await? else { return Ok(None) };
        let r = test(state, d.kind, &v).await;
        match &r {
            Ok(m) => {
                record_test(state, d, true, m).await?;
                if crate::pull::pulls(d.kind) {
                    crate::pull::clear_error(state, d.info.id).await?;
                }
            }
            Err(m) => record_test(state, d, false, m).await?,
        }
        Ok(Some(self.status(state, None).await?))
    }
}
