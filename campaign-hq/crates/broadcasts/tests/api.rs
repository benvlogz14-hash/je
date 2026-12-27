use std::sync::{Arc, Mutex};

use hq_core::messaging::{Button, Content, OutMessage, SendOutcome, SendStatus};
use hq_core::prelude::*;
use hq_core::services::Sender;

/// Records what would have gone out and says it was sent.
#[derive(Default)]
struct FakeSender {
    sent: Mutex<Vec<OutMessage>>,
}

#[async_trait::async_trait]
impl Sender for FakeSender {
    async fn send(&self, state: &AppState, msg: OutMessage) -> Result<SendOutcome> {
        let id = ids::new_id("msg");
        let (mid, cid, text) = (id.clone(), msg.contact_id.clone(), msg.content.preview());
        let bc = match &msg.origin {
            hq_core::messaging::Origin::Broadcast { id } => Some(id.clone()),
            _ => None,
        };
        state
            .db
            .call(move |c| {
                c.execute(
                    "INSERT INTO msg_messages (id, contact_id, channel_id, direction, kind, text, origin, broadcast_id, status, at)
                     VALUES (?1, ?2, 'chn_test', 'out', 'text', ?3, 'broadcast', ?4, 'sent', ?5)",
                    params![mid, cid, text, bc, time::now()],
                )?;
                Ok(())
            })
            .await?;
        self.sent.lock().unwrap().push(msg);
        Ok(SendOutcome { message_id: id, status: SendStatus::Sent })
    }
    async fn reply_publicly(&self, _: &AppState, _: &str, _: &str) -> Result<()> {
        Ok(())
    }
    async fn is_follower(&self, _: &AppState, _: &str) -> Result<Option<bool>> {
        Ok(None)
    }
}

async fn setup() -> (hq_devkit::test::TestApp, Arc<FakeSender>) {
    let app = hq_devkit::test::app(vec![hq_broadcasts::module()]).await;
    let s = Arc::new(FakeSender::default());
    app.state.services.set_sender(s.clone());
    app.state.settings.set("campaign.donate_url", &"https://secure.actblue.com/donate/janedoe-sample", None).await.unwrap();
    app.state.settings.set("campaign.candidate_name", &"Jane Doe", None).await.unwrap();
    app.state.settings.set("broadcasts.per_minute", &1_000_000i64, None).await.unwrap();
    let c = app.conn();
    let now = time::now_utc();
    c.execute(
        "INSERT INTO msg_channels (id, kind, name, status, config_json, created_at) VALUES ('chn_test', 'simulator', '@janedoe.sample', 'connected', '{}', ?1)",
        [time::now()],
    )
    .unwrap();
    let people = [
        ("con_a", "Ana Ruiz", Some(time::fmt(now - chrono::Duration::hours(2))), None::<String>, 2500i64),
        ("con_b", "Ben Ortiz", Some(time::fmt(now - chrono::Duration::hours(40))), None, 0),
        ("con_c", "Cara Lee", Some(time::fmt(now - chrono::Duration::hours(1))), Some(time::now()), 0),
    ];
    for (id, name, last, opted, cents) in people {
        c.execute(
            "INSERT INTO msg_contacts (id, channel_id, external_id, name, username, first_seen_at, last_inbound_at, opted_out_at, donated_cents, created_at, updated_at)
             VALUES (?1, 'chn_test', ?1, ?2, ?1, ?3, ?4, ?5, ?6, ?3, ?3)",
            params![id, name, time::now(), last, opted, cents],
        )
        .unwrap();
        hq_core::contacts::add_tag(&c, id, "volunteer", "test").unwrap();
    }
    (app, s)
}

fn message() -> Value {
    json!({ "type": "text", "text": "Hi {{first_name}}, canvass Saturday?", "buttons": [{ "type": "url", "title": "Chip in", "url": "{{donate}}" }] })
}

#[tokio::test]
async fn permissions() {
    let (app, _) = setup().await;
    let (s, _) = app.anonymous().get("/api/broadcasts").await;
    assert_eq!(s, 401);
    let (s, _) = app.anonymous().get("/api/broadcasts/sequences").await;
    assert_eq!(s, 401);
    let (s, _) = app.anonymous().get("/api/broadcasts/insights").await;
    assert_eq!(s, 401);
    for path in ["/api/broadcasts", "/api/broadcasts/sequences", "/api/broadcasts/insights", "/api/broadcasts/settings"] {
        let (s, _) = app.as_role(Role::Viewer).get(path).await;
        assert_eq!(s, 403, "{path}");
    }
    let (s, _) = app.as_role(Role::Viewer).post("/api/broadcasts/audience/preview", json!({})).await;
    assert_eq!(s, 403);
    let (s, _) = app.as_role(Role::Candidate).post("/api/broadcasts", json!({ "name": "x" })).await;
    assert_eq!(s, 403);
    let (s, _) = app.as_role(Role::Staff).patch("/api/broadcasts/settings", json!({ "broadcast_approval": false })).await;
    assert_eq!(s, 403);
}

#[tokio::test]
async fn preview_counts_and_reasons() {
    let (app, _) = setup().await;
    let aud = json!({ "mode": "all", "rules": [{ "field": "tag", "op": "has", "value": "volunteer" }] });
    let (s, b) = app.as_role(Role::Staff).post("/api/broadcasts/audience/preview", json!({ "audience": aud })).await;
    assert_eq!(s, 200, "{b}");
    assert_eq!(b["total"], 3);
    assert_eq!(b["can_message_now"], 1);
    assert_eq!(b["cannot"]["opted_out"], 1);
    assert_eq!(b["cannot"]["outside_window"], 1);
    assert_eq!(b["sample_can"][0]["donated_cents"], 2500);
    // Something that looks like SQL is just a tag name nobody has.
    let evil = json!({ "rules": [{ "field": "tag", "op": "has", "value": "x' OR 1=1 --" }] });
    let (s, b) = app.as_role(Role::Staff).post("/api/broadcasts/audience/preview", json!({ "audience": evil })).await;
    assert_eq!(s, 200);
    assert_eq!(b["total"], 0);
    let bad = json!({ "rules": [{ "field": "nope", "op": "is", "value": 1 }] });
    let (s, _) = app.as_role(Role::Staff).post("/api/broadcasts/audience/preview", json!({ "audience": bad })).await;
    assert_eq!(s, 422);
    // Status filter is a parameter, not SQL.
    let (s, b) = app.as_role(Role::Staff).get("/api/broadcasts?status=sent'%20OR%20'1'='1").await;
    assert_eq!(s, 200);
    assert_eq!(b["items"].as_array().unwrap().len(), 0);
}

#[tokio::test]
async fn approval_then_paced_send() {
    let (app, sender) = setup().await;
    let staff = app.as_role(Role::Staff);
    let aud = json!({ "rules": [{ "field": "tag", "op": "has", "value": "volunteer" }] });
    let (s, b) = staff.post("/api/broadcasts", json!({ "name": "Canvass Saturday", "audience": aud, "content": message(), "refcode": "dm_canvass" })).await;
    assert_eq!(s, 200, "{b}");
    let id = b["id"].as_str().unwrap().to_string();
    assert_eq!(b["status"], "draft");

    let (s, b) = staff.post(&format!("/api/broadcasts/{id}/send"), json!({})).await;
    assert_eq!(s, 200, "{b}");
    assert_eq!(b["status"], "needs_approval");
    // Staff cannot approve; the candidate can.
    let (s, _) = staff.post(&format!("/api/broadcasts/{id}/decide"), json!({ "decision": "approve" })).await;
    assert_eq!(s, 403);
    let (s, b) = app.as_role(Role::Candidate).get(&format!("/api/broadcasts/{id}")).await;
    assert_eq!(s, 200);
    assert_eq!(b["can_decide"], true);
    assert_eq!(b["approval"]["preview"]["can_message_now"], 1);
    let (s, b) = app.as_role(Role::Candidate).post(&format!("/api/broadcasts/{id}/decide"), json!({ "decision": "approve" })).await;
    assert_eq!(s, 200, "{b}");
    app.run_jobs().await;

    let (_, b) = staff.get(&format!("/api/broadcasts/{id}")).await;
    assert_eq!(b["status"], "sent", "{b}");
    assert_eq!(b["stats"]["sent"], 1);
    assert_eq!(b["stats"]["blocked"], 2);
    let sent = sender.sent.lock().unwrap().clone();
    assert_eq!(sent.len(), 1);
    match &sent[0].content {
        Content::Text { text, buttons, .. } => {
            assert_eq!(text, "Hi Ana, canvass Saturday?");
            let Button::Url { url, .. } = &buttons[0] else { panic!() };
            assert!(url.contains("/l/"), "{url}");
        }
        _ => panic!(),
    }
    // The tracked donate link carries the ref code and the person.
    let c = app.conn();
    let (refcode, contact): (String, String) = c
        .query_row("SELECT refcode, contact_id FROM links WHERE source_type = 'broadcast' AND source_id = ?1", [&id], |r| Ok((r.get(0)?, r.get(1)?)))
        .unwrap();
    assert_eq!((refcode.as_str(), contact.as_str()), ("dm_canvass", "con_a"));

    let (s, b) = staff.get(&format!("/api/broadcasts/{id}/recipients?status=blocked")).await;
    assert_eq!(s, 200);
    assert_eq!(b["total"], 2);
    assert!(b["items"][0]["reason"].as_str().unwrap().len() > 10);

    // Sent ones cannot be edited or deleted; a copy can.
    let (s, _) = staff.patch(&format!("/api/broadcasts/{id}"), json!({ "name": "x" })).await;
    assert_eq!(s, 409);
    let (s, _) = staff.delete(&format!("/api/broadcasts/{id}")).await;
    assert_eq!(s, 409);
    let (s, b) = staff.post(&format!("/api/broadcasts/{id}/duplicate"), json!({})).await;
    assert_eq!(s, 200);
    assert_eq!(b["status"], "draft");
    assert_eq!(b["name"], "Copy of Canvass Saturday");
}

#[tokio::test]
async fn decline_and_schedule_and_cancel() {
    let (app, sender) = setup().await;
    let staff = app.as_role(Role::Staff);
    let (_, b) = staff.post("/api/broadcasts", json!({ "name": "Later", "content": message() })).await;
    let id = b["id"].as_str().unwrap().to_string();
    staff.post(&format!("/api/broadcasts/{id}/send"), json!({})).await;
    app.as_role(Role::Admin).post(&format!("/api/broadcasts/{id}/decide"), json!({ "decision": "decline", "note": "Not this week" })).await;
    app.run_jobs().await;
    let (_, b) = staff.get(&format!("/api/broadcasts/{id}")).await;
    assert_eq!(b["status"], "draft");

    // With the yes switched off, sending later schedules it.
    let (s, _) = app.as_role(Role::Owner).patch("/api/broadcasts/settings", json!({ "broadcast_approval": false })).await;
    assert_eq!(s, 200);
    let later = time::fmt(time::now_utc() + chrono::Duration::days(2));
    let (s, b) = staff.post(&format!("/api/broadcasts/{id}/send"), json!({ "when": later })).await;
    assert_eq!(s, 200, "{b}");
    assert_eq!(b["status"], "scheduled");
    app.run_jobs().await;
    assert!(sender.sent.lock().unwrap().is_empty());
    let (s, b) = staff.post(&format!("/api/broadcasts/{id}/cancel"), json!({})).await;
    assert_eq!(s, 200);
    assert_eq!(b["status"], "cancelled");
    let past = time::fmt(time::now_utc() - chrono::Duration::days(2));
    let (s, _) = staff.post(&format!("/api/broadcasts/{id}/send"), json!({ "when": past })).await;
    assert_eq!(s, 422);
    let (s, _) = staff.delete(&format!("/api/broadcasts/{id}")).await;
    assert_eq!(s, 200);
}

#[tokio::test]
async fn bad_content_is_refused() {
    let (app, _) = setup().await;
    let staff = app.as_role(Role::Staff);
    let (s, b) = staff
        .post("/api/broadcasts", json!({ "name": "x", "content": { "type": "text", "text": "hi", "buttons": [{ "type": "url", "title": "Go", "url": "javascript:alert(1)" }] } }))
        .await;
    assert_eq!(s, 422, "{b}");
    let (s, _) = staff.post("/api/broadcasts", json!({ "name": " " })).await;
    assert_eq!(s, 422);
    let (s, _) = staff.post("/api/broadcasts", json!({ "name": "x", "refcode": "Bad Code!" })).await;
    assert_eq!(s, 422);
}

#[tokio::test]
async fn sequences_send_inside_the_window_only() {
    let (app, sender) = setup().await;
    let staff = app.as_role(Role::Staff);
    let steps = json!([
        { "wait_hours": 0, "content": { "type": "text", "text": "Welcome {{first_name}}!" } },
        { "wait_hours": 48, "content": { "type": "text", "text": "Join a shift?" } }
    ]);
    let (s, b) = staff.post("/api/broadcasts/sequences", json!({ "name": "Volunteer welcome", "steps": steps })).await;
    assert_eq!(s, 200, "{b}");
    let id = b["id"].as_str().unwrap().to_string();
    let (s, _) = staff.patch(&format!("/api/broadcasts/sequences/{id}"), json!({ "status": "live" })).await;
    assert_eq!(s, 200);
    for c in ["con_a", "con_b"] {
        let (s, b) = staff.post(&format!("/api/broadcasts/sequences/{id}/subscribe"), json!({ "contact_id": c })).await;
        assert_eq!(s, 200, "{b}");
    }
    let (s, _) = staff.post(&format!("/api/broadcasts/sequences/{id}/subscribe"), json!({ "contact_id": "con_c" })).await;
    assert_eq!(s, 422, "opted out people cannot join");
    let (s, _) = app.as_role(Role::Viewer).get(&format!("/api/broadcasts/sequences/{id}/subscribers")).await;
    assert_eq!(s, 403);

    hq_broadcasts::sequences::tick(&app.state, time::now_utc()).await.unwrap();
    assert_eq!(sender.sent.lock().unwrap().len(), 1, "only Ana is inside the window");
    // Running it again sends nothing twice.
    hq_broadcasts::sequences::tick(&app.state, time::now_utc()).await.unwrap();
    assert_eq!(sender.sent.lock().unwrap().len(), 1);
    let (_, b) = staff.get(&format!("/api/broadcasts/sequences/{id}")).await;
    assert!(b["skip_reasons"][0]["reason"].as_str().unwrap().contains("24 hours"), "{b}");

    // Ana opts out: she leaves the sequence.
    app.conn().execute("UPDATE msg_contacts SET opted_out_at = ?1 WHERE id = 'con_a'", [time::now()]).unwrap();
    hq_broadcasts::sequences::tick(&app.state, time::now_utc() + chrono::Duration::days(3)).await.unwrap();
    assert_eq!(sender.sent.lock().unwrap().len(), 1);
    let (_, b) = staff.get(&format!("/api/broadcasts/sequences/for-contact/con_a")).await;
    assert_eq!(b["items"][0]["status"], "stopped");

    let (_, b) = staff.get(&format!("/api/broadcasts/sequences/for-contact/con_b")).await;
    assert_eq!(b["items"][0]["status"], "done");
    let (s, _) = staff.post(&format!("/api/broadcasts/sequences/{id}/subscribe"), json!({ "contact_id": "con_b" })).await;
    assert_eq!(s, 200);
    let (s, _) = staff.post(&format!("/api/broadcasts/sequences/{id}/unsubscribe"), json!({ "contact_id": "con_b" })).await;
    assert_eq!(s, 200);
    let (s, _) = staff.post(&format!("/api/broadcasts/sequences/{id}/unsubscribe"), json!({ "contact_id": "con_b" })).await;
    assert_eq!(s, 422);
    let (s, _) = staff.post("/api/broadcasts/sequences", json!({ "name": "Bad", "steps": [{ "wait_hours": 1 }] })).await;
    assert_eq!(s, 422);
}

#[tokio::test]
async fn insights_answer() {
    let app = hq_devkit::test::app(vec![hq_broadcasts::module()]).await;
    app.seed_demo().await;
    let (s, b) = app.as_role(Role::Candidate).get("/api/broadcasts/insights").await;
    assert_eq!(s, 200, "{b}");
    assert_eq!(b["days"].as_array().unwrap().len(), 30);
    assert!(b["messages"]["total_in"].as_i64().unwrap() > 0, "{}", b["messages"]);
    let (s, _) = app.as_role(Role::Staff).get("/api/broadcasts/insights?from=2026-12-10&to=2026-12-01").await;
    assert_eq!(s, 422);
    let (s, b) = app.as_role(Role::Staff).get("/api/broadcasts?status=sent").await;
    assert_eq!(s, 200);
    assert!(!b["items"].as_array().unwrap().is_empty());
}

#[tokio::test]
async fn donate_button_needs_a_donate_page() {
    let (app, _) = setup().await;
    app.state.settings.set("campaign.donate_url", &"", None).await.unwrap();
    let staff = app.as_role(Role::Staff);
    let (s, b) = staff.post("/api/broadcasts", json!({ "name": "Ask", "content": message() })).await;
    assert_eq!(s, 200, "{b}");
    let id = b["id"].as_str().unwrap().to_string();
    let (s, b) = staff.post(&format!("/api/broadcasts/{id}/send"), json!({})).await;
    assert_eq!(s, 422, "{b}");
    assert!(b.to_string().contains("donate page"), "{b}");
}
