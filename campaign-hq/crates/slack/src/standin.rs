//! A stand-in Slack (web API and Socket Mode) for tests, answering the way Slack's documentation says it does.
//! Every workspace is separate and is chosen by the key: `xoxb-<tag>-...` and `xapp-<tag>-...`. A key containing
//! `bad` is refused; a bot key containing `noscope` lacks permissions. Nothing here was checked against a real
//! workspace.

use std::collections::{BTreeMap, HashMap};
use std::sync::{Mutex, OnceLock};

use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{any, get};
use axum::{Json, Router};
use serde_json::{json, Value};
use tokio::sync::mpsc;

#[derive(Default)]
pub struct World {
    pub channels: Vec<Value>,
    /// channel id to messages, oldest first (replies included).
    pub messages: BTreeMap<String, Vec<Value>>,
    pub users: BTreeMap<String, Value>,
    /// Every API call: (method, parameters).
    pub calls: Vec<(String, Value)>,
    /// What came back over the sockets (acknowledgements).
    pub acks: Vec<Value>,
    /// method to (times left, seconds): answer 429.
    pub limit: HashMap<String, (u32, u64)>,
    /// method to error word.
    pub refuse: HashMap<String, String>,
    /// The next chat.postMessage is stored and then answered with a server error.
    pub lose_post_reply: bool,
    pub connections: usize,
    /// Do not echo posted messages over the socket.
    pub sockets_off: bool,
    sockets: Vec<mpsc::UnboundedSender<Message>>,
    clock: u32,
}

static WORLDS: OnceLock<Mutex<HashMap<String, World>>> = OnceLock::new();
static BASE: OnceLock<String> = OnceLock::new();

pub const BOT_USER: &str = "UBOTHQ";
pub const BOT_ID: &str = "BBOTHQ";

fn worlds() -> std::sync::MutexGuard<'static, HashMap<String, World>> {
    WORLDS.get_or_init(Default::default).lock().unwrap_or_else(|p| p.into_inner())
}

pub fn team_id(tag: &str) -> String {
    format!("T{}", tag.to_uppercase().chars().filter(|c| c.is_ascii_alphanumeric()).collect::<String>())
}

/// A person in the stand-in Slack.
pub fn person(tag: &str, id: &str, name: &str, email: &str) -> Value {
    json!({ "id": id, "team_id": team_id(tag), "name": name.to_lowercase().replace(' ', "."), "real_name": name, "deleted": false, "is_bot": false,
        "is_restricted": false, "is_ultra_restricted": false, "is_stranger": false, "profile": { "display_name": name, "real_name": name, "email": email } })
}

fn starting(tag: &str) -> World {
    let mut w = World::default();
    for (id, name, private, member) in [("C0FIELD", "field-team", false, false), ("C0PRESS", "press", false, true), ("G0SECRET", "finance-private", true, false), ("G0LEADS", "leads", true, true)] {
        w.channels.push(json!({ "id": id, "name": name, "is_private": private, "is_member": member, "is_archived": false }));
    }
    for (id, name, email) in [("U0SAM", "Sam Sample", "sam@example.test"), ("U0ALEX", "Alex Example", "alex@example.test")] {
        w.users.insert(id.into(), person(tag, id, name, email));
    }
    w
}

/// Looks at or changes one workspace.
pub fn with<R>(tag: &str, f: impl FnOnce(&mut World) -> R) -> R {
    let mut all = worlds();
    f(all.entry(tag.to_string()).or_insert_with(|| starting(tag)))
}

impl World {
    pub fn next_ts(&mut self) -> String {
        self.clock += 1;
        format!("{}.{:06}", chrono::Utc::now().timestamp(), self.clock)
    }

    pub fn called(&self, method: &str) -> usize {
        self.calls.iter().filter(|c| c.0 == method).count()
    }

    /// Adds a message as if written in Slack, without telling any socket.
    pub fn say(&mut self, channel: &str, user: &str, text: &str, thread: Option<&str>) -> Value {
        let ts = self.next_ts();
        let mut m = json!({ "type": "message", "ts": ts, "user": user, "text": text });
        if let Some(t) = thread {
            m["thread_ts"] = json!(t);
        }
        self.store(channel, m.clone());
        m
    }

    pub fn store(&mut self, channel: &str, m: Value) {
        let list = self.messages.entry(channel.to_string()).or_default();
        if let Some(parent) = m["thread_ts"].as_str().map(str::to_string) {
            if let Some(p) = list.iter_mut().find(|x| x["ts"] == parent.as_str()) {
                p["reply_count"] = json!(p["reply_count"].as_i64().unwrap_or(0) + 1);
                p["latest_reply"] = m["ts"].clone();
                p["thread_ts"] = json!(parent);
            }
        }
        list.push(m);
    }

    /// Sends one frame to the newest open socket.
    pub fn push(&mut self, frame: Value) -> bool {
        self.sockets.retain(|s| !s.is_closed());
        match self.sockets.last() {
            Some(s) => s.send(Message::Text(frame.to_string().into())).is_ok(),
            None => false,
        }
    }

    pub fn open_sockets(&mut self) -> usize {
        self.sockets.retain(|s| !s.is_closed());
        self.sockets.len()
    }
}

/// An `events_api` envelope around one event.
pub fn envelope(tag: &str, event_id: &str, event: Value) -> Value {
    json!({ "type": "events_api", "envelope_id": format!("env-{event_id}"), "accepts_response_payload": false,
        "payload": { "type": "event_callback", "event_id": event_id, "team_id": team_id(tag), "event": event } })
}

/// A `/hq` envelope.
pub fn slash(tag: &str, envelope_id: &str, user: &str, text: &str) -> Value {
    json!({ "type": "slash_commands", "envelope_id": envelope_id, "accepts_response_payload": true,
        "payload": { "command": "/hq", "text": text, "user_id": user, "team_id": team_id(tag), "channel_id": "C0FIELD" } })
}

/// Starts it once, on its own thread, and points the app at it.
pub fn start() -> String {
    BASE.get_or_init(|| {
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let rt = tokio::runtime::Builder::new_multi_thread().worker_threads(2).enable_all().build().expect("runtime");
            rt.block_on(async move {
                // The browser tests ask for a known port so they can write as someone in Slack.
                let port: u16 = std::env::var("HQ_SLACK_STANDIN_PORT").ok().and_then(|p| p.parse().ok()).unwrap_or(0);
                let l = tokio::net::TcpListener::bind(("127.0.0.1", port)).await.expect("bind");
                let base = format!("http://{}", l.local_addr().expect("addr"));
                tx.send(base.clone()).ok();
                axum::serve(l, router(base)).await.ok();
            });
        });
        let base = rx.recv().expect("the stand-in started");
        hq_connections::standin::point("SLACK_API", &base);
        base
    })
    .clone()
}

fn router(base: String) -> Router {
    Router::new()
        .route("/api/{method}", any(api))
        .route("/socket/{tag}", get(socket))
        .route("/files-pri/{name}", get(file))
        // Lets the browser tests write as someone in Slack.
        .route("/_test/{tag}/say", any(test_say))
        .route("/_test/{tag}/slash", any(test_slash))
        .route("/_test/{tag}/refuse", any(test_refuse))
        .with_state(base)
}

/// `{ "method": "chat.postMessage", "error": "is_archived" }` makes that method fail; `{}` makes all work again.
async fn test_refuse(Path(tag): Path<String>, Json(b): Json<Value>) -> Json<Value> {
    with(&tag, |w| match (b["method"].as_str(), b["error"].as_str()) {
        (Some(m), Some(e)) => {
            w.refuse.insert(m.to_string(), e.to_string());
        }
        _ => w.refuse.clear(),
    });
    Json(json!({ "ok": true }))
}

async fn test_say(Path(tag): Path<String>, Json(b): Json<Value>) -> Json<Value> {
    with(&tag, |w| {
        let channel = b["channel"].as_str().unwrap_or("C0FIELD").to_string();
        let mut m = w.say(&channel, b["user"].as_str().unwrap_or("U0SAM"), b["text"].as_str().unwrap_or(""), b["thread_ts"].as_str());
        if b["files"].is_array() {
            m["files"] = b["files"].clone();
            if let Some(last) = w.messages.get_mut(&channel).and_then(|l| l.last_mut()) {
                last["files"] = b["files"].clone();
            }
        }
        m["channel"] = json!(channel);
        let id = format!("Ev{}", m["ts"].as_str().unwrap_or(""));
        let sent = w.push(envelope(&tag, &id, m.clone()));
        Json(json!({ "ok": true, "sent": sent, "ts": m["ts"] }))
    })
}

async fn test_slash(Path(tag): Path<String>, Json(b): Json<Value>) -> Json<Value> {
    let id = format!("slash-{}", with(&tag, |w| w.next_ts()));
    with(&tag, |w| w.push(slash(&tag, &id, b["user"].as_str().unwrap_or("U0SAM"), b["text"].as_str().unwrap_or("help"))));
    for _ in 0..50 {
        if let Some(a) = with(&tag, |w| w.acks.iter().find(|a| a["envelope_id"] == id.as_str()).cloned()) {
            return Json(json!({ "ok": true, "text": a["payload"]["text"] }));
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    Json(json!({ "ok": false }))
}

/// A tiny PNG, a page that pretends to be a picture, and nothing else.
async fn file(Path(name): Path<String>, headers: HeaderMap) -> Response {
    let token = headers.get("authorization").and_then(|v| v.to_str().ok()).unwrap_or("");
    if !token.starts_with("Bearer xoxb-") {
        return StatusCode::FORBIDDEN.into_response();
    }
    if name.ends_with(".png") {
        const PNG: &[u8] = &[
            0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 0x1f, 0x15, 0xc4, 0x89, 0, 0, 0, 0x0d, 0x49, 0x44, 0x41, 0x54,
            0x78, 0x9c, 0x63, 0xf8, 0xcf, 0xc0, 0xf0, 0x1f, 0, 0x05, 0, 0x01, 0xff, 0x89, 0x99, 0x3d, 0x1d, 0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
        ];
        return ([("content-type", "image/png")], PNG).into_response();
    }
    ([("content-type", "image/png")], "<svg xmlns=\"http://www.w3.org/2000/svg\" onload=\"alert(1)\"></svg>").into_response()
}

async fn socket(Path(tag): Path<String>, ws: WebSocketUpgrade) -> Response {
    ws.on_upgrade(move |s| serve(tag, s))
}

async fn serve(tag: String, mut s: WebSocket) {
    let (tx, mut rx) = mpsc::unbounded_channel::<Message>();
    tx.send(Message::Text(json!({ "type": "hello", "num_connections": 1 }).to_string().into())).ok();
    with(&tag, |w| {
        w.connections += 1;
        w.sockets.push(tx);
    });
    loop {
        tokio::select! {
            out = rx.recv() => match out {
                Some(m) => if s.send(m).await.is_err() { break },
                None => break,
            },
            msg = s.recv() => match msg {
                Some(Ok(Message::Text(t))) => {
                    if let Ok(v) = serde_json::from_str::<Value>(t.as_str()) {
                        with(&tag, |w| w.acks.push(v));
                    }
                }
                Some(Ok(Message::Close(_))) | Some(Err(_)) | None => break,
                _ => {}
            }
        }
    }
    drop(rx);
}

fn ok(v: Value) -> Response {
    let mut body = json!({ "ok": true });
    if let (Some(b), Value::Object(extra)) = (body.as_object_mut(), v) {
        b.extend(extra);
    }
    Json(body).into_response()
}

fn no(error: &str) -> Response {
    Json(json!({ "ok": false, "error": error })).into_response()
}

fn ts_num(v: &Value) -> f64 {
    v.as_str().and_then(|s| s.parse().ok()).unwrap_or(0.0)
}

async fn api(State(base): State<String>, Path(method): Path<String>, Query(q): Query<HashMap<String, String>>, headers: HeaderMap, body: String) -> Response {
    let token = headers.get("authorization").and_then(|v| v.to_str().ok()).and_then(|v| v.strip_prefix("Bearer ")).unwrap_or("").to_string();
    let tag = token.split('-').nth(1).unwrap_or("").to_string();
    if token.is_empty() || tag.is_empty() {
        return no("not_authed");
    }
    if token.contains("bad") {
        return no("invalid_auth");
    }
    let app = token.starts_with("xapp-");
    if app != (method == "apps.connections.open") {
        return no("not_allowed_token_type");
    }
    let p: Value = if body.is_empty() { json!(q) } else { serde_json::from_str(&body).unwrap_or(Value::Null) };
    let arg = |k: &str| p[k].as_str().unwrap_or("").to_string();
    let mut all = worlds();
    let w = all.entry(tag.clone()).or_insert_with(|| starting(&tag));
    w.calls.push((method.clone(), p.clone()));
    if let Some((left, secs)) = w.limit.get_mut(&method) {
        if *left > 0 {
            *left -= 1;
            return (StatusCode::TOO_MANY_REQUESTS, [("retry-after", secs.to_string())], Json(json!({ "ok": false, "error": "ratelimited" }))).into_response();
        }
    }
    if let Some(e) = w.refuse.get(&method) {
        return no(e);
    }
    match method.as_str() {
        "auth.test" => {
            let scopes = if token.contains("noscope") { "channels:read,chat:write".to_string() } else { crate::conn::SCOPES.join(",") };
            let body = json!({ "ok": true, "url": "https://example.slack.com/", "team": "Sample Campaign Team", "user": "campaign_hq", "team_id": team_id(&tag), "user_id": BOT_USER, "bot_id": BOT_ID });
            ([("x-oauth-scopes", scopes)], Json(body)).into_response()
        }
        "apps.connections.open" => ok(json!({ "url": format!("{}/socket/{tag}", base.replace("http://", "ws://")) })),
        "conversations.list" => ok(json!({ "channels": w.channels, "response_metadata": { "next_cursor": "" } })),
        "conversations.join" => {
            let id = arg("channel");
            match w.channels.iter_mut().find(|c| c["id"] == id.as_str()) {
                Some(c) if c["is_private"] == true => no("method_not_supported_for_channel_type"),
                Some(c) => {
                    c["is_member"] = json!(true);
                    ok(json!({ "channel": c.clone() }))
                }
                None => no("channel_not_found"),
            }
        }
        "conversations.history" => {
            let channel = arg("channel");
            let (oldest, latest) = (ts_num(&p["oldest"]), if p["latest"].is_string() { ts_num(&p["latest"]) } else { f64::MAX });
            let limit: usize = arg("limit").parse().unwrap_or(100);
            let from: usize = arg("cursor").parse().unwrap_or(0);
            let meta = arg("include_all_metadata") == "true";
            let mut list: Vec<Value> = w
                .messages
                .get(&channel)
                .into_iter()
                .flatten()
                // Replies are only in conversations.replies.
                .filter(|m| m["thread_ts"].is_null() || m["thread_ts"] == m["ts"])
                .filter(|m| ts_num(&m["ts"]) > oldest && ts_num(&m["ts"]) < latest)
                .cloned()
                .collect();
            list.sort_by(|a, b| ts_num(&b["ts"]).total_cmp(&ts_num(&a["ts"])));
            let total = list.len();
            let page: Vec<Value> = list
                .into_iter()
                .skip(from)
                .take(limit)
                .map(|mut m| {
                    if !meta {
                        m.as_object_mut().map(|o| o.remove("metadata"));
                    }
                    m
                })
                .collect();
            let more = from + page.len() < total;
            ok(json!({ "messages": page, "has_more": more, "response_metadata": { "next_cursor": if more { (from + limit).to_string() } else { String::new() } } }))
        }
        "conversations.replies" => {
            let (channel, ts) = (arg("channel"), arg("ts"));
            let list: Vec<Value> = w.messages.get(&channel).into_iter().flatten().filter(|m| m["ts"] == ts.as_str() || m["thread_ts"] == ts.as_str()).cloned().collect();
            ok(json!({ "messages": list, "has_more": false }))
        }
        "chat.postMessage" => {
            let channel = arg("channel");
            if !w.channels.iter().any(|c| c["id"] == channel.as_str()) {
                return no("channel_not_found");
            }
            let ts = w.next_ts();
            let mut m = json!({ "type": "message", "subtype": "bot_message", "ts": ts, "bot_id": BOT_ID, "text": p["text"], "username": p["username"] });
            for k in ["metadata", "thread_ts"] {
                if !p[k].is_null() {
                    m[k] = p[k].clone();
                }
            }
            w.store(&channel, m.clone());
            let mut event = m.clone();
            event["channel"] = json!(channel);
            // Slack echoes the message to the app over the socket.
            if !w.sockets_off {
                w.push(envelope(&tag, &format!("Ev{ts}"), event));
            }
            if std::mem::take(&mut w.lose_post_reply) {
                return StatusCode::INTERNAL_SERVER_ERROR.into_response();
            }
            ok(json!({ "channel": channel, "ts": ts, "message": m }))
        }
        "chat.postEphemeral" => ok(json!({ "message_ts": w.next_ts() })),
        "chat.update" | "chat.delete" => {
            let (channel, ts) = (arg("channel"), arg("ts"));
            let list = w.messages.entry(channel.clone()).or_default();
            let Some(i) = list.iter().position(|m| m["ts"] == ts.as_str()) else { return no("message_not_found") };
            if list[i]["bot_id"] != BOT_ID {
                return no(if method == "chat.update" { "cant_update_message" } else { "cant_delete_message" });
            }
            if method == "chat.update" {
                list[i]["text"] = p["text"].clone();
                list[i]["edited"] = json!({ "ts": ts });
            } else {
                list.remove(i);
            }
            ok(json!({ "channel": channel, "ts": ts }))
        }
        "reactions.add" | "reactions.remove" => ok(json!({})),
        "users.info" => match w.users.get(&arg("user")) {
            Some(u) => ok(json!({ "user": u })),
            None => no("user_not_found"),
        },
        _ => no("unknown_method"),
    }
}
