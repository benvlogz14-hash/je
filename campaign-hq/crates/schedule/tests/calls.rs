//! Call time: the full screen for the person it is for, and what the team sees.

use chrono::{Duration as CDuration, Utc};
use hq_core::prelude::*;
use hq_devkit::test::TestApp;

async fn app() -> TestApp {
    hq_devkit::test::app(vec![hq_schedule::module()]).await
}

/// A call time block from `from` to `to` minutes from now, straight into the table (so midnight does not matter to the form).
async fn block(app: &TestApp, id: &str, from: i64, to: i64) {
    let now = Utc::now();
    let tz = hq_core::time::tz(&app.state);
    let (s, e) = (now + CDuration::minutes(from), now + CDuration::minutes(to));
    let id = id.to_string();
    app.state
        .db
        .call(move |c| {
            c.execute(
                "INSERT INTO sch_events (id, title, type_key, start_at, end_at, start_date, end_date, status, created_at, updated_at)
                 VALUES (?1, 'Call time', 'call_time', ?2, ?3, ?4, ?4, 'confirmed', ?5, ?5)",
                params![id, time::fmt(s), time::fmt(e), now.with_timezone(&tz).date_naive().to_string(), time::now()],
            )?;
            Ok(())
        })
        .await
        .unwrap();
}

#[tokio::test]
async fn start_come_back_and_say_how_many() {
    let app = app().await;
    let cand = app.as_role(Role::Candidate);
    let owner = app.as_role(Role::Owner);
    let staff = app.as_role(Role::Staff);
    block(&app, "ev1", -2, 60).await;

    let (st, v) = cand.get("/api/schedule/calls/now").await;
    assert_eq!(st, 200, "{v}");
    assert_eq!((v["show"].as_str(), v["block"]["event_id"].as_str()), (Some("ask"), Some("ev1")));
    assert_eq!(v["url"], "https://secure.actblue.com/");
    let (_, o) = owner.get("/api/schedule/calls/now").await;
    assert!(o["show"].is_null() && o["block"].is_null(), "the takeover is only on the candidate's screen: {o}");
    let (st, _) = staff.post("/api/schedule/calls/start", json!({ "event_id": "ev1" })).await;
    assert_eq!(st, 422, "nobody else can start her calls");

    // Later keeps quiet, Start opens it, Done asks for a number.
    let (_, v) = cand.post("/api/schedule/calls/later", json!({ "event_id": "ev1" })).await;
    assert!(v["show"].is_null(), "{v}");
    let (st, v) = cand.post("/api/schedule/calls/start", json!({ "event_id": "ev1" })).await;
    assert_eq!((st.as_u16(), v["show"].as_str()), (200, Some("calling")), "{v}");
    let id = v["session"]["id"].as_str().unwrap().to_string();
    let (_, t) = staff.get("/api/schedule/calls/team").await;
    assert_eq!(t["items"][0]["state"], "calling");
    let (st, _) = cand.post("/api/schedule/calls/finish", json!({ "id": id, "calls": -1 })).await;
    assert_eq!(st, 422);
    let (st, _) = staff.post("/api/schedule/calls/finish", json!({ "id": id, "calls": 3 })).await;
    assert_eq!(st, 404);
    let (_, v) = cand.post("/api/schedule/calls/finish", json!({ "id": id, "calls": 12 })).await;
    assert!(v["show"].is_null() && v["block"].is_null(), "a finished block does not come back: {v}");
    let (_, t) = staff.get("/api/schedule/calls/team").await;
    assert_eq!((t["items"][0]["state"].as_str(), t["calls"].as_i64(), t["done"].as_i64()), (Some("done"), Some(12), Some(1)));
    let told: i64 = app.state.db.call(|c| Ok(c.query_row("SELECT COUNT(*) FROM notifications WHERE title LIKE '%finished call time: 12 calls'", [], |r| r.get(0))?)).await.unwrap();
    assert!(told >= 1);

    // Calls outside any block.
    let (_, v) = cand.post("/api/schedule/calls/start", json!({})).await;
    assert_eq!(v["show"], "calling");
    let (_, again) = cand.post("/api/schedule/calls/start", json!({})).await;
    assert_eq!(again["session"]["id"], v["session"]["id"], "pressing Start twice is one session");
    cand.post("/api/schedule/calls/finish", json!({ "id": v["session"]["id"], "calls": 1 })).await;
    let (_, t) = staff.get("/api/schedule/calls/team").await;
    assert_eq!(t["calls"], 13);
}

#[tokio::test]
async fn skipped_late_and_missed() {
    let app = app().await;
    let cand = app.as_role(Role::Candidate);
    let staff = app.as_role(Role::Staff);
    block(&app, "late", -30, 30).await;
    assert_eq!(hq_schedule::calls::late(&app.state, Utc::now()).await.unwrap(), 1);
    assert_eq!(hq_schedule::calls::late(&app.state, Utc::now()).await.unwrap(), 0, "said once");
    let (_, t) = staff.get("/api/schedule/calls/team").await;
    assert_eq!(t["items"][0]["state"], "waiting");
    let (_, v) = cand.post("/api/schedule/calls/skip", json!({ "event_id": "late", "reason": "At the doctor" })).await;
    assert!(v["show"].is_null());
    let (_, t) = staff.get("/api/schedule/calls/team").await;
    assert_eq!((t["items"][0]["state"].as_str(), t["items"][0]["reason"].as_str()), (Some("skipped"), Some("At the doctor")));

    // A block from before this existed is never called missed; one after it is.
    block(&app, "old", -180, -120).await;
    let (_, t) = staff.get("/api/schedule/calls/team").await;
    assert_eq!(t["missed"], 0);
    let s = hq_schedule::calls::CallSettings { since: Some(time::fmt(Utc::now() - CDuration::days(3))), ..Default::default() };
    app.state.settings.set("schedule.calls", &s, None).await.unwrap();
    let (_, t) = staff.get("/api/schedule/calls/team").await;
    assert_eq!(t["missed"], 1);
}

#[tokio::test]
async fn settings_and_who_may() {
    let app = app().await;
    let staff = app.as_role(Role::Staff);
    let viewer = app.as_role(Role::Viewer);
    let cand = app.as_role(Role::Candidate);
    assert_eq!(viewer.get("/api/schedule/calls/now").await.0, 403);
    assert_eq!(viewer.get("/api/schedule/calls/team").await.0, 403);
    assert_eq!(staff.patch("/api/schedule/calls/settings", json!({ "url": "https://evil.example/" })).await.0, 422);
    assert_eq!(staff.patch("/api/schedule/calls/settings", json!({ "url": "https://secure.actblue.com/x/call-time" })).await.0, 200);
    let (_, v) = cand.get("/api/schedule/calls/now").await;
    assert_eq!((v["url"].as_str(), v["url_set"].as_bool()), (Some("https://secure.actblue.com/x/call-time"), Some(true)));
    block(&app, "b", 0, 60).await;
    staff.patch("/api/schedule/calls/settings", json!({ "on": false })).await;
    let (_, v) = cand.get("/api/schedule/calls/now").await;
    assert!(v["show"].is_null(), "switched off, the screen never comes up by itself: {v}");
}
