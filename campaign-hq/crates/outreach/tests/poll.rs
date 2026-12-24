use hq_connections::standin::{self, sendgrid_holds, twilio_holds};
use hq_core::prelude::*;
use hq_devkit::test::{app_with, TestApp};
use hq_outreach::poll;
use hq_outreach::provider::twilio_sign;

const TOKEN: &str = "goodtoken0123456789abcdef";
const US: &str = "+13035550100";

/// One runtime for every test: the app keeps one web client, whose open connections belong to the runtime that made
/// them, as in the running server.
fn run(f: impl std::future::Future<Output = ()>) {
    static RT: std::sync::OnceLock<hq_core::tokio::runtime::Runtime> = std::sync::OnceLock::new();
    RT.get_or_init(|| hq_core::tokio::runtime::Builder::new_multi_thread().enable_all().build().unwrap()).block_on(f)
}

/// Each test has its own Twilio account at the stand-in.
async fn setup(n: char) -> (TestApp, String) {
    standin::start();
    let t = app_with(hq_outreach::modules(), |c| c.public_url = Some("https://hq.example".into())).await;
    let s = &t.state;
    let sid = format!("AC{}", n.to_string().repeat(32));
    s.settings.set("campaign.sample_data", &false, None).await.unwrap();
    s.secrets.set("connections.twilio.account_sid", &sid).await.unwrap();
    s.secrets.set("connections.twilio.auth_token", TOKEN).await.unwrap();
    s.settings.set("connections.twilio", &json!({ "plain": { "sender": US } }), None).await.unwrap();
    (t, sid)
}

fn text(sid: &str, from: &str, body: &str, ago: chrono::Duration) -> Value {
    json!({ "sid": sid, "from": from, "to": US, "body": body, "direction": "inbound", "num_media": "0", "date_sent": (time::now_utc() - ago).to_rfc2822() })
}

fn count(t: &TestApp, sql: &str) -> i64 {
    t.conn().query_row(sql, [], |r| r.get(0)).unwrap()
}

#[test]
fn texts_arrive_once_and_stop_is_honoured() {
    run(async {
        let (t, acct) = setup('1').await;
        let mins = chrono::Duration::minutes;
        twilio_holds(&acct, text("SMold", "+13035550141", "STOP", chrono::Duration::days(2)));
        twilio_holds(&acct, text("SMancient", "+13035550142", "hello", chrono::Duration::days(30)));
        let mut pic = text("SMnew", "+13035550143", "Look", mins(1));
        pic["num_media"] = json!("1");
        twilio_holds(&acct, pic);
        poll::texts(&t.state).await.unwrap();
        assert_eq!(count(&t, "SELECT COUNT(*) FROM out_messages WHERE direction = 'in'"), 2, "a week at most");
        assert_eq!(count(&t, "SELECT COUNT(*) FROM out_stops WHERE address = '+13035550141'"), 1);
        assert_eq!(count(&t, "SELECT COUNT(*) FROM out_messages WHERE body LIKE '%a picture was sent%'"), 1);
        let notices = count(&t, "SELECT COUNT(*) FROM notifications WHERE title LIKE '%texted back%'");
        assert!(notices > 0);
        assert_eq!(count(&t, "SELECT COUNT(*) FROM notifications WHERE title LIKE '%0141%'"), 0);

        // The same text by webhook, then another poll: nothing doubles.
        let f: Vec<(String, String)> = [("From", "+13035550143"), ("MessageSid", "SMnew"), ("Body", "Look")].iter().map(|(a, b)| (a.to_string(), b.to_string())).collect();
        let body = f.iter().map(|(k, v)| format!("{k}={}", urlencoding::encode(v))).collect::<Vec<_>>().join("&");
        let req = hq_core::axum::http::Request::post("/hooks/twilio/inbound")
            .header("x-twilio-signature", twilio_sign(TOKEN, "https://hq.example/hooks/twilio/inbound", &f))
            .body(hq_core::axum::body::Body::from(body))
            .unwrap();
        assert_eq!(t.anonymous().raw(req).await.status, 200);
        poll::texts(&t.state).await.unwrap();
        assert_eq!(count(&t, "SELECT COUNT(*) FROM out_messages WHERE direction = 'in'"), 2);
        assert_eq!(count(&t, "SELECT COUNT(*) FROM notifications WHERE title LIKE '%texted back%'"), notices);

        let owner = t.as_role(Role::Owner);
        let (s, r) = owner.post("/api/outreach/texts/refresh", json!({})).await;
        assert_eq!((s.as_u16(), r["checked"].as_bool()), (200, Some(false)), "{r}");
        assert!(r["last_checked_at"].is_string() && r["last_error"].is_null());
        assert_eq!(t.as_role(Role::Viewer).post("/api/outreach/texts/refresh", json!({})).await.0, 403);
    })
}

#[test]
fn pages_and_delivery_reports() {
    run(async {
        let (t, acct) = setup('2').await;
        for i in 0..230 {
            twilio_holds(&acct, text(&format!("SMp{i}"), "+13035550150", "hi", chrono::Duration::minutes(30)));
        }
        t.conn().execute("INSERT INTO out_messages (id, channel, direction, address, status, provider_id, at) VALUES ('txt_o', 'sms', 'out', '+13035550151', 'sent', 'SMout', ?1)", [time::now()]).unwrap();
        twilio_holds(&acct, json!({ "sid": "SMout", "direction": "outbound-api", "to": "+13035550151", "status": "undelivered", "error_code": 30006 }));
        poll::texts(&t.state).await.unwrap();
        assert_eq!(count(&t, "SELECT COUNT(*) FROM out_messages WHERE direction = 'in'"), 230);
        assert_eq!(count(&t, "SELECT COUNT(*) FROM out_messages WHERE id = 'txt_o' AND status = 'failed'"), 1);
    })
}

#[test]
fn a_bad_key_is_said_plainly() {
    run(async {
        let (t, _) = setup('3').await;
        t.state.secrets.set("connections.twilio.auth_token", "badtoken").await.unwrap();
        poll::texts(&t.state).await.unwrap();
        let (_, v) = t.as_role(Role::Owner).get("/api/outreach/setup").await;
        let e = v["texts"]["last_error"].as_str().unwrap();
        assert!(e.starts_with("Twilio did not accept") && !e.contains("badtoken"), "{e}");
        assert!(v["texts"]["last_ok_at"].is_null());
    })
}

#[test]
fn email_opt_outs_are_pulled_in() {
    run(async {
        let (t, _) = setup('4').await;
        let s = &t.state;
        let key = "SG.pollkey012345678901234567";
        s.secrets.set("connections.sendgrid.api_key", key).await.unwrap();
        s.settings.set("connections.sendgrid", &json!({ "plain": { "from_email": "hi@campaign.example" } }), None).await.unwrap();
        sendgrid_holds(key, "unsubscribes", "Uma@Example.com");
        sendgrid_holds(key, "bounces", "bo@example.com");
        sendgrid_holds(key, "spam_reports", "sp@example.com");
        poll::email_stops(s).await.unwrap();
        poll::email_stops(s).await.unwrap();
        assert_eq!(count(&t, "SELECT COUNT(*) FROM out_stops WHERE channel = 'email'"), 3);
        s.secrets.set("connections.sendgrid.api_key", "SG.noperm0123456789012345").await.unwrap();
        poll::email_stops(s).await.unwrap();
        let v = poll::status(s, poll::EMAIL).await.unwrap();
        assert!(v["last_error"].as_str().unwrap().contains("lacks permission"), "{v}");
    })
}
