//! Fetching messages and comments, against a stand-in Graph API.

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

use axum::http::{StatusCode, Uri};
use axum::response::IntoResponse;
use chrono::Duration as CDuration;
use hq_core::messaging::{InboundEvent, InboundKind};
use hq_core::prelude::*;
use hq_core::services::InboundHandler;
use hq_devkit::test::TestApp;

/// Path (without the version) to reply. A reply with "error" is sent as a 400.
static REPLIES: Mutex<Option<HashMap<String, Value>>> = Mutex::new(None);
static HITS: Mutex<Vec<String>> = Mutex::new(Vec::new());
static HEARD: Mutex<Vec<(String, String)>> = Mutex::new(Vec::new());

fn standin() {
    static ONCE: OnceLock<()> = OnceLock::new();
    ONCE.get_or_init(|| {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind");
        listener.set_nonblocking(true).unwrap();
        let addr = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
            rt.block_on(async move {
                let l = tokio::net::TcpListener::from_std(listener).unwrap();
                axum::serve(l, axum::Router::new().fallback(graph)).await.unwrap();
            });
        });
        std::env::set_var("HQ_URL_META_GRAPH", format!("http://{addr}"));
        std::env::set_var("HQ_URL_IG_GRAPH", format!("http://{addr}"));
    });
}

async fn graph(uri: Uri) -> axum::response::Response {
    let path = uri.path().splitn(3, '/').nth(2).unwrap_or("").to_string();
    HITS.lock().unwrap().push(path.clone());
    let v = REPLIES.lock().unwrap().get_or_insert_with(HashMap::new).get(&path).cloned().unwrap_or(json!({ "data": [] }));
    let status = if v.get("error").is_some() { StatusCode::BAD_REQUEST } else { StatusCode::OK };
    (status, Json(v)).into_response()
}

fn reply(path: &str, v: Value) {
    REPLIES.lock().unwrap().get_or_insert_with(HashMap::new).insert(path.to_string(), v);
}

struct Ear;
#[hq_core::async_trait::async_trait]
impl InboundHandler for Ear {
    async fn handle(&self, _: &AppState, ev: &InboundEvent) -> Result<bool> {
        HEARD.lock().unwrap().push((ev.channel_id.clone(), ev.text.clone().unwrap_or_default()));
        Ok(false)
    }
}

fn heard(channel: &str) -> Vec<String> {
    HEARD.lock().unwrap().iter().filter(|(c, _)| c == channel).map(|(_, t)| t.clone()).collect()
}

async fn account(page: &str) -> (TestApp, String) {
    standin();
    let app = hq_devkit::test::app(vec![hq_channels::module()]).await;
    app.state.services.add_inbound(100, std::sync::Arc::new(Ear));
    let id = ids::new_id("chn");
    app.conn()
        .execute(
            "INSERT INTO msg_channels (id, kind, name, external_id, status, config_json, connected_at, created_at)
             VALUES (?1, 'messenger', 'Jane Doe', ?2, 'connected', ?3, ?4, ?4)",
            params![id, page, json!({ "api": "facebook", "page_id": page }).to_string(), time::now()],
        )
        .unwrap();
    app.state.secrets.set(&format!("channel.{id}.token"), "page-token-sample").await.unwrap();
    (app, id)
}

fn meta_time(ago: CDuration) -> String {
    (time::now_utc() - ago).format("%Y-%m-%dT%H:%M:%S+0000").to_string()
}

fn msg(id: &str, from: &str, to: &str, text: &str, ago: CDuration) -> Value {
    json!({ "id": id, "created_time": meta_time(ago), "from": { "id": from, "name": "Sam Sample" }, "to": { "data": [{ "id": to }] }, "message": text })
}

fn convo(page: &str, msgs: Vec<Value>) {
    reply(&format!("{page}/conversations"), json!({ "data": [{ "id": "t1", "updated_time": meta_time(CDuration::zero()), "messages": { "data": msgs } }] }));
}

fn count(app: &TestApp, sql: &str) -> i64 {
    app.conn().query_row(sql, [], |r| r.get(0)).unwrap()
}

/// Seconds after the first check, so it counts as new.
fn soon() -> CDuration {
    CDuration::seconds(-2)
}

#[tokio::test]
async fn history_is_quiet_and_new_messages_run_automations_once() {
    let (app, ch) = account("p100").await;
    convo("p100", vec![
        msg("m_old", "u1", "p100", "from last week", CDuration::days(3)),
        msg("m_reply", "p100", "u1", "our answer", CDuration::days(2)),
        msg("m_ancient", "u1", "p100", "too old", CDuration::days(9)),
    ]);
    hq_channels::poll::run(&app.state, false).await.unwrap();
    assert_eq!(count(&app, "SELECT COUNT(*) FROM msg_messages WHERE direction = 'in'"), 1);
    assert_eq!(count(&app, "SELECT COUNT(*) FROM msg_messages WHERE direction = 'out' AND external_id = 'm_reply'"), 1);
    assert!(heard(&ch).is_empty(), "history starts no automations");
    let last: String = app.conn().query_row("SELECT last_inbound_at FROM msg_contacts", [], |r| r.get(0)).unwrap();
    assert!(time::now_utc() - time::parse(&last).unwrap() > CDuration::days(2), "the window follows the real time");

    convo("p100", vec![msg("m_new", "u1", "p100", "hello now", soon()), msg("m_late", "u1", "p100", "while off", CDuration::hours(2))]);
    hq_channels::poll::run(&app.state, false).await.unwrap();
    hq_channels::poll::run(&app.state, false).await.unwrap();
    assert_eq!(heard(&ch), vec!["hello now".to_string()]);
    assert_eq!(count(&app, "SELECT COUNT(*) FROM msg_messages WHERE external_id = 'm_new'"), 1);
}

#[tokio::test]
async fn webhook_and_poll_do_not_double_and_our_own_is_not_incoming() {
    let (app, ch) = account("p200").await;
    let channel = app.state.db.call({ let ch = ch.clone(); move |c| hq_channels::store::channel(c, &ch) }).await.unwrap().unwrap();
    let action = hq_channels::hooks::Action::Inbound {
        from: "u2".into(), name: None, username: None, kind: InboundKind::Message, text: Some("hi".into()), payload: None,
        mid: Some("m_hook".into()), comment: None, referral: None, attachments: Value::Null,
    };
    hq_channels::hooks::apply(&app.state, &channel, action, &time::now()).await.unwrap();
    convo("p200", vec![msg("m_hook", "u2", "p200", "hi", CDuration::zero()), msg("m_ours", "p200", "u2", "from the phone", CDuration::minutes(5))]);
    hq_channels::poll::run(&app.state, false).await.unwrap();
    assert_eq!(count(&app, "SELECT COUNT(*) FROM msg_messages WHERE direction = 'in'"), 1);
    assert_eq!(count(&app, "SELECT COUNT(*) FROM msg_messages WHERE direction = 'out'"), 1);
    assert_eq!(heard(&ch).len(), 1);
    // Deleting the person does not bring their messages back on the next check.
    app.conn().execute("DELETE FROM msg_contacts", []).unwrap();
    hq_channels::poll::run(&app.state, false).await.unwrap();
    assert_eq!(count(&app, "SELECT COUNT(*) FROM msg_contacts"), 0);
}

#[tokio::test]
async fn a_comment_is_fetched_once() {
    let (app, ch) = account("p300").await;
    hq_channels::poll::run(&app.state, true).await.unwrap();
    reply("p300/feed", json!({ "data": [{ "id": "p300_1", "comments": { "data": [
        { "id": "p300_c1", "message": "VOLUNTEER", "created_time": meta_time(soon()), "from": { "id": "u3", "name": "Ava T" } },
        { "id": "p300_c2", "message": "Thanks", "created_time": meta_time(soon()), "from": { "id": "p300", "name": "Jane Doe" } },
    ] } }] }));
    hq_channels::poll::run(&app.state, true).await.unwrap();
    hq_channels::poll::run(&app.state, true).await.unwrap();
    assert_eq!(count(&app, "SELECT COUNT(*) FROM msg_comments"), 1);
    assert_eq!(heard(&ch), vec!["VOLUNTEER".to_string()]);
}

#[tokio::test]
async fn a_rate_limit_backs_off() {
    let (app, _) = account("p400").await;
    reply("p400/conversations", json!({ "error": { "code": 613, "message": "limit" } }));
    hq_channels::poll::run(&app.state, false).await.unwrap();
    hq_channels::poll::run(&app.state, true).await.unwrap();
    assert_eq!(HITS.lock().unwrap().iter().filter(|p| p.starts_with("p400/")).count(), 1);
    let (st, b) = app.as_role(Role::Owner).get("/api/channels").await;
    assert_eq!(st, 200);
    assert!(b["items"].to_string().contains("slow down"), "{b}");
    assert!(b["items"].to_string().contains("next_try_at"));
    let (st, b) = app.as_role(Role::Owner).post("/api/channels/refresh", json!({})).await;
    assert_eq!(st, 200, "{b}");
    assert_eq!(b["queued"], true);
    let (_, b) = app.as_role(Role::Owner).post("/api/channels/refresh", json!({})).await;
    assert_eq!(b["queued"], false);
}
