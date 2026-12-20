//! API test helpers.
//!
//! ```ignore
//! let app = hq_devkit::test::app(vec![hq_finance::module()]).await;   // fresh database, migrations, start hooks
//! let (status, body) = app.as_role(Role::Staff).post("/api/finance/transactions", json!({ ... })).await;
//! let (status, body) = app.anonymous().get("/api/finance/summary").await;   // expect 401
//! app.seed_demo().await;                                                    // optional sample data
//! app.run_jobs().await;                                                     // runs every job that is due now
//! ```
//!
//! The five sample people exist from the start (`app.user(Role::Owner)`). The job worker does not run in tests:
//! call `run_jobs` to run what is due (retries are due at once in tests). Requests carry `X-HQ-Request: 1` unless
//! you call `without_request_header()`.

use axum::body::Body;
use axum::http::{header, HeaderName, HeaderValue, Method, Request, StatusCode};
use axum::Router;
use hq_core::app;
use hq_core::prelude::*;
use tower::ServiceExt;

/// A fresh app with a temporary data folder.
pub struct TestApp {
    pub state: AppState,
    pub router: Router,
    pub people: Vec<User>,
    pub modules: Vec<ModuleDef>,
    _dir: tempfile::TempDir,
}

/// Builds a test app: fresh data folder, every migration, the five sample people, start hooks. Dev mode is off
/// (so `/dev/login` does not exist), like a real server.
pub async fn app(modules: Vec<ModuleDef>) -> TestApp {
    app_with(modules, |_| {}).await
}

/// Like [`app`], but nobody has an account yet (for testing first-run setup).
pub async fn app_empty(modules: Vec<ModuleDef>) -> TestApp {
    build(modules, |_| {}, false).await
}

/// Like [`app`], with a chance to change the config first (for example `cfg.dev = true` or a public address).
pub async fn app_with(modules: Vec<ModuleDef>, edit: impl FnOnce(&mut Config)) -> TestApp {
    build(modules, edit, true).await
}

async fn build(
    modules: Vec<ModuleDef>,
    edit: impl FnOnce(&mut Config),
    with_people: bool,
) -> TestApp {
    let dir = tempfile::tempdir().expect("temp folder");
    let mut cfg = Config::new(dir.path());
    cfg.version = "test".into();
    edit(&mut cfg);
    let state = app::boot(cfg, &modules)
        .await
        .expect("the test app did not start");
    state
        .jobs
        .set_retry_base(std::time::Duration::from_millis(0));
    let people = if with_people {
        app::ensure_sample_people(&state)
            .await
            .expect("sample people")
    } else {
        Vec::new()
    };
    let router = app::router(&state, &modules, crate::web_fallback);
    TestApp {
        state,
        router,
        people,
        modules,
        _dir: dir,
    }
}

impl TestApp {
    /// The sample person with this role.
    pub fn user(&self, role: Role) -> &User {
        self.people
            .iter()
            .find(|u| u.role == role)
            .expect("every role has a sample person")
    }

    /// A client signed in as the sample person with this role (a new session each time).
    pub fn as_role(&self, role: Role) -> Client {
        let uid = self.user(role).id.clone();
        let c = self.state.db.conn().expect("connection");
        let token = hq_core::auth::create_session(&c, &uid, Some("test"), None).expect("session");
        Client::new(self.router.clone(), Some(token))
    }

    /// A client signed in as a given person.
    pub fn as_user(&self, user_id: &str) -> Client {
        let c = self.state.db.conn().expect("connection");
        let token =
            hq_core::auth::create_session(&c, user_id, Some("test"), None).expect("session");
        Client::new(self.router.clone(), Some(token))
    }

    /// A browser that is not signed in.
    pub fn anonymous(&self) -> Client {
        Client::new(self.router.clone(), None)
    }

    /// Adds the sample data (`hq_demo::seed`).
    pub async fn seed_demo(&self) {
        hq_demo::seed(&self.state).await.expect("sample data");
    }

    /// Runs every job that is due now, one at a time (including retries). Returns how many ran.
    pub async fn run_jobs(&self) -> usize {
        self.state.jobs.run_due(&self.state).await.expect("jobs")
    }

    /// A database connection for checks in tests.
    pub fn conn(&self) -> hq_core::db::PooledConn {
        self.state.db.conn().expect("connection")
    }
}

/// Sends requests to the app without a network. Every reply comes back as `(status, json)`; a reply that is not
/// JSON comes back as a JSON string.
#[derive(Clone)]
pub struct Client {
    router: Router,
    token: Option<String>,
    request_header: bool,
    headers: Vec<(HeaderName, HeaderValue)>,
}

/// A full reply, for checking headers.
pub struct Reply {
    pub status: StatusCode,
    pub headers: axum::http::HeaderMap,
    pub body: Vec<u8>,
}

impl Reply {
    pub fn json(&self) -> Value {
        serde_json::from_slice(&self.body)
            .unwrap_or_else(|_| Value::String(String::from_utf8_lossy(&self.body).into_owned()))
    }
    pub fn text(&self) -> String {
        String::from_utf8_lossy(&self.body).into_owned()
    }
    pub fn header(&self, name: &str) -> Option<String> {
        self.headers
            .get(name)
            .and_then(|v| v.to_str().ok())
            .map(str::to_string)
    }
    /// The `hq_session` value set by this reply, if any.
    pub fn session_cookie(&self) -> Option<String> {
        self.headers
            .get_all(header::SET_COOKIE)
            .iter()
            .filter_map(|v| v.to_str().ok())
            .find_map(|s| s.strip_prefix("hq_session="))
            .map(|s| s.split(';').next().unwrap_or("").to_string())
    }
}

impl Client {
    pub fn new(router: Router, token: Option<String>) -> Client {
        Client {
            router,
            token,
            request_header: true,
            headers: Vec::new(),
        }
    }

    /// Leaves out `X-HQ-Request: 1` (to test that the server refuses it).
    pub fn without_request_header(mut self) -> Client {
        self.request_header = false;
        self
    }

    /// Adds a header to every request.
    pub fn with_header(mut self, name: &str, value: &str) -> Client {
        self.headers.push((
            HeaderName::from_bytes(name.as_bytes()).expect("header name"),
            HeaderValue::from_str(value).expect("header value"),
        ));
        self
    }

    /// Uses a session cookie value (for example one returned by a sign-in).
    pub fn with_session(mut self, token: &str) -> Client {
        self.token = Some(token.to_string());
        self
    }

    pub fn session(&self) -> Option<&str> {
        self.token.as_deref()
    }

    /// Sends any request and returns the full reply.
    pub async fn send(&self, method: Method, path: &str, body: Option<Value>) -> Reply {
        let mut b = Request::builder().method(method).uri(path);
        if let Some(t) = &self.token {
            b = b.header(header::COOKIE, format!("hq_session={t}"));
        }
        if self.request_header {
            b = b.header("x-hq-request", "1");
        }
        for (k, v) in &self.headers {
            b = b.header(k, v);
        }
        let req = match body {
            Some(v) => b
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(serde_json::to_vec(&v).expect("json")))
                .expect("request"),
            None => b.body(Body::empty()).expect("request"),
        };
        self.raw(req).await
    }

    /// Sends a request you built yourself (the cookie and header are not added).
    pub async fn raw(&self, req: Request<Body>) -> Reply {
        let res = self
            .router
            .clone()
            .oneshot(req)
            .await
            .expect("the router never fails");
        let status = res.status();
        let headers = res.headers().clone();
        let body = axum::body::to_bytes(res.into_body(), usize::MAX)
            .await
            .expect("body")
            .to_vec();
        Reply {
            status,
            headers,
            body,
        }
    }

    pub async fn get(&self, path: &str) -> (StatusCode, Value) {
        let r = self.send(Method::GET, path, None).await;
        (r.status, r.json())
    }
    pub async fn post(&self, path: &str, body: Value) -> (StatusCode, Value) {
        let r = self.send(Method::POST, path, Some(body)).await;
        (r.status, r.json())
    }
    pub async fn patch(&self, path: &str, body: Value) -> (StatusCode, Value) {
        let r = self.send(Method::PATCH, path, Some(body)).await;
        (r.status, r.json())
    }
    pub async fn put(&self, path: &str, body: Value) -> (StatusCode, Value) {
        let r = self.send(Method::PUT, path, Some(body)).await;
        (r.status, r.json())
    }
    pub async fn delete(&self, path: &str) -> (StatusCode, Value) {
        let r = self.send(Method::DELETE, path, None).await;
        (r.status, r.json())
    }

    /// Uploads a file as multipart (`file` plus an optional `purpose`) to `path` (usually `/api/files`).
    pub async fn upload(
        &self,
        path: &str,
        file_name: &str,
        mime: &str,
        bytes: &[u8],
        purpose: Option<&str>,
    ) -> Reply {
        let boundary = "hqtestboundary7MA4YWxkTrZu0gW";
        let mut body = Vec::new();
        if let Some(p) = purpose {
            body.extend_from_slice(
                format!("--{boundary}\r\nContent-Disposition: form-data; name=\"purpose\"\r\n\r\n{p}\r\n").as_bytes(),
            );
        }
        body.extend_from_slice(
            format!(
                "--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{file_name}\"\r\nContent-Type: {mime}\r\n\r\n"
            )
            .as_bytes(),
        );
        body.extend_from_slice(bytes);
        body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());
        let mut b = Request::builder().method(Method::POST).uri(path).header(
            header::CONTENT_TYPE,
            format!("multipart/form-data; boundary={boundary}"),
        );
        if let Some(t) = &self.token {
            b = b.header(header::COOKIE, format!("hq_session={t}"));
        }
        if self.request_header {
            b = b.header("x-hq-request", "1");
        }
        self.raw(b.body(Body::from(body)).expect("request")).await
    }
}
