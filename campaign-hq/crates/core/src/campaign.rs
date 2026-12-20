//! The typed campaign settings. Each field is stored as its own setting `campaign.<field>`.

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::error::{invalid, Result};
use crate::state::AppState;
use crate::time;

pub const DEFAULT_DISCLOSURE: &str =
    "Hi! You are chatting with the campaign's automated assistant. Reply HUMAN anytime to reach a person.";

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Campaign {
    /// The campaign's name, e.g. "Jane Doe for State Senate".
    pub name: String,
    pub candidate_name: String,
    /// Filled from `candidate_name` when left empty.
    pub candidate_first_name: String,
    pub office: String,
    /// Two-letter state code.
    pub state: String,
    pub district: String,
    /// `YYYY-MM-DD`
    pub election_date: Option<String>,
    /// IANA zone name.
    pub timezone: String,
    pub committee_name: String,
    /// The default ActBlue form address.
    pub donate_url: String,
    pub paid_for_by: String,
    /// Sent with the first automated message a person ever receives.
    pub disclosure_line: String,
    /// The disclosure line is on by default.
    pub disclosure_enabled: bool,
    pub goal_cents: i64,
}

impl Default for Campaign {
    fn default() -> Self {
        Campaign {
            name: String::new(),
            candidate_name: String::new(),
            candidate_first_name: String::new(),
            office: String::new(),
            state: String::new(),
            district: String::new(),
            election_date: None,
            timezone: "America/New_York".into(),
            committee_name: String::new(),
            donate_url: String::new(),
            paid_for_by: String::new(),
            disclosure_line: DEFAULT_DISCLOSURE.into(),
            disclosure_enabled: true,
            goal_cents: 0,
        }
    }
}

/// The fields a person may change, in order.
pub const FIELDS: &[&str] = &[
    "name",
    "candidate_name",
    "candidate_first_name",
    "office",
    "state",
    "district",
    "election_date",
    "timezone",
    "committee_name",
    "donate_url",
    "paid_for_by",
    "disclosure_line",
    "disclosure_enabled",
    "goal_cents",
];

impl Campaign {
    /// `Campaign::load(&state).await?`
    pub async fn load(state: &AppState) -> Result<Campaign> {
        let pairs = state.settings.with_prefix("campaign.").await?;
        Ok(Self::from_pairs(pairs))
    }

    pub fn from_pairs(pairs: Vec<(String, Value)>) -> Campaign {
        let mut obj = Map::new();
        for (k, v) in pairs {
            if let Some(field) = k.strip_prefix("campaign.") {
                if FIELDS.contains(&field) {
                    obj.insert(field.to_string(), v);
                }
            }
        }
        let mut c: Campaign =
            serde_json::from_value(Value::Object(obj.clone())).unwrap_or_else(|_| {
                // One bad value should not hide the rest: read field by field.
                let mut c = Campaign::default();
                let mut base = serde_json::to_value(&c).unwrap_or(Value::Null);
                for (k, v) in obj {
                    let mut probe = base.clone();
                    probe[&k] = v;
                    if let Ok(ok) = serde_json::from_value::<Campaign>(probe.clone()) {
                        c = ok;
                        base = probe;
                    }
                }
                c
            });
        c.fill_derived();
        c
    }

    fn fill_derived(&mut self) {
        if self.candidate_first_name.trim().is_empty() {
            self.candidate_first_name = self
                .candidate_name
                .split_whitespace()
                .next()
                .unwrap_or("")
                .to_string();
        }
        if time::parse_tz(&self.timezone).is_none() {
            self.timezone = "America/New_York".into();
        }
        if self.disclosure_line.trim().is_empty() {
            self.disclosure_line = DEFAULT_DISCLOSURE.into();
        }
    }

    /// Days from today (campaign zone) to the election, when the date is set.
    pub fn days_to_election(&self, today: chrono::NaiveDate) -> Option<i64> {
        let d = time::parse_date(self.election_date.as_deref()?).ok()?;
        Some(time::days_between(today, d))
    }

    /// Checks a partial change from a form and returns the settings to write (`campaign.<field>`, value).
    pub fn validate_patch(patch: &Value) -> Result<Vec<(String, Value)>> {
        let obj = patch
            .as_object()
            .ok_or_else(|| invalid("Please send the campaign details as a form."))?;
        let mut out = Vec::new();
        for (k, v) in obj {
            if !FIELDS.contains(&k.as_str()) {
                continue;
            }
            let clean = match k.as_str() {
                "goal_cents" => {
                    let n = v
                        .as_i64()
                        .filter(|n| *n >= 0)
                        .ok_or_else(|| invalid("The goal must be an amount of zero or more."))?;
                    Value::from(n)
                }
                "disclosure_enabled" => Value::Bool(
                    v.as_bool()
                        .ok_or_else(|| invalid("Please switch the disclosure line on or off."))?,
                ),
                "election_date" => match v.as_str().map(str::trim) {
                    None | Some("") => Value::Null,
                    Some(s) => {
                        time::parse_date(s)?;
                        Value::from(s)
                    }
                },
                "timezone" => {
                    let s = v.as_str().unwrap_or("").trim();
                    if time::parse_tz(s).is_none() {
                        return Err(invalid(
                            "Please pick a time zone from the list, like America/New_York.",
                        ));
                    }
                    Value::from(s)
                }
                "state" => {
                    let s = v.as_str().unwrap_or("").trim().to_uppercase();
                    if !s.is_empty()
                        && (s.len() != 2 || !s.chars().all(|c| c.is_ascii_alphabetic()))
                    {
                        return Err(invalid("Please use the two-letter state code, like CT."));
                    }
                    Value::from(s)
                }
                "donate_url" => {
                    let s = v.as_str().unwrap_or("").trim();
                    if !s.is_empty() {
                        let ok = url::Url::parse(s)
                            .map(|u| u.scheme() == "https" && u.host_str().is_some())
                            .unwrap_or(false);
                        if !ok {
                            return Err(invalid(
                                "Please paste the full donate page address, starting with https://.",
                            ));
                        }
                    }
                    Value::from(s)
                }
                "disclosure_line" => {
                    let s = v.as_str().unwrap_or("").trim();
                    if s.chars().count() > 300 {
                        return Err(invalid(
                            "Please keep the disclosure line under 300 characters.",
                        ));
                    }
                    Value::from(s)
                }
                _ => {
                    let s = v.as_str().map(str::trim).unwrap_or("");
                    if s.chars().count() > 200 {
                        return Err(invalid("Please keep each detail under 200 characters."));
                    }
                    Value::from(s)
                }
            };
            out.push((format!("campaign.{k}"), clean));
        }
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn defaults_are_sensible() {
        let c = Campaign::from_pairs(vec![]);
        assert_eq!(c.timezone, "America/New_York");
        assert_eq!(c.disclosure_line, DEFAULT_DISCLOSURE);
        assert!(c.disclosure_enabled);
        assert_eq!(c.goal_cents, 0);
        assert!(!DEFAULT_DISCLOSURE.contains('\u{2014}'));
    }

    #[test]
    fn derives_first_name_and_survives_bad_values() {
        let c = Campaign::from_pairs(vec![
            ("campaign.candidate_name".into(), json!("Jane Q. Doe")),
            ("campaign.goal_cents".into(), json!("lots")),
            ("campaign.timezone".into(), json!("Mars/Base")),
        ]);
        assert_eq!(c.candidate_first_name, "Jane");
        assert_eq!(c.goal_cents, 0);
        assert_eq!(c.timezone, "America/New_York");
    }

    #[test]
    fn validates_patches() {
        assert!(Campaign::validate_patch(&json!({ "timezone": "Nowhere" })).is_err());
        assert!(Campaign::validate_patch(&json!({ "donate_url": "http://x.org" })).is_err());
        assert!(Campaign::validate_patch(&json!({ "election_date": "Nov 3" })).is_err());
        let ok =
            Campaign::validate_patch(&json!({ "state": "ct", "goal_cents": 500000, "nope": 1 }))
                .unwrap();
        assert_eq!(ok.len(), 2);
        assert!(ok.contains(&("campaign.state".into(), json!("CT"))));
    }
}
