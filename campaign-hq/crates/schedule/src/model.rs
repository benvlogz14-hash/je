//! Events as stored, as shown to each person, and the checks around them (types, conflicts, history).

use chrono::{DateTime, Duration, NaiveDate, NaiveTime, Utc};
use chrono_tz::Tz;
use hq_core::prelude::*;

/// The default event types, from the scheduling research (section 4.3). Seeded once; the team can change them.
/// `(key, label, tone, default minutes (0 = all day), sort)`
pub const DEFAULT_TYPES: &[(&str, &str, &str, i64, i64)] = &[
    ("call_time", "Call time", "mint", 120, 10),
    ("fundraiser", "Fundraiser", "mint", 120, 20),
    ("donor_meeting", "Donor meeting", "mint", 45, 30),
    ("canvass", "Door knocking", "sky", 180, 40),
    ("meet_greet", "Meet and greet", "sky", 90, 50),
    ("community", "Community event", "sky", 90, 60),
    ("phone_bank", "Phone bank", "sky", 120, 70),
    ("forum", "Forum or debate", "lavender", 120, 80),
    ("endorsement", "Endorsement interview", "lavender", 45, 90),
    ("press", "Press", "peach", 30, 100),
    ("recording", "Recording", "peach", 120, 110),
    ("staff", "Staff meeting", "butter", 45, 120),
    ("prep", "Prep time", "butter", 60, 130),
    ("personal", "Personal", "slate", 60, 140),
    ("travel", "Drive", "sand", 30, 150),
    ("deadline", "Deadline", "rose", 0, 160),
    ("other", "Other", "sage", 60, 170),
];

pub const TONES: &[&str] = &["mint", "sky", "peach", "lavender", "butter", "rose", "sage", "sand", "slate"];

/// Inserts the default types the first time the module starts (a setting remembers that it did).
pub async fn seed_types(state: &AppState) -> Result<()> {
    let done: bool = state.settings.get_or("schedule.types_seeded", false).await?;
    if done {
        return Ok(());
    }
    state
        .db
        .tx(|tx| {
            for (key, label, tone, mins, sort) in DEFAULT_TYPES {
                tx.execute(
                    "INSERT OR IGNORE INTO sch_event_types (key, label, tone, default_minutes, sort) VALUES (?1, ?2, ?3, ?4, ?5)",
                    params![key, label, tone, mins, sort],
                )?;
            }
            Ok(())
        })
        .await?;
    state.settings.set("schedule.types_seeded", &true, None).await?;
    Ok(())
}

/// The campaign's schedule settings (all ours, so all editable: see the research's [UNSURE] note on defaults).
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SchedSettings {
    /// Minutes to arrive before an event starts (Leave by = start - drive time - this).
    pub arrive_early_min: i64,
    /// Drive time suggested for a new event with a place.
    pub default_drive_min: i64,
    /// Bell reminder before an event, in minutes.
    pub reminder_minutes: i64,
    /// Weekly call time target, in hours.
    pub call_time_weekly_hours: i64,
}

impl Default for SchedSettings {
    fn default() -> Self {
        SchedSettings { arrive_early_min: 10, default_drive_min: 15, reminder_minutes: 60, call_time_weekly_hours: 10 }
    }
}

pub async fn settings(state: &AppState) -> Result<SchedSettings> {
    Ok(state.settings.get::<SchedSettings>("schedule.settings").await?.unwrap_or_default())
}

/// One event row, every column.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct EventRow {
    pub id: String,
    pub title: String,
    pub type_key: String,
    pub start_at: String,
    pub end_at: String,
    pub all_day: bool,
    pub start_date: String,
    pub end_date: String,
    pub location: Option<String>,
    pub address: Option<String>,
    pub link: Option<String>,
    pub notes: Option<String>,
    pub briefing: Value,
    pub status: String,
    pub requested_by: Option<String>,
    pub decided_by: Option<String>,
    pub decided_at: Option<String>,
    pub decision_note: Option<String>,
    pub staff_lead_id: Option<String>,
    pub travel_before_min: i64,
    pub travel_after_min: i64,
    pub goal_cents: Option<i64>,
    pub refcode: Option<String>,
    pub form_name: Option<String>,
    pub call_sheet_id: Option<String>,
    pub private: bool,
    pub calendar_id: Option<String>,
    pub source: String,
    pub external_id: Option<String>,
    pub etag: Option<String>,
    pub external_updated: Option<String>,
    pub html_link: Option<String>,
    pub sync_state: String,
    pub sync_error: Option<String>,
    pub recurring_id: Option<String>,
    pub read_only: bool,
    pub created_by: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    pub deleted_at: Option<String>,
    pub request: Option<Value>,
    pub approval_id: Option<String>,
    pub briefing_ready: bool,
    pub seen_at: Option<String>,
    pub source_url: Option<String>,
    pub key_kind: Option<String>,
    pub owner_id: Option<String>,
    pub reminder_minutes: Option<i64>,
    pub busy: bool,
    pub updated_by: Option<String>,
}

pub const COLS: &str = "id, title, type_key, start_at, end_at, all_day, start_date, end_date, location, address, link, notes,
  briefing_json, status, requested_by, decided_by, decided_at, decision_note, staff_lead_id, travel_before_min,
  travel_after_min, goal_cents, refcode, form_name, call_sheet_id, private, calendar_id, source, external_id, etag,
  external_updated, html_link, sync_state, sync_error, recurring_id, read_only, created_by, created_at, updated_at,
  deleted_at, request_json, approval_id, briefing_ready, seen_at, source_url, key_kind, owner_id, reminder_minutes, busy,
  updated_by";

fn from_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<EventRow> {
    let briefing: String = r.get("briefing_json")?;
    let request: Option<String> = r.get("request_json")?;
    Ok(EventRow {
        id: r.get("id")?,
        title: r.get("title")?,
        type_key: r.get("type_key")?,
        start_at: r.get("start_at")?,
        end_at: r.get("end_at")?,
        all_day: r.get::<_, i64>("all_day")? != 0,
        start_date: r.get("start_date")?,
        end_date: r.get("end_date")?,
        location: r.get("location")?,
        address: r.get("address")?,
        link: r.get("link")?,
        notes: r.get("notes")?,
        briefing: serde_json::from_str(&briefing).unwrap_or_else(|_| json!({})),
        status: r.get("status")?,
        requested_by: r.get("requested_by")?,
        decided_by: r.get("decided_by")?,
        decided_at: r.get("decided_at")?,
        decision_note: r.get("decision_note")?,
        staff_lead_id: r.get("staff_lead_id")?,
        travel_before_min: r.get("travel_before_min")?,
        travel_after_min: r.get("travel_after_min")?,
        goal_cents: r.get("goal_cents")?,
        refcode: r.get("refcode")?,
        form_name: r.get("form_name")?,
        call_sheet_id: r.get("call_sheet_id")?,
        private: r.get::<_, i64>("private")? != 0,
        calendar_id: r.get("calendar_id")?,
        source: r.get("source")?,
        external_id: r.get("external_id")?,
        etag: r.get("etag")?,
        external_updated: r.get("external_updated")?,
        html_link: r.get("html_link")?,
        sync_state: r.get("sync_state")?,
        sync_error: r.get("sync_error")?,
        recurring_id: r.get("recurring_id")?,
        read_only: r.get::<_, i64>("read_only")? != 0,
        created_by: r.get("created_by")?,
        created_at: r.get("created_at")?,
        updated_at: r.get("updated_at")?,
        deleted_at: r.get("deleted_at")?,
        request: request.and_then(|s| serde_json::from_str(&s).ok()),
        approval_id: r.get("approval_id")?,
        briefing_ready: r.get::<_, i64>("briefing_ready")? != 0,
        seen_at: r.get("seen_at")?,
        source_url: r.get("source_url")?,
        key_kind: r.get("key_kind")?,
        owner_id: r.get("owner_id")?,
        reminder_minutes: r.get("reminder_minutes")?,
        busy: r.get::<_, i64>("busy")? != 0,
        updated_by: r.get("updated_by")?,
    })
}

pub fn get(c: &Connection, id: &str) -> Result<Option<EventRow>> {
    Ok(c.query_row(&format!("SELECT {COLS} FROM sch_events WHERE id = ?1"), [id], from_row).optional()?)
}

pub fn by_external(c: &Connection, calendar_id: &str, external_id: &str) -> Result<Option<EventRow>> {
    Ok(c
        .query_row(
            &format!("SELECT {COLS} FROM sch_events WHERE calendar_id = ?1 AND external_id = ?2"),
            params![calendar_id, external_id],
            from_row,
        )
        .optional()?)
}

/// Events that overlap [from, to) (UTC strings), not deleted. `where_extra` is fixed SQL from this crate only.
pub fn in_range(c: &Connection, from: &str, to: &str, include_requests: bool) -> Result<Vec<EventRow>> {
    let sql = format!(
        "SELECT {COLS} FROM sch_events WHERE deleted_at IS NULL AND start_at < ?2 AND end_at > ?1 {}
         ORDER BY all_day DESC, start_at, title",
        if include_requests { "" } else { "AND status IN ('confirmed','tentative')" }
    );
    let mut st = c.prepare(&sql)?;
    let rows = st.query_map(params![from, to], from_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

pub fn list_where(c: &Connection, where_sql: &str, p: impl rusqlite::Params) -> Result<Vec<EventRow>> {
    let sql = format!("SELECT {COLS} FROM sch_events WHERE {where_sql}");
    let mut st = c.prepare(&sql)?;
    let rows = st.query_map(p, from_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

/// Writes every column (insert or replace by id).
pub fn save(c: &Connection, e: &EventRow) -> Result<()> {
    c.execute(
        &format!(
            "INSERT INTO sch_events ({COLS}) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16,
              ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25, ?26, ?27, ?28, ?29, ?30, ?31, ?32, ?33, ?34, ?35, ?36, ?37, ?38,
              ?39, ?40, ?41, ?42, ?43, ?44, ?45, ?46, ?47, ?48, ?49, ?50)
             ON CONFLICT(id) DO UPDATE SET title=excluded.title, type_key=excluded.type_key, start_at=excluded.start_at,
              end_at=excluded.end_at, all_day=excluded.all_day, start_date=excluded.start_date, end_date=excluded.end_date,
              location=excluded.location, address=excluded.address, link=excluded.link, notes=excluded.notes,
              briefing_json=excluded.briefing_json, status=excluded.status, requested_by=excluded.requested_by,
              decided_by=excluded.decided_by, decided_at=excluded.decided_at, decision_note=excluded.decision_note,
              staff_lead_id=excluded.staff_lead_id, travel_before_min=excluded.travel_before_min,
              travel_after_min=excluded.travel_after_min, goal_cents=excluded.goal_cents, refcode=excluded.refcode,
              form_name=excluded.form_name, call_sheet_id=excluded.call_sheet_id, private=excluded.private,
              calendar_id=excluded.calendar_id, source=excluded.source, external_id=excluded.external_id,
              etag=excluded.etag, external_updated=excluded.external_updated, html_link=excluded.html_link,
              sync_state=excluded.sync_state, sync_error=excluded.sync_error, recurring_id=excluded.recurring_id,
              read_only=excluded.read_only, updated_at=excluded.updated_at, deleted_at=excluded.deleted_at,
              request_json=excluded.request_json, approval_id=excluded.approval_id,
              briefing_ready=excluded.briefing_ready, seen_at=excluded.seen_at, source_url=excluded.source_url,
              key_kind=excluded.key_kind, owner_id=excluded.owner_id, reminder_minutes=excluded.reminder_minutes,
              busy=excluded.busy, updated_by=excluded.updated_by"
        ),
        params![
            e.id, e.title, e.type_key, e.start_at, e.end_at, e.all_day as i64, e.start_date, e.end_date, e.location,
            e.address, e.link, e.notes, serde_json::to_string(&e.briefing)?, e.status, e.requested_by, e.decided_by,
            e.decided_at, e.decision_note, e.staff_lead_id, e.travel_before_min, e.travel_after_min, e.goal_cents,
            e.refcode, e.form_name, e.call_sheet_id, e.private as i64, e.calendar_id, e.source, e.external_id, e.etag,
            e.external_updated, e.html_link, e.sync_state, e.sync_error, e.recurring_id, e.read_only as i64,
            e.created_by, e.created_at, e.updated_at, e.deleted_at,
            e.request.as_ref().map(serde_json::to_string).transpose()?, e.approval_id, e.briefing_ready as i64,
            e.seen_at, e.source_url, e.key_kind, e.owner_id, e.reminder_minutes, e.busy as i64, e.updated_by
        ],
    )?;
    Ok(())
}

/// Adds a line to an event's history.
pub fn note_change(c: &Connection, event_id: &str, by: Option<&User>, source: &str, summary: &str) -> Result<()> {
    c.execute(
        "INSERT INTO sch_changes (id, event_id, at, by_id, by_name, source, summary) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![
            ids::new_id("sch"),
            event_id,
            time::now(),
            by.map(|u| u.id.clone()),
            by.map(|u| u.name.clone()),
            source,
            summary
        ],
    )?;
    Ok(())
}

// ------------------------------------------------------------------------------------------------------------
// Who sees what

/// The candidate, owners and admins see private events in full; everyone else sees "Busy".
pub fn sees_private(user: &User) -> bool {
    matches!(user.role, Role::Owner | Role::Admin | Role::Candidate)
}

/// May this person change this event at all?
pub fn may_edit(user: &User, e: &EventRow) -> bool {
    user.can(Perm::EditSchedule) && !e.read_only && !e.busy && (!e.private || sees_private(user))
}

/// Known briefing fields, in the order the candidate reads them (research 4.4).
pub const BRIEFING_KEYS: &[&str] = &[
    "purpose", "why", "run_of_show", "attendees", "your_part", "talking_points", "ask", "press", "attire", "bring",
    "contacts", "after",
];

/// Briefing fields that can name donors or carry phone numbers: hidden from people without ViewDonors.
const DONOR_KEYS: &[&str] = &["attendees", "contacts"];

/// Keeps only known fields, trimmed and capped; returns plain text only.
pub fn clean_briefing(v: &Value) -> Result<Value> {
    let mut out = serde_json::Map::new();
    let Some(obj) = v.as_object() else {
        return Ok(json!({}));
    };
    for (k, val) in obj {
        if !BRIEFING_KEYS.contains(&k.as_str()) {
            continue;
        }
        let s = match val {
            Value::String(s) => s.trim().to_string(),
            Value::Null => continue,
            _ => return Err(invalid(format!("Please write the briefing's {} as plain text.", k.replace('_', " ")))),
        };
        if s.chars().count() > 5000 {
            return Err(invalid("A briefing section can be at most 5,000 characters."));
        }
        if !s.is_empty() {
            out.insert(k.clone(), Value::String(s));
        }
    }
    Ok(Value::Object(out))
}

/// A directions link for a place (the address when there is one).
pub fn map_url(e: &EventRow) -> Option<String> {
    let place = e.address.as_deref().filter(|s| !s.trim().is_empty()).or(e.location.as_deref().filter(|s| !s.trim().is_empty()))?;
    Some(format!("https://www.google.com/maps/search/?api=1&query={}", urlencoding::encode(place.trim())))
}

/// When to leave: start - drive time - arrive early (none for all-day events or without a drive time).
pub fn leave_by(e: &EventRow, s: &SchedSettings) -> Option<DateTime<Utc>> {
    if e.all_day || e.travel_before_min <= 0 {
        return None;
    }
    let start = time::parse(&e.start_at)?;
    let early = if e.type_key == "forum" { s.arrive_early_min.max(30) } else { s.arrive_early_min };
    Some(start - Duration::minutes(e.travel_before_min + early.max(0)))
}

fn local_hm(s: &str, tz: Tz) -> Option<String> {
    time::parse(s).map(|d| d.with_timezone(&tz).format("%H:%M").to_string())
}

/// Context the view needs: type labels, people's names, calendar names.
#[derive(Default, Clone)]
pub struct Ctx {
    pub types: std::collections::HashMap<String, (String, String, i64)>,
    pub people: std::collections::HashMap<String, String>,
    pub calendars: std::collections::HashMap<String, (String, String, Option<String>)>,
}

pub fn ctx(c: &Connection) -> Result<Ctx> {
    let mut out = Ctx::default();
    let mut st = c.prepare("SELECT key, label, tone, default_minutes FROM sch_event_types")?;
    let mut q = st.query([])?;
    while let Some(r) = q.next()? {
        out.types.insert(r.get(0)?, (r.get(1)?, r.get(2)?, r.get(3)?));
    }
    let mut st = c.prepare("SELECT id, name FROM users")?;
    let mut q = st.query([])?;
    while let Some(r) = q.next()? {
        out.people.insert(r.get(0)?, r.get(1)?);
    }
    let mut st = c.prepare("SELECT id, name, provider, tone FROM sch_calendars")?;
    let mut q = st.query([])?;
    while let Some(r) = q.next()? {
        out.calendars.insert(r.get(0)?, (r.get(1)?, r.get(2)?, r.get(3)?));
    }
    Ok(out)
}

/// The event as this person may see it.
pub fn view(e: &EventRow, user: &User, cx: &Ctx, s: &SchedSettings, tz: Tz) -> Value {
    let hidden = e.private && !sees_private(user);
    let (type_label, tone, _) = cx
        .types
        .get(&e.type_key)
        .cloned()
        .unwrap_or_else(|| ("Other".into(), "sage".into(), 60));
    let cal = e.calendar_id.as_ref().and_then(|id| cx.calendars.get(id));
    let mut briefing = e.briefing.clone();
    if !user.can(Perm::ViewDonors) {
        if let Some(o) = briefing.as_object_mut() {
            for k in DONOR_KEYS {
                o.remove(*k);
            }
        }
    }
    let leave = leave_by(e, s).map(time::fmt);
    let mut v = json!({
        "id": e.id,
        "title": if hidden { "Busy".to_string() } else { e.title.clone() },
        "type_key": if hidden { "personal".to_string() } else { e.type_key.clone() },
        "type_label": if hidden { "Private".to_string() } else { type_label },
        "tone": if hidden { "slate".to_string() } else { cal.and_then(|c| c.2.clone()).filter(|_| e.source != "hq").unwrap_or(tone) },
        "status": e.status,
        "start_at": e.start_at,
        "end_at": e.end_at,
        "all_day": e.all_day,
        "start_date": e.start_date,
        "end_date": e.end_date,
        "start_time": if e.all_day { None } else { local_hm(&e.start_at, tz) },
        "end_time": if e.all_day { None } else { local_hm(&e.end_at, tz) },
        "travel_before_min": e.travel_before_min,
        "travel_after_min": e.travel_after_min,
        "leave_by": leave,
        "private": e.private,
        "busy": e.busy,
        "hidden": hidden,
        "calendar_id": e.calendar_id,
        "calendar_name": cal.map(|c| c.0.clone()),
        "source": e.source,
        "read_only": e.read_only || e.busy,
        "sync_state": e.sync_state,
        "html_link": if hidden { None } else { e.html_link.clone() },
        "recurring": e.recurring_id.is_some(),
        "can_edit": may_edit(user, e),
        "created_at": e.created_at,
        "updated_at": e.updated_at,
        "deleted_at": e.deleted_at,
    });
    if hidden {
        return v;
    }
    let o = v.as_object_mut().expect("object");
    o.insert("location".into(), json!(e.location));
    o.insert("address".into(), json!(e.address));
    o.insert("map_url".into(), json!(map_url(e)));
    o.insert("link".into(), json!(e.link));
    o.insert("notes".into(), json!(e.notes));
    o.insert("briefing".into(), briefing);
    o.insert("briefing_ready".into(), json!(e.briefing_ready));
    o.insert("seen_at".into(), json!(e.seen_at));
    o.insert("staff_lead_id".into(), json!(e.staff_lead_id));
    o.insert("staff_lead_name".into(), json!(e.staff_lead_id.as_ref().and_then(|id| cx.people.get(id))));
    o.insert("goal_cents".into(), json!(e.goal_cents));
    o.insert("refcode".into(), json!(e.refcode));
    o.insert("form_name".into(), json!(e.form_name));
    o.insert("call_sheet_id".into(), json!(e.call_sheet_id));
    o.insert("source_url".into(), json!(e.source_url));
    o.insert("key_kind".into(), json!(e.key_kind));
    o.insert("owner_id".into(), json!(e.owner_id));
    o.insert("owner_name".into(), json!(e.owner_id.as_ref().and_then(|id| cx.people.get(id))));
    o.insert("reminder_minutes".into(), json!(e.reminder_minutes));
    o.insert("sync_error".into(), json!(e.sync_error));
    o.insert("created_by".into(), json!(e.created_by));
    o.insert("created_by_name".into(), json!(e.created_by.as_ref().and_then(|id| cx.people.get(id))));
    o.insert("requested_by".into(), json!(e.requested_by));
    o.insert("requested_by_name".into(), json!(e.requested_by.as_ref().and_then(|id| cx.people.get(id))));
    o.insert("decided_by_name".into(), json!(e.decided_by.as_ref().and_then(|id| cx.people.get(id))));
    o.insert("decided_at".into(), json!(e.decided_at));
    o.insert("decision_note".into(), json!(e.decision_note));
    o.insert("approval_id".into(), json!(e.approval_id));
    let mut req = e.request.clone();
    if let (Some(r), false) = (req.as_mut(), user.can(Perm::ViewDonors)) {
        // The requester's phone and email are contact details: hidden from viewers.
        if let Some(o) = r.as_object_mut() {
            o.remove("contact_email");
            o.remove("contact_phone");
        }
    }
    o.insert("request".into(), req.unwrap_or(Value::Null));
    v
}

// ------------------------------------------------------------------------------------------------------------
// Warnings: overlaps, drive time, long days (warn, never block)

#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct Warning {
    pub event_id: String,
    /// bad | warn
    pub level: &'static str,
    pub kind: &'static str,
    pub message: String,
}

fn types_without_travel(k: &str) -> bool {
    matches!(k, "call_time" | "staff" | "prep" | "personal" | "deadline" | "travel")
}

/// Warnings for a set of events (any days). Titles of events this person cannot see read "Busy".
pub fn warnings(events: &[EventRow], user: &User) -> Vec<Warning> {
    let mut out = Vec::new();
    let mut timed: Vec<(&EventRow, DateTime<Utc>, DateTime<Utc>)> = events
        .iter()
        .filter(|e| !e.all_day && e.deleted_at.is_none() && matches!(e.status.as_str(), "confirmed" | "tentative"))
        .filter_map(|e| Some((e, time::parse(&e.start_at)?, time::parse(&e.end_at)?)))
        .collect();
    timed.sort_by_key(|t| (t.1, t.2));
    let name = |e: &EventRow| if e.private && !sees_private(user) { "a private event".to_string() } else { format!("\u{201c}{}\u{201d}", e.title) };
    for (i, (a, a_s, a_e)) in timed.iter().enumerate() {
        for (b, b_s, b_e) in timed.iter().skip(i + 1) {
            if b_s >= a_e {
                break;
            }
            if a_s < b_e && b_s < a_e {
                let both_firm = a.status == "confirmed" && b.status == "confirmed" && !a.busy && !b.busy
                    && !matches!(a.type_key.as_str(), "call_time" | "personal")
                    && !matches!(b.type_key.as_str(), "call_time" | "personal");
                let mins = (std::cmp::min(*a_e, *b_e) - std::cmp::max(*a_s, *b_s)).num_minutes();
                let (level, kind) = if both_firm { ("bad", "overlap") } else { ("warn", "overlap_soft") };
                let what = |other: &EventRow| {
                    if other.type_key == "call_time" {
                        format!("This takes {} out of call time.", human_minutes(mins))
                    } else if other.busy {
                        format!("Overlaps a busy time ({}).", human_minutes(mins))
                    } else {
                        format!("Overlaps {} by {}.", name(other), human_minutes(mins))
                    }
                };
                out.push(Warning { event_id: b.id.clone(), level, kind, message: what(a) });
                out.push(Warning { event_id: a.id.clone(), level, kind, message: what(b) });
            }
        }
    }
    // Drive time: on the same local day, look at the previous event that ends before this one starts.
    for (i, (e, s, _)) in timed.iter().enumerate() {
        if e.busy || types_without_travel(&e.type_key) {
            continue;
        }
        let prev = timed[..i].iter().rev().find(|(p, _, pe)| pe <= s && p.start_date == e.start_date && !p.busy);
        let has_place = e.address.as_deref().is_some_and(|a| !a.trim().is_empty())
            || (e.location.as_deref().is_some_and(|a| !a.trim().is_empty()) && e.link.as_deref().map(str::is_empty).unwrap_or(true));
        if let Some((p, _, pe)) = prev {
            let gap = (*s - *pe).num_minutes();
            let same_place = p.location == e.location && p.address == e.address;
            if e.travel_before_min > 0 && gap < e.travel_before_min {
                out.push(Warning {
                    event_id: e.id.clone(),
                    level: "warn",
                    kind: "tight",
                    message: format!(
                        "Only {} after {} but the drive takes {}.",
                        human_minutes(gap),
                        name(p),
                        human_minutes(e.travel_before_min)
                    ),
                });
            } else if e.travel_before_min == 0 && has_place && !same_place {
                out.push(Warning {
                    event_id: e.id.clone(),
                    level: "warn",
                    kind: "no_drive_time",
                    message: format!("No drive time set after {}.", name(p)),
                });
            }
        } else if e.travel_before_min == 0 && e.address.as_deref().is_some_and(|a| !a.trim().is_empty()) {
            out.push(Warning {
                event_id: e.id.clone(),
                level: "warn",
                kind: "no_drive_time",
                message: "No drive time set. Add how long it takes to get there.".into(),
            });
        }
    }
    out
}

/// Day-level warnings: a day longer than 12 hours.
pub fn day_warnings(events: &[EventRow]) -> Vec<String> {
    let mut by_day: std::collections::BTreeMap<&str, (DateTime<Utc>, DateTime<Utc>)> = Default::default();
    for e in events.iter().filter(|e| !e.all_day && !e.busy && e.deleted_at.is_none() && e.status == "confirmed") {
        let (Some(s), Some(en)) = (time::parse(&e.start_at), time::parse(&e.end_at)) else { continue };
        let s = s - Duration::minutes(e.travel_before_min);
        let en = en + Duration::minutes(e.travel_after_min);
        by_day
            .entry(e.start_date.as_str())
            .and_modify(|(a, b)| {
                *a = (*a).min(s);
                *b = (*b).max(en);
            })
            .or_insert((s, en));
    }
    by_day
        .into_iter()
        .filter(|(_, (a, b))| (*b - *a).num_minutes() > 12 * 60)
        .map(|(d, (a, b))| {
            let day = chrono::NaiveDate::parse_from_str(d, "%Y-%m-%d").map(|x| x.format("%A, %b %-d").to_string()).unwrap_or_else(|_| d.to_string());
            format!("{day} is a {} day, counting drive time. That is more than 12 hours.", human_minutes((b - a).num_minutes()))
        })
        .collect()
}

pub fn human_minutes(m: i64) -> String {
    let m = m.max(0);
    match (m / 60, m % 60) {
        (0, mm) => format!("{mm} min"),
        (1, 0) => "1 hour".into(),
        (h, 0) => format!("{h} hours"),
        (h, mm) => format!("{h} h {mm} min"),
    }
}

// ------------------------------------------------------------------------------------------------------------
// Turning what a person typed into stored times

/// "10pm to 1am" runs into the next morning. "2pm to 1pm" is a mistake and stays one.
pub fn overnight(start: NaiveTime, end: NaiveTime) -> bool {
    use chrono::Timelike as _;
    end < start && start.hour() >= 12 && (end.hour() < 6 || (end.hour() == 6 && end.minute() == 0))
}

/// Local date and times to stored UTC values: `(start_at, end_at, start_date, end_date)`.
pub fn timed(date: NaiveDate, start: NaiveTime, end_date: NaiveDate, end: NaiveTime, tz: Tz) -> Result<(String, String, String, String)> {
    let s = time::local_to_utc(date, start, tz);
    let e = time::local_to_utc(end_date, end, tz);
    if e <= s {
        return Err(invalid("The end time needs to be after the start time."));
    }
    if (e - s).num_days() > 31 {
        return Err(invalid("An event can be at most 31 days long."));
    }
    let ed = (e - Duration::seconds(1)).with_timezone(&tz).date_naive();
    Ok((time::fmt(s), time::fmt(e), date.to_string(), ed.max(date).to_string()))
}

/// All-day dates (inclusive end) to stored values.
pub fn all_day(start: NaiveDate, end: NaiveDate, tz: Tz) -> Result<(String, String, String, String)> {
    if end < start {
        return Err(invalid("The last day is before the first day."));
    }
    if (end - start).num_days() > 366 {
        return Err(invalid("An all-day event can be at most a year long."));
    }
    let s = time::day_bounds_utc(start, tz).0;
    let e = time::day_bounds_utc(end, tz).1;
    Ok((time::fmt(s), time::fmt(e), start.to_string(), end.to_string()))
}

pub fn parse_hm(s: &str) -> Result<NaiveTime> {
    NaiveTime::parse_from_str(s.trim(), "%H:%M")
        .or_else(|_| NaiveTime::parse_from_str(s.trim(), "%H:%M:%S"))
        .map_err(|_| invalid("Please use a time like 14:30."))
}

/// An http(s) address a person typed, or a plain message.
pub fn clean_url(s: &str, what: &str) -> Result<Option<String>> {
    let t = s.trim();
    if t.is_empty() {
        return Ok(None);
    }
    let low = t.to_ascii_lowercase();
    if !(low.starts_with("https://") || low.starts_with("http://")) || t.len() > 2000 || t.contains(char::is_whitespace) {
        return Err(invalid(format!("Please paste the full {what} address, starting with https://.")));
    }
    Ok(Some(t.to_string()))
}

/// A trimmed piece of text with a length cap, or None when empty.
pub fn text(s: Option<&str>, max: usize, what: &str) -> Result<Option<String>> {
    match s.map(str::trim) {
        None | Some("") => Ok(None),
        Some(t) if t.chars().count() > max => Err(invalid(format!("The {what} can be at most {max} characters."))),
        Some(t) => Ok(Some(t.to_string())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn user(role: Role) -> User {
        User { id: "u".into(), email: "u@example.org".into(), name: "Sam Sample".into(), role, title: None, tone: "sky".into(), simple_view: false }
    }

    fn ev(id: &str, s: &str, e: &str, status: &str) -> EventRow {
        EventRow {
            id: id.into(),
            title: id.into(),
            type_key: "meet_greet".into(),
            start_at: s.into(),
            end_at: e.into(),
            start_date: s[..10].into(),
            end_date: e[..10].into(),
            status: status.into(),
            briefing: json!({}),
            source: "hq".into(),
            sync_state: "local".into(),
            ..Default::default()
        }
    }

    #[test]
    fn overlaps_and_drive_time() {
        let mut a = ev("a", "2027-01-05T14:00:00Z", "2027-01-05T15:00:00Z", "confirmed");
        a.location = Some("Library".into());
        let mut b = ev("b", "2027-01-05T14:30:00Z", "2027-01-05T16:00:00Z", "confirmed");
        b.address = Some("12 Main St".into());
        let mut c = ev("c", "2027-01-05T16:10:00Z", "2027-01-05T17:00:00Z", "tentative");
        c.address = Some("40 Elm St".into());
        c.travel_before_min = 25;
        let w = warnings(&[a.clone(), b.clone(), c.clone()], &user(Role::Staff));
        assert!(w.iter().any(|x| x.event_id == "a" && x.level == "bad" && x.kind == "overlap"));
        assert!(w.iter().any(|x| x.event_id == "c" && x.kind == "tight" && x.message.contains("10 min")));
        // b starts before a ends, so its "previous" is none; it has an address and no drive time.
        assert!(w.iter().any(|x| x.event_id == "b" && x.kind == "no_drive_time"));
        // A hold overlapping is only amber.
        let mut d = ev("d", "2027-01-05T16:30:00Z", "2027-01-05T17:30:00Z", "confirmed");
        d.type_key = "staff".into();
        let w = warnings(&[c, d], &user(Role::Staff));
        assert!(w.iter().all(|x| x.level == "warn"));
    }

    #[test]
    fn private_events_read_busy_for_staff() {
        let mut e = ev("p", "2027-01-05T14:00:00Z", "2027-01-05T15:00:00Z", "confirmed");
        e.private = true;
        e.title = "Doctor".into();
        e.location = Some("Clinic".into());
        let cx = Ctx::default();
        let tz: Tz = "America/New_York".parse().unwrap();
        let s = SchedSettings::default();
        let v = view(&e, &user(Role::Staff), &cx, &s, tz);
        assert_eq!(v["title"], "Busy");
        assert!(v.get("location").is_none());
        let v = view(&e, &user(Role::Candidate), &cx, &s, tz);
        assert_eq!(v["title"], "Doctor");
        assert_eq!(v["start_time"], "09:00");
    }

    #[test]
    fn viewers_never_get_donor_details_in_briefings() {
        let mut e = ev("f", "2027-01-05T23:00:00Z", "2027-01-06T01:00:00Z", "confirmed");
        e.briefing = json!({ "purpose": "Raise money", "attendees": "Pat Example, gave $2,900", "contacts": "Host 555-0100" });
        let cx = Ctx::default();
        let tz: Tz = "America/New_York".parse().unwrap();
        let v = view(&e, &user(Role::Viewer), &cx, &SchedSettings::default(), tz);
        assert_eq!(v["briefing"], json!({ "purpose": "Raise money" }));
        let v = view(&e, &user(Role::Staff), &cx, &SchedSettings::default(), tz);
        assert_eq!(v["briefing"]["attendees"], "Pat Example, gave $2,900");
    }

    #[test]
    fn times_and_leave_by() {
        let tz: Tz = "America/New_York".parse().unwrap();
        let d = NaiveDate::from_ymd_opt(2027, 1, 5).unwrap();
        let (s, e, sd, ed) = timed(d, parse_hm("18:00").unwrap(), d, parse_hm("19:30").unwrap(), tz).unwrap();
        assert_eq!((s.as_str(), e.as_str(), sd.as_str(), ed.as_str()), ("2027-01-05T23:00:00Z", "2027-01-06T00:30:00Z", "2027-01-05", "2027-01-05"));
        assert!(timed(d, parse_hm("18:00").unwrap(), d, parse_hm("17:00").unwrap(), tz).is_err());
        let mut ev = ev("x", &s, &e, "confirmed");
        ev.travel_before_min = 20;
        assert_eq!(leave_by(&ev, &SchedSettings::default()).map(time::fmt).as_deref(), Some("2027-01-05T22:30:00Z"));
        let (s, e, _, ed) = all_day(d, d, tz).unwrap();
        assert_eq!((s.as_str(), e.as_str(), ed.as_str()), ("2027-01-05T05:00:00Z", "2027-01-06T05:00:00Z", "2027-01-05"));
        assert!(clean_url("javascript:alert(1)", "source").is_err());
        assert!(clean_briefing(&json!({ "purpose": 5 })).is_err());
        assert_eq!(clean_briefing(&json!({ "purpose": " Hi ", "evil": "x" })).unwrap(), json!({ "purpose": "Hi" }));
    }
}
