//! Turning a mapped table into people and timeline lines, inside one transaction.
//!
//! Matching order for each row's person (first hit wins): the VAN ID (a person we already know from an earlier
//! import), then email, then phone (the last 10 digits), then first name + last name + ZIP. The person is then tied
//! to an ActBlue donor and an inbox contact by the same order. Nobody is ever merged on name alone.
//!
//! Every line gets a `row_key`: the export's own row id when the file has one (contribution id, contact history id),
//! otherwise a hash of the row's cells. A row seen before is counted as "already here" and left alone, so importing
//! the same file twice (or a file that overlaps the last one) never doubles anything.

use std::collections::{BTreeMap, HashMap};

use chrono::{NaiveDate, NaiveDateTime, NaiveTime, TimeZone};
use chrono_tz::Tz;
use hq_core::prelude::*;
use serde::Serialize;

use crate::detect::{self, Mapping};
use crate::table::Table;

/// What one import did.
#[derive(Clone, Debug, Default, Serialize, PartialEq)]
pub struct Outcome {
    pub rows_total: i64,
    pub rows_new: i64,
    pub rows_dupe: i64,
    pub rows_skipped: i64,
    pub people_matched: i64,
    pub people_unmatched: i64,
    /// New lines per kind ("door" -> 12).
    pub counts: BTreeMap<String, i64>,
    /// (row number in the file, why it was left out), at most 50.
    pub skips: Vec<(usize, String)>,
}

/// One row's person, as the file gives it.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct PersonKeys {
    pub van_id: Option<String>,
    pub email: Option<String>,
    pub phone: Option<String>,
    pub first: Option<String>,
    pub last: Option<String>,
    pub zip: Option<String>,
}

impl PersonKeys {
    pub fn is_empty(&self) -> bool {
        self.van_id.is_none() && self.email.is_none() && self.phone.is_none() && self.first.is_none() && self.last.is_none()
    }
    fn name_zip(&self) -> Option<String> {
        match (&self.first, &self.last, &self.zip) {
            (Some(f), Some(l), Some(z)) => Some(name_zip_key(f, l, z)),
            _ => None,
        }
    }
}

pub fn name_zip_key(first: &str, last: &str, zip: &str) -> String {
    format!("{}|{}|{}", first.trim().to_lowercase(), last.trim().to_lowercase(), zip5(zip).unwrap_or_default())
}

/// The last 10 digits of a phone number (US numbers with or without the leading 1).
pub fn phone10(s: &str) -> Option<String> {
    let d: String = s.chars().filter(|c| c.is_ascii_digit()).collect();
    if d.len() < 7 {
        return None;
    }
    Some(if d.len() > 10 { d[d.len() - 10..].to_string() } else { d })
}

pub fn zip5(s: &str) -> Option<String> {
    let d: String = s.chars().filter(|c| c.is_ascii_digit()).take(5).collect();
    (d.len() == 5).then_some(d)
}

fn some(s: &str) -> Option<String> {
    let t = s.trim();
    (!t.is_empty()).then(|| t.to_string())
}

/// "Lee, Marcus" or "Marcus J. Lee" -> ("Marcus", "Lee").
pub fn split_name(full: &str) -> (Option<String>, Option<String>) {
    let f = full.trim();
    if let Some((last, first)) = f.split_once(',') {
        return (some(first.split_whitespace().next().unwrap_or("")), some(last));
    }
    let parts: Vec<&str> = f.split_whitespace().collect();
    match parts.len() {
        0 => (None, None),
        1 => (some(parts[0]), None),
        _ => (some(parts[0]), some(parts[parts.len() - 1])),
    }
}

pub fn keys_of(t: &Table, row: &[String], m: &Mapping) -> PersonKeys {
    let get = |f: &str| some(Table::cell(row, detect::col(&t.headers, m, f)));
    let (mut first, mut last) = (get("first_name"), get("last_name"));
    if first.is_none() && last.is_none() {
        if let Some(full) = get("full_name") {
            let (f, l) = split_name(&full);
            first = f;
            last = l;
        }
    }
    PersonKeys {
        van_id: get("van_id").map(|v| v.trim_start_matches("VAN").trim().to_string()).filter(|v| !v.is_empty()),
        email: get("email").map(|e| e.to_lowercase()).filter(|e| e.contains('@') && e.len() <= 200),
        phone: get("phone").and_then(|p| phone10(&p)),
        first,
        last,
        zip: get("zip").and_then(|z| zip5(&z)),
    }
}

/// Reads the dates exports use: ISO, US month/day/year (2 or 4 digit years), with or without a time
/// (24 hour or AM/PM), "Dec 18, 2026". A date with no time is placed at noon in the campaign's zone.
/// Returns (UTC time, local date).
pub fn parse_when(s: &str, tz: Tz) -> Option<(DateTime, String)> {
    let s = s.trim();
    if s.is_empty() {
        return None;
    }
    if let Some(dt) = time::parse(s) {
        return Some((dt, time::local_date(dt, tz)));
    }
    if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(s) {
        let u = dt.with_timezone(&chrono::Utc);
        return Some((u, time::local_date(u, tz)));
    }
    let clean = s.trim_end_matches(" UTC").trim_end_matches('Z');
    const DT: &[&str] = &[
        "%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M", "%Y-%m-%dT%H:%M:%S", "%Y-%m-%dT%H:%M:%S%.f", "%m/%d/%Y %H:%M:%S",
        "%m/%d/%Y %H:%M", "%m/%d/%Y %I:%M:%S %p", "%m/%d/%Y %I:%M %p", "%m/%d/%y %H:%M", "%m/%d/%y %I:%M %p",
    ];
    for f in DT {
        if let Ok(n) = NaiveDateTime::parse_from_str(clean, f) {
            if n.and_utc().format("%Y").to_string().parse::<i32>().ok()? < 1900 {
                continue;
            }
            let u = local_to_utc(n, tz)?;
            return Some((u, n.date().format("%Y-%m-%d").to_string()));
        }
    }
    const D: &[&str] = &["%Y-%m-%d", "%m/%d/%Y", "%m/%d/%y", "%m-%d-%Y", "%b %d, %Y", "%B %d, %Y", "%d %b %Y", "%Y/%m/%d"];
    for f in D {
        if let Ok(d) = NaiveDate::parse_from_str(clean, f) {
            if d.format("%Y").to_string().parse::<i32>().ok()? < 1900 {
                continue;
            }
            let u = local_to_utc(d.and_time(NaiveTime::from_hms_opt(12, 0, 0)?), tz)?;
            return Some((u, d.format("%Y-%m-%d").to_string()));
        }
    }
    None
}

type DateTime = chrono::DateTime<chrono::Utc>;

fn local_to_utc(n: NaiveDateTime, tz: Tz) -> Option<DateTime> {
    tz.from_local_datetime(&n).earliest().map(|d| d.with_timezone(&chrono::Utc))
}

/// What the file's kind and a row make: the timeline line's kind.
fn event_kind(file_kind: &str, tool: &str, contact_type: &str, has_subject: bool) -> &'static str {
    match file_kind {
        "contributions" => "donation",
        "pledges" => "pledge",
        "contact_history" => detect::contact_kind(contact_type, tool),
        "messages" => {
            if has_subject || tool == "ngp_email" || contact_type.to_lowercase().contains("email") {
                "email"
            } else {
                "text"
            }
        }
        _ => "list",
    }
}

fn direction(s: &str) -> &'static str {
    let t = s.trim().to_lowercase();
    if t.starts_with("in") || t.contains("recei") || t.contains("repl") || t == "true" || t == "yes" || t == "1" || t.contains("from contact") {
        "reply"
    } else {
        "sent"
    }
}

/// The people and inbox contacts we can match against, loaded once per import.
pub struct Known {
    donor_email: HashMap<String, String>,
    donor_phone: HashMap<String, String>,
    donor_name_zip: HashMap<String, String>,
    donor_contact: HashMap<String, String>,
    contact_email: HashMap<String, String>,
    contact_phone: HashMap<String, String>,
    contact_name_zip: HashMap<String, String>,
    contact_donor: HashMap<String, String>,
}

impl Known {
    pub fn load(c: &Connection) -> Result<Known> {
        let mut k = Known {
            donor_email: HashMap::new(),
            donor_phone: HashMap::new(),
            donor_name_zip: HashMap::new(),
            donor_contact: HashMap::new(),
            contact_email: HashMap::new(),
            contact_phone: HashMap::new(),
            contact_name_zip: HashMap::new(),
            contact_donor: HashMap::new(),
        };
        let mut st = c.prepare("SELECT id, email, phone, first_name, last_name, zip, contact_id FROM ab_donors")?;
        let rows = st.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, Option<String>>(1)?,
                r.get::<_, Option<String>>(2)?,
                r.get::<_, Option<String>>(3)?,
                r.get::<_, Option<String>>(4)?,
                r.get::<_, Option<String>>(5)?,
                r.get::<_, Option<String>>(6)?,
            ))
        })?;
        for row in rows {
            let (id, email, phone, first, last, zip, contact) = row?;
            if let Some(e) = email.filter(|e| e.contains('@')) {
                k.donor_email.entry(e.trim().to_lowercase()).or_insert(id.clone());
            }
            if let Some(p) = phone.as_deref().and_then(phone10) {
                k.donor_phone.entry(p).or_insert(id.clone());
            }
            if let (Some(f), Some(l), Some(z)) = (first, last, zip) {
                if zip5(&z).is_some() {
                    k.donor_name_zip.entry(name_zip_key(&f, &l, &z)).or_insert(id.clone());
                }
            }
            if let Some(cid) = contact {
                k.donor_contact.insert(id, cid);
            }
        }
        let mut st = c.prepare("SELECT id, email, phone, name, zip, donor_id FROM msg_contacts")?;
        let rows = st.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, Option<String>>(1)?,
                r.get::<_, Option<String>>(2)?,
                r.get::<_, Option<String>>(3)?,
                r.get::<_, Option<String>>(4)?,
                r.get::<_, Option<String>>(5)?,
            ))
        })?;
        for row in rows {
            let (id, email, phone, name, zip, donor) = row?;
            if let Some(e) = email.filter(|e| e.contains('@')) {
                k.contact_email.entry(e.trim().to_lowercase()).or_insert(id.clone());
            }
            if let Some(p) = phone.as_deref().and_then(phone10) {
                k.contact_phone.entry(p).or_insert(id.clone());
            }
            if let (Some(n), Some(z)) = (name, zip) {
                if let (Some(f), Some(l)) = split_name(&n) {
                    if zip5(&z).is_some() {
                        k.contact_name_zip.entry(name_zip_key(&f, &l, &z)).or_insert(id.clone());
                    }
                }
            }
            if let Some(d) = donor {
                k.contact_donor.insert(id, d);
            }
        }
        Ok(k)
    }

    /// (donor id, contact id, how) for these keys, in the matching order.
    pub fn find(&self, k: &PersonKeys) -> (Option<String>, Option<String>, Option<&'static str>) {
        let mut donor = None;
        let mut contact = None;
        let mut how = None;
        let tries: [(Option<String>, &'static str); 3] = [(k.email.clone(), "email"), (k.phone.clone(), "phone"), (k.name_zip(), "name_zip")];
        for (key, label) in tries {
            let Some(key) = key else { continue };
            let (dm, cm) = match label {
                "email" => (&self.donor_email, &self.contact_email),
                "phone" => (&self.donor_phone, &self.contact_phone),
                _ => (&self.donor_name_zip, &self.contact_name_zip),
            };
            if donor.is_none() {
                if let Some(d) = dm.get(&key) {
                    donor = Some(d.clone());
                    how.get_or_insert(label);
                }
            }
            if contact.is_none() {
                if let Some(c) = cm.get(&key) {
                    contact = Some(c.clone());
                    how.get_or_insert(label);
                }
            }
        }
        if contact.is_none() {
            contact = donor.as_ref().and_then(|d| self.donor_contact.get(d).cloned());
        }
        if donor.is_none() {
            donor = contact.as_ref().and_then(|c| self.contact_donor.get(c).cloned());
        }
        (donor, contact, how)
    }
}

/// Finds or makes the imported person for these keys and ties them to a donor and a contact. Returns
/// (person id, whether they are tied to a donor or contact).
pub fn resolve_person(tx: &Connection, k: &PersonKeys, known: &Known, sample: bool) -> Result<(String, bool)> {
    let find = |sql: &str, v: &str| -> Result<Option<String>> {
        Ok(tx.query_row(sql, [v], |r| r.get::<_, String>(0)).optional()?)
    };
    let mut existing = None;
    if let Some(v) = &k.van_id {
        existing = find("SELECT id FROM imp_people WHERE van_id = ?1 ORDER BY created_at LIMIT 1", v)?;
    }
    if existing.is_none() {
        if let Some(e) = &k.email {
            existing = find("SELECT id FROM imp_people WHERE email = ?1 ORDER BY created_at LIMIT 1", e)?;
            // A different VAN ID on the same email is a different VAN record: keep them apart.
            if let (Some(id), Some(v)) = (&existing, &k.van_id) {
                let other: Option<String> = tx.query_row("SELECT van_id FROM imp_people WHERE id = ?1", [id], |r| r.get(0)).optional()?.flatten();
                if other.is_some_and(|o| &o != v) {
                    existing = None;
                }
            }
        }
    }
    if existing.is_none() && k.van_id.is_none() {
        if let Some(p) = &k.phone {
            existing = find("SELECT id FROM imp_people WHERE phone = ?1 ORDER BY created_at LIMIT 1", p)?;
        }
    }
    if existing.is_none() && k.van_id.is_none() {
        if let Some(nz) = k.name_zip() {
            existing = find(
                "SELECT id FROM imp_people WHERE LOWER(COALESCE(first_name,'')) || '|' || LOWER(COALESCE(last_name,'')) || '|' || COALESCE(zip,'') = ?1 ORDER BY created_at LIMIT 1",
                &nz,
            )?;
        }
    }
    let now = time::now();
    let (donor, contact, how) = known.find(k);
    match existing {
        Some(id) => {
            tx.execute(
                "UPDATE imp_people SET van_id = COALESCE(van_id, ?2), email = COALESCE(email, ?3), phone = COALESCE(phone, ?4),
                   first_name = COALESCE(first_name, ?5), last_name = COALESCE(last_name, ?6), zip = COALESCE(zip, ?7),
                   donor_id = COALESCE(donor_id, ?8), contact_id = COALESCE(contact_id, ?9),
                   match_how = COALESCE(match_how, ?10), updated_at = ?11 WHERE id = ?1",
                params![id, k.van_id, k.email, k.phone, k.first, k.last, k.zip, donor, contact, how, now],
            )?;
            let tied: bool = tx.query_row(
                "SELECT donor_id IS NOT NULL OR contact_id IS NOT NULL FROM imp_people WHERE id = ?1",
                [&id],
                |r| r.get(0),
            )?;
            Ok((id, tied))
        }
        None => {
            let id = ids::new_id("ipp");
            tx.execute(
                "INSERT INTO imp_people (id, van_id, email, phone, first_name, last_name, zip, donor_id, contact_id, match_how, sample, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?12)",
                params![id, k.van_id, k.email, k.phone, k.first, k.last, k.zip, donor, contact, how, sample as i64, now],
            )?;
            Ok((id, donor.is_some() || contact.is_some()))
        }
    }
}

/// The settings for one import.
pub struct Plan<'a> {
    pub batch_id: &'a str,
    pub kind: &'a str,
    pub tool: &'a str,
    pub mapping: &'a Mapping,
    pub tz: Tz,
    pub sample: bool,
    /// When a row has no date (a plain list), the line is dated now.
    pub now: DateTime,
}

/// Imports every row. Safe to run again on the same rows.
pub fn apply(tx: &Connection, t: &Table, p: &Plan) -> Result<Outcome> {
    let known = Known::load(tx)?;
    let mut out = Outcome { rows_total: t.rows.len() as i64, ..Default::default() };
    let c = |f: &str| detect::col(&t.headers, p.mapping, f);
    let (c_date, c_amount, c_row, c_type, c_result, c_by, c_dir, c_msg, c_subject, c_due, c_status, c_notes) = (
        c("date"), c("amount"), c("row_id"), c("contact_type"), c("result"), c("by_name"), c("direction"), c("message"),
        c("subject"), c("due_date"), c("status"), c("notes"),
    );
    let mut matched = std::collections::HashSet::new();
    let mut unmatched = std::collections::HashSet::new();
    let skip = |out: &mut Outcome, n: usize, why: &str| {
        out.rows_skipped += 1;
        if out.skips.len() < 50 {
            out.skips.push((n, why.to_string()));
        }
    };
    let now_s = time::fmt(p.now);
    for (i, row) in t.rows.iter().enumerate() {
        let n = i + 2; // the header is line 1
        let keys = keys_of(t, row, p.mapping);
        if keys.is_empty() {
            skip(&mut out, n, "No name, email, phone or VAN ID");
            continue;
        }
        let cell = |col: Option<usize>| Table::cell(row, col).to_string();
        let when = match parse_when(&cell(c_date), p.tz) {
            Some(w) => w,
            None if p.kind == "list" => (p.now, time::local_date(p.now, p.tz)),
            None if cell(c_date).is_empty() => {
                skip(&mut out, n, "No date");
                continue;
            }
            None => {
                skip(&mut out, n, "We could not read the date");
                continue;
            }
        };
        let amount = match c_amount {
            Some(_) if !cell(c_amount).is_empty() => match money::parse(&cell(c_amount)) {
                Ok(v) => Some(v),
                Err(_) => {
                    skip(&mut out, n, "We could not read the amount");
                    continue;
                }
            },
            _ => None,
        };
        if matches!(p.kind, "contributions" | "pledges") && amount.is_none() {
            skip(&mut out, n, "No amount");
            continue;
        }
        let kind = event_kind(p.kind, p.tool, &cell(c_type), c_subject.is_some() && !cell(c_subject).is_empty());
        let row_id = cell(c_row);
        let row_key = if !row_id.is_empty() {
            format!("{}|{}|{}", p.tool, p.kind, row_id)
        } else {
            let mut joined = format!("{}|{}", p.kind, p.tool);
            for v in row {
                joined.push('|');
                joined.push_str(&v.trim().to_lowercase());
            }
            ids::sha256_hex(&joined)
        };
        let (person, tied) = resolve_person(tx, &keys, &known, p.sample)?;
        if tied {
            matched.insert(person.clone());
        } else {
            unmatched.insert(person.clone());
        }
        let result = {
            let r = cell(c_result);
            if !r.is_empty() {
                Some(r)
            } else if p.kind == "pledges" {
                some(&cell(c_status))
            } else {
                None
            }
        };
        let dir = (p.kind == "messages").then(|| direction(&cell(c_dir)).to_string());
        let mut detail = Vec::new();
        for (label, col) in [("", c_subject), ("", c_msg), ("Due ", c_due), ("", c_notes)] {
            let v = cell(col);
            if !v.is_empty() {
                let v: String = v.chars().take(600).collect();
                detail.push(if label.is_empty() { v } else { format!("{label}{v}") });
            }
        }
        if p.kind == "contact_history" && !cell(c_type).is_empty() && kind == "other" {
            detail.insert(0, cell(c_type));
        }
        let detail = (!detail.is_empty()).then(|| detail.join(". "));
        let by = some(&cell(c_by));
        let changed = tx.execute(
            "INSERT OR IGNORE INTO imp_events (id, row_key, batch_id, person_id, kind, at, local_date, result, direction, amount_cents, by_name, detail, sample, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)",
            params![
                ids::new_id("iev"), row_key, p.batch_id, person, kind, time::fmt(when.0), when.1, result, dir, amount, by, detail,
                p.sample as i64, now_s
            ],
        )?;
        if changed == 0 {
            out.rows_dupe += 1;
        } else {
            out.rows_new += 1;
            *out.counts.entry(kind.to_string()).or_insert(0) += 1;
        }
    }
    out.people_matched = matched.len() as i64;
    out.people_unmatched = unmatched.len() as i64;
    Ok(out)
}

/// "12 door knocks, 3 texts" for notices and the activity feed.
pub fn describe_counts(counts: &BTreeMap<String, i64>) -> String {
    let word = |k: &str, n: i64| -> String {
        let (one, many) = match k {
            "door" => ("door knock", "door knocks"),
            "call" => ("call", "calls"),
            "text" => ("text", "texts"),
            "email" => ("email", "emails"),
            "donation" => ("gift", "gifts"),
            "pledge" => ("pledge", "pledges"),
            "list" => ("person on a list", "people on a list"),
            _ => ("contact", "contacts"),
        };
        format!("{n} {}", if n == 1 { one } else { many })
    };
    let parts: Vec<String> = counts.iter().filter(|(_, n)| **n > 0).map(|(k, n)| word(k, *n)).collect();
    if parts.is_empty() {
        "nothing new".into()
    } else {
        parts.join(", ")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dates_in_the_shapes_exports_use() {
        let tz = chrono_tz::America::New_York;
        assert_eq!(parse_when("12/18/2026", tz).unwrap().1, "2026-12-18");
        assert_eq!(parse_when("2026-12-18", tz).unwrap().1, "2026-12-18");
        assert_eq!(parse_when("12/18/26 3:45 PM", tz).unwrap().1, "2026-12-18");
        let (u, d) = parse_when("12/18/2026 23:30", tz).unwrap();
        assert_eq!(d, "2026-12-18");
        assert_eq!(time::fmt(u), "2026-12-19T04:30:00Z");
        assert_eq!(parse_when("Dec 18, 2026", tz).unwrap().1, "2026-12-18");
        assert!(parse_when("soon", tz).is_none());
    }

    #[test]
    fn people_keys() {
        assert_eq!(phone10("+1 (555) 201-0042"), Some("5552010042".into()));
        assert_eq!(zip5("06511-1234"), Some("06511".into()));
        assert_eq!(split_name("Lee, Marcus"), (Some("Marcus".into()), Some("Lee".into())));
        assert_eq!(split_name("Marcus J. Lee"), (Some("Marcus".into()), Some("Lee".into())));
        let mut c = BTreeMap::new();
        c.insert("door".to_string(), 12);
        c.insert("text".to_string(), 1);
        assert_eq!(describe_counts(&c), "12 door knocks, 1 text");
    }
}
