//! Repeat rules: daily, weekdays, weekly on chosen days, every N weeks, monthly by date or "2nd Tuesday", yearly,
//! until a date or N times. Stored as an RRULE (RFC 5545 subset, the same one Google Calendar takes), read back from
//! the form's plain fields, described in plain English and expanded into local dates. Pure functions.

use chrono::{Datelike, Duration, NaiveDate, Weekday};
use hq_core::prelude::*;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Freq {
    Daily,
    Weekly,
    Monthly,
    Yearly,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Repeat {
    pub freq: Freq,
    pub interval: u32,
    /// Weekly: the days (empty = the first day's weekday).
    pub days: Vec<Weekday>,
    /// Monthly by date: the day of the month (-1 = the last day). None with `nth` = by weekday.
    pub month_day: Option<i32>,
    /// Monthly by weekday: (1..=4 or -1, weekday), "2nd Tuesday" = (2, Tue).
    pub nth: Option<(i32, Weekday)>,
    pub count: Option<u32>,
    /// The last day it may happen (local, inclusive).
    pub until: Option<NaiveDate>,
}

const CODES: [(&str, Weekday); 7] = [
    ("MO", Weekday::Mon),
    ("TU", Weekday::Tue),
    ("WE", Weekday::Wed),
    ("TH", Weekday::Thu),
    ("FR", Weekday::Fri),
    ("SA", Weekday::Sat),
    ("SU", Weekday::Sun),
];

fn code(w: Weekday) -> &'static str {
    CODES.iter().find(|(_, d)| *d == w).map(|(c, _)| *c).unwrap_or("MO")
}
fn from_code(s: &str) -> Option<Weekday> {
    CODES.iter().find(|(c, _)| *c == s).map(|(_, d)| *d)
}
pub fn day_word(w: Weekday) -> &'static str {
    match w {
        Weekday::Mon => "Monday",
        Weekday::Tue => "Tuesday",
        Weekday::Wed => "Wednesday",
        Weekday::Thu => "Thursday",
        Weekday::Fri => "Friday",
        Weekday::Sat => "Saturday",
        Weekday::Sun => "Sunday",
    }
}
pub fn day_key(w: Weekday) -> &'static str {
    match w {
        Weekday::Mon => "mon",
        Weekday::Tue => "tue",
        Weekday::Wed => "wed",
        Weekday::Thu => "thu",
        Weekday::Fri => "fri",
        Weekday::Sat => "sat",
        Weekday::Sun => "sun",
    }
}
fn from_key(s: &str) -> Option<Weekday> {
    [Weekday::Mon, Weekday::Tue, Weekday::Wed, Weekday::Thu, Weekday::Fri, Weekday::Sat, Weekday::Sun]
        .into_iter()
        .find(|w| day_key(*w) == s.to_lowercase().get(..3).unwrap_or(""))
}
fn ordinal(n: i32) -> &'static str {
    match n {
        1 => "1st",
        2 => "2nd",
        3 => "3rd",
        4 => "4th",
        5 => "5th",
        _ => "last",
    }
}

pub const WEEKDAYS: [Weekday; 5] = [Weekday::Mon, Weekday::Tue, Weekday::Wed, Weekday::Thu, Weekday::Fri];

impl Repeat {
    pub fn daily() -> Repeat {
        Repeat { freq: Freq::Daily, interval: 1, days: vec![], month_day: None, nth: None, count: None, until: None }
    }
    pub fn weekly(days: &[Weekday]) -> Repeat {
        Repeat { freq: Freq::Weekly, days: days.to_vec(), ..Repeat::daily() }
    }
    pub fn is_weekdays(&self) -> bool {
        self.freq == Freq::Weekly && self.interval == 1 && self.days.len() == 5 && WEEKDAYS.iter().all(|d| self.days.contains(d))
    }

    /// The RRULE text (without "RRULE:"). UNTIL is written as a local date.
    pub fn to_rrule(&self) -> String {
        let mut p = vec![format!(
            "FREQ={}",
            match self.freq {
                Freq::Daily => "DAILY",
                Freq::Weekly => "WEEKLY",
                Freq::Monthly => "MONTHLY",
                Freq::Yearly => "YEARLY",
            }
        )];
        if self.interval > 1 {
            p.push(format!("INTERVAL={}", self.interval));
        }
        if self.freq == Freq::Weekly && !self.days.is_empty() {
            let mut d = self.days.clone();
            d.sort_by_key(|w| w.num_days_from_monday());
            d.dedup();
            p.push(format!("BYDAY={}", d.iter().map(|w| code(*w)).collect::<Vec<_>>().join(",")));
        }
        if self.freq == Freq::Monthly {
            if let Some((n, w)) = self.nth {
                p.push(format!("BYDAY={n}{}", code(w)));
            } else if let Some(md) = self.month_day {
                p.push(format!("BYMONTHDAY={md}"));
            }
        }
        if let Some(c) = self.count {
            p.push(format!("COUNT={c}"));
        }
        if let Some(u) = self.until {
            p.push(format!("UNTIL={}", u.format("%Y%m%d")));
        }
        p.join(";")
    }

    /// Reads an RRULE (ours or Google's). Unknown parts are refused rather than guessed.
    pub fn parse(rrule: &str) -> Result<Repeat> {
        let s = rrule.trim().trim_start_matches("RRULE:");
        let mut r = Repeat::daily();
        let mut freq = None;
        for part in s.split(';').filter(|p| !p.is_empty()) {
            let (k, v) = part.split_once('=').ok_or_else(|| invalid("That repeat rule could not be read."))?;
            match k.to_ascii_uppercase().as_str() {
                "FREQ" => {
                    freq = Some(match v {
                        "DAILY" => Freq::Daily,
                        "WEEKLY" => Freq::Weekly,
                        "MONTHLY" => Freq::Monthly,
                        "YEARLY" => Freq::Yearly,
                        _ => return Err(invalid("Campaign HQ repeats things daily, weekly, monthly or yearly.")),
                    })
                }
                "INTERVAL" => r.interval = v.parse().ok().filter(|n| (1..=52).contains(n)).ok_or_else(|| invalid("Please repeat every 1 to 52."))?,
                "COUNT" => r.count = Some(v.parse().ok().filter(|n| (1..=1000).contains(n)).ok_or_else(|| invalid("Please repeat 1 to 1000 times."))?),
                "UNTIL" => {
                    let d = v.get(..8).unwrap_or("");
                    r.until = Some(NaiveDate::parse_from_str(d, "%Y%m%d").map_err(|_| invalid("The last day could not be read."))?);
                }
                "BYMONTHDAY" => r.month_day = Some(v.parse().ok().filter(|n: &i32| (1..=31).contains(n) || *n == -1).ok_or_else(|| invalid("Please pick a day of the month."))?),
                "BYDAY" => {
                    for d in v.split(',') {
                        let (n, c) = d.split_at(d.len().saturating_sub(2));
                        let w = from_code(c).ok_or_else(|| invalid("A day in the repeat rule could not be read."))?;
                        if n.is_empty() {
                            r.days.push(w);
                        } else {
                            let n: i32 = n.trim_start_matches('+').parse().map_err(|_| invalid("A day in the repeat rule could not be read."))?;
                            r.nth = Some((n, w));
                        }
                    }
                }
                "WKST" => {}
                _ => return Err(invalid("That repeat rule has parts Campaign HQ does not use.")),
            }
        }
        r.freq = freq.ok_or_else(|| invalid("That repeat rule could not be read."))?;
        if r.freq != Freq::Weekly && !r.days.is_empty() {
            if r.freq == Freq::Daily && r.days.len() == 5 && WEEKDAYS.iter().all(|d| r.days.contains(d)) {
                // "Every weekday" written as DAILY;BYDAY=MO..FR.
                r.freq = Freq::Weekly;
            } else {
                return Err(invalid("That repeat rule has parts Campaign HQ does not use."));
            }
        }
        Ok(r)
    }

    /// From the form: `{ every: day|weekday|week|month|year, interval, days: ["mon"], monthly: date|nth, until, count }`.
    pub fn from_form(v: &Value, start: NaiveDate) -> Result<Repeat> {
        if let Some(s) = v.as_str() {
            return Repeat::parse(s);
        }
        let every = v["every"].as_str().unwrap_or("week");
        let interval = v["interval"].as_u64().unwrap_or(1).clamp(1, 52) as u32;
        let mut r = match every {
            "day" => Repeat::daily(),
            "weekday" | "weekdays" => Repeat::weekly(&WEEKDAYS),
            "week" => {
                let mut days: Vec<Weekday> = v["days"].as_array().map(|a| a.iter().filter_map(|d| d.as_str().and_then(from_key)).collect()).unwrap_or_default();
                if days.is_empty() {
                    days.push(start.weekday());
                }
                Repeat::weekly(&days)
            }
            "month" => {
                let mut r = Repeat { freq: Freq::Monthly, ..Repeat::daily() };
                if v["monthly"].as_str() == Some("nth") {
                    r.nth = Some((nth_of(start), start.weekday()));
                } else if v["monthly"].as_str() == Some("last") {
                    r.month_day = Some(-1);
                } else {
                    r.month_day = Some(start.day() as i32);
                }
                r
            }
            "year" => Repeat { freq: Freq::Yearly, ..Repeat::daily() },
            _ => return Err(invalid("Please pick how often it repeats.")),
        };
        if every != "weekday" {
            r.interval = interval;
        }
        if let Some(u) = v["until"].as_str().filter(|s| !s.is_empty()) {
            let d = time::parse_date(u)?;
            if d < start {
                return Err(invalid("The last day is before the first."));
            }
            r.until = Some(d);
        }
        if let Some(c) = v["count"].as_u64().filter(|c| *c > 0) {
            if c > 1000 {
                return Err(invalid("Please repeat 1 to 1000 times."));
            }
            r.count = Some(c as u32);
        }
        Ok(r)
    }

    /// The form's fields back (for editing).
    pub fn to_form(&self, start: NaiveDate) -> Value {
        let every = match self.freq {
            Freq::Daily => "day",
            Freq::Weekly if self.is_weekdays() => "weekday",
            Freq::Weekly => "week",
            Freq::Monthly => "month",
            Freq::Yearly => "year",
        };
        let days: Vec<&str> = if self.days.is_empty() && self.freq == Freq::Weekly { vec![day_key(start.weekday())] } else { self.days.iter().map(|d| day_key(*d)).collect() };
        json!({
            "every": every, "interval": self.interval, "days": days,
            "monthly": if self.nth.is_some() { "nth" } else if self.month_day == Some(-1) { "last" } else { "date" },
            "until": self.until.map(|d| d.to_string()), "count": self.count,
        })
    }

    /// "Every weekday", "Every 2 weeks on Monday and Wednesday", "Monthly on the 2nd Tuesday, 6 times".
    pub fn describe(&self, start: NaiveDate) -> String {
        let n = self.interval;
        let mut s = match self.freq {
            Freq::Daily if n == 1 => "Every day".to_string(),
            Freq::Daily => format!("Every {n} days"),
            Freq::Weekly if self.is_weekdays() => "Every weekday".to_string(),
            Freq::Weekly => {
                let mut d = if self.days.is_empty() { vec![start.weekday()] } else { self.days.clone() };
                d.sort_by_key(|w| w.num_days_from_monday());
                let names: Vec<&str> = d.iter().map(|w| day_word(*w)).collect();
                let list = match names.len() {
                    0 | 1 => names.join(""),
                    k => format!("{} and {}", names[..k - 1].join(", "), names[k - 1]),
                };
                if n == 1 { format!("Every {list}") } else { format!("Every {n} weeks on {list}") }
            }
            Freq::Monthly => {
                let what = match (self.nth, self.month_day) {
                    (Some((k, w)), _) => format!("the {} {}", ordinal(k), day_word(w)),
                    (None, Some(-1)) => "the last day".to_string(),
                    (None, Some(d)) => format!("the {}", ord_num(d as u32)),
                    (None, None) => format!("the {}", ord_num(start.day())),
                };
                if n == 1 { format!("Monthly on {what}") } else { format!("Every {n} months on {what}") }
            }
            Freq::Yearly if n == 1 => format!("Every year on {}", start.format("%B %-d")),
            Freq::Yearly => format!("Every {n} years on {}", start.format("%B %-d")),
        };
        if let Some(c) = self.count {
            s.push_str(&format!(", {c} times"));
        }
        if let Some(u) = self.until {
            s.push_str(&format!(", until {}", u.format("%B %-d, %Y")));
        }
        s
    }

    /// The days it happens from `start` (the first day), between `from` and `to` (inclusive), skipping `except`.
    /// COUNT counts from the first day, skipped days included (as in RFC 5545).
    pub fn dates(&self, start: NaiveDate, from: NaiveDate, to: NaiveDate, except: &[NaiveDate]) -> Vec<NaiveDate> {
        let mut out = Vec::new();
        let last = match self.until {
            Some(u) => u.min(to),
            None => to,
        };
        let mut n = 0u32;
        let mut push = |d: NaiveDate, out: &mut Vec<NaiveDate>| -> bool {
            if d < start {
                return true;
            }
            if d > last {
                return false;
            }
            n += 1;
            if self.count.is_some_and(|c| n > c) {
                return false;
            }
            if d >= from && !except.contains(&d) {
                out.push(d);
            }
            true
        };
        let step = self.interval.max(1) as i64;
        match self.freq {
            Freq::Daily => {
                let mut d = start;
                for _ in 0..5000 {
                    if !push(d, &mut out) {
                        break;
                    }
                    d += Duration::days(step);
                }
            }
            Freq::Weekly => {
                let mut days = if self.days.is_empty() { vec![start.weekday()] } else { self.days.clone() };
                days.sort_by_key(|w| w.num_days_from_monday());
                days.dedup();
                let mut monday = start - Duration::days(start.weekday().num_days_from_monday() as i64);
                'w: for _ in 0..3000 {
                    for w in &days {
                        let d = monday + Duration::days(w.num_days_from_monday() as i64);
                        if !push(d, &mut out) {
                            break 'w;
                        }
                    }
                    monday += Duration::weeks(step);
                }
            }
            Freq::Monthly => {
                let (mut y, mut m) = (start.year(), start.month());
                for _ in 0..1200 {
                    let d = match (self.nth, self.month_day) {
                        (Some((k, w)), _) => nth_weekday(y, m, k, w),
                        (None, Some(md)) => month_day(y, m, md),
                        (None, None) => month_day(y, m, start.day() as i32),
                    };
                    if let Some(d) = d {
                        if !push(d, &mut out) {
                            break;
                        }
                    } else if NaiveDate::from_ymd_opt(y, m, 1).is_some_and(|f| f > last) {
                        break;
                    }
                    m += step as u32;
                    while m > 12 {
                        m -= 12;
                        y += 1;
                    }
                }
            }
            Freq::Yearly => {
                for k in 0..200 {
                    let y = start.year() + k * step as i32;
                    match NaiveDate::from_ymd_opt(y, start.month(), start.day()) {
                        Some(d) => {
                            if !push(d, &mut out) {
                                break;
                            }
                        }
                        None => {
                            if y > last.year() {
                                break;
                            }
                        }
                    }
                }
            }
        }
        out
    }
}

fn ord_num(d: u32) -> String {
    let suf = match (d % 10, d % 100) {
        (1, x) if x != 11 => "st",
        (2, x) if x != 12 => "nd",
        (3, x) if x != 13 => "rd",
        _ => "th",
    };
    format!("{d}{suf}")
}

/// Which "nth weekday" of its month a date is (5th counts as last).
pub fn nth_of(d: NaiveDate) -> i32 {
    let k = ((d.day() - 1) / 7 + 1) as i32;
    if k >= 5 { -1 } else { k }
}

fn month_day(y: i32, m: u32, md: i32) -> Option<NaiveDate> {
    if md == -1 {
        let next = if m == 12 { NaiveDate::from_ymd_opt(y + 1, 1, 1)? } else { NaiveDate::from_ymd_opt(y, m + 1, 1)? };
        return Some(next - Duration::days(1));
    }
    // A day the month does not have (the 31st in April) is skipped, as Google does.
    NaiveDate::from_ymd_opt(y, m, md as u32)
}

fn nth_weekday(y: i32, m: u32, k: i32, w: Weekday) -> Option<NaiveDate> {
    if k == -1 {
        let mut d = month_day(y, m, -1)?;
        while d.weekday() != w {
            d -= Duration::days(1);
        }
        return Some(d);
    }
    let mut d = NaiveDate::from_ymd_opt(y, m, 1)?;
    while d.weekday() != w {
        d += Duration::days(1);
    }
    d += Duration::weeks((k - 1) as i64);
    (d.month() == m).then_some(d)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn d(s: &str) -> NaiveDate {
        NaiveDate::parse_from_str(s, "%Y-%m-%d").unwrap()
    }

    #[test]
    fn round_trips_and_words() {
        for s in ["FREQ=DAILY", "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR", "FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;COUNT=6", "FREQ=MONTHLY;BYDAY=2TU", "FREQ=MONTHLY;BYMONTHDAY=-1;UNTIL=20270630", "FREQ=YEARLY"] {
            assert_eq!(Repeat::parse(s).unwrap().to_rrule(), s);
        }
        let start = d("2026-12-21");
        assert_eq!(Repeat::parse("FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR").unwrap().describe(start), "Every weekday");
        assert_eq!(Repeat::parse("FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE").unwrap().describe(start), "Every 2 weeks on Monday and Wednesday");
        assert_eq!(Repeat::parse("FREQ=MONTHLY;BYDAY=2TU;COUNT=6").unwrap().describe(start), "Monthly on the 2nd Tuesday, 6 times");
        assert_eq!(Repeat::parse("RRULE:FREQ=DAILY;BYDAY=MO,TU,WE,TH,FR").unwrap().describe(start), "Every weekday");
        assert!(Repeat::parse("FREQ=HOURLY").is_err());
        assert!(Repeat::parse("FREQ=WEEKLY;BYSETPOS=1").is_err());
        let f = Repeat::from_form(&json!({ "every": "month", "monthly": "nth" }), d("2027-01-12")).unwrap();
        assert_eq!(f.to_rrule(), "FREQ=MONTHLY;BYDAY=2TU");
        assert_eq!(Repeat::from_form(&f.to_form(d("2027-01-12")), d("2027-01-12")).unwrap(), f);
    }

    #[test]
    fn expands_weeks_months_and_ends() {
        let r = Repeat::weekly(&WEEKDAYS);
        let v = r.dates(d("2026-12-23"), d("2026-12-21"), d("2027-01-03"), &[d("2026-12-25")]);
        assert_eq!(v, vec![d("2026-12-23"), d("2026-12-24"), d("2026-12-28"), d("2026-12-29"), d("2026-12-30"), d("2026-12-31"), d("2027-01-01")]);
        // Every 2 weeks on Monday and Wednesday, 5 times (counted from the first day).
        let r = Repeat::parse("FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;COUNT=5").unwrap();
        let v = r.dates(d("2026-12-23"), d("2026-12-01"), d("2027-12-31"), &[]);
        assert_eq!(v, vec![d("2026-12-23"), d("2027-01-04"), d("2027-01-06"), d("2027-01-18"), d("2027-01-20")]);
        // The 31st skips short months; the last day never does.
        let r = Repeat::parse("FREQ=MONTHLY;BYMONTHDAY=31").unwrap();
        assert_eq!(r.dates(d("2027-01-31"), d("2027-01-01"), d("2027-05-31"), &[]), vec![d("2027-01-31"), d("2027-03-31"), d("2027-05-31")]);
        let r = Repeat::parse("FREQ=MONTHLY;BYMONTHDAY=-1;UNTIL=20280331").unwrap();
        let v = r.dates(d("2027-12-31"), d("2027-01-01"), d("2029-01-01"), &[]);
        assert_eq!(v, vec![d("2027-12-31"), d("2028-01-31"), d("2028-02-29"), d("2028-03-31")]);
        // 2nd Tuesday and last Friday.
        let r = Repeat::parse("FREQ=MONTHLY;BYDAY=2TU").unwrap();
        assert_eq!(r.dates(d("2027-01-12"), d("2027-01-01"), d("2027-03-31"), &[]), vec![d("2027-01-12"), d("2027-02-09"), d("2027-03-09")]);
        let r = Repeat::parse("FREQ=MONTHLY;BYDAY=-1FR").unwrap();
        assert_eq!(r.dates(d("2027-01-29"), d("2027-01-01"), d("2027-03-31"), &[]), vec![d("2027-01-29"), d("2027-02-26"), d("2027-03-26")]);
        // Feb 29 yearly only lands in leap years.
        let r = Repeat::parse("FREQ=YEARLY").unwrap();
        assert_eq!(r.dates(d("2028-02-29"), d("2028-01-01"), d("2033-01-01"), &[]), vec![d("2028-02-29"), d("2032-02-29")]);
        // Nothing before the first day, and an odd rule never loops forever.
        assert!(Repeat::daily().dates(d("2030-01-01"), d("2026-01-01"), d("2026-12-31"), &[]).is_empty());
        assert_eq!(nth_of(d("2027-01-29")), -1);
        assert_eq!(nth_of(d("2027-01-12")), 2);
    }
}
