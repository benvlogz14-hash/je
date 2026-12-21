//! Shared pieces: the module's settings, date ranges, and the money sums every screen is built from.

use chrono::{Duration, NaiveDate};
use hq_core::chrono_tz::Tz;
use hq_core::prelude::*;

use crate::calc;

/// `finance.settings`: how the numbers are counted. Changed on Finance, Overview (owners, admins and staff).
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct FinSettings {
    /// `given`: an ActBlue gift counts the day the donor gives (minus ActBlue's fee). `paid_out`: it counts once
    /// ActBlue sends the money to the bank.
    pub actblue_basis: String,
    /// A safety cushion the forecast warns about.
    pub reserve_cents: i64,
    /// The first day of this election cycle (the $200 line and the cycle column of reports add up from here).
    pub cycle_start: String,
    /// Donors whose cycle total goes over this are listed by name on reports.
    pub itemize_cents: i64,
    /// Count ActBlue's fees as campaign spending on the report tie-out (gifts stay at the full amount).
    pub fees_as_spending: bool,
    /// Gifts of this size or more near the election need a 48-hour notice.
    pub late_gift_cents: i64,
    /// The 48-hour window starts this many days before the election.
    pub late_window_days: i64,
    /// Cash from one person above this is flagged.
    pub cash_cap_cents: i64,
}

impl Default for FinSettings {
    fn default() -> Self {
        FinSettings {
            actblue_basis: "given".into(),
            reserve_cents: 0,
            cycle_start: "2026-11-04".into(),
            itemize_cents: 20_000,
            fees_as_spending: true,
            late_gift_cents: 100_000,
            late_window_days: 20,
            cash_cap_cents: 10_000,
        }
    }
}

impl FinSettings {
    pub async fn load(state: &AppState) -> Result<FinSettings> {
        Ok(state.settings.get::<FinSettings>("finance.settings").await?.unwrap_or_default())
    }
    pub fn paid_out(&self) -> bool {
        self.actblue_basis == "paid_out"
    }
    pub fn cycle(&self) -> NaiveDate {
        NaiveDate::parse_from_str(&self.cycle_start, "%Y-%m-%d").unwrap_or(NaiveDate::from_ymd_opt(2026, 11, 4).unwrap())
    }
}

/// What the module needs to know about now: the zone, today, the election day.
#[derive(Clone, Debug)]
pub struct Now {
    pub tz: Tz,
    pub today: NaiveDate,
    pub election: Option<NaiveDate>,
}

impl Now {
    pub async fn load(state: &AppState) -> Result<Now> {
        let tz = time::tz(state);
        let today = time::parse_date(&time::today(tz))?;
        let camp = Campaign::load(state).await?;
        let election = camp.election_date.as_deref().and_then(|s| time::parse_date(s).ok());
        Ok(Now { tz, today, election })
    }
    pub fn days_to_election(&self) -> Option<i64> {
        self.election.map(|e| time::days_between(self.today, e))
    }
}

/// `?from&to` (both inclusive, campaign zone); this month when left out.
#[derive(Clone, Debug, Default, Deserialize)]
pub struct RangeQ {
    pub from: Option<String>,
    pub to: Option<String>,
}

impl RangeQ {
    pub fn resolve(&self, today: NaiveDate) -> Result<(NaiveDate, NaiveDate)> {
        let (mf, mt) = calc::month_bounds(today);
        let f = match self.from.as_deref().filter(|s| !s.trim().is_empty()) {
            Some(s) => time::parse_date(s)?,
            None => mf,
        };
        let t = match self.to.as_deref().filter(|s| !s.trim().is_empty()) {
            Some(s) => time::parse_date(s)?,
            None => mt.max(f),
        };
        if t < f {
            return Err(invalid("The end date is before the start date."));
        }
        if (t - f).num_days() > 366 * 6 {
            return Err(invalid("Please pick a shorter stretch of time (six years at most)."));
        }
        Ok((f, t))
    }
}

/// The UTC moment a local day starts, as a stored-time string.
pub fn start_utc(d: NaiveDate, tz: Tz) -> String {
    time::fmt(time::day_bounds_utc(d, tz).0)
}

/// The UTC moment after a local day ends (exclusive), as a stored-time string.
pub fn end_utc(d: NaiveDate, tz: Tz) -> String {
    time::fmt(time::day_bounds_utc(d, tz).1)
}

pub fn ds(d: NaiveDate) -> String {
    d.format("%Y-%m-%d").to_string()
}

/// ActBlue money over a stretch of days: gross, fees, refunds paid in it, and gifts.
#[derive(Clone, Debug, Default, Serialize)]
pub struct AbSums {
    pub gross_cents: i64,
    pub fees_cents: i64,
    pub refunds_cents: i64,
    pub gifts: i64,
}

/// ActBlue sums for gifts given from `f` to `t` (refunds by the day they were paid back).
pub fn ab_sums(c: &Connection, f: NaiveDate, t: NaiveDate, tz: Tz) -> Result<AbSums> {
    let (gross, fees, gifts): (i64, i64, i64) = c.query_row(
        "SELECT COALESCE(SUM(amount_cents),0), COALESCE(SUM(COALESCE(fee_cents,0)),0), COUNT(*)
         FROM ab_contributions WHERE local_date >= ?1 AND local_date <= ?2",
        params![ds(f), ds(t)],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )?;
    let refunds: i64 = db::one(
        c,
        "SELECT COALESCE(SUM(COALESCE(refund_cents, amount_cents)),0) FROM ab_contributions
         WHERE refunded_at IS NOT NULL AND refunded_at >= ?1 AND refunded_at < ?2",
        params![start_utc(f, tz), end_utc(t, tz)],
    )?;
    Ok(AbSums { gross_cents: gross, fees_cents: fees, refunds_cents: refunds, gifts })
}

/// ActBlue money that had reached the campaign by the end of day `d`, on the chosen basis.
pub fn ab_cash_through(c: &Connection, d: NaiveDate, tz: Tz, paid_out: bool) -> Result<i64> {
    let end = end_utc(d, tz);
    if paid_out {
        let got: i64 = db::one(
            c,
            "SELECT COALESCE(SUM(amount_cents - COALESCE(fee_cents,0)),0) FROM ab_contributions
             WHERE disbursed_at IS NOT NULL AND disbursed_at < ?1",
            params![end],
        )?;
        let back: i64 = db::one(
            c,
            "SELECT COALESCE(SUM(COALESCE(refund_cents, amount_cents)),0) FROM ab_contributions
             WHERE disbursed_at IS NOT NULL AND disbursed_at < ?1 AND refunded_at IS NOT NULL AND refunded_at < ?1",
            params![end],
        )?;
        Ok(got - back)
    } else {
        let got: i64 = db::one(
            c,
            "SELECT COALESCE(SUM(amount_cents - COALESCE(fee_cents,0)),0) FROM ab_contributions WHERE local_date <= ?1",
            params![ds(d)],
        )?;
        let back: i64 = db::one(
            c,
            "SELECT COALESCE(SUM(COALESCE(refund_cents, amount_cents)),0) FROM ab_contributions
             WHERE refunded_at IS NOT NULL AND refunded_at < ?1",
            params![end],
        )?;
        Ok(got - back)
    }
}

/// ActBlue gifts taken but not yet sent to the bank (only meaningful on the "when paid out" basis).
pub fn ab_on_the_way(c: &Connection) -> Result<i64> {
    db::one(
        c,
        "SELECT COALESCE(SUM(amount_cents - COALESCE(fee_cents,0) - COALESCE(refund_cents,0)),0)
         FROM ab_contributions WHERE disbursed_at IS NULL AND status != 'refunded'",
        [],
    )
}

/// The ledger (not ActBlue) between two days: cash in and cash out. Gifts of goods or services move no cash.
pub fn ledger_sums(c: &Connection, f: NaiveDate, t: NaiveDate) -> Result<(i64, i64)> {
    Ok(c.query_row(
        "SELECT COALESCE(SUM(CASE WHEN direction='in' THEN amount_cents END),0),
                COALESCE(SUM(CASE WHEN direction='out' THEN amount_cents END),0)
         FROM fin_transactions WHERE deleted_at IS NULL AND in_kind = 0 AND date >= ?1 AND date <= ?2",
        params![ds(f), ds(t)],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?)
}

/// The pieces of cash on hand at the end of day `d`.
#[derive(Clone, Debug, Default, Serialize)]
pub struct Cash {
    pub opening_cents: i64,
    pub actblue_cents: i64,
    pub other_in_cents: i64,
    pub out_cents: i64,
    pub total_cents: i64,
}

/// Cash on hand: opening balances + ActBlue money (on the chosen basis) + other money in − money out.
pub fn cash_at(c: &Connection, d: NaiveDate, tz: Tz, paid_out: bool) -> Result<Cash> {
    let opening: i64 = db::one(
        c,
        "SELECT COALESCE(SUM(opening_cents),0) FROM fin_accounts WHERE opening_date IS NULL OR opening_date <= ?1",
        params![ds(d)],
    )?;
    let ab = ab_cash_through(c, d, tz, paid_out)?;
    let (inn, out) = c.query_row(
        "SELECT COALESCE(SUM(CASE WHEN direction='in' THEN amount_cents END),0),
                COALESCE(SUM(CASE WHEN direction='out' THEN amount_cents END),0)
         FROM fin_transactions WHERE deleted_at IS NULL AND in_kind = 0 AND date <= ?1",
        params![ds(d)],
        |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)),
    )?;
    Ok(Cash {
        opening_cents: opening,
        actblue_cents: ab,
        other_in_cents: inn,
        out_cents: out,
        total_cents: opening + ab + inn - out,
    })
}

/// Money out over the `days` days ending today.
pub fn burn(c: &Connection, today: NaiveDate, days: i64) -> Result<i64> {
    let (_, out) = ledger_sums(c, today - Duration::days(days - 1), today)?;
    Ok(out)
}

/// Bills and loans still owed.
pub fn debts_open(c: &Connection) -> Result<i64> {
    db::one(c, "SELECT COALESCE(SUM(balance_cents),0) FROM fin_debts WHERE closed_at IS NULL", [])
}

/// Escapes text for a CSV cell, and keeps spreadsheet programs from running a cell as a formula.
pub fn csv_cell(s: &str) -> String {
    let mut t = s.to_string();
    if t.starts_with(['=', '+', '-', '@', '\t', '\r']) && t.parse::<f64>().is_err() {
        t = format!("'{t}");
    }
    if t.contains([',', '"', '\n', '\r']) {
        format!("\"{}\"", t.replace('"', "\"\""))
    } else {
        t
    }
}

/// Cents as plain dollars for a CSV (`1234.50`).
pub fn csv_money(cents: i64) -> String {
    let sign = if cents < 0 { "-" } else { "" };
    format!("{sign}{}.{:02}", cents.unsigned_abs() / 100, cents.unsigned_abs() % 100)
}

/// A CSV download reply.
pub fn csv_reply(name: &str, body: String) -> axum::response::Response {
    use axum::http::header;
    let mut res = axum::response::Response::new(axum::body::Body::from(body));
    let h = res.headers_mut();
    h.insert(header::CONTENT_TYPE, "text/csv; charset=utf-8".parse().expect("header"));
    let safe: String = name.chars().filter(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.')).collect();
    h.insert(header::CONTENT_DISPOSITION, format!("attachment; filename=\"{safe}\"").parse().expect("header"));
    h.insert(header::CACHE_CONTROL, "no-store".parse().expect("header"));
    res
}

/// Text from a form: trimmed, empty becomes None, capped in length.
pub fn clean(s: Option<String>, max: usize) -> Option<String> {
    s.map(|t| t.trim().chars().take(max).collect::<String>()).filter(|t| !t.is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn csv_cells_are_safe() {
        assert_eq!(csv_cell("plain"), "plain");
        assert_eq!(csv_cell("a,b"), "\"a,b\"");
        assert_eq!(csv_cell("say \"hi\""), "\"say \"\"hi\"\"\"");
        assert_eq!(csv_cell("=HYPERLINK(1)"), "'=HYPERLINK(1)");
        assert_eq!(csv_cell("-12.50"), "-12.50");
        assert_eq!(csv_money(-1250), "-12.50");
        assert_eq!(csv_money(5), "0.05");
    }

    #[test]
    fn ranges_default_to_this_month() {
        let today = NaiveDate::from_ymd_opt(2026, 12, 20).unwrap();
        let (f, t) = RangeQ::default().resolve(today).unwrap();
        assert_eq!((ds(f), ds(t)), ("2026-12-01".into(), "2026-12-31".into()));
        let bad = RangeQ { from: Some("2026-12-10".into()), to: Some("2026-12-01".into()) };
        assert!(bad.resolve(today).is_err());
    }
}
