//! Sign-in and sync against a page served by this test, in a real headless Chromium. Skipped when no Chromium is
//! found (set HQ_BROWSER_PATH, or /opt/pw-browsers/chromium is used). Also: VAN and NGP addresses are refused.

use std::sync::{Arc, Mutex};

use axum::response::Html;
use hq_core::prelude::*;
use hq_devkit::test::app;

const TABLE: &str = r#"<html><head><title>Replies</title></head><body><h1>Replies</h1>
<table><thead><tr><th>Phone</th><th>First Name</th><th>Message</th><th>Sent At</th><th>Texter</th></tr></thead>
<tbody><tr><td>2035550101</td><td>Avery</td><td>Yes, count me in</td><td>12/18/2026 10:00 AM</td><td>Rosa</td></tr>
<tr><td>2035550102</td><td>Blake</td><td>Not this time</td><td>12/18/2026 11:15 AM</td><td>Devin</td></tr></tbody></table>
<button onclick="document.title='clicked'">Delete everything</button></body></html>"#;

const CHANGED: &str = r#"<html><body><table><tr><th>Something</th><th>Else</th></tr><tr><td>1</td><td>2</td></tr></table></body></html>"#;
const SIGNED_OUT: &str = r#"<html><body><form><input name="u"><input type="password" name="p"></form></body></html>"#;

fn browser() -> Option<String> {
    if let Ok(p) = std::env::var("HQ_BROWSER_PATH") {
        return std::path::Path::new(&p).exists().then_some(p);
    }
    let p = "/opt/pw-browsers/chromium";
    std::path::Path::new(p).exists().then(|| p.to_string())
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn refuses_van_and_ngp_addresses() {
    let t = app(vec![hq_imports::module()]).await;
    let o = t.as_role(Role::Owner);
    for u in ["https://www.votebuilder.com/MyList", "https://app.ngpvan.com/", "https://secure.everyaction.com/x", "https://VOTEBUILDER.com."] {
        let (s, v) = o.post("/api/imports/signin", json!({ "name": "VAN", "start_url": u })).await;
        assert_eq!(s, 422, "{u}");
        assert!(v.to_string().contains("Party data rules"), "{v}");
    }
    // Staff may not add sources.
    assert_eq!(t.as_role(Role::Staff).post("/api/imports/signin", json!({ "name": "x", "start_url": "https://example.org" })).await.0, 403);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn reads_a_page_and_syncs_it() {
    let Some(exe) = browser() else {
        eprintln!("No Chromium found: skipped.");
        return;
    };
    // SAFETY: set before the app starts; only this test in this binary reads them, and the other test only
    // checks refused hosts, which are refused before this setting is read.
    unsafe {
        std::env::set_var("HQ_BROWSER_PATH", &exe);
        std::env::set_var("HQ_SIGNIN_HEADLESS", "1");
        std::env::set_var("HQ_SIGNIN_ALLOW_LOCAL", "1");
        std::env::set_var("HQ_SIGNIN_ARGS", "--no-proxy-server --disable-dev-shm-usage");
    }
    let mode = Arc::new(Mutex::new("table"));
    let clicks = Arc::new(Mutex::new(0));
    let (m2, c2) = (mode.clone(), clicks.clone());
    let r = axum::Router::new()
        .route(
            "/replies",
            axum::routing::get(move || {
                let m = *m2.lock().unwrap();
                async move {
                    Html(match m {
                        "table" => TABLE,
                        "changed" => CHANGED,
                        _ => SIGNED_OUT,
                    })
                }
            }),
        )
        .route(
            "/delete",
            axum::routing::post(move || {
                *c2.lock().unwrap() += 1;
                async { "deleted" }
            }),
        );
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = l.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(l, r).await.unwrap() });

    let t = app(vec![hq_imports::module()]).await;
    let o = t.as_role(Role::Owner);
    let (s, v) = o.post("/api/imports/signin", json!({ "name": "Texting replies", "start_url": format!("http://{addr}/replies") })).await;
    assert_eq!(s, 200, "{v}");
    let id = v["id"].as_str().unwrap().to_string();
    let (_, list) = o.get("/api/imports/signin").await;
    assert_eq!(list["browser_found"], true);
    assert_eq!(list["items"][0]["status"], "needs_signin");

    // Sync before a table is picked: stops with a plain reason.
    let (_, r) = o.post(&format!("/api/imports/signin/{id}/sync"), json!({})).await;
    assert_eq!(r["ok"], false);

    let (s, v) = o.post(&format!("/api/imports/signin/{id}/open"), json!({})).await;
    assert_eq!(s, 200, "{v}");
    // The page may still be loading on a busy computer: ask again until its table is there (up to 30 s).
    let mut cap = Value::Null;
    for _ in 0..30 {
        let (s, c) = o.post(&format!("/api/imports/signin/{id}/capture"), json!({})).await;
        assert_eq!(s, 200, "{c}");
        cap = c;
        if cap["tables"].as_array().is_some_and(|t| !t.is_empty()) {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_secs(1)).await;
    }
    assert_eq!(cap["tables"].as_array().unwrap().len(), 1, "{cap}");
    assert_eq!(cap["tables"][0]["headers"][0], "Phone");
    assert_eq!(cap["tables"][0]["rows"], 2);
    let (s, u) = o.post(&format!("/api/imports/signin/{id}/use"), json!({ "capture_id": cap["capture_id"], "index": 0 })).await;
    assert_eq!(s, 200, "{u}");
    let bid = u["batch_id"].as_str().unwrap();
    let (_, b) = o.get(&format!("/api/imports/batches/{bid}")).await;
    assert_eq!(b["kind"], "messages", "{b}");
    let (s, done) = o.post(&format!("/api/imports/batches/{bid}/import"), json!({})).await;
    assert_eq!(s, 200, "{done}");
    assert_eq!(done["outcome"]["rows_new"], 2);
    o.post(&format!("/api/imports/signin/{id}/close"), json!({})).await;

    // A daily sync time.
    let (s, _) = o.patch(&format!("/api/imports/signin/{id}"), json!({ "sync_on": true, "sync_time": "07:15" })).await;
    assert_eq!(s, 200);
    let q: i64 = t.conn().query_row("SELECT COUNT(*) FROM jobs WHERE kind = 'imports.signin.sync' AND status = 'queued'", [], |r| r.get(0)).unwrap();
    assert_eq!(q, 1);

    // Sync now: the same rows, nothing doubles.
    let (_, r) = o.post(&format!("/api/imports/signin/{id}/sync"), json!({})).await;
    assert_eq!(r["ok"], true, "{r}");
    assert_eq!(r["rows"], 2);
    assert_eq!(r["new"], 0);

    // The table changed: stops and says so.
    *mode.lock().unwrap() = "changed";
    let (_, r) = o.post(&format!("/api/imports/signin/{id}/sync"), json!({})).await;
    assert_eq!(r["status"], "layout_changed", "{r}");
    // Signed out: stops and says so, with a notice.
    *mode.lock().unwrap() = "signedout";
    let (_, r) = o.post(&format!("/api/imports/signin/{id}/sync"), json!({})).await;
    assert_eq!(r["status"], "signed_out", "{r}");
    let n: i64 = t.conn().query_row("SELECT COUNT(*) FROM notifications WHERE title LIKE 'Texting replies: sync stopped'", [], |r| r.get(0)).unwrap();
    assert!(n >= 2);
    let lines: i64 = t.conn().query_row("SELECT COUNT(*) FROM imp_events", [], |r| r.get(0)).unwrap();
    assert_eq!(lines, 2);
    // Nothing on the page was ever pressed.
    assert_eq!(*clicks.lock().unwrap(), 0);

    let (s, _) = o.delete(&format!("/api/imports/signin/{id}")).await;
    assert_eq!(s, 200);
}
