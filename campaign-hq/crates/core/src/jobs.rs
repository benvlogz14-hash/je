//! The job queue: anything delayed, repeated or slow. Jobs live in the `jobs` table, so they survive a restart.
//!
//! - A failed job is retried with a growing delay (30 s, 2 min, 8 min, 32 min) up to `max_attempts` (5), then
//!   marked failed with a plain reason.
//! - `enqueue_unique` keeps one live (queued or running) job per key.
//! - `every` repeats a job while the server runs (key `every:<kind>`; the first run is at startup).
//! - Jobs left running by a restart are queued again at startup. Handlers must be safe to run twice.
//! - At most 4 jobs run at once. Jobs whose kind has no handler in this program wait (another module owns them).

use std::collections::HashMap;
use std::future::Future;
use std::panic::AssertUnwindSafe;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::Duration;

use chrono::{DateTime, Utc};
use futures::future::BoxFuture;
use futures::FutureExt;
use rusqlite::{Connection, OptionalExtension};
use serde::Serialize;
use serde_json::{json, Value};
use tokio::sync::{watch, Notify, Semaphore};
use tokio::task::JoinHandle;

use crate::db::{self, Db};
use crate::error::{AppError, Result};
use crate::ids;
use crate::state::AppState;
use crate::time;

pub const MAX_ATTEMPTS: i64 = 5;
pub const MAX_CONCURRENT: usize = 4;

/// A job as its handler receives it.
#[derive(Clone, Debug, Serialize)]
pub struct Job {
    pub id: String,
    pub kind: String,
    pub key: Option<String>,
    pub payload: Value,
    /// 1 on the first run.
    pub attempts: i64,
    pub max_attempts: i64,
}

impl Job {
    /// Reports progress (0.0 to 1.0) with a short plain note; publishes `jobs.progress`.
    pub async fn progress(&self, state: &AppState, fraction: f64, note: &str) -> Result<()> {
        let id = self.id.clone();
        let n = note.to_string();
        let f = fraction.clamp(0.0, 1.0);
        state
            .db
            .call(move |c| {
                c.execute(
                    "UPDATE jobs SET progress = ?2, note = ?3 WHERE id = ?1",
                    rusqlite::params![id, f, n],
                )?;
                Ok(())
            })
            .await?;
        state.bus.publish(
            "jobs.progress",
            json!({ "id": self.id, "kind": self.kind, "progress": f, "note": note }),
        );
        Ok(())
    }

    /// Is this the last try?
    pub fn last_attempt(&self) -> bool {
        self.attempts >= self.max_attempts
    }
}

type Handler = Arc<dyn Fn(AppState, Job) -> BoxFuture<'static, Result<()>> + Send + Sync>;

/// Where modules register their job handlers (`ModuleDef::jobs`).
#[derive(Default, Clone)]
pub struct JobRegistry {
    handlers: HashMap<String, Handler>,
    every: Vec<(String, Duration)>,
}

impl JobRegistry {
    pub fn new() -> JobRegistry {
        JobRegistry::default()
    }

    /// `r.on("actblue.sync", |state: AppState, job: Job| async move { /* ... */ Ok(()) });`
    pub fn on<F, Fut>(&mut self, kind: &str, f: F)
    where
        F: Fn(AppState, Job) -> Fut + Send + Sync + 'static,
        Fut: Future<Output = Result<()>> + Send + 'static,
    {
        self.handlers
            .insert(kind.to_string(), Arc::new(move |s, j| f(s, j).boxed()));
    }

    /// `r.every("actblue.sync", Duration::from_secs(15 * 60));` repeats while the server runs.
    pub fn every(&mut self, kind: &str, interval: Duration) {
        self.every.retain(|(k, _)| k != kind);
        self.every.push((kind.to_string(), interval));
    }

    pub fn kinds(&self) -> Vec<String> {
        let mut v: Vec<String> = self.handlers.keys().cloned().collect();
        v.sort();
        v
    }

    pub fn has(&self, kind: &str) -> bool {
        self.handlers.contains_key(kind)
    }

    fn interval_for(&self, kind: &str) -> Option<Duration> {
        self.every.iter().find(|(k, _)| k == kind).map(|(_, d)| *d)
    }
}

struct QueueInner {
    notify: Notify,
    retry_base_ms: AtomicU64,
    shutdown: watch::Sender<bool>,
    worker: Mutex<Option<JoinHandle<()>>>,
    registry: RwLock<Arc<JobRegistry>>,
}

#[derive(Clone)]
pub struct JobQueue {
    db: Db,
    inner: Arc<QueueInner>,
}

/// Inserts a job inside a connection or transaction you hold. With a key, an existing live job with that key
/// is kept and its id returned. Call `state.jobs.wake()` after the transaction commits.
pub fn insert(
    c: &Connection,
    kind: &str,
    key: Option<&str>,
    payload: &Value,
    run_at: DateTime<Utc>,
    max_attempts: Option<i64>,
) -> Result<String> {
    let id = ids::new_id("job");
    let n = c.execute(
        "INSERT OR IGNORE INTO jobs (id, kind, key, payload, status, run_at, attempts, max_attempts, created_at)
         VALUES (?1, ?2, ?3, ?4, 'queued', ?5, 0, ?6, ?7)",
        rusqlite::params![
            id,
            kind,
            key,
            serde_json::to_string(payload)?,
            time::fmt(run_at),
            max_attempts.unwrap_or(MAX_ATTEMPTS),
            time::now()
        ],
    )?;
    if n == 1 {
        return Ok(id);
    }
    let existing: Option<String> = c
        .query_row(
            "SELECT id FROM jobs WHERE key = ?1 AND status IN ('queued','running')",
            [key],
            |r| r.get(0),
        )
        .optional()?;
    existing.ok_or_else(|| crate::error::internal("job insert was ignored without a live job"))
}

impl JobQueue {
    pub fn new(db: Db) -> JobQueue {
        let (tx, _) = watch::channel(false);
        JobQueue {
            db,
            inner: Arc::new(QueueInner {
                notify: Notify::new(),
                retry_base_ms: AtomicU64::new(30_000),
                shutdown: tx,
                worker: Mutex::new(None),
                registry: RwLock::new(Arc::new(JobRegistry::default())),
            }),
        }
    }

    /// Queues a job to run now. Returns its id.
    pub async fn enqueue(&self, kind: &str, payload: Value) -> Result<String> {
        self.enqueue_at(kind, payload, time::now_utc()).await
    }

    /// Queues a job to run at a UTC time.
    pub async fn enqueue_at(
        &self,
        kind: &str,
        payload: Value,
        when: DateTime<Utc>,
    ) -> Result<String> {
        let k = kind.to_string();
        let id = self
            .db
            .call(move |c| insert(c, &k, None, &payload, when, None))
            .await?;
        self.wake();
        Ok(id)
    }

    /// Queues a job unless a live (queued or running) job with the same key exists; returns the live job's id.
    /// `state.jobs.enqueue_unique("schedule.sync", "schedule.sync", json!({}), when_utc)` (kind, key, payload, when).
    pub async fn enqueue_unique(
        &self,
        kind: &str,
        key: &str,
        payload: Value,
        when: DateTime<Utc>,
    ) -> Result<String> {
        let (k, ky) = (kind.to_string(), key.to_string());
        let id = self
            .db
            .call(move |c| insert(c, &k, Some(&ky), &payload, when, None))
            .await?;
        self.wake();
        Ok(id)
    }

    /// Cancels the queued job with this key (a running one finishes). Returns how many were cancelled.
    pub async fn cancel_key(&self, key: &str) -> Result<usize> {
        let k = key.to_string();
        self.db
            .call(move |c| {
                Ok(c.execute(
                    "UPDATE jobs SET status = 'cancelled', finished_at = ?2 WHERE key = ?1 AND status = 'queued'",
                    rusqlite::params![k, time::now()],
                )?)
            })
            .await
    }

    /// Cancels one queued job by id. A repeating job only skips this run: the next one stays scheduled.
    pub async fn cancel(&self, id: &str) -> Result<bool> {
        let i = id.to_string();
        let reg = self.registry();
        self.db
            .tx(move |tx| {
                let found: Option<(String, Option<String>, String)> = tx
                    .query_row(
                        "SELECT kind, key, run_at FROM jobs WHERE id = ?1 AND status = 'queued'",
                        [&i],
                        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                    )
                    .optional()?;
                let Some((kind, key, run_at)) = found else { return Ok(false) };
                tx.execute(
                    "UPDATE jobs SET status = 'cancelled', finished_at = ?2 WHERE id = ?1",
                    rusqlite::params![i, time::now()],
                )?;
                let key = key.filter(|k| k.starts_with("every:"));
                if let (Some(key), Some(interval)) = (key, reg.interval_for(&kind)) {
                    let step = chrono::Duration::from_std(interval).unwrap_or(chrono::Duration::minutes(5));
                    let due = time::parse(&run_at).map_or_else(time::now_utc, |t| t.max(time::now_utc()));
                    insert(tx, &kind, Some(&key), &json!({}), due + step, None)?;
                }
                Ok(true)
            })
            .await
    }

    /// Queues a failed job again, now, with a fresh set of attempts. When the same work is already waiting (a repeating
    /// job's next run), that one is brought forward to now and the failed one is put away.
    pub async fn retry(&self, id: &str) -> Result<bool> {
        let i = id.to_string();
        let ok = self
            .db
            .tx(move |tx| {
                let found: Option<Option<String>> = tx
                    .query_row("SELECT key FROM jobs WHERE id = ?1 AND status = 'failed'", [&i], |r| r.get(0))
                    .optional()?;
                let Some(key) = found else { return Ok(false) };
                let now = time::now();
                let live = match &key {
                    Some(k) => tx.execute(
                        "UPDATE jobs SET run_at = CASE status WHEN 'queued' THEN ?2 ELSE run_at END
                         WHERE key = ?1 AND status IN ('queued','running')",
                        rusqlite::params![k, now],
                    )?,
                    None => 0,
                };
                if live > 0 {
                    tx.execute("UPDATE jobs SET status = 'cancelled' WHERE id = ?1", [&i])?;
                } else {
                    tx.execute(
                        "UPDATE jobs SET status = 'queued', attempts = 0, run_at = ?2, last_error = NULL, finished_at = NULL
                         WHERE id = ?1",
                        rusqlite::params![i, now],
                    )?;
                }
                Ok(true)
            })
            .await?;
        self.wake();
        Ok(ok)
    }

    /// One job as a JSON row.
    pub async fn get(&self, id: &str) -> Result<Option<Value>> {
        let i = id.to_string();
        self.db
            .call(move |c| db::row(c, "SELECT * FROM jobs WHERE id = ?1", [i]))
            .await
    }

    /// Wakes the worker (after inserting jobs inside your own transaction).
    pub fn wake(&self) {
        self.inner.notify.notify_one();
    }

    /// The first retry waits this long; each further retry waits four times longer (tests shorten it).
    pub fn set_retry_base(&self, d: Duration) {
        self.inner
            .retry_base_ms
            .store(d.as_millis() as u64, Ordering::Relaxed);
    }

    fn retry_delay(&self, attempts: i64) -> chrono::Duration {
        let base = self.inner.retry_base_ms.load(Ordering::Relaxed) as i64;
        let factor = 4i64.saturating_pow((attempts - 1).clamp(0, 8) as u32);
        let ms = base.saturating_mul(factor).min(6 * 3600 * 1000);
        chrono::Duration::milliseconds(ms)
    }

    /// Installs the handlers (done once at startup, before the worker starts).
    pub fn set_registry(&self, r: JobRegistry) {
        *self.inner.registry.write().unwrap() = Arc::new(r);
    }

    pub fn registry(&self) -> Arc<JobRegistry> {
        self.inner.registry.read().unwrap().clone()
    }

    /// Queues jobs left running by a restart again and makes sure every repeating job is scheduled.
    pub async fn prepare(&self) -> Result<()> {
        let reg = self.registry();
        let every: Vec<String> = reg.every.iter().map(|(k, _)| k.clone()).collect();
        self.db
            .tx(move |tx| {
                let now = time::now();
                let n = tx.execute(
                    "UPDATE jobs SET status = 'queued', run_at = ?1, note = 'Started again after a restart'
                     WHERE status = 'running'",
                    [&now],
                )?;
                if n > 0 {
                    tracing::info!(jobs = n, "queued jobs left running by a restart");
                }
                // A repeating job dated far ahead (the computer's clock was wrong once) would not run for that long.
                tx.execute(
                    "UPDATE jobs SET run_at = ?1 WHERE status = 'queued' AND key LIKE 'every:%' AND run_at > ?1",
                    [&now],
                )?;
                for k in &every {
                    insert(tx, k, Some(&format!("every:{k}")), &json!({}), time::now_utc(), None)?;
                }
                Ok(())
            })
            .await
    }

    /// Starts the background worker. Call after `set_registry` and `prepare`.
    pub fn start(&self, state: AppState) {
        let q = self.clone();
        let handle = tokio::spawn(async move { q.work(state).await });
        *self.inner.worker.lock().unwrap() = Some(handle);
    }

    /// Stops claiming new jobs and waits (up to 10 seconds) for running ones to finish.
    /// Jobs still running after that are picked up again at the next start.
    pub async fn shutdown(&self) {
        let _ = self.inner.shutdown.send(true);
        self.inner.notify.notify_waiters();
        let handle = self.inner.worker.lock().unwrap().take();
        if let Some(h) = handle {
            let _ = tokio::time::timeout(Duration::from_secs(12), h).await;
        }
    }

    async fn work(&self, state: AppState) {
        let sem = Arc::new(Semaphore::new(MAX_CONCURRENT));
        let mut stop = self.inner.shutdown.subscribe();
        loop {
            if *stop.borrow() {
                break;
            }
            let permit = tokio::select! {
                p = sem.clone().acquire_owned() => match p { Ok(p) => p, Err(_) => break },
                _ = stop.changed() => break,
            };
            match self.claim().await {
                Ok(Some(job)) => {
                    let q = self.clone();
                    let st = state.clone();
                    tokio::spawn(async move {
                        q.run_one(&st, job).await;
                        drop(permit);
                    });
                }
                Ok(None) => {
                    drop(permit);
                    tokio::select! {
                        _ = self.inner.notify.notified() => {}
                        _ = tokio::time::sleep(Duration::from_millis(500)) => {}
                        _ = stop.changed() => break,
                    }
                }
                Err(e) => {
                    drop(permit);
                    tracing::error!(error = %e.reason(), "job queue could not read the jobs table");
                    tokio::time::sleep(Duration::from_secs(2)).await;
                }
            }
        }
        let _ = tokio::time::timeout(
            Duration::from_secs(10),
            sem.acquire_many(MAX_CONCURRENT as u32),
        )
        .await;
    }

    /// Takes the next due job whose kind has a handler here.
    async fn claim(&self) -> Result<Option<Job>> {
        let kinds = self.registry().kinds();
        if kinds.is_empty() {
            return Ok(None);
        }
        self.db
            .call(move |c| {
                let marks = vec!["?"; kinds.len()].join(",");
                let sql = format!(
                    "UPDATE jobs SET status = 'running', started_at = ?1, attempts = attempts + 1, progress = NULL
                     WHERE id = (SELECT id FROM jobs WHERE status = 'queued' AND run_at <= ?1 AND kind IN ({marks})
                                 ORDER BY run_at, created_at LIMIT 1)
                     RETURNING id, kind, key, payload, attempts, max_attempts"
                );
                let now = time::now();
                let mut params: Vec<&dyn rusqlite::ToSql> = vec![&now];
                for k in &kinds {
                    params.push(k);
                }
                let job = c
                    .query_row(&sql, params.as_slice(), |r| {
                        let payload: String = r.get(3)?;
                        Ok(Job {
                            id: r.get(0)?,
                            kind: r.get(1)?,
                            key: r.get(2)?,
                            payload: serde_json::from_str(&payload).unwrap_or(Value::Null),
                            attempts: r.get(4)?,
                            max_attempts: r.get(5)?,
                        })
                    })
                    .optional()?;
                Ok(job)
            })
            .await
    }

    async fn run_one(&self, state: &AppState, job: Job) {
        let reg = self.registry();
        let outcome = match reg.handlers.get(&job.kind) {
            Some(h) => {
                let fut = h(state.clone(), job.clone());
                match AssertUnwindSafe(fut).catch_unwind().await {
                    Ok(r) => r,
                    Err(_) => Err(crate::error::internal(
                        "the job stopped unexpectedly (panic)",
                    )),
                }
            }
            None => Err(crate::error::internal("no handler for this kind of job")),
        };
        if let Err(e) = self.finish(state, &job, outcome, &reg).await {
            tracing::error!(job = %job.id, error = %e.reason(), "could not record a job result");
        }
    }

    async fn finish(
        &self,
        state: &AppState,
        job: &Job,
        outcome: Result<()>,
        reg: &JobRegistry,
    ) -> Result<()> {
        let repeat = job
            .key
            .as_deref()
            .filter(|k| k.starts_with("every:"))
            .and_then(|_| reg.interval_for(&job.kind));
        let now = time::now_utc();
        let j = job.clone();
        let status = match &outcome {
            Ok(()) => "done",
            Err(_) if job.attempts < job.max_attempts => "queued",
            Err(_) => "failed",
        };
        if let Err(e) = &outcome {
            tracing::warn!(job = %job.id, kind = %job.kind, attempt = job.attempts, error = %e.reason(), "job failed");
        }
        let reason = outcome.as_ref().err().map(|e| e.reason());
        let retry_at = now + self.retry_delay(job.attempts);
        self.db
            .tx(move |tx| {
                match status {
                    "done" => {
                        tx.execute(
                            "UPDATE jobs SET status = 'done', finished_at = ?2, progress = 1, last_error = NULL WHERE id = ?1",
                            rusqlite::params![j.id, time::fmt(now)],
                        )?;
                    }
                    "queued" => {
                        tx.execute(
                            "UPDATE jobs SET status = 'queued', run_at = ?2, last_error = ?3 WHERE id = ?1",
                            rusqlite::params![j.id, time::fmt(retry_at), reason],
                        )?;
                    }
                    _ => {
                        tx.execute(
                            "UPDATE jobs SET status = 'failed', finished_at = ?2, last_error = ?3 WHERE id = ?1",
                            rusqlite::params![j.id, time::fmt(now), reason],
                        )?;
                    }
                }
                if status != "queued" {
                    if let (Some(interval), Some(key)) = (repeat, j.key.as_deref()) {
                        let next = now + chrono::Duration::from_std(interval).unwrap_or(chrono::Duration::minutes(5));
                        insert(tx, &j.kind, Some(key), &j.payload, next, None)?;
                    }
                }
                Ok(())
            })
            .await?;
        state.bus.publish(
            "jobs.progress",
            json!({ "id": job.id, "kind": job.kind, "status": status }),
        );
        Ok(())
    }

    /// Runs every due job now, one at a time, until none is due (for tests and tools; the worker does this
    /// in the background in a running server). Returns how many ran.
    pub async fn run_due(&self, state: &AppState) -> Result<usize> {
        let mut n = 0;
        while let Some(job) = self.claim().await? {
            self.run_one(state, job).await;
            n += 1;
            if n > 10_000 {
                break;
            }
        }
        Ok(n)
    }
}

/// Jobs by status for Settings, Data (`failed`, `queued`, `running`, `done`), newest first.
pub fn recent(c: &Connection, status: &str, limit: i64) -> Result<Vec<Value>> {
    db::rows(
        c,
        "SELECT id, kind, key, status, run_at, attempts, max_attempts, last_error, progress, note,
                created_at, started_at, finished_at
         FROM jobs WHERE status = ?1 ORDER BY COALESCE(finished_at, run_at) DESC LIMIT ?2",
        rusqlite::params![status, limit.clamp(1, 500)],
    )
}

/// The kernel's own housekeeping job.
pub(crate) fn core_jobs(r: &mut JobRegistry) {
    r.on("core.cleanup", |state: AppState, _job: Job| async move {
        state
            .db
            .call(|c| {
                let now = time::now_utc();
                c.execute("DELETE FROM sessions WHERE expires_at <= ?1", [time::fmt(now)])?;
                c.execute(
                    "DELETE FROM invites WHERE expires_at <= ?1",
                    [time::fmt(now - chrono::Duration::days(30))],
                )?;
                c.execute(
                    "DELETE FROM jobs WHERE status IN ('done','cancelled') AND COALESCE(finished_at, created_at) <= ?1",
                    [time::fmt(now - chrono::Duration::days(14))],
                )?;
                Ok(())
            })
            .await?;
        Ok::<(), AppError>(())
    });
    r.every("core.cleanup", Duration::from_secs(6 * 3600));
}
