//! The one shape every path (CSV upload, CSV API, webhook) turns ActBlue data into before the single ingest.

use chrono::{DateTime, NaiveDate, NaiveDateTime, NaiveTime, Utc};
use chrono_tz::Tz;
use serde_json::{Map, Value};

/// Where a record came from. Stored in `ab_contributions.source` (the first source that saw the gift).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Source {
    /// A CSV a person downloaded from the ActBlue dashboard and uploaded here.
    Csv,
    /// A CSV fetched through ActBlue's CSV API.
    Api,
    /// A webhook delivery.
    Webhook,
    /// Sample data made by a dev run or test.
    Demo,
}

impl Source {
    pub fn as_str(self) -> &'static str {
        match self {
            Source::Csv => "csv",
            Source::Api => "api",
            Source::Webhook => "webhook",
            Source::Demo => "demo",
        }
    }
    /// CSVs are ActBlue's source of truth; a CSV value wins over a webhook value for the same column.
    pub fn is_csv(self) -> bool {
        matches!(self, Source::Csv | Source::Api | Source::Demo)
    }
}

/// One ActBlue line item (one recipient's share of one payment), from any path.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Gift {
    pub lineitem_id: String,
    pub receipt_id: Option<String>,
    pub paid_at: DateTime<Utc>,
    pub amount_cents: i64,
    pub fee_cents: Option<i64>,
    /// `merchandise`, `event` or `contribution` (from the form kind).
    pub kind: Option<String>,
    pub recurring: Option<bool>,
    pub recurring_period: Option<String>,
    pub recurring_duration: Option<i64>,
    pub recurrence_number: Option<i64>,
    pub recurring_amount_cents: Option<i64>,
    pub first_name: Option<String>,
    pub last_name: Option<String>,
    pub email: Option<String>,
    pub phone: Option<String>,
    pub addr1: Option<String>,
    pub addr2: Option<String>,
    pub city: Option<String>,
    pub state: Option<String>,
    pub zip: Option<String>,
    pub country: Option<String>,
    pub occupation: Option<String>,
    pub employer: Option<String>,
    pub refcode: Option<String>,
    pub refcode2: Option<String>,
    /// Custom ref codes beyond `refcode` and `refcode2` (webhooks only).
    pub refcodes_extra: Option<Map<String, Value>>,
    pub form_name: Option<String>,
    pub form_kind: Option<String>,
    pub form_owner: Option<String>,
    pub partner: Option<String>,
    pub recipient: Option<String>,
    pub entity_id: Option<String>,
    pub recipient_election: Option<String>,
    pub ab_test_name: Option<String>,
    pub ab_test_variation: Option<String>,
    pub is_express: Option<bool>,
    pub express_signup: Option<bool>,
    pub is_mobile: Option<bool>,
    pub payment_method: Option<String>,
    pub card_type: Option<String>,
    pub text_opt_in: Option<bool>,
    pub gift_declined: Option<bool>,
    pub gift_identifier: Option<String>,
    pub custom_fields: Vec<(String, String)>,
    pub disbursement_id: Option<String>,
    pub disbursed_at: Option<DateTime<Utc>>,
    /// Set when this record says the gift was refunded.
    pub refunded_at: Option<DateTime<Utc>>,
    pub refunded: bool,
    /// The source row or line item, untouched apart from fields we never keep (passport numbers).
    pub raw: Value,
}

/// A cancelled recurring pledge (keyed by the receipt id of the series).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Cancel {
    pub receipt_id: String,
    pub cancelled_at: Option<DateTime<Utc>>,
    pub reason: Option<String>,
    /// ActBlue's `Lapsed`: the schedule finished or cards kept failing.
    pub lapsed: bool,
    pub amount_cents: Option<i64>,
    pub period: Option<String>,
    pub duration: Option<i64>,
    pub started_at: Option<DateTime<Utc>>,
    pub charges: Option<i64>,
    pub form_name: Option<String>,
    pub refcode: Option<String>,
    pub first_name: Option<String>,
    pub last_name: Option<String>,
    pub email: Option<String>,
    pub zip: Option<String>,
}

/// What a parser hands to the ingest.
#[derive(Clone, Debug, PartialEq)]
pub enum Record {
    Gift(Box<Gift>),
    Cancel(Box<Cancel>),
}

// ---------------------------------------------------------------------------------------------------------------
// Small readers shared by the CSV and webhook parsers.

/// Trimmed text, or None when blank.
pub fn text(s: &str) -> Option<String> {
    let t = s.trim();
    (!t.is_empty()).then(|| t.to_string())
}

/// ActBlue's flags: `t`/`f`, `true`/`false`, `y`/`n`, `1`/`0`, `yes`/`no`. Blank is unknown.
pub fn flag(s: &str) -> Option<bool> {
    match s.trim().to_ascii_lowercase().as_str() {
        "t" | "true" | "y" | "yes" | "1" => Some(true),
        "f" | "false" | "n" | "no" | "0" => Some(false),
        _ => None,
    }
}

/// Dollars as text (`25.00`, `25.9`, `$1,234.50`) to cents. More than two decimals are rounded.
pub fn cents(s: &str) -> Option<i64> {
    let t = s.trim();
    if t.is_empty() {
        return None;
    }
    if let Ok(c) = hq_core::money::parse(t) {
        return Some(c);
    }
    let cleaned: String = t
        .chars()
        .filter(|c| !matches!(c, ',' | ' ' | '$'))
        .collect();
    cleaned
        .parse::<f64>()
        .ok()
        .filter(|f| f.is_finite() && f.abs() < 1e13)
        .map(|f| (f * 100.0).round() as i64)
}

/// A whole number (`36`, `4`). Words such as `unlimited` or `infinite` give None.
pub fn int(s: &str) -> Option<i64> {
    s.trim().parse::<i64>().ok()
}

/// The ActBlue zone every CSV timestamp is written in (US Eastern wall clock, no offset).
pub const ACTBLUE_TZ: Tz = chrono_tz::America::New_York;

/// A CSV timestamp in Eastern time (`2026-05-09 17:33:08`; also a few shapes a spreadsheet program writes when a
/// person opens and saves the file, and plain dates) to UTC. RFC 3339 times with an offset are read as they are.
pub fn eastern(s: &str) -> Option<DateTime<Utc>> {
    let t = s.trim();
    if t.is_empty() {
        return None;
    }
    if let Ok(dt) = DateTime::parse_from_rfc3339(t) {
        return Some(dt.with_timezone(&Utc));
    }
    const FORMATS: &[&str] = &[
        "%Y-%m-%d %H:%M:%S",
        "%Y-%m-%d %H:%M",
        "%Y-%m-%dT%H:%M:%S",
        "%m/%d/%Y %H:%M:%S",
        "%m/%d/%Y %H:%M",
        "%m/%d/%y %H:%M:%S",
        "%m/%d/%y %H:%M",
        "%m/%d/%Y %I:%M:%S %p",
        "%m/%d/%Y %I:%M %p",
    ];
    for f in FORMATS {
        if let Ok(n) = NaiveDateTime::parse_from_str(t, f) {
            return Some(hq_core::time::local_to_utc(n.date(), n.time(), ACTBLUE_TZ));
        }
    }
    for f in ["%Y-%m-%d", "%m/%d/%Y", "%m/%d/%y"] {
        if let Ok(d) = NaiveDate::parse_from_str(t, f) {
            return Some(hq_core::time::local_to_utc(d, NaiveTime::MIN, ACTBLUE_TZ));
        }
    }
    None
}

/// A webhook timestamp (ISO 8601 with an offset). Times without an offset are read as Eastern, like the CSVs.
pub fn iso(s: &str) -> Option<DateTime<Utc>> {
    eastern(s)
}

/// The form's short name: a full address such as `https://secure.actblue.com/donate/jane-2026` becomes `jane-2026`.
pub fn form_slug(s: &str) -> Option<String> {
    let t = s.trim();
    if t.is_empty() {
        return None;
    }
    if t.starts_with("http://") || t.starts_with("https://") {
        let no_query = t.split(['?', '#']).next().unwrap_or(t);
        let last = no_query
            .trim_end_matches('/')
            .rsplit('/')
            .next()
            .unwrap_or("")
            .trim();
        return text(last);
    }
    Some(t.to_string())
}

/// `merchandise` and `event` forms keep their kind; everything else is a contribution.
pub fn gift_kind(form_kind: Option<&str>) -> String {
    match form_kind.map(|k| k.trim().to_ascii_lowercase()).as_deref() {
        Some("merchandise") => "merchandise".into(),
        Some("event") => "event".into(),
        _ => "contribution".into(),
    }
}

/// `opt_in` / `opt_out` / `unknown` to a flag.
pub fn text_option(s: &str) -> Option<bool> {
    match s.trim().to_ascii_lowercase().as_str() {
        "opt_in" | "opt-in" | "optin" | "yes" | "true" | "t" => Some(true),
        "opt_out" | "opt-out" | "optout" | "no" | "false" | "f" => Some(false),
        _ => None,
    }
}

/// A recurring length: a number of charges, or None for "until cancelled" (`unlimited`, `infinite`, `infinity`,
/// `forever`).
pub fn duration(s: &str) -> Option<i64> {
    int(s).filter(|n| *n > 0)
}

/// Normalises a two-letter state (upper case) and trims the rest.
pub fn state_code(s: &str) -> Option<String> {
    text(s).map(|t| {
        if t.len() <= 3 {
            t.to_ascii_uppercase()
        } else {
            t
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn readers() {
        assert_eq!(cents("25.00"), Some(2500));
        assert_eq!(cents("25.9"), Some(2590));
        assert_eq!(cents("$1,234.50"), Some(123450));
        assert_eq!(cents("25.905"), Some(2591));
        assert_eq!(cents(""), None);
        assert_eq!(cents("abc"), None);
        assert_eq!(flag("t"), Some(true));
        assert_eq!(flag("F"), Some(false));
        assert_eq!(flag(""), None);
        assert_eq!(duration("unlimited"), None);
        assert_eq!(duration("36"), Some(36));
        assert_eq!(
            form_slug("https://secure.actblue.com/donate/jane-2026?refcode=x"),
            Some("jane-2026".into())
        );
        assert_eq!(form_slug("jane-2026"), Some("jane-2026".into()));
    }

    #[test]
    fn eastern_times_become_utc_across_daylight_saving() {
        // Winter: Eastern is UTC-5.
        assert_eq!(
            hq_core::time::fmt(eastern("2026-12-01 09:30:00").unwrap()),
            "2026-12-01T14:30:00Z"
        );
        // Summer: Eastern is UTC-4.
        assert_eq!(
            hq_core::time::fmt(eastern("2026-07-01 09:30:00").unwrap()),
            "2026-07-01T13:30:00Z"
        );
        // A spreadsheet re-save.
        assert_eq!(
            hq_core::time::fmt(eastern("12/1/2026 9:30").unwrap()),
            "2026-12-01T14:30:00Z"
        );
        // Webhook times carry their offset.
        assert_eq!(
            hq_core::time::fmt(iso("2017-10-03T13:48:26-04:00").unwrap()),
            "2017-10-03T17:48:26Z"
        );
    }
}
