//! The schedule's HTTP routes, mounted at `/api/schedule` (signed-in people only), plus the public iCal feed.

use std::collections::HashMap;

use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};
use chrono::{DateTime, Datelike, Duration as CDuration, NaiveDate, NaiveTime, Utc};
use chrono_tz::Tz;
use hq_core::prelude::*;
use serde_json::Map;

use crate::model::{self, EventRow, SchedSettings};
use crate::{google, ical, push, quick, requests, routines, rules, series};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/events", get(list_events).post(create_event))
        .route("/events/{id}", get(get_event).patch(update_event).delete(delete_event))
        .route("/events/{id}/restore", post(restore_event))
        .route("/events/{id}/seen", post(seen_event))
        .route("/events/{id}/history", get(event_history))
        .route("/today", get(today))
        .route("/types", get(list_types).post(create_type))
        .route("/types/{key}", patch(update_type))
        .route("/quick", post(quick_add))
        .route("/requests", get(requests::list).post(requests::create))
        .route("/requests/{id}/decide", post(requests::decide))
        .route("/daysheet", get(daysheet))
        .route("/presets", get(presets))
        .route("/key-dates", get(key_dates).post(add_key_date))
        .route("/feed", get(feed_info).post(feed_change))
        .route("/refresh", post(crate::google::refresh_now))
        .route("/calendars", get(list_calendars))
        .route("/calendars/ical", post(add_ical))
        .route("/calendars/{id}", patch(update_calendar).delete(remove_calendar))
        .route("/settings", get(get_settings).patch(update_settings))
        .route("/people", get(people))
        .route("/call-sheets", get(call_sheets))
        .route("/push", post(push::push_route))
        .route("/todos", get(push::todos))
        .route("/series/{id}", get(get_series))
        .route("/series/{id}/restore", post(restore_series))
        .route("/series/{id}/skip", post(skip_day))
        .route("/series/{id}/unskip", post(unskip_day))
        .merge(routines::routes())
        .merge(rules::routes())
        .merge(crate::calls::routes())
        .merge(google::routes())
}

pub fn public_routes() -> Router<AppState> {
    Router::new()
        .route("/ical/{file}", get(ical_feed))
        .merge(google::public_routes())
}

// ------------------------------------------------------------------------------------------------------------
// Shared helpers

pub fn tz(state: &AppState) -> Tz {
    time::tz(state)
}

/// Views for a list of events, with the context loaded once.
pub async fn views(state: &AppState, user: &User, mut events: Vec<EventRow>) -> Result<Vec<Value>> {
    let s = model::settings(state).await?;
    let tz = tz(state);
    let u = user.clone();
    state
        .db
        .call(move |c| {
            let cx = model::ctx(c)?;
            mask_rows(c, &u, &mut events)?;
            let mut v: Vec<Value> = events.iter().map(|e| model::view(e, &u, &cx, &s, tz)).collect();
            series::decorate(c, &mut v, &events, tz)?;
            for x in v.iter_mut() {
                redact_pushed(x, &u);
            }
            Ok(v)
        })
        .await
}

/// The plain words shown instead of a pushed event's title to someone who may not see who it is about.
fn masked_title(kind: Option<&str>, user: &User) -> Option<&'static str> {
    match kind {
        Some("pledge") if !user.can(Perm::ViewDonors) => Some("Call a donor about a pledge"),
        Some("call_item") if !user.can(Perm::ViewDonors) => Some("Call back a donor"),
        Some("conversation") if !user.can(Perm::ViewInbox) => Some("Follow up with a supporter"),
        _ => None,
    }
}

/// Puts plain words in place of the title (and notes) of events pushed from a pledge, a call sheet or a conversation,
/// for someone who may not see donors (or the inbox), so warnings, searches and day sheets never name the person.
pub fn mask_rows(c: &Connection, user: &User, rows: &mut [EventRow]) -> Result<()> {
    if user.can(Perm::ViewDonors) && user.can(Perm::ViewInbox) {
        return Ok(());
    }
    let mut st = c.prepare_cached("SELECT ref_type FROM sch_events WHERE id = ?1")?;
    for e in rows.iter_mut() {
        let kind: Option<String> = st.query_row([&e.id], |r| r.get(0)).optional()?.flatten();
        if let Some(t) = masked_title(kind.as_deref(), user) {
            e.title = t.to_string();
            e.notes = None;
        }
    }
    Ok(())
}

/// Events put on the schedule from a pledge, a call sheet or a conversation carry that person's name (and a pledge's
/// amount) in their title. Someone who may not see donors (or the inbox) sees only what kind of event it is.
pub fn redact_pushed(v: &mut Value, user: &User) {
    let Some(generic) = masked_title(v["pushed"]["type"].as_str(), user) else { return };
    v["title"] = json!(generic);
    v["notes"] = Value::Null;
    v["briefing"] = json!({});
    v["pushed"]["route"] = Value::Null;
    v["pushed"]["id"] = Value::Null;
    v["pushed"]["label"] = Value::Null;
}

pub async fn view_one(state: &AppState, user: &User, e: EventRow) -> Result<Value> {
    Ok(views(state, user, vec![e]).await?.pop().unwrap_or(Value::Null))
}

pub async fn load(state: &AppState, id: &str) -> Result<EventRow> {
    let id = id.to_string();
    state
        .db
        .call(move |c| model::get(c, &id))
        .await?
        .ok_or_else(|| not_found("event"))
}

pub fn changed(state: &AppState, id: &str) {
    state.bus.publish("schedule.event.changed", json!({ "id": id }));
}

fn s_of<'a>(m: &'a Map<String, Value>, k: &str) -> Option<&'a str> {
    m.get(k).and_then(Value::as_str)
}

fn i_of(m: &Map<String, Value>, k: &str, what: &str, max: i64) -> Result<Option<i64>> {
    match m.get(k) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Number(n)) => {
            let v = n.as_f64().unwrap_or(-1.0);
            if !(0.0..=(max as f64)).contains(&v) {
                return Err(invalid(format!("Please enter a {what} from 0 to {max}.")));
            }
            Ok(Some(v.round() as i64))
        }
        Some(Value::String(s)) if s.trim().is_empty() => Ok(None),
        Some(Value::String(s)) => s
            .trim()
            .parse::<i64>()
            .ok()
            .filter(|v| (0..=max).contains(v))
            .map(Some)
            .ok_or_else(|| invalid(format!("Please enter a {what} from 0 to {max}."))),
        _ => Err(invalid(format!("Please enter a {what} as a number."))),
    }
}

fn b_of(m: &Map<String, Value>, k: &str) -> Option<bool> {
    m.get(k).and_then(Value::as_bool)
}

/// A blank new event row.
pub fn blank(user: Option<&User>) -> EventRow {
    let now = time::now();
    EventRow {
        id: ids::new_id("evt"),
        type_key: "other".into(),
        briefing: json!({}),
        status: "confirmed".into(),
        source: "hq".into(),
        sync_state: "local".into(),
        created_by: user.map(|u| u.id.clone()),
        updated_by: user.map(|u| u.id.clone()),
        created_at: now.clone(),
        updated_at: now,
        ..Default::default()
    }
}

/// Applies the fields present in `m` to the event. Returns short labels of what changed (for its history).
pub fn apply(e: &mut EventRow, m: &Map<String, Value>, tz: Tz, types: &HashMap<String, i64>, is_new: bool) -> Result<Vec<&'static str>> {
    let mut what = Vec::new();
    if let Some(t) = m.get("title") {
        let t = model::text(t.as_str(), 200, "title")?.ok_or_else(|| invalid("Please give the event a name."))?;
        if t != e.title {
            e.title = t;
            what.push("name");
        }
    } else if is_new {
        return Err(invalid("Please give the event a name."));
    }
    if let Some(k) = s_of(m, "type_key") {
        if !types.contains_key(k) {
            return Err(invalid("Please pick one of the event types."));
        }
        if k != e.type_key {
            e.type_key = k.to_string();
            what.push("type");
        }
    }
    // Times: either exact UTC moments (a drag on the calendar) or a local date and times (the form).
    let old = (e.start_at.clone(), e.end_at.clone(), e.all_day);
    if let (Some(sa), Some(ea)) = (s_of(m, "start_at"), s_of(m, "end_at")) {
        let s = time::parse(sa).ok_or_else(|| invalid("That start time could not be read."))?;
        let en = time::parse(ea).ok_or_else(|| invalid("That end time could not be read."))?;
        let all = b_of(m, "all_day").unwrap_or(e.all_day);
        if all {
            let sd = s.with_timezone(&tz).date_naive();
            let ed = (en - CDuration::seconds(1)).with_timezone(&tz).date_naive().max(sd);
            set_times(e, model::all_day(sd, ed, tz)?, true);
        } else {
            let (sl, el) = (s.with_timezone(&tz), en.with_timezone(&tz));
            set_times(e, model::timed(sl.date_naive(), sl.time(), el.date_naive(), el.time(), tz)?, false);
        }
    } else if m.contains_key("date") || m.contains_key("start_time") || m.contains_key("end_time") || m.contains_key("all_day") || m.contains_key("end_date") {
        let date = match s_of(m, "date") {
            Some(d) => time::parse_date(d)?,
            None if !e.start_date.is_empty() => time::parse_date(&e.start_date)?,
            None => return Err(invalid("Please pick a date.")),
        };
        let all = b_of(m, "all_day").unwrap_or(e.all_day && !m.contains_key("start_time"));
        if all {
            let end = match s_of(m, "end_date").filter(|s| !s.is_empty()) {
                Some(d) => time::parse_date(d)?,
                None => date,
            };
            set_times(e, model::all_day(date, end, tz)?, true);
        } else {
            let start = match s_of(m, "start_time") {
                Some(t) => model::parse_hm(t)?,
                None => time::parse(&e.start_at).filter(|_| !e.all_day).map(|d| d.with_timezone(&tz).time()).ok_or_else(|| invalid("Please pick a start time."))?,
            };
            let mins = types.get(&e.type_key).copied().filter(|m| *m > 0).unwrap_or(60);
            let given_end_date = match s_of(m, "end_date").filter(|s| !s.is_empty()) {
                Some(d) => Some(time::parse_date(d)?),
                None => None,
            };
            let end = match s_of(m, "end_time").filter(|s| !s.is_empty()) {
                Some(t) => model::parse_hm(t)?,
                None => {
                    let s = date.and_time(start) + CDuration::minutes(mins);
                    if s.date() != date {
                        set_times(e, model::timed(date, start, s.date(), s.time(), tz)?, false);
                        return finish(e, m, what, old);
                    }
                    s.time()
                }
            };
            let end_date = given_end_date.unwrap_or(if model::overnight(start, end) { date + CDuration::days(1) } else { date });
            set_times(e, model::timed(date, start, end_date, end, tz)?, false);
        }
    } else if is_new {
        return Err(invalid("Please pick a date."));
    }
    finish(e, m, what, old)
}

fn finish(
    e: &mut EventRow,
    m: &Map<String, Value>,
    mut what: Vec<&'static str>,
    old: (String, String, bool),
) -> Result<Vec<&'static str>> {
    if (e.start_at.clone(), e.end_at.clone(), e.all_day) != old {
        what.push("time");
    }
    macro_rules! txt {
        ($key:literal, $field:ident, $max:expr, $label:literal) => {
            if m.contains_key($key) {
                let v = model::text(s_of(m, $key), $max, $label)?;
                if v != e.$field {
                    e.$field = v;
                    what.push($label);
                }
            }
        };
    }
    txt!("location", location, 200, "place");
    txt!("address", address, 300, "address");
    txt!("notes", notes, 5000, "notes");
    txt!("refcode", refcode, 100, "ref code");
    txt!("form_name", form_name, 200, "form");
    txt!("staff_lead_id", staff_lead_id, 60, "staff lead");
    txt!("owner_id", owner_id, 60, "owner");
    txt!("call_sheet_id", call_sheet_id, 60, "call sheet");
    txt!("key_kind", key_kind, 40, "key date kind");
    if m.contains_key("link") {
        let v = model::clean_url(s_of(m, "link").unwrap_or(""), "meeting link")?;
        if v != e.link {
            e.link = v;
            what.push("link");
        }
    }
    if m.contains_key("source_url") {
        let v = model::clean_url(s_of(m, "source_url").unwrap_or(""), "official source")?;
        if v != e.source_url {
            e.source_url = v;
            what.push("source");
        }
    }
    if let Some(b) = m.get("briefing") {
        // Merge: fields sent replace, others stay (so viewers' hidden fields are never wiped by a partial form).
        let clean = model::clean_briefing(b)?;
        let mut merged = e.briefing.as_object().cloned().unwrap_or_default();
        if let Some(src) = b.as_object() {
            for k in src.keys() {
                merged.remove(k);
            }
        }
        for (k, v) in clean.as_object().cloned().unwrap_or_default() {
            merged.insert(k, v);
        }
        let merged = Value::Object(merged);
        if merged != e.briefing {
            e.briefing = merged;
            what.push("briefing");
        }
    }
    if let Some(s) = s_of(m, "status") {
        if !matches!(s, "confirmed" | "tentative" | "cancelled") {
            return Err(invalid("Please choose confirmed, hold or cancelled."));
        }
        if s != e.status {
            e.status = s.to_string();
            what.push("status");
        }
    }
    if let Some(v) = i_of(m, "travel_before_min", "drive time in minutes", 600)? {
        if v != e.travel_before_min {
            e.travel_before_min = v;
            what.push("drive time");
        }
    } else if m.get("travel_before_min").is_some_and(Value::is_null) {
        e.travel_before_min = 0;
    }
    if let Some(v) = i_of(m, "travel_after_min", "drive time in minutes", 600)? {
        e.travel_after_min = v;
    }
    if m.contains_key("goal_cents") {
        let v = i_of(m, "goal_cents", "goal", 10_000_000_000)?;
        if v != e.goal_cents {
            e.goal_cents = v;
            what.push("goal");
        }
    }
    if m.contains_key("reminder_minutes") {
        e.reminder_minutes = i_of(m, "reminder_minutes", "reminder in minutes", 10080)?;
    }
    if let Some(p) = b_of(m, "private") {
        if p != e.private {
            e.private = p;
            what.push("privacy");
        }
    }
    if let Some(p) = b_of(m, "briefing_ready") {
        e.briefing_ready = p;
    }
    Ok(what)
}

fn set_times(e: &mut EventRow, t: (String, String, String, String), all: bool) {
    e.start_at = t.0;
    e.end_at = t.1;
    e.start_date = t.2;
    e.end_date = t.3;
    e.all_day = all;
}

pub async fn type_minutes(state: &AppState) -> Result<HashMap<String, i64>> {
    state
        .db
        .call(|c| {
            let mut st = c.prepare("SELECT key, default_minutes FROM sch_event_types")?;
            let rows = st
                .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))?
                .collect::<rusqlite::Result<HashMap<_, _>>>()?;
            Ok(rows)
        })
        .await
}

/// Checks who may be named as staff lead / owner and which call sheet: they must exist.
async fn check_refs(state: &AppState, e: &EventRow) -> Result<()> {
    let (lead, owner, sheet) = (e.staff_lead_id.clone(), e.owner_id.clone(), e.call_sheet_id.clone());
    state
        .db
        .call(move |c| {
            for id in [lead, owner].into_iter().flatten() {
                let n: i64 = c.query_row("SELECT COUNT(*) FROM users WHERE id = ?1", [&id], |r| r.get(0))?;
                if n == 0 {
                    return Err(invalid("That person is not on the team."));
                }
            }
            if let Some(id) = sheet {
                let n: i64 = c.query_row("SELECT COUNT(*) FROM fr_call_sheets WHERE id = ?1", [&id], |r| r.get(0))?;
                if n == 0 {
                    return Err(invalid("That call sheet was not found."));
                }
            }
            Ok(())
        })
        .await
}

// ------------------------------------------------------------------------------------------------------------
// Events

#[derive(Deserialize, Default)]
pub struct RangeQ {
    pub from: Option<String>,
    pub to: Option<String>,
    #[serde(rename = "type")]
    pub type_key: Option<String>,
    pub q: Option<String>,
    pub calendar: Option<String>,
    pub include: Option<String>,
    pub status: Option<String>,
}

fn default_range(tz: Tz) -> (String, String) {
    let today = Utc::now().with_timezone(&tz).date_naive();
    let monday = today - CDuration::days(today.weekday().num_days_from_monday() as i64);
    (monday.to_string(), (monday + CDuration::days(6)).to_string())
}

async fn list_events(State(state): State<AppState>, AuthUser(user): AuthUser, Query(q): Query<RangeQ>) -> Result<Json<Value>> {
    series::ensure_filled(&state).await?;
    let tz = tz(&state);
    let (df, dt) = default_range(tz);
    let from = q.from.clone().filter(|s| !s.is_empty()).unwrap_or(df);
    let to = q.to.clone().filter(|s| !s.is_empty()).unwrap_or(dt);
    let (fd, td) = (time::parse_date(&from)?, time::parse_date(&to)?);
    if (td - fd).num_days() > 400 {
        return Err(invalid("Please pick a range of at most 400 days."));
    }
    let (f, t) = time::range_bounds_utc(&from, &to, tz)?;
    let broadcasts = push::broadcasts(&state, &user, &f, &t).await?;
    let include_req = q.include.as_deref() == Some("requests") && user.can(Perm::EditSchedule);
    let shown = shown_calendars(&state).await?;
    let u = user.clone();
    let all = state.db.call(move |c| model::in_range(c, &f, &t, include_req).and_then(|mut v| mask_rows(c, &u, &mut v).map(|_| v))).await?;
    let warnings = model::warnings(&all, &user);
    let day_warnings = model::day_warnings(&all);
    let needle = q.q.as_deref().map(|s| s.trim().to_lowercase()).filter(|s| !s.is_empty());
    let items: Vec<EventRow> = all
        .into_iter()
        .filter(|e| e.calendar_id.as_ref().is_none_or(|c| shown.contains(c) || e.source == "hq"))
        .filter(|e| q.type_key.as_deref().is_none_or(|k| k.is_empty() || e.type_key == k))
        .filter(|e| q.calendar.as_deref().is_none_or(|k| k.is_empty() || e.calendar_id.as_deref() == Some(k) || (k == "hq" && e.calendar_id.is_none())))
        .filter(|e| q.status.as_deref().is_none_or(|k| k.is_empty() || e.status == k))
        .filter(|e| {
            needle.as_ref().is_none_or(|n| {
                let hidden = e.private && !model::sees_private(&user);
                !hidden
                    && (e.title.to_lowercase().contains(n)
                        || e.location.as_deref().unwrap_or("").to_lowercase().contains(n))
            })
        })
        .collect();
    let ids: std::collections::HashSet<String> = items.iter().map(|e| e.id.clone()).collect();
    let items = views(&state, &user, items).await?;
    let warnings: Vec<_> = warnings.into_iter().filter(|w| ids.contains(&w.event_id)).collect();
    Ok(Json(json!({ "items": items, "warnings": warnings, "day_warnings": day_warnings, "from": from, "to": to, "broadcasts": broadcasts })))
}

async fn shown_calendars(state: &AppState) -> Result<std::collections::HashSet<String>> {
    state
        .db
        .call(|c| {
            let mut st = c.prepare("SELECT id FROM sch_calendars WHERE shown = 1")?;
            let rows = st.query_map([], |r| r.get::<_, String>(0))?.collect::<rusqlite::Result<_>>()?;
            Ok(rows)
        })
        .await
}

/// Money raised through the event's ref code or form, from its start to a day after it ends, and its call sheet.
pub async fn extras(state: &AppState, user: &User, e: &EventRow) -> Result<Value> {
    if e.private && !model::sees_private(user) {
        return Ok(json!({}));
    }
    let (refcode, form, sheet) = (e.refcode.clone(), e.form_name.clone(), e.call_sheet_id.clone());
    let from = e.start_at.clone();
    let to = time::parse(&e.end_at).map(|d| time::fmt(d + CDuration::hours(24))).unwrap_or_else(|| e.end_at.clone());
    state
        .db
        .call(move |c| {
            let mut out = Map::new();
            if refcode.is_some() || form.is_some() {
                let (cents, gifts): (i64, i64) = c.query_row(
                    "SELECT COALESCE(SUM(amount_cents - COALESCE(refund_cents, 0)), 0), COUNT(*) FROM ab_contributions
                     WHERE paid_at >= ?1 AND paid_at < ?2
                       AND ((?3 IS NOT NULL AND (refcode = ?3 OR refcode2 = ?3)) OR (?4 IS NOT NULL AND form_name = ?4))",
                    params![from, to, refcode, form],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )?;
                out.insert("raised".into(), json!({ "cents": cents, "gifts": gifts, "from": from, "to": to }));
            }
            if let Some(id) = sheet {
                let row: Option<(String, i64, i64, i64, i64)> = c
                    .query_row(
                        "SELECT s.name, COUNT(i.id),
                           COALESCE(SUM(CASE WHEN i.status <> 'todo' THEN 1 ELSE 0 END), 0),
                           COALESCE(SUM(CASE WHEN i.status IN ('pledged','gave') THEN 1 ELSE 0 END), 0),
                           COALESCE(SUM(COALESCE(i.pledged_cents, 0)), 0)
                         FROM fr_call_sheets s LEFT JOIN fr_call_items i ON i.sheet_id = s.id WHERE s.id = ?1 GROUP BY s.id",
                        [&id],
                        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
                    )
                    .optional()?;
                if let Some((name, total, done, yes, pledged)) = row {
                    out.insert(
                        "call_sheet".into(),
                        json!({ "id": id, "name": name, "people": total, "called": done, "said_yes": yes,
                                "pledged_cents": pledged, "route": format!("/fundraising/calltime/{id}") }),
                    );
                }
            }
            Ok(Value::Object(out))
        })
        .await
}

async fn get_event(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    let e = load(&state, &id).await?;
    if e.status == "requested" && !user.can(Perm::EditSchedule) && e.requested_by.as_deref() != Some(user.id.as_str()) {
        return Err(not_found("event"));
    }
    let extras = extras(&state, &user, &e).await?;
    let start = e.start_at.clone();
    let day_from = time::parse(&start).map(|d| time::fmt(d - CDuration::hours(14))).unwrap_or_default();
    let day_to = time::parse(&e.end_at).map(|d| time::fmt(d + CDuration::hours(14))).unwrap_or_default();
    let u = user.clone();
    let near = state.db.call(move |c| model::in_range(c, &day_from, &day_to, false).and_then(|mut v| mask_rows(c, &u, &mut v).map(|_| v))).await?;
    let warnings: Vec<_> = model::warnings(&near, &user).into_iter().filter(|w| w.event_id == id).collect();
    let mut v = view_one(&state, &user, e).await?;
    if let Some(o) = v.as_object_mut() {
        o.insert("extras".into(), extras);
        o.insert("warnings".into(), json!(warnings));
    }
    Ok(Json(v))
}

/// Puts a new or changed Campaign HQ event on its way to Google when it lives (or should live) there.
pub async fn after_save(state: &AppState, e: &EventRow) -> Result<()> {
    if e.calendar_id.is_some() && e.source != "ical" && e.sync_state == "dirty" {
        google::queue_push(state, &e.id).await?;
    }
    Ok(())
}

async fn create_event(State(state): State<AppState>, AuthUser(user): AuthUser, Json(body): Json<Value>) -> Result<(StatusCode, Json<Value>)> {
    user.need(Perm::EditSchedule)?;
    let m = body.as_object().cloned().ok_or_else(|| invalid("Please send the event's details."))?;
    if m.get("repeat").is_some_and(|r| !r.is_null() && r != "") {
        // A repeating event: the series makes its days; the first one comes back.
        let s = series::create(&state, &user, "event", &m).await?;
        let e = series::first_event(&state, &s.id).await?.ok_or_else(|| invalid("That repeat rule has no days coming up."))?;
        let v = view_one(&state, &user, e).await?;
        return Ok((StatusCode::CREATED, Json(v)));
    }
    let e = create_from(&state, &user, &m).await?;
    let v = view_one(&state, &user, e).await?;
    Ok((StatusCode::CREATED, Json(v)))
}

/// Creates an event from form fields (also used by quick add and key dates).
pub async fn create_from(state: &AppState, user: &User, m: &Map<String, Value>) -> Result<EventRow> {
    let tz = tz(state);
    let types = type_minutes(state).await?;
    let mut e = blank(Some(user));
    apply(&mut e, m, tz, &types, true)?;
    if e.private && !model::sees_private(user) {
        return Err(forbidden("Only the candidate and admins can make private events."));
    }
    check_refs(state, &e).await?;
    // Where it lives: the Google calendar new events go to, unless the person said "only in Campaign HQ".
    let only_here = s_of(m, "calendar_id") == Some("hq");
    if !only_here {
        if let Some(cal) = google::write_target(state, s_of(m, "calendar_id")).await? {
            e.calendar_id = Some(cal);
            e.sync_state = "dirty".into();
        }
    }
    let e2 = e.clone();
    let u = user.clone();
    state
        .db
        .tx(move |tx| {
            model::save(tx, &e2)?;
            if only_here {
                tx.execute("UPDATE sch_events SET only_here = 1 WHERE id = ?1", [&e2.id])?;
            }
            model::note_change(tx, &e2.id, Some(&u), "hq", "Added")?;
            Ok(())
        })
        .await?;
    set_extras(state, &e.id, m).await?;
    audit::log(
        state,
        Some(user),
        "schedule.event.added",
        &format!("{} added {} on {}", user.first_name(), if e.private { "a private event".to_string() } else { format!("\u{201c}{}\u{201d}", e.title) }, e.start_date),
        Some(("event", &e.id)),
        json!({}),
    )
    .await?;
    after_save(state, &e).await?;
    changed(state, &e.id);
    Ok(e)
}

async fn update_event(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
    Json(body): Json<Value>,
) -> Result<Json<Value>> {
    user.need(Perm::EditSchedule)?;
    let m = body.as_object().cloned().ok_or_else(|| invalid("Please send the changes."))?;
    let mut e = load(&state, &id).await?;
    if e.deleted_at.is_some() {
        return Err(conflict("This event was deleted. Restore it first."));
    }
    // A repeating event: "this and following" or "all" change the series; "this one" (the default) carries on below.
    let i2 = id.clone();
    let in_series = state.db.call(move |c| series::of_event(c, &i2)).await?;
    let scope = m.get("scope").and_then(Value::as_str).unwrap_or("one").to_string();
    if let Some((_, _, detached)) = &in_series {
        if matches!(scope.as_str(), "following" | "all") && !*detached {
            let e = series::change(&state, &user, &id, &scope, &m).await?;
            return Ok(Json(view_one(&state, &user, e).await?));
        }
    }
    if e.read_only || e.busy {
        return Err(conflict("This event lives in another calendar; change it there."));
    }
    if e.private && !model::sees_private(&user) {
        return Err(forbidden("Only the candidate and admins can change private events."));
    }
    if e.status == "requested" {
        return Err(conflict("This is still a request. Say yes or no to it on the Requests page first."));
    }
    let tz = tz(&state);
    let types = type_minutes(&state).await?;
    let what = apply(&mut e, &m, tz, &types, false)?;
    if e.private && !model::sees_private(&user) {
        return Err(forbidden("Only the candidate and admins can make private events."));
    }
    check_refs(&state, &e).await?;
    // Some things are saved beside the event (see `set_extras`), so a change to only one of them still counts.
    let beside = ["briefing_ready", "reminder_minutes", "travel_after_min", "tone", "for_user_id"];
    if what.is_empty() && !beside.iter().any(|k| m.contains_key(*k)) {
        return Ok(Json(view_one(&state, &user, e).await?));
    }
    e.updated_at = time::now();
    e.updated_by = Some(user.id.clone());
    if what.contains(&"time") {
        // A moved event gets its reminders again.
        let eid = e.id.clone();
        state.db.call(move |c| Ok(c.execute("DELETE FROM sch_reminders WHERE event_id = ?1", [eid])?)).await?;
    }
    // One that came from Google is changed there too (read-only ones were refused above).
    // Colour and "on whose schedule" are not sent to Google, so on their own they leave Google alone.
    let only_ours = what.is_empty() && !["briefing_ready", "reminder_minutes", "travel_after_min"].iter().any(|k| m.contains_key(*k));
    if e.calendar_id.is_some() && e.source != "ical" && !only_ours {
        e.sync_state = "dirty".into();
    }
    let summary = if what.is_empty() { "Changed".to_string() } else { format!("Changed the {}", what.join(", ")) };
    let (e2, u, s2) = (e.clone(), user.clone(), summary.clone());
    state
        .db
        .tx(move |tx| {
            model::save(tx, &e2)?;
            model::note_change(tx, &e2.id, Some(&u), "hq", &s2)?;
            Ok(())
        })
        .await?;
    audit::log(
        &state,
        Some(&user),
        "schedule.event.changed",
        &format!("{} changed {}", user.first_name(), if e.private { "a private event".to_string() } else { format!("\u{201c}{}\u{201d}", e.title) }),
        Some(("event", &e.id)),
        json!({ "what": what }),
    )
    .await?;
    after_save(&state, &e).await?;
    set_extras(&state, &e.id, &m).await?;
    if in_series.as_ref().is_some_and(|(_, _, d)| !*d) {
        // Changed on its own: it becomes its own event and the series skips that day.
        series::detach(&state, &e.id).await?;
    }
    changed(&state, &e.id);
    let e = load(&state, &e.id).await?;
    Ok(Json(view_one(&state, &user, e).await?))
}

#[derive(Deserialize, Default)]
struct ScopeQ {
    scope: Option<String>,
}

async fn delete_event(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>, Query(sq): Query<ScopeQ>) -> Result<Json<Value>> {
    user.need(Perm::EditSchedule)?;
    let i2 = id.clone();
    if let Some((_, _, detached)) = state.db.call(move |c| series::of_event(c, &i2)).await? {
        let scope = sq.scope.unwrap_or_else(|| "one".into());
        if !detached || matches!(scope.as_str(), "following" | "all") {
            return Ok(Json(series::delete(&state, &user, &id, &scope).await?));
        }
    }
    let mut e = load(&state, &id).await?;
    if e.read_only || e.busy {
        return Err(conflict("This event lives in another calendar; delete it there."));
    }
    if e.private && !model::sees_private(&user) {
        return Err(forbidden("Only the candidate and admins can delete private events."));
    }
    if e.deleted_at.is_some() {
        return Ok(Json(json!({ "ok": true })));
    }
    e.deleted_at = Some(time::now());
    e.updated_at = time::now();
    if e.calendar_id.is_some() {
        e.sync_state = "dirty".into();
    }
    let (e2, u) = (e.clone(), user.clone());
    state
        .db
        .tx(move |tx| {
            model::save(tx, &e2)?;
            model::note_change(tx, &e2.id, Some(&u), "hq", "Deleted")?;
            Ok(())
        })
        .await?;
    if let Some(a) = e.approval_id.clone().filter(|_| e.status == "requested") {
        approvals::cancel(&state, &a).await?;
    }
    audit::log(
        &state,
        Some(&user),
        "schedule.event.deleted",
        &format!("{} deleted {}", user.first_name(), if e.private { "a private event".to_string() } else { format!("\u{201c}{}\u{201d}", e.title) }),
        Some(("event", &e.id)),
        json!({}),
    )
    .await?;
    after_save(&state, &e).await?;
    changed(&state, &e.id);
    Ok(Json(json!({ "ok": true, "undo": format!("/api/schedule/events/{}/restore", e.id) })))
}

async fn restore_event(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    user.need(Perm::EditSchedule)?;
    let mut e = load(&state, &id).await?;
    if e.deleted_at.is_none() {
        return Ok(Json(view_one(&state, &user, e).await?));
    }
    if e.private && !model::sees_private(&user) {
        return Err(forbidden("Only the candidate and admins can restore private events."));
    }
    if e.source == "ical" || e.read_only {
        return Err(conflict("This event came from another calendar; add it there again."));
    }
    e.deleted_at = None;
    e.updated_at = time::now();
    if e.calendar_id.is_some() {
        // The same event in Google is brought back, never a second copy: its link, reminders and notes are still on it.
        // If the delete already got there, the version we hold is out of date, so it is not sent.
        if e.sync_state == "synced" {
            e.etag = None;
        }
        e.sync_state = "dirty".into();
    }
    let (e2, u) = (e.clone(), user.clone());
    state
        .db
        .tx(move |tx| {
            model::save(tx, &e2)?;
            model::note_change(tx, &e2.id, Some(&u), "hq", "Restored")?;
            Ok(())
        })
        .await?;
    audit::log(&state, Some(&user), "schedule.event.restored", &format!("{} restored an event", user.first_name()), Some(("event", &e.id)), json!({})).await?;
    after_save(&state, &e).await?;
    changed(&state, &e.id);
    Ok(Json(view_one(&state, &user, e).await?))
}

async fn seen_event(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    let e = load(&state, &id).await?;
    if user.role != Role::Candidate {
        return Ok(Json(json!({ "ok": true, "seen_at": e.seen_at })));
    }
    let now = time::now();
    let (eid, n2) = (e.id.clone(), now.clone());
    state.db.call(move |c| Ok(c.execute("UPDATE sch_events SET seen_at = ?2 WHERE id = ?1", params![eid, n2])?)).await?;
    changed(&state, &e.id);
    Ok(Json(json!({ "ok": true, "seen_at": now })))
}

async fn event_history(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    let e = load(&state, &id).await?;
    if e.private && !model::sees_private(&user) {
        return Ok(Json(json!({ "items": [] })));
    }
    let items = state
        .db
        .call(move |c| {
            db::rows(c, "SELECT at, by_name, source, summary FROM sch_changes WHERE event_id = ?1 ORDER BY at DESC LIMIT 50", [id])
        })
        .await?;
    Ok(Json(json!({ "items": items })))
}

async fn today(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    series::ensure_filled(&state).await?;
    let tz = tz(&state);
    let date = time::today(tz);
    let d = time::parse_date(&date)?;
    let (f, t) = time::day_bounds_utc(d, tz);
    let (f, t) = (time::fmt(f), time::fmt(t));
    let u = user.clone();
    let events = state.db.call(move |c| model::in_range(c, &f, &t, false).and_then(|mut v| mask_rows(c, &u, &mut v).map(|_| v))).await?;
    let events: Vec<EventRow> = events.into_iter().filter(|e| e.status != "cancelled").collect();
    let now = time::now();
    let next = events.iter().filter(|e| !e.all_day && e.end_at > now).min_by(|a, b| a.start_at.cmp(&b.start_at)).cloned();
    let items = views(&state, &user, events).await?;
    let next = match next {
        Some(e) => view_one(&state, &user, e).await?,
        None => Value::Null,
    };
    Ok(Json(json!({ "date": date, "items": items, "next": next })))
}

// ------------------------------------------------------------------------------------------------------------
// Types

async fn list_types(State(state): State<AppState>, AuthUser(_user): AuthUser) -> Result<Json<Value>> {
    let items = state
        .db
        .call(|c| db::rows(c, "SELECT key, label, tone, default_minutes, sort, archived FROM sch_event_types ORDER BY sort, label", []))
        .await?;
    Ok(Json(json!({ "items": items, "tones": model::TONES })))
}

#[derive(Deserialize)]
struct TypeIn {
    label: Option<String>,
    tone: Option<String>,
    default_minutes: Option<i64>,
    archived: Option<bool>,
}

fn check_type(t: &TypeIn) -> Result<()> {
    if let Some(l) = &t.label {
        if l.trim().is_empty() || l.chars().count() > 40 {
            return Err(invalid("Please give the type a name of up to 40 characters."));
        }
    }
    if let Some(tone) = &t.tone {
        if !model::TONES.contains(&tone.as_str()) {
            return Err(invalid("Please pick one of the colours."));
        }
    }
    if let Some(m) = t.default_minutes {
        if !(0..=1440).contains(&m) {
            return Err(invalid("The usual length is from 0 (all day) to 1,440 minutes."));
        }
    }
    Ok(())
}

async fn create_type(State(state): State<AppState>, AuthUser(user): AuthUser, Json(t): Json<TypeIn>) -> Result<(StatusCode, Json<Value>)> {
    user.need(Perm::ManageSettings)?;
    check_type(&t)?;
    let label = t.label.clone().map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).ok_or_else(|| invalid("Please give the type a name."))?;
    let mut key: String = label.to_lowercase().chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '_' }).collect();
    key = key.trim_matches('_').chars().take(30).collect();
    if key.is_empty() {
        key = "type".into();
    }
    let tone = t.tone.unwrap_or_else(|| "sage".into());
    let mins = t.default_minutes.unwrap_or(60);
    let k2 = key.clone();
    let key = state
        .db
        .call(move |c| {
            let mut k = k2.clone();
            let mut n = 2;
            while c.query_row("SELECT COUNT(*) FROM sch_event_types WHERE key = ?1", [&k], |r| r.get::<_, i64>(0))? > 0 {
                k = format!("{k2}_{n}");
                n += 1;
            }
            c.execute(
                "INSERT INTO sch_event_types (key, label, tone, default_minutes, sort) VALUES (?1, ?2, ?3, ?4, 500)",
                params![k, label, tone, mins],
            )?;
            Ok(k)
        })
        .await?;
    audit::log(&state, Some(&user), "schedule.type.added", &format!("{} added an event type", user.first_name()), None, json!({ "key": key })).await?;
    state.bus.publish("schedule.event.changed", json!({ "id": null }));
    Ok((StatusCode::CREATED, Json(json!({ "key": key }))))
}

async fn update_type(State(state): State<AppState>, AuthUser(user): AuthUser, Path(key): Path<String>, Json(t): Json<TypeIn>) -> Result<Json<Value>> {
    user.need(Perm::ManageSettings)?;
    check_type(&t)?;
    let k = key.clone();
    let n = state
        .db
        .call(move |c| {
            Ok(c.execute(
                "UPDATE sch_event_types SET label = COALESCE(?2, label), tone = COALESCE(?3, tone),
                   default_minutes = COALESCE(?4, default_minutes), archived = COALESCE(?5, archived) WHERE key = ?1",
                params![k, t.label.map(|s| s.trim().to_string()), t.tone, t.default_minutes, t.archived.map(|b| b as i64)],
            )?)
        })
        .await?;
    if n == 0 {
        return Err(not_found("event type"));
    }
    audit::log(&state, Some(&user), "schedule.type.changed", &format!("{} changed an event type", user.first_name()), None, json!({ "key": key })).await?;
    state.bus.publish("schedule.event.changed", json!({ "id": null }));
    Ok(Json(json!({ "ok": true })))
}

// ------------------------------------------------------------------------------------------------------------
// Quick add

#[derive(Deserialize)]
struct QuickIn {
    text: String,
    #[serde(default)]
    preview: bool,
}

async fn quick_add(State(state): State<AppState>, AuthUser(user): AuthUser, Json(q): Json<QuickIn>) -> Result<Json<Value>> {
    user.need(Perm::EditSchedule)?;
    if q.text.trim().is_empty() {
        return Err(invalid("Type what is happening and when, like \u{201c}Lunch with the teachers union Friday 1pm\u{201d}."));
    }
    if q.text.chars().count() > 300 {
        return Err(invalid("Please keep it under 300 characters; add the details after."));
    }
    let tz = tz(&state);
    let today = Utc::now().with_timezone(&tz).date_naive();
    if let Some((who, when, what)) = quick::split_remind(&q.text) {
        return quick_remind(&state, &user, &who, &when, &what, today, q.preview).await;
    }
    let (rest, rep) = quick::split_repeat(&q.text, today);
    let p = quick::parse(&rest, today);
    let types = type_minutes(&state).await?;
    let type_key = p.type_key.clone().filter(|k| types.contains_key(k)).unwrap_or_else(|| "other".into());
    let date = rep.as_ref().map(|r| r.first).or(p.date).unwrap_or(today);
    let mut m = Map::new();
    m.insert("title".into(), json!(if p.title.is_empty() { "New event".to_string() } else { p.title.clone() }));
    m.insert("type_key".into(), json!(type_key));
    m.insert("date".into(), json!(date.to_string()));
    let mut understood = vec![format!("on {}", date.format("%A, %B %-d"))];
    if p.all_day || p.start.is_none() {
        m.insert("all_day".into(), json!(true));
        understood.push("all day".into());
    } else if let Some(s) = p.start {
        m.insert("all_day".into(), json!(false));
        m.insert("start_time".into(), json!(s.format("%H:%M").to_string()));
        let end: Option<NaiveTime> = p.end.or_else(|| p.minutes.map(|mins| s + CDuration::minutes(mins)));
        if let Some(e) = end {
            if e > s || model::overnight(s, e) {
                m.insert("end_time".into(), json!(e.format("%H:%M").to_string()));
            }
        }
        understood.push(format!("at {}", s.format("%-I:%M %p")));
    }
    if let Some(l) = &p.location {
        m.insert("location".into(), json!(l));
        understood.push(format!("at {l}"));
    }
    if let Some(r) = &rep {
        let rr = crate::repeat::Repeat::parse(&r.rrule)?;
        understood.push(rr.describe(r.first).to_lowercase());
        m.insert("repeat".into(), json!(r.rrule));
        if q.preview {
            let mut e = blank(Some(&user));
            apply(&mut e, &m, tz, &types, true)?;
            let mut v = view_one(&state, &user, e).await?;
            v["recurring"] = json!(true);
            v["repeat_text"] = json!(rr.describe(r.first));
            return Ok(Json(json!({ "preview": v, "understood": understood })));
        }
        let s = series::create(&state, &user, "event", &m).await?;
        let e = series::first_event(&state, &s.id).await?.ok_or_else(|| invalid("That repeat rule has no days coming up."))?;
        return Ok(Json(json!({ "event": view_one(&state, &user, e).await?, "understood": understood })));
    }
    if q.preview {
        let mut e = blank(Some(&user));
        apply(&mut e, &m, tz, &types, true)?;
        let v = view_one(&state, &user, e).await?;
        return Ok(Json(json!({ "preview": v, "understood": understood })));
    }
    let e = create_from(&state, &user, &m).await?;
    Ok(Json(json!({ "event": view_one(&state, &user, e).await?, "understood": understood })))
}

// ------------------------------------------------------------------------------------------------------------
// Day sheet

#[derive(Deserialize)]
struct DateQ {
    date: Option<String>,
}

async fn daysheet(State(state): State<AppState>, AuthUser(user): AuthUser, Query(q): Query<DateQ>) -> Result<Json<Value>> {
    series::ensure_filled(&state).await?;
    let tz = tz(&state);
    let date = q.date.filter(|s| !s.is_empty()).unwrap_or_else(|| time::today(tz));
    let d = time::parse_date(&date)?;
    let (f, t) = time::day_bounds_utc(d, tz);
    let (f, t) = (time::fmt(f), time::fmt(t));
    let u = user.clone();
    let events = state.db.call(move |c| model::in_range(c, &f, &t, false).and_then(|mut v| mask_rows(c, &u, &mut v).map(|_| v))).await?;
    let events: Vec<EventRow> = events.into_iter().filter(|e| e.status != "cancelled").collect();
    let warnings = model::warnings(&events, &user);
    let day_warnings = model::day_warnings(&events);
    let s: SchedSettings = model::settings(&state).await?;
    // Something still going from the night before is listed, but the day's first stop and first leave time are today's.
    let todays = || events.iter().filter(|e| e.start_date >= date);
    let first_leave = todays().filter(|e| !e.busy).filter_map(|e| model::leave_by(e, &s)).min().map(time::fmt);
    let mut items = Vec::new();
    for e in &events {
        let x = extras(&state, &user, e).await?;
        let mut v = view_one(&state, &user, e.clone()).await?;
        if let Some(o) = v.as_object_mut() {
            o.insert("extras".into(), x);
            o.insert("warnings".into(), json!(warnings.iter().filter(|w| w.event_id == e.id).collect::<Vec<_>>()));
        }
        items.push(v);
    }
    let first = todays().filter(|e| !e.all_day).map(|e| e.start_at.clone()).min();
    let last = events.iter().filter(|e| !e.all_day).map(|e| e.end_at.clone()).max();
    let drive: i64 = events
        .iter()
        .filter(|e| !e.busy)
        .map(|e| if e.start_date < date { e.travel_after_min } else { e.travel_before_min + e.travel_after_min })
        .sum();
    Ok(Json(json!({
        "date": date,
        "weekday": d.format("%A").to_string(),
        "items": items,
        "warnings": warnings,
        "day_warnings": day_warnings,
        "first_leave_by": first_leave,
        "first_start": first,
        "last_end": last,
        "drive_minutes": drive,
        "time_zone": tz.name(),
    })))
}

// ------------------------------------------------------------------------------------------------------------
// Key dates: the team adds official dates, each with its source. Nothing is invented or shipped with dates.

const KEY_KINDS: &[(&str, &str, &str)] = &[
    ("filing", "Filing deadline", "The last day to file to run. Copy it from the election office's calendar."),
    ("report", "Finance report due", "A campaign finance report deadline from the ethics or election commission."),
    ("registration", "Voter registration deadline", "The last day voters can register for this election."),
    ("early_voting", "Early voting", "The days early voting is open. Add the first and last day."),
    ("mail_ballot", "Mail ballot request deadline", "The last day to ask for a mail ballot."),
    ("election", "Election day", "The day of the election."),
    ("books_close", "Books close", "The day the reporting period ends for the next finance report."),
    ("other", "Other key date", "Any other official date."),
];

async fn presets(AuthUser(_user): AuthUser) -> Json<Value> {
    let items: Vec<Value> = KEY_KINDS.iter().map(|(k, l, h)| json!({ "kind": k, "label": l, "hint": h })).collect();
    Json(json!({ "items": items }))
}

async fn key_dates(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    let today = time::today(tz(&state));
    let rows = state
        .db
        .call(move |c| model::list_where(c, "deleted_at IS NULL AND key_kind IS NOT NULL AND end_date >= ?1 ORDER BY start_date", [today]))
        .await?;
    Ok(Json(json!({ "items": views(&state, &user, rows).await? })))
}

#[derive(Deserialize)]
struct KeyIn {
    kind: String,
    date: String,
    end_date: Option<String>,
    title: Option<String>,
    source_url: Option<String>,
    notes: Option<String>,
}

async fn add_key_date(State(state): State<AppState>, AuthUser(user): AuthUser, Json(k): Json<KeyIn>) -> Result<(StatusCode, Json<Value>)> {
    user.need(Perm::EditSchedule)?;
    let (kind, label, _) = KEY_KINDS.iter().find(|(kk, _, _)| *kk == k.kind).ok_or_else(|| invalid("Please pick what kind of date this is."))?;
    let src = model::clean_url(k.source_url.as_deref().unwrap_or(""), "official source")?
        .ok_or_else(|| invalid("Please paste the link to the official page this date comes from."))?;
    let mut m = Map::new();
    m.insert("title".into(), json!(k.title.filter(|s| !s.trim().is_empty()).unwrap_or_else(|| label.to_string())));
    m.insert("type_key".into(), json!("deadline"));
    m.insert("date".into(), json!(k.date));
    m.insert("all_day".into(), json!(true));
    if let Some(e) = k.end_date.filter(|s| !s.is_empty()) {
        m.insert("end_date".into(), json!(e));
    }
    m.insert("source_url".into(), json!(src));
    m.insert("key_kind".into(), json!(kind));
    if let Some(n) = k.notes {
        m.insert("notes".into(), json!(n));
    }
    let e = create_from(&state, &user, &m).await?;
    Ok((StatusCode::CREATED, Json(view_one(&state, &user, e).await?)))
}

// ------------------------------------------------------------------------------------------------------------
// The iCal feed at a secret address

#[derive(Serialize, Deserialize, Default)]
struct FeedSetting {
    hash: String,
    created_at: String,
    created_by: Option<String>,
}

async fn feed_info(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    user.need(Perm::ManageSettings)?;
    let f: Option<FeedSetting> = state.settings.get("schedule.feed").await?;
    Ok(Json(json!({ "on": f.is_some(), "created_at": f.map(|f| f.created_at), "url": null })))
}

#[derive(Deserialize)]
struct FeedIn {
    action: String,
}

async fn feed_change(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<FeedIn>) -> Result<Json<Value>> {
    user.need(Perm::ManageSettings)?;
    match b.action.as_str() {
        "create" | "reset" => {
            let token = ids::token();
            let f = FeedSetting { hash: ids::sha256_hex(&token), created_at: time::now(), created_by: Some(user.id.clone()) };
            state.settings.set("schedule.feed", &f, Some(&user.id)).await?;
            audit::log(&state, Some(&user), "schedule.feed.reset", &format!("{} made a new calendar feed address", user.first_name()), None, json!({})).await?;
            Ok(Json(json!({ "on": true, "created_at": f.created_at, "url": state.cfg.url(&format!("/ical/{token}.ics")) })))
        }
        "off" => {
            state.settings.delete("schedule.feed").await?;
            audit::log(&state, Some(&user), "schedule.feed.off", &format!("{} turned the calendar feed off", user.first_name()), None, json!({})).await?;
            Ok(Json(json!({ "on": false, "url": null })))
        }
        _ => Err(invalid("Please choose create, reset or off.")),
    }
}

fn eq_ct(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

async fn ical_feed(State(state): State<AppState>, Path(file): Path<String>) -> Result<Response> {
    let token = file.strip_suffix(".ics").unwrap_or(&file).to_string();
    let f: Option<FeedSetting> = state.settings.get("schedule.feed").await?;
    let Some(f) = f else { return Err(not_found("calendar feed")) };
    if token.len() < 20 || !eq_ct(&ids::sha256_hex(&token), &f.hash) {
        return Err(not_found("calendar feed"));
    }
    let from = time::fmt(time::now_utc() - CDuration::days(30));
    let to = time::fmt(time::now_utc() + CDuration::days(365));
    let rows = state.db.call(move |c| model::in_range(c, &from, &to, false)).await?;
    let base = state.cfg.url("/schedule");
    let events: Vec<ical::FeedEvent> = rows
        .iter()
        .filter(|e| e.status != "cancelled")
        .map(|e| {
            let hide = e.private || e.busy;
            ical::FeedEvent {
                uid: format!("{}@campaign-hq", e.id),
                title: if hide { "Busy".into() } else { e.title.clone() },
                location: if hide { None } else { e.location.clone().or(e.address.clone()) },
                description: if hide { None } else { Some(format!("Open in Campaign HQ: {base}")) },
                all_day: e.all_day,
                start_at: time::parse(&e.start_at).unwrap_or_else(Utc::now),
                end_at: time::parse(&e.end_at).unwrap_or_else(Utc::now),
                start_date: NaiveDate::parse_from_str(&e.start_date, "%Y-%m-%d").unwrap_or_default(),
                end_date: NaiveDate::parse_from_str(&e.end_date, "%Y-%m-%d").unwrap_or_default(),
                tentative: e.status == "tentative",
                transparent: e.type_key == "deadline",
                updated: time::parse(&e.updated_at).unwrap_or_else(Utc::now),
                url: if hide { None } else { Some(base.clone()) },
            }
        })
        .collect();
    let name: String = state.settings.get_or("campaign.name", "Campaign schedule".to_string()).await.unwrap_or_else(|_| "Campaign schedule".into());
    let body = ical::write_feed(&name, &events, Utc::now());
    Ok((
        StatusCode::OK,
        [(header::CONTENT_TYPE, "text/calendar; charset=utf-8"), (header::CACHE_CONTROL, "private, max-age=300")],
        body,
    )
        .into_response())
}

// ------------------------------------------------------------------------------------------------------------
// Other calendars

pub fn mask_url(u: &str) -> String {
    match url_host(u) {
        Some(h) => format!("https://{h}/\u{2026}"),
        None => "a calendar address".into(),
    }
}

fn url_host(u: &str) -> Option<String> {
    let rest = u.split_once("://")?.1;
    let host = rest.split(['/', '?', '#']).next()?;
    let host = host.rsplit('@').next()?;
    Some(host.to_string())
}

async fn list_calendars(State(state): State<AppState>, AuthUser(_user): AuthUser) -> Result<Json<Value>> {
    let items = state
        .db
        .call(|c| {
            db::rows(
                c,
                "SELECT id, provider, account, name, tone, access, shown, write_target, mode, last_sync_at, error, event_count,
                   url AS address, is_primary, created_at FROM sch_calendars ORDER BY provider, is_primary DESC, name",
                [],
            )
        })
        .await?;
    Ok(Json(json!({ "items": items })))
}

#[derive(Deserialize)]
struct IcalIn {
    name: Option<String>,
    url: String,
    tone: Option<String>,
}

async fn add_ical(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<IcalIn>) -> Result<(StatusCode, Json<Value>)> {
    crate::google::need_connect(&user)?;
    let raw = b.url.trim().replacen("webcal://", "https://", 1);
    if raw.is_empty() {
        return Err(invalid("Please paste the calendar's secret address (it usually ends in .ics)."));
    }
    if !raw.to_ascii_lowercase().starts_with("https://") {
        return Err(invalid("That is not a calendar address. It starts with https:// and ends in .ics."));
    }
    let host = url_host(&raw).unwrap_or_default().to_ascii_lowercase();
    if host.ends_with("google.com") && !raw.split('?').next().unwrap_or("").ends_with(".ics") {
        return Err(invalid("That is a Google page, not the secret address. Copy the one called Secret address in iCal format. It ends in .ics."));
    }
    let checked = http::check_public_url(&raw).await?;
    // Read it before keeping it, so a wrong address is said now and not found out later.
    crate::jobs::try_ical(checked.as_str()).await?;
    let name = model::text(b.name.as_deref(), 80, "calendar name")?.unwrap_or_else(|| "Other calendar".into());
    let tone = b.tone.filter(|t| model::TONES.contains(&t.as_str())).unwrap_or_else(|| "slate".into());
    let id = ids::new_id("cal");
    state.secrets.set(&format!("schedule.ical.{id}"), checked.as_str()).await?;
    let (id2, masked) = (id.clone(), mask_url(checked.as_str()));
    state
        .db
        .call(move |c| {
            c.execute(
                "INSERT INTO sch_calendars (id, provider, url, name, tone, access, shown, mode, created_at)
                 VALUES (?1, 'ical', ?2, ?3, ?4, 'reader', 1, 'read_only', ?5)",
                params![id2, masked, name, tone, time::now()],
            )?;
            Ok(())
        })
        .await?;
    state.jobs.enqueue_unique("schedule.ical.sync", &format!("schedule.ical.{id}"), json!({ "calendar_id": id }), time::now_utc()).await?;
    audit::log(&state, Some(&user), "schedule.calendar.added", &format!("{} added a calendar link", user.first_name()), None, json!({ "calendar": id })).await?;
    changed(&state, "");
    Ok((StatusCode::CREATED, Json(json!({ "id": id }))))
}

#[derive(Deserialize)]
struct CalIn {
    name: Option<String>,
    tone: Option<String>,
    shown: Option<bool>,
    write_target: Option<bool>,
}

async fn update_calendar(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>, Json(b): Json<CalIn>) -> Result<Json<Value>> {
    crate::google::need_connect(&user)?;
    if let Some(t) = &b.tone {
        if !model::TONES.contains(&t.as_str()) {
            return Err(invalid("Please pick one of the colours."));
        }
    }
    let name = model::text(b.name.as_deref(), 80, "calendar name")?;
    let id2 = id.clone();
    let (n, provider) = state
        .db
        .tx(move |tx| {
            let row: Option<(String, String)> = tx
                .query_row("SELECT provider, access FROM sch_calendars WHERE id = ?1", [&id2], |r| Ok((r.get(0)?, r.get(1)?)))
                .optional()?;
            let Some((provider, access)) = row else { return Ok((0, String::new())) };
            if b.write_target == Some(true) {
                if provider != "google" || !matches!(access.as_str(), "owner" | "writer") {
                    return Err(invalid("New events can only go to a Google calendar you can write to."));
                }
                tx.execute("UPDATE sch_calendars SET write_target = 0", [])?;
            }
            let n = tx.execute(
                "UPDATE sch_calendars SET name = COALESCE(?2, name), tone = COALESCE(?3, tone), shown = COALESCE(?4, shown),
                   write_target = COALESCE(?5, write_target) WHERE id = ?1",
                params![id2, name, b.tone, b.shown.map(|x| x as i64), b.write_target.map(|x| x as i64)],
            )?;
            Ok((n, provider))
        })
        .await?;
    if n == 0 {
        return Err(not_found("calendar"));
    }
    if provider == "google" && b.shown == Some(true) {
        state.jobs.enqueue_unique("schedule.google.sync", &format!("schedule.google.sync.{id}"), json!({ "calendar_id": id }), time::now_utc()).await?;
    }
    audit::log(&state, Some(&user), "schedule.calendar.changed", &format!("{} changed a calendar's settings", user.first_name()), None, json!({ "calendar": id })).await?;
    changed(&state, "");
    Ok(Json(json!({ "ok": true })))
}

async fn remove_calendar(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    crate::google::need_connect(&user)?;
    let id2 = id.clone();
    let provider: Option<String> = state
        .db
        .call(move |c| Ok(c.query_row("SELECT provider FROM sch_calendars WHERE id = ?1", [&id2], |r| r.get(0)).optional()?))
        .await?;
    let Some(provider) = provider else { return Err(not_found("calendar")) };
    if provider == "google" {
        return Err(conflict("To stop using a Google calendar, hide it, or disconnect Google Calendar."));
    }
    state.secrets.delete(&format!("schedule.ical.{id}")).await?;
    let id2 = id.clone();
    state
        .db
        .tx(move |tx| {
            tx.execute("DELETE FROM sch_events WHERE calendar_id = ?1 AND source = 'ical'", [&id2])?;
            tx.execute("DELETE FROM sch_calendars WHERE id = ?1", [&id2])?;
            Ok(())
        })
        .await?;
    audit::log(&state, Some(&user), "schedule.calendar.removed", &format!("{} removed a calendar link", user.first_name()), None, json!({ "calendar": id })).await?;
    changed(&state, "");
    Ok(Json(json!({ "ok": true })))
}

// ------------------------------------------------------------------------------------------------------------
// Settings

async fn get_settings(State(state): State<AppState>, AuthUser(_user): AuthUser) -> Result<Json<Value>> {
    let s = model::settings(&state).await?;
    Ok(Json(json!({ "settings": s, "time_zone": tz(&state).name() })))
}

async fn update_settings(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<Value>) -> Result<Json<Value>> {
    user.need(Perm::ManageSettings)?;
    let mut s = model::settings(&state).await?;
    let m = b.as_object().cloned().unwrap_or_default();
    if let Some(v) = i_of(&m, "arrive_early_min", "number of minutes", 240)? {
        s.arrive_early_min = v;
    }
    if let Some(v) = i_of(&m, "default_drive_min", "number of minutes", 600)? {
        s.default_drive_min = v;
    }
    if let Some(v) = i_of(&m, "reminder_minutes", "number of minutes", 1440)? {
        s.reminder_minutes = v;
    }
    if let Some(v) = i_of(&m, "call_time_weekly_hours", "number of hours", 80)? {
        s.call_time_weekly_hours = v;
    }
    state.settings.set("schedule.settings", &s, Some(&user.id)).await?;
    audit::log(&state, Some(&user), "schedule.settings.changed", &format!("{} changed the schedule settings", user.first_name()), None, json!({})).await?;
    Ok(Json(json!({ "settings": s })))
}

#[allow(dead_code)]
fn _unused(_: DateTime<Utc>) {}

// ------------------------------------------------------------------------------------------------------------
// Pickers: who can lead an event, which call sheet a call-time block uses

async fn people(State(state): State<AppState>, AuthUser(_user): AuthUser) -> Result<Json<Value>> {
    let items = state
        .db
        .call(|c| db::rows(c, "SELECT id, name, role, tone FROM users WHERE disabled_at IS NULL ORDER BY name", []))
        .await?;
    Ok(Json(json!({ "items": items })))
}

async fn call_sheets(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    user.need(Perm::EditSchedule)?;
    let items = state
        .db
        .call(|c| db::rows(c, "SELECT id, name, event_id, created_at FROM fr_call_sheets WHERE archived = 0 ORDER BY created_at DESC LIMIT 200", []))
        .await?;
    Ok(Json(json!({ "items": items })))
}

// ------------------------------------------------------------------------------------------------------------
// Repeating events: the series behind a day, skip and bring back a day, undo a delete

async fn get_series(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    let s = series::load(&state, &id).await?;
    let today = time::parse_date(&time::today(tz(&state)))?;
    let u = user.clone();
    Ok(Json(state.db.call(move |c| Ok(series::view(&s, &u, today, &series::names(c)?))).await?))
}

#[derive(Deserialize)]
struct DayIn {
    date: Option<String>,
}

async fn skip_day(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>, Json(b): Json<DayIn>) -> Result<Json<Value>> {
    let d = b.date.ok_or_else(|| invalid("Please pick the day to skip."))?;
    let s = series::skip(&state, &user, &id, &d, true).await?;
    audit::log(&state, Some(&user), "schedule.series.skipped", &format!("{} skipped {} of \u{201c}{}\u{201d}", user.first_name(), d, if s.private { "a private event" } else { &s.title }), Some(("series", &s.id)), json!({})).await?;
    Ok(Json(json!({ "ok": true, "undo": format!("/api/schedule/series/{}/unskip?date={d}", s.id) })))
}

async fn unskip_day(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>, Query(q): Query<DayIn>, body: Option<Json<DayIn>>) -> Result<Json<Value>> {
    let d = q.date.or(body.and_then(|b| b.0.date)).ok_or_else(|| invalid("Please pick the day to bring back."))?;
    series::skip(&state, &user, &id, &d, false).await?;
    Ok(Json(json!({ "ok": true })))
}

async fn restore_series(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    user.need(Perm::EditSchedule)?;
    let mut s = series::load(&state, &id).await?;
    s.deleted_at = None;
    s.updated_at = time::now();
    if s.calendar_id.is_some() {
        s.sync_state = "dirty".into();
    }
    let s = series::store(&state, s).await?;
    audit::log(&state, Some(&user), "schedule.series.restored", &format!("{} brought back \u{201c}{}\u{201d}", user.first_name(), if s.private { "a private event" } else { &s.title }), Some(("series", &s.id)), json!({})).await?;
    Ok(Json(json!({ "ok": true })))
}

/// "remind Jackie Thursday 9am to call the union": a short block on that person's schedule (with its bell reminder).
async fn quick_remind(state: &AppState, user: &User, who: &str, when: &str, what: &str, today: NaiveDate, preview: bool) -> Result<Json<Value>> {
    let w = who.to_lowercase();
    let me = user.id.clone();
    let person: Option<(String, String)> = state
        .db
        .call(move |c| {
            if w == "me" || w == "myself" {
                return Ok(c.query_row("SELECT id, name FROM users WHERE id = ?1", [me], |r| Ok((r.get(0)?, r.get(1)?))).optional()?);
            }
            let mut st = c.prepare("SELECT id, name FROM users WHERE disabled_at IS NULL ORDER BY role = 'candidate' DESC, created_at")?;
            let all = st.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
            // A first name, a full name, or a short form ("Jackie" for "Jacque"/"Jacqueline").
            let first = |n: &str| n.split_whitespace().next().unwrap_or("").to_lowercase();
            Ok(all
                .iter()
                .find(|(_, n)| first(n) == w || n.to_lowercase() == w)
                .or_else(|| all.iter().find(|(_, n)| { let f = first(n); f.len() >= 4 && w.len() >= 4 && f[..4] == w[..4] }))
                .cloned())
        })
        .await?;
    let (pid, pname) = person.ok_or_else(|| invalid(format!("There is nobody called {who} on the team. Use their first name, like \u{201c}remind Sam Friday 9am to call the union\u{201d}.")))?;
    let p = quick::parse(when, today);
    let date = p.date.unwrap_or(today);
    let start = p.start.map(|t| t.format("%H:%M").to_string()).unwrap_or_else(|| "09:00".into());
    let first = pname.split_whitespace().next().unwrap_or(&pname).to_string();
    let understood = vec![
        format!("a reminder for {first}"),
        format!("on {}", date.format("%A, %B %-d")),
        format!("at {}", model::parse_hm(&start)?.format("%-I:%M %p")),
    ];
    if preview {
        let mut e = blank(Some(user));
        let mut m = Map::new();
        m.insert("title".into(), json!(what));
        m.insert("date".into(), json!(date.to_string()));
        m.insert("start_time".into(), json!(start));
        m.insert("end_time".into(), json!((model::parse_hm(&start)? + CDuration::minutes(15)).format("%H:%M").to_string()));
        apply(&mut e, &m, tz(state), &type_minutes(state).await?, true)?;
        let mut v = view_one(state, user, e).await?;
        v["for_name"] = json!(first);
        return Ok(Json(json!({ "preview": v, "understood": understood })));
    }
    let (e, _) = push::push(
        state,
        Some(user),
        push::Push {
            key: format!("remind:{}", ids::new_id("rmd")),
            title: what.to_string(),
            date: date.to_string(),
            start_time: Some(start),
            minutes: 15,
            type_key: None,
            tone: Some("butter".into()),
            for_user_id: Some(pid),
            notes: Some(format!("A reminder for {first} from {}.", user.first_name())),
            ref_type: "reminder".into(),
            ref_id: None,
            ref_route: None,
            ref_label: None,
        },
    )
    .await?;
    audit::log(state, Some(user), "schedule.reminder.added", &format!("{} added a reminder for {first}: \u{201c}{what}\u{201d}", user.first_name()), Some(("event", &e.id)), json!({})).await?;
    Ok(Json(json!({ "event": view_one(state, user, e).await?, "understood": understood })))
}

/// An event's own colour and whose schedule it is on (kept beside the event's row).
pub async fn set_extras(state: &AppState, id: &str, m: &Map<String, Value>) -> Result<()> {
    let tone = match m.get("tone") {
        Some(Value::Null) => Some(None),
        Some(v) => Some(series::clean_tone(v.as_str().filter(|t| !t.is_empty()))?),
        None => None,
    };
    let who = match m.get("for_user_id") {
        Some(v) => Some(v.as_str().filter(|t| !t.is_empty()).map(str::to_string)),
        None => None,
    };
    if tone.is_none() && who.is_none() {
        return Ok(());
    }
    if let Some(Some(u)) = &who {
        let u2 = u.clone();
        let ok = state.db.call(move |c| Ok(c.query_row("SELECT 1 FROM users WHERE id = ?1 AND disabled_at IS NULL", [u2], |_| Ok(())).optional()?.is_some())).await?;
        if !ok {
            return Err(invalid("That person is not on the team."));
        }
    }
    let id = id.to_string();
    state
        .db
        .call(move |c| {
            if let Some(t) = tone {
                c.execute("UPDATE sch_events SET tone = ?2 WHERE id = ?1", params![id, t])?;
            }
            if let Some(w) = who {
                c.execute("UPDATE sch_events SET for_user_id = ?2 WHERE id = ?1", params![id, w])?;
            }
            Ok(())
        })
        .await
}
