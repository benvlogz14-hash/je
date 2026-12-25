//! Brings people in from Mobilize and Action Network by themselves (read only). Each run keeps what it read
//! in `con_pulled` (one row per person per service), honours unsubscribes at once, and notes when it last worked or
//! why it did not. The minute copy in People (`hq_outreach::sync`) then puts them in People and stamps `added_at`.
//!
//! NOT TESTED WITH REAL ACCOUNTS. Sources: Mobilize's API reference (github.com/mobilizeamerica/api); Action
//! Network's v2 docs.

use std::time::Duration;

use hq_core::prelude::*;

use crate::keyed::{self, http_err, net_err, Kind, Vals};
use crate::standin;

pub const MIGRATIONS: &[(&str, &str)] = &[(
    "connections_001_pulled",
    "CREATE TABLE con_pulled (
       source TEXT NOT NULL, ext_id TEXT NOT NULL,
       first_name TEXT, last_name TEXT, email TEXT, phone TEXT, zip TEXT,
       sms_agreed INTEGER NOT NULL DEFAULT 0, no_email INTEGER NOT NULL DEFAULT 0, no_sms INTEGER NOT NULL DEFAULT 0,
       came_from TEXT, updated_at TEXT NOT NULL, added_at TEXT,
       PRIMARY KEY (source, ext_id)
     );",
)];

/// Pages read in one run; a bigger list carries on at the next one.
const MAX_PAGES: usize = 400;

pub fn pulls(kind: Kind) -> bool {
    matches!(kind, Kind::Mobilize | Kind::ActionNetwork)
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct PullRec {
    /// Last try, and last time it worked.
    pub at: Option<String>,
    pub ok_at: Option<String>,
    pub error: Option<String>,
    /// The key stopped working (as against a slow or busy service).
    pub refused: bool,
    /// Only ask for what changed after this.
    since: Option<i64>,
    /// Where a half-finished run stopped, and when it began.
    page: Option<String>,
    began: Option<i64>,
}

fn key(id: &str) -> String {
    format!("connections.pull.{id}")
}

pub async fn rec(state: &AppState, id: &str) -> Result<PullRec> {
    Ok(state.settings.get(&key(id)).await?.unwrap_or_default())
}

async fn save(state: &AppState, id: &str, r: &PullRec) -> Result<()> {
    state.settings.set(&key(id), r, None).await
}

/// Forgets where it was and what is still waiting (a new key, or disconnected). Unsubscribes already noted stay.
pub async fn forget(state: &AppState, id: &str) -> Result<()> {
    state.settings.delete(&key(id)).await?;
    let id = id.to_string();
    state.db.call(move |c| Ok(c.execute("DELETE FROM con_pulled WHERE source = ?1", [id])?)).await?;
    Ok(())
}

pub async fn clear_error(state: &AppState, id: &str) -> Result<()> {
    let mut r = rec(state, id).await?;
    if r.refused {
        r.refused = false;
        r.error = None;
        save(state, id, &r).await?;
    }
    Ok(())
}

pub async fn waiting(state: &AppState, id: &str) -> Result<i64> {
    let id = id.to_string();
    state.db.call(move |c| db::one(c, "SELECT COUNT(*) FROM con_pulled WHERE source = ?1 AND added_at IS NULL", [id])).await
}

/// One person as a service describes them.
#[derive(Default)]
struct Found {
    ext_id: String,
    first: String,
    last: String,
    email: String,
    phone: String,
    zip: String,
    sms_agreed: bool,
    no_email: bool,
    no_sms: bool,
    came_from: String,
}

fn text(v: &Value) -> String {
    let s = match v {
        Value::String(s) => s.clone(),
        Value::Number(n) => n.to_string(),
        _ => String::new(),
    };
    s.chars().filter(|c| !c.is_control()).take(160).collect::<String>().trim().to_string()
}

/// The entry marked primary, else the first.
fn primary(v: &Value) -> &Value {
    let a = v.as_array().map(Vec::as_slice).unwrap_or(&[]);
    a.iter().find(|x| x["primary"] == true).or_else(|| a.first()).unwrap_or(&Value::Null)
}

/// "No more" for an address or number, the same three writes as Outreach's `hooks::stop` (Outreach is built on top of
/// this crate, so it cannot be called from here). It only ever adds a stop.
fn stop(c: &Connection, channel: &str, address: &str, why: &str) -> Result<()> {
    let now = time::now();
    c.execute("INSERT OR IGNORE INTO out_stops (channel, address, why, at) VALUES (?1, ?2, ?3, ?4)", params![channel, address, why, now])?;
    let (col, at) = if channel == "sms" { ("phone", "sms") } else { ("email", "email") };
    c.execute(&format!("UPDATE ppl_people SET no_{at}_at = COALESCE(no_{at}_at, ?2), no_{at}_why = COALESCE(no_{at}_why, ?3) WHERE {col} = ?1"), params![address, now, why])?;
    c.execute("UPDATE out_messages SET status = 'blocked', error = 'They opted out.' WHERE channel = ?1 AND address = ?2 AND status = 'queued'", params![channel, address])?;
    Ok(())
}

/// The same shape People keeps numbers in: `+1` and ten digits, or other countries as typed after a `+`.
pub(crate) fn e164(s: &str) -> Option<String> {
    let d: String = s.chars().filter(|c| c.is_ascii_digit()).collect();
    if s.trim().starts_with('+') && !d.starts_with('1') {
        return (8..=15).contains(&d.len()).then(|| format!("+{d}"));
    }
    match d.len() {
        10 if !d.starts_with(['0', '1']) => Some(format!("+1{d}")),
        11 if d.starts_with('1') => Some(format!("+{d}")),
        _ => None,
    }
}

fn email_ok(s: &str) -> Option<String> {
    let t = s.trim().to_lowercase();
    let fine = t.split_once('@').is_some_and(|(a, b)| !a.is_empty() && b.contains('.') && !b.starts_with('.') && !b.ends_with('.'))
        && !t.contains(|c: char| c.is_whitespace() || matches!(c, ',' | ';' | '<' | '>' | '"' | '(' | ')'))
        && t.matches('@').count() == 1;
    fine.then_some(t)
}

/// Saves a page of people (one row each, however often they come) and writes down their unsubscribes.
async fn store(state: &AppState, source: &'static str, service: &'static str, found: Vec<Found>) -> Result<()> {
    state
        .db
        .tx(move |c| {
            let now = time::now();
            for f in found {
                let email = email_ok(&f.email);
                let phone = e164(&f.phone);
                if f.ext_id.is_empty() || (email.is_none() && phone.is_none() && f.first.is_empty() && f.last.is_empty()) {
                    continue;
                }
                let why = format!("Unsubscribed in {service}");
                if let (true, Some(e)) = (f.no_email, &email) {
                    stop(c, "email", e, &why)?;
                }
                if let (true, Some(p)) = (f.no_sms, &phone) {
                    stop(c, "sms", p, &why)?;
                }
                // Only a changed address, number or yes to texts puts someone back in line for People.
                c.execute(
                    "INSERT INTO con_pulled (source, ext_id, first_name, last_name, email, phone, zip, sms_agreed, no_email, no_sms, came_from, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
                     ON CONFLICT (source, ext_id) DO UPDATE SET
                       added_at = CASE WHEN email IS excluded.email AND phone IS excluded.phone AND sms_agreed >= excluded.sms_agreed THEN added_at END,
                       first_name = excluded.first_name, last_name = excluded.last_name, email = excluded.email, phone = excluded.phone,
                       zip = excluded.zip, sms_agreed = excluded.sms_agreed, no_email = excluded.no_email, no_sms = excluded.no_sms,
                       came_from = excluded.came_from, updated_at = excluded.updated_at",
                    params![source, f.ext_id, f.first, f.last, email, phone, f.zip, f.sms_agreed, f.no_email, f.no_sms, f.came_from, now],
                )?;
            }
            Ok(())
        })
        .await
}

/// A failed read: what to say, and whether the key is the problem.
struct Fail(String, bool);

impl From<hq_core::error::AppError> for Fail {
    fn from(e: hq_core::error::AppError) -> Self {
        tracing::warn!(error = %e.reason(), "a connection could not save what it read");
        Fail("Campaign HQ could not save what it read. It will try again.".into(), false)
    }
}

async fn read(req: reqwest::RequestBuilder, name: &str) -> std::result::Result<Value, Fail> {
    let res = req.timeout(keyed::timeout()).send().await.map_err(|e| Fail(net_err(name, &e), false))?;
    let st = res.status().as_u16();
    if st == 429 {
        return Err(Fail(format!("{name} asked Campaign HQ to slow down. It carries on by itself at the next check."), false));
    }
    if st != 200 {
        return Err(Fail(http_err(name, st, "API key"), matches!(st, 401 | 403)));
    }
    res.json().await.map_err(|_| Fail(format!("{name} sent something Campaign HQ could not read."), false))
}

async fn mobilize(state: &AppState, v: &Vals, r: &mut PullRec) -> std::result::Result<(), Fail> {
    keyed::mobilize_events(state, v, 1).await.map_err(|e| {
        let refused = e.contains("did not accept");
        Fail(e, refused)
    })?;
    let base = standin::base("MOBILIZE_API", "https://api.mobilize.us");
    let began = r.began.unwrap_or_else(|| time::now_utc().timestamp());
    r.began = Some(began);
    let mut url = r.page.clone().unwrap_or_else(|| {
        let since = r.since.map(|s| format!("&updated_since={s}")).unwrap_or_default();
        format!("{base}/v1/organizations/{}/attendances?per_page=100{since}", urlencoding::encode(&v["org_id"]))
    });
    for _ in 0..MAX_PAGES {
        let body = read(state.http.get(&url).bearer_auth(&v["api_key"]), "Mobilize").await?;
        let found = body["data"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|a| a["person"]["blocked_date"].is_null())
            .map(|a| {
                let p = &a["person"];
                let email = text(&primary(&p["email_addresses"])["address"]);
                let id = [&p["user_id"], &p["person_id"], &p["id"]].into_iter().map(text).find(|s| !s.is_empty()).unwrap_or_else(|| email.clone());
                let title = text(&a["event"]["title"]);
                let what = if a["status"] == "CANCELLED" { "Signed up on Mobilize, then cancelled" } else { "Signed up on Mobilize" };
                Found {
                    ext_id: id,
                    first: text(&p["given_name"]),
                    last: text(&p["family_name"]),
                    email,
                    phone: text(&primary(&p["phone_numbers"])["number"]),
                    zip: text(&primary(&p["postal_addresses"])["postal_code"]),
                    sms_agreed: p["sms_opt_in_status"] == "OPT_IN",
                    no_sms: p["sms_opt_in_status"] == "OPT_OUT",
                    came_from: if title.is_empty() { what.into() } else { format!("{what}: {title}") },
                    ..Default::default()
                }
            })
            .collect();
        store(state, "mobilize", "Mobilize", found).await?;
        match body["next"].as_str().filter(|n| !n.is_empty()) {
            // The key only ever goes to Mobilize itself.
            Some(next) if next.starts_with(&format!("{base}/")) => {
                url = next.to_string();
                r.page = Some(url.clone());
                save(state, "mobilize", r).await?;
            }
            _ => {
                (r.page, r.began, r.since) = (None, None, Some(began - 300));
                return Ok(());
            }
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    Ok(())
}

async fn action_network(state: &AppState, v: &Vals, r: &mut PullRec) -> std::result::Result<(), Fail> {
    let url = format!("{}/api/v2/people", standin::base("ACTION_NETWORK", "https://actionnetwork.org"));
    let began = r.began.unwrap_or_else(|| time::now_utc().timestamp());
    r.began = Some(began);
    let mut page: usize = r.page.as_deref().and_then(|p| p.parse().ok()).unwrap_or(1);
    let filter = r.since.and_then(|s| chrono::DateTime::from_timestamp(s, 0)).map(|t| format!("modified_date gt '{}'", t.format("%Y-%m-%dT%H:%M:%SZ")));
    for _ in 0..MAX_PAGES {
        let mut q = vec![("page", page.to_string()), ("per_page", "25".to_string())];
        if let Some(f) = &filter {
            q.push(("filter", f.clone()));
        }
        let body = read(state.http.get(&url).query(&q).header("OSDI-API-Token", &v["api_key"]), "Action Network").await?;
        let people = body["_embedded"]["osdi:people"].as_array().cloned().unwrap_or_default();
        if people.is_empty() {
            (r.page, r.began, r.since) = (None, None, Some(began - 300));
            return Ok(());
        }
        let found = people
            .iter()
            .map(|p| {
                let (mail, tel) = (primary(&p["email_addresses"]), primary(&p["phone_numbers"]));
                let id = p["identifiers"].as_array().into_iter().flatten().map(text).find(|s| s.starts_with("action_network:"));
                let email = text(&mail["address"]);
                Found {
                    ext_id: id.unwrap_or_else(|| email.clone()),
                    first: text(&p["given_name"]),
                    last: text(&p["family_name"]),
                    no_email: matches!(mail["status"].as_str(), Some("unsubscribed" | "spam complaint" | "previous spam complaint")),
                    no_sms: tel["status"] == "unsubscribed",
                    email,
                    phone: text(&tel["number"]),
                    zip: text(&primary(&p["postal_addresses"])["postal_code"]),
                    came_from: "From Action Network".into(),
                    ..Default::default()
                }
            })
            .collect();
        store(state, "actionnetwork", "Action Network", found).await?;
        page += 1;
        r.page = Some(page.to_string());
        save(state, "actionnetwork", r).await?;
        // Their limit is four calls a second.
        tokio::time::sleep(Duration::from_millis(260)).await;
    }
    Ok(())
}

/// One run for one service, if it is connected. A failure is noted on its card, never retried in a hurry.
pub async fn run(state: &AppState, id: &str) -> Result<Option<PullRec>> {
    let Some(d) = keyed::def(id).filter(|d| pulls(d.kind)) else { return Ok(None) };
    // One at a time: the timer and a press of Refresh must not read over each other.
    static ONE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _one = ONE.lock().await;
    let Some(v) = keyed::vals(state, d).await? else { return Ok(None) };
    let mut r = rec(state, id).await?;
    let res = match d.kind {
        Kind::Mobilize => mobilize(state, &v, &mut r).await,
        _ => action_network(state, &v, &mut r).await,
    };
    r.at = Some(time::now());
    match res {
        Ok(()) => (r.ok_at, r.error, r.refused) = (r.at.clone(), None, false),
        Err(Fail(why, refused)) => (r.error, r.refused) = (Some(why), refused),
    }
    // Disconnected or changed while this ran: leave nothing behind.
    if keyed::vals(state, d).await?.as_ref() != Some(&v) {
        forget(state, id).await?;
        return Ok(None);
    }
    save(state, id, &r).await?;
    state.jobs.enqueue_unique("people.sync", "people.sync.pulled", json!({}), time::now_utc()).await?;
    state.bus.publish("connections.changed", json!({ "id": id }));
    Ok(Some(r))
}
