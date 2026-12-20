//! The database helpers, migrations, settings, secrets and the job queue.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

use hq_core::prelude::*;
use hq_core::{app, jobs, migrate};
use hq_devkit::test::app as test_app;

#[tokio::test]
async fn rows_map_types_and_the_json_rule() {
    let app = test_app(vec![]).await;
    let c = app.conn();
    c.execute_batch(
        "CREATE TABLE t (id TEXT, n INTEGER, f REAL, flag INTEGER, empty TEXT, fields_json TEXT, bad_json TEXT,
                         null_json TEXT, b BLOB);
         INSERT INTO t VALUES ('a', 42, 1.5, 1, NULL, '{\"k\":[1,2]}', 'not json', NULL, x'0102');
         INSERT INTO t VALUES ('b', -7, 0.25, 0, NULL, '[]', '\"text\"', NULL, NULL);",
    )
    .unwrap();
    let rows = db::rows(&c, "SELECT * FROM t ORDER BY id", []).unwrap();
    assert_eq!(rows.len(), 2);
    let a = &rows[0];
    assert_eq!(a["id"], "a");
    assert_eq!(a["n"], 42);
    assert_eq!(a["f"], 1.5);
    assert_eq!(a["flag"], 1, "flags stay 0 or 1");
    assert!(a["empty"].is_null());
    assert_eq!(
        a["fields"],
        json!({ "k": [1, 2] }),
        "fields_json comes back as fields"
    );
    assert!(a.get("fields_json").is_none());
    assert_eq!(a["bad"], "not json", "text that is not JSON stays text");
    assert!(a["null"].is_null());
    assert_eq!(a["b"], "AQI=");
    assert_eq!(rows[1]["fields"], json!([]));
    assert_eq!(rows[1]["bad"], "text");
    assert_eq!(rows[1]["flag"], 0);

    let one = db::row(&c, "SELECT id, fields_json FROM t WHERE id = ?1", ["b"])
        .unwrap()
        .unwrap();
    assert_eq!(one, json!({ "id": "b", "fields": [] }));
    assert!(db::row(&c, "SELECT * FROM t WHERE id = 'zzz'", [])
        .unwrap()
        .is_none());
    let n: i64 = db::one(&c, "SELECT COUNT(*) FROM t", []).unwrap();
    assert_eq!(n, 2);
    assert_eq!(db::exec(&c, "UPDATE t SET n = n + 1", []).unwrap(), 2);
    // Aliases follow the rule too.
    let r = db::row(&c, "SELECT '{\"x\":1}' AS extra_json", [])
        .unwrap()
        .unwrap();
    assert_eq!(r, json!({ "extra": { "x": 1 } }));
}

#[tokio::test]
async fn call_and_tx() {
    let app = test_app(vec![]).await;
    let state = app.state.clone();
    state
        .db
        .call(|c| {
            c.execute_batch("CREATE TABLE k (v INTEGER)")?;
            Ok(())
        })
        .await
        .unwrap();
    // An error inside tx rolls everything back.
    let r: Result<()> = state
        .db
        .tx(|tx| {
            tx.execute("INSERT INTO k VALUES (1)", [])?;
            Err(invalid("stop"))
        })
        .await;
    assert!(r.is_err());
    let n: i64 = state
        .db
        .call(|c| db::one(c, "SELECT COUNT(*) FROM k", []))
        .await
        .unwrap();
    assert_eq!(n, 0);
    // Fifty requests at once on a pool of eight connections all finish.
    let mut handles = Vec::new();
    for i in 0..50 {
        let s = state.clone();
        handles.push(tokio::spawn(async move {
            s.db.tx(move |tx| {
                tx.execute("INSERT INTO k VALUES (?1)", [i])?;
                Ok(())
            })
            .await
        }));
    }
    for h in handles {
        h.await.unwrap().unwrap();
    }
    let n: i64 = state
        .db
        .call(|c| db::one(c, "SELECT COUNT(*) FROM k", []))
        .await
        .unwrap();
    assert_eq!(n, 50);
}

#[tokio::test]
async fn migrations_run_once_and_refuse_edits() {
    let app = test_app(vec![]).await;
    let mut c = app.conn();
    // The kernel's seven ran in order.
    let ids: Vec<String> = c
        .prepare("SELECT id FROM _migrations ORDER BY rowid")
        .unwrap()
        .query_map([], |r| r.get(0))
        .unwrap()
        .collect::<hq_core::rusqlite::Result<_>>()
        .unwrap();
    assert_eq!(
        ids,
        migrate::CORE
            .iter()
            .map(|(i, _)| i.to_string())
            .collect::<Vec<_>>()
    );
    assert!(
        migrate::run(&mut c, migrate::CORE).unwrap().is_empty(),
        "nothing runs twice"
    );
    let list: &[(&str, &str)] = &[("test_001_a", "CREATE TABLE test_a (x INTEGER);")];
    assert_eq!(
        migrate::run(&mut c, list).unwrap(),
        vec!["test_001_a".to_string()]
    );
    assert!(migrate::run(&mut c, list).unwrap().is_empty());
    let changed: &[(&str, &str)] = &[("test_001_a", "CREATE TABLE test_a (x INTEGER, y TEXT);")];
    let e = migrate::run(&mut c, changed).unwrap_err();
    assert!(
        e.reason().contains("changed after it ran"),
        "{}",
        e.reason()
    );
    // A failing migration leaves nothing behind.
    let broken: &[(&str, &str)] = &[("test_002_b", "CREATE TABLE test_b (x INTEGER); NOT SQL;")];
    assert!(migrate::run(&mut c, broken).is_err());
    let exists: i64 = db::one(
        &c,
        "SELECT COUNT(*) FROM sqlite_master WHERE name = 'test_b'",
        [],
    )
    .unwrap();
    assert_eq!(exists, 0);
}

static MOD_MIGRATIONS: &[(&str, &str)] = &[(
    "notes_001_notes",
    "CREATE TABLE notes_notes (id TEXT PRIMARY KEY);",
)];
fn notes_routes() -> Router<AppState> {
    Router::new()
}

#[tokio::test]
async fn module_migrations_and_prefix_rule() {
    let app = test_app(vec![
        ModuleDef::new("notes", notes_routes).migrations(MOD_MIGRATIONS)
    ])
    .await;
    let n: i64 = db::one(
        &app.conn(),
        "SELECT COUNT(*) FROM _migrations WHERE id = 'notes_001_notes'",
        [],
    )
    .unwrap();
    assert_eq!(n, 1);
    static WRONG: &[(&str, &str)] = &[("001_oops", "SELECT 1;")];
    let dir = tempfile::tempdir().unwrap();
    let r = app::boot(
        Config::new(dir.path()),
        &[ModuleDef::new("notes", notes_routes).migrations(WRONG)],
    )
    .await;
    assert!(r.is_err());
}

#[tokio::test]
async fn settings_round_trip_and_publish() {
    let app = test_app(vec![]).await;
    let s = &app.state.settings;
    let mut rx = app.state.bus.subscribe();
    assert_eq!(s.get::<i64>("ai.monthly_budget_cents").await.unwrap(), None);
    assert_eq!(
        s.get_or("ai.monthly_budget_cents", 4000i64).await.unwrap(),
        4000
    );
    s.set(
        "finance.limits",
        &json!({ "individual_cents": 350000 }),
        Some("usr_x"),
    )
    .await
    .unwrap();
    let v: Value = s.get("finance.limits").await.unwrap().unwrap();
    assert_eq!(v["individual_cents"], 350000);
    let ev = rx.recv().await.unwrap();
    assert_eq!(ev.topic, "settings.changed");
    assert_eq!(
        ev.data,
        json!({ "key": "finance.limits" }),
        "events carry the key, never the value"
    );
    // A value that no longer fits the type reads as None.
    assert_eq!(s.get::<i64>("finance.limits").await.unwrap(), None);
    s.delete("finance.limits").await.unwrap();
    assert!(s.get::<Value>("finance.limits").await.unwrap().is_none());
    let by: Option<String> = None;
    let _ = by;
    s.set("a_b.c", &1, None).await.unwrap();
    s.set("axb.c", &2, None).await.unwrap();
    let pref = s.with_prefix("a_b.").await.unwrap();
    assert_eq!(pref.len(), 1, "an underscore in a prefix is not a wildcard");
}

#[tokio::test]
async fn secrets_are_encrypted_at_rest() {
    let app = test_app(vec![]).await;
    let sec = &app.state.secrets;
    sec.set("actblue.client_secret", "s3cr3t-value-123")
        .await
        .unwrap();
    assert_eq!(
        sec.get("actblue.client_secret").await.unwrap().as_deref(),
        Some("s3cr3t-value-123")
    );
    assert!(sec.has("actblue.client_secret").await.unwrap());
    assert_eq!(sec.get("nope").await.unwrap(), None);
    let (nonce, value): (Vec<u8>, Vec<u8>) = app
        .conn()
        .query_row(
            "SELECT nonce, value FROM secrets WHERE key = 'actblue.client_secret'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(nonce.len(), 24);
    assert!(
        !value.windows(6).any(|w| w == b"s3cr3t"),
        "the stored bytes are not the plain text"
    );
    // Same value twice: different nonce and bytes.
    sec.set("actblue.client_secret", "s3cr3t-value-123")
        .await
        .unwrap();
    let (nonce2, value2): (Vec<u8>, Vec<u8>) = app
        .conn()
        .query_row(
            "SELECT nonce, value FROM secrets WHERE key = 'actblue.client_secret'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_ne!(nonce, nonce2);
    assert_ne!(value, value2);
    // Moved to another key name: refuses to decrypt (the name is bound in).
    app.conn()
        .execute(
            "UPDATE secrets SET key = 'channel.x.token' WHERE key = 'actblue.client_secret'",
            [],
        )
        .unwrap();
    assert!(sec.get("channel.x.token").await.is_err());
    // A different secret key cannot read it either.
    let other = hq_core::Secrets::new(app.state.db.clone(), [7u8; 32]);
    sec.set("google.token", "abc").await.unwrap();
    let e = other.get("google.token").await.unwrap_err();
    assert_eq!(e.status(), 500);
    assert!(!e.message().contains("abc"));
    sec.set("channel.chn_1.token", "a").await.unwrap();
    sec.set("channel.chn_1.app", "b").await.unwrap();
    assert_eq!(sec.delete_prefix("channel.chn_1.").await.unwrap(), 2);
}

#[tokio::test]
async fn the_secret_key_file_is_private_and_reused() {
    let dir = tempfile::tempdir().unwrap();
    if std::env::var("HQ_SECRET_KEY").is_ok() {
        return;
    }
    let a = hq_core::settings::load_secret_key(dir.path()).unwrap();
    let b = hq_core::settings::load_secret_key(dir.path()).unwrap();
    assert_eq!(a, b);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(dir.path().join("secret.key"))
            .unwrap()
            .permissions()
            .mode();
        assert_eq!(mode & 0o777, 0o600);
    }
    std::fs::write(dir.path().join("secret.key"), "short").unwrap();
    let dir2 = tempfile::tempdir().unwrap();
    std::fs::write(dir2.path().join("secret.key"), "short").unwrap();
    assert!(hq_core::settings::load_secret_key(dir2.path()).is_err());
}

// ----- jobs ------------------------------------------------------------------------------------------------------

static RUNS: AtomicUsize = AtomicUsize::new(0);
static FAILS: AtomicUsize = AtomicUsize::new(0);
static TICKS: AtomicUsize = AtomicUsize::new(0);

fn job_handlers(r: &mut JobRegistry) {
    r.on("test.ok", |_state: AppState, job: Job| async move {
        assert_eq!(job.payload["n"], 1);
        RUNS.fetch_add(1, Ordering::SeqCst);
        Ok(())
    });
    r.on("test.fail", |_state: AppState, job: Job| async move {
        FAILS.fetch_add(1, Ordering::SeqCst);
        if job.payload["panic"] == true {
            panic!("boom");
        }
        Err(upstream("Meta said no."))
    });
    r.on("test.tick", |_state: AppState, _job: Job| async move {
        TICKS.fetch_add(1, Ordering::SeqCst);
        Ok(())
    });
    r.every("test.tick", Duration::from_secs(3600));
}

fn jobs_module() -> ModuleDef {
    ModuleDef::new("jobtest", notes_routes).jobs(job_handlers)
}

#[tokio::test]
async fn jobs_run_retry_fail_unique_every_and_recover() {
    let app = test_app(vec![jobs_module()]).await;
    let st = app.state.clone();

    // `every` scheduled a first run at startup, with its key.
    let every: i64 = db::one(
        &app.conn(),
        "SELECT COUNT(*) FROM jobs WHERE key = 'every:test.tick' AND status = 'queued'",
        [],
    )
    .unwrap();
    assert_eq!(every, 1);

    let id = st.jobs.enqueue("test.ok", json!({ "n": 1 })).await.unwrap();
    let before = RUNS.load(Ordering::SeqCst);
    app.run_jobs().await;
    assert_eq!(RUNS.load(Ordering::SeqCst), before + 1);
    let row = st.jobs.get(&id).await.unwrap().unwrap();
    assert_eq!(row["status"], "done");
    assert_eq!(row["attempts"], 1);
    // The repeating job ran and the next one is queued an hour later.
    assert!(TICKS.load(Ordering::SeqCst) >= 1);
    let next: String = db::one(
        &app.conn(),
        "SELECT run_at FROM jobs WHERE key = 'every:test.tick' AND status = 'queued'",
        [],
    )
    .unwrap();
    assert!(next > time::fmt(time::now_utc() + hq_core::chrono::Duration::minutes(59)));

    // Retried with a growing delay up to five times, then failed with a plain reason.
    let fid = st.jobs.enqueue("test.fail", json!({})).await.unwrap();
    let f0 = FAILS.load(Ordering::SeqCst);
    app.run_jobs().await;
    assert_eq!(FAILS.load(Ordering::SeqCst) - f0, 5);
    let row = st.jobs.get(&fid).await.unwrap().unwrap();
    assert_eq!(row["status"], "failed");
    assert_eq!(row["attempts"], 5);
    assert_eq!(row["last_error"], "Meta said no.");
    let failed = st.db.call(|c| jobs::recent(c, "failed", 10)).await.unwrap();
    assert_eq!(failed.len(), 1);
    // A failed job can be queued again by a person.
    assert!(st.jobs.retry(&fid).await.unwrap());
    assert_eq!(
        st.jobs.get(&fid).await.unwrap().unwrap()["status"],
        "queued"
    );
    st.jobs.cancel(&fid).await.unwrap();

    // A panic is a failure, not a crash.
    let pid = st
        .jobs
        .enqueue("test.fail", json!({ "panic": true }))
        .await
        .unwrap();
    app.run_jobs().await;
    let row = st.jobs.get(&pid).await.unwrap().unwrap();
    assert_eq!(row["status"], "failed");
    assert!(row["last_error"].as_str().unwrap().contains("panic"));

    // One live job per key.
    let when = time::now_utc() + hq_core::chrono::Duration::hours(1);
    let a = st
        .jobs
        .enqueue_unique("test.ok", "k:1", json!({ "n": 1 }), when)
        .await
        .unwrap();
    let b = st
        .jobs
        .enqueue_unique("test.ok", "k:1", json!({ "n": 1 }), when)
        .await
        .unwrap();
    assert_eq!(a, b);
    assert_eq!(st.jobs.cancel_key("k:1").await.unwrap(), 1);
    let c2 = st
        .jobs
        .enqueue_unique("test.ok", "k:1", json!({ "n": 1 }), when)
        .await
        .unwrap();
    assert_ne!(a, c2, "a cancelled job frees its key");

    // A job in the future does not run yet.
    let later = st
        .jobs
        .enqueue_at("test.ok", json!({ "n": 1 }), when)
        .await
        .unwrap();
    app.run_jobs().await;
    assert_eq!(
        st.jobs.get(&later).await.unwrap().unwrap()["status"],
        "queued"
    );

    // A job left running by a restart is queued again at the next start.
    let lost = st.jobs.enqueue("test.ok", json!({ "n": 1 })).await.unwrap();
    app.conn()
        .execute(
            "UPDATE jobs SET status = 'running', attempts = 1 WHERE id = ?1",
            [&lost],
        )
        .unwrap();
    app.run_jobs().await;
    assert_eq!(
        st.jobs.get(&lost).await.unwrap().unwrap()["status"],
        "running"
    );
    st.jobs.prepare().await.unwrap();
    assert_eq!(
        st.jobs.get(&lost).await.unwrap().unwrap()["status"],
        "queued"
    );
    app.run_jobs().await;
    let row = st.jobs.get(&lost).await.unwrap().unwrap();
    assert_eq!(row["status"], "done");
    assert_eq!(row["attempts"], 2);
    // prepare does not add a second repeating job.
    let every: i64 = db::one(&app.conn(), "SELECT COUNT(*) FROM jobs WHERE key = 'every:test.tick' AND status IN ('queued','running')", []).unwrap();
    assert_eq!(every, 1);
    // A job nobody here handles waits instead of failing.
    let other = st.jobs.enqueue("someone.else", json!({})).await.unwrap();
    app.run_jobs().await;
    assert_eq!(
        st.jobs.get(&other).await.unwrap().unwrap()["status"],
        "queued"
    );
}

#[tokio::test]
async fn retry_delays_grow() {
    let app = test_app(vec![jobs_module()]).await;
    let st = app.state.clone();
    st.jobs.set_retry_base(Duration::from_secs(30));
    let id = st.jobs.enqueue("test.fail", json!({})).await.unwrap();
    app.run_jobs().await;
    let row = st.jobs.get(&id).await.unwrap().unwrap();
    assert_eq!(row["status"], "queued");
    assert_eq!(row["attempts"], 1);
    let run_at = time::parse(row["run_at"].as_str().unwrap()).unwrap();
    let wait = (run_at - time::now_utc()).num_seconds();
    assert!(
        (25..=31).contains(&wait),
        "first retry after about 30 s, got {wait}"
    );
}

#[tokio::test]
async fn the_worker_runs_jobs_and_stops_cleanly() {
    let app = test_app(vec![jobs_module()]).await;
    let st = app.state.clone();
    app::start(&st);
    let id = st.jobs.enqueue("test.ok", json!({ "n": 1 })).await.unwrap();
    let mut done = false;
    for _ in 0..50 {
        if st.jobs.get(&id).await.unwrap().unwrap()["status"] == "done" {
            done = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(done, "the worker ran the job");
    let t = std::time::Instant::now();
    app::shutdown(&st).await;
    assert!(t.elapsed() < Duration::from_secs(5));
}

#[tokio::test]
async fn progress_publishes_an_event() {
    let app = test_app(vec![jobs_module()]).await;
    let st = app.state.clone();
    let id = st
        .jobs
        .enqueue_at(
            "test.ok",
            json!({ "n": 1 }),
            time::now_utc() + hq_core::chrono::Duration::hours(1),
        )
        .await
        .unwrap();
    let job = Job {
        id: id.clone(),
        kind: "test.ok".into(),
        key: None,
        payload: json!({}),
        attempts: 1,
        max_attempts: 5,
    };
    let mut rx = st.bus.subscribe();
    job.progress(&st, 0.5, "Halfway there").await.unwrap();
    let ev = rx.recv().await.unwrap();
    assert_eq!(ev.topic, "jobs.progress");
    assert_eq!(ev.data["progress"], 0.5);
    let row = st.jobs.get(&id).await.unwrap().unwrap();
    assert_eq!(row["note"], "Halfway there");
    let _ = Arc::new(());
}
