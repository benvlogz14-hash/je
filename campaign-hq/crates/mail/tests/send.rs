//! Several addresses for one person, and answering from them: against the stand-in IMAP and SMTP servers.

use std::sync::{Arc, Mutex};

use hq_core::prelude::*;
use hq_devkit::test::{Client, TestApp};
use hq_mail::standin::{self, SharedOutbox, Taken};
use hq_mail::{sample, smtp, store};

/// One pair of stand-in servers for every test here, on a thread of its own (each test has its own runtime).
fn servers() -> SharedOutbox {
    static OUT: std::sync::OnceLock<SharedOutbox> = std::sync::OnceLock::new();
    OUT.get_or_init(|| {
        let out: SharedOutbox = Arc::default();
        out.lock().unwrap().accept = vec![
            (sample::PRACTICE_USER.into(), sample::PRACTICE_PASSWORD.into()),
            (sample::PRACTICE_USER_2.into(), sample::PRACTICE_PASSWORD_2.into()),
        ];
        let o2 = out.clone();
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap().block_on(async move {
                standin::imap(Arc::new(Mutex::new(standin::Mailbox { frozen: true, ..sample::practice_mailbox() }))).await.unwrap();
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
    hq_devkit::test::app_with(vec![hq_mail::module(), hq_schedule::module()], |cfg| cfg.dev = true).await
}

async fn connect(c: &Client, address: &str, password: &str) -> Value {
    let (st, v) = c.post("/api/mail/account/imap", json!({ "provider": "practice", "address": address, "password": password })).await;
    assert_eq!(st, 200, "{v}");
    v
}

/// Both practice addresses connected and read: returns the two mailbox ids.
async fn both(t: &TestApp, c: &Client) -> (String, String) {
    connect(c, sample::PRACTICE_USER, sample::PRACTICE_PASSWORD).await;
    connect(c, sample::PRACTICE_USER_2, sample::PRACTICE_PASSWORD_2).await;
    t.run_jobs().await;
    let (_, v) = c.get("/api/mail/account").await;
    let m = v["mailboxes"].as_array().unwrap();
    assert_eq!(m.len(), 2, "{v}");
    (m[0]["id"].as_str().unwrap().into(), m[1]["id"].as_str().unwrap().into())
}

async fn key_of(c: &Client, subject: &str) -> String {
    let (_, v) = c.get("/api/mail/threads").await;
    let i = v["items"].as_array().unwrap().iter().find(|i| i["subject"].as_str().unwrap().contains(subject)).unwrap_or_else(|| panic!("no {subject}: {v}"));
    i["key"].as_str().unwrap().into()
}

fn taken(out: &SharedOutbox, words: &str) -> Vec<Taken> {
    out.lock().unwrap().taken.iter().filter(|t| t.data.contains(words)).cloned().collect()
}

#[tokio::test]
async fn two_addresses_in_one_list_and_nobody_else_gets_in() {
    let out = servers();
    let t = app().await;
    let cand = t.as_role(Role::Candidate);
    let cand_id = t.user(Role::Candidate).id.clone();
    let (one, two) = both(&t, &cand).await;
    assert_eq!(one, cand_id, "the first mailbox keeps the person's id");
    assert!(store::owns(&cand_id, &two) && two != one);

    let (_, v) = cand.get("/api/mail/account").await;
    assert_eq!(v["account"]["address"], sample::PRACTICE_USER);
    assert_eq!(v["unread"], 3, "{v}");
    assert_eq!(v["mailboxes"][0]["unread"], 2);
    assert_eq!(v["mailboxes"][1]["unread"], 1);
    assert_eq!(v["mailboxes"][1]["address"], sample::PRACTICE_USER_2);
    assert_eq!(v["mailboxes"][1]["can_send"], true);

    // One list, newest first, each row saying where it came to; or one address at a time.
    let (_, v) = cand.get("/api/mail/threads").await;
    let items = v["items"].as_array().unwrap();
    assert_eq!(items.len(), 5, "{v}");
    assert_eq!(items[0]["subject"], "Volunteer shifts next week");
    assert_eq!(items[0]["mailbox_address"], sample::PRACTICE_USER_2);
    assert_eq!(items[1]["mailbox_id"], json!(one));
    let (_, v) = cand.get(&format!("/api/mail/threads?mailbox={two}")).await;
    assert_eq!(v["items"].as_array().unwrap().len(), 2, "{v}");

    // The same address twice is refused, whatever the capitals.
    let (st, v) = cand
        .post("/api/mail/account/imap", json!({ "provider": "practice", "address": "Practice.Two@example.org", "password": sample::PRACTICE_PASSWORD_2 }))
        .await;
    assert_eq!(st, 409, "{v}");

    // Nobody else reaches either mailbox by its id or its threads, and nothing goes out.
    let shifts = key_of(&cand, "Volunteer shifts").await;
    for role in [Role::Owner, Role::Admin, Role::Staff] {
        let c = t.as_role(role);
        for mb in [&one, &two] {
            assert_eq!(c.get(&format!("/api/mail/threads?mailbox={mb}")).await.0, 404, "{role:?}");
            assert_eq!(c.post(&format!("/api/mail/account/sync?mailbox={mb}"), json!({})).await.0, 404);
            assert_eq!(c.delete(&format!("/api/mail/account?mailbox={mb}")).await.0, 404);
            let (st, _) = c.post("/api/mail/send", json!({ "mailbox_id": mb, "to": "sam@example.org", "subject": "not-hers", "body": "x" })).await;
            assert_eq!(st, 404);
        }
        assert_eq!(c.get(&format!("/api/mail/threads/{shifts}")).await.0, 404);
        assert_eq!(c.post(&format!("/api/mail/threads/{shifts}/reply"), json!({ "body": "not-hers" })).await.0, 404);
        let (_, v) = c.get("/api/mail/threads").await;
        assert_eq!(v["items"].as_array().unwrap().len(), 0);
        let (_, v) = c.get("/api/mail/account").await;
        assert_eq!(v["mailboxes"], json!([]));
    }

    // A conversation in the second mailbox can be shared: the name is the owner's, reading only.
    let staff_id = t.user(Role::Staff).id.clone();
    let (st, v) = cand.post(&format!("/api/mail/threads/{shifts}/share"), json!({ "audience": "people", "people": [staff_id, cand_id] })).await;
    assert_eq!(st, 200, "{v}");
    assert_eq!(v["share"]["people"].as_array().unwrap().len(), 1, "never shared with herself: {v}");
    let share = v["id"].as_str().unwrap().to_string();
    let staff = t.as_role(Role::Staff);
    let (_, v) = staff.get("/api/mail/shared").await;
    assert_eq!(v["items"][0]["owner_name"], json!(t.user(Role::Candidate).name), "{v}");
    let (st, v) = staff.get(&format!("/api/mail/shared/{share}")).await;
    assert_eq!(st, 200);
    assert_eq!(v["owner_name"], json!(t.user(Role::Candidate).name));
    assert_eq!(staff.post(&format!("/api/mail/threads/{shifts}/reply"), json!({ "body": "not-hers" })).await.0, 404);
    let (_, v) = cand.get("/api/mail/shared").await;
    assert_eq!(v["items"].as_array().unwrap().len(), 0, "her own share is not 'shared with me'");
    assert!(taken(&out, "not-hers").is_empty());

    // The morning brief covers both.
    let f = hq_mail::facts_for(&t.state, &cand_id, 10).await.unwrap().unwrap();
    assert_eq!(f["unread"], 3, "{f}");
    assert_eq!(f["addresses"].as_array().unwrap().len(), 2);
    assert!(f.to_string().contains("Volunteer shifts") && f.to_string().contains("Forum on Thursday"));
}

#[tokio::test]
async fn an_answer_goes_out_from_the_address_that_got_the_email() {
    let out = servers();
    let t = app().await;
    let cand = t.as_role(Role::Candidate);
    let (_, two) = both(&t, &cand).await;
    let key = key_of(&cand, "Volunteer shifts").await;
    cand.patch(&format!("/api/mail/threads/{key}"), json!({ "needs_reply": true })).await;
    let (_, v) = cand.get(&format!("/api/mail/threads/{key}")).await;
    assert_eq!(v["mailbox_id"], json!(two));
    assert_eq!(v["reply"]["to"], json!(["sam.ortiz@example.org"]), "{v}");
    assert_eq!(v["reply"]["all_to"], json!(["sam.ortiz@example.org", "casey.brooks@example.org"]), "not to herself: {v}");
    assert_eq!(v["reply"]["all_cc"], json!(["dana.w@example.org"]));

    let (st, v) = cand.post(&format!("/api/mail/threads/{key}/reply"), json!({ "body": "Yes: I'll ask zebra-one.\n.\nThanks", "all": true })).await;
    assert_eq!(st, 200, "{v}");
    assert_eq!(v["key"], json!(key));
    assert_eq!(v["practice"], true, "the practice server passes nothing on");
    let got = taken(&out, "zebra-one");
    assert_eq!(got.len(), 1);
    let m = &got[0];
    assert_eq!((m.user.as_str(), m.password.as_str()), (sample::PRACTICE_USER_2, sample::PRACTICE_PASSWORD_2));
    assert_eq!(m.from, sample::PRACTICE_USER_2);
    assert_eq!(m.to, ["sam.ortiz@example.org", "casey.brooks@example.org", "dana.w@example.org"]);
    assert!(m.data.contains(&format!("<{}>", sample::PRACTICE_USER_2)), "{}", m.data);
    assert!(m.data.contains("Subject: Re: Volunteer shifts next week\r\n"), "{}", m.data);
    assert!(m.data.contains("In-Reply-To: <practice-shifts-2@example.org>\r\n"), "{}", m.data);
    let refs = m.data.replace("\r\n ", " ");
    assert!(refs.contains("References: <practice-shifts-1@example.org> <practice-shifts-2@example.org>\r\n"), "{refs}");
    assert!(m.data.contains("Content-Type: text/plain; charset=utf-8"));

    // An answer to that answer names all of it, and still belongs to the same conversation.
    let ours = m.data.lines().find_map(|l| l.strip_prefix("Message-ID: ")).unwrap().to_string();
    let raw = format!("From: sam.ortiz@example.org\r\nSubject: Re: x\r\nMessage-ID: <s3@example.org>\r\nIn-Reply-To: {ours}\r\nReferences: <practice-shifts-1@example.org> <practice-shifts-2@example.org> {ours}\r\n\r\nok");
    assert_eq!(store::thread_key(&two, &store::conversation_of(&hq_mail::text::parse(raw.as_bytes()), "imap:7:30")), key);

    // It is in the conversation, marked as sent, sealed; the flag is gone; a fresh read of the inbox leaves it.
    t.state.db.call(|c| Ok(c.execute("UPDATE mail_accounts SET last_sync_at = NULL", [])?)).await.unwrap();
    hq_mail::sync::queue(&t.state, &two).await.unwrap();
    t.run_jobs().await;
    let (_, v) = cand.get(&format!("/api/mail/threads/{key}")).await;
    let msgs = v["messages"].as_array().unwrap();
    assert_eq!(msgs.len(), 2, "{v}");
    assert_eq!(msgs[0]["sent"], false);
    assert_eq!(msgs[1]["sent"], true);
    assert_eq!(msgs[1]["from_addr"], sample::PRACTICE_USER_2);
    assert_eq!(v["needs_reply"], false);
    let (_, v) = cand.get("/api/mail/threads").await;
    let row = v["items"].as_array().unwrap().iter().find(|i| i["key"] == json!(key)).unwrap().clone();
    assert!(row["snippet"].as_str().unwrap().starts_with("You: Yes"), "{row}");
    assert_eq!(row["from_name"], "Sam Ortiz", "{row}");
    let leaks: i64 = t.conn().query_row("SELECT COUNT(*) FROM mail_messages WHERE CAST(sealed AS TEXT) LIKE '%zebra%'", [], |r| r.get(0)).unwrap();
    assert_eq!(leaks, 0);

    // The activity says an email was sent, not to whom or about what.
    let act: String = t.conn().query_row("SELECT group_concat(summary || coalesce(detail, ''), '|') FROM activity WHERE kind = 'mail.sent'", [], |r| r.get(0)).unwrap();
    assert!(act.contains("sent a") && !act.contains('@') && !act.contains("shifts") && !act.contains("Sam"), "{act}");

    // Only to the sender, from the first address, answering twice.
    let forum = key_of(&cand, "Forum on Thursday").await;
    let (st, v) = cand.post(&format!("/api/mail/threads/{forum}/reply"), json!({ "body": "See you there zebra-two" })).await;
    assert_eq!(st, 200, "{v}");
    let m = taken(&out, "zebra-two").remove(0);
    assert_eq!(m.from, sample::PRACTICE_USER);
    assert_eq!(m.to, ["avery.ellery@example.org"]);
}

#[tokio::test]
async fn a_new_email_and_what_is_refused() {
    let out = servers();
    let t = app().await;
    let cand = t.as_role(Role::Candidate);
    let (one, two) = both(&t, &cand).await;
    let send = |to: &str, subject: &str, body: &str| json!({ "mailbox_id": two, "to": to, "subject": subject, "body": body });

    // Nothing that could add a header or a recipient gets through; the answers are plain words.
    let many = (0..51).map(|i| format!("p{i}@example.org")).collect::<Vec<_>>().join(", ");
    for bad in [
        send("sam@example.org\r\nBcc: evil@example.net", "yak-bad", "x"),
        send("sam@example.org\nevil@example.net", "yak-bad", "x"),
        send("sam@example.org", "yak-bad\r\nBcc: evil@example.net", "x"),
        send("sam@example.org", "yak-bad\nX-Other: 1", "x"),
        send("not an address", "yak-bad", "x"),
        send("", "yak-bad", "x"),
        send("sam@example.org", "yak-bad", "  \n "),
        send(&many, "yak-bad", "x"),
    ] {
        let (st, v) = cand.post("/api/mail/send", bad.clone()).await;
        assert_eq!(st, 422, "{bad} {v}");
    }
    assert!(taken(&out, "yak-bad").is_empty() && taken(&out, "evil@").is_empty());

    let (st, v) = cand.post("/api/mail/send", send("Sam Ortiz <sam@example.org>, kai@example.com", "Hello from yak-new ünïcode", "Hi both,\n\nBcc: this is only text\n")).await;
    assert_eq!(st, 200, "{v}");
    assert_eq!(v["mailbox_id"], json!(two));
    let key = v["key"].as_str().unwrap().to_string();
    let m = out.lock().unwrap().taken.iter().rev().find(|m| m.data.contains("this is only text")).cloned().unwrap();
    assert_eq!(m.to, ["sam@example.org", "kai@example.com"]);
    assert_eq!(m.from, sample::PRACTICE_USER_2);
    let head = m.data.split("\r\n\r\n").next().unwrap().to_string();
    assert!(!head.to_lowercase().contains("bcc") && !head.contains("In-Reply-To"), "{head}");
    let (_, th) = cand.get(&format!("/api/mail/threads/{key}")).await;
    assert_eq!(th["subject"], "Hello from yak-new ünïcode");
    assert_eq!(th["messages"][0]["sent"], true);

    // Their answer names our message, so it lands in the same conversation.
    let id = head.lines().find_map(|l| l.strip_prefix("Message-ID: <")).unwrap().trim_end_matches('>').to_string();
    let p = hq_mail::text::parse(&standin::email("Sam <sam@example.org>", sample::PRACTICE_USER_2, "Re: Hello", "Hi!", "answer@example.org", Some(&id), 0));
    let conv = store::conversation_of(&p, "imap:7:99");
    assert_eq!(store::thread_key(&two, &conv), key);

    // A refused password says so, and nothing is kept as sent.
    t.state.secrets.set(&hq_mail::sync::password_key(&one), "an-old-password").await.unwrap();
    let r = cand.post("/api/mail/send", json!({ "mailbox_id": one, "to": "sam@example.org", "subject": "yak-refused", "body": "x" })).await;
    assert_eq!(r.0, 422, "{}", r.1);
    assert!(r.1.to_string().contains("did not accept the saved password"), "{}", r.1);
    let (_, v) = cand.get("/api/mail/threads?q=yak-refused").await;
    assert_eq!(v["items"].as_array().unwrap().len(), 0);

    // A sending server on this computer or a private network is refused, and so is a plain connection.
    let msg = || lettre_message();
    for (host, tls) in [("127.0.0.1", true), ("10.0.0.5", true), ("localhost", true), ("127.0.0.1", false)] {
        let s = hq_mail::imap::Server { host: host.into(), port: 465, tls };
        let e = smtp::send(&s, "a", "b", msg()).await.unwrap_err();
        assert!(e.to_string().contains("private network"), "{host}: {e}");
    }
}

fn lettre_message() -> lettre::Message {
    lettre::Message::builder().from("a@example.org".parse().unwrap()).to("b@example.org".parse().unwrap()).body(String::from("x")).unwrap()
}

#[tokio::test]
async fn disconnecting_one_address_keeps_the_other() {
    servers();
    let t = app().await;
    let cand = t.as_role(Role::Candidate);
    let (one, two) = both(&t, &cand).await;
    let shifts = key_of(&cand, "Volunteer shifts").await;
    cand.post(&format!("/api/mail/threads/{shifts}/share"), json!({ "audience": "team" })).await;

    // The first one goes (its id is a prefix of the other's): the second keeps its email, share, password and key.
    let (st, _) = cand.delete(&format!("/api/mail/account?mailbox={one}")).await;
    assert_eq!(st, 200);
    assert!(t.state.secrets.get(&hq_mail::sync::password_key(&one)).await.unwrap().is_none());
    assert!(t.state.secrets.get(&store::key_name(&one)).await.unwrap().is_none());
    assert!(t.state.secrets.get(&hq_mail::sync::password_key(&two)).await.unwrap().is_some());
    let (_, v) = cand.get("/api/mail/account").await;
    assert_eq!(v["connected"], true);
    assert_eq!(v["account"]["address"], sample::PRACTICE_USER_2, "{v}");
    let (_, v) = cand.get("/api/mail/threads").await;
    assert_eq!(v["items"].as_array().unwrap().len(), 2);
    let (_, v) = t.as_role(Role::Owner).get("/api/mail/shared").await;
    assert_eq!(v["items"].as_array().unwrap().len(), 1);

    // Connected again it takes the free first place; then the second goes and nothing of it stays.
    let v = connect(&cand, sample::PRACTICE_USER, sample::PRACTICE_PASSWORD).await;
    assert_eq!(v["mailbox_id"], json!(one));
    assert_eq!(cand.delete(&format!("/api/mail/account?mailbox={two}")).await.0, 200);
    for (table, col) in [("mail_messages", "user_id"), ("mail_threads", "user_id"), ("mail_shares", "owner_id"), ("mail_accounts", "user_id")] {
        let n: i64 = t.conn().query_row(&format!("SELECT COUNT(*) FROM {table} WHERE {col} = ?1"), [&two], |r| r.get(0)).unwrap();
        assert_eq!(n, 0, "{table}");
    }
    let n: i64 = t.conn().query_row("SELECT COUNT(*) FROM mail_accounts", [], |r| r.get(0)).unwrap();
    assert_eq!(n, 1);

    // An address that stopped working can be signed in to again and keeps what it has.
    t.conn().execute("UPDATE mail_accounts SET status = 'error', last_error = 'x'", []).unwrap();
    let v = connect(&cand, sample::PRACTICE_USER, sample::PRACTICE_PASSWORD).await;
    assert_eq!(v["mailbox_id"], json!(one));

    // Ten is the most.
    for i in 0..9 {
        t.conn()
            .execute(
                "INSERT INTO mail_accounts (user_id, kind, address, provider, connected_at, sample) VALUES (?1, 'imap', ?2, 'sample', 'x', 1)",
                params![format!("{one}~x{i}"), format!("x{i}@example.org")],
            )
            .unwrap();
    }
    let (st, v) = cand
        .post("/api/mail/account/imap", json!({ "provider": "practice", "address": sample::PRACTICE_USER_2, "password": sample::PRACTICE_PASSWORD_2 }))
        .await;
    assert_eq!(st, 422, "{v}");
    assert!(v.to_string().contains("up to 10"), "{v}");
}

#[tokio::test]
async fn the_sample_mailbox_never_sends() {
    let out = servers();
    let t = app().await;
    sample::seed(&t.state).await.unwrap();
    let cand = t.as_role(Role::Candidate);
    let (_, v) = cand.get("/api/mail/account").await;
    let boxes = v["mailboxes"].as_array().unwrap();
    assert_eq!(boxes.len(), 2, "{v}");
    assert!(boxes.iter().all(|b| b["practice"] == true && b["can_send"] == true));
    let key = key_of(&cand, "Interview request").await;
    let (_, v) = cand.get(&format!("/api/mail/threads/{key}")).await;
    assert_eq!(v["practice"], true);
    let (st, v) = cand.post(&format!("/api/mail/threads/{key}/reply"), json!({ "body": "walrus-sample" })).await;
    assert_eq!(st, 200, "{v}");
    assert_eq!(v["practice"], true);
    let (st, v) = cand.post("/api/mail/send", json!({ "mailbox_id": boxes[1]["id"], "to": "x@example.org", "subject": "Hi", "body": "walrus-sample" })).await;
    assert_eq!((st == 200, v["practice"].clone()), (true, json!(true)), "{v}");
    assert!(taken(&out, "walrus-sample").is_empty());
    let (_, v) = cand.get(&format!("/api/mail/threads/{key}")).await;
    assert_eq!(v["messages"].as_array().unwrap().len(), 2);
    // Seeding again starts over.
    sample::seed(&t.state).await.unwrap();
    let (_, v) = cand.get("/api/mail/threads?q=walrus").await;
    assert_eq!(v["items"].as_array().unwrap().len(), 0);
}
