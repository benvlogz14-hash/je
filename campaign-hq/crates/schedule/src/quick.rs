//! Quick add: "Lunch with the teachers union Friday 1pm for 30 min at Luigi's" becomes a title, a day, a start and
//! end time, a place and a guessed type. Pure functions, so they are tested without a database.

use chrono::{Datelike, Duration, NaiveDate, NaiveTime, Weekday};
use serde::Serialize;

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct Quick {
    pub title: String,
    pub date: Option<NaiveDate>,
    pub start: Option<NaiveTime>,
    pub end: Option<NaiveTime>,
    pub minutes: Option<i64>,
    pub location: Option<String>,
    pub type_key: Option<String>,
    pub all_day: bool,
}

const MONTHS: [&str; 12] = [
    "jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec",
];

fn clean(w: &str) -> String {
    w.trim_matches(|c: char| c == ',' || c == '.' || c == '!' || c == '?' || c == ';')
        .to_lowercase()
}

fn weekday(w: &str) -> Option<Weekday> {
    let w = w.trim_end_matches('s'); // "fridays" read as friday
    Some(match w {
        "mon" | "monday" => Weekday::Mon,
        "tue" | "tues" | "tuesday" => Weekday::Tue,
        "wed" | "weds" | "wednesday" => Weekday::Wed,
        "thu" | "thur" | "thurs" | "thursday" => Weekday::Thu,
        "fri" | "friday" => Weekday::Fri,
        "sat" | "saturday" => Weekday::Sat,
        "sun" | "sunday" => Weekday::Sun,
        _ => return None,
    })
}

fn month(w: &str) -> Option<u32> {
    if w.len() < 3 {
        return None;
    }
    let p = &w[..3];
    let i = MONTHS.iter().position(|m| *m == p)?;
    let full = [
        "january", "february", "march", "april", "may", "june", "july", "august", "september",
        "october", "november", "december",
    ][i];
    if full.starts_with(w) || w == "sept" {
        Some(i as u32 + 1)
    } else {
        None
    }
}

fn day_num(w: &str) -> Option<u32> {
    let d = w
        .trim_end_matches("st")
        .trim_end_matches("nd")
        .trim_end_matches("rd")
        .trim_end_matches("th");
    let n: u32 = d.parse().ok()?;
    (1..=31).contains(&n).then_some(n)
}

/// The next date on or after `today` for that month and day (this year, or next year when it has passed).
fn upcoming(today: NaiveDate, m: u32, d: u32, year: Option<i32>) -> Option<NaiveDate> {
    if let Some(y) = year {
        return NaiveDate::from_ymd_opt(y, m, d);
    }
    let this = NaiveDate::from_ymd_opt(today.year(), m, d)?;
    if this >= today {
        Some(this)
    } else {
        NaiveDate::from_ymd_opt(today.year() + 1, m, d)
    }
}

/// "1pm", "1:30pm", "13:00", "noon", "midnight", "1" (with `ampm` from the next word).
fn parse_time(w: &str, next: Option<&str>, bare_ok: bool) -> Option<(NaiveTime, bool)> {
    match w {
        "noon" | "midday" => return Some((NaiveTime::from_hms_opt(12, 0, 0)?, false)),
        "midnight" => return Some((NaiveTime::from_hms_opt(0, 0, 0)?, false)),
        _ => {}
    }
    let (body, suffix) = if let Some(b) = w.strip_suffix("am").or_else(|| w.strip_suffix("a.m")) {
        (b, Some(false))
    } else if let Some(b) = w.strip_suffix("pm").or_else(|| w.strip_suffix("p.m")) {
        (b, Some(true))
    } else if let Some(b) = w.strip_suffix('a') {
        (b, Some(false))
    } else if let Some(b) = w.strip_suffix('p') {
        (b, Some(true))
    } else {
        (w, None)
    };
    if body.is_empty() || !body.chars().all(|c| c.is_ascii_digit() || c == ':') {
        return None;
    }
    let (suffix, used_next) = match (suffix, next) {
        (Some(s), _) => (Some(s), false),
        (None, Some("am" | "a.m." | "a.m")) => (Some(false), true),
        (None, Some("pm" | "p.m." | "p.m")) => (Some(true), true),
        _ => (None, false),
    };
    let (h, m) = match body.split_once(':') {
        Some((h, m)) => (h.parse::<u32>().ok()?, m.parse::<u32>().ok()?),
        None => (body.parse::<u32>().ok()?, 0),
    };
    if m > 59 {
        return None;
    }
    let h = match suffix {
        Some(pm) => {
            if !(1..=12).contains(&h) {
                return None;
            }
            match (pm, h) {
                (true, 12) => 12,
                (true, h) => h + 12,
                (false, 12) => 0,
                (false, h) => h,
            }
        }
        None => {
            if body.contains(':') {
                if h > 23 {
                    return None;
                }
                // "3:30" with no am/pm: an afternoon guess for small hours, as people write them.
                if (1..=6).contains(&h) {
                    h + 12
                } else {
                    h
                }
            } else if bare_ok && (1..=12).contains(&h) {
                if (1..=6).contains(&h) || h == 12 {
                    if h == 12 {
                        12
                    } else {
                        h + 12
                    }
                } else {
                    h
                }
            } else {
                return None;
            }
        }
    };
    Some((NaiveTime::from_hms_opt(h, m, 0)?, used_next))
}

fn unit_minutes(u: &str) -> Option<i64> {
    Some(match u {
        "m" | "min" | "mins" | "minute" | "minutes" => 1,
        "h" | "hr" | "hrs" | "hour" | "hours" => 60,
        _ => return None,
    })
}

/// "30min", "1h", "1.5h", "90m" in one word.
fn compact_duration(w: &str) -> Option<i64> {
    let idx = w.find(|c: char| c.is_ascii_alphabetic())?;
    let (n, u) = w.split_at(idx);
    let n: f64 = n.parse().ok()?;
    let per = unit_minutes(u)?;
    Some((n * per as f64).round() as i64)
}

/// The type a few telling words point at (the keys seeded in [`crate::model::DEFAULT_TYPES`]).
pub fn guess_type(text: &str) -> Option<&'static str> {
    let t = text.to_lowercase();
    let has = |w: &str| t.contains(w);
    Some(if has("call time") || has("call-time") || has("donor calls") {
        "call_time"
    } else if has("fundraiser") || has("house party") || has("reception") {
        "fundraiser"
    } else if has("donor") {
        "donor_meeting"
    } else if has("door knock") || has("canvass") || has("knock doors") || has("doors") {
        "canvass"
    } else if has("phone bank") || has("phonebank") {
        "phone_bank"
    } else if has("debate") || has("forum") || has("candidate night") {
        "forum"
    } else if has("endorsement") || has("questionnaire") {
        "endorsement"
    } else if has("interview") || has("press") || has("reporter") || has("radio") || has("tv ") {
        "press"
    } else if has("filming") || has("recording") || has("shoot") {
        "recording"
    } else if has("meet and greet") || has("meet & greet") || has("coffee with") {
        "meet_greet"
    } else if has("staff meeting") || has("team meeting") || has("standup") || has("check-in") {
        "staff"
    } else if has("prep") || has("practice") {
        "prep"
    } else if has("deadline") || has("due") {
        "deadline"
    } else if has("drive to") || has("travel") || has("flight") {
        "travel"
    } else if has("dentist") || has("doctor") || has("family") || has("personal") {
        "personal"
    } else if has("parade") || has("festival") || has("fair") || has("church") || has("cleanup") {
        "community"
    } else {
        return None;
    })
}

/// Reads a quick-add line. `today` is the campaign's local date.
pub fn parse(text: &str, today: NaiveDate) -> Quick {
    let words: Vec<&str> = text.split_whitespace().collect();
    let low: Vec<String> = words.iter().map(|w| clean(w)).collect();
    let n = words.len();
    let mut used = vec![false; n];
    let mut q = Quick::default();
    let mark = |used: &mut Vec<bool>, from: usize, to: usize| {
        for u in used.iter_mut().take(to).skip(from) {
            *u = true;
        }
    };
    let connector = |w: &str| matches!(w, "at" | "on" | "from" | "by" | "this" | "@");

    let mut i = 0;
    while i < n {
        let w = low[i].as_str();
        let next = low.get(i + 1).map(|s| s.as_str());
        let prev_at = i > 0 && !used[i - 1] && matches!(low[i - 1].as_str(), "at" | "@" | "from");

        // All day.
        if w == "all" && next == Some("day") {
            q.all_day = true;
            mark(&mut used, i, i + 2);
            i += 2;
            continue;
        }
        // Durations: "for 30 min", "for an hour", "for 1.5 hours", "for half an hour", "for 90m".
        if w == "for" {
            if let Some(nx) = next {
                if let Some(m) = compact_duration(nx) {
                    q.minutes = Some(m);
                    mark(&mut used, i, i + 2);
                    i += 2;
                    continue;
                }
                let unit = low.get(i + 2).map(|s| s.as_str()).and_then(unit_minutes);
                let amount = match nx {
                    "a" | "an" | "one" => Some(1.0),
                    "two" => Some(2.0),
                    "three" => Some(3.0),
                    _ => nx.parse::<f64>().ok(),
                };
                if let (Some(a), Some(u)) = (amount, unit) {
                    q.minutes = Some((a * u as f64).round() as i64);
                    mark(&mut used, i, i + 3);
                    i += 3;
                    continue;
                }
                if nx == "half" && low.get(i + 3).map(|s| s.as_str()) == Some("hour") {
                    q.minutes = Some(30);
                    mark(&mut used, i, i + 4);
                    i += 4;
                    continue;
                }
            }
        }
        // A time range in one word: "1-2pm", "10am-noon".
        if let Some((a, b)) = w.split_once('-') {
            if !a.is_empty() && !b.is_empty() {
                let b_suffix_pm = b.ends_with("pm") || b.ends_with('p');
                let a2 = if a.chars().all(|c| c.is_ascii_digit() || c == ':') {
                    format!("{a}{}", if b_suffix_pm { "pm" } else if b.ends_with("am") { "am" } else { "" })
                } else {
                    a.to_string()
                };
                if let (Some((s, _)), Some((e, _))) = (parse_time(&a2, None, true), parse_time(b, None, true)) {
                    q.start = Some(s);
                    q.end = Some(e);
                    let from = if i > 0 && connector(&low[i - 1]) { i - 1 } else { i };
                    mark(&mut used, from, i + 1);
                    i += 1;
                    continue;
                }
            }
        }
        // A time, maybe followed by "to/until/-" and another time.
        if q.start.is_none() || q.end.is_none() {
            if let Some((t, used_next)) = parse_time(w, next, prev_at) {
                let mut j = i + 1 + usize::from(used_next);
                let from = if i > 0 && connector(&low[i - 1]) { i - 1 } else { i };
                if q.start.is_none() {
                    q.start = Some(t);
                    // "1pm to 3pm", "1 to 3pm", "from 2 until 4"
                    if let Some(sep) = low.get(j).map(|s| s.as_str()) {
                        if matches!(sep, "to" | "until" | "till" | "-" | "and") {
                            let nn = low.get(j + 2).map(|s| s.as_str());
                            if let Some(w2) = low.get(j + 1) {
                                if let Some((t2, un2)) = parse_time(w2, nn, true) {
                                    q.end = Some(t2);
                                    // "1 to 3pm": the first time takes the second's half of the day.
                                    if !w.contains('m') && !used_next && t2.format("%p").to_string() == "PM" && t < t2 {
                                        let (h, m) = (t.format("%H").to_string().parse::<u32>().unwrap_or(0), t.format("%M").to_string().parse::<u32>().unwrap_or(0));
                                        if h < 12 && h + 12 < 24 {
                                            if let Some(pm) = NaiveTime::from_hms_opt(h + 12, m, 0) {
                                                if pm < t2 {
                                                    q.start = Some(pm);
                                                }
                                            }
                                        }
                                    }
                                    j += 2 + usize::from(un2);
                                }
                            }
                        }
                    }
                } else {
                    q.end = Some(t);
                }
                mark(&mut used, from, j);
                i = j;
                continue;
            }
        }
        // Dates.
        if q.date.is_none() {
            let consumed: Option<(NaiveDate, usize)> = match w {
                "today" | "tonight" => Some((today, 1)),
                "tomorrow" | "tmrw" | "tmr" => Some((today + Duration::days(1), 1)),
                "next" => next.and_then(weekday).map(|wd| {
                    let mut d = today + Duration::days(1);
                    while d.weekday() != wd {
                        d += Duration::days(1);
                    }
                    (d, 2)
                }),
                _ => {
                    if let Some(wd) = weekday(w) {
                        let mut d = today;
                        while d.weekday() != wd {
                            d += Duration::days(1);
                        }
                        Some((d, 1))
                    } else if let Some(m) = month(w) {
                        // "dec 22", "december 22nd 2027"
                        next.and_then(day_num).and_then(|d| {
                            let y = low.get(i + 2).and_then(|y| y.parse::<i32>().ok()).filter(|y| (2000..2100).contains(y));
                            upcoming(today, m, d, y).map(|date| (date, if y.is_some() { 3 } else { 2 }))
                        })
                    } else if let (Some(d), Some(m)) = (day_num(w), next.and_then(month)) {
                        // "22 december"
                        upcoming(today, m, d, None).map(|date| (date, 2))
                    } else if let Ok(d) = NaiveDate::parse_from_str(w, "%Y-%m-%d") {
                        Some((d, 1))
                    } else if w.contains('/') {
                        let parts: Vec<&str> = w.split('/').collect();
                        match parts.as_slice() {
                            [m, d] => m.parse().ok().zip(d.parse().ok()).and_then(|(m, d)| upcoming(today, m, d, None)).map(|x| (x, 1)),
                            [m, d, y] => {
                                let y: Option<i32> = y.parse().ok().map(|y: i32| if y < 100 { 2000 + y } else { y });
                                m.parse().ok().zip(d.parse().ok()).zip(y).and_then(|((m, d), y)| NaiveDate::from_ymd_opt(y, m, d)).map(|x| (x, 1))
                            }
                            _ => None,
                        }
                    } else {
                        None
                    }
                }
            };
            if let Some((d, len)) = consumed {
                q.date = Some(d);
                if w == "tonight" && q.start.is_none() {
                    // filled below if no time is given
                }
                let from = if i > 0 && connector(&low[i - 1]) && !used[i - 1] { i - 1 } else { i };
                mark(&mut used, from, i + len);
                i += len;
                continue;
            }
        }
        i += 1;
    }

    // What is left: the title, and a place after the last "at" / "@".
    let rest: Vec<(usize, &str)> = words.iter().enumerate().filter(|(k, _)| !used[*k]).map(|(k, w)| (k, *w)).collect();
    let at_pos = rest.iter().rposition(|(k, _)| matches!(low[*k].as_str(), "at" | "@" | "in"));
    let (title_words, place_words) = match at_pos {
        Some(p) if p + 1 < rest.len() && p > 0 && low[rest[p].0] != "in" => (&rest[..p], &rest[p + 1..]),
        _ => (&rest[..], &rest[0..0]),
    };
    let join = |ws: &[(usize, &str)]| {
        ws.iter()
            .map(|(_, w)| *w)
            .collect::<Vec<_>>()
            .join(" ")
            .trim_matches(|c: char| c == ',' || c == '-' || c.is_whitespace())
            .to_string()
    };
    q.title = join(title_words);
    let place = join(place_words);
    if !place.is_empty() {
        q.location = Some(place);
    }
    if q.title.is_empty() {
        q.title = text.trim().to_string();
    }
    if low.iter().any(|w| w == "tonight") && q.start.is_none() {
        q.start = NaiveTime::from_hms_opt(19, 0, 0);
    }
    q.type_key = guess_type(text).map(str::to_string);
    if q.start.is_none() && (q.date.is_some() || q.type_key.as_deref() == Some("deadline")) {
        q.all_day = true;
    }
    if q.all_day {
        q.start = None;
        q.end = None;
    }
    if let (Some(s), Some(e)) = (q.start, q.end) {
        if e > s && q.minutes.is_none() {
            q.minutes = Some((e - s).num_minutes());
        }
    }
    q
}

#[cfg(test)]
mod tests {
    use super::*;

    fn d(s: &str) -> NaiveDate {
        NaiveDate::parse_from_str(s, "%Y-%m-%d").unwrap()
    }
    fn t(h: u32, m: u32) -> Option<NaiveTime> {
        NaiveTime::from_hms_opt(h, m, 0)
    }

    // 2026-12-21 is a Monday.
    const TODAY: &str = "2026-12-21";

    #[test]
    fn the_example_from_the_brief() {
        let q = parse("Lunch with the teachers union Friday 1pm for 30 min at Luigi's", d(TODAY));
        assert_eq!(q.title, "Lunch with the teachers union");
        assert_eq!(q.date, Some(d("2026-12-25")));
        assert_eq!(q.start, t(13, 0));
        assert_eq!(q.minutes, Some(30));
        assert_eq!(q.location.as_deref(), Some("Luigi's"));
        assert!(!q.all_day);
    }

    #[test]
    fn ranges_and_words() {
        let q = parse("Call time tomorrow 6-8pm", d(TODAY));
        assert_eq!(q.title, "Call time");
        assert_eq!(q.date, Some(d("2026-12-22")));
        assert_eq!((q.start, q.end), (t(18, 0), t(20, 0)));
        assert_eq!(q.minutes, Some(120));
        assert_eq!(q.type_key.as_deref(), Some("call_time"));

        let q = parse("Forum at the library from 7 to 9pm on Jan 6", d(TODAY));
        assert_eq!(q.title, "Forum");
        assert_eq!(q.location.as_deref(), Some("the library"));
        assert_eq!((q.start, q.end), (t(19, 0), t(21, 0)));
        assert_eq!(q.date, Some(d("2027-01-06")));
        assert_eq!(q.type_key.as_deref(), Some("forum"));

        let q = parse("Coffee with Sam at 10:30am today for an hour", d(TODAY));
        assert_eq!(q.title, "Coffee with Sam");
        assert_eq!(q.start, t(10, 30));
        assert_eq!(q.minutes, Some(60));
        assert_eq!(q.date, Some(d(TODAY)));
        assert!(q.location.is_none());

        let q = parse("Radio interview noon 12/30", d(TODAY));
        assert_eq!(q.start, t(12, 0));
        assert_eq!(q.date, Some(d("2026-12-30")));
        assert_eq!(q.type_key.as_deref(), Some("press"));
    }

    #[test]
    fn no_time_means_all_day_and_next_weekday() {
        let q = parse("Filing deadline next Monday", d(TODAY));
        assert!(q.all_day);
        assert_eq!(q.date, Some(d("2026-12-28")));
        assert_eq!(q.type_key.as_deref(), Some("deadline"));

        let q = parse("Staff meeting at 9", d(TODAY));
        assert_eq!(q.start, t(9, 0));
        assert_eq!(q.date, None);
        assert_eq!(q.title, "Staff meeting");
    }

    #[test]
    fn odd_input_never_panics() {
        for s in ["", "   ", "at", "for", "1-", "-2pm", "99:99pm", "12/40", "@ @ @", "for half an", "next", "dec"] {
            let _ = parse(s, d(TODAY));
        }
    }
}
