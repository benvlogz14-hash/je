use hq_core::prelude::*;
use axum::http::Method;
use hq_devkit::test::TestApp;

#[path = "common/sample.rs"]
mod sample;

async fn app_with_sample() -> TestApp {
    let app = hq_devkit::test::app(vec![hq_fundraising::module()]).await;
    let tz = hq_core::time::tz(&app.state);
    let now = hq_core::time::now_utc();
    let counts = sample::fill(&app.conn(), tz, now, 7, true).expect("sample data");
    assert!(counts.gifts > 300, "sample should have plenty of gifts: {counts:?}");
    app
}

const READS: &[&str] = &[
    "/api/fundraising/summary",
    "/api/fundraising/series",
    "/api/fundraising/latest",
    "/api/fundraising/map",
    "/api/fundraising/patterns",
    "/api/fundraising/forms",
    "/api/fundraising/recurring",
    "/api/fundraising/compliance",
    "/api/fundraising/refcodes",
    "/api/fundraising/refcodes/email_dec",
    "/api/fundraising/refcodes/email_dec/costs",
    "/api/fundraising/link-forms",
    "/api/fundraising/links",
    "/api/fundraising/goals",
    "/api/fundraising/goals/active",
    "/api/fundraising/donors",
    "/api/fundraising/donors.csv",
    "/api/fundraising/donors/tags",
    "/api/fundraising/donors/dnr_s000",
    "/api/fundraising/donors/dnr_s000/summary",
    "/api/fundraising/calltime",
    "/api/fundraising/calltime/suggest",
    "/api/fundraising/calltime/sheets",
    "/api/fundraising/calltime/pledges",
    "/api/fundraising/qr.svg?text=https://example.org",
];

#[tokio::test]
async fn ping_needs_sign_in() {
    let app = hq_devkit::test::app(vec![hq_fundraising::module()]).await;
    let (status, _) = app.anonymous().get("/api/fundraising/ping").await;
    assert_eq!(status, 401);
    let (status, body) = app.as_role(Role::Viewer).get("/api/fundraising/ping").await;
    assert_eq!(status, 200);
    assert_eq!(body, json!({ "module": "fundraising", "ok": true }));
}

#[tokio::test]
async fn every_route_needs_sign_in() {
    let app = app_with_sample().await;
    for path in READS {
        let (status, _) = app.anonymous().get(path).await;
        assert_eq!(status, 401, "{path} should need sign-in");
    }
    for (m, path) in [
        (Method::POST, "/api/fundraising/goals"),
        (Method::POST, "/api/fundraising/links"),
        (Method::POST, "/api/fundraising/calltime/sheets"),
        (Method::PATCH, "/api/fundraising/donors/dnr_s000"),
        (Method::PATCH, "/api/fundraising/refcodes/email_dec"),
        (Method::DELETE, "/api/fundraising/goals/gol_s1"),
    ] {
        let r = app.anonymous().send(m.clone(), path, Some(json!({}))).await;
        assert_eq!(r.status, 401, "{m} {path} should need sign-in");
    }
}

#[tokio::test]
async fn owner_can_read_everything() {
    let app = app_with_sample().await;
    for path in READS {
        let r = app.as_role(Role::Owner).send(Method::GET, path, None).await;
        assert_eq!(r.status, 200, "{path}: {}", r.text());
    }
}

#[tokio::test]
async fn viewer_sees_totals_but_never_a_name() {
    let app = app_with_sample().await;
    let v = app.as_role(Role::Viewer);
    let (s, sum) = v.get("/api/fundraising/summary").await;
    assert_eq!(s, 200);
    assert!(sum["raised_cents"].as_i64().unwrap() > 0);
    for path in [
        "/api/fundraising/donors",
        "/api/fundraising/donors.csv",
        "/api/fundraising/donors/dnr_s000",
        "/api/fundraising/donors/dnr_s000/summary",
        "/api/fundraising/calltime",
        "/api/fundraising/calltime/sheets",
        "/api/fundraising/calltime/pledges",
    ] {
        let (s, _) = v.get(path).await;
        assert_eq!(s, 403, "{path} should be closed to viewers");
    }
    let (_, latest) = v.get("/api/fundraising/latest").await;
    let items = latest["items"].as_array().unwrap();
    assert!(!items.is_empty());
    for it in items {
        assert_eq!(it["name"], "A donor");
        assert!(it["donor_id"].is_null(), "no donor id for viewers: {it}");
        assert_eq!(it["first_name"], "A donor");
        assert!(it["last_initial"].is_null());
    }
    let (_, comp) = v.get("/api/fundraising/compliance").await;
    assert!(comp["over_limit_count"].as_i64().unwrap() >= 1);
    assert_eq!(comp["over_limit"], json!([]));
    assert_eq!(comp["missing_job"], json!([]));
    let (_, rec) = v.get("/api/fundraising/recurring").await;
    for it in rec["active"].as_array().cloned().unwrap_or_default() {
        assert_eq!(it["name"], "A donor");
    }
    let text = serde_json::to_string(&rec).unwrap() + &serde_json::to_string(&latest).unwrap();
    assert!(!text.contains("@example.org"), "no emails for viewers");
    // Viewers change nothing.
    let (s, _) = v.post("/api/fundraising/goals", json!({ "name": "x", "target": 100 })).await;
    assert_eq!(s, 403);
    let (s, _) = v.post("/api/fundraising/links", json!({ "refcode": "x" })).await;
    assert_eq!(s, 403);
}

#[tokio::test]
async fn summary_matches_the_data() {
    let app = app_with_sample().await;
    let (s, sum) = app.as_role(Role::Staff).get("/api/fundraising/summary?from=2020-01-01&to=2030-12-31").await;
    assert_eq!(s, 200, "{sum}");
    let (gross, back, fees): (i64, i64, i64) = app
        .conn()
        .query_row("SELECT SUM(amount_cents), SUM(COALESCE(refund_cents, 0)), SUM(COALESCE(fee_cents, 0)) FROM ab_contributions", [], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?))
        })
        .unwrap();
    assert!(back > 0);
    assert_eq!(sum["raised_cents"], gross - back, "raised is after refunds");
    assert_eq!(sum["refunds_cents"], back);
    assert_eq!(sum["net_cents"], gross - back - fees);
    assert!(sum["recurring_monthly_cents"].as_i64().unwrap() > 0);
    assert!(sum["prev"].is_object());
    let (s, _) = app.as_role(Role::Staff).get("/api/fundraising/summary?from=2026-05-01&to=2026-04-01").await;
    assert_eq!(s, 422);
    let (s, _) = app.as_role(Role::Staff).get("/api/fundraising/summary?from=yesterday").await;
    assert_eq!(s, 422);
}

/// Checks and cash count with ActBlue, without the Finance module's own columns too. A viewer sees totals, no names.
#[tokio::test]
async fn checks_and_cash_are_money_raised() {
    let app = hq_devkit::test::app(vec![hq_fundraising::module()]).await;
    let c = app.conn();
    for (id, day, dir, cents, giver, payee) in [
        ("1", "2027-02-03", "in", 25_000, "individual", "Jordan Example"),
        ("2", "2027-02-04", "in", 4_000, "individual", "Jordan Example"),
        ("3", "2027-02-05", "in", 90_000, "", "Bank transfer"),
        ("4", "2027-02-06", "out", 7_000, "", "Printer"),
        ("5", "2027-03-01", "in", 1_000, "individual", "Next Month"),
    ] {
        c.execute(
            "INSERT INTO fin_transactions (id, date, direction, amount_cents, payee, contributor_type, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, NULLIF(?6, ''), '2027-02-01T00:00:00Z', '2027-02-01T00:00:00Z')",
            params![id, day, dir, cents, payee, giver],
        )
        .unwrap();
    }
    let v = app.as_role(Role::Viewer);
    let (s, sum) = v.get("/api/fundraising/summary?from=2027-02-01&to=2027-02-28").await;
    assert_eq!(s, 200, "{sum}");
    // 250 + 40 = 290, two gifts from one person, 145 each.
    assert_eq!((&sum["raised_cents"], &sum["offline_cents"], &sum["gifts"], &sum["donors"], &sum["avg_cents"]), (&json!(29_000), &json!(29_000), &json!(2), &json!(1), &json!(14_500)));
    let (_, ser) = v.get("/api/fundraising/series?from=2027-02-01&to=2027-02-28&by=month&split=refcode").await;
    assert_eq!((&ser["series"][0]["key"], &ser["series"][0]["label"], &ser["series"][0]["cents"]), (&json!("offline"), &json!("Checks and cash"), &json!([29_000])));
    let (_, pat) = v.get("/api/fundraising/patterns?from=2027-02-01&to=2027-02-28").await;
    assert_eq!(pat["brackets"].as_array().unwrap().iter().map(|b| b["gifts"].as_i64().unwrap()).sum::<i64>(), 2);
    assert!(![&sum, &ser, &pat].iter().any(|x| x.to_string().contains("Jordan")));
}

#[tokio::test]
async fn series_by_day_and_split() {
    let app = app_with_sample().await;
    let c = app.as_role(Role::Staff);
    let (s, body) = c.get("/api/fundraising/series").await;
    assert_eq!(s, 200);
    assert_eq!(body["buckets"].as_array().unwrap().len(), 30);
    let (s, body) = c.get("/api/fundraising/series?by=week&split=refcode&from=2020-01-01").await;
    assert_eq!(s, 200, "{body}");
    let series = body["series"].as_array().unwrap();
    assert!(series.len() >= 2 && series.len() <= 7, "top 6 plus everything else");
    for split in ["form", "kind", "donor_type", "recurring", "none"] {
        let (s, b) = c.get(&format!("/api/fundraising/series?by=month&split={split}")).await;
        assert_eq!(s, 200, "{split}: {b}");
    }
    let (s, _) = c.get("/api/fundraising/series?split=password").await;
    assert_eq!(s, 422);
}

#[tokio::test]
async fn donors_filter_sort_and_search_safely() {
    let app = app_with_sample().await;
    let c = app.as_role(Role::Staff);
    let (s, all) = c.get("/api/fundraising/donors?limit=500").await;
    assert_eq!(s, 200, "{all}");
    let n = all["total"].as_i64().unwrap();
    assert!(n > 100);
    // Sorted by total, largest first.
    let items = all["items"].as_array().unwrap();
    assert!(items[0]["total_cents"].as_i64() >= items[1]["total_cents"].as_i64());
    // Injection attempts are just text.
    let (s, body) = c.get("/api/fundraising/donors?q=%27%20OR%201%3D1%20--").await;
    assert_eq!(s, 200);
    assert_eq!(body["total"], 0);
    let (s, body) = c.get("/api/fundraising/donors?q=%25").await;
    assert_eq!(s, 200);
    assert_eq!(body["total"], 0, "a % is a literal percent sign");
    let (s, _) = c.get("/api/fundraising/donors?sort=total_cents;DROP%20TABLE%20ab_donors").await;
    assert_eq!(s, 422);
    let (s, _) = c.get("/api/fundraising/donors?dir=sideways").await;
    assert_eq!(s, 422);
    let left: i64 = app.conn().query_row("SELECT COUNT(*) FROM ab_donors", [], |r| r.get(0)).unwrap();
    assert!(left > 100);
    // Filters.
    let (_, big) = c.get("/api/fundraising/donors?min_cents=100000").await;
    for d in big["items"].as_array().unwrap() {
        assert!(d["total_cents"].as_i64().unwrap() >= 100000);
    }
    let (_, monthly) = c.get("/api/fundraising/donors?recurring=1").await;
    assert!(monthly["total"].as_i64().unwrap() > 0);
    let (_, ny) = c.get("/api/fundraising/donors?state=NY").await;
    assert!(ny["total"].as_i64().unwrap() > 0 && ny["total"].as_i64().unwrap() < n);
    let (_, search) = c.get("/api/fundraising/donors?q=Avery").await;
    assert!(search["total"].as_i64().unwrap() > 0);
    let (_, sorted) = c.get("/api/fundraising/donors?sort=name&dir=asc").await;
    assert_eq!(sorted["items"].as_array().unwrap().is_empty(), false);
    // Paging.
    let (_, p1) = c.get("/api/fundraising/donors?limit=10").await;
    let next = p1["next"].as_str().expect("a next cursor").to_string();
    let (_, p2) = c.get(&format!("/api/fundraising/donors?limit=10&cursor={next}")).await;
    assert_ne!(p1["items"][0]["id"], p2["items"][0]["id"]);
}

#[tokio::test]
async fn csv_export_needs_export_permission_and_is_formula_safe() {
    let app = app_with_sample().await;
    app.conn()
        .execute("UPDATE ab_donors SET first_name = '=HYPERLINK(\"http://x\")' WHERE id = 'dnr_s000'", [])
        .unwrap();
    let r = app.as_role(Role::Staff).send(Method::GET, "/api/fundraising/donors.csv", None).await;
    assert_eq!(r.status, 403, "staff cannot download lists");
    let r = app.as_role(Role::Owner).send(Method::GET, "/api/fundraising/donors.csv?state=NY", None).await;
    assert_eq!(r.status, 200);
    assert!(r.header("content-type").unwrap().starts_with("text/csv"));
    let text = r.text();
    assert!(text.lines().next().unwrap().to_lowercase().contains("email"));
    assert!(!text.contains(",=HYPERLINK"), "formulas are defused");
    let audit: i64 = app
        .conn()
        .query_row("SELECT COUNT(*) FROM activity WHERE summary LIKE '%downloaded%'", [], |r| r.get(0))
        .unwrap();
    assert!(audit >= 1);
}

#[tokio::test]
async fn donor_detail_and_edit() {
    let app = app_with_sample().await;
    let (s, d) = app.as_role(Role::Staff).get("/api/fundraising/donors/dnr_s000").await;
    assert_eq!(s, 200, "{d}");
    assert!(d["gifts"].as_array().unwrap().len() >= 2);
    assert!(d["donor"]["email"].as_str().unwrap().ends_with("@example.org"));
    let (s, sum) = app.as_role(Role::Candidate).get("/api/fundraising/donors/dnr_s000/summary").await;
    assert_eq!(s, 200);
    assert!(sum["donor"].is_object() && sum["gifts"].is_array() && sum["recurring"].is_array());
    let (s, _) = app
        .as_role(Role::Staff)
        .patch("/api/fundraising/donors/dnr_s000", json!({ "tags": ["Host committee", "host committee", " "], "notes": "Met at the launch party." }))
        .await;
    assert_eq!(s, 200);
    let (_, d) = app.as_role(Role::Staff).get("/api/fundraising/donors/dnr_s000").await;
    assert_eq!(d["donor"]["tags"], json!(["Host committee"]));
    assert_eq!(d["donor"]["notes"], "Met at the launch party.");
    let (_, tags) = app.as_role(Role::Staff).get("/api/fundraising/donors/tags").await;
    assert!(serde_json::to_string(&tags).unwrap().contains("Host committee"));
    let (_, list) = app.as_role(Role::Staff).get("/api/fundraising/donors?tag=Host%20committee").await;
    assert_eq!(list["total"], 1);
    let (s, _) = app.as_role(Role::Candidate).patch("/api/fundraising/donors/dnr_s000", json!({ "notes": "x" })).await;
    assert_eq!(s, 403, "the candidate does not edit donor records");
    let (s, _) = app.as_role(Role::Staff).get("/api/fundraising/donors/nope").await;
    assert_eq!(s, 404);
}

#[tokio::test]
async fn compliance_flags() {
    let app = app_with_sample().await;
    let (s, c) = app.as_role(Role::Staff).get("/api/fundraising/compliance").await;
    assert_eq!(s, 200, "{c}");
    assert_eq!(c["limits"]["source"], "federal_default");
    let over = c["over_limit"].as_array().unwrap();
    assert!(over.iter().any(|p| p["donor_id"] == "dnr_s000" || p["id"] == "dnr_s000"), "{over:?}");
    assert!(c["missing_job_count"].as_i64().unwrap() >= 3);
    // A campaign's own limit wins.
    app.state
        .settings
        .set_many(vec![("finance.limits".into(), json!({ "per_election_cents": 500000, "label": "State limit" }))], None)
        .await
        .unwrap();
    let (_, c) = app.as_role(Role::Staff).get("/api/fundraising/compliance").await;
    assert_eq!(c["limits"]["label"], "State limit");
    assert_eq!(c["over_limit_count"], 0);
}

#[tokio::test]
async fn refcodes_labels_and_costs() {
    let app = app_with_sample().await;
    let c = app.as_role(Role::Staff);
    let (s, list) = c.get("/api/fundraising/refcodes?from=2020-01-01").await;
    assert_eq!(s, 200, "{list}");
    let items = list["items"].as_array().unwrap();
    let fb = items.iter().find(|r| r["code"] == "fb_ads").expect("fb_ads");
    assert_eq!(fb["label"], "Facebook ads");
    assert_eq!(fb["cost_cents"], 100_000);
    assert!(fb["return_ratio"].as_f64().is_some());
    assert!(items.iter().any(|r| r["code"] == ""), "gifts with no ref code are listed too");
    let (s, _) = c.patch("/api/fundraising/refcodes/ig_bio", json!({ "label": "Instagram link in bio", "channel": "instagram" })).await;
    assert_eq!(s, 200);
    let (s, _) = c.patch("/api/fundraising/refcodes/ig_bio", json!({ "channel": "carrier pigeon" })).await;
    assert_eq!(s, 422);
    let (s, cost) = c.post("/api/fundraising/refcodes/ig_bio/costs", json!({ "amount_cents": 5000, "date": "2026-12-01", "note": "Boosted post" })).await;
    assert_eq!(s, 200, "{cost}");
    let id = cost["id"].as_str().unwrap().to_string();
    let (_, costs) = c.get("/api/fundraising/refcodes/ig_bio/costs").await;
    assert_eq!(costs["items"].as_array().unwrap().len(), 1);
    let (s, _) = c.delete(&format!("/api/fundraising/refcodes/costs/{id}")).await;
    assert_eq!(s, 200);
    let (_, detail) = c.get("/api/fundraising/refcodes/ig_bio").await;
    assert_eq!(detail["refcode"]["label"], "Instagram link in bio");
    let (s, _) = app.as_role(Role::Candidate).patch("/api/fundraising/refcodes/ig_bio", json!({ "label": "x" })).await;
    assert_eq!(s, 403);
}

#[tokio::test]
async fn link_builder_and_qr_codes() {
    let app = app_with_sample().await;
    let c = app.as_role(Role::Staff);
    let (s, b) = c
        .post("/api/fundraising/links/build", json!({ "form": "janedoe", "refcode": "Holiday_Mailer", "amount_cents": 2500, "recurring": true }))
        .await;
    assert_eq!(s, 200, "{b}");
    let url = b["url"].as_str().unwrap();
    assert!(url.starts_with("https://secure.actblue.com/donate/janedoe?"), "{url}");
    assert!(url.contains("refcode=holiday_mailer"), "{url}");
    let (s, _) = c.post("/api/fundraising/links/build", json!({ "form": "janedoe", "refcode": "Holiday Mailer!" })).await;
    assert_eq!(s, 422, "spaces and symbols are refused with a plain reason");
    assert!(url.contains("amount=25") && url.contains("recurring=1"), "{url}");
    let (s, b) = c.post("/api/fundraising/links/build", json!({ "form": "janedoe", "refcode": "x", "express": true })).await;
    assert_eq!(s, 422, "Express Lane needs an amount: {b}");
    let (s, b) = c.post("/api/fundraising/links/build", json!({ "form": "https://evil.example.com/donate", "refcode": "x" })).await;
    assert_eq!(s, 422, "only ActBlue addresses: {b}");
    let (s, b) = c
        .post("/api/fundraising/links/build", json!({ "form": "janedoe", "refcode": "x", "amount_cents": 5000, "express": true, "amounts": [1000, 2500, 5000] }))
        .await;
    assert_eq!(s, 200);
    let url = b["url"].as_str().unwrap();
    assert!(url.contains("express_lane=true") && url.contains("amounts="), "{url}");

    let (s, link) = c
        .post("/api/fundraising/links", json!({ "form": "janedoe", "refcode": "dec_newsletter", "amount_cents": 5000, "label": "December newsletter", "channel": "email" }))
        .await;
    assert_eq!(s, 200, "{link}");
    assert!(link["short_url"].as_str().unwrap().contains("/l/") || link["short_url"].as_str().unwrap().contains(link["code"].as_str().unwrap()));
    let (_, links) = c.get("/api/fundraising/links").await;
    assert!(links["items"].as_array().unwrap().iter().any(|l| l["id"] == link["id"]));
    let (_, rc) = c.get("/api/fundraising/refcodes/dec_newsletter").await;
    assert_eq!(rc["refcode"]["label"], "December newsletter");

    let r = c.send(Method::GET, link["qr_svg"].as_str().unwrap(), None).await;
    assert_eq!(r.status, 200);
    assert_eq!(r.header("content-type").unwrap(), "image/svg+xml");
    assert!(r.text().contains("<svg"));
    let r = c.send(Method::GET, link["qr_png"].as_str().unwrap(), None).await;
    assert_eq!(r.status, 200);
    assert_eq!(&r.body[..8], b"\x89PNG\r\n\x1a\n");
    let r = c.send(Method::GET, "/api/fundraising/qr.svg?text=javascript:alert(1)", None).await;
    assert_eq!(r.status, 422);
    let (s, _) = app.as_role(Role::Candidate).post("/api/fundraising/links", json!({ "refcode": "x" })).await;
    assert_eq!(s, 403);
}

#[tokio::test]
async fn goals_with_pace() {
    let app = app_with_sample().await;
    let c = app.as_role(Role::Staff);
    let (s, active) = c.get("/api/fundraising/goals/active").await;
    assert_eq!(s, 200, "{active}");
    let items = active["items"].as_array().unwrap();
    assert!(!items.is_empty());
    let g = &items[0];
    assert!(g["progress"].as_i64().is_some() || g["progress_cents"].as_i64().is_some() || g["current"].as_i64().is_some(), "{g}");
    let (s, made) = c
        .post("/api/fundraising/goals", json!({ "name": "Weekend push", "kind": "amount", "target": 500000, "start_date": "2026-12-01", "end_date": "2027-01-31" }))
        .await;
    assert_eq!(s, 200, "{made}");
    let id = made["id"].as_str().unwrap().to_string();
    let (s, _) = c.patch(&format!("/api/fundraising/goals/{id}"), json!({ "target": 600000, "pinned": true })).await;
    assert_eq!(s, 200);
    let (_, list) = c.get("/api/fundraising/goals").await;
    let mine = list["items"].as_array().unwrap().iter().find(|g| g["id"] == id.as_str()).cloned().unwrap();
    assert_eq!(mine["target"], 600000);
    assert_eq!(mine["pinned"], true);
    let (s, _) = c.post("/api/fundraising/goals", json!({ "name": "Bad", "target": 100, "start_date": "2026-12-10", "end_date": "2026-12-01" })).await;
    assert_eq!(s, 422);
    let (s, _) = c.post("/api/fundraising/goals", json!({ "name": "Bad", "kind": "vibes", "target": 100 })).await;
    assert_eq!(s, 422);
    let (s, _) = c.delete(&format!("/api/fundraising/goals/{id}")).await;
    assert_eq!(s, 200);
    let (s, _) = c.delete(&format!("/api/fundraising/goals/{id}")).await;
    assert_eq!(s, 404);
}

#[tokio::test]
async fn call_time_from_list_to_kept_promise() {
    let app = app_with_sample().await;
    let mut events = app.state.bus.subscribe();
    let c = app.as_role(Role::Candidate);
    let (s, sug) = c.get("/api/fundraising/calltime/suggest?rule=top&limit=5").await;
    assert_eq!(s, 200, "{sug}");
    let sug = sug["items"].as_array().unwrap();
    assert!(!sug.is_empty());
    assert!(sug.iter().all(|p| p["donor_id"] != "dnr_s000"), "people over the limit are left out");
    assert!(sug.iter().all(|p| !p["why"].as_str().unwrap().is_empty()));

    let (s, made) = c.post("/api/fundraising/calltime/sheets", json!({ "rule": "lapsed", "limit": 8, "days": 30 })).await;
    assert_eq!(s, 200, "{made}");
    let sheet = made["id"].as_str().unwrap().to_string();
    assert!(made["people"].as_i64().unwrap() > 0);
    let (s, body) = c.get(&format!("/api/fundraising/calltime/sheets/{sheet}")).await;
    assert_eq!(s, 200, "{body}");
    let items = body["items"].as_array().unwrap().clone();
    let first = items.iter().find(|i| i["donor_id"].is_string()).unwrap().clone();
    let item = first["id"].as_str().unwrap().to_string();
    let donor = first["donor_id"].as_str().unwrap().to_string();

    let (s, _) = c.post(&format!("/api/fundraising/calltime/sheets/{sheet}/clock"), json!({ "action": "start" })).await;
    assert_eq!(s, 200);
    let (s, _) = c.post(&format!("/api/fundraising/calltime/items/{item}/outcome"), json!({ "status": "pledged" })).await;
    assert_eq!(s, 422, "a promise needs an amount");
    let (s, _) = c.post(&format!("/api/fundraising/calltime/items/{item}/outcome"), json!({ "status": "magic" })).await;
    assert_eq!(s, 422);
    let (s, b) = c
        .post(&format!("/api/fundraising/calltime/items/{item}/outcome"), json!({ "status": "pledged", "pledged_cents": 25000, "notes": "Will give after payday.", "follow_up_date": "2027-01-05" }))
        .await;
    assert_eq!(s, 200, "{b}");
    if let Some(second) = items.iter().filter(|i| i["id"] != item.as_str()).nth(0) {
        let (s, _) = c.post(&format!("/api/fundraising/calltime/items/{}/outcome", second["id"].as_str().unwrap()), json!({ "status": "left_message" })).await;
        assert_eq!(s, 200);
    }
    let (_, open) = c.get("/api/fundraising/calltime/pledges").await;
    let p = open["items"].as_array().unwrap().iter().find(|p| p["donor_id"] == donor.as_str()).cloned().expect("open promise");
    assert_eq!(p["amount_cents"], 25000);
    assert_eq!(p["status"], "open");

    // The gift arrives through ActBlue.
    let now = hq_core::time::now();
    app.conn()
        .execute(
            "INSERT INTO ab_contributions (lineitem_id, paid_at, local_date, amount_cents, donor_id, first_name, status, source, created_at, updated_at)
             VALUES ('li_kept', ?1, date('now'), 25000, ?2, 'Test', 'paid', 'demo', ?1, ?1)",
            rusqlite::params![now, donor],
        )
        .unwrap();
    app.run_jobs().await;
    hq_fundraising::calltime::match_pledges(&app.state).await.unwrap();
    let (_, kept) = c.get("/api/fundraising/calltime/pledges?status=fulfilled").await;
    let p = kept["items"].as_array().unwrap().iter().find(|p| p["donor_id"] == donor.as_str()).cloned().expect("kept promise");
    assert_eq!(p["fulfilled_lineitem_id"], "li_kept");
    let (_, body) = c.get(&format!("/api/fundraising/calltime/sheets/{sheet}")).await;
    let it = body["items"].as_array().unwrap().iter().find(|i| i["id"] == item.as_str()).cloned().unwrap();
    assert_eq!(it["status"], "gave");
    assert_eq!(it["notes"], "Will give after payday.");
    assert_eq!(it["follow_up_date"], "2027-01-05");
    assert_eq!(body["stats"]["raised_cents"], 25000);
    assert!(body["stats"]["calls"].as_i64().unwrap() >= 2);
    assert!(body["clock"]["running"].as_bool().unwrap());
    let (s, _) = c.post(&format!("/api/fundraising/calltime/sheets/{sheet}/clock"), json!({ "action": "stop" })).await;
    assert_eq!(s, 200);
    let (_, overview) = c.get("/api/fundraising/calltime").await;
    assert!(overview["stats"]["hours"].as_f64().is_some());

    // Events carry ids only.
    let mut topics = Vec::new();
    while let Ok(e) = events.try_recv() {
        if e.topic.starts_with("fundraising.") {
            assert!(!serde_json::to_string(&e.data).unwrap().contains("@example.org"));
            topics.push(e.topic);
        }
    }
    assert!(topics.iter().any(|t| t == "fundraising.call.changed"));
    assert!(topics.iter().any(|t| t == "fundraising.pledge.changed"));

    // Add by hand, edit, remove, delete the list.
    let (s, added) = c.post(&format!("/api/fundraising/calltime/sheets/{sheet}/items"), json!({ "name": "Pat Example", "phone": "(518) 555-0199" })).await;
    assert_eq!(s, 200, "{added}");
    let aid = added["id"].as_str().unwrap().to_string();
    let (s, _) = c.patch(&format!("/api/fundraising/calltime/items/{aid}"), json!({ "ask_cents": 10000, "notes": "Neighbour" })).await;
    assert_eq!(s, 200);
    let (s, _) = c.delete(&format!("/api/fundraising/calltime/items/{aid}")).await;
    assert_eq!(s, 200);
    let (s, _) = c.delete(&format!("/api/fundraising/calltime/sheets/{sheet}")).await;
    assert_eq!(s, 200, "the candidate made this list");
    let (s, _) = app.as_role(Role::Viewer).post("/api/fundraising/calltime/sheets", json!({ "rule": "top" })).await;
    assert_eq!(s, 403);
}

#[tokio::test]
async fn a_list_made_earlier_never_asks_past_the_limit() {
    let app = app_with_sample().await;
    let c = app.as_role(Role::Staff);
    let (_, made) = c.post("/api/fundraising/calltime/sheets", json!({ "rule": "top", "limit": 5 })).await;
    let sheet = made["id"].as_str().unwrap().to_string();
    let url = format!("/api/fundraising/calltime/sheets/{sheet}");
    let (_, body) = c.get(&url).await;
    assert!(body["items"][0]["ask_cents"].as_i64().unwrap() > 1_000);
    // The limit comes down (or they give again) after the list was made.
    app.state.settings.set_many(vec![("finance.limits".into(), json!({ "per_election_cents": 1_000, "label": "State limit" }))], None).await.unwrap();
    let (_, body) = c.get(&url).await;
    for i in body["items"].as_array().unwrap() {
        let room = i["can_still_give_cents"].as_i64().unwrap();
        assert!(i["ask_cents"].as_i64().unwrap() <= room, "{i}");
    }
}

#[tokio::test]
async fn idle_call_clocks_close_at_the_last_call() {
    let app = app_with_sample().await;
    let c = app.as_role(Role::Staff);
    let (_, made) = c.post("/api/fundraising/calltime/sheets", json!({ "rule": "top", "limit": 3 })).await;
    let sheet = made["id"].as_str().unwrap().to_string();
    c.post(&format!("/api/fundraising/calltime/sheets/{sheet}/clock"), json!({ "action": "start" })).await;
    let later = hq_core::time::now_utc() + hq_core::chrono::Duration::minutes(30);
    let closed = hq_fundraising::calltime::close_idle(&app.state, later).await.unwrap();
    assert_eq!(closed, 1);
    let (_, body) = c.get(&format!("/api/fundraising/calltime/sheets/{sheet}")).await;
    assert_eq!(body["clock"]["running"], false);
}

#[tokio::test]
async fn reports_for_forms_map_patterns_and_recurring() {
    let app = app_with_sample().await;
    let c = app.as_role(Role::Viewer);
    let (_, forms) = c.get("/api/fundraising/forms?from=2020-01-01").await;
    assert!(forms["forms"].as_array().unwrap().len() >= 3, "{forms}");
    let tests = forms["tests"].as_array().unwrap();
    assert_eq!(tests[0]["name"], sample::TEST_NAME);
    assert_eq!(tests[0]["variants"].as_array().unwrap().len(), 2);
    // A test's original page may come with its name or with none: both are the same line, and nothing is dropped.
    for (id, variation) in [("orig-1", None), ("orig-2", Some("Original")), ("orig-3", Some("B"))] {
        app.conn()
            .execute(
                "INSERT INTO ab_contributions (lineitem_id, paid_at, local_date, amount_cents, ab_test_name, ab_test_variation, source, created_at, updated_at)
                 VALUES (?1, '2019-03-04T15:00:00Z', '2019-03-04', 1000, 'Old test', ?2, 'manual', '2019-03-04T15:00:00Z', '2019-03-04T15:00:00Z')",
                params![id, variation],
            )
            .unwrap();
    }
    let (_, old) = c.get("/api/fundraising/forms?from=2019-03-01&to=2019-03-31").await;
    let v = old["tests"][0]["variants"].as_array().unwrap();
    assert_eq!(v.iter().map(|x| (x["variation"].as_str().unwrap(), x["raised_cents"].as_i64().unwrap())).collect::<Vec<_>>(), [("B", 1_000), ("Original", 2_000)]);
    let (_, map) = c.get("/api/fundraising/map?from=2020-01-01").await;
    assert!(map["states"].as_array().unwrap().iter().any(|s| s["state"] == "NY"), "{map}");
    assert!(!map["zips"].as_array().unwrap().is_empty());
    let (_, pat) = c.get("/api/fundraising/patterns?from=2020-01-01").await;
    assert_eq!(pat["heatmap"]["rows"].as_array().unwrap().len(), 7, "{}", pat["heatmap"]);
    assert_eq!(pat["heatmap"]["cols"].as_array().unwrap().len(), 24);
    assert_eq!(pat["brackets"].as_array().unwrap().len(), 8);
    let (_, rec) = c.get("/api/fundraising/recurring").await;
    assert!(rec["monthly_cents"].as_i64().unwrap() > 0, "{rec}");
    assert!(!rec["months"].as_array().unwrap().is_empty());
    // A second monthly gift from the same person is one more gift, not one more monthly donor.
    app.conn()
        .execute(
            "INSERT INTO ab_recurring (id, donor_id, started_at, amount_cents, period, status)
             SELECT 'second-pledge', donor_id, started_at, 500, 'monthly', 'active' FROM ab_recurring WHERE status = 'active' LIMIT 1",
            [],
        )
        .unwrap();
    let (_, two) = c.get("/api/fundraising/recurring").await;
    assert_eq!(two["active_count"].as_i64().unwrap(), rec["active_count"].as_i64().unwrap() + 1);
    assert_eq!(two["donor_count"], rec["donor_count"]);
}

#[tokio::test]
async fn donor_limit_follows_the_rules_the_campaign_picked() {
    let app = app_with_sample().await;
    app.state
        .settings
        .set("compliance.settings", &json!({ "rule_set": "colorado", "office": "other", "custom": { "limit_cents": 250_000, "per": "election" } }), None)
        .await
        .unwrap();
    let limits = hq_fundraising::Limits::load(&app.state).await.unwrap();
    let finance = hq_finance::rules::load_limits(&app.state).await.unwrap();
    assert_eq!(limits.per_election_cents, 250_000, "{} {}", limits.label, finance.preset);
}
