//! Scheduling requests: anyone on the team asks, the candidate or an admin says yes, hold or no.
//!
//! A request is a `sch_events` row with status `requested`, its details in `request_json`, and an approval in the
//! shared approvals list. Deciding here, or on the Team module's approvals page (which queues
//! `schedule.request.approve` / `schedule.request.decline`), lands in [`apply_decision`], which is idempotent.

use axum::http::StatusCode;
use hq_core::prelude::*;
use serde_json::Map;

use crate::model::{self, EventRow};
use crate::routes::{self, apply, blank, changed, load, type_minutes, view_one, views};

const REQUEST_KEYS: &[(&str, usize)] = &[
    ("organization", 200),
    ("contact_name", 120),
    ("contact_email", 200),
    ("contact_phone", 40),
    ("what", 2000),
    ("flexible", 300),
    ("crowd", 200),
    ("her_role", 500),
    ("others", 500),
    ("press", 300),
    ("answer_by", 10),
    ("notes", 2000),
];

fn clean_request(m: &Map<String, Value>) -> Result<Value> {
    let mut out = Map::new();
    for (k, max) in REQUEST_KEYS {
        if let Some(v) = model::text(m.get(*k).and_then(Value::as_str), *max, &k.replace('_', " "))? {
            if *k == "answer_by" {
                time::parse_date(&v)?;
            }
            if *k == "contact_email" && !(v.contains('@') && v.contains('.')) {
                return Err(invalid("Please check the contact's email address."));
            }
            out.insert((*k).to_string(), Value::String(v));
        }
    }
    Ok(Value::Object(out))
}

#[derive(Deserialize)]
pub struct ListQ {
    status: Option<String>,
}

pub async fn list(State(state): State<AppState>, AuthUser(user): AuthUser, Query(q): Query<ListQ>) -> Result<Json<Value>> {
    let staff = user.can(Perm::EditSchedule);
    let uid = user.id.clone();
    let which = q.status.unwrap_or_else(|| "waiting".into());
    let rows = state
        .db
        .call(move |c| {
            let base = match which.as_str() {
                "decided" => "source = 'hq' AND request_json IS NOT NULL AND status <> 'requested' AND deleted_at IS NULL ORDER BY decided_at DESC LIMIT 100",
                "mine" => "request_json IS NOT NULL AND requested_by = ?1 AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 100",
                _ => "status = 'requested' AND deleted_at IS NULL ORDER BY start_at",
            };
            let mut rows = if base.contains("?1") {
                model::list_where(c, base, [uid.clone()])?
            } else {
                model::list_where(c, base, [])?
            };
            if !staff {
                rows.retain(|e| e.requested_by.as_deref() == Some(uid.as_str()));
            }
            Ok(rows)
        })
        .await?;
    let warnings = {
        // Conflicts with what is already on the schedule, for each waiting request.
        let mut out = Vec::new();
        for e in rows.iter().filter(|e| e.status == "requested") {
            let (f, t) = (e.start_at.clone(), e.end_at.clone());
            let u = user.clone();
            let mut near = state.db.call(move |c| model::in_range(c, &f, &t, false).and_then(|mut v| crate::routes::mask_rows(c, &u, &mut v).map(|_| v))).await?;
            let mut me = e.clone();
            me.status = "tentative".into();
            near.push(me);
            out.extend(model::warnings(&near, &user).into_iter().filter(|w| w.event_id == e.id));
        }
        out
    };
    let may_decide = user.can(Perm::Approve);
    Ok(Json(json!({ "items": views(&state, &user, rows).await?, "warnings": warnings, "may_decide": may_decide })))
}

pub async fn create(State(state): State<AppState>, AuthUser(user): AuthUser, Json(body): Json<Value>) -> Result<(StatusCode, Json<Value>)> {
    let m = body.as_object().cloned().ok_or_else(|| invalid("Please send the request's details."))?;
    let tz = routes::tz(&state);
    let types = type_minutes(&state).await?;
    let mut e = blank(Some(&user));
    let mut fields = m.clone();
    // People asking can't make private events or set money and briefing fields; staff fill those in later.
    for k in ["private", "status", "goal_cents", "refcode", "form_name", "call_sheet_id", "briefing", "calendar_id", "source_url", "key_kind"] {
        fields.remove(k);
    }
    apply(&mut e, &fields, tz, &types, true)?;
    e.status = "requested".into();
    e.requested_by = Some(user.id.clone());
    e.request = Some(clean_request(&m)?);
    let id = e.id.clone();
    let title = e.title.clone();
    let when = when_words(&e.start_date, if e.all_day { None } else { time::parse(&e.start_at).map(|d| d.with_timezone(&tz).format("%-I:%M %p").to_string()) });
    let e2 = e.clone();
    let u = user.clone();
    state
        .db
        .tx(move |tx| {
            model::save(tx, &e2)?;
            model::note_change(tx, &e2.id, Some(&u), "hq", "Asked for")?;
            Ok(())
        })
        .await?;
    let org = e.request.as_ref().and_then(|r| r.get("organization")).and_then(Value::as_str).unwrap_or("").to_string();
    let apr = approvals::request(
        &state,
        approvals::NewApproval {
            kind: "schedule_request".into(),
            title: format!("Add to the schedule: {title}"),
            summary: Some(format!("{} asked for {} on {when}{}", user.first_name(), title, if org.is_empty() { String::new() } else { format!(" ({org})") })),
            preview: json!({ "event_id": id, "title": title, "when": when, "location": e.location, "route": "/schedule/requests" }),
            ref_type: Some("event".into()),
            ref_id: Some(id.clone()),
            requested_by: Some(user.id.clone()),
            for_role: None,
            on_approve_job: Some("schedule.request.approve".into()),
            on_decline_job: Some("schedule.request.decline".into()),
            job_payload: json!({ "event_id": id }),
        },
    )
    .await?;
    let (id2, apr2) = (id.clone(), apr.clone());
    state.db.call(move |c| Ok(c.execute("UPDATE sch_events SET approval_id = ?2 WHERE id = ?1", params![id2, apr2])?)).await?;
    audit::log(&state, Some(&user), "schedule.request.added", &format!("{} asked to add \u{201c}{}\u{201d} to the schedule", user.first_name(), title), Some(("event", &id)), json!({})).await?;
    changed(&state, &id);
    let e = load(&state, &id).await?;
    Ok((StatusCode::CREATED, Json(view_one(&state, &user, e).await?)))
}

#[derive(Deserialize)]
pub struct DecideIn {
    decision: String,
    note: Option<String>,
}

pub async fn decide(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>, Json(b): Json<DecideIn>) -> Result<Json<Value>> {
    user.need(Perm::Approve)?;
    let e = load(&state, &id).await?;
    if e.status != "requested" || e.deleted_at.is_some() {
        return Err(conflict("Someone already answered this request."));
    }
    let decision = match b.decision.as_str() {
        "confirm" | "approve" | "yes" => "confirmed",
        "hold" => "tentative",
        "decline" | "no" => "declined",
        _ => return Err(invalid("Please choose yes, hold or no.")),
    };
    let note = model::text(b.note.as_deref(), 1000, "note")?;
    if let Some(a) = &e.approval_id {
        let still = state.db.call({
            let a = a.clone();
            move |c| Ok(approvals::get(c, &a)?.map(|v| v["status"] == "pending").unwrap_or(false))
        }).await?;
        if still {
            approvals::decide(&state, a, &user, if decision == "declined" { "decline" } else { "approve" }, note.clone()).await?;
        }
    }
    apply_decision(&state, &id, decision, Some(&user), note).await?;
    let e = load(&state, &id).await?;
    Ok(Json(view_one(&state, &user, e).await?))
}

/// Applies a decision once. `decision` is the new status: confirmed | tentative | declined.
pub async fn apply_decision(state: &AppState, id: &str, decision: &str, by: Option<&User>, note: Option<String>) -> Result<()> {
    let mut e: EventRow = match load(state, id).await {
        Ok(e) => e,
        Err(_) => return Ok(()),
    };
    if e.status != "requested" || e.deleted_at.is_some() {
        return Ok(());
    }
    e.status = decision.to_string();
    e.decided_by = by.map(|u| u.id.clone());
    e.decided_at = Some(time::now());
    e.decision_note = note;
    e.updated_at = time::now();
    if decision != "declined" {
        if let Some(cal) = crate::google::write_target(state, None).await? {
            e.calendar_id = Some(cal);
            e.sync_state = "dirty".into();
        }
    }
    let summary = match decision {
        "confirmed" => "Said yes",
        "tentative" => "Put on hold",
        _ => "Said no",
    };
    let (e2, u) = (e.clone(), by.cloned());
    state
        .db
        .tx(move |tx| {
            model::save(tx, &e2)?;
            model::note_change(tx, &e2.id, u.as_ref(), "hq", summary)?;
            Ok(())
        })
        .await?;
    let who = by.map(|u| u.first_name().to_string()).unwrap_or_else(|| "The team".into());
    audit::log(state, by, "schedule.request.decided", &format!("{who}: {} for \u{201c}{}\u{201d}", summary.to_lowercase(), e.title), Some(("event", &e.id)), json!({ "decision": decision })).await?;
    if let Some(req) = e.requested_by.clone() {
        if by.map(|u| u.id.as_str()) != Some(req.as_str()) {
            let title = match decision {
                "confirmed" => format!("\u{201c}{}\u{201d} is on the schedule", e.title),
                "tentative" => format!("\u{201c}{}\u{201d} is on hold", e.title),
                _ => format!("\u{201c}{}\u{201d} was declined", e.title),
            };
            let mut n = notify::Notice::new(notify::To::User(req), "schedule", &title);
            n.body = e.decision_note.clone();
            n.route = Some("/schedule/requests".into());
            n.tone = Some(if decision == "declined" { "slate".into() } else { "rose".into() });
            notify::send(state, n).await?;
        }
    }
    routes::after_save(state, &e).await?;
    changed(state, &e.id);
    Ok(())
}

/// The jobs the approvals list queues when someone decides on the Team page.
pub fn register(r: &mut JobRegistry) {
    r.on("schedule.request.approve", |state: AppState, job: Job| async move {
        let id = job.payload["event_id"].as_str().unwrap_or("").to_string();
        let by = decided_by(&state, &job.payload).await?;
        apply_decision(&state, &id, "confirmed", by.as_ref(), approval_note(&state, &job.payload).await?).await
    });
    r.on("schedule.request.decline", |state: AppState, job: Job| async move {
        let id = job.payload["event_id"].as_str().unwrap_or("").to_string();
        let by = decided_by(&state, &job.payload).await?;
        apply_decision(&state, &id, "declined", by.as_ref(), approval_note(&state, &job.payload).await?).await
    });
}

async fn decided_by(state: &AppState, p: &Value) -> Result<Option<User>> {
    let Some(uid) = p["decided_by"].as_str().map(str::to_string) else { return Ok(None) };
    state.db.call(move |c| hq_core::auth::get_user(c, &uid)).await
}

async fn approval_note(state: &AppState, p: &Value) -> Result<Option<String>> {
    let Some(aid) = p["approval_id"].as_str().map(str::to_string) else { return Ok(None) };
    state
        .db
        .call(move |c| Ok(approvals::get(c, &aid)?.and_then(|v| v["note"].as_str().map(str::to_string))))
        .await
}

/// "Wednesday, December 30 at 2:00 PM" (or "..., all day") for the approval card, from a `YYYY-MM-DD` day and a clock time.
fn when_words(day: &str, clock: Option<String>) -> String {
    let d = chrono::NaiveDate::parse_from_str(day, "%Y-%m-%d").map(|d| d.format("%A, %B %-d").to_string()).unwrap_or_else(|_| day.to_string());
    match clock {
        Some(c) if !c.is_empty() => format!("{d} at {c}"),
        _ => format!("{d}, all day"),
    }
}

#[cfg(test)]
mod when_words_tests {
    use super::when_words;

    #[test]
    fn plain_words_for_the_approval_card() {
        assert_eq!(when_words("2026-12-30", Some("2:00 PM".into())), "Wednesday, December 30 at 2:00 PM");
        assert_eq!(when_words("2026-12-30", None), "Wednesday, December 30, all day");
        assert_eq!(when_words("soon", None), "soon, all day");
    }
}
