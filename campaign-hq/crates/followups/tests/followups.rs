//! From a tapped outcome to a sent message, against the stand-in mail server and the stand-in Twilio.

use std::sync::{Arc, Mutex};

use hq_core::prelude::*;
use hq_core::services::{Ai, AiReply, AiRequest};
use hq_devkit::test::{Client, TestApp};
use hq_mail::standin::{self, SharedOutbox};
use hq_mail::sample as mailbox;

fn mail_servers() -> SharedOutbox {
    static OUT: std::sync::OnceLock<SharedOutbox> = std::sync::OnceLock::new();
    OUT.get_or_init(|| {
        let out: SharedOutbox = Arc::default();
        out.lock().unwrap().accept = vec![(mailbox::PRACTICE_USER.into(), mailbox::PRACTICE_PASSWORD.into())];
        let o2 = out.clone();
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap().block_on(async move {
                standin::imap(Arc::new(Mutex::new(standin::Mailbox { frozen: true, ..mailbox::practice_mailbox() }))).await.unwrap();
                standin::smtp(o2).await.unwrap();
                tx.send(()).unwrap();
                std::future::pending::<()>().await;
            });
        });
        rx.recv().unwrap();
        out
    })
    .clone()
}

async fn app() -> TestApp {
    hq_connections::standin::start();
    let mut m = vec![hq_finance::module(), hq_fundraising::module(), hq_schedule::module(), hq_mail::module()];
    m.extend(hq_outreach::modules());
    m.push(hq_followups::module());
    let t = hq_devkit::test::app_with(m, |c| {
        c.dev = true;
        c.public_url = Some("https://hq.example".into());
    })
    .await;
    let s = &t.state;
    s.settings.set("campaign.sample_data", &false, None).await.unwrap();
    s.settings.set("campaign.paid_for_by", &"Friends of Sam Example", None).await.unwrap();
    s.settings.set("campaign.donate_url", &"https://secure.actblue.com/donate/sam", None).await.unwrap();
    s.secrets.set("connections.twilio.account_sid", &format!("AC{}", "1".repeat(32))).await.unwrap();
    s.secrets.set("connections.twilio.auth_token", "goodtoken0123456789abcdef").await.unwrap();
    s.settings.set("connections.twilio", &json!({ "plain": { "sender": "+13035550100" } }), None).await.unwrap();
    // Noon there, whatever time the test runs.
    let off = 12 - time::now_utc().format("%H").to_string().parse::<i32>().unwrap();
    s.settings.set("campaign.timezone", &format!("Etc/GMT{}{}", if off > 0 { "-" } else { "+" }, off.abs()), None).await.unwrap();
    t
}

async fn with_mail(t: &TestApp) -> (Client, SharedOutbox) {
    let out = mail_servers();
    let c = t.as_role(Role::Candidate);
    let (st, v) = c.post("/api/mail/account/imap", json!({ "provider": "practice", "address": mailbox::PRACTICE_USER, "password": mailbox::PRACTICE_PASSWORD })).await;
    assert_eq!(st, 200, "{v}");
    t.run_jobs().await;
    (c, out)
}

async fn log(c: &Client, v: Value) -> String {
    let (st, r) = c.post("/api/followups/results", v).await;
    assert_eq!(st, 200, "{r}");
    r["id"].as_str().unwrap().into()
}

async fn view(c: &Client) -> Value {
    let (st, v) = c.get("/api/followups").await;
    assert_eq!(st, 200, "{v}");
    v
}

fn seen(v: &Value) -> Value {
    json!({ "items": v["items"].as_array().unwrap().iter().map(|i| json!({ "id": i["id"], "seen": i["rev"] })).collect::<Vec<_>>() })
}

/// Makes what is lined up due now, and sends it.
async fn go(t: &TestApp) {
    t.conn().execute("UPDATE fu_drafts SET send_at = ?1 WHERE status = 'queued'", [time::fmt(time::now_utc() - hq_core::chrono::Duration::seconds(1))]).unwrap();
    hq_followups::drafts::go(&t.state).await.unwrap();
}

fn one<T: rusqlite::types::FromSql>(t: &TestApp, sql: &str) -> T {
    t.conn().query_row(sql, [], |r| r.get(0)).unwrap()
}

#[tokio::test]
async fn from_a_tap_to_a_sent_message() {
    let t = app().await;
    let (c, out) = with_mail(&t).await;
    let ana = log(&c, json!({ "name": "Ana Ruiz", "outcome": "promised", "amount_cents": 5000, "email": "ana.one@example.com" })).await;
    log(&c, json!({ "name": "Bo Lane", "outcome": "voicemail", "phone": "(303) 555-0161", "text_ok": true })).await;
    log(&c, json!({ "name": "Cy Dole", "outcome": "voicemail", "phone": "303-555-0162" })).await;
    log(&c, json!({ "name": "Di Marsh", "outcome": "callback", "email": "di.one@example.com" })).await;
    let oops = log(&c, json!({ "name": "Ed Fox", "outcome": "promised", "amount_cents": 900, "email": "ed.one@example.com" })).await;
    assert_eq!(c.delete(&format!("/api/followups/results/{oops}")).await.0, 200);
    assert_eq!(c.get("/api/followups/today").await.1["items"].as_array().unwrap().len(), 4);
    assert_eq!(one::<i64>(&t, "SELECT COUNT(*) FROM fr_pledges WHERE status = 'open' AND amount_cents = 5000 AND name = 'Ana Ruiz'"), 1);
    assert_eq!(one::<i64>(&t, "SELECT COUNT(*) FROM fr_pledges WHERE status = 'open'"), 1, "the mistake's promise is taken back");
    assert_eq!(one::<i64>(&t, "SELECT COUNT(*) FROM tasks WHERE title = 'Call Di Marsh back' AND status = 'todo'"), 1);
    assert!(one::<String>(&t, "SELECT body FROM ppl_notes n JOIN ppl_people p ON p.id = n.person_id WHERE p.name = 'Ana Ruiz'").contains("promised $50"));
    assert_eq!(view(&c).await["items"].as_array().unwrap().len(), 0, "nothing is written before Done");

    let (st, w) = c.post("/api/followups/write", json!({})).await;
    assert_eq!((st.as_u16(), w["written"].as_i64()), (200, Some(3)), "{w}");
    let v = view(&c).await;
    let find = |n: &str| v["items"].as_array().unwrap().iter().find(|i| i["name"] == n).cloned().unwrap_or(Value::Null);
    let a = find("Ana Ruiz");
    assert_eq!((a["channel"].as_str(), a["status"].as_str()), (Some("email"), Some("waiting")));
    let body = a["body"].as_str().unwrap();
    assert!(body.contains("promise of $50") && body.contains("https://secure.actblue.com/donate/sam?amount=50&refcode=calltime_followup") && body.ends_with("Paid for by Friends of Sam Example"), "{body}");
    assert_eq!(find("Bo Lane")["channel"], "sms");
    assert!(find("Bo Lane")["body"].as_str().unwrap().ends_with("Reply STOP to opt out."));
    assert_eq!(v["none"][0]["name"], "Cy Dole", "{v}");
    assert!(v["none"][0]["why_none"].as_str().unwrap().contains("not said OK to texts"));

    // An edit keeps what a text must say. An old copy of the page cannot send words it did not show.
    let bo = find("Bo Lane");
    let (st, e) = c.patch(&format!("/api/followups/drafts/{}", bo["id"].as_str().unwrap()), json!({ "body": "Hi Bo, sorry I missed you!" })).await;
    assert_eq!(st, 200, "{e}");
    assert_eq!(e["body"], "Hi Bo, sorry I missed you!\nPaid for by Friends of Sam Example. Reply STOP to opt out.");
    let (_, r) = c.post("/api/followups/send", seen(&v)).await;
    assert_eq!((r["sending"].as_i64(), r["changed"].as_i64()), (Some(2), Some(1)), "{r}");
    // Stop takes them back; then really.
    assert_eq!(c.post("/api/followups/stop", json!({})).await.1["stopped"], 2);
    go(&t).await;
    assert_eq!(one::<i64>(&t, "SELECT COUNT(*) FROM fu_drafts WHERE status = 'sent'"), 0);
    let v = view(&c).await;
    assert_eq!(c.post("/api/followups/send", seen(&v)).await.1["sending"], 3);
    let (x, _) = tokio::join!(hq_followups::drafts::go(&t.state), async { go(&t).await });
    x.unwrap();
    go(&t).await;
    let got = out.lock().unwrap().taken.iter().filter(|m| format!("{m:?}").contains("ana.one@example.com")).count();
    assert_eq!(got, 1, "one email, once");
    let texts: Vec<Value> = hq_connections::standin::messages_sent().into_iter().filter(|m| m["form"]["To"] == "+13035550161").collect();
    assert_eq!(texts.len(), 1, "one text, once");
    let v = view(&c).await;
    assert_eq!(v["items"].as_array().unwrap().len(), 0, "{v}");
    assert_eq!(v["sent"].as_array().unwrap().len(), 3);
    assert_eq!(c.delete(&format!("/api/followups/results/{ana}")).await.0, 422, "it has gone, so the call stays");

    // The one with no way to write: typing an email makes a message.
    let cy = v["none"][0]["id"].as_str().unwrap().to_string();
    assert_eq!(c.patch(&format!("/api/followups/results/{cy}"), json!({ "email": "cy.one@example.com" })).await.0, 200);
    assert_eq!(view(&c).await["items"][0]["address"], "cy.one@example.com");
}

struct Fake(&'static str);
#[async_trait::async_trait]
impl Ai for Fake {
    async fn ask(&self, _: &AppState, r: AiRequest) -> Result<AiReply> {
        assert!(!r.messages[0].text.contains("Ruiz"), "no names go to Claude");
        if self.0 == "!" {
            return Err(upstream("busy"));
        }
        Ok(AiReply { text: self.0.into(), ..Default::default() })
    }
}

#[tokio::test]
async fn claude_adds_one_safe_line() {
    let t = app().await;
    let c = t.as_role(Role::Candidate);
    for (say, want) in [("I loved hearing about your garden", Some("I loved hearing about your garden.")), ("Please donate $500 at http://x.example", None), ("!", None)] {
        t.state.services.set_ai(Arc::new(Fake(say)));
        t.conn().execute("DELETE FROM fu_results", []).unwrap();
        log(&c, json!({ "name": "Ana Ruiz", "outcome": "talked", "email": "ana.two@example.com", "note": "loves her garden" })).await;
        c.post("/api/followups/write", json!({})).await;
        assert_eq!(view(&c).await["items"][0]["status"], "writing");
        t.run_jobs().await;
        let v = view(&c).await;
        assert_eq!(v["items"][0]["status"], "waiting", "ready whatever Claude said");
        let b = v["items"][0]["body"].as_str().unwrap();
        assert!(!b.contains("loves her garden"), "the note itself never goes");
        match want {
            Some(w) => assert!(b.contains(w), "{b}"),
            None => assert!(b.contains("talk with me.\n") && !b.contains("500"), "{b}"),
        }
    }
}

#[tokio::test]
async fn by_itself_only_when_ordinary_and_allowed() {
    let t = app().await;
    let (c, out) = with_mail(&t).await;
    let staff = t.as_role(Role::Staff);
    assert_eq!(staff.patch("/api/followups/settings", json!({ "kind": "promised", "auto": true })).await.0, 403);
    assert_eq!(t.as_role(Role::Owner).patch("/api/followups/settings", json!({ "kind": "promised", "auto": true })).await.0, 200);
    t.conn()
        .execute_batch("INSERT INTO ppl_people (id, name, first_name, email, source, created_at, updated_at) VALUES ('p1', 'Flo Reed', 'Flo', 'flo.auto@example.com', 'manual', 'x', 'x'), ('p2', 'Gus Hale', 'Gus', 'gus.auto@example.com', 'manual', 'x', 'x'), ('p3', 'Hal Ito', 'Hal', 'hal.auto@example.com', 'manual', 'x', 'x');")
        .unwrap();
    log(&c, json!({ "person_id": "p1", "outcome": "promised", "amount_cents": 2500 })).await;
    log(&c, json!({ "person_id": "p2", "outcome": "promised", "amount_cents": 90000 })).await;
    log(&c, json!({ "person_id": "p3", "outcome": "voicemail" })).await;
    c.post("/api/followups/write", json!({})).await;
    let v = view(&c).await;
    let st = |n: &str| v["items"].as_array().unwrap().iter().find(|i| i["name"] == n).unwrap().clone();
    assert_eq!(st("Flo Reed")["status"], "queued");
    assert!(st("Flo Reed")["send_at"].as_str().unwrap() > time::fmt(time::now_utc() + hq_core::chrono::Duration::minutes(8)).as_str(), "time to stop it");
    assert_eq!((st("Gus Hale")["status"].as_str(), st("Gus Hale")["hold"].as_str()), (Some("waiting"), Some("It is a big promise.")));
    assert_eq!(st("Hal Ito")["status"], "waiting");
    hq_followups::drafts::go(&t.state).await.unwrap();
    assert_eq!(one::<i64>(&t, "SELECT COUNT(*) FROM fu_drafts WHERE status = 'sent'"), 0, "not before its time");
    go(&t).await;
    assert_eq!(out.lock().unwrap().taken.iter().filter(|m| format!("{m:?}").contains("flo.auto@example.com")).count(), 1);
    assert_eq!(one::<i64>(&t, "SELECT COUNT(*) FROM fu_drafts WHERE status = 'sent'"), 1);
    // A second promise from someone just written to waits for a person.
    log(&c, json!({ "person_id": "p1", "outcome": "promised", "amount_cents": 1000 })).await;
    c.post("/api/followups/write", json!({})).await;
    assert_eq!(one::<String>(&t, "SELECT hold FROM fu_drafts WHERE status = 'waiting' AND address = 'flo.auto@example.com'"), "You wrote to them in the last few days.");
}

#[tokio::test]
async fn no_means_no() {
    let t = app().await;
    let (c, _) = with_mail(&t).await;
    // Someone who asked to be left alone.
    log(&c, json!({ "name": "Ivy Snow", "outcome": "declined", "email": "ivy@example.com", "leave_alone": true })).await;
    log(&c, json!({ "name": "Jo Park", "outcome": "voicemail", "email": "jo@example.com" })).await;
    log(&c, json!({ "name": "Kit Ray", "outcome": "promised", "amount_cents": 5000, "email": "kit@example.com" })).await;
    c.post("/api/followups/write", json!({})).await;
    let v = view(&c).await;
    assert_eq!(v["items"].as_array().unwrap().len(), 2);
    assert_eq!(one::<i64>(&t, "SELECT COUNT(*) FROM out_stops WHERE address = 'ivy@example.com'"), 1);
    // Later another call: still nothing.
    log(&c, json!({ "name": "Ivy Snow", "outcome": "voicemail", "email": "ivy@example.com" })).await;
    c.post("/api/followups/write", json!({})).await;
    assert_eq!(view(&c).await["none"][0]["why_none"], "They asked for no more emails.");
    // Jo opts out, and Kit gives, between Send and the message going.
    t.conn()
        .execute_batch(
            "INSERT INTO out_stops (channel, address, why, at) VALUES ('email', 'jo@example.com', 'x', 'x');
             INSERT INTO ab_donors (id, match_key, email, created_at, updated_at) VALUES ('don_k', 'kit@example.com', 'kit@example.com', 'x', 'x');
             UPDATE ppl_people SET donor_id = 'don_k' WHERE email = 'kit@example.com';
             INSERT INTO ab_contributions (lineitem_id, local_date, paid_at, amount_cents, donor_id, status, source, created_at, updated_at) VALUES ('l1', '2099-01-01', '2099-01-01T00:00:00Z', 5000, 'don_k', 'paid', 'webhook', 'x', 'x');",
        )
        .unwrap();
    c.post("/api/followups/send", seen(&v)).await;
    go(&t).await;
    let v = view(&c).await;
    let get = |n: &str| v["items"].as_array().unwrap().iter().find(|i| i["name"] == n).unwrap().clone();
    assert_eq!(get("Jo Park")["status"], "failed");
    let k = get("Kit Ray");
    assert_eq!((k["status"].as_str(), k["outcome"].as_str()), (Some("waiting"), Some("gave")));
    assert!(k["body"].as_str().unwrap().contains("gift came through") && !k["body"].as_str().unwrap().contains("actblue"));
}

#[tokio::test]
async fn walls_lists_and_practice() {
    let t = app().await;
    let (cand, viewer, owner) = (t.as_role(Role::Candidate), t.as_role(Role::Viewer), t.as_role(Role::Owner));
    for p in ["/api/followups", "/api/followups/today", "/api/followups/find?q=an", "/api/followups/settings", "/api/followups/team"] {
        assert_eq!(viewer.get(p).await.0, 403, "{p}");
        assert_eq!(t.anonymous().get(p).await.0, 401, "{p}");
    }
    assert_eq!(viewer.post("/api/followups/results", json!({ "name": "A B", "outcome": "talked" })).await.0, 403);
    // Someone else's messages can't be read, changed, skipped or sent.
    let r = log(&cand, json!({ "name": "Lee Voss", "outcome": "talked", "email": "lee@example.com" })).await;
    cand.post("/api/followups/write", json!({})).await;
    let v = view(&cand).await;
    let id = v["items"][0]["id"].as_str().unwrap();
    assert_eq!(view(&owner).await["items"].as_array().unwrap().len(), 0);
    assert_eq!(owner.patch(&format!("/api/followups/drafts/{id}"), json!({ "body": "x" })).await.0, 404);
    assert_eq!(owner.post(&format!("/api/followups/drafts/{id}/skip"), json!({})).await.0, 409);
    assert_eq!(owner.post("/api/followups/send", seen(&v)).await.0, 404);
    assert_eq!(owner.delete(&format!("/api/followups/results/{r}")).await.0, 404);
    // No email connected: a plain reason, and nothing lined up.
    let (st, e) = cand.post("/api/followups/send", seen(&v)).await;
    assert_eq!(st, 422);
    assert!(e.to_string().contains("Connect your email first"), "{e}");
    let (_, team) = owner.get("/api/followups/team").await;
    assert!(team["people"][0]["calls"] == 1 && !team.to_string().contains("Voss"), "{team}");
    for bad in [json!({ "outcome": "talked" }), json!({ "name": "A B", "outcome": "promised" }), json!({ "name": "A B", "outcome": "x" }), json!({ "name": "A B", "outcome": "talked", "email": "a@b" }), json!({ "name": "A B", "outcome": "callback", "callback_date": "2020-01-01" })] {
        assert_eq!(cand.post("/api/followups/results", bad.clone()).await.0, 422, "{bad}");
    }
    let (_, f) = cand.get("/api/followups/find?q=vos").await;
    assert_eq!(f["items"][0]["name"], "Lee Voss");
    assert_eq!(cand.get("/api/followups/find?q=%25%25%25").await.1["items"].as_array().unwrap().len(), 0);
    assert_eq!(owner.patch("/api/followups/settings", json!({ "kind": "talked", "body": "Hi {nme}" })).await.0, 422);

    // The app's own call lists count too, and a changed answer is written again.
    let uid = t.user(Role::Candidate).id.clone();
    t.conn()
        .execute_batch(&format!(
            "INSERT INTO fr_call_sheets (id, name, created_at) VALUES ('s', 'S', 'x');
             INSERT INTO fr_call_items (id, sheet_id, name, email, status, called_at, called_by) VALUES ('i', 's', 'Mia Tan', 'mia@example.com', 'left_message', '{}', '{uid}');",
            time::now()
        ))
        .unwrap();
    cand.post("/api/followups/write", json!({})).await;
    let mia = |v: &Value| v["items"].as_array().unwrap().iter().filter(|i| i["name"] == "Mia Tan").cloned().collect::<Vec<_>>();
    assert_eq!(mia(&view(&cand).await)[0]["outcome"], "voicemail");
    t.conn().execute("UPDATE fr_call_items SET status = 'pledged', pledged_cents = 2000", []).unwrap();
    cand.post("/api/followups/write", json!({})).await;
    let m = mia(&view(&cand).await);
    assert_eq!((m.len(), m[0]["outcome"].as_str()), (1, Some("promised")));

    // While made-up people are on screen, sending is practice.
    t.state.settings.set("campaign.sample_data", &true, None).await.unwrap();
    let v = view(&cand).await;
    assert_eq!(cand.post("/api/followups/send", seen(&v)).await.0, 200);
    go(&t).await;
    assert_eq!(view(&cand).await["items"].as_array().unwrap().len(), 0);
}

#[tokio::test]
async fn left_open_and_stuck() {
    let t = app().await;
    let c = t.as_role(Role::Candidate);
    log(&c, json!({ "name": "Ned Oak", "outcome": "talked", "email": "ned@example.com" })).await;
    hq_followups::drafts::tick(&t.state).await.unwrap();
    assert_eq!(view(&c).await["items"].as_array().unwrap().len(), 0, "still calling");
    t.conn().execute("UPDATE fu_results SET at = '2026-01-01T00:00:00.000Z'", []).unwrap();
    hq_followups::drafts::tick(&t.state).await.unwrap();
    assert_eq!(view(&c).await["items"].as_array().unwrap().len(), 1);
    assert_eq!(one::<i64>(&t, "SELECT COUNT(*) FROM notifications WHERE title = '1 message ready after your calls'"), 1);
    t.conn().execute("UPDATE fu_drafts SET status = 'sending', started_at = '2026-01-01T00:00:00.000Z'", []).unwrap();
    hq_followups::drafts::tick(&t.state).await.unwrap();
    assert_eq!(one::<String>(&t, "SELECT status FROM fu_drafts"), "check", "never sent twice by itself");
}

/// Every way a message could outlive the call it was about, or reach a number nobody said yes for.
#[tokio::test]
async fn what_changed_since_is_respected() {
    let t = app().await;
    let (c, out) = with_mail(&t).await;
    let owner = t.as_role(Role::Owner);
    let (uid, oid) = (t.user(Role::Candidate).id.clone(), t.user(Role::Owner).id.clone());
    let sql = |q: &str| t.conn().execute_batch(q).unwrap();
    let item = |id: &str, name: &str, status: &str, by: &str| {
        format!("INSERT INTO fr_call_items (id, sheet_id, name, email, status, pledged_cents, called_at, called_by) VALUES ('{id}', 's', '{name}', '{id}@list.example', '{status}', 50000, '{}', '{by}');", time::now())
    };
    sql(&format!("INSERT INTO fr_call_sheets (id, name, created_at) VALUES ('s', 'S', 'x'); {} {}", item("ana", "Ana Ruiz", "pledged", &uid), item("bo", "Bo Lund", "left_message", &uid)));
    c.post("/api/followups/write", json!({})).await;
    let v = view(&c).await;
    assert_eq!(v["items"].as_array().unwrap().len(), 2);
    // Ana's promise is taken back on the list, and Bo is called again by someone else, after the messages were read.
    sql(&format!("UPDATE fr_call_items SET status = 'todo' WHERE id = 'ana'; UPDATE fr_call_items SET status = 'pledged', called_by = '{oid}', called_at = '{}' WHERE id = 'bo'", time::now()));
    let (st, r) = c.post("/api/followups/send", seen(&v)).await;
    assert_eq!((st.as_u16(), r["sending"].as_i64(), r["changed"].as_i64()), (200, Some(0), Some(2)), "{r}");
    owner.post("/api/followups/write", json!({})).await;
    assert_eq!(view(&owner).await["items"][0]["name"], "Bo Lund");
    assert_eq!(view(&c).await["items"].as_array().unwrap().len(), 0);
    // The same between Send and the message leaving.
    sql(&format!("{}", item("cy", "Cy Dorn", "pledged", &uid)));
    c.post("/api/followups/write", json!({})).await;
    let v = view(&c).await;
    assert_eq!(c.post("/api/followups/send", seen(&v)).await.1["sending"], 1);
    sql("UPDATE fr_call_items SET status = 'no_answer' WHERE id = 'cy'");
    go(&t).await;
    assert!(!out.lock().unwrap().taken.iter().any(|m| format!("{m:?}").contains("@list.example")));

    // A yes given about another number than the contact's is not a yes for the contact's.
    sql("INSERT INTO ppl_people (id, kind, name, first_name, email, phone, source, created_at, updated_at) VALUES ('dee', 'person', 'Dee Marsh', 'Dee', 'dee@example.com', '+13035550111', 'manual', 'x', 'x')");
    log(&c, json!({ "name": "Dee Marsh", "outcome": "talked", "email": "dee@example.com", "phone": "303-555-0122", "text_ok": true })).await;
    let ok: i64 = t.conn().query_row("SELECT sms_ok FROM ppl_people WHERE id = 'dee'", [], |r| r.get(0)).unwrap();
    assert_eq!(ok, 0);

    // Taking a call back leaves the contact exactly as it was, and a new one is gone.
    let person = || db::rows(&t.conn(), "SELECT email, phone, sms_ok, sms_ok_how, no_sms_at, no_sms_why, no_email_at, no_email_why FROM ppl_people WHERE id = 'eli'", []).unwrap();
    sql("INSERT INTO ppl_people (id, kind, name, first_name, phone, source, created_at, updated_at) VALUES ('eli', 'person', 'Eli Stone', 'Eli', '+13035550133', 'manual', 'x', 'x')");
    let was = person();
    for x in [json!({ "person_id": "eli", "outcome": "talked", "email": "eli@example.com", "text_ok": true }), json!({ "person_id": "eli", "outcome": "declined", "leave_alone": true })] {
        let id = log(&c, x).await;
        assert_ne!(person(), was);
        assert_eq!(c.delete(&format!("/api/followups/results/{id}")).await.0, 200);
        assert_eq!(person(), was);
    }
    let stops: i64 = t.conn().query_row("SELECT COUNT(*) FROM out_stops WHERE address = '+13035550133'", [], |r| r.get(0)).unwrap();
    assert_eq!(stops, 0);
    let id = log(&c, json!({ "name": "Flo Mistake", "outcome": "talked", "email": "flo@example.com" })).await;
    c.delete(&format!("/api/followups/results/{id}")).await;
    let n: i64 = t.conn().query_row("SELECT COUNT(*) FROM ppl_people WHERE name = 'Flo Mistake'", [], |r| r.get(0)).unwrap();
    assert_eq!(n, 0);
}

/// Email and text both: once the gift is in, neither asks for it.
#[tokio::test]
async fn a_gift_changes_both_messages() {
    let t = app().await;
    let (c, _) = with_mail(&t).await;
    t.as_role(Role::Owner).patch("/api/followups/settings", json!({ "kind": "promised", "via": "both" })).await;
    log(&c, json!({ "name": "Gus Hale", "outcome": "promised", "amount_cents": 5000, "email": "gus@example.com", "phone": "303-555-0144", "text_ok": true })).await;
    c.post("/api/followups/write", json!({})).await;
    let v = view(&c).await;
    assert_eq!(v["items"].as_array().unwrap().len(), 2, "{v}");
    t.conn()
        .execute_batch(
            "INSERT INTO ab_donors (id, match_key, email, created_at, updated_at) VALUES ('don_g', 'gus@example.com', 'gus@example.com', 'x', 'x');
             UPDATE ppl_people SET donor_id = 'don_g' WHERE email = 'gus@example.com';
             INSERT INTO ab_contributions (lineitem_id, local_date, paid_at, amount_cents, donor_id, status, source, created_at, updated_at) VALUES ('g1', '2099-01-01', '2099-01-01T00:00:00Z', 5000, 'don_g', 'paid', 'webhook', 'x', 'x');",
        )
        .unwrap();
    c.post("/api/followups/send", seen(&v)).await;
    go(&t).await;
    let v = view(&c).await;
    let items = v["items"].as_array().unwrap();
    assert_eq!(items.len(), 2, "{v}");
    for i in items {
        assert!(i["status"] == "waiting" && !i["body"].as_str().unwrap().contains("actblue"), "{i}");
    }
}
