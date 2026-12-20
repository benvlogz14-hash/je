use hq_core::prelude::*;

#[tokio::test]
async fn ping_needs_sign_in() {
    let app = hq_devkit::test::app(vec![hq_finance::module()]).await;
    let (status, _) = app.anonymous().get("/api/finance/ping").await;
    assert_eq!(status, 401);
    let (status, body) = app.as_role(Role::Viewer).get("/api/finance/ping").await;
    assert_eq!(status, 200);
    assert_eq!(body, json!({ "module": "finance", "ok": true }));
}
