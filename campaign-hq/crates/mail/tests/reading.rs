//! Reading a mailbox when things go wrong: a server that says no, hangs up, hangs or talks out of turn, a copy that is
//! empty or cannot be opened, disconnecting in the middle, and what the person is told each time they press Refresh.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use hq_core::prelude::*;
use hq_devkit::test::{Client, TestApp};
use hq_mail::standin::{self, Mailbox, Person, Shared, StandinMail, Trouble};
use hq_mail::{store, sync};

const PW: &str = "practice-password";
const DAY: i64 = 86_400;

fn now() -> i64 {
    time::now_utc().timestamp()
}

/// One live server for every test here, on a thread of its own; each test has its own address on it.
fn server() -> Shared {
    static S: std::sync::OnceLock<Shared> = std::sync::OnceLock::new();
    S.get_or_init(|| {
        let mb: Shared = Arc::new(Mutex::new(Mailbox::default()));
        let (tx, rx) = std::sync::mpsc::channel();
        let m2 = mb.clone();
        std::thread::spawn(move || {
            tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap().block_on(async move {
                standin::imap(m2).await.unwrap();
                tx.send(()).unwrap();
                std::future::pending::<()>().await;
            });
        });
        rx.recv().unwrap();
        mb
    })
    .clone()
}

/// `n` emails numbered from 1, the first one `newest` days old and each one before it an hour older.
fn emails(user: &str, n: u32, days_old: i64) -> Vec<StandinMail> {
    (1..=n)
        .map(|uid| {
            let at = now() - days_old * DAY - (n - uid) as i64 * 60 - 60;
            StandinMail { uid, at, raw: standin::email("Sam Rivera <sam@example.org>", user, &format!("Email {uid}"), "Hello.", &format!("{uid}.{user}"), None, at), ..Default::default() }
        })
        .collect()
}

struct T {
    t: TestApp,
    c: Client,
    mb: Shared,
    me: &'static str,
}

impl T {
    /// The candidate with this address connected; the first read has not run yet.
    async fn new(me: &'static str, inbox: Vec<StandinMail>, trouble: Trouble) -> T {
        let mb = server();
        mb.lock().unwrap().people.push(Person { trouble, ..Person::gmail(me, PW, inbox) });
        let t = hq_devkit::test::app_with(vec![hq_mail::module(), hq_schedule::module()], |cfg| cfg.dev = true).await;
        let c = t.as_role(Role::Candidate);
        let me = T { t, c, mb, me };
        me.connect(me.me).await;
        me
    }

    async fn connect(&self, user: &str) -> String {
        let (st, v) = self.c.post("/api/mail/account/imap", json!({ "provider": "practice", "address": user, "password": PW })).await;
        assert_eq!(st, 200, "{v}");
        v["mailbox_id"].as_str().unwrap().into()
    }

    fn trouble(&self, t: Trouble) {
        self.mb.lock().unwrap().person(self.me).trouble = t;
    }

    fn id(&self) -> String {
        self.t.user(Role::Candidate).id.clone()
    }

    async fn press(&self) -> Value {
        let (st, v) = self.c.post("/api/mail/account/sync", json!({})).await;
        assert_eq!(st, 200, "{v}");
        v["results"][0].clone()
    }

    async fn subjects(&self) -> Vec<String> {
        let (_, v) = self.c.get("/api/mail/threads").await;
        v["items"].as_array().unwrap().iter().map(|i| i["subject"].as_str().unwrap().to_string()).collect()
    }

    async fn mailbox(&self) -> Value {
        self.c.get("/api/mail/account").await.1["mailboxes"][0].clone()
    }

    fn sql(&self, q: &str) -> i64 {
        self.t.conn().query_row(q, [], |r| r.get(0)).unwrap()
    }
}

#[tokio::test]
async fn a_refused_search_is_an_error_and_nothing_is_dropped() {
    let t = T::new("refuse@example.org", emails("refuse@example.org", 3, 1), Trouble::default()).await;
    t.t.run_jobs().await;
    assert_eq!(t.subjects().await.len(), 3);
    t.trouble(Trouble { refuse_search: true, ..Default::default() });
    let r = t.press().await;
    assert!(r["error"].as_str().unwrap().contains("would not list your email"), "{r}");
    assert_eq!(t.subjects().await.len(), 3);
    let m = t.mailbox().await;
    // One hiccup is not an alarm, but the reason is there to show.
    assert_eq!((&m["status"], m["last_error"].is_string(), &m["kept"], &m["checking"]), (&json!("connected"), true, &json!(3), &json!(false)), "{m}");
    // The next press is a real read, though the timer would still wait.
    t.trouble(Trouble::default());
    t.mb.lock().unwrap().person(t.me).put("INBOX", standin::email("Kai <kai@example.org>", t.me, "Fresh", "Hi", "fresh@example.org", None, now()), now(), false);
    let r = t.press().await;
    assert_eq!((&r["new"], &r["error"]), (&json!(1), &json!(null)), "{r}");
    assert_eq!(t.press().await["new"], 0);
    assert_eq!(t.subjects().await[0], "Fresh");
    assert_eq!(t.mailbox().await["last_error"], json!(null));
}

#[tokio::test]
async fn a_first_read_that_is_refused_is_not_an_empty_inbox() {
    let t = T::new("first@example.org", emails("first@example.org", 2, 1), Trouble { refuse_search: true, ..Default::default() }).await;
    t.t.run_jobs().await;
    let m = t.mailbox().await;
    assert!(m["last_error"].is_string() && m["last_sync_at"].is_null() && m["getting"] == false, "{m}");
    t.trouble(Trouble::default());
    assert_eq!(t.press().await["new"], 2);
}

#[tokio::test]
async fn an_answer_that_does_not_add_up_drops_nothing() {
    let t = T::new("odd@example.org", emails("odd@example.org", 3, 1), Trouble::default()).await;
    t.t.run_jobs().await;
    t.trouble(Trouble { empty_search: true, ..Default::default() });
    assert_eq!(t.press().await["error"], json!(null));
    assert_eq!(t.subjects().await.len(), 3, "the server says there are 3 and lists none");
    // Really emptied is another matter.
    t.trouble(Trouble::default());
    t.mb.lock().unwrap().person(t.me).folder("INBOX").mails.remove(0);
    t.press().await;
    assert_eq!(t.subjects().await, ["Email 3", "Email 2"]);
    t.mb.lock().unwrap().person(t.me).folder("INBOX").mails.clear();
    t.press().await;
    assert!(t.subjects().await.is_empty());
}

#[tokio::test]
async fn a_connection_cut_in_the_middle_keeps_what_came_and_goes_on_later() {
    let t = T::new("cut@example.org", emails("cut@example.org", 45, 1), Trouble { cut_fetch: true, ..Default::default() }).await;
    let r = t.press().await;
    assert!(r["error"].as_str().unwrap().contains("cut off"), "{r}");
    assert!(t.mailbox().await["last_error"].as_str().unwrap().contains("cut off"));
    t.trouble(Trouble::default());
    assert_eq!(t.press().await["error"], json!(null));
    assert_eq!(t.subjects().await.len(), 45);
    // The same with mail already here: nothing goes away.
    t.mb.lock().unwrap().person(t.me).put("INBOX", standin::email("Kai <kai@example.org>", t.me, "Late", "Hi", "late@example.org", None, now()), now(), false);
    t.trouble(Trouble { cut_fetch: true, ..Default::default() });
    assert!(t.press().await["error"].is_string());
    assert_eq!(t.subjects().await.len(), 45);
}

#[tokio::test]
async fn fetch_lines_nobody_asked_for_are_not_emails() {
    let t = T::new("chatter@example.org", emails("chatter@example.org", 3, 1), Trouble { chatter: true, ..Default::default() }).await;
    assert_eq!(t.press().await["new"], 3);
    t.mb.lock().unwrap().person(t.me).put("INBOX", standin::email("Kai <kai@example.org>", t.me, "Fourth", "Hi", "c4@example.org", None, now()), now(), false);
    assert_eq!(t.press().await["new"], 1);
    assert_eq!(t.subjects().await, ["Fourth", "Email 3", "Email 2", "Email 1"]);
    assert_eq!(t.sql("SELECT COUNT(*) FROM mail_messages"), 4);
}

#[tokio::test]
async fn a_mailbox_stuck_empty_mends_itself() {
    let t = T::new("stuck@example.org", emails("stuck@example.org", 5, 1), Trouble::default()).await;
    t.t.run_jobs().await;
    // What the old program left behind: everything read up to number 5, and nothing here.
    t.t.conn().execute_batch("DELETE FROM mail_messages; UPDATE mail_accounts SET uid_validity = 7, last_uid = 5, next_sync_at = '2099-01-01T00:00:00Z'").unwrap();
    assert!(t.subjects().await.is_empty());
    assert_eq!(t.press().await["new"], 5);
    // A hole in the middle too.
    t.t.conn().execute("DELETE FROM mail_messages WHERE external_id = 'imap:7:3'", []).unwrap();
    assert_eq!(t.press().await["new"], 1);
    assert_eq!(t.subjects().await.len(), 5);
}

#[tokio::test]
async fn emails_the_key_no_longer_opens_are_read_again() {
    let t = T::new("key@example.org", emails("key@example.org", 4, 1), Trouble::default()).await;
    t.t.run_jobs().await;
    let id = t.id();
    // Another key in its place.
    let other = base64::Engine::encode(&base64::engine::general_purpose::STANDARD, [9u8; 32]);
    t.t.state.secrets.set(&store::key_name(&id), &other).await.unwrap();
    assert!(t.subjects().await.is_empty());
    // Looking at the list is enough to have it read again.
    t.t.run_jobs().await;
    assert_eq!(t.subjects().await.len(), 4);
    // A saved key the program itself cannot open any more.
    t.t.conn().execute("UPDATE secrets SET value = x'0000000000000000000000000000000000000000' WHERE key = ?1", [store::key_name(&id)]).unwrap();
    assert_eq!(t.press().await["new"], 4);
    assert_eq!(t.subjects().await.len(), 4);
    // The password the same way: said in words that help.
    t.t.conn().execute("UPDATE secrets SET value = x'0000000000000000000000000000000000000000' WHERE key = ?1", [sync::password_key(&id)]).unwrap();
    let r = t.press().await;
    assert!(r["error"].as_str().unwrap().contains("Sign in to this address again"), "{r}");
    t.connect(t.me).await;
    assert_eq!(t.press().await["error"], json!(null));
}

#[tokio::test]
async fn a_quiet_mailbox_shows_its_newest_fifty() {
    let mut inbox = emails("quiet@example.org", 60, 200);
    inbox[59].seen = true;
    let t = T::new("quiet@example.org", inbox, Trouble::default()).await;
    assert_eq!(t.press().await["new"], 50);
    assert_eq!(t.subjects().await.len(), 50);
    assert_eq!(t.press().await["new"], 0, "they stay, and are not read twice");
    assert_eq!(t.subjects().await[0], "Email 60");
    assert_eq!(t.mailbox().await["unread"], 49);
    // A new one joins them, and one that is deleted on the server goes.
    t.mb.lock().unwrap().person(t.me).put("INBOX", standin::email("Kai <kai@example.org>", t.me, "New", "Hi", "q@example.org", None, now()), now(), false);
    t.mb.lock().unwrap().person(t.me).folder("INBOX").mails.retain(|m| m.uid != 60);
    t.press().await;
    let l = t.subjects().await;
    assert!(l[0] == "New" && !l.contains(&"Email 60".into()), "{l:?}");
}

#[tokio::test]
async fn a_big_inbox_goes_on_until_it_is_all_here() {
    let t = T::new("big@example.org", emails("big@example.org", 450, 1), Trouble::default()).await;
    let r = t.press().await;
    assert_eq!((&r["new"], &r["more"]), (&json!(sync::LIMIT), &json!(true)), "{r}");
    assert_eq!(t.mailbox().await["getting"], true);
    t.t.run_jobs().await;
    let m = t.mailbox().await;
    assert_eq!((&m["getting"], &m["kept"]), (&json!(false), &json!(450)), "{m}");
}

#[tokio::test]
async fn one_email_the_server_will_not_hand_over_never_keeps_the_others_away() {
    let t = T::new("bad@example.org", emails("bad@example.org", 25, 1), Trouble { bad_uid: Some(20), ..Default::default() }).await;
    let r = t.press().await;
    assert_eq!((&r["new"], &r["error"]), (&json!(24), &json!(null)), "{r}");
    let l = t.subjects().await;
    assert!(l.contains(&"Email 25".into()) && l.contains(&"Email 1".into()) && !l.contains(&"Email 20".into()));
}

#[tokio::test]
async fn a_stalled_server_is_let_go_and_said() {
    let t = T::new("stall@example.org", emails("stall@example.org", 3, 1), Trouble { stall: true, ..Default::default() }).await;
    let id = t.id();
    let out = tokio::time::timeout(Duration::from_secs(20), sync::once(&t.t.state, &id, Duration::from_secs(1))).await.expect("it ends").unwrap();
    assert!(out.error.unwrap().contains("very slow"));
    assert!(t.mailbox().await["last_error"].as_str().unwrap().contains("very slow"));
}

#[tokio::test]
async fn an_email_that_cannot_be_saved_ends_the_read_and_is_said() {
    let t = T::new("full@example.org", emails("full@example.org", 120, 1), Trouble::default()).await;
    t.t.conn().execute_batch("CREATE TRIGGER full BEFORE INSERT ON mail_messages BEGIN SELECT RAISE(ABORT, 'disk is full'); END").unwrap();
    let r = tokio::time::timeout(Duration::from_secs(20), t.press()).await.expect("it ends");
    assert!(r["error"].as_str().unwrap().contains("could not save it"), "{r}");
    assert_eq!(t.mailbox().await["status"], "error");
    t.t.conn().execute_batch("DROP TRIGGER full").unwrap();
    assert_eq!(t.press().await["new"], 120);
}

#[tokio::test]
async fn disconnecting_in_the_middle_of_a_read_leaves_nothing() {
    let t = T::new("leave@example.org", emails("leave@example.org", 3, 1), Trouble::default()).await;
    t.t.run_jobs().await;
    let id = t.id();
    let old = sync::account(&t.t.state, &id).await.unwrap().unwrap();
    let r = store::Reading { mailbox: id.clone(), stamp: old.stamp.clone(), key: store::key(&t.t.state, &id).await.unwrap() };
    let p = hq_mail::text::parse(&emails(t.me, 1, 1)[0].raw);
    assert_eq!(t.c.delete("/api/mail/account").await.0, 200);
    let late = || store::save_read(&t.t.state, &r, "imap:7:77", "id:x", "2026-01-01T00:00:00Z", true, &p);
    assert_eq!(late().await.unwrap(), store::Saved::Gone);
    assert_eq!(t.sql("SELECT COUNT(*) FROM mail_messages"), 0);
    // Connected again within the same second: still another connection.
    t.connect(t.me).await;
    assert_eq!(late().await.unwrap(), store::Saved::Gone);
    t.t.run_jobs().await;
    assert_eq!(t.subjects().await.len(), 3);

    // For real: a read that hangs while the address is disconnected ends with nothing written and no key left.
    t.trouble(Trouble { stall: true, ..Default::default() });
    t.t.conn().execute("DELETE FROM mail_messages", []).unwrap();
    let (state, mb) = (t.t.state.clone(), id.clone());
    let run = tokio::spawn(async move { sync::once(&state, &mb, Duration::from_secs(2)).await });
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert_eq!(t.c.delete("/api/mail/account").await.0, 200);
    let out = run.await.unwrap().unwrap();
    assert!(out.error.is_none());
    assert_eq!(t.sql("SELECT (SELECT COUNT(*) FROM mail_messages) + (SELECT COUNT(*) FROM mail_accounts)"), 0);
    assert!(t.t.state.secrets.get(&store::key_name(&id)).await.unwrap().is_none());
}

#[tokio::test]
async fn trouble_signing_in_is_not_called_a_wrong_password() {
    let t = T::new("busy@example.org", emails("busy@example.org", 1, 1), Trouble::default()).await;
    for (said, want) in [
        ("NO [ALERT] Too many simultaneous connections. (Failure)", "too many connections"),
        ("NO [UNAVAILABLE] Temporary System Error", "having trouble"),
        ("NO [LIMIT] slow down", "Your password is fine"),
    ] {
        t.trouble(Trouble { login: Some(said.into()), ..Default::default() });
        let r = t.press().await;
        let e = r["error"].as_str().unwrap();
        assert!(e.contains(want) && !e.contains("app password") && !e.contains("did not accept"), "{said}: {e}");
    }
    t.trouble(Trouble { login: Some("NO [AUTHENTICATIONFAILED] Invalid credentials (Failure)".into()), ..Default::default() });
    assert!(t.press().await["error"].as_str().unwrap().contains("did not accept"));
    // Fixed on the server: the next press works although the timer would wait.
    t.trouble(Trouble::default());
    assert_eq!(t.press().await["error"], json!(null));
    assert_eq!(t.mailbox().await["status"], "connected");
}

#[tokio::test]
async fn pressing_again_and_again_is_safe() {
    let t = T::new("press@example.org", emails("press@example.org", 30, 1), Trouble::default()).await;
    let all = futures::future::join_all((0..8).map(|_| t.press())).await;
    assert!(all.iter().all(|r| r["error"].is_null() && r["checking"] == false), "{all:?}");
    assert_eq!(t.sql("SELECT COUNT(*) FROM mail_messages"), 30);
    let logins = t.mb.lock().unwrap().log.iter().filter(|l| l.contains("LOGIN") && l.contains(t.me)).count();
    assert!(logins <= 1 + 4, "{logins} sign-ins for 8 presses");
}

#[tokio::test]
async fn three_addresses_each_with_a_color_and_one_that_fails() {
    let (a, b, c) = ("one@colors.example.org", "two@colors.example.org", "three@colors.example.org");
    let t = T::new(a, emails(a, 2, 1), Trouble::default()).await;
    for (x, n) in [(b, 1), (c, 3)] {
        t.mb.lock().unwrap().people.push(Person::gmail(x, PW, emails(x, n, 1)));
        t.connect(x).await;
    }
    let (_, v) = t.c.post("/api/mail/account/sync", json!({})).await;
    assert_eq!(v["new"], 6, "{v}");
    let boxes = |v: &Value| v["mailboxes"].as_array().unwrap().clone();
    let m = boxes(&t.c.get("/api/mail/account").await.1);
    let colors: Vec<&str> = m.iter().map(|x| x["color"].as_str().unwrap()).collect();
    assert_eq!(colors, ["blue", "red", "green"]);
    let (_, l) = t.c.get("/api/mail/threads").await;
    for i in l["items"].as_array().unwrap() {
        let mine = m.iter().find(|x| x["id"] == i["mailbox_id"]).unwrap();
        assert_eq!(i["mailbox_color"], mine["color"]);
    }
    let key = l["items"][0]["key"].as_str().unwrap();
    assert!(t.c.get(&format!("/api/mail/threads/{key}")).await.1["mailbox_color"].is_string());

    // One press on a swatch; only one's own, and only a real colour.
    let id_b = m[1]["id"].as_str().unwrap().to_string();
    let at = format!("/api/mail/account?mailbox={id_b}");
    assert_eq!(t.c.patch(&at, json!({ "color": "purple" })).await.0, 200);
    assert_eq!(t.c.patch(&at, json!({ "label": "Home" })).await.0, 200);
    assert_eq!(t.c.patch(&at, json!({ "color": "red; x" })).await.0, 422);
    assert_eq!(t.c.patch(&at, json!({ "color": "green" })).await.0, 409, "another address has it");
    assert_eq!(t.t.as_role(Role::Owner).patch(&at, json!({ "color": "red" })).await.0, 404);
    let m = boxes(&t.c.get("/api/mail/account").await.1);
    assert_eq!((&m[1]["color"], &m[1]["label"], &m[2]["color"]), (&json!("purple"), &json!("Home"), &json!("green")));

    // One that fails says so by itself; the others go on.
    t.mb.lock().unwrap().person(b).trouble = Trouble { login: Some("NO [AUTHENTICATIONFAILED] Invalid credentials".into()), ..Default::default() };
    t.mb.lock().unwrap().person(c).put("INBOX", standin::email("Kai <kai@example.org>", c, "Fresh", "Hi", "f@colors.example.org", None, now()), now(), false);
    let (_, v) = t.c.post("/api/mail/account/sync", json!({})).await;
    assert_eq!((&v["new"], &v["results"][0]["error"], v["results"][1]["error"].is_string(), &v["results"][2]["new"]), (&json!(1), &json!(null), true, &json!(1)), "{v}");
    assert_eq!(t.c.get("/api/mail/threads").await.1["items"].as_array().unwrap().len(), 7);
    let m = boxes(&t.c.get("/api/mail/account").await.1);
    assert!(m[0]["last_error"].is_null() && m[1]["last_error"].is_string() && m[2]["last_error"].is_null());
    assert_eq!((&m[1]["sign_in"], &m[0]["sign_in"]), (&json!(true), &json!(false)));
    // Nobody else can press for them, and a viewer not at all.
    assert_eq!(t.t.as_role(Role::Owner).post(&format!("/api/mail/account/sync?mailbox={id_b}"), json!({})).await.0, 404);
    assert_eq!(t.t.as_role(Role::Viewer).post("/api/mail/account/sync", json!({})).await.0, 403);
}
