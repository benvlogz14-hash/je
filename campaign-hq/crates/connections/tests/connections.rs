//! The Connections hub: every registered connector comes back, keys never do, only owners and admins see or change
//! campaign keys, each key-only connector's Test against the stand-in (good key, bad key, no answer in time), Slack
//! posts only after a confirmation, and the daily check rings the bell and feeds the Home banner.

use hq_connections::{hub, keyed, standin};
use hq_core::prelude::*;
use hq_devkit::test::{app, TestApp};

fn modules() -> Vec<ModuleDef> {
    vec![
        hq_outreach::people_module(),
        hq_outreach::outreach_module(),
        hq_team::module(),
        hq_actblue::module(),
        hq_imports::module(),
        hq_channels::module(),
        hq_schedule::module(),
        hq_mail::module(),
        hq_ai::module(),
        hq_connections::module(),
    ]
}

async fn setup() -> TestApp {
    standin::start();
    keyed::set_timeout_ms(1500);
    app(modules()).await
}

/// A made-up Account SID, built at run time so it never looks like a real one in the source.
fn fake_sid() -> String {
    format!("AC{}", "5".repeat(32))
}

fn ids(v: &Value) -> Vec<String> {
    v["groups"]
        .as_array()
        .unwrap()
        .iter()
        .flat_map(|g| g["items"].as_array().unwrap().iter().chain(g["soon"].as_array().unwrap().iter()))
        .map(|c| c["id"].as_str().unwrap().to_string())
        .collect()
}

fn find<'a>(v: &'a Value, id: &str) -> &'a Value {
    v["groups"]
        .as_array()
        .unwrap()
        .iter()
        .flat_map(|g| g["items"].as_array().unwrap().iter())
        .find(|c| c["id"] == id)
        .unwrap_or_else(|| panic!("no card {id}"))
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_hub_lists_every_connector() {
    let t = setup().await;
    let (s, v) = t.as_role(Role::Owner).get("/api/connections").await;
    assert_eq!(s, 200, "{v}");
    let got = ids(&v);
    for want in [
        "actblue", "pingdex", "meta", "twilio", "switchboard", "scaletowin", "callhub", "google", "email", "zoom", "van",
        "voterfile", "mobilize", "actionnetwork", "imports", "folder", "signin", "daisychain", "ai", "slack", "openfec", "sendgrid",
    ] {
        assert!(got.iter().any(|g| g == want), "missing {want} in {got:?}");
    }
    assert_eq!(got.len(), 22, "{got:?}");
    // Every registered connector, in the groups the founders asked for.
    let groups: Vec<&str> = v["groups"].as_array().unwrap().iter().map(|g| g["id"].as_str().unwrap()).collect();
    assert_eq!(groups, ["money", "messaging", "calendar", "voters", "data", "ai", "team", "compliance"]);
    assert_eq!(find(&v, "openfec")["level"], "off");
    assert_eq!(find(&v, "openfec")["tested_with_real_account"], false);
    assert!(find(&v, "openfec")["steps"].as_array().unwrap().len() >= 3);
    assert_eq!(find(&v, "email")["per_person"], true);
    assert_eq!(t.state.services.connectors().len(), 16);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn keys_are_never_sent_back() {
    let t = setup().await;
    let owner = t.as_role(Role::Owner);
    let key = "goodkeyOPENFEC0123456789abcdefgh4f2a";
    let (s, v) = owner.put("/api/connections/openfec", json!({ "values": { "api_key": key } })).await;
    assert_eq!(s, 200, "{v}");
    assert!(v["message"].as_str().unwrap().contains("accepted"), "{v}");
    // Other modules' keys too.
    t.state.secrets.set("actblue.api_client_id", "sample-client-id-1234").await.unwrap();
    t.state.secrets.set("actblue.api_client_secret", "ACTBLUESECRETabcdefghij9z9z").await.unwrap();
    t.state.secrets.set("ai.anthropic_key", "sk-ant-SECRETSECRETSECRET77aa").await.unwrap();
    let twilio_token = "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6";
    let sid = fake_sid();
    let (s, v) = owner
        .put("/api/connections/twilio", json!({ "values": { "account_sid": sid.as_str(), "auth_token": twilio_token, "sender": "+13035550100" } }))
        .await;
    assert_eq!(s, 200, "{v}");
    for path in ["/api/connections", "/api/connections/openfec", "/api/connections/actblue", "/api/connections/ai", "/api/connections/twilio", "/api/connections/health"] {
        let r = owner.send(axum::http::Method::GET, path, None).await;
        let text = r.text();
        for secret in [key, "ACTBLUESECRETabcdefghij9z9z", "sk-ant-SECRETSECRETSECRET77aa", twilio_token, sid.as_str()] {
            assert!(!text.contains(secret), "{path} gave a key back");
        }
    }
    let (_, v) = owner.get("/api/connections").await;
    assert_eq!(find(&v, "openfec")["masks"][0]["mask"], "saved, ends in 4f2a");
    assert_eq!(find(&v, "openfec")["level"], "connected");
    assert_eq!(find(&v, "actblue")["masks"][0]["mask"], "saved, ends in 9z9z");
    assert_eq!(find(&v, "ai")["masks"][0]["mask"], "saved, ends in 77aa");
    // Stored encrypted, never in settings.
    let in_settings: i64 = t.conn().query_row("SELECT COUNT(*) FROM settings WHERE value LIKE '%4f2a%'", [], |r| r.get(0)).unwrap();
    assert_eq!(in_settings, 0);
    assert_eq!(t.state.secrets.get("connections.openfec.api_key").await.unwrap().as_deref(), Some(key));

    // Change keeps a key not typed again; Disconnect forgets it.
    let (s, _) = owner.put("/api/connections/openfec", json!({ "values": {} })).await;
    assert_eq!(s, 200);
    let (s, _) = owner.delete("/api/connections/openfec").await;
    assert_eq!(s, 200);
    assert!(t.state.secrets.get("connections.openfec.api_key").await.unwrap().is_none());
    let (_, v) = owner.get("/api/connections/openfec").await;
    assert_eq!(v["level"], "off");
    let acts: i64 = t.conn().query_row("SELECT COUNT(*) FROM activity WHERE kind LIKE 'connections.openfec.%'", [], |r| r.get(0)).unwrap();
    assert_eq!(acts, 3, "connected, changed, disconnected");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn only_owners_and_admins_see_or_change_campaign_keys() {
    let t = setup().await;
    t.as_role(Role::Owner).put("/api/connections/openfec", json!({ "values": { "api_key": "goodkeyROLES0123456789" } })).await;
    for role in [Role::Staff, Role::Candidate, Role::Viewer] {
        let c = t.as_role(role);
        let (s, _) = c.get("/api/connections").await;
        assert_eq!(s, 403, "{role:?}");
        let (s, _) = c.get("/api/connections/openfec").await;
        assert_eq!(s, 403);
        let (s, _) = c.put("/api/connections/openfec", json!({ "values": { "api_key": "goodkeyOTHER0123456789" } })).await;
        assert_eq!(s, 403);
        let (s, _) = c.delete("/api/connections/openfec").await;
        assert_eq!(s, 403);
        let (s, _) = c.post("/api/connections/openfec/test", json!({})).await;
        assert_eq!(s, 403);
        let (s, _) = c.put("/api/connections/slack/alerts", json!({ "problems": true })).await;
        assert_eq!(s, 403);
        // The Home banner may ask, and gets nothing.
        let (s, v) = c.get("/api/connections/health").await;
        assert_eq!(s, 200);
        assert_eq!(v["items"], json!([]));
    }
    assert!(t.state.secrets.get("connections.openfec.api_key").await.unwrap().is_some());
    let (s, _) = t.as_role(Role::Admin).get("/api/connections").await;
    assert_eq!(s, 200);
    let (s, _) = t.anonymous().get("/api/connections").await;
    assert_eq!(s, 401);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn each_new_connector_tests_against_the_stand_in() {
    let t = setup().await;
    let owner = t.as_role(Role::Owner);
    let sid = fake_sid();
    let cases: Vec<(&str, Value, Value, Value, &str)> = vec![
        ("openfec", json!({ "api_key": "goodkeyFEC0123456789" }), json!({ "api_key": "badkeyFEC0123456789" }), json!({ "api_key": "slowkeyFEC0123456789" }), "candidate search"),
        ("mobilize", json!({ "org_id": "1234", "api_key": "goodkeyMOB0123" }), json!({ "org_id": "1234", "api_key": "badkeyMOB0123" }), json!({ "org_id": "1234", "api_key": "slowkeyMOB0123" }), "2 upcoming events"),
        ("actionnetwork", json!({ "api_key": "goodkeyAN0123456789" }), json!({ "api_key": "badkeyAN0123456789" }), json!({ "api_key": "slowkeyAN0123456789" }), "accepted the key"),
        ("sendgrid", json!({ "api_key": "SG.goodkey0123456789012345", "from_email": "hi@campaign.example", "from_name": "Sam" }), json!({ "api_key": "SG.badkey0123456789012345", "from_email": "hi@campaign.example", "from_name": "Sam" }),
            json!({ "api_key": "SG.slowkey0123456789012345", "from_email": "hi@campaign.example", "from_name": "Sam" }), "accepted"),
        ("twilio", json!({ "account_sid": sid.as_str(), "auth_token": "goodtoken0123456789abcdef", "sender": "+13035550100" }),
            json!({ "account_sid": sid.as_str(), "auth_token": "badtoken0123456789abcdef", "sender": "+13035550100" }),
            json!({ "account_sid": sid.as_str(), "auth_token": "slowtoken0123456789abcdef", "sender": "+13035550100" }), "Nothing was sent"),
    ];
    for (id, good, bad, slow, said) in cases {
        let path = format!("/api/connections/{id}");
        let (s, v) = owner.put(&path, json!({ "values": bad })).await;
        assert_eq!(s, 422, "{id}: {v}");
        assert!(v["error"]["message"].as_str().unwrap().contains("did not accept"), "{id}: {v}");
        let (_, card) = owner.get(&path).await;
        assert_eq!(card["level"], "off", "{id}: a refused key is not saved");

        let started = std::time::Instant::now();
        let (s, v) = owner.put(&path, json!({ "values": slow })).await;
        assert_eq!(s, 422, "{id}: {v}");
        assert!(v["error"]["message"].as_str().unwrap().contains("took too long"), "{id}: {v}");
        assert!(started.elapsed() < std::time::Duration::from_secs(10));

        let (s, v) = owner.put(&path, json!({ "values": good })).await;
        assert_eq!(s, 200, "{id}: {v}");
        assert!(v["message"].as_str().unwrap().contains(said), "{id}: {v}");
        let (s, v) = owner.post(&format!("{path}/test"), json!({})).await;
        assert_eq!(s, 200, "{id}: {v}");
        assert_eq!(v["ok"], true, "{id}: {v}");
        let (_, card) = owner.get(&path).await;
        assert_eq!(card["level"], "connected", "{id}");
        assert!(card["last_checked_at"].is_string());
    }
    // Plain answers for things typed wrong, before anything is asked.
    let (s, v) = owner.put("/api/connections/twilio", json!({ "values": { "account_sid": "nope", "auth_token": "x", "sender": "+13035550100" } })).await;
    assert_eq!(s, 422);
    assert!(v["error"]["message"].as_str().unwrap().contains("starts with AC"), "{v}");
    let (s, v) = owner.put("/api/connections/mobilize", json!({ "values": { "org_id": "404", "api_key": "goodkeyMOB0123" } })).await;
    assert_eq!(s, 422);
    assert!(v["error"]["message"].as_str().unwrap().contains("organization ID"), "{v}");
    // Mobilize's upcoming events (read only).
    let (s, v) = owner.get("/api/connections/mobilize/events").await;
    assert_eq!(s, 200, "{v}");
    assert_eq!(v["items"][0]["title"], "Sample canvass kickoff");
    assert!(v["items"][0]["start_at"].is_string());
    // Existing screens are connected on their own pages.
    let (s, v) = owner.put("/api/connections/actblue", json!({ "values": {} })).await;
    assert_eq!(s, 422);
    assert!(v["error"]["message"].as_str().unwrap().contains("own page"), "{v}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn slack_posts_only_when_a_person_confirms() {
    let t = setup().await;
    let owner = t.as_role(Role::Owner);
    let before = standin::slack_sent().len();
    let (s, v) = owner.put("/api/connections/slack", json!({ "values": { "webhook_url": "http://127.0.0.1/services/x" } })).await;
    assert_eq!(s, 422, "only Slack's own addresses: {v}");
    let (s, v) = owner.put("/api/connections/slack", json!({ "values": { "webhook_url": "https://hooks.slack.com/services/T0SAMPLE/B0CONFIRM/abcdefghijkl" } })).await;
    assert_eq!(s, 200, "{v}");
    let (_, card) = owner.get("/api/connections/slack").await;
    assert_eq!(card["level"], "connected");
    assert_eq!(card["test_sends"], true);
    assert!(card["masks"][0]["mask"].as_str().unwrap().starts_with("saved"));
    assert!(!card.to_string().contains("B0CONFIRM"));
    // Connecting and the daily check post nothing.
    hub::daily_check(&t.state, true).await.unwrap();
    let (s, v) = owner.post("/api/connections/slack/test", json!({})).await;
    assert_eq!(s, 422, "{v}");
    assert!(v["error"]["message"].as_str().unwrap().contains("Confirm"));
    let mine = || standin::slack_sent().iter().skip(before).filter(|m| m.contains("Campaign HQ is connected")).count();
    assert_eq!(mine(), 0);
    let (s, v) = owner.post("/api/connections/slack/test", json!({ "confirm": true })).await;
    assert_eq!(s, 200, "{v}");
    assert_eq!(v["ok"], true);
    assert!(mine() >= 1);

    // Alerts: only the kinds switched on, and never names.
    let (s, _) = owner.put("/api/connections/slack/alerts", json!({ "approvals": true })).await;
    assert_eq!(s, 200);
    let staff = t.user(Role::Staff).clone();
    hq_core::approvals::request(
        &t.state,
        hq_core::approvals::NewApproval {
            kind: "broadcast".into(),
            title: "Send the volunteer broadcast to Avery Sample".into(),
            summary: Some("Sample".into()),
            requested_by: Some(staff.id.clone()),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    t.run_jobs().await;
    let posted: Vec<String> = standin::slack_sent().into_iter().skip(before).filter(|m| m.contains("waiting for a decision")).collect();
    assert!(!posted.is_empty(), "the approvals alert was posted");
    assert!(posted.iter().all(|m| !m.contains("Avery")), "no names in Slack");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_daily_check_rings_the_bell_and_feeds_the_banner() {
    let t = setup().await;
    let owner = t.as_role(Role::Owner);
    // Works once (Connect), refused afterwards (the daily check).
    let (s, v) = owner.put("/api/connections/actionnetwork", json!({ "values": { "api_key": "flakykeyDAILY0123456789" } })).await;
    assert_eq!(s, 200, "{v}");
    let (_, h) = owner.get("/api/connections/health").await;
    assert_eq!(h["items"], json!([]));
    let n = hub::daily_check(&t.state, false).await.unwrap();
    assert_eq!(n, 0, "checked at Connect, so not again within a day");
    let n = hub::daily_check(&t.state, true).await.unwrap();
    assert!(n >= 1);
    let (_, h) = owner.get("/api/connections/health").await;
    assert_eq!(h["items"][0]["id"], "actionnetwork", "{h}");
    let (_, card) = owner.get("/api/connections/actionnetwork").await;
    assert_eq!(card["level"], "attention");
    assert!(card["last_error"].as_str().unwrap().contains("did not accept"));
    let bell: i64 = t.conn().query_row("SELECT COUNT(*) FROM notifications WHERE title = 'Action Network needs attention'", [], |r| r.get(0)).unwrap();
    assert!(bell >= 1);
    // Once, not every day.
    hub::daily_check(&t.state, true).await.unwrap();
    let again: i64 = t.conn().query_row("SELECT COUNT(*) FROM notifications WHERE title = 'Action Network needs attention'", [], |r| r.get(0)).unwrap();
    assert_eq!(again, bell);
    // A working key clears it.
    let (s, _) = owner.put("/api/connections/actionnetwork", json!({ "values": { "api_key": "goodkeyDAILY0123456789" } })).await;
    assert_eq!(s, 200);
    let (_, h) = owner.get("/api/connections/health").await;
    assert_eq!(h["items"], json!([]));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn sample_statuses_are_labelled_and_lose_to_real_ones() {
    let t = setup().await;
    hq_connections::sample::seed(&t.state).await.unwrap();
    let owner = t.as_role(Role::Owner);
    let (_, v) = owner.get("/api/connections").await;
    assert_eq!(find(&v, "actblue")["level"], "connected");
    assert_eq!(find(&v, "actblue")["sample"], true);
    assert_eq!(find(&v, "google")["level"], "attention");
    assert_eq!(find(&v, "meta")["level"], "off");
    let (_, h) = owner.get("/api/connections/health").await;
    assert_eq!(h["items"][0]["id"], "google");
    assert_eq!(h["items"][0]["sample"], true);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn fec_lookup_and_mobilize_times() {
    let t = setup().await;
    let o = t.as_role(Role::Owner);
    let (s, v) = o.get("/api/connections/openfec/lookup?q=smith").await;
    assert_eq!(s, 422, "not connected yet: {v}");
    assert_eq!(o.put("/api/connections/openfec", json!({ "values": { "api_key": "goodkey1234567" } })).await.0, 200);
    let (s, v) = o.get("/api/connections/openfec/lookup?q=smith").await;
    assert_eq!(s, 200, "{v}");
    assert_eq!(v["items"][0]["raised_cents"], 12_500_050);
    assert_eq!(v["items"][0]["cash_cents"], 3_500_050);
    assert_eq!(o.get("/api/connections/openfec/lookup?q=ab").await.0, 422);
    assert_eq!(o.get("/api/connections/openfec/lookup?q=nobody").await.1["items"], json!([]));
    assert_eq!(t.as_role(Role::Viewer).get("/api/connections/openfec/lookup?q=smith").await.0, 403);
    assert_eq!(o.put("/api/connections/mobilize", json!({ "values": { "org_id": "12", "api_key": "goodkey1234567" } })).await.0, 200);
    let (_, v) = o.get("/api/connections/mobilize/events").await;
    assert!(v["items"][0]["end_at"].as_str() > v["items"][0]["start_at"].as_str(), "{v}");
}

// ------------------------------------------------------------------------------------- bringing people in

async fn count(t: &TestApp, sql: &'static str) -> i64 {
    t.state.db.call(move |c| Ok(c.query_row(sql, [], |r| r.get::<_, i64>(0))?)).await.unwrap()
}

async fn connect(t: &TestApp, id: &str, values: Value) {
    let (s, v) = t.as_role(Role::Owner).put(&format!("/api/connections/{id}"), json!({ "values": values })).await;
    assert_eq!(s, 200, "{v}");
}

async fn pull(t: &TestApp, id: &str) -> Value {
    let (s, v) = t.as_role(Role::Owner).post(&format!("/api/connections/{id}/pull"), json!({})).await;
    assert_eq!(s, 200, "{v}");
    v
}

/// The minute copy into People, which runs by itself.
async fn add_to_people(t: &TestApp) {
    hq_outreach::sync::run(&t.state).await.unwrap();
}

fn an(n: u32, email: &str, status: &str) -> Value {
    json!({ "identifiers": [format!("action_network:{n}")], "given_name": format!("Pat{n}"), "family_name": "Example",
        "email_addresses": [{ "primary": true, "address": email, "status": status }], "phone_numbers": [{ "number": format!("303555020{n}"), "status": "subscribed" }] })
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn action_network_people_come_in_once_and_unsubscribes_count() {
    let t = setup().await;
    let key = "an-pull-key-1234";
    for i in 1..=4 {
        standin::holds(key, an(i, &format!("pat{i}@example.org"), "subscribed"));
    }
    standin::holds(key, an(5, "gone@example.org", "unsubscribed"));
    let (s, v) = t.as_role(Role::Owner).post("/api/people", json!({ "name": "Already Here", "email": "gone@example.org" })).await;
    assert_eq!(s, 200, "{v}");
    connect(&t, "actionnetwork", json!({ "api_key": key })).await;
    let r = pull(&t, "actionnetwork").await;
    assert_eq!((r["ok"].as_bool(), r["waiting"].as_i64()), (Some(true), Some(5)), "all three pages: {r}");
    assert_eq!(count(&t, "SELECT COUNT(*) FROM ppl_people WHERE email = 'gone@example.org' AND no_email_at IS NOT NULL").await, 1);
    assert_eq!(pull(&t, "actionnetwork").await["waiting"], 5, "no doubles");
    add_to_people(&t).await;
    assert_eq!(count(&t, "SELECT COUNT(*) FROM ppl_people").await, 5, "the one already here is not added twice");
    assert_eq!(count(&t, "SELECT COUNT(*) FROM ppl_people WHERE sms_ok = 1").await, 0, "a number alone is never a yes to texts");
    assert_eq!(pull(&t, "actionnetwork").await["waiting"], 0);
    let (_, v) = t.as_role(Role::Owner).get("/api/connections/actionnetwork").await;
    assert!(v["last_sync_at"].is_string() && v["level"] == "connected", "{v}");
    // A brand-new contact who unsubscribed there is never emailed here.
    let key = "an-pull-key-5678";
    standin::holds(key, an(6, "new-gone@example.org", "unsubscribed"));
    connect(&t, "actionnetwork", json!({ "api_key": key })).await;
    pull(&t, "actionnetwork").await;
    add_to_people(&t).await;
    assert_eq!(count(&t, "SELECT COUNT(*) FROM ppl_people WHERE email = 'new-gone@example.org' AND no_email_at IS NOT NULL").await, 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn mobilize_signups_keep_what_they_agreed_to() {
    let t = setup().await;
    connect(&t, "mobilize", json!({ "org_id": "12", "api_key": "mob-pull-key-1234" })).await;
    let r = pull(&t, "mobilize").await;
    assert_eq!(r["waiting"], 2, "{r}");
    add_to_people(&t).await;
    assert_eq!(count(&t, "SELECT COUNT(*) FROM ppl_people WHERE sms_ok = 1 AND email = 'sam@example.org' AND sms_ok_how = 'Agreed to texts on Mobilize'").await, 1);
    assert_eq!(count(&t, "SELECT COUNT(*) FROM ppl_people WHERE sms_ok = 1").await, 1);
    assert_eq!(count(&t, "SELECT COUNT(*) FROM ppl_notes WHERE body = 'Signed up on Mobilize: Sample phone bank'").await, 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_busy_service_carries_on_and_a_dead_key_says_so() {
    let t = setup().await;
    let key = "busy-an-key-1";
    for i in 1..=3 {
        standin::holds(key, an(i, &format!("busy{i}@example.org"), "subscribed"));
    }
    connect(&t, "actionnetwork", json!({ "api_key": key })).await;
    let r = pull(&t, "actionnetwork").await;
    assert!(r["error"].as_str().unwrap().contains("slow down"), "{r}");
    assert_eq!(r["waiting"], 2, "the first page is kept");
    let (_, v) = t.as_role(Role::Owner).get("/api/connections/actionnetwork").await;
    assert_eq!(v["level"], "connected", "busy is not broken: {v}");

    // A key that stops working after connecting.
    connect(&t, "actionnetwork", json!({ "api_key": "flaky-an-key-99" })).await;
    let r = pull(&t, "actionnetwork").await;
    assert_eq!(r["ok"], false);
    let (_, v) = t.as_role(Role::Owner).get("/api/connections/actionnetwork").await;
    assert_eq!(v["level"], "attention", "{v}");
    assert!(v["last_error"].as_str().unwrap().contains("did not accept"), "{v}");
    let (s, _) = t.as_role(Role::Owner).delete("/api/connections/actionnetwork").await;
    assert_eq!(s, 200);
    assert_eq!(count(&t, "SELECT COUNT(*) FROM con_pulled WHERE source = 'actionnetwork'").await, 0);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_twilio_number_typed_the_usual_way_is_kept_twilios_way() {
    let t = setup().await;
    let sid = format!("AC{}", "a".repeat(32));
    connect(&t, "twilio", json!({ "account_sid": sid, "auth_token": "goodtoken0123456789abcdef", "sender": "(303) 555-0100" })).await;
    assert_eq!(count(&t, "SELECT COUNT(*) FROM settings WHERE value LIKE '%\"+13035550100\"%'").await, 1);
}
