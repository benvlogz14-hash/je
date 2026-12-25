//! API tests for the Flows module, against a stand-in Sender (records every message, private reply and public
//! reply) and a stand-in assistant. Sample people are made up.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use hq_core::async_trait::async_trait;
use hq_core::contacts::{self, ContactSeed};
use hq_core::messaging::{Button, CommentRef, Content, InboundEvent, InboundKind, OutMessage, SendOutcome, SendStatus};
use hq_core::prelude::*;
use hq_core::services::{Ai, AiReply, AiRequest, Sender};
use hq_devkit::test::TestApp;

const CH: &str = "chn_test";
const IG: &str = "chn_ig";

#[derive(Default)]
struct StandIn {
    sent: Mutex<Vec<OutMessage>>,
    public: Mutex<Vec<(String, String)>>,
    follower: Mutex<Option<bool>>,
    block: AtomicBool,
}

#[async_trait]
impl Sender for StandIn {
    async fn send(&self, _state: &AppState, msg: OutMessage) -> Result<SendOutcome> {
        let blocked = self.block.load(Ordering::SeqCst);
        self.sent.lock().unwrap().push(msg);
        Ok(SendOutcome {
            message_id: ids::new_id("msg"),
            status: if blocked { SendStatus::Blocked { reason: "Outside the 24-hour window.".into() } } else { SendStatus::Sent },
        })
    }
    async fn reply_publicly(&self, _state: &AppState, comment_id: &str, text: &str) -> Result<()> {
        self.public.lock().unwrap().push((comment_id.into(), text.into()));
        Ok(())
    }
    async fn is_follower(&self, _state: &AppState, _contact_id: &str) -> Result<Option<bool>> {
        Ok(*self.follower.lock().unwrap())
    }
}

impl StandIn {
    fn texts(&self) -> Vec<String> {
        self.sent.lock().unwrap().iter().map(|m| text_of(&m.content)).collect()
    }
    fn last(&self) -> OutMessage {
        self.sent.lock().unwrap().last().cloned().expect("a message was sent")
    }
    fn count(&self) -> usize {
        self.sent.lock().unwrap().len()
    }
}

fn text_of(c: &Content) -> String {
    match c {
        Content::Text { text, .. } => text.clone(),
        Content::Image { url, .. } => url.clone(),
        Content::Card { card } => card.title.clone(),
        Content::Cards { cards } => cards.first().map(|c| c.title.clone()).unwrap_or_default(),
    }
}

/// The payload of the quick reply or button with this title on a message.
fn tap_payload(m: &OutMessage, title: &str) -> String {
    match &m.content {
        Content::Text { quick_replies, buttons, .. } => {
            if let Some(q) = quick_replies.iter().find(|q| q.title == title) {
                return q.payload.clone();
            }
            for b in buttons {
                if let Button::Postback { title: t, payload } = b {
                    if t == title {
                        return payload.clone();
                    }
                }
            }
            panic!("no {title} on the message");
        }
        _ => panic!("not a text message"),
    }
}

struct FakeAi(Value);

#[async_trait]
impl Ai for FakeAi {
    async fn ask(&self, _state: &AppState, _req: AiRequest) -> Result<AiReply> {
        Ok(AiReply { text: String::new(), json: Some(self.0.clone()), model: "stand-in".into(), cost_micros: 0 })
    }
}

async fn setup() -> (TestApp, Arc<StandIn>) {
    let app = hq_devkit::test::app(vec![hq_flows::module()]).await;
    let s = prepare(&app);
    (app, s)
}

fn prepare(app: &TestApp) -> Arc<StandIn> {
    let s = Arc::new(StandIn::default());
    app.state.services.set_sender(s.clone());
    let c = app.conn();
    for (id, kind) in [(CH, "simulator"), (IG, "instagram")] {
        c.execute(
            "INSERT OR IGNORE INTO msg_channels (id, kind, name, external_id, username, status, config_json, connected_at, created_at)
             VALUES (?1, ?2, 'Test account', ?1, 'jane.sample', 'connected', '{}', ?3, ?3)",
            params![id, kind, time::now()],
        )
        .unwrap();
    }
    s
}

fn person(app: &TestApp, ext: &str, name: &str) -> String {
    person_on(app, CH, ext, name)
}

fn person_on(app: &TestApp, ch: &str, ext: &str, name: &str) -> String {
    let c = app.conn();
    let (p, _) = contacts::upsert_external(
        &c,
        ch,
        ext,
        ContactSeed { name: Some(name.into()), username: Some(format!("{ext}.sample")), avatar_url: None, is_follower: None, follower_count: None, source: None },
    )
    .unwrap();
    // A recent message from them, so Meta's window is open.
    c.execute("UPDATE msg_contacts SET last_inbound_at = ?2 WHERE id = ?1", params![p.id, time::now()]).unwrap();
    p.id
}

fn ev(cid: &str, kind: InboundKind, text: Option<&str>, payload: Option<&str>) -> InboundEvent {
    InboundEvent {
        channel_id: CH.into(),
        contact_id: cid.into(),
        is_new_contact: false,
        kind,
        text: text.map(String::from),
        payload: payload.map(String::from),
        message_id: None,
        comment: None,
        referral: None,
        at: time::now(),
    }
}

async fn say(app: &TestApp, cid: &str, text: &str) -> bool {
    app.state.services.dispatch_inbound(&app.state, &ev(cid, InboundKind::Message, Some(text), None)).await
}

async fn tap(app: &TestApp, cid: &str, payload: &str) -> bool {
    app.state.services.dispatch_inbound(&app.state, &ev(cid, InboundKind::QuickReply, Some("tap"), Some(payload))).await
}

async fn comment(app: &TestApp, cid: &str, comment_id: &str, text: &str) -> bool {
    let mut e = ev(cid, InboundKind::Comment, Some(text), None);
    e.comment = Some(CommentRef { comment_id: comment_id.into(), post_external_id: Some("sim_post_townhall".into()), text: Some(text.into()) });
    app.state.services.dispatch_inbound(&app.state, &e).await
}

fn node(id: &str, kind: &str, data: Value) -> Value {
    json!({ "id": id, "type": kind, "x": 0, "y": 0, "data": data })
}

fn msg(text: &str, next: Option<&str>) -> Value {
    json!({ "parts": [{ "kind": "text", "text": text }], "next": next })
}

fn graph(start: &str, nodes: Vec<Value>) -> Value {
    json!({ "version": 1, "start": start, "nodes": nodes })
}

async fn live_flow(app: &TestApp, name: &str, g: Value, triggers: Vec<(&str, Value)>) -> String {
    let owner = app.as_role(Role::Owner);
    let (s, f) = owner.post("/api/flows", json!({ "name": name, "graph": g })).await;
    assert_eq!(s, 200, "{f}");
    let id = f["id"].as_str().unwrap().to_string();
    for (k, c) in triggers {
        let (s, t) = owner.post(&format!("/api/flows/{id}/triggers"), json!({ "kind": k, "config": c })).await;
        assert_eq!(s, 200, "{t}");
    }
    let (s, b) = owner.post(&format!("/api/flows/{id}/publish"), json!({})).await;
    assert_eq!(s, 200, "{b}");
    assert_eq!(b["status"], "live");
    id
}

fn run_of(app: &TestApp, flow: &str, cid: &str) -> Value {
    let c = app.conn();
    db::row(&c, "SELECT * FROM flow_runs WHERE flow_id = ?1 AND contact_id = ?2 ORDER BY started_at DESC, rowid DESC LIMIT 1", params![flow, cid])
        .unwrap()
        .expect("a run")
}

fn event_kinds(app: &TestApp, run: &str) -> Vec<String> {
    let c = app.conn();
    let mut st = c.prepare("SELECT kind FROM flow_events WHERE run_id = ?1 ORDER BY at, rowid").unwrap();
    let v = st.query_map([run], |r| r.get::<_, String>(0)).unwrap().map(|r| r.unwrap()).collect();
    v
}

fn ask_node(prompt: &str, save_to: &str, validate: &str, next: &str, fail: &str) -> Value {
    json!({ "prompt": prompt, "save_to": save_to, "validate": validate, "max_tries": 2, "retry_text": "That does not look right. Try again?", "next": next, "fail_next": fail })
}

// ----- the tests ---------------------------------------------------------------------------------------------------

#[tokio::test]
async fn keyword_message_ask_condition_split_action_end() {
    let (app, s) = setup().await;
    app.conn().execute("INSERT INTO msg_fields (key, label, type, created_at) VALUES ('team', 'Team', 'text', ?1)", [time::now()]).unwrap();
    let g = graph(
        "m1",
        vec![
            node("m1", "message", json!({
                "parts": [{ "kind": "text", "text": "Hi {{first_name}}! Want to join {{campaign}}?" }],
                "quick_replies": [{ "id": "yes", "title": "Yes please", "next": "a1" }, { "id": "no", "title": "No", "next": "bye" }],
                "other_reply_next": "bye"
            })),
            node("a1", "ask", ask_node("What is your email?", "email", "email", "act", "bye")),
            node("act", "action", json!({ "actions": [
                { "kind": "add_tag", "tag": "joined" }, { "kind": "set_field", "key": "team", "value": "blue" }, { "kind": "goal", "name": "Joined" }
            ], "next": "c1" })),
            node("c1", "condition", json!({ "rules": { "mode": "all", "rules": [{ "field": "tag", "op": "is", "value": "joined" }] }, "then": "sp", "else": "bye" })),
            node("sp", "split", json!({ "branches": [{ "id": "a", "label": "A", "weight": 50, "next": "m2" }, { "id": "b", "label": "B", "weight": 50, "next": "m2" }] })),
            node("m2", "message", msg("Welcome to team {{field.team}}, {{first_name}}.", Some("end"))),
            node("bye", "message", msg("No problem. Have a good day!", Some("end"))),
            node("end", "end", json!({})),
        ],
    );
    let fid = live_flow(&app, "Join", g, vec![("keyword", json!({ "match": "contains", "keywords": ["join"] }))]).await;
    let p = person(&app, "u1", "Sam Rivera");

    assert!(say(&app, &p, "I want to JOIN").await);
    let camp = Campaign::load(&app.state).await.unwrap().name;
    let camp = if camp.trim().is_empty() { "the campaign".into() } else { camp };
    assert_eq!(s.texts().last().unwrap(), &format!("Hi Sam! Want to join {camp}?"));
    let pay = tap_payload(&s.last(), "Yes please");
    assert!(tap(&app, &p, &pay).await);
    assert_eq!(s.texts().last().unwrap(), "What is your email?");
    // The same tap again is handled once.
    let before = s.count();
    assert!(tap(&app, &p, &pay).await);
    assert_eq!(s.count(), before);

    assert!(say(&app, &p, "not an email").await);
    assert_eq!(s.texts().last().unwrap(), "That does not look right. Try again?");
    assert!(say(&app, &p, "Sam@Example.org").await);
    assert_eq!(s.texts().last().unwrap(), "Welcome to team blue, Sam.");

    let c = app.conn();
    let contact = contacts::get(&c, &p).unwrap().unwrap();
    assert_eq!(contact.email.as_deref(), Some("sam@example.org"));
    assert_eq!(contact.fields["team"], "blue");
    assert!(contacts::tags(&c, &p).unwrap().contains(&"joined".to_string()));
    let run = run_of(&app, &fid, &p);
    assert_eq!(run["status"], "done");
    assert_eq!(run["flow_version"], 1);
    let kinds = event_kinds(&app, run["id"].as_str().unwrap());
    for k in ["start", "enter", "sent", "click", "input_bad", "input_ok", "goal", "branch", "end"] {
        assert!(kinds.iter().any(|x| x == k), "missing {k} in {kinds:?}");
    }
    // Typing instead of tapping takes the other-reply path.
    let p2 = person(&app, "u2", "Priya Patel");
    assert!(say(&app, &p2, "join").await);
    assert!(say(&app, &p2, "maybe later").await);
    assert_eq!(s.texts().last().unwrap(), "No problem. Have a good day!");

    // Numbers.
    let owner = app.as_role(Role::Owner);
    let (st, stats) = owner.get(&format!("/api/flows/{fid}/stats")).await;
    assert_eq!(st, 200);
    assert_eq!(stats["started"], 2);
    assert_eq!(stats["completed"], 2);
    let (st, nodes) = owner.get(&format!("/api/flows/{fid}/stats/nodes")).await;
    assert_eq!(st, 200);
    assert_eq!(nodes["nodes"]["m1"]["entered"], 2);
    assert_eq!(nodes["nodes"]["m1"]["outlets"]["yes"], 1);
    assert_eq!(nodes["nodes"]["a1"]["answers_saved"], 1);
    let (_, list) = owner.get("/api/flows").await;
    let item = list["items"].as_array().unwrap().iter().find(|i| i["id"] == fid.as_str()).unwrap().clone();
    assert_eq!(item["runs_7d"], 2);
    assert_eq!(item["completion_rate"], 1.0);
    assert_eq!(item["triggers"][0]["kind"], "keyword");
    assert!(item["triggers"][0]["summary"].as_str().unwrap().contains("JOIN"));
}

#[tokio::test]
async fn waits_survive_a_restart() {
    let app = hq_devkit::test::app(vec![hq_flows::module()]).await;
    let s = prepare(&app);
    let g = graph(
        "m1",
        vec![
            node("m1", "message", msg("First", Some("d1"))),
            node("d1", "delay", json!({ "seconds": 3600, "next": "m2" })),
            node("m2", "message", msg("An hour later", Some("end"))),
            node("end", "end", json!({})),
        ],
    );
    let fid = live_flow(&app, "Later", g, vec![]).await;
    let p = person(&app, "u1", "Sam Rivera");
    let (st, b) = app.as_role(Role::Staff).post(&format!("/api/flows/{fid}/start"), json!({ "contact_id": p })).await;
    assert_eq!(st, 200, "{b}");
    assert!(b["run_id"].as_str().unwrap().starts_with("run"));
    assert_eq!(s.texts(), vec!["First"]);
    let run = run_of(&app, &fid, &p);
    assert_eq!(run["status"], "waiting");
    assert_eq!(run["waiting_for"], "delay");
    // Not due yet: nothing happens.
    app.run_jobs().await;
    assert_eq!(s.count(), 1);

    // A second server on the same data folder (the first one "restarted"), with time moved past the wait.
    let dir = app.state.cfg.data_dir.clone();
    let app2 = hq_devkit::test::app_with(vec![hq_flows::module()], move |cfg| cfg.data_dir = dir).await;
    let s2 = prepare(&app2);
    let past = time::fmt(time::now_utc() - chrono::Duration::seconds(5));
    let c = app2.conn();
    c.execute("UPDATE flow_runs SET wait_until = ?2 WHERE id = ?1", params![run["id"].as_str().unwrap(), past]).unwrap();
    let n = c
        .execute(
            "UPDATE jobs SET run_at = ?1, payload = json_set(payload, '$.until', ?1) WHERE kind = 'flows.resume' AND status = 'queued'",
            [&past],
        )
        .unwrap();
    assert_eq!(n, 1);
    app2.run_jobs().await;
    assert_eq!(s2.texts(), vec!["An hour later"]);
    assert_eq!(run_of(&app2, &fid, &p)["status"], "done");
}

#[tokio::test]
async fn opted_out_people_never_enter() {
    let (app, s) = setup().await;
    let g = graph("m1", vec![node("m1", "message", msg("Hello", Some("q"))), node("q", "ask", ask_node("ZIP?", "zip", "zip", "end", "end")), node("end", "end", json!({}))]);
    let fid = live_flow(&app, "Hi", g, vec![("keyword", json!({ "keywords": ["hello"] }))]).await;
    let p = person(&app, "u1", "Sam Rivera");
    app.conn().execute("UPDATE msg_contacts SET opted_out_at = ?2 WHERE id = ?1", params![p, time::now()]).unwrap();
    assert!(!say(&app, &p, "hello").await);
    let (st, b) = app.as_role(Role::Owner).post(&format!("/api/flows/{fid}/start"), json!({ "contact_id": p })).await;
    assert_eq!(st, 422, "{b}");
    let n: i64 = app.conn().query_row("SELECT COUNT(*) FROM flow_runs WHERE contact_id = ?1", [&p], |r| r.get(0)).unwrap();
    assert_eq!(n, 0);
    assert_eq!(s.count(), 0);

    // Someone in a run who opts out is taken out of it (Channels calls stop_for).
    let p2 = person(&app, "u2", "Priya Patel");
    assert!(say(&app, &p2, "hello").await);
    assert_eq!(run_of(&app, &fid, &p2)["status"], "waiting");
    let stopped = app.state.services.flows().unwrap().stop_for(&app.state, &p2, "They asked us to stop.").await.unwrap();
    assert_eq!(stopped, 1);
    assert_eq!(run_of(&app, &fid, &p2)["status"], "stopped");
    // A person handling the conversation pauses automation too.
    let p3 = person(&app, "u3", "Marcus Lee");
    let later = time::fmt(time::now_utc() + chrono::Duration::days(1));
    app.conn().execute("UPDATE msg_contacts SET automation_paused_until = ?2 WHERE id = ?1", params![p3, later]).unwrap();
    assert!(!say(&app, &p3, "hello").await);
}

#[tokio::test]
async fn comment_to_dm_end_to_end() {
    let (app, s) = setup().await;
    let g = graph(
        "m1",
        vec![
            node("m1", "message", json!({
                "parts": [{ "kind": "text", "text": "Thanks for commenting, {{first_name}}! Here are the town hall details." }],
                "buttons": [{ "id": "rsvp", "title": "RSVP", "action": "url", "url": "https://example.org/rsvp" }],
                "next": "cr"
            })),
            node("cr", "comment_reply", json!({ "variants": ["See you there!"], "next": "end" })),
            node("end", "end", json!({})),
        ],
    );
    let fid = live_flow(
        &app,
        "Town hall",
        g,
        vec![("comment", json!({ "posts": "any", "keywords": ["townhall"], "once_per_person": true, "public_replies": ["Sent!", "Check your DMs.", "On its way."] }))],
    )
    .await;
    let mut people = Vec::new();
    for (i, n) in ["Sam Rivera", "Priya Patel", "Marcus Lee", "Ava Thompson"].iter().enumerate() {
        let p = person(&app, &format!("u{i}"), n);
        assert!(comment(&app, &p, &format!("cm{i}"), "TOWNHALL please").await);
        people.push(p);
    }
    let sent = s.sent.lock().unwrap().clone();
    assert_eq!(sent.len(), 4);
    for (i, m) in sent.iter().enumerate() {
        // The first message is the private reply to their comment.
        assert_eq!(m.reply_to_comment.as_deref(), Some(format!("cm{i}").as_str()));
        match &m.content {
            Content::Text { buttons, .. } => match &buttons[0] {
                Button::Url { url, .. } => assert!(url.contains("/l/"), "{url}"),
                b => panic!("{b:?}"),
            },
            c => panic!("{c:?}"),
        }
    }
    let public = s.public.lock().unwrap().clone();
    // The flow answers in public itself, so the trigger's wordings are not added: one public reply per comment.
    let trigger_replies: Vec<&String> = public.iter().map(|(_, t)| t).filter(|t| *t != "See you there!").collect();
    assert!(trigger_replies.is_empty(), "two public replies under one comment: {public:?}");
    assert_eq!(public.iter().filter(|(_, t)| t == "See you there!").count(), 4);
    // Once per person, and only on matching comments.
    assert!(!comment(&app, &people[0], "cm9", "TOWNHALL again").await);
    let p5 = person(&app, "u9", "Dana Example");
    assert!(!comment(&app, &p5, "cm10", "nice photo").await);
    assert_eq!(s.count(), 4);
    // Every person got their own tracked link.
    let n: i64 = app.conn().query_row("SELECT COUNT(DISTINCT contact_id) FROM links WHERE source_type = 'flow' AND source_id = ?1", [&fid], |r| r.get(0)).unwrap();
    assert_eq!(n, 4);
    assert_eq!(run_of(&app, &fid, &people[0])["trigger_kind"], "comment");
}

#[tokio::test]
async fn trigger_public_replies_rotate_when_the_flow_has_no_reply_step() {
    let (app, s) = setup().await;
    let g = graph("m1", vec![node("m1", "message", msg("Here are the town hall details.", Some("end"))), node("end", "end", json!({}))]);
    live_flow(
        &app,
        "Town hall",
        g,
        vec![("comment", json!({ "posts": "any", "keywords": ["townhall"], "public_replies": ["Sent!", "Check your DMs.", "On its way."] }))],
    )
    .await;
    for (i, n) in ["Sam Rivera", "Priya Patel", "Marcus Lee", "Ava Thompson"].iter().enumerate() {
        let p = person(&app, &format!("u{i}"), n);
        assert!(comment(&app, &p, &format!("cm{i}"), "TOWNHALL").await);
    }
    let public = s.public.lock().unwrap().clone();
    assert_eq!(public.len(), 4, "{public:?}");
    let mut ids: Vec<&String> = public.iter().map(|(c, _)| c).collect();
    ids.dedup();
    assert_eq!(ids.len(), 4, "one public reply per comment");
    for w in public.windows(2) {
        assert_ne!(w[0].1, w[1].1, "the same public reply twice in a row");
    }
}

#[tokio::test]
async fn every_trigger_kind_starts_its_flow() {
    let (app, s) = setup().await;
    let one = |k: &str| graph("m", vec![node("m", "message", msg(&format!("K:{k}"), Some("e"))), node("e", "end", json!({}))]);
    live_flow(&app, "Story", one("story_reply"), vec![("story_reply", json!({}))]).await;
    live_flow(&app, "Mention", one("story_mention"), vec![("story_mention", json!({}))]).await;
    live_flow(&app, "Welcome", one("welcome"), vec![("welcome", json!({}))]).await;
    live_flow(&app, "Default", one("default_reply"), vec![("default_reply", json!({ "cooldown_hours": 12 }))]).await;
    live_flow(&app, "Ref", one("ref_link"), vec![("ref_link", json!({ "ref": "rally" }))]).await;
    live_flow(&app, "Ice", one("ice_breaker"), vec![("ice_breaker", json!({ "question": "How can I help?" }))]).await;
    live_flow(&app, "Menu", one("menu"), vec![("menu", json!({ "title": "Volunteer" }))]).await;
    live_flow(&app, "Live", one("live_comment"), vec![("live_comment", json!({}))]).await;
    live_flow(&app, "Kw", one("keyword"), vec![("keyword", json!({ "match": "is", "keywords": ["vote"] }))]).await;

    let p = person(&app, "u1", "Sam Rivera");
    let mut e = ev(&p, InboundKind::Message, Some("hello there"), None);
    e.is_new_contact = true;
    assert!(app.state.services.dispatch_inbound(&app.state, &e).await);
    assert_eq!(s.texts().last().unwrap(), "K:welcome");
    assert!(say(&app, &p, "something random").await);
    assert_eq!(s.texts().last().unwrap(), "K:default_reply");
    // The default reply waits out its quiet time.
    assert!(!say(&app, &p, "something else").await);
    assert!(say(&app, &p, "Vote").await);
    assert_eq!(s.texts().last().unwrap(), "K:keyword");
    assert!(say(&app, &p, "How can I help?").await);
    assert_eq!(s.texts().last().unwrap(), "K:ice_breaker");
    assert!(app.state.services.dispatch_inbound(&app.state, &ev(&p, InboundKind::Postback, Some("Volunteer"), Some("Volunteer"))).await);
    assert_eq!(s.texts().last().unwrap(), "K:menu");
    assert!(app.state.services.dispatch_inbound(&app.state, &ev(&p, InboundKind::StoryReply, Some("love this"), None)).await);
    assert_eq!(s.texts().last().unwrap(), "K:story_reply");
    assert!(app.state.services.dispatch_inbound(&app.state, &ev(&p, InboundKind::StoryMention, None, None)).await);
    assert_eq!(s.texts().last().unwrap(), "K:story_mention");
    let mut r = ev(&p, InboundKind::Referral, None, None);
    r.referral = Some("rally".into());
    assert!(app.state.services.dispatch_inbound(&app.state, &r).await);
    assert_eq!(s.texts().last().unwrap(), "K:ref_link");
    let mut lc = ev(&p, InboundKind::LiveComment, Some("go jane"), None);
    lc.comment = Some(CommentRef { comment_id: "live1".into(), post_external_id: Some("live".into()), text: Some("go jane".into()) });
    assert!(app.state.services.dispatch_inbound(&app.state, &lc).await);
    assert_eq!(s.texts().last().unwrap(), "K:live_comment");
    assert_eq!(s.last().reply_to_comment.as_deref(), Some("live1"));
    // A paused flow does not start.
    let owner = app.as_role(Role::Owner);
    let (_, list) = owner.get("/api/flows").await;
    let kw = list["items"].as_array().unwrap().iter().find(|i| i["name"] == "Kw").unwrap()["id"].as_str().unwrap().to_string();
    let (st, b) = owner.post(&format!("/api/flows/{kw}/pause"), json!({})).await;
    assert_eq!(st, 200, "{b}");
    assert_eq!(b["status"], "paused");
    let p2 = person(&app, "u2", "Priya Patel");
    say(&app, &p2, "vote").await;
    assert_ne!(s.texts().last().unwrap(), "K:keyword");
}

#[tokio::test]
async fn follow_gate_ai_handoff_and_start_flow() {
    let (app, s) = setup().await;
    let b_id = live_flow(&app, "B", graph("m", vec![node("m", "message", msg("Now in flow B", Some("e"))), node("e", "end", json!({}))]), vec![]).await;
    let gate = graph(
        "fg",
        vec![
            node("fg", "follow_gate", json!({ "prompt": "Follow us first, then tap below.", "button_title": "I followed", "not_yet_text": "Not yet! Follow and tap again.", "next": "ok", "else_next": "end" })),
            node("ok", "message", msg("Thanks for following!", Some("sf"))),
            node("sf", "start_flow", json!({ "flow_id": b_id })),
            node("end", "end", json!({})),
        ],
    );
    let gate_id = live_flow(&app, "Gate", gate, vec![("keyword", json!({ "keywords": ["gate"] }))]).await;
    *s.follower.lock().unwrap() = Some(false);
    let p = person(&app, "u1", "Sam Rivera");
    assert!(say(&app, &p, "gate").await);
    assert_eq!(s.texts().last().unwrap(), "Follow us first, then tap below.");
    let pay = tap_payload(&s.last(), "I followed");
    assert!(tap(&app, &p, &pay).await);
    assert_eq!(s.texts().last().unwrap(), "Not yet! Follow and tap again.");
    *s.follower.lock().unwrap() = Some(true);
    let pay = tap_payload(&s.last(), "I followed");
    assert!(tap(&app, &p, &pay).await);
    let t = s.texts();
    assert_eq!(&t[t.len() - 2..], &["Thanks for following!".to_string(), "Now in flow B".to_string()]);
    assert_eq!(run_of(&app, &gate_id, &p)["status"], "done");
    assert_eq!(run_of(&app, &b_id, &p)["status"], "done");

    // The AI step with no assistant set up hands to a person.
    let ai = graph(
        "ai",
        vec![
            node("ai", "ai", json!({ "instructions": "Answer questions about voting.", "max_turns": 1, "next": "end", "handoff_next": "h" })),
            node("h", "handoff", json!({ "message": "A person from the team will reply here soon.", "note": "Voting question" })),
            node("end", "end", json!({})),
        ],
    );
    let ai_id = live_flow(&app, "Ask", ai, vec![("keyword", json!({ "keywords": ["question"] }))]).await;
    let p2 = person(&app, "u2", "Priya Patel");
    assert!(say(&app, &p2, "I have a question about voting").await);
    assert_eq!(s.texts().last().unwrap(), "A person from the team will reply here soon.");
    let c = app.conn();
    let contact = contacts::get(&c, &p2).unwrap().unwrap();
    assert!(contact.automation_paused(time::now_utc()));
    assert_eq!(contact.status, "open");
    let kinds = event_kinds(&app, run_of(&app, &ai_id, &p2)["id"].as_str().unwrap());
    assert!(kinds.contains(&"handoff".to_string()), "{kinds:?}");
    // Paused people are left to the team.
    assert!(!say(&app, &p2, "question again").await);

    // With an assistant that is sure, it answers.
    app.state.services.set_ai(Arc::new(FakeAi(json!({ "reply": "Polls are open 6am to 9pm.", "handoff": false }))));
    let p3 = person(&app, "u3", "Marcus Lee");
    assert!(say(&app, &p3, "question: when do polls open?").await);
    assert_eq!(s.texts().last().unwrap(), "Polls are open 6am to 9pm.");
    assert_eq!(run_of(&app, &ai_id, &p3)["status"], "done");
    // And an unsure assistant hands off.
    app.state.services.set_ai(Arc::new(FakeAi(json!({ "reply": "", "handoff": true }))));
    let p4 = person(&app, "u4", "Ava Thompson");
    assert!(say(&app, &p4, "question about my ballot").await);
    assert_eq!(s.texts().last().unwrap(), "A person from the team will reply here soon.");
}

#[tokio::test]
async fn window_closed_parks_the_run_until_they_write() {
    let (app, s) = setup().await;
    let g = graph("m1", vec![node("m1", "message", msg("Reminder: the rally is tomorrow!", Some("e"))), node("e", "end", json!({}))]);
    let fid = live_flow(&app, "Remind", g, vec![]).await;
    let p = person(&app, "u1", "Sam Rivera");
    s.block.store(true, Ordering::SeqCst);
    let (st, _) = app.as_role(Role::Owner).post(&format!("/api/flows/{fid}/start"), json!({ "contact_id": p })).await;
    assert_eq!(st, 200);
    assert_eq!(run_of(&app, &fid, &p)["waiting_for"], "window");
    s.block.store(false, Ordering::SeqCst);
    assert!(say(&app, &p, "hi").await);
    assert_eq!(s.texts().last().unwrap(), "Reminder: the rally is tomorrow!");
    assert_eq!(run_of(&app, &fid, &p)["status"], "done");
}

#[tokio::test]
async fn validation_versions_and_conflicts() {
    let (app, s) = setup().await;
    let owner = app.as_role(Role::Owner);
    let bad = graph(
        "m1",
        vec![node("m1", "message", json!({
            "parts": [{ "kind": "text", "text": "Pick" }],
            "buttons": [{ "id": "a", "title": "A" }, { "id": "b", "title": "B", "next": "m1" }, { "id": "c", "title": "C", "next": "m1" }, { "id": "d", "title": "D", "next": "m1" }]
        }))],
    );
    let (st, v) = owner.post("/api/flows/validate", json!({ "graph": bad })).await;
    assert_eq!(st, 200);
    assert_eq!(v["ok"], false);
    let msgs: Vec<String> = v["problems"].as_array().unwrap().iter().map(|p| p["message"].as_str().unwrap().to_string()).collect();
    assert!(msgs.iter().any(|m| m.contains("3 buttons")), "{msgs:?}");
    assert!(msgs.iter().all(|m| !m.contains('\u{2014}')));
    let (st, v) = owner.post("/api/flows/validate", json!({ "graph": { "nodes": [] } })).await;
    assert_eq!(st, 200);
    assert_eq!(v["ok"], false);
    let (st, f) = owner.post("/api/flows", json!({ "name": "Broken", "graph": bad })).await;
    assert_eq!(st, 200);
    let bid = f["id"].as_str().unwrap();
    let (st, e) = owner.post(&format!("/api/flows/{bid}/publish"), json!({})).await;
    assert_eq!(st, 422);
    assert!(e["error"].as_str().unwrap_or(&e.to_string()).contains("Fix this before publishing"), "{e}");
    let (st, _) = owner.put(&format!("/api/flows/{bid}/graph"), json!({ "graph": { "nodes": [{ "id": "x", "type": "launch_rocket" }] } })).await;
    assert_eq!(st, 422);

    // Versions: a run keeps the version it started on.
    let v1 = graph(
        "m1",
        vec![
            node("m1", "message", json!({ "parts": [{ "kind": "text", "text": "Version one" }], "quick_replies": [{ "id": "go", "title": "Go", "next": "m2" }] })),
            node("m2", "message", msg("Version one, step two", Some("e"))),
            node("e", "end", json!({})),
        ],
    );
    let fid = live_flow(&app, "Versioned", v1, vec![]).await;
    let p = person(&app, "u1", "Sam Rivera");
    owner.post(&format!("/api/flows/{fid}/start"), json!({ "contact_id": p })).await;
    let pay = tap_payload(&s.last(), "Go");
    let (_, d) = owner.get(&format!("/api/flows/{fid}")).await;
    let rev = d["draft_rev"].as_i64().unwrap();
    assert_eq!(d["unpublished_changes"], false);
    let mut v2 = d["graph"].clone();
    v2["nodes"][1]["data"]["parts"][0]["text"] = json!("Version two, step two");
    // A stale save is refused.
    let (st, e) = owner.put(&format!("/api/flows/{fid}/graph"), json!({ "graph": v2, "base_rev": rev - 1 })).await;
    assert_eq!(st, 409, "{e}");
    let (st, saved) = owner.put(&format!("/api/flows/{fid}/graph"), json!({ "graph": v2, "base_rev": rev })).await;
    assert_eq!(st, 200, "{saved}");
    assert_eq!(saved["draft_rev"], rev + 1);
    let (_, d) = owner.get(&format!("/api/flows/{fid}")).await;
    assert_eq!(d["unpublished_changes"], true);
    let (st, pubd) = owner.post(&format!("/api/flows/{fid}/publish"), json!({ "note": "New words" })).await;
    assert_eq!(st, 200, "{pubd}");
    assert_eq!(pubd["version"], 2);
    assert!(tap(&app, &p, &pay).await);
    assert_eq!(s.texts().last().unwrap(), "Version one, step two");
    let p2 = person(&app, "u2", "Priya Patel");
    owner.post(&format!("/api/flows/{fid}/start"), json!({ "contact_id": p2 })).await;
    let pay2 = tap_payload(&s.last(), "Go");
    tap(&app, &p2, &pay2).await;
    assert_eq!(s.texts().last().unwrap(), "Version two, step two");
    let (_, vers) = owner.get(&format!("/api/flows/{fid}/versions")).await;
    assert_eq!(vers["items"].as_array().unwrap().len(), 2);
    assert_eq!(vers["items"][0]["note"], "New words");
    let (st, old) = owner.get(&format!("/api/flows/{fid}/versions/1")).await;
    assert_eq!(st, 200);
    assert_eq!(old["graph"]["nodes"][1]["data"]["parts"][0]["text"], "Version one, step two");
    let (st, back) = owner.post(&format!("/api/flows/{fid}/versions/1/restore"), json!({})).await;
    assert_eq!(st, 200);
    assert_eq!(back["graph"]["nodes"][1]["data"]["parts"][0]["text"], "Version one, step two");
    // One run per person per flow: starting again replaces the old run.
    owner.post(&format!("/api/flows/{fid}/start"), json!({ "contact_id": p2 })).await;
    owner.post(&format!("/api/flows/{fid}/start"), json!({ "contact_id": p2 })).await;
    let live: i64 = app.conn().query_row("SELECT COUNT(*) FROM flow_runs WHERE flow_id = ?1 AND contact_id = ?2 AND status IN ('active','waiting')", params![fid, p2], |r| r.get(0)).unwrap();
    assert_eq!(live, 1);
}

#[tokio::test]
async fn templates_gallery_and_from_template() {
    let (app, _s) = setup().await;
    let owner = app.as_role(Role::Owner);
    let (st, t) = owner.get("/api/flows/templates").await;
    assert_eq!(st, 200);
    let items = t["items"].as_array().unwrap();
    assert!(items.len() >= 16, "{}", items.len());
    for k in ["volunteer", "donate", "event_rsvp", "yard_sign", "issue_answers", "voter_registration", "petition", "story_reply_thanks", "welcome",
              "default_reply", "endorsement_thanks", "press_inquiry", "polling_place", "gotv_optin", "event_checkin", "get_updates"] {
        assert!(items.iter().any(|i| i["key"] == k), "missing template {k}");
    }
    assert!(!t.to_string().contains('\u{2014}'), "an em dash in the templates");
    let (st, f) = owner.post("/api/flows/from-template", json!({ "key": "volunteer" })).await;
    assert_eq!(st, 200, "{f}");
    assert_eq!(f["triggers"].as_array().unwrap().len(), 2);
    assert_eq!(f["template_key"], "volunteer");
    let id = f["id"].as_str().unwrap();
    let (st, p) = owner.post(&format!("/api/flows/{id}/publish"), json!({})).await;
    assert_eq!(st, 200, "{p}");
    let n: i64 = app.conn().query_row("SELECT COUNT(*) FROM msg_fields WHERE key = 'volunteer_interest'", [], |r| r.get(0)).unwrap();
    assert_eq!(n, 1);
    // A template with words to fill in cannot go live until they are replaced.
    let (_, f) = owner.post("/api/flows/from-template", json!({ "key": "event_rsvp", "name": "Town hall RSVP" })).await;
    assert_eq!(f["name"], "Town hall RSVP");
    let (st, e) = owner.post(&format!("/api/flows/{}/publish", f["id"].as_str().unwrap()), json!({})).await;
    assert_eq!(st, 422);
    assert!(e.to_string().contains("square brackets"), "{e}");
    let (st, _) = owner.post("/api/flows/from-template", json!({ "key": "nope" })).await;
    assert_eq!(st, 404);
}

#[tokio::test]
async fn donate_buttons_are_tracked_per_person() {
    let (app, s) = setup().await;
    let owner = app.as_role(Role::Owner);
    let (st, b) = owner.patch("/api/settings/campaign", json!({ "donate_url": "https://secure.actblue.com/donate/sample-jane" })).await;
    assert_eq!(st, 200, "{b}");
    let (_, f) = owner.post("/api/flows/from-template", json!({ "key": "donate" })).await;
    let fid = f["id"].as_str().unwrap().to_string();
    let (st, p) = owner.post(&format!("/api/flows/{fid}/publish"), json!({})).await;
    assert_eq!(st, 200, "{p}");
    let p1 = person(&app, "u1", "Sam Rivera");
    let (st, _) = owner.post(&format!("/api/flows/{fid}/start"), json!({ "contact_id": p1 })).await;
    assert_eq!(st, 200);
    let m = s.sent.lock().unwrap().iter().find(|m| matches!(&m.content, Content::Text { buttons, .. } if !buttons.is_empty())).cloned().unwrap();
    let Content::Text { buttons, .. } = &m.content else { panic!() };
    assert_eq!(buttons.len(), 3);
    let c = app.conn();
    let links = db::rows(&c, "SELECT kind, refcode, contact_id, node_id, url FROM links WHERE source_type = 'flow' AND source_id = ?1", [&fid]).unwrap();
    assert_eq!(links.len(), 3);
    for l in &links {
        assert_eq!(l["kind"], "donate");
        assert_eq!(l["refcode"], "dm-donate");
        assert_eq!(l["contact_id"], p1.as_str());
        assert!(l["url"].as_str().unwrap().contains("amount="), "{}", l["url"]);
    }
    // A gift tied to the link shows in the numbers; viewers see totals, never the person.
    let node = links[0]["node_id"].as_str().unwrap().to_string();
    c.execute(
        "INSERT INTO attributions (lineitem_id, link_id, contact_id, source_type, source_id, node_id, refcode, amount_cents, at) VALUES ('li1', NULL, ?1, 'flow', ?2, ?3, 'dm-donate', 2500, ?4)",
        params![p1, fid, node, time::now()],
    )
    .unwrap();
    let viewer = app.as_role(Role::Viewer);
    let (st, stats) = viewer.get(&format!("/api/flows/{fid}/stats")).await;
    assert_eq!(st, 200);
    assert_eq!(stats["raised_cents"], 2500);
    assert!(!stats.to_string().contains("Sam"));
    let (_, nodes) = viewer.get(&format!("/api/flows/{fid}/stats/nodes")).await;
    assert_eq!(nodes["nodes"][&node]["raised_cents"], 2500);
    let (_, list) = viewer.get("/api/flows").await;
    assert!(!list.to_string().contains("Sam"));
    let (st, _) = viewer.get(&format!("/api/flows/{fid}/runs")).await;
    assert_eq!(st, 403);
}

#[tokio::test]
async fn permissions_and_hostile_input() {
    let (app, _s) = setup().await;
    let (st, _) = app.anonymous().get("/api/flows").await;
    assert_eq!(st, 401);
    let (st, _) = app.anonymous().post("/api/flows", json!({ "name": "x" })).await;
    assert_eq!(st, 401);
    let fid = live_flow(&app, "Perm", graph("m", vec![node("m", "message", msg("Hi", Some("e"))), node("e", "end", json!({}))]), vec![]).await;
    let p = person(&app, "u1", "Sam Rivera");
    let (_, r) = app.as_role(Role::Owner).post(&format!("/api/flows/{fid}/start"), json!({ "contact_id": p })).await;
    let rid = r["run_id"].as_str().unwrap().to_string();

    let viewer = app.as_role(Role::Viewer);
    for path in ["/api/flows", "/api/flows/templates", &format!("/api/flows/{fid}"), &format!("/api/flows/{fid}/stats"), &format!("/api/flows/{fid}/export")] {
        let (st, _) = viewer.get(path).await;
        assert_eq!(st, 200, "{path}");
    }
    for path in [format!("/api/flows/{fid}/runs"), format!("/api/flows/runs/{rid}")] {
        let (st, _) = viewer.get(&path).await;
        assert_eq!(st, 403, "{path}");
    }
    let writes: Vec<(&str, String, Value)> = vec![
        ("POST", "/api/flows".into(), json!({ "name": "x" })),
        ("POST", "/api/flows/from-template".into(), json!({ "key": "welcome" })),
        ("PUT", format!("/api/flows/{fid}/graph"), json!({ "graph": {} })),
        ("PATCH", format!("/api/flows/{fid}"), json!({ "name": "y" })),
        ("POST", format!("/api/flows/{fid}/publish"), json!({})),
        ("POST", format!("/api/flows/{fid}/pause"), json!({})),
        ("POST", format!("/api/flows/{fid}/archive"), json!({})),
        ("POST", format!("/api/flows/{fid}/duplicate"), json!({})),
        ("POST", format!("/api/flows/{fid}/start"), json!({ "contact_id": p })),
        ("POST", format!("/api/flows/{fid}/test"), json!({ "contact_id": p })),
        ("POST", format!("/api/flows/{fid}/triggers"), json!({ "kind": "keyword", "config": { "keywords": ["x"] } })),
        ("POST", format!("/api/flows/runs/{rid}/stop"), json!({})),
        ("POST", "/api/flows/import".into(), json!({ "format": "campaign-hq-flow", "name": "x", "graph": {} })),
        ("DELETE", format!("/api/flows/{fid}"), Value::Null),
    ];
    for (m, path, body) in &writes {
        let method: axum::http::Method = m.parse().unwrap();
        let rep = viewer.send(method.clone(), path, if body.is_null() { None } else { Some(body.clone()) }).await;
        assert_eq!(rep.status, 403, "{m} {path} as viewer");
        let rep = app.as_role(Role::Candidate).send(method, path, if body.is_null() { None } else { Some(body.clone()) }).await;
        assert_eq!(rep.status, 403, "{m} {path} as candidate");
    }
    // Changes need the request header (no cross-site forms).
    let (st, _) = app.as_role(Role::Owner).without_request_header().post("/api/flows", json!({ "name": "x" })).await;
    assert_ne!(st, 200);

    // Hostile text is stored as text and never run.
    let owner = app.as_role(Role::Owner);
    let evil = "x'); DROP TABLE flow_flows; --<script>alert(1)</script>";
    let (st, f) = owner.post("/api/flows", json!({ "name": evil })).await;
    assert_eq!(st, 200);
    assert_eq!(f["name"], evil.chars().take(80).collect::<String>());
    let (st, _) = owner.get("/api/flows?status=live'%20OR%20'1'='1").await;
    assert_eq!(st, 422);
    let (st, _) = owner.get("/api/flows/x'%20OR%20'1'='1").await;
    assert_eq!(st, 404);
    let (st, t) = owner.post(&format!("/api/flows/{fid}/triggers"), json!({ "kind": "keyword", "config": { "keywords": ["'; DELETE FROM msg_contacts; --"] } })).await;
    assert_eq!(st, 200, "{t}");
    say(&app, &p, "'; DELETE FROM msg_contacts; --").await;
    let n: i64 = app.conn().query_row("SELECT COUNT(*) FROM msg_contacts", [], |r| r.get(0)).unwrap();
    assert_eq!(n, 1);
    let (st, _) = owner.post(&format!("/api/flows/{fid}/triggers"), json!({ "kind": "drop_tables", "config": {} })).await;
    assert_eq!(st, 422);
    let (st, _) = owner.post(&format!("/api/flows/{fid}/triggers"), json!({ "kind": "keyword", "config": { "keywords": "not a list" } })).await;
    assert_eq!(st, 422);
    // Webhook steps only accept https.
    let (st, v) = owner
        .post("/api/flows/validate", json!({ "graph": graph("a", vec![node("a", "action", json!({ "actions": [{ "kind": "webhook", "url": "http://127.0.0.1/x" }], "next": "e" })), node("e", "end", json!({}))]) }))
        .await;
    assert_eq!(st, 200);
    assert_eq!(v["ok"], false);
    // Taps for someone else's run are ignored.
    let other = person(&app, "u2", "Priya Patel");
    assert!(!tap(&app, &other, &format!("flow:{rid}:m:next")).await);
}

#[tokio::test]
async fn archive_duplicate_export_import_test_runs() {
    let (app, s) = setup().await;
    let owner = app.as_role(Role::Owner);
    let g = graph("m", vec![node("m", "message", json!({ "parts": [{ "kind": "text", "text": "Tap" }], "quick_replies": [{ "id": "a", "title": "A", "next": "e" }] })), node("e", "end", json!({}))]);
    let fid = live_flow(&app, "Lifecycle", g, vec![("keyword", json!({ "keywords": ["cycle"] }))]).await;
    let p = person(&app, "u1", "Sam Rivera");
    assert!(say(&app, &p, "cycle").await);
    assert_eq!(run_of(&app, &fid, &p)["status"], "waiting");

    let (st, ex) = owner.get(&format!("/api/flows/{fid}/export")).await;
    assert_eq!(st, 200);
    assert_eq!(ex["format"], "campaign-hq-flow");
    assert!(!ex.to_string().contains(&p), "an export carries no people");
    let mut ex2 = ex.clone();
    ex2["name"] = json!("Imported copy");
    let (st, im) = owner.post("/api/flows/import", ex2).await;
    assert_eq!(st, 200, "{im}");
    assert_eq!(im["status"], "draft");
    assert_eq!(im["triggers"][0]["enabled"], false);
    let (st, _) = owner.post("/api/flows/import", json!({ "name": "x" })).await;
    assert_eq!(st, 422);

    let (st, dup) = owner.post(&format!("/api/flows/{fid}/duplicate"), json!({})).await;
    assert_eq!(st, 200);
    assert_eq!(dup["name"], "Copy of Lifecycle");
    assert_eq!(dup["status"], "draft");

    // Test runs use the draft and only go to simulator people.
    let real = person_on(&app, IG, "ig1", "Ava Thompson");
    let did = dup["id"].as_str().unwrap();
    let (st, e) = owner.post(&format!("/api/flows/{did}/test"), json!({ "contact_id": real })).await;
    assert_eq!(st, 422, "{e}");
    let sim = person(&app, "sim_u1", "Sam Sample");
    let (st, tr) = owner.post(&format!("/api/flows/{did}/test"), json!({ "supporter": "sim_u1" })).await;
    assert_eq!(st, 200, "{tr}");
    assert_eq!(tr["contact_id"], sim.as_str());
    assert!(run_of(&app, did, &sim)["flow_version"].as_i64().unwrap() < 0);
    // A draft cannot be started for real.
    let (st, _) = owner.post(&format!("/api/flows/{did}/start"), json!({ "contact_id": real })).await;
    assert_eq!(st, 422);

    let (st, _) = owner.delete(&format!("/api/flows/{fid}")).await;
    assert_eq!(st, 422);
    let (st, a) = owner.post(&format!("/api/flows/{fid}/archive"), json!({})).await;
    assert_eq!(st, 200, "{a}");
    assert_eq!(a["status"], "archived");
    assert_eq!(run_of(&app, &fid, &p)["status"], "stopped");
    let before = s.count();
    assert!(!say(&app, &p, "cycle").await);
    assert_eq!(s.count(), before);
    let (_, list) = owner.get("/api/flows").await;
    assert!(!list["items"].as_array().unwrap().iter().any(|i| i["id"] == fid.as_str()));
    let (_, all) = owner.get("/api/flows?status=archived").await;
    assert!(all["items"].as_array().unwrap().iter().any(|i| i["id"] == fid.as_str()));
    let (st, r) = owner.post(&format!("/api/flows/{fid}/restore"), json!({})).await;
    assert_eq!(st, 200);
    assert_eq!(r["status"], "paused");
    owner.post(&format!("/api/flows/{fid}/archive"), json!({})).await;
    let (st, _) = owner.delete(&format!("/api/flows/{fid}")).await;
    assert_eq!(st, 200);

    // Runs list and stopping one run.
    let fid2 = live_flow(&app, "Stop me", graph("m", vec![node("m", "message", json!({ "parts": [{ "kind": "text", "text": "Tap" }], "quick_replies": [{ "id": "a", "title": "A", "next": "e" }] })), node("e", "end", json!({}))]), vec![]).await;
    let (_, r) = owner.post(&format!("/api/flows/{fid2}/start"), json!({ "contact_id": p })).await;
    let rid = r["run_id"].as_str().unwrap();
    let (st, runs) = app.as_role(Role::Staff).get(&format!("/api/flows/{fid2}/runs?status=live")).await;
    assert_eq!(st, 200);
    assert_eq!(runs["items"][0]["contact_name"], "Sam Rivera");
    let (st, one) = app.as_role(Role::Staff).get(&format!("/api/flows/runs/{rid}")).await;
    assert_eq!(st, 200);
    assert!(one["events"].as_array().unwrap().len() >= 3);
    let (st, _) = owner.post(&format!("/api/flows/runs/{rid}/stop"), json!({})).await;
    assert_eq!(st, 200);
    assert_eq!(run_of(&app, &fid2, &p)["status"], "stopped");
    let (st, _) = owner.post(&format!("/api/flows/runs/{rid}/stop"), json!({})).await;
    assert_eq!(st, 422);
}

#[tokio::test]
async fn events_carry_ids_only() {
    let (app, _s) = setup().await;
    let mut rx = app.state.bus.subscribe();
    let fid = live_flow(&app, "Quiet", graph("m", vec![node("m", "message", msg("Hello Sam", Some("e"))), node("e", "end", json!({}))]), vec![]).await;
    let p = person(&app, "u1", "Sam Rivera");
    app.as_role(Role::Owner).post(&format!("/api/flows/{fid}/start"), json!({ "contact_id": p })).await;
    let mut seen = 0;
    while let Ok(e) = rx.try_recv() {
        if e.topic.starts_with("flows.") {
            seen += 1;
            let s = e.data.to_string();
            assert!(!s.contains("Sam") && !s.contains("Hello"), "{} {}", e.topic, s);
        }
    }
    assert!(seen >= 2);
}

/// The whole path through the real Channels module and its phone simulator: a comment on a sample post becomes a
/// private reply DM from the flow.
#[tokio::test]
async fn simulator_comment_to_dm() {
    let app = hq_devkit::test::app(vec![hq_channels::module(), hq_flows::module()]).await;
    let owner = app.as_role(Role::Owner);
    let g = graph("m", vec![node("m", "message", json!({ "parts": [{ "kind": "text", "text": "Here are the town hall details, {{first_name}}." }], "quick_replies": [{ "id": "ok", "title": "Thanks", "next": "e" }] })), node("e", "end", json!({}))]);
    let fid = live_flow(&app, "Sim town hall", g, vec![("comment", json!({ "posts": "any", "keywords": ["townhall"], "public_replies": ["Sent you a DM!"] }))]).await;
    let (st, b) = owner.post("/api/channels/simulator/comment", json!({ "supporter": "sim_u1", "post": "sim_post_townhall", "text": "TOWNHALL" })).await;
    assert_eq!(st, 200, "{b}");
    app.run_jobs().await;
    let (st, thread) = owner.get("/api/channels/simulator/thread?supporter=sim_u1").await;
    assert_eq!(st, 200);
    let t = thread.to_string();
    assert!(t.contains("Here are the town hall details, Sam."), "{t}");
    assert!(t.contains("Sent you a DM!"), "{t}");
    let n: i64 = app.conn().query_row("SELECT COUNT(*) FROM flow_runs WHERE flow_id = ?1", [&fid], |r| r.get(0)).unwrap();
    assert_eq!(n, 1);
}

/// The phone simulator lists the words that start a live automation right now, so a staffer knows what to try:
/// comment words with a post they listen to, message keywords, nothing from a draft.
#[tokio::test]
async fn simulator_suggests_words_that_start_live_flows() {
    let app = hq_devkit::test::app(vec![hq_channels::module(), hq_flows::module()]).await;
    let owner = app.as_role(Role::Owner);
    let (st, _) = owner.get("/api/channels/simulator").await;
    assert_eq!(st, 200);
    let g = || graph("m", vec![node("m", "message", msg("Here you go.", Some("e"))), node("e", "end", json!({}))]);
    live_flow(&app, "Town hall", g(), vec![("comment", json!({ "posts": ["sim_post_townhall"], "keywords": ["townhall"] }))]).await;
    live_flow(&app, "Sign-up", g(), vec![("keyword", json!({ "keywords": ["rsvp", "save me a seat"], "match": "contains" }))]).await;
    let (st, d) = owner.post("/api/flows", json!({ "name": "Not yet", "graph": g() })).await;
    assert_eq!(st, 200, "{d}");
    let draft = d["id"].as_str().unwrap();
    let (st, t) = owner.post(&format!("/api/flows/{draft}/triggers"), json!({ "kind": "keyword", "config": { "keywords": ["later"] } })).await;
    assert_eq!(st, 200, "{t}");
    let (st, r) = owner.get("/api/channels/simulator").await;
    assert_eq!(st, 200, "{r}");
    let words = r["try"].as_array().expect("a try list");
    let comment = words.iter().find(|w| w["kind"] == "comment").expect("a comment word");
    assert_eq!(comment["word"], "townhall");
    assert_eq!(comment["post"], "sim_post_townhall");
    let message = words.iter().find(|w| w["kind"] == "message").expect("a message word");
    assert_eq!(message["word"], "rsvp");
    assert_eq!(message["flow"], "Sign-up");
    assert_eq!(words.len(), 2, "{words:?}");
    assert_eq!(r["automations_ready"], true);
}

#[tokio::test]
async fn builder_lookups() {
    let (app, _s) = setup().await;
    let (st, _) = app.anonymous().get("/api/flows/lookups").await;
    assert_eq!(st, 401);
    let (st, _) = app.as_role(Role::Viewer).get("/api/flows/lookups").await;
    assert_eq!(st, 403);
    {
        let c = app.conn();
        c.execute("INSERT INTO msg_fields (key, label, type, created_at) VALUES ('shirt', 'Shirt size', 'text', ?1)", [time::now()]).unwrap();
        c.execute("INSERT INTO msg_tags (id, name, created_at) VALUES ('tag_1', 'Volunteer', ?1)", [time::now()]).unwrap();
    }
    let p = person(&app, "u9", "Sam Rivera");
    let (st, r) = app.as_role(Role::Staff).get("/api/flows/lookups").await;
    assert_eq!(st, 200, "{r}");
    assert_eq!(r["fields"][0]["key"], "shirt");
    assert_eq!(r["tags"][0]["name"], "Volunteer");
    assert!(r["teammates"].as_array().unwrap().len() >= 5);
    assert!(r["teammates"][0].get("email").is_none(), "no emails in lookups");
    assert!(r["channels"].as_array().unwrap().len() >= 2);
    assert!(r["donate_ready"].is_boolean());
    // No supporters in the reply.
    assert!(!r.to_string().contains("Sam Rivera"));
    assert!(!r.to_string().contains(&p));
    let (st, _) = app.as_role(Role::Candidate).get("/api/flows/lookups").await;
    assert_eq!(st, 200);
}

/// A flow published without a saved version row (the sample campaign, growth tools) still runs: its published graph
/// stands in for that version.
#[tokio::test]
async fn published_graph_stands_in_for_a_missing_version_row() {
    let app = hq_devkit::test::app(vec![hq_flows::module()]).await;
    let c = app.state.db.conn().unwrap();
    let graph = serde_json::json!({ "start": "n1", "nodes": [{ "id": "n1", "type": "end", "x": 0, "y": 0, "title": "Done", "data": {} }], "edges": [] });
    c.execute(
        "INSERT INTO flow_flows (id, name, status, graph_json, published_json, version, created_at, updated_at)
         VALUES ('flw_x', 'X', 'live', ?1, ?1, 3, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
        [graph.to_string()],
    )
    .unwrap();
    assert!(hq_flows::engine::load_graph(&c, "flw_x", 3).unwrap().is_some());
    assert!(hq_flows::engine::load_graph(&c, "flw_x", 2).unwrap().is_none());
}
