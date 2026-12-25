//! `GET /api/home/analytics?period=`: how the campaign is doing across every area, as counts only (never names).
//!
//! Each number is `{ now, before, delta }`: the period so far, the same stretch of the one before, and the change.
//! The parts that belong to other modules (doors, calls, messages, texts, emails, the audience) are `null` when that
//! module's table is not there, and the page leaves them out.

use hq_core::chrono::{DateTime, NaiveDate, Utc};
use hq_core::chrono_tz::Tz;
use hq_core::prelude::*;
use hq_fundraising::raised::{self, Entry};
use hq_outreach::filter;

use crate::overview::{change, chart, sources};
use crate::period::{Period, PeriodQuery, Span};

pub async fn handler(State(state): State<AppState>, AuthUser(user): AuthUser, Query(q): Query<PeriodQuery>) -> Result<Json<Value>> {
    user.need(Perm::ViewMoney)?;
    let period = q.read()?;
    let tz = time::tz(&state);
    let now = time::now_utc();
    Ok(Json(state.db.call(move |c| build(c, now, tz, period)).await?))
}

/// The table is there with every column we read.
fn has(c: &Connection, table: &str, cols: &[&str]) -> Result<bool> {
    for col in cols {
        let n: i64 = db::one(c, "SELECT COUNT(*) FROM pragma_table_info(?1) WHERE name = ?2", params![table, col])?;
        if n == 0 {
            return Ok(false);
        }
    }
    Ok(true)
}

fn pair(now: i64, before: i64) -> Value {
    json!({ "now": now, "before": before, "delta": change(now, before) })
}

/// The two stretches as the text the tables hold: local dates (both ends included), or UTC times (end left out).
struct Bounds {
    days: [(String, String); 2],
    times: [(String, String); 2],
}

fn bounds(s: &Span, tz: Tz) -> Bounds {
    let day = |a: NaiveDate, b: NaiveDate| (a.to_string(), b.to_string());
    let utc = |a: NaiveDate, b: NaiveDate| (time::fmt(time::day_bounds_utc(a, tz).0), time::fmt(time::day_bounds_utc(b, tz).1));
    Bounds {
        days: [day(s.from, s.to), day(s.prev_from, s.prev_to)],
        times: [utc(s.from, s.to), utc(s.prev_from, s.prev_to)],
    }
}

/// Runs one query of whole-number columns over both stretches (`?1` and `?2` are the ends) and pairs them up.
fn pairs<const N: usize>(c: &Connection, sql: &str, over: &[(String, String); 2]) -> Result<[Value; N]> {
    let mut st = c.prepare(sql)?;
    let mut run = |r: &(String, String)| -> Result<Vec<i64>> {
        Ok(st.query_row(params![r.0, r.1], |row| (0..N).map(|i| row.get::<_, i64>(i)).collect())?)
    };
    let a = run(&over[0])?;
    let b = run(&over[1])?;
    Ok(std::array::from_fn(|i| pair(a[i], b[i])))
}

/// Donors who gave in the stretch, split by whether it holds their first gift ever.
fn donors(c: &Connection, all: &[Entry], s: &Span, tz: Tz) -> Result<Value> {
    let first = raised::first_days(c, s.to, tz)?;
    let count = |f: NaiveDate, t: NaiveDate| {
        let sum = |new: bool| {
            let mine = all.iter().filter(|e| e.counts && e.day >= f && e.day <= t && first.get(&e.who).is_some_and(|x| (*x >= f) == new));
            mine.fold((std::collections::HashSet::new(), 0i64), |(mut who, cents), e| {
                who.insert(e.who.as_str());
                (who, cents + e.kept)
            })
        };
        let (new, back) = (sum(true), sum(false));
        (new.0.len() as i64, new.1, back.0.len() as i64, back.1)
    };
    let (a, b) = (count(s.from, s.to), count(s.prev_from, s.prev_to));
    Ok(json!({
        "all": pair(a.0 + a.2, b.0 + b.2), "new": pair(a.0, b.0), "returning": pair(a.2, b.2),
        "new_cents": pair(a.1, b.1), "returning_cents": pair(a.3, b.3),
    }))
}

const SIZES: [(&str, i64); 6] = [
    ("Under $25", 0),
    ("$25 to $49", 2_500),
    ("$50 to $99", 5_000),
    ("$100 to $249", 10_000),
    ("$250 to $999", 25_000),
    ("$1,000 and up", 100_000),
];

/// Gifts by size, smallest first (every size is listed, even with none).
fn sizes(these: &[&Entry]) -> Vec<Value> {
    let row = |(i, (label, low)): (usize, &(&str, i64))| {
        let high = SIZES.get(i + 1).map(|s| s.1).unwrap_or(i64::MAX);
        let mine: Vec<i64> = these.iter().filter(|e| e.counts && e.kept >= *low && e.kept < high).map(|e| e.kept).collect();
        json!({ "label": label, "gifts": mine.len(), "cents": mine.iter().sum::<i64>() })
    };
    SIZES.iter().enumerate().map(row).collect()
}

fn monthly(c: &Connection, over: &[(String, String); 2]) -> Result<Value> {
    let sql = |col: &str| {
        format!(
            "SELECT COUNT(*), COALESCE(SUM(CASE WHEN period = 'weekly' THEN amount_cents * 52 / 12 ELSE amount_cents END), 0)
             FROM ab_recurring WHERE period IN ('monthly', 'weekly') AND {col} >= ?1 AND {col} < ?2"
        )
    };
    let [started, started_cents] = pairs(c, &sql("started_at"), over)?;
    let [cancelled, cancelled_cents] = pairs(c, &sql("cancelled_at"), over)?;
    Ok(json!({ "started": started, "started_cents": started_cents, "cancelled": cancelled, "cancelled_cents": cancelled_cents }))
}

/// Doors and talks, counted the way the Field dashboard counts them (one result sent from a phone is one door).
fn doors(c: &Connection, over: &[(String, String); 2]) -> Result<Value> {
    if !has(c, "fld_knocks", &["client_id", "result", "local_date"])? {
        return Ok(Value::Null);
    }
    let [knocked, talked] = pairs(
        c,
        "SELECT COUNT(DISTINCT client_id), COUNT(DISTINCT CASE WHEN result = 'talked' THEN client_id END)
         FROM fld_knocks WHERE local_date >= ?1 AND local_date <= ?2",
        over,
    )?;
    Ok(json!({ "knocked": knocked, "talked": talked }))
}

/// Calls made and people reached, counted the way Call time counts them.
fn calls(c: &Connection, over: &[(String, String); 2]) -> Result<Value> {
    if !has(c, "fr_call_items", &["called_at", "status"])? {
        return Ok(Value::Null);
    }
    let [made, reached] = pairs(
        c,
        "SELECT COUNT(*), COALESCE(SUM(status IN ('reached', 'pledged', 'gave', 'declined')), 0) FROM fr_call_items
         WHERE called_at >= ?1 AND called_at < ?2 AND status NOT IN ('todo', 'skip')",
        over,
    )?;
    Ok(json!({ "made": made, "reached": reached }))
}

fn messages(c: &Connection, over: &[(String, String); 2]) -> Result<Value> {
    if !has(c, "msg_messages", &["direction", "status", "kind", "at"])? {
        return Ok(Value::Null);
    }
    let [came_in, sent] = pairs(
        c,
        "SELECT COALESCE(SUM(direction = 'in'), 0), COALESCE(SUM(direction = 'out' AND status NOT IN ('queued', 'failed', 'blocked')), 0)
         FROM msg_messages WHERE at >= ?1 AND at < ?2 AND kind != 'system'",
        over,
    )?;
    Ok(json!({ "in": came_in, "out": sent }))
}

/// Texts (`sms`) or emails (`email`) sent, and how far they got. A message that was opened was also delivered.
fn outreach(c: &Connection, channel: &str, over: &[(String, String); 2]) -> Result<Value> {
    if !has(c, "out_messages", &["channel", "direction", "status", "at"])? {
        return Ok(Value::Null);
    }
    // `channel` is one of our own two words, never something a person typed.
    let ch = if channel == "sms" { "sms" } else { "email" };
    let [sent, delivered, opened, replied, failed] = pairs(
        c,
        &format!(
            "SELECT COALESCE(SUM(direction = 'out' AND status IN ('sent', 'delivered', 'opened', 'clicked')), 0),
                    COALESCE(SUM(direction = 'out' AND status IN ('delivered', 'opened', 'clicked')), 0),
                    COALESCE(SUM(direction = 'out' AND status IN ('opened', 'clicked')), 0),
                    COALESCE(SUM(direction = 'in'), 0),
                    COALESCE(SUM(direction = 'out' AND status = 'failed'), 0)
             FROM out_messages WHERE channel = '{ch}' AND at >= ?1 AND at < ?2"
        ),
        over,
    )?;
    Ok(json!({ "sent": sent, "delivered": delivered, "opened": opened, "replied": replied, "failed": failed }))
}

/// Who the campaign can reach right now (not tied to the period), and the cities with the most people.
fn audience(c: &Connection) -> Result<Value> {
    let cols = ["phone", "email", "city", "state", "sms_ok", "no_sms_at", "no_email_at", "merged_into", "line_type"];
    if !has(c, "ppl_people", &cols)? {
        return Ok(Value::Null);
    }
    // Who can be reached is People's own rule (stop lists and "do not contact" too), so the two pages agree.
    let full = has(c, "out_stops", &["channel", "address"])? && has(c, "ab_donors", &["do_not_contact"])? && has(c, "msg_contacts", &["id"])?;
    let (from, can_text, can_email) = if full {
        (filter::FROM, filter::CAN_TEXT, filter::CAN_EMAIL)
    } else {
        (
            "ppl_people p",
            "COALESCE(p.phone, '') != '' AND p.sms_ok = 1 AND p.no_sms_at IS NULL AND COALESCE(p.line_type, '') NOT IN ('landline', 'tollfree')",
            "COALESCE(p.email, '') != '' AND p.no_email_at IS NULL",
        )
    };
    let (people, text, email, no_text, no_email): (i64, i64, i64, i64, i64) = c.query_row(
        &format!(
            "SELECT COUNT(*), COALESCE(SUM({can_text}), 0), COALESCE(SUM({can_email}), 0),
                    COALESCE(SUM(p.no_sms_at IS NOT NULL), 0), COALESCE(SUM(p.no_email_at IS NOT NULL), 0)
             FROM {from} WHERE p.merged_into IS NULL"
        ),
        [],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
    )?;
    let cities = db::rows(
        c,
        "SELECT MIN(TRIM(city)) AS city, MIN(UPPER(TRIM(COALESCE(state, '')))) AS state, COUNT(*) AS people FROM ppl_people
         WHERE merged_into IS NULL AND TRIM(COALESCE(city, '')) != ''
         GROUP BY LOWER(TRIM(city)), UPPER(TRIM(COALESCE(state, ''))) ORDER BY people DESC, city ASC LIMIT 5",
        [],
    )?;
    Ok(json!({
        "people": people, "can_text": text, "can_email": email,
        "opted_out_texts": no_text, "opted_out_emails": no_email, "cities": cities,
    }))
}

/// Everything on the page. `now` is a parameter so it can be tested.
pub fn build(c: &Connection, now: DateTime<Utc>, tz: Tz, period: Period) -> Result<Value> {
    let span = period.span(now.with_timezone(&tz).date_naive());
    let b = bounds(&span, tz);
    let all = raised::load(c, span.from.min(span.prev_from), span.to, tz)?;
    let (now_, was) = (raised::totals(&all, span.from, span.to), raised::totals(&all, span.prev_from, span.prev_to));
    let these: Vec<&Entry> = all.iter().filter(|e| e.day >= span.from && e.day <= span.to).collect();
    let (tags, channels) = sources(c, &these)?;
    Ok(json!({
        "period": period.json(&span),
        "compare": { "from": b.days[1].0, "to": b.days[1].1 },
        "money": {
            "raised_cents": pair(now_.raised, was.raised),
            "gifts": pair(now_.gifts, was.gifts),
            "avg_cents": pair(now_.avg, was.avg),
            "includes": raised::INCLUDES,
        },
        "chart": chart(&all, period, &span),
        "donors": donors(c, &all, &span, tz)?,
        "channels": channels,
        "tags": tags,
        "sizes": sizes(&these),
        "monthly": monthly(c, &b.times)?,
        "doors": doors(c, &b.days)?,
        "calls": calls(c, &b.times)?,
        "messages": messages(c, &b.times)?,
        "texts": outreach(c, "sms", &b.times)?,
        "emails": outreach(c, "email", &b.times)?,
        "audience": audience(c)?,
    }))
}
