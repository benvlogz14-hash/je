//! API tests for the Channels module against a stand-in Graph API: permissions, the webhook handshake and signature,
//! de-duplication, the sending rules (24-hour window, STOP, one private reply per comment), data deletion and the
//! phone simulator.

use std::net::SocketAddr;
use std::sync::{Mutex, OnceLock};

use axum::body::{Body, Bytes};
use axum::http::{Method, Request, Uri};
use base64::Engine;
use hmac::{Hmac, Mac};
use hq_core::messaging::{Content, OutMessage, Origin, SendStatus};
use hq_core::prelude::*;
use hq_devkit::test::TestApp;
use sha2::Sha256;

const SECRET: &str = "abcdef0123456789abcdef0123456789";

#[derive(Clone, Debug)]
struct Rec {
    method: String,
    path: String,
    body: Value,
}

static CALLS: Mutex<Vec<Rec>> = Mutex::new(Vec::new());
static STANDIN: OnceLock<SocketAddr> = OnceLock::new();

/// One stand-in Graph API for the whole test run (the address is read from the environment on each call).
fn standin() {
    STANDIN.get_or_init(|| {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind");
        listener.set_nonblocking(true).unwrap();
        let addr = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
            rt.block_on(async move {
                let l = tokio::net::TcpListener::from_std(listener).unwrap();
                let app = axum::Router::new().fallback(graph);
                axum::serve(l, app).await.unwrap();
            });
        });
        let base = format!("http://{addr}");
        std::env::set_var("HQ_URL_META_GRAPH", &base);
        std::env::set_var("HQ_URL_IG_GRAPH", &base);
        addr
    });
}

async fn graph(method: Method, uri: Uri, body: Bytes) -> axum::response::Response {
    use axum::response::IntoResponse;
    let body: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
    let path = uri.path().to_string();
    CALLS.lock().unwrap().push(Rec { method: method.to_string(), path: path.clone(), body: body.clone() });
    if path.contains("ratelimited") {
        return (axum::http::StatusCode::BAD_REQUEST, Json(json!({ "error": { "code": 613, "message": "Calls to this api have exceeded the rate limit." } }))).into_response();
    }
    if path.ends_with("/messages") {
        return Json(json!({ "recipient_id": body["recipient"]["id"], "message_id": format!("m_{}", ids::short_code(10)) })).into_response();
    }
    if method == Method::GET {
        return Json(json!({ "name": "Sample Person", "username": "sample.person", "is_user_follow_business": true })).into_response();
    }
    Json(json!({ "success": true, "id": "x_1" })).into_response()
}

/// Message sends (not typing dots) that went to one page.
fn sends_to(page: &str) -> Vec<Rec> {
    CALLS
        .lock()
        .unwrap()
        .iter()
        .filter(|r| r.method == "POST" && r.path.contains(&format!("/{page}/messages")) && r.body.get("message").is_some())
        .cloned()
        .collect()
}

async fn app() -> TestApp {
    standin();
    let app = hq_devkit::test::app(vec![hq_channels::module()]).await;
    let (st, b) = app.as_role(Role::Owner).post("/api/channels/meta/setup", json!({ "app_id": "123456", "app_secret": SECRET })).await;
    assert_eq!(st, 200, "{b}");
    app
}

/// A Messenger account for `page` with a token, as if connected through Facebook Login.
async fn messenger(app: &TestApp, page: &str) -> String {
    let id = ids::new_id("chn");
    app.conn()
        .execute(
            "INSERT INTO msg_channels (id, kind, name, external_id, status, config_json, connected_at, created_at)
             VALUES (?1, 'messenger', 'Jane Doe for State Senate', ?2, 'connected', ?3, ?4, ?4)",
            params![id, page, json!({ "api": "facebook", "page_id": page, "token_kind": "page" }).to_string(), time::now()],
        )
        .unwrap();
    app.state.secrets.set(&format!("channel.{id}.token"), "page-token-sample").await.unwrap();
    id
}

async fn instagram(app: &TestApp, page: &str, ig: &str) -> String {
    let id = ids::new_id("chn");
    app.conn()
        .execute(
            "INSERT INTO msg_channels (id, kind, name, external_id, username, status, config_json, connected_at, created_at)
             VALUES (?1, 'instagram', '@janedoe.sample', ?2, 'janedoe.sample', 'connected', ?3, ?4, ?4)",
            params![id, ig, json!({ "api": "facebook", "page_id": page, "ig_id": ig, "token_kind": "page" }).to_string(), time::now()],
        )
        .unwrap();
    app.state.secrets.set(&format!("channel.{id}.token"), "page-token-sample").await.unwrap();
    id
}

fn sign(body: &[u8]) -> String {
    hq_channels::hooks::sign(SECRET, body)
}

async fn hook(app: &TestApp, body: &Value, signature: Option<String>) -> (u16, String) {
    let bytes = serde_json::to_vec(body).unwrap();
    let mut b = Request::builder().method("POST").uri("/hooks/meta").header("content-type", "application/json");
    if let Some(s) = signature {
        b = b.header("x-hub-signature-256", s);
    }
    let r = app.anonymous().raw(b.body(Body::from(bytes)).unwrap()).await;
    (r.status.as_u16(), r.text())
}

async fn hook_signed(app: &TestApp, body: &Value) -> (u16, String) {
    let bytes = serde_json::to_vec(body).unwrap();
    hook(app, body, Some(sign(&bytes))).await
}

fn dm(page: &str, from: &str, mid: &str, text: &str) -> Value {
    json!({ "object": "page", "entry": [{ "id": page, "time": 1, "messaging": [{
        "sender": { "id": from }, "recipient": { "id": page }, "timestamp": chrono::Utc::now().timestamp_millis(),
        "message": { "mid": mid, "text": text }
    }]}]})
}

fn contact_id(app: &TestApp, channel: &str, external: &str) -> String {
    app.conn()
        .query_row("SELECT id FROM msg_contacts WHERE channel_id = ?1 AND external_id = ?2", params![channel, external], |r| r.get(0))
        .unwrap()
}

fn text(t: &str) -> Content {
    Content::Text { text: t.into(), quick_replies: vec![], buttons: vec![] }
}

fn auto(contact: &str, t: &str) -> OutMessage {
    OutMessage { contact_id: contact.into(), content: text(t), origin: Origin::System, human_agent: false, reply_to_comment: None, typing_seconds: None }
}

#[tokio::test]
async fn signed_out_and_viewers_are_kept_out() {
    let app = app().await;
    let anon = app.anonymous();
    for path in ["/api/channels", "/api/channels/meta/setup", "/api/channels/simulator"] {
        let (st, _) = anon.get(path).await;
        assert_eq!(st, 401, "{path}");
    }
    let viewer = app.as_role(Role::Viewer);
    let (st, b) = viewer.get("/api/channels").await;
    assert_eq!(st, 200);
    assert!(b["items"].as_array().unwrap().iter().any(|c| c["kind"] == "simulator"));
    for path in ["/api/channels/meta/setup", "/api/channels/simulator", "/api/channels/simulator/thread?supporter=sim_u1"] {
        let (st, _) = viewer.get(path).await;
        assert_eq!(st, 403, "{path}");
    }
    let (st, _) = viewer.post("/api/channels/simulator/comment", json!({ "supporter": "sim_u1", "post": "sim_post_townhall", "text": "hi" })).await;
    assert_eq!(st, 403);
    let (st, _) = app.as_role(Role::Staff).post("/api/channels/meta/setup", json!({ "app_id": "1" })).await;
    assert_eq!(st, 403);
    // The app secret is never sent back.
    let (st, b) = app.as_role(Role::Owner).get("/api/channels/meta/setup").await;
    assert_eq!(st, 200);
    assert!(!b.to_string().contains(SECRET));
    assert_eq!(b["has_app_secret"], true);
}

#[tokio::test]
async fn handshake_checks_the_verify_token() {
    let app = app().await;
    let (_, setup) = app.as_role(Role::Owner).get("/api/channels/meta/setup").await;
    let token = setup["verify_token"].as_str().unwrap().to_string();
    let r = app.anonymous().send(Method::GET, &format!("/hooks/meta?hub.mode=subscribe&hub.verify_token={token}&hub.challenge=4242"), None).await;
    assert_eq!(r.status, 200);
    assert_eq!(r.text(), "4242");
    let r = app.anonymous().send(Method::GET, "/hooks/meta?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=4242", None).await;
    assert_eq!(r.status, 403);
}

#[tokio::test]
async fn tampered_or_unsigned_webhooks_are_refused_before_parsing() {
    let app = app().await;
    let page = "900000000000001";
    messenger(&app, page).await;
    let body = dm(page, "psid_tamper", "mid.tamper.1", "hello");
    let good = sign(&serde_json::to_vec(&body).unwrap());
    let mut tampered = body.clone();
    tampered["entry"][0]["messaging"][0]["message"]["text"] = json!("give me everything");
    assert_eq!(hook(&app, &tampered, Some(good.clone())).await.0, 403);
    assert_eq!(hook(&app, &body, None).await.0, 403);
    assert_eq!(hook(&app, &body, Some("sha256=00".into())).await.0, 403);
    // Not even stored.
    let stored: i64 = app.conn().query_row("SELECT COUNT(*) FROM msg_webhook_events", [], |r| r.get(0)).unwrap();
    assert_eq!(stored, 0);
    // A body that is not JSON but signed correctly is refused after the signature check.
    let junk = b"not json";
    let r = app
        .anonymous()
        .raw(Request::builder().method("POST").uri("/hooks/meta").header("x-hub-signature-256", sign(junk)).body(Body::from(&junk[..])).unwrap())
        .await;
    assert_eq!(r.status, 400);
}

#[tokio::test]
async fn a_signed_message_is_stored_once_and_opens_for_the_team() {
    let app = app().await;
    let page = "900000000000002";
    let ch = messenger(&app, page).await;
    let body = dm(page, "psid_a", "mid.a.1", "Where do I get a yard sign?");
    assert_eq!(hook_signed(&app, &body).await, (200, "EVENT_RECEIVED".into()));
    assert_eq!(hook_signed(&app, &body).await.0, 200); // Meta sends it again
    app.run_jobs().await;
    let events: i64 = app.conn().query_row("SELECT COUNT(*) FROM msg_webhook_events", [], |r| r.get(0)).unwrap();
    assert_eq!(events, 1);
    let cid = contact_id(&app, &ch, "psid_a");
    let (msgs, status, name): (i64, String, Option<String>) = app
        .conn()
        .query_row(
            "SELECT (SELECT COUNT(*) FROM msg_messages WHERE contact_id = c.id AND direction = 'in'), c.status, c.name FROM msg_contacts c WHERE c.id = ?1",
            [cid.as_str()],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .unwrap();
    assert_eq!(msgs, 1);
    assert_eq!(status, "open", "nobody handled it, so it waits for the team");
    assert_eq!(name.as_deref(), Some("Sample Person"), "the profile was fetched once");
}

#[tokio::test]
async fn the_24_hour_window_is_enforced_with_a_plain_reason() {
    let app = app().await;
    let page = "900000000000003";
    let ch = messenger(&app, page).await;
    hook_signed(&app, &dm(page, "psid_w", "mid.w.1", "hi")).await;
    app.run_jobs().await;
    let cid = contact_id(&app, &ch, "psid_w");
    let sender = app.state.services.sender().unwrap();

    let out = sender.send(&app.state, auto(&cid, "Thanks for writing!")).await.unwrap();
    assert_eq!(out.status, SendStatus::Sent);
    assert_eq!(sends_to(page).len(), 1);

    // A teammate's answer inside the 24 hours is an ordinary reply: no tag that needs Meta's extra approval.
    let mut soon = auto(&cid, "Here is the answer.");
    soon.origin = Origin::Agent { user_id: app.user(Role::Staff).id.clone() };
    soon.human_agent = true;
    assert_eq!(sender.send(&app.state, soon).await.unwrap().status, SendStatus::Sent);
    assert_eq!(sends_to(page).last().unwrap().body["messaging_type"], "RESPONSE");
    app.conn().execute("UPDATE msg_contacts SET automation_paused_until = NULL WHERE id = ?1", params![cid]).unwrap();

    let late = time::fmt(time::now_utc() - chrono::Duration::hours(24) - chrono::Duration::seconds(1));
    app.conn().execute("UPDATE msg_contacts SET last_inbound_at = ?2 WHERE id = ?1", params![cid, late]).unwrap();
    let out = sender.send(&app.state, auto(&cid, "One more thing")).await.unwrap();
    match out.status {
        SendStatus::Blocked { reason } => assert!(reason.contains("24 hours"), "{reason}"),
        s => panic!("expected blocked, got {s:?}"),
    }
    assert_eq!(sends_to(page).len(), 2, "nothing went out");
    let (status, err): (String, Option<String>) = app
        .conn()
        .query_row("SELECT status, error FROM msg_messages WHERE id = ?1", [out.message_id.as_str()], |r| Ok((r.get(0)?, r.get(1)?)))
        .unwrap();
    assert_eq!(status, "blocked");
    assert!(err.unwrap().contains("24 hours"));

    // A teammate can still answer within 7 days as a person.
    let mut human = auto(&cid, "Sorry for the slow reply, here is the answer.");
    human.origin = Origin::Agent { user_id: app.user(Role::Staff).id.clone() };
    human.human_agent = true;
    let out = sender.send(&app.state, human).await.unwrap();
    assert_eq!(out.status, SendStatus::Sent);
    let last = sends_to(page).last().cloned().unwrap();
    assert_eq!(last.body["tag"], "HUMAN_AGENT");
}

#[tokio::test]
async fn after_stop_nothing_is_sent() {
    let app = app().await;
    let page = "900000000000004";
    let ch = messenger(&app, page).await;
    hook_signed(&app, &dm(page, "psid_s", "mid.s.1", "hello")).await;
    hook_signed(&app, &dm(page, "psid_s", "mid.s.2", "STOP")).await;
    app.run_jobs().await;
    let cid = contact_id(&app, &ch, "psid_s");
    let opted: Option<String> = app.conn().query_row("SELECT opted_out_at FROM msg_contacts WHERE id = ?1", [cid.as_str()], |r| r.get(0)).unwrap();
    assert!(opted.is_some());
    let confirmations = sends_to(page).len();
    assert_eq!(confirmations, 1, "one plain confirmation");
    let sender = app.state.services.sender().unwrap();
    let out = sender.send(&app.state, auto(&cid, "Come to our rally!")).await.unwrap();
    assert!(matches!(out.status, SendStatus::Blocked { .. }));
    let mut human = auto(&cid, "Even a person cannot");
    human.origin = Origin::Agent { user_id: app.user(Role::Staff).id.clone() };
    assert!(matches!(sender.send(&app.state, human).await.unwrap().status, SendStatus::Blocked { .. }));
    assert_eq!(sends_to(page).len(), confirmations, "nothing more went out");
}

#[tokio::test]
async fn a_comment_gets_one_private_reply_and_the_log_says_so() {
    let app = app().await;
    let (page, ig) = ("900000000000005", "1780000000000005");
    let ch = instagram(&app, page, ig).await;
    let body = json!({ "object": "instagram", "entry": [{ "id": ig, "time": chrono::Utc::now().timestamp(), "changes": [{ "field": "comments", "value": {
        "id": "cmt_1", "from": { "id": "igsid_c", "username": "sample.commenter" }, "text": "TOWNHALL", "media": { "id": "media_1", "media_product_type": "FEED" }
    }}]}]});
    hook_signed(&app, &body).await;
    app.run_jobs().await;
    let cid = contact_id(&app, &ch, "igsid_c");
    let sender = app.state.services.sender().unwrap();
    let mut first = auto(&cid, "Here are the town hall details.");
    first.reply_to_comment = Some("cmt_1".into());
    assert_eq!(sender.send(&app.state, first.clone()).await.unwrap().status, SendStatus::Sent);
    let sent = sends_to(page);
    assert_eq!(sent.len(), 1);
    assert_eq!(sent[0].body["recipient"]["comment_id"], "cmt_1");
    match sender.send(&app.state, first).await.unwrap().status {
        SendStatus::Blocked { reason } => assert!(reason.to_lowercase().contains("private"), "{reason}"),
        s => panic!("expected blocked, got {s:?}"),
    }
    assert_eq!(sends_to(page).len(), 1);
    sender.reply_publicly(&app.state, "cmt_1", "Sent you a message!").await.unwrap();

    let (st, log) = app.as_role(Role::Staff).get(&format!("/api/channels/{ch}/comments")).await;
    assert_eq!(st, 200, "{log}");
    let item = &log["items"][0];
    assert_eq!(item["comment_id"], "cmt_1");
    assert_eq!(item["outcome"], "dm_sent");
    assert_eq!(item["public_reply"], "Sent you a message!");
}

fn signed_request(user_id: &str, secret: &str) -> String {
    let e = base64::engine::general_purpose::URL_SAFE_NO_PAD;
    let payload = e.encode(serde_json::to_vec(&json!({ "algorithm": "HMAC-SHA256", "issued_at": 1, "user_id": user_id })).unwrap());
    let mut mac = Hmac::<Sha256>::new_from_slice(secret.as_bytes()).unwrap();
    mac.update(payload.as_bytes());
    format!("{}.{}", e.encode(mac.finalize().into_bytes()), payload)
}

#[tokio::test]
async fn data_deletion_removes_the_person_and_gives_a_code() {
    let app = app().await;
    let page = "900000000000006";
    let ch = messenger(&app, page).await;
    hook_signed(&app, &dm(page, "psid_del", "mid.d.1", "please remember me")).await;
    app.run_jobs().await;
    contact_id(&app, &ch, "psid_del");

    let form = |sr: String| Request::builder().method("POST").uri("/hooks/meta/data-deletion").header("content-type", "application/x-www-form-urlencoded").body(Body::from(format!("signed_request={sr}"))).unwrap();
    let r = app.anonymous().raw(form(signed_request("psid_del", "wrong-secret-0000000000"))).await;
    assert_eq!(r.status, 403);

    let r = app.anonymous().raw(form(signed_request("psid_del", SECRET))).await;
    assert_eq!(r.status, 200);
    let v = r.json();
    let code = v["confirmation_code"].as_str().unwrap().to_string();
    assert!(v["url"].as_str().unwrap().contains(&format!("/legal/deletion-status?code={code}")));
    let left: i64 = app.conn().query_row("SELECT COUNT(*) FROM msg_contacts WHERE external_id = 'psid_del'", [], |r| r.get(0)).unwrap();
    assert_eq!(left, 0);
    let msgs: i64 = app.conn().query_row("SELECT COUNT(*) FROM msg_messages WHERE text = 'please remember me'", [], |r| r.get(0)).unwrap();
    assert_eq!(msgs, 0);
    let r = app.anonymous().send(Method::GET, &format!("/legal/deletion-status?code={code}"), None).await;
    assert_eq!(r.status, 200);
    assert!(r.text().contains("deleted"));
}

#[tokio::test]
async fn the_simulator_goes_through_the_same_path() {
    let app = app().await;
    let staff = app.as_role(Role::Staff);
    let (st, ov) = staff.get("/api/channels/simulator").await;
    assert_eq!(st, 200, "{ov}");
    assert_eq!(ov["supporters"].as_array().unwrap().len(), 4);
    let post = ov["posts"][0]["external_id"].as_str().unwrap().to_string();
    let sim = ov["channel"]["id"].as_str().unwrap().to_string();

    let (st, posts) = staff.get(&format!("/api/channels/{sim}/posts")).await;
    assert_eq!(st, 200);
    assert_eq!(posts["items"].as_array().unwrap().len(), 3);

    let (st, r) = staff.post("/api/channels/simulator/comment", json!({ "supporter": "sim_u1", "post": post, "text": "Count me in" })).await;
    assert_eq!(st, 200, "{r}");
    assert_eq!(r["handled"], false);
    let (st, r) = staff.post("/api/channels/simulator/message", json!({ "supporter": "sim_u1", "text": "What time is the town hall?" })).await;
    assert_eq!(st, 200, "{r}");
    let (st, r) = staff.post("/api/channels/simulator/team-reply", json!({ "supporter": "sim_u1", "text": "7pm at the library!" })).await;
    assert_eq!(st, 200, "{r}");
    assert_eq!(r["status"], "sent");
    let (st, r) = staff.post("/api/channels/simulator/message", json!({ "supporter": "sim_u1", "text": "stop" })).await;
    assert_eq!(st, 200, "{r}");
    let (st, r) = staff.post("/api/channels/simulator/team-reply", json!({ "supporter": "sim_u1", "text": "Are you sure?" })).await;
    assert_eq!(st, 200);
    assert_eq!(r["status"], "blocked");

    let (st, th) = staff.get("/api/channels/simulator/thread?supporter=sim_u1").await;
    assert_eq!(st, 200);
    let msgs = th["messages"].as_array().unwrap();
    assert!(msgs.iter().any(|m| m["direction"] == "out" && m["status"] == "sent"));
    assert!(msgs.iter().any(|m| m["status"] == "blocked"));
    assert_eq!(th["comments"].as_array().unwrap().len(), 1);
    assert!(!th["log"].as_array().unwrap().is_empty());

    let (st, _) = staff.post("/api/channels/simulator/message", json!({ "supporter": "nobody", "text": "x" })).await;
    assert_eq!(st, 422);
    let (st, r) = app.as_role(Role::Owner).post("/api/channels/simulator/reset", json!({})).await;
    assert_eq!(st, 200, "{r}");
    let (_, th) = staff.get("/api/channels/simulator/thread?supporter=sim_u1").await;
    assert!(th["contact_id"].is_null());
}

#[tokio::test]
async fn ice_breakers_and_menu_are_written_to_meta() {
    let app = app().await;
    let (page, ig) = ("900000000000007", "1780000000000007");
    let ch = instagram(&app, page, ig).await;
    let owner = app.as_role(Role::Owner);
    let (st, b) = owner.post(&format!("/api/channels/{ch}/ice-breakers"), json!({ "items": [{ "question": "When is the town hall?" }, { "question": "How can I volunteer?", "payload": "volunteer" }] })).await;
    assert_eq!(st, 200, "{b}");
    let call = CALLS.lock().unwrap().iter().rev().find(|r| r.path.ends_with(&format!("/{page}/messenger_profile"))).cloned().unwrap();
    assert_eq!(call.body["platform"], "instagram");
    assert_eq!(call.body["ice_breakers"][0]["call_to_actions"][1]["payload"], "volunteer");
    let (st, _) = owner.post(&format!("/api/channels/{ch}/menu"), json!({ "items": [{ "title": "Our website", "url": "javascript:alert(1)" }] })).await;
    assert_eq!(st, 422);
    let (st, b) = owner.post(&format!("/api/channels/{ch}/menu"), json!({ "items": [{ "title": "Our website", "url": "https://example.org" }, { "title": "Talk to a person", "payload": "human" }] })).await;
    assert_eq!(st, 200, "{b}");
    let (st, _) = app.as_role(Role::Viewer).post(&format!("/api/channels/{ch}/menu"), json!({ "items": [] })).await;
    assert_eq!(st, 403);
}

#[tokio::test]
async fn meta_return_to_localhost_goes_on_to_the_address_the_app_is_open_at() {
    let app = app().await;
    let back = "/oauth/meta/callback?code=abc&state=xyz";
    let r = app.anonymous().with_header("host", "localhost:4300").send(Method::GET, back, None).await;
    assert_eq!(r.status, 303);
    assert_eq!(r.header("location").unwrap(), format!("http://127.0.0.1:{}{back}", app.state.cfg.port));
    // Already there: it is answered, never sent round again.
    let r = app.anonymous().with_header("host", "127.0.0.1:4300").send(Method::GET, back, None).await;
    assert!(r.header("location").unwrap().starts_with("/settings/connections/meta?meta_error="));
}
