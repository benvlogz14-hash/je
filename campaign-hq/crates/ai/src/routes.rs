//! The `/api/ai` routes. Every one checks the person's permission; the key itself never leaves the server.

use std::collections::{BTreeMap, BTreeSet};

use hq_core::prelude::*;

use hq_core::services::AiTier;

use crate::answers::{self, Outcome};
use crate::client::{self, Call};
use crate::drafts::{self, DraftReq};
use crate::{prices, summary};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/status", get(status))
        .route("/settings", get(get_settings).patch(patch_settings))
        .route("/key", put(put_key).delete(delete_key))
        .route("/test", post(test_key))
        .route("/dm-replies", post(dm_replies))
        .route("/usage", get(usage))
        .route("/answers", get(list_answers).post(create_answer))
        .route("/answers/{id}", get(get_answer).patch(update_answer).delete(delete_answer))
        .route("/gaps", get(list_gaps))
        .route("/gaps/{id}/dismiss", post(dismiss_gap))
        .route("/ask", post(ask))
        .route("/draft", post(draft))
        .route("/summary", get(get_summary).post(make_summary))
}

const KEY_HINT: &str = "ai.key_hint";
const LAST_TEST: &str = "ai.last_test";

async fn status(State(state): State<AppState>, AuthUser(_user): AuthUser) -> Result<Json<Value>> {
    Ok(Json(client::status(&state).await?))
}

// ---------------------------------------------------------------------------------------------------------------
// The Claude card: key, models, budget.

async fn settings_view(state: &AppState) -> Result<Value> {
    let s = client::settings(state).await?;
    let st = client::status(state).await?;
    let hint: Option<String> = state.settings.get(KEY_HINT).await?;
    let last_test: Option<Value> = state.settings.get(LAST_TEST).await?;
    let has_key = state.secrets.has(client::SECRET_KEY).await?;
    let daily: i64 = state.settings.get_or("ai.dm_daily_limit", crate::inbound::DEFAULT_DAILY_LIMIT).await?;
    let weekly: bool = state.settings.get_or("ai.weekly_summary", true).await?;
    Ok(json!({
        "has_key": has_key,
        "key_hint": if has_key { hint } else { None },
        "fast_model": s.fast_model,
        "smart_model": s.smart_model,
        "default_fast": client::DEFAULT_FAST,
        "default_smart": client::DEFAULT_SMART,
        "budget_cents": s.budget_cents,
        "spent_cents": st["spent_cents"],
        "month": st["month"],
        "ready": st["ready"],
        "dm_replies": s.dm_replies,
        "dm_daily_limit": daily,
        "weekly_summary": weekly,
        "last_test": last_test,
        "prices": prices::as_json(),
    }))
}

async fn get_settings(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    user.need(Perm::ManageConnections)?;
    Ok(Json(settings_view(&state).await?))
}

fn check_model(m: &str) -> Result<String> {
    let m = m.trim();
    if m.is_empty() || m.len() > 80 || !m.starts_with("claude-") || !m.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '.' || c == '_') {
        return Err(invalid("Model names look like claude-haiku-5-5. Please check the name."));
    }
    Ok(m.to_string())
}

#[derive(Deserialize)]
struct SettingsPatch {
    fast_model: Option<String>,
    smart_model: Option<String>,
    budget_cents: Option<i64>,
    dm_daily_limit: Option<i64>,
    weekly_summary: Option<bool>,
}

async fn patch_settings(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<SettingsPatch>) -> Result<Json<Value>> {
    user.need(Perm::ManageConnections)?;
    let mut pairs: Vec<(String, Value)> = Vec::new();
    let mut said = Vec::new();
    if let Some(m) = &b.fast_model {
        let m = if m.trim().is_empty() { client::DEFAULT_FAST.to_string() } else { check_model(m)? };
        said.push(format!("fast model {m}"));
        pairs.push(("ai.fast_model".into(), json!(m)));
    }
    if let Some(m) = &b.smart_model {
        let m = if m.trim().is_empty() { client::DEFAULT_SMART.to_string() } else { check_model(m)? };
        said.push(format!("smart model {m}"));
        pairs.push(("ai.smart_model".into(), json!(m)));
    }
    if let Some(c) = b.budget_cents {
        if !(0..=10_000_000).contains(&c) {
            return Err(invalid("The monthly budget must be between $0 and $100,000."));
        }
        said.push(format!("monthly budget {}", money::fmt(c)));
        pairs.push(("ai.monthly_budget_cents".into(), json!(c)));
    }
    if let Some(n) = b.dm_daily_limit {
        if !(1..=200).contains(&n) {
            return Err(invalid("The daily limit per person must be between 1 and 200 replies."));
        }
        pairs.push(("ai.dm_daily_limit".into(), json!(n)));
        said.push(format!("{n} replies a day per person"));
    }
    if let Some(on) = b.weekly_summary {
        pairs.push(("ai.weekly_summary".into(), json!(on)));
        said.push(format!("weekly summary {}", if on { "on" } else { "off" }));
    }
    if pairs.is_empty() {
        return Err(invalid("Nothing to change."));
    }
    state.settings.set_many(pairs, Some(&user.id)).await?;
    audit::log(&state, Some(&user), "ai.settings", &format!("Changed the Claude settings: {}", said.join(", ")), None, json!({})).await?;
    state.bus.publish("ai.settings.changed", json!({}));
    Ok(Json(settings_view(&state).await?))
}

#[derive(Deserialize)]
struct KeyBody {
    key: String,
    #[serde(default = "yes")]
    test: bool,
}
fn yes() -> bool {
    true
}

/// One tiny call. `record` keeps the result as the last check (not when trying a key that is not saved yet).
async fn try_key(state: &AppState, user: &User, key: Option<String>, record: bool) -> Result<Value> {
    let s = client::settings(state).await?;
    let a = client::call(
        state,
        Call {
            feature: "test".into(),
            tier: AiTier::Fast,
            system: "You check that a connection works. Reply with one short friendly sentence.".into(),
            messages: vec![("user".into(), "Say hello to the campaign team.".into())],
            max_tokens: 60,
            user_id: Some(user.id.clone()),
            key,
            skip_budget: true,
            ..Default::default()
        },
    )
    .await;
    let out = match &a {
        Ok(a) => json!({ "ok": true, "at": time::now(), "model": a.model, "message": format!("Claude answered using {}.", s.fast_model) }),
        Err(e) => json!({ "ok": false, "at": time::now(), "model": s.fast_model, "message": e.reason() }),
    };
    if record {
        state.settings.set(LAST_TEST, &out, Some(&user.id)).await?;
    }
    a.map(|_| out)
}

async fn put_key(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<KeyBody>) -> Result<Json<Value>> {
    user.need(Perm::ManageConnections)?;
    let key = b.key.trim().to_string();
    if !key.starts_with("sk-ant-") || key.len() < 20 || key.len() > 400 || key.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err(invalid("That does not look like an Anthropic API key. Keys start with sk-ant- and come from console.anthropic.com."));
    }
    let tested = if b.test { Some(try_key(&state, &user, Some(key.clone()), false).await?) } else { None };
    state.secrets.set(client::SECRET_KEY, &key).await?;
    match tested {
        Some(t) => state.settings.set(LAST_TEST, &t, Some(&user.id)).await?,
        None => state.settings.delete(LAST_TEST).await?,
    }
    let tail: String = key.chars().rev().take(4).collect::<Vec<_>>().into_iter().rev().collect();
    state.settings.set(KEY_HINT, &format!("ends in {tail}"), Some(&user.id)).await?;
    audit::log(&state, Some(&user), "ai.key.saved", "Connected Claude with a new API key", None, json!({})).await?;
    state.bus.publish("ai.settings.changed", json!({}));
    Ok(Json(settings_view(&state).await?))
}

async fn delete_key(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    user.need(Perm::ManageConnections)?;
    state.secrets.delete(client::SECRET_KEY).await?;
    state.settings.delete(KEY_HINT).await?;
    state.settings.delete(LAST_TEST).await?;
    audit::log(&state, Some(&user), "ai.key.removed", "Disconnected Claude (removed the API key)", None, json!({})).await?;
    state.bus.publish("ai.settings.changed", json!({}));
    Ok(Json(settings_view(&state).await?))
}

async fn test_key(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    user.need(Perm::ManageConnections)?;
    if !state.secrets.has(client::SECRET_KEY).await? {
        return Err(invalid("Add your Anthropic API key first."));
    }
    let r = try_key(&state, &user, None, true).await;
    state.bus.publish("ai.settings.changed", json!({}));
    Ok(Json(r?))
}

#[derive(Deserialize)]
struct OnBody {
    on: bool,
}

async fn dm_replies(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<OnBody>) -> Result<Json<Value>> {
    user.need(Perm::EditAutomations)?;
    if b.on && !state.secrets.has(client::SECRET_KEY).await? {
        return Err(invalid("Connect Claude first: an admin adds the API key in Settings, Connections, Claude."));
    }
    let enabled: i64 = state.db.call(|c| db::one(c, "SELECT COUNT(*) FROM kb_articles WHERE enabled = 1", [])).await?;
    if b.on && enabled == 0 {
        return Err(invalid("Add and switch on at least one approved answer first, so the assistant has something to answer from."));
    }
    state.settings.set("ai.dm_replies", &b.on, Some(&user.id)).await?;
    audit::log(
        &state,
        Some(&user),
        "ai.dm_replies",
        if b.on { "Switched on assistant replies to DMs (approved answers only)" } else { "Switched off assistant replies to DMs" },
        None,
        json!({ "on": b.on }),
    )
    .await?;
    state.bus.publish("ai.settings.changed", json!({}));
    Ok(Json(json!({ "on": b.on })))
}

// ---------------------------------------------------------------------------------------------------------------
// Usage: what Claude cost, by day and feature, in the campaign's time zone.

#[derive(Deserialize)]
struct UsageQ {
    days: Option<i64>,
}

pub fn feature_label(f: &str) -> &'static str {
    match f {
        "dm_reply" => "DM replies",
        "draft" => "Drafts",
        "flow_draft" => "Flow drafts",
        "summary" => "Weekly summary",
        "test" => "Tests",
        "ask_test" => "Ask as a supporter",
        "ask" => "Other parts of the app",
        _ => "Other",
    }
}

async fn usage(State(state): State<AppState>, AuthUser(user): AuthUser, Query(q): Query<UsageQ>) -> Result<Json<Value>> {
    user.need(Perm::ManageConnections)?;
    let days = q.days.unwrap_or(30).clamp(1, 90);
    let tz = time::tz(&state);
    let today = chrono::NaiveDate::parse_from_str(&time::today(tz), "%Y-%m-%d").map_err(|_| bad("Bad date."))?;
    let first = today - chrono::Duration::days(days - 1);
    let (from, _) = time::range_bounds_utc(&first.to_string(), &today.to_string(), tz)?;
    let rows = state
        .db
        .call(move |c| {
            let mut st = c.prepare(
                "SELECT at, feature, cost_micros, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, ok
                 FROM ai_usage WHERE at >= ?1 ORDER BY at",
            )?;
            let v = st
                .query_map(params![from], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, i64>(2)?,
                        r.get::<_, i64>(3)?,
                        r.get::<_, i64>(4)?,
                        r.get::<_, i64>(5)?,
                        r.get::<_, i64>(6)?,
                        r.get::<_, i64>(7)?,
                    ))
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            let recent = db::rows(
                c,
                "SELECT id, at, feature, model, cost_micros, ok, error FROM ai_usage ORDER BY at DESC, id DESC LIMIT 12",
                [],
            )?;
            Ok((v, recent))
        })
        .await?;
    let (rows, mut recent) = rows;
    let labels: Vec<String> = (0..days).map(|i| (first + chrono::Duration::days(i)).to_string()).collect();
    let index: BTreeMap<String, usize> = labels.iter().enumerate().map(|(i, d)| (d.clone(), i)).collect();
    let mut series: BTreeMap<String, Vec<i64>> = BTreeMap::new();
    #[derive(Default, Serialize)]
    struct Tot {
        calls: i64,
        failed: i64,
        cost_micros: i64,
        input_tokens: i64,
        output_tokens: i64,
        cache_read_tokens: i64,
        cache_write_tokens: i64,
    }
    let mut by: BTreeMap<String, Tot> = BTreeMap::new();
    let mut all = Tot::default();
    for (at, feature, cost, i, o, cr, cw, ok) in rows {
        let Some(dt) = time::parse(&at) else { continue };
        let day = time::local_date(dt, tz);
        let Some(&ix) = index.get(&day) else { continue };
        let label = feature_label(&feature).to_string();
        series.entry(label.clone()).or_insert_with(|| vec![0; days as usize])[ix] += cost;
        for t in [by.entry(label).or_default(), &mut all] {
            t.calls += 1;
            t.failed += (ok == 0) as i64;
            t.cost_micros += cost;
            t.input_tokens += i;
            t.output_tokens += o;
            t.cache_read_tokens += cr;
            t.cache_write_tokens += cw;
        }
    }
    for r in recent.iter_mut() {
        let f = r["feature"].as_str().unwrap_or("").to_string();
        r["label"] = json!(feature_label(&f));
    }
    let features: BTreeSet<String> = series.keys().cloned().collect();
    Ok(Json(json!({
        "days": labels,
        "features": features,
        // Cost in micro-dollars (millionths of a dollar) per feature per day.
        "series": series,
        "by_feature": by,
        "totals": all,
        "recent": recent,
        "status": client::status(&state).await?,
    })))
}

// ---------------------------------------------------------------------------------------------------------------
// Approved answers.

#[derive(Deserialize)]
struct ListQ {
    q: Option<String>,
    tag: Option<String>,
    state: Option<String>,
}

async fn list_answers(State(state): State<AppState>, AuthUser(user): AuthUser, Query(q): Query<ListQ>) -> Result<Json<Value>> {
    user.need(Perm::ViewInbox)?;
    let needle = q.q.unwrap_or_default().trim().to_lowercase().chars().take(100).collect::<String>();
    let tag = q.tag.unwrap_or_default().trim().to_lowercase();
    let only: Option<i64> = match q.state.as_deref() {
        Some("on") => Some(1),
        Some("off") => Some(0),
        _ => None,
    };
    let (items, tags, counts) = state
        .db
        .call(move |c| {
            let like = format!("%{}%", needle.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_"));
            let items = db::rows(
                c,
                "SELECT id, title, body, tags_json, enabled, uses, updated_by, updated_at, created_at FROM kb_articles
                 WHERE (?1 = '%%' OR lower(title) LIKE ?1 ESCAPE '\\' OR lower(body) LIKE ?1 ESCAPE '\\')
                   AND (?2 IS NULL OR enabled = ?2)
                   AND (?3 = '' OR EXISTS (SELECT 1 FROM json_each(kb_articles.tags_json) WHERE lower(json_each.value) = ?3))
                 ORDER BY enabled DESC, updated_at DESC LIMIT 500",
                params![like, only, tag],
            )?;
            let tags = db::rows(
                c,
                "SELECT lower(j.value) AS tag, COUNT(*) AS n FROM kb_articles, json_each(kb_articles.tags_json) j GROUP BY lower(j.value) ORDER BY n DESC, tag",
                [],
            )?;
            let counts = db::row(
                c,
                "SELECT COUNT(*) AS total, COALESCE(SUM(enabled), 0) AS on_count,
                        (SELECT COUNT(*) FROM kb_gaps WHERE resolved_at IS NULL) AS open_gaps FROM kb_articles",
                [],
            )?;
            Ok((items, tags, counts))
        })
        .await?;
    let s = client::settings(&state).await?;
    Ok(Json(json!({ "items": items, "tags": tags, "counts": counts, "dm_replies": s.dm_replies })))
}

#[derive(Deserialize, Default)]
struct AnswerBody {
    title: Option<String>,
    body: Option<String>,
    tags: Option<Vec<String>>,
    enabled: Option<bool>,
    gap_id: Option<String>,
}

fn clean_title(t: &str) -> Result<String> {
    let t = t.trim();
    if t.is_empty() {
        return Err(invalid("Please write the question this answers."));
    }
    if t.chars().count() > 200 {
        return Err(invalid("Please keep the question under 200 characters."));
    }
    Ok(t.to_string())
}

fn clean_body(b: &str) -> Result<String> {
    let b = b.trim();
    if b.is_empty() {
        return Err(invalid("Please write the answer."));
    }
    if b.chars().count() > 2_000 {
        return Err(invalid("Please keep the answer under 2,000 characters. Split long topics into separate answers."));
    }
    Ok(b.to_string())
}

fn clean_tags(t: &[String]) -> Result<Vec<String>> {
    let mut out: Vec<String> = Vec::new();
    for x in t {
        let x = x.trim().trim_start_matches('#').to_lowercase();
        if x.is_empty() {
            continue;
        }
        if x.chars().count() > 30 {
            return Err(invalid("Tags must be under 30 characters."));
        }
        if !out.contains(&x) {
            out.push(x);
        }
    }
    if out.len() > 10 {
        return Err(invalid("Please use at most 10 tags."));
    }
    Ok(out)
}

async fn get_answer(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    user.need(Perm::ViewInbox)?;
    let a = state
        .db
        .call(move |c| {
            db::row(
                c,
                "SELECT id, title, body, tags_json, enabled, uses, updated_by, updated_at, created_at FROM kb_articles WHERE id = ?1",
                params![id],
            )
        })
        .await?
        .ok_or_else(|| not_found("answer"))?;
    Ok(Json(a))
}

async fn create_answer(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<AnswerBody>) -> Result<Json<Value>> {
    user.need(Perm::EditAutomations)?;
    let title = clean_title(b.title.as_deref().unwrap_or(""))?;
    let body = clean_body(b.body.as_deref().unwrap_or(""))?;
    let tags = db::json_text(&clean_tags(&b.tags.unwrap_or_default())?)?;
    let enabled = b.enabled.unwrap_or(true);
    let id = ids::new_id("kb");
    let now = time::now();
    let (aid, uid, gap) = (id.clone(), user.id.clone(), b.gap_id.clone());
    let resolved = state
        .db
        .tx(move |c| {
            c.execute(
                "INSERT INTO kb_articles (id, title, body, tags_json, enabled, uses, updated_by, updated_at, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, 0, ?6, ?7, ?7)",
                params![aid, title, body, tags, enabled as i64, uid, now],
            )?;
            let mut n = 0;
            if let Some(g) = gap {
                n = c.execute(
                    "UPDATE kb_gaps SET resolved_at = ?2, article_id = ?3 WHERE id = ?1 AND resolved_at IS NULL",
                    params![g, now, aid],
                )?;
            }
            Ok(n)
        })
        .await?;
    audit::log(&state, Some(&user), "ai.answer.created", "Added an approved answer", Some(("kb_article", &id)), json!({})).await?;
    state.bus.publish("ai.answer.changed", json!({ "id": id }));
    if resolved > 0 {
        state.bus.publish("ai.gap.changed", json!({ "id": b.gap_id }));
    }
    get_answer(State(state), AuthUser(user), Path(id)).await
}

async fn update_answer(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
    Json(b): Json<AnswerBody>,
) -> Result<Json<Value>> {
    user.need(Perm::EditAutomations)?;
    let title = b.title.as_deref().map(clean_title).transpose()?;
    let body = b.body.as_deref().map(clean_body).transpose()?;
    let tags = match &b.tags {
        Some(t) => Some(db::json_text(&clean_tags(t)?)?),
        None => None,
    };
    let enabled = b.enabled.map(|e| e as i64);
    let (aid, uid, now) = (id.clone(), user.id.clone(), time::now());
    let n = state
        .db
        .call(move |c| {
            Ok(c.execute(
                "UPDATE kb_articles SET title = COALESCE(?2, title), body = COALESCE(?3, body), tags_json = COALESCE(?4, tags_json),
                        enabled = COALESCE(?5, enabled), updated_by = ?6, updated_at = ?7 WHERE id = ?1",
                params![aid, title, body, tags, enabled, uid, now],
            )?)
        })
        .await?;
    if n == 0 {
        return Err(not_found("answer"));
    }
    let what = match (b.enabled, b.title.is_some() || b.body.is_some() || b.tags.is_some()) {
        (Some(true), false) => "Switched on an approved answer",
        (Some(false), false) => "Switched off an approved answer",
        _ => "Edited an approved answer",
    };
    audit::log(&state, Some(&user), "ai.answer.updated", what, Some(("kb_article", &id)), json!({})).await?;
    state.bus.publish("ai.answer.changed", json!({ "id": id }));
    get_answer(State(state), AuthUser(user), Path(id)).await
}

async fn delete_answer(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    user.need(Perm::EditAutomations)?;
    let aid = id.clone();
    let n = state
        .db
        .tx(move |c| {
            c.execute("UPDATE kb_gaps SET article_id = NULL WHERE article_id = ?1", params![aid])?;
            Ok(c.execute("DELETE FROM kb_articles WHERE id = ?1", params![aid])?)
        })
        .await?;
    if n == 0 {
        return Err(not_found("answer"));
    }
    audit::log(&state, Some(&user), "ai.answer.deleted", "Deleted an approved answer", Some(("kb_article", &id)), json!({})).await?;
    state.bus.publish("ai.answer.changed", json!({ "id": id }));
    Ok(Json(json!({ "ok": true })))
}

// ---------------------------------------------------------------------------------------------------------------
// Questions the assistant could not answer.

#[derive(Deserialize)]
struct GapQ {
    status: Option<String>,
}

async fn list_gaps(State(state): State<AppState>, AuthUser(user): AuthUser, Query(q): Query<GapQ>) -> Result<Json<Value>> {
    user.need(Perm::ViewInbox)?;
    let which = match q.status.as_deref() {
        Some("resolved") => "resolved",
        Some("all") => "all",
        _ => "open",
    };
    let items = state
        .db
        .call(move |c| {
            db::rows(
                c,
                "SELECT g.id, g.question, g.contact_id, g.at, g.resolved_at, g.article_id,
                        COALESCE(NULLIF(m.name, ''), m.username) AS contact_name, a.title AS article_title
                 FROM kb_gaps g LEFT JOIN msg_contacts m ON m.id = g.contact_id LEFT JOIN kb_articles a ON a.id = g.article_id
                 WHERE (?1 = 'all') OR (?1 = 'open' AND g.resolved_at IS NULL) OR (?1 = 'resolved' AND g.resolved_at IS NOT NULL)
                 ORDER BY g.at DESC LIMIT 300",
                params![which],
            )
        })
        .await?;
    Ok(Json(json!({ "items": items })))
}

async fn dismiss_gap(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    user.need(Perm::EditAutomations)?;
    let (gid, now) = (id.clone(), time::now());
    let n = state
        .db
        .call(move |c| Ok(c.execute("UPDATE kb_gaps SET resolved_at = ?2 WHERE id = ?1 AND resolved_at IS NULL", params![gid, now])?))
        .await?;
    if n == 0 {
        return Err(not_found("question"));
    }
    audit::log(&state, Some(&user), "ai.gap.dismissed", "Set aside a question the assistant could not answer", Some(("kb_gap", &id)), json!({}))
        .await?;
    state.bus.publish("ai.gap.changed", json!({ "id": id }));
    Ok(Json(json!({ "ok": true })))
}

// ---------------------------------------------------------------------------------------------------------------
// The test box, drafts and the weekly summary.

#[derive(Deserialize)]
struct AskBody {
    question: String,
}

async fn ask(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<AskBody>) -> Result<Json<Value>> {
    user.need(Perm::UseAi)?;
    user.need(Perm::ViewInbox)?;
    let q = b.question.trim();
    if q.is_empty() {
        return Err(invalid("Type a question a supporter might ask."));
    }
    if q.chars().count() > 1_000 {
        return Err(invalid("Please keep the question under 1,000 characters."));
    }
    // A test sends nothing and records no unanswered question, but it does cost a call (shown under usage).
    let out = answers::respond(&state, q, vec![], None, Some(user.id.clone()), "ask_test").await?;
    Ok(Json(match out {
        Outcome::Answered { text, used } => json!({ "outcome": "answered", "text": text, "used": used, "reason": null }),
        Outcome::Bot { text } => json!({ "outcome": "bot", "text": text, "used": [], "reason": "Asked whether it is talking to a person: this fixed reply is always used." }),
        Outcome::Handoff { text, reason, .. } => json!({ "outcome": "handoff", "text": text, "used": [], "reason": reason }),
    }))
}

async fn draft(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<DraftReq>) -> Result<Json<Value>> {
    Ok(Json(drafts::draft(&state, &user, b).await?))
}

async fn get_summary(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    user.need(Perm::UseAi)?;
    let s: Option<Value> = state.settings.get("ai.summary").await?;
    let on: bool = state.settings.get_or("ai.weekly_summary", true).await?;
    Ok(Json(json!({ "summary": s, "weekly_on": on })))
}

async fn make_summary(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    user.need(Perm::UseAi)?;
    let s = summary::write(&state, Some(&user)).await?;
    audit::log(&state, Some(&user), "ai.summary", "Wrote the weekly summary", None, json!({})).await?;
    Ok(Json(json!({ "summary": s })))
}
