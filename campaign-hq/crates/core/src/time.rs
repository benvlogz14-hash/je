//! Times are UTC text `2026-12-20T08:25:00Z`; dates are `YYYY-MM-DD` in the campaign's time zone.
//! Logic that depends on the time takes `now` as a parameter so it can be tested.

use chrono::{
    DateTime, Duration, NaiveDate, NaiveDateTime, NaiveTime, SecondsFormat, TimeZone, Utc,
};
use chrono_tz::Tz;

use crate::error::{invalid, Result};
use crate::state::AppState;

pub const DEFAULT_TZ: Tz = chrono_tz::America::New_York;

/// Now as `2026-12-20T08:25:00Z`.
pub fn now() -> String {
    fmt(now_utc())
}

/// Now as a `DateTime<Utc>` (whole seconds).
pub fn now_utc() -> DateTime<Utc> {
    let n = Utc::now();
    Utc.timestamp_opt(n.timestamp(), 0).single().unwrap_or(n)
}

/// A time as `2026-12-20T08:25:00Z`.
pub fn fmt(dt: DateTime<Utc>) -> String {
    dt.to_rfc3339_opts(SecondsFormat::Secs, true)
}

/// Reads a stored time (`...Z` or any RFC 3339 time, or `YYYY-MM-DD HH:MM:SS` as UTC).
pub fn parse(s: &str) -> Option<DateTime<Utc>> {
    if let Ok(dt) = DateTime::parse_from_rfc3339(s) {
        return Some(dt.with_timezone(&Utc));
    }
    NaiveDateTime::parse_from_str(s, "%Y-%m-%d %H:%M:%S")
        .ok()
        .map(|n| Utc.from_utc_datetime(&n))
}

/// The campaign's time zone (kept in memory, updated when the setting changes).
pub fn tz(state: &AppState) -> Tz {
    state.settings.tz()
}

/// Reads an IANA zone name such as `America/New_York`.
pub fn parse_tz(name: &str) -> Option<Tz> {
    name.parse::<Tz>().ok()
}

/// `2026-12-20` for a moment in the given zone.
pub fn local_date(dt: DateTime<Utc>, tz: Tz) -> String {
    dt.with_timezone(&tz).format("%Y-%m-%d").to_string()
}

/// Today's date in the given zone.
pub fn today(tz: Tz) -> String {
    local_date(now_utc(), tz)
}

/// Reads `YYYY-MM-DD`, with a message a person can act on.
pub fn parse_date(s: &str) -> Result<NaiveDate> {
    NaiveDate::parse_from_str(s.trim(), "%Y-%m-%d")
        .map_err(|_| invalid("Please use a date like 2026-12-20."))
}

/// The UTC moment a local wall-clock time happens (DST gaps move forward, overlaps take the first).
pub fn local_to_utc(date: NaiveDate, t: NaiveTime, tz: Tz) -> DateTime<Utc> {
    let naive = date.and_time(t);
    let mut probe = naive;
    for _ in 0..4 {
        if let Some(dt) = tz.from_local_datetime(&probe).earliest() {
            return dt.with_timezone(&Utc);
        }
        probe += Duration::minutes(30);
    }
    Utc.from_utc_datetime(&naive)
}

/// The UTC start (inclusive) and end (exclusive) of a local day.
pub fn day_bounds_utc(date: NaiveDate, tz: Tz) -> (DateTime<Utc>, DateTime<Utc>) {
    let start = local_to_utc(date, NaiveTime::MIN, tz);
    let next = date.succ_opt().unwrap_or(date);
    let end = local_to_utc(next, NaiveTime::MIN, tz);
    (start, end)
}

/// For `?from=YYYY-MM-DD&to=YYYY-MM-DD` (both inclusive, campaign zone): the UTC start (inclusive)
/// and end (exclusive) as stored-time strings, ready to compare with `paid_at`, `at` and friends.
pub fn range_bounds_utc(from: &str, to: &str, tz: Tz) -> Result<(String, String)> {
    let f = parse_date(from)?;
    let t = parse_date(to)?;
    if t < f {
        return Err(invalid("The end date is before the start date."));
    }
    Ok((fmt(day_bounds_utc(f, tz).0), fmt(day_bounds_utc(t, tz).1)))
}

/// Whole days from `a` to `b` (negative when `b` is earlier).
pub fn days_between(a: NaiveDate, b: NaiveDate) -> i64 {
    (b - a).num_days()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_and_parses() {
        let dt = Utc.with_ymd_and_hms(2026, 12, 20, 8, 25, 0).unwrap();
        assert_eq!(fmt(dt), "2026-12-20T08:25:00Z");
        assert_eq!(parse("2026-12-20T08:25:00Z"), Some(dt));
        assert_eq!(parse("2026-12-20T03:25:00-05:00"), Some(dt));
        assert_eq!(now().len(), 20);
    }

    #[test]
    fn local_dates_and_bounds() {
        let tz = DEFAULT_TZ;
        let dt = Utc.with_ymd_and_hms(2026, 12, 20, 3, 0, 0).unwrap();
        assert_eq!(local_date(dt, tz), "2026-12-19");
        let (s, e) = day_bounds_utc(NaiveDate::from_ymd_opt(2026, 12, 20).unwrap(), tz);
        assert_eq!(fmt(s), "2026-12-20T05:00:00Z");
        assert_eq!(fmt(e), "2026-12-21T05:00:00Z");
        // A spring-forward day is 23 hours long.
        let (s, e) = day_bounds_utc(NaiveDate::from_ymd_opt(2026, 3, 8).unwrap(), tz);
        assert_eq!((e - s).num_hours(), 23);
        let (a, b) = range_bounds_utc("2026-12-01", "2026-12-31", tz).unwrap();
        assert_eq!(a, "2026-12-01T05:00:00Z");
        assert_eq!(b, "2027-01-01T05:00:00Z");
        assert!(range_bounds_utc("2026-12-31", "2026-12-01", tz).is_err());
        assert!(parse_date("12/20/2026").is_err());
    }
}
