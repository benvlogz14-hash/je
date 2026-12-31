//! The short posts Campaign HQ makes in one picked Slack channel. Each is a switch that starts off. Counts, amounts
//! and times only. The gift, approval and connection alerts use the switches the Slack connection already had.

use std::time::Duration;

use hq_core::chrono::NaiveTime;
use hq_core::prelude::*;

use crate::{api, commands, conn, store};

pub const KEY: &str = "slack.posts";
/// Where the alerts go; the alerts in `hq-connections` read this too.
pub const CHANNEL_KEY: &str = "slack.alert_channel";

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default)]
pub struct Posts {
    pub morning: bool,
    /// `HH:MM`, campaign time.
    pub morning_time: String,
    pub call_blocks: bool,
    pub tasks: bool,
}

impl Default for Posts {
    fn default() -> Posts {
        Posts { morning: false, morning_time: "08:00".into(), call_blocks: false, tasks: false }
    }
}

pub async fn get(state: &AppState) -> Result<Posts> {
    state.settings.get_or(KEY, Posts::default()).await
}

pub fn good_time(s: &str) -> bool {
    NaiveTime::parse_from_str(s, "%H:%M").is_ok()
}

/// Posts one line in the chosen channel. Quietly nothing when Slack or the channel is not set up.
pub async fn send(state: &AppState, text: &str) -> Result<bool> {
    if crate::practice(state).await? {
        return Ok(false);
    }
    let Some(keys) = conn::keys(state).await? else { return Ok(false) };
    let channel: String = state.settings.get_or(CHANNEL_KEY, String::new()).await?;
    if channel.is_empty() {
        return Ok(false);
    }
    let body = json!({ "channel": channel, "text": text.chars().take(3000).collect::<String>(), "unfurl_links": false });
    api::post(state, &keys.bot, "chat.postMessage", &body).await.map_err(|f| upstream(f.words()))?;
    Ok(true)
}

pub fn jobs(r: &mut JobRegistry) {
    r.on("slack.alert", |state: AppState, job: Job| async move {
        send(&state, job.payload["text"].as_str().unwrap_or("")).await?;
        Ok(())
    });
    r.on("slack.tick", |state: AppState, _job: Job| async move { tick(&state).await });
    r.every("slack.tick", Duration::from_secs(60));
}

async fn first(state: &AppState, key: String) -> Result<bool> {
    state.db.call(move |c| store::once(c, "sl_posted", &key)).await
}

/// The morning summary and the call time blocks that just ended.
pub async fn tick(state: &AppState) -> Result<()> {
    let p = get(state).await?;
    // Event ids older than a week can no longer be sent again.
    let old = time::fmt(time::now_utc() - hq_core::chrono::Duration::days(7));
    state.db.call(move |c| Ok(c.execute("DELETE FROM sl_seen WHERE at < ?1", [old]).map(|_| ())?)).await?;
    if crate::practice(state).await? || conn::keys(state).await?.is_none() {
        return Ok(());
    }
    let tz = state.settings.tz();
    let local = time::now_utc().with_timezone(&tz);
    if p.morning {
        if let Ok(at) = NaiveTime::parse_from_str(&p.morning_time, "%H:%M") {
            // Only near its time: an app opened in the evening does not post the morning.
            let late = local.time().signed_duration_since(at).num_minutes();
            if (0..180).contains(&late) && first(state, format!("morning:{}", local.date_naive())).await? {
                let lines = commands::schedule_lines(state, false).await?;
                let text = if lines.is_empty() { "Good morning. Nothing is on the schedule today.".to_string() } else { format!("Good morning. Today's schedule:\n{}", lines.join("\n")) };
                send(state, &text).await?;
            }
        }
    }
    if p.call_blocks {
        let now = time::now_utc();
        let (from, to) = (time::fmt(now - hq_core::chrono::Duration::hours(3)), time::fmt(now - hq_core::chrono::Duration::minutes(15)));
        let blocks = state
            .db
            .call(move |c| {
                db::rows(
                    c,
                    "SELECT e.id, s.finished_at, s.started_at, s.calls, s.skipped_at FROM sch_events e
                     LEFT JOIN sch_call_sessions s ON s.event_id = e.id
                     WHERE e.type_key = 'call_time' AND e.status = 'confirmed' AND e.all_day = 0 AND e.ref_type IS NULL
                       AND e.deleted_at IS NULL AND e.end_at >= ?1 AND e.end_at <= ?2",
                    params![from, to],
                )
            })
            .await?;
        for b in blocks {
            let calls = b["calls"].as_i64().unwrap_or(0);
            let text = if !b["finished_at"].is_null() {
                format!("Call time block done: {calls} call{}.", if calls == 1 { "" } else { "s" })
            } else if b["started_at"].is_null() && b["skipped_at"].is_null() {
                "A call time block was missed.".to_string()
            } else {
                continue;
            };
            if first(state, format!("block:{}", b["id"].as_str().unwrap_or(""))).await? {
                send(state, &text).await?;
            }
        }
    }
    Ok(())
}

/// A task was given to someone: say who, never what (a task's words can name a donor).
pub async fn task_changed(state: &AppState, id: &str) -> Result<()> {
    if !get(state).await?.tasks {
        return Ok(());
    }
    let id = id.to_string();
    let since = time::fmt(time::now_utc() - hq_core::chrono::Duration::minutes(2));
    let found = state
        .db
        .call(move |c| {
            db::row(
                c,
                "SELECT t.id, t.assignee_id, u.name FROM tasks t JOIN users u ON u.id = t.assignee_id
                 WHERE t.id = ?1 AND t.done_at IS NULL AND t.created_at >= ?2 AND COALESCE(t.created_by, '') <> t.assignee_id",
                params![id, since],
            )
        })
        .await?;
    let Some(t) = found else { return Ok(()) };
    let key = format!("task:{}:{}", t["id"].as_str().unwrap_or(""), t["assignee_id"].as_str().unwrap_or(""));
    if first(state, key).await? {
        let name = t["name"].as_str().unwrap_or("someone").split_whitespace().next().unwrap_or("someone").to_string();
        send(state, &format!("A new task was assigned to {}. Open Campaign HQ to see it.", crate::text::escape(&name))).await?;
    }
    Ok(())
}

pub fn listen(state: AppState) {
    let mut rx = state.bus.subscribe();
    tokio::spawn(async move {
        loop {
            let ev = tokio::select! {
                _ = hq_core::app::stopped(&state) => break,
                ev = rx.recv() => ev,
            };
            match ev {
                Ok(ev) if ev.topic == "team.task.changed" => {
                    if let Err(e) = task_changed(&state, ev.data["id"].as_str().unwrap_or("")).await {
                        tracing::warn!("could not post a task in Slack: {}", e.reason());
                    }
                }
                Ok(_) => {}
                Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {}
                Err(_) => break,
            }
        }
    });
}
