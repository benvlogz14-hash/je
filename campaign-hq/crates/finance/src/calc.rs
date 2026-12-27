//! Pure money and calendar arithmetic, kept apart from the database so it can be tested on its own.

use chrono::{Datelike, Duration, NaiveDate, Weekday};
use serde::{Deserialize, Serialize};

/// The first and last day of the month that holds `d`.
pub fn month_bounds(d: NaiveDate) -> (NaiveDate, NaiveDate) {
    let first = NaiveDate::from_ymd_opt(d.year(), d.month(), 1).unwrap_or(d);
    let next = first.checked_add_months(chrono::Months::new(1)).unwrap_or(first);
    (first, next - Duration::days(1))
}

/// `2026-12` for a date.
pub fn month_key(d: NaiveDate) -> String {
    d.format("%Y-%m").to_string()
}

/// Reads `YYYY-MM` into the first day of that month.
pub fn parse_month(s: &str) -> Option<NaiveDate> {
    NaiveDate::parse_from_str(&format!("{}-01", s.trim()), "%Y-%m-%d").ok()
}

/// Every month key from `a` to `b`, inclusive (at most 60).
pub fn months_between(a: NaiveDate, b: NaiveDate) -> Vec<String> {
    let mut out = Vec::new();
    let mut m = month_bounds(a).0;
    let end = month_bounds(b).0;
    while m <= end && out.len() < 60 {
        out.push(month_key(m));
        m = m.checked_add_months(chrono::Months::new(1)).unwrap_or(end + Duration::days(1));
    }
    out
}

pub fn days_in_month(d: NaiveDate) -> i64 {
    let (a, b) = month_bounds(d);
    (b - a).num_days() + 1
}

/// The Monday on or before `d`.
pub fn week_start(d: NaiveDate) -> NaiveDate {
    d - Duration::days(d.weekday().num_days_from_monday() as i64)
}

/// The next date of a recurring bill.
pub fn add_cadence(d: NaiveDate, cadence: &str) -> NaiveDate {
    match cadence {
        "weekly" => d + Duration::days(7),
        "quarterly" => d.checked_add_months(chrono::Months::new(3)).unwrap_or(d + Duration::days(91)),
        "yearly" => d.checked_add_months(chrono::Months::new(12)).unwrap_or(d + Duration::days(365)),
        _ => d.checked_add_months(chrono::Months::new(1)).unwrap_or(d + Duration::days(30)),
    }
}

/// Every date a recurring bill falls on between `from` and `to` (inclusive), starting at `next`.
pub fn occurrences(next: NaiveDate, cadence: &str, end: Option<NaiveDate>, from: NaiveDate, to: NaiveDate) -> Vec<NaiveDate> {
    let mut out = Vec::new();
    let mut d = next;
    let mut guard = 0;
    while d <= to && guard < 600 {
        if let Some(e) = end {
            if d > e {
                break;
            }
        }
        if d >= from {
            out.push(d);
        }
        d = add_cadence(d, cadence);
        guard += 1;
    }
    out
}

/// Days of money left at the current pace: cash divided by daily spending over the last 30 days.
pub fn runway_days(cash_cents: i64, burn_30d_cents: i64) -> Option<i64> {
    if burn_30d_cents <= 0 {
        return None;
    }
    if cash_cents <= 0 {
        return Some(0);
    }
    Some(((cash_cents as f64) / (burn_30d_cents as f64 / 30.0)).floor() as i64)
}

/// Weeks of money left, to one decimal place.
pub fn weeks_left(cash_cents: i64, burn_30d_cents: i64) -> Option<f64> {
    runway_days(cash_cents, burn_30d_cents).map(|d| {
        let exact = if burn_30d_cents > 0 && cash_cents > 0 {
            cash_cents as f64 / (burn_30d_cents as f64 / 30.0) / 7.0
        } else {
            d as f64 / 7.0
        };
        (exact * 10.0).floor() / 10.0
    })
}

/// Purpose descriptions the federal rules name as not good enough (11 CFR 104.3(b)(4)(i)(A), see the research file).
pub const WEAK_PURPOSES: &[&str] = &[
    "advance",
    "election day expenses",
    "other expenses",
    "expenses",
    "expense reimbursement",
    "miscellaneous",
    "misc",
    "outside services",
    "get-out-the-vote",
    "get out the vote",
    "gotv",
    "voter registration",
];

/// True when a payment's description is one of the wordings the federal rules reject (or empty).
pub fn weak_purpose(text: &str) -> bool {
    let t = text.trim().to_lowercase();
    let t = t.trim_end_matches('.');
    t.is_empty() || WEAK_PURPOSES.iter().any(|w| t == *w)
}

/// One reporting period made from a preset.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct PeriodPreset {
    pub name: String,
    pub report_code: String,
    pub start_date: String,
    pub end_date: String,
    pub due_date: String,
    pub notes: String,
}

fn ymd(y: i32, m: u32, d: u32) -> NaiveDate {
    NaiveDate::from_ymd_opt(y, m, d).expect("valid date")
}

fn preset(name: &str, code: &str, start: NaiveDate, end: NaiveDate, due: NaiveDate, notes: &str) -> PeriodPreset {
    PeriodPreset {
        name: name.into(),
        report_code: code.into(),
        start_date: start.to_string(),
        end_date: end.to_string(),
        due_date: due.to_string(),
        notes: notes.into(),
    }
}

/// FEC candidate committee reports for a year (11 CFR 104.5(a)): quarterlies due April 15, July 15, October 15 and
/// January 31; in a general election year the October quarterly is followed by a pre-general report (books close 20
/// days before, due 12 days before) and a post-general report (books close 20 days after, due 30 days after), and the
/// year-end report covers the rest of the year. Waived quarterlies and special elections are not handled here.
pub fn fec_periods(year: i32, general: Option<NaiveDate>) -> Vec<PeriodPreset> {
    let note = "From the federal reporting rules (11 CFR 104.5). Check the dates on the FEC's calendar.";
    let mut v = vec![
        preset("April quarterly", "Q1", ymd(year, 1, 1), ymd(year, 3, 31), ymd(year, 4, 15), note),
        preset("July quarterly", "Q2", ymd(year, 4, 1), ymd(year, 6, 30), ymd(year, 7, 15), note),
        preset("October quarterly", "Q3", ymd(year, 7, 1), ymd(year, 9, 30), ymd(year, 10, 15), note),
    ];
    match general.filter(|g| g.year() == year && *g > ymd(year, 10, 21)) {
        Some(e) => {
            let pre_close = e - Duration::days(20);
            let post_close = e + Duration::days(20);
            v.push(preset("Pre-general", "12G", ymd(year, 10, 1), pre_close, e - Duration::days(12), note));
            v.push(preset("Post-general", "30G", pre_close + Duration::days(1), post_close, e + Duration::days(30), note));
            v.push(preset("Year-end", "YE", post_close + Duration::days(1), ymd(year, 12, 31), ymd(year + 1, 1, 31), note));
        }
        None => v.push(preset("Year-end", "YE", ymd(year, 10, 1), ymd(year, 12, 31), ymd(year + 1, 1, 31), note)),
    }
    v
}

/// Connecticut (SEEC) candidate committee reports as the research remembers them: quarterly on the 10th of January,
/// April, July and October, plus a report 7 days before the election. Not confirmed: check with your treasurer.
/// Colorado state candidates: the same dates Compliance watches. 2026 is the Secretary of State's published
/// calendar; an odd year has four quarterly reports. Later even years are not published, so none are made up.
pub fn co_periods(year: i32) -> Vec<PeriodPreset> {
    let odd = year % 2 != 0;
    if !odd && year != 2026 {
        return Vec::new();
    }
    let general = crate::compliance::rulesets::general_day(if odd { year + 1 } else { year });
    let want = if odd { "co:q:" } else { "co:2026:" };
    let note = if year == 2025 || year == 2026 {
        "Colorado Secretary of State filing calendar."
    } else {
        "Follows the 2025 quarterly pattern. Check these dates with your treasurer."
    };
    crate::compliance::rulesets::co_calendar(general, general)
        .into_iter()
        .filter(|d| d.key.starts_with(want))
        .enumerate()
        .filter_map(|(i, d)| {
            let day = |s: &str| NaiveDate::parse_from_str(s, "%Y-%m-%d").ok();
            let code = if odd { format!("CO-Q{}", i + 1) } else { format!("CO-{}", i + 1) };
            let name = if odd { format!("Colorado quarterly report {}", i + 1) } else { format!("Colorado report {}", i + 1) };
            Some(preset(&name, &code, day(d.from.as_deref()?)?, day(d.through.as_deref()?)?, day(&d.due)?, note))
        })
        .collect()
}

pub fn ct_periods(year: i32, election: Option<NaiveDate>) -> Vec<PeriodPreset> {
    let note = "Dates from background research, not confirmed. Check them with your treasurer.";
    let mut v = vec![
        preset("First quarter", "CT-Q1", ymd(year, 1, 1), ymd(year, 3, 31), ymd(year, 4, 10), note),
        preset("Second quarter", "CT-Q2", ymd(year, 4, 1), ymd(year, 6, 30), ymd(year, 7, 10), note),
        preset("Third quarter", "CT-Q3", ymd(year, 7, 1), ymd(year, 9, 30), ymd(year, 10, 10), note),
        preset("Fourth quarter", "CT-Q4", ymd(year, 10, 1), ymd(year, 12, 31), ymd(year + 1, 1, 10), note),
    ];
    if let Some(e) = election.filter(|e| e.year() == year) {
        let due = e - Duration::days(7);
        v.push(preset(
            "Seventh day preceding the election",
            "CT-7",
            ymd(year, 10, 1).min(due),
            due,
            due,
            "Due 7 days before the election (background research, not confirmed). Ask your treasurer when the books close.",
        ));
    }
    v
}

/// New York State Board of Elections reports as the research remembers them: periodic reports in January and July,
/// 32-day and 11-day pre-election and 27-day post-election reports. Not confirmed: check with your treasurer.
pub fn ny_periods(year: i32, election: Option<NaiveDate>) -> Vec<PeriodPreset> {
    let note = "Due dates from background research, not confirmed. Ask your treasurer when the books close.";
    let mut v = vec![
        preset("January periodic", "NY-JP", ymd(year - 1, 7, 16), ymd(year, 1, 15), ymd(year, 1, 15), note),
        preset("July periodic", "NY-JUP", ymd(year, 1, 16), ymd(year, 7, 15), ymd(year, 7, 15), note),
    ];
    if let Some(e) = election.filter(|e| e.year() == year) {
        let n = "Due on this day counted from the election (background research, not confirmed). Ask your treasurer when the books close.";
        let d32 = e - Duration::days(32);
        let d11 = e - Duration::days(11);
        let d27 = e + Duration::days(27);
        v.push(preset("32-day pre-election", "NY-32", ymd(year, 7, 16), d32, d32, n));
        v.push(preset("11-day pre-election", "NY-11", d32 + Duration::days(1), d11, d11, n));
        v.push(preset("27-day post-election", "NY-27", d11 + Duration::days(1), d27, d27, n));
    }
    v
}

/// Reads a date the way bank exports write them: 2026-12-20, 12/20/2026, 12/20/26, 2026/12/20, 20-Dec-2026.
pub fn parse_bank_date(s: &str) -> Option<NaiveDate> {
    let t = s.trim();
    let t = t.split(|c: char| c == ' ' || c == 'T').next().unwrap_or(t);
    for f in ["%Y-%m-%d", "%m/%d/%Y", "%Y/%m/%d", "%d-%b-%Y", "%m-%d-%Y", "%b %d %Y"] {
        if let Ok(d) = NaiveDate::parse_from_str(t, f) {
            if d.year() >= 1900 {
                return Some(d);
            }
        }
    }
    if let Ok(d) = NaiveDate::parse_from_str(t, "%m/%d/%y") {
        return Some(d);
    }
    None
}

/// Reads an amount the way bank exports write them: 1,234.56, -12.00, (12.00), $40, 40 CR, 40 DR.
pub fn parse_bank_amount(s: &str) -> Option<i64> {
    let mut t = s.trim().to_string();
    if t.is_empty() {
        return None;
    }
    let mut sign = 1;
    let up = t.to_uppercase();
    if up.ends_with("DR") {
        sign = -1;
        t.truncate(t.len() - 2);
    } else if up.ends_with("CR") {
        t.truncate(t.len() - 2);
    }
    hq_core::money::parse(&t).ok().map(|c| c * sign)
}

/// The weekday name, for plain sentences.
pub fn weekday_name(d: NaiveDate) -> &'static str {
    match d.weekday() {
        Weekday::Mon => "Monday",
        Weekday::Tue => "Tuesday",
        Weekday::Wed => "Wednesday",
        Weekday::Thu => "Thursday",
        Weekday::Fri => "Friday",
        Weekday::Sat => "Saturday",
        Weekday::Sun => "Sunday",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn d(s: &str) -> NaiveDate {
        NaiveDate::parse_from_str(s, "%Y-%m-%d").unwrap()
    }

    #[test]
    fn months_and_weeks() {
        assert_eq!(month_bounds(d("2026-02-14")), (d("2026-02-01"), d("2026-02-28")));
        assert_eq!(months_between(d("2026-11-20"), d("2027-02-01")), vec!["2026-11", "2026-12", "2027-01", "2027-02"]);
        assert_eq!(week_start(d("2026-12-20")), d("2026-12-14")); // a Sunday
        assert_eq!(week_start(d("2026-12-21")), d("2026-12-21")); // a Monday
        assert_eq!(days_in_month(d("2028-02-03")), 29);
    }

    #[test]
    fn cadence_and_occurrences() {
        assert_eq!(add_cadence(d("2026-01-31"), "monthly"), d("2026-02-28"));
        assert_eq!(add_cadence(d("2026-01-01"), "weekly"), d("2026-01-08"));
        assert_eq!(add_cadence(d("2026-01-15"), "quarterly"), d("2026-04-15"));
        let o = occurrences(d("2026-12-01"), "monthly", Some(d("2027-02-15")), d("2026-12-10"), d("2027-06-01"));
        assert_eq!(o, vec![d("2027-01-01"), d("2027-02-01")]);
    }

    #[test]
    fn runway_math() {
        assert_eq!(runway_days(300_000, 30_000), Some(300));
        assert_eq!(runway_days(300_000, 0), None);
        assert_eq!(runway_days(-5, 100), Some(0));
        assert_eq!(weeks_left(70_000, 30_000), Some(10.0));
    }

    #[test]
    fn weak_purposes() {
        assert!(weak_purpose("Miscellaneous"));
        assert!(weak_purpose("  expenses. "));
        assert!(weak_purpose(""));
        assert!(!weak_purpose("Yard signs"));
        assert!(!weak_purpose("Catering costs"));
    }

    #[test]
    fn fec_calendar() {
        let v = fec_periods(2026, Some(d("2026-11-03")));
        let codes: Vec<&str> = v.iter().map(|p| p.report_code.as_str()).collect();
        assert_eq!(codes, vec!["Q1", "Q2", "Q3", "12G", "30G", "YE"]);
        // The research's table for 2026: pre-general through 10-14 due 10-22, post-general through 11-23 due 12-03.
        assert_eq!((v[3].end_date.as_str(), v[3].due_date.as_str()), ("2026-10-14", "2026-10-22"));
        assert_eq!((v[4].end_date.as_str(), v[4].due_date.as_str()), ("2026-11-23", "2026-12-03"));
        assert_eq!((v[5].start_date.as_str(), v[5].due_date.as_str()), ("2026-11-24", "2027-01-31"));
        let off = fec_periods(2027, None);
        assert_eq!(off.len(), 4);
        assert_eq!(off[3].start_date, "2027-10-01");
    }

    #[test]
    fn state_calendars() {
        let ct = ct_periods(2028, Some(d("2028-11-07")));
        assert_eq!(ct.last().unwrap().due_date, "2028-10-31");
        let ny = ny_periods(2028, Some(d("2028-11-07")));
        assert_eq!(ny.iter().find(|p| p.report_code == "NY-11").unwrap().due_date, "2028-10-27");
    }

    #[test]
    fn bank_formats() {
        assert_eq!(parse_bank_date("12/20/2026"), Some(d("2026-12-20")));
        assert_eq!(parse_bank_date("2026-12-20T00:00:00"), Some(d("2026-12-20")));
        assert_eq!(parse_bank_date("12/20/26"), Some(d("2026-12-20")));
        assert_eq!(parse_bank_date("nonsense"), None);
        assert_eq!(parse_bank_amount("(12.50)"), Some(-1250));
        assert_eq!(parse_bank_amount("$1,234.56"), Some(123456));
        assert_eq!(parse_bank_amount("40.00 DR"), Some(-4000));
        assert_eq!(parse_bank_amount(""), None);
    }
}
