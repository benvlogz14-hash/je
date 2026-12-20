//! The whole program: flags, every module mounted, the web files, the fallback and the safety headers.

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use hq_server::{build, parse_args, Options};
use tower::ServiceExt;

fn opts(dir: &std::path::Path) -> Options {
    Options {
        data: dir.to_path_buf(),
        port: 4399,
        bind: "127.0.0.1".into(),
        public_url: None,
        dev: false,
        web_dir: None,
    }
}

async fn get(
    router: &axum::Router,
    path: &str,
    cookie: Option<&str>,
) -> (StatusCode, axum::http::HeaderMap, Vec<u8>) {
    let mut b = Request::builder()
        .method(Method::GET)
        .uri(path)
        .header(header::ACCEPT_ENCODING, "identity");
    if let Some(c) = cookie {
        b = b.header(header::COOKIE, format!("hq_session={c}"));
    }
    let res = router
        .clone()
        .oneshot(b.body(Body::empty()).unwrap())
        .await
        .unwrap();
    let status = res.status();
    let headers = res.headers().clone();
    let body = axum::body::to_bytes(res.into_body(), usize::MAX)
        .await
        .unwrap()
        .to_vec();
    (status, headers, body)
}

#[test]
fn flags_and_environment() {
    let none = |_: &str| None;
    let o = parse_args(&[], none).unwrap();
    assert_eq!(o.port, 4300);
    assert_eq!(o.data, std::path::PathBuf::from("./data"));
    assert!(!o.dev);
    let args: Vec<String> = [
        "--data",
        "/tmp/x",
        "--port=4555",
        "--public-url",
        "https://hq.example.org/",
        "--dev",
    ]
    .iter()
    .map(|s| s.to_string())
    .collect();
    let o = parse_args(&args, none).unwrap();
    assert_eq!(o.data, std::path::PathBuf::from("/tmp/x"));
    assert_eq!(o.port, 4555);
    assert_eq!(o.public_url.as_deref(), Some("https://hq.example.org"));
    assert!(o.dev);
    let env = |k: &str| match k {
        "HQ_PORT" => Some("4601".to_string()),
        "HQ_DEV" => Some("1".to_string()),
        "HQ_DATA" => Some("/srv/hq".to_string()),
        "HQ_WEB_DIR" => Some("/srv/web".to_string()),
        _ => None,
    };
    let o = parse_args(&[], env).unwrap();
    assert_eq!((o.port, o.dev), (4601, true));
    assert_eq!(o.web_dir, Some(std::path::PathBuf::from("/srv/web")));
    // Flags win over the environment.
    let o = parse_args(&["--port".to_string(), "4700".to_string()], env).unwrap();
    assert_eq!(o.port, 4700);
    // Plain messages for mistakes.
    assert!(
        parse_args(&["--port".to_string(), "lots".to_string()], none)
            .unwrap_err()
            .contains("number")
    );
    assert!(parse_args(&["--nope".to_string()], none)
        .unwrap_err()
        .contains("not an option"));
    assert!(parse_args(&["--data".to_string()], none)
        .unwrap_err()
        .contains("needs a value"));
    assert!(parse_args(
        &["--public-url".to_string(), "hq.example.org".to_string()],
        none
    )
    .is_err());
    assert!(parse_args(&["--help".to_string()], none)
        .unwrap_err()
        .contains("Usage"));
}

#[tokio::test]
async fn every_module_is_mounted_behind_sign_in() {
    let dir = tempfile::tempdir().unwrap();
    let (state, router) = build(&opts(dir.path())).await.unwrap();
    let people = hq_core::app::ensure_sample_people(&state).await.unwrap();
    let viewer = people
        .iter()
        .find(|u| u.role == hq_core::Role::Viewer)
        .unwrap();
    let token = {
        let c = state.db.conn().unwrap();
        hq_core::auth::create_session(&c, &viewer.id, None, None).unwrap()
    };
    let names = hq_server::modules()
        .iter()
        .map(|m| m.name)
        .collect::<Vec<_>>();
    assert_eq!(
        names,
        [
            "team",
            "actblue",
            "fundraising",
            "finance",
            "channels",
            "inbox",
            "flows",
            "broadcasts",
            "growth",
            "schedule",
            "ai",
            "home"
        ]
    );
    for name in names {
        let path = format!("/api/{name}/ping");
        let (s, _, _) = get(&router, &path, None).await;
        assert_eq!(s, 401, "{path}");
        let (s, _, body) = get(&router, &path, Some(&token)).await;
        assert_eq!(s, 200, "{path}");
        let v: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(v, serde_json::json!({ "module": name, "ok": true }));
    }
    // An address under /api that nothing answers is a JSON 404, never the app shell.
    let (s, _, body) = get(&router, "/api/finance/nothing-here", Some(&token)).await;
    assert_eq!(s, 404);
    assert!(String::from_utf8_lossy(&body).contains("\"not_found\""));
    let (s, _, body) = get(&router, "/api/nothing", Some(&token)).await;
    assert_eq!(s, 404);
    assert!(String::from_utf8_lossy(&body).contains("\"not_found\""));
}

#[tokio::test]
async fn web_files_fallback_and_headers() {
    let dir = tempfile::tempdir().unwrap();
    let (_state, router) = build(&opts(dir.path())).await.unwrap();

    let (s, _, body) = get(&router, "/healthz", None).await;
    assert_eq!((s, body.as_slice()), (StatusCode::OK, b"ok".as_slice()));

    // The built-in copy of web/: the shell, real files, the single-page fallback.
    let (s, h, body) = get(&router, "/", None).await;
    assert_eq!(s, 200);
    assert!(h[header::CONTENT_TYPE]
        .to_str()
        .unwrap()
        .starts_with("text/html"));
    let shell = String::from_utf8_lossy(&body).to_string();
    assert!(shell.contains("<div id=\"app\">"), "{shell}");
    let csp = h[header::CONTENT_SECURITY_POLICY].to_str().unwrap();
    assert!(
        csp.contains("script-src 'self'")
            && csp.contains("frame-ancestors 'none'")
            && csp.contains("img-src 'self' https:")
    );
    assert!(!csp.contains("unsafe-inline") && !csp.contains("unsafe-eval"));
    assert_eq!(h[header::X_CONTENT_TYPE_OPTIONS], "nosniff");
    assert!(h.get(header::REFERRER_POLICY).is_some());
    assert!(
        h.get(header::STRICT_TRANSPORT_SECURITY).is_none(),
        "no HSTS on plain http"
    );
    let (s, _, body) = get(&router, "/finance/ledger", None).await;
    assert_eq!(s, 200);
    assert_eq!(String::from_utf8_lossy(&body), shell);
    let (s, h, _) = get(&router, "/js/lib/api.js", None).await;
    assert_eq!(s, 200);
    assert!(h[header::CONTENT_TYPE]
        .to_str()
        .unwrap()
        .starts_with("text/javascript"));
    let (s, _, _) = get(&router, "/js/does-not-exist.js", None).await;
    assert_eq!(s, 404);
    let (s, _, _) = get(&router, "/dev/lib-tests.html", None).await;
    assert_eq!(s, 404, "the test page is not built into the binary");
    for reserved in [
        "/hooks/x",
        "/oauth/x",
        "/legal/x",
        "/l/",
        "/files/x",
        "/dev/login?as=owner",
        "/dev",
    ] {
        let (s, h, _) = get(&router, reserved, None).await;
        assert_ne!(s, 200, "{reserved}");
        assert!(h.get(header::SET_COOKIE).is_none(), "{reserved}");
    }
    let (s, _, _) = get(&router, "/%2e%2e/Cargo.toml", None).await;
    assert_eq!(s, 404);

    // Pages are compressed for browsers that ask.
    let req = Request::builder()
        .uri("/js/lib/api.js")
        .header(header::ACCEPT_ENCODING, "gzip")
        .body(Body::empty())
        .unwrap();
    let res = router.clone().oneshot(req).await.unwrap();
    assert_eq!(res.headers()[header::CONTENT_ENCODING], "gzip");
}

#[tokio::test]
async fn https_public_address_and_dev_mode() {
    let dir = tempfile::tempdir().unwrap();
    let mut o = opts(dir.path());
    o.public_url = Some("https://hq.example.org".into());
    o.dev = true;
    let web = tempfile::tempdir().unwrap();
    std::fs::write(
        web.path().join("index.html"),
        "<!doctype html><div id=\"app\">from disk</div>",
    )
    .unwrap();
    o.web_dir = Some(web.path().to_path_buf());
    let (state, router) = build(&o).await.unwrap();
    assert_eq!(state.cfg.url("/l/abc"), "https://hq.example.org/l/abc");
    let (_, h, body) = get(&router, "/anything", None).await;
    assert!(
        String::from_utf8_lossy(&body).contains("from disk"),
        "HQ_WEB_DIR serves from disk"
    );
    assert!(h[header::STRICT_TRANSPORT_SECURITY]
        .to_str()
        .unwrap()
        .contains("max-age="));
    let (s, h, _) = get(&router, "/dev/login?as=staff", None).await;
    assert_eq!(s, StatusCode::SEE_OTHER);
    let cookie = h[header::SET_COOKIE].to_str().unwrap();
    assert!(
        cookie.contains("HttpOnly") && cookie.contains("SameSite=Lax") && cookie.contains("Secure"),
        "{cookie}"
    );
}
