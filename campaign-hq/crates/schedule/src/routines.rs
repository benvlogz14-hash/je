//! Routines: named blocks that repeat ("Call time, weekdays 10 to 12", "Morning brief at 7:00"), for the candidate,
//! one person or everyone, with a colour, an optional checklist that becomes that day's to-dos (Team tasks) and an
//! optional page to open. Stored as a series of kind `routine`; pause, skip the next one, change one day.

use chrono::Duration as CDuration;
use axum::http::StatusCode;
use hq_core::prelude::*;

use crate::repeat::Repeat;
use crate::routes;
use crate::series::{self, Series};

/// Ready-made routines: `(key, name, rrule, start, minutes, type, tone, for, checklist, page, page words)`.
pub const TEMPLATES: &[(&str, &str, &str, &str, i64, &str, &str, &str, &[&str], &str, &str)] = &[
    ("call_time", "Call time", "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR", "10:00", 120, "call_time", "mint", "candidate",
        &["Open today's call sheet", "Write down every pledge before lunch"], "/fundraising/calltime", "Start calls"),
    ("morning_brief", "Morning brief", "FREQ=DAILY", "07:00", 15, "prep", "sky", "candidate",
        &["Read today's day sheet", "Look at anything new under the bell"], "/schedule/day", "Open the day sheet"),
    ("social_review", "Social posts review", "FREQ=WEEKLY;BYDAY=MO,WE,FR", "16:00", 30, "press", "peach", "everyone",
        &["Check the posts waiting for a yes", "Answer comments from today"], "/team/approvals", "Open approvals"),
    ("finance_check", "Weekly finance check", "FREQ=WEEKLY;BYDAY=FR", "15:00", 45, "staff", "sage", "everyone",
        &["Compare money in and out with the budget", "Look at pledges due next week"], "/finance", "Open finance"),
    ("staff_meeting", "Staff meeting", "FREQ=WEEKLY;BYDAY=MO", "09:00", 45, "staff", "butter", "everyone",
        &["Go over this week's schedule", "Agree who does what"], "/schedule", "Open the week"),
    ("door_knocking", "Door knocking", "FREQ=WEEKLY;BYDAY=SA", "10:00", 180, "canvass", "lavender", "everyone",
        &[], "", ""),
    ("planning", "Plan next week", "FREQ=WEEKLY;BYDAY=SU", "18:00", 60, "prep", "rose", "candidate",
        &["Look at next week's schedule", "Pick the top three things"], "/schedule", "Open the week"),
];

pub fn templates_json() -> Value {
    let today = chrono::Utc::now().date_naive();
    json!(TEMPLATES
        .iter()
        .map(|(key, name, rrule, start, mins, type_key, tone, for_kind, checklist, route, label)| {
            let r = Repeat::parse(rrule).expect("template rule");
            let st = chrono::NaiveTime::parse_from_str(start, "%H:%M").unwrap_or_default();
            let end = st + CDuration::minutes(*mins);
            json!({
                "key": key, "title": name, "rrule": rrule, "start_time": start, "minutes": mins, "type_key": type_key,
                "tone": tone, "for_kind": for_kind, "checklist": checklist,
                "link_route": if route.is_empty() { None } else { Some(route) }, "link_label": if label.is_empty() { None } else { Some(label) },
                "repeat_text": format!("{}, {} to {}", r.describe(today), st.format("%-I:%M %p"), end.format("%-I:%M %p")),
            })
        })
        .collect::<Vec<_>>())
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/routines", get(list).post(create))
        .route("/routines/{id}", patch(update).delete(remove))
        .route("/routines/{id}/skip-next", post(skip_next))
}

async fn list(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    series::ensure_filled(&state).await?;
    let tz = routes::tz(&state);
    let today = time::parse_date(&time::today(tz))?;
    let u = user.clone();
    let items = state
        .db
        .call(move |c| {
            let names = series::names(c)?;
            let v: Vec<Value> = series::list(c, "kind = 'routine' AND deleted_at IS NULL ORDER BY paused, COALESCE(start_time, ''), title", [])?
                .iter()
                .map(|s| series::view(s, &u, today, &names))
                .collect();
            Ok(v)
        })
        .await?;
    Ok(Json(json!({ "items": items, "templates": templates_json() })))
}

/// `{ template_key }` for a ready-made one (with any field to change), or the fields of your own.
async fn create(State(state): State<AppState>, AuthUser(user): AuthUser, Json(body): Json<Value>) -> Result<(StatusCode, Json<Value>)> {
    user.need(Perm::EditSchedule)?;
    let mut m = body.as_object().cloned().ok_or_else(|| invalid("Please send the routine's details."))?;
    if let Some(key) = m.get("template_key").and_then(Value::as_str).map(str::to_string) {
        let t = TEMPLATES.iter().find(|t| t.0 == key).ok_or_else(|| invalid("That ready-made routine is not in the list."))?;
        let defaults = json!({
            "title": t.1, "repeat": t.2, "start_time": t.3, "minutes": t.4, "type_key": t.5, "tone": t.6, "for_kind": t.7,
            "checklist": t.8, "link_route": t.9, "link_label": t.10,
        });
        for (k, v) in defaults.as_object().cloned().unwrap_or_default() {
            m.entry(k).or_insert(v);
        }
    }
    if m.get("repeat").is_none_or(Value::is_null) {
        m.insert("repeat".into(), json!({ "every": "weekday" }));
    }
    if !m.contains_key("calendar_id") {
        m.insert("calendar_id".into(), json!("hq"));
    }
    let s = series::create(&state, &user, "routine", &m).await?;
    Ok((StatusCode::CREATED, Json(one(&state, &user, &s).await?)))
}

async fn one(state: &AppState, user: &User, s: &Series) -> Result<Value> {
    let tz = routes::tz(state);
    let today = time::parse_date(&time::today(tz))?;
    let (s2, u) = (s.clone(), user.clone());
    state.db.call(move |c| Ok(series::view(&s2, &u, today, &series::names(c)?))).await
}

/// Changes the routine (every day of it), pauses or resumes it.
async fn update(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>, Json(body): Json<Value>) -> Result<Json<Value>> {
    user.need(Perm::EditSchedule)?;
    let m = body.as_object().cloned().ok_or_else(|| invalid("Please send the changes."))?;
    let mut s = series::load(&state, &id).await?;
    if s.deleted_at.is_some() {
        return Err(conflict("This routine was deleted."));
    }
    if s.private && !crate::model::sees_private(&user) {
        return Err(forbidden("Only the candidate and admins can change private routines."));
    }
    let types = routes::type_minutes(&state).await?;
    series::apply(&mut s, &m, &types, None)?;
    let was_paused = s.paused;
    if let Some(p) = m.get("paused").and_then(Value::as_bool) {
        s.paused = p;
    }
    s.updated_at = time::now();
    if s.calendar_id.is_some() {
        s.sync_state = "dirty".into();
    }
    let s = series::store(&state, s).await?;
    let what = match (was_paused, s.paused) {
        (false, true) => "paused",
        (true, false) => "resumed",
        _ => "changed",
    };
    audit::log(&state, Some(&user), "schedule.routine.changed", &format!("{} {what} the routine \u{201c}{}\u{201d}", user.first_name(), s.title), Some(("series", &s.id)), json!({})).await?;
    Ok(Json(one(&state, &user, &s).await?))
}

async fn skip_next(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    let s = series::load(&state, &id).await?;
    let tz = routes::tz(&state);
    let today = time::parse_date(&time::today(tz))?;
    let next = s.next(today).ok_or_else(|| conflict("This routine has no more days coming up."))?;
    let s = series::skip(&state, &user, &id, &next.to_string(), true).await?;
    let mut v = one(&state, &user, &s).await?;
    v["skipped_date"] = json!(next.to_string());
    Ok(Json(v))
}

async fn remove(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    user.need(Perm::EditSchedule)?;
    let mut s = series::load(&state, &id).await?;
    s.deleted_at = Some(time::now());
    s.updated_at = time::now();
    if s.calendar_id.is_some() {
        s.sync_state = "dirty".into();
    }
    let s = series::store(&state, s).await?;
    audit::log(&state, Some(&user), "schedule.routine.deleted", &format!("{} deleted the routine \u{201c}{}\u{201d}", user.first_name(), s.title), Some(("series", &s.id)), json!({})).await?;
    Ok(Json(json!({ "ok": true, "undo": format!("/api/schedule/series/{}/restore", s.id) })))
}

/// Today's routine checklists become to-dos (once per routine, day and line).
pub async fn todos_for_today(state: &AppState) -> Result<usize> {
    let tz = routes::tz(state);
    let today = time::today(tz);
    let t2 = today.clone();
    type Job = (String, String, Option<String>, Vec<String>, Option<String>, Option<String>);
    let jobs: Vec<Job> = state
        .db
        .call(move |c| {
            let candidate: Option<String> = c
                .query_row("SELECT id FROM users WHERE role = 'candidate' AND disabled_at IS NULL ORDER BY created_at LIMIT 1", [], |r| r.get(0))
                .optional()?;
            let mut out = Vec::new();
            for s in series::list(c, "kind = 'routine' AND deleted_at IS NULL AND paused = 0 AND checklist_json != '[]'", [])? {
                let on_today: bool = c
                    .query_row(
                        "SELECT 1 FROM sch_events WHERE series_id = ?1 AND occurrence_date = ?2 AND deleted_at IS NULL",
                        params![s.id, t2],
                        |_| Ok(()),
                    )
                    .optional()?
                    .is_some();
                if !on_today {
                    continue;
                }
                let who = match s.for_kind.as_str() {
                    "person" => s.for_user_id.clone(),
                    "candidate" => candidate.clone(),
                    _ => None,
                };
                out.push((s.id.clone(), s.title.clone(), who, s.checklist.clone(), s.start_time.clone(), s.created_by.clone()));
            }
            Ok(out)
        })
        .await?;
    let mut made = 0;
    for (sid, title, who, lines, start, by) in jobs {
        for (i, line) in lines.iter().enumerate() {
            let rid = format!("{sid}:{today}:{i}");
            let r2 = rid.clone();
            let exists: bool = state
                .db
                .call(move |c| Ok(c.query_row("SELECT 1 FROM tasks WHERE ref_type = 'schedule_routine' AND ref_id = ?1", [r2], |_| Ok(())).optional()?.is_some()))
                .await?;
            if exists {
                continue;
            }
            let when = start
                .as_deref()
                .and_then(|t| chrono::NaiveTime::parse_from_str(t, "%H:%M").ok())
                .map(|t| format!(" at {}", t.format("%-I:%M %p")))
                .unwrap_or_default();
            tasks::create(
                state,
                tasks::NewTask {
                    title: line.clone(),
                    notes: Some(format!("From the routine \u{201c}{title}\u{201d}{when}.")),
                    assignee_id: who.clone(),
                    due_date: Some(today.clone()),
                    ref_type: Some("schedule_routine".into()),
                    ref_id: Some(rid),
                    created_by: by.clone(),
                },
            )
            .await?;
            made += 1;
        }
    }
    Ok(made)
}

pub fn register(r: &mut JobRegistry) {
    r.on("schedule.routines.todos", |state: AppState, _job: Job| async move {
        todos_for_today(&state).await?;
        Ok(())
    });
    r.every("schedule.routines.todos", Duration::from_secs(10 * 60));
}
