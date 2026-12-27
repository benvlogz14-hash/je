//! API tests for the schedule: permissions, events, private events, briefings, requests, quick add, the day sheet,
//! key dates, the iCal feed and calendar links.

use hq_core::prelude::*;
use hq_devkit::test::TestApp;

async fn app() -> TestApp {
    hq_devkit::test::app(vec![hq_schedule::module()]).await
}

fn ev(title: &str, date: &str, start: &str, end: &str) -> Value {
    json!({ "title": title, "type_key": "meet_greet", "date": date, "start_time": start, "end_time": end })
}

#[tokio::test]
async fn signed_out_gets_nothing() {
    let app = app().await;
    for path in [
        "/api/schedule/events", "/api/schedule/today", "/api/schedule/types", "/api/schedule/requests",
        "/api/schedule/daysheet", "/api/schedule/calendars", "/api/schedule/google", "/api/schedule/feed",
        "/api/schedule/presets", "/api/schedule/key-dates", "/api/schedule/settings",
    ] {
        let (st, _) = app.anonymous().get(path).await;
        assert_eq!(st, 401, "{path}");
    }
    let (st, _) = app.anonymous().post("/api/schedule/events", ev("X", "2027-01-05", "10:00", "11:00")).await;
    assert_eq!(st, 401);
    // Every change needs the request header.
    let (st, _) = app
        .as_role(Role::Staff)
        .without_request_header()
        .post("/api/schedule/events", ev("X", "2027-01-05", "10:00", "11:00"))
        .await;
    assert_eq!(st, 403);
}

#[tokio::test]
async fn types_are_seeded_once_and_editable() {
    let app = app().await;
    let (st, v) = app.as_role(Role::Viewer).get("/api/schedule/types").await;
    assert_eq!(st, 200);
    let items = v["items"].as_array().unwrap();
    assert!(items.iter().any(|t| t["key"] == "call_time" && t["tone"] == "mint"));
    assert!(items.iter().any(|t| t["key"] == "deadline" && t["default_minutes"] == 0));
    let (st, _) = app.as_role(Role::Staff).patch("/api/schedule/types/press", json!({ "label": "Media" })).await;
    assert_eq!(st, 403);
    let (st, _) = app.as_role(Role::Admin).patch("/api/schedule/types/press", json!({ "label": "Media", "tone": "rose" })).await;
    assert_eq!(st, 200);
    let (st, _) = app.as_role(Role::Admin).patch("/api/schedule/types/press", json!({ "tone": "neon" })).await;
    assert_eq!(st, 422);
    let (st, v) = app.as_role(Role::Admin).post("/api/schedule/types", json!({ "label": "Parade", "tone": "peach", "default_minutes": 120 })).await;
    assert_eq!(st, 201);
    assert_eq!(v["key"], "parade");
}

#[tokio::test]
async fn events_crud_and_range() {
    let app = app().await;
    let staff = app.as_role(Role::Staff);
    let (st, v) = staff.post("/api/schedule/events", json!({
        "title": "Coffee with the Main Street merchants", "type_key": "meet_greet", "date": "2027-01-05",
        "start_time": "18:00", "end_time": "19:30", "location": "Corner Cafe", "address": "12 Main St",
        "travel_before_min": 20, "briefing": { "purpose": "Meet small business owners", "attendees": "Pat Example (gave $500)" }
    })).await;
    assert_eq!(st, 201, "{v}");
    let id = v["id"].as_str().unwrap().to_string();
    assert_eq!(v["start_at"], "2027-01-05T23:00:00Z");
    assert_eq!(v["start_time"], "18:00");
    assert_eq!(v["leave_by"], "2027-01-05T22:30:00Z");
    assert!(v["map_url"].as_str().unwrap().contains("12%20Main%20St"));
    assert_eq!(v["can_edit"], true);

    // In the range, with the exact list shape other screens rely on.
    let (st, v) = app.as_role(Role::Viewer).get("/api/schedule/events?from=2027-01-05&to=2027-01-05").await;
    assert_eq!(st, 200);
    assert_eq!(v["items"].as_array().unwrap().len(), 1);
    // Viewers never see donor details in a briefing.
    assert_eq!(v["items"][0]["briefing"], json!({ "purpose": "Meet small business owners" }));
    assert_eq!(v["items"][0]["can_edit"], false);
    let (_, v) = app.as_role(Role::Viewer).get(&format!("/api/schedule/events/{id}")).await;
    assert!(v["briefing"].get("attendees").is_none());
    let (_, v) = staff.get(&format!("/api/schedule/events/{id}")).await;
    assert_eq!(v["briefing"]["attendees"], "Pat Example (gave $500)");
    // Out of range.
    let (_, v) = staff.get("/api/schedule/events?from=2027-01-06&to=2027-01-07").await;
    assert_eq!(v["items"].as_array().unwrap().len(), 0);

    // Viewers can't change anything.
    let (st, _) = app.as_role(Role::Viewer).patch(&format!("/api/schedule/events/{id}"), json!({ "title": "x" })).await;
    assert_eq!(st, 403);
    let (st, _) = app.as_role(Role::Viewer).post("/api/schedule/events", ev("x", "2027-01-05", "10:00", "11:00")).await;
    assert_eq!(st, 403);

    // A drag moves it by exact times; a partial briefing keeps the other fields.
    let (st, v) = staff.patch(&format!("/api/schedule/events/{id}"), json!({
        "start_at": "2027-01-06T15:00:00Z", "end_at": "2027-01-06T16:00:00Z", "briefing": { "attire": "Business casual" }
    })).await;
    assert_eq!(st, 200, "{v}");
    assert_eq!(v["start_date"], "2027-01-06");
    assert_eq!(v["briefing"]["purpose"], "Meet small business owners");
    assert_eq!(v["briefing"]["attire"], "Business casual");
    let (_, h) = staff.get(&format!("/api/schedule/events/{id}/history")).await;
    assert!(h["items"][0]["summary"].as_str().unwrap().contains("time"));

    // Bad input gets plain messages.
    let (st, v) = staff.patch(&format!("/api/schedule/events/{id}"), json!({ "date": "2027-01-06", "start_time": "18:00", "end_time": "17:00" })).await;
    assert_eq!(st, 422);
    assert!(v["error"].as_str().unwrap_or(&v.to_string()).contains("end time"));
    let (st, _) = staff.patch(&format!("/api/schedule/events/{id}"), json!({ "link": "javascript:alert(1)" })).await;
    assert_eq!(st, 422);
    let (st, _) = staff.patch(&format!("/api/schedule/events/{id}"), json!({ "type_key": "nope" })).await;
    assert_eq!(st, 422);
    let (st, _) = staff.post("/api/schedule/events", json!({ "date": "2027-01-05" })).await;
    assert_eq!(st, 422);

    // Delete, then undo.
    let (st, _) = staff.delete(&format!("/api/schedule/events/{id}")).await;
    assert_eq!(st, 200);
    let (_, v) = staff.get("/api/schedule/events?from=2027-01-06&to=2027-01-06").await;
    assert_eq!(v["items"].as_array().unwrap().len(), 0);
    let (st, v) = staff.post(&format!("/api/schedule/events/{id}/restore"), json!({})).await;
    assert_eq!(st, 200);
    assert!(v["deleted_at"].is_null());
}

#[tokio::test]
async fn private_events_and_warnings() {
    let app = app().await;
    let cand = app.as_role(Role::Candidate);
    let (st, p) = cand.post("/api/schedule/events", json!({
        "title": "Doctor", "type_key": "personal", "date": "2027-01-05", "start_time": "14:00", "end_time": "15:00",
        "location": "Clinic", "private": true
    })).await;
    assert_eq!(st, 201);
    let pid = p["id"].as_str().unwrap().to_string();
    // Staff can't make private events, and see "Busy" with no details.
    let (st, _) = app.as_role(Role::Staff).post("/api/schedule/events", json!({
        "title": "Secret", "date": "2027-01-05", "start_time": "09:00", "private": true
    })).await;
    assert_eq!(st, 403);
    let (st, _) = app.as_role(Role::Staff).post("/api/schedule/events", ev("Town hall", "2027-01-05", "14:30", "16:00")).await;
    assert_eq!(st, 201);
    let (_, v) = app.as_role(Role::Staff).get("/api/schedule/events?from=2027-01-05&to=2027-01-05").await;
    let busy = v["items"].as_array().unwrap().iter().find(|e| e["id"] == json!(pid)).unwrap().clone();
    assert_eq!(busy["title"], "Busy");
    assert!(busy.get("location").is_none());
    assert!(!v.to_string().contains("Doctor") && !v.to_string().contains("Clinic"));
    // Overlap warnings name it only as "a private event".
    let w = v["warnings"].as_array().unwrap();
    assert!(!w.is_empty());
    assert!(w.iter().all(|x| !x["message"].as_str().unwrap().contains("Doctor")));
    let (st, _) = app.as_role(Role::Staff).patch(&format!("/api/schedule/events/{pid}"), json!({ "title": "x" })).await;
    assert_eq!(st, 403);
    // Searching can't find it by its hidden title.
    let (_, v) = app.as_role(Role::Staff).get("/api/schedule/events?from=2027-01-05&to=2027-01-05&q=doctor").await;
    assert_eq!(v["items"].as_array().unwrap().len(), 0);
    let (_, v) = cand.get("/api/schedule/events?from=2027-01-05&to=2027-01-05&q=doctor").await;
    assert_eq!(v["items"].as_array().unwrap().len(), 1);
    // The admin sees it in full.
    let (_, v) = app.as_role(Role::Admin).get(&format!("/api/schedule/events/{pid}")).await;
    assert_eq!(v["title"], "Doctor");
}

#[tokio::test]
async fn filters_are_never_sql() {
    let app = app().await;
    let staff = app.as_role(Role::Staff);
    staff.post("/api/schedule/events", ev("Rally", "2027-01-05", "10:00", "11:00")).await;
    for q in [
        "type=meet_greet'%20OR%201=1--",
        "q=%27%20OR%20%271%27=%271",
        "calendar=x%22);DROP%20TABLE%20sch_events;--",
        "status=confirmed%27--",
        "from=2027-01-05%27&to=2027-01-05",
    ] {
        let (st, v) = staff.get(&format!("/api/schedule/events?from=2027-01-05&to=2027-01-05&{q}")).await;
        assert!(st == 200 || st == 422 || st == 400, "{q}: {st}");
        if st == 200 {
            assert_eq!(v["items"].as_array().unwrap().len(), 0, "{q}");
        }
    }
    let (_, v) = staff.get("/api/schedule/events?from=2027-01-05&to=2027-01-05").await;
    assert_eq!(v["items"].as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn today_has_the_exact_shape() {
    let app = app().await;
    let tz = time::tz(&app.state);
    let today = time::today(tz);
    let staff = app.as_role(Role::Staff);
    staff.post("/api/schedule/events", json!({ "title": "All day thing", "date": today, "all_day": true })).await;
    staff.post("/api/schedule/events", json!({ "title": "Late meeting", "date": today, "start_time": "23:00", "end_time": "23:59" })).await;
    let (st, v) = app.as_role(Role::Viewer).get("/api/schedule/today").await;
    assert_eq!(st, 200);
    assert_eq!(v["date"], json!(today));
    assert_eq!(v["items"].as_array().unwrap().len(), 2);
    assert!(v.get("next").is_some());
}

#[tokio::test]
async fn quick_add_reads_the_example() {
    let app = app().await;
    let (st, v) = app
        .as_role(Role::Staff)
        .post("/api/schedule/quick", json!({ "text": "Lunch with the teachers union Friday 1pm for 30 min at Luigi's", "preview": true }))
        .await;
    assert_eq!(st, 200, "{v}");
    assert_eq!(v["preview"]["title"], "Lunch with the teachers union");
    assert_eq!(v["preview"]["start_time"], "13:00");
    assert_eq!(v["preview"]["end_time"], "13:30");
    assert_eq!(v["preview"]["location"], "Luigi's");
    // Preview saves nothing; the real one does.
    let (_, list) = app.as_role(Role::Staff).get("/api/schedule/events?from=2020-01-01&to=2020-12-31").await;
    assert_eq!(list["items"].as_array().unwrap().len(), 0);
    let (st, v) = app.as_role(Role::Staff).post("/api/schedule/quick", json!({ "text": "Call time tomorrow 10am" })).await;
    assert_eq!(st, 200);
    assert_eq!(v["event"]["type_key"], "call_time");
    assert_eq!(v["event"]["end_time"], "12:00");
    let (st, _) = app.as_role(Role::Viewer).post("/api/schedule/quick", json!({ "text": "x tomorrow" })).await;
    assert_eq!(st, 403);
    let (st, _) = app.as_role(Role::Staff).post("/api/schedule/quick", json!({ "text": "  " })).await;
    assert_eq!(st, 422);
}

#[tokio::test]
async fn requests_go_through_approvals() {
    let app = app().await;
    let viewer = app.as_role(Role::Viewer);
    let viewer_id = app.user(Role::Viewer).id.clone();
    let (st, v) = viewer.post("/api/schedule/requests", json!({
        "title": "Speak at the library friends' breakfast", "date": "2027-02-10", "start_time": "08:00", "end_time": "09:00",
        "location": "Main library", "organization": "Friends of the Library", "contact_name": "Robin Sample",
        "contact_email": "robin@example.org", "contact_phone": "555-0100", "crowd": "About 40 people", "private": true
    })).await;
    assert_eq!(st, 201, "{v}");
    let id = v["id"].as_str().unwrap().to_string();
    assert_eq!(v["status"], "requested");
    assert_eq!(v["private"], false);
    // The viewer sees their own request without contact details; staff see contact details.
    assert!(v["request"].get("contact_email").is_none());
    let (_, list) = app.as_role(Role::Staff).get("/api/schedule/requests").await;
    assert_eq!(list["items"][0]["request"]["contact_email"], "robin@example.org");
    // It is not on the calendar yet.
    let (_, cal) = app.as_role(Role::Staff).get("/api/schedule/events?from=2027-02-10&to=2027-02-10").await;
    assert_eq!(cal["items"].as_array().unwrap().len(), 0);
    // An approval is waiting.
    let n: i64 = app.conn().query_row("SELECT COUNT(*) FROM approvals WHERE kind = 'schedule_request' AND status = 'pending'", [], |r| r.get(0)).unwrap();
    assert_eq!(n, 1);
    // Staff can't decide; the candidate can.
    let (st, _) = app.as_role(Role::Staff).post(&format!("/api/schedule/requests/{id}/decide"), json!({ "decision": "confirm" })).await;
    assert_eq!(st, 403);
    let (st, v) = app.as_role(Role::Candidate).post(&format!("/api/schedule/requests/{id}/decide"), json!({ "decision": "confirm", "note": "Happy to" })).await;
    assert_eq!(st, 200, "{v}");
    assert_eq!(v["status"], "confirmed");
    app.run_jobs().await;
    // Still one decision, the requester got a bell notice, it is on the calendar.
    let (st, _) = app.as_role(Role::Candidate).post(&format!("/api/schedule/requests/{id}/decide"), json!({ "decision": "decline" })).await;
    assert_eq!(st, 409);
    let n: i64 = app.conn().query_row("SELECT COUNT(*) FROM notifications WHERE user_id = ?1 AND kind = 'schedule'", [&viewer_id], |r| r.get(0)).unwrap();
    assert_eq!(n, 1);
    let (_, cal) = app.as_role(Role::Staff).get("/api/schedule/events?from=2027-02-10&to=2027-02-10").await;
    assert_eq!(cal["items"].as_array().unwrap().len(), 1);
    let st: String = app.conn().query_row("SELECT status FROM approvals WHERE kind = 'schedule_request'", [], |r| r.get(0)).unwrap();
    assert_eq!(st, "approved");

    // Deciding on the Team page (the shared approvals) declines it through the job.
    let (_, v) = viewer.post("/api/schedule/requests", json!({ "title": "Parade", "date": "2027-03-17", "start_time": "11:00" })).await;
    let id2 = v["id"].as_str().unwrap().to_string();
    let apr: String = app.conn().query_row("SELECT approval_id FROM sch_events WHERE id = ?1", [&id2], |r| r.get(0)).unwrap();
    let admin = app.user(Role::Admin).clone();
    approvals::decide(&app.state, &apr, &admin, "decline", Some("Out of town".into())).await.unwrap();
    app.run_jobs().await;
    let (st2, note): (String, Option<String>) = app.conn().query_row("SELECT status, decision_note FROM sch_events WHERE id = ?1", [&id2], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
    assert_eq!(st2, "declined");
    assert_eq!(note.as_deref(), Some("Out of town"));
}

#[tokio::test]
async fn a_late_night_is_on_both_day_sheets_without_moving_the_next_first_stop() {
    let app = app().await;
    let staff = app.as_role(Role::Staff);
    let mut party = ev("Watch party", "2027-01-05", "21:00", "01:00");
    party["travel_before_min"] = json!(20);
    party["address"] = json!("40 Elm St");
    staff.post("/api/schedule/events", party).await;
    staff.post("/api/schedule/events", ev("Coffee", "2027-01-06", "09:00", "10:00")).await;
    let (_, d) = staff.get("/api/schedule/daysheet?date=2027-01-06").await;
    assert_eq!(d["items"].as_array().unwrap().len(), 2);
    assert_eq!(d["first_start"], "2027-01-06T14:00:00Z");
    assert_eq!(d["first_leave_by"], Value::Null);
    assert_eq!(d["drive_minutes"], 0);
}

#[tokio::test]
async fn daysheet_and_money_raised() {
    let app = app().await;
    let staff = app.as_role(Role::Staff);
    let (_, v) = staff.post("/api/schedule/events", json!({
        "title": "House party", "type_key": "fundraiser", "date": "2027-01-05", "start_time": "18:00", "end_time": "20:00",
        "goal_cents": 500000, "refcode": "houseparty0105", "travel_before_min": 25, "address": "40 Elm St"
    })).await;
    let id = v["id"].as_str().unwrap().to_string();
    {
        let c = app.conn();
        for (li, at, cents, code) in [("L1", "2027-01-05T23:30:00Z", 10000, "houseparty0105"), ("L2", "2027-01-06T00:30:00Z", 25000, "houseparty0105"), ("L3", "2027-01-05T23:40:00Z", 9900, "other")] {
            c.execute(
                "INSERT INTO ab_contributions (lineitem_id, paid_at, local_date, amount_cents, refcode, source, created_at, updated_at) VALUES (?1, ?2, '2027-01-05', ?3, ?4, 'demo', ?2, ?2)",
                params![li, at, cents, code],
            )
            .unwrap();
        }
    }
    let (_, v) = staff.get(&format!("/api/schedule/events/{id}")).await;
    assert_eq!(v["extras"]["raised"]["cents"], 35000);
    assert_eq!(v["extras"]["raised"]["gifts"], 2);
    let (st, d) = app.as_role(Role::Candidate).get("/api/schedule/daysheet?date=2027-01-05").await;
    assert_eq!(st, 200);
    assert_eq!(d["items"].as_array().unwrap().len(), 1);
    assert_eq!(d["first_leave_by"], "2027-01-05T22:25:00Z");
    assert_eq!(d["drive_minutes"], 25);
    let (st, _) = app.as_role(Role::Viewer).get("/api/schedule/daysheet?date=nonsense").await;
    assert_eq!(st, 422);
}

#[tokio::test]
async fn key_dates_need_an_official_source() {
    let app = app().await;
    let (_, p) = app.as_role(Role::Viewer).get("/api/schedule/presets").await;
    assert!(p["items"].as_array().unwrap().iter().any(|k| k["kind"] == "election"));
    // No dates are shipped.
    assert!(!p.to_string().contains("2026-") && !p.to_string().contains("2027-"));
    let staff = app.as_role(Role::Staff);
    let (st, _) = staff.post("/api/schedule/key-dates", json!({ "kind": "election", "date": "2027-11-02" })).await;
    assert_eq!(st, 422);
    let (st, v) = staff
        .post("/api/schedule/key-dates", json!({ "kind": "election", "date": "2027-11-02", "source_url": "https://elections.example.gov/calendar" }))
        .await;
    assert_eq!(st, 201, "{v}");
    assert_eq!(v["title"], "Election day");
    assert_eq!(v["all_day"], true);
    assert_eq!(v["type_key"], "deadline");
}

#[tokio::test]
async fn ical_feed_at_a_secret_address() {
    let app = app().await;
    let (st, _) = app.as_role(Role::Staff).post("/api/schedule/feed", json!({ "action": "create" })).await;
    assert_eq!(st, 403);
    let (st, v) = app.as_role(Role::Admin).post("/api/schedule/feed", json!({ "action": "create" })).await;
    assert_eq!(st, 200);
    let url = v["url"].as_str().unwrap().to_string();
    let path = url[url.find("/ical/").unwrap()..].to_string();
    // The address is shown once and never stored in the clear.
    let (_, info) = app.as_role(Role::Admin).get("/api/schedule/feed").await;
    assert!(info["url"].is_null());
    let token = path.trim_start_matches("/ical/").trim_end_matches(".ics").to_string();
    let stored: String = app.conn().query_row("SELECT value FROM settings WHERE key = 'schedule.feed'", [], |r| r.get(0)).unwrap();
    assert!(!stored.contains(&token));

    let now = time::now_utc() + chrono::Duration::days(2);
    let tz = time::tz(&app.state);
    let d = now.with_timezone(&tz).date_naive().to_string();
    app.as_role(Role::Staff).post("/api/schedule/events", ev("Open house", &d, "10:00", "11:00")).await;
    app.as_role(Role::Candidate).post("/api/schedule/events", json!({ "title": "Dentist", "date": d, "start_time": "15:00", "private": true, "location": "Clinic" })).await;
    let r = app.anonymous().send(axum::http::Method::GET, &path, None).await;
    assert_eq!(r.status, 200);
    let body = r.text();
    assert!(body.starts_with("BEGIN:VCALENDAR"));
    assert!(body.contains("SUMMARY:Open house"));
    assert!(body.contains("SUMMARY:Busy"));
    assert!(!body.contains("Dentist") && !body.contains("Clinic"));
    // Wrong token: not found. After a reset the old address stops working.
    let r = app.anonymous().send(axum::http::Method::GET, "/ical/wrongwrongwrongwrongwrongwrong.ics", None).await;
    assert_eq!(r.status, 404);
    app.as_role(Role::Admin).post("/api/schedule/feed", json!({ "action": "reset" })).await;
    let r = app.anonymous().send(axum::http::Method::GET, &path, None).await;
    assert_eq!(r.status, 404);
}

#[tokio::test]
async fn calendar_links_refuse_private_addresses_and_read_ical() {
    let app = app().await;
    let (st, _) = app.as_role(Role::Staff).post("/api/schedule/calendars/ical", json!({ "url": "https://calendar.example.org/x.ics" })).await;
    assert_eq!(st, 403);
    for bad in ["http://127.0.0.1/cal.ics", "http://localhost:4319/ical/x.ics", "http://192.168.1.5/c.ics", "file:///etc/passwd"] {
        let (st, _) = app.as_role(Role::Admin).post("/api/schedule/calendars/ical", json!({ "url": bad })).await;
        assert_eq!(st, 422, "{bad}");
    }
    // The reader itself, fed directly (the fetch only goes to public addresses).
    let id = ids::new_id("cal");
    app.conn()
        .execute(
            "INSERT INTO sch_calendars (id, provider, url, name, access, shown, mode, created_at) VALUES (?1, 'ical', 'https://x/\u{2026}', 'Town', 'reader', 1, 'read_only', ?2)",
            params![id, time::now()],
        )
        .unwrap();
    let start = (time::now_utc() + chrono::Duration::days(3)).format("%Y%m%dT150000Z").to_string();
    let text = format!(
        "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:a1\r\nDTSTART:{start}\r\nDURATION:PT1H\r\nSUMMARY:Town council\r\nRRULE:FREQ=WEEKLY;COUNT=3\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nUID:a2\r\nDTSTART:{start}\r\nDURATION:PT1H\r\nSUMMARY:Private thing\r\nCLASS:PRIVATE\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n"
    );
    let tz = time::tz(&app.state);
    let today = time::now_utc().with_timezone(&tz).date_naive();
    let wide = format!("/api/schedule/events?from={}&to={}", today - chrono::Duration::days(1), today + chrono::Duration::days(60));
    let n = hq_schedule::jobs::apply_ical(&app.state, &id, &text).await.unwrap();
    assert_eq!(n, 4);
    let (_, v) = app.as_role(Role::Staff).get(&wide).await;
    let items = v["items"].as_array().unwrap();
    assert_eq!(items.len(), 4);
    assert!(items.iter().all(|e| e["read_only"] == true && e["can_edit"] == false));
    assert!(items.iter().any(|e| e["title"] == "Busy"));
    let eid = items[0]["id"].as_str().unwrap();
    let (st, _) = app.as_role(Role::Admin).patch(&format!("/api/schedule/events/{eid}"), json!({ "title": "x" })).await;
    assert_eq!(st, 409);
    // Read again with one fewer: it goes away.
    let text2 = text.replace("COUNT=3", "COUNT=2");
    hq_schedule::jobs::apply_ical(&app.state, &id, &text2).await.unwrap();
    let (_, v) = app.as_role(Role::Staff).get(&wide).await;
    assert_eq!(v["items"].as_array().unwrap().len(), 3);
    // Listed with a masked address only.
    let (_, c) = app.as_role(Role::Viewer).get("/api/schedule/calendars").await;
    assert!(c.to_string().contains('\u{2026}'));
    let (st, _) = app.as_role(Role::Admin).delete(&format!("/api/schedule/calendars/{id}")).await;
    assert_eq!(st, 200);
    let (_, v) = app.as_role(Role::Staff).get(&wide).await;
    assert_eq!(v["items"].as_array().unwrap().len(), 0);
}

#[tokio::test]
async fn reminders_reach_the_bell_once() {
    let app = app().await;
    let tz = time::tz(&app.state);
    let soon = time::now_utc() + chrono::Duration::minutes(30);
    let l = soon.with_timezone(&tz);
    app.as_role(Role::Staff)
        .post("/api/schedule/events", json!({ "title": "Radio interview", "type_key": "press", "date": l.date_naive().to_string(), "start_time": l.format("%H:%M").to_string() }))
        .await;
    hq_schedule::jobs::reminders(&app.state).await.unwrap();
    hq_schedule::jobs::reminders(&app.state).await.unwrap();
    let cand = app.user(Role::Candidate).id.clone();
    let n: i64 = app
        .conn()
        .query_row("SELECT COUNT(*) FROM notifications WHERE user_id = ?1 AND title LIKE '%Radio interview%'", [&cand], |r| r.get(0))
        .unwrap();
    assert_eq!(n, 1);
}

#[tokio::test]
async fn an_evening_can_run_past_midnight() {
    let app = app().await;
    let staff = app.as_role(Role::Staff);
    let (st, v) = staff.post("/api/schedule/events", ev("Watch party", "2027-01-08", "23:00", "00:30")).await;
    assert_eq!(st, 201, "{v}");
    assert_eq!(v["end_date"], "2027-01-09");
    // A plain mistake is still refused.
    let (st, _) = staff.post("/api/schedule/events", ev("Backwards", "2027-01-08", "14:00", "13:00")).await;
    assert_eq!(st, 422);
    for text in ["Gala Friday 8pm-1am", "Watch party Friday 11pm for 2 hours"] {
        let (st, v) = staff.post("/api/schedule/quick", json!({ "text": text, "preview": true })).await;
        assert_eq!(st, 200);
        assert_eq!(v["preview"]["end_time"], "01:00", "{text}: {v}");
    }
    // Every week, too.
    let mut night = ev("Night shift", "2027-03-06", "22:00", "02:00");
    night["repeat"] = json!("FREQ=WEEKLY;COUNT=2");
    let (st, v) = staff.post("/api/schedule/events", night).await;
    assert_eq!(st, 201, "{v}");
    assert_eq!(v["end_date"], "2027-03-07");
    assert_eq!(v["end_time"], "02:00");
}

#[tokio::test]
async fn a_change_of_colour_or_person_alone_is_kept() {
    let app = app().await;
    let staff = app.as_role(Role::Staff);
    let (_, v) = staff.post("/api/schedule/events", ev("Door knocking", "2027-01-05", "10:00", "11:00")).await;
    let path = format!("/api/schedule/events/{}", v["id"].as_str().unwrap());
    let (st, _) = staff.patch(&path, json!({ "tone": "rose" })).await;
    assert_eq!(st, 200);
    let (_, v) = staff.get(&path).await;
    assert_eq!(v["tone"], "rose", "{v}");
    let who: String = app.conn().query_row("SELECT id FROM users LIMIT 1", [], |r| r.get(0)).unwrap();
    let (st, _) = staff.patch(&path, json!({ "for_user_id": who })).await;
    assert_eq!(st, 200);
    let (_, v) = staff.get(&path).await;
    assert_eq!(v["for_user_id"], json!(who), "{v}");
}

#[tokio::test]
async fn the_update_does_not_delete_old_events_from_google() {
    let app = app().await;
    let (_, sql) = hq_schedule::MIGRATIONS.iter().find(|(n, _)| *n == "schedule_005_old_google_deletes").unwrap();
    let staff = app.as_role(Role::Staff);
    let (_, v) = staff.post("/api/schedule/events", ev("Old", "2027-01-05", "10:00", "11:00")).await;
    let id = v["id"].as_str().unwrap();
    app.conn().execute("UPDATE sch_events SET source = 'google', deleted_at = '2026-01-01T00:00:00Z', sync_state = 'dirty' WHERE id = ?1", [id]).unwrap();
    app.conn().execute_batch(sql).unwrap();
    let state: String = app.conn().query_row("SELECT sync_state FROM sch_events WHERE id = ?1", [id], |r| r.get(0)).unwrap();
    assert_eq!(state, "synced");
}
