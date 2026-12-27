//! Google Calendar both ways, against the stand-in (one test, since the stand-in's addresses are process-wide).

use hq_core::prelude::*;
use hq_schedule::standin::StandIn;

const PRIMARY: &str = StandIn::PRIMARY;

#[tokio::test]
async fn google_calendar_both_ways() {
    let g = StandIn::new();
    g.serve_and_point();
    let app = hq_devkit::test::app_with(vec![hq_schedule::module()], |cfg| {
        cfg.public_url = Some("https://hq.example.org".into());
    })
    .await;
    let admin = app.as_role(Role::Admin);

    // Before setup: plain status, Connect explains what is missing.
    let (st, v) = admin.get("/api/schedule/google").await;
    assert_eq!(st, 200);
    assert_eq!(v["connected"], false);
    assert_eq!(v["redirect_uri"], "https://hq.example.org/oauth/schedule/google/callback");
    let (st, _) = admin.post("/api/schedule/google/connect", json!({})).await;
    assert_eq!(st, 422);
    let (st, _) = app.as_role(Role::Staff).post("/api/schedule/google/client", json!({ "client_id": "x.apps.googleusercontent.com" })).await;
    assert_eq!(st, 403);
    let (st, _) = admin.post("/api/schedule/google/client", json!({ "client_id": "not-a-client" })).await;
    assert_eq!(st, 422);
    let (st, _) = admin
        .post("/api/schedule/google/client", json!({ "client_id": "123-abc.apps.googleusercontent.com", "client_secret": "GOCSPX-sample-secret" }))
        .await;
    assert_eq!(st, 200);
    // The secret is never in a reply or in settings.
    let (_, v) = admin.get("/api/schedule/google").await;
    assert!(!v.to_string().contains("GOCSPX"));
    let n: i64 = app.conn().query_row("SELECT COUNT(*) FROM settings WHERE value LIKE '%GOCSPX%'", [], |r| r.get(0)).unwrap();
    assert_eq!(n, 0);

    // Planned here before the two were joined: one typed in both places, one only here.
    let staff_early = app.as_role(Role::Staff);
    let (_, both) = staff_early.post("/api/schedule/events", json!({ "title": "Rally", "date": "2035-04-02", "start_time": "17:00", "end_time": "18:00", "type_key": "other" })).await;
    let (_, mine) = staff_early.post("/api/schedule/events", json!({ "title": "Block walk", "date": "2035-04-03", "start_time": "10:00", "end_time": "11:00", "type_key": "other" })).await;
    let (_, kept) = staff_early.post("/api/schedule/events", json!({ "title": "Strategy", "date": "2035-04-05", "start_time": "10:00", "end_time": "11:00", "type_key": "other", "calendar_id": "hq" })).await;
    assert!(kept["id"].is_string(), "{kept}");
    let offset = both["start_at"].as_str().unwrap().to_string();
    let end = both["end_at"].as_str().unwrap().to_string();
    g.put(PRIMARY, json!({ "id": "grally", "summary": "rally", "start": { "dateTime": offset }, "end": { "dateTime": end } }));

    // Connect: offline access, PKCE, state.
    let (st, v) = admin.post("/api/schedule/google/connect", json!({})).await;
    assert_eq!(st, 200);
    let url = v["url"].as_str().unwrap().to_string();
    assert!(url.contains("access_type=offline") && url.contains("code_challenge_method=S256") && url.contains("prompt=consent"));
    assert!(url.contains("calendar.events.owned"));
    let state_v = url.split("state=").nth(1).unwrap().split('&').next().unwrap().to_string();
    // A different person can't finish someone else's sign-in, and the state is used once.
    let r = app
        .as_role(Role::Owner)
        .send(axum::http::Method::GET, &format!("/oauth/schedule/google/callback?code=good-code&state={state_v}"), None)
        .await;
    assert_eq!(r.status, 303);
    assert!(r.header("location").unwrap().contains("error="));
    let (_, v) = admin.post("/api/schedule/google/connect", json!({})).await;
    let url = v["url"].as_str().unwrap().to_string();
    let state_v = url.split("state=").nth(1).unwrap().split('&').next().unwrap().to_string();
    let r = admin.send(axum::http::Method::GET, &format!("/oauth/schedule/google/callback?code=good-code&state={state_v}"), None).await;
    assert_eq!(r.status, 303);
    assert_eq!(r.header("location").unwrap(), "/settings/connections/google?connected=1");
    let (_, v) = admin.get("/api/schedule/google").await;
    assert_eq!(v["connected"], true, "{v}");
    assert_eq!(v["account"], PRIMARY);
    let cals = v["calendars"].as_array().unwrap();
    assert_eq!(cals.len(), 2);
    let primary = cals.iter().find(|c| c["is_primary"] == 1).unwrap().clone();
    assert_eq!(primary["write_target"], 1);
    let holidays = cals.iter().find(|c| c["is_primary"] == 0).unwrap().clone();
    assert_eq!(holidays["mode"], "read_only");
    let pid = primary["id"].as_str().unwrap().to_string();
    let hid = holidays["id"].as_str().unwrap().to_string();
    // Tokens live in secrets only.
    let n: i64 = app.conn().query_row("SELECT COUNT(*) FROM settings WHERE value LIKE '%rt-standin%' OR value LIKE '%at-%'", [], |r| r.get(0)).unwrap();
    assert_eq!(n, 0);

    // Something already in Google comes in on the first read (and an invite she got is read only).
    g.put(PRIMARY, json!({ "id": "gdentist", "summary": "Dentist", "visibility": "private",
        "start": { "dateTime": "2027-01-05T15:00:00-05:00" }, "end": { "dateTime": "2027-01-05T16:00:00-05:00" } }));
    g.put(PRIMARY, json!({ "id": "ginvite", "summary": "Chamber breakfast", "organizer": { "email": "chamber@example.org", "self": false },
        "attendees": [{ "email": PRIMARY, "self": true }],
        "start": { "dateTime": "2027-01-06T08:00:00-05:00" }, "end": { "dateTime": "2027-01-06T09:00:00-05:00" } }));
    g.put(PRIMARY, json!({ "id": "gwork", "eventType": "workingLocation", "summary": "Home",
        "start": { "date": "2027-01-07" }, "end": { "date": "2027-01-08" } }));
    app.run_jobs().await;
    let (_, v) = app.as_role(Role::Staff).get("/api/schedule/events?from=2027-01-05&to=2027-01-07").await;
    let items = v["items"].as_array().unwrap();
    assert_eq!(items.len(), 2, "{v}");
    let dentist = items.iter().find(|e| e["start_date"] == "2027-01-05").unwrap();
    assert_eq!(dentist["title"], "Busy");
    let invite = items.iter().find(|e| e["start_date"] == "2027-01-06").unwrap();
    assert_eq!(invite["read_only"], true);
    app.run_jobs().await;
    let (_, v) = staff_early.get("/api/schedule/events?from=2035-04-02&to=2035-04-03").await;
    assert_eq!(v["items"].as_array().unwrap().len(), 2, "one Rally, one Block walk: {v}");
    assert_eq!(v["items"][0]["id"], both["id"]);
    assert_eq!(v["items"][0]["sync_state"], "synced");
    assert!(g.event(PRIMARY, &hq_schedule::google::google_id(mine["id"].as_str().unwrap())).is_some(), "what was only here goes over");
    assert!(g.event(PRIMARY, &hq_schedule::google::google_id(both["id"].as_str().unwrap())).is_none(), "no second copy in Google");
    assert!(g.event(PRIMARY, &hq_schedule::google::google_id(kept["id"].as_str().unwrap())).is_none(), "only in Campaign HQ means only there");
    staff_early.delete(&format!("/api/schedule/events/{}", both["id"].as_str().unwrap())).await;
    staff_early.delete(&format!("/api/schedule/events/{}", mine["id"].as_str().unwrap())).await;
    app.run_jobs().await;
    assert_eq!(g.event(PRIMARY, "grally").unwrap()["status"], "cancelled");

    // Holidays (shown = 0 by default) is not read.
    assert!(g.log().iter().all(|l| !l.path.contains("holidays")));

    // Made here: written to Google with our id, no attendees, sendUpdates=none.
    let staff = app.as_role(Role::Staff);
    let (st, v) = staff.post("/api/schedule/events", json!({ "title": "Coffee with merchants", "type_key": "meet_greet",
        "date": "2027-01-08", "start_time": "10:00", "end_time": "11:00", "location": "Corner Cafe",
        "briefing": { "attendees": "Pat Example, gave $500" } })).await;
    assert_eq!(st, 201);
    let eid = v["id"].as_str().unwrap().to_string();
    assert_eq!(v["calendar_id"], json!(pid));
    app.run_jobs().await;
    let gid = hq_schedule::google::google_id(&eid);
    let ge = g.event(PRIMARY, &gid).expect("written to google");
    assert_eq!(ge["summary"], "Coffee with merchants");
    assert_eq!(ge["extendedProperties"]["private"]["hqEventId"], json!(eid));
    assert!(ge.get("attendees").is_none());
    assert!(!ge.to_string().contains("Pat Example"));
    let writes: Vec<_> = g.log().into_iter().filter(|l| l.method != "GET").filter(|l| !l.path.ends_with("/watch")).collect();
    assert!(!writes.is_empty());
    assert!(writes.iter().all(|l| l.query.contains("sendUpdates=none")), "{writes:?}");
    let (_, v) = staff.get(&format!("/api/schedule/events/{eid}")).await;
    assert_eq!(v["sync_state"], "synced");

    // Changed here: PATCH with If-Match.
    staff.patch(&format!("/api/schedule/events/{eid}"), json!({ "title": "Coffee with Main Street merchants" })).await;
    app.run_jobs().await;
    assert_eq!(g.event(PRIMARY, &gid).unwrap()["summary"], "Coffee with Main Street merchants");
    let last_patch = g.log().into_iter().filter(|l| l.method == "PATCH").next_back().unwrap();
    assert!(last_patch.if_match.is_some());

    // Our own write coming back is not counted as a change in Google.
    hq_schedule::google::sync_calendar(&app.state, &pid).await.unwrap();
    let echoes: i64 = app.conn().query_row("SELECT COUNT(*) FROM sch_changes WHERE event_id = ?1 AND source = 'google'", [&eid], |r| r.get(0)).unwrap();
    assert_eq!(echoes, 0);

    // Changed in Google: comes in, briefing kept.
    let mut cur = g.event(PRIMARY, &gid).unwrap();
    cur["summary"] = json!("Coffee (moved)");
    cur["start"] = json!({ "dateTime": "2027-01-08T11:00:00-05:00" });
    cur["end"] = json!({ "dateTime": "2027-01-08T12:00:00-05:00" });
    g.put(PRIMARY, cur);
    hq_schedule::google::sync_calendar(&app.state, &pid).await.unwrap();
    let (_, v) = staff.get(&format!("/api/schedule/events/{eid}")).await;
    assert_eq!(v["title"], "Coffee (moved)");
    assert_eq!(v["start_time"], "11:00");
    assert_eq!(v["briefing"]["attendees"], "Pat Example, gave $500");

    // Both changed at once: Google wins (412), and the history says so.
    let mut cur = g.event(PRIMARY, &gid).unwrap();
    cur["summary"] = json!("Changed in Google");
    g.put(PRIMARY, cur);
    staff.patch(&format!("/api/schedule/events/{eid}"), json!({ "title": "Changed here" })).await;
    app.run_jobs().await;
    let (_, v) = staff.get(&format!("/api/schedule/events/{eid}")).await;
    assert_eq!(v["title"], "Changed in Google");
    let (_, h) = staff.get(&format!("/api/schedule/events/{eid}/history")).await;
    assert!(h.to_string().contains("not applied"));

    // Deleted in Google: deleted here (with Restore).
    g.remove(PRIMARY, &gid);
    hq_schedule::google::sync_calendar(&app.state, &pid).await.unwrap();
    let (_, v) = staff.get(&format!("/api/schedule/events/{eid}")).await;
    assert!(v["deleted_at"].is_string());
    // Restored here: back in Google.
    staff.post(&format!("/api/schedule/events/{eid}/restore"), json!({})).await;
    app.run_jobs().await;
    assert_eq!(g.event(PRIMARY, &gid).unwrap()["status"], "confirmed");
    // Deleted here: deleted in Google.
    staff.delete(&format!("/api/schedule/events/{eid}")).await;
    app.run_jobs().await;
    assert_eq!(g.event(PRIMARY, &gid).unwrap()["status"], "cancelled");

    // A deletion of a Google event there removes it here.
    g.remove(PRIMARY, "ginvite");
    hq_schedule::google::sync_calendar(&app.state, &pid).await.unwrap();
    let (_, v) = staff.get("/api/schedule/events?from=2027-01-06&to=2027-01-06").await;
    assert_eq!(v["items"].as_array().unwrap().len(), 0);

    // Read-only calendars and events can't be changed here.
    let (st, _) = admin.patch(&format!("/api/schedule/calendars/{hid}"), json!({ "write_target": true })).await;
    assert_eq!(st, 422);
    let did: String = app.conn().query_row("SELECT id FROM sch_events WHERE external_id = 'gdentist'", [], |r| r.get(0)).unwrap();
    let (st, _) = app.as_role(Role::Candidate).patch(&format!("/api/schedule/events/{did}"), json!({ "title": "x" })).await;
    assert_eq!(st, 200, "a Google event she owns can be changed");
    // ...and the change is written to Google, without our boilerplate, then so are a delete and its Undo.
    app.run_jobs().await;
    let ge = g.event(PRIMARY, "gdentist").unwrap();
    assert_eq!(ge["summary"], "x", "{ge}");
    assert_eq!(ge["visibility"], "private");
    assert!(ge.get("extendedProperties").is_none() && !ge.to_string().contains("Campaign HQ event"), "{ge}");
    admin.delete(&format!("/api/schedule/events/{did}")).await;
    app.run_jobs().await;
    assert_eq!(g.event(PRIMARY, "gdentist").unwrap()["status"], "cancelled");
    hq_schedule::google::sync_calendar(&app.state, &pid).await.unwrap();
    let (st, v) = admin.post(&format!("/api/schedule/events/{did}/restore"), json!({})).await;
    assert_eq!(st, 200, "{v}");
    app.run_jobs().await;
    let copies = |g: &StandIn| g.events(PRIMARY).into_iter().filter(|e| e["summary"] == "x" && e["status"] != "cancelled").count();
    assert_eq!(copies(&g), 1, "back in Google after Undo");
    assert_eq!(g.event(PRIMARY, "gdentist").unwrap()["status"], "confirmed", "the same event, not a new one");

    // Undo pressed before the delete got to Google: still one event, there and here.
    admin.delete(&format!("/api/schedule/events/{did}")).await;
    admin.post(&format!("/api/schedule/events/{did}/restore"), json!({})).await;
    app.run_jobs().await;
    hq_schedule::google::sync_calendar(&app.state, &pid).await.unwrap();
    assert_eq!(copies(&g), 1);
    assert_eq!(g.event(PRIMARY, "gdentist").unwrap()["status"], "confirmed");
    let here: i64 = app.conn().query_row("SELECT COUNT(*) FROM sch_events WHERE title = 'x' AND deleted_at IS NULL", [], |r| r.get(0)).unwrap();
    assert_eq!(here, 1);

    // A place too long to keep whole here is not cut short in Google when something else is changed.
    let long = "https://meet.example.org/".to_string() + &"a".repeat(300);
    g.put(PRIMARY, json!({ "id": "glong", "summary": "Call", "location": long,
        "start": { "dateTime": "2027-01-05T18:00:00-05:00" }, "end": { "dateTime": "2027-01-05T19:00:00-05:00" } }));
    hq_schedule::google::sync_calendar(&app.state, &pid).await.unwrap();
    let lid: String = app.conn().query_row("SELECT id FROM sch_events WHERE external_id = 'glong'", [], |r| r.get(0)).unwrap();
    admin.patch(&format!("/api/schedule/events/{lid}"), json!({ "title": "Call with the team" })).await;
    app.run_jobs().await;
    let ge = g.event(PRIMARY, "glong").unwrap();
    assert_eq!(ge["summary"], "Call with the team");
    assert_eq!(ge["location"], json!(long));

    // Old sync token: Google says 410, a full read starts again.
    g.expire_sync_tokens();
    g.put(PRIMARY, json!({ "id": "gafter", "summary": "Volunteer thank-you",
        "start": { "dateTime": "2027-01-09T17:00:00-05:00" }, "end": { "dateTime": "2027-01-09T18:00:00-05:00" } }));
    hq_schedule::google::sync_calendar(&app.state, &pid).await.unwrap();
    let (_, v) = staff.get("/api/schedule/events?from=2027-01-09&to=2027-01-09").await;
    assert_eq!(v["items"].as_array().unwrap().len(), 1);

    // Repeating events: ours goes up as one Google event with an RRULE (never attendees, never emails), its days
    // are not read back as copies; a day changed on its own goes up as its own event and the series skips it.
    let (st, first) = staff
        .post("/api/schedule/events", json!({ "title": "Field team check-in", "type_key": "staff", "date": "2027-02-01",
            "start_time": "09:00", "end_time": "09:30", "repeat": { "every": "week", "days": ["mon", "thu"], "count": 6 } }))
        .await;
    assert_eq!(st, 201, "{first}");
    assert_eq!(first["recurring"], true);
    assert_eq!(first["series"]["repeat_text"], "Every Monday and Thursday, 6 times, 9:00 AM to 9:30 AM");
    let sid = first["series"]["id"].as_str().unwrap().to_string();
    app.run_jobs().await;
    let gid = hq_schedule::google::google_id(&sid);
    let master = g.event(PRIMARY, &gid).expect("the series is in Google");
    assert_eq!(master["recurrence"][0], "RRULE:FREQ=WEEKLY;BYDAY=MO,TH;COUNT=6");
    assert!(master.get("attendees").is_none());
    assert_eq!(master["start"]["dateTime"], "2027-02-01T09:00:00");
    assert!(g.log().iter().filter(|l| l.path.ends_with("/events") && l.method == "POST").all(|l| l.query.contains("sendUpdates=none")));
    hq_schedule::google::sync_calendar(&app.state, &pid).await.unwrap();
    let (_, v) = staff.get("/api/schedule/events?from=2027-02-01&to=2027-02-14").await;
    let days: Vec<&Value> = v["items"].as_array().unwrap().iter().filter(|e| e["title"] == "Field team check-in").collect();
    assert_eq!(days.len(), 4, "made here once, not copied back from Google: {v}");
    // Move the second day by itself: it becomes its own Google event and the series skips that day.
    let second = days[1]["id"].as_str().unwrap().to_string();
    let (st, moved) = staff.patch(&format!("/api/schedule/events/{second}"), json!({ "start_time": "11:00", "end_time": "11:30", "scope": "one" })).await;
    assert_eq!(st, 200, "{moved}");
    assert_eq!(moved["series"]["detached"], true);
    app.run_jobs().await;
    let master = g.event(PRIMARY, &gid).unwrap();
    assert!(master["recurrence"].as_array().unwrap().iter().any(|l| l.as_str().unwrap().starts_with("EXDATE;TZID=") && l.as_str().unwrap().contains("20270204T0900")), "{master}");
    assert!(g.event(PRIMARY, &hq_schedule::google::google_id(&second)).is_some());
    hq_schedule::google::sync_calendar(&app.state, &pid).await.unwrap();
    let (_, v) = staff.get("/api/schedule/events?from=2027-02-01&to=2027-02-14").await;
    assert_eq!(v["items"].as_array().unwrap().iter().filter(|e| e["title"] == "Field team check-in").count(), 4);
    // Delete the whole series: it leaves Google too.
    let (st, _) = staff.delete(&format!("/api/schedule/events/{}?scope=all", days[0]["id"].as_str().unwrap())).await;
    assert_eq!(st, 200);
    app.run_jobs().await;
    assert_eq!(g.event(PRIMARY, &gid).unwrap()["status"], "cancelled");
    // A repeating event made in Google comes back as its days, read only, saying how it repeats.
    g.put(PRIMARY, json!({ "id": "gweekly", "summary": "Rotary lunch", "recurrence": ["RRULE:FREQ=WEEKLY;BYDAY=TU"],
        "start": { "dateTime": "2027-03-02T12:00:00-05:00" }, "end": { "dateTime": "2027-03-02T13:00:00-05:00" } }));
    hq_schedule::google::sync_calendar(&app.state, &pid).await.unwrap();
    let (_, v) = staff.get("/api/schedule/events?from=2027-03-01&to=2027-03-14").await;
    let rotary: Vec<&Value> = v["items"].as_array().unwrap().iter().filter(|e| e["title"] == "Rotary lunch").collect();
    assert_eq!(rotary.len(), 2, "{v}");
    assert_eq!(rotary[0]["read_only"], true);
    assert_eq!(rotary[0]["series"]["repeat_text"], "Every Tuesday, 12:00 PM to 1:00 PM");
    assert_eq!(rotary[0]["series"]["read_only"], true);

    // Live push: the tick watches the calendar (https address); the webhook checks the token before anything.
    hq_schedule::google::tick(&app.state).await.unwrap();
    let ch = g.channels().into_iter().find(|c| c["calendar"] == PRIMARY).expect("watching");
    assert_eq!(ch["address"], "https://hq.example.org/hooks/schedule/google");
    let chid = ch["id"].as_str().unwrap().to_string();
    let token = ch["token"].as_str().unwrap().to_string();
    let hook = |tok: &str| {
        app.anonymous()
            .with_header("x-goog-channel-id", &chid)
            .with_header("x-goog-channel-token", tok)
            .with_header("x-goog-resource-state", "exists")
    };
    let r = hook("wrong-token").send(axum::http::Method::POST, "/hooks/schedule/google", Some(json!({}))).await;
    assert_eq!(r.status, 403);
    let r = hook(&token).send(axum::http::Method::POST, "/hooks/schedule/google", Some(json!({}))).await;
    assert_eq!(r.status, 200);
    let queued: i64 = app.conn().query_row("SELECT COUNT(*) FROM jobs WHERE kind = 'schedule.google.sync' AND status = 'queued'", [], |r| r.get(0)).unwrap();
    assert!(queued >= 1);
    let r = app.anonymous().with_header("x-goog-channel-id", "unknown").send(axum::http::Method::POST, "/hooks/schedule/google", Some(json!({}))).await;
    assert_eq!(r.status, 200);

    // The sign-in removed in Google: plain message, Reconnect, an admin notice.
    g.set_dead(true);
    app.conn().execute("DELETE FROM secrets WHERE key = 'schedule.google.access'", []).unwrap();
    let _ = hq_schedule::google::sync_calendar(&app.state, &pid).await;
    let (_, v) = admin.get("/api/schedule/google").await;
    assert_eq!(v["status"], "needs_reconnect");
    assert!(v["error"].as_str().unwrap().contains("Reconnect"));
    let n: i64 = app.conn().query_row("SELECT COUNT(*) FROM notifications WHERE kind = 'problem' AND title LIKE '%Google Calendar%'", [], |r| r.get(0)).unwrap();
    assert!(n >= 1);
    // No secret ever leaked into the activity feed or events.
    let leaks: i64 = app.conn().query_row("SELECT COUNT(*) FROM activity WHERE summary LIKE '%rt-standin%' OR detail LIKE '%rt-standin%' OR detail LIKE '%GOCSPX%'", [], |r| r.get(0)).unwrap();
    assert_eq!(leaks, 0);

    // Disconnect: Google's events leave, ours stay (only here).
    g.set_dead(false);
    let (st, _) = admin.post("/api/schedule/google/disconnect", json!({})).await;
    assert_eq!(st, 200);
    let (_, v) = admin.get("/api/schedule/google").await;
    assert_eq!(v["connected"], false);
    let google_left: i64 = app.conn().query_row("SELECT COUNT(*) FROM sch_events WHERE source = 'google'", [], |r| r.get(0)).unwrap();
    assert_eq!(google_left, 0);
    let ours: i64 = app.conn().query_row("SELECT COUNT(*) FROM sch_events WHERE id = ?1 AND calendar_id IS NULL", [&eid], |r| r.get(0)).unwrap();
    assert_eq!(ours, 1);

    // On the campaign's own computer: the candidate connects her own calendar. The sign-in is in the computer's browser,
    // which is not signed in to Campaign HQ, and comes back to 127.0.0.1.
    let home = hq_devkit::test::app_with(vec![hq_schedule::module()], |cfg| {
        cfg.public_url = None;
        cfg.port = 4321;
    })
    .await;
    home.as_role(Role::Admin)
        .post("/api/schedule/google/client", json!({ "client_id": "123-abc.apps.googleusercontent.com", "client_secret": "GOCSPX-sample-secret" }))
        .await;
    let her = home.as_role(Role::Candidate);
    let (st, _) = home.as_role(Role::Viewer).post("/api/schedule/google/connect", json!({})).await;
    assert_eq!(st, 403);
    let (st, v) = her.post("/api/schedule/refresh", json!({})).await;
    assert!(st == 200 && v["connected"] == false, "{v}");
    let (st, v) = her.post("/api/schedule/google/connect", json!({})).await;
    assert_eq!(st, 200, "{v}");
    let url = v["url"].as_str().unwrap().to_string();
    assert!(url.contains("redirect_uri=http%3A%2F%2F127.0.0.1%3A4321%2Foauth"), "{url}");
    let state_v = url.split("state=").nth(1).unwrap().split('&').next().unwrap().to_string();
    let nobody = home.anonymous();
    let go = |st: String| {
        let nobody = &nobody;
        async move { nobody.send(axum::http::Method::GET, &format!("/oauth/schedule/google/callback?code=good-code&state={st}"), None).await }
    };
    let r = go("x".repeat(40)).await;
    assert_eq!(r.status, 400);
    let r = go(state_v.clone()).await;
    assert_eq!(r.status, 200);
    let r = go(state_v).await;
    assert_eq!(r.status, 400, "a sign-in address works once");
    let (_, v) = her.get("/api/schedule/google").await;
    assert_eq!(v["connected"], true, "{v}");
    home.run_jobs().await;
    let (st, ev) = her.post("/api/schedule/events", json!({ "title": "Coffee", "date": "2035-03-03", "start_time": "09:00", "type_key": "other" })).await;
    assert_eq!(st, 201, "{ev}");
    home.run_jobs().await;
    let (_, ev) = her.get(&format!("/api/schedule/events/{}", ev["id"].as_str().unwrap())).await;
    assert_eq!(ev["sync_state"], "synced", "what she adds reaches Google: {ev}");
    assert!(home.as_role(Role::Candidate).post("/api/schedule/google/disconnect", json!({})).await.0 == 200);
}
