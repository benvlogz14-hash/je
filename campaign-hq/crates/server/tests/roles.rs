//! What each role gets from the main pages and actions, and the backup round trip.

use axum::http::Method;
use hq_core::auth::Role;
use hq_core::prelude::*;
use hq_devkit::test::app;

const ROLES: [Role; 4] = [Role::Viewer, Role::Candidate, Role::Staff, Role::Owner];

/// `(method, path, viewer, candidate, staff, owner)`: true = let in (any answer but "not allowed").
const TABLE: &[(&str, &str, [bool; 4])] = &[
    ("GET", "/api/bootstrap", [true, true, true, true]),
    ("GET", "/api/home/search?q=an", [true, true, true, true]),
    ("GET", "/api/fundraising/donors", [false, true, true, true]),
    ("GET", "/api/people", [false, true, true, true]),
    ("GET", "/api/people/export.csv", [false, false, false, true]),
    ("GET", "/api/inbox/conversations", [false, true, true, true]),
    ("GET", "/api/team/data/export", [false, false, false, true]),
    ("GET", "/api/settings/backup", [false, false, false, true]),
    ("GET", "/api/team/data/summary", [false, false, false, true]),
    ("GET", "/api/team/people/manage", [false, false, false, true]),
    ("POST", "/api/team/people/invite", [false, false, false, true]),
    ("PATCH", "/api/settings/campaign", [false, false, false, true]),
    ("POST", "/api/team/data/sample", [false, false, false, true]),
    ("POST", "/api/broadcasts", [false, false, true, true]),
    ("POST", "/api/flows", [false, false, true, true]),
];

#[tokio::test]
async fn each_role_gets_only_its_own_doors() {
    let t = app(hq_server::modules()).await;
    let mut wrong = Vec::new();
    for (method, path, allowed) in TABLE {
        for (role, ok) in ROLES.iter().zip(allowed) {
            let m: Method = method.parse().unwrap();
            let body = (m != Method::GET).then(|| json!({}));
            let status = t.as_role(*role).send(m, path, body).await.status.as_u16();
            if (status != 403) != *ok || status >= 500 {
                wrong.push(format!("{method} {path} as {}: {status}", role.as_str()));
            }
        }
    }
    assert!(wrong.is_empty(), "{wrong:#?}");
    for (method, path, _) in TABLE.iter().filter(|r| r.1 != "/api/bootstrap") {
        let body = (*method != "GET").then(|| json!({}));
        let status = t.anonymous().send(method.parse().unwrap(), path, body).await.status.as_u16();
        assert_eq!(status, 401, "{method} {path} signed out");
    }
}

#[tokio::test]
async fn a_backup_carries_the_files_and_restores_without_anything_that_could_send() {
    let t = app(hq_server::modules()).await;
    let f = hq_core::files::store(&t.state, "receipt.txt", Some("text/plain"), b"lunch 12.50".to_vec(), Some("receipt"), None)
        .await
        .unwrap();
    t.state.secrets.set("google.client_secret", "shh").await.unwrap();
    t.conn()
        .execute_batch(
            "INSERT INTO out_blasts (id, channel, name, status, created_at, updated_at) VALUES ('b1', 'sms', 'Half sent', 'sending', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
             INSERT INTO out_messages (id, blast_id, channel, direction, address, status, at) VALUES ('m1', 'b1', 'sms', 'out', '+13035550100', 'queued', '2026-01-01T00:00:00Z');",
        )
        .unwrap();
    let dir = tempfile::tempdir().unwrap();
    let copy = dir.path().join("restore-pending.sqlite");
    hq_core::restore::write_backup(&t.conn(), &t.state.cfg.files_dir(), &copy).unwrap();

    let known: Vec<String> = t
        .conn()
        .prepare("SELECT id FROM _migrations")
        .unwrap()
        .query_map([], |r| r.get(0))
        .unwrap()
        .collect::<std::result::Result<_, _>>()
        .unwrap();
    hq_core::restore::check_backup(&copy, &known).unwrap();
    assert!(hq_core::restore::check_backup(&copy, &[]).unwrap_err().message().contains("newer"));
    let junk = dir.path().join("junk");
    std::fs::write(&junk, "hello").unwrap();
    assert!(hq_core::restore::check_backup(&junk, &known).is_err());

    // A "new computer": an empty folder with only the chosen file in it.
    let cfg = hq_core::state::Config::new(dir.path());
    assert!(hq_core::restore::apply_pending(dir.path(), &cfg.db_path(), &cfg.files_dir()).unwrap());
    assert_eq!(std::fs::read(cfg.files_dir().join(&f.id)).unwrap(), b"lunch 12.50");
    let c = hq_core::rusqlite::Connection::open(cfg.db_path()).unwrap();
    let n = |sql: &str| c.query_row(sql, [], |r| r.get::<_, i64>(0)).unwrap();
    assert_eq!(n("SELECT COUNT(*) FROM secrets"), 0);
    assert_eq!(n("SELECT COUNT(*) FROM out_blasts WHERE status = 'cancelled'"), 1, "a half-sent text never carries on");
    assert_eq!(n("SELECT COUNT(*) FROM out_messages WHERE status = 'queued'"), 0);
    assert_eq!(n("SELECT COUNT(*) FROM users"), t.conn().query_row("SELECT COUNT(*) FROM users", [], |r| r.get::<_, i64>(0)).unwrap());
    assert_eq!(n("SELECT COUNT(*) FROM sqlite_master WHERE name = '_backup_files'"), 0);
    assert!(!hq_core::restore::apply_pending(dir.path(), &cfg.db_path(), &cfg.files_dir()).unwrap());
}

#[tokio::test]
async fn a_damaged_file_says_so_and_an_empty_key_is_made_again() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("x.db");
    std::fs::write(&db, "not a database at all, just some words that are long enough to be read as a header ......").unwrap();
    let why = hq_core::db::Db::open(&db).err().unwrap().message();
    assert!(why.contains("damaged"), "{why}");
    std::fs::write(dir.path().join("secret.key"), "").unwrap();
    hq_core::settings::load_secret_key(dir.path()).unwrap();
    assert!(std::fs::metadata(dir.path().join("secret.key")).unwrap().len() > 30);
}
