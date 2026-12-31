//! A stand-in for OpenFEC, Mobilize, Action Network, Slack's incoming webhooks and Twilio, so the connectors can be
//! tested with no real account and no internet. It answers like the documentation says the real services do.
//!
//! Keys decide the answer: one containing `bad` is refused, `slow` never answers in time, `flaky` works once and is
//! refused after that; anything else is accepted. Started by the tests, and by the server in dev mode when
//! `HQ_CONNECTIONS_STANDIN=1` (the browser tests); it then points every connector at itself.

use std::collections::BTreeMap;
use std::sync::{Mutex, OnceLock, RwLock};

use axum::extract::{Path as APath, Query as AQuery};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use hq_core::http;
use serde_json::{json, Value};

static OVERRIDES: OnceLock<RwLock<BTreeMap<String, String>>> = OnceLock::new();
static BASE: OnceLock<String> = OnceLock::new();
static SENT: Mutex<Vec<String>> = Mutex::new(Vec::new());
static SEEN: Mutex<Vec<String>> = Mutex::new(Vec::new());

pub const NAMES: &[&str] = &["OPENFEC", "MOBILIZE_API", "ACTION_NETWORK", "SLACK_HOOKS", "TWILIO_API", "TWILIO_LOOKUP", "SENDGRID_API"];

/// The base address for a service: the stand-in when one was started in this program, else `HQ_URL_<NAME>`, else the
/// real address.
pub fn base(name: &str, default: &str) -> String {
    if let Some(m) = OVERRIDES.get() {
        if let Some(v) = m.read().unwrap().get(name) {
            return v.clone();
        }
    }
    http::endpoint(name, default)
}

/// Points one more service at a stand-in (used by the Slack app's own stand-in in `hq-slack`).
pub fn point(name: &str, base: &str) {
    OVERRIDES.get_or_init(|| RwLock::new(BTreeMap::new())).write().unwrap().insert(name.to_string(), base.to_string());
}

/// Whether the stand-ins answer instead of the real services.
pub fn active() -> bool {
    OVERRIDES.get().is_some()
}

/// What the stand-in Slack received, oldest first.
pub fn slack_sent() -> Vec<String> {
    SENT.lock().unwrap().clone()
}

/// Starts the stand-in once (in its own thread, so it outlives any one test) and points every connector at it.
/// Returns its address.
pub fn start() -> String {
    BASE.get_or_init(|| {
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let rt = tokio::runtime::Builder::new_multi_thread().worker_threads(2).enable_all().build().expect("runtime");
            rt.block_on(async move {
                let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.expect("bind");
                let addr = l.local_addr().expect("addr");
                tx.send(format!("http://{addr}")).ok();
                axum::serve(l, router()).await.ok();
            });
        });
        let base = rx.recv().expect("the stand-in started");
        let m = OVERRIDES.get_or_init(|| RwLock::new(BTreeMap::new()));
        let mut w = m.write().unwrap();
        for n in NAMES {
            w.insert(n.to_string(), base.clone());
        }
        base
    })
    .clone()
}

#[derive(PartialEq)]
enum Mode {
    Ok,
    Bad,
    Slow,
}

async fn mode(key: &str) -> Mode {
    if key.contains("slow") {
        tokio::time::sleep(std::time::Duration::from_secs(60)).await;
        return Mode::Slow;
    }
    if key.contains("bad") || key.is_empty() {
        return Mode::Bad;
    }
    if key.contains("flaky") {
        let mut seen = SEEN.lock().unwrap();
        if seen.iter().any(|k| k == key) {
            return Mode::Bad;
        }
        seen.push(key.to_string());
    }
    Mode::Ok
}

fn router() -> Router {
    Router::new()
        .route("/v1/candidates/search/", get(fec))
        .route("/v1/candidates/totals/", get(fec_totals))
        .route("/v1/organizations/{org}/events", get(mobilize))
        .route("/api/v2/people", get(action_network))
        .route("/v1/organizations/{org}/attendances", get(attendances))
        .route("/services/{*rest}", post(slack))
        .route("/2010-04-01/Accounts/{sid}", get(twilio))
        .route("/2010-04-01/Accounts/{sid}/Messages.json", get(twilio_list).post(twilio_send))
        .route("/2010-04-01/Accounts/{sid}/Messages/{message}", get(twilio_message))
        .route("/v3/suppression/{list}", get(sendgrid_suppressed))
        .route("/v2/PhoneNumbers/{number}", get(twilio_lookup))
        .route("/v3/scopes", get(sendgrid_scopes))
        .route("/v3/mail/send", post(sendgrid_send))
}

async fn fec(AQuery(q): AQuery<BTreeMap<String, String>>) -> Response {
    let key = q.get("api_key").cloned().unwrap_or_default();
    if mode(&key).await != Mode::Ok {
        return (StatusCode::FORBIDDEN, Json(json!({ "error": { "code": "API_KEY_INVALID", "message": "An invalid api_key was supplied." } }))).into_response();
    }
    Json(json!({ "results": [{ "name": "SMITH, SAMPLE", "candidate_id": "H0XX00000" }], "pagination": { "count": 42, "page": 1, "per_page": 1 } })).into_response()
}

async fn fec_totals(AQuery(q): AQuery<BTreeMap<String, String>>) -> Response {
    if mode(&q.get("api_key").cloned().unwrap_or_default()).await != Mode::Ok {
        return (StatusCode::FORBIDDEN, Json(json!({ "error": { "code": "API_KEY_INVALID" } }))).into_response();
    }
    if q.get("q").is_some_and(|x| x.contains("nobody")) {
        return Json(json!({ "results": [], "pagination": { "count": 0 } })).into_response();
    }
    Json(json!({ "results": [{ "name": "SMITH, SAMPLE", "candidate_id": "H0XX00000", "party_full": "SAMPLE PARTY", "office_full": "House", "state": "CO",
        "district": "01", "cycle": 2026, "receipts": 125000.5, "disbursements": 90000.0, "cash_on_hand_end_period": 35000.5 }], "pagination": { "count": 1 } }))
    .into_response()
}

fn bearer(h: &HeaderMap) -> String {
    h.get("authorization").and_then(|v| v.to_str().ok()).and_then(|v| v.strip_prefix("Bearer ")).unwrap_or("").to_string()
}

async fn mobilize(APath(org): APath<String>, h: HeaderMap) -> Response {
    if mode(&bearer(&h)).await != Mode::Ok {
        return (StatusCode::FORBIDDEN, Json(json!({ "error": { "detail": "Invalid token." } }))).into_response();
    }
    if org == "404" {
        return (StatusCode::NOT_FOUND, Json(json!({ "error": { "detail": "Not found." } }))).into_response();
    }
    let soon = chrono::Utc::now().timestamp() + 3 * 86_400;
    Json(json!({
        "count": 2, "next": null, "previous": null,
        "data": [
            { "id": 101, "title": "Sample canvass kickoff", "browser_url": "https://www.mobilize.us/sample/event/101/",
              "timeslots": [{ "start_date": soon, "end_date": soon + 7200 }], "location": { "venue": "Sample community hall", "locality": "Sampletown" } },
            { "id": 102, "title": "Sample phone bank", "browser_url": "https://www.mobilize.us/sample/event/102/",
              "timeslots": [{ "start_date": soon + 86_400, "end_date": soon + 93_600 }], "location": { "venue": "", "locality": "" } },
        ]
    }))
    .into_response()
}

/// People the stand-in holds, by key, shaped like each service's own records. A key with none gets two made-up ones.
/// A key containing `busy` is told to slow down after the first page.
static HELD: Mutex<Vec<(String, Value)>> = Mutex::new(Vec::new());

pub fn holds(key: &str, record: Value) {
    HELD.lock().unwrap().push((key.to_string(), record));
}

/// Two records a page, so paging is always exercised. `Err` is "slow down".
fn held(key: &str, page: usize, sample: fn() -> Vec<Value>) -> Result<(Vec<Value>, usize), Response> {
    if key.contains("busy") && page > 1 {
        return Err((StatusCode::TOO_MANY_REQUESTS, Json(json!({ "error": "Too many requests" }))).into_response());
    }
    let mut all: Vec<Value> = HELD.lock().unwrap().iter().filter(|x| x.0 == key).map(|x| x.1.clone()).collect();
    if all.is_empty() {
        all = sample();
    }
    let n = all.len();
    Ok((all.into_iter().skip((page.max(1) - 1) * 2).take(2).collect(), n))
}

fn an_sample() -> Vec<Value> {
    vec![
        json!({ "identifiers": ["action_network:s1"], "given_name": "Dana", "family_name": "Example", "email_addresses": [{ "primary": true, "address": "dana@example.org", "status": "subscribed" }] }),
        json!({ "identifiers": ["action_network:s2"], "given_name": "Lee", "family_name": "Example", "email_addresses": [{ "primary": true, "address": "lee@example.org", "status": "unsubscribed" }] }),
    ]
}

async fn action_network(h: HeaderMap, AQuery(q): AQuery<BTreeMap<String, String>>) -> Response {
    let key = h.get("osdi-api-token").and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
    if mode(&key).await != Mode::Ok {
        return (StatusCode::UNAUTHORIZED, Json(json!({ "error": "API Key invalid or not present" }))).into_response();
    }
    let page: usize = q.get("page").and_then(|v| v.parse().ok()).unwrap_or(1);
    // Asked for changes only: the stand-in has none.
    if q.contains_key("filter") {
        return Json(json!({ "_embedded": { "osdi:people": [] } })).into_response();
    }
    match held(&key, page, an_sample) {
        Ok((rows, _)) => Json(json!({ "page": page, "_embedded": { "osdi:people": rows } })).into_response(),
        Err(r) => r,
    }
}

fn mobilize_sample() -> Vec<Value> {
    vec![
        json!({ "status": "REGISTERED", "event": { "title": "Sample canvass kickoff" }, "person": { "user_id": 1, "given_name": "Sam", "family_name": "Example",
            "email_addresses": [{ "primary": true, "address": "sam@example.org" }], "phone_numbers": [{ "primary": true, "number": "3035550101" }], "sms_opt_in_status": "OPT_IN" } }),
        json!({ "status": "REGISTERED", "event": { "title": "Sample phone bank" }, "person": { "user_id": 2, "given_name": "Kim", "family_name": "Example",
            "email_addresses": [{ "primary": true, "address": "kim@example.org" }], "phone_numbers": [{ "primary": true, "number": "3035550102" }], "sms_opt_in_status": "UNSPECIFIED" } }),
    ]
}

async fn attendances(APath(org): APath<String>, h: HeaderMap, AQuery(q): AQuery<BTreeMap<String, String>>) -> Response {
    let key = bearer(&h);
    if mode(&key).await != Mode::Ok {
        return (StatusCode::FORBIDDEN, Json(json!({ "error": { "detail": "Invalid token." } }))).into_response();
    }
    if q.contains_key("updated_since") {
        return Json(json!({ "count": 0, "next": null, "data": [] })).into_response();
    }
    let page: usize = q.get("cursor").and_then(|v| v.parse().ok()).unwrap_or(1);
    let host = h.get("host").and_then(|v| v.to_str().ok()).unwrap_or("");
    match held(&key, page, mobilize_sample) {
        Ok((rows, n)) => {
            let next = (page * 2 < n).then(|| format!("http://{host}/v1/organizations/{org}/attendances?cursor={}", page + 1));
            Json(json!({ "count": n, "next": next, "data": rows })).into_response()
        }
        Err(r) => r,
    }
}

async fn slack(APath(rest): APath<String>, Json(b): Json<Value>) -> Response {
    if mode(&rest).await != Mode::Ok {
        return (StatusCode::NOT_FOUND, "no_service").into_response();
    }
    SENT.lock().unwrap().push(b["text"].as_str().unwrap_or("").to_string());
    (StatusCode::OK, "ok").into_response()
}

/// What the stand-in Twilio and SendGrid were asked to send, oldest first.
pub fn messages_sent() -> Vec<Value> {
    MESSAGES.lock().unwrap().clone()
}

static MESSAGES: Mutex<Vec<Value>> = Mutex::new(Vec::new());

/// Numbers ending in 0199 have opted out at Twilio, 0198 can't get texts.
async fn twilio_send(h: HeaderMap, body: String) -> Response {
    let auth = h.get("authorization").and_then(|v| v.to_str().ok()).and_then(|v| v.strip_prefix("Basic ")).unwrap_or("");
    let token = base64_lite::decode(auth).split_once(':').map(|x| x.1.to_string()).unwrap_or_default();
    if mode(&token).await != Mode::Ok {
        return (StatusCode::UNAUTHORIZED, Json(json!({ "code": 20003, "message": "Authenticate" }))).into_response();
    }
    let f: BTreeMap<String, String> = reqwest::Url::parse(&format!("http://x/?{body}")).map(|u| u.query_pairs().into_owned().collect()).unwrap_or_default();
    let to = f.get("To").cloned().unwrap_or_default();
    if to.ends_with("0199") {
        return (StatusCode::BAD_REQUEST, Json(json!({ "code": 21610, "message": "Attempt to send to unsubscribed recipient" }))).into_response();
    }
    if to.ends_with("0198") {
        return (StatusCode::BAD_REQUEST, Json(json!({ "code": 21614, "message": "not a mobile number" }))).into_response();
    }
    let mut m = MESSAGES.lock().unwrap();
    m.push(json!({ "via": "twilio", "form": f }));
    (StatusCode::CREATED, Json(json!({ "sid": format!("SM{:032}", m.len()), "status": "queued" }))).into_response()
}

/// Numbers ending in 0197 or 0198 are landlines, 0196 internet numbers, the rest mobiles.
async fn twilio_lookup(APath(n): APath<String>, h: HeaderMap) -> Response {
    let auth = h.get("authorization").and_then(|v| v.to_str().ok()).and_then(|v| v.strip_prefix("Basic ")).unwrap_or("");
    let token = base64_lite::decode(auth).split_once(':').map(|x| x.1.to_string()).unwrap_or_default();
    if mode(&token).await != Mode::Ok {
        return (StatusCode::UNAUTHORIZED, Json(json!({ "code": 20003 }))).into_response();
    }
    let kind = match &n[n.len().saturating_sub(4)..] {
        "0197" | "0198" => "landline",
        "0196" => "nonFixedVoip",
        _ => "mobile",
    };
    Json(json!({ "phone_number": n, "valid": true, "line_type_intelligence": { "type": kind, "carrier_name": "Sample Wireless", "error_code": null } })).into_response()
}

async fn sendgrid_scopes(h: HeaderMap) -> Response {
    if mode(&bearer(&h)).await != Mode::Ok {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    Json(json!({ "scopes": ["mail.send"] })).into_response()
}

async fn sendgrid_send(h: HeaderMap, Json(b): Json<Value>) -> Response {
    if mode(&bearer(&h)).await != Mode::Ok {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    let mut m = MESSAGES.lock().unwrap();
    m.push(json!({ "via": "sendgrid", "mail": b }));
    (StatusCode::ACCEPTED, [("x-message-id", format!("sg{}", m.len()))], "").into_response()
}

async fn twilio(APath(sid): APath<String>, h: HeaderMap) -> Response {
    use base64_lite::decode;
    let auth = h.get("authorization").and_then(|v| v.to_str().ok()).and_then(|v| v.strip_prefix("Basic ")).unwrap_or("");
    let pair = decode(auth);
    let token = pair.split_once(':').map(|x| x.1.to_string()).unwrap_or_default();
    if mode(&token).await != Mode::Ok {
        return (StatusCode::UNAUTHORIZED, Json(json!({ "code": 20003, "message": "Authenticate" }))).into_response();
    }
    if sid.trim_end_matches(".json").ends_with("404") {
        return (StatusCode::NOT_FOUND, Json(json!({ "code": 20404, "message": "The requested resource was not found" }))).into_response();
    }
    Json(json!({ "sid": sid.trim_end_matches(".json"), "friendly_name": "Sample campaign account", "status": "active" })).into_response()
}

/// Texts the stand-in Twilio holds, by account id, and SendGrid's opt-outs, by key.
static TEXTS: Mutex<Vec<(String, Value)>> = Mutex::new(Vec::new());
static SUPPRESSED: Mutex<Vec<(String, String, Value)>> = Mutex::new(Vec::new());

/// Adds a text, shaped like Twilio's Message resource, to one account.
pub fn twilio_holds(account: &str, message: Value) {
    TEXTS.lock().unwrap().push((account.to_string(), message));
}

/// Adds an address to `unsubscribes`, `bounces` or `spam_reports` for one key.
pub fn sendgrid_holds(key: &str, list: &str, email: &str) {
    SUPPRESSED.lock().unwrap().push((key.to_string(), list.to_string(), json!({ "email": email, "created": chrono::Utc::now().timestamp() })));
}

async fn twilio_refused(h: &HeaderMap) -> Option<Response> {
    let auth = h.get("authorization").and_then(|v| v.to_str().ok()).and_then(|v| v.strip_prefix("Basic ")).unwrap_or("");
    let token = base64_lite::decode(auth).split_once(':').map(|x| x.1.to_string()).unwrap_or_default();
    (mode(&token).await != Mode::Ok).then(|| (StatusCode::UNAUTHORIZED, Json(json!({ "code": 20003, "message": "Authenticate" }))).into_response())
}

/// Newest first and in pages, with `next_page_uri`, as Twilio does. The date filter is left to the caller.
async fn twilio_list(APath(sid): APath<String>, AQuery(q): AQuery<BTreeMap<String, String>>, h: HeaderMap) -> Response {
    if let Some(r) = twilio_refused(&h).await {
        return r;
    }
    let num = |k: &str, d: usize| q.get(k).and_then(|v| v.parse().ok()).unwrap_or(d);
    let (size, page) = (num("PageSize", 50), num("Page", 0));
    let all: Vec<Value> = TEXTS.lock().unwrap().iter().rev().filter(|(a, m)| *a == sid && q.get("To").is_none_or(|t| m["to"] == t.as_str())).map(|x| x.1.clone()).collect();
    let next = ((page + 1) * size < all.len()).then(|| {
        let to = q.get("To").map(|t| format!("&To={}", t.replace('+', "%2B"))).unwrap_or_default();
        format!("/2010-04-01/Accounts/{sid}/Messages.json?PageSize={size}&Page={}{to}", page + 1)
    });
    Json(json!({ "messages": all.into_iter().skip(page * size).take(size).collect::<Vec<_>>(), "next_page_uri": next })).into_response()
}

async fn twilio_message(APath((sid, message)): APath<(String, String)>, h: HeaderMap) -> Response {
    if let Some(r) = twilio_refused(&h).await {
        return r;
    }
    let id = message.trim_end_matches(".json");
    match TEXTS.lock().unwrap().iter().find(|(a, m)| *a == sid && m["sid"] == id) {
        Some((_, m)) => Json(m.clone()).into_response(),
        None => (StatusCode::NOT_FOUND, Json(json!({ "code": 20404 }))).into_response(),
    }
}

/// A key containing `noperm` may send but not read opt-outs.
async fn sendgrid_suppressed(APath(list): APath<String>, AQuery(q): AQuery<BTreeMap<String, String>>, h: HeaderMap) -> Response {
    let key = bearer(&h);
    if mode(&key).await != Mode::Ok {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    if key.contains("noperm") {
        return (StatusCode::FORBIDDEN, Json(json!({ "errors": [{ "message": "access forbidden" }] }))).into_response();
    }
    let since: i64 = q.get("start_time").and_then(|v| v.parse().ok()).unwrap_or(0);
    let offset: usize = q.get("offset").and_then(|v| v.parse().ok()).unwrap_or(0);
    let limit: usize = q.get("limit").and_then(|v| v.parse().ok()).unwrap_or(500);
    let rows: Vec<Value> = SUPPRESSED.lock().unwrap().iter().filter(|(k, l, v)| *k == key && *l == list && v["created"].as_i64() >= Some(since)).skip(offset).take(limit).map(|x| x.2.clone()).collect();
    Json(rows).into_response()
}

/// Enough base64 to read a Basic sign-in in the stand-in (keeps the crate free of another dependency).
mod base64_lite {
    pub fn decode(s: &str) -> String {
        const A: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        let mut out = Vec::new();
        let (mut buf, mut bits) = (0u32, 0u32);
        for c in s.bytes() {
            let Some(v) = A.iter().position(|&x| x == c) else { continue };
            buf = (buf << 6) | v as u32;
            bits += 6;
            if bits >= 8 {
                bits -= 8;
                out.push((buf >> bits) as u8);
                buf &= (1 << bits) - 1;
            }
        }
        String::from_utf8_lossy(&out).into_owned()
    }
}
