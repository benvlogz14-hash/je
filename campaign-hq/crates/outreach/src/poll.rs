//! Asking instead of being told: an ordinary computer has no address a webhook can reach, so every minute the app
//! asks Twilio for new texts and delivery reports, and every ten minutes asks SendGrid who unsubscribed, bounced or
//! reported spam. What is found goes through the same code as the webhooks. Nothing here ever sends anything.

use hq_connections::standin::base;
use hq_core::prelude::*;
use serde::{Deserialize, Serialize};

use crate::hooks::{self, Incoming};
use crate::provider::{self, Mailer, Texter};

pub const TEXTS: &str = "outreach.texts_poll";
pub const EMAIL: &str = "outreach.email_poll";

const PAGES: usize = 20;
const STATUSES: i64 = 40;
const PAGE: usize = 500;

/// Where the last look got to. Kept in the database, so a restart carries on.
#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
struct Mark {
    /// A hash of the account it belongs to: another account starts from the beginning.
    who: String,
    /// Everything up to here has been read.
    cursor: Option<String>,
    /// A look too long for one run: where it goes on, from when it reads, and when it began.
    next: Option<String>,
    floor: Option<String>,
    began: Option<String>,
    last_checked_at: Option<String>,
    last_ok_at: Option<String>,
    last_error: Option<String>,
}

/// One look at a time, so the minute job and the Refresh button never file the same text side by side.
static BUSY: hq_core::tokio::sync::Mutex<()> = hq_core::tokio::sync::Mutex::const_new(());

pub fn jobs(r: &mut JobRegistry) {
    r.on("outreach.texts", |state: AppState, _job: Job| async move { texts(&state).await });
    r.every("outreach.texts", Duration::from_secs(60));
    r.on("outreach.email_stops", |state: AppState, _job: Job| async move { email_stops(&state).await });
    r.every("outreach.email_stops", Duration::from_secs(600));
}

async fn mark(state: &AppState, key: &str) -> Result<Mark> {
    Ok(state.settings.get(key).await?.unwrap_or_default())
}

/// What the screens may know about the last look.
pub async fn status(state: &AppState, key: &str) -> Result<Value> {
    let m = mark(state, key).await?;
    Ok(json!({ "last_checked_at": m.last_checked_at, "last_ok_at": m.last_ok_at, "last_error": m.last_error }))
}

/// `POST /api/outreach/texts/refresh`: look for new texts now, at most once in 10 seconds.
pub async fn refresh(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    user.need(Perm::ViewInbox)?;
    let checked = {
        let _one = BUSY.lock().await;
        let last = mark(&state, TEXTS).await?.last_checked_at.and_then(|t| time::parse(&t));
        let recent = last.is_some_and(|t| time::now_utc() - t < chrono::Duration::seconds(10));
        if !recent {
            look_texts(&state).await?;
        }
        !recent
    };
    let mut v = status(&state, TEXTS).await?;
    v["checked"] = json!(checked);
    Ok(Json(v))
}

/// The minute job. A failure is written down for the screens; the job itself carries on.
pub async fn texts(state: &AppState) -> Result<()> {
    let _one = BUSY.lock().await;
    look_texts(state).await
}

async fn look_texts(state: &AppState) -> Result<()> {
    if provider::practice(state).await? {
        return Ok(());
    }
    let Some(t) = Texter::load(state).await? else { return Ok(()) };
    let mut m = mark(state, TEXTS).await?;
    let who = ids::sha256_hex(&format!("{}|{}", t.sid, t.sender));
    if m.who != who {
        m = Mark { who, ..Mark::default() };
    }
    let mut problem = inbound(state, &t, &mut m).await.err();
    if problem.is_none() {
        problem = reports(state, &t).await.err();
    }
    finish(state, TEXTS, m, problem).await
}

async fn finish(state: &AppState, key: &str, mut m: Mark, problem: Option<String>) -> Result<()> {
    let now = time::now();
    if problem.is_none() {
        m.last_ok_at = Some(now.clone());
    }
    m.last_checked_at = Some(now);
    m.last_error = problem;
    state.settings.set(key, &m, None).await
}

async fn get(url: String, sign: impl FnOnce(reqwest::RequestBuilder) -> reqwest::RequestBuilder, name: &str) -> std::result::Result<(u16, Value), String> {
    // The error itself is dropped on purpose: it carries the address, which holds the account's id.
    let res = sign(provider::client().get(url)).send().await.map_err(|_| format!("Campaign HQ could not reach {name}. Check the internet connection."))?;
    let st = res.status().as_u16();
    if st == 429 {
        return Err(format!("{name} asked us to slow down. It will be tried again soon."));
    }
    if st >= 500 {
        return Err(format!("{name} had a problem. It will be tried again soon."));
    }
    let v = res.json().await.unwrap_or(Value::Null);
    Ok((st, v))
}

async fn twilio(t: &Texter, url: String) -> std::result::Result<(u16, Value), String> {
    let (st, v) = get(url, |r| r.basic_auth(&t.sid, Some(&t.token)), "Twilio").await?;
    if st == 401 || st == 403 {
        return Err("Twilio did not accept the campaign's keys. Check them in Settings, Connections.".into());
    }
    Ok((st, v))
}

/// The next page, only ever on the same Twilio address the first one came from.
fn same_base(api: &str, next: &str) -> Option<String> {
    if next.starts_with('/') && !next.starts_with("//") {
        return Some(format!("{api}{next}"));
    }
    next.strip_prefix(api).filter(|p| p.starts_with('/')).map(|_| next.to_string())
}

fn when(v: &Value) -> Option<chrono::DateTime<chrono::Utc>> {
    let s = v["date_sent"].as_str().or_else(|| v["date_created"].as_str())?;
    chrono::DateTime::parse_from_rfc2822(s).ok().map(|d| d.with_timezone(&chrono::Utc))
}

fn ours(_: AppError) -> String {
    "Campaign HQ could not save what it found. It will be tried again soon.".into()
}

async fn inbound(state: &AppState, t: &Texter, m: &mut Mark) -> std::result::Result<(), String> {
    let api = base("TWILIO_API", "https://api.twilio.com");
    let now = time::now_utc();
    let first = m.cursor.is_none();
    if m.next.is_none() {
        let floor = match m.cursor.as_deref().and_then(time::parse) {
            Some(c) => c - chrono::Duration::hours(1),
            None => now - chrono::Duration::days(7),
        };
        m.floor = Some(time::fmt(floor));
        m.began = Some(time::fmt(now));
    }
    let floor = m.floor.as_deref().and_then(time::parse).unwrap_or(now - chrono::Duration::days(7));
    // A Messaging Service has no single number to ask for, so its messages are picked out here.
    let service = t.sender.starts_with("MG");
    let mut url = m.next.clone().and_then(|n| same_base(&api, &n)).unwrap_or_else(|| {
        let to = if service { String::new() } else { format!("&To={}", urlencoding::encode(&t.sender)) };
        format!("{api}/2010-04-01/Accounts/{}/Messages.json?PageSize=100&DateSent%3E={}{to}", urlencoding::encode(&t.sid), floor.format("%Y-%m-%d"))
    });
    let mut found = Vec::new();
    let mut rest = None;
    for page in 1..=PAGES {
        let (st, v) = twilio(t, url.clone()).await?;
        let Some(list) = v["messages"].as_array().filter(|_| st == 200) else { return Err("Twilio sent something Campaign HQ could not read.".into()) };
        found.extend(list.iter().filter(|x| x["direction"] == "inbound" && if service { x["messaging_service_sid"] == t.sender.as_str() } else { x["to"] == t.sender.as_str() }).cloned());
        let Some(next) = v["next_page_uri"].as_str().filter(|n| !n.is_empty()) else { break };
        let Some(u) = same_base(&api, next) else { return Err("Twilio pointed to an unexpected address, so Campaign HQ did not follow it.".into()) };
        if page == PAGES {
            rest = Some(next.to_string());
        }
        url = u;
    }
    // Oldest first, so a STOP and a later START end up the right way round.
    found.sort_by_key(when);
    for x in &found {
        let (Some(from), Some(sid)) = (x["from"].as_str(), x["sid"].as_str()) else { continue };
        let at = when(x).unwrap_or(now);
        if at < floor || from.is_empty() || sid.is_empty() {
            continue;
        }
        let pics = x["num_media"].as_str().and_then(|s| s.parse().ok()).or_else(|| x["num_media"].as_i64()).unwrap_or(0);
        let quiet = first && now - at > chrono::Duration::minutes(10);
        let msg = Incoming { from, body: x["body"].as_str().unwrap_or(""), pics, sid, opt: "", at: time::fmt(at), quiet };
        hooks::receive(state, msg).await.map_err(ours)?;
    }
    m.next = rest;
    if m.next.is_none() {
        m.cursor = m.began.take();
        m.floor = None;
    }
    Ok(())
}

/// Asks what became of our own recent texts that may still change, a few each time, the longest unasked first.
async fn reports(state: &AppState, t: &Texter) -> std::result::Result<(), String> {
    let api = base("TWILIO_API", "https://api.twilio.com");
    let since = time::fmt(time::now_utc() - chrono::Duration::days(3));
    let open: Vec<String> = state
        .db
        .call(move |c| {
            let mut st = c.prepare("SELECT provider_id FROM out_messages WHERE channel = 'sms' AND direction = 'out' AND practice = 0 AND status IN ('sending', 'sent') AND provider_id IS NOT NULL AND at >= ?1 ORDER BY checked_at, at LIMIT ?2")?;
            let v = st.query_map(params![since, STATUSES], |r| r.get(0))?.collect::<std::result::Result<Vec<String>, _>>()?;
            Ok(v)
        })
        .await
        .map_err(ours)?;
    let mut changed = std::collections::BTreeSet::new();
    for sid in open {
        let (st, v) = twilio(t, format!("{api}/2010-04-01/Accounts/{}/Messages/{}.json", urlencoding::encode(&t.sid), urlencoding::encode(&sid))).await?;
        if st == 200 {
            let code = v["error_code"].as_i64().unwrap_or(0);
            if let Some((blast, true)) = hooks::report(state, &sid, v["status"].as_str().unwrap_or(""), code).await.map_err(ours)? {
                changed.insert(blast);
            }
        }
        state.db.call(move |c| Ok(c.execute("UPDATE out_messages SET checked_at = ?2 WHERE provider_id = ?1", params![sid, time::now()])?)).await.map_err(ours)?;
    }
    for id in changed {
        state.bus.publish("outreach.blast.changed", json!({ "id": id }));
    }
    Ok(())
}

/// The ten-minute job for email opt-outs.
pub async fn email_stops(state: &AppState) -> Result<()> {
    if provider::practice(state).await? {
        return Ok(());
    }
    let Some(mail) = Mailer::load(state).await? else { return Ok(()) };
    let mut m = mark(state, EMAIL).await?;
    let who = ids::sha256_hex(&mail.key);
    if m.who != who {
        m = Mark { who, ..Mark::default() };
    }
    let problem = suppressions(state, &mail, &mut m).await.err();
    finish(state, EMAIL, m, problem).await
}

async fn suppressions(state: &AppState, mail: &Mailer, m: &mut Mark) -> std::result::Result<(), String> {
    let api = base("SENDGRID_API", "https://api.sendgrid.com");
    let began = time::now();
    // The first look reads everything: an old unsubscribe counts as much as a new one.
    let since = m.cursor.as_deref().and_then(time::parse).map(|c| format!("&start_time={}", (c - chrono::Duration::hours(1)).timestamp())).unwrap_or_default();
    let mut denied = false;
    let mut short = false;
    for (list, why) in [("unsubscribes", "Unsubscribed"), ("bounces", "The address does not work"), ("spam_reports", "Marked an email as spam")] {
        for page in 0..PAGES {
            let url = format!("{api}/v3/suppression/{list}?limit={PAGE}&offset={}{since}", page * PAGE);
            let (st, v) = get(url, |r| r.bearer_auth(&mail.key), "SendGrid").await?;
            if st == 401 {
                return Err("SendGrid did not accept the key. Check it in Settings, Connections.".into());
            }
            if st == 403 {
                denied = true;
                break;
            }
            let Some(rows) = v.as_array().filter(|_| st == 200) else { return Err("SendGrid sent something Campaign HQ could not read.".into()) };
            let found: Vec<String> = rows.iter().filter_map(|r| r["email"].as_str()).map(|e| e.trim().to_lowercase()).filter(|e| !e.is_empty()).collect();
            let full = rows.len() == PAGE;
            state
                .db
                .tx(move |c| {
                    for a in &found {
                        hooks::stop(c, "email", a, why)?;
                    }
                    Ok(())
                })
                .await
                .map_err(ours)?;
            if !full {
                break;
            }
            short |= page + 1 == PAGES;
        }
    }
    if denied {
        return Err("The SendGrid key lacks permission to read unsubscribes and bounces. In SendGrid, give the key access to Suppressions.".into());
    }
    if short {
        return Err("SendGrid has more opt-outs than Campaign HQ can read at once, so some may be missing.".into());
    }
    m.cursor = Some(began);
    Ok(())
}
