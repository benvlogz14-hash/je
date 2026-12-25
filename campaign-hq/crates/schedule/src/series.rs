//! Repeating events and routines. A series keeps the rule and the template; its days are made as ordinary event
//! rows a few months ahead (`fill`), so every page that reads events sees them. Changing a day asks "this one, this
//! and following, or all": this one detaches that day (it becomes its own event and the series skips it), this and
//! following ends the series the day before and starts a new one, all changes the series and its days.
//!
//! Google Calendar gets the series as one real repeating event (RRULE + EXDATE, never attendees, sendUpdates=none);
//! a day changed on its own goes up as its own event. Repeating events made in Google are read back as read-only
//! series so the page can say "Every Tuesday".

use chrono::{Datelike, Duration as CDuration, NaiveDate, NaiveTime, Weekday};
use chrono_tz::Tz;
use axum::http::StatusCode;
use serde_json::Map;
use hq_core::prelude::*;
use std::collections::{HashMap, HashSet};

use crate::model::{self, EventRow};
use crate::repeat::{Freq, Repeat};
use crate::{google, routes};

/// How far ahead a series' days are made.
pub const HORIZON_DAYS: i64 = 120;
/// How far back an existing series keeps its made days up to date.
const BACK_DAYS: i64 = 7;

#[derive(Clone, Debug, Default, Serialize)]
pub struct Series {
    pub id: String,
    pub kind: String,
    pub title: String,
    pub rrule: String,
    pub start_date: String,
    pub start_time: Option<String>,
    pub minutes: i64,
    pub exdates: Vec<String>,
    pub type_key: String,
    pub tone: Option<String>,
    pub location: Option<String>,
    pub notes: Option<String>,
    pub private: bool,
    pub status: String,
    pub for_kind: String,
    pub for_user_id: Option<String>,
    pub checklist: Vec<String>,
    pub link_route: Option<String>,
    pub link_label: Option<String>,
    pub template_key: Option<String>,
    pub paused: bool,
    pub calendar_id: Option<String>,
    pub external_id: Option<String>,
    pub etag: Option<String>,
    pub sync_state: String,
    pub sync_error: Option<String>,
    pub source: String,
    pub read_only: bool,
    pub created_by: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    pub deleted_at: Option<String>,
}

const SCOLS: &str = "id, kind, title, rrule, start_date, start_time, minutes, exdates_json, type_key, tone, location, notes,
  private, status, for_kind, for_user_id, checklist_json, link_route, link_label, template_key, paused, calendar_id,
  external_id, etag, sync_state, sync_error, source, read_only, created_by, created_at, updated_at, deleted_at";

fn from_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<Series> {
    let ex: String = r.get("exdates_json")?;
    let cl: String = r.get("checklist_json")?;
    Ok(Series {
        id: r.get("id")?,
        kind: r.get("kind")?,
        title: r.get("title")?,
        rrule: r.get("rrule")?,
        start_date: r.get("start_date")?,
        start_time: r.get("start_time")?,
        minutes: r.get("minutes")?,
        exdates: serde_json::from_str(&ex).unwrap_or_default(),
        type_key: r.get("type_key")?,
        tone: r.get("tone")?,
        location: r.get("location")?,
        notes: r.get("notes")?,
        private: r.get::<_, i64>("private")? != 0,
        status: r.get("status")?,
        for_kind: r.get("for_kind")?,
        for_user_id: r.get("for_user_id")?,
        checklist: serde_json::from_str(&cl).unwrap_or_default(),
        link_route: r.get("link_route")?,
        link_label: r.get("link_label")?,
        template_key: r.get("template_key")?,
        paused: r.get::<_, i64>("paused")? != 0,
        calendar_id: r.get("calendar_id")?,
        external_id: r.get("external_id")?,
        etag: r.get("etag")?,
        sync_state: r.get("sync_state")?,
        sync_error: r.get("sync_error")?,
        source: r.get("source")?,
        read_only: r.get::<_, i64>("read_only")? != 0,
        created_by: r.get("created_by")?,
        created_at: r.get("created_at")?,
        updated_at: r.get("updated_at")?,
        deleted_at: r.get("deleted_at")?,
    })
}

pub fn get(c: &Connection, id: &str) -> Result<Option<Series>> {
    Ok(c.query_row(&format!("SELECT {SCOLS} FROM sch_series WHERE id = ?1"), [id], from_row).optional()?)
}

pub fn list(c: &Connection, where_sql: &str, p: impl rusqlite::Params) -> Result<Vec<Series>> {
    let mut st = c.prepare(&format!("SELECT {SCOLS} FROM sch_series WHERE {where_sql}"))?;
    let v = st.query_map(p, from_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(v)
}

pub fn save(c: &Connection, s: &Series) -> Result<()> {
    c.execute(
        &format!(
            "INSERT OR REPLACE INTO sch_series ({SCOLS}) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14,
              ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25, ?26, ?27, ?28, ?29, ?30, ?31, ?32)"
        ),
        params![
            s.id, s.kind, s.title, s.rrule, s.start_date, s.start_time, s.minutes, serde_json::to_string(&s.exdates)?,
            s.type_key, s.tone, s.location, s.notes, s.private as i64, s.status, s.for_kind, s.for_user_id,
            serde_json::to_string(&s.checklist)?, s.link_route, s.link_label, s.template_key, s.paused as i64,
            s.calendar_id, s.external_id, s.etag, s.sync_state, s.sync_error, s.source, s.read_only as i64,
            s.created_by, s.created_at, s.updated_at, s.deleted_at
        ],
    )?;
    Ok(())
}

impl Series {
    pub fn repeat(&self) -> Result<Repeat> {
        Repeat::parse(&self.rrule)
    }
    pub fn start(&self) -> NaiveDate {
        NaiveDate::parse_from_str(&self.start_date, "%Y-%m-%d").unwrap_or_default()
    }
    fn except(&self) -> Vec<NaiveDate> {
        self.exdates.iter().filter_map(|d| NaiveDate::parse_from_str(d, "%Y-%m-%d").ok()).collect()
    }
    /// The days it happens between `from` and `to`, skipped days left out.
    pub fn dates(&self, from: NaiveDate, to: NaiveDate) -> Vec<NaiveDate> {
        match self.repeat() {
            Ok(r) => r.dates(self.start(), from, to, &self.except()),
            Err(_) => Vec::new(),
        }
    }
    pub fn describe(&self) -> String {
        let r = self.repeat().map(|r| r.describe(self.start())).unwrap_or_else(|_| "Repeats".into());
        match &self.start_time {
            Some(t) => {
                let s = model::parse_hm(t).unwrap_or_default();
                let e = s + CDuration::minutes(self.minutes);
                format!("{r}, {} to {}", s.format("%-I:%M %p"), e.format("%-I:%M %p"))
            }
            None => format!("{r}, all day"),
        }
    }
    /// The next day it happens on or after `today`.
    pub fn next(&self, today: NaiveDate) -> Option<NaiveDate> {
        self.dates(today, today + CDuration::days(800)).into_iter().next()
    }
}

/// One made day: the event row the series wants for `date`.
fn event_for(s: &Series, date: NaiveDate, tz: Tz, base: Option<EventRow>) -> Result<EventRow> {
    let mut e = base.unwrap_or_else(|| {
        let mut e = routes::blank(None);
        // The same day of the same series always has the same id, so a skipped day brought back is the same event.
        // (The series' own id comes last, so sample-data markers at the end of ids still match.)
        e.id = format!("sev_{}_{}", date.format("%Y%m%d"), s.id.split_once('_').map(|(_, r)| r).unwrap_or(&s.id));
        e.created_by = s.created_by.clone();
        e.updated_by = s.created_by.clone();
        e
    });
    e.title = s.title.clone();
    e.type_key = s.type_key.clone();
    e.location = s.location.clone();
    e.notes = s.notes.clone();
    e.private = s.private;
    e.status = s.status.clone();
    e.source = "hq".into();
    e.calendar_id = None;
    e.sync_state = "local".into();
    e.owner_id = s.for_user_id.clone();
    let t = match &s.start_time {
        Some(t) => {
            let st = model::parse_hm(t)?;
            let end = date.and_time(st) + CDuration::minutes(s.minutes.max(5));
            model::timed(date, st, end.date(), end.time(), tz)?
        }
        None => {
            let days = (s.minutes / (24 * 60)).max(1) - 1;
            model::all_day(date, date + CDuration::days(days), tz)?
        }
    };
    e.all_day = s.start_time.is_none();
    (e.start_at, e.end_at, e.start_date, e.end_date) = t;
    Ok(e)
}

fn same(a: &EventRow, b: &EventRow) -> bool {
    a.title == b.title && a.type_key == b.type_key && a.start_at == b.start_at && a.end_at == b.end_at && a.location == b.location
        && a.notes == b.notes && a.private == b.private && a.status == b.status && a.owner_id == b.owner_id && a.all_day == b.all_day
}

/// Makes (and tidies) the series' days from a week ago to `HORIZON_DAYS` ahead. Days changed on their own are left
/// alone. Returns the ids that changed.
pub fn fill(c: &Connection, s: &Series, tz: Tz, today: NaiveDate) -> Result<Vec<String>> {
    if s.source != "hq" {
        return Ok(Vec::new());
    }
    let from = today - CDuration::days(BACK_DAYS);
    let to = today + CDuration::days(HORIZON_DAYS);
    let active = !s.paused && s.deleted_at.is_none();
    let want: Vec<NaiveDate> = if active { s.dates(from, to) } else { Vec::new() };
    let want_set: HashSet<String> = want.iter().map(|d| d.to_string()).collect();
    let mut st = c.prepare("SELECT id, occurrence_date, detached FROM sch_events WHERE series_id = ?1 AND deleted_at IS NULL")?;
    let have: Vec<(String, String, bool)> = st
        .query_map([&s.id], |r| Ok((r.get(0)?, r.get::<_, Option<String>>(1)?.unwrap_or_default(), r.get::<_, i64>(2)? != 0)))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let by_date: HashMap<String, (String, bool)> = have.iter().map(|(id, d, det)| (d.clone(), (id.clone(), *det))).collect();
    let mut changed = Vec::new();
    // Remove made days the rule no longer has (paused: from today on; deleted: all of them).
    let keep_from = if s.deleted_at.is_some() { String::new() } else if !active { today.to_string() } else { from.to_string() };
    for (id, d, det) in &have {
        if *det || d.as_str() < keep_from.as_str() || want_set.contains(d) {
            continue;
        }
        c.execute("DELETE FROM sch_reminders WHERE event_id = ?1", [id])?;
        c.execute("DELETE FROM sch_changes WHERE event_id = ?1", [id])?;
        c.execute("DELETE FROM sch_events WHERE id = ?1", [id])?;
        changed.push(id.clone());
    }
    for d in want {
        let key = d.to_string();
        match by_date.get(&key) {
            Some((_, true)) => continue,
            Some((id, false)) => {
                let Some(old) = model::get(c, id)? else { continue };
                let mut e = event_for(s, d, tz, Some(old.clone()))?;
                if !same(&old, &e) {
                    e.updated_at = time::now();
                    model::save(c, &e)?;
                    c.execute("DELETE FROM sch_reminders WHERE event_id = ?1", [id])?;
                    changed.push(e.id.clone());
                }
            }
            None => {
                let e = event_for(s, d, tz, None)?;
                model::save(c, &e)?;
                c.execute(
                    "UPDATE sch_events SET series_id = ?2, occurrence_date = ?3, tone = ?4, for_user_id = ?5 WHERE id = ?1",
                    params![e.id, s.id, key, s.tone, s.for_user_id],
                )?;
                changed.push(e.id.clone());
            }
        }
    }
    c.execute(
        "UPDATE sch_events SET tone = ?2, for_user_id = ?3 WHERE series_id = ?1 AND detached = 0 AND deleted_at IS NULL",
        params![s.id, s.tone, s.for_user_id],
    )?;
    Ok(changed)
}

/// Fills every series (the daily job, and after start): keeps the made days `HORIZON_DAYS` ahead.
/// Makes the days of series that were added or changed without going through [`store`] (sample data, a restored
/// backup) and moves the window on when the day changes. Cheap when nothing changed: one small query.
pub async fn ensure_filled(state: &AppState) -> Result<()> {
    let tz = routes::tz(state);
    let sig: String = state
        .db
        .call(|c| {
            Ok(c.query_row(
                "SELECT COUNT(*) || ':' || COALESCE(MAX(updated_at), '') || ':' || COALESCE(SUM(LENGTH(exdates_json) + paused), 0) FROM sch_series",
                [],
                |r| r.get(0),
            )?)
        })
        .await?;
    let sig = format!("{sig}:{}", time::today(tz));
    let last: Option<String> = state.settings.get("schedule.series.fill_sig").await?;
    if last.as_deref() == Some(sig.as_str()) {
        return Ok(());
    }
    fill_all(state).await?;
    state.settings.set("schedule.series.fill_sig", &sig, None).await?;
    Ok(())
}

pub async fn fill_all(state: &AppState) -> Result<usize> {
    let tz = routes::tz(state);
    let today = time::parse_date(&time::today(tz))?;
    let n = state
        .db
        .tx(move |tx| {
            let mut n = 0;
            for s in list(tx, "source = 'hq' AND (deleted_at IS NULL)", [])? {
                n += fill(tx, &s, tz, today)?.len();
            }
            Ok(n)
        })
        .await?;
    if n > 0 {
        routes::changed(state, "");
    }
    // Repeating events that did not reach Google yet try again.
    let waiting: Vec<String> = state
        .db
        .call(|c| {
            let mut st = c.prepare("SELECT id FROM sch_series WHERE calendar_id IS NOT NULL AND source = 'hq' AND sync_state IN ('dirty','error') LIMIT 50")?;
            let v = st.query_map([], |r| r.get::<_, String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
            Ok(v)
        })
        .await?;
    for id in waiting {
        queue_push(state, &id).await?;
    }
    Ok(n)
}

/// Saves the series, fills its days and tells the pages; queues the Google copy.
pub async fn store(state: &AppState, s: Series) -> Result<Series> {
    let tz = routes::tz(state);
    let today = time::parse_date(&time::today(tz))?;
    let s2 = s.clone();
    let ids = state
        .db
        .tx(move |tx| {
            save(tx, &s2)?;
            fill(tx, &s2, tz, today)
        })
        .await?;
    if s.calendar_id.is_some() && s.sync_state == "dirty" {
        queue_push(state, &s.id).await?;
    }
    for id in ids.iter().take(30) {
        routes::changed(state, id);
    }
    routes::changed(state, "");
    Ok(s)
}

pub async fn load(state: &AppState, id: &str) -> Result<Series> {
    let id = id.to_string();
    state.db.call(move |c| get(c, &id)).await?.ok_or_else(|| not_found("repeating event"))
}

/// The series an event belongs to, with the day it stands for and whether it was changed on its own.
pub fn of_event(c: &Connection, event_id: &str) -> Result<Option<(Series, String, bool)>> {
    let row: Option<(Option<String>, Option<String>, i64)> = c
        .query_row("SELECT series_id, occurrence_date, detached FROM sch_events WHERE id = ?1", [event_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .optional()?;
    let Some((Some(sid), d, det)) = row else { return Ok(None) };
    Ok(get(c, &sid)?.map(|s| (s, d.unwrap_or_default(), det != 0)))
}

// ------------------------------------------------------------------------------------------------------------
// Building a series from the form

fn s_of<'a>(m: &'a Map<String, Value>, k: &str) -> Option<&'a str> {
    m.get(k).and_then(Value::as_str)
}

pub fn clean_tone(t: Option<&str>) -> Result<Option<String>> {
    match t.map(str::trim).filter(|t| !t.is_empty()) {
        None => Ok(None),
        Some(t) if model::TONES.contains(&t) => Ok(Some(t.to_string())),
        Some(_) => Err(invalid("Please pick one of the colours shown.")),
    }
}

fn clean_route(r: Option<&str>) -> Result<Option<String>> {
    match r.map(str::trim).filter(|t| !t.is_empty()) {
        None => Ok(None),
        // Only pages inside Campaign HQ.
        Some(r) if r.starts_with('/') && !r.starts_with("//") && r.len() <= 200 && !r.contains(['<', '>', '"', ' ']) => Ok(Some(r.to_string())),
        Some(_) => Err(invalid("The page to open must be a Campaign HQ page, like /fundraising/calltime.")),
    }
}

fn clean_checklist(v: Option<&Value>) -> Result<Option<Vec<String>>> {
    let Some(v) = v else { return Ok(None) };
    let lines: Vec<String> = match v {
        Value::Array(a) => a.iter().filter_map(|x| x.as_str()).map(|s| s.trim().to_string()).collect(),
        Value::String(s) => s.lines().map(|l| l.trim().trim_start_matches(['-', '*']).trim().to_string()).collect(),
        Value::Null => vec![],
        _ => return Err(invalid("Please send the checklist as lines of text.")),
    };
    let lines: Vec<String> = lines.into_iter().filter(|l| !l.is_empty()).collect();
    if lines.len() > 12 {
        return Err(invalid("A routine can have at most 12 checklist lines."));
    }
    if lines.iter().any(|l| l.chars().count() > 200) {
        return Err(invalid("Please keep each checklist line under 200 characters."));
    }
    Ok(Some(lines))
}

/// Applies form fields to a series (new or changed). `occ` is the day being edited (for moves of "all" days).
pub fn apply(s: &mut Series, m: &Map<String, Value>, types: &HashMap<String, i64>, occ: Option<NaiveDate>) -> Result<()> {
    if let Some(t) = s_of(m, "title") {
        let t = t.trim();
        if t.is_empty() {
            return Err(invalid("Please give it a name."));
        }
        if t.chars().count() > 200 {
            return Err(invalid("Please keep the name under 200 characters."));
        }
        s.title = t.to_string();
    }
    if let Some(k) = s_of(m, "type_key") {
        if !types.contains_key(k) {
            return Err(invalid("Please pick a type from the list."));
        }
        s.type_key = k.to_string();
    }
    if m.contains_key("tone") {
        s.tone = clean_tone(s_of(m, "tone"))?;
    }
    if m.contains_key("location") {
        s.location = model::text(s_of(m, "location"), 200, "place")?;
    }
    if m.contains_key("notes") {
        s.notes = model::text(s_of(m, "notes"), 5000, "notes")?;
    }
    if let Some(p) = m.get("private").and_then(Value::as_bool) {
        s.private = p;
    }
    if let Some(st) = s_of(m, "status") {
        if !matches!(st, "confirmed" | "tentative") {
            return Err(invalid("Please pick Confirmed or Hold."));
        }
        s.status = st.to_string();
    }
    if let Some(f) = s_of(m, "for_kind") {
        if !matches!(f, "candidate" | "person" | "everyone") {
            return Err(invalid("Please pick who it is for."));
        }
        s.for_kind = f.to_string();
        if f != "person" {
            s.for_user_id = None;
        }
    }
    if let Some(u) = s_of(m, "for_user_id").filter(|u| !u.is_empty()) {
        s.for_user_id = Some(u.to_string());
        s.for_kind = "person".into();
    }
    if let Some(cl) = clean_checklist(m.get("checklist"))? {
        s.checklist = cl;
    }
    if m.contains_key("link_route") {
        s.link_route = clean_route(s_of(m, "link_route"))?;
    }
    if m.contains_key("link_label") {
        s.link_label = model::text(s_of(m, "link_label"), 60, "button words")?;
    }
    // Times.
    let all_day = m.get("all_day").and_then(Value::as_bool);
    if all_day == Some(true) {
        s.start_time = None;
        s.minutes = 24 * 60;
    } else if let Some(st) = s_of(m, "start_time").filter(|t| !t.is_empty()) {
        let a = model::parse_hm(st)?;
        let mins = match (s_of(m, "end_time").filter(|t| !t.is_empty()), m.get("minutes").and_then(Value::as_i64)) {
            (_, Some(n)) => n,
            (Some(et), None) => {
                let b = model::parse_hm(et)?;
                if b <= a && !model::overnight(a, b) {
                    return Err(invalid("The end time needs to be after the start time."));
                }
                ((b - a).num_minutes() + 24 * 60) % (24 * 60)
            }
            (None, None) => {
                if s.start_time.is_some() && s.minutes < 24 * 60 {
                    s.minutes
                } else {
                    types.get(&s.type_key).copied().filter(|n| *n > 0).unwrap_or(60)
                }
            }
        };
        if !(5..=24 * 60).contains(&mins) {
            return Err(invalid("Please make it 5 minutes to 24 hours long."));
        }
        s.start_time = Some(a.format("%H:%M").to_string());
        s.minutes = mins;
    } else if let Some(n) = m.get("minutes").and_then(Value::as_i64) {
        if s.start_time.is_some() {
            if !(5..=24 * 60).contains(&n) {
                return Err(invalid("Please make it 5 minutes to 24 hours long."));
            }
            s.minutes = n;
        }
    }
    // The day, and moving every day along with it.
    if let Some(d) = s_of(m, "date").filter(|d| !d.is_empty()) {
        let d = time::parse_date(d)?;
        match occ {
            None => s.start_date = d.to_string(),
            Some(o) if o != d => {
                let delta = (d - o).num_days();
                let start = s.start() + CDuration::days(delta);
                if let Ok(mut r) = s.repeat() {
                    if r.freq == Freq::Weekly && !r.days.is_empty() {
                        r.days = r.days.iter().map(|w| shift_day(*w, delta)).collect();
                    }
                    if r.freq == Freq::Monthly {
                        if r.nth.is_some() {
                            r.nth = Some((crate::repeat::nth_of(start), start.weekday()));
                        } else if r.month_day.is_some_and(|x| x > 0) {
                            r.month_day = Some(start.day() as i32);
                        }
                    }
                    s.rrule = r.to_rrule();
                }
                s.start_date = start.to_string();
            }
            Some(_) => {}
        }
    }
    if let Some(r) = m.get("repeat").filter(|v| !v.is_null()) {
        let rep = Repeat::from_form(r, s.start())?;
        s.rrule = rep.to_rrule();
    }
    if s.rrule.is_empty() {
        return Err(invalid("Please pick how often it repeats."));
    }
    // A weekly rule always includes its first day's weekday? No: the first day moves to the first day it happens.
    let first = s.dates(s.start(), s.start() + CDuration::days(800));
    if first.is_empty() && s.repeat().is_ok_and(|r| r.count.is_none() && r.until.is_none()) {
        return Err(invalid("That repeat rule never happens. Please pick other days."));
    }
    Ok(())
}

fn shift_day(w: Weekday, delta: i64) -> Weekday {
    let n = (w.num_days_from_monday() as i64 + delta).rem_euclid(7);
    [Weekday::Mon, Weekday::Tue, Weekday::Wed, Weekday::Thu, Weekday::Fri, Weekday::Sat, Weekday::Sun][n as usize]
}

pub fn blank(user: Option<&User>, kind: &str) -> Series {
    let now = time::now();
    Series {
        id: ids::new_id("ser"),
        kind: kind.into(),
        type_key: "other".into(),
        status: "confirmed".into(),
        for_kind: "candidate".into(),
        minutes: 60,
        sync_state: "local".into(),
        source: "hq".into(),
        created_by: user.map(|u| u.id.clone()),
        created_at: now.clone(),
        updated_at: now,
        ..Default::default()
    }
}

/// A new repeating event or routine from form fields (`repeat` required). Goes to the usual Google calendar for
/// events unless `calendar_id` is "hq"; routines stay in Campaign HQ unless a calendar is named.
pub async fn create(state: &AppState, user: &User, kind: &str, m: &Map<String, Value>) -> Result<Series> {
    user.need(Perm::EditSchedule)?;
    let types = routes::type_minutes(state).await?;
    let tz = routes::tz(state);
    let mut s = blank(Some(user), kind);
    if !m.contains_key("date") {
        s.start_date = time::today(tz);
    }
    if !m.contains_key("start_time") && m.get("all_day").and_then(Value::as_bool) != Some(true) {
        s.start_time = Some("09:00".into());
    }
    if m.get("repeat").is_none_or(Value::is_null) {
        return Err(invalid("Please pick how often it repeats."));
    }
    s.template_key = s_of(m, "template_key").map(|t| t.chars().take(40).collect());
    apply(&mut s, m, &types, None)?;
    if s.private && !model::sees_private(user) {
        return Err(forbidden("Only the candidate and admins can make private events."));
    }
    // Start on the first day it really happens (a Monday-and-Wednesday rule picked on a Friday starts next Monday).
    if let Some(first) = s.dates(s.start(), s.start() + CDuration::days(800)).first() {
        s.start_date = first.to_string();
    }
    let cal = s_of(m, "calendar_id");
    if cal != Some("hq") && (kind == "event" || cal.is_some()) {
        if let Some(c) = google::write_target(state, cal).await? {
            s.calendar_id = Some(c);
            s.sync_state = "dirty".into();
        }
    }
    let s = store(state, s).await?;
    audit::log(
        state,
        Some(user),
        if kind == "routine" { "schedule.routine.added" } else { "schedule.series.added" },
        &format!("{} added {} \u{201c}{}\u{201d} ({})", user.first_name(), if kind == "routine" { "the routine" } else { "the repeating event" }, if s.private { "private" } else { &s.title }, s.describe()),
        Some(("series", &s.id)),
        json!({}),
    )
    .await?;
    Ok(s)
}

/// The first made day on or after today (what a new repeating event opens on).
pub async fn first_event(state: &AppState, series_id: &str) -> Result<Option<EventRow>> {
    let (sid, today) = (series_id.to_string(), time::today(routes::tz(state)));
    state
        .db
        .call(move |c| {
            let mut v = model::list_where(c, "series_id = ?1 AND deleted_at IS NULL AND occurrence_date >= ?2 ORDER BY occurrence_date LIMIT 1", params![sid, today])?;
            if v.is_empty() {
                v = model::list_where(c, "series_id = ?1 AND deleted_at IS NULL ORDER BY occurrence_date DESC LIMIT 1", [&sid])?;
            }
            Ok(v.pop())
        })
        .await
}

// ------------------------------------------------------------------------------------------------------------
// Changing one day, this and following, or all

/// Called after a single made day was saved with changes ("this one"): it becomes its own event, the series skips
/// that day, and it goes to the series' Google calendar as its own event.
pub async fn detach(state: &AppState, event_id: &str) -> Result<()> {
    let eid = event_id.to_string();
    let push = state
        .db
        .tx(move |tx| {
            let Some((mut s, d, det)) = of_event(tx, &eid)? else { return Ok(None) };
            if det || s.source != "hq" {
                return Ok(None);
            }
            tx.execute("UPDATE sch_events SET detached = 1 WHERE id = ?1", [&eid])?;
            if !s.exdates.contains(&d) && !d.is_empty() {
                s.exdates.push(d);
                s.exdates.sort();
            }
            if s.calendar_id.is_some() {
                s.sync_state = "dirty".into();
                tx.execute(
                    "UPDATE sch_events SET calendar_id = ?2, sync_state = 'dirty' WHERE id = ?1",
                    params![eid, s.calendar_id],
                )?;
            }
            s.updated_at = time::now();
            save(tx, &s)?;
            Ok(Some((s.id.clone(), s.calendar_id.is_some())))
        })
        .await?;
    if let Some((sid, cal)) = push {
        if cal {
            queue_push(state, &sid).await?;
            google::queue_push(state, event_id).await?;
        }
    }
    Ok(())
}

/// "This and following" / "all" changes from the event form or a drag. Returns the event to show afterwards.
pub async fn change(state: &AppState, user: &User, event_id: &str, scope: &str, m: &Map<String, Value>) -> Result<EventRow> {
    user.need(Perm::EditSchedule)?;
    let eid = event_id.to_string();
    let (s, occ, _) = state.db.call(move |c| of_event(c, &eid)).await?.ok_or_else(|| invalid("This event does not repeat."))?;
    if s.read_only || s.source != "hq" {
        return Err(conflict("This repeating event lives in Google Calendar; change it there."));
    }
    if s.private && !model::sees_private(user) {
        return Err(forbidden("Only the candidate and admins can change private events."));
    }
    let types = routes::type_minutes(state).await?;
    let occ_d = time::parse_date(&occ)?;
    let before = s.describe();
    let target = if scope == "following" && occ_d > s.start() {
        // End the old series the day before; a new one carries on from this day with the change.
        let mut old = s.clone();
        let mut r = old.repeat()?;
        let mut next = old.clone();
        r.until = Some(occ_d - CDuration::days(1));
        if let Some(c) = r.count {
            let used = Repeat { count: None, ..r.clone() }.dates(old.start(), old.start(), occ_d - CDuration::days(1), &[]).len() as u32;
            r.count = None;
            let mut nr = next.repeat()?;
            nr.count = Some(c.saturating_sub(used).max(1));
            next.rrule = nr.to_rrule();
        }
        old.rrule = r.to_rrule();
        old.updated_at = time::now();
        if old.calendar_id.is_some() {
            old.sync_state = "dirty".into();
        }
        next.id = ids::new_id("ser");
        next.start_date = occ.clone();
        next.external_id = None;
        next.etag = None;
        next.created_at = time::now();
        next.updated_at = time::now();
        next.created_by = Some(user.id.clone());
        next.exdates.retain(|d| d.as_str() > occ.as_str());
        if next.calendar_id.is_some() {
            next.sync_state = "dirty".into();
        }
        apply(&mut next, m, &types, Some(occ_d))?;
        let (old2, eid2, nid) = (old.clone(), event_id.to_string(), next.id.clone());
        let tz = routes::tz(state);
        let today = time::parse_date(&time::today(tz))?;
        // The day being edited moves to the new series.
        state
            .db
            .tx(move |tx| {
                save(tx, &old2)?;
                tx.execute("UPDATE sch_events SET series_id = ?2 WHERE id = ?1 AND detached = 0", params![eid2, nid])?;
                fill(tx, &old2, tz, today)?;
                Ok(())
            })
            .await?;
        if old.calendar_id.is_some() {
            queue_push(state, &old.id).await?;
        }
        next
    } else {
        let mut s2 = s.clone();
        apply(&mut s2, m, &types, Some(occ_d))?;
        s2.updated_at = time::now();
        if s2.calendar_id.is_some() {
            s2.sync_state = "dirty".into();
        }
        s2
    };
    if target.private && !model::sees_private(user) {
        return Err(forbidden("Only the candidate and admins can make private events."));
    }
    let target = store(state, target).await?;
    audit::log(
        state,
        Some(user),
        "schedule.series.changed",
        &format!(
            "{} changed {} \u{201c}{}\u{201d}{}",
            user.first_name(),
            if scope == "following" { "this and the following days of" } else { "every day of" },
            if target.private { "a private event" } else { &target.title },
            if before != target.describe() { format!(" ({})", target.describe()) } else { String::new() }
        ),
        Some(("series", &target.id)),
        json!({ "scope": scope }),
    )
    .await?;
    // Show the day that was edited (or the nearest made day of the series).
    let eid = event_id.to_string();
    if let Some(e) = state.db.call(move |c| model::get(c, &eid)).await?.filter(|e| e.deleted_at.is_none()) {
        return Ok(e);
    }
    first_event(state, &target.id).await?.ok_or_else(|| not_found("event"))
}

/// Deleting a made day: just this one (skipped, can be undone), this and following, or all of them.
pub async fn delete(state: &AppState, user: &User, event_id: &str, scope: &str) -> Result<Value> {
    user.need(Perm::EditSchedule)?;
    let eid = event_id.to_string();
    let (mut s, occ, _) = state.db.call(move |c| of_event(c, &eid)).await?.ok_or_else(|| invalid("This event does not repeat."))?;
    if s.read_only || s.source != "hq" {
        return Err(conflict("This repeating event lives in Google Calendar; delete it there."));
    }
    if s.private && !model::sees_private(user) {
        return Err(forbidden("Only the candidate and admins can delete private events."));
    }
    let occ_d = time::parse_date(&occ)?;
    let label = if s.private { "a private event".to_string() } else { format!("\u{201c}{}\u{201d}", s.title) };
    let undo;
    match scope {
        "following" if occ_d > s.start() => {
            let mut r = s.repeat()?;
            r.until = Some(occ_d - CDuration::days(1));
            if r.count.is_some() {
                r.count = None;
            }
            s.rrule = r.to_rrule();
            undo = None;
        }
        "following" | "all" => {
            s.deleted_at = Some(time::now());
            undo = Some(format!("/api/schedule/series/{}/restore", s.id));
        }
        _ => {
            if !s.exdates.contains(&occ) {
                s.exdates.push(occ.clone());
                s.exdates.sort();
            }
            undo = Some(format!("/api/schedule/series/{}/unskip?date={occ}", s.id));
        }
    }
    s.updated_at = time::now();
    if s.calendar_id.is_some() {
        s.sync_state = "dirty".into();
    }
    store(state, s.clone()).await?;
    if matches!(scope, "all" | "following") {
        // Days changed on their own go too (from this day on for "following").
        let (sid, from) = (s.id.clone(), if scope == "all" { String::new() } else { occ.clone() });
        let gone: Vec<(String, bool)> = state
            .db
            .tx(move |tx| {
                let mut st = tx.prepare("SELECT id, calendar_id IS NOT NULL FROM sch_events WHERE series_id = ?1 AND detached = 1 AND deleted_at IS NULL AND occurrence_date >= ?2")?;
                let v = st.query_map(params![sid, from], |r| Ok((r.get::<_, String>(0)?, r.get::<_, bool>(1)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
                for (id, cal) in &v {
                    tx.execute(
                        "UPDATE sch_events SET deleted_at = ?2, updated_at = ?2, sync_state = CASE WHEN ?3 THEN 'dirty' ELSE sync_state END WHERE id = ?1",
                        params![id, time::now(), cal],
                    )?;
                }
                Ok(v)
            })
            .await?;
        for (id, cal) in gone {
            if cal {
                google::queue_push(state, &id).await?;
            }
            routes::changed(state, &id);
        }
    }
    audit::log(
        state,
        Some(user),
        "schedule.series.deleted",
        &format!(
            "{} deleted {} of {label}",
            user.first_name(),
            match scope {
                "following" => "this and the following days",
                "all" => "every day",
                _ => "one day",
            }
        ),
        Some(("series", &s.id)),
        json!({ "scope": scope, "date": occ }),
    )
    .await?;
    Ok(json!({ "ok": true, "undo": undo }))
}

/// Skips one day (or brings a skipped day back).
pub async fn skip(state: &AppState, user: &User, series_id: &str, date: &str, on: bool) -> Result<Series> {
    user.need(Perm::EditSchedule)?;
    let mut s = load(state, series_id).await?;
    if s.source != "hq" {
        return Err(conflict("This repeating event lives in Google Calendar; change it there."));
    }
    time::parse_date(date)?;
    if on {
        if !s.exdates.iter().any(|d| d == date) {
            s.exdates.push(date.to_string());
            s.exdates.sort();
        }
    } else {
        s.exdates.retain(|d| d != date);
        // A day that was deleted on its own comes back as a made day.
        let (sid, d) = (s.id.clone(), date.to_string());
        state
            .db
            .call(move |c| Ok(c.execute("DELETE FROM sch_events WHERE series_id = ?1 AND occurrence_date = ?2 AND deleted_at IS NOT NULL", params![sid, d])?))
            .await?;
    }
    s.updated_at = time::now();
    if s.calendar_id.is_some() {
        s.sync_state = "dirty".into();
    }
    store(state, s).await
}

// ------------------------------------------------------------------------------------------------------------
// What the pages see

/// Adds series, routine, colour and "pushed from" details to event views (`views` and `rows` in the same order).
pub fn decorate(c: &Connection, views: &mut [Value], rows: &[EventRow], tz: Tz) -> Result<()> {
    if rows.is_empty() {
        return Ok(());
    }
    let mut st = c.prepare_cached(
        "SELECT series_id, occurrence_date, detached, tone, ref_type, ref_id, ref_route, ref_label, for_user_id FROM sch_events WHERE id = ?1",
    )?;
    let mut cache: HashMap<String, Option<Series>> = HashMap::new();
    for (v, e) in views.iter_mut().zip(rows) {
        type Extra = (Option<String>, Option<String>, i64, Option<String>, Option<String>, Option<String>, Option<String>, Option<String>, Option<String>);
        let x: Option<Extra> = st
            .query_row([&e.id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?, r.get(7)?, r.get(8)?)))
            .optional()?;
        let Some((sid, occ, det, tone, rt, rid, rroute, rlabel, for_user)) = x else { continue };
        let hidden = v["hidden"].as_bool().unwrap_or(false);
        v["kind"] = json!("event");
        v["for_user_id"] = json!(for_user.or_else(|| e.owner_id.clone()));
        v["own_tone"] = json!(tone.clone().filter(|_| !hidden));
        if let Some(t) = tone.filter(|_| !hidden) {
            v["tone"] = json!(t);
        }
        if let (Some(rt), false) = (rt, hidden) {
            v["kind"] = json!("pushed");
            v["pushed"] = json!({ "type": rt, "id": rid, "route": rroute, "label": rlabel });
        }
        if let Some(sid) = sid {
            let s = match cache.get(&sid) {
                Some(s) => s.clone(),
                None => {
                    let s = get(c, &sid)?;
                    cache.insert(sid.clone(), s.clone());
                    s
                }
            };
            if let Some(s) = s {
                v["recurring"] = json!(true);
                if s.kind == "routine" {
                    v["kind"] = json!("routine");
                }
                let rep = s.repeat().ok();
                v["series"] = json!({
                    "id": s.id, "kind": s.kind, "detached": det != 0, "occurrence_date": occ,
                    "repeat_text": if hidden { None } else { Some(s.describe()) },
                    "repeat": rep.map(|r| r.to_form(s.start())), "rrule": s.rrule,
                    "start_date": s.start_date, "paused": s.paused, "read_only": s.read_only || s.source != "hq",
                    "source": s.source,
                    "link_route": if hidden { None } else { s.link_route.clone() },
                    "link_label": if hidden { None } else { s.link_label.clone() },
                    "checklist": if hidden { Vec::new() } else { s.checklist.clone() },
                    "for_kind": s.for_kind,
                    "calendar_id": s.calendar_id, "sync_state": s.sync_state,
                });
            }
        }
    }
    let _ = tz;
    Ok(())
}

/// A series for the Routines page and the event sheet.
pub fn view(s: &Series, user: &User, today: NaiveDate, names: &HashMap<String, String>) -> Value {
    let hidden = s.private && !model::sees_private(user);
    let next = s.next(today);
    let upcoming: Vec<String> = s.dates(today, today + CDuration::days(60)).into_iter().take(5).map(|d| d.to_string()).collect();
    json!({
        "id": s.id, "kind": s.kind,
        "title": if hidden { "Busy".to_string() } else { s.title.clone() },
        "repeat_text": s.describe(),
        "repeat": s.repeat().ok().map(|r| r.to_form(s.start())),
        "rrule": s.rrule, "start_date": s.start_date, "start_time": s.start_time, "minutes": s.minutes,
        "all_day": s.start_time.is_none(),
        "type_key": s.type_key, "tone": s.tone, "location": s.location, "notes": if hidden { None } else { s.notes.clone() },
        "private": s.private, "status": s.status,
        "for_kind": s.for_kind, "for_user_id": s.for_user_id,
        "for_name": match s.for_kind.as_str() {
            "everyone" => "Everyone".to_string(),
            "person" => s.for_user_id.as_ref().and_then(|u| names.get(u)).cloned().unwrap_or_else(|| "Someone".into()),
            _ => "The candidate".to_string(),
        },
        "checklist": if hidden { Vec::new() } else { s.checklist.clone() },
        "link_route": s.link_route, "link_label": s.link_label, "template_key": s.template_key,
        "paused": s.paused, "skipped": s.exdates, "next_date": next.map(|d| d.to_string()), "upcoming": upcoming,
        "calendar_id": s.calendar_id, "sync_state": s.sync_state, "sync_error": s.sync_error,
        "source": s.source, "read_only": s.read_only || s.source != "hq",
        "can_edit": user.can(Perm::EditSchedule) && !s.read_only && s.source == "hq" && (!s.private || model::sees_private(user)),
        "created_at": s.created_at, "updated_at": s.updated_at,
    })
}

pub fn names(c: &Connection) -> Result<HashMap<String, String>> {
    let mut st = c.prepare("SELECT id, name FROM users")?;
    let v = st.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?.collect::<rusqlite::Result<HashMap<_, _>>>()?;
    Ok(v)
}

// ------------------------------------------------------------------------------------------------------------
// Google Calendar: the series as one repeating event

pub async fn queue_push(state: &AppState, series_id: &str) -> Result<()> {
    state
        .jobs
        .enqueue_unique("schedule.google.push_series", &format!("schedule.google.push_series.{series_id}"), json!({ "series_id": series_id }), time::now_utc())
        .await?;
    Ok(())
}

/// The RRULE and EXDATE lines Google takes. UNTIL becomes the end of that local day in UTC for timed series.
pub fn recurrence(s: &Series, tz: Tz) -> Result<Vec<String>> {
    let r = s.repeat()?;
    let mut rule = Repeat { until: None, ..r.clone() }.to_rrule();
    if let Some(u) = r.until {
        match &s.start_time {
            Some(_) => {
                let end = time::day_bounds_utc(u, tz).1 - CDuration::seconds(1);
                rule.push_str(&format!(";UNTIL={}", end.format("%Y%m%dT%H%M%SZ")));
            }
            None => rule.push_str(&format!(";UNTIL={}", u.format("%Y%m%d"))),
        }
    }
    let mut v = vec![format!("RRULE:{rule}")];
    let ex: Vec<String> = s
        .exdates
        .iter()
        .filter_map(|d| NaiveDate::parse_from_str(d, "%Y-%m-%d").ok())
        .map(|d| match &s.start_time {
            Some(t) => format!("{}T{}00", d.format("%Y%m%d"), t.replace(':', "")),
            None => d.format("%Y%m%d").to_string(),
        })
        .collect();
    if !ex.is_empty() {
        v.push(match &s.start_time {
            Some(_) => format!("EXDATE;TZID={}:{}", tz.name(), ex.join(",")),
            None => format!("EXDATE;VALUE=DATE:{}", ex.join(",")),
        });
    }
    Ok(v)
}

/// The Google body for the series: its first day, the rule, never attendees.
pub fn body(s: &Series, tz: Tz, base: &str, type_label: &str) -> Result<Value> {
    let first = event_for(s, s.start(), tz, None)?;
    let mut e = first;
    e.id = s.id.clone();
    let mut b = google::body(&e, tz, base, type_label);
    if s.start_time.is_some() {
        // Google expands a repeating event in its own time zone, so the start is written as local time.
        let st = model::parse_hm(s.start_time.as_deref().unwrap_or("09:00"))?;
        let start = s.start().and_time(st);
        let end = start + CDuration::minutes(s.minutes);
        b["start"] = json!({ "dateTime": start.format("%Y-%m-%dT%H:%M:%S").to_string(), "timeZone": tz.name() });
        b["end"] = json!({ "dateTime": end.format("%Y-%m-%dT%H:%M:%S").to_string(), "timeZone": tz.name() });
    }
    b["recurrence"] = json!(recurrence(s, tz)?);
    Ok(b)
}

/// Is this Google event id one of our own series (its days come from the series here, not from Google)?
pub fn is_ours(c: &Connection, calendar_id: &str, google_event_id: &str) -> Result<bool> {
    Ok(c
        .query_row(
            "SELECT 1 FROM sch_series WHERE calendar_id = ?1 AND external_id = ?2 AND source = 'hq'",
            params![calendar_id, google_event_id],
            |_| Ok(()),
        )
        .optional()?
        .is_some())
}

/// Reads a repeating event made in Google as a read-only series (so the page can say how it repeats) and links
/// its days to it. Called by the sync for each repeating event it has not seen before.
pub fn adopt_google(c: &Connection, calendar_id: &str, master: &Value, tz: Tz) -> Result<Option<String>> {
    let Some(gid) = master["id"].as_str() else { return Ok(None) };
    let Some(rule) = master["recurrence"].as_array().and_then(|a| a.iter().filter_map(Value::as_str).find(|l| l.starts_with("RRULE:"))) else {
        return Ok(None);
    };
    let Ok(rep) = Repeat::parse(rule) else { return Ok(None) };
    let existing: Option<String> = c
        .query_row("SELECT id FROM sch_series WHERE calendar_id = ?1 AND external_id = ?2", params![calendar_id, gid], |r| r.get(0))
        .optional()?;
    let id = existing.unwrap_or_else(|| ids::new_id("ser"));
    let (start_date, start_time, minutes) = if let Some(d) = master["start"]["date"].as_str() {
        (d.to_string(), None, 24 * 60)
    } else {
        let s = master["start"]["dateTime"].as_str().and_then(time::parse);
        let e = master["end"]["dateTime"].as_str().and_then(time::parse);
        match (s, e) {
            (Some(s), Some(e)) => {
                let l = s.with_timezone(&tz);
                (l.date_naive().to_string(), Some(l.format("%H:%M").to_string()), (e - s).num_minutes().max(5))
            }
            _ => return Ok(None),
        }
    };
    let now = time::now();
    let s = Series {
        id: id.clone(),
        kind: "event".into(),
        title: master["summary"].as_str().unwrap_or("Busy").chars().take(200).collect(),
        rrule: rep.to_rrule(),
        start_date,
        start_time,
        minutes,
        type_key: "other".into(),
        status: "confirmed".into(),
        for_kind: "candidate".into(),
        calendar_id: Some(calendar_id.into()),
        external_id: Some(gid.into()),
        etag: master["etag"].as_str().map(str::to_string),
        sync_state: "synced".into(),
        source: "google".into(),
        read_only: true,
        created_at: now.clone(),
        updated_at: now,
        ..Default::default()
    };
    save(c, &s)?;
    c.execute(
        "UPDATE sch_events SET series_id = ?1, occurrence_date = start_date WHERE calendar_id = ?2 AND recurring_id = ?3",
        params![id, calendar_id, gid],
    )?;
    Ok(Some(id))
}

/// Sends the series to Google (create, change or delete), always with sendUpdates=none.
pub async fn push(state: &AppState, series_id: &str) -> Result<()> {
    let sid = series_id.to_string();
    let Some(s) = state.db.call(move |c| get(c, &sid)).await? else { return Ok(()) };
    let Some(cal_id) = s.calendar_id.clone() else { return Ok(()) };
    if s.source != "hq" || s.sync_state == "synced" {
        return Ok(());
    }
    if google::conn(state).await?.status != "connected" {
        return Ok(());
    }
    let cid = cal_id.clone();
    let ext: Option<String> = state
        .db
        .call(move |c| Ok(c.query_row("SELECT external_id FROM sch_calendars WHERE id = ?1", [cid], |r| r.get(0)).optional()?.flatten()))
        .await?;
    let Some(cal_ext) = ext else { return Ok(()) };
    let cal_ext = urlencoding::encode(&cal_ext).to_string();
    let tz = routes::tz(state);
    let base = state.cfg.url("/schedule");
    let gid = s.external_id.clone().unwrap_or_else(|| google::google_id(&s.id));
    let set = |st: &'static str, etag: Option<String>, err: Option<String>| {
        let (id, gid2) = (s.id.clone(), gid.clone());
        async move {
            state
                .db
                .call(move |c| {
                    Ok(c.execute(
                        "UPDATE sch_series SET sync_state = ?2, etag = COALESCE(?3, etag), sync_error = ?4, external_id = ?5 WHERE id = ?1",
                        params![id, st, etag, err, gid2],
                    )?)
                })
                .await
        }
    };
    if s.deleted_at.is_some() || s.paused {
        let (st, _) = google::api(state, reqwest::Method::DELETE, &format!("/calendars/{cal_ext}/events/{gid}?sendUpdates=none"), None, None).await?;
        if st.is_success() || st == StatusCode::NOT_FOUND || st == StatusCode::GONE {
            set("synced", None, None).await?;
        } else {
            set("error", None, Some("Google Calendar did not take the change. It will try again.".into())).await?;
        }
        return Ok(());
    }
    let type_label = s.type_key.replace('_', " ");
    let mut b = body(&s, tz, &base, &type_label)?;
    b["id"] = json!(gid);
    let (mut st, mut v) = google::api(state, reqwest::Method::POST, &format!("/calendars/{cal_ext}/events?sendUpdates=none"), Some(b.clone()), None).await?;
    if st == StatusCode::CONFLICT {
        if let Some(o) = b.as_object_mut() {
            o.remove("id");
        }
        (st, v) = google::api(state, reqwest::Method::PATCH, &format!("/calendars/{cal_ext}/events/{gid}?sendUpdates=none"), Some(b), None).await?;
    }
    if st.is_success() {
        set("synced", v["etag"].as_str().map(str::to_string), None).await?;
    } else {
        set("error", None, Some("Google Calendar did not take this repeating event. It will try again.".into())).await?;
    }
    Ok(())
}

pub fn register(r: &mut JobRegistry) {
    r.on("schedule.google.push_series", |state: AppState, job: Job| async move {
        let id = job.payload["series_id"].as_str().unwrap_or("").to_string();
        match push(&state, &id).await {
            Ok(()) => Ok(()),
            Err(AppError::Upstream(m)) => {
                let i = id.clone();
                state
                    .db
                    .call(move |c| Ok(c.execute("UPDATE sch_series SET sync_state = 'error', sync_error = ?2 WHERE id = ?1", params![i, m])?))
                    .await?;
                Ok(())
            }
            Err(e) => Err(e),
        }
    });
    r.on("schedule.series.fill", |state: AppState, _job: Job| async move {
        fill_all(&state).await?;
        Ok(())
    });
    r.every("schedule.series.fill", Duration::from_secs(6 * 60 * 60));
}

#[allow(dead_code)]
fn _t(_: NaiveTime) {}
