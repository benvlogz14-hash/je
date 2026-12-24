//! API tests for Finance, Compliance: rule sets, the checks over real records, handling, letters, the report
//! preview, the draft .fec (byte for byte, and against the FEC's own schemas), the Colorado CSV and who sees what.

use hq_core::prelude::*;
use hq_devkit::test::TestApp;

const FS: char = '\u{1c}';

async fn app() -> TestApp {
    let app = hq_devkit::test::app(vec![hq_finance::module()]).await;
    for (k, v) in [
        ("campaign.state", json!("CO")),
        ("campaign.district", json!("8")),
        ("campaign.election_date", json!("2026-11-03")),
        ("campaign.committee_name", json!("Friends of Sam Rivera")),
        ("campaign.candidate_name", json!("Sam Rivera")),
    ] {
        app.state.settings.set(k, &v, None).await.unwrap();
    }
    app
}

fn cat(app: &TestApp, key: &str) -> String {
    app.conn().query_row("SELECT id FROM fin_categories WHERE system_key = ?1", [key], |r| r.get(0)).unwrap()
}

#[allow(clippy::too_many_arguments)]
fn ab(app: &TestApp, id: &str, date: &str, cents: i64, first: &str, last: &str, employer: Option<&str>, occupation: Option<&str>) {
    app.conn()
        .execute(
            "INSERT INTO ab_contributions (lineitem_id, receipt_id, paid_at, local_date, amount_cents, fee_cents, donor_id, first_name, last_name, email,
               addr1, city, state, zip, country, employer, occupation, source, created_at, updated_at)
             VALUES (?1, ?1, ?2, ?3, ?4, 0, ?5, ?6, ?7, ?8, '1 Main St', 'Denver', 'CO', '80202', 'US', ?9, ?10, 'demo', ?2, ?2)",
            params![id, format!("{date}T15:00:00Z"), date, cents, format!("d-{last}"), first, last, format!("{last}@example.com"), employer, occupation],
        )
        .unwrap();
}

async fn ledger(app: &TestApp, date: &str, cents: i64, payee: &str, method: &str, ctype: &str, extra: Value) {
    let mut b = json!({
        "date": date, "direction": "in", "amount_cents": cents, "category_id": cat(app, "checks"), "payee": payee, "method": method,
        "contributor_type": ctype, "contributor_addr": "5 Oak Ave", "contributor_city": "Aurora", "contributor_state": "CO", "contributor_zip": "80010",
        "contributor_employer": "Clinic", "contributor_occupation": "Nurse",
    });
    for (k, v) in extra.as_object().unwrap() {
        b[k] = v.clone();
    }
    let (s, r) = app.as_role(Role::Owner).post("/api/finance/transactions", b).await;
    assert_eq!(s, 200, "{r}");
}

async fn choose(app: &TestApp, body: Value) {
    let (s, r) = app.as_role(Role::Owner).put("/api/finance/compliance/settings", body).await;
    assert_eq!(s, 200, "{r}");
}

fn keys(body: &Value) -> Vec<String> {
    body["issues"].as_array().unwrap().iter().map(|i| i["key"].as_str().unwrap().to_string()).collect()
}

#[tokio::test]
async fn needs_sign_in_and_rule_sets_are_checked() {
    let app = app().await;
    let (s, _) = app.anonymous().get("/api/finance/compliance").await;
    assert_eq!(s, 401);
    let (s, body) = app.as_role(Role::Owner).get("/api/finance/compliance").await;
    assert_eq!(s, 200);
    assert_eq!(body["chosen"], false);
    assert_eq!(body["note"], "Not legal advice. Your treasurer files and is responsible.");
    let (s, _) = app.as_role(Role::Viewer).put("/api/finance/compliance/settings", json!({ "rule_set": "federal" })).await;
    assert_eq!(s, 403);
    let (s, _) = app.as_role(Role::Owner).put("/api/finance/compliance/settings", json!({ "rule_set": "moon" })).await;
    assert_eq!(s, 422);
    let (s, _) = app.as_role(Role::Owner).put("/api/finance/compliance/settings", json!({ "rule_set": "federal", "fec_committee_id": "12345" })).await;
    assert_eq!(s, 422);
    // Choosing Colorado state house moves Finance's own cycle start to that office's cycle.
    choose(&app, json!({ "rule_set": "colorado", "office": "state_house" })).await;
    let (_, fin) = app.as_role(Role::Owner).get("/api/finance/settings").await;
    let start = fin["settings"]["cycle_start"].as_str().or(fin["cycle_start"].as_str()).unwrap_or_default().to_string();
    assert_eq!(start, "2024-12-06", "{fin}");
    let (_, body) = app.as_role(Role::Owner).get("/api/finance/compliance").await;
    assert_eq!(body["rules"]["key"], "colorado");
    assert_eq!(body["rules"]["cycle_end"], "2026-12-03");
    assert!(body["sources"].as_array().unwrap().iter().any(|s| s["url"].as_str().unwrap().contains("coloradosos.gov")));
    // The change is in Activity.
    let n: i64 = app.conn().query_row("SELECT COUNT(*) FROM activity WHERE kind = 'finance.compliance.rules'", [], |r| r.get(0)).unwrap();
    assert_eq!(n, 1);
}

#[tokio::test]
async fn federal_checks_over_real_records() {
    let app = app().await;
    choose(&app, json!({ "rule_set": "federal", "office": "house", "primary_date": "2026-06-30", "fec_committee_id": "C00123456", "treasurer_name": "Alex Moreno" })).await;
    // Over the limit: $3,000 + $1,000 for the primary, from the same donor.
    ab(&app, "g1", "2026-03-01", 300_000, "Kim", "Ward", Some("School"), Some("Teacher"));
    ab(&app, "g2", "2026-04-01", 100_000, "Kim", "Ward", Some("School"), Some("Teacher"));
    // Missing occupation, over $200 for the cycle.
    ab(&app, "g3", "2026-03-05", 25_000, "Lee", "Park", None, None);
    // Cash over $100, a company, an LLC.
    ledger(&app, "2026-03-10", 15_000, "Ray Cole", "cash", "individual", json!({})).await;
    ledger(&app, "2026-03-11", 50_000, "Acme Widgets Inc.", "check", "other", json!({})).await;
    ledger(&app, "2026-03-12", 20_000, "Front Range Holdings LLC", "check", "other", json!({})).await;
    // In the 48-hour window before the general, and inside the last 48 hours (not counted).
    ab(&app, "g4", "2026-10-20", 150_000, "Bo", "Chen", Some("Bank"), Some("Clerk"));
    ab(&app, "g5", "2026-11-02", 150_000, "Di", "Ely", Some("Bank"), Some("Clerk"));
    let (s, body) = app.as_role(Role::Owner).get("/api/finance/compliance").await;
    assert_eq!(s, 200);
    let k = keys(&body);
    for want in ["over_limit:ab:g2", "details:d:d-Park", "notice:general:ab:g4"] {
        assert!(k.contains(&want.to_string()), "{want} in {k:?}");
    }
    assert!(!k.iter().any(|x| x.contains("ab:g5") && x.starts_with("notice")), "the last 48 hours are not in the window");
    assert!(k.iter().any(|x| x.starts_with("cash:tx:")));
    assert!(k.iter().any(|x| x.starts_with("corporate:tx:")));
    assert!(k.iter().any(|x| x.starts_with("llc:tx:")));
    let over = body["issues"].as_array().unwrap().iter().find(|i| i["key"] == "over_limit:ab:g2").unwrap();
    assert_eq!(over["cents"], 50_000);
    assert_eq!(over["due_date"], "2026-05-31");
    assert_eq!(over["who"], "Kim Ward");
    assert!(over["fixes"].as_array().unwrap().iter().any(|f| f["key"] == "reattribute"));
    // The draft letter: never sent, with the deadline.
    let (s, letter) = app.as_role(Role::Owner).get("/api/finance/compliance/letter?key=over_limit:ab:g2").await;
    assert_eq!(s, 200, "{letter}");
    assert!(letter["body"].as_str().unwrap().contains("redesignation"));
    assert!(letter["how"][0].as_str().unwrap().contains("May 31, 2026"));
    let (s, be) = app.as_role(Role::Owner).get("/api/finance/compliance/letter?key=details:d:d-Park").await;
    assert_eq!(s, 200);
    assert!(be["body"].as_str().unwrap().contains("Federal law requires us to use our best efforts"));
    let r = app.as_role(Role::Owner).send(axum::http::Method::GET, "/api/finance/compliance/letter.txt?key=details:d:d-Park", None).await;
    assert_eq!(r.status, 200);
    assert!(r.header("content-disposition").unwrap().contains("letter-best_efforts.txt"));
    assert!(r.text().starts_with("DRAFT. Not sent."));
    // Mark handled with a note: it drops out of the open count and is in Activity with who.
    let open = body["counts"]["open"].as_i64().unwrap();
    let (s, _) = app.as_role(Role::Owner).post("/api/finance/compliance/handled", json!({ "key": "over_limit:ab:g2", "note": "Refunded $500 by check 1042", "fix": "refund" })).await;
    assert_eq!(s, 200);
    let (_, after) = app.as_role(Role::Owner).get("/api/finance/compliance").await;
    assert_eq!(after["counts"]["open"].as_i64().unwrap(), open - 1);
    let i = after["issues"].as_array().unwrap().iter().find(|i| i["key"] == "over_limit:ab:g2").unwrap();
    assert_eq!(i["handled"]["note"], "Refunded $500 by check 1042");
    let summary: String = app.conn().query_row("SELECT summary FROM activity WHERE kind = 'finance.compliance.handled'", [], |r| r.get(0)).unwrap();
    assert!(summary.contains("as handled: Refunded $500"), "{summary}");
    let (s, _) = app.as_role(Role::Owner).post("/api/finance/compliance/handled", json!({ "key": "over_limit:ab:g2", "handled": false })).await;
    assert_eq!(s, 200);
    let (_, again) = app.as_role(Role::Owner).get("/api/finance/compliance").await;
    assert_eq!(again["counts"]["open"].as_i64().unwrap(), open);
    let (s, _) = app.as_role(Role::Owner).post("/api/finance/compliance/handled", json!({ "key": "nothing:here" })).await;
    assert_eq!(s, 404);
}

#[tokio::test]
async fn who_sees_what() {
    let app = app().await;
    choose(&app, json!({ "rule_set": "federal", "office": "house" })).await;
    ab(&app, "g1", "2026-03-01", 400_000, "Kim", "Ward", Some("School"), Some("Teacher"));
    let (_, staff) = app.as_role(Role::Staff).get("/api/finance/compliance").await;
    assert_eq!(staff["access"], "full");
    assert_eq!(staff["issues"][0]["who"], "Kim Ward");
    let (_, cand) = app.as_role(Role::Candidate).get("/api/finance/compliance").await;
    assert_eq!(cand["access"], "summary");
    assert!(cand.get("issues").is_none() && cand["counts"]["open"].as_i64().unwrap() >= 1);
    let (_, viewer) = app.as_role(Role::Viewer).get("/api/finance/compliance").await;
    assert_eq!(viewer["access"], "counts");
    assert!(viewer.get("issues").is_none() && viewer.get("disclaimer").is_none());
    for role in [Role::Candidate, Role::Viewer] {
        let (_, b) = app.as_role(role).get("/api/finance/compliance").await;
        assert!(!b.to_string().contains("Ward"), "{role:?} never sees a donor's name");
        let (s, _) = app.as_role(role).get("/api/finance/compliance/letter?key=over_limit:ab:g1").await;
        assert_eq!(s, 403);
        let (s, _) = app.as_role(role).post("/api/finance/compliance/handled", json!({ "key": "over_limit:ab:g1" })).await;
        assert_eq!(s, 403);
        let (s, rep) = app.as_role(role).get("/api/finance/compliance/report?from=2026-01-01&to=2026-03-31").await;
        assert_eq!(s, 200);
        assert!(rep.get("schedule_a").is_none() && !rep.to_string().contains("Ward"));
    }
    // Downloads need export rights: staff can't, owners can.
    let (s, _) = app.as_role(Role::Staff).get("/api/finance/compliance/report.fec?from=2026-01-01&to=2026-03-31&code=Q1").await;
    assert_eq!(s, 403);
    let (s, _) = app.as_role(Role::Staff).get("/api/finance/compliance/report.csv?from=2026-01-01&to=2026-03-31").await;
    assert_eq!(s, 403);
    let (s, _) = app.as_role(Role::Owner).get("/api/finance/compliance/report.fec?from=2026-01-01&to=2026-03-31&code=Q1").await;
    assert_eq!(s, 200);
}

#[tokio::test]
async fn draft_fec_file_byte_for_byte() {
    let app = app().await;
    choose(&app, json!({ "rule_set": "federal", "office": "house", "primary_date": "2026-06-30", "fec_committee_id": "c00123456", "treasurer_name": "Alex Moreno" })).await;
    ab(&app, "g1", "2026-03-01", 25_000, "Pat", "Lee", Some("School"), Some("Teacher"));
    ab(&app, "g2", "2026-03-02", 5_000, "Ann", "Bell", None, None);
    let (s, prev) = app.as_role(Role::Owner).get("/api/finance/compliance/report?from=2026-01-01&to=2026-03-31&code=Q1").await;
    assert_eq!(s, 200, "{prev}");
    assert_eq!(prev["fec"]["problems"], json!([]), "every record passes the FEC's schemas");
    assert_eq!(prev["summary"]["receipts"]["itemized_people_cents"], 25_000);
    assert_eq!(prev["summary"]["receipts"]["unitemized_people_cents"], 5_000);
    assert_eq!(prev["summary"]["cash"]["adds_up"], true);
    let r = app.as_role(Role::Owner).send(axum::http::Method::GET, "/api/finance/compliance/report.fec?from=2026-01-01&to=2026-03-31&code=Q1", None).await;
    assert_eq!(r.status, 200);
    assert!(r.header("content-disposition").unwrap().contains("DRAFT-form3-Q1-2026-01-01-to-2026-03-31.fec"));
    let text = r.text();
    assert!(text.ends_with("\r\n") && !text.replace("\r\n", "").contains('\n'), "CRLF line ends only");
    let lines: Vec<&str> = text.trim_end_matches("\r\n").split("\r\n").collect();
    assert_eq!(lines.len(), 4, "HDR, F3N, one SA (the $50 gift is unitemized) and TEXT: {lines:?}");
    let ver = env!("CARGO_PKG_VERSION");
    let f = FS.to_string();
    assert_eq!(lines[0], ["HDR", "FEC", "8.3", "Campaign HQ", ver, "", "", "DRAFT for the treasurer to validate and file in FECFile"].join(&f));
    let mut sa = vec![""; 45];
    let tid = hq_finance::compliance::report::tid("SA", "ab:g1");
    for (col, v) in [
        (1, "SA11AI"), (2, "C00123456"), (3, tid.as_str()), (6, "IND"), (8, "Lee"), (9, "Pat"), (13, "1 Main St"), (15, "Denver"), (16, "CO"),
        (17, "80202"), (18, "P2026"), (20, "20260301"), (21, "250.00"), (22, "250.00"), (24, "School"), (25, "Teacher"), (37, "ActBlue"),
        (44, "Earmarked through ActBlue"),
    ] {
        sa[col - 1] = v;
    }
    assert_eq!(lines[2], sa.join(&f));
    assert_eq!(lines[3], ["TEXT", "C00123456", "TEXT1", "", "F3N", "DRAFT made by Campaign HQ for the treasurer to review, validate and file in FECFile. Campaign HQ does not file. Check every line before filing."].join(&f));
    let f3: Vec<&str> = lines[1].split(FS).collect();
    assert_eq!(f3.len(), 93);
    assert_eq!(&f3[..2], &["F3N", "C00123456"]);
    assert_eq!(f3[2], "Friends of Sam Rivera");
    assert_eq!((f3[7], f3[9], f3[10], f3[11]), ("", "CO", "08", "Q1"));
    assert_eq!((f3[15], f3[16]), ("20260101", "20260331"));
    assert_eq!((f3[17], f3[18]), ("Moreno", "Alex"));
    assert_eq!(f3[23], "300.00", "6a total contributions");
    assert_eq!((f3[32], f3[33], f3[34]), ("250.00", "50.00", "300.00"), "11a itemized / unitemized / total");
    // Viewing the same rows as JSON through the schemas from the test side too.
    let schema = hq_finance::compliance::fec::schema("F3");
    assert_eq!(schema["properties"]["L6a_total_contributions_period"]["fec_spec"]["COL_SEQ"], 24);
    // Colorado has no .fec.
    choose(&app, json!({ "rule_set": "colorado", "office": "state_house" })).await;
    let (s, _) = app.as_role(Role::Owner).get("/api/finance/compliance/report.fec?from=2026-01-01&to=2026-03-31&code=Q1").await;
    assert_eq!(s, 422);
}

#[tokio::test]
async fn colorado_csv_neutralises_formulas_and_itemizes_at_20() {
    let app = app().await;
    choose(&app, json!({ "rule_set": "colorado", "office": "state_house" })).await;
    ledger(&app, "2026-03-10", 2_500, "=SUM(A1)", "check", "individual", json!({ "contributor_employer": "+Tech", "contributor_occupation": "@Ops" })).await;
    ab(&app, "g1", "2026-03-01", 1_500, "Ann", "Bell", None, None);
    ab(&app, "g2", "2026-03-02", 2_000, "Cy", "Dunn", Some("School"), Some("Teacher"));
    let r = app.as_role(Role::Owner).send(axum::http::Method::GET, "/api/finance/compliance/report.csv?from=2026-01-01&to=2026-03-31&kind=contributions", None).await;
    assert_eq!(r.status, 200);
    let t = r.text();
    assert!(t.starts_with("Contribution Date,Amount,"));
    assert!(t.contains("'=SUM(A1)") && t.contains("'+Tech") && t.contains("'@Ops"), "{t}");
    assert!(!t.contains(",=SUM"));
    assert!(t.contains("Dunn") && !t.contains("Bell"), "$20 is itemized, $15 is not");
    assert!(t.contains("Monetary (Non-Itemized)"));
    let r = app.as_role(Role::Owner).send(axum::http::Method::GET, "/api/finance/compliance/report.csv?from=2026-01-01&to=2026-03-31&kind=expenditures", None).await;
    assert_eq!(r.status, 200);
    assert!(r.text().starts_with("Expenditure Date,"));
    // Colorado's own rules on these: the $25 ledger gift needs nothing, an over-limit second gift is flagged with 10 days.
    ab(&app, "g3", "2026-03-20", 21_000, "Cy", "Dunn", Some("School"), Some("Teacher"));
    let (_, body) = app.as_role(Role::Owner).get("/api/finance/compliance").await;
    let over = body["issues"].as_array().unwrap().iter().find(|i| i["kind"] == "over_limit").unwrap();
    assert_eq!((over["cents"].as_i64(), over["due_date"].as_str()), (Some(500), Some("2026-03-30")));
}

#[tokio::test]
async fn disclaimer_helper_and_checker() {
    let app = app().await;
    choose(&app, json!({ "rule_set": "colorado", "office": "state_house", "registered_agent": "Alex Moreno" })).await;
    let (_, body) = app.as_role(Role::Owner).get("/api/finance/compliance").await;
    assert_eq!(body["disclaimer"]["line"], "Paid for by Friends of Sam Rivera. Registered Agent: Alex Moreno.");
    let (s, c) = app.as_role(Role::Viewer).post("/api/finance/compliance/disclaimer/check", json!({ "text": "Knock doors Saturday! Paid for by Friends of Sam Rivera." })).await;
    assert_eq!(s, 200);
    assert_eq!(c["ok"], false);
    let (_, c) = app.as_role(Role::Viewer).post("/api/finance/compliance/disclaimer/check", json!({ "text": "Paid for by Friends of Sam Rivera. Registered Agent: Alex Moreno." })).await;
    assert_eq!(c["ok"], true);
}

#[tokio::test]
async fn contractor_list_and_the_hourly_job() {
    let app = app().await;
    choose(&app, json!({ "rule_set": "federal", "office": "house" })).await;
    let (s, r) = app.as_role(Role::Owner).post("/api/finance/compliance/contractors", json!({ "text": "Name\nDana Builder,ACME\n" })).await;
    assert_eq!((s.as_u16(), r["names"].as_i64()), (200, Some(1)));
    ledger(&app, "2026-03-10", 5_000, "Dana Builder", "check", "individual", json!({})).await;
    let (_, body) = app.as_role(Role::Owner).get("/api/finance/compliance").await;
    assert!(keys(&body).iter().any(|k| k.starts_with("contractor:")));
    // The job rings the bell once for new high-risk items, never with a name.
    hq_finance::compliance::tick(&app.state).await.unwrap();
    hq_finance::compliance::tick(&app.state).await.unwrap();
    let rows: Vec<String> = {
        let c = app.conn();
        let mut st = c.prepare("SELECT DISTINCT title FROM notifications WHERE route = '/finance/compliance'").unwrap();
        st.query_map([], |r| r.get(0)).unwrap().map(|x| x.unwrap()).collect()
    };
    assert_eq!(rows.len(), 1, "{rows:?}");
    assert!(!rows[0].contains("Dana"));
}

#[tokio::test]
async fn report_lists_and_spreadsheets_add_up_to_the_totals() {
    let app = app().await;
    choose(&app, json!({ "rule_set": "colorado", "office": "state_house" })).await;
    ab(&app, "g1", "2026-03-01", 10_000, "Ann", "Bell", Some("School"), Some("Teacher"));
    ab(&app, "g2", "2026-03-02", 1_500, "Cy", "Dunn", None, None);
    ab(&app, "g3", "2026-03-03", 4_000, "Di", "Eck", None, None);
    app.conn().execute("UPDATE ab_contributions SET fee_cents = amount_cents * 395 / 10000", []).unwrap();
    app.conn().execute("UPDATE ab_contributions SET status = 'refunded', refunded_at = '2026-03-09T15:00:00Z', refund_cents = 4000 WHERE lineitem_id = 'g3'", []).unwrap();
    ledger(&app, "2026-03-10", 5_000, "Fay Gunn", "check", "individual", json!({})).await;
    ledger(&app, "2026-03-11", 20_000, "Peaks PAC", "check", "pac", json!({})).await;
    ledger(&app, "2026-03-12", 120, "Bank interest", "other", "other", json!({ "category_id": null })).await;
    ledger(&app, "2026-03-13", 3_000, "Hal Ives", "in_kind", "individual", json!({ "in_kind": true })).await;
    let owner = app.as_role(Role::Owner);
    for (c, who) in [(8_000, "Print Co"), (900, "Corner Cafe")] {
        owner.post("/api/finance/transactions", json!({ "date": "2026-03-14", "direction": "out", "amount_cents": c, "payee": who, "memo": "Printing yard signs" })).await;
    }
    let (_, r) = owner.get("/api/finance/compliance/report?from=2026-01-01&to=2026-03-31").await;
    let (i, o) = (&r["summary"]["receipts"], &r["summary"]["disbursements"]);
    let n = |v: &Value, k: &str| v[k].as_i64().unwrap();
    let parts: i64 = ["itemized_people_cents", "unitemized_people_cents", "party_cents", "pac_cents", "candidate_cents", "loans_cents", "other_cents"].iter().map(|k| n(i, k)).sum();
    assert_eq!((parts, n(i, "total_cents")), (43_620, 43_620), "{i}");
    let fees = 395 + 59 + 158;
    let cats: i64 = o["by_category"].as_array().unwrap().iter().map(|c| c["cents"].as_i64().unwrap()).sum();
    let parts = cats + n(o, "small_cents") + n(o, "in_kind_cents") + n(o, "refunds_cents") + n(o, "loan_repayments_cents");
    assert_eq!((parts, n(o, "total_cents")), (8_900 + fees + 4_000 + 3_000, 8_900 + fees + 4_000 + 3_000), "{o}");
    assert_eq!(n(o, "in_kind_cents"), 3_000);
    assert_eq!(r["summary"]["cash"]["adds_up"], true);
    // The spreadsheets carry the same money (goods given are only on the contributions one).
    for (kind, want) in [("contributions", 43_620 - 120), ("expenditures", 8_900 + fees + 4_000)] {
        let t = owner.send(axum::http::Method::GET, &format!("/api/finance/compliance/report.csv?from=2026-01-01&to=2026-03-31&kind={kind}"), None).await.text();
        let rows: Vec<&str> = t.trim().split("\r\n").collect();
        let cols = rows[0].split(',').count();
        assert!(rows.iter().all(|r| r.split(',').count() == cols), "{t}");
        let sum: i64 = rows[1..].iter().map(|r| (r.split(',').nth(1).unwrap().parse::<f64>().unwrap() * 100.0).round() as i64).sum();
        assert_eq!(sum, want, "{kind}: {t}");
    }
}
