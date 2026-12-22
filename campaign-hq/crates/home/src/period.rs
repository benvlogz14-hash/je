//! The stretch of time Home and Analytics add up: this week, month, quarter or year so far, next to the same
//! stretch of the one before. Days are the campaign's own; weeks start on Monday; quarters are calendar quarters.

use hq_core::chrono::{Datelike, Duration as CDuration, Months, NaiveDate};
use hq_core::prelude::*;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Period {
    Week,
    #[default]
    Month,
    Quarter,
    Year,
}

/// `?period=` on `/overview` and `/analytics`.
#[derive(Deserialize, Default)]
pub struct PeriodQuery {
    #[serde(default)]
    pub period: Option<String>,
}

impl PeriodQuery {
    /// The chosen period: this month when left out, a plain 422 when it is not one we know.
    pub fn read(&self) -> Result<Period> {
        match self.period.as_deref().map(str::trim) {
            None | Some("") | Some("month") => Ok(Period::Month),
            Some("week") => Ok(Period::Week),
            Some("quarter") => Ok(Period::Quarter),
            Some("year") => Ok(Period::Year),
            Some(_) => Err(invalid("Please pick week, month, quarter or year.")),
        }
    }
}

/// Both ends of each range are included.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Span {
    pub from: NaiveDate,
    pub to: NaiveDate,
    pub prev_from: NaiveDate,
    pub prev_to: NaiveDate,
}

fn ymd(y: i32, m: u32, d: u32, or: NaiveDate) -> NaiveDate {
    NaiveDate::from_ymd_opt(y, m, d).unwrap_or(or)
}

impl Period {
    pub fn key(self) -> &'static str {
        match self {
            Period::Week => "week",
            Period::Month => "month",
            Period::Quarter => "quarter",
            Period::Year => "year",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Period::Week => "This week",
            Period::Month => "This month",
            Period::Quarter => "This quarter",
            Period::Year => "This year",
        }
    }

    pub fn compare_label(self) -> &'static str {
        match self {
            Period::Week => "last week",
            Period::Month => "last month",
            Period::Quarter => "last quarter",
            Period::Year => "last year",
        }
    }

    /// How wide each point of the money chart is.
    pub fn bucket(self) -> &'static str {
        match self {
            Period::Week | Period::Month => "day",
            Period::Quarter => "week",
            Period::Year => "month",
        }
    }

    /// The first day of the period `day` is in.
    pub fn start(self, day: NaiveDate) -> NaiveDate {
        match self {
            Period::Week => day - CDuration::days(day.weekday().num_days_from_monday() as i64),
            Period::Month => ymd(day.year(), day.month(), 1, day),
            Period::Quarter => ymd(day.year(), (day.month() - 1) / 3 * 3 + 1, 1, day),
            Period::Year => ymd(day.year(), 1, 1, day),
        }
    }

    /// The period so far, and the same stretch of the one before (a shorter month ends on its last day).
    pub fn span(self, today: NaiveDate) -> Span {
        let from = self.start(today);
        let back = |d: NaiveDate| match self {
            Period::Week => d - CDuration::days(7),
            Period::Month => d.checked_sub_months(Months::new(1)).unwrap_or(d),
            Period::Quarter => d.checked_sub_months(Months::new(3)).unwrap_or(d),
            Period::Year => d.checked_sub_months(Months::new(12)).unwrap_or(d),
        };
        Span { from, to: today, prev_from: back(from), prev_to: back(today) }
    }

    /// The first day of the chart bucket `day` falls in (never before the period starts).
    pub fn bucket_start(self, day: NaiveDate) -> NaiveDate {
        match self {
            Period::Week | Period::Month => day,
            Period::Quarter => Period::Week.start(day).max(self.start(day)),
            Period::Year => Period::Month.start(day),
        }
    }

    /// The chart's words for a bucket: "Mon", "Dec 21" or "Dec".
    pub fn bucket_label(self, start: NaiveDate) -> String {
        match self {
            Period::Week => start.format("%a").to_string(),
            Period::Year => start.format("%b").to_string(),
            _ => start.format("%b %-d").to_string(),
        }
    }

    pub fn json(self, s: &Span) -> Value {
        json!({
            "key": self.key(), "label": self.label(), "compare_label": self.compare_label(),
            "from": s.from.to_string(), "to": s.to.to_string(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn d(s: &str) -> NaiveDate {
        s.parse().unwrap()
    }
    fn check(p: Period, today: &str, from: &str, prev_from: &str, prev_to: &str) {
        let want = Span { from: d(from), to: d(today), prev_from: d(prev_from), prev_to: d(prev_to) };
        assert_eq!(p.span(d(today)), want, "{p:?} {today}");
    }

    #[test]
    fn weeks_start_on_monday() {
        check(Period::Week, "2026-12-21", "2026-12-21", "2026-12-14", "2026-12-14"); // a Monday
        check(Period::Week, "2026-12-27", "2026-12-21", "2026-12-14", "2026-12-20"); // the Sunday after
        check(Period::Week, "2027-01-01", "2026-12-28", "2026-12-21", "2026-12-25"); // across New Year
    }

    #[test]
    fn months_quarters_and_years_clamp() {
        check(Period::Month, "2027-03-31", "2027-03-01", "2027-02-01", "2027-02-28");
        check(Period::Month, "2027-01-15", "2027-01-01", "2026-12-01", "2026-12-15");
        check(Period::Quarter, "2027-05-31", "2027-04-01", "2027-01-01", "2027-02-28");
        check(Period::Quarter, "2027-01-01", "2027-01-01", "2026-10-01", "2026-10-01");
        check(Period::Quarter, "2026-12-31", "2026-10-01", "2026-07-01", "2026-09-30");
        check(Period::Year, "2028-02-29", "2028-01-01", "2027-01-01", "2027-02-28");
        check(Period::Year, "2026-12-22", "2026-01-01", "2025-01-01", "2025-12-22");
    }

    #[test]
    fn month_matches_the_old_rule() {
        let mut day = d("2026-01-01");
        while day < d("2028-04-01") {
            let s = Period::Month.span(day);
            assert_eq!((s.prev_from, s.prev_to), crate::overview::last_month_span(day), "{day}");
            day += CDuration::days(1);
        }
    }

    #[test]
    fn chart_buckets() {
        // Oct 1 2026 is a Thursday: the quarter's first bar is that short week, not the Monday in September.
        assert_eq!(Period::Quarter.bucket_start(d("2026-10-03")), d("2026-10-01"));
        assert_eq!(Period::Quarter.bucket_start(d("2026-10-07")), d("2026-10-05"));
        assert_eq!(Period::Year.bucket_start(d("2026-12-22")), d("2026-12-01"));
        assert_eq!(Period::Week.bucket_label(d("2026-12-21")), "Mon");
        assert_eq!(Period::Quarter.bucket_label(d("2026-10-05")), "Oct 5");
        assert_eq!(Period::Year.bucket_label(d("2026-12-01")), "Dec");
    }

    #[test]
    fn reads_the_query() {
        let q = |s: Option<&str>| PeriodQuery { period: s.map(String::from) }.read();
        assert_eq!(q(None).unwrap(), Period::Month);
        assert_eq!(q(Some("year")).unwrap(), Period::Year);
        assert_eq!(q(Some("decade")).unwrap_err().status().as_u16(), 422);
    }
}
