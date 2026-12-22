//! Mobile or landline: the digits alone don't say (people keep their number when they switch), so the answer comes
//! from, cheapest first: a phone type column in an imported file, a text that failed because it was a landline, and
//! Twilio's Lookup (a small fee per number, only when a person presses Check).

use hq_connections::standin::base;
use hq_core::notify::{Notice, To};
use hq_core::prelude::*;

use crate::filter::{Filter, FROM};
use crate::provider::{self, Texter};

/// What Twilio's price list said when this was written, in thousandths of a cent per number ($0.008).
const PRICE: i64 = 800;

/// "Cell", "Mobile", "C", "Home", "Landline"... `None` when it says nothing about the line.
pub fn from_file(s: &str) -> Option<&'static str> {
    Some(match s.trim().to_lowercase().as_str() {
        "cell" | "c" | "mobile" | "m" | "cellphone" | "cell phone" | "wireless" => "mobile",
        "landline" | "l" | "land line" | "land" | "wireline" => "landline",
        "voip" | "v" => "voip",
        _ => return None,
    })
}

fn from_twilio(t: &str) -> &'static str {
    match t {
        "mobile" => "mobile",
        "landline" => "landline",
        "fixedVoip" | "nonFixedVoip" => "voip",
        "tollFree" => "tollfree",
        _ => "unknown",
    }
}

pub fn learned(c: &Connection, phone: &str, line: &str) -> Result<()> {
    c.execute("UPDATE ppl_people SET line_type = ?2, line_from = 'a failed text', line_at = ?3 WHERE phone = ?1", params![phone, line, time::now()])?;
    Ok(())
}

/// `GET /api/people/lines`: how many of each, how many are left and about what checking them costs.
pub async fn state_of(State(state): State<AppState>, AuthUser(user): AuthUser, Query(f): Query<Filter>) -> Result<Json<Value>> {
    user.need(Perm::ViewDonors)?;
    let mut v = state
        .db
        .call(move |c| {
            let (w, vals) = f.sql(c)?;
            let r = db::row(
                c,
                &format!(
                    "SELECT COUNT(DISTINCT p.phone) AS numbers, COUNT(DISTINCT CASE WHEN p.line_type = 'mobile' THEN p.phone END) AS mobile, COUNT(DISTINCT CASE WHEN p.line_type = 'landline' THEN p.phone END) AS landline,
                        COUNT(DISTINCT CASE WHEN p.line_type IN ('voip', 'tollfree', 'unknown') THEN p.phone END) AS other, COUNT(DISTINCT CASE WHEN p.line_type IS NULL THEN p.phone END) AS unchecked
                     FROM {FROM} WHERE {w}"
                ),
                hq_core::rusqlite::params_from_iter(vals),
            )?;
            Ok(r.unwrap_or(Value::Null))
        })
        .await?;
    let left = v["unchecked"].as_i64().unwrap_or(0);
    v["cost_cents"] = json!((left * PRICE + 999) / 1000);
    v["ready"] = json!(provider::practice(&state).await? || Texter::keys(&state).await?.is_some());
    v["practice"] = json!(provider::practice(&state).await?);
    v["running"] = json!(state.settings.get_or("people.lines.left", 0i64).await?);
    Ok(Json(v))
}

#[derive(Deserialize)]
pub struct Check {
    #[serde(default)]
    filter: Filter,
    /// The most numbers to pay for: what the person saw on the button.
    max: i64,
}

/// `POST /api/people/lines { filter, max }`: looks up the unchecked numbers, never more than `max`.
pub async fn check(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<Check>) -> Result<Json<Value>> {
    user.need(Perm::SendBroadcasts)?;
    user.need(Perm::ViewDonors)?;
    if state.settings.get_or("people.lines.left", 0i64).await? > 0 {
        return Err(conflict("Numbers are being checked already. It takes a few minutes."));
    }
    if !provider::practice(&state).await? && Texter::keys(&state).await?.is_none() {
        return Err(invalid("Twilio does the checking. Connect it first in Settings, Connections."));
    }
    let max = b.max.clamp(0, 50_000);
    let phones: Vec<String> = state
        .db
        .call(move |c| {
            let (w, v) = b.filter.sql(c)?;
            let mut st = c.prepare(&format!("SELECT DISTINCT p.phone FROM {FROM} WHERE {w} AND p.phone IS NOT NULL AND p.line_type IS NULL LIMIT {max}"))?;
            let r = st.query_map(hq_core::rusqlite::params_from_iter(v), |r| r.get(0))?.collect::<hq_core::rusqlite::Result<_>>()?;
            Ok(r)
        })
        .await?;
    if phones.is_empty() {
        return Err(invalid("Every number here has been checked already."));
    }
    let n = phones.len();
    state.settings.set("people.lines.todo", &phones, None).await?;
    state.settings.set("people.lines.left", &(n as i64), None).await?;
    state.jobs.enqueue_unique("people.lines", "people.lines", json!({}), time::now_utc()).await?;
    audit::log(&state, Some(&user), "people.lines", &format!("{} checked {n} phone numbers for mobile or landline", user.first_name()), None, json!({})).await?;
    Ok(Json(json!({ "checking": n })))
}

async fn stop(state: &AppState, title: &str, body: &str) -> Result<()> {
    state.settings.set("people.lines.todo", &Vec::<String>::new(), None).await?;
    state.settings.set("people.lines.left", &0i64, None).await?;
    let mut n = Notice::new(To::Perm(Perm::SendBroadcasts), "system", title);
    n.body = Some(body.to_string());
    n.route = Some("/people".into());
    notify::send(state, n).await?;
    state.bus.publish("people.person.changed", json!({}));
    Ok(())
}

/// Checks the next hundred, then queues itself. A number already answered is never paid for again.
pub async fn run(state: &AppState) -> Result<()> {
    let mut todo: Vec<String> = state.settings.get_or("people.lines.todo", Vec::new()).await?;
    let practice = provider::practice(state).await?;
    let keys = Texter::keys(state).await?;
    let now: Vec<String> = todo.drain(..todo.len().min(100)).collect();
    for phone in now {
        let p = phone.clone();
        let open: i64 = state.db.call(move |c| Ok(c.query_row("SELECT COUNT(*) FROM ppl_people WHERE phone = ?1 AND line_type IS NULL", [&p], |r| r.get(0))?)).await?;
        if open == 0 {
            continue;
        }
        let (line, carrier) = if practice {
            (if phone.ends_with('7') { "landline" } else { "mobile" }, None)
        } else {
            let Some((sid, token)) = &keys else { return stop(state, "Checking numbers stopped", "Twilio is not connected any more.").await };
            let url = format!("{}/v2/PhoneNumbers/{}?Fields=line_type_intelligence", base("TWILIO_LOOKUP", "https://lookups.twilio.com"), urlencoding::encode(&phone));
            let res = provider::client().get(url).basic_auth(sid, Some(token)).send().await;
            let Ok(res) = res else { return stop(state, "Checking numbers stopped", "Campaign HQ could not reach Twilio. Press Check again later; finished numbers are kept.").await };
            match res.status().as_u16() {
                200 => {}
                404 => {
                    save(state, &phone, "unknown", None, "Twilio").await?;
                    continue;
                }
                401 | 403 => return stop(state, "Checking numbers stopped", "Twilio did not accept the campaign's keys, or the account is out of money.").await,
                _ => return stop(state, "Checking numbers stopped", "Twilio is busy. Press Check again later; finished numbers are kept.").await,
            }
            let v: Value = res.json().await.unwrap_or(Value::Null);
            let l = &v["line_type_intelligence"];
            (from_twilio(l["type"].as_str().unwrap_or("")), l["carrier_name"].as_str().map(|s| s.chars().take(80).collect::<String>()))
        };
        save(state, &phone, line, carrier, if practice { "Practice" } else { "Twilio" }).await?;
    }
    if todo.is_empty() {
        return stop(state, "Phone numbers are checked", "Landlines are left out of texts from now on.").await;
    }
    state.settings.set("people.lines.left", &(todo.len() as i64), None).await?;
    state.settings.set("people.lines.todo", &todo, None).await?;
    state.bus.publish("people.person.changed", json!({}));
    state.jobs.enqueue_at("people.lines", json!({}), time::now_utc()).await?;
    Ok(())
}

async fn save(state: &AppState, phone: &str, line: &str, carrier: Option<String>, from: &str) -> Result<()> {
    let (p, l, f) = (phone.to_string(), line.to_string(), from.to_string());
    state.db.call(move |c| Ok(c.execute("UPDATE ppl_people SET line_type = ?2, line_carrier = ?3, line_from = ?4, line_at = ?5 WHERE phone = ?1 AND line_type IS NULL", params![p, l, carrier, f, time::now()])?)).await?;
    Ok(())
}
