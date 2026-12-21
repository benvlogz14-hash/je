//! Meta's webhooks: the verification handshake, the signature check (before anything is parsed), storage and
//! de-duplication of every delivery, and turning deliveries into inbound events. Also Meta's data deletion and
//! deauthorize callbacks and the public deletion status page.

use axum::body::Bytes;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{Html, IntoResponse, Response};
use base64::Engine;
use chrono::Duration as CDuration;
use hmac::{Hmac, Mac};
use hq_core::messaging::InboundKind;
use hq_core::prelude::*;
use sha2::Sha256;

use crate::ingest::{self, CommentIn, Incoming};
use crate::store::{self, Channel};

type HmacSha256 = Hmac<Sha256>;

pub const SECRET_META: &str = "channels.meta.app_secret";
pub const SECRET_IG: &str = "channels.instagram.app_secret";

/// Checks `X-Hub-Signature-256: sha256=<hex>` against the raw body, in constant time.
pub fn verify_signature(secret: &str, body: &[u8], header: &str) -> bool {
    let Some(hexsig) = header.trim().strip_prefix("sha256=") else { return false };
    let Ok(sig) = hex::decode(hexsig.trim()) else { return false };
    let Ok(mut mac) = HmacSha256::new_from_slice(secret.as_bytes()) else { return false };
    mac.update(body);
    mac.verify_slice(&sig).is_ok()
}

pub fn sign(secret: &str, body: &[u8]) -> String {
    let mut mac = HmacSha256::new_from_slice(secret.as_bytes()).expect("any key length works");
    mac.update(body);
    format!("sha256={}", hex::encode(mac.finalize().into_bytes()))
}

async fn app_secrets(state: &AppState) -> Vec<String> {
    let mut v = Vec::new();
    for k in [SECRET_META, SECRET_IG] {
        if let Ok(Some(s)) = state.secrets.get(k).await {
            if !s.trim().is_empty() {
                v.push(s);
            }
        }
    }
    v
}

#[derive(Deserialize)]
pub struct Handshake {
    #[serde(rename = "hub.mode")]
    mode: Option<String>,
    #[serde(rename = "hub.verify_token")]
    token: Option<String>,
    #[serde(rename = "hub.challenge")]
    challenge: Option<String>,
}

/// `GET /hooks/meta`: Meta checks the address once, with the verify token shown on the Meta card.
pub async fn verify(State(state): State<AppState>, Query(q): Query<Handshake>) -> Response {
    let expected: Option<String> = state.settings.get("channels.meta.verify_token").await.ok().flatten();
    match (q.mode.as_deref(), q.token, q.challenge, expected) {
        (Some("subscribe"), Some(t), Some(ch), Some(e)) if !e.is_empty() && constant_eq(&t, &e) => {
            let _ = state.settings.set("channels.meta.verified_at", &time::now(), None).await;
            (StatusCode::OK, ch).into_response()
        }
        _ => (StatusCode::FORBIDDEN, "The verify token does not match.").into_response(),
    }
}

fn constant_eq(a: &str, b: &str) -> bool {
    let (a, b) = (a.as_bytes(), b.as_bytes());
    if a.len() != b.len() {
        return false;
    }
    a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// `POST /hooks/meta`: one delivery. Nothing is read until the signature checks out.
pub async fn receive(State(state): State<AppState>, headers: HeaderMap, body: Bytes) -> Response {
    let secrets = app_secrets(&state).await;
    if secrets.is_empty() {
        return (StatusCode::SERVICE_UNAVAILABLE, "Meta is not set up here yet.").into_response();
    }
    let sig = headers.get("x-hub-signature-256").and_then(|v| v.to_str().ok()).unwrap_or("");
    if !secrets.iter().any(|s| verify_signature(s, &body, sig)) {
        tracing::warn!(bytes = body.len(), "a Meta webhook had a missing or wrong signature and was refused");
        return (StatusCode::FORBIDDEN, "Bad signature.").into_response();
    }
    let parsed: Value = match serde_json::from_slice(&body) {
        Ok(v) => v,
        Err(_) => return (StatusCode::BAD_REQUEST, "Not JSON.").into_response(),
    };
    let source = match parsed.get("object").and_then(|v| v.as_str()) {
        Some("instagram") => "instagram",
        Some("page") => "messenger",
        _ => "meta",
    };
    let id = format!("whk_{}", &ids::sha256_hex(&String::from_utf8_lossy(&body))[..40]);
    let raw = String::from_utf8_lossy(&body).to_string();
    let i2 = id.clone();
    let inserted = state
        .db
        .call(move |c| {
            Ok(c.execute(
                "INSERT OR IGNORE INTO msg_webhook_events (id, received_at, source, payload, status) VALUES (?1, ?2, ?3, ?4, 'new')",
                params![i2, time::now(), source, raw],
            )? == 1)
        })
        .await;
    match inserted {
        Ok(true) => {
            let _ = state.settings.set("channels.meta.last_webhook_at", &time::now(), None).await;
            if let Err(e) = state.jobs.enqueue("channels.webhook", json!({ "id": id })).await {
                tracing::warn!(error = %e.reason(), "could not queue a webhook");
            }
        }
        Ok(false) => {} // the same delivery again
        Err(e) => {
            tracing::warn!(error = %e.reason(), "could not store a webhook");
            return (StatusCode::INTERNAL_SERVER_ERROR, "Try again.").into_response();
        }
    }
    (StatusCode::OK, "EVENT_RECEIVED").into_response()
}

fn ts(v: &Value) -> Option<String> {
    let n = v.as_i64()?;
    let ms = if n > 100_000_000_000 { n } else { n * 1000 };
    let t = chrono::DateTime::from_timestamp_millis(ms)?;
    let now = time::now_utc();
    Some(time::fmt(if t > now { now } else { t }))
}

fn s(v: &Value) -> Option<String> {
    match v {
        Value::String(s) if !s.is_empty() => Some(s.clone()),
        Value::Number(n) => Some(n.to_string()),
        _ => None,
    }
}

/// One thing in a delivery.
#[derive(Clone, Debug, PartialEq)]
pub enum Item {
    Messaging { object: String, entry: String, at: String, ev: Value },
    Change { object: String, entry: String, at: String, field: String, value: Value },
}

/// Splits a delivery into its events. Instagram comments arrive in two layouts (inside `changes`, or with `field` and
/// `value` directly on the entry); both are read.
pub fn split(body: &Value) -> Vec<Item> {
    let object = body["object"].as_str().unwrap_or("").to_string();
    let mut out = Vec::new();
    for entry in body["entry"].as_array().cloned().unwrap_or_default() {
        let eid = s(&entry["id"]).unwrap_or_default();
        let eat = ts(&entry["time"]).unwrap_or_else(time::now);
        for list in ["messaging", "standby"] {
            for ev in entry[list].as_array().cloned().unwrap_or_default() {
                let at = ts(&ev["timestamp"]).unwrap_or_else(|| eat.clone());
                out.push(Item::Messaging { object: object.clone(), entry: eid.clone(), at, ev });
            }
        }
        for ch in entry["changes"].as_array().cloned().unwrap_or_default() {
            out.push(Item::Change {
                object: object.clone(), entry: eid.clone(), at: eat.clone(),
                field: ch["field"].as_str().unwrap_or("").to_string(), value: ch["value"].clone(),
            });
        }
        if let (Some(f), true) = (entry["field"].as_str(), entry.get("value").is_some()) {
            out.push(Item::Change { object: object.clone(), entry: eid.clone(), at: eat.clone(), field: f.to_string(), value: entry["value"].clone() });
        }
    }
    out
}

/// What to do with one event, decided without touching the database (so it can be tested on Meta's payloads).
#[derive(Clone, Debug, PartialEq)]
pub enum Action {
    Inbound { from: String, name: Option<String>, username: Option<String>, kind: InboundKind, text: Option<String>, payload: Option<String>, mid: Option<String>, comment: Option<(String, Option<String>, bool)>, referral: Option<String>, attachments: Value },
    Echo { to: String, mid: String, text: Option<String>, app_id: Option<String> },
    Read { from: String, mid: Option<String>, watermark: Option<i64> },
    Delivered { from: String, watermark: Option<i64> },
    Deleted { mid: String },
    Ignore(&'static str),
}

pub fn decide(item: &Item) -> Action {
    match item {
        Item::Messaging { entry, ev, .. } => {
            let from = s(&ev["sender"]["id"]).unwrap_or_default();
            let to = s(&ev["recipient"]["id"]).unwrap_or_default();
            if let Some(m) = ev.get("message") {
                let mid = s(&m["mid"]);
                if m["is_echo"].as_bool() == Some(true) || (&from == entry && !entry.is_empty()) {
                    return match mid {
                        Some(mid) => Action::Echo { to, mid, text: s(&m["text"]), app_id: s(&m["app_id"]) },
                        None => Action::Ignore("echo without an id"),
                    };
                }
                if m["is_deleted"].as_bool() == Some(true) {
                    return mid.map(|mid| Action::Deleted { mid }).unwrap_or(Action::Ignore("deleted without an id"));
                }
                if m["is_self"].as_bool() == Some(true) {
                    return Action::Ignore("a test message sent to the account itself");
                }
                let atts = m.get("attachments").cloned().unwrap_or(Value::Null);
                let has = |t: &str| atts.as_array().map(|a| a.iter().any(|x| x["type"] == t)).unwrap_or(false);
                let mut text = s(&m["text"]);
                if text.is_none() && m["is_unsupported"].as_bool() == Some(true) {
                    text = Some("(They sent something Instagram cannot show here.)".into());
                }
                let referral = s(&m["referral"]["ref"]);
                let (kind, payload) = if let Some(p) = s(&m["quick_reply"]["payload"]) {
                    (InboundKind::QuickReply, Some(p))
                } else if m["reply_to"].get("story").is_some() {
                    (InboundKind::StoryReply, None)
                } else if has("story_mention") {
                    (InboundKind::StoryMention, None)
                } else if referral.is_some() {
                    (InboundKind::Referral, None)
                } else {
                    (InboundKind::Message, None)
                };
                return Action::Inbound { from, name: None, username: None, kind, text, payload, mid, comment: None, referral, attachments: atts };
            }
            if let Some(p) = ev.get("postback") {
                return Action::Inbound {
                    from, name: None, username: None, kind: InboundKind::Postback, text: s(&p["title"]), payload: s(&p["payload"]),
                    mid: s(&p["mid"]), comment: None, referral: s(&p["referral"]["ref"]), attachments: Value::Null,
                };
            }
            if let Some(r) = ev.get("referral") {
                return Action::Inbound {
                    from, name: None, username: None, kind: InboundKind::Referral, text: None, payload: None, mid: None,
                    comment: None, referral: s(&r["ref"]), attachments: Value::Null,
                };
            }
            if let Some(r) = ev.get("read") {
                return Action::Read { from, mid: s(&r["mid"]), watermark: r["watermark"].as_i64() };
            }
            if let Some(d) = ev.get("delivery") {
                return Action::Delivered { from, watermark: d["watermark"].as_i64() };
            }
            if ev.get("reaction").is_some() {
                return Action::Ignore("a reaction");
            }
            Action::Ignore("an event we do not use")
        }
        Item::Change { object, entry, field, value, .. } => {
            if object == "instagram" && (field == "comments" || field == "live_comments") {
                let from = s(&value["from"]["id"]).unwrap_or_default();
                if from.is_empty() || &from == entry {
                    return Action::Ignore("our own comment");
                }
                let Some(cid) = s(&value["id"]) else { return Action::Ignore("comment without an id") };
                return Action::Inbound {
                    from, name: None, username: s(&value["from"]["username"]),
                    kind: if field == "live_comments" { InboundKind::LiveComment } else { InboundKind::Comment },
                    text: s(&value["text"]), payload: None, mid: None,
                    comment: Some((cid, s(&value["media"]["id"]), field == "live_comments")), referral: None, attachments: Value::Null,
                };
            }
            if object == "page" && field == "feed" && value["item"] == "comment" && value["verb"] == "add" {
                let from = s(&value["from"]["id"]).unwrap_or_default();
                if from.is_empty() || &from == entry {
                    return Action::Ignore("the Page's own comment");
                }
                let Some(cid) = s(&value["comment_id"]) else { return Action::Ignore("comment without an id") };
                return Action::Inbound {
                    from, name: s(&value["from"]["name"]), username: None, kind: InboundKind::Comment, text: s(&value["message"]),
                    payload: None, mid: None, comment: Some((cid, s(&value["post_id"]), false)), referral: None, attachments: Value::Null,
                };
            }
            Action::Ignore("a change we do not use")
        }
    }
}

fn kinds_for(object: &str) -> &'static [&'static str] {
    if object == "instagram" { &["instagram"] } else { &["messenger"] }
}

/// The `channels.webhook` job: works through one stored delivery. Safe to run twice (messages and comments are
/// de-duplicated by their ids).
pub async fn webhook_job(state: AppState, job: Job) -> Result<()> {
    let id = job.payload["id"].as_str().unwrap_or_default().to_string();
    let i2 = id.clone();
    let raw: Option<String> = state
        .db
        .call(move |c| Ok(c.query_row("SELECT payload FROM msg_webhook_events WHERE id = ?1", [i2], |r| r.get(0)).optional()?))
        .await?;
    let Some(raw) = raw else { return Ok(()) };
    let body: Value = serde_json::from_str(&raw)?;
    let mut problems = Vec::new();
    let mut used = 0;
    for item in split(&body) {
        let (object, entry, at) = match &item {
            Item::Messaging { object, entry, at, .. } | Item::Change { object, entry, at, .. } => (object.clone(), entry.clone(), at.clone()),
        };
        let action = decide(&item);
        if matches!(action, Action::Ignore(_)) {
            continue;
        }
        let ent = entry.clone();
        let kinds = kinds_for(&object);
        let ch = state.db.call(move |c| store::channel_by_external(c, kinds, &ent)).await?;
        let Some(ch) = ch else {
            problems.push(format!("No connected account matches {entry}."));
            continue;
        };
        used += 1;
        if let Err(e) = apply(&state, &ch, action, &at).await {
            problems.push(e.reason());
        }
    }
    let (status, err) = if problems.is_empty() {
        (if used == 0 { "ignored" } else { "done" }, None)
    } else {
        ("failed", Some(problems.join(" ")))
    };
    state
        .db
        .call(move |c| {
            c.execute("UPDATE msg_webhook_events SET status = ?2, error = ?3 WHERE id = ?1", params![id, status, err])?;
            Ok(())
        })
        .await?;
    Ok(())
}

pub async fn apply(state: &AppState, ch: &Channel, action: Action, at: &str) -> Result<()> {
    match action {
        Action::Inbound { from, name, username, kind, text, payload, mid, comment, referral, attachments } => {
            ingest::receive(state, Incoming {
                channel: ch.clone(), from_external: from, from_name: name, from_username: username, kind, text, payload,
                external_mid: mid, comment: comment.map(|(id, post, live)| CommentIn { id, post, live }), referral, attachments,
                at: at.to_string(),
            })
            .await?;
        }
        Action::Echo { to, mid, text, app_id } => {
            let ours: Option<String> = state.settings.get("channels.meta.app_id").await?;
            if app_id.is_some() && app_id == ours {
                return Ok(()); // sent by Campaign HQ itself
            }
            // Our own sends can echo back before Meta's answer to the send arrives: look again shortly.
            state
                .jobs
                .enqueue_at(
                    "channels.echo",
                    json!({ "channel_id": ch.id, "to": to, "mid": mid, "text": text, "at": at }),
                    time::now_utc() + CDuration::seconds(20),
                )
                .await?;
        }
        Action::Read { from, mid, watermark } => {
            ingest::mark_read(state, ch, &from, mid, watermark, "read").await?;
        }
        Action::Delivered { from, watermark } => {
            ingest::mark_read(state, ch, &from, None, watermark, "delivered").await?;
        }
        Action::Deleted { mid } => ingest::mark_deleted(state, ch, &mid).await?,
        Action::Ignore(_) => {}
    }
    Ok(())
}

/// The `channels.echo` job.
pub async fn echo_job(state: AppState, job: Job) -> Result<()> {
    let p = job.payload.clone();
    let chid = p["channel_id"].as_str().unwrap_or_default().to_string();
    let ch = state.db.call(move |c| store::channel(c, &chid)).await?;
    let Some(ch) = ch else { return Ok(()) };
    ingest::record_echo(
        &state,
        &ch,
        p["to"].as_str().unwrap_or_default(),
        p["mid"].as_str().unwrap_or_default(),
        p["text"].as_str().map(|s| s.to_string()),
        p["at"].as_str().unwrap_or(&time::now()),
    )
    .await?;
    Ok(())
}

// ---------------------------------------------------------------------------------------------------------------
// Data deletion and deauthorize

/// Reads Meta's `signed_request` (`<sig>.<payload>`, both base64url): the payload's HMAC-SHA256 must match.
pub fn parse_signed_request(sr: &str, secrets: &[String]) -> Option<Value> {
    let (sig, payload) = sr.trim().split_once('.')?;
    let engine = base64::engine::general_purpose::URL_SAFE_NO_PAD;
    let sig = engine.decode(sig.trim_end_matches('=')).ok()?;
    let ok = secrets.iter().any(|s| {
        let Ok(mut mac) = HmacSha256::new_from_slice(s.as_bytes()) else { return false };
        mac.update(payload.as_bytes());
        mac.verify_slice(&sig).is_ok()
    });
    if !ok {
        return None;
    }
    let data = engine.decode(payload.trim_end_matches('=')).ok()?;
    let v: Value = serde_json::from_slice(&data).ok()?;
    if v["algorithm"].as_str().map(|a| a.eq_ignore_ascii_case("HMAC-SHA256")) == Some(false) {
        return None;
    }
    Some(v)
}

fn form_value(body: &[u8], key: &str) -> Option<String> {
    let text = std::str::from_utf8(body).ok()?;
    text.split('&').find_map(|pair| {
        let (k, v) = pair.split_once('=')?;
        if k == key {
            urlencoding::decode(&v.replace('+', " ")).ok().map(|s| s.into_owned())
        } else {
            None
        }
    })
}

/// `POST /hooks/meta/data-deletion`: a person asked Meta to have their data deleted.
pub async fn data_deletion(State(state): State<AppState>, body: Bytes) -> Response {
    let secrets = app_secrets(&state).await;
    let Some(sr) = form_value(&body, "signed_request") else {
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": "signed_request is missing" }))).into_response();
    };
    let Some(data) = parse_signed_request(&sr, &secrets) else {
        return (StatusCode::FORBIDDEN, Json(json!({ "error": "The signature does not match." }))).into_response();
    };
    let Some(user) = s(&data["user_id"]) else {
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": "user_id is missing" }))).into_response();
    };
    let code = ids::short_code(10).to_uppercase();
    let (c2, u2) = (code.clone(), user.clone());
    let res = state
        .db
        .tx(move |tx| {
            let people: i64 = db::one(tx, "SELECT COUNT(*) FROM msg_contacts WHERE external_id = ?1", [u2.as_str()])?;
            let messages: i64 = db::one(
                tx,
                "SELECT COUNT(*) FROM msg_messages WHERE contact_id IN (SELECT id FROM msg_contacts WHERE external_id = ?1)",
                [u2.as_str()],
            )?;
            tx.execute("DELETE FROM channels_log WHERE contact_id IN (SELECT id FROM msg_contacts WHERE external_id = ?1)", [u2.as_str()])?;
            tx.execute("DELETE FROM msg_comments WHERE from_external_id = ?1", [u2.as_str()])?;
            tx.execute("DELETE FROM msg_contacts WHERE external_id = ?1", [u2.as_str()])?;
            let pattern = format!("%\"{}\"%", u2.replace('%', "").replace('_', "\\_"));
            tx.execute("DELETE FROM msg_webhook_events WHERE payload LIKE ?1 ESCAPE '\\'", [pattern])?;
            let (status, summary) = if people > 0 {
                ("done", format!("We deleted {people} contact record{} and {messages} message{} that came from Meta about you.", if people == 1 { "" } else { "s" }, if messages == 1 { "" } else { "s" }))
            } else {
                ("nothing_found", "We looked and held no messages or contact details from Meta about you.".to_string())
            };
            tx.execute(
                "INSERT INTO channels_deletions (code, external_user, status, summary, requested_at, done_at) VALUES (?1, ?2, ?3, ?4, ?5, ?5)",
                params![c2, ids::sha256_hex(&u2), status, summary, time::now()],
            )?;
            Ok(people)
        })
        .await;
    match res {
        Ok(people) => {
            let _ = audit::log(&state, None, "channels.data.deleted", &format!("Meta asked us to delete a person's data; {people} contact record{} deleted", if people == 1 { " was" } else { "s were" }), None, json!({})).await;
            let url = state.cfg.url(&format!("/legal/deletion-status?code={code}"));
            Json(json!({ "url": url, "confirmation_code": code })).into_response()
        }
        Err(e) => {
            tracing::warn!(error = %e.reason(), "data deletion failed");
            (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": "Try again." }))).into_response()
        }
    }
}

/// `POST /hooks/meta/deauthorize`: someone removed the app from their Facebook or Instagram account.
pub async fn deauthorize(State(state): State<AppState>, body: Bytes) -> Response {
    let secrets = app_secrets(&state).await;
    let Some(data) = form_value(&body, "signed_request").and_then(|sr| parse_signed_request(&sr, &secrets)) else {
        return (StatusCode::FORBIDDEN, "The signature does not match.").into_response();
    };
    let user = s(&data["user_id"]).unwrap_or_default();
    let u2 = user.clone();
    let affected: Vec<(String, String)> = match state
        .db
        .call(move |c| {
            let all = store::channels(c)?;
            let mut hit = Vec::new();
            for ch in all {
                if !u2.is_empty() && (ch.cfg_str("meta_user_id").as_deref() == Some(u2.as_str()) || ch.external_id.as_deref() == Some(u2.as_str())) {
                    store::set_status(c, &ch.id, "disconnected", Some("The account owner removed the app from their Meta account. Connect it again to keep messaging."))?;
                    hit.push((ch.id.clone(), ch.name.clone()));
                }
            }
            Ok(hit)
        })
        .await
    {
        Ok(v) => v,
        Err(_) => return (StatusCode::INTERNAL_SERVER_ERROR, "Try again.").into_response(),
    };
    for (id, name) in &affected {
        let _ = state.secrets.delete(&format!("channel.{id}.token")).await;
        let mut n = notify::Notice::new(notify::To::Role(Role::Admin), "connection", &format!("{name} was disconnected"));
        n.body = Some("The account owner removed the app in their Meta settings. Connect it again under Settings, Connections.".into());
        n.route = Some("/settings/connections/meta".into());
        n.tone = Some("bad".into());
        let _ = notify::send(&state, n).await;
        let _ = audit::log(&state, None, "channels.channel.deauthorized", &format!("Meta disconnected {name} because the owner removed the app"), Some(("channel", id)), json!({})).await;
    }
    if !affected.is_empty() {
        state.bus.publish("settings.changed", json!({ "key": "channels.status" }));
    }
    (StatusCode::OK, Json(json!({ "ok": true }))).into_response()
}

pub fn escape(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;").replace('\'', "&#39;")
}

#[derive(Deserialize)]
pub struct CodeQ {
    code: Option<String>,
}

/// `GET /legal/deletion-status?code=`: the page Meta links people to.
pub async fn deletion_status(State(state): State<AppState>, Query(q): Query<CodeQ>) -> Html<String> {
    let code = q.code.unwrap_or_default().trim().to_uppercase();
    let c2 = code.clone();
    let row: Option<(String, String, String)> = if code.is_empty() || code.len() > 40 {
        None
    } else {
        state
            .db
            .call(move |c| {
                Ok(c.query_row(
                    "SELECT status, summary, requested_at FROM channels_deletions WHERE code = ?1",
                    [c2],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .optional()?)
            })
            .await
            .ok()
            .flatten()
    };
    let campaign = Campaign::load(&state).await.map(|c| c.name).unwrap_or_default();
    let who = if campaign.trim().is_empty() { "This campaign".to_string() } else { campaign };
    let body = match row {
        Some((_, summary, at)) => format!(
            "<h1>Your data deletion request</h1><p>Confirmation code: <strong>{}</strong></p><p>Status: complete.</p><p>{}</p><p>Received {}.</p>",
            escape(&code), escape(&summary), escape(&at.replace('T', " ").replace('Z', " UTC"))
        ),
        None => "<h1>Data deletion request</h1><p>We could not find a request with that confirmation code. Check the code Meta gave you, or write to the campaign and we will help.</p>".to_string(),
    };
    Html(format!(
        "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>Data deletion status</title>\
<style>body{{font:17px/1.5 -apple-system,system-ui,sans-serif;max-width:640px;margin:48px auto;padding:0 20px;color:#1d1d1f;background:#fbfaf7}}h1{{font-size:26px}}p.small{{color:#6e6e73;font-size:14px}}</style></head>\
<body>{body}<p class=\"small\">{} keeps messages from Instagram and Facebook only to answer them. Deleted data cannot be recovered.</p></body></html>",
        escape(&who)
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn signatures() {
        let body = br#"{"object":"instagram"}"#;
        let sig = sign("s3cret", body);
        assert!(verify_signature("s3cret", body, &sig));
        assert!(!verify_signature("s3cret", br#"{"object":"instagrAm"}"#, &sig));
        assert!(!verify_signature("other", body, &sig));
        assert!(!verify_signature("s3cret", body, "sha1=abc"));
        assert!(!verify_signature("s3cret", body, ""));
    }

    #[test]
    fn signed_request_round_trip() {
        let e = base64::engine::general_purpose::URL_SAFE_NO_PAD;
        let payload = e.encode(br#"{"algorithm":"HMAC-SHA256","issued_at":1,"user_id":"218471"}"#);
        let mut mac = HmacSha256::new_from_slice(b"appsecret").unwrap();
        mac.update(payload.as_bytes());
        let sig = e.encode(mac.finalize().into_bytes());
        let v = parse_signed_request(&format!("{sig}.{payload}"), &["appsecret".into()]).unwrap();
        assert_eq!(v["user_id"], "218471");
        assert!(parse_signed_request(&format!("{sig}.{payload}"), &["nope".into()]).is_none());
        assert!(parse_signed_request("garbage", &["appsecret".into()]).is_none());
    }

    #[test]
    fn reads_both_comment_layouts_and_messages() {
        let a = json!({ "object": "instagram", "entry": [{ "id": "17841", "time": 1700000000,
            "changes": [{ "field": "comments", "value": { "id": "c1", "from": { "id": "u1", "username": "sam" }, "text": "VOTE", "media": { "id": "m1", "media_product_type": "FEED" } } }] }] });
        let b = json!({ "object": "instagram", "entry": [{ "id": "17841", "time": 1700000000,
            "field": "comments", "value": { "id": "c1", "from": { "id": "u1", "username": "sam" }, "text": "VOTE", "media": { "id": "m1" } } }] });
        for body in [a, b] {
            let items = split(&body);
            assert_eq!(items.len(), 1);
            match decide(&items[0]) {
                Action::Inbound { kind, comment, username, .. } => {
                    assert_eq!(kind, InboundKind::Comment);
                    assert_eq!(comment.unwrap().0, "c1");
                    assert_eq!(username.as_deref(), Some("sam"));
                }
                other => panic!("{other:?}"),
            }
        }
        let m = json!({ "object": "instagram", "entry": [{ "id": "17841", "time": 1700000000000i64, "messaging": [
            { "sender": { "id": "u1" }, "recipient": { "id": "17841" }, "timestamp": 1700000000000i64, "message": { "mid": "m.1", "text": "Yes", "quick_reply": { "payload": "YES" } } },
            { "sender": { "id": "u1" }, "recipient": { "id": "17841" }, "timestamp": 1700000000000i64, "message": { "mid": "m.2", "text": "Love it", "reply_to": { "story": { "id": "s1", "url": "https://x" } } } },
            { "sender": { "id": "u1" }, "recipient": { "id": "17841" }, "timestamp": 1700000000000i64, "message": { "mid": "m.3", "attachments": [{ "type": "story_mention", "payload": { "url": "https://x" } }] } },
            { "sender": { "id": "17841" }, "recipient": { "id": "u1" }, "timestamp": 1700000000000i64, "message": { "mid": "m.4", "text": "From the app", "is_echo": true } },
            { "sender": { "id": "u1" }, "recipient": { "id": "17841" }, "timestamp": 1700000000000i64, "message": { "mid": "m.5", "is_deleted": true } },
            { "sender": { "id": "u1" }, "recipient": { "id": "17841" }, "timestamp": 1700000000000i64, "postback": { "mid": "m.6", "title": "Volunteer", "payload": "VOL" } },
            { "sender": { "id": "u1" }, "recipient": { "id": "17841" }, "timestamp": 1700000000000i64, "referral": { "ref": "rally", "source": "https://ig.me/m/x", "type": "OPEN_THREAD" } },
            { "sender": { "id": "u1" }, "recipient": { "id": "17841" }, "timestamp": 1700000000000i64, "read": { "mid": "m.9" } }
        ] }] });
        let acts: Vec<Action> = split(&m).iter().map(decide).collect();
        assert!(matches!(&acts[0], Action::Inbound { kind: InboundKind::QuickReply, payload: Some(p), .. } if p == "YES"));
        assert!(matches!(&acts[1], Action::Inbound { kind: InboundKind::StoryReply, .. }));
        assert!(matches!(&acts[2], Action::Inbound { kind: InboundKind::StoryMention, .. }));
        assert!(matches!(&acts[3], Action::Echo { to, .. } if to == "u1"));
        assert!(matches!(&acts[4], Action::Deleted { .. }));
        assert!(matches!(&acts[5], Action::Inbound { kind: InboundKind::Postback, payload: Some(p), .. } if p == "VOL"));
        assert!(matches!(&acts[6], Action::Inbound { kind: InboundKind::Referral, referral: Some(r), .. } if r == "rally"));
        assert!(matches!(&acts[7], Action::Read { .. }));
        let feed = json!({ "object": "page", "entry": [{ "id": "p1", "time": 1700000000, "changes": [{ "field": "feed", "value": {
            "item": "comment", "verb": "add", "comment_id": "p1_c9", "post_id": "p1_9", "message": "Count me in", "from": { "id": "u7", "name": "Ava T" } } }] }] });
        assert!(matches!(decide(&split(&feed)[0]), Action::Inbound { kind: InboundKind::Comment, name: Some(n), .. } if n == "Ava T"));
        assert!(escape("<b>&'\"").contains("&lt;b&gt;&amp;&#39;&quot;"));
    }
}
