//! Slack alerts: posted only for the kinds a person switched on (setting `connections.slack.alerts`), through the
//! saved incoming webhook, as jobs (so a slow Slack never holds anything up and a failed post is retried).
//! Never a donor's name, a message or an email: amounts and counts only.

use hq_core::prelude::*;

use crate::keyed;

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Alerts {
    /// A gift at or above the ActBlue card's big-gift amount (default $500).
    pub big_gifts: bool,
    /// Something new waits in Approvals.
    pub approvals: bool,
    /// A connection started needing attention (from the daily check).
    pub problems: bool,
}

pub async fn alerts(state: &AppState) -> Result<Alerts> {
    Ok(state.settings.get("connections.slack.alerts").await?.unwrap_or_default())
}

/// Queues one post when that alert is on and Slack is connected. Returns whether it was queued.
pub async fn alert(state: &AppState, kind: &str, text: &str) -> Result<bool> {
    let a = alerts(state).await?;
    let on = match kind {
        "big_gifts" => a.big_gifts,
        "approvals" => a.approvals,
        "problems" => a.problems,
        _ => false,
    };
    if !on {
        return Ok(false);
    }
    let payload = json!({ "text": text.chars().take(500).collect::<String>() });
    // With the Slack app connected and a channel picked, the app posts it (hq-slack); else the webhook address.
    let channel: String = state.settings.get_or("slack.alert_channel", String::new()).await?;
    if !channel.is_empty() && state.secrets.has("slack.bot_token").await? {
        state.jobs.enqueue("slack.alert", payload).await?;
        return Ok(true);
    }
    let d = keyed::def("slack").expect("slack");
    if keyed::vals(state, d).await?.is_none() {
        return Ok(false);
    }
    state.jobs.enqueue("connections.slack.post", payload).await?;
    Ok(true)
}

pub async fn post_job(state: &AppState, job: &Job) -> Result<()> {
    let d = keyed::def("slack").expect("slack");
    let Some(v) = keyed::vals(state, d).await? else { return Ok(()) };
    let text = job.payload["text"].as_str().unwrap_or("").to_string();
    if text.is_empty() {
        return Ok(());
    }
    keyed::post_slack(state, &v["webhook_url"], &text).await.map_err(upstream)
}

/// Watches live events for the alerts. Runs for as long as the server does.
pub fn listen(state: &AppState) {
    let state = state.clone();
    let mut rx = state.bus.subscribe();
    tokio::spawn(async move {
        loop {
            let ev = match rx.recv().await {
                Ok(ev) => ev,
                Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                Err(_) => break,
            };
            let r = match ev.topic.as_str() {
                "actblue.contribution.new" => big_gifts(&state, &ev.data).await,
                "team.approval.changed" if ev.data["status"] == "pending" => {
                    let url = state.cfg.url("/team/approvals");
                    alert(&state, "approvals", &format!("Something new is waiting for a decision in Campaign HQ: {url}")).await.map(|_| ())
                }
                _ => Ok(()),
            };
            if let Err(e) = r {
                tracing::warn!(error = %e.reason(), "a Slack alert could not be queued");
            }
        }
    });
}

async fn big_gifts(state: &AppState, data: &Value) -> Result<()> {
    if !alerts(state).await?.big_gifts {
        return Ok(());
    }
    let ids: Vec<String> = data["ids"]
        .as_array()
        .map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect())
        .or_else(|| data["id"].as_str().map(|s| vec![s.to_string()]))
        .unwrap_or_default();
    if ids.is_empty() {
        return Ok(());
    }
    let min: i64 = state.settings.get_or("actblue.big_gift_cents", 50_000).await?;
    if min <= 0 {
        return Ok(());
    }
    let amounts: Vec<i64> = state
        .db
        .call(move |c| {
            let mut st = c.prepare("SELECT amount_cents FROM ab_contributions WHERE lineitem_id = ?1")?;
            let mut out = Vec::new();
            for id in ids.iter().take(200) {
                if let Some(a) = st.query_row([id], |r| r.get::<_, i64>(0)).optional()? {
                    out.push(a);
                }
            }
            Ok(out)
        })
        .await?;
    for a in amounts.into_iter().filter(|a| *a >= min).take(10) {
        alert(state, "big_gifts", &format!("A gift of {} just came in through ActBlue.", money::fmt(a))).await?;
    }
    Ok(())
}
