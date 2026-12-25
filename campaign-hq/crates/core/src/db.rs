//! The database: SQLite in WAL mode, one file in the data folder, a small pool of connections.
//!
//! Never hold a connection across an `.await`: do the database work inside one `call` or `tx` closure.

use std::path::Path;
use std::time::Duration;

use base64::Engine;
use r2d2_sqlite::SqliteConnectionManager;
use rusqlite::types::{FromSql, ValueRef};
use rusqlite::{Connection, Params, Transaction, TransactionBehavior};
use serde_json::{Map, Value};

use crate::error::{AppError, Result};

pub type Pool = r2d2::Pool<SqliteConnectionManager>;
pub type PooledConn = r2d2::PooledConnection<SqliteConnectionManager>;

#[derive(Clone)]
pub struct Db {
    pool: Pool,
}

impl Db {
    /// Opens (or creates) the database file and sets the pragmas every connection needs.
    pub fn open(path: &Path) -> Result<Db> {
        // Look once before making the pool: a damaged file is then said at once and in plain words, instead of the
        // pool waiting and giving up.
        if path.exists() {
            check(path)?;
        }
        let manager = SqliteConnectionManager::file(path).with_init(|c| {
            c.busy_timeout(Duration::from_secs(10))?;
            c.execute_batch(
                "PRAGMA journal_mode = WAL;
                 PRAGMA synchronous = NORMAL;
                 PRAGMA foreign_keys = ON;
                 PRAGMA temp_store = MEMORY;",
            )?;
            Ok(())
        });
        let pool = r2d2::Pool::builder()
            .max_size(8)
            .connection_timeout(Duration::from_secs(15))
            .build(manager)?;
        Ok(Db { pool })
    }

    /// A connection for startup code and tests. Do not use it inside async handlers.
    pub fn conn(&self) -> Result<PooledConn> {
        Ok(self.pool.get()?)
    }

    /// Runs `f` with a connection on a blocking thread.
    pub async fn call<T, F>(&self, f: F) -> Result<T>
    where
        T: Send + 'static,
        F: FnOnce(&mut Connection) -> Result<T> + Send + 'static,
    {
        let pool = self.pool.clone();
        tokio::task::spawn_blocking(move || {
            let mut c = pool.get()?;
            f(&mut c)
        })
        .await?
    }

    /// Runs `f` inside `BEGIN IMMEDIATE ... COMMIT` on a blocking thread. An error rolls everything back.
    pub async fn tx<T, F>(&self, f: F) -> Result<T>
    where
        T: Send + 'static,
        F: FnOnce(&Transaction) -> Result<T> + Send + 'static,
    {
        self.call(move |c| {
            let tx = c.transaction_with_behavior(TransactionBehavior::Immediate)?;
            let out = f(&tx)?;
            tx.commit()?;
            Ok(out)
        })
        .await
    }
}

fn check(path: &Path) -> Result<()> {
    let damaged = || {
        crate::error::invalid(format!(
            "Your records file is damaged and cannot be opened: {}. Do not delete it. If you have a backup: rename \
             this file (add .damaged to its name), open Campaign HQ again, then go to Settings, Data and restore the backup.",
            path.display()
        ))
    };
    let c = Connection::open(path)?;
    c.busy_timeout(Duration::from_secs(10))?;
    match c.query_row("PRAGMA quick_check(1)", [], |r| r.get::<_, String>(0)) {
        Ok(s) if s == "ok" => Ok(()),
        Ok(_) => Err(damaged()),
        Err(e) => match e.sqlite_error_code() {
            Some(rusqlite::ErrorCode::DatabaseCorrupt | rusqlite::ErrorCode::NotADatabase) => Err(damaged()),
            _ => Err(e.into()),
        },
    }
}

/// Turns one column value into JSON. Blobs come back as base64 text.
fn to_json(v: ValueRef<'_>) -> Value {
    match v {
        ValueRef::Null => Value::Null,
        ValueRef::Integer(i) => Value::from(i),
        ValueRef::Real(f) => serde_json::Number::from_f64(f)
            .map(Value::Number)
            .unwrap_or(Value::Null),
        ValueRef::Text(t) => Value::String(String::from_utf8_lossy(t).into_owned()),
        ValueRef::Blob(b) => Value::String(base64::engine::general_purpose::STANDARD.encode(b)),
    }
}

/// Reads the current row of a statement into a JSON object, applying the `_json` rule.
pub fn row_to_json(names: &[String], row: &rusqlite::Row<'_>) -> rusqlite::Result<Value> {
    let mut obj = Map::with_capacity(names.len());
    for (i, name) in names.iter().enumerate() {
        let v = row.get_ref(i)?;
        if let Some(stripped) = name.strip_suffix("_json") {
            let parsed = match v {
                ValueRef::Null => Value::Null,
                ValueRef::Text(t) => {
                    let s = String::from_utf8_lossy(t);
                    serde_json::from_str(&s).unwrap_or(Value::String(s.into_owned()))
                }
                other => to_json(other),
            };
            obj.insert(stripped.to_string(), parsed);
        } else {
            obj.insert(name.clone(), to_json(v));
        }
    }
    Ok(Value::Object(obj))
}

/// Every row as a JSON object keyed by column name. Columns ending in `_json` are parsed and returned
/// without the suffix (`fields_json` comes back as `"fields": {...}`). Flags stay 0 or 1.
pub fn rows(c: &Connection, sql: &str, p: impl Params) -> Result<Vec<Value>> {
    let mut stmt = c.prepare(sql)?;
    let names: Vec<String> = stmt.column_names().iter().map(|s| s.to_string()).collect();
    let mut out = Vec::new();
    let mut q = stmt.query(p)?;
    while let Some(r) = q.next()? {
        out.push(row_to_json(&names, r)?);
    }
    Ok(out)
}

/// The first row, if any (same rules as [`rows`]).
pub fn row(c: &Connection, sql: &str, p: impl Params) -> Result<Option<Value>> {
    let mut stmt = c.prepare(sql)?;
    let names: Vec<String> = stmt.column_names().iter().map(|s| s.to_string()).collect();
    let mut q = stmt.query(p)?;
    match q.next()? {
        Some(r) => Ok(Some(row_to_json(&names, r)?)),
        None => Ok(None),
    }
}

/// A single value, e.g. `COUNT(*)`. No row at all is an internal error.
pub fn one<T: FromSql>(c: &Connection, sql: &str, p: impl Params) -> Result<T> {
    c.query_row(sql, p, |r| r.get::<_, T>(0))
        .map_err(AppError::from)
}

/// Runs a statement and returns the number of rows changed.
pub fn exec(c: &Connection, sql: &str, p: impl Params) -> Result<usize> {
    Ok(c.execute(sql, p)?)
}

/// Turns any serialisable value into JSON text for a `_json` column.
pub fn json_text<T: serde::Serialize>(v: &T) -> Result<String> {
    Ok(serde_json::to_string(v)?)
}
