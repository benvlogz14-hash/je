use hq_core::prelude::*;
use hq_devkit::test::{app_with, TestApp};
use hq_outreach::provider::twilio_sign;

const TOKEN: &str = "goodtoken0123456789abcdef";

async fn setup() -> TestApp {
    hq_connections::standin::start();
    let t = app_with(hq_outreach::modules(), |c| c.public_url = Some("https://hq.example".into())).await;
    let s = &t.state;
    s.settings.set("campaign.sample_data", &false, None).await.unwrap();
    s.settings.set("campaign.paid_for_by", &"Friends of Sam Example", None).await.unwrap();
    s.settings.set("channels.legal.mailing_address", &"PO Box 1, Denver, CO 80201", None).await.unwrap();
    s.settings.set("outreach.pause_ms", &0i64, None).await.unwrap();
    s.secrets.set("connections.twilio.account_sid", &format!("AC{}", "1".repeat(32))).await.unwrap();
    s.secrets.set("connections.twilio.auth_token", TOKEN).await.unwrap();
    s.settings.set("connections.twilio", &json!({ "plain": { "sender": "+13035550100" } }), None).await.unwrap();
    s.secrets.set("connections.sendgrid.api_key", "SG.goodkey0123456789012345").await.unwrap();
    s.settings.set("connections.sendgrid", &json!({ "plain": { "from_email": "hi@campaign.example", "from_name": "Sam" } }), None).await.unwrap();
    // Always inside texting hours, whatever time the test runs.
    let h = time::now_utc().format("%H").to_string().parse::<i32>().unwrap();
    let off = 12 - h; // hours to add so it is noon there
    s.settings.set("campaign.timezone", &format!("Etc/GMT{}{}", if off > 0 { "-" } else { "+" }, off.abs()), None).await.unwrap();
    t
}

fn sent(to: &str) -> Vec<Value> {
    hq_connections::standin::messages_sent().into_iter().filter(|m| m["form"]["To"] == to || m["mail"]["personalizations"][0]["to"][0]["email"] == to).collect()
}

async fn add(t: &TestApp, v: Value) -> String {
    let (s, r) = t.as_role(Role::Staff).post("/api/people", v).await;
    assert_eq!(s, 200, "{r}");
    r["id"].as_str().unwrap().to_string()
}

async fn drain(t: &TestApp) {
    for _ in 0..12 {
        t.run_jobs().await;
    }
}

#[tokio::test]
async fn people_notes_lists_and_sorting() {
    let t = setup().await;
    t.conn()
        .execute_batch(
            "INSERT INTO ab_donors (id, match_key, email, first_name, last_name, phone, city, state, gift_count, total_cents, last_gift_at, first_gift_at, created_at, updated_at)
             VALUES ('don_1', 'ana@example.com', 'ana@example.com', 'Ana', 'Ruiz', '(303) 555-0101', 'Denver', 'CO', 2, 7500, '2026-11-01T00:00:00Z', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z', '2026-11-01T00:00:00Z');
             INSERT INTO msg_channels (id, kind, name, status, config_json, created_at) VALUES ('chn_1', 'instagram', '@x', 'connected', '{}', '2026-01-01T00:00:00Z');
             INSERT INTO msg_contacts (id, channel_id, external_id, name, username, email, first_seen_at, created_at, updated_at) VALUES ('con_1', 'chn_1', 'e1', 'Ana R', 'anar', 'ana@example.com', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z'),
               ('con_2', 'chn_1', 'e2', 'Bo Lane', 'bolane', NULL, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');",
        )
        .unwrap();
    hq_outreach::sync::run(&t.state).await.unwrap();
    assert_eq!(hq_outreach::sync::run(&t.state).await.unwrap(), 0, "a second look changes nothing");
    let staff = t.as_role(Role::Staff);
    let (_, v) = staff.get("/api/people").await;
    assert_eq!(v["total"], 2, "the donor and their DMs are one contact: {v}");
    let ana = v["items"].as_array().unwrap().iter().find(|p| p["name"] == "Ana Ruiz").unwrap().clone();
    assert_eq!(ana["contact_id"], "con_1");
    assert_eq!(ana["phone"], "+13035550101");
    assert_eq!(ana["can_text"], false, "nobody agreed to texts yet");
    let id = ana["id"].as_str().unwrap();

    let (s, n) = staff.post(&format!("/api/people/{id}/notes"), json!({ "body": "Loves rail trails" })).await;
    assert_eq!(s, 200);
    let (_, v) = staff.get("/api/people?q=rail%20tra").await;
    assert_eq!(v["total"], 1, "notes are searched");
    let (_, v) = staff.get("/api/people?noted=no").await;
    assert_eq!(v["total"], 1);
    let (_, v) = staff.get("/api/people?sort=noted").await;
    assert_eq!(v["items"][0]["last_note"], "Loves rail trails");
    let (_, v) = staff.get("/api/people?sort=gave&min_cents=5000").await;
    assert_eq!(v["total"], 1);
    let nid = n["id"].as_str().unwrap();
    assert_eq!(t.as_role(Role::Candidate).patch(&format!("/api/people/notes/{nid}"), json!({ "body": "x" })).await.0, 403, "someone else's note");

    // What a person typed stays when ActBlue sends the donor again.
    staff.patch(&format!("/api/people/{id}"), json!({ "city": "Aurora", "tags": ["Volunteer", "volunteer"] })).await;
    t.conn().execute("UPDATE ab_donors SET city = 'Boulder', updated_at = '2099-01-01T00:00:00Z'", []).unwrap();
    hq_outreach::sync::run(&t.state).await.unwrap();
    let (_, v) = staff.get(&format!("/api/people/{id}")).await;
    assert_eq!(v["city"], "Aurora");
    assert_eq!(v["tags"], json!(["Volunteer"]));

    let (s, _) = staff.post("/api/people/lists", json!({ "name": "All", "kind": "smart", "filter": {} })).await;
    assert_eq!(s, 422);
    let (_, l) = staff.post("/api/people/lists", json!({ "name": "Volunteers", "kind": "smart", "filter": { "tag": "Volunteer" } })).await;
    let lid = l["id"].as_str().unwrap();
    assert_eq!(staff.get(&format!("/api/people/lists/{lid}")).await.1["filter"]["tag"], "Volunteer");
    let (_, v) = staff.get(&format!("/api/people?list={lid}")).await;
    assert_eq!(v["total"], 1);
    let bo = add(&t, json!({ "name": "Cy Poe", "tags": ["Volunteer"] })).await;
    assert_eq!(staff.get(&format!("/api/people/lists/{lid}")).await.1["count"], 2, "a smart list keeps itself up to date");
    assert_eq!(staff.post(&format!("/api/people/lists/{lid}/people"), json!({ "add": [bo] })).await.0, 422);
    staff.delete(&format!("/api/people/lists/{lid}")).await;
    assert_eq!(staff.get(&format!("/api/people?list={lid}")).await.1["total"], 0, "a deleted list never means everyone");

    let viewer = t.as_role(Role::Viewer);
    for p in ["/api/people", "/api/people/facets", "/api/people/lists", "/api/people/paths", &format!("/api/people/{id}")] {
        assert_eq!(viewer.get(p).await.0, 403, "{p}");
    }
    assert_eq!(t.anonymous().get("/api/people").await.0, 401);
}

#[tokio::test]
async fn pathways_move_people_and_organizations() {
    let t = setup().await;
    let staff = t.as_role(Role::Staff);
    let (_, p) = staff.post("/api/people/paths", json!({ "template": "volunteers" })).await;
    let pid = p["id"].as_str().unwrap();
    let org = add(&t, json!({ "name": "Print Shop", "kind": "org" })).await;
    let pat = add(&t, json!({ "name": "Pat Doe", "phone": "303-555-0120" })).await;
    assert_eq!(staff.post(&format!("/api/people/{org}/people"), json!({ "add": [pat] })).await.0, 200);
    let (_, b) = staff.get(&format!("/api/people/paths/{pid}")).await;
    let st: Vec<String> = b["stages"].as_array().unwrap().iter().map(|s| s["id"].as_str().unwrap().to_string()).collect();
    assert_eq!(st.len(), 5);
    let (_, k) = staff.post("/api/people/cards", json!({ "stage_id": st[0], "person_id": org })).await;
    let (_, k2) = staff.post("/api/people/cards", json!({ "stage_id": st[1], "person_id": org })).await;
    assert_ne!(k["id"], k2["id"], "the same organization can sit in two stages");
    let card = k["id"].as_str().unwrap();
    assert_eq!(staff.patch(&format!("/api/people/cards/{card}"), json!({ "stage_id": st[1] })).await.0, 409);
    let r = staff.patch(&format!("/api/people/stages/{}", st[3]), json!({ "add_tag": "Showed up" })).await;
    assert_eq!(r.0, 200, "{}", r.1);
    let me = t.user(Role::Staff).id.clone();
    assert_eq!(staff.patch(&format!("/api/people/cards/{card}"), json!({ "stage_id": st[3], "assigned_to": me })).await.0, 200);
    let (_, d) = staff.get(&format!("/api/people/{org}")).await;
    assert_eq!(d["tags"], json!(["Showed up"]), "arriving in a stage adds its tag");
    assert_eq!(d["people"][0]["name"], "Pat Doe");
    assert_eq!(d["cards"].as_array().unwrap().len(), 2);
    assert!(d["timeline"].to_string().contains("Volunteers: Showed up"));

    // A list can feed the first stage; a card someone removed stays away.
    let (_, l) = staff.post("/api/people/lists", json!({ "name": "Has phone", "kind": "smart", "filter": { "q": "Pat" } })).await;
    staff.patch(&format!("/api/people/paths/{pid}"), json!({ "feed_list_id": l["id"] })).await;
    let (_, b) = staff.get(&format!("/api/people/paths/{pid}")).await;
    let fed = b["cards"].as_array().unwrap().iter().find(|c| c["person_id"] == pat.as_str()).unwrap().clone();
    assert_eq!(fed["stage_id"], st[0].as_str());
    staff.delete(&format!("/api/people/cards/{}", fed["id"].as_str().unwrap())).await;
    hq_outreach::sync::run(&t.state).await.unwrap();
    let (_, b) = staff.get(&format!("/api/people/paths/{pid}")).await;
    assert!(!b["cards"].as_array().unwrap().iter().any(|c| c["person_id"] == pat.as_str()));
    assert_eq!(staff.delete(&format!("/api/people/stages/{}", st[1])).await.0, 422, "a stage with cards stays");
}

#[tokio::test]
async fn import_matches_and_records_agreement() {
    let t = setup().await;
    let staff = t.as_role(Role::Staff);
    add(&t, json!({ "name": "Lee Park", "email": "lee@example.com" })).await;
    let text = "First Name,Last Name,Email Address,Cell Phone,Organization,Notes\nLee,Park,LEE@example.com,303 555 0130,,Friend of Ana\nMo,Diaz,,303-555-0131,Acme Signs,\n,,,,,\n";
    let (_, p) = staff.post("/api/people/import", json!({ "text": text, "preview": true })).await;
    assert_eq!((p["new"].as_i64(), p["updated"].as_i64(), p["skipped"].as_i64()), (Some(1), Some(1), Some(0)), "a blank row is not a skipped person: {p}");
    assert_eq!(staff.get("/api/people").await.1["total"], 1, "a preview changes nothing");
    let twice = json!({ "text": "Name,Email\nBo Ray,bo@example.com\nBo Ray,bo@example.com\n", "preview": true });
    let (_, p) = staff.post("/api/people/import", twice).await;
    assert_eq!((p["new"].as_i64(), p["updated"].as_i64()), (Some(1), Some(1)), "a repeat in the file is one new person: {p}");
    let (_, r) = staff.post("/api/people/import", json!({ "text": text, "agreed": true, "tag": "Fair", "list_name": "Fair signups" })).await;
    let (_, v) = staff.get(&format!("/api/people?list={}", r["list_id"].as_str().unwrap())).await;
    assert_eq!(v["total"], 2);
    assert!(v["items"].as_array().unwrap().iter().all(|p| p["can_text"] == true));
    assert_eq!(staff.get("/api/people?kind=org").await.1["total"], 1);
    assert_eq!(staff.post("/api/people/import", json!({ "text": "a,b\n1,2" })).await.0, 422);
}

async fn make(t: &TestApp, v: Value) -> String {
    let (s, r) = t.as_role(Role::Owner).post("/api/outreach/blasts", v).await;
    assert_eq!(s, 200, "{r}");
    r["id"].as_str().unwrap().to_string()
}

#[tokio::test]
async fn mass_text_needs_a_yes_and_skips_who_did_not_agree() {
    let t = setup().await;
    let owner = t.as_role(Role::Owner);
    let ok = add(&t, json!({ "name": "Ann Ok", "phone": "303-555-0140", "sms_ok": true, "tags": ["A"] })).await;
    add(&t, json!({ "name": "Twin Ok", "phone": "303-555-0140", "sms_ok": true, "tags": ["A"] })).await;
    add(&t, json!({ "name": "Never Agreed", "phone": "303-555-0141", "tags": ["A"] })).await;
    add(&t, json!({ "name": "Land Line", "phone": "303-555-0198", "sms_ok": true, "tags": ["A"] })).await;
    let quit = add(&t, json!({ "name": "At Twilio Quit", "phone": "720-555-0199", "sms_ok": true, "tags": ["A"] })).await;
    let off = add(&t, json!({ "name": "Off", "phone": "303-555-0143", "sms_ok": true, "tags": ["A"] })).await;
    owner.patch(&format!("/api/people/{off}"), json!({ "no_sms": true })).await;
    let (_, a) = owner.post("/api/outreach/audience", json!({ "channel": "sms", "filter": { "tag": "A" } })).await;
    assert_eq!((a["matched"].as_i64(), a["reach"].as_i64(), a["not_agreed"].as_i64(), a["stopped"].as_i64()), (Some(6), Some(3), Some(1), Some(1)), "{a}");

    let id = make(&t, json!({ "channel": "sms", "name": "Hello", "body": "Hi {first_name}!", "filter": { "tag": "A" } })).await;
    let (_, p) = owner.get(&format!("/api/outreach/blasts/{id}/preview")).await;
    assert_eq!(p["text"], "Hi Alex!\nPaid for by Friends of Sam Example. Reply STOP to opt out.");
    assert_eq!(owner.post(&format!("/api/outreach/blasts/{id}/send"), json!({})).await.1["status"], "waiting");
    drain(&t).await;
    assert!(sent("+13035550140").is_empty(), "nothing goes before the yes");
    assert_eq!(owner.post(&format!("/api/outreach/blasts/{id}/send"), json!({})).await.0, 409);
    let ap: String = t.conn().query_row("SELECT approval_id FROM out_blasts WHERE id = ?1", [&id], |r| r.get(0)).unwrap();
    approvals::decide(&t.state, &ap, t.user(Role::Candidate), "approve", None).await.unwrap();
    drain(&t).await;
    let got = sent("+13035550140");
    assert_eq!(got.len(), 1, "two people on one number get one text");
    assert_eq!(got[0]["form"]["From"], "+13035550100");
    assert_eq!(got[0]["form"]["StatusCallback"], "https://hq.example/hooks/twilio/status");
    assert!(sent("+13035550141").is_empty() && sent("+13035550143").is_empty());
    let (_, b) = owner.get(&format!("/api/outreach/blasts/{id}")).await;
    assert_eq!(b["status"], "sent", "{b}");
    assert_eq!((b["stats"]["sent"].as_i64(), b["stats"]["failed"].as_i64(), b["stats"]["blocked"].as_i64()), (Some(1), Some(1), Some(1)));
    assert_eq!(owner.get(&format!("/api/people/{quit}")).await.1["can_text"], false, "Twilio's own opt-out is remembered here");

    // A delivery report, then a reply, then STOP.
    let mid: String = t.conn().query_row("SELECT provider_id FROM out_messages WHERE blast_id = ?1 AND status = 'sent'", [&id], |r| r.get(0)).unwrap();
    assert_eq!(hook(&t, "/hooks/twilio/status", &[("MessageSid", &mid), ("MessageStatus", "delivered")], TOKEN).await, 204);
    assert_eq!(hook(&t, "/hooks/twilio/status", &[("MessageSid", &mid), ("MessageStatus", "sent")], TOKEN).await, 204);
    assert_eq!(owner.get(&format!("/api/outreach/blasts/{id}")).await.1["stats"]["delivered"], 1, "a late 'sent' never undoes 'delivered'");
    let msg = [("From", "+13035550140"), ("MessageSid", "SMin1"), ("Body", "Count me in <b>")];
    assert_eq!(hook(&t, "/hooks/twilio/inbound", &msg, "wrong").await, 403);
    assert_eq!(hook(&t, "/hooks/twilio/inbound", &msg, TOKEN).await, 200);
    assert_eq!(hook(&t, "/hooks/twilio/inbound", &msg, TOKEN).await, 200);
    let (_, th) = owner.get("/api/outreach/threads").await;
    assert_eq!((th["items"].as_array().unwrap().len(), th["unread"].as_i64()), (1, Some(1)), "{th}");
    assert_eq!(th["items"][0]["id"], ok.as_str());
    let (_, d) = owner.get(&format!("/api/outreach/threads/{ok}")).await;
    assert_eq!(d["messages"].as_array().unwrap().len(), 2, "delivered twice, kept once");
    assert_eq!(owner.post(&format!("/api/outreach/threads/{ok}"), json!({ "body": "Great" })).await.0, 200);
    assert_eq!(sent("+13035550140").len(), 2);
    hook(&t, "/hooks/twilio/inbound", &[("From", "+13035550140"), ("MessageSid", "SMin2"), ("Body", "Stop texting me")], TOKEN).await;
    assert_eq!(owner.post(&format!("/api/outreach/threads/{ok}"), json!({ "body": "Sorry" })).await.0, 422);
    assert_eq!(owner.patch(&format!("/api/people/{ok}"), json!({ "no_sms": false })).await.0, 422, "only they can undo their own STOP");
    hook(&t, "/hooks/twilio/inbound", &[("From", "+13035550140"), ("MessageSid", "SMin3"), ("Body", "START")], TOKEN).await;
    assert_eq!(owner.get(&format!("/api/people/{ok}")).await.1["can_text"], true);
    assert_eq!(t.as_role(Role::Viewer).get("/api/outreach/threads").await.0, 403);
}

async fn hook(t: &TestApp, path: &str, f: &[(&str, &str)], token: &str) -> u16 {
    let form: Vec<(String, String)> = f.iter().map(|(a, b)| (a.to_string(), b.to_string())).collect();
    let sig = twilio_sign(token, &format!("https://hq.example{path}"), &form);
    let body = url::form_urlencoded::Serializer::new(String::new()).extend_pairs(&form).finish();
    let req = hq_core::axum::http::Request::post(path).header("content-type", "application/x-www-form-urlencoded").header("x-twilio-signature", sig).body(hq_core::axum::body::Body::from(body)).unwrap();
    t.anonymous().raw(req).await.status.as_u16()
}

#[tokio::test]
async fn outside_texting_hours_it_waits_and_says_why() {
    let t = setup().await;
    // Make it 11 at night where the campaign is.
    let h = time::now_utc().format("%H").to_string().parse::<i32>().unwrap();
    let off = (23 - h + 12).rem_euclid(24) - 12;
    let zone = format!("Etc/GMT{}{}", if off > 0 { "-" } else { "+" }, off.abs());
    t.state.settings.set("campaign.timezone", &zone, None).await.unwrap();
    t.state.settings.set("automations.broadcast_approval", &false, None).await.unwrap();
    add(&t, json!({ "name": "Night Owl", "phone": "303-555-0166", "sms_ok": true, "tags": ["N"] })).await;
    let id = make(&t, json!({ "channel": "sms", "name": "Late", "body": "Hi!", "filter": { "tag": "N" } })).await;
    let owner = t.as_role(Role::Owner);
    assert_eq!(owner.post(&format!("/api/outreach/blasts/{id}/send"), json!({})).await.0, 200);
    drain(&t).await;
    assert!(sent("+13035550166").is_empty(), "nothing goes at night");
    let (_, b) = owner.get(&format!("/api/outreach/blasts/{id}")).await;
    assert_eq!(b["status"], "sending");
    assert!(b["note"].as_str().unwrap_or("").contains("9 AM"), "{b}");
}

#[tokio::test]
async fn mass_email_unsubscribes_and_practice_sends_nothing() {
    let t = setup().await;
    let owner = t.as_role(Role::Owner);
    t.state.settings.set("automations.broadcast_approval", &false, None).await.unwrap();
    let id1 = add(&t, json!({ "name": "Em Ail", "email": "em@example.com", "tags": ["E"] })).await;
    let id = make(&t, json!({ "channel": "email", "name": "News", "subject": "Hi {first_name}", "body": "One <b>\n\nTwo", "link_url": "campaign.example/join", "link_label": "Join", "filter": { "tag": "E" } })).await;
    let (s, r) = owner.post(&format!("/api/outreach/blasts/{id}/send"), json!({})).await;
    assert_eq!((s.as_u16(), r["status"].as_str()), (200, Some("scheduled")), "{r}");
    drain(&t).await;
    let m = sent("em@example.com");
    assert_eq!(m.len(), 1);
    let m = &m[0]["mail"];
    assert_eq!(m["subject"], "Hi Em");
    let h = m["content"][1]["value"].as_str().unwrap();
    assert!(h.contains("One &lt;b&gt;") && h.contains("PO Box 1") && h.contains("Paid for by Friends of Sam Example"));
    let unsub = m["headers"]["List-Unsubscribe"].as_str().unwrap().trim_matches(|c| c == '<' || c == '>').replace("https://hq.example", "");
    let any = t.anonymous();
    any.raw(hq_core::axum::http::Request::get(&unsub).body(hq_core::axum::body::Body::empty()).unwrap()).await;
    assert_eq!(owner.get(&format!("/api/people/{id1}")).await.1["can_email"], true, "opening the page changes nothing");
    let r = any.raw(hq_core::axum::http::Request::post(&unsub).body(hq_core::axum::body::Body::empty()).unwrap()).await;
    assert_eq!(r.status, 200);
    assert_eq!(owner.get(&format!("/api/people/{id1}")).await.1["can_email"], false);
    let r = any.raw(hq_core::axum::http::Request::post("/hooks/sendgrid/nope").body(hq_core::axum::body::Body::from("[]")).unwrap()).await;
    assert_eq!(r.status, 404);

    // Sample data on: looks sent, goes nowhere.
    t.state.settings.set("campaign.sample_data", &true, None).await.unwrap();
    add(&t, json!({ "name": "Pra Ctice", "phone": "303-555-0150", "sms_ok": true, "tags": ["P"] })).await;
    let id = make(&t, json!({ "channel": "sms", "name": "Try", "body": "Hey", "filter": { "tag": "P" } })).await;
    assert_eq!(owner.post(&format!("/api/outreach/blasts/{id}/send"), json!({})).await.1["practice"], true);
    drain(&t).await;
    assert_eq!(owner.get(&format!("/api/outreach/blasts/{id}")).await.1["stats"]["delivered"], 1);
    assert!(sent("+13035550150").is_empty());
}

#[tokio::test]
async fn bad_keys_pause_it_and_person_to_person_waits_for_a_press() {
    let t = setup().await;
    let owner = t.as_role(Role::Owner);
    t.state.settings.set("automations.broadcast_approval", &false, None).await.unwrap();
    for i in 0..3 {
        add(&t, json!({ "name": format!("Peer {i}"), "phone": format!("303-555-016{i}"), "sms_ok": true, "tags": ["Q"] })).await;
    }
    t.state.secrets.set("connections.twilio.auth_token", "badtoken").await.unwrap();
    let id = make(&t, json!({ "channel": "sms", "name": "Bad", "body": "Hey", "filter": { "tag": "Q" } })).await;
    owner.post(&format!("/api/outreach/blasts/{id}/send"), json!({})).await;
    drain(&t).await;
    let (_, b) = owner.get(&format!("/api/outreach/blasts/{id}")).await;
    assert_eq!((b["status"].as_str(), b["stats"]["waiting"].as_i64()), (Some("paused"), Some(3)), "{b}");
    t.state.secrets.set("connections.twilio.auth_token", TOKEN).await.unwrap();
    owner.post(&format!("/api/outreach/blasts/{id}/resume"), json!({})).await;
    drain(&t).await;
    assert_eq!(owner.get(&format!("/api/outreach/blasts/{id}")).await.1["stats"]["sent"], 3);

    let id = make(&t, json!({ "channel": "sms", "mode": "one", "name": "P2P", "body": "Hi {first_name}", "filter": { "tag": "Q" } })).await;
    owner.post(&format!("/api/outreach/blasts/{id}/send"), json!({})).await;
    drain(&t).await;
    let (_, n) = owner.get(&format!("/api/outreach/blasts/{id}/next")).await;
    assert_eq!(n["left"], 3, "nothing goes by itself");
    let body = json!({ "message_id": n["next"]["message_id"] });
    assert_eq!(owner.post(&format!("/api/outreach/blasts/{id}/next"), body.clone()).await.0, 200);
    owner.post(&format!("/api/outreach/blasts/{id}/next"), body).await;
    assert_eq!(owner.get(&format!("/api/outreach/blasts/{id}")).await.1["stats"]["sent"], 1, "a double press sends once");
    assert_eq!(owner.post(&format!("/api/outreach/blasts/{id}/cancel"), json!({})).await.1["status"], "cancelled");
}

#[tokio::test]
async fn stopping_after_a_crash_leaves_nothing_stuck_at_sending() {
    let t = setup().await;
    let owner = t.as_role(Role::Owner);
    t.state.settings.set("automations.broadcast_approval", &false, None).await.unwrap();
    for i in 0..3 {
        add(&t, json!({ "name": format!("Crash {i}"), "phone": format!("303-555-018{i}"), "sms_ok": true, "tags": ["Z"] })).await;
    }
    let id = make(&t, json!({ "channel": "sms", "mode": "one", "name": "Crash", "body": "Hi", "filter": { "tag": "Z" } })).await;
    owner.post(&format!("/api/outreach/blasts/{id}/send"), json!({})).await;
    drain(&t).await;
    // One was mid-send when the computer went off long ago; another is being sent right now.
    let two: Vec<String> = {
        let c = t.conn();
        let mut st = c.prepare("SELECT id FROM out_messages WHERE blast_id = ?1 ORDER BY id LIMIT 2").unwrap();
        st.query_map([&id], |r| r.get(0)).unwrap().map(|r| r.unwrap()).collect()
    };
    let old = time::fmt(time::now_utc() - chrono::Duration::minutes(30));
    for (m, at) in [(&two[0], old.clone()), (&two[1], time::now())] {
        t.conn().execute("UPDATE out_messages SET status = 'sending', at = ?2 WHERE id = ?1", [m, &at]).unwrap();
    }
    assert_eq!(owner.post(&format!("/api/outreach/blasts/{id}/cancel"), json!({})).await.1["status"], "cancelled");
    let status = |m: &str| t.conn().query_row("SELECT status FROM out_messages WHERE id = ?1", [m], |r| r.get::<_, String>(0)).unwrap();
    assert_eq!(status(&two[0]), "failed", "the leftover says it may not have gone");
    assert_eq!(status(&two[1]), "sending", "one that is on its way keeps its own answer");
    // Looked at again later, even though the message was stopped.
    t.conn().execute("UPDATE out_messages SET at = ?2 WHERE id = ?1", [&two[1], &old]).unwrap();
    t.conn().execute("UPDATE jobs SET run_at = ?1 WHERE kind = 'outreach.batch' AND status = 'queued'", [&old]).unwrap();
    drain(&t).await;
    assert_eq!(status(&two[1]), "failed");
}

#[tokio::test]
async fn mobile_or_landline() {
    let t = setup().await;
    let owner = t.as_role(Role::Owner);
    let cell = add(&t, json!({ "name": "Cell", "phone": "303-555-0171", "sms_ok": true })).await;
    let land = add(&t, json!({ "name": "Land", "phone": "303-555-0197", "sms_ok": true })).await;
    let (_, r) = owner.post("/api/people/import", json!({ "text": "Name,Phone,Phone Type\nVan Cell,303-555-0172,Cell\nVan Land,303-555-0173,Landline\n", "agreed": true })).await;
    assert_eq!(r["new"], 2);
    let (_, v) = owner.get("/api/people/lines").await;
    assert_eq!((v["unchecked"].as_i64(), v["mobile"].as_i64(), v["landline"].as_i64(), v["cost_cents"].as_i64()), (Some(2), Some(1), Some(1), Some(2)), "the file's own phone types cost nothing: {v}");
    assert_eq!(owner.post("/api/people/lines", json!({ "max": 1 })).await.1["checking"], 1, "never more than the person agreed to pay for");
    drain(&t).await;
    let again = owner.post("/api/people/lines", json!({ "max": 50 })).await;
    drain(&t).await;
    let left = owner.get("/api/people/lines").await.1;
    let said = |t: &TestApp| t.conn().query_row("SELECT group_concat(title || ': ' || COALESCE(body, ''), ' | ') FROM notifications", [], |r| r.get::<_, Option<String>>(0)).ok();
    assert_eq!(left["unchecked"], 0, "{again:?} {left} {:?}", said(&t));
    let (_, c) = owner.get(&format!("/api/people/{cell}")).await;
    assert_eq!((c["line_type"].as_str(), c["can_text"].as_bool()), (Some("mobile"), Some(true)));
    assert_eq!(owner.get(&format!("/api/people/{land}")).await.1["can_text"], false, "landlines are left out");
    let (_, a) = owner.post("/api/outreach/audience", json!({ "channel": "sms", "filter": {} })).await;
    assert_eq!((a["reach"].as_i64(), a["landlines"].as_i64()), (Some(2), Some(2)), "{a}");
    owner.patch(&format!("/api/people/{land}"), json!({ "phone": "303-555-0174" })).await;
    assert_eq!(owner.get(&format!("/api/people/{land}")).await.1["line_type"], Value::Null, "a new number starts over");
}

#[tokio::test]
async fn a_landline_learned_after_the_list_was_made_is_not_texted() {
    let t = setup().await;
    let owner = t.as_role(Role::Owner);
    add(&t, json!({ "name": "Late Land", "phone": "303-555-0148", "sms_ok": true, "tags": ["L"] })).await;
    let id = make(&t, json!({ "channel": "sms", "mode": "one", "body": "Hi", "filter": { "tag": "L" } })).await;
    owner.post(&format!("/api/outreach/blasts/{id}/send"), json!({})).await;
    let ap: String = t.conn().query_row("SELECT approval_id FROM out_blasts WHERE id = ?1", [&id], |r| r.get(0)).unwrap();
    approvals::decide(&t.state, &ap, t.user(Role::Candidate), "approve", None).await.unwrap();
    drain(&t).await;
    t.conn().execute("UPDATE ppl_people SET line_type = 'landline' WHERE phone = '+13035550148'", []).unwrap();
    let (_, n) = owner.get(&format!("/api/outreach/blasts/{id}/next")).await;
    let (st, r) = owner.post(&format!("/api/outreach/blasts/{id}/next"), json!({ "message_id": n["next"]["message_id"] })).await;
    assert_eq!(st, 200, "{r}");
    assert!(sent("+13035550148").is_empty());
    let why: String = t.conn().query_row("SELECT error FROM out_messages WHERE blast_id = ?1", [&id], |r| r.get(0)).unwrap();
    assert_eq!(why, "This number is a landline.");
}

/// A gift as ActBlue's import leaves it, with whatever else the table insists on.
fn gift(t: &TestApp, id: &str, donor: &str, code: &str, cents: i64) {
    let c = t.conn();
    let mut o = serde_json::Map::new();
    {
        let mut st = c.prepare("SELECT name, type FROM pragma_table_info('ab_contributions') WHERE \"notnull\" = 1 AND dflt_value IS NULL").unwrap();
        for x in st.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))).unwrap() {
            let (n, ty) = x.unwrap();
            o.insert(n, if ty == "TEXT" { json!(id) } else { json!(0) });
        }
    }
    for (k, v) in [("lineitem_id", json!(id)), ("donor_id", json!(donor)), ("refcode", json!(code)), ("amount_cents", json!(cents)), ("paid_at", json!(time::now())), ("status", json!("paid"))] {
        o.insert(k.into(), v);
    }
    let names: Vec<&str> = o.keys().map(|k| k.as_str()).collect();
    let vals: Vec<String> = o.values().map(|v| v.as_str().map(|s| format!("'{s}'")).unwrap_or_else(|| v.to_string())).collect();
    c.execute(&format!("INSERT INTO ab_contributions ({}) VALUES ({})", names.join(","), vals.join(",")), []).unwrap();
}

#[tokio::test]
async fn a_text_shows_what_it_raised_and_cards_move_themselves() {
    let t = setup().await;
    let owner = t.as_role(Role::Owner);
    t.state.settings.set("automations.broadcast_approval", &false, None).await.unwrap();
    let p = add(&t, json!({ "name": "Gia Giver", "phone": "303-555-0177", "sms_ok": true, "tags": ["G"] })).await;
    t.conn()
        .execute(
            "INSERT INTO ab_donors (id, match_key, email, first_name, last_name, gift_count, total_cents, created_at, updated_at) VALUES ('don_9', 'g', 'g@example.com', 'Gia', 'Giver', 0, 0, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
            [],
        )
        .unwrap();
    t.conn().execute("UPDATE ppl_people SET donor_id = 'don_9' WHERE id = ?1", [&p]).unwrap();
    let (_, b) = owner.post("/api/people/paths", json!({ "template": "donors" })).await;
    let pid = b["id"].as_str().unwrap().to_string();
    let (_, b) = owner.get(&format!("/api/people/paths/{pid}")).await;
    let st: Vec<String> = b["stages"].as_array().unwrap().iter().map(|s| s["id"].as_str().unwrap().to_string()).collect();
    owner.post("/api/people/cards", json!({ "stage_id": st[0], "person_id": p })).await;
    assert_eq!(owner.patch(&format!("/api/people/stages/{}", st[2]), json!({ "auto_when": "gift" })).await.0, 200);
    assert_eq!(owner.patch(&format!("/api/people/stages/{}", st[2]), json!({ "auto_when": "moon" })).await.0, 422);

    let id = make(&t, json!({ "channel": "sms", "name": "Year end", "body": "Can you chip in?", "link_url": "https://secure.actblue.com/donate/sam?amount=25", "filter": { "tag": "G" } })).await;
    assert_eq!(owner.post(&format!("/api/outreach/blasts/{id}/send"), json!({})).await.0, 200);
    drain(&t).await;
    let body = sent("+13035550177")[0]["form"]["Body"].as_str().unwrap().to_string();
    let code = body.split("refcode=").nth(1).expect("the link carries its own tag").split_whitespace().next().unwrap().to_string();
    assert!(code.starts_with("text_") && body.contains("amount=25"), "{body}");

    std::thread::sleep(std::time::Duration::from_millis(1100));
    gift(&t, "g1", "don_9", &code, 30_000);
    gift(&t, "g2", "don_other", "website", 99_900);
    hq_outreach::money::watch(&t.state).await.unwrap();
    hq_outreach::money::watch(&t.state).await.unwrap();
    let told: i64 = t.conn().query_row("SELECT COUNT(*) FROM notifications WHERE title LIKE 'Year end is raising money: $300%' AND user_id = ?1", [&t.user(Role::Owner).id], |r| r.get(0)).unwrap();
    assert_eq!(told, 1, "told once");
    let (_, b) = owner.get(&format!("/api/outreach/blasts/{id}")).await;
    assert_eq!((b["stats"]["raised_cents"].as_i64(), b["stats"]["gifts"].as_i64()), (Some(30_000), Some(1)), "only gifts through its own link: {b}");

    hq_outreach::sync::run(&t.state).await.unwrap();
    let (_, b) = owner.get(&format!("/api/people/paths/{pid}")).await;
    assert_eq!(b["cards"][0]["stage_id"], st[2].as_str(), "giving moves the card: {b}");
}

#[tokio::test]
async fn messy_files_come_in_once() {
    use base64::Engine as _;
    let t = setup().await;
    let staff = t.as_role(Role::Staff);
    // A title line, semicolons, an extra column, blank rows, the Windows encoding and a row with only a name.
    let mut csv = b"\xEF\xBB\xBF".to_vec();
    csv.clear();
    csv.extend_from_slice(b"Sign-up sheet\r\n\r\nName;Phone;Shoe size;City\r\nJos\xe9 Pe\xf1a;(303) 555-0150;9;Denver\r\n;;;\r\nNo Contact;;;Arvada\r\n");
    let body = json!({ "data": base64::engine::general_purpose::STANDARD.encode(&csv), "file_name": "s.csv" });
    let (s, r) = staff.post("/api/people/import", body.clone()).await;
    assert_eq!(s, 200, "{r}");
    assert_eq!((r["new"].as_i64(), r["skipped"].as_i64()), (Some(2), Some(0)), "{r}");
    let (_, again) = staff.post("/api/people/import", body).await;
    assert_eq!((again["new"].as_i64(), again["updated"].as_i64()), (Some(0), Some(2)), "the same file twice adds nobody: {again}");
    let (_, v) = staff.get("/api/people").await;
    assert!(v["items"].as_array().unwrap().iter().any(|p| p["name"] == "José Peña" && p["phone"] == "+13035550150"), "{v}");
}

#[tokio::test]
async fn a_long_list_of_names_only_comes_in_once_and_quickly() {
    let t = setup().await;
    let staff = t.as_role(Role::Staff);
    // Every name twice, spelled two ways: one person each, in the file and against what is already there.
    let mut text = String::from("Name,City\n");
    for i in 0..6000 {
        text.push_str(&format!("José Person{i},Arvada\njose person{i},ARVADA\n"));
    }
    let started = std::time::Instant::now();
    let (s, r) = staff.post("/api/people/import", json!({ "text": text })).await;
    assert_eq!(s, 200, "{r}");
    assert_eq!((r["new"].as_i64(), r["updated"].as_i64()), (Some(6000), Some(6000)), "{r}");
    let (_, r) = staff.post("/api/people/import", json!({ "text": text })).await;
    assert_eq!(r["new"].as_i64(), Some(0), "{r}");
    // Looking every row up in the table took far longer than this.
    assert!(started.elapsed().as_secs() < 30, "{:?}", started.elapsed());
}

#[tokio::test]
async fn merging_two_entries_and_undoing_it() {
    let t = setup().await;
    let staff = t.as_role(Role::Staff);
    let a = add(&t, json!({ "name": "Ann Lee", "email": "ann@example.com", "tags": ["Fair"], "note": "Met at the fair" })).await;
    let b = add(&t, json!({ "name": "Ann Lee", "phone": "303-555-0160", "sms_ok": true, "tags": ["Fair", "Sign"], "note": "Wants a yard sign", "city": "Golden" })).await;
    let (_, l) = staff.post("/api/people/lists", json!({ "name": "Signs", "kind": "picked", "ids": [b] })).await;
    let (_, d) = staff.get(&format!("/api/people/{a}")).await;
    assert_eq!(d["dupes"][0]["id"], b.as_str(), "{d}");
    assert!(d["since"].as_str().is_some() && d["last_talked"].is_null());
    let (s, m) = staff.post(&format!("/api/people/{a}/merge"), json!({ "other": b })).await;
    assert_eq!(s, 200, "{m}");
    let (_, d) = staff.get(&format!("/api/people/{a}")).await;
    assert_eq!((d["phone"].as_str(), d["city"].as_str(), d["can_text"].as_bool()), (Some("+13035550160"), Some("Golden"), Some(true)), "{d}");
    assert_eq!((d["note_list"].as_array().unwrap().len(), d["tags"].as_array().unwrap().len(), d["lists"].as_array().unwrap().len()), (2, 2, 1), "{d}");
    assert_eq!(staff.get("/api/people").await.1["total"], 1);
    assert_eq!(staff.get(&format!("/api/people/{b}")).await.0, 404);
    let (s, r) = staff.post(&format!("/api/people/merges/{}/undo", m["merge_id"].as_str().unwrap()), json!({})).await;
    assert_eq!(s, 200, "{r}");
    let (_, one) = staff.get(&format!("/api/people/{a}")).await;
    let (_, two) = staff.get(&format!("/api/people/{b}")).await;
    assert!(one["phone"].is_null() && one["city"].is_null(), "{one}");
    assert_eq!((one["tags"].as_array().unwrap().len(), one["note_list"].as_array().unwrap().len(), one["lists"].as_array().unwrap().len()), (1, 1, 0), "{one}");
    assert_eq!((two["phone"].as_str(), two["tags"].as_array().unwrap().len(), two["note_list"].as_array().unwrap().len()), (Some("+13035550160"), 2, 1), "{two}");
    assert_eq!(staff.get(&format!("/api/people/lists/{}", l["id"].as_str().unwrap())).await.1["count"], 1);
}

#[tokio::test]
async fn a_door_knock_shows_on_the_person() {
    let t = setup().await;
    let pat = add(&t, json!({ "name": "Pat Moss", "phone": "303-555-0171" })).await;
    t.conn()
        .execute_batch(
            "CREATE TABLE imp_people (id TEXT PRIMARY KEY, email TEXT, phone TEXT, first_name TEXT, donor_id TEXT, contact_id TEXT);
             CREATE TABLE imp_events (id TEXT PRIMARY KEY, person_id TEXT, kind TEXT, at TEXT, result TEXT, detail TEXT, by_name TEXT);
             INSERT INTO imp_people VALUES ('i1', NULL, '3035550171', 'Pat', NULL, NULL), ('i2', NULL, '3035550171', 'Sam', NULL, NULL);
             INSERT INTO imp_events VALUES ('e1', 'i1', 'door', '2026-10-01T18:00:00Z', 'Talked', 'Support 2 of 5', 'Jo'), ('e2', 'i2', 'door', '2026-10-02T18:00:00Z', 'Talked', NULL, 'Jo');",
        )
        .unwrap();
    let (_, d) = t.as_role(Role::Staff).get(&format!("/api/people/{pat}")).await;
    let doors: Vec<_> = d["timeline"].as_array().unwrap().iter().filter(|x| x["kind"] == "door").collect();
    assert_eq!(doors.len(), 1, "only Pat's own knock, not a housemate's: {d}");
    assert_eq!(d["last_talked"], "2026-10-01T18:00:00Z");
}

#[tokio::test]
async fn an_accent_does_not_hide_a_duplicate() {
    let t = setup().await;
    let a = add(&t, json!({ "name": "Zoë Peña", "email": "zoe@example.com" })).await;
    let b = add(&t, json!({ "name": "Zoe Pena", "phone": "303-555-0162" })).await;
    let (_, d) = t.as_role(Role::Staff).get(&format!("/api/people/{a}")).await;
    assert_eq!(d["dupes"][0]["id"], b.as_str(), "{d}");
}
