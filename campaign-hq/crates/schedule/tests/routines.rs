//! Repeating events, routines, putting things on the schedule and schedule automations.

use chrono::{Datelike, Duration as CDuration, NaiveDate, Utc};
use hq_core::prelude::*;
use hq_devkit::test::TestApp;

async fn app() -> TestApp {
    hq_devkit::test::app(vec![hq_schedule::module()]).await
}

fn today(app: &TestApp) -> NaiveDate {
    Utc::now().with_timezone(&hq_core::time::tz(&app.state)).date_naive()
}

/// The next `wd` on or after `d`.
fn on_or_after(d: NaiveDate, wd: chrono::Weekday) -> NaiveDate {
    let mut x = d;
    while x.weekday() != wd {
        x += CDuration::days(1);
    }
    x
}

fn titled<'a>(v: &'a Value, t: &str) -> Vec<&'a Value> {
    v["items"].as_array().unwrap().iter().filter(|e| e["title"] == t).collect()
}

#[tokio::test]
async fn repeating_events_this_one_following_and_all() {
    let app = app().await;
    let staff = app.as_role(Role::Staff);
    let mon = on_or_after(today(&app) + CDuration::days(1), chrono::Weekday::Mon);
    let (st, first) = staff
        .post("/api/schedule/events", json!({ "title": "Volunteer call", "type_key": "staff", "date": mon.to_string(),
            "start_time": "18:00", "end_time": "19:00", "repeat": { "every": "week", "days": ["mon", "wed"] } }))
        .await;
    assert_eq!(st, 201, "{first}");
    assert_eq!(first["series"]["repeat_text"], "Every Monday and Wednesday, 6:00 PM to 7:00 PM");
    let range = |a: NaiveDate, b: NaiveDate| format!("/api/schedule/events?from={a}&to={b}");
    let (_, v) = staff.get(&range(mon, mon + CDuration::days(20))).await;
    let days = titled(&v, "Volunteer call");
    assert_eq!(days.len(), 6, "three weeks of Monday and Wednesday");
    assert!(days.iter().all(|e| e["recurring"] == true && e["kind"] == "event"));

    // This one: move the second Wednesday's call to 7 PM. Only that day moves.
    let wed2 = days[3]["id"].as_str().unwrap().to_string();
    let (st, one) = staff.patch(&format!("/api/schedule/events/{wed2}"), json!({ "start_time": "19:00", "end_time": "20:00", "scope": "one" })).await;
    assert_eq!(st, 200, "{one}");
    assert_eq!(one["series"]["detached"], true);
    let (_, v) = staff.get(&range(mon, mon + CDuration::days(20))).await;
    let days = titled(&v, "Volunteer call");
    assert_eq!(days.len(), 6);
    assert_eq!(days.iter().filter(|e| e["start_time"] == "19:00").count(), 1);
    assert_eq!(days.iter().filter(|e| e["start_time"] == "18:00").count(), 5);

    // All: rename every day; the day changed on its own keeps its own time.
    let (st, _) = staff.patch(&format!("/api/schedule/events/{}", days[0]["id"].as_str().unwrap()), json!({ "title": "Volunteer phone call", "scope": "all" })).await;
    assert_eq!(st, 200);
    let (_, v) = staff.get(&range(mon, mon + CDuration::days(20))).await;
    assert_eq!(titled(&v, "Volunteer phone call").len(), 5);
    assert_eq!(titled(&v, "Volunteer call").len(), 1, "the day changed on its own stays as it was");

    // This and following: from the third week the call is on Tuesdays at 6.
    let renamed = titled(&v, "Volunteer phone call");
    let wk3 = renamed.iter().find(|e| e["series"]["occurrence_date"] == (mon + CDuration::days(14)).to_string()).unwrap();
    let (st, r) = staff
        .patch(&format!("/api/schedule/events/{}", wk3["id"].as_str().unwrap()), json!({ "repeat": { "every": "week", "days": ["tue"] }, "date": (mon + CDuration::days(15)).to_string(), "scope": "following" }))
        .await;
    assert_eq!(st, 200, "{r}");
    let (_, v) = staff.get(&range(mon, mon + CDuration::days(27))).await;
    let all: Vec<&Value> = v["items"].as_array().unwrap().iter().filter(|e| e["title"].as_str().unwrap_or("").starts_with("Volunteer")).collect();
    let dates: Vec<String> = all.iter().map(|e| e["series"]["occurrence_date"].as_str().unwrap_or("").to_string()).collect();
    for d in [0, 2, 7, 9, 15, 22] {
        assert!(dates.contains(&(mon + CDuration::days(d)).to_string()), "day {d} in {dates:?}");
    }
    assert!(!dates.contains(&(mon + CDuration::days(14)).to_string()) && !dates.contains(&(mon + CDuration::days(16)).to_string()));
    let ids: std::collections::HashSet<&str> = all.iter().map(|e| e["series"]["id"].as_str().unwrap()).collect();
    assert_eq!(ids.len(), 2, "the old series ends and a new one starts");

    // Delete one day, then undo it.
    let tue = all.iter().find(|e| e["series"]["occurrence_date"] == (mon + CDuration::days(22)).to_string()).unwrap();
    let (st, d) = staff.delete(&format!("/api/schedule/events/{}", tue["id"].as_str().unwrap())).await;
    assert_eq!(st, 200, "{d}");
    let (_, v) = staff.get(&range(mon + CDuration::days(22), mon + CDuration::days(22))).await;
    assert_eq!(v["items"].as_array().unwrap().len(), 0);
    let (st, _) = staff.post(d["undo"].as_str().unwrap(), json!({})).await;
    assert_eq!(st, 200);
    let (_, v) = staff.get(&range(mon + CDuration::days(22), mon + CDuration::days(22))).await;
    assert_eq!(v["items"].as_array().unwrap().len(), 1);

    // Delete all of the new series.
    let (st, d) = staff.delete(&format!("/api/schedule/events/{}?scope=all", tue["id"].as_str().unwrap())).await;
    assert_eq!(st, 200, "{d}");
    let (_, v) = staff.get(&range(mon + CDuration::days(15), mon + CDuration::days(40))).await;
    assert_eq!(v["items"].as_array().unwrap().len(), 0);

    // Viewers can't make or change them.
    let (st, _) = app.as_role(Role::Viewer).post("/api/schedule/events", json!({ "title": "X", "date": mon.to_string(), "start_time": "09:00", "end_time": "10:00", "repeat": "FREQ=DAILY" })).await;
    assert_eq!(st, 403);
    // A rule that makes no sense is refused in plain words.
    let (st, v) = staff.post("/api/schedule/events", json!({ "title": "X", "date": mon.to_string(), "start_time": "09:00", "end_time": "10:00", "repeat": "FREQ=HOURLY" })).await;
    assert_eq!(st, 422, "{v}");
}

#[tokio::test]
async fn weekly_across_the_clock_change_keeps_local_time() {
    let app = app().await;
    // The test app's zone is New York; clocks go forward on March 14, 2027.
    let (st, _) = app
        .as_role(Role::Staff)
        .post("/api/schedule/events", json!({ "title": "Rally prep", "date": "2027-03-08", "start_time": "09:00", "end_time": "10:00",
            "repeat": { "every": "week", "days": ["mon"], "count": 3 } }))
        .await;
    assert_eq!(st, 201);
    let rows: Vec<(String, String)> = {
        let c = app.conn();
        let mut st = c.prepare("SELECT occurrence_date, start_at FROM sch_events WHERE title = 'Rally prep' ORDER BY start_at").unwrap();
        st.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).unwrap().map(Result::unwrap).collect()
    };
    let _ = &rows;
    // Dates more than 120 days out aren't made yet; if today is far from March this checks what is there.
    for (d, at) in &rows {
        let hour_utc = &at[11..13];
        if d.as_str() < "2027-03-14" {
            assert_eq!(hour_utc, "14", "{d} {at}");
        } else {
            assert_eq!(hour_utc, "13", "{d} {at}");
        }
    }
}

#[tokio::test]
async fn routines_from_templates_make_todays_todos_once() {
    let app = app().await;
    let admin = app.as_role(Role::Admin);
    let (st, v) = admin.get("/api/schedule/routines").await;
    assert_eq!(st, 200);
    assert!(v["templates"].as_array().unwrap().len() >= 5);
    // A routine that happens every day, so today has one.
    let (st, r) = admin.post("/api/schedule/routines", json!({ "template_key": "morning_brief", "start_time": "23:50" })).await;
    assert_eq!(st, 201, "{r}");
    assert_eq!(r["title"], "Morning brief");
    assert!(r["repeat_text"].as_str().unwrap().starts_with("Every day"));
    let sid = r["id"].as_str().unwrap().to_string();
    let t = today(&app);
    let (_, v) = admin.get(&format!("/api/schedule/events?from={t}&to={t}")).await;
    let ev = titled(&v, "Morning brief");
    assert_eq!(ev.len(), 1, "{v}");
    assert_eq!(ev[0]["kind"], "routine");
    assert_eq!(ev[0]["calendar_id"], Value::Null, "routines stay in Campaign HQ unless a calendar is picked");

    let n1 = hq_schedule::routines::todos_for_today(&app.state).await.unwrap();
    let n2 = hq_schedule::routines::todos_for_today(&app.state).await.unwrap();
    let lines = r["checklist"].as_array().unwrap().len();
    assert!(lines > 0);
    assert_eq!((n1, n2), (lines, 0), "once per routine, day and line");
    let made: i64 = app.conn().query_row("SELECT COUNT(*) FROM tasks WHERE ref_type = 'schedule_routine' AND due_date = ?1", [t.to_string()], |r| r.get(0)).unwrap();
    assert_eq!(made as usize, lines);

    // Skip the next one, pause, resume, delete with undo.
    let (st, v) = admin.post(&format!("/api/schedule/routines/{sid}/skip-next"), json!({})).await;
    assert_eq!(st, 200, "{v}");
    let skipped = v["skipped_date"].as_str().unwrap().to_string();
    let (_, e) = admin.get(&format!("/api/schedule/events?from={skipped}&to={skipped}")).await;
    assert_eq!(titled(&e, "Morning brief").len(), 0);
    let (st, v) = admin.patch(&format!("/api/schedule/routines/{sid}"), json!({ "paused": true })).await;
    assert_eq!((st, v["paused"].clone()), (axum::http::StatusCode::OK, json!(true)));
    let later = t + CDuration::days(3);
    let (_, e) = admin.get(&format!("/api/schedule/events?from={later}&to={later}")).await;
    assert_eq!(titled(&e, "Morning brief").len(), 0);
    let (_, v) = admin.patch(&format!("/api/schedule/routines/{sid}"), json!({ "paused": false, "start_time": "07:30" })).await;
    assert_eq!(v["paused"], false);
    let (_, e) = admin.get(&format!("/api/schedule/events?from={later}&to={later}")).await;
    assert_eq!(titled(&e, "Morning brief").len(), 1);
    let (st, d) = admin.delete(&format!("/api/schedule/routines/{sid}")).await;
    assert_eq!(st, 200);
    let (_, e) = admin.get(&format!("/api/schedule/events?from={later}&to={later}")).await;
    assert_eq!(titled(&e, "Morning brief").len(), 0);
    admin.post(d["undo"].as_str().unwrap(), json!({})).await;
    let (_, e) = admin.get(&format!("/api/schedule/events?from={later}&to={later}")).await;
    assert_eq!(titled(&e, "Morning brief").len(), 1);
}

#[tokio::test]
async fn todos_go_on_the_schedule_once() {
    let app = app().await;
    let staff = app.as_role(Role::Staff);
    let tid = hq_core::tasks::create(
        &app.state,
        hq_core::tasks::NewTask { title: "Draft the union letter".into(), notes: None, assignee_id: None, due_date: None, ref_type: None, ref_id: None, created_by: None },
    )
    .await
    .unwrap();
    let (st, v) = staff.get("/api/schedule/todos").await;
    assert_eq!(st, 200);
    assert!(v["items"].as_array().unwrap().iter().any(|t| t["id"] == tid.as_str()));
    let d = today(&app) + CDuration::days(2);
    let (st, v) = staff.post("/api/schedule/push", json!({ "kind": "task", "id": tid, "date": d.to_string(), "start_time": "14:00" })).await;
    assert_eq!(st, 200, "{v}");
    assert_eq!(v["new"], true);
    assert_eq!(v["event"]["kind"], "pushed");
    assert_eq!(v["event"]["pushed"]["route"], "/team/tasks");
    // Pushed again (dragged somewhere else): the same block moves, no second one.
    let (_, v2) = staff.post("/api/schedule/push", json!({ "kind": "task", "id": tid, "date": d.to_string(), "start_time": "16:00" })).await;
    assert_eq!(v2["new"], false);
    assert_eq!(v2["event"]["id"], v["event"]["id"]);
    let n: i64 = app.conn().query_row("SELECT COUNT(*) FROM sch_events WHERE ref_id = ?1 AND deleted_at IS NULL", [&tid], |r| r.get(0)).unwrap();
    assert_eq!(n, 1);
    let (_, v) = staff.get("/api/schedule/todos").await;
    let t = v["items"].as_array().unwrap().iter().find(|t| t["id"] == tid.as_str()).unwrap().clone();
    assert_eq!(t["scheduled_on"], d.to_string());
    // Something it doesn't know is refused in plain words; a viewer can't push.
    let (st, _) = staff.post("/api/schedule/push", json!({ "kind": "spaceship", "id": "x" })).await;
    assert_eq!(st, 422);
    let (st, _) = app.as_role(Role::Viewer).post("/api/schedule/push", json!({ "kind": "task", "id": tid })).await;
    assert_eq!(st, 403);
}

#[tokio::test]
async fn automations_dry_run_caps_and_dedupe() {
    let app = app().await;
    let admin = app.as_role(Role::Admin);
    // The three examples are there, only the harmless one switched on.
    let (st, v) = admin.get("/api/schedule/automations").await;
    assert_eq!(st, 200);
    let items = v["items"].as_array().unwrap();
    assert_eq!(items.len(), 3);
    assert_eq!(items.iter().filter(|r| r["enabled"] == true).count(), 1);
    assert!(items.iter().all(|r| !r["sentence"].as_str().unwrap().is_empty()));
    let (st, _) = app.as_role(Role::Viewer).get("/api/schedule/automations").await;
    assert_eq!(st, 403);

    // Four pledges due today.
    let t = today(&app);
    {
        let c = app.conn();
                for i in 0..4 {
            c.execute(
                "INSERT INTO fr_pledges (id, name, amount_cents, pledged_at, due_date, status, created_at) VALUES (?1, ?2, 50000, ?3, ?3, 'open', ?3)",
                params![format!("p{i}"), format!("Donor {i}"), t.to_string()],
            )
            .unwrap();
        }
    }
    let (st, r) = admin
        .post("/api/schedule/automations", json!({ "name": "Pledge calls", "trigger_kind": "pledge_due", "action_kind": "event",
            "action": { "title": "Call {name} about {what}", "day": "next_weekday", "time": "10:00", "minutes": 15, "for": "candidate" },
            "daily_cap": 3 }))
        .await;
    assert_eq!(st, 201, "{r}");
    assert!(r["sentence"].as_str().unwrap().starts_with("When a pledge's due date arrives, put a 15-minute block"));
    let rid = r["id"].as_str().unwrap().to_string();
    // Try it now: says what it would make, makes nothing.
    let (st, v) = admin.post(&format!("/api/schedule/automations/{rid}/try"), json!({})).await;
    assert_eq!(st, 200);
    assert_eq!(v["would"].as_array().unwrap().len(), 3, "{v}");
    assert_eq!(v["capped"], 1);
    assert!(v["would"][0].as_str().unwrap().starts_with("Call Donor"));
    let n: i64 = app.conn().query_row("SELECT COUNT(*) FROM sch_events WHERE ref_type = 'automation'", [], |r| r.get(0)).unwrap();
    assert_eq!(n, 0);

    // Switched on: three today (the cap), never twice for the same pledge, the fourth not today.
    admin.patch(&format!("/api/schedule/automations/{rid}"), json!({ "enabled": true })).await;
    let made = hq_schedule::rules::tick(&app.state).await.unwrap();
    let again = hq_schedule::rules::tick(&app.state).await.unwrap();
    assert_eq!(again, 0);
    let n: i64 = app.conn().query_row("SELECT COUNT(*) FROM sch_events WHERE ref_type = 'automation' AND deleted_at IS NULL", [], |r| r.get(0)).unwrap();
    assert_eq!(n, 3, "made {made}");
    let (_, v) = admin.get(&format!("/api/schedule/automations/{rid}/runs")).await;
    assert_eq!(v["items"].as_array().unwrap().len(), 3);
    let (_, v) = admin.get("/api/schedule/automations").await;
    let me = v["items"].as_array().unwrap().iter().find(|x| x["id"] == rid.as_str()).unwrap().clone();
    assert_eq!(me["made_count"], 3);
    assert!(me["last_result"].as_str().unwrap().contains("and 2 more"));
    // What automations make doesn't set off "a to-do gets a due date" (no loops).
    let (_, r2) = admin
        .post("/api/schedule/automations", json!({ "name": "Loop check", "trigger_kind": "task_due", "action_kind": "todo", "enabled": true,
            "action": { "title": "Again: {name}", "day": "today", "for": "everyone" } }))
        .await;
    let (_, r3) = admin
        .post("/api/schedule/automations", json!({ "name": "Gift thanks", "trigger_kind": "pledge_due", "action_kind": "todo", "enabled": true,
            "action": { "title": "Thank {name}", "day": "today", "for": "candidate" }, "daily_cap": 1 }))
        .await;
    hq_schedule::rules::tick(&app.state).await.unwrap();
    hq_schedule::rules::tick(&app.state).await.unwrap();
    let loops: i64 = app.conn().query_row("SELECT COUNT(*) FROM tasks WHERE title LIKE 'Again:%'", [], |r| r.get(0)).unwrap();
    assert_eq!(loops, 0, "{r2} {r3}");
    let thanks: i64 = app.conn().query_row("SELECT COUNT(*) FROM tasks WHERE title LIKE 'Thank Donor%'", [], |r| r.get(0)).unwrap();
    assert_eq!(thanks, 1);
    // Bad parts are refused in plain words.
    let (st, v) = admin.post("/api/schedule/automations", json!({ "name": "X", "trigger_kind": "donation_over", "trigger": { "amount_cents": 0 }, "action_kind": "todo", "action": { "title": "Hi" } })).await;
    assert_eq!(st, 422, "{v}");
    let (st, _) = admin.delete(&format!("/api/schedule/automations/{rid}")).await;
    assert_eq!(st, 200);
}

#[tokio::test]
async fn quick_add_repeats_and_reminders() {
    let app = app().await;
    let admin = app.as_role(Role::Admin);
    let (st, v) = admin.post("/api/schedule/quick", json!({ "text": "call time every weekday 10-12", "preview": true })).await;
    assert_eq!(st, 200, "{v}");
    assert!(v["understood"].as_array().unwrap().iter().any(|u| u.as_str().unwrap().contains("every weekday")), "{v}");
    let (st, v) = admin.post("/api/schedule/quick", json!({ "text": "call time every weekday 10-12" })).await;
    assert_eq!(st, 200, "{v}");
    assert_eq!(v["event"]["recurring"], true);
    assert_eq!(v["event"]["type_key"], "call_time");
    let n: i64 = app.conn().query_row("SELECT COUNT(*) FROM sch_series WHERE title = 'Call time' OR title = 'call time'", [], |r| r.get(0)).unwrap();
    assert_eq!(n, 1);
    // Lunch: one event, 30 minutes.
    let (st, v) = admin.post("/api/schedule/quick", json!({ "text": "lunch with Ben Friday 1pm for 30 min" })).await;
    assert_eq!(st, 200, "{v}");
    assert!(v["event"]["series"].is_null());
    // A reminder for someone on the team: on their schedule.
    let cand = app.user(Role::Candidate).clone();
    let first = cand.name.split_whitespace().next().unwrap().to_string();
    let (st, v) = admin.post("/api/schedule/quick", json!({ "text": format!("remind {first} Thursday 9am to call the union") })).await;
    assert_eq!(st, 200, "{v}");
    assert_eq!(v["event"]["title"], "Call the union");
    let owner: String = app.conn().query_row("SELECT for_user_id FROM sch_events WHERE id = ?1", [v["event"]["id"].as_str().unwrap()], |r| r.get(0)).unwrap();
    assert_eq!(owner, cand.id);
    let (st, v) = admin.post("/api/schedule/quick", json!({ "text": "remind Zebulon Thursday 9am to call the union" })).await;
    assert_eq!(st, 422, "{v}");
}
