//! Everything a person would otherwise open their mailbox for: attachments, read and unread, Archive, Delete and Undo,
//! the Sent folder, searching old email, forwarding. Against the stand-in servers, which keep every change.

use std::sync::{Arc, Mutex};

use axum::http::Method;
use base64::Engine;
use hq_core::prelude::*;
use hq_devkit::test::{Client, TestApp};
use hq_mail::change::{self, Dest, Spot};
use hq_mail::imap::{Login, Place, Server};
use hq_mail::standin::{self, Mailbox, Person, Shared, SharedOutbox, StandinMail};
use hq_mail::{sample, store, sync};

const PW: &str = "practice-password";

fn now() -> i64 {
    time::now_utc().timestamp()
}

fn b64(b: &[u8]) -> String {
    base64::engine::general_purpose::STANDARD.encode(b)
}

/// One pair of live servers for every test here; each test has its own addresses on it.
fn servers() -> (Shared, SharedOutbox) {
    static S: std::sync::OnceLock<(Shared, SharedOutbox)> = std::sync::OnceLock::new();
    S.get_or_init(|| {
        let mb: Shared = Arc::new(Mutex::new(Mailbox::default()));
        let out: SharedOutbox = Arc::default();
        out.lock().unwrap().sent_into = Some(mb.clone());
        let (tx, rx) = std::sync::mpsc::channel();
        let (m2, o2) = (mb.clone(), out.clone());
        std::thread::spawn(move || {
            tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap().block_on(async move {
                standin::imap(m2).await.unwrap();
                standin::smtp(o2).await.unwrap();
                tx.send(()).unwrap();
                std::future::pending::<()>().await;
            });
        });
        rx.recv().unwrap();
        (mb, out)
    })
    .clone()
}

fn letter(to: &str, subject: &str, id: &str) -> Vec<u8> {
    standin::email("Sam Rivera <sam@example.org>", to, subject, "Hello from Sam.", id, None, now() - 3600)
}

fn mail(uid: u32, raw: Vec<u8>) -> StandinMail {
    StandinMail { uid, at: now() - 3600, raw, ..Default::default() }
}

/// An address on the server with these emails, connected to the candidate.
async fn with(user: &str, inbox: Vec<StandinMail>) -> (TestApp, Client, Shared, SharedOutbox) {
    let (mb, out) = servers();
    mb.lock().unwrap().people.push(Person::gmail(user, PW, inbox));
    out.lock().unwrap().accept.push((user.into(), PW.into()));
    let t = hq_devkit::test::app_with(vec![hq_mail::module(), hq_schedule::module()], |cfg| cfg.dev = true).await;
    let c = t.as_role(Role::Candidate);
    connect(&c, user).await;
    t.run_jobs().await;
    (t, c, mb, out)
}

async fn connect(c: &Client, user: &str) -> String {
    let (st, v) = c.post("/api/mail/account/imap", json!({ "provider": "practice", "address": user, "password": PW })).await;
    assert_eq!(st, 200, "{v}");
    v["mailbox_id"].as_str().unwrap().into()
}

async fn check(t: &TestApp, c: &Client) {
    let id = t.user(Role::Candidate).id.clone();
    for a in sync::accounts(&t.state, &id).await.unwrap() {
        sync::queue(&t.state, &a.user_id).await.unwrap();
    }
    t.run_jobs().await;
    let (_, v) = c.get("/api/mail/account").await;
    assert_eq!(v["mailboxes"][0]["last_error"], json!(null), "{v}");
}

async fn list(c: &Client, q: &str) -> Vec<Value> {
    let (st, v) = c.get(&format!("/api/mail/threads{q}")).await;
    assert_eq!(st, 200, "{v}");
    v["items"].as_array().unwrap().clone()
}

async fn key(c: &Client, subject: &str) -> String {
    let l = list(c, "").await;
    l.iter().find(|i| i["subject"].as_str().unwrap().contains(subject)).unwrap_or_else(|| panic!("no {subject}: {l:?}"))["key"].as_str().unwrap().into()
}

fn ids_in(mb: &Shared, user: &str, folder: &str) -> Vec<String> {
    let mut m = mb.lock().unwrap();
    m.person(user)
        .folder(folder)
        .mails
        .iter()
        .map(|x| {
            let s = String::from_utf8_lossy(&x.raw).to_string();
            s.split("Message-ID: <").nth(1).unwrap_or("").split('>').next().unwrap_or("").to_string()
        })
        .collect()
}

fn sql(t: &TestApp, q: &str) -> i64 {
    t.conn().query_row(q, [], |r| r.get(0)).unwrap()
}

#[tokio::test]
async fn attachments_are_listed_opened_and_only_by_their_owner() {
    let me = "files@example.org";
    let big = vec![b'x'; 400_000];
    let svg: &[u8] = b"<svg xmlns='http://www.w3.org/2000/svg' onload='alert(1)'/>";
    let one = standin::email_with("Sam <sam@example.org>", me, "Three files", "See attached.", "f1@example.org", None, now() - 60,
        &[("Plan.pdf", "application/pdf", sample::PDF), ("Map.png", "image/png", sample::PNG), ("Logo.svg", "image/svg+xml", svg), ("Setup.exe", "application/octet-stream", b"MZ")]);
    // Bigger than what a read keeps: the list is only known after reading it whole.
    let two = standin::email_with("Sam <sam@example.org>", me, "A big one", "Big.", "f2@example.org", None, now() - 90, &[("Big.bin", "application/octet-stream", &big), ("After.txt", "text/plain", b"after")]);
    let (t, c, _mb, _) = with(me, vec![mail(1, one), mail(2, two)]).await;

    let k = key(&c, "Three files").await;
    let (_, v) = c.get(&format!("/api/mail/threads/{k}")).await;
    let m = &v["messages"][0];
    assert_eq!(m["files_known"], true);
    let f = m["files"].as_array().unwrap();
    assert_eq!(f.iter().map(|f| f["name"].as_str().unwrap()).collect::<Vec<_>>(), ["Plan.pdf", "Map.png", "Logo.svg", "Setup.exe"]);
    assert_eq!(f[0]["mime"], "application/pdf");
    assert_eq!(f[0]["size"], json!(sample::PDF.len()));
    let base = format!("/api/mail/messages/{}/files", m["id"].as_str().unwrap());

    let r = c.send(Method::GET, &format!("{base}/0"), None).await;
    assert_eq!(r.status, 200);
    assert_eq!(r.body, sample::PDF);
    assert!(r.header("content-disposition").unwrap().starts_with("attachment"));
    assert_eq!(r.header("content-type").unwrap(), "application/octet-stream");
    assert_eq!(r.header("x-content-type-options").unwrap(), "nosniff");
    assert!(r.header("content-security-policy").unwrap().contains("sandbox"));
    // A picture can be shown; a drawing with code in it cannot, and a program is not handed over.
    let r = c.send(Method::GET, &format!("{base}/1?view=1"), None).await;
    assert_eq!((r.status.as_u16(), r.header("content-type").unwrap()), (200, "image/png".into()));
    assert_eq!(c.send(Method::GET, &format!("{base}/2?view=1"), None).await.status, 422);
    let r = c.send(Method::GET, &format!("{base}/2"), None).await;
    assert_eq!(r.header("content-type").unwrap(), "application/octet-stream");
    assert_eq!(c.get(&format!("{base}/3")).await.0, 422);
    assert_eq!(c.get(&format!("{base}/9")).await.0, 404);
    for role in [Role::Owner, Role::Admin, Role::Staff] {
        let o = t.as_role(role);
        assert_eq!(o.get(&format!("{base}/0")).await.0, 404, "{role:?}");
        assert_eq!(o.get(&base).await.0, 404, "{role:?}");
    }
    assert_eq!(t.as_role(Role::Viewer).get(&format!("{base}/0")).await.0, 403);

    // Shared: the names, never the files.
    let staff = t.user(Role::Staff).id.clone();
    let (_, v) = c.post(&format!("/api/mail/threads/{k}/share"), json!({ "audience": "people", "people": [staff] })).await;
    let (_, v) = t.as_role(Role::Staff).get(&format!("/api/mail/shared/{}", v["id"].as_str().unwrap())).await;
    assert_eq!(v["messages"][0]["files"][0]["name"], "Plan.pdf");
    assert_eq!(t.as_role(Role::Staff).get(&format!("{base}/0")).await.0, 404);

    let k = key(&c, "A big one").await;
    let (_, v) = c.get(&format!("/api/mail/threads/{k}")).await;
    assert_eq!(v["messages"][0]["files_known"], false, "{v}");
    let base = format!("/api/mail/messages/{}/files", v["messages"][0]["id"].as_str().unwrap());
    let (_, v) = c.get(&base).await;
    assert_eq!(v["items"].as_array().unwrap().len(), 2, "{v}");
    assert_eq!(v["items"][0]["size"], 400_000);
    assert_eq!(c.send(Method::GET, &format!("{base}/1"), None).await.body, b"after");
    let (_, v) = c.get(&format!("/api/mail/threads/{k}")).await;
    assert_eq!(v["messages"][0]["files_known"], true);
}

#[tokio::test]
async fn read_unread_delete_archive_and_undo_reach_the_mailbox() {
    let me = "moves@example.org";
    let (t, c, mb, _) = with(me, (1..=4).map(|n| mail(n, letter(me, &format!("Email {n}"), &format!("m{n}@example.org")))).collect()).await;
    let unread = || async { c.get("/api/mail/account").await.1["unread"].as_i64().unwrap() };
    let seen = |n: u32| mb.lock().unwrap().person(me).folder("INBOX").mails.iter().find(|m| m.uid == n).unwrap().seen;
    assert_eq!(unread().await, 4);

    // Reading in the background marked nothing.
    assert!((1..=4).all(|n| !seen(n)));

    let one = key(&c, "Email 1").await;
    c.get(&format!("/api/mail/threads/{one}")).await;
    for _ in 0..100 {
        if seen(1) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(seen(1), "opening it marked it read in the mailbox");
    assert!(!seen(2));
    check(&t, &c).await;
    assert_eq!(unread().await, 3);
    let (st, v) = c.patch(&format!("/api/mail/threads/{one}"), json!({ "unread": true })).await;
    assert_eq!(st, 200, "{v}");
    assert!(!seen(1));
    check(&t, &c).await;
    assert_eq!(unread().await, 4);

    // Delete: in the Trash, nowhere else, still there after the next check, and back with Undo.
    let two = key(&c, "Email 2").await;
    for role in [Role::Owner, Role::Staff] {
        for what in ["delete", "archive"] {
            assert_eq!(t.as_role(role).post(&format!("/api/mail/threads/{two}/{what}"), json!({})).await.0, 404);
        }
    }
    assert_eq!(ids_in(&mb, me, "Trash").len(), 0);
    let (st, v) = c.post(&format!("/api/mail/threads/{two}/delete"), json!({})).await;
    assert_eq!(st, 200, "{v}");
    assert_eq!(ids_in(&mb, me, "Trash"), ["m2@example.org"]);
    assert!(!ids_in(&mb, me, "INBOX").contains(&"m2@example.org".into()));
    assert_eq!(list(&c, "").await.len(), 3);
    check(&t, &c).await;
    assert_eq!(list(&c, "").await.len(), 3);
    let undo = json!({ "undo": v["undo"] });
    assert_eq!(t.as_role(Role::Owner).post("/api/mail/undo", undo.clone()).await.0, 422, "an Undo is the person's own");
    let (st, v) = c.post("/api/mail/undo", undo.clone()).await;
    assert_eq!(st, 200, "{v}");
    assert_eq!(v["key"], json!(two));
    assert!(ids_in(&mb, me, "Trash").is_empty());
    assert_eq!(list(&c, "").await.len(), 4);
    check(&t, &c).await;
    assert_eq!(list(&c, "").await.len(), 4, "not twice after the next check");
    assert_eq!(sql(&t, "SELECT COUNT(*) FROM mail_messages"), 4);
    assert_eq!(c.post("/api/mail/undo", undo).await.0, 422, "only once");

    // Archive: out of the inbox, kept in All Mail.
    let three = key(&c, "Email 3").await;
    let (st, v) = c.post(&format!("/api/mail/threads/{three}/archive"), json!({})).await;
    assert_eq!(st, 200, "{v}");
    assert!(!ids_in(&mb, me, "INBOX").contains(&"m3@example.org".into()));
    assert!(ids_in(&mb, me, "All Mail").contains(&"m3@example.org".into()));
    assert!(ids_in(&mb, me, "Trash").is_empty());
    assert_eq!(list(&c, "").await.len(), 3);
    assert_eq!(c.post("/api/mail/undo", json!({ "undo": v["undo"] })).await.0, 200);
    check(&t, &c).await;
    assert_eq!(list(&c, "").await.len(), 4);
    assert!(ids_in(&mb, me, "INBOX").contains(&"m3@example.org".into()));

    // Straight after an Undo, with no check in between, the next press reaches the mailbox too.
    for what in ["delete", "archive"] {
        let two = key(&c, "Email 2").await;
        let (st, v) = c.post(&format!("/api/mail/threads/{two}/{what}"), json!({})).await;
        assert_eq!(st, 200, "{v}");
        assert!(!ids_in(&mb, me, "INBOX").contains(&"m2@example.org".into()), "{what}");
        assert_eq!(c.post("/api/mail/undo", json!({ "undo": v["undo"] })).await.0, 200);
    }
}

#[tokio::test]
async fn answers_written_elsewhere_show_up_once_and_clear_needs_a_reply() {
    let me = "sent@example.org";
    let (t, c, mb, out) = with(me, vec![mail(1, letter(me, "A question", "q1@example.org")), mail(2, letter(me, "Another one", "q2@example.org"))]).await;
    let q = key(&c, "A question").await;
    c.patch(&format!("/api/mail/threads/{q}"), json!({ "needs_reply": true })).await;
    assert_eq!(c.get("/api/mail/account").await.1["needs_reply"], 1);
    // Answered in Gmail itself.
    mb.lock().unwrap().person(me).put("Sent", standin::email(me, "sam@example.org", "Re: A question", "Yes, from my phone.", "a1@example.org", Some("q1@example.org"), now()), now(), true);
    check(&t, &c).await;
    let (_, v) = c.get(&format!("/api/mail/threads/{q}")).await;
    assert_eq!(v["messages"].as_array().unwrap().len(), 2, "{v}");
    assert_eq!(v["messages"][1]["sent"], true);
    assert_eq!(v["needs_reply"], false);
    assert_eq!(c.get("/api/mail/account").await.1["needs_reply"], 0);

    // Sent from here, with a file: once in the conversation before and after the Sent folder is read.
    let k = key(&c, "Another one").await;
    let (st, v) = c.post(&format!("/api/mail/threads/{k}/reply"), json!({ "body": "Here it is.", "files": [{ "name": "Letter é.pdf", "data": b64(sample::PDF) }] })).await;
    assert_eq!(st, 200, "{v}");
    let taken = out.lock().unwrap().taken.iter().find(|t| t.data.contains("Here it is.")).cloned().unwrap();
    assert!(taken.data.contains("multipart/mixed") && taken.data.contains("application/pdf"), "{}", taken.data);
    for _ in 0..2 {
        let (_, v) = c.get(&format!("/api/mail/threads/{k}")).await;
        let m = v["messages"].as_array().unwrap();
        assert_eq!(m.len(), 2, "{v}");
        assert_eq!(m[1]["files"][0]["name"], "Letter é.pdf");
        check(&t, &c).await;
    }
    assert_eq!(sql(&t, "SELECT COUNT(*) FROM mail_messages WHERE external_id LIKE 'sent:%'"), 0);
    let (_, v) = c.get(&format!("/api/mail/threads/{k}")).await;
    let id = v["messages"][1]["id"].as_str().unwrap();
    assert_eq!(c.send(Method::GET, &format!("/api/mail/messages/{id}/files/0"), None).await.body, sample::PDF);

    // Only written, never answered: not in the inbox, but under Sent.
    let before = list(&c, "").await.len();
    let mbid = v["mailbox_id"].clone();
    c.post("/api/mail/send", json!({ "mailbox_id": mbid, "to": "kai@example.org", "subject": "First words", "body": "Hi Kai" })).await;
    check(&t, &c).await;
    assert_eq!(list(&c, "").await.len(), before);
    assert_eq!(list(&c, "?show=sent").await.len(), 3);
    let (_, v) = c.get("/api/mail/contacts").await;
    let who: Vec<&str> = v["items"].as_array().unwrap().iter().map(|i| i["address"].as_str().unwrap()).collect();
    assert!(who.contains(&"kai@example.org") && who.contains(&"sam@example.org") && !who.contains(&me), "{v}");
    assert_eq!(t.as_role(Role::Owner).get("/api/mail/contacts").await.1["items"], json!([]));
}

#[tokio::test]
async fn old_email_is_found_on_the_server_opened_and_answered() {
    let me = "search@example.org";
    let (t, c, mb, out) = with(me, vec![mail(1, letter(me, "Recent garden news", "r1@example.org"))]).await;
    let old = now() - 300 * 86_400;
    mb.lock().unwrap().person(me).put("All Mail", standin::email("Lee <lee@example.org>", me, "Garden party", "Bring the cake.", "old1@example.org", None, old), old, false);
    assert_eq!(list(&c, "?q=cake").await.len(), 0);
    let (st, v) = c.post("/api/mail/search", json!({ "q": "garden" })).await;
    assert_eq!(st, 200, "{v}");
    assert_eq!(v["items"].as_array().unwrap().len(), 2, "the one already here is not kept twice: {v}");
    assert_eq!(v["failed"], json!([]));
    let k = v["items"][1]["key"].as_str().unwrap().to_string();
    assert_eq!(v["items"][1]["subject"], "Garden party");
    let (st, v) = c.get(&format!("/api/mail/threads/{k}")).await;
    assert_eq!((st.as_u16(), v["messages"][0]["body"].as_str().unwrap().trim()), (200, "Bring the cake."));
    assert_eq!(c.post(&format!("/api/mail/threads/{k}/reply"), json!({ "body": "Late, but thank you!" })).await.0, 200);
    assert!(out.lock().unwrap().taken.iter().any(|t| t.data.contains("Late, but") && t.to.iter().any(|a| a.contains("lee@example.org"))));
    assert_eq!(list(&c, "").await.len(), 1, "old email does not fill the inbox");
    assert_eq!(c.get("/api/mail/account").await.1["unread"], 1);
    check(&t, &c).await;
    assert_eq!(c.get(&format!("/api/mail/threads/{k}")).await.0, 200, "still there after a check");
    assert_eq!(t.as_role(Role::Owner).get(&format!("/api/mail/threads/{k}")).await.0, 404);

    // Words cannot become a command.
    let n = mb.lock().unwrap().log.len();
    let (st, _) = c.post("/api/mail/search", json!({ "q": "x\"\r\nA9 UID STORE 1 +FLAGS (\\Deleted)" })).await;
    assert_eq!(st, 200);
    let log = mb.lock().unwrap().log[n..].to_vec();
    assert!(!log.iter().any(|l| l.starts_with("A9")), "{log:?}");
    assert!(log.iter().any(|l| l.contains(r#"X-GM-RAW "x\" "#)), "{log:?}");
    assert!(hq_mail::imap::quoted("a\nb").is_err());
    assert_eq!(c.post("/api/mail/search", json!({ "q": " " })).await.0, 422);
}

#[tokio::test]
async fn forwarding_and_what_cannot_be_sent() {
    let me = "forward@example.org";
    let raw = standin::email_with("Sam <sam@example.org>", me, "The proof", "Have a look.", "p1@example.org", None, now() - 60, &[("Proof.pdf", "application/pdf", sample::PDF), ("Map.png", "image/png", sample::PNG)]);
    let (t, c, _, out) = with(me, vec![mail(1, raw)]).await;
    let (_, v) = c.get(&format!("/api/mail/threads/{}", key(&c, "The proof").await)).await;
    let (mid, mbid) = (v["messages"][0]["id"].clone(), v["mailbox_id"].clone());
    let fw = json!({ "mailbox_id": mbid, "to": "kai@example.org", "cc": "ana@example.org", "subject": "Fwd: The proof", "body": "For you.", "forward_of": mid, "keep": [0] });
    let (st, v) = c.post("/api/mail/send", fw.clone()).await;
    assert_eq!(st, 200, "{v}");
    let got = out.lock().unwrap().taken.iter().find(|t| t.data.contains("Fwd: The proof")).cloned().unwrap();
    assert!(got.data.contains("Forwarded message") && got.data.contains("Have a look.") && got.data.contains("Proof.pdf") && !got.data.contains("Map.png"), "{}", got.data);
    assert_eq!(got.to.len(), 2);

    let sent = || out.lock().unwrap().taken.iter().filter(|t| t.from.contains(me)).count();
    let n = sent();
    let post = |files: Value| json!({ "mailbox_id": mbid, "to": "kai@example.org", "subject": "s", "body": "b", "files": files });
    let (st, v) = c.post("/api/mail/send", post(json!([{ "name": "big.zip", "data": b64(&vec![7u8; 19_000_000]) }]))).await;
    assert_eq!(st, 422);
    assert!(v["error"]["message"].as_str().unwrap_or(&v.to_string()).contains("18 MB"), "{v}");
    assert_eq!(c.post("/api/mail/send", post(json!([{ "name": "a.exe", "data": b64(b"MZ") }]))).await.0, 422);
    assert_eq!(c.post("/api/mail/send", post(json!([{ "name": "a.txt", "data": "***" }]))).await.0, 422);
    assert_eq!(c.post("/api/mail/send", post(json!((0..21).map(|i| json!({ "name": format!("{i}.txt"), "data": b64(b"x") })).collect::<Vec<_>>()))).await.0, 422);
    assert_eq!(c.post("/api/mail/send", json!({ "mailbox_id": mbid, "to": "kai@example.org", "subject": "s\r\nBcc: x@example.net", "body": "b" })).await.0, 422);
    assert_eq!(c.post("/api/mail/send", json!({ "mailbox_id": mbid, "to": "kai@example.org", "cc": "a@b.org\r\nBcc: x@example.net", "body": "b" })).await.0, 422);
    assert_eq!(sent(), n, "nothing went out");
    // A name cannot add a header.
    c.post("/api/mail/send", post(json!([{ "name": "a\"\r\nX-Evil: 1\r\n.txt", "data": b64(b"x") }]))).await;
    assert!(!out.lock().unwrap().taken.iter().any(|t| t.data.lines().any(|l| l.starts_with("X-Evil"))));

    // Someone else cannot forward this email from their own mailbox.
    let (m2, o2) = servers();
    m2.lock().unwrap().people.push(Person::gmail("thief@example.org", PW, vec![]));
    o2.lock().unwrap().accept.push(("thief@example.org".into(), PW.into()));
    let owner = t.as_role(Role::Owner);
    let theirs = connect(&owner, "thief@example.org").await;
    let mut steal = fw;
    steal["mailbox_id"] = json!(theirs);
    assert_eq!(owner.post("/api/mail/send", steal).await.0, 404);
}

#[tokio::test]
async fn one_broken_address_never_stops_the_others_and_each_has_a_name() {
    let (a, b) = ("works@example.org", "breaks@example.org");
    let (t, c, mb, _) = with(a, vec![mail(1, letter(a, "Works one", "w1@example.org"))]).await;
    mb.lock().unwrap().people.push(Person::gmail(b, PW, vec![mail(1, letter(b, "Breaks one", "b1@example.org"))]));
    let id_b = connect(&c, b).await;
    t.run_jobs().await;
    assert_eq!(list(&c, "").await.len(), 2);

    assert_eq!(c.patch(&format!("/api/mail/account?mailbox={id_b}"), json!({ "label": " Home\r\n " })).await.1["label"], "Home");
    assert_eq!(t.as_role(Role::Owner).patch(&format!("/api/mail/account?mailbox={id_b}"), json!({ "label": "x" })).await.0, 404);

    mb.lock().unwrap().person(b).password = "changed".into();
    mb.lock().unwrap().person(a).put("INBOX", letter(a, "Works two", "w2@example.org"), now(), false);
    for x in sync::accounts(&t.state, &t.user(Role::Candidate).id).await.unwrap() {
        sync::queue(&t.state, &x.user_id).await.unwrap();
    }
    t.run_jobs().await;
    let (_, v) = c.get("/api/mail/account").await;
    assert_eq!((&v["mailboxes"][0]["status"], &v["mailboxes"][1]["status"]), (&json!("connected"), &json!("error")), "{v}");
    assert_eq!(v["mailboxes"][1]["label"], "Home");
    assert_eq!(list(&c, "").await.len(), 3);
    let (_, v) = c.post("/api/mail/search", json!({ "q": "Works" })).await;
    assert_eq!(v["failed"], json!([b]), "{v}");
    assert_eq!(v["items"].as_array().unwrap().len(), 2);
    assert_eq!(c.post("/api/mail/account/sync?quiet=1", json!({})).await.0, 200);
    assert_eq!(c.post("/api/mail/account/sync?quiet=1", json!({})).await.0, 200, "asking by itself is never an error");
}

#[tokio::test]
async fn someone_with_the_app_open_is_checked_every_minute() {
    let me = "minute@example.org";
    let (t, c, _, _) = with(me, vec![mail(1, letter(me, "Hello", "h1@example.org"))]).await;
    let ago = |s: i64| time::fmt(time::now_utc() - chrono::Duration::seconds(s));
    t.conn().execute("UPDATE mail_accounts SET last_sync_at = ?1", [ago(70)]).unwrap();
    assert_eq!(sync::tick(&t.state).await.unwrap(), 0, "nobody is here");
    // A browser holding the live connection open, like the app does.
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let at = l.local_addr().unwrap();
    let router = t.router.clone();
    tokio::spawn(async move { axum::serve(l, router).await });
    let cookie = format!("hq_session={}", c.session().unwrap());
    let live = reqwest::Client::builder().no_proxy().build().unwrap().get(format!("http://{at}/api/events")).header("cookie", cookie).send().await.unwrap();
    assert_eq!(live.status(), 200);
    assert_eq!(sync::tick(&t.state).await.unwrap(), 1);
    t.conn().execute("UPDATE mail_accounts SET last_sync_at = ?1", [ago(5)]).unwrap();
    assert_eq!(sync::tick(&t.state).await.unwrap(), 0, "just checked");
    drop(live);
}

#[tokio::test]
async fn the_sample_mailbox_deletes_and_undoes_here_and_its_letter_opens() {
    let t = hq_devkit::test::app_with(vec![hq_mail::module(), hq_schedule::module()], |cfg| cfg.dev = true).await;
    sample::seed(&t.state).await.unwrap();
    let c = t.as_role(Role::Candidate);
    let all = list(&c, "").await.len();
    let k = key(&c, "Endorsement letter").await;
    let (_, v) = c.get(&format!("/api/mail/threads/{k}")).await;
    let id = v["messages"][0]["id"].as_str().unwrap();
    assert_eq!(v["messages"][0]["files"][0]["name"], "Endorsement letter.txt");
    assert_eq!(c.send(Method::GET, &format!("/api/mail/messages/{id}/files/0"), None).await.body, sample::LETTER.as_bytes());
    let (st, v) = c.post(&format!("/api/mail/threads/{k}/delete"), json!({})).await;
    assert_eq!(st, 200, "{v}");
    assert_eq!(list(&c, "").await.len(), all - 1);
    assert_eq!(c.post("/api/mail/undo", json!({ "undo": v["undo"] })).await.0, 200);
    assert_eq!(list(&c, "").await.len(), all);
}

/// Servers that cannot do everything Gmail does, and names other than Gmail's.
#[tokio::test]
async fn older_servers_and_stale_numbers() {
    let _ = servers();
    let me = "old@example.org";
    for caps in ["IMAP4rev1", "IMAP4rev1 UIDPLUS"] {
        let mut p = Person::gmail(me, PW, (1..=3).map(|n| mail(n, letter(me, &format!("Email {n}"), &format!("o{n}@example.org")))).collect());
        p.folders.retain(|f| f.name != "[Gmail]/All Mail");
        for f in &mut p.folders {
            f.special.clear();
            f.name = f.name.replace("[Gmail]/", "");
        }
        p.folders.push(standin::Folder::new("Archive", "", 3, vec![]));
        let mb: Shared = Arc::new(Mutex::new(Mailbox { people: vec![p], caps: caps.into(), ..Default::default() }));
        let addr = standin::imap(mb.clone()).await.unwrap();
        let l = Login { server: Server { host: addr.ip().to_string(), port: addr.port(), tls: false }, user: me.into(), password: PW.into() };
        let at = |uid| Spot { place: Place::Inbox, validity: 7, uid };
        change::move_out(&l, &[at(1)], Dest::Trash).await.unwrap();
        assert_eq!(ids_in(&mb, me, "Trash"), ["o1@example.org"]);
        assert_eq!(ids_in(&mb, me, "INBOX"), ["o2@example.org", "o3@example.org"]);
        change::move_out(&l, &[at(2)], Dest::Archive).await.unwrap();
        assert_eq!(ids_in(&mb, me, "Archive"), ["o2@example.org"]);
        assert_eq!(change::put_back(&l, Dest::Trash, &[("o1@example.org".into(), Place::Inbox)]).await.unwrap(), 1);
        assert!(ids_in(&mb, me, "Trash").is_empty() && ids_in(&mb, me, "INBOX").contains(&"o1@example.org".into()));

        // Something else marked deleted by another program is not taken away with ours.
        mb.lock().unwrap().person(me).folder("INBOX").mails.iter_mut().find(|m| m.uid == 3).unwrap().deleted = true;
        let back = mb.lock().unwrap().person(me).folder("INBOX").mails.iter().find(|m| m.uid != 3).unwrap().uid;
        change::move_out(&l, &[at(back)], Dest::Trash).await.unwrap();
        assert!(ids_in(&mb, me, "INBOX").contains(&"o3@example.org".into()), "{caps}");

        // The folder was made again on the server: its numbers mean other emails now, so nothing is touched.
        let before = ids_in(&mb, me, "INBOX");
        let stale = Spot { validity: 6, ..at(3) };
        assert!(change::move_out(&l, &[stale], Dest::Trash).await.is_err());
        assert!(change::seen(&l, &[stale], true).await.is_err());
        assert_eq!(ids_in(&mb, me, "INBOX"), before);
        // No Gmail search here: the plain one, over the inbox.
        let (place, _, got) = hq_mail::imap::search(&l, "Email 3", 10, 10_000).await.unwrap();
        assert_eq!((place, got.len()), (Place::Inbox, 1));
        // Without a Trash folder nothing is deleted.
        mb.lock().unwrap().people[0].folders.retain(|f| f.name != "Trash");
        assert!(change::move_out(&l, &[at(3)], Dest::Trash).await.is_err());
        assert_eq!(ids_in(&mb, me, "INBOX"), before);
    }
}

#[tokio::test]
async fn a_normal_password_is_explained_before_google_is_asked() {
    let t = hq_devkit::test::app_with(vec![hq_mail::module(), hq_schedule::module()], |cfg| cfg.dev = true).await;
    let (st, v) = t.as_role(Role::Candidate).post("/api/mail/account/imap", json!({ "provider": "gmail", "address": "pat@example.org", "password": "MyDog2020!" })).await;
    assert_eq!(st, 422);
    assert!(v.to_string().contains("https://myaccount.google.com/apppasswords") && v.to_string().contains("16 letters"), "{v}");
    assert!(store::owns("u", "u"));
}
