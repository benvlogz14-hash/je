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
        demo: false,
        web_dir: None,
        demo_candidate: None,
        demo_owner: None,
        launch: false,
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
    // Render gives the address itself; one typed in wins.
    let render = |k: &str| (k == "RENDER_EXTERNAL_URL").then(|| "https://sample.onrender.com".to_string());
    assert_eq!(parse_args(&[], render).unwrap().public_url.as_deref(), Some("https://sample.onrender.com"));
    assert_eq!(parse_args(&args, render).unwrap().public_url.as_deref(), Some("https://hq.example.org"));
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

#[test]
fn demo_candidate_and_double_click_mode() {
    let none = |_: &str| None;
    let s = |xs: &[&str]| xs.iter().map(|x| x.to_string()).collect::<Vec<_>>();
    // A plain build started with no arguments runs as before (the demo build bakes in a candidate).
    if hq_server::launch::BUILD_CANDIDATE.is_none() {
        let o = parse_args(&[], none).unwrap();
        assert!(!o.launch && !o.demo);
        assert_eq!(o.demo_candidate, None);
    }
    let o = parse_args(&s(&["--demo", "--demo-candidate", "Jacque Howard"]), none).unwrap();
    assert!(o.demo && !o.launch);
    assert_eq!(o.demo_candidate.as_deref(), Some("Jacque Howard"));
    let env = |k: &str| match k {
        "HQ_DEMO_CANDIDATE" => Some("Pat Example".to_string()),
        "HOME" => Some("/home/pat".to_string()),
        "LOCALAPPDATA" => Some("C:\\Users\\pat\\AppData\\Local".to_string()),
        "HQ_BIND" => Some("0.0.0.0".to_string()),
        _ => None,
    };
    let o = parse_args(&s(&["--open"]), env).unwrap();
    assert!(o.launch && o.demo && !o.dev);
    assert_eq!(o.bind, "127.0.0.1");
    assert_eq!(o.port, 0, "the port is picked when it starts");
    assert_eq!(o.demo_candidate.as_deref(), Some("Pat Example"));
    let dir = o.data.to_string_lossy().to_string();
    assert!(dir.contains("Campaign HQ Demo") || dir.ends_with("campaign-hq-demo"), "{dir}");
    let o = parse_args(&s(&["--open", "--data", "/tmp/hq-demo", "--port", "4444"]), env).unwrap();
    assert_eq!((o.data, o.port), (std::path::PathBuf::from("/tmp/hq-demo"), 4444));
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
            "imports",
            "field",
            "finance",
            "channels",
            "inbox",
            "flows",
            "broadcasts",
            "growth",
            "schedule",
            "mail",
            "brief",
            "ai",
            "home",
            "connections",
            "slack",
            "people",
            "outreach",
            "followups",
        ]
    );
    // One read-only address per module: refused without sign-in, answered for the owner.
    let probes = [
        ("team", "/api/team/approvals/count"),
        ("actblue", "/api/actblue/status"),
        ("fundraising", "/api/fundraising/summary"),
        ("imports", "/api/imports/meta"),
        ("field", "/api/field/dashboard"),
        ("finance", "/api/finance/periods"),
        ("channels", "/api/channels"),
        ("inbox", "/api/inbox/summary"),
        ("flows", "/api/flows"),
        ("broadcasts", "/api/broadcasts"),
        ("growth", "/api/growth/tools"),
        ("schedule", "/api/schedule/events"),
        ("mail", "/api/mail/account"),
        ("brief", "/api/brief"),
        ("ai", "/api/ai/status"),
        ("home", "/api/home/overview"),
        ("connections", "/api/connections/health"),
        ("slack", "/api/slack/rooms"),
        ("people", "/api/people"),
        ("outreach", "/api/outreach/blasts"),
        ("followups", "/api/followups"),
    ];
    let owner = people
        .iter()
        .find(|u| u.role == hq_core::Role::Owner)
        .unwrap();
    let owner_token = {
        let c = state.db.conn().unwrap();
        hq_core::auth::create_session(&c, &owner.id, None, None).unwrap()
    };
    assert_eq!(probes.len(), names.len());
    for (name, path) in probes {
        assert!(names.contains(&name), "{name}");
        let (s, _, _) = get(&router, path, None).await;
        assert_eq!(s, 401, "{path}");
        let (s, _, body) = get(&router, path, Some(&owner_token)).await;
        assert_eq!(s, 200, "{path}: {}", String::from_utf8_lossy(&body));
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

#[test]
fn demo_flag_and_env() {
    let none = |_: &str| None;
    assert!(!parse_args(&[], none).unwrap().demo);
    assert!(parse_args(&["--demo".to_string()], none).unwrap().demo);
    let env = |k: &str| (k == "HQ_DEMO").then(|| "1".to_string());
    assert!(parse_args(&[], env).unwrap().demo);
}

#[tokio::test]
async fn demo_seed_gives_sign_in_links() {
    let dir = tempfile::tempdir().unwrap();
    let (state, _router) = build(&opts(dir.path())).await.unwrap();
    let links = hq_server::seed_demo(&state).await.unwrap();
    assert!(links.iter().any(|(role, _, url)| role == "owner" && url.contains("/")));
    let name = hq_core::Campaign::load(&state).await.unwrap().name;
    assert_eq!(name, "Jane Doe for State Senate");
}

#[tokio::test]
async fn see_as_switches_only_between_the_two_sample_people() {
    let dir = tempfile::tempdir().unwrap();
    let mut o = opts(dir.path());
    let (state, router) = build(&o).await.unwrap();
    let people = hq_core::app::ensure_sample_people(&state).await.unwrap();
    let token = |role: hq_core::Role| {
        let u = people.iter().find(|u| u.role == role).unwrap();
        let c = state.db.conn().unwrap();
        hq_core::auth::create_session(&c, &u.id, None, None).unwrap()
    };
    let (owner, viewer) = (token(hq_core::Role::Owner), token(hq_core::Role::Viewer));
    // Not there at all in the normal program.
    let (s, h, _) = get(&router, "/auth/see-as/candidate", Some(&owner)).await;
    assert!(s != 303 && h.get(header::LOCATION).is_none(), "{s}");

    o.launch = true;
    let router = hq_server::launch::routes(axum::Router::new(), &state);
    let ask = |who: &str, token: Option<&str>, host: &str| {
        let mut r = Request::builder().uri(format!("/auth/see-as/{who}")).header(header::HOST, host);
        if let Some(t) = token {
            r = r.header(header::COOKIE, format!("{}={t}", hq_core::auth::COOKIE));
        }
        router.clone().oneshot(r.body(Body::empty()).unwrap())
    };
    let here = "127.0.0.1:4300";
    let r = ask("candidate", Some(&owner), here).await.unwrap();
    assert_eq!(r.status(), 303);
    assert!(r.headers()[header::LOCATION].to_str().unwrap().starts_with("/auth/launch/"));
    assert_eq!(ask("candidate", None, here).await.unwrap().status(), 401);
    assert_eq!(ask("owner", Some(&viewer), here).await.unwrap().status(), 403, "a viewer cannot become the owner");
    assert_eq!(ask("staff", Some(&owner), here).await.unwrap().status(), 404);
    assert_eq!(ask("candidate", Some(&owner), "hq.example.org").await.unwrap().status(), 403, "this computer only");
    let real = {
        let c = state.db.conn().unwrap();
        c.execute("UPDATE users SET email = 'someone@real.example' WHERE role = 'owner'", []).unwrap();
        ask("candidate", Some(&owner), here).await.unwrap().status()
    };
    assert_eq!(real, 403, "never from a real account");
}

#[tokio::test]
async fn the_program_asks_once_whose_computer_it_is() {
    let dir = tempfile::tempdir().unwrap();
    let (state, _) = build(&opts(dir.path())).await.unwrap();
    let people = hq_core::app::ensure_sample_people(&state).await.unwrap();
    let router = hq_server::launch::routes(axum::Router::new(), &state);
    let owner = people.iter().find(|u| u.role == hq_core::Role::Owner).unwrap().id.clone();
    let link = |by: Option<&str>| {
        let c = state.db.conn().unwrap();
        hq_core::auth::create_login_link(&c, &state.cfg, &owner, by, None).unwrap().token
    };
    let ask = |method: &str, path: String, host: &str| {
        let r = Request::builder().method(method).uri(path).header(header::HOST, host).body(Body::empty()).unwrap();
        router.clone().oneshot(r)
    };
    let here = "127.0.0.1:4300";
    let t = link(Some(hq_server::launch::LAUNCHER));
    let r = ask("GET", format!("/auth/who/{t}"), here).await.unwrap();
    assert_eq!(r.status(), 200);
    let page = String::from_utf8(axum::body::to_bytes(r.into_body(), 100_000).await.unwrap().to_vec()).unwrap();
    assert!(page.contains("Who is this computer for?") && page.contains("The campaign team"));
    // Only a link the program itself made, on this computer, and only the two choices.
    assert_eq!(ask("GET", format!("/auth/who/{}", link(None)), here).await.unwrap().status(), 410);
    assert_eq!(ask("POST", format!("/auth/who/{t}/candidate"), "hq.example.org").await.unwrap().status(), 410);
    assert_eq!(ask("POST", format!("/auth/who/{t}/admin"), here).await.unwrap().status(), 410);
    let r = ask("POST", format!("/auth/who/{t}/candidate"), here).await.unwrap();
    assert_eq!(r.status(), 303);
    let to = r.headers()[header::LOCATION].to_str().unwrap().rsplit('/').next().unwrap().to_string();
    let c = state.db.conn().unwrap();
    let inv = hq_core::auth::find_invite(&c, &to, "login_link", hq_core::time::now_utc()).unwrap().unwrap();
    assert_eq!(inv.email.as_deref(), Some("candidate@example.org"));
    assert_eq!(state.settings.get::<String>("launch.who").await.unwrap().as_deref(), Some("candidate"));
    // Answered: a double-click still works, but the question's address does not stay good.
    assert_eq!(ask("POST", format!("/auth/who/{t}/candidate"), here).await.unwrap().status(), 303);
    let q = hq_core::auth::find_invite(&c, &t, "login_link", hq_core::time::now_utc()).unwrap();
    assert!(q.is_some());
    let later = hq_core::time::now_utc() + hq_core::chrono::Duration::minutes(2);
    assert!(hq_core::auth::find_invite(&c, &t, "login_link", later).unwrap().is_none());
    // The copy's own id is told to nobody, only confirmed, and only on this computer.
    let id = hq_server::launch::instance();
    assert_eq!(ask("GET", format!("/auth/instance/{id}"), here).await.unwrap().status(), 200);
    assert_eq!(ask("GET", "/auth/instance/other".into(), here).await.unwrap().status(), 404);
    assert_eq!(ask("GET", format!("/auth/instance/{id}"), "hq.example.org").await.unwrap().status(), 404);
}

/// The real program, started the way the desktop app starts it.
struct Program {
    child: std::process::Child,
    lines: std::sync::mpsc::Receiver<String>,
}

impl Program {
    fn start(data: &std::path::Path) -> Program {
        use std::io::BufRead;
        let mut child = std::process::Command::new(env!("CARGO_BIN_EXE_campaign-hq"))
            .args(["--open", "--data"])
            .arg(data)
            .envs([("HQ_SHELL", "1"), ("HQ_SHELL_PIPE", "1")])
            .env_remove("HQ_PORT")
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::inherit())
            .spawn()
            .unwrap();
        let (tx, lines) = std::sync::mpsc::channel();
        let out = std::io::BufReader::new(child.stdout.take().unwrap());
        std::thread::spawn(move || out.lines().map_while(|l| l.ok()).for_each(|l| drop(tx.send(l))));
        Program { child, lines }
    }
    /// Everything it printed up to its next address, and that address.
    fn address(&self) -> (String, String) {
        let mut said = String::new();
        loop {
            let l = self.lines.recv_timeout(std::time::Duration::from_secs(60)).expect("an address");
            if let Some(a) = l.strip_prefix("HQ_ADDRESS ") {
                return (said, a.trim().to_string());
            }
            said += &l;
        }
    }
    fn close_pipe_and_wait(&mut self) -> std::process::ExitStatus {
        drop(self.child.stdin.take());
        for _ in 0..200 {
            if let Some(s) = self.child.try_wait().unwrap() {
                return s;
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        panic!("it did not stop when the app closed");
    }
}

impl Drop for Program {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// `(port, path)` of an address it printed, and the status it answers with.
fn visit(url: &str) -> (u16, String, u16) {
    use std::io::{Read, Write};
    let rest = url.strip_prefix("http://127.0.0.1:").unwrap();
    let (port, path) = rest.split_once('/').unwrap();
    let mut s = std::net::TcpStream::connect(("127.0.0.1", port.parse::<u16>().unwrap())).unwrap();
    write!(s, "GET /{path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n").unwrap();
    let mut text = String::new();
    s.read_to_string(&mut text).unwrap();
    (port.parse().unwrap(), path.to_string(), text[9..12].parse().unwrap())
}

#[test]
fn a_second_start_finds_its_own_copy_and_never_another_one() {
    use std::io::Write;
    let (da, db) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let running = |d: &tempfile::TempDir| d.path().join("running.json");
    let mut a = Program::start(da.path());
    let (_, first) = a.address();
    let (port, path, status) = visit(&first);
    assert!(path.starts_with("auth/who/") && status == 200, "{path} {status}");

    // The question may wait on the screen for days.
    {
        let c = hq_core::rusqlite::Connection::open(hq_core::Config::new(da.path()).db_path()).unwrap();
        let week = hq_core::time::now_utc() + hq_core::chrono::Duration::days(7);
        let token = path.rsplit('/').next().unwrap();
        assert!(hq_core::auth::find_invite(&c, token, "login_link", week).unwrap().is_some());
    }

    // Asked down the pipe: a new address, which works too.
    a.child.stdin.as_mut().unwrap().write_all(b"open\n").unwrap();
    let (_, second) = a.address();
    assert_ne!(first, second);
    assert_eq!((visit(&second).0, visit(&second).2), (port, 200));

    // Opened again on the same folder: it finds the copy that runs.
    let (said, again) = Program::start(da.path()).address();
    assert!(said.contains("already running"), "{said}");
    assert_eq!((visit(&again).0, visit(&again).2), (port, 200));
    // Also when that copy is an older version, whose note has no id.
    let note = std::fs::read(running(&da)).unwrap();
    let old = format!("{{\"port\":{port},\"pid\":1}}");
    std::fs::write(running(&da), &old).unwrap();
    let (said, again) = Program::start(da.path()).address();
    assert!(said.contains("already running") && visit(&again).2 == 200, "{said}");

    // Another folder whose old note names the port `a` is on now: `a` is not taken for its own copy.
    for left in [old.clone().into_bytes(), format!("{{\"port\":{port},\"pid\":1,\"instance\":\"other\"}}").into_bytes()] {
        std::fs::write(running(&db), left).unwrap();
        let mut b = Program::start(db.path());
        let (said, own) = b.address();
        assert!(!said.contains("already running"), "{said}");
        let (p, _, status) = visit(&own);
        assert!(p != port && status == 200, "{own} {status}");
        assert!(b.close_pipe_and_wait().success());
    }

    // Two at the same moment never fight over a port.
    let dirs: Vec<_> = (0..4).map(|_| tempfile::tempdir().unwrap()).collect();
    let many: Vec<_> = dirs.iter().map(|d| Program::start(d.path())).collect();
    let mut ports: Vec<u16> = many.iter().map(|p| visit(&p.address().1)).map(|(p, _, s)| if s == 200 { p } else { 0 }).collect();
    ports.sort();
    ports.dedup();
    assert!(ports.len() == 4 && ports[0] != 0, "{ports:?}");
    drop(many);

    // The app closing its pipe stops the program in good order, with nothing left saying it runs.
    std::fs::write(running(&da), note).unwrap();
    assert!(a.close_pipe_and_wait().success());
    assert!(!running(&da).exists());
}

/// A new copy signs its first person in under a made-up name; the screens are told so they can ask for the real one.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_made_up_name_is_flagged_until_the_person_gives_their_own() {
    let t = hq_devkit::test::app(hq_server::modules()).await;
    let owner = t.as_role(hq_core::auth::Role::Owner);
    let (_, b) = owner.get("/api/bootstrap").await;
    assert_eq!(b["campaign"]["stand_in_your_name"], true, "{b}");
    let (status, r) = owner.patch("/api/team/me", hq_core::serde_json::json!({ "name": "Sam Ortiz" })).await;
    assert!(status.is_success(), "{r}");
    let (_, b) = owner.get("/api/bootstrap").await;
    assert_eq!(b["campaign"]["stand_in_your_name"], false, "{b}");
}
