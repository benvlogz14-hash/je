//! `GET /api/home/overview`: everything Home shows, computed with direct SQL over the other areas' tables.
//!
//! All money is integer cents. "Raised" is a gift's amount less anything refunded, counted on its `local_date`
//! (the campaign's own time zone). `?period=week|month|quarter|year` (month when left out) picks what the money numbers
//! add up: that period so far, next to the same stretch of the one before. The `month_*` names carry the chosen period.

use hq_core::chrono::{DateTime, Datelike, Duration as CDuration, NaiveDate, Timelike, Utc};
use hq_core::chrono_tz::Tz;
use hq_core::prelude::*;

use crate::period::{Period, PeriodQuery, Span};

/// Days of "raised per day" sent to the page (it shows 7, 30 or 90).
pub const SERIES_DAYS: i64 = 90;
/// Days in the small sparklines.
pub const TREND_DAYS: i64 = 30;

/// What the overview needs to know about the campaign (loaded outside the database closure).
#[derive(Clone, Debug, Default)]
pub struct CampaignInfo {
    pub name: String,
    pub candidate_name: String,
    pub candidate_first_name: String,
    pub office: String,
    pub election_date: Option<String>,
    pub goal_cents: i64,
    pub sample: bool,
}

pub async fn handler(State(state): State<AppState>, AuthUser(user): AuthUser, Query(q): Query<PeriodQuery>) -> Result<Json<Value>> {
    user.need(Perm::ViewMoney)?;
    let period = q.read()?;
    let c = Campaign::load(&state).await?;
    let sample: bool = state.settings.get_or("campaign.sample_data", false).await?;
    let info = CampaignInfo {
        name: c.name.clone(),
        candidate_name: c.candidate_name.clone(),
        candidate_first_name: c.candidate_first_name.clone(),
        office: c.office.clone(),
        election_date: c.election_date.clone(),
        goal_cents: c.goal_cents,
        sample,
    };
    let tz = time::tz(&state);
    let now = time::now_utc();
    let out = state.db.call(move |conn| build_for(conn, &user, now, tz, &info, period)).await?;
    Ok(Json(out))
}

fn d(s: NaiveDate) -> String {
    s.format("%Y-%m-%d").to_string()
}

fn first_of_month(day: NaiveDate) -> NaiveDate {
    NaiveDate::from_ymd_opt(day.year(), day.month(), 1).unwrap_or(day)
}

/// The same stretch of last month: from its first day to the same day number (or its last day when shorter).
pub fn last_month_span(today: NaiveDate) -> (NaiveDate, NaiveDate) {
    let this_first = first_of_month(today);
    let last_end_of_month = this_first - CDuration::days(1);
    let last_first = first_of_month(last_end_of_month);
    let day = today.day().min(last_end_of_month.day());
    let last_same = NaiveDate::from_ymd_opt(last_first.year(), last_first.month(), day).unwrap_or(last_end_of_month);
    (last_first, last_same)
}

/// (new - old) / old, or null when there is nothing to compare with.
pub fn change(new: i64, old: i64) -> Value {
    if old <= 0 {
        return Value::Null;
    }
    let f = (new - old) as f64 / old as f64;
    json!((f * 1000.0).round() / 1000.0)
}

pub fn part_of_day(hour: u32) -> &'static str {
    match hour {
        4..=11 => "morning",
        12..=16 => "afternoon",
        _ => "evening",
    }
}

pub(crate) const NET: &str = "(c.amount_cents - COALESCE(c.refund_cents, 0))";
/// A donor's identity for counting: the donor id, else the email, else the line item (one gift, one person).
pub(crate) const WHO: &str = "COALESCE(c.donor_id, LOWER(c.email), c.lineitem_id)";

pub(crate) fn sum_between(conn: &Connection, from: &str, to: &str) -> Result<(i64, i64, i64)> {
    let sql = format!(
        "SELECT COALESCE(SUM({NET}), 0), COUNT(*), COUNT(DISTINCT {WHO}) FROM ab_contributions c
         WHERE c.local_date >= ?1 AND c.local_date <= ?2 AND c.status != 'refunded'"
    );
    Ok(conn.query_row(&sql, params![from, to], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?)
}

/// The money chart for a period: one point per day, week or month so far (zeros filled in).
pub(crate) fn chart(conn: &Connection, period: Period, span: &Span) -> Result<Value> {
    let days = daily(conn, span.to, (span.to - span.from).num_days() + 1)?;
    let mut points: Vec<(NaiveDate, i64)> = Vec::new();
    for (i, (_, cents, _, _)) in days.iter().enumerate() {
        let start = period.bucket_start(span.from + CDuration::days(i as i64));
        match points.last_mut() {
            Some(p) if p.0 == start => p.1 += cents,
            _ => points.push((start, *cents)),
        }
    }
    let points: Vec<Value> = points.iter().map(|(x, y)| json!({ "x": d(*x), "y": y, "label": period.bucket_label(*x) })).collect();
    Ok(json!({ "bucket": period.bucket(), "points": points }))
}

/// Daily raised, gifts and donors for `days` days ending today (zeros filled in).
fn daily(conn: &Connection, today: NaiveDate, days: i64) -> Result<Vec<(String, i64, i64, i64)>> {
    let start = today - CDuration::days(days - 1);
    let sql = format!(
        "SELECT c.local_date, COALESCE(SUM({NET}), 0), COUNT(*), COUNT(DISTINCT {WHO}) FROM ab_contributions c
         WHERE c.local_date >= ?1 AND c.local_date <= ?2 AND c.status != 'refunded' GROUP BY c.local_date"
    );
    let mut st = conn.prepare(&sql)?;
    let mut by = std::collections::HashMap::new();
    let rows = st.query_map(params![d(start), d(today)], |r| {
        Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?, r.get::<_, i64>(2)?, r.get::<_, i64>(3)?))
    })?;
    for row in rows {
        let (day, cents, gifts, donors) = row?;
        by.insert(day, (cents, gifts, donors));
    }
    let mut out = Vec::with_capacity(days as usize);
    for i in 0..days {
        let day = d(start + CDuration::days(i));
        let (cents, gifts, donors) = by.get(&day).copied().unwrap_or((0, 0, 0));
        out.push((day, cents, gifts, donors));
    }
    Ok(out)
}

/// The monthly value of active recurring pledges as of `at` (a UTC time string), and how many there are.
fn recurring_as_of(conn: &Connection, at: &str) -> Result<(i64, i64)> {
    Ok(conn.query_row(
        "SELECT COALESCE(SUM(CASE WHEN period = 'weekly' THEN amount_cents * 52 / 12 ELSE amount_cents END), 0), COUNT(*)
         FROM ab_recurring
         WHERE started_at <= ?1 AND period IN ('monthly', 'weekly')
           AND (status = 'active' OR (cancelled_at IS NOT NULL AND cancelled_at > ?1))",
        [at],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?)
}

/// Money in the bank: the accounts' opening balances, plus money in and less money out in the ledger, plus
/// ActBlue payouts that reached the bank (gifts with a payout date, after fees and refunds).
fn bank(conn: &Connection, today: &str) -> Result<Value> {
    let opening: i64 = db::one(conn, "SELECT COALESCE(SUM(opening_cents), 0) FROM fin_accounts WHERE archived = 0", [])?;
    let accounts: i64 = db::one(conn, "SELECT COUNT(*) FROM fin_accounts", [])?;
    let (in_c, out_c, txns, txn_at): (i64, i64, i64, Option<String>) = conn.query_row(
        "SELECT COALESCE(SUM(CASE WHEN direction = 'in' AND in_kind = 0 THEN amount_cents ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN direction = 'out' AND in_kind = 0 THEN amount_cents ELSE 0 END), 0),
                COUNT(*), MAX(updated_at)
         FROM fin_transactions WHERE deleted_at IS NULL AND date <= ?1",
        [today],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
    )?;
    let (payouts, payout_at): (i64, Option<String>) = conn.query_row(
        "SELECT COALESCE(SUM(amount_cents - COALESCE(fee_cents, 0) - COALESCE(refund_cents, 0)), 0), MAX(disbursed_at)
         FROM ab_contributions WHERE disbursed_at IS NOT NULL AND substr(disbursed_at, 1, 10) <= ?1",
        [today],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    let has = accounts > 0 || txns > 0 || payout_at.is_some();
    let updated = match (txn_at, payout_at) {
        (Some(a), Some(b)) => Some(if a > b { a } else { b }),
        (a, b) => a.or(b),
    };
    Ok(json!({
        "has_data": has,
        "cash_on_hand_cents": opening + in_c - out_c + payouts,
        "updated_at": updated,
    }))
}

/// The goal Home shows: a pinned goal running today, else the one ending soonest. Falls back to the campaign's
/// overall goal (`campaign.goal_cents`, counted from the first gift) when no goal is set.
fn active_goal(conn: &Connection, today: NaiveDate, info: &CampaignInfo) -> Result<Value> {
    let t = d(today);
    let row: Option<(String, String, String, i64, String, String, Option<String>, Option<String>)> = conn
        .query_row(
            "SELECT id, name, kind, target, start_date, end_date, refcode, form_name FROM fr_goals
             WHERE start_date <= ?1 AND end_date >= ?1 ORDER BY pinned DESC, end_date ASC, created_at ASC LIMIT 1",
            [&t],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?, r.get(7)?)),
        )
        .optional()?;
    let Some((id, name, kind, target, start, end, refcode, form)) = row else {
        if info.goal_cents > 0 {
            let progress: i64 = db::one(
                conn,
                &format!("SELECT COALESCE(SUM({NET}), 0) FROM ab_contributions c WHERE c.status != 'refunded' AND c.local_date <= ?1"),
                [&t],
            )?;
            let end = info.election_date.clone();
            let days_left = end
                .as_deref()
                .and_then(|e| NaiveDate::parse_from_str(e, "%Y-%m-%d").ok())
                .map(|e| (e - today).num_days().max(0));
            let pace = days_left.filter(|n| *n > 0).map(|n| ((info.goal_cents - progress).max(0) + n - 1) / n);
            return Ok(json!({
                "id": null, "name": "Campaign goal", "kind": "amount", "target": info.goal_cents, "progress": progress,
                "start_date": null, "end_date": end, "days_left": days_left, "pace_needed_per_day": pace,
                "on_track": null, "pct": pct(progress, info.goal_cents),
            }));
        }
        return Ok(Value::Null);
    };
    let mut scope = String::new();
    let mut p: Vec<String> = vec![start.clone(), t.clone()];
    if let Some(r) = refcode.clone().filter(|s| !s.is_empty()) {
        p.push(r);
        scope.push_str(&format!(" AND c.refcode = ?{}", p.len()));
    }
    if let Some(f) = form.clone().filter(|s| !s.is_empty()) {
        p.push(f);
        scope.push_str(&format!(" AND c.form_name = ?{}", p.len()));
    }
    let base = format!("FROM ab_contributions c WHERE c.status != 'refunded' AND c.local_date >= ?1 AND c.local_date <= ?2{scope}");
    let progress: i64 = match kind.as_str() {
        "donors" => db::one(conn, &format!("SELECT COUNT(DISTINCT {WHO}) {base}"), rusqlite::params_from_iter(p.iter()))?,
        "new_donors" => db::one(
            conn,
            &format!(
                "SELECT COUNT(DISTINCT c.donor_id) {base} AND c.donor_id IN
                   (SELECT id FROM ab_donors WHERE substr(first_gift_at, 1, 10) >= ?1)"
            ),
            rusqlite::params_from_iter(p.iter()),
        )?,
        "recurring" => recurring_as_of(conn, &format!("{t}T23:59:59Z"))?.0,
        _ => db::one(conn, &format!("SELECT COALESCE(SUM({NET}), 0) {base}"), rusqlite::params_from_iter(p.iter()))?,
    };
    let s = NaiveDate::parse_from_str(&start, "%Y-%m-%d").unwrap_or(today);
    let e = NaiveDate::parse_from_str(&end, "%Y-%m-%d").unwrap_or(today);
    let total_days = ((e - s).num_days() + 1).max(1);
    let elapsed = ((today - s).num_days() + 1).clamp(0, total_days);
    let days_left = (e - today).num_days().max(0) + 1; // today counts
    let remaining = (target - progress).max(0);
    let pace = (remaining + days_left - 1) / days_left;
    let expected = target as f64 * elapsed as f64 / total_days as f64;
    Ok(json!({
        "id": id, "name": name, "kind": kind, "target": target, "progress": progress, "start_date": start,
        "end_date": end, "days_left": days_left, "pace_needed_per_day": pace,
        "on_track": progress as f64 >= expected, "pct": pct(progress, target),
        "refcode": refcode, "form_name": form,
    }))
}

fn pct(a: i64, b: i64) -> Value {
    if b <= 0 {
        return Value::Null;
    }
    json!(((a as f64 / b as f64) * 1000.0).round() / 1000.0)
}

fn channel_label(ch: &str) -> &'static str {
    match ch {
        "instagram" => "Instagram",
        "facebook" => "Facebook",
        "email" => "Email",
        "sms" => "Text",
        "mail" => "Mail",
        "event" => "Events",
        "door" => "Door knocking",
        "ads" => "Ads",
        "web" => "Website",
        "none" => "No ref code",
        _ => "Other",
    }
}

/// The stretch's money by ref code (the top six plus "other"), and the same money by channel.
pub(crate) fn sources(conn: &Connection, from: &str, to: &str) -> Result<(Vec<Value>, Vec<Value>)> {
    let sql = format!(
        "SELECT COALESCE(NULLIF(TRIM(c.refcode), ''), '') AS code, MAX(r.label), MAX(r.channel),
                COALESCE(SUM({NET}), 0) AS cents, COUNT(*)
         FROM ab_contributions c LEFT JOIN fr_refcodes r ON r.code = c.refcode
         WHERE c.local_date >= ?1 AND c.local_date <= ?2 AND c.status != 'refunded'
         GROUP BY code ORDER BY cents DESC"
    );
    let mut st = conn.prepare(&sql)?;
    let rows: Vec<(String, Option<String>, Option<String>, i64, i64)> = st
        .query_map(params![from, to], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)))?
        .collect::<rusqlite::Result<_>>()?;
    let mut codes = Vec::new();
    let mut none: Option<(i64, i64)> = None;
    let mut other = (0i64, 0i64, 0usize);
    let mut channels: Vec<(String, i64)> = Vec::new();
    let mut add_ch = |ch: String, cents: i64| {
        if let Some(e) = channels.iter_mut().find(|(c, _)| *c == ch) {
            e.1 += cents;
        } else {
            channels.push((ch, cents));
        }
    };
    for (code, label, channel, cents, gifts) in rows {
        if code.is_empty() {
            none = Some((cents, gifts));
            add_ch("none".into(), cents);
            continue;
        }
        let ch = channel.clone().unwrap_or_else(|| guess_channel(&code).to_string());
        add_ch(ch.clone(), cents);
        if codes.len() < 6 {
            codes.push(json!({ "code": code, "label": label, "channel": ch, "cents": cents, "gifts": gifts }));
        } else {
            other.0 += cents;
            other.1 += gifts;
            other.2 += 1;
        }
    }
    if other.2 > 0 {
        codes.push(json!({ "code": null, "label": if other.2 == 1 { "1 other ref code".to_string() } else { format!("{} other ref codes", other.2) }, "channel": "other",
                           "cents": other.0, "gifts": other.1, "other": true }));
    }
    if let Some((cents, gifts)) = none {
        codes.push(json!({ "code": "", "label": "No ref code", "channel": "none", "cents": cents, "gifts": gifts, "other": true }));
    }
    channels.sort_by(|a, b| b.1.cmp(&a.1));
    let ch = channels
        .into_iter()
        .filter(|(_, c)| *c > 0)
        .map(|(k, c)| json!({ "channel": k, "label": channel_label(&k), "cents": c }))
        .collect();
    Ok((codes, ch))
}

/// A best guess at the channel from a ref code nobody has described yet (ig_bio, email_dec12, sms_launch...).
pub fn guess_channel(code: &str) -> &'static str {
    let c = code.to_ascii_lowercase();
    let starts = |p: &[&str]| p.iter().any(|x| c.starts_with(x));
    if starts(&["ig", "insta", "dm"]) {
        "instagram"
    } else if starts(&["fb", "facebook", "messenger"]) {
        "facebook"
    } else if starts(&["email", "em_", "newsletter"]) {
        "email"
    } else if starts(&["sms", "text"]) {
        "sms"
    } else if starts(&["door", "canvass", "qr"]) {
        "door"
    } else if starts(&["event", "evt"]) {
        "event"
    } else if starts(&["ad", "ads_"]) {
        "ads"
    } else if starts(&["mail"]) {
        "mail"
    } else if starts(&["web", "site"]) {
        "web"
    } else {
        "other"
    }
}

fn latest(conn: &Connection, show_names: bool) -> Result<Vec<Value>> {
    let mut st = conn.prepare(
        "SELECT lineitem_id, first_name, last_name, amount_cents, recurring, refcode, form_name, state, paid_at, donor_id,
                recurrence_number, status
         FROM ab_contributions ORDER BY paid_at DESC, lineitem_id DESC LIMIT 8",
    )?;
    let rows = st.query_map([], |r| {
        let first: Option<String> = r.get(1)?;
        let last: Option<String> = r.get(2)?;
        Ok((r.get::<_, String>(0)?, first, last, r.get::<_, i64>(3)?, r.get::<_, i64>(4)?, r.get::<_, Option<String>>(5)?,
            r.get::<_, Option<String>>(6)?, r.get::<_, Option<String>>(7)?, r.get::<_, String>(8)?, r.get::<_, Option<String>>(9)?,
            r.get::<_, Option<i64>>(10)?, r.get::<_, String>(11)?))
    })?;
    let mut out = Vec::new();
    for row in rows {
        let (id, first, last, cents, recurring, refcode, form, state, paid_at, donor_id, n, status) = row?;
        let name = if show_names {
            let f = first.unwrap_or_default();
            let l = last.unwrap_or_default();
            let initial = l.chars().next().map(|c| format!(" {}.", c.to_uppercase())).unwrap_or_default();
            let n = format!("{}{}", f.trim(), initial).trim().to_string();
            Value::from(if n.is_empty() { "A donor".to_string() } else { n })
        } else {
            Value::Null
        };
        out.push(json!({
            "lineitem_id": id, "name": name, "amount_cents": cents, "recurring": recurring != 0,
            "recurrence_number": n, "refcode": refcode, "form_name": form, "state": state, "paid_at": paid_at,
            "donor_id": if show_names { donor_id.map(Value::from).unwrap_or(Value::Null) } else { Value::Null },
            "status": status,
        }));
    }
    Ok(out)
}

fn may_see_private(user: &User) -> bool {
    matches!(user.role, Role::Owner | Role::Admin | Role::Candidate)
}

/// An event put on the schedule from a pledge, a call sheet or a conversation has that person's name in its title.
/// For someone who may not see donors (or the inbox), the plain words to show instead. `None`: show it as it is.
/// (Without the schedule module's `ref_type` column nothing was pushed, so nothing is hidden.)
pub(crate) fn masked_title(conn: &Connection, id: &str, user: &User) -> Option<&'static str> {
    let kind: Option<String> = conn
        .query_row("SELECT ref_type FROM sch_events WHERE id = ?1", [id], |r| r.get(0))
        .ok()
        .flatten();
    match kind.as_deref() {
        Some("pledge") if !user.can(Perm::ViewDonors) => Some("Call a donor about a pledge"),
        Some("call_item") if !user.can(Perm::ViewDonors) => Some("Call back a donor"),
        Some("conversation") if !user.can(Perm::ViewInbox) => Some("Follow up with a supporter"),
        _ => None,
    }
}

fn event_json(v: &mut Value, user: &User) {
    if v["private"].as_i64().unwrap_or(0) != 0 && !may_see_private(user) {
        v["title"] = Value::from("Private time");
        v["location"] = Value::Null;
        v["notes"] = Value::Null;
    }
    v.as_object_mut().map(|o| o.remove("notes"));
}

const EVENT_COLS: &str = "e.id, e.title, e.type_key, t.label AS type_label, t.tone AS type_tone, e.start_at, e.end_at,
    e.all_day, e.start_date, e.end_date, e.location, e.private, e.status, e.notes";

fn today_events(conn: &Connection, user: &User, today: &str, now: &str) -> Result<Value> {
    let mut items = db::rows(
        conn,
        &format!(
            "SELECT {EVENT_COLS} FROM sch_events e LEFT JOIN sch_event_types t ON t.key = e.type_key
             WHERE e.deleted_at IS NULL AND e.status IN ('confirmed', 'tentative')
               AND e.start_date <= ?1 AND e.end_date >= ?1
             ORDER BY e.all_day DESC, e.start_at ASC LIMIT 12"
        ),
        [today],
    )?;
    for it in items.iter_mut() {
        event_json(it, user);
        if let Some(t) = it["id"].as_str().and_then(|id| masked_title(conn, id, user)) {
            it["title"] = Value::from(t);
        }
    }
    let mut next = db::row(
        conn,
        &format!(
            "SELECT {EVENT_COLS} FROM sch_events e LEFT JOIN sch_event_types t ON t.key = e.type_key
             WHERE e.deleted_at IS NULL AND e.status IN ('confirmed', 'tentative') AND e.all_day = 0 AND e.start_at > ?1
             ORDER BY e.start_at ASC LIMIT 1"
        ),
        [now],
    )?;
    if let Some(n) = next.as_mut() {
        event_json(n, user);
        if let Some(t) = n["id"].as_str().and_then(|id| masked_title(conn, id, user)) {
            n["title"] = Value::from(t);
        }
    }
    let pending_requests: i64 = db::one(
        conn,
        "SELECT COUNT(*) FROM sch_events WHERE deleted_at IS NULL AND status = 'requested'",
        [],
    )?;
    Ok(json!({ "date": today, "items": items, "next": next, "requests": pending_requests }))
}

fn inbox(conn: &Connection, user: &User, now: DateTime<Utc>) -> Result<Value> {
    let (open, unread, mine, unassigned): (i64, i64, i64, i64) = conn.query_row(
        "SELECT COALESCE(SUM(status = 'open'), 0), COALESCE(SUM(unread > 0), 0),
                COALESCE(SUM(status = 'open' AND assigned_to = ?1), 0),
                COALESCE(SUM(status = 'open' AND assigned_to IS NULL), 0)
         FROM msg_contacts WHERE blocked_at IS NULL",
        [&user.id],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
    )?;
    let since = time::fmt(now - CDuration::days(7));
    let (auto, total): (i64, i64) = conn.query_row(
        "SELECT COALESCE(SUM(origin IN ('flow', 'ai', 'broadcast', 'sequence')), 0), COUNT(*)
         FROM msg_messages WHERE direction = 'out' AND status NOT IN ('failed', 'blocked') AND at >= ?1",
        [&since],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    let newest = db::rows(
        conn,
        "SELECT c.id, c.name, c.username, c.last_message_at, ch.kind AS channel_kind
         FROM msg_contacts c LEFT JOIN msg_channels ch ON ch.id = c.channel_id
         WHERE c.status = 'open' AND c.unread > 0 AND c.blocked_at IS NULL
         ORDER BY c.last_message_at DESC LIMIT 3",
        [],
    )?;
    Ok(json!({
        "open": open, "unread": unread, "mine": mine, "unassigned": unassigned,
        "automation_share_7d": if total > 0 { json!(((auto as f64 / total as f64) * 100.0).round() / 100.0) } else { Value::Null },
        "sent_7d": total, "newest": newest,
    }))
}

fn needs(conn: &Connection, user: &User, today: NaiveDate) -> Result<Value> {
    let mut list = Vec::new();
    let mut total = 0;
    if user.can(Perm::Approve) {
        for a in approvals::list(conn, "pending", 100)? {
            let role = a["for_role"].as_str().and_then(|r| r.parse::<Role>().ok());
            if approvals::may_decide(user, role) {
                total += 1;
                if list.len() < 5 {
                    list.push(a);
                }
            }
        }
    }
    let mut tasks = Vec::new();
    let mut tasks_total = 0i64;
    if user.can(Perm::UseTeam) {
        let soon = d(today + CDuration::days(2));
        tasks_total = conn.query_row(
            "SELECT COUNT(*) FROM tasks WHERE status != 'done' AND assignee_id = ?1 AND due_date IS NOT NULL AND due_date <= ?2",
            params![user.id, soon],
            |r| r.get(0),
        )?;
        tasks = db::rows(
            conn,
            "SELECT id, title, due_date, status, priority, ref_type, ref_id FROM tasks
             WHERE status != 'done' AND assignee_id = ?1 AND due_date IS NOT NULL AND due_date <= ?2
             ORDER BY due_date ASC, priority DESC LIMIT 5",
            params![user.id, soon],
        )?;
        let t = d(today);
        for task in tasks.iter_mut() {
            let due = task["due_date"].as_str().unwrap_or("").to_string();
            task["overdue"] = Value::from(due.as_str() < t.as_str());
            task["due_today"] = Value::from(due == t);
        }
    }
    let unassigned: Value = if user.can(Perm::ViewInbox) {
        let n: i64 = db::one(
            conn,
            "SELECT COUNT(*) FROM msg_contacts WHERE status = 'open' AND assigned_to IS NULL AND blocked_at IS NULL",
            [],
        )?;
        Value::from(n)
    } else {
        Value::Null
    };
    Ok(json!({
        "approvals": list, "approvals_total": total, "can_approve": user.can(Perm::Approve),
        "tasks": tasks, "tasks_total": tasks_total, "unassigned": unassigned,
    }))
}

/// Everything Home shows, for this month.
pub fn build(conn: &Connection, user: &User, now: DateTime<Utc>, tz: Tz, info: &CampaignInfo) -> Result<Value> {
    build_for(conn, user, now, tz, info, Period::Month)
}

/// Everything Home shows, with the money added up over `period`. `now` is a parameter so it can be tested.
pub fn build_for(conn: &Connection, user: &User, now: DateTime<Utc>, tz: Tz, info: &CampaignInfo, period: Period) -> Result<Value> {
    let local = now.with_timezone(&tz);
    let today = local.date_naive();
    let t = d(today);
    // Named for the month because that is what they are by default; they hold the chosen period's figures.
    let span = period.span(today);
    let month_from = d(span.from);
    let (lf, lt) = (span.prev_from, span.prev_to);

    let (today_cents, today_gifts, _) = sum_between(conn, &t, &t)?;
    let (month_cents, month_gifts, month_donors) = sum_between(conn, &month_from, &t)?;
    let (last_cents, last_gifts, last_donors) = sum_between(conn, &d(lf), &d(lt))?;
    let avg = if month_gifts > 0 { month_cents / month_gifts } else { 0 };
    let last_avg = if last_gifts > 0 { last_cents / last_gifts } else { 0 };
    let (rec_now, rec_count) = recurring_as_of(conn, &time::fmt(now))?;
    let (rec_then, _) = recurring_as_of(conn, &time::fmt(now - CDuration::days(30)))?;
    let all_gifts: i64 = db::one(conn, "SELECT COUNT(*) FROM ab_contributions", [])?;

    let series = daily(conn, today, SERIES_DAYS)?;
    let trend = &series[(SERIES_DAYS - TREND_DAYS) as usize..];
    let days: Vec<Value> = series.iter().map(|(x, c, g, _)| json!({ "x": x, "y": c, "gifts": g })).collect();
    let trend_raised: Vec<i64> = trend.iter().map(|r| r.1).collect();
    let trend_donors: Vec<i64> = trend.iter().map(|r| r.3).collect();
    let trend_avg: Vec<i64> = trend.iter().map(|r| if r.2 > 0 { r.1 / r.2 } else { 0 }).collect();

    let (refcodes, channels) = sources(conn, &month_from, &t)?;
    let show_names = user.can(Perm::ViewDonors);
    let days_to_election = info
        .election_date
        .as_deref()
        .and_then(|e| NaiveDate::parse_from_str(e, "%Y-%m-%d").ok())
        .map(|e| (e - today).num_days());

    let activity = if user.can(Perm::UseTeam) {
        Value::from(db::rows(
            conn,
            "SELECT id, at, actor_name, kind, summary, target_type, target_id FROM activity ORDER BY at DESC, id DESC LIMIT 8",
            [],
        )?)
    } else {
        Value::Null
    };

    Ok(json!({
        "now": time::fmt(now),
        "today": t,
        "part_of_day": part_of_day(local.hour()),
        "person": { "id": user.id, "first_name": user.first_name(), "role": user.role, "simple": user.simple_view },
        "campaign": {
            "name": info.name, "candidate_name": info.candidate_name, "candidate_first_name": info.candidate_first_name,
            "office": info.office, "election_date": info.election_date, "days_to_election": days_to_election,
            "sample": info.sample,
        },
        "money": {
            "has_data": all_gifts > 0,
            "today_cents": today_cents, "today_gifts": today_gifts,
            "month_cents": month_cents, "last_month_cents": last_cents, "month_delta": change(month_cents, last_cents),
            "month_gifts": month_gifts, "gifts_last": last_gifts, "gifts_delta": change(month_gifts, last_gifts),
            "donors": month_donors, "donors_last": last_donors, "donors_delta": change(month_donors, last_donors),
            "avg_cents": avg, "avg_last_cents": last_avg, "avg_delta": change(avg, last_avg),
            "recurring_monthly_cents": rec_now, "recurring_count": rec_count, "recurring_delta": change(rec_now, rec_then),
            "compare": { "from": d(lf), "to": d(lt) },
            "trend": { "raised": trend_raised, "donors": trend_donors, "avg": trend_avg },
        },
        "period": period.json(&span),
        "chart": chart(conn, period, &span)?,
        "bank": bank(conn, &t)?,
        "goal": active_goal(conn, today, info)?,
        "days": days,
        "refcodes": refcodes,
        "channels": channels,
        "latest": latest(conn, show_names)?,
        "needs": needs(conn, user, today)?,
        "schedule": today_events(conn, user, &t, &time::fmt(now))?,
        "inbox": if user.can(Perm::ViewInbox) { inbox(conn, user, now)? } else { Value::Null },
        "activity": activity,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn last_month_span_clamps_short_months() {
        let (a, b) = last_month_span(NaiveDate::from_ymd_opt(2027, 3, 31).unwrap());
        assert_eq!((d(a), d(b)), ("2027-02-01".to_string(), "2027-02-28".to_string()));
        let (a, b) = last_month_span(NaiveDate::from_ymd_opt(2027, 1, 15).unwrap());
        assert_eq!((d(a), d(b)), ("2026-12-01".to_string(), "2026-12-15".to_string()));
    }

    #[test]
    fn change_and_parts() {
        assert_eq!(change(118, 100), json!(0.18));
        assert_eq!(change(5, 0), Value::Null);
        assert_eq!(part_of_day(8), "morning");
        assert_eq!(part_of_day(13), "afternoon");
        assert_eq!(part_of_day(21), "evening");
        assert_eq!(part_of_day(2), "evening");
    }

    #[test]
    fn guesses_channels() {
        assert_eq!(guess_channel("ig_bio"), "instagram");
        assert_eq!(guess_channel("email_dec12"), "email");
        assert_eq!(guess_channel("sms_launch"), "sms");
        assert_eq!(guess_channel("door_qr"), "door");
        assert_eq!(guess_channel("zzz"), "other");
    }
}
