//! The candidate's schedule: the last three months and the next six weeks, every kind of event, with briefings,
//! call time tied to call sheets, requests waiting for a yes, key dates and a synced Google calendar.

use hq_core::chrono::{Datelike, NaiveDate, Weekday};
use hq_core::prelude::*;
use hq_core::rusqlite::ToSql;

use crate::util::*;
use crate::{Ctx, EVENT_TYPES};

const PAST_DAYS: i64 = 90;
const AHEAD_DAYS: i64 = 42;

struct E {
    title: String,
    kind: &'static str,
    day: NaiveDate,
    start: (u32, u32),
    minutes: i64,
    all_day: bool,
    location: Option<String>,
    address: Option<String>,
    link: Option<String>,
    notes: Option<String>,
    briefing: Value,
    status: &'static str,
    lead: Option<String>,
    travel: i64,
    goal: Option<i64>,
    refcode: Option<String>,
    form: Option<&'static str>,
    private: bool,
    google: bool,
    id: Option<String>,
    request: Option<Value>,
    key_kind: Option<&'static str>,
    requested_by: Option<String>,
}

fn e(title: impl Into<String>, kind: &'static str, day: NaiveDate, start: (u32, u32), minutes: i64) -> E {
    E {
        title: title.into(),
        kind,
        day,
        start,
        minutes,
        all_day: false,
        location: None,
        address: None,
        link: None,
        notes: None,
        briefing: json!({}),
        status: "confirmed",
        lead: None,
        travel: 0,
        goal: None,
        refcode: None,
        form: None,
        private: false,
        google: false,
        id: None,
        request: None,
        key_kind: None,
        requested_by: None,
    }
}

fn brief(purpose: &str, run: &str, talking: &str, ask: &str, attire: &str, extra: &[(&str, &str)]) -> Value {
    let mut m = serde_json::Map::new();
    m.insert("purpose".into(), json!(purpose));
    if !run.is_empty() {
        m.insert("run_of_show".into(), json!(run));
    }
    if !talking.is_empty() {
        m.insert("talking_points".into(), json!(talking));
    }
    if !ask.is_empty() {
        m.insert("ask".into(), json!(ask));
    }
    if !attire.is_empty() {
        m.insert("attire".into(), json!(attire));
    }
    for (k, v) in extra {
        m.insert((*k).into(), json!(v));
    }
    Value::Object(m)
}

const VENUES: &[(&str, &str)] = &[
    ("Branford field office", "120 Main Street, Branford"),
    ("Guilford Green gazebo", "Guilford Green, Guilford"),
    ("Madison Public Library", "Library Lane, Madison"),
    ("Durham Fairgrounds hall", "Main Street, Durham"),
    ("North Branford town hall", "Foxon Road, North Branford"),
    ("Killingworth community center", "Route 81, Killingworth"),
];

pub(crate) fn seed(tx: &Transaction, cx: &mut Ctx) -> Result<()> {
    let mut rng = Rng::new(0x5C4ED);
    for (i, (key, label, tone, minutes)) in EVENT_TYPES.iter().enumerate() {
        tx.execute(
            "INSERT OR IGNORE INTO sch_event_types (key, label, tone, default_minutes, sort) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![key, label, tone, minutes, i as i64],
        )?;
    }
    // Calendars: Jane's Google calendar (two-way) and a read-only town calendar link.
    let cal_created = cx.now - days(200);
    let google_id = sid(&mut rng, "cal", cal_created);
    let ical_id = sid(&mut rng, "cal", cal_created);
    ins(
        tx,
        "sch_calendars",
        &[
            ("id", &google_id),
            ("provider", &"google"),
            ("account", &"jane@janedoe.example"),
            ("external_id", &"jane.campaign.sample@group.calendar.example"),
            ("name", &"Jane's campaign calendar"),
            ("tone", &"mint"),
            ("access", &"owner"),
            ("shown", &true),
            ("write_target", &true),
            ("last_sync_at", &ts(cx.now - mins(4))),
            ("created_at", &ts(cal_created)),
        ],
    )?;
    ins(
        tx,
        "sch_calendars",
        &[
            ("id", &ical_id),
            ("provider", &"ical"),
            ("url", &"https://calendar.example/town-meetings/••••••.ics"),
            ("name", &"Branford town meetings"),
            ("tone", &"sky"),
            ("access", &"reader"),
            ("shown", &true),
            ("write_target", &false),
            ("last_sync_at", &ts(cx.now - mins(11))),
            ("created_at", &ts(cal_created)),
        ],
    )?;

    let p = &cx.people;
    let (field, digital, staff, admin) = (p.field.id.clone(), p.digital.id.clone(), p.staff.id.clone(), p.admin.id.clone());
    let mut list: Vec<E> = Vec::new();
    let first = cx.today - days(PAST_DAYS);
    let last = cx.today + days(AHEAD_DAYS);

    // Fundraisers from the plan (they line up with the gifts and the venue costs).
    for f in &cx.fundraisers {
        if f.date < first || f.date > last {
            continue;
        }
        let mut x = e(f.title.clone(), "fundraiser", f.date, (18, 0), 120);
        x.id = Some(f.id.clone());
        x.location = Some(format!("A supporter's home in {}", f.town));
        x.address = Some(format!("{} {}, {}", 10 + (f.goal_cents / 10_000) % 80, crate::names::STREETS[(f.goal_cents as usize / 1000) % crate::names::STREETS.len()], f.town));
        x.goal = Some(f.goal_cents);
        x.refcode = Some(f.refcode.clone());
        x.form = Some("jane-doe-events");
        x.lead = Some(admin.clone());
        x.travel = 25;
        x.briefing = brief(
            &format!("Raise ${} from neighbors in {} and thank the hosts.", f.goal_cents / 100, f.town),
            "6:00 doors and mingling\n6:30 host welcome\n6:40 Jane speaks (8 minutes)\n6:50 the ask, then questions\n7:30 thank the hosts, photos",
            "Fair school funding for small towns\nHolding the line on property taxes\nProtecting the marshes and the coast",
            "Riley makes the ask after Jane speaks: $250 to be a host, $100 to come in.",
            "Business casual",
            &[
                ("attendees", "About 30 neighbors, the hosts' book club and several past donors."),
                ("contacts", "Riley Chen, finance director (203) 555-0142"),
                ("bring", "Donate cards with the event QR code, sign-in sheet"),
            ],
        );
        list.push(x);
    }

    let mut d = first;
    let mut n = 0usize;
    while d <= last {
        n += 1;
        let wd = d.weekday();
        let future = d > cx.today;
        let venue = VENUES[n % VENUES.len()];
        match wd {
            Weekday::Mon => {
                let mut x = e("Monday staff meeting", "staff", d, (9, 0), 45);
                x.location = Some("Branford field office".into());
                x.lead = Some(admin.clone());
                x.briefing = brief("Weekly plan: money, doors, messages and the week's events.", "", "", "", "", &[]);
                x.google = true;
                list.push(x);
                let mut c = e("Call time", "call_time", d, (10, 0), 120);
                c.lead = Some(admin.clone());
                c.location = Some("Branford field office, back room".into());
                c.briefing = brief("Call past donors and new prospects.", "", "", "Ask past donors to give again before the deadline.", "", &[]);
                list.push(c);
            }
            Weekday::Tue => {
                let mut x = e("Phone bank", "phone_bank", d, (17, 30), 120);
                x.location = Some("Branford field office".into());
                x.lead = Some(field.clone());
                x.briefing = brief("Volunteers call voters in Guilford and Madison.", "5:30 training\n6:00 calls\n7:20 wrap-up", "", "", "", &[]);
                list.push(x);
            }
            Weekday::Wed => {
                let mut c = e("Call time", "call_time", d, (10, 0), 120);
                c.lead = Some(admin.clone());
                c.location = Some("Branford field office, back room".into());
                c.briefing = brief("Call time with Riley.", "", "", "", "", &[]);
                list.push(c);
                if n % 2 == 0 {
                    let mut x = e(format!("Coffee with neighbors at {}", venue.0), "meet_greet", d, (8, 0), 60);
                    x.location = Some(venue.0.into());
                    x.address = Some(venue.1.into());
                    x.lead = Some(field.clone());
                    x.travel = 20;
                    x.briefing = brief(
                        "Meet undecided voters over coffee.",
                        "8:00 arrive and say hello\n8:15 Jane says a few words\n8:25 questions",
                        "Schools, taxes, the coast",
                        "Ask people to take a yard sign.",
                        "Casual",
                        &[],
                    );
                    list.push(x);
                }
            }
            Weekday::Thu => {
                let mut c = e("Call time", "call_time", d, (13, 0), 90);
                c.lead = Some(admin.clone());
                c.briefing = brief("Afternoon call time.", "", "", "", "", &[]);
                list.push(c);
                let mut x = e("Phone bank", "phone_bank", d, (17, 30), 120);
                x.location = Some("Branford field office".into());
                x.lead = Some(field.clone());
                list.push(x);
                if n % 3 == 0 {
                    let mut pr = e(*rng.pick(&["Interview with the Harbor Town Courier", "Call-in show on shoreline community radio", "Podcast: Coffee and Council"]), "press", d, (11, 30), 45);
                    pr.lead = Some(digital.clone());
                    pr.briefing = brief(
                        "Get Jane's school funding plan in front of shoreline readers.",
                        "",
                        "Three points: fair funding formula, property tax relief, local control",
                        "",
                        "Blazer",
                        &[("press", "On the record. The reporter may ask about the bridge project; Jane hasn't taken a position yet.")],
                    );
                    list.push(pr);
                }
            }
            Weekday::Fri => {
                if n % 2 == 1 {
                    let mut x = e(format!("{} business walk", venue.1.rsplit(", ").next().unwrap_or("Branford")), "community", d, (11, 0), 90);
                    x.location = Some("Main Street".into());
                    x.lead = Some(field.clone());
                    x.briefing = brief("Visit small businesses on Main Street.", "", "Small business costs, parking, the new bridge", "", "Comfortable shoes", &[]);
                    list.push(x);
                }
                let mut pf = e("Dinner with family", "personal", d, (18, 30), 120);
                pf.private = true;
                pf.notes = Some("Phone off.".into());
                pf.google = true;
                list.push(pf);
            }
            Weekday::Sat => {
                let mut x = e(format!("Canvass in {}", ["Guilford", "Madison", "Branford", "North Branford", "Durham"][n % 5]), "canvass", d, (10, 0), 180);
                x.location = Some("Branford field office".into());
                x.address = Some("120 Main Street, Branford".into());
                x.lead = Some(field.clone());
                x.travel = 10;
                x.briefing = brief(
                    "Knock on doors of voters who vote in some elections but not all.",
                    "10:00 coffee and training\n10:30 out to turf\n1:00 back at the office",
                    "Introduce Jane, ask about their top issue, leave a door hanger",
                    "",
                    "Comfortable shoes, campaign T-shirt",
                    &[("bring", "Clipboards, door hangers with the QR code, water")],
                );
                list.push(x);
            }
            Weekday::Sun => {
                let mut pc = e("Week-ahead call with Riley", "staff", d, (19, 0), 30);
                pc.link = Some("https://meet.example/jane-weekly".into());
                pc.lead = Some(admin.clone());
                pc.briefing = brief("Look over the week: call time goals, events and anything that needs Jane's yes.", "", "", "", "", &[]);
                list.push(pc);
                let mut fb = e("Family brunch", "personal", d, (10, 30), 90);
                fb.private = true;
                fb.google = true;
                list.push(fb);
                if n % 4 == 0 {
                    let mut x = e(format!("Candidate forum at {}", venue.0), "forum", d, (14, 0), 90);
                    x.location = Some(venue.0.into());
                    x.address = Some(venue.1.into());
                    x.lead = Some(digital.clone());
                    x.travel = 30;
                    x.briefing = brief(
                        "League of Voters forum with both candidates.",
                        "1:30 arrive, sound check\n2:00 opening statements (2 minutes)\n2:05 questions\n3:20 closing (1 minute)",
                        "Open on the cost of living; close on the coast",
                        "",
                        "Suit",
                        &[("press", "Recorded by local cable access."), ("why", "About 150 likely voters attend.")],
                    );
                    list.push(x);
                }
            }
        }
        // Travel to Hartford days, now and then.
        if n % 17 == 5 && !matches!(wd, Weekday::Sat | Weekday::Sun) {
            let mut x = e("Drive to Hartford for the caucus lunch", "travel", d, (11, 0), 60);
            x.google = true;
            list.push(x);
        }
        if n % 23 == 11 {
            let mut x = e("Doctor's appointment", "personal", d, (8, 30), 60);
            x.private = true;
            list.push(x);
        }
        let _ = future;
        d = d.succ_opt().unwrap_or(d);
    }

    // Key dates (all day): filing deadlines and election day if it is close.
    let mut q = NaiveDate::from_ymd_opt(first.year(), 1, 15).unwrap_or(first);
    while q <= last {
        if q >= first && matches!(q.month(), 1 | 4 | 7 | 10) {
            let mut x = e(format!("{} filing deadline", ["", "January", "", "", "April", "", "", "July", "", "", "October"][q.month() as usize]), "deadline", q, (0, 0), 0);
            x.all_day = true;
            x.key_kind = Some("filing");
            x.lead = Some(admin.clone());
            x.notes = Some("Itemized report due to the state elections office by 11:59 pm.".into());
            list.push(x);
            let mut y = e("Fundraising deadline", "deadline", q - days(16), (0, 0), 0);
            y.all_day = true;
            y.key_kind = Some("report");
            y.lead = Some(admin.clone());
            y.notes = Some("End of the reporting period. Push email, texts and DMs.".into());
            if q - days(16) >= first {
                list.push(y);
            }
        }
        q = crate::fundraising::add_months_date(q, 3);
    }
    if cx.election <= last {
        let mut x = e("Election day", "deadline", cx.election, (0, 0), 0);
        x.all_day = true;
        x.key_kind = Some("election_day");
        list.push(x);
    }
    let books = NaiveDate::from_ymd_opt(cx.today.year() + 1, 1, 6).unwrap_or(cx.today);
    if books <= last {
        let mut x = e("Legislative session begins", "other", books, (0, 0), 0);
        x.all_day = true;
        x.key_kind = Some("other");
        list.push(x);
    }

    // Requests waiting for a yes (one per teammate), plus a couple already decided.
    let reqs = [
        ("Shoreline Rotary lunch", 9, (12, 0), "Shoreline Rotary", "Pat Monroe", staff.clone(), "Speak for 10 minutes about the session ahead.", "requested"),
        ("Guilford garden club talk", 16, (14, 0), "Guilford Garden Club", "Lee Fontaine", field.clone(), "Talk about protecting the marshes.", "requested"),
        ("Student newspaper interview", 4, (15, 30), "Riverside High student paper", "Sam Ortiz", digital.clone(), "Twenty minutes over video.", "requested"),
        ("Chamber of commerce breakfast", -12, (7, 30), "Shoreline Business Circle", "Dana Wells", staff.clone(), "Short remarks and questions.", "confirmed"),
        ("Bowling league fundraiser", -20, (19, 0), "Riverbend Lanes league", "Chris Hale", field.clone(), "Drop by and roll a frame.", "declined"),
    ];
    for (title, off, start, org, contact, by, what, status) in reqs {
        let mut x = e(title, if title.contains("interview") { "press" } else { "community" }, cx.today + days(off), start, 60);
        x.status = status;
        x.requested_by = Some(by);
        x.location = Some(org.into());
        x.request = Some(json!({
            "organization": org, "contact_name": contact, "contact_email": format!("{}@example.org", contact.split(' ').next().unwrap_or("hello").to_lowercase()),
            "what": what, "crowd": "About 40 people", "her_role": "Guest speaker", "flexible": "Any weekday that week"
        }));
        x.briefing = brief(what, "", "", "", "", &[]);
        list.push(x);
    }

    // Write them.
    let cols = ["request_json", "approval_id", "briefing_ready", "key_kind", "owner_id", "busy", "updated_by"];
    let extra: Vec<bool> = cols.iter().map(|c| has_col(tx, "sch_events", c).unwrap_or(false)).collect();
    let has = |name: &str| cols.iter().position(|c| *c == name).map(|i| extra[i]).unwrap_or(false);
    list.sort_by_key(|x| (x.day, x.start));
    let mut call_blocks: Vec<(String, NaiveDate)> = Vec::new();
    let mut gext = 0u32;
    let has_calls = has_table(tx, "sch_call_sessions")?;
    let mut made = [16i64, 11, 19].into_iter().cycle();
    for x in list.iter_mut() {
        let start = if x.all_day { at_local(x.day, 0, 0, cx.tz) } else { at_local(x.day, x.start.0, x.start.1, cx.tz) };
        let end = if x.all_day { at_local(x.day + days(1), 0, 0, cx.tz) } else { start + mins(x.minutes) };
        let id = x.id.clone().unwrap_or_else(|| sid(&mut rng, "evt", start));
        x.id = Some(id.clone());
        let created = (start - days(rng.range(5, 30))).min(cx.now - hours(2));
        let past = end < cx.now;
        // A few past events were cancelled; one upcoming one is still tentative.
        let mut status = x.status;
        if status == "confirmed" && past && rng.chance(0.03) && x.kind != "deadline" {
            status = "cancelled";
        }
        if status == "confirmed" && !past && x.kind == "meet_greet" && rng.chance(0.3) {
            status = "tentative";
        }
        let google = x.google || x.private || (!x.private && rng.chance(0.25) && x.request.is_none());
        let (cal, ext, sync) = if google {
            gext += 1;
            (Some(google_id.clone()), Some(format!("gcal_sample_{gext:05}")), "synced")
        } else {
            (None, None, "local")
        };
        let decided = (x.request.is_some() && status != "requested").then(|| ts(created + days(1)));
        let decided_by = decided.as_ref().map(|_| cx.people.candidate.id.clone());
        let briefing = js(&x.briefing);
        let creator = x.requested_by.clone().unwrap_or_else(|| cx.people.admin.id.clone());
        let source = if x.private && x.kind == "personal" { "google" } else { "hq" };
        let html = google.then(|| "https://calendar.google.com/calendar/event?eid=sample".to_string());
        let request = x.request.as_ref().map(js);
        let busy = false;
        let ready = !x.briefing.as_object().map(|m| m.is_empty()).unwrap_or(true);
        let (start_s, end_s, day_s, after, created_s, updated_s) =
            (ts(start), ts(end), ds(x.day), x.travel / 2, ts(created), ts(created + hours(3)));
        let mut row: Vec<(&str, &dyn ToSql)> = vec![
            ("id", &id),
            ("title", &x.title),
            ("type_key", &x.kind),
            ("start_at", &start_s),
            ("end_at", &end_s),
            ("all_day", &x.all_day),
            ("start_date", &day_s),
            ("end_date", &day_s),
            ("location", &x.location),
            ("address", &x.address),
            ("link", &x.link),
            ("notes", &x.notes),
            ("briefing_json", &briefing),
            ("status", &status),
            ("requested_by", &x.requested_by),
            ("decided_by", &decided_by),
            ("decided_at", &decided),
            ("staff_lead_id", &x.lead),
            ("travel_before_min", &x.travel),
            ("travel_after_min", &after),
            ("goal_cents", &x.goal),
            ("refcode", &x.refcode),
            ("form_name", &x.form),
            ("private", &x.private),
            ("calendar_id", &cal),
            ("source", &source),
            ("external_id", &ext),
            ("html_link", &html),
            ("sync_state", &sync),
            ("created_by", &creator),
            ("created_at", &created_s),
            ("updated_at", &updated_s),
        ];
        // Owned temporaries for the module's own columns.
        if has("request_json") {
            row.push(("request_json", &request));
        }
        if has("briefing_ready") {
            row.push(("briefing_ready", &ready));
        }
        if has("key_kind") {
            row.push(("key_kind", &x.key_kind));
        }
        if has("owner_id") && x.key_kind.is_some() {
            row.push(("owner_id", &x.lead));
        }
        if has("busy") {
            row.push(("busy", &busy));
        }
        ins(tx, "sch_events", &row)?;
        // How this week's call time went: what the team's Home shows.
        if has_calls && x.kind == "call_time" && past && status == "confirmed" && cx.now - start < days(8) {
            tx.execute(
                "INSERT INTO sch_call_sessions (id, event_id, user_id, started_at, finished_at, calls, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?4)",
                params![id.replacen("evt", "cts", 1), id, cx.people.candidate.id, ts(start + mins(4)), end_s, made.next()],
            )?;
        }
        if x.kind == "call_time" && !past && status == "confirmed" {
            call_blocks.push((id.clone(), x.day));
        }
        if status == "requested" {
            cx.requests.push((id.clone(), x.title.clone(), format!("{} at {}:{:02} {}", x.day.format("%A, %B %-d"), ((x.start.0 + 11) % 12) + 1, x.start.1, if x.start.0 >= 12 { "PM" } else { "AM" })));
        }
        if !past && matches!(x.kind, "fundraiser" | "forum") && cx.upcoming.len() < 3 && status == "confirmed" {
            cx.upcoming.push((id.clone(), x.title.clone()));
        }
    }
    // The next call time blocks get the call sheets.
    for (sheet, (event, _)) in cx.call_sheets.iter().zip(call_blocks.iter()) {
        tx.execute("UPDATE sch_events SET call_sheet_id = ?1 WHERE id = ?2", params![sheet, event])?;
        tx.execute("UPDATE fr_call_sheets SET event_id = ?1 WHERE id = ?2", params![event, sheet])?;
    }
    cx.report.events = list.len();
    Ok(())
}
