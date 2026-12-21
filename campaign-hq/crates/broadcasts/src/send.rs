//! Sending a broadcast: the jobs that start it at its time, send it in paced batches, and keep its numbers current.
//!
//! - `broadcasts.start` `{ id }` (key `broadcasts.start:<id>`): lists the audience into `bc_recipients`, then sends.
//! - `broadcasts.batch` `{ id }`: sends to the next people (setting `broadcasts.batch_size`, 20), then queues itself
//!   again after a pause worked out from `broadcasts.per_minute` (60 per account), so Meta's limits are never near.
//! - `broadcasts.approved` / `broadcasts.declined`: queued by `hq_core::approvals` when a person decides.
//! - `broadcasts.stats` (every 10 minutes): refreshes the numbers of broadcasts sent in the last two weeks.

use chrono::Duration as CDuration;
use hq_core::audience::RuleSet;
use hq_core::messaging::{Content, OutMessage, Origin, SendStatus};
use hq_core::notify::{Notice, To};
use hq_core::prelude::*;

use crate::util::{self, blocked_reason, LinkSource};

pub fn register(r: &mut JobRegistry) {
    r.on("broadcasts.start", |state: AppState, job: Job| async move { start(&state, job.payload["id"].as_str().unwrap_or("")).await });
    r.on("broadcasts.batch", |state: AppState, job: Job| async move { batch(&state, job.payload["id"].as_str().unwrap_or("")).await });
    r.on("broadcasts.approved", |state: AppState, job: Job| async move { approved(&state, &job.payload).await });
    r.on("broadcasts.declined", |state: AppState, job: Job| async move { declined(&state, &job.payload).await });
    // Older names for the same decisions (approvals made before the names settled carry `broadcast_id`).
    r.on("broadcasts.send", |state: AppState, job: Job| async move { approved(&state, &legacy(&job.payload)).await });
    r.on("broadcasts.cancel", |state: AppState, job: Job| async move { declined(&state, &legacy(&job.payload)).await });
    r.on("broadcasts.stats", |state: AppState, _job: Job| async move { refresh_recent(&state).await });
    r.every("broadcasts.stats", Duration::from_secs(10 * 60));
}

/// `{ broadcast_id, approval_id, .. }` as `{ id, approval_id, .. }`.
fn legacy(p: &Value) -> Value {
    let mut v = p.clone();
    if v.get("id").and_then(|x| x.as_str()).is_none() {
        if let Some(b) = p.get("broadcast_id").cloned() {
            v["id"] = b;
        }
    }
    v
}

/// Marks a draft (or an approved one) scheduled, or starts it now when it has no time or the time has passed.
pub async fn schedule(state: &AppState, id: &str) -> Result<()> {
    let i = id.to_string();
    let when: Option<String> = state
        .db
        .call(move |c| Ok(c.query_row("SELECT scheduled_at FROM bc_broadcasts WHERE id = ?1", [&i], |r| r.get(0)).optional()?.flatten()))
        .await?;
    let at = when.as_deref().and_then(time::parse).filter(|t| *t > time::now_utc());
    let i = id.to_string();
    let status = if at.is_some() { "scheduled" } else { "sending" };
    state
        .db
        .call(move |c| {
            c.execute("UPDATE bc_broadcasts SET status = ?2, updated_at = ?3 WHERE id = ?1", params![i, status, time::now()])?;
            Ok(())
        })
        .await?;
    state
        .jobs
        .enqueue_unique("broadcasts.start", &format!("broadcasts.start:{id}"), json!({ "id": id }), at.unwrap_or_else(time::now_utc))
        .await?;
    state.bus.publish("broadcasts.broadcast.changed", json!({ "id": id, "status": status }));
    Ok(())
}

async fn approved(state: &AppState, p: &Value) -> Result<()> {
    let id = p["id"].as_str().unwrap_or("").to_string();
    let aid = p["approval_id"].as_str().unwrap_or("").to_string();
    let (i, a) = (id.clone(), aid.clone());
    let ok: bool = state
        .db
        .call(move |c| {
            let n: i64 = db::one(c, "SELECT COUNT(*) FROM bc_broadcasts WHERE id = ?1 AND status = 'needs_approval' AND approval_id = ?2", params![i, a])?;
            Ok(n == 1)
        })
        .await?;
    if !ok {
        return Ok(()); // edited, cancelled or already handled: nothing to do (safe to run twice)
    }
    schedule(state, &id).await
}

async fn declined(state: &AppState, p: &Value) -> Result<()> {
    let id = p["id"].as_str().unwrap_or("").to_string();
    let aid = p["approval_id"].as_str().unwrap_or("").to_string();
    let i = id.clone();
    let n = state
        .db
        .call(move |c| {
            Ok(c.execute(
                "UPDATE bc_broadcasts SET status = 'draft', updated_at = ?3 WHERE id = ?1 AND status = 'needs_approval' AND approval_id = ?2",
                params![i, aid, time::now()],
            )?)
        })
        .await?;
    if n > 0 {
        state.bus.publish("broadcasts.broadcast.changed", json!({ "id": id, "status": "draft" }));
    }
    Ok(())
}

/// Lists the audience into `bc_recipients` and starts the batches. Safe to run twice (recipients are kept).
async fn start(state: &AppState, id: &str) -> Result<()> {
    let i = id.to_string();
    let row: Option<(String, String, Option<String>)> = state
        .db
        .call(move |c| {
            Ok(c.query_row("SELECT status, audience_json, channel_id FROM bc_broadcasts WHERE id = ?1", [&i], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
                .optional()?)
        })
        .await?;
    let Some((status, aud, channel)) = row else { return Ok(()) };
    if !matches!(status.as_str(), "scheduled" | "sending") {
        return Ok(());
    }
    let rules: RuleSet = serde_json::from_str(&aud).unwrap_or_default();
    let i = id.to_string();
    let total = state
        .db
        .tx(move |tx| {
            let ids = crate::broadcasts::audience_ids(tx, &rules, channel.as_deref(), 50_000)?;
            let mut st = tx.prepare_cached("INSERT OR IGNORE INTO bc_recipients (broadcast_id, contact_id, status) VALUES (?1, ?2, 'pending')")?;
            for c in &ids {
                st.execute(params![i, c])?;
            }
            let now = time::now();
            tx.execute(
                "UPDATE bc_broadcasts SET status = 'sending', started_at = COALESCE(started_at, ?2), updated_at = ?2 WHERE id = ?1",
                params![i, now],
            )?;
            let total: i64 = db::one(tx, "SELECT COUNT(*) FROM bc_recipients WHERE broadcast_id = ?1", [&i])?;
            let stats = json!({ "audience": total });
            tx.execute(
                "UPDATE bc_broadcasts SET stats_json = json_patch(stats_json, ?2) WHERE id = ?1",
                params![i, stats.to_string()],
            )?;
            Ok(total)
        })
        .await?;
    tracing::info!(broadcast = id, total, "broadcast started");
    state.bus.publish("broadcasts.broadcast.changed", json!({ "id": id, "status": "sending" }));
    state.jobs.enqueue_unique("broadcasts.batch", &format!("broadcasts.batch:{id}"), json!({ "id": id }), time::now_utc()).await?;
    Ok(())
}

struct Bc {
    name: String,
    status: String,
    content: Option<Content>,
    flow_id: Option<String>,
    refcode: Option<String>,
    created_by: Option<String>,
}

/// Sends to the next people, records each result, then queues the next batch (or finishes).
async fn batch(state: &AppState, id: &str) -> Result<()> {
    let i = id.to_string();
    let bc: Option<Bc> = state
        .db
        .call(move |c| {
            Ok(c.query_row(
                "SELECT name, status, content_json, flow_id, refcode, created_by FROM bc_broadcasts WHERE id = ?1",
                [&i],
                |r| {
                    let content: Option<String> = r.get(2)?;
                    Ok(Bc {
                        name: r.get(0)?,
                        status: r.get(1)?,
                        content: content.and_then(|s| serde_json::from_str(&s).ok()),
                        flow_id: r.get(3)?,
                        refcode: r.get(4)?,
                        created_by: r.get(5)?,
                    })
                },
            )
            .optional()?)
        })
        .await?;
    let Some(bc) = bc else { return Ok(()) };
    if bc.status != "sending" {
        return Ok(());
    }
    let size: i64 = state.settings.get_or("broadcasts.batch_size", 20).await?;
    let per_minute: i64 = state.settings.get_or("broadcasts.per_minute", 60).await?;
    let i = id.to_string();
    let size = size.clamp(1, 200);
    let people = state
        .db
        .call(move |c| {
            let mut st = c.prepare("SELECT contact_id FROM bc_recipients WHERE broadcast_id = ?1 AND status = 'pending' ORDER BY contact_id LIMIT ?2")?;
            let ids = st.query_map(params![i, size], |r| r.get::<_, String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
            util::load_contacts(c, &ids)
        })
        .await?;
    let campaign = Campaign::load(state).await?;
    let src = LinkSource { source_type: "broadcast", source_id: id.to_string(), refcode: bc.refcode.clone(), by: bc.created_by.clone() };
    let mut sent_now = 0i64;
    for p in &people {
        // Stopped part way? Leave the rest for the cancel to mark.
        let i = id.to_string();
        let st: String = state.db.call(move |c| db::one(c, "SELECT status FROM bc_broadcasts WHERE id = ?1", [&i])).await?;
        if st != "sending" {
            return Ok(());
        }
        let (status, reason, message_id) = match blocked_reason(p, time::now_utc()) {
            Some(r) => ("blocked", Some(r), None),
            None => match deliver(state, &bc, p, &src, &campaign, id).await {
                Ok((s, r, m)) => (s, r, m),
                Err(e) => ("failed", Some(e.reason()), None),
            },
        };
        if status == "sent" {
            sent_now += 1;
        }
        let (i, cid) = (id.to_string(), p.id.clone());
        state
            .db
            .call(move |c| {
                c.execute(
                    "UPDATE bc_recipients SET status = ?3, reason = ?4, message_id = ?5, at = ?6 WHERE broadcast_id = ?1 AND contact_id = ?2",
                    params![i, cid, status, reason, message_id, time::now()],
                )?;
                Ok(())
            })
            .await?;
    }
    let i = id.to_string();
    let (left, stats) = state
        .db
        .call(move |c| {
            let left: i64 = db::one(c, "SELECT COUNT(*) FROM bc_recipients WHERE broadcast_id = ?1 AND status = 'pending'", [&i])?;
            let stats = compute_stats(c, &i)?;
            if let Some(s) = &stats {
                c.execute("UPDATE bc_broadcasts SET stats_json = ?2, updated_at = ?3 WHERE id = ?1", params![i, s.to_string(), time::now()])?;
            }
            Ok((left, stats))
        })
        .await?;
    state.bus.publish("broadcasts.broadcast.changed", json!({ "id": id, "status": "sending" }));
    if left > 0 {
        // Only messages that actually went out count toward the pace: people who could not be messaged cost Meta nothing.
        let pause_ms = if per_minute >= 100_000 { 0 } else { sent_now.max(1) * 60_000 / per_minute.max(1) };
        let when = time::now_utc() + CDuration::milliseconds(pause_ms);
        // A fresh key per batch: the running job still holds the old one.
        state.jobs.enqueue_at("broadcasts.batch", json!({ "id": id }), when).await?;
        return Ok(());
    }
    let i = id.to_string();
    state
        .db
        .call(move |c| {
            let now = time::now();
            c.execute("UPDATE bc_broadcasts SET status = 'sent', finished_at = ?2, updated_at = ?2 WHERE id = ?1 AND status = 'sending'", params![i, now])?;
            Ok(())
        })
        .await?;
    let s = stats.unwrap_or_else(|| json!({}));
    let (sent, blocked) = (s["sent"].as_i64().unwrap_or(0), s["blocked"].as_i64().unwrap_or(0) + s["failed"].as_i64().unwrap_or(0));
    let summary = if blocked > 0 {
        format!("The broadcast {} went to {sent} people. {blocked} could not get it.", bc.name)
    } else {
        format!("The broadcast {} went to {sent} people.", bc.name)
    };
    audit::log(state, None, "broadcasts.broadcast.finished", &summary, Some(("broadcast", id)), json!({ "sent": sent, "blocked": blocked })).await?;
    let mut n = Notice::new(To::Role(Role::Admin), "automation", &format!("Broadcast sent: {}", bc.name));
    n.body = Some(summary);
    n.route = Some(format!("/automations/broadcasts/{id}"));
    n.tone = Some("lavender".into());
    notify::send(state, n).await?;
    if let Some(by) = bc.created_by.clone() {
        let mut n = Notice::new(To::User(by), "automation", &format!("Your broadcast went out: {}", bc.name));
        n.route = Some(format!("/automations/broadcasts/{id}"));
        notify::send(state, n).await?;
    }
    state.bus.publish("broadcasts.broadcast.changed", json!({ "id": id, "status": "sent" }));
    Ok(())
}

/// One person: the message (with their own links) through the Sender, or the flow through the flow engine.
async fn deliver(
    state: &AppState,
    bc: &Bc,
    p: &hq_core::contacts::Contact,
    src: &LinkSource,
    campaign: &Campaign,
    id: &str,
) -> Result<(&'static str, Option<String>, Option<String>)> {
    if let Some(flow) = &bc.flow_id {
        let Some(flows) = state.services.flows() else {
            return Ok(("failed", Some("Flows are not running yet, so the flow could not start.".into()), None));
        };
        flows.start(state, flow, &p.id, &format!("broadcast {}", bc.name)).await?;
        return Ok(("sent", None, None));
    }
    let Some(content) = &bc.content else {
        return Ok(("failed", Some("This broadcast has no message.".into()), None));
    };
    let sender = state.services.sender()?;
    let personal = util::personalize(state, content, p, src, &campaign.candidate_name, &campaign.name).await?;
    let out = sender
        .send(
            state,
            OutMessage {
                contact_id: p.id.clone(),
                content: personal,
                origin: Origin::Broadcast { id: id.to_string() },
                human_agent: false,
                reply_to_comment: None,
                typing_seconds: None,
            },
        )
        .await?;
    Ok(match out.status {
        SendStatus::Sent => ("sent", None, Some(out.message_id)),
        SendStatus::Blocked { reason } => ("blocked", Some(reason), Some(out.message_id)),
        SendStatus::Failed { reason } => ("failed", Some(reason), Some(out.message_id)),
    })
}

/// The numbers for one broadcast, counted from its recipients, messages, links and gifts. `None` before it starts
/// (the stored numbers are kept then).
pub fn compute_stats(c: &Connection, id: &str) -> Result<Option<Value>> {
    let audience: i64 = db::one(c, "SELECT COUNT(*) FROM bc_recipients WHERE broadcast_id = ?1", [id])?;
    if audience == 0 {
        return Ok(None);
    }
    let mut by = std::collections::HashMap::new();
    {
        let mut st = c.prepare("SELECT status, COUNT(*) FROM bc_recipients WHERE broadcast_id = ?1 GROUP BY status")?;
        for r in st.query_map([id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))? {
            let (k, v) = r?;
            by.insert(k, v);
        }
    }
    let g = |k: &str| *by.get(k).unwrap_or(&0);
    let delivered: i64 = db::one(
        c,
        "SELECT COUNT(DISTINCT contact_id) FROM msg_messages WHERE broadcast_id = ?1 AND direction = 'out' AND status IN ('delivered','read')",
        [id],
    )?;
    let read: i64 = db::one(
        c,
        "SELECT COUNT(DISTINCT contact_id) FROM msg_messages WHERE broadcast_id = ?1 AND direction = 'out' AND (status = 'read' OR read_at IS NOT NULL)",
        [id],
    )?;
    let clicked: i64 = db::one(
        c,
        "SELECT COUNT(DISTINCT COALESCE(l.contact_id, k.contact_id, k.id)) FROM link_clicks k JOIN links l ON l.id = k.link_id
         WHERE l.source_type = 'broadcast' AND l.source_id = ?1",
        [id],
    )?;
    let replied: i64 = db::one(
        c,
        "SELECT COUNT(*) FROM bc_recipients r WHERE r.broadcast_id = ?1 AND r.status = 'sent' AND r.at IS NOT NULL AND EXISTS (
           SELECT 1 FROM msg_messages m WHERE m.contact_id = r.contact_id AND m.direction = 'in' AND m.at > r.at
             AND m.at <= strftime('%Y-%m-%dT%H:%M:%SZ', r.at, '+3 days'))",
        [id],
    )?;
    let (raised, gifts): (i64, i64) = c.query_row(
        "SELECT COALESCE(SUM(amount_cents), 0), COUNT(*) FROM attributions WHERE source_type = 'broadcast' AND source_id = ?1",
        [id],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    Ok(Some(json!({
        "audience": audience,
        "eligible": g("sent") + g("pending") + g("failed"),
        "pending": g("pending"),
        "sent": g("sent"),
        "blocked": g("blocked"),
        "failed": g("failed"),
        "skipped": g("skipped"),
        "delivered": delivered,
        "read": read,
        "clicked": clicked,
        "replied": replied,
        "raised_cents": raised,
        "gifts": gifts,
    })))
}

async fn refresh_recent(state: &AppState) -> Result<()> {
    let since = time::fmt(time::now_utc() - CDuration::days(14));
    state
        .db
        .call(move |c| {
            let ids: Vec<String> = {
                let mut st = c.prepare("SELECT id FROM bc_broadcasts WHERE status IN ('sent','sending','cancelled') AND COALESCE(finished_at, started_at, updated_at) >= ?1")?;
                let v = st.query_map([&since], |r| r.get(0))?.collect::<rusqlite::Result<Vec<String>>>()?;
                v
            };
            for i in ids {
                if let Some(s) = compute_stats(c, &i)? {
                    c.execute("UPDATE bc_broadcasts SET stats_json = ?2 WHERE id = ?1", params![i, s.to_string()])?;
                }
            }
            Ok(())
        })
        .await
}
