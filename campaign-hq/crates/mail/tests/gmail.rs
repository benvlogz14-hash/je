//! Google sign-in for Gmail (read only), against the stand-in Gmail API. Its own file (its own process), since the
//! stand-in's addresses are process-wide.

use std::sync::{Arc, Mutex};

use hq_core::prelude::*;
use hq_mail::standin;

#[tokio::test]
async fn gmail_sign_in_and_read() {
    let g = Arc::new(Mutex::new(standin::Gmail { address: "candidate.gmail@example.org".into(), ..Default::default() }));
    let now_ms = time::now_utc().timestamp_millis();
    {
        let mut m = g.lock().unwrap();
        m.messages.push((
            "m1".into(),
            "th1".into(),
            vec!["INBOX".into(), "UNREAD".into()],
            now_ms - 60_000,
            standin::email("Hollis Grant <hollis.grant@example.com>", "me@example.org", "Coffee next week?", "Monday or Tuesday morning?", "g1@example.com", None, now_ms / 1000 - 60),
        ));
        m.messages.push((
            "m2".into(),
            "th1".into(),
            vec!["INBOX".into()],
            now_ms - 30_000,
            standin::email("Hollis Grant <hollis.grant@example.com>", "me@example.org", "Re: Coffee next week?", "Tuesday at 8 works.", "g2@example.com", Some("g1@example.com"), now_ms / 1000 - 30),
        ));
    }
    let addr = standin::gmail(g.clone()).await.unwrap();
    let base = format!("http://{addr}");
    // SAFETY: set once, before the app starts.
    unsafe {
        std::env::set_var("HQ_URL_GOOGLE_API", &base);
        std::env::set_var("HQ_URL_GOOGLE_OAUTH", &base);
        std::env::set_var("HQ_URL_GOOGLE_ACCOUNTS", &base);
    }
    let t = hq_devkit::test::app_with(vec![hq_mail::module(), hq_schedule::module()], |cfg| {
        cfg.public_url = Some("https://hq.example.org".into());
    })
    .await;
    let cand = t.as_role(Role::Candidate);

    // Without the campaign's Google sign-in, Connect says what to do.
    let (st, v) = cand.post("/api/mail/account/gmail", json!({})).await;
    assert_eq!(st, 422, "{v}");
    let (_, v) = cand.get("/api/mail/account").await;
    assert_eq!(v["gmail"]["client_ready"], false);
    assert_eq!(v["gmail"]["redirect_uri"], "https://hq.example.org/oauth/mail/google/callback");

    t.state.settings.set("schedule.google.client_id", &"123-abc.apps.googleusercontent.com", None).await.unwrap();
    t.state.secrets.set("schedule.google.client_secret", "GOCSPX-sample").await.unwrap();
    let (st, v) = cand.post("/api/mail/account/gmail", json!({})).await;
    assert_eq!(st, 200, "{v}");
    let url = v["url"].as_str().unwrap().to_string();
    assert!(url.contains("gmail.readonly") && url.contains("code_challenge_method=S256") && url.contains("access_type=offline"));
    let st_v = url.split("state=").nth(1).unwrap().split('&').next().unwrap().to_string();
    let st_v = urlencoding_decode(&st_v);

    // Someone else can't finish her sign-in.
    let r = t
        .as_role(Role::Owner)
        .send(axum::http::Method::GET, &format!("/oauth/mail/google/callback?code=c&state={st_v}"), None)
        .await;
    assert_eq!(r.status, 303);
    assert!(r.header("location").unwrap().contains("error="));
    let (_, v) = t.as_role(Role::Owner).get("/api/mail/account").await;
    assert_eq!(v["connected"], false);

    let (_, v) = cand.post("/api/mail/account/gmail", json!({})).await;
    let url = v["url"].as_str().unwrap().to_string();
    let st_v = urlencoding_decode(url.split("state=").nth(1).unwrap().split('&').next().unwrap());
    let r = cand.send(axum::http::Method::GET, &format!("/oauth/mail/google/callback?code=c&state={st_v}"), None).await;
    assert_eq!(r.status, 303);
    assert_eq!(r.header("location").unwrap(), "/inbox/email?connected=1");
    t.run_jobs().await;
    let (_, v) = cand.get("/api/mail/account").await;
    assert_eq!(v["account"]["address"], "candidate.gmail@example.org", "{v}");
    assert_eq!(v["account"]["status"], "connected", "{v}");
    let (_, v) = cand.get("/api/mail/threads").await;
    let items = v["items"].as_array().unwrap();
    assert_eq!(items.len(), 1, "one Gmail thread: {v}");
    assert_eq!(items[0]["count"], 2);
    assert_eq!(items[0]["unread"], 1);
    assert_eq!(items[0]["snippet"], "Tuesday at 8 works.");
    // The sign-in is stored for her only.
    let cand_id = t.user(Role::Candidate).id.clone();
    assert!(t.state.secrets.get(&format!("mail.{cand_id}.gmail_refresh")).await.unwrap().is_some());

    // Google's permission only reads: no answer goes out, and the reason is plain.
    let (_, v) = cand.get("/api/mail/account").await;
    let mb = v["mailboxes"][0].clone();
    assert_eq!(mb["can_send"], false);
    assert!(mb["why_not_send"].as_str().unwrap().contains("app password"), "{mb}");
    let key = items[0]["key"].as_str().unwrap();
    let (st, v) = cand.post(&format!("/api/mail/threads/{key}/reply"), json!({ "body": "Hi" })).await;
    assert_eq!(st, 422, "{v}");
    let (st, _) = cand.post("/api/mail/send", json!({ "mailbox_id": mb["id"], "to": "sam@example.org", "body": "Hi" })).await;
    assert_eq!(st, 422);

    // Nor can anything be changed in the mailbox, and the reason is as plain.
    assert_eq!(mb["can_change"], false);
    for what in ["delete", "archive"] {
        let (st, v) = cand.post(&format!("/api/mail/threads/{key}/{what}"), json!({})).await;
        assert_eq!(st, 422, "{v}");
        assert!(v.to_string().contains("Google sign-in"), "{v}");
    }
    // An answer written in Gmail joins the conversation, and an old email is found by a search.
    {
        let mut m = g.lock().unwrap();
        let thread = m.messages[0].1.clone();
        let at = time::now_utc().timestamp();
        let sent = standin::email("candidate.gmail@example.org", "sam@example.org", "Re: Tuesday", "Answered in Gmail.", "gs1@example.org", None, at);
        m.messages.push(("s1".into(), thread, vec!["SENT".into()], at * 1000, sent));
        let old = standin::email("Lee <lee@example.org>", "candidate.gmail@example.org", "Garden party", "Bring the cake.", "go1@example.org", None, at - 9_000_000);
        m.messages.push(("o1".into(), "told".into(), vec!["OLD".into()], (at - 9_000_000) * 1000, old));
    }
    hq_mail::sync::queue(&t.state, &cand_id).await.unwrap();
    t.run_jobs().await;
    let (_, v) = cand.get(&format!("/api/mail/threads/{key}")).await;
    assert_eq!(v["messages"].as_array().unwrap().len(), 3, "{v}");
    assert_eq!(v["messages"][2]["sent"], true);
    let (_, v) = cand.post("/api/mail/search", json!({ "q": "cake" })).await;
    assert_eq!(v["items"][0]["subject"], "Garden party", "{v}");
    let found = v["items"][0]["key"].as_str().unwrap().to_string();
    assert_eq!(cand.get(&format!("/api/mail/threads/{found}")).await.0, 200);
    assert_eq!(cand.get("/api/mail/threads").await.1["items"].as_array().unwrap().len(), 1);

    // The same address again is refused; another Google address becomes a second mailbox with its own sign-in.
    let sign_in = || async {
        let (_, v) = cand.post("/api/mail/account/gmail", json!({})).await;
        let url = v["url"].as_str().unwrap().to_string();
        let s = urlencoding_decode(url.split("state=").nth(1).unwrap().split('&').next().unwrap());
        let r = cand.send(axum::http::Method::GET, &format!("/oauth/mail/google/callback?code=c&state={s}"), None).await;
        r.header("location").unwrap().to_string()
    };
    assert!(sign_in().await.contains("error="));
    g.lock().unwrap().address = "second.gmail@example.org".into();
    assert_eq!(sign_in().await, "/inbox/email?connected=1");
    let (_, v) = cand.get("/api/mail/account").await;
    assert_eq!(v["mailboxes"].as_array().unwrap().len(), 2, "{v}");
    let second = v["mailboxes"][1]["id"].as_str().unwrap().to_string();
    assert!(second.starts_with(&format!("{cand_id}~")));
    assert!(t.state.secrets.get(&format!("mail.{second}.gmail_refresh")).await.unwrap().is_some());
    let (st, _) = cand.delete(&format!("/api/mail/account?mailbox={second}")).await;
    assert_eq!(st, 200);
    assert!(t.state.secrets.get(&format!("mail.{cand_id}.gmail_refresh")).await.unwrap().is_some(), "the first one stays");

    // When Google ends the sign-in, the account says so in plain words and the bell tells her once.
    {
        let mut m = g.lock().unwrap();
        m.refused_refresh = true;
    }
    t.state.secrets.delete(&format!("mail.{cand_id}.gmail_access")).await.unwrap();
    hq_mail::sync::queue(&t.state, &cand_id).await.unwrap();
    t.run_jobs().await;
    let (_, v) = cand.get("/api/mail/account").await;
    assert_eq!(v["account"]["status"], "error");
    assert!(v["account"]["last_error"].as_str().unwrap().contains("7 days"), "{v}");

    // Disconnect wipes it.
    let (st, _) = cand.delete("/api/mail/account").await;
    assert_eq!(st, 200);
    assert!(t.state.secrets.get(&format!("mail.{cand_id}.gmail_refresh")).await.unwrap().is_none());
    let n: i64 = t.conn().query_row("SELECT COUNT(*) FROM mail_messages", [], |r| r.get(0)).unwrap();
    assert_eq!(n, 0);
}

fn urlencoding_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::new();
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            out.push(u8::from_str_radix(&s[i + 1..i + 3], 16).unwrap());
            i += 3;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    String::from_utf8(out).unwrap()
}
