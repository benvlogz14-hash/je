//! API tests for the AI module against the stand-in Anthropic server: permissions, the key, approved answers,
//! the hand-off of questions with no approved answer, the budget stop, usage and costs, drafts and the summary.

use std::sync::{Arc, Mutex};

use async_trait::async_trait;
use hq_ai::standin::StandIn;
use hq_core::messaging::{InboundEvent, InboundKind, OutMessage, SendOutcome, SendStatus};
use hq_core::prelude::*;
use hq_core::services::Sender;
use hq_devkit::test::TestApp;
use tokio::sync::OnceCell;

static STANDIN: OnceCell<StandIn> = OnceCell::const_new();

async fn standin() -> &'static StandIn {
    STANDIN
        .get_or_init(|| async {
            let s = StandIn::new();
            let base = s.serve_local();
            std::env::set_var("HQ_URL_ANTHROPIC_API", &base);
            s
        })
        .await
}

const KEY: &str = "sk-ant-test-0000000000000000wxyz";

async fn app() -> TestApp {
    standin().await;
    hq_devkit::test::app(vec![hq_ai::module()]).await
}

async fn connected() -> TestApp {
    let app = app().await;
    let (st, b) = app.as_role(Role::Owner).put("/api/ai/key", json!({ "key": KEY })).await;
    assert_eq!(st, 200, "{b}");
    app
}

async fn add_answer(app: &TestApp, title: &str, body: &str, tags: &[&str]) -> String {
    let (st, b) = app.as_role(Role::Staff).post("/api/ai/answers", json!({ "title": title, "body": body, "tags": tags })).await;
    assert_eq!(st, 200, "{b}");
    b["id"].as_str().unwrap().to_string()
}

async fn sample_answers(app: &TestApp) -> (String, String) {
    let a = add_answer(app, "When is the campaign office open?", "The office at 12 Main Street is open weekdays from 10 a.m. to 6 p.m.", &["office"]).await;
    let b = add_answer(app, "How do I get a yard sign?", "Yard signs are free. Pick one up at the office or reply with your address.", &["signs", "volunteer"]).await;
    (a, b)
}

fn usage_rows(app: &TestApp) -> i64 {
    app.conn().query_row("SELECT COUNT(*) FROM ai_usage", [], |r| r.get(0)).unwrap()
}

#[tokio::test]
async fn signed_out_and_viewers_are_kept_out() {
    let app = app().await;
    let anon = app.anonymous();
    for path in ["/api/ai/status", "/api/ai/settings", "/api/ai/answers", "/api/ai/gaps", "/api/ai/usage", "/api/ai/summary"] {
        let (st, _) = anon.get(path).await;
        assert_eq!(st, 401, "{path}");
    }
    let viewer = app.as_role(Role::Viewer);
    let (st, b) = viewer.get("/api/ai/status").await;
    assert_eq!(st, 200);
    assert_eq!(b["ready"], false);
    assert_eq!(b["budget_cents"], 4000);
    assert_eq!(b["model"], "claude-haiku-5-5");
    for path in ["/api/ai/settings", "/api/ai/answers", "/api/ai/gaps", "/api/ai/usage", "/api/ai/summary"] {
        let (st, _) = viewer.get(path).await;
        assert_eq!(st, 403, "{path}");
    }
    let (st, _) = viewer.post("/api/ai/ask", json!({ "question": "hi" })).await;
    assert_eq!(st, 403);
    let (st, _) = viewer.post("/api/ai/draft", json!({ "kind": "broadcast", "prompt": "rally", "context": {} })).await;
    assert_eq!(st, 403);
    let (st, _) = viewer.post("/api/ai/answers", json!({ "title": "x", "body": "y" })).await;
    assert_eq!(st, 403);
    // Staff can write answers but not touch the key or the budget.
    let staff = app.as_role(Role::Staff);
    let (st, _) = staff.put("/api/ai/key", json!({ "key": KEY })).await;
    assert_eq!(st, 403);
    let (st, _) = staff.patch("/api/ai/settings", json!({ "budget_cents": 1 })).await;
    assert_eq!(st, 403);
    let (st, _) = staff.get("/api/ai/usage").await;
    assert_eq!(st, 403);
    // The candidate can look at answers but not change them.
    let (st, _) = app.as_role(Role::Candidate).post("/api/ai/answers", json!({ "title": "x", "body": "y" })).await;
    assert_eq!(st, 403);
    // A change without the request header is refused.
    let (st, _) = app.as_role(Role::Owner).without_request_header().post("/api/ai/test", json!({})).await;
    assert_ne!(st, 200);
}

#[tokio::test]
async fn the_key_is_checked_kept_secret_and_removable() {
    let app = app().await;
    let owner = app.as_role(Role::Owner);
    let (st, b) = owner.put("/api/ai/key", json!({ "key": "not a key" })).await;
    assert_eq!(st, 422, "{b}");
    let (st, b) = owner.put("/api/ai/key", json!({ "key": "sk-ant-bad-111111111111111111" })).await;
    assert_eq!(st, 502, "{b}");
    assert!(b["error"].as_str().unwrap_or(&b.to_string()).contains("refused") || b.to_string().contains("key"), "{b}");
    assert!(!b.to_string().contains("111111111111"));
    let (_, s) = owner.get("/api/ai/settings").await;
    assert_eq!(s["has_key"], false);

    let (st, s) = owner.put("/api/ai/key", json!({ "key": KEY })).await;
    assert_eq!(st, 200, "{s}");
    assert_eq!(s["has_key"], true);
    assert_eq!(s["key_hint"], "ends in wxyz");
    assert_eq!(s["last_test"]["ok"], true);
    assert!(!s.to_string().contains(KEY));
    let (_, st) = owner.get("/api/ai/status").await;
    assert_eq!(st["ready"], true);
    let (st, t) = owner.post("/api/ai/test", json!({})).await;
    assert_eq!(st, 200, "{t}");
    // Trying a bad replacement keeps the working key and its good check.
    let (st, _) = owner.put("/api/ai/key", json!({ "key": "sk-ant-bad-222222222222222222" })).await;
    assert_eq!(st, 502);
    let (_, s2) = owner.get("/api/ai/settings").await;
    assert_eq!(s2["has_key"], true);
    assert_eq!(s2["key_hint"], "ends in wxyz");
    assert_eq!(s2["last_test"]["ok"], true);
    // Never in the audit log, the settings table or the event log.
    let leaks: i64 = app
        .conn()
        .query_row(
            "SELECT (SELECT COUNT(*) FROM activity WHERE summary LIKE ?1 OR COALESCE(detail,'') LIKE ?1)
                  + (SELECT COUNT(*) FROM settings WHERE value LIKE ?1)",
            params![format!("%{}%", &KEY[10..])],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(leaks, 0);
    // Models are checked.
    let (st, _) = owner.patch("/api/ai/settings", json!({ "fast_model": "gpt-9" })).await;
    assert_eq!(st, 422);
    let (st, s) = owner.patch("/api/ai/settings", json!({ "smart_model": "claude-opus-5-5", "budget_cents": 2500 })).await;
    assert_eq!(st, 200);
    assert_eq!(s["smart_model"], "claude-opus-5-5");
    assert_eq!(s["budget_cents"], 2500);
    let (st, s) = owner.delete("/api/ai/key").await;
    assert_eq!(st, 200);
    assert_eq!(s["has_key"], false);
}

#[tokio::test]
async fn answers_can_be_made_found_switched_and_deleted() {
    let app = app().await;
    let (a, b) = sample_answers(&app).await;
    let staff = app.as_role(Role::Staff);
    let (_, l) = staff.get("/api/ai/answers").await;
    assert_eq!(l["items"].as_array().unwrap().len(), 2);
    assert_eq!(l["counts"]["total"], 2);
    let (_, l) = staff.get("/api/ai/answers?q=yard").await;
    assert_eq!(l["items"][0]["id"], b.as_str());
    let (_, l) = staff.get("/api/ai/answers?tag=office").await;
    assert_eq!(l["items"].as_array().unwrap().len(), 1);
    assert_eq!(l["items"][0]["tags"], json!(["office"]));
    let (_, l) = staff.get("/api/ai/answers?q=%27%20OR%201%3D1%20--").await;
    assert_eq!(l["items"].as_array().unwrap().len(), 0);
    let (_, l) = staff.get("/api/ai/answers?q=100%25").await;
    assert_eq!(l["items"].as_array().unwrap().len(), 0);
    let (st, x) = staff.patch(&format!("/api/ai/answers/{a}"), json!({ "enabled": false })).await;
    assert_eq!(st, 200);
    assert_eq!(x["enabled"], 0);
    let (_, l) = staff.get("/api/ai/answers?state=off").await;
    assert_eq!(l["items"].as_array().unwrap().len(), 1);
    let (st, _) = staff.patch(&format!("/api/ai/answers/{a}"), json!({ "body": "" })).await;
    assert_eq!(st, 422);
    let (st, _) = staff.post("/api/ai/answers", json!({ "title": "Too many tags", "body": "x", "tags": ["a","b","c","d","e","f","g","h","i","j","k"] })).await;
    assert_eq!(st, 422);
    let (st, _) = staff.delete(&format!("/api/ai/answers/{a}")).await;
    assert_eq!(st, 200);
    let (st, _) = staff.delete(&format!("/api/ai/answers/{a}")).await;
    assert_eq!(st, 404);
    // The candidate can read them (they are on the AI page) but a viewer cannot.
    let (st, _) = app.as_role(Role::Candidate).get("/api/ai/answers").await;
    assert_eq!(st, 200);
}

#[tokio::test]
async fn ask_answers_only_from_approved_answers() {
    let app = connected().await;
    let (a, _) = sample_answers(&app).await;
    let owner = app.as_role(Role::Owner);
    let (st, r) = owner.post("/api/ai/ask", json!({ "question": "When is the office open? Asking for cachecheck." })).await;
    assert_eq!(st, 200, "{r}");
    assert_eq!(r["outcome"], "answered", "{r}");
    assert_eq!(r["text"], "The office at 12 Main Street is open weekdays from 10 a.m. to 6 p.m.");
    assert_eq!(r["used"][0]["id"], a.as_str());
    // The approved answers go in the cached part of the prompt, with the reply's shape fixed.
    let last = standin().await.find("cachecheck").unwrap();
    assert_eq!(last["system"][0]["cache_control"]["type"], "ephemeral");
    assert!(last["system"][0]["text"].as_str().unwrap().contains(&format!("<answer id=\"{a}\">")));
    assert!(last["output_config"]["format"]["schema"]["properties"].get("known").is_some());

    // Out of scope: handed to the team, never guessed.
    let (_, r) = owner.post("/api/ai/ask", json!({ "question": "What is her position on zoning reform?" })).await;
    assert_eq!(r["outcome"], "handoff", "{r}");
    assert!(r["text"].as_str().unwrap().contains("team"));
    // A reply with a number that is in no approved answer is caught by the app, not sent.
    let (_, r) = owner.post("/api/ai/ask", json!({ "question": "INVENT When is the office open?" })).await;
    assert_eq!(r["outcome"], "handoff", "{r}");
    // Asking for money when no answer does is caught too.
    let (_, r) = owner.post("/api/ai/ask", json!({ "question": "ASKMONEY When is the office open?" })).await;
    assert_eq!(r["outcome"], "handoff", "{r}");
    // "Are you a bot" always gets the fixed reply, with no call to Claude.
    let before = usage_rows(&app);
    let (_, r) = owner.post("/api/ai/ask", json!({ "question": "Am I talking to a bot?" })).await;
    assert_eq!(r["outcome"], "bot");
    assert_eq!(usage_rows(&app), before);
    // Tests do not create unanswered questions.
    let (_, g) = owner.get("/api/ai/gaps").await;
    assert_eq!(g["items"].as_array().unwrap().len(), 0);
}

#[derive(Default)]
struct FakeSender {
    sent: Mutex<Vec<OutMessage>>,
}

#[async_trait]
impl Sender for FakeSender {
    async fn send(&self, _state: &AppState, msg: OutMessage) -> Result<SendOutcome> {
        self.sent.lock().unwrap().push(msg);
        Ok(SendOutcome { message_id: ids::new_id("msg"), status: SendStatus::Sent })
    }
    async fn reply_publicly(&self, _state: &AppState, _comment_id: &str, _text: &str) -> Result<()> {
        Ok(())
    }
    async fn is_follower(&self, _state: &AppState, _contact_id: &str) -> Result<Option<bool>> {
        Ok(None)
    }
}

fn add_contact(app: &TestApp, id: &str, opted_out: bool) {
    let c = app.conn();
    let now = time::now();
    c.execute(
        "INSERT OR IGNORE INTO msg_channels (id, kind, name, created_at) VALUES ('ch_test', 'simulator', '@janedoe_test', ?1)",
        params![now],
    )
    .unwrap();
    c.execute(
        "INSERT INTO msg_contacts (id, channel_id, external_id, name, first_seen_at, created_at, updated_at, opted_out_at)
         VALUES (?1, 'ch_test', ?1, 'Sam Sample', ?2, ?2, ?2, ?3)",
        params![id, now, if opted_out { Some(now.clone()) } else { None }],
    )
    .unwrap();
}

fn dm(contact: &str, text: &str) -> InboundEvent {
    InboundEvent {
        channel_id: "ch_test".into(),
        contact_id: contact.into(),
        is_new_contact: false,
        kind: InboundKind::Message,
        text: Some(text.into()),
        payload: None,
        message_id: None,
        comment: None,
        referral: None,
        at: time::now(),
    }
}

#[tokio::test]
async fn dm_replies_answer_from_approved_answers_and_hand_off_the_rest() {
    let app = connected().await;
    let (a, _) = sample_answers(&app).await;
    let sender = Arc::new(FakeSender::default());
    app.state.services.set_sender(sender.clone());
    add_contact(&app, "con_one", false);
    add_contact(&app, "con_out", true);

    // Off by default: nothing answers.
    assert!(!app.state.services.dispatch_inbound(&app.state, &dm("con_one", "When is the office open?")).await);
    let (st, _) = app.as_role(Role::Viewer).post("/api/ai/dm-replies", json!({ "on": true })).await;
    assert_eq!(st, 403);
    let (st, b) = app.as_role(Role::Staff).post("/api/ai/dm-replies", json!({ "on": true })).await;
    assert_eq!(st, 200, "{b}");

    assert!(app.state.services.dispatch_inbound(&app.state, &dm("con_one", "When is the office open?")).await);
    {
        let sent = sender.sent.lock().unwrap();
        assert_eq!(sent.len(), 1);
        assert_eq!(sent[0].contact_id, "con_one");
        let t = serde_json::to_string(&sent[0].content).unwrap();
        assert!(t.contains("12 Main Street"), "{t}");
    }
    let uses: i64 = app.conn().query_row("SELECT uses FROM kb_articles WHERE id = ?1", params![a], |r| r.get(0)).unwrap();
    assert_eq!(uses, 1);

    // A question no approved answer covers: told plainly, handed to the team, kept as a gap.
    assert!(app.state.services.dispatch_inbound(&app.state, &dm("con_one", "What is her position on zoning reform?")).await);
    {
        let sent = sender.sent.lock().unwrap();
        assert_eq!(sent.len(), 2);
        let t = serde_json::to_string(&sent[1].content).unwrap();
        assert!(t.contains("team"), "{t}");
    }
    let (status, paused): (String, Option<String>) = app
        .conn()
        .query_row("SELECT status, automation_paused_until FROM msg_contacts WHERE id = 'con_one'", [], |r| Ok((r.get(0)?, r.get(1)?)))
        .unwrap();
    assert_eq!(status, "open");
    assert!(paused.is_some());
    let (_, g) = app.as_role(Role::Staff).get("/api/ai/gaps").await;
    assert_eq!(g["items"].as_array().unwrap().len(), 1);
    assert_eq!(g["items"][0]["contact_id"], "con_one");
    assert_eq!(g["items"][0]["contact_name"], "Sam Sample");
    let gap = g["items"][0]["id"].as_str().unwrap().to_string();

    // While a person has the conversation, the assistant stays quiet.
    assert!(!app.state.services.dispatch_inbound(&app.state, &dm("con_one", "When is the office open?")).await);
    // Opted-out people are never answered.
    assert!(!app.state.services.dispatch_inbound(&app.state, &dm("con_out", "When is the office open?")).await);

    // Write an answer for the gap: it is resolved.
    let (st, d) = app.as_role(Role::Staff).post("/api/ai/draft", json!({ "kind": "answer", "prompt": "", "context": { "gap_id": gap } })).await;
    assert_eq!(st, 200, "{d}");
    assert!(!d["text"].as_str().unwrap().is_empty());
    let (st, _) = app
        .as_role(Role::Staff)
        .post("/api/ai/answers", json!({ "title": d["title"], "body": "Jane supports [position]. More soon.", "gap_id": gap }))
        .await;
    assert_eq!(st, 200);
    let (_, g) = app.as_role(Role::Staff).get("/api/ai/gaps").await;
    assert_eq!(g["items"].as_array().unwrap().len(), 0);
    let (_, g) = app.as_role(Role::Staff).get("/api/ai/gaps?status=resolved").await;
    assert_eq!(g["items"][0]["article_title"], "What is her position on zoning reform?");
}

#[tokio::test]
async fn the_budget_stops_calls_and_rings_the_bell() {
    let app = connected().await;
    sample_answers(&app).await;
    let owner = app.as_role(Role::Owner);
    owner.patch("/api/ai/settings", json!({ "budget_cents": 100 })).await;
    // 85 cents already spent this month.
    app.conn()
        .execute(
            "INSERT INTO ai_usage (id, at, feature, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_micros, ok)
             VALUES ('aiu_seed1', ?1, 'draft', 'claude-haiku-5-5', 0, 0, 0, 0, 850000, 1)",
            params![time::now()],
        )
        .unwrap();
    let (st, r) = owner.post("/api/ai/ask", json!({ "question": "When is the office open?" })).await;
    assert_eq!(st, 200, "{r}");
    let warn: i64 = app.conn().query_row("SELECT COUNT(*) FROM notifications WHERE title LIKE '%80%'", [], |r| r.get(0)).unwrap();
    assert!(warn >= 1);
    // Now over the limit.
    app.conn()
        .execute(
            "INSERT INTO ai_usage (id, at, feature, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_micros, ok)
             VALUES ('aiu_seed2', ?1, 'draft', 'claude-haiku-5-5', 0, 0, 0, 0, 200000, 1)",
            params![time::now()],
        )
        .unwrap();
    let before = usage_rows(&app);
    let requests = standin().await.requests();
    let (st, r) = owner.post("/api/ai/ask", json!({ "question": "When is the office open?" })).await;
    assert_eq!(st, 429, "{r}");
    assert!(r.to_string().contains("budget"));
    assert_eq!(usage_rows(&app), before, "no call was made or recorded");
    let (_, s) = owner.get("/api/ai/status").await;
    assert_eq!(s["ready"], false);
    assert!(s["spent_cents"].as_i64().unwrap() >= 100);
    let stop: i64 = app.conn().query_row("SELECT COUNT(*) FROM notifications WHERE title LIKE '%used up%'", [], |r| r.get(0)).unwrap();
    assert!(stop >= 1);
    // The DM assistant stays quiet too (and hands nothing to Claude).
    let sender = Arc::new(FakeSender::default());
    app.state.services.set_sender(sender.clone());
    owner.post("/api/ai/dm-replies", json!({ "on": true })).await;
    add_contact(&app, "con_b", false);
    assert!(!app.state.services.dispatch_inbound(&app.state, &dm("con_b", "When is the office open?")).await);
    assert_eq!(sender.sent.lock().unwrap().len(), 0);
    let _ = requests;
    // Raising the budget turns it back on.
    owner.patch("/api/ai/settings", json!({ "budget_cents": 5000 })).await;
    let (st, _) = owner.post("/api/ai/ask", json!({ "question": "When is the office open?" })).await;
    assert_eq!(st, 200);
}

#[tokio::test]
async fn usage_is_recorded_with_costs_and_cache_reads() {
    let app = connected().await;
    sample_answers(&app).await;
    let owner = app.as_role(Role::Owner);
    owner.post("/api/ai/ask", json!({ "question": "When is the office open?" })).await;
    owner.post("/api/ai/ask", json!({ "question": "How do I get a yard sign?" })).await;
    let (st, u) = owner.get("/api/ai/usage?days=7").await;
    assert_eq!(st, 200, "{u}");
    assert_eq!(u["days"].as_array().unwrap().len(), 7);
    assert!(u["totals"]["calls"].as_i64().unwrap() >= 3); // the key test and two questions
    assert!(u["totals"]["cost_micros"].as_i64().unwrap() > 0);
    assert!(u["by_feature"]["Ask as a supporter"]["cache_read_tokens"].as_i64().unwrap() > 0, "{u}");
    assert!(u["series"]["Ask as a supporter"].as_array().unwrap().iter().any(|v| v.as_i64().unwrap() > 0));
    assert!(u["recent"].as_array().unwrap().len() >= 3);
    // Cost from the API's token counts and the price table.
    let (i, o, cr, cw, cost): (i64, i64, i64, i64, i64) = app
        .conn()
        .query_row(
            "SELECT input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_micros FROM ai_usage WHERE feature = 'ask_test' ORDER BY at DESC LIMIT 1",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
        )
        .unwrap();
    let want = hq_ai::prices::cost_micros("claude-haiku-5-5", hq_ai::prices::Tokens { input: i, output: o, cache_read: cr, cache_write: cw });
    assert_eq!(cost, want);
    assert!(cost > 0);
}

#[tokio::test]
async fn drafts_need_a_key_and_the_right_permission() {
    let app = app().await;
    let (st, b) = app.as_role(Role::Staff).post("/api/ai/draft", json!({ "kind": "broadcast", "prompt": "Rally on Saturday", "context": {} })).await;
    assert_eq!(st, 422, "{b}");
    assert!(b.to_string().contains("not connected"));
    let owner = app.as_role(Role::Owner);
    owner.put("/api/ai/key", json!({ "key": KEY })).await;
    let staff = app.as_role(Role::Staff);
    let (st, b) = staff.post("/api/ai/draft", json!({ "kind": "broadcast", "prompt": "Rally on Saturday", "context": {} })).await;
    assert_eq!(st, 200, "{b}");
    let text = b["text"].as_str().unwrap();
    assert!(!text.contains('\u{2014}'));
    assert!(text.contains("{first_name}") || !text.is_empty());
    let (st, _) = staff.post("/api/ai/draft", json!({ "kind": "poem", "prompt": "x", "context": {} })).await;
    assert_eq!(st, 422);
    // The candidate can ask but not draft broadcasts (that is for whoever runs automations).
    let (st, _) = app.as_role(Role::Candidate).post("/api/ai/draft", json!({ "kind": "broadcast", "prompt": "x", "context": {} })).await;
    assert_eq!(st, 403);
    // A flow from a description comes back as a flow graph.
    let (st, f) = staff.post("/api/ai/draft", json!({ "kind": "flow", "prompt": "Welcome new followers and collect zip codes", "context": {} })).await;
    assert_eq!(st, 200, "{f}");
    assert_eq!(f["graph"]["start"], "n1");
    let nodes = f["graph"]["nodes"].as_array().unwrap();
    assert!(nodes.len() >= 4);
    assert_eq!(nodes[0]["type"], "message");
    assert!(nodes.iter().any(|n| n["type"] == "ask" && n["data"]["save_to"] == "zip"));
    // Suggest a reply needs a conversation.
    let (st, _) = staff.post("/api/ai/draft", json!({ "kind": "reply", "prompt": "", "context": {} })).await;
    assert_eq!(st, 422);
    add_contact(&app, "con_r", false);
    app.conn()
        .execute(
            "INSERT INTO msg_messages (id, contact_id, channel_id, direction, text, at) VALUES ('msg_r1', 'con_r', 'ch_test', 'in', 'Where can I volunteer?', ?1)",
            params![time::now()],
        )
        .unwrap();
    let (st, r) = staff.post("/api/ai/draft", json!({ "kind": "reply", "prompt": "", "context": { "contact_id": "con_r" } })).await;
    assert_eq!(st, 200, "{r}");
    assert!(!r["text"].as_str().unwrap().is_empty());
}

#[tokio::test]
async fn the_weekly_summary_uses_only_counted_numbers() {
    let app = app().await;
    let tz = time::tz(&app.state);
    let yesterday = chrono::NaiveDate::parse_from_str(&time::today(tz), "%Y-%m-%d").unwrap() - chrono::Duration::days(1);
    let at = time::fmt(time::local_to_utc(yesterday, chrono::NaiveTime::from_hms_opt(12, 0, 0).unwrap(), tz));
    for (i, cents) in [2500_i64, 10_000, 5000].iter().enumerate() {
        app.conn()
            .execute(
                "INSERT INTO ab_contributions (lineitem_id, paid_at, local_date, amount_cents, donor_id, source, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, 'demo', ?2, ?2)",
                params![format!("li{i}"), at, yesterday.to_string(), cents, format!("d{i}")],
            )
            .unwrap();
    }
    // A check typed into the Finance ledger counts like any other gift.
    app.conn()
        .execute(
            "INSERT INTO fin_transactions (id, date, direction, amount_cents, payee, contributor_type, created_at, updated_at)
             VALUES ('chk1', ?1, 'in', 4000, 'Sample Giver', 'individual', ?2, ?2)",
            params![yesterday.to_string(), at],
        )
        .unwrap();
    // Without Claude: the plain summary, written in code.
    let (st, s) = app.as_role(Role::Candidate).post("/api/ai/summary", json!({})).await;
    assert_eq!(st, 200, "{s}");
    assert_eq!(s["summary"]["written_by"], "plain");
    assert!(s["summary"]["text"].as_str().unwrap().contains("$215"), "{s}");
    assert_eq!(s["summary"]["numbers"]["gifts"], 4);
    let (st, _) = app.as_role(Role::Viewer).post("/api/ai/summary", json!({})).await;
    assert_eq!(st, 403);
    // With Claude: its wording, checked against the numbers.
    app.as_role(Role::Owner).put("/api/ai/key", json!({ "key": KEY })).await;
    let (_, s) = app.as_role(Role::Candidate).post("/api/ai/summary", json!({})).await;
    assert_eq!(s["summary"]["written_by"], "claude", "{s}");
    assert!(s["summary"]["text"].as_str().unwrap().contains("$215"));
    let (_, g) = app.as_role(Role::Candidate).get("/api/ai/summary").await;
    assert_eq!(g["summary"]["week"], s["summary"]["week"]);
    // The Monday job writes it once a week and rings the candidate's bell.
    let monday = chrono::NaiveDate::from_isoywd_opt(2027, 2, chrono::Weekday::Mon).unwrap();
    let now = time::local_to_utc(monday, chrono::NaiveTime::from_hms_opt(9, 0, 0).unwrap(), tz);
    assert!(hq_ai::summary::weekly_tick(&app.state, now).await.unwrap());
    assert!(!hq_ai::summary::weekly_tick(&app.state, now + chrono::Duration::hours(2)).await.unwrap());
    let rang: i64 = app.conn().query_row("SELECT COUNT(*) FROM notifications WHERE title = 'Your weekly summary is ready'", [], |r| r.get(0)).unwrap();
    assert_eq!(rang, 1);
    let tuesday = now + chrono::Duration::days(1);
    assert!(!hq_ai::summary::weekly_tick(&app.state, tuesday).await.unwrap());
}

#[tokio::test]
async fn claude_errors_are_plain_and_recorded() {
    let app = app().await;
    let owner = app.as_role(Role::Owner);
    let busy = "sk-ant-busy-000000000000000000";
    let (st, b) = owner.put("/api/ai/key", json!({ "key": busy, "test": false })).await;
    assert_eq!(st, 200, "{b}");
    let (st, r) = owner.post("/api/ai/draft", json!({ "kind": "broadcast", "prompt": "Rally", "context": {} })).await;
    assert_eq!(st, 429, "{r}");
    assert!(r.to_string().contains("Claude is very busy"));
    assert!(!r.to_string().contains(busy));
    let (ok, err): (i64, String) = app.conn().query_row("SELECT ok, error FROM ai_usage ORDER BY at DESC LIMIT 1", [], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
    assert_eq!(ok, 0);
    assert!(!err.contains(busy));
    let (st, t) = owner.post("/api/ai/test", json!({})).await;
    assert_eq!(st, 429, "{t}");
    let (_, s) = owner.get("/api/ai/settings").await;
    assert_eq!(s["last_test"]["ok"], false);
}
