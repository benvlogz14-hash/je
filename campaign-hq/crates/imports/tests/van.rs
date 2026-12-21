//! VAN's official API against a stand-in server (not a real VAN account): the test answers, the person lookup and
//! an export job that comes back as an import.

use axum::http::{HeaderMap, StatusCode};
use axum::response::IntoResponse;
use base64::Engine;
use hq_core::prelude::*;
use hq_devkit::test::app;

fn who(h: &HeaderMap) -> String {
    let a = h.get("authorization").and_then(|v| v.to_str().ok()).unwrap_or("");
    let raw = base64::engine::general_purpose::STANDARD.decode(a.trim_start_matches("Basic ")).unwrap_or_default();
    String::from_utf8_lossy(&raw).to_string()
}

async fn standin() -> String {
    let base = std::sync::Arc::new(std::sync::Mutex::new(String::new()));
    let b2 = base.clone();
    let r = axum::Router::new()
        .route(
            "/v4/apiKeyProfiles",
            axum::routing::get(|h: HeaderMap| async move {
                match who(&h).as_str() {
                    "Campaign HQ test:good-key|1" | "Campaign HQ test:write-only|1" => {
                        Json(json!({ "items": [{ "databaseName": "My Campaign", "committeeName": "Sample Committee" }] })).into_response()
                    }
                    _ => (StatusCode::UNAUTHORIZED, "{}").into_response(),
                }
            }),
        )
        .route(
            "/v4/people/find",
            axum::routing::post(|h: HeaderMap| async move {
                match who(&h).as_str() {
                    "Campaign HQ test:good-key|1" => (StatusCode::NOT_FOUND, "{}").into_response(),
                    _ => (StatusCode::FORBIDDEN, r#"{"errors":[{"text":"API key is not authorized for this endpoint (write only)"}]}"#).into_response(),
                }
            }),
        )
        .route(
            "/v4/people/{id}",
            axum::routing::get(|axum::extract::Path(id): axum::extract::Path<String>| async move {
                Json(json!({ "vanId": id.parse::<i64>().unwrap_or(0), "firstName": "Avery", "lastName": "Sample",
                    "emails": [{ "email": "avery@example.org" }], "phones": [{ "phoneNumber": "2035550101" }],
                    "addresses": [{ "zipOrPostalCode": "06511" }] }))
            }),
        )
        .route("/v4/exportJobs", axum::routing::post(|| async { Json(json!({ "exportJobId": 77 })) }))
        .route(
            "/v4/exportJobs/{id}",
            axum::routing::get(move || {
                let b = b2.lock().unwrap().clone();
                async move { Json(json!({ "exportJobId": 77, "status": "Completed", "downloadUrl": format!("{b}/files/77.csv") })) }
            }),
        )
        .route(
            "/v4/files/77.csv",
            axum::routing::get(|| async { "VANID,First Name,Last Name,Contact Type,Result,Date Canvassed\n555,Avery,Sample,Walk,Talked to,12/18/2026\n" }),
        );
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = l.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(l, r).await.unwrap() });
    let url = format!("http://{addr}/v4");
    *base.lock().unwrap() = url.clone();
    url
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn van_connection_against_a_stand_in() {
    let url = standin().await;
    // SAFETY: set once, before the app starts, in this test binary only.
    unsafe { std::env::set_var("HQ_URL_VAN_API", &url) };
    let t = app(vec![hq_imports::module()]).await;
    let owner = t.as_role(Role::Owner);
    // Staff may not change connections.
    assert_eq!(t.as_role(Role::Staff).put("/api/imports/van", json!({ "app_name": "x", "mode": "campaign", "api_key": "k" })).await.0, 403);

    // A bad key.
    owner.put("/api/imports/van", json!({ "app_name": "Campaign HQ test", "mode": "campaign", "api_key": "wrong" })).await;
    let (_, r) = owner.post("/api/imports/van/test", json!({})).await;
    assert_eq!(r["ok"], false);
    assert!(r["lines"][0]["text"].as_str().unwrap().contains("did not accept"), "{r}");

    // A write-only key: the plain words from the task.
    owner.put("/api/imports/van", json!({ "app_name": "Campaign HQ test", "mode": "campaign", "api_key": "write-only" })).await;
    let (_, r) = owner.post("/api/imports/van/test", json!({})).await;
    assert_eq!(r["ok"], false, "{r}");
    assert_eq!(r["lines"][1]["text"], "VAN says this key can only send data in, not read it out. Ask your VAN admin for export access.");

    // A good key; the key never comes back out.
    let (s, v) = owner.put("/api/imports/van", json!({ "app_name": "Campaign HQ test", "mode": "campaign", "api_key": "good-key" })).await;
    assert_eq!(s, 200);
    assert_eq!(v["has_key"], true);
    assert!(!v.to_string().contains("good-key"));
    let (_, r) = owner.post("/api/imports/van/test", json!({})).await;
    assert_eq!(r["ok"], true, "{r}");
    let setting: String = t.conn().query_row("SELECT value FROM settings WHERE key = 'van'", [], |r| r.get(0)).unwrap();
    assert!(!setting.contains("good-key"));

    let (s, p) = t.as_role(Role::Staff).post("/api/imports/van/person", json!({ "van_id": "101201" })).await;
    assert_eq!(s, 200, "{p}");
    assert_eq!(p["first_name"], "Avery");
    assert_eq!(t.as_role(Role::Viewer).post("/api/imports/van/person", json!({ "van_id": "101201" })).await.0, 403);

    // An export: VAN makes the file, it comes back as an import to check.
    let (s, e) = t.as_role(Role::Staff).post("/api/imports/van/export", json!({ "saved_list_id": 12 })).await;
    assert_eq!(s, 200, "{e}");
    tokio::time::sleep(std::time::Duration::from_millis(2200)).await;
    t.run_jobs().await;
    let (_, list) = t.as_role(Role::Staff).get("/api/imports/batches").await;
    let b = &list["items"][0];
    assert_eq!(b["source"], "van_api", "{list}");
    assert_eq!(b["status"], "preview");
    assert_eq!(b["kind"], "contact_history");
}
