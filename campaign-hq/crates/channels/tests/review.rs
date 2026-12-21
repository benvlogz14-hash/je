//! API tests for the App Review kit: the legal pages and their contact details, the team's Data requests tool (and
//! that a deletion reaches every table that holds the person), the "Getting approved" checklist and the daily
//! clean-up of raw webhook copies.

use axum::http::Method;
use hq_core::prelude::*;
use hq_devkit::test::TestApp;

async fn app() -> TestApp {
    hq_devkit::test::app_with(vec![hq_channels::module()], |cfg| cfg.public_url = Some("https://hq.example.org".into())).await
}

async fn page(app: &TestApp, path: &str) -> (u16, String) {
    let r = app.anonymous().send(Method::GET, path, None).await;
    (r.status.as_u16(), r.text())
}

#[tokio::test]
async fn legal_details_need_settings_rights_and_fill_the_pages() {
    let app = app().await;
    for role in [Role::Viewer, Role::Staff] {
        let (st, _) = app.as_role(role).get("/api/channels/legal").await;
        assert_eq!(st, 403);
        let (st, _) = app.as_role(role).post("/api/channels/legal", json!({ "contact_email": "a@b.org" })).await;
        assert_eq!(st, 403);
    }
    let owner = app.as_role(Role::Owner);
    let (st, v) = owner.get("/api/channels/legal").await;
    assert_eq!(st, 200, "{v}");
    assert_eq!(v["filled"], false);
    assert_eq!(v["urls"]["privacy"], "https://hq.example.org/legal/privacy");

    let (st, e) = owner.post("/api/channels/legal", json!({ "contact_email": "not an email" })).await;
    assert_eq!(st, 422, "{e}");

    let (st, v) = owner
        .post("/api/channels/legal", json!({ "contact_email": "info@janedoeforsenate.org", "mailing_address": "PO Box 12\n<i>Hartford</i>, CT 06101" }))
        .await;
    assert_eq!(st, 200, "{v}");
    assert_eq!(v["filled"], true);
    assert!(v["updated_at"].is_string());

    for (path, words) in [
        ("/legal/privacy", "What we keep"),
        ("/legal/terms", "Stopping messages"),
        ("/legal/data-deletion", "What we have to keep"),
    ] {
        let (st, html) = page(&app, path).await;
        assert_eq!(st, 200, "{path}");
        assert!(html.contains(words), "{path}");
        assert!(html.contains("mailto:info@janedoeforsenate.org"), "{path}");
        assert!(html.contains("&lt;i&gt;Hartford&lt;/i&gt;"), "{path} escapes the address");
        assert!(!html.contains("<i>Hartford"), "{path}");
        assert!(!html.contains('\u{2014}'), "{path} has no long dashes");
        let r = app.anonymous().send(Method::GET, path, None).await;
        let csp = r.header("content-security-policy").unwrap_or_default();
        assert!(csp.contains("style-src 'unsafe-inline'") && csp.contains("default-src 'none'"), "{csp}");
    }
    // Without an AI key the policy says no AI reads messages.
    let (_, html) = page(&app, "/legal/privacy").await;
    assert!(html.contains("We do not currently use AI services"));
    app.state.secrets.set("ai.anthropic_key", "sk-sample").await.unwrap();
    let (_, html) = page(&app, "/legal/privacy").await;
    assert!(html.contains("Anthropic"));
}

#[tokio::test]
async fn a_data_request_removes_the_person_everywhere_but_keeps_gift_records() {
    let app = app().await;
    let staff = app.as_role(Role::Staff);
    let (_, ov) = staff.get("/api/channels/simulator").await;
    let post = ov["posts"][0]["external_id"].as_str().unwrap().to_string();
    let (st, r) = staff.post("/api/channels/simulator/comment", json!({ "supporter": "sim_u3", "post": post, "text": "Count me in" })).await;
    assert_eq!(st, 200, "{r}");
    let (st, r) = staff.post("/api/channels/simulator/message", json!({ "supporter": "sim_u3", "text": "My email is sam@example.org" })).await;
    assert_eq!(st, 200, "{r}");
    app.run_jobs().await;
    let (_, th) = staff.get("/api/channels/simulator/thread?supporter=sim_u3").await;
    let cid = th["contact_id"].as_str().unwrap().to_string();
    let ext: String = app.conn().query_row("SELECT external_id FROM msg_contacts WHERE id = ?1", [&cid], |r| r.get(0)).unwrap();
    {
        let c = app.conn();
        let now = time::now();
        c.execute("INSERT INTO links (id, code, url, contact_id, created_at) VALUES ('lnk_t', 'abc123', 'https://example.org', ?1, ?2)", params![cid, now]).unwrap();
        c.execute("INSERT INTO link_clicks (id, link_id, at, contact_id, ua, ip_hash) VALUES ('lc_t', 'lnk_t', ?2, ?1, 'Phone', 'h')", params![cid, now]).unwrap();
        c.execute("INSERT INTO attributions (lineitem_id, link_id, contact_id, amount_cents, at) VALUES ('li_t', 'lnk_t', ?1, 2500, ?2)", params![cid, now]).unwrap();
        c.execute("INSERT INTO msg_webhook_events (id, source, payload, status, received_at) VALUES ('wh_t', 'meta', ?1, 'done', ?2)", params![json!({ "sender": { "id": ext } }).to_string(), now]).unwrap();
    }

    // Only people who manage settings can look people up or delete them.
    for role in [Role::Viewer, Role::Staff] {
        let (st, _) = app.as_role(role).get("/api/channels/data-requests?q=Marcus").await;
        assert_eq!(st, 403);
        let (st, _) = app.as_role(role).post("/api/channels/data-requests", json!({ "contact_id": cid })).await;
        assert_eq!(st, 403);
    }
    let owner = app.as_role(Role::Owner);
    let (st, found) = owner.get("/api/channels/data-requests?q=Marcus").await;
    assert_eq!(st, 200, "{found}");
    let people = found["people"].as_array().unwrap();
    assert!(people.iter().any(|p| p["id"] == cid.as_str()), "{found}");
    let (_, none) = owner.get("/api/channels/data-requests?q=%25").await;
    assert!(none["people"].as_array().unwrap().is_empty(), "a % is not a wildcard");

    let (st, done) = owner.post("/api/channels/data-requests", json!({ "contact_id": cid })).await;
    assert_eq!(st, 200, "{done}");
    let code = done["code"].as_str().unwrap().to_string();
    assert!(done["summary"].as_str().unwrap().contains("We deleted 1 contact record"));
    assert_eq!(done["status_url"], format!("https://hq.example.org/legal/deletion-status?code={code}"));

    let count = |sql: &str| -> i64 { app.conn().query_row(sql, [], |r| r.get(0)).unwrap() };
    assert_eq!(count(&format!("SELECT COUNT(*) FROM msg_contacts WHERE id = '{cid}'")), 0);
    assert_eq!(count(&format!("SELECT COUNT(*) FROM msg_messages WHERE contact_id = '{cid}'")), 0);
    assert_eq!(count(&format!("SELECT COUNT(*) FROM msg_comments WHERE from_external_id = '{ext}'")), 0);
    assert_eq!(count(&format!("SELECT COUNT(*) FROM channels_log WHERE contact_id = '{cid}'")), 0);
    assert_eq!(count("SELECT COUNT(*) FROM link_clicks WHERE id = 'lc_t'"), 0);
    assert_eq!(count("SELECT COUNT(*) FROM msg_webhook_events WHERE id = 'wh_t'"), 0);
    // The gift record stays; only its tie to the person goes.
    assert_eq!(count("SELECT COUNT(*) FROM attributions WHERE lineitem_id = 'li_t' AND contact_id IS NULL AND amount_cents = 2500"), 1);
    assert_eq!(count("SELECT COUNT(*) FROM links WHERE id = 'lnk_t' AND contact_id IS NULL"), 1);

    let (st, _) = owner.post("/api/channels/data-requests", json!({ "contact_id": cid })).await;
    assert_eq!(st, 404, "already gone");

    let (_, list) = owner.get("/api/channels/data-requests").await;
    let recent = list["recent"].as_array().unwrap();
    let row = recent.iter().find(|r| r["code"] == code.as_str()).expect("listed");
    assert_eq!(row["source"], "team");
    assert!(row["requested_by"].is_string());

    let (st, html) = page(&app, &format!("/legal/deletion-status?code={code}")).await;
    assert_eq!(st, 200);
    assert!(html.contains(&code) && html.contains("We deleted 1 contact record"));
    let (_, html) = page(&app, "/legal/deletion-status").await;
    assert!(html.contains("<form"), "an empty code shows the look-up form");
}

#[tokio::test]
async fn the_checklist_knows_what_is_done_and_fills_the_texts() {
    let app = app().await;
    let (st, _) = app.as_role(Role::Staff).get("/api/channels/meta/review").await;
    assert_eq!(st, 403);
    let owner = app.as_role(Role::Owner);
    let (st, v) = owner.get("/api/channels/meta/review").await;
    assert_eq!(st, 200, "{v}");
    let step = |v: &Value, k: &str| v["steps"].as_array().unwrap().iter().find(|s| s["key"] == k).cloned().unwrap();
    assert_eq!(step(&v, "https")["done"], true, "a public https address was set");
    assert_eq!(step(&v, "legal")["done"], false);
    assert_eq!(step(&v, "app")["done"], false);
    let addr = |v: &Value, id: &str| v["addresses"].as_array().unwrap().iter().find(|a| a["id"] == id).unwrap()["value"].as_str().unwrap().to_string();
    assert_eq!(addr(&v, "deletion_callback"), "https://hq.example.org/hooks/meta/data-deletion");
    assert_eq!(addr(&v, "deauthorize"), "https://hq.example.org/hooks/meta/deauthorize");
    assert_eq!(addr(&v, "webhook"), "https://hq.example.org/hooks/meta");
    assert_eq!(addr(&v, "redirect"), "https://hq.example.org/oauth/meta/callback");
    assert_eq!(addr(&v, "privacy"), "https://hq.example.org/legal/privacy");

    let all: Vec<Value> = v["texts"].as_array().unwrap().iter().flat_map(|s| s["items"].as_array().unwrap().clone()).collect();
    let text = |id: &str| all.iter().find(|t| t["id"] == id).unwrap()["text"].as_str().unwrap().to_string();
    let steps_text = text("reviewer.steps");
    assert!(steps_text.contains("https://hq.example.org"), "{steps_text}");
    assert!(!steps_text.contains("{{"), "{steps_text}");
    assert!(steps_text.contains("[your Facebook Page]"));
    assert!(text("data.deletion").contains("[your contact email]"));

    owner.post("/api/channels/legal", json!({ "contact_email": "info@janedoeforsenate.org", "mailing_address": "PO Box 12, Hartford, CT" })).await;
    let (_, v) = owner.get("/api/channels/meta/review").await;
    assert_eq!(step(&v, "legal")["done"], true);

    let (st, _) = owner.post("/api/channels/meta/review/tick", json!({ "key": "https", "done": true })).await;
    assert_eq!(st, 422, "steps the app checks cannot be ticked");
    let (st, v) = owner.post("/api/channels/meta/review/tick", json!({ "key": "verification", "done": true })).await;
    assert_eq!(st, 200, "{v}");
    assert_eq!(step(&v, "verification")["done"], true);
    let (_, v) = owner.post("/api/channels/meta/review/tick", json!({ "key": "verification", "done": false })).await;
    assert_eq!(step(&v, "verification")["done"], false);
    assert!(v["done"].as_u64().unwrap() >= 2);
}

#[tokio::test]
async fn old_webhook_copies_are_cleaned_up_daily() {
    let app = app().await;
    let old = time::fmt(time::now_utc() - chrono::Duration::days(31));
    let new = time::now();
    {
        let c = app.conn();
        c.execute("INSERT INTO msg_webhook_events (id, source, payload, status, received_at) VALUES ('wh_old', 'meta', '{}', 'failed', ?1)", [&old]).unwrap();
        c.execute("INSERT INTO msg_webhook_events (id, source, payload, status, received_at) VALUES ('wh_new', 'meta', '{}', 'done', ?1)", [&new]).unwrap();
    }
    app.state.jobs.enqueue("channels.cleanup", json!({})).await.unwrap();
    app.run_jobs().await;
    let ids: Vec<String> = {
        let c = app.conn();
        let mut st = c.prepare("SELECT id FROM msg_webhook_events WHERE id LIKE 'wh_%' ORDER BY id").unwrap();
        let v = st.query_map([], |r| r.get(0)).unwrap().collect::<Result<Vec<String>, _>>().unwrap();
        v
    };
    assert_eq!(ids, vec!["wh_new".to_string()]);
}
