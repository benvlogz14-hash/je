//! The Slack module against the stand-in Slack: connecting, messages both ways, the live connection, catching up,
//! who may see what, /hq, the posts, files and the sample campaign.

use std::time::Duration;

use hq_core::prelude::*;
use hq_devkit::test::{app, Client, TestApp};
use hq_slack::{posts, runtime, standin, sync};

struct T {
    app: TestApp,
    tag: &'static str,
}

impl T {
    async fn new(tag: &'static str) -> T {
        standin::start();
        let app = app(vec![hq_connections::module(), hq_team::module(), hq_schedule::module(), hq_fundraising::module(), hq_slack::module()]).await;
        // The stand-in's Sam and Alex are our owner and candidate, by email.
        let (owner, cand) = (app.user(Role::Owner).email.clone(), app.user(Role::Candidate).email.clone());
        standin::with(tag, |w| {
            w.users.insert("U0SAM".into(), standin::person(tag, "U0SAM", "Sam Sample", &owner));
            w.users.insert("U0ALEX".into(), standin::person(tag, "U0ALEX", "Alex Example", &cand));
            w.users.insert("U0OUT".into(), standin::person(tag, "U0OUT", "Oli Outsider", "outsider@example.test"));
        });
        T { app, tag }
    }

    fn owner(&self) -> Client {
        self.app.as_role(Role::Owner)
    }

    async fn connect(&self) {
        let body = json!({ "bot_token": format!("xoxb-{}-k3y4bot", self.tag), "app_token": format!("xapp-{}-k3y4app", self.tag) });
        let (st, v) = self.owner().post("/api/slack/connect", body).await;
        assert_eq!(st, 200, "{v}");
        self.live().await;
    }

    async fn live(&self) {
        let rt = runtime::of(&self.app.state);
        until("the live connection", || rt.is_live()).await;
    }

    async fn pick(&self, id: &str, audience: &str) {
        let (st, v) = self.owner().put(&format!("/api/slack/channels/{id}"), json!({ "audience": audience })).await;
        assert_eq!(st, 200, "{v}");
        sync::run(&self.app.state, false).await.unwrap();
    }

    async fn texts(&self, role: Role, channel: &str) -> Vec<Value> {
        let (st, v) = self.app.as_role(role).get(&format!("/api/slack/rooms/{channel}/messages?limit=100")).await;
        assert_eq!(st, 200, "{v}");
        v["items"].as_array().unwrap().clone()
    }

    /// Sends an event over the socket and waits until the app has acknowledged it.
    async fn event(&self, id: &str, event: Value) {
        let env = format!("env-{id}");
        let tag = self.tag;
        standin::with(tag, |w| {
            w.acks.retain(|a| a["envelope_id"] != env.as_str());
            assert!(w.push(standin::envelope(tag, id, event)), "no socket");
        });
        until("the acknowledgement", || standin::with(tag, |w| w.acks.iter().any(|a| a["envelope_id"] == env.as_str()))).await;
    }

    fn calls(&self, method: &str) -> usize {
        standin::with(self.tag, |w| w.called(method))
    }
}

async fn until(what: &str, mut f: impl FnMut() -> bool) {
    for _ in 0..200 {
        if f() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("timed out waiting for {what}");
}

async fn settle() {
    tokio::time::sleep(Duration::from_millis(400)).await;
}

fn bodies(list: &[Value]) -> Vec<String> {
    list.iter().map(|m| m["body"].as_str().unwrap_or("").to_string()).collect()
}

#[tokio::test(flavor = "multi_thread")]
async fn connecting_says_plainly_what_is_wrong() {
    let t = T::new("conn").await;
    for (bot, app, says) in [
        ("xapp-conn-1", "xoxb-conn-1", "Swap them"),
        ("hello", "xapp-conn-1", "starts with xoxb-"),
        ("xoxb-conn-1", "hello", "starts with xapp-"),
        ("xoxb-conn-bad", "xapp-conn-1", "did not accept"),
        ("xoxb-conn-noscope", "xapp-conn-1", "missing permissions"),
        ("xoxb-conn-1", "xapp-conn-bad", "App token"),
        ("", "", "Paste both"),
    ] {
        let (st, v) = t.owner().post("/api/slack/connect", json!({ "bot_token": bot, "app_token": app })).await;
        assert_eq!(st, 422, "{v}");
        assert!(v.to_string().contains(says), "{bot} {app}: {v}");
    }
    for role in [Role::Staff, Role::Candidate, Role::Viewer] {
        let c = t.app.as_role(role);
        assert_eq!(c.get("/api/slack/setup").await.0, 403);
        assert_eq!(c.post("/api/slack/connect", json!({})).await.0, 403);
        assert_eq!(c.put("/api/slack/channels/C0FIELD", json!({ "audience": "team" })).await.0, 403);
    }
    t.connect().await;
    let (_, v) = t.owner().get("/api/slack/setup").await;
    assert_eq!(v["connected"], true);
    assert_eq!(v["bot_mask"], "saved, ends in 4bot");
    assert!(!v.to_string().contains("k3y"), "{v}");
    let (_, v) = t.owner().post("/api/slack/test", json!({})).await;
    assert_eq!(v["ok"], true, "{v}");
    assert_eq!(t.calls("chat.postMessage"), 0);
    let (st, _) = t.owner().post("/api/slack/disconnect", json!({})).await;
    assert_eq!(st, 200);
    let rt = runtime::of(&t.app.state);
    until("the socket to close", || rt.sockets.load(std::sync::atomic::Ordering::SeqCst) == 0).await;
    let (_, v) = t.owner().get("/api/slack/rooms").await;
    assert_eq!(v["items"], json!([]));
}

#[tokio::test(flavor = "multi_thread")]
async fn messages_go_both_ways_once() {
    let t = T::new("both").await;
    t.connect().await;
    standin::with("both", |w| {
        w.say("C0FIELD", "U0SAM", "before we picked *this* channel", None);
    });
    t.pick("C0FIELD", "team").await;
    assert_eq!(t.calls("conversations.join"), 1);
    let list = t.texts(Role::Staff, "C0FIELD").await;
    assert_eq!(bodies(&list), vec!["before we picked this channel"]);

    // Written here: posted once, under the person's name, shown once even after Slack echoes it.
    let c = t.app.as_role(Role::Staff);
    let send = json!({ "body": "Signs are in <!channel> & ready", "client_id": "client-0001" });
    let (st, m) = c.post("/api/slack/rooms/C0FIELD/messages", send.clone()).await;
    assert_eq!(st, 201, "{m}");
    assert_eq!(m["status"], "ok", "{m}");
    let (st, again) = c.post("/api/slack/rooms/C0FIELD/messages", send).await;
    assert_eq!((st.as_u16(), again["id"].clone()), (200, m["id"].clone()));
    settle().await;
    assert_eq!(t.calls("chat.postMessage"), 1);
    let posted = standin::with("both", |w| w.messages["C0FIELD"].last().unwrap().clone());
    assert_eq!(posted["username"], format!("{} (Campaign HQ)", t.app.user(Role::Staff).name));
    assert_eq!(posted["text"], "Signs are in &lt;!channel&gt; &amp; ready");
    let list = t.texts(Role::Staff, "C0FIELD").await;
    assert_eq!(bodies(&list), vec!["before we picked this channel", "Signs are in <!channel> & ready"]);
    assert_eq!(list[1]["mine"], true);

    // From Slack, live: a mention rings, a repeat of the same event does nothing.
    let cand = t.app.user(Role::Candidate).id.clone();
    let ts = standin::with("both", |w| w.next_ts());
    let msg = json!({ "type": "message", "channel": "C0FIELD", "ts": ts, "user": "U0SAM", "text": "<@U0ALEX> can you come Saturday? <script>x</script>" });
    t.event("Ev1", msg.clone()).await;
    t.event("Ev1", msg).await;
    settle().await;
    let list = t.texts(Role::Candidate, "C0FIELD").await;
    assert_eq!(list.len(), 3);
    assert_eq!(list[2]["user_name"], "Sam Sample");
    let bells: i64 = t.app.conn().query_row("SELECT COUNT(*) FROM notifications WHERE user_id = ?1 AND route = '/team?room=slack:C0FIELD'", [&cand], |r| r.get(0)).unwrap();
    assert_eq!(bells, 1);
    let (_, u) = t.app.as_role(Role::Candidate).get("/api/slack/unread").await;
    assert_eq!(u["rooms"]["slack:C0FIELD"], 2, "{u}");
    t.app.as_role(Role::Candidate).post("/api/slack/rooms/C0FIELD/read", json!({})).await;
    let (_, u) = t.app.as_role(Role::Candidate).get("/api/slack/unread").await;
    assert_eq!(u["total"], 0);

    // A thread reply, an edit, a reaction and a deletion.
    let reply = standin::with("both", |w| w.next_ts());
    t.event("Ev2", json!({ "type": "message", "channel": "C0FIELD", "ts": reply, "thread_ts": ts, "user": "U0ALEX", "text": "Yes" })).await;
    t.event("Ev3", json!({ "type": "message", "subtype": "message_changed", "channel": "C0FIELD", "message": { "type": "message", "ts": reply, "thread_ts": ts, "user": "U0ALEX", "text": "Yes, at ten", "edited": { "ts": "1" } } })).await;
    t.event("Ev4", json!({ "type": "reaction_added", "user": "U0SAM", "reaction": "+1", "item": { "type": "message", "channel": "C0FIELD", "ts": reply } })).await;
    settle().await;
    let list = t.texts(Role::Staff, "C0FIELD").await;
    assert_eq!(list[3]["body"], "Yes, at ten");
    assert!(list[3]["edited_at"].is_string());
    assert_eq!(list[3]["reply"]["user_name"], "Sam Sample");
    assert_eq!(list[3]["reactions"][0]["count"], 1);
    let id = list[3]["id"].as_str().unwrap();
    let (st, v) = c.post(&format!("/api/slack/messages/{id}/reactions"), json!({ "name": "+1", "on": true })).await;
    assert_eq!((st.as_u16(), v["reactions"][0]["count"].as_i64(), v["reactions"][0]["mine"].as_bool()), (200, Some(2), Some(true)), "{v}");
    assert_eq!(t.calls("reactions.add"), 1);
    t.event("Ev5", json!({ "type": "message", "subtype": "message_deleted", "channel": "C0FIELD", "deleted_ts": reply })).await;
    settle().await;
    let list = t.texts(Role::Staff, "C0FIELD").await;
    assert_eq!((list[3]["deleted"].as_bool(), list[3]["body"].as_str()), (Some(true), Some("")));

    // A reply written here goes into the thread; editing and deleting reach Slack.
    let first = list[2]["id"].as_str().unwrap();
    let (_, r) = c.post("/api/slack/rooms/C0FIELD/messages", json!({ "body": "I can too", "reply_to": first })).await;
    let posted = standin::with("both", |w| w.messages["C0FIELD"].last().unwrap().clone());
    assert_eq!(posted["thread_ts"], ts);
    let rid = r["id"].as_str().unwrap();
    assert_eq!(t.app.as_role(Role::Candidate).patch(&format!("/api/slack/messages/{rid}"), json!({ "body": "no" })).await.0, 403);
    let (st, e) = c.patch(&format!("/api/slack/messages/{rid}"), json!({ "body": "I can too, after ten" })).await;
    assert_eq!(st, 200, "{e}");
    assert_eq!(t.calls("chat.update"), 1);
    assert_eq!(c.delete(&format!("/api/slack/messages/{rid}")).await.0, 200);
    assert_eq!(t.calls("chat.delete"), 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_failed_send_is_kept_and_never_posted_twice() {
    let t = T::new("fail").await;
    t.connect().await;
    t.pick("C0PRESS", "team").await;
    let c = t.app.as_role(Role::Candidate);
    standin::with("fail", |w| w.refuse.insert("chat.postMessage".into(), "is_archived".into()));
    let (st, m) = c.post("/api/slack/rooms/C0PRESS/messages", json!({ "body": "Hello press" })).await;
    assert_eq!((st.as_u16(), m["status"].as_str()), (201, Some("failed")), "{m}");
    assert!(m["error"].as_str().unwrap().contains("archived"));
    assert_eq!(bodies(&t.texts(Role::Candidate, "C0PRESS").await), vec!["Hello press"]);
    standin::with("fail", |w| w.refuse.clear());
    let id = m["id"].as_str().unwrap();
    assert_eq!(t.owner().post(&format!("/api/slack/messages/{id}/retry"), json!({})).await.0, 403);
    let (_, ok) = c.post(&format!("/api/slack/messages/{id}/retry"), json!({})).await;
    assert_eq!(ok["status"], "ok", "{ok}");
    c.post(&format!("/api/slack/messages/{id}/retry"), json!({})).await;
    assert_eq!(standin::with("fail", |w| w.messages["C0PRESS"].len()), 1);

    // Slack took it but the answer was lost.
    standin::with("fail", |w| {
        w.lose_post_reply = true;
        w.sockets_off = true;
    });
    let (_, m) = c.post("/api/slack/rooms/C0PRESS/messages", json!({ "body": "Second" })).await;
    assert_eq!(m["status"], "failed", "{m}");
    let posts = t.calls("chat.postMessage");
    let (_, ok) = c.post(&format!("/api/slack/messages/{}/retry", m["id"].as_str().unwrap()), json!({})).await;
    assert_eq!(ok["status"], "ok", "{ok}");
    assert_eq!(t.calls("chat.postMessage"), posts, "looked first, did not post again");
    assert_eq!(bodies(&t.texts(Role::Candidate, "C0PRESS").await), vec!["Hello press", "Second"]);
}

#[tokio::test(flavor = "multi_thread")]
async fn catching_up_reads_every_page_and_waits_when_asked() {
    let t = T::new("page").await;
    t.connect().await;
    standin::with("page", |w| {
        for i in 0..130 {
            w.say("C0PRESS", "U0SAM", &format!("old {i}"), None);
        }
    });
    t.pick("C0PRESS", "team").await;
    let count = || t.app.conn().query_row("SELECT COUNT(*) FROM sl_messages", [], |r| r.get::<_, i64>(0)).unwrap();
    assert_eq!(count(), 130);
    let (_, u) = t.app.as_role(Role::Staff).get("/api/slack/unread").await;
    assert_eq!(u["total"], 0, "history is not unread");

    // Missed while away, with a thread; then Slack says slow down.
    standin::with("page", |w| {
        let p = w.say("C0PRESS", "U0SAM", "missed one", None);
        w.say("C0PRESS", "U0ALEX", "missed reply", p["ts"].as_str());
        w.limit.insert("conversations.history".into(), (1, 1));
    });
    let before = t.calls("conversations.history");
    sync::run(&t.app.state, false).await.unwrap();
    sync::run(&t.app.state, false).await.unwrap();
    assert_eq!(t.calls("conversations.history"), before + 1, "it waits as asked");
    assert_eq!(count(), 130);
    tokio::time::sleep(Duration::from_millis(2100)).await;
    sync::run(&t.app.state, false).await.unwrap();
    assert_eq!(count(), 132);

    // Deleted while away is noticed on a thorough look.
    standin::with("page", |w| {
        let l = w.messages.get_mut("C0PRESS").unwrap();
        let i = l.iter().position(|m| m["text"] == "old 128").unwrap();
        l.remove(i);
    });
    sync::run(&t.app.state, true).await.unwrap();
    let gone: i64 = t.app.conn().query_row("SELECT COUNT(*) FROM sl_messages WHERE deleted_at IS NOT NULL", [], |r| r.get(0)).unwrap();
    assert_eq!(gone, 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_fresh_socket_replaces_the_old_one() {
    let t = T::new("sock").await;
    t.connect().await;
    assert_eq!(standin::with("sock", |w| w.connections), 1);
    standin::with("sock", |w| w.push(json!({ "type": "disconnect", "reason": "refresh_requested" })));
    until("a second socket", || standin::with("sock", |w| w.connections == 2 && w.open_sockets() == 1)).await;
    t.live().await;
    let rt = runtime::of(&t.app.state);
    assert_eq!(rt.sockets.load(std::sync::atomic::Ordering::SeqCst), 1);
    hq_core::app::stopping(&t.app.state);
    until("the socket to stop", || standin::with("sock", |w| w.open_sockets() == 0)).await;
    assert_eq!(standin::with("sock", |w| w.connections), 2);
}

#[tokio::test(flavor = "multi_thread")]
async fn hidden_channels_stay_hidden_everywhere() {
    let t = T::new("wall").await;
    t.connect().await;
    let (st, v) = t.owner().put("/api/slack/channels/G0SECRET", json!({ "audience": "team" })).await;
    assert_eq!(st, 422, "{v}");
    assert!(v.to_string().contains("/invite"), "{v}");
    let png = format!("{}/files-pri/a.png", standin::start());
    standin::with("wall", |w| {
        w.say("G0LEADS", "U0SAM", "leads only words <@U0ALEX>", None);
        w.messages.get_mut("G0LEADS").unwrap()[0]["files"] = json!([{ "name": "a.png", "mimetype": "image/png", "size": 70, "url_private": png }]);
    });
    t.pick("G0LEADS", "leads").await;
    let id = t.texts(Role::Staff, "G0LEADS").await[0]["id"].as_str().unwrap().to_string();
    let c = t.app.as_role(Role::Candidate);
    assert_eq!(c.get("/api/slack/rooms").await.1["items"], json!([]));
    assert_eq!(c.get("/api/slack/unread").await.1["rooms"], json!({}));
    for (status, _) in [
        c.get("/api/slack/rooms/G0LEADS/messages").await,
        c.post("/api/slack/rooms/G0LEADS/messages", json!({ "body": "x" })).await,
        c.post("/api/slack/rooms/G0LEADS/read", json!({})).await,
        c.get(&format!("/api/slack/files/{id}/0")).await,
        c.patch(&format!("/api/slack/messages/{id}"), json!({ "body": "x" })).await,
        c.delete(&format!("/api/slack/messages/{id}")).await,
        c.post(&format!("/api/slack/messages/{id}/retry"), json!({})).await,
        c.post(&format!("/api/slack/messages/{id}/reactions"), json!({ "name": "+1", "on": true })).await,
    ] {
        assert_eq!(status, 404);
    }
    let v = t.app.as_role(Role::Viewer);
    for (status, _) in [v.get("/api/slack/rooms").await, v.get("/api/slack/unread").await, v.get("/api/slack/rooms/G0LEADS/messages").await, v.get(&format!("/api/slack/files/{id}/0")).await] {
        assert_eq!(status, 403);
    }
    assert_eq!(t.app.anonymous().get("/api/slack/rooms").await.0, 401);
    let bells: i64 = t.app.conn().query_row("SELECT COUNT(*) FROM notifications WHERE route LIKE '%G0LEADS'", [], |r| r.get(0)).unwrap();
    assert_eq!(bells, 0, "history and hidden channels never ring");
    // A live mention of the candidate in a channel she cannot see rings nothing.
    let ts = standin::with("wall", |w| w.next_ts());
    t.event("EvW", json!({ "type": "message", "channel": "G0LEADS", "ts": ts, "user": "U0SAM", "text": "<@U0ALEX> secret" })).await;
    settle().await;
    let bells: i64 = t.app.conn().query_row("SELECT COUNT(*) FROM notifications WHERE route LIKE '%G0LEADS'", [], |r| r.get(0)).unwrap();
    assert_eq!(bells, 0);
    // Unpicking removes the copy.
    assert_eq!(t.owner().delete("/api/slack/channels/G0LEADS").await.0, 200);
    let left: i64 = t.app.conn().query_row("SELECT COUNT(*) FROM sl_messages", [], |r| r.get(0)).unwrap();
    assert_eq!(left, 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn files_come_through_only_from_slack_and_only_pictures_show() {
    let t = T::new("file").await;
    t.connect().await;
    let base = standin::start();
    standin::with("file", |w| {
        w.say("C0PRESS", "U0SAM", "", None);
        w.messages.get_mut("C0PRESS").unwrap()[0]["files"] = json!([
            { "name": "a.png", "mimetype": "image/png", "size": 70, "url_private": format!("{base}/files-pri/a.png") },
            { "name": "b.svg", "mimetype": "image/svg+xml", "size": 70, "url_private": format!("{base}/files-pri/b.svg") },
            { "name": "c", "mimetype": "image/png", "size": 70, "url_private": "https://files.slack.com.evil.test/c.png" },
        ]);
    });
    t.pick("C0PRESS", "team").await;
    let m = t.texts(Role::Staff, "C0PRESS").await;
    let c = t.app.as_role(Role::Staff);
    let get = |n: usize| {
        let url = m[0]["attachments"][n]["url"].as_str().unwrap().to_string();
        let c = c.clone();
        async move { c.send(hq_core::axum::http::Method::GET, &url, None).await }
    };
    let a = get(0).await;
    assert_eq!((a.status.as_u16(), a.header("content-type").unwrap().as_str()), (200, "image/png"));
    assert!(a.header("content-disposition").unwrap().starts_with("inline"));
    let b = get(1).await;
    assert_eq!(b.header("content-type").unwrap(), "application/octet-stream");
    assert!(b.header("content-disposition").unwrap().starts_with("attachment"));
    assert_eq!(b.header("x-content-type-options").unwrap(), "nosniff");
    assert_eq!(get(2).await.status.as_u16(), 404);
    for bad in ["http://files.slack.com/a", "https://evil.test/a", "https://files.slack.com.evil.test/a", "https://user@files.slack.com/a", "https://files.slack.com:444/a", "file:///etc/passwd", "https://slack.com.evil.test/x"] {
        assert!(!hq_slack::routes::slack_file(bad), "{bad}");
    }
    assert!(hq_slack::routes::slack_file("https://files.slack.com/files-pri/T1-F1/a.png"));
}

#[tokio::test(flavor = "multi_thread")]
async fn hq_answers_teammates_and_nobody_else() {
    let t = T::new("cmd").await;
    t.connect().await;
    let (from, to) = time::day_bounds_utc(time::now_utc().with_timezone(&t.app.state.settings.tz()).date_naive(), t.app.state.settings.tz());
    let _ = to;
    let day = time::now_utc().with_timezone(&t.app.state.settings.tz()).format("%Y-%m-%d").to_string();
    let at = time::fmt(from + hq_core::chrono::Duration::hours(12));
    let end = time::fmt(from + hq_core::chrono::Duration::hours(13));
    for (id, title, private, ref_type) in [("e1", "Door knocking", 0, None), ("e2", "Doctor visit", 1, None), ("e3", "Call Pat Donorname about a pledge", 0, Some("pledge"))] {
        t.app
            .conn()
            .execute(
                "INSERT INTO sch_events (id, title, type_key, start_at, end_at, all_day, private, status, ref_type, created_at, updated_at, start_date, end_date)
                 VALUES (?1, ?2, 'meeting', ?3, ?4, 0, ?5, 'confirmed', ?6, ?3, ?3, ?7, ?7)",
                params![id, title, at, end, private, ref_type, day],
            )
            .unwrap();
    }
    let ask = |user: &'static str, words: &'static str| {
        let n = standin::with("cmd", |w| w.next_ts());
        let id = format!("s{n}");
        standin::with("cmd", |w| w.push(standin::slash("cmd", &id, user, words)));
        async move {
            until("an answer", || standin::with("cmd", |w| w.acks.iter().any(|a| a["envelope_id"] == id.as_str()))).await;
            standin::with("cmd", |w| w.acks.iter().find(|a| a["envelope_id"] == id.as_str()).unwrap()["payload"].clone())
        }
    };
    let a = ask("U0SAM", "today").await;
    assert_eq!(a["response_type"], "ephemeral");
    let text = a["text"].as_str().unwrap();
    assert!(text.contains("Door knocking") && text.contains("Doctor visit") && text.contains("Call a donor"), "{text}");
    assert!(!text.contains("Donorname"), "{text}");
    // Never a private event's details in a channel post.
    let lines = hq_slack::commands::schedule_lines(&t.app.state, false).await.unwrap().join("\n");
    assert!(lines.contains("Busy") && !lines.contains("Doctor") && !lines.contains("Donorname"), "{lines}");

    assert!(ask("U0SAM", "raised").await["text"].as_str().unwrap().starts_with("Raised this week"));
    assert!(ask("U0SAM", "calls").await["text"].as_str().unwrap().starts_with("Call time this week"));
    assert!(ask("U0SAM", "help").await["text"].as_str().unwrap().contains("/hq task"));
    assert!(ask("U0SAM", "task Order yard signs").await["text"].as_str().unwrap().contains("Order yard signs"));
    let n: i64 = t.app.conn().query_row("SELECT COUNT(*) FROM tasks WHERE title = 'Order yard signs' AND assignee_id = ?1", [&t.app.user(Role::Owner).id], |r| r.get(0)).unwrap();
    assert_eq!(n, 1);

    // Unknown, a guest, another workspace and a removed account all get the same polite no.
    assert!(ask("U0OUT", "raised").await["text"].as_str().unwrap().starts_with("Sorry"));
    standin::with("cmd", |w| w.users.get_mut("U0ALEX").unwrap()["is_restricted"] = json!(true));
    assert!(ask("U0ALEX", "today").await["text"].as_str().unwrap().starts_with("Sorry"));
    standin::with("cmd", |w| {
        let u = w.users.get_mut("U0ALEX").unwrap();
        u["is_restricted"] = json!(false);
        u["team_id"] = json!("TELSEWHERE");
    });
    assert!(ask("U0ALEX", "today").await["text"].as_str().unwrap().starts_with("Sorry"));
    t.app.conn().execute("UPDATE users SET disabled_at = ?1 WHERE id = ?2", params![time::now(), t.app.user(Role::Owner).id]).unwrap();
    assert!(ask("U0SAM", "raised").await["text"].as_str().unwrap().starts_with("Sorry"));

    // A mention is answered to that person only.
    t.event("EvM", json!({ "type": "app_mention", "channel": "C0FIELD", "user": "U0OUT", "text": "<@UBOTHQ> raised", "ts": "1.000001" })).await;
    until("a private reply", || t.calls("chat.postEphemeral") == 1).await;
    assert_eq!(t.calls("chat.postMessage"), 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn posts_start_off_and_carry_counts_only() {
    let t = T::new("post").await;
    t.connect().await;
    t.pick("C0FIELD", "team").await;
    assert!(!hq_connections::slack::alert(&t.app.state, "big_gifts", "A gift").await.unwrap());
    posts::tick(&t.app.state).await.unwrap();
    assert_eq!(t.calls("chat.postMessage"), 0, "everything starts off");
    let now = time::now_utc().with_timezone(&t.app.state.settings.tz()).format("%H:%M").to_string();
    let body = json!({ "channel": "C0FIELD", "posts": { "morning": true, "morning_time": now, "call_blocks": true, "tasks": true }, "alerts": { "big_gifts": true, "approvals": false, "problems": false } });
    let (st, v) = t.owner().put("/api/slack/posts", body).await;
    assert_eq!(st, 200, "{v}");
    assert!(hq_connections::slack::alert(&t.app.state, "big_gifts", "A gift of $500 just came in through ActBlue.").await.unwrap());
    t.app.run_jobs().await;
    posts::tick(&t.app.state).await.unwrap();
    posts::tick(&t.app.state).await.unwrap();
    assert_eq!(t.calls("chat.postMessage"), 2, "the gift and one morning summary");

    let staff = t.app.user(Role::Staff).id.clone();
    let owner = t.app.user(Role::Owner).id.clone();
    hq_core::tasks::create(
        &t.app.state,
        hq_core::tasks::NewTask { title: "Call Pat Donorname".into(), notes: None, assignee_id: Some(staff), due_date: None, ref_type: None, ref_id: None, created_by: Some(owner) },
    )
    .await
    .unwrap();
    until("the task post", || t.calls("chat.postMessage") == 3).await;
    let all = standin::with("post", |w| w.messages["C0FIELD"].iter().map(|m| m["text"].as_str().unwrap_or("").to_string()).collect::<Vec<_>>().join("\n"));
    assert!(all.contains("A new task was assigned to") && !all.contains("Donorname"), "{all}");
}

#[tokio::test(flavor = "multi_thread")]
async fn the_sample_campaign_never_calls_out() {
    let t = T::new("samp").await;
    t.connect().await;
    t.app.state.settings.set("campaign.sample_data", &true, None).await.unwrap();
    runtime::of(&t.app.state).restart();
    settle().await;
    let calls = standin::with("samp", |w| w.calls.len());
    t.app.seed_demo().await;
    let c = t.app.as_role(Role::Candidate);
    let (_, v) = c.get("/api/slack/rooms").await;
    let names: Vec<&str> = v["items"].as_array().unwrap().iter().map(|r| r["title"].as_str().unwrap()).collect();
    assert_eq!(names, vec!["# field-team", "# press"]);
    assert_eq!(v["items"][0]["sample"], true);
    let (st, m) = c.post("/api/slack/rooms/C5AMP1EPRESS/messages", json!({ "body": "Practice" })).await;
    assert_eq!((st.as_u16(), m["status"].as_str()), (201, Some("ok")), "{m}");
    let id = m["id"].as_str().unwrap();
    assert_eq!(c.patch(&format!("/api/slack/messages/{id}"), json!({ "body": "Practice two" })).await.0, 200);
    assert_eq!(c.post(&format!("/api/slack/messages/{id}/reactions"), json!({ "name": "tada", "on": true })).await.0, 200);
    assert_eq!(c.delete(&format!("/api/slack/messages/{id}")).await.0, 200);
    assert!(!posts::send(&t.app.state, "nothing").await.unwrap());
    sync::run(&t.app.state, true).await.unwrap();
    let (st, v) = t.owner().post("/api/slack/connect", json!({ "bot_token": "xoxb-samp-2", "app_token": "xapp-samp-2" })).await;
    assert_eq!(st, 422, "{v}");
    assert_eq!(standin::with("samp", |w| w.calls.len()), calls, "nothing left the computer");
    hq_demo::clear(&t.app.state).await.unwrap();
    let left: i64 = t.app.conn().query_row("SELECT (SELECT COUNT(*) FROM sl_channels) + (SELECT COUNT(*) FROM sl_messages) + (SELECT COUNT(*) FROM sl_users WHERE id LIKE 'U5AMP1E%')", [], |r| r.get(0)).unwrap();
    assert_eq!(left, 0);
}
