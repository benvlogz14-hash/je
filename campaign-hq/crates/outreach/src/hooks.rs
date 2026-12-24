//! What comes back: replies and delivery reports from Twilio, delivery reports from SendGrid, and the unsubscribe
//! page every email links to.

use hq_core::axum::body::Bytes;
use hq_core::axum::http::{header, HeaderMap, StatusCode};
use hq_core::axum::response::{Html, IntoResponse, Response};
use hq_core::notify::{Notice, To};
use hq_core::prelude::*;

use crate::provider::{self, Texter};

pub fn public_routes() -> Router<AppState> {
    Router::new()
        .route("/hooks/twilio/inbound", post(inbound))
        .route("/hooks/twilio/status", post(status))
        .route("/hooks/sendgrid/{token}", post(sendgrid))
        .route("/u/{token}", get(unsubscribe_page).post(unsubscribe))
}

/// Writes a "no more" for a number or address, and on every contact who has it.
pub fn stop(c: &Connection, channel: &str, address: &str, why: &str) -> Result<()> {
    stop_at(c, channel, address, why, &time::now())
}

fn stop_at(c: &Connection, channel: &str, address: &str, why: &str, now: &str) -> Result<()> {
    c.execute(
        "INSERT INTO out_stops (channel, address, why, at) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT (channel, address) DO UPDATE SET why = excluded.why WHERE out_stops.why = 'Marked by your team'",
        params![channel, address, why, now],
    )?;
    let (col, at) = if channel == "sms" { ("phone", "sms") } else { ("email", "email") };
    c.execute(&format!("UPDATE ppl_people SET no_{at}_at = COALESCE(no_{at}_at, ?2), no_{at}_why = ?3 WHERE {col} = ?1"), params![address, now, why])?;
    // Anything still waiting for them never goes.
    c.execute("UPDATE out_messages SET status = 'blocked', error = 'They opted out.' WHERE channel = ?1 AND address = ?2 AND status = 'queued'", params![channel, address])?;
    Ok(())
}

/// Carriers' own stop words, and plain sentences that mean the same.
pub fn wants_stop(body: &str) -> bool {
    let t: String = body.trim().to_lowercase().chars().filter(|c| c.is_alphanumeric() || c.is_whitespace()).collect();
    let t = t.split_whitespace().collect::<Vec<_>>().join(" ");
    matches!(t.as_str(), "stop" | "stopall" | "stop all" | "unsubscribe" | "cancel" | "end" | "quit" | "revoke" | "optout" | "opt out" | "stop please" | "please stop" | "remove")
        || ["stop texting", "stop messaging", "stop contacting", "remove me", "take me off", "unsubscribe me", "do not text", "dont text", "do not contact", "dont contact", "opt me out", "lose my number", "delete my number"].iter().any(|p| t.contains(p))
}

fn form(b: &[u8]) -> Vec<(String, String)> {
    url::form_urlencoded::parse(b).into_owned().collect()
}

async fn verified(state: &AppState, path: &str, h: &HeaderMap, b: &[u8]) -> Option<Vec<(String, String)>> {
    let token = Texter::token(state).await.ok()?;
    let f = form(b);
    let sig = h.get("x-twilio-signature")?.to_str().ok()?;
    provider::twilio_ok(&token, &state.cfg.url(path), &f, sig).then_some(f)
}

fn g<'a>(f: &'a [(String, String)], k: &str) -> &'a str {
    f.iter().find(|x| x.0 == k).map(|x| x.1.as_str()).unwrap_or("")
}

/// An empty answer: Twilio sends its own confirmation after STOP, START and HELP.
fn twiml() -> Response {
    ([(header::CONTENT_TYPE, "text/xml")], "<?xml version=\"1.0\" encoding=\"UTF-8\"?><Response></Response>").into_response()
}

async fn inbound(State(state): State<AppState>, h: HeaderMap, b: Bytes) -> Result<Response> {
    let Some(f) = verified(&state, "/hooks/twilio/inbound", &h, &b).await else {
        return Ok((StatusCode::FORBIDDEN, "The signature does not match.").into_response());
    };
    let (from, sid) = (g(&f, "From").to_string(), g(&f, "MessageSid").to_string());
    if from.is_empty() || sid.is_empty() {
        return Ok(twiml());
    }
    let pics = g(&f, "NumMedia").parse::<i64>().unwrap_or(0);
    receive(&state, Incoming { from: &from, body: g(&f, "Body"), pics, sid: &sid, opt: g(&f, "OptOutType"), at: time::now(), quiet: false }).await?;
    Ok(twiml())
}

/// One text that came in, from the webhook or from asking Twilio.
pub struct Incoming<'a> {
    pub from: &'a str,
    pub body: &'a str,
    pub pics: i64,
    pub sid: &'a str,
    /// Twilio's own reading of it (only the webhook gets this).
    pub opt: &'a str,
    /// When it arrived.
    pub at: String,
    /// Old news found on a first look: filed and honoured, but nobody is pinged about it.
    pub quiet: bool,
}

/// Files a text that came in. Twilio may deliver one twice, so its id is only taken once.
pub async fn receive(state: &AppState, m: Incoming<'_>) -> Result<()> {
    let Incoming { from, body, pics, sid, opt, at, quiet } = m;
    let (from, sid) = (from.to_string(), sid.to_string());
    let body: String = body.chars().take(5000).collect();
    let body = body.as_str();
    let mut text = body.to_string();
    if pics > 0 {
        text = format!("{text}{}({} sent, see it in Twilio)", if text.is_empty() { "" } else { "\n" }, if pics == 1 { "a picture was" } else { "pictures were" });
    }
    let raw = body.to_string();
    let stopped = opt == "STOP" || wants_stop(body);
    let start = opt == "START" || matches!(raw.trim().to_lowercase().as_str(), "start" | "unstop");
    let who = state
        .db
        .tx(move |c| {
            let dupe: i64 = c.query_row("SELECT COUNT(*) FROM out_messages WHERE provider_id = ?1", [&sid], |r| r.get(0))?;
            if dupe > 0 {
                return Ok(None);
            }
            // The contact we last wrote to at this number, else the one who has it.
            let mut who: Option<(String, String)> = c
                .query_row(
                    "SELECT p.id, p.name FROM ppl_people p LEFT JOIN out_messages o ON o.person_id = p.id AND o.address = ?1 WHERE p.phone = ?1 AND p.merged_into IS NULL ORDER BY o.at DESC, p.created_at LIMIT 1",
                    [&from],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()?;
            let now = time::now();
            if who.is_none() {
                let id = ids::new_id("ppl");
                c.execute("INSERT INTO ppl_people (id, kind, name, phone, source, created_at, updated_at) VALUES (?1, 'person', ?2, ?2, 'text', ?3, ?3)", params![id, from, now])?;
                who = Some((id, from.clone()));
            }
            let (id, name) = who.unwrap_or_default();
            c.execute(
                "INSERT INTO out_messages (id, person_id, channel, direction, address, body, status, provider_id, at) VALUES (?1, ?2, 'sms', 'in', ?3, ?4, 'received', ?5, ?6)",
                params![ids::new_id("txt"), id, from, text, sid, at],
            )?;
            if stopped {
                stop_at(c, "sms", &from, "Replied STOP", &at)?;
            // A START found late never undoes a stop made after it was sent.
            } else if start && c.query_row("SELECT COUNT(*) FROM out_stops WHERE channel = 'sms' AND address = ?1 AND at > ?2", params![from, at], |r| r.get::<_, i64>(0))? == 0 {
                c.execute("DELETE FROM out_stops WHERE channel = 'sms' AND address = ?1", [&from])?;
                c.execute("UPDATE ppl_people SET no_sms_at = NULL, no_sms_why = NULL, sms_ok = 1, sms_ok_how = 'Texted START' WHERE phone = ?1", [&from])?;
            }
            Ok(Some((id, name)))
        })
        .await?;
    if let Some((id, name)) = who {
        state.bus.publish("outreach.text.new", json!({ "person_id": id }));
        if !stopped && !quiet {
            let mut n = Notice::new(To::Perm(Perm::ViewInbox), "inbox", &format!("{name} texted back"));
            n.route = Some(format!("/inbox/texts?person={id}"));
            notify::send(state, n).await?;
        }
    }
    Ok(())
}

fn rank(s: &str) -> i32 {
    match s {
        "queued" => 0,
        "sending" => 1,
        "sent" => 2,
        "failed" | "blocked" => 3,
        "delivered" => 4,
        "opened" => 5,
        "clicked" => 6,
        _ => 0,
    }
}

async fn status(State(state): State<AppState>, h: HeaderMap, b: Bytes) -> Result<Response> {
    let Some(f) = verified(&state, "/hooks/twilio/status", &h, &b).await else {
        return Ok((StatusCode::FORBIDDEN, "The signature does not match.").into_response());
    };
    let code = g(&f, "ErrorCode").parse::<i64>().unwrap_or(0);
    if let Some((blast, _)) = report(&state, g(&f, "MessageSid"), g(&f, "MessageStatus"), code).await? {
        state.bus.publish("outreach.blast.changed", json!({ "id": blast }));
    }
    Ok(StatusCode::NO_CONTENT.into_response())
}

/// What Twilio says became of one of our texts. Gives back its mass send's id (or "") and whether anything changed.
pub async fn report(state: &AppState, sid: &str, status: &str, code: i64) -> Result<Option<(String, bool)>> {
    let to = match status {
        "sent" => "sent",
        "delivered" | "read" => "delivered",
        "undelivered" | "failed" => "failed",
        _ => return Ok(None),
    };
    let err = (to == "failed").then(|| provider::code_text(code).unwrap_or_else(|| "It could not be delivered.".into()));
    let sid = sid.to_string();
    state
        .db
        .tx(move |c| {
            let row: Option<(String, String, String, Option<String>)> = c
                .query_row("SELECT id, status, address, blast_id FROM out_messages WHERE provider_id = ?1 AND direction = 'out'", [&sid], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
                .optional()?;
            let Some((id, was, addr, blast)) = row else { return Ok(None) };
            let newer = rank(to) > rank(&was);
            if newer {
                c.execute("UPDATE out_messages SET status = ?2, error = ?3 WHERE id = ?1", params![id, to, err])?;
            }
            if code == 30006 {
                crate::lines::learned(c, &addr, "landline")?;
            }
            if code == 21610 {
                stop(c, "sms", &addr, "Replied STOP")?;
            }
            Ok(Some((blast.unwrap_or_default(), newer)))
        })
        .await
}

/// The secret part of SendGrid's report address, made the first time it is asked for.
pub async fn sendgrid_token(state: &AppState) -> Result<String> {
    if let Some(t) = state.secrets.get("outreach.sendgrid_hook").await? {
        return Ok(t);
    }
    let t = ids::token();
    state.secrets.set("outreach.sendgrid_hook", &t).await?;
    Ok(t)
}

async fn sendgrid(State(state): State<AppState>, Path(token): Path<String>, b: Bytes) -> Result<Response> {
    let want = state.secrets.get("outreach.sendgrid_hook").await?.unwrap_or_default();
    // Compared as hashes, so the time taken says nothing about the token.
    if want.is_empty() || ids::sha256_hex(&want) != ids::sha256_hex(&token) {
        return Err(not_found("page"));
    }
    let events: Vec<Value> = serde_json::from_slice(&b).unwrap_or_default();
    state
        .db
        .tx(move |c| {
            for e in events.iter().take(5000) {
                let Some(mid) = e["hq_message"].as_str() else { continue };
                let row: Option<(String, String)> = c.query_row("SELECT status, address FROM out_messages WHERE id = ?1 AND channel = 'email'", [mid], |r| Ok((r.get(0)?, r.get(1)?))).optional()?;
                let Some((was, addr)) = row else { continue };
                let (to, err, why) = match e["event"].as_str().unwrap_or("") {
                    "delivered" => ("delivered", None, None),
                    "open" => ("opened", None, None),
                    "click" => ("clicked", None, None),
                    "bounce" => ("failed", Some("The address does not work."), (e["type"].as_str() != Some("blocked")).then_some("The address does not work")),
                    "dropped" => ("failed", Some("SendGrid did not send it (an earlier bounce or opt-out)."), None),
                    "spamreport" => ("opened", None, Some("Marked an email as spam")),
                    "unsubscribe" | "group_unsubscribe" => ("opened", None, Some("Unsubscribed")),
                    _ => continue,
                };
                if rank(to) > rank(&was) {
                    c.execute("UPDATE out_messages SET status = ?2, error = ?3 WHERE id = ?1", params![mid, to, err])?;
                }
                if let Some(w) = why {
                    stop(c, "email", &addr, w)?;
                }
            }
            Ok(())
        })
        .await?;
    state.bus.publish("outreach.blast.changed", json!({}));
    Ok(StatusCode::NO_CONTENT.into_response())
}

fn page(title: &str, body: &str) -> Html<String> {
    Html(format!(
        "<!doctype html><html lang=\"en\"><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><meta name=\"robots\" content=\"noindex\"><title>{title}</title>\
         <style>body{{font:18px/1.5 system-ui,sans-serif;margin:0;min-height:100vh;display:grid;place-items:center;background:#f4f1fb;color:#2b2540}}main{{background:#fff;border-radius:24px;padding:36px;max-width:420px;margin:16px;text-align:center}}\
         h1{{font-size:26px;margin:0 0 8px}}button{{font:600 18px system-ui;border:0;border-radius:14px;padding:14px 24px;background:#5b4bb5;color:#fff;margin-top:12px;cursor:pointer}}</style><main>{body}</main></html>"
    ))
}

/// A page with one button: mail programs open links by themselves, so opening it changes nothing.
async fn unsubscribe_page(State(state): State<AppState>, Path(token): Path<String>) -> Result<Html<String>> {
    let n: i64 = state.db.call(move |c| Ok(c.query_row("SELECT COUNT(*) FROM out_messages WHERE token = ?1", [&token], |r| r.get(0))?)).await?;
    Ok(if n == 0 {
        page("Link not found", "<h1>This link does not work</h1><p>It may be cut off. Try the link in the email again.</p>")
    } else {
        page("Unsubscribe", "<h1>Stop these emails?</h1><p>You will not get any more emails from the campaign's list.</p><form method=\"post\"><button>Unsubscribe</button></form>")
    })
}

async fn unsubscribe(State(state): State<AppState>, Path(token): Path<String>) -> Result<Html<String>> {
    let ok = state
        .db
        .tx(move |c| {
            let addr: Option<String> = c.query_row("SELECT address FROM out_messages WHERE token = ?1 AND channel = 'email'", [&token], |r| r.get(0)).optional()?;
            if let Some(a) = &addr {
                stop(c, "email", a, "Unsubscribed")?;
            }
            Ok(addr.is_some())
        })
        .await?;
    Ok(if ok { page("Unsubscribed", "<h1>Done</h1><p>You will not get any more emails from this list.</p>") } else { page("Link not found", "<h1>This link does not work</h1><p>It may be cut off. Try the link in the email again.</p>") })
}

#[cfg(test)]
mod tests {
    #[test]
    fn stop_words() {
        for s in ["STOP", " stop. ", "Please stop texting me", "take me off your list!", "Unsubscribe", "Don't text me again"] {
            assert!(super::wants_stop(s), "{s}");
        }
        for s in ["When does the bus stop?", "I can't stop by today", "end of month works", "yes"] {
            assert!(!super::wants_stop(s), "{s}");
        }
    }
}
