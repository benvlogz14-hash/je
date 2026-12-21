//! Numbers and charts: summary, series, latest gifts, map, time patterns, forms and A/B tests, recurring.
//! Everything here needs `ViewMoney`; personal fields are blanked for anyone without `ViewDonors`.

use std::collections::{BTreeMap, HashMap};

use hq_core::chrono::{Datelike, NaiveDate, Timelike};
use hq_core::prelude::*;

use crate::{month_start, next_month, short_name, today, week_start, ymd, Range, Q, DK};

/// The summary block for one period (the keys of `GET /summary`, without `prev`).
pub fn summary_for(c: &Connection, r: &Range, tz: hq_core::chrono_tz::Tz, as_of_recurring: &str) -> Result<Value> {
    let (f, t) = (r.f(), r.t());
    let sql = format!(
        "SELECT COALESCE(SUM(amount_cents),0), COALESCE(SUM(fee_cents),0), COUNT(*), COUNT(DISTINCT {DK}),
                COALESCE(SUM(CASE WHEN amount_cents <= 20000 THEN amount_cents ELSE 0 END),0)
         FROM ab_contributions WHERE local_date BETWEEN ?1 AND ?2"
    );
    let (raised, fees, gifts, donors, small): (i64, i64, i64, i64, i64) =
        c.query_row(&sql, params![f, t], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?)))?;
    let (start, end) = time::range_bounds_utc(&f, &t, tz)?;
    let refunds: i64 = db::one(
        c,
        "SELECT COALESCE(SUM(COALESCE(refund_cents, amount_cents)),0) FROM ab_contributions
         WHERE status IN ('refunded','partially_refunded') AND COALESCE(refunded_at, paid_at) >= ?1 AND COALESCE(refunded_at, paid_at) < ?2",
        params![start, end],
    )?;
    let new_donors: i64 = db::one(
        c,
        &format!(
            "SELECT COUNT(*) FROM (SELECT {DK} AS dk, MIN(local_date) AS first FROM ab_contributions GROUP BY dk)
             WHERE first BETWEEN ?1 AND ?2"
        ),
        params![f, t],
    )?;
    let median: i64 = if gifts == 0 {
        0
    } else {
        let mid: Vec<i64> = {
            let mut st = c.prepare(
                "SELECT amount_cents FROM ab_contributions WHERE local_date BETWEEN ?1 AND ?2
                 ORDER BY amount_cents LIMIT ?3 OFFSET ?4",
            )?;
            let take = if gifts % 2 == 0 { 2 } else { 1 };
            let off = (gifts - 1) / 2;
            let v = st
                .query_map(params![f, t, take, off], |row| row.get::<_, i64>(0))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            v
        };
        if mid.is_empty() {
            0
        } else {
            mid.iter().sum::<i64>() / mid.len() as i64
        }
    };
    let recurring = recurring_monthly_as_of(c, as_of_recurring)?;
    Ok(json!({
        "raised_cents": raised,
        "net_cents": raised - fees - refunds,
        "fees_cents": fees,
        "refunds_cents": refunds,
        "gifts": gifts,
        "donors": donors,
        "new_donors": new_donors,
        "avg_cents": if gifts > 0 { raised / gifts } else { 0 },
        "median_cents": median,
        "recurring_monthly_cents": recurring,
        "small_dollar_share": if raised > 0 { small as f64 / raised as f64 } else { 0.0 },
    }))
}

/// Monthly donor income on a given UTC moment: pledges started by then and not ended by then. A weekly pledge counts
/// as amount x 52 / 12.
pub fn recurring_monthly_as_of(c: &Connection, at: &str) -> Result<i64> {
    db::one(
        c,
        "SELECT COALESCE(SUM(CASE WHEN period = 'weekly' THEN amount_cents * 52 / 12 ELSE amount_cents END),0)
         FROM ab_recurring
         WHERE started_at < ?1
           AND (status = 'active' OR (cancelled_at IS NOT NULL AND cancelled_at >= ?1))",
        params![at],
    )
}

/// `GET /api/fundraising/summary?from&to`
pub async fn summary(State(state): State<AppState>, AuthUser(user): AuthUser, Query(q): Query<HashMap<String, String>>) -> Result<Json<Value>> {
    user.need(Perm::ViewMoney)?;
    let r = Range::from_query(&Q(q), today(&state))?;
    let tz = time::tz(&state);
    let out = state
        .db
        .call(move |c| {
            let end_now = time::range_bounds_utc(&r.f(), &r.t(), tz)?.1;
            let now = time::now();
            let at = if end_now < now { end_now } else { now };
            let mut cur = summary_for(c, &r, tz, &at)?;
            let p = r.prev();
            let pat = time::range_bounds_utc(&p.f(), &p.t(), tz)?.1;
            let prev = summary_for(c, &p, tz, &pat)?;
            cur["prev"] = prev;
            cur["from"] = json!(r.f());
            cur["to"] = json!(r.t());
            Ok(cur)
        })
        .await?;
    Ok(Json(out))
}

/// The buckets for a range: days, Monday weeks or calendar months.
pub fn buckets(r: &Range, by: &str) -> Vec<NaiveDate> {
    let mut out = Vec::new();
    let mut d = match by {
        "week" => week_start(r.from),
        "month" => month_start(r.from),
        _ => r.from,
    };
    while d <= r.to && out.len() < 5000 {
        out.push(d);
        d = match by {
            "week" => d + hq_core::chrono::Duration::days(7),
            "month" => next_month(d),
            _ => d + hq_core::chrono::Duration::days(1),
        };
    }
    out
}

pub fn bucket_of(d: NaiveDate, by: &str) -> NaiveDate {
    match by {
        "week" => week_start(d),
        "month" => month_start(d),
        _ => d,
    }
}

/// `GET /api/fundraising/series?from&to&by=day|week|month&split=none|refcode|form|kind|donor_type|recurring`
pub async fn series(State(state): State<AppState>, AuthUser(user): AuthUser, Query(q): Query<HashMap<String, String>>) -> Result<Json<Value>> {
    user.need(Perm::ViewMoney)?;
    let q = Q(q);
    let r = Range::from_query(&q, today(&state))?;
    let by = match q.get("by").unwrap_or("day") {
        b @ ("day" | "week" | "month") => b.to_string(),
        _ => return Err(invalid("Please group by day, week or month.")),
    };
    let split = match q.get("split").unwrap_or("none") {
        s @ ("none" | "refcode" | "form" | "kind" | "donor_type" | "recurring") => s.to_string(),
        _ => return Err(invalid("That is not a way we can split the chart.")),
    };
    if by == "day" && r.days() > 800 {
        return Err(invalid("That is too many days for one chart. Group by week or month instead."));
    }
    let out = state.db.call(move |c| series_for(c, &r, &by, &split)).await?;
    Ok(Json(out))
}

pub fn series_for(c: &Connection, r: &Range, by: &str, split: &str) -> Result<Value> {
    let bks = buckets(r, by);
    let index: HashMap<NaiveDate, usize> = bks.iter().enumerate().map(|(i, d)| (*d, i)).collect();
    let key_sql = match split {
        "refcode" => "COALESCE(NULLIF(refcode,''),'')".to_string(),
        "form" => "COALESCE(NULLIF(form_name,''),'')".to_string(),
        "kind" => "COALESCE(kind,'contribution')".to_string(),
        "recurring" => "CASE WHEN recurring = 1 THEN 'recurring' ELSE 'one_time' END".to_string(),
        "donor_type" => format!(
            "CASE WHEN local_date = (SELECT MIN(c2.local_date) FROM ab_contributions c2 WHERE COALESCE(c2.donor_id, LOWER(c2.email), c2.lineitem_id) = {DK}) THEN 'new' ELSE 'returning' END"
        ),
        _ => "'all'".to_string(),
    };
    let sql = format!(
        "SELECT local_date, {key_sql} AS k, SUM(amount_cents), COUNT(*) FROM ab_contributions
         WHERE local_date BETWEEN ?1 AND ?2 GROUP BY local_date, k"
    );
    let mut st = c.prepare(&sql)?;
    let rows = st
        .query_map(params![r.f(), r.t()], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, i64>(2)?, row.get::<_, i64>(3)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    // Totals per key decide the order and which keys get their own line (the top six; the rest are "Everything else").
    let mut totals: HashMap<String, i64> = HashMap::new();
    for (_, k, cents, _) in &rows {
        *totals.entry(k.clone()).or_default() += cents;
    }
    let mut keys: Vec<(String, i64)> = totals.into_iter().collect();
    keys.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
    let max_lines = if matches!(split, "refcode" | "form") { 6 } else { 10 };
    let top: Vec<String> = keys.iter().take(max_lines).map(|(k, _)| k.clone()).collect();
    let has_other = keys.len() > max_lines;
    let mut order = if split == "none" { vec!["all".to_string()] } else { top.clone() };
    if has_other {
        order.push("__other".into());
    }
    let mut cents: HashMap<String, Vec<i64>> = order.iter().map(|k| (k.clone(), vec![0; bks.len()])).collect();
    let mut gifts: HashMap<String, Vec<i64>> = order.iter().map(|k| (k.clone(), vec![0; bks.len()])).collect();
    for (d, k, cts, n) in rows {
        let Ok(day) = NaiveDate::parse_from_str(&d, "%Y-%m-%d") else { continue };
        let Some(&i) = index.get(&bucket_of(day, by)) else { continue };
        let key = if top.contains(&k) || split == "none" { if split == "none" { "all".to_string() } else { k } } else { "__other".to_string() };
        if let Some(v) = cents.get_mut(&key) {
            v[i] += cts;
        }
        if let Some(v) = gifts.get_mut(&key) {
            v[i] += n;
        }
    }
    let labels = refcode_labels(c)?;
    let series: Vec<Value> = order
        .iter()
        .map(|k| {
            let label = series_label(split, k, &labels);
            json!({ "key": if k == "__other" { "other" } else { k.as_str() }, "label": label, "cents": cents[k], "gifts": gifts[k] })
        })
        .collect();
    Ok(json!({ "buckets": bks.iter().map(|d| ymd(*d)).collect::<Vec<_>>(), "series": series, "by": by, "split": split }))
}

fn series_label(split: &str, k: &str, labels: &HashMap<String, String>) -> String {
    if k == "__other" {
        return "Everything else".into();
    }
    match split {
        "none" => "Raised".into(),
        "refcode" if k.is_empty() => "No link tag".into(),
        "refcode" => labels.get(k).cloned().unwrap_or_else(|| k.to_string()),
        "form" if k.is_empty() => "Unknown page".into(),
        "kind" => match k {
            "contribution" => "Donations".into(),
            "merchandise" => "Merchandise".into(),
            "event" => "Event tickets".into(),
            other => other.to_string(),
        },
        "recurring" => if k == "recurring" { "Monthly gifts".into() } else { "One-time gifts".into() },
        "donor_type" => if k == "new" { "First-time donors".into() } else { "Gave before".into() },
        _ => k.to_string(),
    }
}

pub fn refcode_labels(c: &Connection) -> Result<HashMap<String, String>> {
    let mut st = c.prepare("SELECT code, label FROM fr_refcodes WHERE label IS NOT NULL AND label <> ''")?;
    let v = st
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
        .collect::<rusqlite::Result<HashMap<_, _>>>()?;
    Ok(v)
}

/// `GET /api/fundraising/latest?limit`
pub async fn latest(State(state): State<AppState>, AuthUser(user): AuthUser, Query(q): Query<HashMap<String, String>>) -> Result<Json<Value>> {
    user.need(Perm::ViewMoney)?;
    let q = Q(q);
    let limit = q.int("limit", "the number of gifts")?.unwrap_or(20).clamp(1, 100);
    let names = user.can(Perm::ViewDonors);
    let items = state
        .db
        .call(move |c| {
            let rows = db::rows(
                c,
                "SELECT c.lineitem_id, c.first_name, c.last_name, c.amount_cents, c.recurring, c.refcode, c.form_name,
                        c.state, c.paid_at, c.donor_id, c.status, f.label AS refcode_label
                 FROM ab_contributions c LEFT JOIN fr_refcodes f ON f.code = c.refcode
                 ORDER BY c.paid_at DESC, c.lineitem_id DESC LIMIT ?1",
                params![limit],
            )?;
            Ok(rows
                .into_iter()
                .map(|r| {
                    let first = r["first_name"].as_str();
                    let last = r["last_name"].as_str();
                    let last_initial = last.and_then(|l| l.trim().chars().next()).map(|ch| ch.to_uppercase().to_string());
                    json!({
                        "lineitem_id": r["lineitem_id"],
                        "first_name": if names { json!(first.map(|s| s.trim()).filter(|s| !s.is_empty()).unwrap_or("A donor")) } else { json!("A donor") },
                        "last_initial": if names { json!(last_initial) } else { Value::Null },
                        "name": if names { json!(short_name(first, last)) } else { json!("A donor") },
                        "donor_id": if names { r["donor_id"].clone() } else { Value::Null },
                        "amount_cents": r["amount_cents"],
                        "recurring": r["recurring"].as_i64().unwrap_or(0) == 1,
                        "refcode": r["refcode"],
                        "refcode_label": r["refcode_label"],
                        "form_name": r["form_name"],
                        "state": r["state"],
                        "paid_at": r["paid_at"],
                        "status": r["status"],
                    })
                })
                .collect::<Vec<_>>())
        })
        .await?;
    Ok(Json(json!({ "items": items, "next": null })))
}

/// `GET /api/fundraising/map?from&to`: raised and donors by state, and the top ZIP codes.
pub async fn map(State(state): State<AppState>, AuthUser(user): AuthUser, Query(q): Query<HashMap<String, String>>) -> Result<Json<Value>> {
    user.need(Perm::ViewMoney)?;
    let r = Range::from_query(&Q(q), today(&state))?;
    let home = Campaign::load(&state).await?.state.trim().to_uppercase();
    let out = state
        .db
        .call(move |c| {
            let states = db::rows(
                c,
                &format!(
                    "SELECT UPPER(TRIM(state)) AS state, SUM(amount_cents) AS raised_cents, COUNT(*) AS gifts,
                            COUNT(DISTINCT {DK}) AS donors
                     FROM ab_contributions WHERE local_date BETWEEN ?1 AND ?2 AND state IS NOT NULL AND TRIM(state) <> ''
                     GROUP BY 1 ORDER BY raised_cents DESC"
                ),
                params![r.f(), r.t()],
            )?;
            let zips = db::rows(
                c,
                &format!(
                    "SELECT SUBSTR(TRIM(zip),1,5) AS zip, MAX(UPPER(TRIM(state))) AS state, MAX(city) AS city,
                            SUM(amount_cents) AS raised_cents, COUNT(*) AS gifts, COUNT(DISTINCT {DK}) AS donors
                     FROM ab_contributions WHERE local_date BETWEEN ?1 AND ?2 AND zip IS NOT NULL AND TRIM(zip) <> ''
                     GROUP BY 1 ORDER BY raised_cents DESC LIMIT 25"
                ),
                params![r.f(), r.t()],
            )?;
            let total: i64 = states.iter().filter_map(|s| s["raised_cents"].as_i64()).sum();
            let unknown: i64 = db::one(
                c,
                "SELECT COALESCE(SUM(amount_cents),0) FROM ab_contributions
                 WHERE local_date BETWEEN ?1 AND ?2 AND (state IS NULL OR TRIM(state) = '')",
                params![r.f(), r.t()],
            )?;
            let in_home: i64 = states
                .iter()
                .filter(|s| !home.is_empty() && s["state"].as_str() == Some(home.as_str()))
                .filter_map(|s| s["raised_cents"].as_i64())
                .sum();
            Ok(json!({
                "from": r.f(), "to": r.t(),
                "states": states, "zips": zips,
                "home_state": if home.is_empty() { Value::Null } else { json!(home) },
                "home_share": if total > 0 && !home.is_empty() { json!(in_home as f64 / total as f64) } else { Value::Null },
                "unknown_cents": unknown,
            }))
        })
        .await?;
    Ok(Json(out))
}

/// The gift-size brackets ActBlue's statistics use, keeping the $200 itemisation line as a boundary.
pub const BRACKETS: [(&str, i64, i64); 8] = [
    ("Under $10", 0, 999),
    ("$10 to $24", 1_000, 2_499),
    ("$25 to $49", 2_500, 4_999),
    ("$50 to $99", 5_000, 9_999),
    ("$100 to $199", 10_000, 19_999),
    ("$200 to $499", 20_000, 49_999),
    ("$500 to $999", 50_000, 99_999),
    ("$1,000 and over", 100_000, i64::MAX),
];

/// `GET /api/fundraising/patterns?from&to`: hour by weekday, gift sizes, new versus returning by month, and where
/// first-time donors came from.
pub async fn patterns(State(state): State<AppState>, AuthUser(user): AuthUser, Query(q): Query<HashMap<String, String>>) -> Result<Json<Value>> {
    user.need(Perm::ViewMoney)?;
    let r = Range::from_query(&Q(q), today(&state))?;
    let tz = time::tz(&state);
    let out = state.db.call(move |c| patterns_for(c, &r, tz)).await?;
    Ok(Json(out))
}

pub fn patterns_for(c: &Connection, r: &Range, tz: hq_core::chrono_tz::Tz) -> Result<Value> {
    let mut heat_cents = vec![vec![0i64; 24]; 7];
    let mut heat_gifts = vec![vec![0i64; 24]; 7];
    let mut br: Vec<(i64, i64)> = vec![(0, 0); BRACKETS.len()];
    {
        let mut st = c.prepare("SELECT paid_at, amount_cents FROM ab_contributions WHERE local_date BETWEEN ?1 AND ?2")?;
        let mut rows = st.query(params![r.f(), r.t()])?;
        while let Some(row) = rows.next()? {
            let at: String = row.get(0)?;
            let cents: i64 = row.get(1)?;
            if let Some(dt) = time::parse(&at) {
                let l = dt.with_timezone(&tz);
                let wd = l.weekday().num_days_from_monday() as usize;
                let h = l.hour() as usize;
                heat_cents[wd][h] += cents;
                heat_gifts[wd][h] += 1;
            }
            if let Some(i) = BRACKETS.iter().position(|(_, lo, hi)| cents >= *lo && cents <= *hi) {
                br[i].0 += 1;
                br[i].1 += cents;
            }
        }
    }
    // New versus returning donors, per month in the range.
    let firsts_sql = format!("SELECT {DK} AS dk, MIN(local_date) AS first FROM ab_contributions GROUP BY dk");
    let mut first_of: HashMap<String, String> = HashMap::new();
    {
        let mut st = c.prepare(&firsts_sql)?;
        let rows = st.query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))?;
        for x in rows {
            let (k, f) = x?;
            first_of.insert(k, f);
        }
    }
    let mut months: BTreeMap<String, (std::collections::HashSet<String>, std::collections::HashSet<String>, i64, i64)> = BTreeMap::new();
    let mut m = month_start(r.from);
    while m <= r.to && months.len() < 400 {
        months.insert(ymd(m), Default::default());
        m = next_month(m);
    }
    {
        let mut st = c.prepare(&format!(
            "SELECT {DK} AS dk, local_date, amount_cents FROM ab_contributions WHERE local_date BETWEEN ?1 AND ?2"
        ))?;
        let rows = st.query_map(params![r.f(), r.t()], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, i64>(2)?))
        })?;
        for x in rows {
            let (k, d, cents) = x?;
            let Ok(day) = NaiveDate::parse_from_str(&d, "%Y-%m-%d") else { continue };
            let mk = ymd(month_start(day));
            let first_month = first_of.get(&k).and_then(|f| NaiveDate::parse_from_str(f, "%Y-%m-%d").ok()).map(|f| ymd(month_start(f)));
            if let Some(e) = months.get_mut(&mk) {
                if first_month.as_deref() == Some(mk.as_str()) {
                    e.0.insert(k);
                    e.2 += cents;
                } else {
                    e.1.insert(k);
                    e.3 += cents;
                }
            }
        }
    }
    let nvr: Vec<Value> = months
        .into_iter()
        .map(|(m, (n, ret, nc, rc))| json!({ "month": m, "new": n.len(), "returning": ret.len(), "new_cents": nc, "returning_cents": rc }))
        .collect();
    // Where first-time donors came from: the ref code on each new donor's very first gift.
    let sources = db::rows(
        c,
        &format!(
            "WITH firsts AS (
               SELECT {DK} AS dk, MIN(paid_at) AS first_at FROM ab_contributions GROUP BY dk
             )
             SELECT COALESCE(NULLIF(c.refcode,''),'') AS code, COALESCE(f.label, '') AS label, COALESCE(f.channel,'') AS channel,
                    COUNT(DISTINCT x.dk) AS new_donors, SUM(c.amount_cents) AS first_gift_cents
             FROM firsts x
             JOIN ab_contributions c ON COALESCE(c.donor_id, LOWER(c.email), c.lineitem_id) = x.dk AND c.paid_at = x.first_at
             LEFT JOIN fr_refcodes f ON f.code = c.refcode
             WHERE c.local_date BETWEEN ?1 AND ?2
             GROUP BY 1 ORDER BY new_donors DESC, first_gift_cents DESC LIMIT 12"
        ),
        params![r.f(), r.t()],
    )?;
    Ok(json!({
        "from": r.f(), "to": r.t(),
        "heatmap": {
            "rows": ["Mon","Tue","Wed","Thu","Fri","Sat","Sun"],
            "cols": (0..24).map(|h| hour_label(h)).collect::<Vec<_>>(),
            "cents": heat_cents, "gifts": heat_gifts,
        },
        "brackets": BRACKETS.iter().zip(br.iter()).map(|((label, lo, hi), (n, cts))| json!({
            "label": label, "min_cents": lo, "max_cents": if *hi == i64::MAX { Value::Null } else { json!(hi) }, "gifts": n, "cents": cts,
        })).collect::<Vec<_>>(),
        "new_vs_returning": nvr,
        "first_sources": sources,
    }))
}

fn hour_label(h: u32) -> String {
    match h {
        0 => "12am".into(),
        12 => "12pm".into(),
        h if h < 12 => format!("{h}am"),
        h => format!("{}pm", h - 12),
    }
}

/// `GET /api/fundraising/forms?from&to`: raised per fundraising page, and A/B test variants side by side.
pub async fn forms(State(state): State<AppState>, AuthUser(user): AuthUser, Query(q): Query<HashMap<String, String>>) -> Result<Json<Value>> {
    user.need(Perm::ViewMoney)?;
    let r = Range::from_query(&Q(q), today(&state))?;
    let out = state
        .db
        .call(move |c| {
            let forms = db::rows(
                c,
                &format!(
                    "SELECT COALESCE(NULLIF(c.form_name,''),'') AS name, MAX(f.url) AS url, MAX(f.kind) AS kind,
                            COALESCE(MAX(f.is_default),0) AS is_default,
                            SUM(c.amount_cents) AS raised_cents, COUNT(*) AS gifts, COUNT(DISTINCT {DK}) AS donors,
                            SUM(CASE WHEN c.recurring = 1 THEN 1 ELSE 0 END) AS recurring_gifts,
                            SUM(CASE WHEN c.is_mobile = 1 THEN 1 ELSE 0 END) AS mobile_gifts,
                            SUM(CASE WHEN c.is_express = 1 THEN 1 ELSE 0 END) AS express_gifts,
                            MAX(c.paid_at) AS last_gift_at
                     FROM ab_contributions c LEFT JOIN ab_forms f ON f.name = c.form_name
                     WHERE c.local_date BETWEEN ?1 AND ?2
                     GROUP BY 1 ORDER BY raised_cents DESC"
                ),
                params![r.f(), r.t()],
            )?;
            let forms: Vec<Value> = forms
                .into_iter()
                .map(|mut f| {
                    let g = f["gifts"].as_i64().unwrap_or(0);
                    let raised = f["raised_cents"].as_i64().unwrap_or(0);
                    f["avg_cents"] = json!(if g > 0 { raised / g } else { 0 });
                    f["recurring_share"] = json!(if g > 0 { f["recurring_gifts"].as_i64().unwrap_or(0) as f64 / g as f64 } else { 0.0 });
                    f["mobile_share"] = json!(if g > 0 { f["mobile_gifts"].as_i64().unwrap_or(0) as f64 / g as f64 } else { 0.0 });
                    f
                })
                .collect();
            let rows = db::rows(
                c,
                &format!(
                    "SELECT ab_test_name AS test, COALESCE(NULLIF(ab_test_variation,''),'Original') AS variation,
                            MAX(form_name) AS form_name,
                            SUM(amount_cents) AS raised_cents, COUNT(*) AS gifts, COUNT(DISTINCT {DK}) AS donors,
                            SUM(CASE WHEN recurring = 1 THEN 1 ELSE 0 END) AS recurring_gifts,
                            MIN(paid_at) AS first_at, MAX(paid_at) AS last_at
                     FROM ab_contributions
                     WHERE local_date BETWEEN ?1 AND ?2 AND ab_test_name IS NOT NULL AND TRIM(ab_test_name) <> ''
                     GROUP BY 1, 2 ORDER BY 1, 2"
                ),
                params![r.f(), r.t()],
            )?;
            let mut tests: Vec<(String, Vec<Value>)> = Vec::new();
            for mut v in rows {
                let g = v["gifts"].as_i64().unwrap_or(0);
                let raised = v["raised_cents"].as_i64().unwrap_or(0);
                v["avg_cents"] = json!(if g > 0 { raised / g } else { 0 });
                v["recurring_share"] = json!(if g > 0 { v["recurring_gifts"].as_i64().unwrap_or(0) as f64 / g as f64 } else { 0.0 });
                let name = v["test"].as_str().unwrap_or("").to_string();
                match tests.iter_mut().find(|(n, _)| *n == name) {
                    Some((_, list)) => list.push(v),
                    None => tests.push((name, vec![v])),
                }
            }
            let tests: Vec<Value> = tests
                .into_iter()
                .map(|(name, mut variants)| {
                    // The leader is the variant that raised the most per gift; ActBlue does not export page visits,
                    // so a true conversion rate is not possible here.
                    let best = variants
                        .iter()
                        .enumerate()
                        .max_by_key(|(_, v)| v["avg_cents"].as_i64().unwrap_or(0))
                        .map(|(i, _)| i);
                    let total_gifts: i64 = variants.iter().filter_map(|v| v["gifts"].as_i64()).sum();
                    for (i, v) in variants.iter_mut().enumerate() {
                        v["leader"] = json!(Some(i) == best && variants_len_gt1(total_gifts));
                    }
                    let raised: i64 = variants.iter().filter_map(|v| v["raised_cents"].as_i64()).sum();
                    json!({ "name": name, "variants": variants, "gifts": total_gifts, "raised_cents": raised,
                            "enough_data": total_gifts >= 100 })
                })
                .collect();
            Ok(json!({ "from": r.f(), "to": r.t(), "forms": forms, "tests": tests }))
        })
        .await?;
    Ok(Json(out))
}

fn variants_len_gt1(total_gifts: i64) -> bool {
    total_gifts > 0
}

/// `GET /api/fundraising/recurring`: active pledges, monthly donor income over time, new and cancelled per month,
/// churn and the average pledge. Names only for people who may see donors.
pub async fn recurring(State(state): State<AppState>, AuthUser(user): AuthUser, Query(q): Query<HashMap<String, String>>) -> Result<Json<Value>> {
    user.need(Perm::ViewMoney)?;
    let q = Q(q);
    let months_back = q.int("months", "the number of months")?.unwrap_or(12).clamp(3, 36);
    let names = user.can(Perm::ViewDonors);
    let now = today(&state);
    let tz = time::tz(&state);
    let out = state.db.call(move |c| recurring_for(c, now, tz, months_back, names)).await?;
    Ok(Json(out))
}

pub fn recurring_for(c: &Connection, now: NaiveDate, tz: hq_core::chrono_tz::Tz, months_back: i64, names: bool) -> Result<Value> {
    let rows = db::rows(
        c,
        "SELECT r.id, r.donor_id, r.started_at, r.amount_cents, r.period, r.duration, r.charges, r.last_charge_at,
                r.status, r.form_name, r.refcode, d.first_name, d.last_name, d.state
         FROM ab_recurring r LEFT JOIN ab_donors d ON d.id = r.donor_id
         WHERE r.status = 'active' ORDER BY r.amount_cents DESC, r.started_at",
        [],
    )?;
    let monthly = |amount: i64, period: &str| if period == "weekly" { amount * 52 / 12 } else { amount };
    let active: Vec<Value> = rows
        .into_iter()
        .map(|r| {
            let amount = r["amount_cents"].as_i64().unwrap_or(0);
            let period = r["period"].as_str().unwrap_or("monthly").to_string();
            json!({
                "id": r["id"], "donor_id": if names { r["donor_id"].clone() } else { Value::Null },
                "name": if names { json!(crate::full_name(r["first_name"].as_str(), r["last_name"].as_str())) } else { json!("A donor") },
                "state": r["state"],
                "amount_cents": amount, "monthly_cents": monthly(amount, &period), "period": period,
                "started_at": r["started_at"], "charges": r["charges"], "last_charge_at": r["last_charge_at"],
                "duration": r["duration"], "form_name": r["form_name"], "refcode": r["refcode"],
            })
        })
        .collect();
    let monthly_total: i64 = active.iter().filter_map(|a| a["monthly_cents"].as_i64()).sum();
    let avg = if active.is_empty() { 0 } else { monthly_total / active.len() as i64 };
    // Month by month: new, cancelled, active at the end, monthly income at the end, money from monthly gifts.
    let mut months = Vec::new();
    let mut m = month_start(now);
    for _ in 1..months_back {
        m = month_start(m.pred_opt().unwrap_or(m));
    }
    let mut churn_last = Value::Null;
    while m <= now {
        let nm = next_month(m);
        let start_utc = time::fmt(time::day_bounds_utc(m, tz).0);
        let end_utc = time::fmt(time::day_bounds_utc(nm, tz).0);
        let new: i64 = db::one(c, "SELECT COUNT(*) FROM ab_recurring WHERE started_at >= ?1 AND started_at < ?2", params![start_utc, end_utc])?;
        let cancelled: i64 = db::one(
            c,
            "SELECT COUNT(*) FROM ab_recurring WHERE cancelled_at IS NOT NULL AND cancelled_at >= ?1 AND cancelled_at < ?2",
            params![start_utc, end_utc],
        )?;
        let active_start: i64 = db::one(
            c,
            "SELECT COUNT(*) FROM ab_recurring WHERE started_at < ?1 AND (status = 'active' OR (cancelled_at IS NOT NULL AND cancelled_at >= ?1))",
            params![start_utc],
        )?;
        let end_at = if nm > now { time::now() } else { end_utc.clone() };
        let active_end: i64 = db::one(
            c,
            "SELECT COUNT(*) FROM ab_recurring WHERE started_at < ?1 AND (status = 'active' OR (cancelled_at IS NOT NULL AND cancelled_at >= ?1))",
            params![end_at],
        )?;
        let income = recurring_monthly_as_of(c, &end_at)?;
        let collected: i64 = db::one(
            c,
            "SELECT COALESCE(SUM(amount_cents),0) FROM ab_contributions WHERE recurring = 1 AND local_date >= ?1 AND local_date < ?2",
            params![ymd(m), ymd(nm)],
        )?;
        let churn = if active_start > 0 { json!(cancelled as f64 / active_start as f64) } else { Value::Null };
        // The last finished month gives the headline churn.
        if nm <= now {
            churn_last = churn.clone();
        }
        months.push(json!({
            "month": ymd(m), "new": new, "cancelled": cancelled, "active_start": active_start, "active_end": active_end,
            "monthly_cents": income, "collected_cents": collected, "churn": churn,
        }));
        m = nm;
    }
    let cancelled_recent = db::rows(
        c,
        "SELECT r.id, r.donor_id, r.amount_cents, r.period, r.cancelled_at, r.started_at, r.charges, d.first_name, d.last_name
         FROM ab_recurring r LEFT JOIN ab_donors d ON d.id = r.donor_id
         WHERE r.status IN ('cancelled','lapsed') ORDER BY COALESCE(r.cancelled_at, r.last_charge_at) DESC LIMIT 20",
        [],
    )?
    .into_iter()
    .map(|r| {
        json!({
            "id": r["id"], "donor_id": if names { r["donor_id"].clone() } else { Value::Null },
            "name": if names { json!(crate::full_name(r["first_name"].as_str(), r["last_name"].as_str())) } else { json!("A donor") },
            "amount_cents": r["amount_cents"], "period": r["period"], "cancelled_at": r["cancelled_at"],
            "started_at": r["started_at"], "charges": r["charges"],
        })
    })
    .collect::<Vec<_>>();
    Ok(json!({
        "active_count": active.len(),
        "monthly_cents": monthly_total,
        "avg_cents": avg,
        "churn_last_month": churn_last,
        "items": active,
        "months": months,
        "cancelled_recent": cancelled_recent,
    }))
}
