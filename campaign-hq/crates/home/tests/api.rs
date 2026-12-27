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

/// ActBlue gifts less refunds, plus the sample's party check (its only gift outside ActBlue). Every refund in the sample
/// is on the day of the gift.
fn raised_by_hand(c: &Connection, from: &str, to: &str) -> i64 {
    let ab: i64 = db::one(
        c,
        "SELECT COALESCE(SUM(amount_cents - COALESCE(refund_cents, 0)), 0) FROM ab_contributions WHERE local_date >= ?1 AND local_date <= ?2",
        params![from, to],
    )
    .unwrap();
    let party: i64 = db::one(
        c,
        "SELECT COALESCE(SUM(amount_cents), 0) FROM fin_transactions WHERE contributor_type = 'party' AND date >= ?1 AND date <= ?2",
        params![from, to],
    )
    .unwrap();
    ab + party
}

#[tokio::test]
async fn overview_numbers_match_the_tables() {
    let app = seeded().await;
    let (status, body) = app.as_role(Role::Owner).get("/api/home/overview").await;
    assert_eq!(status, 200, "{body}");
    let today = body["today"].as_str().unwrap().to_string();
    let month_from = format!("{}-01", &today[..7]);
    let conn = app.conn();
    let month = raised_by_hand(&conn, &month_from, &today);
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
        let want = raised_by_hand(&app.conn(), b["period"]["from"].as_str().unwrap(), &today);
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

/// An ActBlue gift with everything the shared "raised" reads. `back`: what was refunded, and when.
#[allow(clippy::too_many_arguments)]
fn ab(c: &Connection, id: &str, name: (&str, &str), who: &str, zip: &str, paid_at: &str, day: &str, cents: i64, fee: i64, code: &str, back: Option<(i64, &str)>) {
    let status = match back {
        Some((b, _)) if b == cents => "refunded",
        Some(_) => "partially_refunded",
        None => "paid",
    };
    c.execute(
        "INSERT INTO ab_contributions (lineitem_id, donor_id, first_name, last_name, zip, paid_at, local_date, amount_cents, fee_cents, refcode, status,
           refund_cents, refunded_at, source, created_at, updated_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,'manual',?6,?6)",
        params![id, who, name.0, name.1, zip, paid_at, day, cents, fee, code, status, back.map(|b| b.0), back.map(|b| b.1)],
    )
    .unwrap();
}

/// A ledger line; `cat` is a starter category's key, or "" for none.
#[allow(clippy::too_many_arguments)]
fn line(c: &Connection, day: &str, dir: &str, cents: i64, cat: &str, payee: &str, giver: &str, zip: &str) {
    c.execute(
        "INSERT INTO fin_transactions (id, date, direction, amount_cents, category_id, payee, contributor_type, contributor_zip, in_kind, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, (SELECT id FROM fin_categories WHERE system_key = ?5), ?6, NULLIF(?7, ''), NULLIF(?8, ''), ?5 = 'in_kind', ?9, ?9)",
        params![ids::new_id("txn"), day, dir, cents, cat, payee, giver, zip, format!("{day}T12:00:00Z")],
    )
    .unwrap();
}

/// The one meaning of "raised", worked out by hand, on every page that shows it. New York, May 20, 2027.
#[tokio::test]
async fn raised_means_the_same_everywhere() {
    use hq_core::chrono::{NaiveDate, TimeZone};
    use hq_home::{analytics, overview, period::Period};
    let app = hq_devkit::test::app(vec![hq_home::module(), hq_finance::module(), hq_fundraising::module()]).await;
    let c = app.conn();
    let tz: hq_core::chrono_tz::Tz = "America/New_York".parse().unwrap();
    let now = hq_core::chrono::Utc.with_ymd_and_hms(2027, 5, 20, 15, 0, 0).unwrap();
    let day = |m, d| NaiveDate::from_ymd_opt(2027, m, d).unwrap();

    ab(&c, "a", ("Ann", "Sample"), "don_1", "12180", "2027-05-03T15:00:00Z", "2027-05-03", 5_000, 200, "ig_bio", None);
    ab(&c, "b", ("Ben", "Example"), "don_2", "12180", "2027-05-04T15:00:00Z", "2027-05-04", 20_000, 800, "email_may", Some((3_000, "2027-05-10T15:00:00Z")));
    // Paid back at 11 pm on April 30 in New York, which is already May in UTC.
    ab(&c, "c", ("Cal", "Example"), "don_3", "12180", "2027-04-10T15:00:00Z", "2027-04-10", 10_000, 0, "ig_bio", Some((10_000, "2027-05-01T03:00:00Z")));
    ab(&c, "e", ("Eve", "Example"), "don_4", "12180", "2027-04-12T15:00:00Z", "2027-04-12", 4_000, 0, "ig_bio", Some((4_000, "2027-05-02T15:00:00Z")));
    // Given at 11:30 pm on April 30 in New York.
    ab(&c, "f", ("Flo", "Example"), "don_5", "12180", "2027-05-01T03:30:00Z", "2027-04-30", 7_000, 0, "", None);
    // Gifts outside ActBlue.
    line(&c, "2027-03-15", "in", 1_000, "checks", "Ann Sample", "individual", "12180");
    line(&c, "2027-05-05", "in", 7_500, "checks", "Ann Sample", "individual", "12180");
    line(&c, "2027-05-06", "in", 2_000, "", "Cy Cash", "individual", "");
    line(&c, "2027-05-07", "in", 100_000, "pac", "Sample PAC", "pac", "");
    line(&c, "2027-05-08", "in", 50_000, "", "Sample County Party", "party", "");
    line(&c, "2027-05-09", "in", 25_000, "candidate_gift", "Candidate Example", "candidate", "");
    line(&c, "2027-05-11", "out", 2_500, "refunds", "Cy Cash", "", "");
    // None of these are money raised.
    line(&c, "2027-05-09", "in", 200_000, "candidate_loan", "Candidate Example", "candidate", "");
    line(&c, "2027-05-09", "in", 30_000, "transfer_in", "Old committee", "other", "");
    line(&c, "2027-05-09", "in", 123, "interest", "Bank", "", "");
    line(&c, "2027-05-09", "in", 15_000, "in_kind", "Kay Kind", "individual", "");
    line(&c, "2027-05-09", "out", 8_000, "", "Printer", "", "");
    line(&c, "2027-05-25", "in", 6_000, "checks", "Later Check", "individual", "");
    line(&c, "2027-05-09", "in", 99_900, "checks", "Deleted Check", "individual", "");
    c.execute("UPDATE fin_transactions SET deleted_at = '2027-05-10T00:00:00Z' WHERE payee = 'Deleted Check'", []).unwrap();

    // The report tie-out counts the same gifts: its contributions are ours before refunds, plus the donated goods.
    // Before refunds: 50 + 200 on ActBlue, 75 + 20 + 1,000 + 500 + 250 in the ledger = 2,095; goods 150.
    let (status, tie) = app.as_role(Role::Owner).get("/api/finance/reports/tieout?from=2027-05-01&to=2027-05-20").await;
    assert_eq!(status, 200, "{tie}");
    assert_eq!(tie["period"]["contributions"], 224_500, "{tie}");
    // ActBlue sending the money on to the bank, typed in by hand, is the same gifts again.
    line(&c, "2027-05-12", "in", 90_000, "checks", "ACTBLUE PAYOUT", "individual", "");

    // ActBlue 50 + 200 - 30 - 40 = 180. Ledger 75 + 20 + 1,000 + 500 + 250 - 25 = 1,820. In all 2,000.
    // Gifts kept: 7, by 6 people (Ann gave by ActBlue and by check). 50 + 170 + 1,845 = 2,065, so 295 each.
    // April 1 to 20: 100 + 40, before either was paid back.
    let user = app.user(Role::Owner).clone();
    let info = overview::CampaignInfo { goal_cents: 1_000_000, ..Default::default() };
    let home = overview::build_for(&c, &user, now, tz, &info, Period::Month).unwrap();
    let m = &home["money"];
    let nums = |v: &Value, keys: &[&str]| keys.iter().map(|k| v[k].as_i64().unwrap()).collect::<Vec<_>>();
    assert_eq!(nums(m, &["month_cents", "month_gifts", "donors", "avg_cents", "last_month_cents", "gifts_last"]), [200_000, 7, 6, 29_500, 14_000, 0]);
    let sum = |v: &Value, k: &str| v.as_array().unwrap().iter().map(|x| x[k].as_i64().unwrap()).sum::<i64>();
    assert_eq!(sum(&home["chart"]["points"], "y"), 200_000);
    assert_eq!(sum(&home["refcodes"], "cents"), 200_000);
    assert_eq!(sum(&home["channels"], "cents"), 200_000);
    let checks = home["refcodes"].as_array().unwrap().iter().find(|r| r["label"] == "Checks and cash").unwrap();
    assert_eq!((checks["cents"].as_i64(), checks["gifts"].as_i64()), (Some(182_000), Some(5)));
    // The campaign's whole goal: 2,000 this month, 110 in April (100 + 40 + 70 - 100) and Ann's 10 in March.
    assert_eq!(home["goal"]["progress"], 212_000);

    let a = analytics::build(&c, now, tz, Period::Month).unwrap();
    assert_eq!(a["money"]["raised_cents"]["now"], 200_000);
    assert_eq!(a["money"]["raised_cents"]["before"], 14_000);
    assert_eq!((&a["money"]["gifts"]["now"], &a["money"]["avg_cents"]["now"]), (&json!(7), &json!(29_500)));
    // Ann's first gift was the check in March: 50 + 75 returning. The other five are new: 170 + 20 + 1,000 + 500 + 250.
    assert_eq!(["all", "new", "returning", "new_cents", "returning_cents"].map(|k| a["donors"][k]["now"].as_i64().unwrap()), [6, 5, 1, 194_000, 12_500]);
    // Under $25: 20. $50 to $99: 50, 75. $100 to $249: 170. $250 to $999: 250, 500. $1,000: one.
    assert_eq!(a["sizes"].as_array().unwrap().iter().map(|s| s["gifts"].as_i64().unwrap()).collect::<Vec<_>>(), [1, 0, 2, 1, 2, 1]);
    // The quarter so far adds April (110); the year adds March (10).
    for (p, want) in [(Period::Quarter, 211_000), (Period::Year, 212_000)] {
        let v = analytics::build(&c, now, tz, p).unwrap();
        assert_eq!(v["money"]["raised_cents"]["now"], want);
        assert_eq!(sum(&v["chart"]["points"], "y"), want);
    }

    let range = hq_fundraising::Range { from: day(5, 1), to: day(5, 20) };
    let s = hq_fundraising::stats::summary_for(&c, &range, tz, &time::fmt(now)).unwrap();
    assert_eq!(nums(&s, &["raised_cents", "actblue_cents", "offline_cents", "refunds_cents", "in_kind_cents"]), [200_000, 18_000, 182_000, 9_500, 15_000]);
    assert_eq!(nums(&s, &["gifts", "donors", "new_donors", "avg_cents", "median_cents"]), [7, 6, 5, 29_500, 17_000]);
    assert_eq!(nums(&s, &["fees_cents", "net_cents"]), [1_000, 199_000]);
    for split in ["none", "refcode", "form", "kind", "recurring", "donor_type"] {
        let v = hq_fundraising::stats::series_for(&c, &range, "day", split, tz).unwrap();
        let total: i64 = v["series"].as_array().unwrap().iter().flat_map(|x| x["cents"].as_array().unwrap()).map(|x| x.as_i64().unwrap()).sum();
        assert_eq!(total, 200_000, "split by {split}");
    }
    let tags = hq_fundraising::refcodes::list_for(&c, &range, tz, false).unwrap();
    let tag = |code: &str| tags.iter().find(|t| t["code"] == code).unwrap()["raised_cents"].as_i64().unwrap();
    assert_eq!((tag("ig_bio"), tag("email_may")), (1_000, 17_000), "ActBlue only: 50 - 40, and 200 - 30");

    // Goals, on Fundraising and on Home. A goal for one link tag counts ActBlue gifts through that link.
    for (id, kind, code, want) in [
        ("g1", "amount", None, 200_000), ("g2", "donors", None, 6), ("g3", "new_donors", None, 5),
        ("g4", "amount", Some("ig_bio"), 1_000), ("g5", "donors", Some("ig_bio"), 1), ("g6", "new_donors", Some("ig_bio"), 0),
    ] {
        c.execute("DELETE FROM fr_goals", []).unwrap();
        c.execute(
            "INSERT INTO fr_goals (id, name, kind, target, start_date, end_date, refcode, created_at) VALUES (?1, 'May', ?2, 500000, '2027-05-01', '2027-05-31', ?3, '2027-05-01T00:00:00Z')",
            params![id, kind, code],
        )
        .unwrap();
        let g = db::row(&c, "SELECT * FROM fr_goals", []).unwrap().unwrap();
        assert_eq!(hq_fundraising::goals::progress(&c, &g, day(5, 20), tz).unwrap()["progress"], want, "{kind} {code:?}");
        let home = overview::build_for(&c, &user, now, tz, &info, Period::Month).unwrap();
        assert_eq!(home["goal"]["progress"], want, "{kind} {code:?} on Home");
    }

    // Someone who may not see donors gets the totals and nobody's name.
    let viewer = app.user(Role::Viewer).clone();
    let seen = overview::build_for(&c, &viewer, now, tz, &info, Period::Month).unwrap();
    assert_eq!(seen["money"]["month_cents"], 200_000);
    for t in [seen.to_string(), a.to_string(), s.to_string()] {
        for name in ["Sample", "Cy Cash", "Candidate Example", "don_1"] {
            assert!(!t.contains(name), "{name} leaked");
        }
    }
}

/// A campaign with no ActBlue at all still sees its checks.
#[tokio::test]
async fn checks_alone_are_money_raised() {
    let app = hq_devkit::test::app(vec![hq_home::module(), hq_finance::module()]).await;
    let today = time::today(time::tz(&app.state));
    line(&app.conn(), &today, "in", 25_000, "checks", "Jordan Example", "individual", "");
    let (status, b) = app.as_role(Role::Viewer).get("/api/home/overview?period=year").await;
    assert_eq!(status, 200, "{b}");
    assert_eq!(b["money"]["has_data"], true);
    assert_eq!((&b["money"]["month_cents"], &b["money"]["today_cents"], &b["money"]["donors"]), (&json!(25_000), &json!(25_000), &json!(1)));
    assert!(b["money"]["includes"].as_str().unwrap().contains("checks and cash"));
    assert!(!b.to_string().contains("Jordan"));
}

/// Home's bank number is Finance's, whichever day ActBlue money is counted on.
#[tokio::test]
async fn the_bank_matches_finance() {
    let app = hq_devkit::test::app(vec![hq_home::module(), hq_finance::module()]).await;
    let tz = time::tz(&app.state);
    let now = time::now_utc();
    app.state.db.call(move |c| sample::seed(c, now, tz)).await.unwrap();
    let owner = app.as_role(Role::Owner);
    let mut seen = Vec::new();
    for basis in ["given", "paid_out"] {
        let s = hq_finance::common::FinSettings { actblue_basis: basis.into(), ..Default::default() };
        app.state.settings.set("finance.settings", &s, None).await.unwrap();
        let (_, home) = owner.get("/api/home/overview").await;
        let (status, fin) = owner.get("/api/finance/summary").await;
        assert_eq!(status, 200, "{fin}");
        assert_eq!(home["bank"]["cash_on_hand_cents"], fin["cash_on_hand_cents"], "{basis}");
        assert_eq!(home["bank"]["has_data"], true);
        seen.push(home["bank"]["cash_on_hand_cents"].clone());
    }
    assert_ne!(seen[0], seen[1], "the choice changes the number");
}

/// ActBlue's own lines in the ledger: left out once the gifts are here, counted until then. A person's check stays in
/// whatever its note says.
#[tokio::test]
async fn actblue_lines_in_the_ledger() {
    use hq_core::chrono::NaiveDate;
    let app = hq_devkit::test::app(vec![hq_home::module(), hq_finance::module(), hq_fundraising::module()]).await;
    let c = app.conn();
    let tz: hq_core::chrono_tz::Tz = "America/New_York".parse().unwrap();
    let (f, t) = (NaiveDate::from_ymd_opt(2027, 5, 1).unwrap(), NaiveDate::from_ymd_opt(2027, 5, 31).unwrap());
    let raised = || hq_fundraising::raised::totals(&hq_fundraising::raised::load(&c, f, t, tz).unwrap(), f, t);

    line(&c, "2027-05-04", "in", 10_000, "checks", "Pat Example", "individual", "12180");
    c.execute("UPDATE fin_transactions SET memo = 'Check in the Friday deposit, ActBlue would not take the card'", []).unwrap();
    line(&c, "2027-05-05", "in", 48_000, "checks", "ActBlue", "individual", "");
    assert_eq!(raised().raised, 58_000, "no ActBlue gifts yet, so the payout is all there is");

    // The gifts arrive: 300 and 200, of which 50 was given back. ActBlue also took that 50 from the bank.
    ab(&c, "a", ("Ann", "Sample"), "don_1", "12180", "2027-05-03T15:00:00Z", "2027-05-03", 30_000, 1_200, "", None);
    ab(&c, "b", ("Ben", "Sample"), "don_2", "12180", "2027-05-03T15:00:00Z", "2027-05-03", 20_000, 800, "", Some((5_000, "2027-05-06T15:00:00Z")));
    line(&c, "2027-05-07", "out", 5_000, "refunds", "ActBlue", "", "");
    let r = raised();
    // 300 + 200 - 50 + the 100 check.
    assert_eq!((r.raised, r.back, r.gifts, r.donors), (55_000, 5_000, 3, 3));
}

/// Odd rows (nothing known about the giver, a refund with no date or an unreadable one, no gift left) never break a page.
#[tokio::test]
async fn odd_rows_do_not_break_the_money_pages() {
    let app = hq_devkit::test::app(vec![hq_home::module(), hq_finance::module(), hq_fundraising::module()]).await;
    let today = time::today(time::tz(&app.state));
    {
        let c = app.conn();
        for (id, day, status, back, at) in [
            ("1", today.as_str(), "paid", None, None),
            ("2", today.as_str(), "refunded", None, None),
            ("3", today.as_str(), "partially_refunded", Some(300), Some("not a time")),
            ("4", today.as_str(), "disputed", None, None),
            ("5", "someday", "paid", None, None),
        ] {
            c.execute(
                "INSERT INTO ab_contributions (lineitem_id, paid_at, local_date, amount_cents, status, refund_cents, refunded_at, source, created_at, updated_at)
                 VALUES (?1, ?2 || 'T12:00:00Z', ?2, 1000, ?3, ?4, ?5, 'manual', ?2, ?2)",
                params![id, day, status, back, at],
            )
            .unwrap();
        }
        line(&c, &today, "in", 500, "checks", "", "individual", "");
        line(&c, &today, "in", 500, "checks", "", "individual", "");
        line(&c, "someday", "in", 500, "checks", "", "individual", "");
        line(&c, &today, "out", 9_000, "refunds", "", "", "");
    }
    let v = app.as_role(Role::Viewer);
    for p in ["week", "month", "quarter", "year"] {
        let (s, home) = v.get(&format!("/api/home/overview?period={p}")).await;
        assert_eq!(s, 200, "{home}");
        // 10 + (10 - 10) + (10 - 3) + 10 + 5 + 5 - 90; five gifts nobody can be told apart by, so five people.
        assert_eq!((&home["money"]["month_cents"], &home["money"]["month_gifts"], &home["money"]["donors"]), (&json!(-5_300), &json!(5), &json!(5)));
        let (s, a) = v.get(&format!("/api/home/analytics?period={p}")).await;
        assert_eq!(s, 200, "{a}");
        assert_eq!(a["money"]["raised_cents"]["now"], -5_300);
    }
    for path in ["summary", "series", "series?by=month&split=donor_type", "patterns", "map", "forms", "refcodes", "goals/active", "recurring", "latest"] {
        let (s, b) = v.get(&format!("/api/fundraising/{path}")).await;
        assert_eq!(s, 200, "{path}: {b}");
    }
}

/// "Can be texted / emailed" is People's own rule: a stop on file or "do not contact" takes someone off.
#[tokio::test]
async fn analytics_audience_leaves_out_stops() {
    let app = hq_devkit::test::app(vec![hq_home::module(), hq_outreach::people_module(), hq_outreach::outreach_module()]).await;
    let c = app.conn();
    for (id, n) in [("p1", "1"), ("p2", "2")] {
        c.execute(
            "INSERT INTO ppl_people (id, name, phone, email, sms_ok, source, created_at, updated_at) VALUES (?1, 'Sam', '+1303555010' || ?2, 's' || ?2 || '@example.org', 1, 'manual', 'x', 'x')",
            params![id, n],
        )
        .unwrap();
    }
    c.execute_batch("INSERT INTO out_stops (channel, address, why, at) VALUES ('sms', '+13035550101', 'stop', 'x'), ('email', 's1@example.org', 'unsubscribe', 'x');").unwrap();
    let tz: hq_core::chrono_tz::Tz = "America/Denver".parse().unwrap();
    let out = hq_home::analytics::build(&c, hq_core::chrono::Utc::now(), tz, hq_home::period::Period::Month).unwrap();
    assert_eq!((&out["audience"]["people"], &out["audience"]["can_text"], &out["audience"]["can_email"]), (&json!(2), &json!(1), &json!(1)));
}

#[tokio::test]
async fn monthly_gifts_on_home_count_people_not_pledges() {
    let app = seeded().await;
    let owner = app.as_role(Role::Owner);
    let before = owner.get("/api/home/overview").await.1["money"]["recurring_count"].as_i64().unwrap();
    for id in ["twice_a", "twice_b"] {
        app.conn()
            .execute("INSERT INTO ab_recurring (id, donor_id, period, started_at, amount_cents, status) VALUES (?1, 'don_two_pledges', 'monthly', '2020-01-01T00:00:00Z', 500, 'active')", params![id])
            .unwrap();
    }
    let after = owner.get("/api/home/overview").await.1["money"]["recurring_count"].as_i64().unwrap();
    assert_eq!(after, before + 1, "one person with two monthly gifts");
}
