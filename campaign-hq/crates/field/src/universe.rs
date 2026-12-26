//! Target lists ("universes"): who to knock on, in plain words, turned into one parameterised WHERE clause.

use hq_core::prelude::*;
use rusqlite::types::Value as SqlValue;

use crate::voterfile::{party_label, this_year, PARTIES};

/// The filters a person picks. Empty lists mean "any".
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Filters {
    /// Party codes: DEM, UAF, REP, LIB, GRN, OTH.
    pub parties: Vec<String>,
    /// Voted in at least `voted_min` of the last `voted_of` elections (both 0 = any).
    pub voted_min: i64,
    pub voted_of: i64,
    pub age_min: Option<i64>,
    pub age_max: Option<i64>,
    pub precincts: Vec<String>,
    pub cities: Vec<String>,
    pub zips: Vec<String>,
    pub districts: Vec<String>,
    /// Street names (as shown, any case).
    pub streets: Vec<String>,
    /// any | never (no knock yet) | not_home (the last knock found nobody home) | talked
    pub contact: String,
    /// Leave out doors that are already on an open walk list.
    pub skip_listed: bool,
    /// Include voters the state marks inactive.
    pub include_inactive: bool,
}

impl Filters {
    pub fn clean(mut self) -> Filters {
        let up = |v: Vec<String>, n: usize| -> Vec<String> {
            let mut out: Vec<String> = v.into_iter().map(|s| s.trim().to_string()).filter(|s| !s.is_empty() && s.len() <= 120).collect();
            out.sort();
            out.dedup();
            out.truncate(n);
            out
        };
        self.parties = up(self.parties, 10).into_iter().map(|p| p.to_uppercase()).filter(|p| PARTIES.iter().any(|x| x.0 == p)).collect();
        self.precincts = up(self.precincts, 500);
        self.cities = up(self.cities, 200);
        self.zips = up(self.zips, 200);
        self.districts = up(self.districts, 100);
        self.streets = up(self.streets, 500);
        self.voted_of = self.voted_of.clamp(0, 20);
        self.voted_min = self.voted_min.clamp(0, self.voted_of);
        self.age_min = self.age_min.filter(|a| (17..=120).contains(a));
        self.age_max = self.age_max.filter(|a| (17..=120).contains(a));
        if !matches!(self.contact.as_str(), "never" | "not_home" | "talked") {
            self.contact = "any".into();
        }
        self
    }
}

/// The WHERE clause over `fld_voters v` (only voters with a street address, never removed ones) and its values.
pub fn where_sql(c: &Connection, f: &Filters) -> Result<(String, Vec<SqlValue>)> {
    hq_imports::text::prepare(c)?;
    let mut parts: Vec<String> = vec!["v.removed_at IS NULL".into(), "v.street_key IS NOT NULL".into()];
    let mut vals: Vec<SqlValue> = Vec::new();
    let list = |col: &str, items: &[String], vals: &mut Vec<SqlValue>, lower: bool| -> String {
        let marks: Vec<String> = items
            .iter()
            .map(|s| {
                vals.push(SqlValue::Text(if lower { s.to_lowercase() } else { s.clone() }));
                format!("?{}", vals.len())
            })
            .collect();
        format!("{col} IN ({})", marks.join(", "))
    };
    if !f.include_inactive {
        parts.push("COALESCE(LOWER(v.status), '') NOT LIKE 'inactive%'".into());
    }
    if !f.parties.is_empty() {
        parts.push(list("v.party", &f.parties, &mut vals, false));
    }
    if !f.precincts.is_empty() {
        parts.push(list("v.precinct", &f.precincts, &mut vals, false));
    }
    if !f.cities.is_empty() {
        // SQLite's LOWER leaves "Ñ" alone, so towns are matched with accents folded away.
        let towns: Vec<String> = f.cities.iter().map(|c| hq_imports::text::fold(c)).collect();
        parts.push(list("fold(v.city)", &towns, &mut vals, false));
    }
    if !f.zips.is_empty() {
        parts.push(list("v.zip", &f.zips, &mut vals, false));
    }
    if !f.districts.is_empty() {
        parts.push(list("v.house_district", &f.districts, &mut vals, false));
    }
    if !f.streets.is_empty() {
        parts.push(list("v.street_key", &f.streets, &mut vals, true));
    }
    let year = this_year();
    if let Some(min) = f.age_min {
        vals.push(SqlValue::Integer(year - min));
        parts.push(format!("v.birth_year <= ?{}", vals.len()));
    }
    if let Some(max) = f.age_max {
        vals.push(SqlValue::Integer(year - max));
        parts.push(format!("v.birth_year >= ?{}", vals.len()));
    }
    if f.voted_of > 0 && f.voted_min > 0 {
        let mut st = c.prepare("SELECT date FROM fld_elections ORDER BY date DESC LIMIT ?1")?;
        let dates: Vec<String> = st.query_map([f.voted_of], |r| r.get(0))?.collect::<std::result::Result<_, _>>()?;
        if dates.is_empty() {
            parts.push("0".into());
        } else {
            let marks = {
                let mut m = Vec::new();
                for d in &dates {
                    vals.push(SqlValue::Text(d.clone()));
                    m.push(format!("?{}", vals.len()));
                }
                m.join(", ")
            };
            vals.push(SqlValue::Integer(f.voted_min));
            parts.push(format!(
                "(SELECT COUNT(*) FROM fld_history h WHERE h.voter_id = v.voter_id AND h.election_date IN ({marks})) >= ?{}",
                vals.len()
            ));
        }
    }
    match f.contact.as_str() {
        "never" => parts.push("NOT EXISTS (SELECT 1 FROM fld_knocks k WHERE k.voter_ref = v.id)".into()),
        "not_home" => parts.push("(SELECT k.result FROM fld_knocks k WHERE k.voter_ref = v.id ORDER BY k.at DESC LIMIT 1) = 'not_home'".into()),
        "talked" => parts.push("EXISTS (SELECT 1 FROM fld_knocks k WHERE k.voter_ref = v.id AND k.result = 'talked')".into()),
        _ => {}
    }
    if f.skip_listed {
        parts.push(
            "NOT EXISTS (SELECT 1 FROM fld_list_doors d JOIN fld_lists l ON l.id = d.list_id WHERE d.household_key = v.household_key AND l.status = 'open')"
                .into(),
        );
    }
    Ok((parts.join(" AND "), vals))
}

/// How many voters and doors the filters give.
pub fn count(c: &Connection, f: &Filters) -> Result<(i64, i64)> {
    let (w, vals) = where_sql(c, f)?;
    let sql = format!("SELECT COUNT(*), COUNT(DISTINCT v.household_key) FROM fld_voters v WHERE {w}");
    let r = c.query_row(&sql, rusqlite::params_from_iter(vals.iter()), |r| Ok((r.get(0)?, r.get(1)?)))?;
    Ok(r)
}

/// The filters in plain words: "Democrats and unaffiliated, voted in 2 of the last 4, ages 18 to 35, in Larkfield".
pub fn describe(f: &Filters) -> String {
    let mut out: Vec<String> = Vec::new();
    if f.parties.is_empty() {
        out.push("Every party".into());
    } else {
        let names: Vec<String> = f.parties.iter().map(|p| party_label(p).to_string()).collect();
        out.push(join_words(&names));
    }
    if f.voted_of > 0 && f.voted_min > 0 {
        out.push(format!("voted in {} of the last {} elections", f.voted_min, f.voted_of));
    }
    match (f.age_min, f.age_max) {
        (Some(a), Some(b)) => out.push(format!("ages {a} to {b}")),
        (Some(a), None) => out.push(format!("ages {a} and up")),
        (None, Some(b)) => out.push(format!("up to age {b}")),
        _ => {}
    }
    let mut places: Vec<String> = Vec::new();
    places.extend(f.cities.iter().cloned());
    places.extend(f.zips.iter().map(|z| format!("ZIP {z}")));
    places.extend(f.precincts.iter().map(|p| format!("precinct {p}")));
    places.extend(f.districts.iter().map(|d| format!("house district {d}")));
    if !places.is_empty() {
        let shown: Vec<String> = places.iter().take(4).cloned().collect();
        let more = places.len().saturating_sub(4);
        out.push(format!("in {}{}", join_words(&shown), if more > 0 { format!(" and {more} more") } else { String::new() }));
    }
    if !f.streets.is_empty() {
        out.push(format!("on {}", if f.streets.len() == 1 { "1 street".to_string() } else { format!("{} streets", f.streets.len()) }));
    }
    match f.contact.as_str() {
        "never" => out.push("never knocked".into()),
        "not_home" => out.push("nobody home last time".into()),
        "talked" => out.push("talked to before".into()),
        _ => {}
    }
    out.join(", ")
}

fn join_words(xs: &[String]) -> String {
    match xs.len() {
        0 => String::new(),
        1 => xs[0].clone(),
        2 => format!("{} and {}", xs[0], xs[1]),
        _ => format!("{} and {}", xs[..xs.len() - 1].join(", "), xs[xs.len() - 1]),
    }
}
