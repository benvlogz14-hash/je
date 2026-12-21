//! API tests for the inbox: permissions, filters, replies through a stand-in Sender, notes and mentions, assignment,
//! snooze, tags, fields, segments, saved replies, CSV import and export, merging, and the summary.

use std::sync::{Arc, Mutex};

use chrono::{Duration as CD, Utc};
use hq_core::messaging::{OutMessage, SendOutcome, SendStatus};
use hq_core::prelude::*;
use hq_core::services::Sender;
use hq_devkit::test::TestApp;

/// Records what was sent; refuses outside the window like the real Sender.
#[derive(Default)]
struct TestSender {
    sent: Mutex<Vec<OutMessage>>,
}

#[async_trait::async_trait]
impl Sender for TestSender {
    async fn send(&self, state: &AppState, msg: OutMessage) -> Result<SendOutcome> {
        self.sent.lock().unwrap().push(msg.clone());
        let mid = ids::new_id("msg");
        let m2 = mid.clone();
        let status = state
            .db
            .call(move |c| {
                let ct = contacts::get(c, &msg.contact_id)?.unwrap();
                let w = contacts::human_window(&ct, time::now_utc());
                let status = if w.open { SendStatus::Sent } else { SendStatus::Blocked { reason: w.reason } };
                c.execute(
                    "INSERT INTO msg_messages (id, contact_id, channel_id, direction, kind, text, origin, user_id, status, at)
                     VALUES (?1, ?2, ?3, 'out', ?4, ?5, ?6, ?7, ?8, ?9)",
                    params![
                        m2,
                        ct.id,
                        ct.channel_id,
                        msg.content.kind(),
                        msg.content.preview(),
                        msg.origin.as_str(),
                        match &msg.origin {
                            hq_core::messaging::Origin::Agent { user_id } => Some(user_id.clone()),
                            _ => None,
                        },
                        if matches!(status, SendStatus::Sent) { "sent" } else { "blocked" },
                        time::now()
                    ],
                )?;
                Ok(status)
            })
            .await?;
        Ok(SendOutcome { message_id: mid, status })
    }
    async fn reply_publicly(&self, _: &AppState, _: &str, _: &str) -> Result<()> {
        Ok(())
    }
    async fn is_follower(&self, _: &AppState, _: &str) -> Result<Option<bool>> {
        Ok(None)
    }
}

const CH: &str = "chn_test_ig";

/// A channel and three people: Ana (wrote 1 hour ago), Ben (wrote 9 days ago), Cara (never wrote, imported).
fn seed(app: &TestApp) -> (String, String, String) {
    let c = app.conn();
    let now = Utc::now();
    let at = |mins: i64| time::fmt(now - CD::minutes(mins));
    c.execute(
        "INSERT INTO msg_channels (id, kind, name, status, created_at) VALUES (?1, 'instagram', '@janedoe', 'connected', ?2)",
        params![CH, at(10_000)],
    )
    .unwrap();
    let mut out = Vec::new();
    for (i, (name, user, last_in, text)) in [
        ("Ana Silva", "ana.s", Some(60), "Can I volunteer this weekend? 100% in"),
        ("Ben Ortiz", "ben_o", Some(60 * 24 * 9), "Where do I vote?"),
        ("Cara Lim", "", None, ""),
    ]
    .iter()
    .enumerate()
    {
        let id = ids::new_id("con");
        c.execute(
            "INSERT INTO msg_contacts (id, channel_id, external_id, name, username, first_seen_at, status, created_at, updated_at,
               last_inbound_at, last_message_at, last_message_text, last_message_dir, unread)
             VALUES (?1, ?2, ?3, ?4, NULLIF(?5, ''), ?6, ?7, ?6, ?6, ?8, ?8, NULLIF(?9, ''), CASE WHEN ?8 IS NULL THEN NULL ELSE 'in' END, ?10)",
            params![
                id,
                CH,
                format!("ext{i}"),
                name,
                user,
                at(20_000),
                if last_in.is_some() { "open" } else { "closed" },
                last_in.map(at),
                text,
                if i == 0 { 2 } else { 0 }
            ],
        )
        .unwrap();
        if let Some(m) = last_in {
            c.execute(
                "INSERT INTO msg_messages (id, contact_id, channel_id, direction, kind, text, origin, status, at)
                 VALUES (?1, ?2, ?3, 'in', 'text', ?4, 'contact', 'received', ?5)",
                params![ids::new_id("msg"), id, CH, text, at(*m)],
            )
            .unwrap();
        }
        out.push(id);
    }
    (out[0].clone(), out[1].clone(), out[2].clone())
}

async fn app_with_sender() -> (TestApp, Arc<TestSender>) {
    let app = hq_devkit::test::app(vec![hq_inbox::module()]).await;
    let s = Arc::new(TestSender::default());
    app.state.services.set_sender(s.clone());
    (app, s)
}

#[tokio::test]
async fn every_route_needs_sign_in_and_viewers_are_kept_out() {
    let (app, _) = app_with_sender().await;
    let (ana, _, _) = seed(&app);
    let gets = [
        "/api/inbox/conversations".to_string(),
        format!("/api/inbox/conversations/{ana}"),
        "/api/inbox/contacts".into(),
        format!("/api/inbox/contacts/{ana}"),
        "/api/inbox/contacts/export".into(),
        "/api/inbox/tags".into(),
        "/api/inbox/fields".into(),
        "/api/inbox/segments".into(),
        "/api/inbox/replies".into(),
        "/api/inbox/teammates".into(),
        "/api/inbox/channels".into(),
        "/api/inbox/summary".into(),
    ];
    for p in &gets {
        let (s, _) = app.anonymous().get(p).await;
        assert_eq!(s, 401, "{p} signed out");
    }
    for p in gets.iter().filter(|p| !p.ends_with("/summary")) {
        let (s, _) = app.as_role(Role::Viewer).get(p).await;
        assert_eq!(s, 403, "{p} as a viewer");
    }
    let posts = [
        (format!("/api/inbox/conversations/{ana}/reply"), json!({ "text": "hi" })),
        (format!("/api/inbox/conversations/{ana}/notes"), json!({ "text": "hi" })),
        (format!("/api/inbox/conversations/{ana}/assign"), json!({ "user_id": null })),
        (format!("/api/inbox/conversations/{ana}/status"), json!({ "status": "closed" })),
        (format!("/api/inbox/conversations/{ana}/snooze"), json!({ "hours": 2 })),
        (format!("/api/inbox/conversations/{ana}/automation"), json!({ "paused": true })),
        (format!("/api/inbox/contacts/{ana}/tags"), json!({ "name": "X" })),
        ("/api/inbox/contacts/bulk-tag".into(), json!({ "ids": [ana], "tag": "X" })),
        ("/api/inbox/contacts/merge".into(), json!({ "keep_id": ana, "merge_id": "x" })),
        ("/api/inbox/tags".into(), json!({ "name": "X" })),
        ("/api/inbox/fields".into(), json!({ "label": "X" })),
        ("/api/inbox/segments".into(), json!({ "name": "X", "rules": { "rules": [] } })),
        ("/api/inbox/audience/count".into(), json!({ "rules": { "rules": [] } })),
        ("/api/inbox/replies".into(), json!({ "title": "X", "body": "Y" })),
        ("/api/inbox/contacts/import/preview".into(), json!({ "csv": "a\n1" })),
    ];
    for (p, body) in &posts {
        let (s, _) = app.anonymous().post(p, body.clone()).await;
        assert_eq!(s, 401, "{p} signed out");
        let (s, _) = app.as_role(Role::Viewer).post(p, body.clone()).await;
        assert_eq!(s, 403, "{p} as a viewer");
    }
    // Writes without the request header are refused by the kernel.
    let (s, _) = app
        .as_role(Role::Owner)
        .without_request_header()
        .post(&format!("/api/inbox/conversations/{ana}/notes"), json!({ "text": "x" }))
        .await;
    assert_eq!(s, 403);
    // Staff may not export or merge; the candidate may reply but not edit tags lists.
    let (s, _) = app.as_role(Role::Staff).get("/api/inbox/contacts/export").await;
    assert_eq!(s, 403);
    let (s, _) = app.as_role(Role::Candidate).post("/api/inbox/fields", json!({ "label": "Shift" })).await;
    assert_eq!(s, 403);
}

#[tokio::test]
async fn list_filters_search_and_paging() {
    let (app, _) = app_with_sender().await;
    let (ana, ben, cara) = seed(&app);
    let owner = app.as_role(Role::Owner);
    let (s, body) = owner.get("/api/inbox/conversations").await;
    assert_eq!(s, 200);
    let items = body["items"].as_array().unwrap();
    assert_eq!(items.len(), 2, "Cara never wrote, so she has no conversation");
    assert_eq!(items[0]["id"], ana.as_str(), "newest first");
    assert_eq!(items[0]["window_open"], true);
    assert_eq!(items[1]["window_open"], false);
    assert_eq!(body["counts"]["open"], 2);
    assert_eq!(body["counts"]["unread"], 1);
    assert_eq!(body["counts"]["unassigned"], 2);

    // Search by message text, with LIKE wildcards taken literally and SQL kept out.
    let (_, b) = owner.get("/api/inbox/conversations?q=vote").await;
    assert_eq!(b["items"].as_array().unwrap().len(), 1);
    assert_eq!(b["items"][0]["id"], ben.as_str());
    let (_, b) = owner.get("/api/inbox/conversations?q=100%25").await;
    assert_eq!(b["items"][0]["id"], ana.as_str());
    let (_, b) = owner.get("/api/inbox/conversations?q=%25x").await;
    assert_eq!(b["items"].as_array().unwrap().len(), 0, "a % is not a wildcard");
    let (s, b) = owner.get("/api/inbox/conversations?q=x%27%29%20OR%201%3D1%20--").await;
    assert_eq!(s, 200);
    assert_eq!(b["items"].as_array().unwrap().len(), 0);
    let (s, _) = owner.get("/api/inbox/conversations?view=everything").await;
    assert_eq!(s, 400);
    let (s, b) = owner.get("/api/inbox/conversations?tag=%27%20OR%20%271%27%3D%271").await;
    assert_eq!(s, 200);
    assert_eq!(b["items"].as_array().unwrap().len(), 0);

    // Paging.
    let (_, b) = owner.get("/api/inbox/conversations?limit=1").await;
    assert_eq!(b["items"].as_array().unwrap().len(), 1);
    let next = b["next"].as_str().unwrap().to_string();
    let (_, b) = owner
        .get(&format!("/api/inbox/conversations?limit=1&cursor={}", next.replace('|', "%7C")))
        .await;
    assert_eq!(b["items"][0]["id"], ben.as_str());
    assert!(b["next"].is_null());

    // People table: everyone, including Cara; sort by name cannot be turned into SQL.
    let (_, b) = owner.get("/api/inbox/contacts?sort=name&dir=asc").await;
    assert_eq!(b["total"], 3);
    assert_eq!(b["items"][2]["id"], cara.as_str());
    let (s, b) = owner.get("/api/inbox/contacts?sort=name;DROP%20TABLE%20msg_contacts&dir=asc").await;
    assert_eq!(s, 200);
    assert_eq!(b["total"], 3);
}

#[tokio::test]
async fn replying_goes_through_the_sender_and_respects_the_window() {
    let (app, sender) = app_with_sender().await;
    let (ana, ben, cara) = seed(&app);
    let staff = app.as_role(Role::Staff);
    let staff_id = app.user(Role::Staff).id.clone();

    let (s, b) = staff
        .post(&format!("/api/inbox/conversations/{ana}/reply"), json!({ "text": "Yes! Saturday at 10." }))
        .await;
    assert_eq!(s, 200, "{b}");
    {
        let sent = sender.sent.lock().unwrap();
        assert_eq!(sent.len(), 1);
        assert!(sent[0].human_agent);
        assert_eq!(
            sent[0].origin,
            hq_core::messaging::Origin::Agent { user_id: staff_id.clone() }
        );
    }
    let (_, convo) = staff.get(&format!("/api/inbox/conversations/{ana}")).await;
    assert_eq!(convo["conversation"]["assigned_to"], staff_id.as_str(), "an unassigned conversation goes to whoever replied");
    assert_eq!(convo["conversation"]["automation_paused"], true, "automation pauses when a person replies");
    assert_eq!(convo["conversation"]["unread"], 0);
    assert_eq!(convo["items"].as_array().unwrap().len(), 2);
    assert_eq!(convo["window"]["open"], true);

    // Ben wrote 9 days ago: even a person cannot reply.
    let (s, b) = staff
        .post(&format!("/api/inbox/conversations/{ben}/reply"), json!({ "text": "Hello" }))
        .await;
    assert_eq!(s, 422);
    assert!(b["error"]["message"].as_str().unwrap().starts_with("You cannot reply right now."));
    let (s, b) = staff
        .post(&format!("/api/inbox/conversations/{cara}/reply"), json!({ "text": "Hello" }))
        .await;
    assert_eq!(s, 422);
    assert!(b["error"]["message"].as_str().unwrap().contains("have not messaged us yet"));
    let (s, _) = staff
        .post(&format!("/api/inbox/conversations/{ana}/reply"), json!({ "text": "  " }))
        .await;
    assert_eq!(s, 422);
    let (s, _) = staff
        .post(&format!("/api/inbox/conversations/{ana}/reply"), json!({ "text": "x", "image_url": "javascript:alert(1)" }))
        .await;
    assert_eq!(s, 422);
    let (s, _) = staff.post("/api/inbox/conversations/con_nope/reply", json!({ "text": "x" })).await;
    assert_eq!(s, 404);
    assert_eq!(sender.sent.lock().unwrap().len(), 1, "nothing else went out");

    // No Sender at all: a plain message, not a crash.
    let bare = hq_devkit::test::app(vec![hq_inbox::module()]).await;
    let (a2, _, _) = seed(&bare);
    let (s, b) = bare
        .as_role(Role::Owner)
        .post(&format!("/api/inbox/conversations/{a2}/reply"), json!({ "text": "Hi" }))
        .await;
    assert_eq!(s, 422);
    assert_eq!(b["error"]["message"], "Messaging is not connected yet.");
}

#[tokio::test]
async fn notes_mention_teammates_and_the_thread_keeps_order() {
    let (app, _) = app_with_sender().await;
    let (ana, _, _) = seed(&app);
    let owner = app.as_role(Role::Owner);
    let staff = app.user(Role::Staff).clone();
    let first = staff.name.split_whitespace().next().unwrap().to_string();
    let (s, b) = owner
        .post(
            &format!("/api/inbox/conversations/{ana}/notes"),
            json!({ "text": format!("@{first} can you call her? <script>x</script>") }),
        )
        .await;
    assert_eq!(s, 200, "{b}");
    assert_eq!(b["mentioned"][0]["id"], staff.id.as_str());
    let (_, n) = app.as_user(&staff.id).get("/api/notifications").await;
    let items = n["items"].as_array().unwrap();
    assert!(items.iter().any(|x| x["title"].as_str().unwrap().contains("mentioned you")));
    let (_, convo) = owner.get(&format!("/api/inbox/conversations/{ana}")).await;
    let last = convo["items"].as_array().unwrap().last().unwrap().clone();
    assert_eq!(last["direction"], "note");
    assert_eq!(last["text"], format!("@{first} can you call her? <script>x</script>"), "stored as text, drawn escaped");
    // Paging back through the thread.
    let (_, page) = owner.get(&format!("/api/inbox/conversations/{ana}?limit=1")).await;
    assert_eq!(page["items"].as_array().unwrap().len(), 1);
    let before = page["next"].as_str().unwrap().replace('|', "%7C");
    let (_, older) = owner.get(&format!("/api/inbox/conversations/{ana}?limit=1&before={before}")).await;
    assert_eq!(older["items"][0]["direction"], "in");
}

#[tokio::test]
async fn assign_close_snooze_pause_and_read() {
    let (app, _) = app_with_sender().await;
    let (ana, _, _) = seed(&app);
    let owner = app.as_role(Role::Owner);
    let staff_id = app.user(Role::Staff).id.clone();
    let viewer_id = app.user(Role::Viewer).id.clone();

    let (s, _) = owner.post(&format!("/api/inbox/conversations/{ana}/assign"), json!({ "user_id": viewer_id })).await;
    assert_eq!(s, 422, "a viewer cannot be given a conversation");
    let (s, b) = owner.post(&format!("/api/inbox/conversations/{ana}/assign"), json!({ "user_id": staff_id })).await;
    assert_eq!(s, 200, "{b}");
    let (_, l) = app.as_user(&staff_id).get("/api/inbox/conversations?view=mine").await;
    assert_eq!(l["items"].as_array().unwrap().len(), 1);
    let (_, n) = app.as_user(&staff_id).get("/api/notifications").await;
    assert!(n["items"].as_array().unwrap().iter().any(|x| x["title"].as_str().unwrap().contains("gave you")));

    let (s, _) = owner.post(&format!("/api/inbox/conversations/{ana}/status"), json!({ "status": "archived" })).await;
    assert_eq!(s, 422);
    owner.post(&format!("/api/inbox/conversations/{ana}/status"), json!({ "status": "closed" })).await;
    let (_, l) = owner.get("/api/inbox/conversations?view=closed").await;
    assert_eq!(l["items"].as_array().unwrap().len(), 1);

    let (s, _) = owner.post(&format!("/api/inbox/conversations/{ana}/snooze"), json!({ "until": "2001-01-01T00:00:00Z" })).await;
    assert_eq!(s, 422);
    let (s, _) = owner.post(&format!("/api/inbox/conversations/{ana}/snooze"), json!({ "until": "soon" })).await;
    assert_eq!(s, 422);
    let (s, b) = owner.post(&format!("/api/inbox/conversations/{ana}/snooze"), json!({ "hours": 3 })).await;
    assert_eq!(s, 200, "{b}");
    let (_, l) = owner.get("/api/inbox/conversations?view=snoozed").await;
    assert_eq!(l["items"].as_array().unwrap().len(), 1);
    // Time passes: the snooze job brings it back and tells the assignee.
    let woke = hq_inbox::convo::wake_snoozed(&app.state, time::now_utc() + CD::hours(4)).await.unwrap();
    assert_eq!(woke.len(), 1);
    let (_, l) = owner.get("/api/inbox/conversations?view=open").await;
    assert_eq!(l["items"][0]["id"], ana.as_str());

    let (s, b) = owner.post(&format!("/api/inbox/conversations/{ana}/automation"), json!({ "paused": true, "hours": 24 })).await;
    assert_eq!(s, 200, "{b}");
    let (_, c) = owner.get(&format!("/api/inbox/conversations/{ana}")).await;
    assert_eq!(c["conversation"]["automation_paused"], true);
    owner.post(&format!("/api/inbox/conversations/{ana}/automation"), json!({ "paused": false })).await;
    let (_, c) = owner.get(&format!("/api/inbox/conversations/{ana}")).await;
    assert_eq!(c["conversation"]["automation_paused"], false);

    let (s, _) = app.as_role(Role::Candidate).post(&format!("/api/inbox/conversations/{ana}/read"), json!({})).await;
    assert_eq!(s, 200);
    let (_, c) = owner.get(&format!("/api/inbox/conversations/{ana}")).await;
    assert_eq!(c["conversation"]["unread"], 0);
}

#[tokio::test]
async fn profile_shows_giving_only_with_view_donors() {
    let (app, _) = app_with_sender().await;
    let (ana, _, _) = seed(&app);
    {
        let c = app.conn();
        c.execute(
            "INSERT INTO ab_donors (id, match_key, email, first_name, last_name, total_cents, gift_count, contact_id, created_at, updated_at)
             VALUES ('don_1', 'ana@example.com', 'ana@example.com', 'Ana', 'Silva', 5000, 1, ?1, ?2, ?2)",
            params![ana, time::now()],
        )
        .unwrap();
        c.execute(
            "INSERT INTO ab_contributions (lineitem_id, paid_at, local_date, amount_cents, donor_id, source, created_at, updated_at)
             VALUES ('li_1', ?1, '2026-12-01', 5000, 'don_1', 'demo', ?1, ?1)",
            [time::now()],
        )
        .unwrap();
        c.execute("UPDATE msg_contacts SET donor_id = 'don_1', donated_cents = 5000 WHERE id = ?1", [&ana]).unwrap();
    }
    let (s, p) = app.as_role(Role::Candidate).get(&format!("/api/inbox/contacts/{ana}")).await;
    assert_eq!(s, 200);
    assert_eq!(p["giving"]["donor"]["total_cents"], 5000);
    assert_eq!(p["giving"]["gifts"][0]["amount_cents"], 5000);
    assert_eq!(p["person"]["donated_cents"], 5000);
    // A viewer cannot open it at all.
    let (s, _) = app.as_role(Role::Viewer).get(&format!("/api/inbox/contacts/{ana}")).await;
    assert_eq!(s, 403);
}

#[tokio::test]
async fn editing_fields_and_tags() {
    let (app, _) = app_with_sender().await;
    let (ana, ben, _) = seed(&app);
    let owner = app.as_role(Role::Owner);
    let (s, _) = owner
        .post("/api/inbox/fields", json!({ "label": "Volunteer shift", "type": "choice", "options": ["Evenings", "Saturdays"] }))
        .await;
    assert_eq!(s, 200);
    let (s, _) = owner.post("/api/inbox/fields", json!({ "label": "Email" })).await;
    assert_eq!(s, 422, "reserved");
    let (s, _) = owner.post("/api/inbox/fields", json!({ "label": "Volunteer shift" })).await;
    assert_eq!(s, 409);
    let (s, b) = owner
        .patch(&format!("/api/inbox/contacts/{ana}"), json!({ "email": "ana@example.com", "zip": "06105", "fields": { "volunteer_shift": "Saturdays" } }))
        .await;
    assert_eq!(s, 200, "{b}");
    let (s, _) = owner.patch(&format!("/api/inbox/contacts/{ana}"), json!({ "fields": { "volunteer_shift": "Mornings" } })).await;
    assert_eq!(s, 422);
    let (s, _) = owner.patch(&format!("/api/inbox/contacts/{ana}"), json!({ "email": "not an email" })).await;
    assert_eq!(s, 422);
    let (_, p) = owner.get(&format!("/api/inbox/contacts/{ana}")).await;
    assert_eq!(p["person"]["email"], "ana@example.com");
    assert_eq!(p["person"]["fields"]["volunteer_shift"], "Saturdays");
    let (_, f) = owner.get("/api/inbox/fields").await;
    assert_eq!(f["items"][0]["used"], 1);

    owner.post(&format!("/api/inbox/contacts/{ana}/tags"), json!({ "name": "Volunteer" })).await;
    let (s, b) = owner.post("/api/inbox/contacts/bulk-tag", json!({ "ids": [ana, ben], "tag": "Hartford" })).await;
    assert_eq!(s, 200);
    assert_eq!(b["changed"], 2);
    let (_, t) = owner.get("/api/inbox/tags").await;
    let hartford = t["items"].as_array().unwrap().iter().find(|x| x["name"] == "Hartford").unwrap().clone();
    assert_eq!(hartford["count"], 2);
    let (_, l) = owner.get("/api/inbox/conversations?tag=Hartford").await;
    assert_eq!(l["items"].as_array().unwrap().len(), 2);
    let (s, _) = owner.delete(&format!("/api/inbox/contacts/{ana}/tags?name=Hartford")).await;
    assert_eq!(s, 200);
    let (s, _) = owner
        .patch(&format!("/api/inbox/tags/{}", hartford["id"].as_str().unwrap()), json!({ "tone": "mint", "name": "Hartford area" }))
        .await;
    assert_eq!(s, 200);
    let (s, _) = owner.delete(&format!("/api/inbox/tags/{}", hartford["id"].as_str().unwrap())).await;
    assert_eq!(s, 200);
    let (_, t) = owner.get("/api/inbox/tags").await;
    assert_eq!(t["items"].as_array().unwrap().len(), 1);

    let (s, _) = owner.delete("/api/inbox/fields/volunteer_shift").await;
    assert_eq!(s, 200);
    let (_, p) = owner.get(&format!("/api/inbox/contacts/{ana}")).await;
    assert!(p["person"]["fields"].get("volunteer_shift").is_none());
}

#[tokio::test]
async fn segments_and_audience_counts() {
    let (app, _) = app_with_sender().await;
    let (ana, _, _) = seed(&app);
    let owner = app.as_role(Role::Owner);
    owner.post(&format!("/api/inbox/contacts/{ana}/tags"), json!({ "name": "Volunteer" })).await;
    let (s, b) = owner.post("/api/inbox/audience/count", json!({ "rules": { "mode": "all", "rules": [] } })).await;
    assert_eq!(s, 200);
    assert_eq!(b, json!({ "total": 3, "can_message_now": 1, "opted_out": 0 }));
    let rules = json!({ "mode": "all", "rules": [{ "field": "tag", "op": "has", "value": "Volunteer" }] });
    let (_, b) = owner.post("/api/inbox/audience/count", json!({ "rules": rules })).await;
    assert_eq!(b["total"], 1);
    let (s, _) = owner
        .post("/api/inbox/audience/count", json!({ "rules": { "rules": [{ "field": "nonsense", "op": "is", "value": 1 }] } }))
        .await;
    assert_eq!(s, 422);
    let (s, b) = owner.post("/api/inbox/segments", json!({ "name": "Volunteers", "rules": rules })).await;
    assert_eq!(s, 200, "{b}");
    let id = b["id"].as_str().unwrap().to_string();
    let (_, l) = owner.get("/api/inbox/segments").await;
    assert_eq!(l["items"][0]["total"], 1);
    assert!(l["items"][0]["description"].as_str().unwrap().len() > 3);
    let (_, p) = owner.get(&format!("/api/inbox/contacts?segment={id}")).await;
    assert_eq!(p["total"], 1);
    let (s, _) = owner.patch(&format!("/api/inbox/segments/{id}"), json!({ "name": "All volunteers" })).await;
    assert_eq!(s, 200);
    let (s, _) = owner.delete(&format!("/api/inbox/segments/{id}")).await;
    assert_eq!(s, 200);
    let (s, _) = owner.get(&format!("/api/inbox/contacts?segment={id}")).await;
    assert_eq!(s, 404);
}

#[tokio::test]
async fn saved_replies() {
    let (app, _) = app_with_sender().await;
    let cand = app.as_role(Role::Candidate);
    let (s, b) = cand.post("/api/inbox/replies", json!({ "title": "Donate", "body": "Here: {{first_name}}", "shortcut": "/Donate" })).await;
    assert_eq!(s, 200, "{b}");
    assert_eq!(b["shortcut"], "donate");
    let (s, _) = cand.post("/api/inbox/replies", json!({ "title": "Again", "body": "x", "shortcut": "donate" })).await;
    assert_eq!(s, 409);
    let id = b["id"].as_str().unwrap().to_string();
    let (s, _) = cand.patch(&format!("/api/inbox/replies/{id}"), json!({ "body": "New text" })).await;
    assert_eq!(s, 200);
    let (_, l) = cand.get("/api/inbox/replies").await;
    assert_eq!(l["items"][0]["body"], "New text");
    assert_eq!(l["items"][0]["shortcut"], "donate");
    let (s, _) = cand.delete(&format!("/api/inbox/replies/{id}")).await;
    assert_eq!(s, 200);
}

#[tokio::test]
async fn import_export_and_merge() {
    let (app, _) = app_with_sender().await;
    let (ana, _, _) = seed(&app);
    let owner = app.as_role(Role::Owner);
    owner.patch(&format!("/api/inbox/contacts/{ana}"), json!({ "email": "ana@example.com" })).await;
    let csv = "First name,Last name,E-mail,Instagram,Tags,Shift\nAna,Silva,ANA@example.com,,Volunteer,Saturdays\nDee,Ross,dee@example.com,@dee.r,\"Volunteer; Hartford\",Evenings\n,,bad-email,,,\n";
    let (s, p) = owner.post("/api/inbox/contacts/import/preview", json!({ "csv": csv })).await;
    assert_eq!(s, 200, "{p}");
    assert_eq!(p["total"], 3);
    assert_eq!(p["suggested"]["E-mail"], "email");
    assert_eq!(p["suggested"]["Instagram"], "username");
    let mapping = json!({ "First name": "first_name", "Last name": "last_name", "E-mail": "email", "Instagram": "username",
                          "Tags": "tags", "Shift": "field.shift" });
    let (s, r) = owner.post("/api/inbox/contacts/import", json!({ "csv": csv, "mapping": mapping, "tag": "Imported December" })).await;
    assert_eq!(s, 200, "{r}");
    assert_eq!(r["created"], 1);
    assert_eq!(r["updated"], 1);
    assert_eq!(r["skipped"], 1);
    let (s, _) = owner.post("/api/inbox/contacts/import", json!({ "csv": csv, "mapping": { "Tags": "tags" } })).await;
    assert_eq!(s, 422, "needs a way to tell people apart");
    let (s, _) = owner.post("/api/inbox/contacts/import", json!({ "csv": csv, "mapping": { "E-mail": "password" } })).await;
    assert_eq!(s, 422);

    let (_, l) = owner.get("/api/inbox/contacts?q=dee").await;
    assert_eq!(l["total"], 1);
    let dee = l["items"][0]["id"].as_str().unwrap().to_string();
    assert_eq!(l["items"][0]["source"], "import");
    let (_, f) = owner.get("/api/inbox/fields").await;
    assert!(f["items"].as_array().unwrap().iter().any(|x| x["key"] == "shift"));

    // Export: a CSV with formulas neutralised.
    owner.patch(&format!("/api/inbox/contacts/{dee}"), json!({ "name": "=HYPERLINK(\"http://x\")" })).await;
    let r = owner.send(axum::http::Method::GET, "/api/inbox/contacts/export", None).await;
    assert_eq!(r.status, 200);
    assert!(r.header("content-type").unwrap().starts_with("text/csv"));
    assert!(r.header("content-disposition").unwrap().contains("attachment"));
    let text = r.text();
    assert!(text.starts_with("Name,Username"));
    assert!(text.contains("'=HYPERLINK"));
    assert!(text.contains("Gave"));

    // Merge Dee into Ana: tags and messages move, Dee is gone.
    let (s, _) = app.as_role(Role::Candidate).post("/api/inbox/contacts/merge", json!({ "keep_id": ana, "merge_id": dee })).await;
    assert_eq!(s, 403);
    let (s, _) = owner.post("/api/inbox/contacts/merge", json!({ "keep_id": ana, "merge_id": ana })).await;
    assert_eq!(s, 422);
    let (s, b) = owner.post("/api/inbox/contacts/merge", json!({ "keep_id": ana, "merge_id": dee })).await;
    assert_eq!(s, 200, "{b}");
    let (s, _) = owner.get(&format!("/api/inbox/contacts/{dee}")).await;
    assert_eq!(s, 404);
    let (_, p) = owner.get(&format!("/api/inbox/contacts/{ana}")).await;
    let tags: Vec<&str> = p["person"]["tags"].as_array().unwrap().iter().map(|t| t["name"].as_str().unwrap()).collect();
    assert!(tags.contains(&"Hartford"));
    assert_eq!(p["person"]["username"], "ana.s", "the kept person's own values win");
}

#[tokio::test]
async fn summary_matches_the_contract() {
    let (app, _) = app_with_sender().await;
    let (ana, _, _) = seed(&app);
    let owner = app.as_role(Role::Owner);
    // A flow message and a teammate's reply 30 minutes after Ana wrote (she wrote 60 minutes ago).
    {
        let c = app.conn();
        let at = time::fmt(Utc::now() - CD::minutes(30));
        let at2 = time::fmt(Utc::now() - CD::minutes(59));
        let owner_id = app.user(Role::Owner).id.clone();
        c.execute(
            "INSERT INTO msg_messages (id, contact_id, channel_id, direction, kind, text, origin, status, at)
             VALUES ('msg_f', ?1, ?2, 'out', 'text', 'auto', 'flow', 'sent', ?3)",
            params![ana, CH, at2],
        )
        .unwrap();
        c.execute(
            "INSERT INTO msg_messages (id, contact_id, channel_id, direction, kind, text, origin, user_id, status, at)
             VALUES ('msg_a', ?1, ?2, 'out', 'text', 'person', 'agent', ?3, 'sent', ?4)",
            params![ana, CH, owner_id, at],
        )
        .unwrap();
    }
    let (s, b) = owner.get("/api/inbox/summary").await;
    assert_eq!(s, 200);
    let keys: Vec<&String> = b.as_object().unwrap().keys().collect();
    for k in ["open", "unread", "mine", "unassigned", "automation_share_7d", "median_first_reply_minutes"] {
        assert!(keys.iter().any(|x| x.as_str() == k), "missing {k}");
    }
    assert_eq!(b["open"], 2);
    assert_eq!(b["unread"], 1);
    assert_eq!(b["automation_share_7d"], 0.5);
    assert_eq!(b["median_first_reply_minutes"], 30.0);
}

#[tokio::test]
async fn live_events_carry_ids_only() {
    let (app, _) = app_with_sender().await;
    let (ana, _, _) = seed(&app);
    let mut rx = app.state.bus.subscribe();
    app.as_role(Role::Owner)
        .post(&format!("/api/inbox/conversations/{ana}/reply"), json!({ "text": "secret words here" }))
        .await;
    let mut topics = Vec::new();
    while let Ok(ev) = rx.try_recv() {
        let s = serde_json::to_string(&ev.data).unwrap();
        assert!(!s.contains("secret words"), "no message text in events");
        topics.push(ev.topic.clone());
    }
    assert!(topics.iter().any(|t| t == "inbox.message.new"));
    assert!(topics.iter().any(|t| t == "inbox.conversation.changed"));
}

/// When nothing else answers, the inbox opens the conversation for the team but does not claim it was answered, so
/// the channel log and the phone simulator say "open for the team" instead of "an automation picked this up".
#[tokio::test]
async fn opening_for_the_team_is_not_an_answer() {
    use hq_core::messaging::{InboundEvent, InboundKind};
    let (app, _) = app_with_sender().await;
    let (ana, _, _) = seed(&app);
    app.conn().execute("UPDATE msg_contacts SET status = 'closed' WHERE id = ?1", [&ana]).unwrap();
    let ev = InboundEvent {
        channel_id: CH.into(),
        contact_id: ana.clone(),
        is_new_contact: false,
        kind: InboundKind::Message,
        text: Some("Is there a rally this weekend?".into()),
        payload: None,
        message_id: None,
        comment: None,
        referral: None,
        at: time::now(),
    };
    let handled = app.state.services.dispatch_inbound(&app.state, &ev).await;
    assert!(!handled, "opening a conversation is not an answer");
    let status: String = app.conn().query_row("SELECT status FROM msg_contacts WHERE id = ?1", [&ana], |r| r.get(0)).unwrap();
    assert_eq!(status, "open", "the conversation opened for the team");
}
