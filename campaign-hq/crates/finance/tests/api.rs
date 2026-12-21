//! API tests for the Finance module, through the dev kit's test app (no network).

use chrono::{Duration, NaiveDate};
use hq_core::prelude::*;
use hq_devkit::test::TestApp;

async fn app() -> TestApp {
    hq_devkit::test::app(vec![hq_finance::module()]).await
}

fn today(app: &TestApp) -> NaiveDate {
    let tz = time::tz(&app.state);
    time::parse_date(&time::today(tz)).unwrap()
}

fn d(x: NaiveDate) -> String {
    x.format("%Y-%m-%d").to_string()
}

/// A category id by its starter key.
fn cat(app: &TestApp, key: &str) -> String {
    app.conn().query_row("SELECT id FROM fin_categories WHERE system_key = ?1", [key], |r| r.get(0)).unwrap()
}

/// One ActBlue gift, written straight into the mirror table (the fundraising module owns it).
#[allow(clippy::too_many_arguments)]
fn ab_gift(app: &TestApp, id: &str, date: NaiveDate, cents: i64, fee: i64, donor: &str, employer: Option<&str>, disbursed: bool) {
    let paid = format!("{}T15:00:00Z", d(date));
    app.conn()
        .execute(
            "INSERT INTO ab_contributions (lineitem_id, receipt_id, paid_at, local_date, amount_cents, fee_cents, donor_id, first_name, last_name, email,
               zip, employer, occupation, disbursed_at, source, created_at, updated_at)
             VALUES (?1, ?1, ?2, ?3, ?4, ?5, ?6, 'Pat', ?6, ?7, '06001', ?8, ?9, ?10, 'demo', ?2, ?2)",
            params![
                id,
                paid,
                d(date),
                cents,
                fee,
                donor,
                format!("{donor}@example.com"),
                employer,
                employer.map(|_| "Teacher"),
                if disbursed { Some(format!("{}T20:00:00Z", d(date))) } else { None }
            ],
        )
        .unwrap();
}

#[tokio::test]
async fn ping_needs_sign_in() {
    let app = app().await;
    let (status, _) = app.anonymous().get("/api/finance/ping").await;
    assert_eq!(status, 401);
    let (status, body) = app.as_role(Role::Viewer).get("/api/finance/ping").await;
    assert_eq!(status, 200);
    assert_eq!(body, json!({ "module": "finance", "ok": true }));
}

#[tokio::test]
async fn every_route_needs_sign_in_and_edits_need_permission() {
    let app = app().await;
    let anon = app.anonymous();
    for path in [
        "/api/finance/summary", "/api/finance/overview", "/api/finance/cash", "/api/finance/settings", "/api/finance/categories",
        "/api/finance/accounts", "/api/finance/vendors", "/api/finance/transactions", "/api/finance/recurring", "/api/finance/budget",
        "/api/finance/forecast", "/api/finance/debts", "/api/finance/periods", "/api/finance/reports/tieout", "/api/finance/reports/itemized",
        "/api/finance/reports/disbursements", "/api/finance/limits", "/api/finance/alerts", "/api/finance/transactions/export",
    ] {
        let (s, _) = anon.get(path).await;
        assert_eq!(s, 401, "{path} signed out");
    }
    let viewer = app.as_role(Role::Viewer);
    for path in ["/api/finance/summary", "/api/finance/overview", "/api/finance/transactions", "/api/finance/budget", "/api/finance/forecast", "/api/finance/alerts"] {
        let (s, _) = viewer.get(path).await;
        assert_eq!(s, 200, "{path} as viewer");
    }
    let t = d(today(&app));
    for (path, body) in [
        ("/api/finance/transactions", json!({ "date": t, "direction": "out", "amount_cents": 100 })),
        ("/api/finance/categories", json!({ "name": "Signs" })),
        ("/api/finance/accounts", json!({ "name": "Petty cash" })),
        ("/api/finance/recurring", json!({ "name": "Rent", "amount_cents": 100, "next_date": t })),
        ("/api/finance/debts", json!({ "name": "Printer", "balance_cents": 100 })),
        ("/api/finance/periods", json!({ "name": "Q", "start_date": t, "end_date": t })),
        ("/api/finance/budget/starter", json!({ "total_cents": 100000 })),
        ("/api/finance/import", json!({ "csv": "Date,Amount\n2026-12-01,5" })),
        ("/api/finance/alerts/done", json!({ "key": "x" })),
        ("/api/finance/limits/preset", json!({ "preset": "ct" })),
    ] {
        let (s, _) = viewer.post(path, body).await;
        assert_eq!(s, 403, "{path} as viewer");
    }
    let (s, _) = viewer.patch("/api/finance/settings", json!({ "actblue_basis": "paid_out" })).await;
    assert_eq!(s, 403);
    let (s, _) = viewer.put("/api/finance/budget", json!({ "category_id": "x", "month": "2027-01", "amount_cents": 5 })).await;
    assert_eq!(s, 403);
    // Exports need ExportData (owner and admin only).
    let (s, _) = app.as_role(Role::Staff).get("/api/finance/transactions/export").await;
    assert_eq!(s, 403);
    let r = app.as_role(Role::Owner).send(axum::http::Method::GET, "/api/finance/transactions/export", None).await;
    assert_eq!(r.status, 200);
    assert!(r.header("content-type").unwrap().starts_with("text/csv"));
    // Non-GET without the request header is refused (cross-site protection).
    let (s, _) = app.as_role(Role::Owner).without_request_header().post("/api/finance/categories", json!({ "name": "X" })).await;
    assert_eq!(s, 403);
}

#[tokio::test]
async fn defaults_are_seeded_once() {
    let app = app().await;
    let (_, cats) = app.as_role(Role::Staff).get("/api/finance/categories").await;
    let n = cats["items"].as_array().unwrap().len();
    assert!(n >= 30, "starter categories: {n}");
    let (_, acc) = app.as_role(Role::Staff).get("/api/finance/accounts").await;
    assert_eq!(acc["items"].as_array().unwrap().len(), 1);
    assert_eq!(acc["items"][0]["name"], "Campaign checking");
    // Removing one and restarting the seed does not bring it back.
    let id = cat(&app, "polling");
    let (s, _) = app.as_role(Role::Owner).delete(&format!("/api/finance/categories/{id}")).await;
    assert_eq!(s, 200);
    hq_devkit::test::TestApp::run_jobs(&app).await;
    let n2: i64 = app.conn().query_row("SELECT COUNT(*) FROM fin_categories", [], |r| r.get(0)).unwrap();
    assert_eq!(n2 as usize, n - 1);
}

#[tokio::test]
async fn summary_matches_the_contract_and_the_math() {
    let app = app().await;
    let t = today(&app);
    let owner = app.as_role(Role::Owner);
    let acc: String = app.conn().query_row("SELECT id FROM fin_accounts LIMIT 1", [], |r| r.get(0)).unwrap();
    let (s, _) = owner.patch(&format!("/api/finance/accounts/{acc}"), json!({ "opening_cents": 100_000 })).await;
    assert_eq!(s, 200);
    ab_gift(&app, "L1", t, 5_000, 200, "d1", Some("School"), false);
    ab_gift(&app, "L2", t, 2_500, 100, "d2", Some("Clinic"), true);
    let (s, r) = owner.post("/api/finance/transactions", json!({ "date": d(t), "direction": "in", "amount_cents": 25_000, "category_id": cat(&app, "checks"), "payee": "Sam Rivera", "method": "check" })).await;
    assert_eq!(s, 200, "{r}");
    let (s, _) = owner.post("/api/finance/transactions", json!({ "date": d(t), "direction": "out", "amount_cents": 12_000, "category_id": cat(&app, "mail"), "payee": "Shoreline Print", "memo": "Postcards" })).await;
    assert_eq!(s, 200);
    // A gift of goods or services moves no cash.
    let (s, _) = owner.post("/api/finance/transactions", json!({ "date": d(t), "direction": "in", "amount_cents": 9_000, "category_id": cat(&app, "in_kind"), "payee": "Ana Cruz", "method": "in_kind", "memo": "Food for volunteers" })).await;
    assert_eq!(s, 200);

    let (s, sum) = app.as_role(Role::Viewer).get("/api/finance/summary").await;
    assert_eq!(s, 200);
    let keys: Vec<&String> = sum.as_object().unwrap().keys().collect();
    let mut want = vec![
        "cash_on_hand_cents", "raised_cents", "other_income_cents", "spent_cents", "net_cents", "burn_30d_cents", "runway_days",
        "days_to_election", "budget_cents", "budget_used_cents", "debts_cents",
    ];
    want.sort();
    let mut got: Vec<&str> = keys.iter().map(|s| s.as_str()).collect();
    got.sort();
    assert_eq!(got, want);
    // opening 1000 + ActBlue (50-2 + 25-1) + check 250 - mail 120
    assert_eq!(sum["cash_on_hand_cents"], 100_000 + 4_800 + 2_400 + 25_000 - 12_000);
    assert_eq!(sum["raised_cents"], 7_500);
    assert_eq!(sum["other_income_cents"], 25_000);
    assert_eq!(sum["spent_cents"], 12_000);
    assert_eq!(sum["net_cents"], 7_500 - 300 + 25_000 - 12_000);
    assert_eq!(sum["burn_30d_cents"], 12_000);
    assert!(sum["days_to_election"].is_null());

    // Counting ActBlue when paid out leaves the gift not yet sent out of the bank number.
    let (s, _) = owner.patch("/api/finance/settings", json!({ "actblue_basis": "paid_out" })).await;
    assert_eq!(s, 200);
    let (_, sum2) = owner.get("/api/finance/summary").await;
    assert_eq!(sum2["cash_on_hand_cents"], 100_000 + 2_400 + 25_000 - 12_000);
    let (_, cash) = owner.get("/api/finance/cash").await;
    assert_eq!(cash["on_the_way_cents"], 4_800);
    let (s, e) = owner.patch("/api/finance/settings", json!({ "actblue_basis": "sometimes" })).await;
    assert_eq!(s, 422);
    assert!(e["error"]["message"].as_str().unwrap_or(&e.to_string()).len() > 5);

    // The overview draws from the same numbers.
    let (s, ov) = owner.get("/api/finance/overview").await;
    assert_eq!(s, 200);
    assert_eq!(ov["weeks"].as_array().unwrap().len(), 12);
    assert_eq!(ov["summary"]["spent_cents"], 12_000);
    // "Spending about $X a week" uses the same 30-day pace as "weeks of money left" and the Forecast page.
    let burn30 = ov["summary"]["burn_30d_cents"].as_i64().expect("burn_30d_cents in the summary");
    assert_eq!(ov["weekly_burn_cents"].as_i64(), Some((burn30 as f64 / 30.0 * 7.0).round() as i64));
}

#[tokio::test]
async fn ledger_add_edit_delete_undo_and_events() {
    let app = app().await;
    let t = today(&app);
    let staff = app.as_role(Role::Staff);
    let mut rx = app.state.bus.subscribe();
    let (s, r) = staff.post("/api/finance/transactions", json!({ "date": d(t), "direction": "out", "amount_cents": 24_000, "payee": "Shoreline Print", "memo": "misc", "category_id": cat(&app, "mail") })).await;
    assert_eq!(s, 200);
    let id = r["id"].as_str().unwrap().to_string();
    assert!(r["warnings"].as_array().unwrap().iter().any(|w| w.as_str().unwrap().contains("clearer description")));
    let ev = rx.recv().await.unwrap();
    let ev = serde_json::to_value(&ev).unwrap();
    assert!(ev.to_string().contains("finance.transaction.added") || ev.to_string().contains(&id));
    // The vendor was made from the payee and autocompletes.
    let (_, v) = staff.get("/api/finance/vendors?q=shore").await;
    assert_eq!(v["items"][0]["name"], "Shoreline Print");
    // Wrong-direction category, empty amount, bad date.
    let (s, e) = staff.post("/api/finance/transactions", json!({ "date": d(t), "direction": "out", "amount_cents": 100, "category_id": cat(&app, "checks") })).await;
    assert_eq!(s, 422, "{e}");
    let (s, _) = staff.post("/api/finance/transactions", json!({ "date": d(t), "direction": "out", "amount_cents": 0 })).await;
    assert_eq!(s, 422);
    let (s, _) = staff.post("/api/finance/transactions", json!({ "date": "Tuesday", "direction": "out", "amount_cents": 5 })).await;
    assert_eq!(s, 422);
    // Edit.
    let (s, _) = staff.patch(&format!("/api/finance/transactions/{id}"), json!({ "memo": "Yard signs", "amount_cents": 26_000 })).await;
    assert_eq!(s, 200);
    let (_, one) = staff.get(&format!("/api/finance/transactions/{id}")).await;
    assert_eq!(one["amount_cents"], 26_000);
    assert_eq!(one["memo"], "Yard signs");
    // Delete, then undo.
    let (s, _) = staff.delete(&format!("/api/finance/transactions/{id}")).await;
    assert_eq!(s, 200);
    let (_, list) = staff.get("/api/finance/transactions").await;
    assert_eq!(list["total"], 0);
    let (s, _) = staff.post(&format!("/api/finance/transactions/{id}/restore"), json!({})).await;
    assert_eq!(s, 200);
    let (_, list) = staff.get("/api/finance/transactions").await;
    assert_eq!(list["total"], 1);
    let (s, _) = staff.post(&format!("/api/finance/transactions/{id}/restore"), json!({})).await;
    assert_eq!(s, 404);
    // Audit lines are plain English with the person's first name.
    let line: String = app.conn().query_row("SELECT summary FROM activity WHERE kind = 'finance.transaction.added' LIMIT 1", [], |r| r.get(0)).unwrap();
    assert!(line.contains("added a $240 payment"), "{line}");
}

#[tokio::test]
async fn viewers_never_see_donor_details() {
    let app = app().await;
    let t = today(&app);
    let owner = app.as_role(Role::Owner);
    let (s, r) = owner
        .post(
            "/api/finance/transactions",
            json!({ "date": d(t), "direction": "in", "amount_cents": 30_000, "category_id": cat(&app, "checks"), "payee": "Robin Hale", "method": "check",
                    "contributor_type": "individual", "contributor_addr": "12 Elm St", "contributor_employer": "Harbor Bank", "contributor_occupation": "Analyst" }),
        )
        .await;
    assert_eq!(s, 200);
    let id = r["id"].as_str().unwrap();
    ab_gift(&app, "L9", t, 30_000, 900, "dz", None, false);
    let viewer = app.as_role(Role::Viewer);
    let (_, list) = viewer.get("/api/finance/transactions").await;
    let text = list.to_string();
    assert!(!text.contains("Robin") && !text.contains("Elm") && !text.contains("Harbor"), "{text}");
    let (_, one) = viewer.get(&format!("/api/finance/transactions/{id}")).await;
    assert!(!one.to_string().contains("Robin"));
    assert_eq!(one["hidden"], true);
    let (s, _) = viewer.get("/api/finance/reports/itemized").await;
    assert_eq!(s, 403);
    let (_, al) = viewer.get("/api/finance/alerts").await;
    assert!(!al.to_string().contains("Robin") && !al.to_string().contains("Pat"), "{al}");
    // Staff can see them.
    let (_, list) = app.as_role(Role::Staff).get("/api/finance/transactions").await;
    assert!(list.to_string().contains("Robin"));
    let (s, it) = app.as_role(Role::Staff).get("/api/finance/reports/itemized").await;
    assert_eq!(s, 200);
    assert!(it.to_string().contains("Robin Hale"));
}

#[tokio::test]
async fn filters_sort_and_search_cannot_inject() {
    let app = app().await;
    let t = today(&app);
    let staff = app.as_role(Role::Staff);
    for (amt, payee) in [(1_000, "Alpha Diner"), (5_000, "100% Signs"), (3_000, "Beta_Media")] {
        let (s, _) = staff.post("/api/finance/transactions", json!({ "date": d(t), "direction": "out", "amount_cents": amt, "payee": payee, "memo": "Lunch for volunteers" })).await;
        assert_eq!(s, 200);
    }
    let (_, l) = staff.get("/api/finance/transactions?sort=amount&dir=asc").await;
    assert_eq!(l["items"][0]["amount_cents"], 1_000);
    let (_, l) = staff.get("/api/finance/transactions?sort=amount;DROP%20TABLE%20fin_transactions&dir=asc").await;
    assert_eq!(l["total"], 3);
    let (_, l) = staff.get("/api/finance/transactions?q=%25").await;
    assert_eq!(l["total"], 1, "a percent sign is searched for, not a wildcard");
    let (_, l) = staff.get("/api/finance/transactions?q=_").await;
    assert_eq!(l["total"], 1);
    let (_, l) = staff.get("/api/finance/transactions?q=%27%20OR%201%3D1%20--").await;
    assert_eq!(l["total"], 0);
    let (s, _) = staff.get("/api/finance/transactions?from=2026-13-40").await;
    assert_eq!(s, 422);
    let (_, l) = staff.get("/api/finance/transactions?category_id=x%27%20OR%20%271%27%3D%271").await;
    assert_eq!(l["total"], 0);
    let (_, l) = staff.get("/api/finance/transactions?limit=2").await;
    assert_eq!(l["items"].as_array().unwrap().len(), 2);
    let next = l["next"].as_str().unwrap();
    let (_, l2) = staff.get(&format!("/api/finance/transactions?limit=2&cursor={next}")).await;
    assert_eq!(l2["items"].as_array().unwrap().len(), 1);
    assert!(l2["next"].is_null());
    let count: i64 = app.conn().query_row("SELECT COUNT(*) FROM fin_transactions", [], |r| r.get(0)).unwrap();
    assert_eq!(count, 3);
}

#[tokio::test]
async fn csv_export_is_safe_for_spreadsheets() {
    let app = app().await;
    let t = today(&app);
    let owner = app.as_role(Role::Owner);
    owner.post("/api/finance/transactions", json!({ "date": d(t), "direction": "out", "amount_cents": 1_234, "payee": "=HYPERLINK(\"x\")", "memo": "Coffee, for the phone bank" })).await;
    let r = owner.send(axum::http::Method::GET, "/api/finance/transactions/export", None).await;
    let text = r.text();
    assert!(text.contains("'=HYPERLINK"), "{text}");
    assert!(text.contains("\"Coffee, for the phone bank\""));
    assert!(text.contains("12.34"));
}

#[tokio::test]
async fn bank_import_maps_columns_and_skips_duplicates() {
    let app = app().await;
    let t = today(&app);
    let staff = app.as_role(Role::Staff);
    let day = t - Duration::days(3);
    staff.post("/api/finance/transactions", json!({ "date": d(day), "direction": "out", "amount_cents": 4_500, "payee": "Harbor Cafe", "memo": "Volunteer lunch" })).await;
    let csv = format!(
        "Posted Date,Description,Debit,Credit,Check Number\n{m}/{dd}/{y},Harbor Cafe,45.00,,\n{m}/{dd}/{y},ActBlue payout,,310.25,\n{m}/{dd}/{y},Office rent,\"1,200.00\",,1042\nnot a date,Broken,5.00,,\n",
        m = day.format("%m"),
        dd = day.format("%d"),
        y = day.format("%Y")
    );
    let (s, p) = staff.post("/api/finance/import", json!({ "filename": "bank.csv", "csv": csv })).await;
    assert_eq!(s, 200, "{p}");
    assert_eq!(p["rows"], 4);
    assert_eq!(p["mapping"]["date"], 0);
    assert_eq!(p["mapping"]["description"], 1);
    assert_eq!(p["mapping"]["debit"], 2);
    assert_eq!(p["mapping"]["credit"], 3);
    let id = p["id"].as_str().unwrap();
    let mut mapping = p["mapping"].clone();
    mapping["category_out"] = json!(cat(&app, "office"));
    let (s, c) = staff.post(&format!("/api/finance/import/{id}/check"), mapping.clone()).await;
    assert_eq!(s, 200, "{c}");
    assert_eq!(c["duplicates"], 1);
    // The unreadable line, and the ActBlue payout (ActBlue money is already counted from ActBlue).
    assert_eq!(c["problems"], 2);
    assert_eq!(c["new"], 1);
    assert!(c["preview"].as_array().unwrap().iter().any(|r| r["problem"].as_str().unwrap_or("").contains("ActBlue payout")), "{c}");
    let (s, done) = staff.post(&format!("/api/finance/import/{id}/commit"), mapping.clone()).await;
    assert_eq!(s, 200, "{done}");
    assert_eq!(done["added"], 1);
    let (s, _) = staff.post(&format!("/api/finance/import/{id}/commit"), mapping).await;
    assert_eq!(s, 409);
    let (_, l) = staff.get("/api/finance/transactions?q=office%20rent").await;
    assert_eq!(l["items"][0]["amount_cents"], 120_000);
    assert_eq!(l["items"][0]["reference"], "1042");
    let (s, _) = staff.post("/api/finance/import", json!({ "csv": "just one line" })).await;
    assert_eq!(s, 422);
}

#[tokio::test]
async fn recurring_bills_post_once_on_their_date() {
    let app = app().await;
    let t = today(&app);
    let staff = app.as_role(Role::Staff);
    let start = t - Duration::days(14);
    let (s, r) = staff.post("/api/finance/recurring", json!({ "name": "Field office rent", "amount_cents": 50_000, "cadence": "weekly", "next_date": d(start), "vendor": "Main Street Realty", "category_id": cat(&app, "office") })).await;
    assert_eq!(s, 200, "{r}");
    app.state.jobs.enqueue("finance.recurring", json!({})).await.ok();
    app.run_jobs().await;
    let n: i64 = app.conn().query_row("SELECT COUNT(*) FROM fin_transactions WHERE source = 'recurring'", [], |r| r.get(0)).unwrap();
    assert_eq!(n, 3, "14, 7 and 0 days ago");
    let (_, posted) = staff.post("/api/finance/recurring/run", json!({})).await;
    assert_eq!(posted["posted"], 0);
    let next: String = app.conn().query_row("SELECT next_date FROM fin_recurring", [], |r| r.get(0)).unwrap();
    assert_eq!(next, d(t + Duration::days(7)));
}

#[tokio::test]
async fn budget_starter_actuals_and_forecast() {
    let app = app().await;
    let t = today(&app);
    let owner = app.as_role(Role::Owner);
    let election = t + Duration::days(70);
    app.state.settings.set("campaign.election_date", &d(election), None).await.unwrap();
    let (s, r) = owner.post("/api/finance/budget/starter", json!({ "total_cents": 6_000_000 })).await;
    assert_eq!(s, 200, "{r}");
    let total: i64 = app.conn().query_row("SELECT SUM(amount_cents) FROM fin_budgets", [], |r| r.get(0)).unwrap();
    assert_eq!(total, 6_000_000);
    owner.post("/api/finance/transactions", json!({ "date": d(t), "direction": "out", "amount_cents": 80_000, "category_id": cat(&app, "mail"), "payee": "Shoreline Print", "memo": "Mailer" })).await;
    let month = t.format("%Y-%m").to_string();
    let (s, b) = owner.get(&format!("/api/finance/budget?from={month}")).await;
    assert_eq!(s, 200);
    let mail = b["rows"].as_array().unwrap().iter().find(|r| r["system_key"] == "mail").unwrap().clone();
    assert_eq!(mail["spent_cents"], 80_000);
    assert_eq!(mail["left_cents"].as_i64().unwrap(), mail["budget_cents"].as_i64().unwrap() - 80_000);
    let (s, _) = owner.put("/api/finance/budget", json!({ "category_id": mail["id"], "month": month, "amount_cents": 100_000 })).await;
    assert_eq!(s, 200);
    let (s, _) = owner.put("/api/finance/budget", json!({ "category_id": cat(&app, "checks"), "month": month, "amount_cents": 100 })).await;
    assert_eq!(s, 422, "money-in categories have no budget");

    // A fundraiser with a goal shows up in its week.
    let ev_day = t + Duration::days(21);
    app.conn()
        .execute(
            "INSERT INTO sch_events (id, title, start_at, end_at, start_date, end_date, goal_cents, created_at, updated_at)
             VALUES ('evt1', 'House party', ?1, ?1, ?2, ?2, 500000, ?1, ?1)",
            params![format!("{}T23:00:00Z", d(ev_day)), d(ev_day)],
        )
        .unwrap();
    ab_gift(&app, "F1", t - Duration::days(3), 40_000, 1_200, "f1", Some("Shop"), false);
    let (s, f) = app.as_role(Role::Viewer).get("/api/finance/forecast").await;
    assert_eq!(s, 200, "{f}");
    let weeks = f["weeks"].as_array().unwrap();
    assert!(weeks.last().unwrap()["election"] == true);
    let ev_week = weeks.iter().find(|w| w["events_cents"].as_i64().unwrap() > 0).unwrap();
    assert_eq!(ev_week["events"][0]["title"], "House party");
    assert_eq!(f["pace"]["online_week_cents"], (40_000 - 1_200) / 4);
    let (_, sum) = owner.get("/api/finance/summary").await;
    assert_eq!(sum["days_to_election"], 70);
}

#[tokio::test]
async fn debts_periods_presets_and_reminders() {
    let app = app().await;
    let t = today(&app);
    let owner = app.as_role(Role::Owner);
    let (s, _) = owner.post("/api/finance/debts", json!({ "name": "Jane Doe", "kind": "candidate_loan", "original_cents": 1_000_000 })).await;
    assert_eq!(s, 200);
    let (_, l) = owner.get("/api/finance/debts").await;
    assert_eq!(l["candidate_loans_cents"], 1_000_000);
    let (_, sum) = owner.get("/api/finance/summary").await;
    assert_eq!(sum["debts_cents"], 1_000_000);

    let (s, p) = owner.post("/api/finance/periods/presets", json!({ "profile": "fec", "year": 2028 })).await;
    assert_eq!(s, 200, "{p}");
    assert_eq!(p["added"], 4);
    let (_, p2) = owner.post("/api/finance/periods/presets", json!({ "profile": "fec", "year": 2028 })).await;
    assert_eq!(p2["added"], 0, "no doubles");

    // A report due in two days gets one bell notice, not three.
    let (s, r) = owner.post("/api/finance/periods", json!({ "name": "Test quarterly", "start_date": d(t - Duration::days(40)), "end_date": d(t - Duration::days(10)), "due_date": d(t + Duration::days(2)) })).await;
    assert_eq!(s, 200);
    let pid = r["id"].as_str().unwrap().to_string();
    app.state.jobs.enqueue("finance.reminders", json!({})).await.ok();
    app.run_jobs().await;
    let n: i64 = app.conn().query_row("SELECT COUNT(DISTINCT title) FROM notifications WHERE title LIKE '%Test quarterly%'", [], |r| r.get(0)).unwrap();
    assert_eq!(n, 1);
    app.state.jobs.enqueue("finance.reminders", json!({})).await.ok();
    app.run_jobs().await;
    let n2: i64 = app.conn().query_row("SELECT COUNT(DISTINCT title) FROM notifications WHERE title LIKE '%Test quarterly%'", [], |r| r.get(0)).unwrap();
    assert_eq!(n2, 1);
    let (_, al) = owner.get("/api/finance/alerts").await;
    assert!(al["items"].as_array().unwrap().iter().any(|a| a["kind"] == "report"));
    let (s, _) = owner.post(&format!("/api/finance/periods/{pid}/file"), json!({ "filed": true })).await;
    assert_eq!(s, 200);
    let snap: Option<String> = app.conn().query_row("SELECT snapshot_json FROM fin_periods WHERE id = ?1", [&pid], |r| r.get(0)).unwrap();
    assert!(snap.unwrap().contains("\"lines\""));
}

#[tokio::test]
async fn tieout_lines_add_up_to_the_books() {
    let app = app().await;
    let t = today(&app);
    let owner = app.as_role(Role::Owner);
    let acc: String = app.conn().query_row("SELECT id FROM fin_accounts LIMIT 1", [], |r| r.get(0)).unwrap();
    owner.patch(&format!("/api/finance/accounts/{acc}"), json!({ "opening_cents": 50_000, "opening_date": "2026-11-04" })).await;
    ab_gift(&app, "T1", t, 25_000, 750, "big", Some("Firm"), false);
    ab_gift(&app, "T2", t, 1_000, 30, "small", None, false);
    owner.post("/api/finance/transactions", json!({ "date": d(t), "direction": "in", "amount_cents": 100_000, "category_id": cat(&app, "pac"), "payee": "Shoreline Workers PAC", "method": "check" })).await;
    owner.post("/api/finance/transactions", json!({ "date": d(t), "direction": "in", "amount_cents": 7_500, "category_id": cat(&app, "in_kind"), "payee": "Lee Park", "method": "in_kind", "memo": "Printing" })).await;
    owner.post("/api/finance/transactions", json!({ "date": d(t), "direction": "out", "amount_cents": 30_000, "category_id": cat(&app, "digital"), "payee": "Pixel Ads", "memo": "Online ads" })).await;
    owner.post("/api/finance/transactions", json!({ "date": d(t), "direction": "out", "amount_cents": 5_000, "category_id": cat(&app, "repay_candidate"), "payee": "Jane Doe", "memo": "Loan repayment" })).await;
    let (s, v) = owner.get(&format!("/api/finance/reports/tieout?from={}&to={}", d(t), d(t))).await;
    assert_eq!(s, 200, "{v}");
    let line = |code: &str| v["lines"].as_array().unwrap().iter().find(|l| l["line"] == code).unwrap()["period_cents"].as_i64().unwrap();
    assert_eq!(line("11a(i)"), 25_000);
    assert_eq!(line("11a(ii)"), 1_000 + 7_500);
    assert_eq!(line("11c"), 100_000);
    assert_eq!(line("11e"), 133_500);
    assert_eq!(line("17"), 30_000 + 780 + 7_500);
    assert_eq!(line("19a"), 5_000);
    assert_eq!(line("25"), line("23") + line("24"));
    assert_eq!(line("27"), line("25") - line("26"));
    assert_eq!(line("6c"), line("6a") - line("6b"));
    assert!(v["checks"][0]["ok"] == true, "{}", v["checks"][0]);
    assert_eq!(v["book_cash_cents"].as_i64().unwrap(), line("27"));
    // The state layout adds the same buckets.
    let (s, sv) = owner.get(&format!("/api/finance/reports/tieout?from={}&to={}&profile=state", d(t), d(t))).await;
    assert_eq!(s, 200);
    assert_eq!(sv["lines"].as_array().unwrap().last().unwrap()["label"], "Money still owed");
    let (s, _) = owner.put("/api/finance/reports/profiles/state", json!({ "name": "Ours", "note": "", "lines": [{ "code": "A", "label": "Cash", "sources": ["cash_end", "rm -rf"] }] })).await;
    assert_eq!(s, 200);
    let (_, p) = owner.get("/api/finance/reports/profiles/state").await;
    assert_eq!(p["profile"]["lines"][0]["sources"], json!(["cash_end"]));
    // Disbursements and itemized exports.
    let (_, ds_) = owner.get(&format!("/api/finance/reports/disbursements?from={}&to={}", d(t), d(t))).await;
    assert_eq!(ds_["total_cents"], 35_000);
    let r = owner.send(axum::http::Method::GET, &format!("/api/finance/reports/itemized/export?from={}&to={}", d(t), d(t)), None).await;
    assert_eq!(r.status, 200);
    assert!(r.text().contains("Pat big"));
}

#[tokio::test]
async fn limits_and_legal_timers() {
    let app = app().await;
    let t = today(&app);
    let owner = app.as_role(Role::Owner);
    let (_, l) = owner.get("/api/finance/limits").await;
    assert_eq!(l["limits"]["preset"], "federal");
    let (s, l) = owner.post("/api/finance/limits/preset", json!({ "preset": "ct", "office": "state_rep" })).await;
    assert_eq!(s, 200);
    assert_eq!(l["limits"]["rows"][0]["amount_cents"], 25_000);
    // $300 to a State Representative is over the $250 CT limit.
    ab_gift(&app, "O1", t, 20_000, 0, "over", Some("Co"), false);
    ab_gift(&app, "O2", t, 10_000, 0, "over", Some("Co"), false);
    // An undeposited check.
    owner.post("/api/finance/transactions", json!({ "date": d(t - Duration::days(8)), "direction": "in", "amount_cents": 5_000, "category_id": cat(&app, "checks"), "payee": "Kim Ward", "method": "check" })).await;
    let (_, a) = owner.get("/api/finance/alerts").await;
    let items = a["items"].as_array().unwrap();
    let lim = items.iter().find(|x| x["kind"] == "limit").expect("over-limit alert");
    assert_eq!(lim["amount_cents"], 5_000);
    assert_eq!(lim["days_left"], 60);
    let dep = items.iter().find(|x| x["kind"] == "deposit").expect("deposit alert");
    assert_eq!(dep["days_left"], 2);
    assert_eq!(dep["who"], "Kim Ward");
    // The bell for timers with 3 days or less, once, and never with a name.
    app.state.jobs.enqueue("finance.reminders", json!({})).await.ok();
    app.run_jobs().await;
    let titles: Vec<String> = {
        let c = app.conn();
        let mut st = c.prepare("SELECT DISTINCT title FROM notifications").unwrap();
        st.query_map([], |r| r.get(0)).unwrap().map(|x| x.unwrap()).collect()
    };
    assert!(titles.iter().any(|t| t.contains("needs depositing")), "{titles:?}");
    assert!(titles.iter().all(|t| !t.contains("Kim")));
    // Marking it handled hides it.
    let key = dep["key"].as_str().unwrap();
    let (s, _) = owner.post("/api/finance/alerts/done", json!({ "key": key })).await;
    assert_eq!(s, 200);
    let (_, a2) = owner.get("/api/finance/alerts").await;
    assert!(!a2["items"].as_array().unwrap().iter().any(|x| x["key"] == key));
    let (s, _) = owner.put("/api/finance/limits", json!({ "preset": "custom", "office": null, "note": "", "rows": [{ "who": "robot", "label": "x", "per": "election", "amount_cents": 1, "from": null, "to": null, "source": "", "unsure": false }] })).await;
    assert_eq!(s, 422);
}

#[tokio::test]
async fn receipts_attach_through_files() {
    let app = app().await;
    let t = today(&app);
    let staff = app.as_role(Role::Staff);
    let up = staff.upload("/api/files", "receipt.png", "image/png", b"\x89PNG\r\n\x1a\nfake", Some("receipt")).await;
    assert_eq!(up.status, 200, "{}", up.text());
    let fid = up.json()["id"].as_str().unwrap().to_string();
    let (s, r) = staff.post("/api/finance/transactions", json!({ "date": d(t), "direction": "out", "amount_cents": 4_000, "payee": "Corner Store", "memo": "Water for canvassers", "receipt_file_id": fid })).await;
    assert_eq!(s, 200, "{r}");
    let (s, _) = staff.post("/api/finance/transactions", json!({ "date": d(t), "direction": "out", "amount_cents": 4_000, "payee": "Corner Store", "memo": "Water", "receipt_file_id": "fil_nope" })).await;
    assert_eq!(s, 422);
}
