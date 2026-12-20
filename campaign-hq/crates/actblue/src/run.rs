//! Running records through the ingest in batches: import history and its counts, skipped rows with reasons,
//! progress over live events, the "new gift" event and the bell notice for big gifts.

use chrono::Duration as ChronoDuration;
use hq_core::notify::{Notice, To};
use hq_core::prelude::*;

use crate::ingest::{self, Ctx, Did};
use crate::model::*;

/// One record to ingest, or the reason it cannot be.
pub struct Item {
    pub line: Option<usize>,
    pub lineitem_id: Option<String>,
    pub receipt_id: Option<String>,
    pub result: std::result::Result<Record, String>,
}

#[derive(Clone, Debug, Default, Serialize)]
pub struct Tally {
    pub total: i64,
    pub new: i64,
    pub updated: i64,
    pub unchanged: i64,
    pub skipped: i64,
    /// New gifts: `(lineitem id, amount, paid_at, donor id)`.
    #[serde(skip)]
    pub new_gifts: Vec<(String, i64, String, Option<String>)>,
    #[serde(skip)]
    pub changed_ids: Vec<String>,
    /// The first skip reason (for a single webhook delivery).
    #[serde(skip)]
    pub first_skip: Option<String>,
}

impl Tally {
    fn add(&mut self, o: &Tally) {
        self.total += o.total;
        self.new += o.new;
        self.updated += o.updated;
        self.unchanged += o.unchanged;
        self.skipped += o.skipped;
        self.new_gifts.extend(o.new_gifts.iter().cloned());
        self.changed_ids.extend(o.changed_ids.iter().cloned());
        if self.first_skip.is_none() {
            self.first_skip = o.first_skip.clone();
        }
    }
}

pub const BATCH: usize = 250;

/// Ingests the items in transactions of [`BATCH`], recording skips and counts against `ctx.import_id` when set.
/// `progress` is called after each batch with the share done. Events and notices go out after each batch commits.
pub async fn apply<F>(state: &AppState, ctx: Ctx, items: Vec<Item>, mut progress: F) -> Result<Tally>
where
    F: FnMut(f64) -> futures_lite::BoxFut,
{
    let total = items.len().max(1);
    let mut done = 0usize;
    let mut all = Tally::default();
    let mut it = items.into_iter().peekable();
    while it.peek().is_some() {
        let chunk: Vec<Item> = it.by_ref().take(BATCH).collect();
        let n = chunk.len();
        let c2 = ctx.clone();
        let tally = state
            .db
            .tx(move |tx| {
                let mut t = Tally::default();
                for item in chunk {
                    t.total += 1;
                    match item.result {
                        Err(reason) => {
                            t.skipped += 1;
                            if t.first_skip.is_none() {
                                t.first_skip = Some(reason.clone());
                            }
                            if let Some(imp) = &c2.import_id {
                                tx.execute(
                                    "INSERT INTO ab_import_skips (import_id, row_number, lineitem_id, receipt_id, reason)
                                     VALUES (?1, ?2, ?3, ?4, ?5)",
                                    params![imp, item.line.map(|l| l as i64), item.lineitem_id, item.receipt_id, reason],
                                )?;
                            }
                        }
                        Ok(rec) => {
                            let o = ingest::ingest(tx, &c2, &rec)?;
                            match o.did {
                                Did::New => {
                                    t.new += 1;
                                    if o.is_gift {
                                        t.new_gifts.push((
                                            o.id.clone(),
                                            o.amount_cents,
                                            o.paid_at.clone().unwrap_or_default(),
                                            o.donor_id.clone(),
                                        ));
                                    }
                                }
                                Did::Updated => {
                                    t.updated += 1;
                                    if o.is_gift {
                                        t.changed_ids.push(o.id.clone());
                                    }
                                }
                                Did::Unchanged => t.unchanged += 1,
                            }
                        }
                    }
                }
                if let Some(imp) = &c2.import_id {
                    tx.execute(
                        "UPDATE ab_imports SET rows_total = rows_total + ?2, rows_new = rows_new + ?3,
                           rows_updated = rows_updated + ?4, rows_skipped = rows_skipped + ?5,
                           rows_unchanged = rows_unchanged + ?6 WHERE id = ?1",
                        params![imp, t.total, t.new, t.updated, t.skipped, t.unchanged],
                    )?;
                }
                Ok(t)
            })
            .await?;
        done += n;
        announce(state, &tally).await?;
        all.add(&tally);
        progress(done as f64 / total as f64).await;
    }
    Ok(all)
}

/// The live events and big-gift notices for one committed batch. Events carry ids only.
async fn announce(state: &AppState, t: &Tally) -> Result<()> {
    if !t.new_gifts.is_empty() {
        let ids: Vec<&str> = t.new_gifts.iter().take(200).map(|g| g.0.as_str()).collect();
        state.bus.publish(
            "actblue.contribution.new",
            json!({ "id": ids[0], "ids": ids, "count": t.new_gifts.len() }),
        );
    }
    if !t.changed_ids.is_empty() {
        let ids: Vec<&str> = t.changed_ids.iter().take(200).map(String::as_str).collect();
        state.bus.publish(
            "actblue.contribution.updated",
            json!({ "id": ids[0], "ids": ids, "count": t.changed_ids.len() }),
        );
    }
    big_gift_notices(state, &t.new_gifts).await
}

/// A bell notice for each new gift at or above `actblue.big_gift_cents` (default $500) given in the last three days.
/// (History loaded by an upload or a backfill does not ring the bell.) At most five, then one line for the rest.
/// Sent to the roles that may see donor names, so viewers never get a name.
pub async fn big_gift_notices(state: &AppState, gifts: &[(String, i64, String, Option<String>)]) -> Result<()> {
    let threshold: i64 = state.settings.get_or("actblue.big_gift_cents", 50_000).await?;
    if threshold <= 0 {
        return Ok(());
    }
    let cutoff = time::fmt(time::now_utc() - ChronoDuration::days(3));
    let big: Vec<_> = gifts
        .iter()
        .filter(|g| g.1 >= threshold && g.2 >= cutoff)
        .cloned()
        .collect();
    if big.is_empty() {
        return Ok(());
    }
    let shown: Vec<_> = big.iter().take(5).cloned().collect();
    let names = state
        .db
        .call(move |c| {
            let mut out = Vec::new();
            for g in &shown {
                let who: Option<(Option<String>, Option<String>)> = c
                    .query_row(
                        "SELECT first_name, last_name FROM ab_contributions WHERE lineitem_id = ?1",
                        [&g.0],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .optional()?;
                let label = match who {
                    Some((Some(f), l)) => {
                        let initial = l.and_then(|l| l.chars().next()).map(|c| format!(" {c}.")).unwrap_or_default();
                        format!("{f}{initial}")
                    }
                    _ => "a donor".to_string(),
                };
                out.push((g.clone(), label));
            }
            Ok(out)
        })
        .await?;
    for ((id, cents, _, donor), who) in names {
        for role in [Role::Owner, Role::Admin, Role::Staff, Role::Candidate] {
            let mut n = Notice::new(
                To::Role(role),
                "money",
                &format!("A {} gift from {who}", money::fmt_whole(cents)),
            );
            n.body = Some("It just came in through ActBlue.".into());
            n.route = Some(match &donor {
                Some(d) => format!("/fundraising/donors/{d}"),
                None => format!("/fundraising/data?gift={id}"),
            });
            n.tone = Some("mint".into());
            notify::send(state, n).await?;
        }
    }
    if big.len() > 5 {
        for role in [Role::Owner, Role::Admin, Role::Staff, Role::Candidate] {
            let mut n = Notice::new(
                To::Role(role),
                "money",
                &format!("{} more big gifts came in", big.len() - 5),
            );
            n.route = Some("/fundraising".into());
            n.tone = Some("mint".into());
            notify::send(state, n).await?;
        }
    }
    Ok(())
}

/// A small future type so `apply` can take an async progress callback without boxing at every call site.
pub mod futures_lite {
    pub type BoxFut = std::pin::Pin<Box<dyn std::future::Future<Output = ()> + Send>>;
    pub fn ready() -> BoxFut {
        Box::pin(async {})
    }
}

/// Ingests items with no import record and no progress (sample data, tests).
pub async fn apply_quiet(state: &AppState, source: Source, items: Vec<Item>) -> Result<Tally> {
    let ctx = Ctx::new(time::tz(state), source);
    apply(state, ctx, items, |_| futures_lite::ready()).await
}

// ---------------------------------------------------------------------------------------------------------------
// Import records.

pub struct NewImport<'a> {
    pub kind: &'a str,
    pub filename: Option<String>,
    pub csv_type: Option<String>,
    pub date_from: Option<String>,
    pub date_to: Option<String>,
    pub by: Option<String>,
    pub file_id: Option<String>,
    pub detected: Option<String>,
    pub note: Option<String>,
}

pub async fn create_import(state: &AppState, n: NewImport<'_>) -> Result<String> {
    let id = ids::new_id("imp");
    let (iid, kind) = (id.clone(), n.kind.to_string());
    let NewImport {
        filename,
        csv_type,
        date_from,
        date_to,
        by,
        file_id,
        detected,
        note,
        ..
    } = n;
    state
        .db
        .call(move |c| {
            c.execute(
                "INSERT INTO ab_imports (id, kind, filename, csv_type, date_from, date_to, started_at, status, by_user,
                   file_id, detected, note)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'queued', ?8, ?9, ?10, ?11)",
                params![iid, kind, filename, csv_type, date_from, date_to, time::now(), by, file_id, detected, note],
            )?;
            Ok(())
        })
        .await?;
    state.bus.publish("actblue.import.changed", json!({ "id": id }));
    Ok(id)
}

pub async fn set_import(state: &AppState, id: &str, status: &str, note: Option<&str>, progress: Option<f64>) -> Result<()> {
    let (iid, st, nt) = (id.to_string(), status.to_string(), note.map(str::to_string));
    let finished = matches!(status, "done" | "failed");
    state
        .db
        .call(move |c| {
            c.execute(
                "UPDATE ab_imports SET status = ?2, note = COALESCE(?3, note),
                   progress = COALESCE(?4, progress),
                   finished_at = CASE WHEN ?5 THEN ?6 ELSE finished_at END,
                   error = CASE WHEN ?2 = 'failed' THEN ?3 ELSE error END
                 WHERE id = ?1",
                params![iid, st, nt, progress, finished, time::now()],
            )?;
            Ok(())
        })
        .await?;
    state.bus.publish("actblue.import.changed", json!({ "id": id }));
    Ok(())
}

/// Publishes import progress (ids and a number only) and stores it.
pub async fn import_progress(state: &AppState, id: &str, p: f64) -> Result<()> {
    let iid = id.to_string();
    state
        .db
        .call(move |c| {
            c.execute("UPDATE ab_imports SET progress = ?2 WHERE id = ?1", params![iid, p])?;
            Ok(())
        })
        .await?;
    state
        .bus
        .publish("actblue.import.progress", json!({ "id": id, "progress": p }));
    Ok(())
}
