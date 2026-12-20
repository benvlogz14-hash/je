use hq_core::prelude::*;

#[tokio::test]
async fn ping_needs_sign_in() {
    let app = hq_devkit::test::app(vec![hq_flows::module()]).await;
    let (status, _) = app.anonymous().get("/api/flows/ping").await;
    assert_eq!(status, 401);
    let (status, body) = app.as_role(Role::Viewer).get("/api/flows/ping").await;
    assert_eq!(status, 200);
    assert_eq!(body, json!({ "module": "flows", "ok": true }));
}
