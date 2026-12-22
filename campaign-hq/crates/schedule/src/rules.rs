//! Schedule automations: "When this happens, put this on the schedule." A rule has one trigger (a pledge's due
//! date arrives, a gift over an amount, a new event request, a to-do gets a due date, every day at a time, a
//! conversation tagged "Follow up") and one action (add an event or time block, add a to-do, tell someone under
//! the bell). Rules run every minute while switched on; each thing they act on is remembered (`sch_rule_runs`) so it
//! is done once, each rule has a cap per day, and what they make never sets off another rule.
//! "Try it now" shows what a rule would make without making anything.

use axum::http::StatusCode;
use chrono::{Datelike, Duration as CDuration, NaiveDate, NaiveTime};
use hq_core::prelude::*;

use crate::push::{self, Push};
use crate::routes;

pub const TRIGGERS: &[(&str, &str)] = &[
    ("pledge_due", "A pledge's due date arrives"),
    ("donation_over", "A gift comes in over an amount"),
    ("event_request", "Someone asks for the candidate's time"),
    ("task_due", "A to-do gets a due date"),
    ("daily", "Every day at a time"),
    ("conversation_followup", "A conversation is tagged \u{201c}Follow up\u{201d}"),
];
pub const ACTIONS: &[(&str, &str)] = &[
    ("event", "Put a block on the schedule"),
    ("todo", "Add a to-do"),
    ("notify", "Tell someone under the bell"),
];
pub const DAYS: &[(&str, &str)] = &[
    ("same_day", "that day"),
    ("today", "today"),
    ("tomorrow", "tomorrow"),
    ("next_weekday", "the next weekday"),
    ("in_3_days", "3 days later"),
];

#[derive(Clone, Debug, Default, Serialize)]
pub struct Rule {
    pub id: String,
    pub name: String,
    pub trigger_kind: String,
    pub trigger: Value,
    pub action_kind: String,
    pub action: Value,
    pub enabled: bool,
    pub daily_cap: i64,
    pub since: Option<String>,
    pub last_run_at: Option<String>,
    pub last_result: Option<String>,
    pub made_count: i64,
    pub template_key: Option<String>,
    pub created_by: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

const RCOLS: &str = "id, name, trigger_kind, trigger_json, action_kind, action_json, enabled, daily_cap, since, last_run_at,
  last_result, made_count, template_key, created_by, created_at, updated_at";

fn from_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<Rule> {
    let t: String = r.get("trigger_json")?;
    let a: String = r.get("action_json")?;
    Ok(Rule {
        id: r.get("id")?,
        name: r.get("name")?,
        trigger_kind: r.get("trigger_kind")?,
        trigger: serde_json::from_str(&t).unwrap_or(json!({})),
        action_kind: r.get("action_kind")?,
        action: serde_json::from_str(&a).unwrap_or(json!({})),
        enabled: r.get::<_, i64>("enabled")? != 0,
        daily_cap: r.get("daily_cap")?,
        since: r.get("since")?,
        last_run_at: r.get("last_run_at")?,
        last_result: r.get("last_result")?,
        made_count: r.get("made_count")?,
        template_key: r.get("template_key")?,
        created_by: r.get("created_by")?,
        created_at: r.get("created_at")?,
        updated_at: r.get("updated_at")?,
    })
}

pub fn by_id(c: &Connection, id: &str) -> Result<Option<Rule>> {
    Ok(c.query_row(&format!("SELECT {RCOLS} FROM sch_rules WHERE id = ?1"), [id], from_row).optional()?)
}
pub fn all(c: &Connection) -> Result<Vec<Rule>> {
    let mut st = c.prepare(&format!("SELECT {RCOLS} FROM sch_rules ORDER BY created_at"))?;
    let v = st.query_map([], from_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(v)
}
pub fn save(c: &Connection, r: &Rule) -> Result<()> {
    c.execute(
        &format!("INSERT OR REPLACE INTO sch_rules ({RCOLS}) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)"),
        params![
            r.id, r.name, r.trigger_kind, r.trigger.to_string(), r.action_kind, r.action.to_string(), r.enabled as i64,
            r.daily_cap, r.since, r.last_run_at, r.last_result, r.made_count, r.template_key, r.created_by, r.created_at,
            r.updated_at
        ],
    )?;
    Ok(())
}

// ------------------------------------------------------------------------------------------------------------
// Plain English

fn hm_words(t: &str) -> String {
    NaiveTime::parse_from_str(t, "%H:%M").map(|x| x.format("%-I:%M %p").to_string()).unwrap_or_else(|_| t.to_string())
}

fn who_words(w: &str, names: &std::collections::HashMap<String, String>) -> String {
    match w {
        "candidate" | "" => "the candidate".into(),
        "everyone" => "everyone".into(),
        "admins" => "the admins".into(),
        id => names.get(id).cloned().unwrap_or_else(|| "someone on the team".into()),
    }
}

/// "When a pledge's due date arrives, put a 15-minute block on the schedule the next weekday at 10:00 AM for the
/// candidate."
pub fn describe(r: &Rule, names: &std::collections::HashMap<String, String>) -> String {
    let when = match r.trigger_kind.as_str() {
        "pledge_due" => "When a pledge's due date arrives".to_string(),
        "donation_over" => format!("When a gift of {} or more comes in", dollars(r.trigger["amount_cents"].as_i64().unwrap_or(0))),
        "event_request" => "When someone asks for the candidate's time".to_string(),
        "task_due" => "When a to-do gets a due date".to_string(),
        "daily" => format!(
            "Every {} at {}",
            if r.trigger["weekdays"].as_bool().unwrap_or(false) { "weekday" } else { "day" },
            hm_words(r.trigger["at"].as_str().unwrap_or("08:00"))
        ),
        "conversation_followup" => format!("When a conversation is tagged \u{201c}{}\u{201d}", r.trigger["tag"].as_str().unwrap_or("Follow up")),
        _ => "When something happens".to_string(),
    };
    let a = &r.action;
    let day = DAYS.iter().find(|d| Some(d.0) == a["day"].as_str()).map(|d| d.1).unwrap_or("that day");
    let what = match r.action_kind.as_str() {
        "event" => format!(
            "put a {}-minute block \u{201c}{}\u{201d} on the schedule {day} at {} for {}",
            a["minutes"].as_i64().unwrap_or(30),
            a["title"].as_str().unwrap_or("Follow up"),
            hm_words(a["time"].as_str().unwrap_or("10:00")),
            who_words(a["for"].as_str().unwrap_or("candidate"), names)
        ),
        "todo" => format!("add the to-do \u{201c}{}\u{201d} for {}, due {day}", a["title"].as_str().unwrap_or("Follow up"), who_words(a["for"].as_str().unwrap_or("candidate"), names)),
        "notify" => format!("tell {} under the bell: \u{201c}{}\u{201d}", who_words(a["for"].as_str().unwrap_or("everyone"), names), a["text"].as_str().unwrap_or("")),
        _ => "do something".to_string(),
    };
    // Placeholders read as words, and no doubled full stop after a quote that already ends a sentence.
    let what = what
        .replace("{name}", "(their name)")
        .replace("{amount}", "(the amount)")
        .replace("{what}", "(what it is about)")
        .replace(".\u{201d}", "\u{201d}")
        .replace("!\u{201d}", "\u{201d}")
        .replace("?\u{201d}", "\u{201d}");
    format!("{when}, {what}.")
}

fn dollars(c: i64) -> String {
    let d = c / 100;
    let mut s = d.to_string();
    let mut i = s.len() as i64 - 3;
    while i > 0 {
        s.insert(i as usize, ',');
        i -= 3;
    }
    format!("${s}")
}

// ------------------------------------------------------------------------------------------------------------
// Checking and running

/// One thing a trigger found.
#[derive(Clone, Debug, Serialize)]
pub struct Hit {
    pub key: String,
    /// Fills {name}, {amount}, {what} in titles.
    pub name: String,
    pub amount: Option<String>,
    pub what: String,
    /// The day it is about (a due date), else today.
    pub date: NaiveDate,
    pub route: Option<String>,
    pub ref_type: String,
    pub ref_id: Option<String>,
}

fn fill(t: &str, h: &Hit) -> String {
    t.replace("{name}", &h.name).replace("{amount}", h.amount.as_deref().unwrap_or("")).replace("{what}", &h.what).trim().to_string()
}

/// What the trigger finds right now. `since` limits it to things after that moment (when the rule was switched on).
fn hits(c: &Connection, r: &Rule, today: NaiveDate, now_local: NaiveTime, since: &str) -> Result<Vec<Hit>> {
    let mut out = Vec::new();
    let has = |t: &str| -> Result<bool> {
        Ok(c.query_row("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1", [t], |_| Ok(())).optional()?.is_some())
    };
    match r.trigger_kind.as_str() {
        "pledge_due" if has("fr_pledges")? => {
            let mut st = c.prepare("SELECT id, name, amount_cents, due_date, donor_id FROM fr_pledges WHERE status = 'open' AND due_date = ?1 LIMIT 100")?;
            let rows = st.query_map([today.to_string()], |x| Ok((x.get::<_, String>(0)?, x.get::<_, String>(1)?, x.get::<_, i64>(2)?, x.get::<_, String>(3)?, x.get::<_, Option<String>>(4)?)))?;
            for x in rows {
                let (id, name, cents, due, donor) = x?;
                out.push(Hit {
                    key: format!("pledge:{id}:{due}"),
                    what: format!("their {} pledge", dollars(cents)),
                    name,
                    amount: Some(dollars(cents)),
                    date: today,
                    route: Some(donor.map(|d| format!("/fundraising/donors/{d}")).unwrap_or_else(|| "/fundraising/calltime".into())),
                    ref_type: "pledge".into(),
                    ref_id: Some(id),
                });
            }
        }
        "donation_over" if has("ab_contributions")? => {
            let min = r.trigger["amount_cents"].as_i64().unwrap_or(100_000).max(100);
            let mut st = c.prepare(
                "SELECT lineitem_id, COALESCE(TRIM(COALESCE(first_name,'') || ' ' || COALESCE(last_name,'')), 'A donor'), amount_cents, donor_id
                   FROM ab_contributions WHERE amount_cents >= ?1 AND paid_at >= ?2 ORDER BY paid_at LIMIT 100",
            )?;
            let rows = st.query_map(params![min, since], |x| Ok((x.get::<_, String>(0)?, x.get::<_, String>(1)?, x.get::<_, i64>(2)?, x.get::<_, Option<String>>(3)?)))?;
            for x in rows {
                let (id, name, cents, donor) = x?;
                out.push(Hit {
                    key: format!("gift:{id}"),
                    name: if name.trim().is_empty() { "A donor".into() } else { name },
                    amount: Some(dollars(cents)),
                    what: format!("their {} gift", dollars(cents)),
                    date: today,
                    route: donor.map(|d| format!("/fundraising/donors/{d}")),
                    ref_type: "gift".into(),
                    ref_id: Some(id),
                });
            }
        }
        "event_request" => {
            let mut st = c.prepare("SELECT id, title, start_date FROM sch_events WHERE status = 'requested' AND deleted_at IS NULL AND created_at >= ?1 LIMIT 100")?;
            let rows = st.query_map([since], |x| Ok((x.get::<_, String>(0)?, x.get::<_, String>(1)?, x.get::<_, String>(2)?)))?;
            for x in rows {
                let (id, title, day) = x?;
                out.push(Hit {
                    key: format!("request:{id}"),
                    name: title.clone(),
                    amount: None,
                    what: format!("the request \u{201c}{title}\u{201d}"),
                    date: time::parse_date(&day).unwrap_or(today),
                    route: Some("/schedule/requests".into()),
                    ref_type: "request".into(),
                    ref_id: Some(id),
                });
            }
        }
        "task_due" => {
            let mut st = c.prepare(
                "SELECT id, title, due_date FROM tasks WHERE due_date IS NOT NULL AND status != 'done' AND updated_at >= ?1
                   AND (ref_type IS NULL OR ref_type NOT LIKE 'schedule_%') LIMIT 100",
            )?;
            let rows = st.query_map([since], |x| Ok((x.get::<_, String>(0)?, x.get::<_, String>(1)?, x.get::<_, String>(2)?)))?;
            for x in rows {
                let (id, title, due) = x?;
                let Ok(d) = time::parse_date(&due) else { continue };
                out.push(Hit {
                    key: format!("task:{id}:{due}"),
                    name: title.clone(),
                    amount: None,
                    what: title,
                    date: d,
                    route: Some("/team/tasks".into()),
                    ref_type: "task".into(),
                    ref_id: Some(id),
                });
            }
        }
        "daily" => {
            let at = r.trigger["at"].as_str().and_then(|t| NaiveTime::parse_from_str(t, "%H:%M").ok()).unwrap_or(NaiveTime::from_hms_opt(8, 0, 0).unwrap_or_default());
            let weekdays = r.trigger["weekdays"].as_bool().unwrap_or(false);
            if now_local >= at && (!weekdays || today.weekday().number_from_monday() <= 5) {
                out.push(Hit {
                    key: format!("day:{today}"),
                    name: String::new(),
                    amount: None,
                    what: today.format("%A, %B %-d").to_string(),
                    date: today,
                    route: None,
                    ref_type: "daily".into(),
                    ref_id: None,
                });
            }
        }
        "conversation_followup" if has("msg_contact_tags")? => {
            let tag = r.trigger["tag"].as_str().unwrap_or("Follow up").to_string();
            let mut st = c.prepare(
                "SELECT c.id, COALESCE(c.name, '@' || c.username, 'Someone'), ct.at FROM msg_contact_tags ct
                   JOIN msg_tags t ON t.id = ct.tag_id JOIN msg_contacts c ON c.id = ct.contact_id
                  WHERE t.name = ?1 COLLATE NOCASE AND ct.at >= ?2 LIMIT 100",
            )?;
            let rows = st.query_map(params![tag, since], |x| Ok((x.get::<_, String>(0)?, x.get::<_, String>(1)?, x.get::<_, String>(2)?)))?;
            for x in rows {
                let (id, name, at) = x?;
                out.push(Hit {
                    key: format!("conversation:{id}:{at}"),
                    what: format!("the conversation with {name}"),
                    name,
                    amount: None,
                    date: today,
                    route: Some(format!("/inbox/{id}")),
                    ref_type: "conversation".into(),
                    ref_id: Some(id),
                });
            }
        }
        _ => {}
    }
    Ok(out)
}

fn day_for(a: &Value, h: &Hit, today: NaiveDate) -> NaiveDate {
    match a["day"].as_str().unwrap_or("same_day") {
        "today" => today,
        "tomorrow" => today + CDuration::days(1),
        "next_weekday" => push::next_weekday(today),
        "in_3_days" => h.date.max(today) + CDuration::days(3),
        _ => h.date.max(today),
    }
}

/// What one run did (or would do).
#[derive(Debug, Default, Serialize)]
pub struct Outcome {
    pub found: usize,
    pub made: Vec<String>,
    pub would: Vec<String>,
    pub already: usize,
    pub capped: usize,
}

async fn candidate_id(state: &AppState) -> Result<Option<String>> {
    state
        .db
        .call(|c| Ok(c.query_row("SELECT id FROM users WHERE role = 'candidate' AND disabled_at IS NULL ORDER BY created_at LIMIT 1", [], |r| r.get(0)).optional()?))
        .await
}

/// Runs a rule. `dry` = only say what it would make (Try it now).
pub async fn run(state: &AppState, rule: &Rule, dry: bool) -> Result<Outcome> {
    let tz = routes::tz(state);
    let now = time::now_utc();
    let local = now.with_timezone(&tz);
    let today = local.date_naive();
    // Try it now looks back a week, so there is something to show.
    let since = if dry { time::fmt(now - CDuration::days(7)) } else { rule.since.clone().unwrap_or_else(|| rule.updated_at.clone()) };
    let (r2, s2, nl) = (rule.clone(), since.clone(), local.time());
    let found = state.db.call(move |c| hits(c, &r2, today, nl, &s2)).await?;
    let (day_from, _) = time::day_bounds_utc(today, tz);
    let rid = rule.id.clone();
    let df = time::fmt(day_from);
    let done_today: i64 = state.db.call(move |c| Ok(c.query_row("SELECT COUNT(*) FROM sch_rule_runs WHERE rule_id = ?1 AND at >= ?2", params![rid, df], |r| r.get(0))?)).await?;
    let mut out = Outcome { found: found.len(), ..Default::default() };
    let mut room = (rule.daily_cap - done_today).max(0);
    let cand = candidate_id(state).await?;
    for h in found {
        let (rid, key) = (rule.id.clone(), h.key.clone());
        let seen: bool = state
            .db
            .call(move |c| Ok(c.query_row("SELECT 1 FROM sch_rule_runs WHERE rule_id = ?1 AND dedupe_key = ?2", params![rid, key], |_| Ok(())).optional()?.is_some()))
            .await?;
        if seen {
            out.already += 1;
            continue;
        }
        if room <= 0 {
            out.capped += 1;
            continue;
        }
        let a = &rule.action;
        let day = day_for(a, &h, today);
        let who = match a["for"].as_str().unwrap_or("candidate") {
            "candidate" | "" => cand.clone(),
            "everyone" | "admins" => None,
            id => Some(id.to_string()),
        };
        let summary = match rule.action_kind.as_str() {
            "event" => format!(
                "{} on {} at {}",
                fill(a["title"].as_str().unwrap_or("Follow up with {name}"), &h),
                day.format("%a %b %-d"),
                hm_words(a["time"].as_str().unwrap_or("10:00"))
            ),
            "todo" => format!("To-do: {} (due {})", fill(a["title"].as_str().unwrap_or("Follow up with {name}"), &h), day.format("%a %b %-d")),
            "notify" => format!("Bell: {}", fill(a["text"].as_str().unwrap_or("Check the schedule"), &h)),
            _ => continue,
        };
        if dry {
            out.would.push(summary);
            room -= 1;
            continue;
        }
        let (made_type, made_id) = match rule.action_kind.as_str() {
            "event" => {
                let p = Push {
                    key: format!("rule:{}:{}", rule.id, h.key),
                    title: fill(a["title"].as_str().unwrap_or("Follow up with {name}"), &h),
                    date: day.to_string(),
                    start_time: Some(a["time"].as_str().unwrap_or("10:00").to_string()),
                    minutes: a["minutes"].as_i64().unwrap_or(30),
                    type_key: a["type_key"].as_str().map(str::to_string),
                    tone: a["tone"].as_str().map(str::to_string),
                    for_user_id: who.clone(),
                    notes: Some(format!("Added by the schedule automation \u{201c}{}\u{201d}.", rule.name)),
                    ref_type: "automation".into(),
                    ref_id: Some(rule.id.clone()),
                    ref_route: h.route.clone(),
                    ref_label: h.route.as_ref().map(|_| "Open what it was about".to_string()),
                };
                let (e, _) = push::push(state, None, p).await?;
                ("event", e.id)
            }
            "todo" => {
                let id = tasks::create(
                    state,
                    tasks::NewTask {
                        title: fill(a["title"].as_str().unwrap_or("Follow up with {name}"), &h),
                        notes: Some(format!("Added by the schedule automation \u{201c}{}\u{201d}.", rule.name)),
                        assignee_id: who.clone(),
                        due_date: Some(day.to_string()),
                        ref_type: Some("schedule_rule".into()),
                        ref_id: Some(format!("{}:{}", rule.id, h.key)),
                        created_by: rule.created_by.clone(),
                    },
                )
                .await?;
                ("task", id)
            }
            _ => {
                let to = match a["for"].as_str().unwrap_or("everyone") {
                    "everyone" => notify::To::Everyone,
                    "admins" => notify::To::Role(Role::Admin),
                    "candidate" | "" => notify::To::Role(Role::Candidate),
                    id => notify::To::User(id.to_string()),
                };
                let mut n = notify::Notice::new(to, "schedule", &fill(a["text"].as_str().unwrap_or("Check the schedule"), &h));
                n.route = Some(h.route.clone().unwrap_or_else(|| "/schedule".into()));
                let ids = notify::send(state, n).await?;
                ("notice", ids.into_iter().next().unwrap_or_default())
            }
        };
        let (rid, key, s2, mt) = (rule.id.clone(), h.key.clone(), summary.clone(), made_type.to_string());
        let inserted = state
            .db
            .call(move |c| {
                Ok(c.execute(
                    "INSERT OR IGNORE INTO sch_rule_runs (id, rule_id, dedupe_key, made_type, made_id, summary, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                    params![ids::new_id("srr"), rid, key, mt, made_id, s2, time::now()],
                )?)
            })
            .await?;
        if inserted == 1 {
            out.made.push(summary);
            room -= 1;
        }
    }
    if !dry {
        let (id, made) = (rule.id.clone(), out.made.clone());
        let result = if made.is_empty() {
            None
        } else if made.len() == 1 {
            Some(made[0].trim_end_matches(['.', ' ']).to_string())
        } else {
            Some(format!("{} and {} more", made[0].trim_end_matches(['.', ' ']), made.len() - 1))
        };
        let n = made.len() as i64;
        state
            .db
            .call(move |c| {
                if n > 0 {
                    c.execute(
                        "UPDATE sch_rules SET last_run_at = ?2, last_result = ?3, made_count = made_count + ?4 WHERE id = ?1",
                        params![id, time::now(), result, n],
                    )?;
                }
                Ok(())
            })
            .await?;
    }
    Ok(out)
}

/// Every minute: run the rules that are switched on.
pub async fn tick(state: &AppState) -> Result<usize> {
    let rules = state.db.call(|c| Ok(all(c)?.into_iter().filter(|r| r.enabled).collect::<Vec<_>>())).await?;
    let mut n = 0;
    for r in rules {
        match run(state, &r, false).await {
            Ok(o) => n += o.made.len(),
            Err(e) => tracing::warn!("schedule automation {} failed: {e}", r.id),
        }
    }
    Ok(n)
}

// ------------------------------------------------------------------------------------------------------------
// The examples, made once

pub async fn seed(state: &AppState) -> Result<()> {
    let done: bool = state.settings.get_or("schedule.rules_seeded", false).await?;
    if done {
        return Ok(());
    }
    let now = time::now();
    let mk = |key: &str, name: &str, tk: &str, t: Value, ak: &str, a: Value, on: bool| Rule {
        id: ids::new_id("srl"),
        name: name.into(),
        trigger_kind: tk.into(),
        trigger: t,
        action_kind: ak.into(),
        action: a,
        enabled: on,
        daily_cap: 10,
        since: Some(now.clone()),
        template_key: Some(key.into()),
        created_at: now.clone(),
        updated_at: now.clone(),
        ..Default::default()
    };
    let rules = vec![
        mk("pledge_callback", "Call back when a pledge is due", "pledge_due", json!({}), "event",
            json!({ "title": "Call {name} about {what}", "day": "next_weekday", "time": "10:00", "minutes": 15, "for": "candidate", "type_key": "call_time" }), false),
        mk("big_gift_thanks", "Thank-you call for a big gift", "donation_over", json!({ "amount_cents": 100_000 }), "todo",
            json!({ "title": "Call {name} to say thank you for {what}", "day": "today", "for": "candidate" }), false),
        mk("tomorrow_look", "Look at tomorrow at 4 PM", "daily", json!({ "at": "16:00", "weekdays": true }), "notify",
            json!({ "text": "Take a minute to look at tomorrow's schedule.", "for": "everyone" }), true),
    ];
    state
        .db
        .tx(move |tx| {
            for r in &rules {
                save(tx, r)?;
            }
            Ok(())
        })
        .await?;
    state.settings.set("schedule.rules_seeded", &true, None).await?;
    Ok(())
}

// ------------------------------------------------------------------------------------------------------------
// Routes

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/automations", get(list).post(create))
        .route("/automations/{id}", patch(update).delete(remove))
        .route("/automations/{id}/try", post(try_it))
        .route("/automations/{id}/runs", get(runs))
}

fn view(r: &Rule, names: &std::collections::HashMap<String, String>) -> Value {
    json!({
        "id": r.id, "name": r.name, "trigger_kind": r.trigger_kind, "trigger": r.trigger, "action_kind": r.action_kind,
        "action": r.action, "enabled": r.enabled, "daily_cap": r.daily_cap, "last_run_at": r.last_run_at,
        "last_result": r.last_result, "made_count": r.made_count, "sentence": describe(r, names), "template_key": r.template_key,
    })
}

async fn list(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    user.need(Perm::EditSchedule)?;
    let items = state
        .db
        .call(|c| {
            let names = crate::series::names(c)?;
            Ok(all(c)?.iter().map(|r| view(r, &names)).collect::<Vec<_>>())
        })
        .await?;
    let opts = |v: &[(&str, &str)]| v.iter().map(|(k, l)| json!({ "value": k, "label": l })).collect::<Vec<_>>();
    Ok(Json(json!({ "items": items, "triggers": opts(TRIGGERS), "actions": opts(ACTIONS), "days": opts(DAYS) })))
}

fn clean_time(v: &Value, what: &str) -> Result<()> {
    if let Some(t) = v.as_str() {
        NaiveTime::parse_from_str(t, "%H:%M").map_err(|_| invalid(format!("Please pick a time for {what}, like 10:00.")))?;
    }
    Ok(())
}

/// Checks a rule's parts and keeps only the known fields.
fn check(r: &mut Rule) -> Result<()> {
    let name = r.name.trim().to_string();
    if name.is_empty() || name.chars().count() > 120 {
        return Err(invalid("Please give the automation a short name."));
    }
    r.name = name;
    if !TRIGGERS.iter().any(|t| t.0 == r.trigger_kind) {
        return Err(invalid("Please pick what sets it off."));
    }
    if !ACTIONS.iter().any(|t| t.0 == r.action_kind) {
        return Err(invalid("Please pick what it does."));
    }
    let t = &r.trigger;
    r.trigger = match r.trigger_kind.as_str() {
        "donation_over" => {
            let c = t["amount_cents"].as_i64().unwrap_or(0);
            if !(100..=100_000_000).contains(&c) {
                return Err(invalid("Please set a gift amount of at least $1."));
            }
            json!({ "amount_cents": c })
        }
        "daily" => {
            clean_time(&t["at"], "when it runs")?;
            json!({ "at": t["at"].as_str().unwrap_or("08:00"), "weekdays": t["weekdays"].as_bool().unwrap_or(false) })
        }
        "conversation_followup" => {
            let tag = t["tag"].as_str().unwrap_or("Follow up").trim();
            json!({ "tag": if tag.is_empty() { "Follow up" } else { tag }.chars().take(60).collect::<String>() })
        }
        _ => json!({}),
    };
    let a = &r.action;
    let title = a["title"].as_str().unwrap_or("").trim().chars().take(200).collect::<String>();
    let text = a["text"].as_str().unwrap_or("").trim().chars().take(300).collect::<String>();
    let day = a["day"].as_str().filter(|d| DAYS.iter().any(|x| x.0 == *d)).unwrap_or("same_day");
    let who = a["for"].as_str().unwrap_or("candidate").chars().take(60).collect::<String>();
    r.action = match r.action_kind.as_str() {
        "event" => {
            if title.is_empty() {
                return Err(invalid("Please name the block it puts on the schedule."));
            }
            clean_time(&a["time"], "the block")?;
            let mins = a["minutes"].as_i64().unwrap_or(30);
            if !(5..=480).contains(&mins) {
                return Err(invalid("Please make the block 5 minutes to 8 hours long."));
            }
            let tone = crate::series::clean_tone(a["tone"].as_str())?;
            json!({ "title": title, "day": day, "time": a["time"].as_str().unwrap_or("10:00"), "minutes": mins, "for": who,
                    "type_key": a["type_key"].as_str().unwrap_or("other"), "tone": tone })
        }
        "todo" => {
            if title.is_empty() {
                return Err(invalid("Please write the to-do."));
            }
            json!({ "title": title, "day": day, "for": who })
        }
        _ => {
            if text.is_empty() {
                return Err(invalid("Please write what the bell says."));
            }
            json!({ "text": text, "for": if who == "candidate" && a["for"].is_null() { "everyone".to_string() } else { who } })
        }
    };
    r.daily_cap = r.daily_cap.clamp(1, 50);
    Ok(())
}

#[derive(Deserialize)]
struct RuleIn {
    name: Option<String>,
    trigger_kind: Option<String>,
    trigger: Option<Value>,
    action_kind: Option<String>,
    action: Option<Value>,
    enabled: Option<bool>,
    daily_cap: Option<i64>,
}

fn merge(r: &mut Rule, b: RuleIn) {
    if let Some(v) = b.name {
        r.name = v;
    }
    if let Some(v) = b.trigger_kind {
        r.trigger_kind = v;
    }
    if let Some(v) = b.trigger {
        r.trigger = v;
    }
    if let Some(v) = b.action_kind {
        r.action_kind = v;
    }
    if let Some(v) = b.action {
        r.action = v;
    }
    if let Some(v) = b.daily_cap {
        r.daily_cap = v;
    }
    if let Some(on) = b.enabled {
        if on && !r.enabled {
            // Switched on: only what happens from now on counts.
            r.since = Some(time::now());
        }
        r.enabled = on;
    }
}

async fn create(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<RuleIn>) -> Result<(StatusCode, Json<Value>)> {
    user.need(Perm::EditSchedule)?;
    let now = time::now();
    let mut r = Rule { id: ids::new_id("srl"), daily_cap: 10, created_by: Some(user.id.clone()), created_at: now.clone(), updated_at: now, ..Default::default() };
    merge(&mut r, b);
    check(&mut r)?;
    let r2 = r.clone();
    state.db.call(move |c| save(c, &r2)).await?;
    audit::log(&state, Some(&user), "schedule.automation.added", &format!("{} added the schedule automation \u{201c}{}\u{201d}", user.first_name(), r.name), Some(("automation", &r.id)), json!({})).await?;
    crate::routes::changed(&state, "");
    let v = state.db.call(move |c| Ok(view(&r, &crate::series::names(c)?))).await?;
    Ok((StatusCode::CREATED, Json(v)))
}

async fn load(state: &AppState, id: &str) -> Result<Rule> {
    let id = id.to_string();
    state.db.call(move |c| by_id(c, &id)).await?.ok_or_else(|| not_found("automation"))
}

async fn update(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>, Json(b): Json<RuleIn>) -> Result<Json<Value>> {
    user.need(Perm::EditSchedule)?;
    let mut r = load(&state, &id).await?;
    let was = r.enabled;
    merge(&mut r, b);
    check(&mut r)?;
    r.updated_at = time::now();
    let r2 = r.clone();
    state.db.call(move |c| save(c, &r2)).await?;
    let what = match (was, r.enabled) {
        (false, true) => "switched on",
        (true, false) => "switched off",
        _ => "changed",
    };
    audit::log(&state, Some(&user), "schedule.automation.changed", &format!("{} {what} the schedule automation \u{201c}{}\u{201d}", user.first_name(), r.name), Some(("automation", &r.id)), json!({})).await?;
    crate::routes::changed(&state, "");
    let v = state.db.call(move |c| Ok(view(&r, &crate::series::names(c)?))).await?;
    Ok(Json(v))
}

async fn remove(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    user.need(Perm::EditSchedule)?;
    let r = load(&state, &id).await?;
    let i = id.clone();
    state
        .db
        .tx(move |tx| {
            tx.execute("DELETE FROM sch_rules WHERE id = ?1", [&i])?;
            tx.execute("DELETE FROM sch_rule_runs WHERE rule_id = ?1", [&i])?;
            Ok(())
        })
        .await?;
    crate::routes::changed(&state, "");
    audit::log(&state, Some(&user), "schedule.automation.deleted", &format!("{} deleted the schedule automation \u{201c}{}\u{201d}", user.first_name(), r.name), Some(("automation", &r.id)), json!({})).await?;
    Ok(Json(json!({ "ok": true })))
}

/// Try it now: what it would make at this moment (nothing is made).
async fn try_it(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    user.need(Perm::EditSchedule)?;
    let r = load(&state, &id).await?;
    let o = run(&state, &r, true).await?;
    let message = if o.would.is_empty() {
        if o.already > 0 {
            format!("It already acted on everything it finds right now ({}).", o.already)
        } else {
            "Nothing sets it off right now, so it would not make anything.".to_string()
        }
    } else {
        format!("Right now it would make {}.", if o.would.len() == 1 { "1 thing".to_string() } else { format!("{} things", o.would.len()) })
    };
    Ok(Json(json!({ "message": message, "would": o.would, "found": o.found, "already": o.already, "capped": o.capped })))
}

async fn runs(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    user.need(Perm::EditSchedule)?;
    let items = state
        .db
        .call(move |c| db::rows(c, "SELECT summary, made_type, made_id, at FROM sch_rule_runs WHERE rule_id = ?1 ORDER BY at DESC LIMIT 20", [id]))
        .await?;
    Ok(Json(json!({ "items": items })))
}

pub fn register(r: &mut JobRegistry) {
    r.on("schedule.automations", |state: AppState, _job: Job| async move {
        tick(&state).await?;
        Ok(())
    });
    r.every("schedule.automations", Duration::from_secs(60));
}
