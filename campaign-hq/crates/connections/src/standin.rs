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

pub const NAMES: &[&str] = &["OPENFEC", "MOBILIZE_API", "ACTION_NETWORK", "SLACK_HOOKS", "TWILIO_API"];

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
        .route("/services/{*rest}", post(slack))
        .route("/2010-04-01/Accounts/{sid}", get(twilio))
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

async fn action_network(h: HeaderMap) -> Response {
    let key = h.get("osdi-api-token").and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
    if mode(&key).await != Mode::Ok {
        return (StatusCode::UNAUTHORIZED, Json(json!({ "error": "API Key invalid or not present" }))).into_response();
    }
    Json(json!({ "total_pages": 1234, "per_page": 1, "page": 1, "total_records": 1234, "_embedded": { "osdi:people": [] } })).into_response()
}

async fn slack(APath(rest): APath<String>, Json(b): Json<Value>) -> Response {
    if mode(&rest).await != Mode::Ok {
        return (StatusCode::NOT_FOUND, "no_service").into_response();
    }
    SENT.lock().unwrap().push(b["text"].as_str().unwrap_or("").to_string());
    (StatusCode::OK, "ok").into_response()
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
