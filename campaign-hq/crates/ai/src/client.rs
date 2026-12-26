//! Talking to Claude: the key, the models, the monthly budget, every call and what it cost.
//!
//! Calls go to Anthropic's Messages API (`POST /v1/messages`) through the app's one HTTP client (`state.http`) at
//! `http::endpoint("ANTHROPIC_API", "https://api.anthropic.com")`, so tests point it at a stand-in. Every call, good
//! or bad, writes a row to `ai_usage` with the API's own token counts and the cost from [`crate::prices`].

use std::time::Duration as StdDuration;

use async_trait::async_trait;
use chrono::{Datelike, NaiveDate, NaiveTime};
use hq_core::notify::{Notice, To};
use hq_core::prelude::*;
use hq_core::services::{Ai, AiReply, AiRequest, AiTier};

use crate::prices::{self, Tokens};

pub const SECRET_KEY: &str = "ai.anthropic_key";
pub const DEFAULT_FAST: &str = "claude-haiku-5-5";
pub const DEFAULT_SMART: &str = "claude-sonnet-5-5";
pub const DEFAULT_BUDGET_CENTS: i64 = 4000;
pub const API_VERSION: &str = "2026-10-21";

/// The models and budget as set on Settings, Connections, Claude.
#[derive(Clone, Debug, Serialize)]
pub struct AiSettings {
    pub fast_model: String,
    pub smart_model: String,
    pub budget_cents: i64,
    pub dm_replies: bool,
}

pub async fn settings(state: &AppState) -> Result<AiSettings> {
    let fast: String = state.settings.get_or("ai.fast_model", DEFAULT_FAST.to_string()).await?;
    let smart: String = state.settings.get_or("ai.smart_model", DEFAULT_SMART.to_string()).await?;
    let budget: i64 = state.settings.get_or("ai.monthly_budget_cents", DEFAULT_BUDGET_CENTS).await?;
    let dm: bool = state.settings.get_or("ai.dm_replies", false).await?;
    Ok(AiSettings {
        fast_model: if fast.trim().is_empty() { DEFAULT_FAST.into() } else { fast },
        smart_model: if smart.trim().is_empty() { DEFAULT_SMART.into() } else { smart },
        budget_cents: budget.max(0),
        dm_replies: dm,
    })
}

/// The current month in the campaign's zone: `("2026-12", start, end)` with UTC stored-time strings.
pub fn month_bounds(state: &AppState, now: chrono::DateTime<chrono::Utc>) -> (String, String, String) {
    let tz = time::tz(state);
    let local = now.with_timezone(&tz).date_naive();
    let first = NaiveDate::from_ymd_opt(local.year(), local.month(), 1).unwrap_or(local);
    let next = if local.month() == 12 {
        NaiveDate::from_ymd_opt(local.year() + 1, 1, 1)
    } else {
        NaiveDate::from_ymd_opt(local.year(), local.month() + 1, 1)
    }
    .unwrap_or(first);
    let midnight = NaiveTime::from_hms_opt(0, 0, 0).unwrap_or_default();
    (
        format!("{:04}-{:02}", local.year(), local.month()),
        time::fmt(time::local_to_utc(first, midnight, tz)),
        time::fmt(time::local_to_utc(next, midnight, tz)),
    )
}

/// Millionths of a dollar spent this month.
pub async fn month_spent_micros(state: &AppState) -> Result<i64> {
    let (_, from, to) = month_bounds(state, time::now_utc());
    state
        .db
        .call(move |c| {
            db::one(
                c,
                "SELECT COALESCE(SUM(cost_micros), 0) FROM ai_usage WHERE at >= ?1 AND at < ?2",
                params![from, to],
            )
        })
        .await
}

/// `GET /api/ai/status`: `{ ready, model, budget_cents, spent_cents, month }`, plus `connected` (a key is saved) and
/// `over_budget`, so a page can say why it is not ready.
pub async fn status(state: &AppState) -> Result<Value> {
    let s = settings(state).await?;
    let has_key = state.secrets.has(SECRET_KEY).await?;
    let spent = month_spent_micros(state).await?;
    let (month, _, _) = month_bounds(state, time::now_utc());
    let budget_micros = s.budget_cents.saturating_mul(10_000);
    Ok(json!({
        "ready": has_key && spent < budget_micros,
        "model": s.fast_model,
        "budget_cents": s.budget_cents,
        "spent_cents": (spent + 9_999) / 10_000,
        "month": month,
        "connected": has_key,
        "over_budget": spent >= budget_micros,
    }))
}

/// One call, as the rest of the crate makes it.
#[derive(Clone, Debug, Default)]
pub struct Call {
    pub feature: String,
    pub tier: AiTier,
    /// The stable part of the instructions. Marked for prompt caching when `cache` is true.
    pub system: String,
    pub cache: bool,
    pub messages: Vec<(String, String)>,
    pub max_tokens: u32,
    pub json_schema: Option<Value>,
    pub user_id: Option<String>,
    pub contact_id: Option<String>,
    /// Overrides the key on file (the Test button checks a key before it is saved).
    pub key: Option<String>,
    /// Overrides the model chosen for the tier.
    pub model: Option<String>,
    /// Skip the budget check (only the key test, which costs a fraction of a cent).
    pub skip_budget: bool,
}

#[derive(Clone, Debug, Default)]
pub struct Answer {
    pub text: String,
    pub json: Option<Value>,
    pub model: String,
    pub cost_micros: i64,
    pub tokens: Tokens,
    pub refused: bool,
}

/// "Claude is not set up yet" and friends, as plain sentences.
pub fn not_ready() -> AppError {
    invalid("Claude is not connected yet. An owner or admin can add the key on Settings, Connections, Claude.")
}

pub fn over_budget() -> AppError {
    AppError::TooMany(
        "This month's AI budget is used up, so the assistant is paused until next month. An owner or admin can raise the budget on Settings, Connections, Claude."
            .into(),
    )
}

/// Checks the key and the budget, calls Claude, records what it cost.
pub async fn call(state: &AppState, c: Call) -> Result<Answer> {
    let s = settings(state).await?;
    let key = match c.key.clone() {
        Some(k) => k,
        None => state.secrets.get(SECRET_KEY).await?.ok_or_else(not_ready)?,
    };
    if !c.skip_budget {
        let spent = month_spent_micros(state).await?;
        if spent >= s.budget_cents.saturating_mul(10_000) {
            // Rings the bell once (if spending reached the limit some other way) and stops here: no call is made.
            let _ = check_budget_notices(state, &s).await;
            return Err(over_budget());
        }
    }
    let model = c.model.clone().unwrap_or_else(|| match c.tier {
        AiTier::Fast => s.fast_model.clone(),
        AiTier::Smart => s.smart_model.clone(),
    });
    let body = request_body(&model, &c);
    let base = http::endpoint("ANTHROPIC_API", "https://api.anthropic.com");
    let mut req = state
        .http
        .post(format!("{base}/v1/messages"))
        .header("x-api-key", key.trim())
        .header("anthropic-version", API_VERSION)
        .header("content-type", "application/json")
        .timeout(StdDuration::from_secs(if c.tier == AiTier::Smart { 120 } else { 60 }));
    if uses_fallbacks(&model) {
        req = req.header("anthropic-beta", "server-side-fallback-2026-07-01");
    }
    let sent = req.json(&body).send().await;
    let resp = match sent {
        Ok(r) => r,
        Err(e) => {
            let msg = if e.is_timeout() {
                "Claude took too long to answer. Please try again."
            } else {
                "We could not reach Claude. Check the internet connection and try again."
            };
            tracing::warn!(error = %e, "Claude request failed");
            record(state, &c, &model, Tokens::default(), 0, Some(msg.to_string())).await?;
            return Err(upstream(msg));
        }
    };
    let status = resp.status();
    let reply: Value = resp.json().await.unwrap_or(Value::Null);
    if !status.is_success() {
        let msg = explain_error(status.as_u16(), &reply, &model);
        tracing::warn!(status = status.as_u16(), kind = %reply["error"]["type"], "Claude said no");
        record(state, &c, &model, Tokens::default(), 0, Some(msg.clone())).await?;
        return Err(if status.as_u16() == 429 || status.as_u16() == 529 {
            AppError::TooMany(msg)
        } else {
            upstream(msg)
        });
    }
    let used_model = reply["model"].as_str().filter(|m| !m.is_empty()).unwrap_or(&model).to_string();
    let u = &reply["usage"];
    let tokens = Tokens {
        input: u["input_tokens"].as_i64().unwrap_or(0),
        output: u["output_tokens"].as_i64().unwrap_or(0),
        cache_read: u["cache_read_input_tokens"].as_i64().unwrap_or(0),
        cache_write: u["cache_creation_input_tokens"].as_i64().unwrap_or(0),
    };
    let cost = prices::cost_micros(&used_model, tokens);
    let text: String = reply["content"]
        .as_array()
        .map(|blocks| {
            blocks
                .iter()
                .filter(|b| b["type"] == "text")
                .filter_map(|b| b["text"].as_str())
                .collect::<Vec<_>>()
                .join("")
        })
        .unwrap_or_default();
    let stop = reply["stop_reason"].as_str().unwrap_or("");
    let refused = stop == "refusal";
    let mut err = None;
    if stop == "max_tokens" {
        err = Some("Claude's answer was cut off before it finished.".to_string());
    }
    let json = if c.json_schema.is_some() && !refused && err.is_none() {
        match serde_json::from_str::<Value>(text.trim()) {
            Ok(v) => Some(v),
            Err(_) => {
                err = Some("Claude's answer was not in the expected shape.".to_string());
                None
            }
        }
    } else {
        None
    };
    record(state, &c, &used_model, tokens, cost, err.clone()).await?;
    check_budget_notices(state, &s).await?;
    if let Some(e) = err {
        return Err(upstream(format!("{e} Please try again.")));
    }
    Ok(Answer { text: text.trim().to_string(), json, model: used_model, cost_micros: cost, tokens, refused })
}

/// Server-side refusal fallbacks are only sent for the two models known to accept them.
fn uses_fallbacks(model: &str) -> bool {
    matches!(model.trim(), "claude-sonnet-5-5" | "claude-opus-5-5")
}

/// The Messages API body. Thinking stays at the model's default (adaptive); effort is kept low because these
/// are short, grounded writing jobs and thinking is billed as output.
pub fn request_body(model: &str, c: &Call) -> Value {
    let mut system_block = json!({ "type": "text", "text": c.system });
    if c.cache {
        system_block["cache_control"] = json!({ "type": "ephemeral" });
    }
    let messages: Vec<Value> = c
        .messages
        .iter()
        .map(|(role, text)| json!({ "role": if role == "assistant" { "assistant" } else { "user" }, "content": text }))
        .collect();
    let mut output_config = json!({ "effort": "low" });
    if let Some(schema) = &c.json_schema {
        output_config["format"] = json!({ "type": "json_schema", "schema": schema });
    }
    let mut body = json!({
        "model": model,
        "max_tokens": c.max_tokens.max(16),
        "messages": messages,
        "output_config": output_config,
    });
    if !c.system.is_empty() {
        body["system"] = json!([system_block]);
    }
    if uses_fallbacks(model) {
        body["fallbacks"] = json!("default");
    }
    body
}

/// What a person reads when Claude says no. Never includes the key.
pub fn explain_error(status: u16, reply: &Value, model: &str) -> String {
    let kind = reply["error"]["type"].as_str().unwrap_or("");
    let detail = reply["error"]["message"].as_str().unwrap_or("").to_ascii_lowercase();
    match status {
        401 => "Claude did not accept the key. Copy it again from the Claude Console and paste it here.".into(),
        403 => "This key is not allowed to use Claude. Check the key's workspace in the Claude Console.".into(),
        404 if kind == "not_found_error" || detail.contains("model") => format!(
            "Claude does not know the model name \"{model}\". Check the model names on Settings, Connections, Claude."
        ),
        400 if detail.contains("credit") || detail.contains("billing") => {
            "Your Anthropic account is out of credit. Add credit in the Claude Console, then try again.".into()
        }
        400 => "Claude could not handle that request. Please try again, or try a shorter request.".into(),
        413 => "That request was too long for Claude. Please try a shorter one.".into(),
        429 => "Claude is getting too many requests right now. Please wait a minute and try again.".into(),
        529 => "Claude is very busy right now. Please try again in a few minutes.".into(),
        _ => "Claude is having trouble right now. Please try again soon.".into(),
    }
}

async fn record(state: &AppState, c: &Call, model: &str, t: Tokens, cost: i64, error: Option<String>) -> Result<()> {
    let id = ids::new_id("aiu");
    let (feature, model, user, contact) = (c.feature.clone(), model.to_string(), c.user_id.clone(), c.contact_id.clone());
    state
        .db
        .call(move |conn| {
            conn.execute(
                "INSERT INTO ai_usage (id, at, feature, model, input_tokens, output_tokens, cache_read_tokens,
                   cache_write_tokens, cost_micros, user_id, contact_id, ok, error)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
                params![
                    id,
                    time::now(),
                    feature,
                    model,
                    t.input,
                    t.output,
                    t.cache_read,
                    t.cache_write,
                    cost,
                    user,
                    contact,
                    error.is_none() as i64,
                    error
                ],
            )?;
            Ok(())
        })
        .await?;
    state.bus.publish("ai.usage.added", json!({ "feature": c.feature }));
    Ok(())
}

/// The budget in a notice: whole dollars, unless it was typed with cents.
fn budget_text(cents: i64) -> String {
    if cents % 100 == 0 { money::fmt_whole(cents) } else { money::fmt(cents) }
}

/// A bell notice for owners and admins at 80% and again at 100% of the month's budget (once each per month).
pub async fn check_budget_notices(state: &AppState, s: &AiSettings) -> Result<()> {
    if s.budget_cents <= 0 {
        return Ok(());
    }
    let spent = month_spent_micros(state).await?;
    let budget = s.budget_cents.saturating_mul(10_000);
    let level = if spent >= budget {
        100
    } else if spent * 10 >= budget * 8 {
        80
    } else {
        return Ok(());
    };
    let (month, _, _) = month_bounds(state, time::now_utc());
    let last: Option<Value> = state.settings.get("ai.budget_notice").await?;
    let done = last
        .as_ref()
        .filter(|v| v["month"] == month.as_str())
        .and_then(|v| v["level"].as_i64())
        .unwrap_or(0);
    if done >= level {
        return Ok(());
    }
    state.settings.set("ai.budget_notice", &json!({ "month": month, "level": level }), None).await?;
    let (title, body, tone) = if level == 100 {
        (
            "The AI budget for this month is used up",
            format!(
                "Claude has spent the full {} for this month, so the assistant is paused until next month. Raise the budget to turn it back on.",
                budget_text(s.budget_cents)
            ),
            "bad",
        )
    } else {
        (
            "The AI budget is 80% used",
            format!(
                "Claude has spent {} of this month's {}. It stops by itself at the limit.",
                money::fmt((spent + 9_999) / 10_000),
                budget_text(s.budget_cents)
            ),
            "warn",
        )
    };
    for role in [Role::Owner, Role::Admin] {
        let mut n = Notice::new(To::Role(role), "system", title);
        n.body = Some(body.clone());
        n.route = Some("/settings/connections/ai".into());
        n.tone = Some(tone.into());
        notify::send(state, n).await?;
    }
    Ok(())
}

/// The `Ai` service other modules use (the flow `ai` node, inbox helpers, ...).
pub struct ClaudeAi;

#[async_trait]
impl Ai for ClaudeAi {
    async fn ask(&self, state: &AppState, req: AiRequest) -> Result<AiReply> {
        let feature = if req.feature.trim().is_empty() { "ask".to_string() } else { req.feature.clone() };
        let a = call(
            state,
            Call {
                feature,
                tier: req.tier,
                system: req.system.clone(),
                cache: req.cache_system,
                messages: req.messages.iter().map(|m| (m.role.clone(), m.text.clone())).collect(),
                max_tokens: if req.max_tokens == 0 { 1024 } else { req.max_tokens },
                json_schema: req.json_schema.clone(),
                user_id: req.user_id.clone(),
                contact_id: req.contact_id.clone(),
                ..Default::default()
            },
        )
        .await?;
        if a.refused {
            return Err(upstream("Claude declined to answer that. A teammate should take this one."));
        }
        Ok(AiReply { text: a.text, json: a.json, model: a.model, cost_micros: a.cost_micros })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn body_marks_cache_and_schema() {
        let c = Call {
            system: "Rules".into(),
            cache: true,
            messages: vec![("user".into(), "Hi".into())],
            max_tokens: 300,
            json_schema: Some(json!({ "type": "object" })),
            ..Default::default()
        };
        let b = request_body("claude-haiku-5-5", &c);
        assert_eq!(b["system"][0]["cache_control"]["type"], "ephemeral");
        assert_eq!(b["output_config"]["format"]["type"], "json_schema");
        assert!(b.get("fallbacks").is_none());
        let b = request_body("claude-sonnet-5-5", &c);
        assert_eq!(b["fallbacks"], "default");
    }

    #[test]
    fn errors_are_plain_and_never_echo_the_key() {
        let m = explain_error(401, &json!({ "error": { "type": "authentication_error", "message": "invalid x-api-key sk-ant-123" } }), "m");
        assert!(!m.contains("sk-ant"));
        assert!(explain_error(404, &json!({ "error": { "type": "not_found_error", "message": "model: x" } }), "claude-x").contains("claude-x"));
    }
}
