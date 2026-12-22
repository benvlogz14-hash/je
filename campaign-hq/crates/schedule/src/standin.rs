//! A stand-in for Google's sign-in and Calendar API, for tests and the dev server only (the real server never
//! mounts it). It keeps calendars and events in memory and answers with Google's documented shapes and status
//! codes: sync tokens (410 when they are too old), ids we choose (409 when taken), `If-Match` (412), deleted events
//! as `status: cancelled`, push channels, and `invalid_grant` when the sign-in is removed.
//!
//! Every value here is made up.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use axum::body::Bytes;
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Redirect, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde_json::{json, Value};

#[derive(Default)]
struct Inner {
    calendars: Vec<Value>,
    events: HashMap<String, Vec<(i64, Value)>>,
    seq: i64,
    /// Sync tokens below this number answer 410.
    oldest_token: i64,
    dead: bool,
    log: Vec<Logged>,
    channels: Vec<Value>,
    tokens: i64,
}

/// One request the stand-in received (for tests to check what was sent).
#[derive(Clone, Debug)]
pub struct Logged {
    pub method: String,
    pub path: String,
    pub query: String,
    pub if_match: Option<String>,
    pub body: Value,
}

#[derive(Clone, Default)]
pub struct StandIn(Arc<Mutex<Inner>>);

impl StandIn {
    /// A stand-in with the candidate's own calendar and a read-only holidays calendar.
    pub fn new() -> StandIn {
        let s = StandIn::default();
        {
            let mut i = s.0.lock().expect("lock");
            i.calendars = vec![
                json!({ "id": "jane.doe.campaign@example.org", "summary": "Jane Doe", "accessRole": "owner", "primary": true, "timeZone": "America/New_York" }),
                json!({ "id": "holidays@group.v.calendar.example.org", "summary": "Holidays", "accessRole": "reader", "timeZone": "America/New_York" }),
            ];
        }
        s
    }

    pub const PRIMARY: &'static str = "jane.doe.campaign@example.org";

    /// Points this process's Google addresses at the stand-in and returns its base address.
    pub fn serve_and_point(&self) -> String {
        let base = self.serve_local();
        // SAFETY: called once at test or dev start, before other threads read these variables.
        unsafe {
            std::env::set_var("HQ_URL_GOOGLE_API", &base);
            std::env::set_var("HQ_URL_GOOGLE_OAUTH", &base);
            std::env::set_var("HQ_URL_GOOGLE_ACCOUNTS", &base);
        }
        base
    }

    pub fn serve_local(&self) -> String {
        let std_listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind");
        std_listener.set_nonblocking(true).expect("nonblocking");
        let addr = std_listener.local_addr().expect("addr");
        let r = self.router();
        std::thread::spawn(move || {
            let rt = tokio::runtime::Builder::new_multi_thread().worker_threads(2).enable_all().build().expect("runtime");
            rt.block_on(async move {
                let listener = tokio::net::TcpListener::from_std(std_listener).expect("listener");
                let _ = axum::serve(listener, r).await;
            });
        });
        format!("http://{addr}")
    }

    pub fn router(&self) -> Router {
        Router::new()
            .route("/o/oauth2/v2/auth", get(auth))
            .route("/token", post(token))
            .route("/revoke", post(revoke))
            .route("/calendar/v3/users/me/calendarList", get(cal_list))
            .route("/calendar/v3/calendars/{cal}/events", get(list).post(insert))
            .route("/calendar/v3/calendars/{cal}/events/watch", post(watch))
            .route("/calendar/v3/calendars/{cal}/events/{id}", get(get_one).patch(patch_one).delete(delete_one))
            .route("/calendar/v3/channels/stop", post(stop))
            .with_state(self.clone())
    }

    // ---- Things a test does "in Google" ----

    /// Adds or changes an event as if someone did it in Google Calendar. Returns its id.
    pub fn put(&self, cal: &str, mut ev: Value) -> String {
        let mut i = self.0.lock().expect("lock");
        i.seq += 1;
        let seq = i.seq;
        let id = ev["id"].as_str().map(str::to_string).unwrap_or_else(|| format!("g{seq}x"));
        ev["id"] = json!(id);
        stamp(&mut ev, seq, cal);
        if ev.get("status").is_none() {
            ev["status"] = json!("confirmed");
        }
        let list = i.events.entry(cal.to_string()).or_default();
        list.retain(|(_, e)| e["id"] != json!(id));
        list.push((seq, ev));
        id
    }

    /// Deletes an event as if in Google Calendar.
    pub fn remove(&self, cal: &str, id: &str) {
        let mut i = self.0.lock().expect("lock");
        i.seq += 1;
        let seq = i.seq;
        if let Some(list) = i.events.get_mut(cal) {
            for (s, e) in list.iter_mut() {
                if e["id"] == json!(id) {
                    e["status"] = json!("cancelled");
                    stamp(e, seq, cal);
                    *s = seq;
                }
            }
        }
    }

    pub fn event(&self, cal: &str, id: &str) -> Option<Value> {
        let i = self.0.lock().expect("lock");
        i.events.get(cal)?.iter().find(|(_, e)| e["id"] == json!(id)).map(|(_, e)| e.clone())
    }

    pub fn events(&self, cal: &str) -> Vec<Value> {
        let i = self.0.lock().expect("lock");
        i.events.get(cal).map(|l| l.iter().map(|(_, e)| e.clone()).collect()).unwrap_or_default()
    }

    /// Makes every saved sync token too old (the next incremental read answers 410).
    pub fn expire_sync_tokens(&self) {
        let mut i = self.0.lock().expect("lock");
        i.oldest_token = i.seq + 1;
    }

    /// The sign-in was removed in the Google account: refreshing answers `invalid_grant`, API calls 401.
    pub fn set_dead(&self, dead: bool) {
        self.0.lock().expect("lock").dead = dead;
    }

    pub fn log(&self) -> Vec<Logged> {
        self.0.lock().expect("lock").log.clone()
    }

    pub fn channels(&self) -> Vec<Value> {
        self.0.lock().expect("lock").channels.clone()
    }

    fn record(&self, method: &str, path: &str, query: &str, h: &HeaderMap, body: Value) {
        let if_match = h.get("if-match").and_then(|v| v.to_str().ok()).map(str::to_string);
        self.0.lock().expect("lock").log.push(Logged { method: method.into(), path: path.into(), query: query.into(), if_match, body });
    }
}

fn stamp(ev: &mut Value, seq: i64, cal: &str) {
    ev["etag"] = json!(format!("\"{seq}\""));
    ev["updated"] = json!(chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true));
    ev["htmlLink"] = json!(format!("https://calendar.example.org/event?eid={}", ev["id"].as_str().unwrap_or("")));
    if ev.get("organizer").is_none() {
        ev["organizer"] = json!({ "email": cal, "self": true });
    }
}

fn gerr(st: StatusCode, reason: &str) -> Response {
    (st, Json(json!({ "error": { "code": st.as_u16(), "message": reason, "errors": [{ "reason": reason }] } }))).into_response()
}

fn authed(s: &StandIn, h: &HeaderMap) -> bool {
    let i = s.0.lock().expect("lock");
    !i.dead && h.get("authorization").and_then(|v| v.to_str().ok()).is_some_and(|v| v.starts_with("Bearer at-"))
}

fn form(b: &Bytes) -> HashMap<String, String> {
    String::from_utf8_lossy(b)
        .split('&')
        .filter_map(|kv| {
            let (k, v) = kv.split_once('=')?;
            Some((urlencoding::decode(k).ok()?.into_owned(), urlencoding::decode(&v.replace('+', " ")).ok()?.into_owned()))
        })
        .collect()
}

/// Google's consent screen, shortened: says yes at once and goes back with a code (dev server and tests).
async fn auth(Query(q): Query<HashMap<String, String>>) -> Response {
    let (Some(r), Some(st)) = (q.get("redirect_uri"), q.get("state")) else {
        return (StatusCode::BAD_REQUEST, "missing redirect_uri or state").into_response();
    };
    if q.get("code_challenge_method").map(String::as_str) != Some("S256") || q.get("access_type").map(String::as_str) != Some("offline") {
        return (StatusCode::BAD_REQUEST, "PKCE S256 and offline access are required").into_response();
    }
    Redirect::to(&format!("{r}?code=good-code&state={}&scope={}", urlencoding::encode(st), urlencoding::encode(q.get("scope").map(String::as_str).unwrap_or("")))).into_response()
}

async fn token(State(s): State<StandIn>, b: Bytes) -> Response {
    let f = form(&b);
    let mut i = s.0.lock().expect("lock");
    i.tokens += 1;
    let n = i.tokens;
    match f.get("grant_type").map(String::as_str) {
        Some("authorization_code") => {
            if f.get("code").map(String::as_str) != Some("good-code") || f.get("code_verifier").is_none_or(|v| v.len() < 43) {
                return (StatusCode::BAD_REQUEST, Json(json!({ "error": "invalid_grant" }))).into_response();
            }
            i.dead = false;
            Json(json!({ "access_token": format!("at-{n}"), "expires_in": 3599, "refresh_token": "rt-standin", "token_type": "Bearer",
                         "scope": crate::google::SCOPES }))
            .into_response()
        }
        Some("refresh_token") => {
            if i.dead || f.get("refresh_token").map(String::as_str) != Some("rt-standin") {
                return (StatusCode::BAD_REQUEST, Json(json!({ "error": "invalid_grant", "error_description": "Token has been expired or revoked." }))).into_response();
            }
            Json(json!({ "access_token": format!("at-{n}"), "expires_in": 3599, "token_type": "Bearer" })).into_response()
        }
        _ => (StatusCode::BAD_REQUEST, Json(json!({ "error": "unsupported_grant_type" }))).into_response(),
    }
}

async fn revoke() -> StatusCode {
    StatusCode::OK
}

async fn cal_list(State(s): State<StandIn>, h: HeaderMap) -> Response {
    if !authed(&s, &h) {
        return gerr(StatusCode::UNAUTHORIZED, "authError");
    }
    let i = s.0.lock().expect("lock");
    Json(json!({ "kind": "calendar#calendarList", "items": i.calendars })).into_response()
}

async fn list(State(s): State<StandIn>, h: HeaderMap, Path(cal): Path<String>, Query(q): Query<HashMap<String, String>>) -> Response {
    if !authed(&s, &h) {
        return gerr(StatusCode::UNAUTHORIZED, "authError");
    }
    let qs = q.iter().map(|(k, v)| format!("{k}={v}")).collect::<Vec<_>>().join("&");
    s.record("GET", &format!("/calendars/{cal}/events"), &qs, &h, Value::Null);
    let i = s.0.lock().expect("lock");
    if !i.calendars.iter().any(|c| c["id"] == json!(cal)) {
        return gerr(StatusCode::NOT_FOUND, "notFound");
    }
    let since = match q.get("syncToken") {
        Some(t) => {
            let n = t.strip_prefix("st-").and_then(|x| x.parse::<i64>().ok()).unwrap_or(-1);
            if n < i.oldest_token - 1 || n < 0 {
                return gerr(StatusCode::GONE, "fullSyncRequired");
            }
            Some(n)
        }
        None => None,
    };
    let items: Vec<Value> = i
        .events
        .get(&cal)
        .map(|l| {
            l.iter()
                .filter(|(seq, e)| match since {
                    Some(n) => *seq > n,
                    None => e["status"] != "cancelled",
                })
                .map(|(_, e)| e.clone())
                .collect()
        })
        .unwrap_or_default();
    let items = if q.get("singleEvents").map(String::as_str) == Some("true") { items.iter().flat_map(instances).collect() } else { items };
    Json(json!({ "kind": "calendar#events", "items": items, "nextSyncToken": format!("st-{}", i.seq) })).into_response()
}

async fn insert(State(s): State<StandIn>, h: HeaderMap, Path(cal): Path<String>, Query(q): Query<HashMap<String, String>>, Json(mut b): Json<Value>) -> Response {
    if !authed(&s, &h) {
        return gerr(StatusCode::UNAUTHORIZED, "authError");
    }
    let qs = q.iter().map(|(k, v)| format!("{k}={v}")).collect::<Vec<_>>().join("&");
    s.record("POST", &format!("/calendars/{cal}/events"), &qs, &h, b.clone());
    {
        let i = s.0.lock().expect("lock");
        let writable = i.calendars.iter().any(|c| c["id"] == json!(cal) && matches!(c["accessRole"].as_str(), Some("owner") | Some("writer")));
        if !writable {
            return gerr(StatusCode::FORBIDDEN, "forbidden");
        }
        if let Some(id) = b["id"].as_str() {
            if i.events.get(&cal).is_some_and(|l| l.iter().any(|(_, e)| e["id"] == json!(id))) {
                return gerr(StatusCode::CONFLICT, "duplicate");
            }
        }
    }
    if b.get("status").is_none() {
        b["status"] = json!("confirmed");
    }
    let id = s.put(&cal, b);
    Json(s.event(&cal, &id).unwrap_or_default()).into_response()
}

async fn get_one(State(s): State<StandIn>, h: HeaderMap, Path((cal, id)): Path<(String, String)>) -> Response {
    if !authed(&s, &h) {
        return gerr(StatusCode::UNAUTHORIZED, "authError");
    }
    match s.event(&cal, &id) {
        Some(e) => Json(e).into_response(),
        None => gerr(StatusCode::NOT_FOUND, "notFound"),
    }
}

async fn patch_one(State(s): State<StandIn>, h: HeaderMap, Path((cal, id)): Path<(String, String)>, Query(q): Query<HashMap<String, String>>, Json(b): Json<Value>) -> Response {
    if !authed(&s, &h) {
        return gerr(StatusCode::UNAUTHORIZED, "authError");
    }
    let qs = q.iter().map(|(k, v)| format!("{k}={v}")).collect::<Vec<_>>().join("&");
    s.record("PATCH", &format!("/calendars/{cal}/events/{id}"), &qs, &h, b.clone());
    let Some(mut cur) = s.event(&cal, &id) else { return gerr(StatusCode::NOT_FOUND, "notFound") };
    if let Some(m) = h.get("if-match").and_then(|v| v.to_str().ok()) {
        if cur["etag"].as_str() != Some(m) {
            return gerr(StatusCode::PRECONDITION_FAILED, "conditionNotMet");
        }
    }
    if cur["status"] == "cancelled" && b.get("status").is_none() {
        return gerr(StatusCode::GONE, "deleted");
    }
    if let (Some(o), Some(src)) = (cur.as_object_mut(), b.as_object()) {
        for (k, v) in src {
            o.insert(k.clone(), v.clone());
        }
    }
    s.put(&cal, cur);
    Json(s.event(&cal, &id).unwrap_or_default()).into_response()
}

async fn delete_one(State(s): State<StandIn>, h: HeaderMap, Path((cal, id)): Path<(String, String)>, Query(q): Query<HashMap<String, String>>) -> Response {
    if !authed(&s, &h) {
        return gerr(StatusCode::UNAUTHORIZED, "authError");
    }
    let qs = q.iter().map(|(k, v)| format!("{k}={v}")).collect::<Vec<_>>().join("&");
    s.record("DELETE", &format!("/calendars/{cal}/events/{id}"), &qs, &h, Value::Null);
    let Some(cur) = s.event(&cal, &id) else { return gerr(StatusCode::NOT_FOUND, "notFound") };
    if cur["status"] == "cancelled" {
        return gerr(StatusCode::GONE, "deleted");
    }
    if let Some(m) = h.get("if-match").and_then(|v| v.to_str().ok()) {
        if cur["etag"].as_str() != Some(m) {
            return gerr(StatusCode::PRECONDITION_FAILED, "conditionNotMet");
        }
    }
    s.remove(&cal, &id);
    StatusCode::NO_CONTENT.into_response()
}

async fn watch(State(s): State<StandIn>, h: HeaderMap, Path(cal): Path<String>, Json(b): Json<Value>) -> Response {
    if !authed(&s, &h) {
        return gerr(StatusCode::UNAUTHORIZED, "authError");
    }
    s.record("POST", &format!("/calendars/{cal}/events/watch"), "", &h, b.clone());
    let exp = (chrono::Utc::now() + chrono::Duration::days(7)).timestamp_millis();
    let ch = json!({ "kind": "api#channel", "id": b["id"], "resourceId": format!("res-{cal}"), "resourceUri": "x", "token": b["token"],
                     "expiration": exp.to_string(), "address": b["address"], "calendar": cal });
    s.0.lock().expect("lock").channels.push(ch.clone());
    Json(ch).into_response()
}

async fn stop(State(s): State<StandIn>, h: HeaderMap, Json(b): Json<Value>) -> Response {
    if !authed(&s, &h) {
        return gerr(StatusCode::UNAUTHORIZED, "authError");
    }
    s.0.lock().expect("lock").channels.retain(|c| c["id"] != b["id"]);
    StatusCode::NO_CONTENT.into_response()
}

/// A repeating event as Google lists it with singleEvents=true: one item per day (the next 10), ids `<id>_<yyyymmdd>`,
/// skipped days left out. Anything else comes back as it is.
fn instances(ev: &Value) -> Vec<Value> {
    let Some(lines) = ev["recurrence"].as_array() else { return vec![ev.clone()] };
    if ev["status"] == "cancelled" {
        return vec![ev.clone()];
    }
    let rule = lines.iter().filter_map(Value::as_str).find(|l| l.starts_with("RRULE:")).unwrap_or("");
    let Ok(r) = crate::repeat::Repeat::parse(rule) else { return vec![ev.clone()] };
    let ex: Vec<chrono::NaiveDate> = lines
        .iter()
        .filter_map(Value::as_str)
        .filter(|l| l.starts_with("EXDATE"))
        .flat_map(|l| l.split(':').nth(1).unwrap_or("").split(',').map(str::to_string).collect::<Vec<_>>())
        .filter_map(|d| chrono::NaiveDate::parse_from_str(d.get(..8).unwrap_or(""), "%Y%m%d").ok())
        .collect();
    let start_s = ev["start"]["dateTime"].as_str().or(ev["start"]["date"].as_str()).unwrap_or("");
    let end_s = ev["end"]["dateTime"].as_str().or(ev["end"]["date"].as_str()).unwrap_or("");
    let Ok(first) = chrono::NaiveDate::parse_from_str(start_s.get(..10).unwrap_or(""), "%Y-%m-%d") else { return vec![ev.clone()] };
    let end_d = chrono::NaiveDate::parse_from_str(end_s.get(..10).unwrap_or(""), "%Y-%m-%d").unwrap_or(first);
    let span = end_d - first;
    let id = ev["id"].as_str().unwrap_or("");
    r.dates(first, first, first + chrono::Duration::days(400), &ex)
        .into_iter()
        .take(10)
        .map(|d| {
            let mut x = ev.clone();
            if let Some(o) = x.as_object_mut() {
                o.remove("recurrence");
            }
            let key = if ev["start"]["date"].is_string() { "date" } else { "dateTime" };
            x["start"][key] = json!(format!("{}{}", d, start_s.get(10..).unwrap_or("")));
            x["end"][key] = json!(format!("{}{}", d + span, end_s.get(10..).unwrap_or("")));
            x["originalStartTime"] = x["start"].clone();
            x["id"] = json!(format!("{id}_{}", d.format("%Y%m%d")));
            x["recurringEventId"] = json!(id);
            x
        })
        .collect()
}
