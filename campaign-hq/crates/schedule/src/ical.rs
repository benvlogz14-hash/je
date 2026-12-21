//! iCalendar (RFC 5545): our schedule as a feed for phones, and other calendars read through their secret iCal
//! address. Hand-written on purpose: the feed needs a handful of properties and the reader a forgiving subset.

use chrono::{DateTime, Datelike, Duration, NaiveDate, NaiveDateTime, NaiveTime, TimeZone, Utc, Weekday};
use chrono_tz::Tz;

// ------------------------------------------------------------------------------------------------------------
// Writing the feed

/// One event as the feed writes it.
#[derive(Clone, Debug)]
pub struct FeedEvent {
    pub uid: String,
    pub title: String,
    pub location: Option<String>,
    pub description: Option<String>,
    pub start_at: DateTime<Utc>,
    pub end_at: DateTime<Utc>,
    pub all_day: bool,
    pub start_date: NaiveDate,
    /// Inclusive, as we store it.
    pub end_date: NaiveDate,
    pub tentative: bool,
    pub transparent: bool,
    pub updated: DateTime<Utc>,
    pub url: Option<String>,
}

/// Escapes a TEXT value: backslash, semicolon, comma and newlines.
pub fn escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '\\' => out.push_str("\\\\"),
            ';' => out.push_str("\\;"),
            ',' => out.push_str("\\,"),
            '\n' => out.push_str("\\n"),
            '\r' => {}
            c if c.is_control() => {}
            c => out.push(c),
        }
    }
    out
}

/// Folds a content line at 75 octets (never inside a UTF-8 character) with CRLF and one space.
pub fn fold(line: &str) -> String {
    let mut out = String::new();
    let mut count = 0usize;
    for c in line.chars() {
        let len = c.len_utf8();
        if count + len > 75 {
            out.push_str("\r\n ");
            count = 1;
        }
        out.push(c);
        count += len;
    }
    out.push_str("\r\n");
    out
}

fn utc_stamp(dt: DateTime<Utc>) -> String {
    dt.format("%Y%m%dT%H%M%SZ").to_string()
}

/// The whole feed. Private events must already be reduced to "Busy" by the caller.
pub fn write_feed(name: &str, events: &[FeedEvent], now: DateTime<Utc>) -> String {
    let mut s = String::new();
    let mut line = |l: String| s.push_str(&fold(&l));
    line("BEGIN:VCALENDAR".into());
    line("VERSION:2.0".into());
    line("PRODID:-//Campaign HQ//Schedule feed 1.0//EN".into());
    line("CALSCALE:GREGORIAN".into());
    line("METHOD:PUBLISH".into());
    line(format!("NAME:{}", escape(name)));
    line(format!("X-WR-CALNAME:{}", escape(name)));
    line("REFRESH-INTERVAL;VALUE=DURATION:PT1H".into());
    line("X-PUBLISHED-TTL:PT1H".into());
    for e in events {
        line("BEGIN:VEVENT".into());
        line(format!("UID:{}", e.uid));
        line(format!("DTSTAMP:{}", utc_stamp(now)));
        line(format!("LAST-MODIFIED:{}", utc_stamp(e.updated)));
        line(format!("SEQUENCE:{}", e.updated.timestamp().max(0) / 60 % 1_000_000_000));
        if e.all_day {
            line(format!("DTSTART;VALUE=DATE:{}", e.start_date.format("%Y%m%d")));
            let end = e.end_date.succ_opt().unwrap_or(e.end_date);
            line(format!("DTEND;VALUE=DATE:{}", end.format("%Y%m%d")));
        } else {
            line(format!("DTSTART:{}", utc_stamp(e.start_at)));
            line(format!("DTEND:{}", utc_stamp(e.end_at)));
        }
        line(format!("SUMMARY:{}", escape(&e.title)));
        if let Some(l) = e.location.as_deref().filter(|l| !l.is_empty()) {
            line(format!("LOCATION:{}", escape(l)));
        }
        if let Some(d) = e.description.as_deref().filter(|d| !d.is_empty()) {
            line(format!("DESCRIPTION:{}", escape(d)));
        }
        if let Some(u) = e.url.as_deref().filter(|u| u.starts_with("https://") || u.starts_with("http://")) {
            line(format!("URL:{u}"));
        }
        line(format!("STATUS:{}", if e.tentative { "TENTATIVE" } else { "CONFIRMED" }));
        line(format!("TRANSP:{}", if e.transparent || e.all_day { "TRANSPARENT" } else { "OPAQUE" }));
        line("END:VEVENT".into());
    }
    line("END:VCALENDAR".into());
    s
}

// ------------------------------------------------------------------------------------------------------------
// Reading other calendars

#[derive(Clone, Debug, PartialEq)]
pub enum ITime {
    Date(NaiveDate),
    Utc(DateTime<Utc>),
    /// Wall-clock time in a named zone (None = "floating": the campaign's zone).
    Local(NaiveDateTime, Option<Tz>),
}

impl ITime {
    pub fn is_date(&self) -> bool {
        matches!(self, ITime::Date(_))
    }
    pub fn to_utc(&self, tz: Tz) -> DateTime<Utc> {
        match self {
            ITime::Date(d) => local_utc(d.and_time(NaiveTime::MIN), tz),
            ITime::Utc(u) => *u,
            ITime::Local(n, z) => local_utc(*n, z.unwrap_or(tz)),
        }
    }
    fn naive(&self, tz: Tz) -> NaiveDateTime {
        match self {
            ITime::Date(d) => d.and_time(NaiveTime::MIN),
            ITime::Utc(u) => u.with_timezone(&tz).naive_local(),
            ITime::Local(n, _) => *n,
        }
    }
    fn zone(&self, tz: Tz) -> Tz {
        match self {
            ITime::Local(_, Some(z)) => *z,
            _ => tz,
        }
    }
}

fn local_utc(n: NaiveDateTime, tz: Tz) -> DateTime<Utc> {
    match tz.from_local_datetime(&n) {
        chrono::LocalResult::Single(d) => d.with_timezone(&Utc),
        chrono::LocalResult::Ambiguous(a, _) => a.with_timezone(&Utc),
        chrono::LocalResult::None => tz
            .from_local_datetime(&(n + Duration::hours(1)))
            .earliest()
            .map(|d| d.with_timezone(&Utc))
            .unwrap_or_else(|| Utc.from_utc_datetime(&n)),
    }
}

#[derive(Clone, Debug, Default)]
pub struct IEvent {
    pub uid: String,
    pub summary: String,
    pub location: Option<String>,
    pub description: Option<String>,
    pub start: Option<ITime>,
    pub end: Option<ITime>,
    pub duration: Option<Duration>,
    pub rrule: Option<String>,
    pub exdates: Vec<ITime>,
    pub recurrence_id: Option<ITime>,
    pub status: Option<String>,
    pub transparent: bool,
    pub private: bool,
}

/// One occurrence, ready to store.
#[derive(Clone, Debug, PartialEq)]
pub struct Occurrence {
    pub key: String,
    pub title: String,
    pub location: Option<String>,
    pub description: Option<String>,
    pub all_day: bool,
    pub start_at: DateTime<Utc>,
    pub end_at: DateTime<Utc>,
    pub start_date: NaiveDate,
    pub end_date: NaiveDate,
    pub tentative: bool,
    pub private: bool,
    pub transparent: bool,
}

/// Turns a few common Windows zone names (Outlook writes them) into IANA ones.
fn zone_of(name: &str) -> Option<Tz> {
    let n = name.trim().trim_matches('"');
    if let Ok(z) = n.parse::<Tz>() {
        return Some(z);
    }
    let mapped = match n {
        "Eastern Standard Time" | "US Eastern Standard Time" => "America/New_York",
        "Central Standard Time" => "America/Chicago",
        "Mountain Standard Time" => "America/Denver",
        "US Mountain Standard Time" => "America/Phoenix",
        "Pacific Standard Time" => "America/Los_Angeles",
        "Alaskan Standard Time" => "America/Anchorage",
        "Hawaiian Standard Time" => "Pacific/Honolulu",
        "GMT Standard Time" => "Europe/London",
        "UTC" | "Coordinated Universal Time" => "UTC",
        _ => return None,
    };
    mapped.parse().ok()
}

fn unescape(v: &str) -> String {
    let mut out = String::new();
    let mut it = v.chars();
    while let Some(c) = it.next() {
        if c == '\\' {
            match it.next() {
                Some('n') | Some('N') => out.push('\n'),
                Some(o) => out.push(o),
                None => {}
            }
        } else {
            out.push(c);
        }
    }
    out
}

fn parse_time(value: &str, params: &[(String, String)]) -> Option<ITime> {
    let v = value.trim();
    let is_date = params.iter().any(|(k, val)| k == "VALUE" && val.eq_ignore_ascii_case("DATE")) || v.len() == 8;
    if is_date {
        return NaiveDate::parse_from_str(&v[..v.len().min(8)], "%Y%m%d").ok().map(ITime::Date);
    }
    if let Some(u) = v.strip_suffix('Z') {
        let n = NaiveDateTime::parse_from_str(u, "%Y%m%dT%H%M%S").ok()?;
        return Some(ITime::Utc(Utc.from_utc_datetime(&n)));
    }
    let n = NaiveDateTime::parse_from_str(v, "%Y%m%dT%H%M%S").ok()?;
    let z = params.iter().find(|(k, _)| k == "TZID").and_then(|(_, z)| zone_of(z));
    Some(ITime::Local(n, z))
}

/// "PT1H30M", "P1D", "-PT15M" (negative durations are ignored).
fn parse_duration(v: &str) -> Option<Duration> {
    let v = v.trim();
    if v.starts_with('-') {
        return None;
    }
    let v = v.trim_start_matches('+').strip_prefix('P')?;
    let mut total = Duration::zero();
    let mut num = String::new();
    let mut in_time = false;
    for c in v.chars() {
        match c {
            'T' => in_time = true,
            d if d.is_ascii_digit() => num.push(d),
            u => {
                let n: i64 = num.parse().ok()?;
                num.clear();
                total += match (u, in_time) {
                    ('W', _) => Duration::weeks(n),
                    ('D', _) => Duration::days(n),
                    ('H', true) => Duration::hours(n),
                    ('M', true) => Duration::minutes(n),
                    ('S', true) => Duration::seconds(n),
                    _ => return None,
                };
            }
        }
    }
    Some(total)
}

/// Unfolds lines and reads every VEVENT. Unknown properties and broken lines are skipped, never fatal.
pub fn parse(text: &str) -> Vec<IEvent> {
    let mut lines: Vec<String> = Vec::new();
    for raw in text.split('\n') {
        let raw = raw.strip_suffix('\r').unwrap_or(raw);
        if (raw.starts_with(' ') || raw.starts_with('\t')) && !lines.is_empty() {
            lines.last_mut().unwrap().push_str(&raw[1..]);
        } else {
            lines.push(raw.to_string());
        }
    }
    let mut out = Vec::new();
    let mut cur: Option<IEvent> = None;
    let mut depth_other = 0usize; // inside VALARM and friends
    for l in lines {
        let Some((head, value)) = split_prop(&l) else { continue };
        let mut parts = head.split(';');
        let name = parts.next().unwrap_or("").to_ascii_uppercase();
        let params: Vec<(String, String)> = parts
            .filter_map(|p| p.split_once('=').map(|(k, v)| (k.to_ascii_uppercase(), v.trim_matches('"').to_string())))
            .collect();
        match (name.as_str(), value) {
            ("BEGIN", v) if v.eq_ignore_ascii_case("VEVENT") => {
                cur = Some(IEvent::default());
                depth_other = 0;
            }
            ("END", v) if v.eq_ignore_ascii_case("VEVENT") => {
                if let Some(e) = cur.take() {
                    if e.start.is_some() {
                        out.push(e);
                    }
                }
            }
            ("BEGIN", _) if cur.is_some() => depth_other += 1,
            ("END", _) if cur.is_some() => depth_other = depth_other.saturating_sub(1),
            _ => {
                let Some(e) = cur.as_mut() else { continue };
                if depth_other > 0 {
                    continue;
                }
                match name.as_str() {
                    "UID" => e.uid = value.trim().to_string(),
                    "SUMMARY" => e.summary = unescape(value),
                    "LOCATION" => e.location = Some(unescape(value)).filter(|s| !s.trim().is_empty()),
                    "DESCRIPTION" => e.description = Some(unescape(value)).filter(|s| !s.trim().is_empty()),
                    "DTSTART" => e.start = parse_time(value, &params),
                    "DTEND" => e.end = parse_time(value, &params),
                    "DURATION" => e.duration = parse_duration(value),
                    "RRULE" => e.rrule = Some(value.trim().to_string()),
                    "EXDATE" => {
                        for v in value.split(',') {
                            if let Some(t) = parse_time(v, &params) {
                                e.exdates.push(t);
                            }
                        }
                    }
                    "RECURRENCE-ID" => e.recurrence_id = parse_time(value, &params),
                    "STATUS" => e.status = Some(value.trim().to_ascii_uppercase()),
                    "TRANSP" => e.transparent = value.trim().eq_ignore_ascii_case("TRANSPARENT"),
                    "CLASS" => e.private = matches!(value.trim().to_ascii_uppercase().as_str(), "PRIVATE" | "CONFIDENTIAL"),
                    _ => {}
                }
            }
        }
    }
    out
}

/// "NAME;PARAM=a:b:value" splits at the first colon outside quotes.
fn split_prop(l: &str) -> Option<(&str, &str)> {
    let mut quoted = false;
    for (i, c) in l.char_indices() {
        match c {
            '"' => quoted = !quoted,
            ':' if !quoted => return Some((&l[..i], &l[i + 1..])),
            _ => {}
        }
    }
    None
}

fn weekday_of(code: &str) -> Option<Weekday> {
    Some(match code {
        "MO" => Weekday::Mon,
        "TU" => Weekday::Tue,
        "WE" => Weekday::Wed,
        "TH" => Weekday::Thu,
        "FR" => Weekday::Fri,
        "SA" => Weekday::Sat,
        "SU" => Weekday::Sun,
        _ => return None,
    })
}

fn add_months(d: NaiveDate, months: i64) -> Option<NaiveDate> {
    let total = d.year() as i64 * 12 + (d.month0() as i64) + months;
    let (y, m) = ((total.div_euclid(12)) as i32, (total.rem_euclid(12)) as u32 + 1);
    NaiveDate::from_ymd_opt(y, m, d.day())
}

/// The n-th (1-based; negative counts from the end) weekday of a month.
fn nth_weekday(y: i32, m: u32, wd: Weekday, n: i32) -> Option<NaiveDate> {
    if n > 0 {
        let first = NaiveDate::from_ymd_opt(y, m, 1)?;
        let offset = (7 + wd.num_days_from_monday() as i64 - first.weekday().num_days_from_monday() as i64) % 7;
        let d = first + Duration::days(offset + 7 * (n as i64 - 1));
        (d.month() == m).then_some(d)
    } else {
        let next = if m == 12 { NaiveDate::from_ymd_opt(y + 1, 1, 1)? } else { NaiveDate::from_ymd_opt(y, m + 1, 1)? };
        let last = next - Duration::days(1);
        let offset = (7 + last.weekday().num_days_from_monday() as i64 - wd.num_days_from_monday() as i64) % 7;
        let d = last - Duration::days(offset + 7 * ((-n) as i64 - 1));
        (d.month() == m).then_some(d)
    }
}

/// Start times (wall clock in the event's zone) of a series, within [from, to), at most `cap`.
/// Supports DAILY, WEEKLY (with BYDAY), MONTHLY (same day, BYMONTHDAY, or BYDAY like 2TU / -1FR) and YEARLY,
/// with INTERVAL, COUNT and UNTIL. Anything else gives just the first occurrence.
fn expand_rule(rule: &str, first: NaiveDateTime, zone: Tz, from: DateTime<Utc>, to: DateTime<Utc>, cap: usize) -> Vec<NaiveDateTime> {
    let mut freq = "";
    let mut interval: i64 = 1;
    let mut count: Option<usize> = None;
    let mut until: Option<DateTime<Utc>> = None;
    let mut byday: Vec<(i32, Weekday)> = Vec::new();
    let mut bymonthday: Vec<u32> = Vec::new();
    let rule = rule.trim().trim_start_matches("RRULE:");
    for part in rule.split(';') {
        let Some((k, v)) = part.split_once('=') else { continue };
        match k.to_ascii_uppercase().as_str() {
            "FREQ" => freq = match v.to_ascii_uppercase().as_str() {
                "DAILY" => "D",
                "WEEKLY" => "W",
                "MONTHLY" => "M",
                "YEARLY" => "Y",
                _ => "",
            },
            "INTERVAL" => interval = v.parse().unwrap_or(1).max(1),
            "COUNT" => count = v.parse().ok(),
            "UNTIL" => {
                until = parse_time(v, &[]).map(|t| match t {
                    ITime::Date(d) => local_utc(d.and_hms_opt(23, 59, 59).unwrap_or_default(), zone),
                    other => other.to_utc(zone),
                })
            }
            "BYDAY" => {
                for d in v.split(',') {
                    let d = d.trim();
                    if d.len() < 2 {
                        continue;
                    }
                    let (n, code) = d.split_at(d.len() - 2);
                    if let Some(wd) = weekday_of(&code.to_ascii_uppercase()) {
                        byday.push((n.parse().unwrap_or(0), wd));
                    }
                }
            }
            "BYMONTHDAY" => bymonthday = v.split(',').filter_map(|x| x.trim().parse().ok()).collect(),
            _ => {}
        }
    }
    let mut out = Vec::new();
    let mut produced = 0usize;
    let time = first.time();
    let in_window = |n: &NaiveDateTime| {
        let u = local_utc(*n, zone);
        u >= from && u < to
    };
    let mut push = |n: NaiveDateTime, out: &mut Vec<NaiveDateTime>| -> bool {
        if n < first {
            return true;
        }
        if let Some(u) = until {
            if local_utc(n, zone) > u {
                return false;
            }
        }
        if let Some(c) = count {
            if produced >= c {
                return false;
            }
        }
        produced += 1;
        if local_utc(n, zone) >= to {
            return false;
        }
        if in_window(&n) {
            out.push(n);
        }
        out.len() < cap
    };
    let start = first.date();
    match freq {
        "D" => {
            let mut d = start;
            for _ in 0..20_000 {
                if !push(d.and_time(time), &mut out) {
                    break;
                }
                d += Duration::days(interval);
            }
        }
        "W" => {
            let days: Vec<Weekday> = if byday.is_empty() { vec![start.weekday()] } else { byday.iter().map(|(_, w)| *w).collect() };
            let week0 = start - Duration::days(start.weekday().num_days_from_monday() as i64);
            let mut wk = 0i64;
            'outer: for _ in 0..5_000 {
                let monday = week0 + Duration::weeks(wk * interval);
                let mut ds: Vec<NaiveDate> = days.iter().map(|w| monday + Duration::days(w.num_days_from_monday() as i64)).collect();
                ds.sort();
                for d in ds {
                    if !push(d.and_time(time), &mut out) {
                        break 'outer;
                    }
                }
                wk += 1;
            }
        }
        "M" => {
            let mut k = 0i64;
            'outer: for _ in 0..2_000 {
                let base = match add_months(start.with_day(1).unwrap_or(start), k * interval) {
                    Some(b) => b,
                    None => break,
                };
                let mut ds: Vec<NaiveDate> = Vec::new();
                if !byday.is_empty() {
                    for (n, wd) in &byday {
                        if *n != 0 {
                            if let Some(d) = nth_weekday(base.year(), base.month(), *wd, *n) {
                                ds.push(d);
                            }
                        }
                    }
                } else if !bymonthday.is_empty() {
                    for md in &bymonthday {
                        if let Some(d) = NaiveDate::from_ymd_opt(base.year(), base.month(), *md) {
                            ds.push(d);
                        }
                    }
                } else if let Some(d) = NaiveDate::from_ymd_opt(base.year(), base.month(), start.day()) {
                    ds.push(d);
                }
                ds.sort();
                for d in ds {
                    if !push(d.and_time(time), &mut out) {
                        break 'outer;
                    }
                }
                k += 1;
            }
        }
        "Y" => {
            let mut k = 0i64;
            for _ in 0..500 {
                let Some(d) = add_months(start, 12 * k * interval) else { k += 1; continue };
                if !push(d.and_time(time), &mut out) {
                    break;
                }
                k += 1;
            }
        }
        _ => {
            if in_window(&first) {
                out.push(first);
            }
        }
    }
    out
}

/// Every occurrence of the calendar's events inside [from, to), with moved and cancelled single days applied.
pub fn occurrences(events: &[IEvent], tz: Tz, from: DateTime<Utc>, to: DateTime<Utc>) -> Vec<Occurrence> {
    let mut out: Vec<Occurrence> = Vec::new();
    // Overrides: uid -> list of (recurrence id as UTC, event)
    let overrides: Vec<&IEvent> = events.iter().filter(|e| e.recurrence_id.is_some()).collect();
    for e in events.iter().filter(|e| e.recurrence_id.is_none()) {
        let Some(start) = &e.start else { continue };
        if e.status.as_deref() == Some("CANCELLED") {
            continue;
        }
        let zone = start.zone(tz);
        let all_day = start.is_date();
        let first = start.naive(tz);
        let length = match (&e.end, e.duration) {
            (Some(end), _) => end.naive(zone) - first,
            (None, Some(d)) => d,
            (None, None) => if all_day { Duration::days(1) } else { Duration::zero() },
        };
        let length = if length < Duration::zero() { Duration::zero() } else { length };
        // Widen the window by the event length so a long event that started before `from` still shows.
        let starts: Vec<NaiveDateTime> = match &e.rrule {
            Some(r) => expand_rule(r, first, zone, from - length, to, 1000),
            None => {
                let u = local_utc(first, zone);
                if u + length > from && u < to { vec![first] } else { vec![] }
            }
        };
        let ex: Vec<DateTime<Utc>> = e.exdates.iter().map(|t| t.to_utc(zone)).collect();
        for s in starts {
            let s_utc = local_utc(s, zone);
            if ex.iter().any(|x| *x == s_utc || (all_day && x.date_naive() == s.date())) {
                continue;
            }
            // A moved or cancelled single day replaces this one.
            if e.rrule.is_some() {
                if let Some(o) = overrides.iter().find(|o| {
                    o.uid == e.uid && o.recurrence_id.as_ref().map(|r| r.to_utc(zone) == s_utc || (all_day && r.naive(zone).date() == s.date())).unwrap_or(false)
                }) {
                    if o.status.as_deref() != Some("CANCELLED") {
                        if let Some(occ) = single(o, tz, &format!("{}/{}", e.uid, s_utc.timestamp())) {
                            if occ.end_at > from && occ.start_at < to {
                                out.push(occ);
                            }
                        }
                    }
                    continue;
                }
            }
            let e2 = IEvent {
                start: Some(if all_day { ITime::Date(s.date()) } else { ITime::Local(s, Some(zone)) }),
                end: None,
                duration: Some(length),
                ..e.clone()
            };
            let key = if e.rrule.is_some() { format!("{}/{}", e.uid, s_utc.timestamp()) } else { e.uid.clone() };
            if let Some(occ) = single(&e2, tz, &key) {
                out.push(occ);
            }
        }
    }
    out
}

fn single(e: &IEvent, tz: Tz, key: &str) -> Option<Occurrence> {
    let start = e.start.as_ref()?;
    let zone = start.zone(tz);
    let all_day = start.is_date();
    let s_naive = start.naive(zone);
    let length = match (&e.end, e.duration) {
        (Some(end), _) => end.naive(zone) - s_naive,
        (None, Some(d)) => d,
        (None, None) => if all_day { Duration::days(1) } else { Duration::zero() },
    };
    let length = if length < Duration::zero() { Duration::zero() } else { length };
    let (start_at, end_at, sd, ed) = if all_day {
        let sd = s_naive.date();
        let days = (length.num_days()).max(1);
        let ed = sd + Duration::days(days - 1);
        (local_utc(sd.and_time(NaiveTime::MIN), tz), local_utc((ed + Duration::days(1)).and_time(NaiveTime::MIN), tz), sd, ed)
    } else {
        let s = start.to_utc(tz);
        let en = s + length;
        (s, en, s.with_timezone(&tz).date_naive(), (en - Duration::seconds(1)).max(s).with_timezone(&tz).date_naive())
    };
    let key = if key.is_empty() { format!("{}", start_at.timestamp()) } else { key.to_string() };
    Some(Occurrence {
        key,
        title: if e.summary.trim().is_empty() { "Busy".into() } else { e.summary.trim().to_string() },
        location: e.location.clone(),
        description: e.description.clone(),
        all_day,
        start_at,
        end_at,
        start_date: sd,
        end_date: ed,
        tentative: e.status.as_deref() == Some("TENTATIVE"),
        private: e.private,
        transparent: e.transparent,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn utc(s: &str) -> DateTime<Utc> {
        DateTime::parse_from_rfc3339(s).unwrap().with_timezone(&Utc)
    }

    #[test]
    fn writes_a_valid_feed() {
        let e = FeedEvent {
            uid: "evt_1@hq".into(),
            title: "Town hall, Riverside; library".into(),
            location: Some("12 Main St".into()),
            description: Some("Doors open 5:30 pm.\nPress check-in at the side.".into()),
            start_at: utc("2027-01-05T23:00:00Z"),
            end_at: utc("2027-01-06T00:30:00Z"),
            all_day: false,
            start_date: NaiveDate::from_ymd_opt(2027, 1, 5).unwrap(),
            end_date: NaiveDate::from_ymd_opt(2027, 1, 5).unwrap(),
            tentative: false,
            transparent: false,
            updated: utc("2026-12-19T22:15:00Z"),
            url: None,
        };
        let mut d = e.clone();
        d.uid = "evt_2@hq".into();
        d.all_day = true;
        d.title = "Filing deadline".into();
        d.start_date = NaiveDate::from_ymd_opt(2027, 1, 12).unwrap();
        d.end_date = d.start_date;
        let feed = write_feed("Campaign schedule", &[e, d], utc("2026-12-20T17:00:00Z"));
        assert!(feed.starts_with("BEGIN:VCALENDAR\r\nVERSION:2.0\r\n"));
        assert!(feed.contains("SUMMARY:Town hall\\, Riverside\\; library\r\n"));
        assert!(feed.contains("DTSTART:20270105T230000Z\r\n"));
        assert!(feed.contains("DTSTART;VALUE=DATE:20270112\r\nDTEND;VALUE=DATE:20270113\r\n"));
        assert!(feed.contains("DESCRIPTION:Doors open 5:30 pm.\\nPress check-in at the side.\r\n"));
        assert!(feed.lines().all(|l| l.len() <= 76));
        // It reads back.
        let back = parse(&feed);
        assert_eq!(back.len(), 2);
        assert_eq!(back[0].summary, "Town hall, Riverside; library");
    }

    #[test]
    fn folding_keeps_characters_whole() {
        let long = format!("SUMMARY:{}", "é".repeat(60));
        let f = fold(&long);
        for l in f.split("\r\n").filter(|l| !l.is_empty()) {
            assert!(l.len() <= 75);
        }
        let back = parse(&format!("BEGIN:VEVENT\r\nDTSTART:20270101T100000Z\r\n{f}END:VEVENT\r\n"));
        assert_eq!(back[0].summary, "é".repeat(60));
    }

    const SAMPLE: &str = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nX-WR-CALNAME:Sample\r\n\
BEGIN:VEVENT\r\nUID:weekly-1\r\nDTSTART;TZID=America/Los_Angeles:20261207T090000\r\nDTEND;TZID=America/Los_Angeles:20261207T093000\r\n\
RRULE:FREQ=WEEKLY;BYDAY=MO,WE;UNTIL=20270131T000000Z\r\nEXDATE;TZID=America/Los_Angeles:20261223T090000\r\nSUMMARY:Standup\r\n\
BEGIN:VALARM\r\nACTION:DISPLAY\r\nDESCRIPTION:Reminder\r\nEND:VALARM\r\nEND:VEVENT\r\n\
BEGIN:VEVENT\r\nUID:weekly-1\r\nRECURRENCE-ID;TZID=America/Los_Angeles:20261228T090000\r\nDTSTART;TZID=America/Los_Angeles:20261228T110000\r\n\
DTEND;TZID=America/Los_Angeles:20261228T113000\r\nSUMMARY:Standup (moved)\r\nEND:VEVENT\r\n\
BEGIN:VEVENT\r\nUID:trip\r\nDTSTART;VALUE=DATE:20261226\r\nDTEND;VALUE=DATE:20261229\r\nSUMMARY:Family trip\r\nCLASS:PRIVATE\r\nEND:VEVENT\r\n\
BEGIN:VEVENT\r\nUID:second-tuesday\r\nDTSTART:20261208T230000Z\r\nDURATION:PT1H\r\nRRULE:FREQ=MONTHLY;BYDAY=2TU;COUNT=3\r\nSUMMARY:Board\r\n meeting\r\nEND:VEVENT\r\n\
END:VCALENDAR\r\n";

    #[test]
    fn reads_repeats_moves_and_cancellations() {
        let evs = parse(SAMPLE);
        assert_eq!(evs.len(), 4);
        assert_eq!(evs[3].summary, "Boardmeeting");
        let tz: Tz = "America/New_York".parse().unwrap();
        let occ = occurrences(&evs, tz, utc("2026-12-20T00:00:00Z"), utc("2027-01-20T00:00:00Z"));
        let standups: Vec<&Occurrence> = occ.iter().filter(|o| o.title.starts_with("Standup")).collect();
        // Mondays and Wednesdays from Dec 21: 21, (23 skipped), 28 (moved), 30, Jan 4, 6, 11, 13, 18
        assert_eq!(standups.len(), 8);
        let moved = standups.iter().find(|o| o.title == "Standup (moved)").unwrap();
        assert_eq!(moved.start_at, utc("2026-12-28T19:00:00Z"));
        // 9 am Pacific is noon Eastern, 17:00 UTC in winter.
        assert_eq!(standups[0].start_at, utc("2026-12-21T17:00:00Z"));
        let trip = occ.iter().find(|o| o.key == "trip").unwrap();
        assert!(trip.all_day && trip.private);
        assert_eq!(trip.start_date.to_string(), "2026-12-26");
        assert_eq!(trip.end_date.to_string(), "2026-12-28");
        // Second Tuesday: Jan 12 2027 inside the window (Dec 8 is before it).
        let board: Vec<&Occurrence> = occ.iter().filter(|o| o.title == "Boardmeeting").collect();
        assert_eq!(board.len(), 1);
        assert_eq!(board[0].start_at, utc("2027-01-12T23:00:00Z"));
    }

    #[test]
    fn nonsense_is_skipped() {
        assert!(parse("garbage\nBEGIN:VEVENT\nSUMMARY:no start\nEND:VEVENT").is_empty());
        let evs = parse("BEGIN:VEVENT\nDTSTART:2027\nRRULE:FREQ=SECONDLY\nEND:VEVENT");
        assert!(evs.is_empty());
        assert_eq!(parse_duration("PT1H30M"), Some(Duration::minutes(90)));
        assert_eq!(parse_duration("P1W"), Some(Duration::weeks(1)));
        assert_eq!(nth_weekday(2027, 1, Weekday::Fri, -1), NaiveDate::from_ymd_opt(2027, 1, 29));
    }
}
