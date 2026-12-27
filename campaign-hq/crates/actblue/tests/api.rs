//! API tests for the ActBlue module: permissions, the three paths in, the single ingest and the data check.

use axum::body::Body;
use axum::http::{header, Method, Request};
use base64::Engine;
use hq_actblue::standin::{self, Dataset, FakeCancel, FakeGift, StandIn};
use hq_core::prelude::*;
use hq_devkit::test::TestApp;
use tokio::sync::OnceCell;

// ---------------------------------------------------------------------------------------------------------------
// Fixtures: the same made-up gifts for every path.

fn gifts() -> Vec<FakeGift> {
    let mut a = FakeGift::new("900001", "AB1001", "2026-12-01 09:30:00", "25.00", "Avery", "Sample");
    a.refcode = Some("ig_bio".into());
    let mut b = FakeGift::new("900002", "AB1002", "2026-12-02 18:05:10", "250.00", "Blake", "Example");
    b.refcode = Some("em_dec_push".into());
    b.ab = Some(("ask_ladder".into(), "control".into()));
    // A monthly gift: two charges on one receipt, later cancelled.
    let mut c1 = FakeGift::new("900003", "AB1003", "2026-10-15 12:00:00", "10.00", "Casey", "Placeholder");
    c1.recurring = Some(("monthly".into(), 1, None, "10.00".into()));
    c1.refcode = Some("fb_ad_1".into());
    let mut c2 = c1.clone();
    c2.lineitem = "900004".into();
    c2.date = "2026-11-15 12:00:05".into();
    c2.recurring = Some(("monthly".into(), 2, None, "10.00".into()));
    // A gift refunded a few days later (crosses the end of daylight saving time? no: November is standard time).
    let mut d = FakeGift::new("900005", "AB1005", "2026-07-04 08:00:00", "100.00", "Avery", "Sample");
    d.refund_date = Some("2026-07-06 10:00:00".into());
    // No ref code.
    let e = FakeGift::new("900006", "AB1006", "2026-12-03 23:59:59", "5.00", "Drew", "Testperson");
    vec![a, b, c1, c2, d, e]
}

fn cancels() -> Vec<FakeCancel> {
    let g = gifts();
    vec![FakeCancel {
        gift: g[3].clone(),
        cancelled: "2026-12-05 10:00:00".into(),
        reason: "I only wanted to donate once.".into(),
        completed: 2,
    }]
}

static STANDIN: OnceCell<StandIn> = OnceCell::const_new();

/// One stand-in CSV API per test binary; `HQ_URL_ACTBLUE_API` points at it. Each test uses its own client id.
async fn standin() -> &'static StandIn {
    STANDIN
        .get_or_init(|| async {
            let s = StandIn::new();
            let base = s.serve_local();
            std::env::set_var("HQ_URL_ACTBLUE_API", &base);
            s
        })
        .await
}

async fn app() -> TestApp {
    let app = hq_devkit::test::app(vec![hq_actblue::module()]).await;
    // Tests poll the stand-in without waiting and chain backfill months at once.
    app.state.settings.set("actblue.poll_ms", &1u64, None).await.unwrap();
    app.state.settings.set("actblue.backfill_gap_ms", &0u64, None).await.unwrap();
    app
}

async fn upload_and_import(app: &TestApp, name: &str, csv: &str) -> (Value, Value) {
    let r = app
        .as_role(Role::Staff)
        .upload("/api/files", name, "text/csv", csv.as_bytes(), Some("import"))
        .await;
    assert_eq!(r.status, 200, "{}", r.text());
    let file_id = r.json()["id"].as_str().unwrap().to_string();
    let (st, preview) = app
        .as_role(Role::Staff)
        .post("/api/actblue/uploads/preview", json!({ "file_id": file_id }))
        .await;
    assert_eq!(st, 200, "{preview}");
    let (st, started) = app
        .as_role(Role::Staff)
        .post("/api/actblue/uploads/import", json!({ "file_id": file_id }))
        .await;
    assert_eq!(st, 200, "{started}");
    app.run_jobs().await;
    let id = started["import_id"].as_str().unwrap();
    let (_, detail) = app.as_role(Role::Staff).get(&format!("/api/actblue/imports/{id}")).await;
    (preview, detail)
}

async fn hook(app: &TestApp, path: &str, user: &str, pass: &str, body: &str) -> (u16, Value) {
    let auth = base64::engine::general_purpose::STANDARD.encode(format!("{user}:{pass}"));
    let req = Request::builder()
        .method(Method::POST)
        .uri(path)
        .header(header::CONTENT_TYPE, "application/json")
        .header(header::AUTHORIZATION, format!("Basic {auth}"))
        .body(Body::from(body.to_string()))
        .unwrap();
    let r = app.anonymous().without_request_header().raw(req).await;
    (r.status.as_u16(), r.json())
}

async fn webhook_creds(app: &TestApp) -> (String, String) {
    let (st, b) = app.as_role(Role::Admin).post("/api/actblue/connection/webhook", json!({})).await;
    assert_eq!(st, 200, "{b}");
    (b["username"].as_str().unwrap().into(), b["password"].as_str().unwrap().into())
}

/// The columns every path carries, for comparing the same gift arriving different ways.
const SHARED: &str = "lineitem_id, receipt_id, paid_at, local_date, amount_cents, fee_cents, kind, recurring,
    recurring_period, recurring_duration, recurrence_number, recurring_amount_cents, first_name, last_name, email, phone,
    addr1, city, state, zip, country, occupation, employer, refcode, refcode2, form_name, form_kind, form_owner, recipient,
    entity_id, ab_test_name, ab_test_variation, is_express, express_signup, is_mobile, text_opt_in, status, refunded_at,
    refund_cents";

fn snapshot(app: &TestApp) -> Value {
    let c = app.conn();
    let gifts = db::rows(&c, &format!("SELECT {SHARED} FROM ab_contributions ORDER BY lineitem_id"), []).unwrap();
    let donors = db::rows(
        &c,
        "SELECT match_key, email, first_name, last_name, zip, gift_count, total_cents, largest_cents, refund_cents,
           first_gift_at, last_gift_at, recurring_active, recurring_cents, first_refcode, last_refcode
         FROM ab_donors ORDER BY match_key",
        [],
    )
    .unwrap();
    let recurring = db::rows(
        &c,
        "SELECT id, started_at, amount_cents, period, duration, charges, last_charge_at, status, cancelled_at,
           cancel_reason, form_name, refcode FROM ab_recurring ORDER BY id",
        [],
    )
    .unwrap();
    let forms = db::rows(&c, "SELECT name, kind, first_seen FROM ab_forms ORDER BY name", []).unwrap();
    json!({ "gifts": gifts, "donors": donors, "recurring": recurring, "forms": forms })
}

// ---------------------------------------------------------------------------------------------------------------

#[tokio::test]
async fn every_route_needs_sign_in_and_the_right_role() {
    let app = app().await;
    let reads = [
        "/api/actblue/status",
        "/api/actblue/imports",
        "/api/actblue/imports/imp_x",
        "/api/actblue/imports/imp_x/skipped.csv",
        "/api/actblue/webhooks",
        "/api/actblue/check",
        "/api/actblue/connection",
    ];
    for p in reads {
        let (st, _) = app.anonymous().get(p).await;
        assert_eq!(st, 401, "{p} signed out");
        let (st, b) = app.as_role(Role::Viewer).get(p).await;
        assert_eq!(st, 403, "{p} as viewer: {b}");
        let (st, _) = app.as_role(Role::Candidate).get(p).await;
        assert_eq!(st, 403, "{p} as candidate");
    }
    let writes = [
        ("/api/actblue/uploads/preview", json!({ "file_id": "fil_x" })),
        ("/api/actblue/uploads/import", json!({ "file_id": "fil_x" })),
        ("/api/actblue/sync", json!({})),
        ("/api/actblue/backfill", json!({ "from": "2026-01-01" })),
        ("/api/actblue/webhooks/abw_x/retry", json!({})),
        ("/api/actblue/imports/imp_x/stop", json!({})),
        ("/api/actblue/connection/api", json!({ "client_id": "a", "client_secret": "b" })),
        ("/api/actblue/connection/api/test", json!({})),
        ("/api/actblue/connection/webhook", json!({})),
    ];
    for (p, b) in &writes {
        let (st, _) = app.anonymous().post(p, b.clone()).await;
        assert_eq!(st, 401, "{p} signed out");
        let (st, _) = app.as_role(Role::Viewer).post(p, b.clone()).await;
        assert_eq!(st, 403, "{p} as viewer");
        let (st, _) = app.as_role(Role::Candidate).post(p, b.clone()).await;
        assert_eq!(st, 403, "{p} as candidate");
    }
    // Staff use the data page but cannot change the connection.
    let (st, _) = app.as_role(Role::Staff).get("/api/actblue/status").await;
    assert_eq!(st, 200);
    let (st, _) = app.as_role(Role::Staff).get("/api/actblue/connection").await;
    assert_eq!(st, 403);
    let (st, _) = app.as_role(Role::Staff).post("/api/actblue/connection/webhook", json!({})).await;
    assert_eq!(st, 403);
    let (st, _) = app.as_role(Role::Staff).patch("/api/actblue/settings", json!({ "auto_sync": false })).await;
    assert_eq!(st, 403);
    // Without the request header, changes are refused.
    let (st, _) = app.as_role(Role::Admin).without_request_header().post("/api/actblue/connection/webhook", json!({})).await;
    assert_eq!(st, 403);
}

#[tokio::test]
async fn upload_previews_imports_and_is_idempotent() {
    let app = app().await;
    let mut csv_gifts = gifts();
    // Two rows a person must be told about.
    let mut bad = FakeGift::new("", "AB9", "2026-12-01 10:00:00", "5.00", "No", "Id");
    bad.lineitem = String::new();
    let mut bad2 = FakeGift::new("900099", "AB99", "someday", "5.00", "Bad", "Date");
    bad2.date = "someday".into();
    csv_gifts.push(bad);
    csv_gifts.push(bad2);
    let csv = standin::paid_csv(&csv_gifts);
    let mut events = app.state.bus.subscribe();
    let (preview, detail) = upload_and_import(&app, "contributions.csv", &csv).await;
    assert_eq!(preview["kind"], "contributions");
    assert_eq!(preview["rows"], 8);
    assert_eq!(preview["ok_rows"], 6);
    assert_eq!(preview["skipped_rows"], 2);
    assert_eq!(preview["already_here"], 0);
    assert_eq!(preview["columns"].as_array().unwrap().len(), 101);
    assert_eq!(preview["sample"][0]["name"], "Avery Sample");
    assert!(preview["columns"]
        .as_array()
        .unwrap()
        .iter()
        .any(|c| c["header"] == "Donor US Passport Number" && c["status"] == "never"));
    let imp = &detail["import"];
    assert_eq!(imp["status"], "done", "{detail}");
    assert_eq!(imp["rows_new"], 6);
    assert_eq!(imp["rows_skipped"], 2);
    assert_eq!(imp["kind_label"], "File upload");
    assert_eq!(detail["skip_reasons"].as_array().unwrap().len(), 2);

    // Events carry ids only.
    let mut saw_new = false;
    while let Ok(e) = events.try_recv() {
        if e.topic == "actblue.contribution.new" {
            saw_new = true;
            let s = e.data.to_string();
            assert!(!s.contains("Avery") && !s.contains("example.com"), "{s}");
            assert_eq!(e.data["count"], 6);
        }
    }
    assert!(saw_new);

    // Rows, donors, recurring, forms.
    let c = app.conn();
    let n: i64 = db::one(&c, "SELECT COUNT(*) FROM ab_contributions", []).unwrap();
    assert_eq!(n, 6);
    let g = db::row(&c, "SELECT * FROM ab_contributions WHERE lineitem_id = '900001'", []).unwrap().unwrap();
    assert_eq!(g["paid_at"], "2026-12-01T14:30:00Z");
    assert_eq!(g["local_date"], "2026-12-01");
    assert_eq!(g["amount_cents"], 2500);
    assert_eq!(g["fee_cents"], 99);
    assert_eq!(g["source"], "csv");
    assert!(!g["raw"].to_string().contains("Passport"));
    // A gift late on Dec 3 Eastern is Dec 4 in UTC but Dec 3 locally.
    let g = db::row(&c, "SELECT paid_at, local_date FROM ab_contributions WHERE lineitem_id = '900006'", []).unwrap().unwrap();
    assert_eq!(g["paid_at"], "2026-12-04T04:59:59Z");
    assert_eq!(g["local_date"], "2026-12-03");
    // Avery gave twice (one later refunded only in the refunds file, not here): one donor.
    let d = db::row(&c, "SELECT * FROM ab_donors WHERE match_key = 'avery.sample@example.com'", []).unwrap().unwrap();
    assert_eq!(d["gift_count"], 2);
    assert_eq!(d["total_cents"], 12500);
    assert_eq!(d["largest_cents"], 10000);
    let r = db::row(&c, "SELECT * FROM ab_recurring WHERE id = 'AB1003'", []).unwrap().unwrap();
    assert_eq!(r["charges"], 2);
    assert_eq!(r["status"], "active");
    assert_eq!(r["amount_cents"], 1000);
    let casey = db::row(&c, "SELECT recurring_active, recurring_cents FROM ab_donors WHERE match_key = 'casey.placeholder@example.com'", []).unwrap().unwrap();
    assert_eq!(casey["recurring_active"], 1);
    assert_eq!(casey["recurring_cents"], 1000);
    let forms: i64 = db::one(&c, "SELECT COUNT(*) FROM ab_forms", []).unwrap();
    assert_eq!(forms, 1);
    drop(c);

    // The skipped rows download, with no personal details and no formulas.
    let id = imp["id"].as_str().unwrap();
    let r = app.as_role(Role::Staff).send(Method::GET, &format!("/api/actblue/imports/{id}/skipped.csv"), None).await;
    assert_eq!(r.status, 200);
    assert!(r.header("content-type").unwrap().starts_with("text/csv"));
    let text = r.text();
    assert!(text.contains("Why it was skipped"));
    assert!(text.contains("no Lineitem ID"));
    assert!(text.contains("900099"));
    assert!(!text.contains("example.com"));

    // The same file again: nothing new, nothing doubled.
    let (preview, detail) = upload_and_import(&app, "contributions.csv", &csv).await;
    assert_eq!(preview["already_here"], 6);
    assert_eq!(detail["import"]["rows_new"], 0);
    assert_eq!(detail["import"]["rows_updated"], 0);
    assert_eq!(detail["import"]["rows_unchanged"], 6);
    let n: i64 = db::one(&app.conn(), "SELECT COUNT(*) FROM ab_contributions", []).unwrap();
    assert_eq!(n, 6);

    // The refunds file marks the refund; totals are net of it.
    let (_, detail) = upload_and_import(&app, "refunds.csv", &standin::refunded_csv(&gifts())).await;
    assert_eq!(detail["import"]["rows_updated"], 1, "{detail}");
    let c = app.conn();
    let g = db::row(&c, "SELECT status, refunded_at, refund_cents FROM ab_contributions WHERE lineitem_id = '900005'", []).unwrap().unwrap();
    assert_eq!(g["status"], "refunded");
    assert_eq!(g["refunded_at"], "2026-07-06T14:00:00Z");
    assert_eq!(g["refund_cents"], 10000);
    let d = db::row(&c, "SELECT gift_count, total_cents, refund_cents FROM ab_donors WHERE match_key = 'avery.sample@example.com'", []).unwrap().unwrap();
    assert_eq!(d["total_cents"], 2500);
    assert_eq!(d["refund_cents"], 10000);
    assert_eq!(d["gift_count"], 1);
    // The data page counts people who gave as the Donors page does: not someone given back in full.
    c.execute("UPDATE ab_donors SET total_cents = 0 WHERE match_key = 'avery.sample@example.com'", []).unwrap();
    let all = db::one::<i64>(&c, "SELECT COUNT(*) FROM ab_donors", []).unwrap();
    let (_, st) = app.as_role(Role::Staff).get("/api/actblue/status").await;
    assert_eq!(st["totals"]["donors"], all - 1, "{st}");
    c.execute("UPDATE ab_donors SET total_cents = 2500 WHERE match_key = 'avery.sample@example.com'", []).unwrap();
    drop(c);
    // An older paid file does not undo the refund.
    upload_and_import(&app, "contributions.csv", &csv).await;
    let st: String = db::one(&app.conn(), "SELECT status FROM ab_contributions WHERE lineitem_id = '900005'", []).unwrap();
    assert_eq!(st, "refunded");

    // The cancellations file.
    let (preview, detail) = upload_and_import(&app, "cancelled.csv", &standin::cancelled_csv(&cancels())).await;
    assert_eq!(preview["kind"], "cancellations");
    assert_eq!(detail["import"]["rows_updated"], 1);
    let r = db::row(&app.conn(), "SELECT status, cancelled_at, cancel_reason FROM ab_recurring WHERE id = 'AB1003'", []).unwrap().unwrap();
    assert_eq!(r["status"], "cancelled");
    assert_eq!(r["cancelled_at"], "2026-12-05T15:00:00Z");
    assert_eq!(r["cancel_reason"], "I only wanted to donate once.");

    // History lists all five imports, newest first.
    let (_, list) = app.as_role(Role::Staff).get("/api/actblue/imports?limit=2").await;
    assert_eq!(list["total"], 5);
    assert_eq!(list["items"].as_array().unwrap().len(), 2);
    assert_eq!(list["next"], "2");
    let (_, list) = app.as_role(Role::Staff).get("/api/actblue/imports?limit=10&cursor=2").await;
    assert_eq!(list["items"].as_array().unwrap().len(), 3);
}

#[tokio::test]
async fn uploads_are_private_to_their_owner_and_must_be_actblue_files() {
    let app = app().await;
    let csv = standin::paid_csv(&gifts());
    let r = app.as_role(Role::Admin).upload("/api/files", "a.csv", "text/csv", csv.as_bytes(), Some("import")).await;
    let admin_file = r.json()["id"].as_str().unwrap().to_string();
    // Staff cannot read an admin's upload through this module.
    let (st, _) = app.as_role(Role::Staff).post("/api/actblue/uploads/preview", json!({ "file_id": admin_file })).await;
    assert_eq!(st, 404);
    // A receipt picture is not an import.
    let r = app.as_role(Role::Staff).upload("/api/files", "r.csv", "text/csv", csv.as_bytes(), Some("receipt")).await;
    let receipt = r.json()["id"].as_str().unwrap().to_string();
    let (st, _) = app.as_role(Role::Staff).post("/api/actblue/uploads/preview", json!({ "file_id": receipt })).await;
    assert_eq!(st, 404);
    // Not an ActBlue file: a plain reason.
    let r = app.as_role(Role::Staff).upload("/api/files", "x.csv", "text/csv", b"name,amount\nA,1\n", Some("import")).await;
    let other = r.json()["id"].as_str().unwrap().to_string();
    let (st, b) = app.as_role(Role::Staff).post("/api/actblue/uploads/preview", json!({ "file_id": other })).await;
    assert_eq!(st, 422);
    assert!(b["error"]["message"].as_str().unwrap().contains("Downloads page"));
    let (st, _) = app.as_role(Role::Staff).post("/api/actblue/uploads/import", json!({ "file_id": other })).await;
    assert_eq!(st, 422);
    // Odd ids are simply not found.
    let (st, _) = app.as_role(Role::Staff).post("/api/actblue/uploads/preview", json!({ "file_id": "../../secret.key" })).await;
    assert_eq!(st, 404);
}

#[tokio::test]
async fn webhooks_verify_store_and_process() {
    let app = app().await;
    let g = gifts();
    let body = g[0].webhook(false).to_string();
    // Not set up yet: refused.
    let (st, _) = hook(&app, "/hooks/actblue", "x", "y", &body).await;
    assert_eq!(st, 401);
    let (user, pass) = webhook_creds(&app).await;
    // The card never shows the password again, and no secret is in its reply.
    let (_, conn) = app.as_role(Role::Admin).get("/api/actblue/connection").await;
    assert_eq!(conn["webhook"]["configured"], true);
    assert_eq!(conn["webhook"]["username"], user.as_str());
    assert!(!conn.to_string().contains(&pass));
    let (_, st_body) = app.as_role(Role::Staff).get("/api/actblue/status").await;
    assert!(!st_body.to_string().contains(&pass));
    // Wrong password, no header: 401 and nothing stored.
    let (st, _) = hook(&app, "/hooks/actblue", &user, "wrong", &body).await;
    assert_eq!(st, 401);
    let req = Request::builder().method(Method::POST).uri("/hooks/actblue").body(Body::from(body.clone())).unwrap();
    assert_eq!(app.anonymous().raw(req).await.status, 401);
    let n: i64 = db::one(&app.conn(), "SELECT COUNT(*) FROM ab_webhook_events", []).unwrap();
    assert_eq!(n, 0);

    // A donation.
    let (st, _) = hook(&app, "/hooks/actblue", &user, &pass, &body).await;
    assert_eq!(st, 200);
    app.run_jobs().await;
    let c = app.conn();
    let row = db::row(&c, "SELECT source, amount_cents, fee_cents, refcode, webhook_event_id FROM ab_contributions WHERE lineitem_id = '900001'", []).unwrap().unwrap();
    assert_eq!(row["source"], "webhook");
    assert_eq!(row["amount_cents"], 2500);
    assert_eq!(row["fee_cents"], 99);
    assert_eq!(row["refcode"], "ig_bio");
    let ev = db::row(&c, "SELECT kind, status, result, lineitem_ids, amount_cents FROM ab_webhook_events", []).unwrap().unwrap();
    assert_eq!(ev["kind"], "contribution");
    assert_eq!(ev["status"], "done");
    assert_eq!(ev["result"], "new");
    assert_eq!(ev["lineitem_ids"], "900001");
    drop(c);
    // ActBlue retries: the same delivery again changes nothing.
    hook(&app, "/hooks/actblue", &user, &pass, &body).await;
    app.run_jobs().await;
    let n: i64 = db::one(&app.conn(), "SELECT COUNT(*) FROM ab_contributions", []).unwrap();
    assert_eq!(n, 1);
    let r: String = db::one(&app.conn(), "SELECT result FROM ab_webhook_events ORDER BY received_at DESC, id DESC LIMIT 1", []).unwrap();
    assert_eq!(r, "unchanged");

    // A refund (to the refunds address) and a cancellation (to the main address).
    let mut refunded = g[0].clone();
    refunded.refund_date = Some("2026-12-02 11:00:00".into());
    let (st, _) = hook(&app, "/hooks/actblue/refunds", &user, &pass, &refunded.webhook(true).to_string()).await;
    assert_eq!(st, 200);
    for x in [&g[2], &g[3]] {
        hook(&app, "/hooks/actblue/contributions", &user, &pass, &x.webhook(false).to_string()).await;
    }
    hook(&app, "/hooks/actblue", &user, &pass, &cancels()[0].webhook().to_string()).await;
    app.run_jobs().await;
    let c = app.conn();
    let s: String = db::one(&c, "SELECT status FROM ab_contributions WHERE lineitem_id = '900001'", []).unwrap();
    assert_eq!(s, "refunded");
    let r = db::row(&c, "SELECT status, charges FROM ab_recurring WHERE id = 'AB1003'", []).unwrap().unwrap();
    assert_eq!(r["status"], "cancelled");
    assert_eq!(r["charges"], 2);
    drop(c);

    // A declined card and a body that is not JSON: 200 (ActBlue would not retry a 4xx) and flagged.
    let mut declined = g[1].webhook(false);
    declined["contribution"]["status"] = json!("declined");
    let (st, _) = hook(&app, "/hooks/actblue", &user, &pass, &declined.to_string()).await;
    assert_eq!(st, 200);
    let (st, _) = hook(&app, "/hooks/actblue", &user, &pass, "this is not json").await;
    assert_eq!(st, 200);
    let (st, _) = hook(&app, "/hooks/actblue/nonsense", &user, &pass, &body).await;
    assert_eq!(st, 404);
    app.run_jobs().await;
    let n: i64 = db::one(&app.conn(), "SELECT COUNT(*) FROM ab_contributions WHERE lineitem_id = '900002'", []).unwrap();
    assert_eq!(n, 0);
    let (_, list) = app.as_role(Role::Staff).get("/api/actblue/webhooks").await;
    let items = list["items"].as_array().unwrap();
    assert!(items.iter().any(|i| i["status"] == "failed" && i["error"] == "The delivery was not JSON."));
    assert!(items.iter().any(|i| i["result"] == "skipped" && i["error"].as_str().unwrap_or("").contains("declined")));
    // The list never carries the payload (names, emails).
    assert!(!list.to_string().contains("example.com"));
    // Retry runs a delivery again.
    let failed = items.iter().find(|i| i["status"] == "failed").unwrap()["id"].as_str().unwrap().to_string();
    let (st, b) = app.as_role(Role::Staff).post(&format!("/api/actblue/webhooks/{failed}/retry"), json!({})).await;
    assert_eq!(st, 200);
    assert_eq!(b["status"], "failed");

    // A new password replaces the old one; turning webhooks off refuses everything.
    let (_, pass2) = webhook_creds(&app).await;
    let (st, _) = hook(&app, "/hooks/actblue", &user, &pass, &body).await;
    assert_eq!(st, 401);
    let (_, conn) = app.as_role(Role::Admin).get("/api/actblue/connection").await;
    let user2 = conn["webhook"]["username"].as_str().unwrap().to_string();
    let (st, _) = hook(&app, "/hooks/actblue", &user2, &pass2, &body).await;
    assert_eq!(st, 200);
    let (st, _) = app.as_role(Role::Admin).delete("/api/actblue/connection/webhook").await;
    assert_eq!(st, 200);
    let (st, _) = hook(&app, "/hooks/actblue", &user2, &pass2, &body).await;
    assert_eq!(st, 401);
}

#[tokio::test]
async fn csv_api_connects_syncs_and_backfills() {
    let s = standin().await;
    s.set_client("good-client-1", Dataset { secret: "s3cret".into(), gifts: gifts(), cancels: cancels(), slow: false });
    let app = app().await;
    // Wrong secret: refused with a plain reason and nothing saved.
    let (st, b) = app
        .as_role(Role::Admin)
        .post("/api/actblue/connection/api", json!({ "client_id": "good-client-1", "client_secret": "nope" }))
        .await;
    assert_eq!(st, 422, "{b}");
    assert!(b["error"]["message"].as_str().unwrap().contains("did not accept"));
    assert!(!app.state.secrets.has(hq_actblue::jobs::SECRET_ID).await.unwrap());
    let (st, _) = app.as_role(Role::Staff).post("/api/actblue/sync", json!({})).await;
    assert_eq!(st, 422);
    // Right secret: saved, tested, first sync queued.
    let (st, b) = app
        .as_role(Role::Admin)
        .post("/api/actblue/connection/api", json!({ "client_id": "good-client-1", "client_secret": "s3cret" }))
        .await;
    assert_eq!(st, 200, "{b}");
    let (_, conn) = app.as_role(Role::Admin).get("/api/actblue/connection").await;
    assert_eq!(conn["api"]["connected"], true);
    assert_eq!(conn["api"]["client_id_hint"], "ends in nt-1");
    assert!(!conn.to_string().contains("s3cret"));
    let (st, t) = app.as_role(Role::Admin).post("/api/actblue/connection/api/test", json!({})).await;
    assert_eq!(st, 200);
    assert_eq!(t["ok"], true);

    app.run_jobs().await;
    // The first sync covers the last 30 days: the two December gifts and the November charge.
    let reqs = s.requests_for("good-client-1");
    assert_eq!(reqs.len(), 3, "{reqs:?}");
    assert!(reqs.iter().any(|r| r.0 == "paid_contributions"));
    let c = app.conn();
    let src: Vec<Value> = db::rows(&c, "SELECT lineitem_id, source FROM ab_contributions ORDER BY lineitem_id", []).unwrap();
    assert!(src.iter().all(|r| r["source"] == "api"));
    drop(c);
    let (_, status) = app.as_role(Role::Staff).get("/api/actblue/status").await;
    assert_eq!(status["api"]["connected"], true);
    assert!(status["api"]["last_ok_at"].is_string(), "{status}");
    assert!(status["api"]["last_error"].is_null());

    // A backfill from July walks month by month and brings in the rest.
    let (st, b) = app.as_role(Role::Staff).post("/api/actblue/backfill", json!({ "from": "2026-07-01" })).await;
    assert_eq!(st, 200, "{b}");
    let (st, _) = app.as_role(Role::Staff).post("/api/actblue/backfill", json!({ "from": "2026-07-01" })).await;
    assert_eq!(st, 409, "one history load at a time");
    app.run_jobs().await;
    let imp = b["import_id"].as_str().unwrap();
    let (_, d) = app.as_role(Role::Staff).get(&format!("/api/actblue/imports/{imp}")).await;
    assert_eq!(d["import"]["status"], "done", "{d}");
    assert_eq!(d["import"]["kind_label"], "History load");
    let n: i64 = db::one(&app.conn(), "SELECT COUNT(*) FROM ab_contributions", []).unwrap();
    assert_eq!(n, 6);
    let windows: Vec<(String, String, String)> = s.requests_for("good-client-1").into_iter().skip(3).collect();
    assert!(windows.iter().any(|w| w.0 == "paid_contributions" && w.1 == "2026-07-01" && w.2 == "2026-08-01"), "{windows:?}");
    assert!(windows.iter().all(|w| w.1 < w.2));
    let st: String = db::one(&app.conn(), "SELECT status FROM ab_contributions WHERE lineitem_id = '900005'", []).unwrap();
    assert_eq!(st, "refunded");
    let st: String = db::one(&app.conn(), "SELECT status FROM ab_recurring WHERE id = 'AB1003'", []).unwrap();
    assert_eq!(st, "cancelled");

    // Bad dates are refused plainly.
    let (st, _) = app.as_role(Role::Staff).post("/api/actblue/backfill", json!({ "from": "3000-01-01" })).await;
    assert_eq!(st, 422);
    let (st, _) = app.as_role(Role::Staff).post("/api/actblue/backfill", json!({ "from": "July" })).await;
    assert_eq!(st, 422);

    // Disconnect removes the secrets.
    let (st, _) = app.as_role(Role::Admin).delete("/api/actblue/connection/api").await;
    assert_eq!(st, 200);
    assert!(!app.state.secrets.has(hq_actblue::jobs::SECRET_KEY).await.unwrap());
}

#[tokio::test]
async fn csv_api_slow_down_and_revoked_credentials() {
    let s = standin().await;
    s.set_client("slow-client", Dataset { secret: "pw".into(), slow: true, ..Default::default() });
    let app = app().await;
    let (st, _) = app
        .as_role(Role::Owner)
        .post("/api/actblue/connection/api", json!({ "client_id": "slow-client", "client_secret": "pw" }))
        .await;
    assert_eq!(st, 200);
    app.run_jobs().await;
    let (_, status) = app.as_role(Role::Staff).get("/api/actblue/status").await;
    assert!(status["api"]["paused_until"].is_string(), "{status}");
    assert!(status["api"]["last_error"].as_str().unwrap().contains("slow down"));
    let (st, _) = app.as_role(Role::Staff).post("/api/actblue/sync", json!({})).await;
    assert_eq!(st, 429);

    // A credential ActBlue stops accepting: one bell notice for owners and admins, not one every 15 minutes.
    s.set_client("revoked-client", Dataset { secret: "pw".into(), ..Default::default() });
    let app = self::app().await;
    let (st, body) = app.as_role(Role::Owner)
        .post("/api/actblue/connection/api", json!({ "client_id": "revoked-client", "client_secret": "pw" }))
        .await;
    assert_eq!(st, 200, "{body}");
    s.set_client("revoked-client", Dataset { secret: "changed".into(), ..Default::default() });
    app.run_jobs().await;
    app.state.jobs.enqueue("actblue.sync", json!({})).await.unwrap();
    app.run_jobs().await;
    let n: i64 = db::one(&app.conn(), "SELECT COUNT(*) FROM notifications WHERE kind = 'problem'", []).unwrap();
    assert_eq!(n, 2, "one each for the owner and the admin");
    let (_, status) = app.as_role(Role::Staff).get("/api/actblue/status").await;
    assert!(status["api"]["last_error"].as_str().unwrap().contains("did not accept"));
    let failed: i64 = db::one(&app.conn(), "SELECT COUNT(*) FROM ab_imports WHERE status = 'failed'", []).unwrap();
    assert!(failed >= 1);
}

#[tokio::test]
async fn the_same_gifts_through_all_three_paths_give_the_same_rows() {
    // Path 1: uploads.
    let a = app().await;
    upload_and_import(&a, "paid.csv", &standin::paid_csv(&gifts())).await;
    upload_and_import(&a, "refunds.csv", &standin::refunded_csv(&gifts())).await;
    upload_and_import(&a, "cancelled.csv", &standin::cancelled_csv(&cancels())).await;

    // Path 2: the CSV API (a history load from July).
    let s = standin().await;
    s.set_client("same-rows-client", Dataset { secret: "pw".into(), gifts: gifts(), cancels: cancels(), slow: false });
    let b = app().await;
    let (st, body) = b
        .as_role(Role::Admin)
        .post("/api/actblue/connection/api", json!({ "client_id": "same-rows-client", "client_secret": "pw" }))
        .await;
    assert_eq!(st, 200, "{body}");
    b.run_jobs().await;
    b.as_role(Role::Staff).post("/api/actblue/backfill", json!({ "from": "2026-07-01" })).await;
    b.run_jobs().await;

    // Path 3: webhooks, in a jumbled order with a retry.
    let c = app().await;
    let (user, pass) = webhook_creds(&c).await;
    let g = gifts();
    let mut bodies: Vec<String> = g.iter().rev().map(|x| x.webhook(false).to_string()).collect();
    bodies.push(g[0].webhook(false).to_string());
    for body in &bodies {
        assert_eq!(hook(&c, "/hooks/actblue", &user, &pass, body).await.0, 200);
    }
    hook(&c, "/hooks/actblue/refunds", &user, &pass, &g[4].webhook(true).to_string()).await;
    hook(&c, "/hooks/actblue/cancellations", &user, &pass, &cancels()[0].webhook().to_string()).await;
    c.run_jobs().await;

    let (sa, sb, sc) = (snapshot(&a), snapshot(&b), snapshot(&c));
    assert_eq!(sa["gifts"].as_array().unwrap().len(), 6);
    assert_eq!(sa["gifts"], sb["gifts"], "upload vs API");
    assert_eq!(sa["gifts"], sc["gifts"], "upload vs webhooks");
    assert_eq!(sa["donors"], sb["donors"]);
    assert_eq!(sa["donors"], sc["donors"]);
    assert_eq!(sa["recurring"], sb["recurring"]);
    assert_eq!(sa["recurring"], sc["recurring"]);
    assert_eq!(sa["forms"], sb["forms"]);
    assert_eq!(sa["forms"], sc["forms"]);

    // And all three together into one app: still six gifts, the same rows.
    upload_and_import(&c, "paid.csv", &standin::paid_csv(&gifts())).await;
    upload_and_import(&c, "refunds.csv", &standin::refunded_csv(&gifts())).await;
    upload_and_import(&c, "cancelled.csv", &standin::cancelled_csv(&cancels())).await;
    assert_eq!(snapshot(&c), sa);
}

#[tokio::test]
async fn csv_wins_over_webhooks_and_donors_join_up() {
    let app = app().await;
    let (user, pass) = webhook_creds(&app).await;
    // A webhook that withheld the email (forms the campaign does not manage), then the CSV with it.
    let mut g = FakeGift::new("910001", "AB2001", "2026-12-10 10:00:00", "40.00", "Emery", "Fakename");
    g.email = None;
    hook(&app, "/hooks/actblue", &user, &pass, &g.webhook(false).to_string()).await;
    app.run_jobs().await;
    let k: String = db::one(&app.conn(), "SELECT match_key FROM ab_donors", []).unwrap();
    assert_eq!(k, "emery|fakename|06103");
    g.email = Some("emery@example.com".into());
    upload_and_import(&app, "paid.csv", &standin::paid_csv(std::slice::from_ref(&g))).await;
    let c = app.conn();
    let donors: i64 = db::one(&c, "SELECT COUNT(*) FROM ab_donors", []).unwrap();
    assert_eq!(donors, 1, "the donor took the email key instead of becoming two people");
    let k: String = db::one(&c, "SELECT match_key FROM ab_donors", []).unwrap();
    assert_eq!(k, "emery@example.com");
    drop(c);
    // A late webhook with a different refcode does not overwrite what the CSV said, but fills blanks.
    let mut late = g.clone();
    late.refcode = Some("from_webhook".into());
    let mut body = late.webhook(false);
    body["lineitems"][0]["amount"] = json!("41.00");
    hook(&app, "/hooks/actblue", &user, &pass, &body.to_string()).await;
    app.run_jobs().await;
    let row = db::row(&app.conn(), "SELECT amount_cents, refcode, source, csv_seen_at FROM ab_contributions", []).unwrap().unwrap();
    assert_eq!(row["amount_cents"], 4000);
    assert_eq!(row["refcode"], "from_webhook", "a blank in the CSV is filled by the webhook");
    assert_eq!(row["source"], "webhook");
    assert!(row["csv_seen_at"].is_string());
    // A second gift without an email by the same name and ZIP joins the donor known by email.
    let mut g2 = FakeGift::new("910002", "AB2002", "2026-12-11 10:00:00", "15.00", "Emery", "Fakename");
    g2.email = None;
    hook(&app, "/hooks/actblue", &user, &pass, &g2.webhook(false).to_string()).await;
    app.run_jobs().await;
    let d = db::row(&app.conn(), "SELECT gift_count, total_cents FROM ab_donors", []).unwrap().unwrap();
    assert_eq!(d["gift_count"], 2);
    assert_eq!(d["total_cents"], 5500);
}

#[tokio::test]
async fn tracked_links_are_attributed_and_big_gifts_ring_the_bell() {
    let app = app().await;
    // A tracked donate link, as a flow would make it.
    let link = links::create(
        &app.state,
        links::NewLink {
            kind: "donate".into(),
            url: "https://secure.actblue.com/donate/jane-doe-2026".into(),
            refcode: Some("dm_flow".into()),
            source_type: Some("flow".into()),
            source_id: Some("flw_test".into()),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    let today = chrono::Utc::now().with_timezone(&hq_actblue::model::ACTBLUE_TZ).format("%Y-%m-%d 08:00:00").to_string();
    let mut g = FakeGift::new("920001", "AB3001", &today, "600.00", "Frankie", "Madeup");
    g.refcode = Some("dm_flow".into());
    g.refcode2 = Some(format!("hq_{}", link.code));
    let (user, pass) = webhook_creds(&app).await;
    hook(&app, "/hooks/actblue", &user, &pass, &g.webhook(false).to_string()).await;
    app.run_jobs().await;
    let c = app.conn();
    let a = db::row(&c, "SELECT link_id, source_type, amount_cents FROM attributions WHERE lineitem_id = '920001'", []).unwrap().unwrap();
    assert_eq!(a["link_id"], link.id.as_str());
    assert_eq!(a["source_type"], "flow");
    assert_eq!(a["amount_cents"], 60000);
    // The bell: owners, admins, staff and the candidate; never the viewer.
    let viewer = app.user(Role::Viewer).id.clone();
    let staff = app.user(Role::Staff).id.clone();
    let to_viewer: i64 = db::one(&c, "SELECT COUNT(*) FROM notifications WHERE user_id = ?1", [&viewer]).unwrap();
    assert_eq!(to_viewer, 0);
    let to_everyone: i64 = db::one(&c, "SELECT COUNT(*) FROM notifications WHERE user_id IS NULL", []).unwrap();
    assert_eq!(to_everyone, 0);
    let title: String = db::one(&c, "SELECT title FROM notifications WHERE user_id = ?1", [&staff]).unwrap();
    assert_eq!(title, "A $600 gift from Frankie M.");
    drop(c);
    // History loaded from a file does not ring the bell.
    let old = FakeGift::new("920002", "AB3002", "2025-01-05 10:00:00", "900.00", "Gale", "Madeup");
    upload_and_import(&app, "old.csv", &standin::paid_csv(&[old])).await;
    let n: i64 = db::one(&app.conn(), "SELECT COUNT(*) FROM notifications WHERE user_id = ?1", [&staff]).unwrap();
    assert_eq!(n, 1);
    // The threshold can be changed (or switched off) by an admin.
    let (st, _) = app.as_role(Role::Admin).patch("/api/actblue/settings", json!({ "big_gift_cents": -5 })).await;
    assert_eq!(st, 422);
    let (st, _) = app.as_role(Role::Admin).patch("/api/actblue/settings", json!({ "big_gift_cents": 0, "auto_sync": false })).await;
    assert_eq!(st, 200);
    let (_, conn) = app.as_role(Role::Admin).get("/api/actblue/connection").await;
    assert_eq!(conn["big_gift_cents"], 0);
    assert_eq!(conn["api"]["auto_sync"], false);
}

#[tokio::test]
async fn data_check_and_injection_attempts() {
    let app = app().await;
    let mut list = gifts();
    // The same name in another town with another email: a possible duplicate.
    let mut twin = FakeGift::new("930001", "AB4001", "2026-12-04 10:00:00", "20.00", "Blake", "Example");
    twin.email = Some("blake.other@example.com".into());
    twin.zip = "10001".into();
    list.push(twin);
    upload_and_import(&app, "paid.csv", &standin::paid_csv(&list)).await;
    let (st, chk) = app.as_role(Role::Staff).get("/api/actblue/check").await;
    assert_eq!(st, 200);
    // Gifts without a ref code: Casey's are tagged, so Avery's July gift, Drew's and the twin's.
    assert_eq!(chk["no_refcode"]["count"], 3, "{chk}");
    assert_eq!(chk["duplicate_groups"], 1);
    assert_eq!(chk["duplicates"][0].as_array().unwrap().len(), 2);
    assert_eq!(chk["duplicates"][0][0]["last_name"], "Example");

    for q in [
        "/api/actblue/imports?kind=csv_upload'%20OR%201=1--",
        "/api/actblue/imports?cursor=1;DROP%20TABLE%20ab_contributions",
        "/api/actblue/imports?limit=-1",
        "/api/actblue/imports/imp_x'%20OR%20'1'='1",
        "/api/actblue/imports/'%3B%20DROP%20TABLE%20ab_imports%3B--/skipped.csv",
        "/api/actblue/webhooks?limit=99999",
    ] {
        let (st, b) = app.as_role(Role::Staff).get(q).await;
        assert!(st == 200 || st == 404 || st == 400, "{q}: {st} {b}");
    }
    let n: i64 = db::one(&app.conn(), "SELECT COUNT(*) FROM ab_contributions", []).unwrap();
    assert_eq!(n, 7);
    // Stopping an import that already finished is refused; unknown ones are not found.
    let (_, l) = app.as_role(Role::Staff).get("/api/actblue/imports").await;
    let id = l["items"][0]["id"].as_str().unwrap();
    let (st, _) = app.as_role(Role::Staff).post(&format!("/api/actblue/imports/{id}/stop"), json!({})).await;
    assert_eq!(st, 409);
    let (st, _) = app.as_role(Role::Staff).post("/api/actblue/imports/imp_nope/stop", json!({})).await;
    assert_eq!(st, 404);
}
