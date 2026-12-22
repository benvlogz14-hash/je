//! API tests for Home: sign-in and permissions on every route, the numbers, donor details hidden from viewers,
//! the bell, approvals from Home and search (including attempts to break it).

#[path = "../examples/sample/mod.rs"]
mod sample;

use hq_core::prelude::*;

async fn seeded() -> hq_devkit::test::TestApp {
    let app = hq_devkit::test::app(vec![hq_home::module()]).await;
    let tz = time::tz(&app.state);
    let now = time::now_utc();
    app.state.db.call(move |c| sample::seed(c, now, tz)).await.unwrap();
    app
}

#[tokio::test]
async fn every_route_needs_sign_in() {
    let app = hq_devkit::test::app(vec![hq_home::module()]).await;
    for path in ["/api/home/overview", "/api/home/analytics", "/api/home/search?q=jane", "/api/home/bell"] {
        let (status, _) = app.anonymous().get(path).await;
        assert_eq!(status, 401, "{path}");
    }
    for path in ["/api/home/bell/read", "/api/home/bell/read-all", "/api/home/approvals/apr_01jf0000000000000000000000/decide"] {
        let (status, _) = app.anonymous().post(path, json!({ "ids": [], "decision": "approve" })).await;
        assert_eq!(status, 401, "{path}");
    }
    // A change without the request header is refused even when signed in.
    let (status, _) = app.as_role(Role::Owner).without_request_header().post("/api/home/bell/read-all", json!({})).await;
    assert!(status == 403 || status == 400, "got {status}");
}

#[tokio::test]
async fn empty_campaign_is_calm() {
    let app = hq_devkit::test::app(vec![hq_home::module()]).await;
    let (status, body) = app.as_role(Role::Owner).get("/api/home/overview").await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["money"]["has_data"], false);
    assert_eq!(body["money"]["month_cents"], 0);
    assert_eq!(body["days"].as_array().unwrap().len(), 90);
    assert_eq!(body["latest"], json!([]));
    assert_eq!(body["bank"]["has_data"], false);
    assert!(body["schedule"]["items"].as_array().unwrap().is_empty());
}

#[tokio::test]
async fn overview_numbers_match_the_tables() {
    let app = seeded().await;
    let (status, body) = app.as_role(Role::Owner).get("/api/home/overview").await;
    assert_eq!(status, 200, "{body}");
    let today = body["today"].as_str().unwrap().to_string();
    let month_from = format!("{}-01", &today[..7]);
    let conn = app.conn();
    let month: i64 = db::one(
        &conn,
        "SELECT COALESCE(SUM(amount_cents - COALESCE(refund_cents, 0)), 0) FROM ab_contributions
         WHERE local_date >= ?1 AND local_date <= ?2 AND status != 'refunded'",
        params![month_from, today],
    )
    .unwrap();
    assert_eq!(body["money"]["month_cents"], month);
    assert!(month > 0);
    let days = body["days"].as_array().unwrap();
    assert_eq!(days.last().unwrap()["x"], today.as_str());
    assert_eq!(body["goal"]["name"], "End of quarter goal");
    assert!(body["goal"]["pace_needed_per_day"].as_i64().is_some());
    assert!(body["bank"]["has_data"].as_bool().unwrap());
    assert!(!body["refcodes"].as_array().unwrap().is_empty());
    assert!(!body["channels"].as_array().unwrap().is_empty());
    assert_eq!(body["latest"].as_array().unwrap().len(), 8);
    assert!(body["latest"][0]["name"].as_str().unwrap().ends_with('.'));
    assert!(body["inbox"]["open"].as_i64().unwrap() >= 5);
    assert!(body["inbox"]["automation_share_7d"].as_f64().unwrap() > 0.5);
    assert!(body["activity"].as_array().unwrap().len() >= 4);
    assert_eq!(body["money"]["trend"]["raised"].as_array().unwrap().len(), 30);
}

#[tokio::test]
async fn viewers_never_get_donor_details() {
    let app = seeded().await;
    let (status, body) = app.as_role(Role::Viewer).get("/api/home/overview").await;
    assert_eq!(status, 200);
    for g in body["latest"].as_array().unwrap() {
        assert!(g["name"].is_null(), "viewer saw a name: {g}");
        assert!(g["donor_id"].is_null());
    }
    assert!(body["inbox"].is_null());
    assert!(body["activity"].is_null());
    assert!(body["needs"]["approvals"].as_array().unwrap().is_empty());
    assert!(body["needs"]["unassigned"].is_null());
    let text = body.to_string();
    assert!(!text.contains("@example.com"), "an email leaked");
    // Totals are still there.
    assert!(body["money"]["month_cents"].as_i64().unwrap() > 0);

    // Search: no donors, people or tasks for a viewer.
    let (status, body) = app.as_role(Role::Viewer).get("/api/home/search?q=Priya").await;
    assert_eq!(status, 200);
    for g in body["groups"].as_array().unwrap() {
        assert!(!["donors", "people", "tasks", "flows"].contains(&g["key"].as_str().unwrap()), "{g}");
    }
    let (_, body) = app.as_role(Role::Owner).get("/api/home/search?q=Priya").await;
    assert!(body["groups"].as_array().unwrap().iter().any(|g| g["key"] == "donors"), "{body}");
}

#[tokio::test]
async fn private_events_and_who_can_approve() {
    let app = seeded().await;
    let (_, staff) = app.as_role(Role::Staff).get("/api/home/overview").await;
    let titles: Vec<String> = staff["schedule"]["items"].as_array().unwrap().iter().map(|e| e["title"].as_str().unwrap().to_string()).collect();
    assert!(titles.contains(&"Private time".to_string()), "{titles:?}");
    assert!(!titles.iter().any(|t| t.contains("Doctor")));
    assert!(staff["needs"]["approvals"].as_array().unwrap().is_empty(), "staff cannot approve");
    let (_, cand) = app.as_role(Role::Candidate).get("/api/home/overview").await;
    assert!(cand["schedule"]["items"].as_array().unwrap().iter().any(|e| e["title"].as_str().unwrap().contains("Doctor")));
    assert_eq!(cand["needs"]["approvals_total"], 3);
    let (_, owner) = app.as_role(Role::Owner).get("/api/home/overview").await;
    assert_eq!(owner["needs"]["approvals_total"], 2, "the candidate-only one is not the owner's");
    assert!(owner["needs"]["tasks_total"].as_i64().unwrap() >= 2);
    // Private events are not found by search for staff.
    let (_, s) = app.as_role(Role::Staff).get("/api/home/search?q=doctor").await;
    assert!(!s.to_string().contains("Doctor"));
}

#[tokio::test]
async fn approve_from_home() {
    let app = seeded().await;
    let (_, owner) = app.as_role(Role::Owner).get("/api/home/overview").await;
    let id = owner["needs"]["approvals"][0]["id"].as_str().unwrap().to_string();
    let path = format!("/api/home/approvals/{id}/decide");
    let (status, _) = app.as_role(Role::Viewer).post(&path, json!({ "decision": "approve" })).await;
    assert_eq!(status, 403);
    let (status, _) = app.as_role(Role::Staff).post(&path, json!({ "decision": "approve" })).await;
    assert_eq!(status, 403);
    let (status, body) = app.as_role(Role::Owner).post(&path, json!({ "decision": "maybe" })).await;
    assert_eq!(status, 422, "{body}");
    let (status, body) = app.as_role(Role::Owner).post(&path, json!({ "decision": "approve", "note": "Looks good" })).await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["status"], "approved");
    let (status, _) = app.as_role(Role::Owner).post(&path, json!({ "decision": "approve" })).await;
    assert_eq!(status, 409);
    let (status, _) = app.as_role(Role::Owner).post("/api/home/approvals/nope/decide", json!({ "decision": "approve" })).await;
    assert_eq!(status, 404);
    let (_, after) = app.as_role(Role::Owner).get("/api/home/overview").await;
    assert_eq!(after["needs"]["approvals_total"], 1);
    // The candidate-only approval cannot be decided by the owner.
    let (_, cand) = app.as_role(Role::Candidate).get("/api/home/overview").await;
    let only = cand["needs"]["approvals"].as_array().unwrap().iter().find(|a| a["for_role"] == "candidate").unwrap()["id"].as_str().unwrap().to_string();
    let (status, _) = app.as_role(Role::Owner).post(&format!("/api/home/approvals/{only}/decide"), json!({ "decision": "approve" })).await;
    assert_eq!(status, 403);
}

#[tokio::test]
async fn the_bell() {
    let app = seeded().await;
    let (status, body) = app.as_role(Role::Staff).get("/api/home/bell").await;
    assert_eq!(status, 200);
    assert_eq!(body["unread"], 5);
    let first = body["items"][0]["id"].as_str().unwrap().to_string();
    let (status, body) = app.as_role(Role::Staff).post("/api/home/bell/read", json!({ "ids": [first] })).await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["unread"], 4);
    let (status, _) = app.as_role(Role::Staff).post("/api/home/bell/read", json!({ "ids": [] })).await;
    assert_eq!(status, 422);
    // Someone else's counts are their own.
    let (_, other) = app.as_role(Role::Owner).get("/api/home/bell").await;
    assert_eq!(other["unread"], 5);
    let (status, _) = app.as_role(Role::Staff).post("/api/home/bell/read-all", json!({})).await;
    assert_eq!(status, 200);
    let (_, body) = app.as_role(Role::Staff).get("/api/home/bell").await;
    assert_eq!(body["unread"], 0);
    // A notice for one person is not in another's bell and cannot be marked by them.
    let owner = app.user(Role::Owner).clone();
    notify::send(&app.state, notify::Notice::new(notify::To::User(owner.id.clone()), "money", "Private note")).await.unwrap();
    let (_, s) = app.as_role(Role::Staff).get("/api/home/bell").await;
    assert!(!s.to_string().contains("Private note"));
    let (_, o) = app.as_role(Role::Owner).get("/api/home/bell").await;
    let nid = o["items"][0]["id"].as_str().unwrap().to_string();
    let (_, r) = app.as_role(Role::Staff).post("/api/home/bell/read", json!({ "ids": [nid] })).await;
    assert_eq!(r["marked"], 0);
}

#[tokio::test]
async fn search_is_safe_and_grouped() {
    let app = seeded().await;
    let owner = app.as_role(Role::Owner);
    let (status, body) = owner.get("/api/home/search?q=a").await;
    assert_eq!(status, 200);
    assert_eq!(body["groups"], json!([]));
    for q in ["%25", "_", "%27%20OR%201%3D1%20--", "%22%3B%20DROP%20TABLE%20users%3B", "%5C"] {
        let (status, body) = owner.get(&format!("/api/home/search?q={q}")).await;
        assert_eq!(status, 200, "{q}: {body}");
        // Wildcards are literal: nothing in the sample has a % or _ in a name.
        assert!(body["groups"].as_array().unwrap().iter().all(|g| g["key"] == "pages"), "{q}: {body}");
    }
    let n: i64 = db::one(&app.conn(), "SELECT COUNT(*) FROM users", []).unwrap();
    assert_eq!(n, 5);
    let (_, body) = owner.get("/api/home/search?q=forum").await;
    let keys: Vec<&str> = body["groups"].as_array().unwrap().iter().map(|g| g["key"].as_str().unwrap()).collect();
    assert!(keys.contains(&"events"), "{body}");
    assert!(keys.contains(&"tasks"), "{body}");
    let (_, body) = owner.get("/api/home/search?q=yard").await;
    assert!(body["groups"].as_array().unwrap().iter().any(|g| g["key"] == "flows" || g["key"] == "people"));
    let (_, body) = owner.get("/api/home/search?q=text%20size").await;
    assert!(body.to_string().contains("Appearance"));
}

#[test]
fn overview_build_works_at_a_fixed_time() {
    use hq_core::chrono::TimeZone;
    let rt = tokio::runtime::Runtime::new().unwrap();
    rt.block_on(async {
        let app = hq_devkit::test::app(vec![hq_home::module()]).await;
        let tz: hq_core::chrono_tz::Tz = "America/New_York".parse().unwrap();
        let now = hq_core::chrono::Utc.with_ymd_and_hms(2027, 3, 31, 15, 0, 0).unwrap();
        let user = app.user(Role::Owner).clone();
        let out = app
            .state
            .db
            .call(move |c| {
                sample::seed(c, now, tz)?;
                hq_home::overview::build(c, &user, now, tz, &hq_home::overview::CampaignInfo::default())
            })
            .await
            .unwrap();
        assert_eq!(out["today"], "2027-03-31");
        assert_eq!(out["money"]["compare"], json!({ "from": "2027-02-01", "to": "2027-02-28" }));
        assert_eq!(out["part_of_day"], "morning");
        assert_eq!(out["goal"]["end_date"], "2027-03-31");
        assert_eq!(out["goal"]["days_left"], 1);
    });
}

#[tokio::test]
async fn periods_on_home() {
    let app = seeded().await;
    let owner = app.as_role(Role::Owner);
    let (_, plain) = owner.get("/api/home/overview").await;
    let (_, month) = owner.get("/api/home/overview?period=month").await;
    assert_eq!(plain["money"], month["money"], "no period means this month");
    assert_eq!(plain["period"]["label"], "This month");
    let today = plain["today"].as_str().unwrap().to_string();
    for (key, bucket) in [("week", "day"), ("month", "day"), ("quarter", "week"), ("year", "month")] {
        let (status, b) = owner.get(&format!("/api/home/overview?period={key}")).await;
        assert_eq!(status, 200, "{b}");
        assert_eq!(b["period"]["key"], key);
        assert_eq!(b["period"]["to"], today.as_str());
        assert_eq!(b["chart"]["bucket"], bucket);
        let want: i64 = db::one(
            &app.conn(),
            "SELECT COALESCE(SUM(amount_cents - COALESCE(refund_cents, 0)), 0) FROM ab_contributions
             WHERE local_date >= ?1 AND local_date <= ?2 AND status != 'refunded'",
            params![b["period"]["from"].as_str().unwrap(), today],
        )
        .unwrap();
        let sum = |v: &Value, k: &str| v.as_array().unwrap().iter().map(|x| x[k].as_i64().unwrap()).sum::<i64>();
        assert_eq!(b["money"]["month_cents"], want, "{key}");
        assert_eq!(sum(&b["chart"]["points"], "y"), want, "the {key} chart adds up to the total");
        assert_eq!(sum(&b["refcodes"], "cents"), want, "the {key} link tags add up to the total");
        assert_eq!(b["chart"]["points"][0]["x"], b["period"]["from"]);
        assert_eq!(b["days"].as_array().unwrap().len(), 90);
    }
    for path in ["/api/home/overview?period=decade", "/api/home/analytics?period=decade"] {
        let (status, b) = owner.get(path).await;
        assert_eq!(status, 422);
        assert!(b.to_string().contains("week, month, quarter or year"), "{b}");
    }
}

fn gift(c: &Connection, id: &str, who: &str, paid_at: &str, day: &str, cents: i64) {
    c.execute(
        "INSERT INTO ab_contributions (lineitem_id, donor_id, paid_at, local_date, amount_cents, first_name, email, source, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, 'Secretname', 'secret@example.com', 'manual', ?3, ?3)",
        params![id, who, paid_at, day, cents],
    )
    .unwrap();
}

#[tokio::test]
async fn analytics_counts_and_optional_tables() {
    use hq_core::chrono::TimeZone;
    use hq_home::{analytics, period::Period};
    let app = hq_devkit::test::app(vec![hq_home::module()]).await;
    let c = app.conn();
    let tz: hq_core::chrono_tz::Tz = "America/New_York".parse().unwrap();
    let now = hq_core::chrono::Utc.with_ymd_and_hms(2027, 5, 20, 15, 0, 0).unwrap();
    gift(&c, "a", "don_1", "2027-04-10T15:00:00Z", "2027-04-10", 2_000);
    gift(&c, "b", "don_1", "2027-05-03T15:00:00Z", "2027-05-03", 5_000);
    gift(&c, "c", "don_2", "2027-05-04T15:00:00Z", "2027-05-04", 100_000);
    gift(&c, "d", "don_2", "2027-05-05T15:00:00Z", "2027-05-05", 2_500);
    for (id, start, end) in [("r1", "2027-05-02T00:00:00Z", None), ("r2", "2027-01-02T00:00:00Z", Some("2027-05-09T00:00:00Z"))] {
        c.execute(
            "INSERT INTO ab_recurring (id, started_at, amount_cents, status, cancelled_at) VALUES (?1, ?2, 1000, ?3, ?4)",
            params![id, start, if end.is_some() { "cancelled" } else { "active" }, end],
        )
        .unwrap();
    }
    c.execute("INSERT INTO fr_call_sheets (id, name, created_at) VALUES ('s', 'Sheet', '2027-05-01T00:00:00Z')", []).unwrap();
    // The first is 11 pm on April 30 in New York, so it belongs to April (after the compared April 1 to 20).
    for (id, status, at) in [
        ("1", "reached", Some("2027-05-01T03:00:00Z")), ("2", "no_answer", Some("2027-05-02T15:00:00Z")),
        ("3", "gave", Some("2027-05-03T15:00:00Z")), ("4", "todo", None),
    ] {
        c.execute("INSERT INTO fr_call_items (id, sheet_id, name, status, called_at) VALUES (?1, 's', 'Secretname', ?2, ?3)", params![id, status, at]).unwrap();
    }

    c.execute_batch("DROP TABLE IF EXISTS out_messages; DROP TABLE IF EXISTS fld_knocks; DROP TABLE IF EXISTS ppl_people;").unwrap();
    let out = analytics::build(&c, now, tz, Period::Month).unwrap();
    assert_eq!(out["money"]["raised_cents"], json!({ "now": 107_500, "before": 2_000, "delta": 52.75 }));
    assert_eq!(out["money"]["gifts"]["now"], 3);
    assert_eq!(out["donors"]["all"]["now"], 2);
    assert_eq!(out["donors"]["new"], json!({ "now": 1, "before": 1, "delta": 0.0 }));
    assert_eq!(out["donors"]["returning"]["now"], 1);
    assert_eq!(out["donors"]["new_cents"]["now"], 102_500);
    assert_eq!(out["donors"]["returning_cents"]["now"], 5_000);
    let gifts: Vec<i64> = out["sizes"].as_array().unwrap().iter().map(|s| s["gifts"].as_i64().unwrap()).collect();
    assert_eq!(gifts, [0, 1, 1, 0, 0, 1]);
    assert_eq!((&out["monthly"]["started"]["now"], &out["monthly"]["cancelled"]["now"]), (&json!(1), &json!(1)));
    assert_eq!(out["calls"], json!({ "made": { "now": 2, "before": 0, "delta": null }, "reached": { "now": 1, "before": 0, "delta": null } }));
    for k in ["doors", "texts", "emails", "audience"] {
        assert!(out[k].is_null(), "{k} is left out without its table");
    }
    assert_eq!(out["messages"]["in"]["now"], 0);

    c.execute_batch(
        "CREATE TABLE fld_knocks (client_id TEXT, result TEXT, local_date TEXT);
         INSERT INTO fld_knocks VALUES ('a', 'talked', '2027-05-20'), ('a', 'not_home', '2027-05-20'), ('b', 'not_home', '2027-05-01'), ('c', 'talked', '2027-04-30');
         CREATE TABLE out_messages (channel TEXT, direction TEXT, status TEXT, at TEXT);
         INSERT INTO out_messages VALUES ('sms', 'out', 'delivered', '2027-05-10T00:00:00Z'), ('sms', 'out', 'failed', '2027-05-10T00:00:00Z'),
           ('sms', 'in', 'received', '2027-05-10T00:00:00Z'), ('email', 'out', 'clicked', '2027-05-10T00:00:00Z'), ('email', 'out', 'sent', '2027-05-10T00:00:00Z');
         CREATE TABLE ppl_people (phone TEXT, email TEXT, city TEXT, state TEXT, sms_ok INTEGER, no_sms_at TEXT, no_email_at TEXT, merged_into TEXT, line_type TEXT);
         INSERT INTO ppl_people VALUES ('555', 'secret@example.com', 'Troy', 'NY', 1, NULL, NULL, NULL, 'mobile'), ('555', NULL, 'troy ', 'NY', 0, NULL, NULL, NULL, NULL),
           ('555', 'secret@example.com', 'Albany', 'NY', 1, '2027-01-01', '2027-01-01', NULL, NULL), ('555', 'secret@example.com', 'Troy', 'NY', 1, NULL, NULL, 'per_1', NULL),
           ('', '', NULL, NULL, 1, NULL, NULL, NULL, NULL);",
    )
    .unwrap();
    let out = analytics::build(&c, now, tz, Period::Month).unwrap();
    assert_eq!((&out["doors"]["knocked"]["now"], &out["doors"]["talked"]["now"]), (&json!(2), &json!(1)));
    let nows = |k: &str| ["sent", "delivered", "opened", "replied", "failed"].map(|f| out[k][f]["now"].as_i64().unwrap());
    assert_eq!(nows("texts"), [1, 1, 0, 1, 1]);
    assert_eq!(nows("emails"), [2, 1, 1, 0, 0]);
    let a = &out["audience"];
    assert_eq!(["people", "can_text", "can_email", "opted_out_texts", "opted_out_emails"].map(|k| a[k].as_i64().unwrap()), [4, 1, 1, 1, 1]);
    assert_eq!(a["cities"][0], json!({ "city": "Troy", "state": "NY", "people": 2 }));
    assert!(!out.to_string().contains("ecret"), "no names or emails");
    // A table shaped differently from what we read is left out rather than breaking the page.
    c.execute_batch("DROP TABLE out_messages; CREATE TABLE out_messages (id TEXT);").unwrap();
    assert!(analytics::build(&c, now, tz, Period::Year).unwrap()["texts"].is_null());
}

#[tokio::test]
async fn analytics_for_a_viewer() {
    let app = seeded().await;
    for p in ["week", "month", "quarter", "year"] {
        let (status, b) = app.as_role(Role::Viewer).get(&format!("/api/home/analytics?period={p}")).await;
        assert_eq!(status, 200, "{b}");
        assert_eq!(b["period"]["key"], p);
        assert!(!b.to_string().contains("@example.com"));
    }
    let (_, b) = app.as_role(Role::Viewer).get("/api/home/analytics").await;
    assert!(b["messages"]["in"]["now"].as_i64().is_some());
    let (_, home) = app.as_role(Role::Viewer).get("/api/home/overview").await;
    assert_eq!(b["money"]["raised_cents"]["now"], home["money"]["month_cents"]);
}
