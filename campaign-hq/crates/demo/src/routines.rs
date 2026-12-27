//! The schedule's routines and automations: call time on Tuesdays and Fridays, the morning brief, the Friday finance check,
//! a repeating volunteer call, two automations (the module adds its three examples itself), and two things put on the schedule from other pages (an open pledge
//! and a to-do). Plain campaign logistics only: nothing about the candidate's positions, office or record.
//! The days of each routine are made by the schedule module itself the first time the calendar is opened.

use hq_core::chrono::{Datelike, Duration as CDuration};
use hq_core::prelude::*;

use crate::util::*;
use crate::Ctx;

pub(crate) fn seed(tx: &Transaction, cx: &mut Ctx) -> Result<()> {
    if !has_table(tx, "sch_series")? || !has_table(tx, "sch_rules")? {
        return Ok(());
    }
    let mut rng = Rng::new(0x5C4ED);
    let p = cx.people.clone();
    let made = cx.now - days(30);
    let monday = cx.today - CDuration::days(cx.today.weekday().num_days_from_monday() as i64);
    let start = ds(monday - days(14));
    let (created, updated) = (ts(made), ts(made + hours(1)));

    // (title, rule, time, minutes, type, colour, for, person, checklist, page, button, template)
    type R<'a> = (&'a str, &'a str, Option<&'a str>, i64, &'a str, &'a str, &'a str, Option<&'a str>, &'a [&'a str], Option<&'a str>, Option<&'a str>, Option<&'a str>, &'a str);
    let rows: &[R] = &[
        // Monday, Wednesday and Thursday call time is already on the calendar with its own notes (schedule.rs).
        ("Call time", "FREQ=WEEKLY;BYDAY=TU,FR", Some("10:00"), 120, "call_time", "mint", "candidate", None,
            &["Open today's call sheet", "Log every promise before the end of the block"], Some("/fundraising/calltime"), Some("Open call time"), Some("call_time"), "routine"),
        ("Morning brief", "FREQ=DAILY", Some("07:00"), 15, "staff", "sky", "candidate", None,
            &["Read today's day sheet"], Some("/schedule/day"), Some("Open the day sheet"), Some("morning_brief"), "routine"),
        ("Weekly finance check", "FREQ=WEEKLY;BYDAY=FR", Some("15:00"), 45, "staff", "sage", "person", Some("owner"),
            &["Look at this week's money in and out", "Check open promises that are past due"], Some("/finance"), Some("Open finance"), Some("finance_check"), "routine"),
        ("Volunteer check-in call", "FREQ=WEEKLY;BYDAY=TU", Some("18:30"), 30, "phone_bank", "peach", "everyone", None,
            &[], None, None, None, "event"),
    ];
    for (title, rule, time, minutes, type_key, tone, for_kind, who, checklist, route, label, template, kind) in rows.iter().copied() {
        let for_user = match who {
            Some("owner") => Some(p.owner.id.clone()),
            _ => None,
        };
        let id = sid(&mut rng, "ser", made);
        let cl = serde_json::to_string(checklist).unwrap_or_else(|_| "[]".into());
        let notes: Option<String> = (kind == "event").then(|| "A short call with the volunteer leads. Sample data.".to_string());
        ins(
            tx,
            "sch_series",
            &[
                ("id", &id),
                ("kind", &kind),
                ("title", &title),
                ("rrule", &rule),
                ("start_date", &start),
                ("start_time", &time),
                ("minutes", &minutes),
                ("type_key", &type_key),
                ("tone", &tone),
                ("notes", &notes),
                ("for_kind", &for_kind),
                ("for_user_id", &for_user),
                ("checklist_json", &cl),
                ("link_route", &route),
                ("link_label", &label),
                ("template_key", &template),
                ("created_by", &p.admin.id),
                ("created_at", &created),
                ("updated_at", &updated),
            ],
        )?;
        days_of(tx, cx, &id, title, rule, time, minutes, type_key, tone, &notes, &for_user, &p.admin.id, monday - days(14), &created)?;
    }

    // Two automations, switched on: what they would make shows under Try it now.
    let rules: &[(&str, &str, Value, &str, Value)] = &[
        (
            "Follow-up call for tagged conversations",
            "conversation_followup",
            json!({ "tag": "Follow up" }),
            "event",
            json!({ "title": "Call back {name}", "day": "next_weekday", "time": "11:00", "minutes": 15, "for": p.staff.id, "type_key": "other" }),
        ),
        (
            "To-do for every new request",
            "event_request",
            json!({}),
            "todo",
            json!({ "title": "Answer the request: {name}", "day": "today", "for": p.admin.id }),
        ),
    ];
    for (name, tk, t, ak, a) in rules {
        let id = sid(&mut rng, "srl", made);
        let (tj, aj) = (t.to_string(), a.to_string());
        ins(
            tx,
            "sch_rules",
            &[
                ("id", &id),
                ("name", name),
                ("trigger_kind", tk),
                ("trigger_json", &tj),
                ("action_kind", ak),
                ("action_json", &aj),
                ("enabled", &true),
                ("daily_cap", &10i64),
                ("since", &ts(cx.now)),
                ("created_by", &p.admin.id),
                ("created_at", &created),
                ("updated_at", &updated),
            ],
        )?;
    }
    tx.execute("DELETE FROM sch_rule_runs WHERE rule_id NOT IN (SELECT id FROM sch_rules)", [])?;

    // Put on the schedule from other pages: an open promise and a to-do, both this week.
    let day = |n: i64| ds(cx.today + days(n));
    let pledge: Option<(String, String, i64, Option<String>)> = tx
        .query_row(
            "SELECT id, name, amount_cents, donor_id FROM fr_pledges WHERE status = 'open' AND id GLOB ?1 ORDER BY due_date LIMIT 1",
            [ID_GLOB],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()?;
    let task: Option<(String, String)> = tx
        .query_row(
            "SELECT id, title FROM tasks WHERE status != 'done' AND id GLOB ?1 AND (ref_type IS NULL) ORDER BY due_date LIMIT 1",
            [ID_GLOB],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let mut pushes: Vec<(String, String, &str, String, Option<String>, &str, String, &str, i64)> = Vec::new();
    if let Some((id, name, cents, donor)) = pledge {
        let route = donor.map(|d| format!("/fundraising/donors/{d}")).unwrap_or_else(|| "/fundraising/calltime".into());
        pushes.push((format!("Call {name} about their ${} pledge", cents / 100), format!("pledge:{id}"), "pledge", id, Some(route), "Open the donor", day(1), "call_time", 15));
    }
    if let Some((id, title)) = task {
        pushes.push((title, format!("task:{id}"), "task", id, Some("/team/tasks".into()), "Open the to-do", day(2), "other", 60));
    }
    for (title, key, rt, rid, route, label, date, type_key, minutes) in pushes {
        let d = hq_core::chrono::NaiveDate::parse_from_str(&date, "%Y-%m-%d").unwrap_or(cx.today);
        let s = at_local(d, 14, 0, cx.tz);
        let e = s + mins(minutes);
        let id = sid(&mut rng, "evt", made);
        ins(
            tx,
            "sch_events",
            &[
                ("id", &id),
                ("title", &title),
                ("type_key", &type_key),
                ("start_at", &ts(s)),
                ("end_at", &ts(e)),
                ("all_day", &false),
                ("start_date", &date),
                ("end_date", &date),
                ("status", &"confirmed"),
                ("private", &false),
                ("source", &"hq"),
                ("sync_state", &"local"),
                ("travel_before_min", &0i64),
                ("travel_after_min", &0i64),
                ("ref_type", &rt),
                ("ref_id", &rid),
                ("ref_route", &route),
                ("ref_label", &label),
                ("push_key", &key),
                ("created_by", &p.staff.id),
                ("created_at", &created),
                ("updated_at", &updated),
            ],
        )?;
    }
    Ok(())
}

/// How far ahead the schedule module keeps a series' days (`hq_schedule::series::HORIZON_DAYS`). The sample makes the
/// same days itself, so the row counts are the same before and after the calendar is first opened.
const HORIZON_DAYS: i64 = 120;

/// The days of a sample series as ordinary event rows, the way the schedule module makes them (same ids, so the module
/// treats them as its own).
#[allow(clippy::too_many_arguments)]
fn days_of(
    tx: &Transaction,
    cx: &Ctx,
    series: &str,
    title: &str,
    rule: &str,
    time: Option<&str>,
    minutes: i64,
    type_key: &str,
    tone: &str,
    notes: &Option<String>,
    for_user: &Option<String>,
    by: &str,
    first: hq_core::chrono::NaiveDate,
    created: &str,
) -> Result<()> {
    use hq_core::chrono::Weekday::*;
    let on: Vec<hq_core::chrono::Weekday> = if rule.contains("FREQ=DAILY") {
        vec![Mon, Tue, Wed, Thu, Fri, Sat, Sun]
    } else {
        let by_day = rule.split(';').find_map(|p| p.strip_prefix("BYDAY=")).unwrap_or("");
        by_day
            .split(',')
            .filter_map(|d| match d {
                "MO" => Some(Mon),
                "TU" => Some(Tue),
                "WE" => Some(Wed),
                "TH" => Some(Thu),
                "FR" => Some(Fri),
                "SA" => Some(Sat),
                "SU" => Some(Sun),
                _ => None,
            })
            .collect()
    };
    let rest = series.split_once('_').map(|(_, r)| r).unwrap_or(series);
    let (h, m) = time
        .and_then(|t| t.split_once(':'))
        .and_then(|(h, m)| Some((h.parse::<u32>().ok()?, m.parse::<u32>().ok()?)))
        .unwrap_or((9, 0));
    let mut d = first;
    let last = cx.today + days(HORIZON_DAYS);
    while d <= last {
        if on.contains(&d.weekday()) {
            let start = at_local(d, h, m, cx.tz);
            let end = start + mins(minutes.max(5));
            let id = format!("sev_{}_{rest}", d.format("%Y%m%d"));
            let (start_s, end_s, day_s) = (ts(start), ts(end), ds(d));
            let end_day = ds(local_day(end, cx.tz));
            ins(
                tx,
                "sch_events",
                &[
                    ("id", &id),
                    ("title", &title),
                    ("type_key", &type_key),
                    ("start_at", &start_s),
                    ("end_at", &end_s),
                    ("all_day", &false),
                    ("start_date", &day_s),
                    ("end_date", &end_day),
                    ("notes", notes),
                    ("status", &"confirmed"),
                    ("private", &false),
                    ("source", &"hq"),
                    ("sync_state", &"local"),
                    ("travel_before_min", &0i64),
                    ("travel_after_min", &0i64),
                    ("owner_id", for_user),
                    ("series_id", &series),
                    ("occurrence_date", &day_s),
                    ("tone", &tone),
                    ("for_user_id", for_user),
                    ("created_by", &by),
                    ("updated_by", &by),
                    ("created_at", &created),
                    ("updated_at", &created),
                ],
            )?;
        }
        d += days(1);
    }
    Ok(())
}
