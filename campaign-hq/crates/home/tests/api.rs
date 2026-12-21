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
    for path in ["/api/home/overview", "/api/home/search?q=jane", "/api/home/bell"] {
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
    let (_, body) = owner.get("/api/home/search?q=dark%20mode").await;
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
