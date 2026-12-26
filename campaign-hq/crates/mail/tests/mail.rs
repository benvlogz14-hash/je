//! The candidate's email: connecting over IMAP (against the stand-in server), reading, privacy, sharing one thread,
//! to-dos and the schedule from an email, and disconnecting (which wipes the copy here).

use hq_core::prelude::*;
use hq_devkit::test::TestApp;
use hq_mail::{sample, standin, store};

async fn app() -> TestApp {
    hq_devkit::test::app_with(vec![hq_mail::module(), hq_schedule::module()], |cfg| cfg.dev = true).await
}

async fn practice() -> std::net::SocketAddr {
    // One mailbox for every test here, on a thread of its own: each test has its own runtime, and a server started on
    // one of them would stop when that test ends.
    static ADDR: std::sync::OnceLock<std::net::SocketAddr> = std::sync::OnceLock::new();
    *ADDR.get_or_init(|| {
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap().block_on(async move {
                let mb = std::sync::Arc::new(std::sync::Mutex::new(standin::Mailbox { frozen: true, ..sample::practice_mailbox() }));
                tx.send(standin::imap(mb).await.unwrap()).unwrap();
                std::future::pending::<()>().await;
            });
        });
        rx.recv().unwrap()
    })
}

#[tokio::test]
async fn a_connection_that_drops_is_an_error_not_an_empty_inbox() {
    practice().await; // the first mailbox stays the practice one
    let mb = std::sync::Arc::new(std::sync::Mutex::new(sample::practice_mailbox()));
    let addr = standin::imap(mb.clone()).await.unwrap();
    let server = hq_mail::imap::Server { host: addr.ip().to_string(), port: addr.port(), tls: false };
    let since = (time::now_utc() - chrono::Duration::days(30)).date_naive();
    let (tx, _rx) = tokio::sync::mpsc::channel(9);
    let login = hq_mail::imap::Login { server, user: sample::PRACTICE_USER.into(), password: sample::PRACTICE_PASSWORD.into() };
    let want = hq_mail::imap::Want { since, have: Default::default(), limit: 50, quiet: 50, most: 500, max_bytes: 100_000 };
    let read = || hq_mail::imap::fetch(&login, want.clone(), tx.clone());
    assert!(!read().await.unwrap().inbox.present.is_empty());
    // Taken for an empty inbox, this would delete the emails kept here.
    mb.lock().unwrap().drop_on_search = true;
    assert!(read().await.is_err());
}

#[tokio::test]
async fn connect_read_share_and_disconnect() {
    let _addr = practice().await;
    let t = app().await;
    let cand = t.as_role(Role::Candidate);
    let cand_id = t.user(Role::Candidate).id.clone();

    // Not connected yet.
    let (st, v) = cand.get("/api/mail/account").await;
    assert_eq!(st, 200);
    assert_eq!(v["connected"], false);
    assert!(v["presets"].as_array().unwrap().iter().any(|p| p["host"] == "imap.gmail.com" && p["port"] == 993));

    // A wrong password is refused in plain words; nothing is kept.
    let (st, v) = cand
        .post("/api/mail/account/imap", json!({ "provider": "practice", "address": sample::PRACTICE_USER, "password": "wrong" }))
        .await;
    assert_eq!(st, 422, "{v}");
    assert!(v["error"].as_str().unwrap_or(&v.to_string()).contains("app password") || v.to_string().contains("app password"), "{v}");
    assert!(t.state.secrets.get(&format!("mail.{cand_id}.password")).await.unwrap().is_none());

    // A private address is refused when it is not the practice mailbox.
    let (st, _) = cand
        .post("/api/mail/account/imap", json!({ "provider": "other", "host": "127.0.0.1", "port": 1, "address": "a@example.org", "password": "x" }))
        .await;
    assert_eq!(st, 422);

    // Connect for real, read the inbox through the job.
    let (st, v) = cand
        .post("/api/mail/account/imap", json!({ "provider": "practice", "address": sample::PRACTICE_USER, "password": sample::PRACTICE_PASSWORD }))
        .await;
    assert_eq!(st, 200, "{v}");
    t.run_jobs().await;
    let (_, v) = cand.get("/api/mail/account").await;
    assert_eq!(v["account"]["status"], "connected", "{v}");
    assert_eq!(v["unread"], 2, "{v}");
    let (_, v) = cand.get("/api/mail/threads").await;
    let items = v["items"].as_array().unwrap().clone();
    assert_eq!(items.len(), 3, "{v}");
    assert_eq!(items[0]["subject"], "Forum on Thursday: run of show");
    // The HTML email is plain text: no script, style or tags.
    let food = items.iter().find(|i| i["subject"] == "Thank you for volunteering").unwrap();
    let key = food["key"].as_str().unwrap().to_string();
    let (_, th) = cand.get(&format!("/api/mail/threads/{key}")).await;
    let body = th["messages"][0]["body"].as_str().unwrap();
    assert!(body.contains("Thank you for helping on Saturday!"), "{body}");
    assert!(body.contains("our page (https://example.org/photos)"), "{body}");
    assert!(!body.contains('<') && !body.contains("alert") && !body.contains("color:red"), "{body}");

    // A second read adds nothing (the UID is remembered); the server never had anything changed (EXAMINE, PEEK).
    hq_mail::sync::queue(&t.state, &cand_id).await.unwrap();
    t.run_jobs().await;
    let (_, v) = cand.get("/api/mail/threads").await;
    assert_eq!(v["items"].as_array().unwrap().len(), 3);

    // Search, needs-reply and the unread filter.
    let (_, v) = cand.get("/api/mail/threads?q=deadline").await;
    assert_eq!(v["items"].as_array().unwrap().len(), 1);
    let press = v["items"][0]["key"].as_str().unwrap().to_string();
    let (st, _) = cand.patch(&format!("/api/mail/threads/{press}"), json!({ "needs_reply": true })).await;
    assert_eq!(st, 200);
    let (_, v) = cand.get("/api/mail/threads?show=needs_reply").await;
    assert_eq!(v["items"].as_array().unwrap().len(), 1);

    // Privacy: nobody else reads her mail, by any route, owner included.
    for role in [Role::Owner, Role::Admin, Role::Staff, Role::Viewer] {
        let c = t.as_role(role);
        let (_, v) = c.get("/api/mail/threads").await;
        assert!(!v.to_string().contains("Forum"), "{role:?} saw {v}");
        let (st, _) = c.get(&format!("/api/mail/threads/{press}")).await;
        assert!(st == 404 || st == 403, "{role:?} got {st}");
        let (st, _) = c.patch(&format!("/api/mail/threads/{press}"), json!({ "needs_reply": false })).await;
        assert!(st == 404 || st == 403);
        let (st, _) = c.post(&format!("/api/mail/threads/{press}/share"), json!({ "audience": "team" })).await;
        assert!(st == 404 || st == 403);
        let (st, _) = c.post(&format!("/api/mail/threads/{press}/todo"), json!({})).await;
        assert!(st == 404 || st == 403);
        let (_, v) = c.get("/api/mail/account").await;
        assert!(!v.to_string().contains(sample::PRACTICE_USER));
        let (_, v) = c.get("/api/mail/shared").await;
        assert!(!v.to_string().contains("deadline"));
    }
    // And the sealed rows say nothing in the clear.
    let leaks: i64 = t.conn().query_row("SELECT COUNT(*) FROM mail_messages WHERE CAST(sealed AS TEXT) LIKE '%Priya%' OR thread_key LIKE '%press%'", [], |r| r.get(0)).unwrap();
    assert_eq!(leaks, 0);

    // Share one thread with chosen people (Casey on staff), not the team.
    let staff_id = t.user(Role::Staff).id.clone();
    let viewer_id = t.user(Role::Viewer).id.clone();
    let (st, v) = cand
        .post(&format!("/api/mail/threads/{press}/share"), json!({ "audience": "people", "people": [staff_id, viewer_id], "note": "Can someone set up the call?" }))
        .await;
    assert_eq!(st, 200, "{v}");
    let share_id = v["id"].as_str().unwrap().to_string();
    assert_eq!(v["share"]["people"].as_array().unwrap().len(), 1, "the viewer is left out: {v}");
    let staff = t.as_role(Role::Staff);
    let (_, v) = staff.get("/api/mail/shared").await;
    assert_eq!(v["items"].as_array().unwrap().len(), 1, "{v}");
    assert!(v["items"][0]["key"].is_null(), "the thread key is not handed out");
    let (st, v) = staff.get(&format!("/api/mail/shared/{share_id}")).await;
    assert_eq!(st, 200);
    assert!(v["messages"][0]["body"].as_str().unwrap().contains("Friday at noon"));
    // Staff still can't open anything else of hers, nor the shared thread through her own routes.
    let (st, _) = staff.get(&format!("/api/mail/threads/{press}")).await;
    assert_eq!(st, 404);
    let (st, _) = staff.get(&format!("/api/mail/threads/{key}")).await;
    assert_eq!(st, 404);
    // The owner was not chosen, so sees nothing.
    let (st, _) = t.as_role(Role::Owner).get(&format!("/api/mail/shared/{share_id}")).await;
    assert_eq!(st, 404);
    let (st, _) = t.as_role(Role::Viewer).get(&format!("/api/mail/shared/{share_id}")).await;
    assert!(st == 404 || st == 403);
    // Only she can unshare.
    let (st, _) = staff.delete(&format!("/api/mail/threads/{press}/share")).await;
    assert_eq!(st, 404);

    // To the team: now the owner sees it too.
    let (st, _) = cand.post(&format!("/api/mail/threads/{press}/share"), json!({ "audience": "team" })).await;
    assert_eq!(st, 200);
    let (st, _) = t.as_role(Role::Owner).get(&format!("/api/mail/shared/{share_id}")).await;
    assert_eq!(st, 200);
    let (st, _) = t.as_role(Role::Viewer).get(&format!("/api/mail/shared/{share_id}")).await;
    assert!(st == 404 || st == 403, "viewers never see shared email");
    // Unshare: gone for everyone.
    let (st, _) = cand.delete(&format!("/api/mail/threads/{press}/share")).await;
    assert_eq!(st, 200);
    let (st, _) = staff.get(&format!("/api/mail/shared/{share_id}")).await;
    assert_eq!(st, 404);
    let (_, v) = staff.get("/api/mail/shared").await;
    assert_eq!(v["items"].as_array().unwrap().len(), 0);

    // A to-do and a block on the schedule from an email.
    let (st, v) = cand.post(&format!("/api/mail/threads/{press}/todo"), json!({})).await;
    assert_eq!(st, 200, "{v}");
    let title: String = t.conn().query_row("SELECT title FROM tasks WHERE id = ?1", [v["id"].as_str().unwrap()], |r| r.get(0)).unwrap();
    assert_eq!(title, "Reply to Priya Natarajan: Interview request: transit story");
    let today = time::today(time::tz(&t.state));
    let (st, v) = cand.post(&format!("/api/mail/threads/{press}/schedule"), json!({ "date": today, "start_time": "15:00", "minutes": 15, "title": "Call the reporter" })).await;
    assert_eq!(st, 200, "{v}");
    let (st, v2) = cand.post(&format!("/api/mail/threads/{press}/schedule"), json!({ "date": today, "start_time": "16:00" })).await;
    assert_eq!(st, 200);
    assert_eq!(v["id"], v2["id"], "the same email moves its block");
    assert_eq!(v2["new"], false);

    // Disconnect wipes everything: rows, shares, the password and the key.
    cand.post(&format!("/api/mail/threads/{press}/share"), json!({ "audience": "team" })).await;
    let (st, _) = cand.delete("/api/mail/account").await;
    assert_eq!(st, 200);
    let c = t.conn();
    for table in ["mail_messages", "mail_threads", "mail_shares", "mail_accounts"] {
        let col = if table == "mail_shares" { "owner_id" } else { "user_id" };
        let n: i64 = c.query_row(&format!("SELECT COUNT(*) FROM {table} WHERE {col} = ?1"), [&cand_id], |r| r.get(0)).unwrap();
        assert_eq!(n, 0, "{table}");
    }
    assert!(t.state.secrets.get(&format!("mail.{cand_id}.password")).await.unwrap().is_none());
    assert!(t.state.secrets.get(&store::key_name(&cand_id)).await.unwrap().is_none());
    let (_, v) = cand.get("/api/mail/threads").await;
    assert_eq!(v["items"].as_array().unwrap().len(), 0);
}

#[tokio::test]
async fn each_person_has_their_own_mailbox_and_viewers_have_none() {
    let _addr = practice().await;
    let t = app().await;
    // Staff connects the same practice mailbox: they see their own copy; the candidate's stays empty.
    let staff = t.as_role(Role::Staff);
    let (st, _) = staff
        .post("/api/mail/account/imap", json!({ "provider": "practice", "address": sample::PRACTICE_USER, "password": sample::PRACTICE_PASSWORD }))
        .await;
    assert_eq!(st, 200);
    t.run_jobs().await;
    let (_, v) = staff.get("/api/mail/threads").await;
    assert_eq!(v["items"].as_array().unwrap().len(), 3);
    let (_, v) = t.as_role(Role::Candidate).get("/api/mail/threads").await;
    assert_eq!(v["items"].as_array().unwrap().len(), 0);
    // A sealed row moved to someone else's mailbox does not open.
    let staff_id = t.user(Role::Staff).id.clone();
    let cand_id = t.user(Role::Candidate).id.clone();
    t.conn().execute("UPDATE mail_messages SET user_id = ?1 WHERE user_id = ?2", params![cand_id, staff_id]).unwrap();
    hq_mail::store::key(&t.state, &cand_id).await.unwrap();
    let (_, v) = t.as_role(Role::Candidate).get("/api/mail/threads").await;
    assert_eq!(v["items"].as_array().unwrap().len(), 0, "{v}");
    // Viewers can't connect or read email at all.
    let (st, _) = t.as_role(Role::Viewer).get("/api/mail/account").await;
    assert_eq!(st, 403);
    let (st, _) = t.as_role(Role::Viewer).post("/api/mail/account/imap", json!({ "provider": "practice", "address": "a@example.org", "password": "x" })).await;
    assert_eq!(st, 403);
}

#[tokio::test]
async fn the_sample_mailbox_is_private_and_two_threads_are_shared() {
    let t = app().await;
    let n = sample::seed(&t.state).await.unwrap();
    assert!(n >= 24, "{n}");
    let cand = t.as_role(Role::Candidate);
    let (_, v) = cand.get("/api/mail/threads").await;
    assert!(v["items"].as_array().unwrap().len() >= 20, "{v}");
    let (_, v) = cand.get("/api/mail/threads?show=needs_reply").await;
    assert!(v["items"].as_array().unwrap().len() >= 5);
    let (_, v) = t.as_role(Role::Staff).get("/api/mail/shared").await;
    assert_eq!(v["items"].as_array().unwrap().len(), 2, "{v}");
    let (_, v) = t.as_role(Role::Owner).get("/api/mail/threads").await;
    assert_eq!(v["items"].as_array().unwrap().len(), 0);
    let facts = hq_mail::facts_for(&t.state, &t.user(Role::Candidate).id, 5).await.unwrap().unwrap();
    assert!(facts["needs_reply"].as_u64().unwrap() >= 5, "{facts}");
    assert!(hq_mail::facts_for(&t.state, &t.user(Role::Owner).id, 5).await.unwrap().is_none());
    // Seeding again replaces it (no doubles).
    sample::seed(&t.state).await.unwrap();
    let (_, v2) = t.as_role(Role::Staff).get("/api/mail/shared").await;
    assert_eq!(v2["items"].as_array().unwrap().len(), 2);
}

#[tokio::test]
async fn unsent_words_are_kept_for_their_writer_only_and_nobody_turned_off_is_read() {
    practice().await;
    let t = app().await;
    let staff = t.as_role(Role::Staff);
    let staff_id = t.user(Role::Staff).id.clone();
    let owner = t.as_role(Role::Owner);
    let (st, v) = staff.put("/api/mail/drafts/new", json!({ "to": "a@example.org", "subject": "Hello", "body": "half a thought" })).await;
    assert_eq!(st, 200, "{v}");
    let (_, v) = staff.get("/api/mail/drafts/new").await;
    assert_eq!(v["draft"]["body"], "half a thought");
    // Sealed where it lies, and nobody else (the owner included) is given it.
    let kept: Vec<u8> = t.state.db.call(|c| Ok(c.query_row("SELECT sealed FROM mail_drafts", [], |r| r.get(0))?)).await.unwrap();
    assert!(!String::from_utf8_lossy(&kept).contains("half a thought"));
    assert_eq!(owner.get("/api/mail/drafts/new").await.1["draft"], Value::Null);
    assert_eq!(t.as_role(Role::Viewer).get("/api/mail/drafts/new").await.0, 403);
    // Only a file attached so far: its name is kept, so the person is told to attach it again.
    staff.put("/api/mail/drafts/new", json!({ "files": ["Turf list.pdf"] })).await;
    assert_eq!(staff.get("/api/mail/drafts/new").await.1["draft"]["files"][0], "Turf list.pdf");
    // Emptied: nothing is kept.
    staff.put("/api/mail/drafts/new", json!({ "body": "  " })).await;
    assert_eq!(staff.get("/api/mail/drafts/new").await.1["draft"], Value::Null);

    // Access turned off: their mailbox is no longer read. Removed: it is wiped.
    let (st, v) = staff
        .post("/api/mail/account/imap", json!({ "provider": "practice", "address": sample::PRACTICE_USER, "password": sample::PRACTICE_PASSWORD }))
        .await;
    assert_eq!(st, 200, "{v}");
    t.run_jobs().await;
    let off = staff_id.clone();
    t.state.db.call(move |c| Ok(c.execute("UPDATE users SET disabled_at = ?2 WHERE id = ?1", params![off, time::now()])?)).await.unwrap();
    t.state.db.call(|c| Ok(c.execute("UPDATE mail_accounts SET next_sync_at = NULL", [])?)).await.unwrap();
    assert_eq!(hq_mail::sync::tick(&t.state).await.unwrap(), 0);
    let gone = staff_id.clone();
    t.state.db.call(move |c| Ok(c.execute("DELETE FROM users WHERE id = ?1", [gone])?)).await.unwrap();
    hq_mail::sync::tick(&t.state).await.unwrap();
    let left: i64 = t.state.db.call(|c| Ok(c.query_row("SELECT (SELECT COUNT(*) FROM mail_accounts) + (SELECT COUNT(*) FROM mail_messages)", [], |r| r.get(0))?)).await.unwrap();
    assert_eq!(left, 0);
    assert!(t.state.secrets.get(&format!("mail.{staff_id}.password")).await.unwrap().is_none());
}
