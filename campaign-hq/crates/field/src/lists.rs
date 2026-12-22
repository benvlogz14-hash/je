//! Walk lists: cutting a target list into lists of about N doors, in walking order.
//!
//! One door per household (everyone at the same house number, street, unit and ZIP). Streets stay together; on each
//! street the odd side is walked up and the even side back down, so a volunteer never zig-zags. A street longer than a
//! list is split; short streets in the same town share a list.

use std::collections::HashMap;

use hq_core::prelude::*;

use crate::universe::{self, Filters};

/// One door, as the cutter sees it.
#[derive(Clone, Debug, PartialEq)]
pub struct Door {
    pub key: String,
    pub house_num: Option<i64>,
    pub house_text: Option<String>,
    pub street: String,
    pub street_key: String,
    pub unit: Option<String>,
    pub city: String,
    pub zip: String,
    pub precinct: String,
    pub voters: Vec<String>,
}

impl Door {
    pub fn side(&self) -> &'static str {
        match self.house_num {
            Some(n) if n % 2 == 1 => "odd",
            Some(_) => "even",
            None => "none",
        }
    }
    pub fn address(&self) -> String {
        let mut s = match &self.house_text {
            Some(h) => format!("{h} {}", self.street),
            None => self.street.clone(),
        };
        if let Some(u) = &self.unit {
            s.push_str(", ");
            s.push_str(u);
        }
        s
    }
}

/// Puts one street's doors in walking order: odd numbers going up, then even numbers coming back down, then doors
/// with no number. Units at one number stay together in order.
pub fn walk_order(doors: &mut [Door]) {
    let unit = |d: &Door| d.unit.clone().unwrap_or_default();
    doors.sort_by(|a, b| {
        let rank = |d: &Door| match d.side() {
            "odd" => 0,
            "even" => 1,
            _ => 2,
        };
        rank(a).cmp(&rank(b)).then_with(|| match a.side() {
            "odd" => a.house_num.cmp(&b.house_num).then_with(|| unit(a).cmp(&unit(b))),
            "even" => b.house_num.cmp(&a.house_num).then_with(|| unit(a).cmp(&unit(b))),
            _ => a.key.cmp(&b.key),
        })
    });
}

/// Cuts doors into lists of about `per` doors.
pub fn cut(doors: Vec<Door>, per: usize) -> Vec<Vec<Door>> {
    let per = per.clamp(5, 500);
    let max = per + per / 4;
    // One block per street in a town (a precinct line can cross a street; the street still stays together). Streets
    // are taken precinct by precinct (the street's first precinct), then town, then name.
    let mut streets: HashMap<(String, String), Vec<Door>> = HashMap::new();
    for d in doors {
        streets.entry((d.city.to_lowercase(), d.street_key.clone())).or_default().push(d);
    }
    let mut keys: Vec<(String, String, String)> = streets
        .iter()
        .map(|((city, street), ds)| (ds.iter().map(|d| d.precinct.clone()).min().unwrap_or_default(), city.clone(), street.clone()))
        .collect();
    keys.sort();
    let mut out: Vec<Vec<Door>> = Vec::new();
    let mut cur: Vec<Door> = Vec::new();
    for k in keys {
        let mut block = streets.remove(&(k.1.clone(), k.2.clone())).unwrap_or_default();
        walk_order(&mut block);
        // A new town starts a new list once this one is half full.
        if let Some(last) = cur.last() {
            if last.city.to_lowercase() != k.1 && cur.len() >= per / 2 {
                out.push(std::mem::take(&mut cur));
            }
        }
        if cur.len() + block.len() <= max {
            cur.extend(block);
            continue;
        }
        if cur.len() >= per / 2 {
            out.push(std::mem::take(&mut cur));
        }
        // Fill the open list, then whole lists, from this street.
        let mut rest = block.into_iter().peekable();
        while rest.peek().is_some() {
            let room = per.saturating_sub(cur.len()).max(1);
            for _ in 0..room {
                match rest.next() {
                    Some(d) => cur.push(d),
                    None => break,
                }
            }
            if cur.len() >= per {
                out.push(std::mem::take(&mut cur));
            }
        }
    }
    if !cur.is_empty() {
        // A small leftover joins the list before it when that stays a fair size.
        match out.last_mut() {
            Some(prev) if cur.len() < per / 3 && prev.len() + cur.len() <= max => prev.extend(cur),
            _ => out.push(cur),
        }
    }
    out
}

/// The doors (with the voters on them) that match the filters.
pub fn matching_doors(c: &Connection, f: &Filters) -> Result<Vec<Door>> {
    let (w, vals) = universe::where_sql(c, f)?;
    let sql = format!(
        "SELECT v.id, v.household_key, v.house_num, v.house_text, v.street, v.street_key, v.unit, v.city, v.zip, v.precinct
         FROM fld_voters v WHERE {w}"
    );
    let mut st = c.prepare(&sql)?;
    let mut rows = st.query(rusqlite::params_from_iter(vals.iter()))?;
    let mut by: HashMap<String, Door> = HashMap::new();
    let mut order: Vec<String> = Vec::new();
    while let Some(r) = rows.next()? {
        let key: String = r.get(1)?;
        let vid: String = r.get(0)?;
        if let Some(d) = by.get_mut(&key) {
            d.voters.push(vid);
            continue;
        }
        order.push(key.clone());
        by.insert(
            key.clone(),
            Door {
                key,
                house_num: r.get(2)?,
                house_text: r.get(3)?,
                street: r.get::<_, Option<String>>(4)?.unwrap_or_default(),
                street_key: r.get::<_, Option<String>>(5)?.unwrap_or_default(),
                unit: r.get(6)?,
                city: r.get::<_, Option<String>>(7)?.unwrap_or_default(),
                zip: r.get::<_, Option<String>>(8)?.unwrap_or_default(),
                precinct: r.get::<_, Option<String>>(9)?.unwrap_or_default(),
                voters: vec![vid],
            },
        );
    }
    Ok(order.into_iter().filter_map(|k| by.remove(&k)).collect())
}

/// The most doors one cut makes lists for.
pub const MAX_DOORS: usize = 60_000;

/// Cuts the filtered doors into lists and saves them. Returns the new list ids.
pub fn create_lists(tx: &Transaction, f: &Filters, per: usize, prefix: &str, by: Option<&str>, sample: bool) -> Result<Vec<String>> {
    let doors = matching_doors(tx, f)?;
    if doors.is_empty() {
        return Err(invalid("No doors match these filters. Loosen them and try again."));
    }
    if doors.len() > MAX_DOORS {
        return Err(invalid(format!(
            "That is {} doors, more than we cut at once ({}). Narrow it down to a town or precinct and cut each part.",
            crate::voterfile::fmt_n(doors.len() as i64),
            crate::voterfile::fmt_n(MAX_DOORS as i64)
        )));
    }
    let lists = cut(doors, per);
    let now = time::now();
    let described = universe::describe(f);
    let filters = serde_json::to_string(f)?;
    let mut ids_out = Vec::new();
    let mut per_town: HashMap<String, usize> = HashMap::new();
    for doors in lists {
        let id = ids::new_id("wlk");
        let town = doors.first().map(|d| d.city.clone()).filter(|c| !c.is_empty()).unwrap_or_else(|| "Turf".into());
        let n = per_town.entry(town.clone()).or_insert(0);
        *n += 1;
        let streets: Vec<String> = {
            let mut s: Vec<String> = Vec::new();
            for d in &doors {
                if !s.contains(&d.street) {
                    s.push(d.street.clone());
                }
            }
            s
        };
        let base = if prefix.trim().is_empty() { town.clone() } else { prefix.trim().chars().take(60).collect() };
        // Numbered per name: "Larkfield 1", "Larkfield 2", then "Saturday 1" for lists named Saturday.
        let taken: i64 = db::one(tx, "SELECT COUNT(*) FROM fld_lists WHERE substr(name, 1, length(?1) + 1) = ?1 || ' '", [&base])?;
        let name = format!(
            "{base} {}: {}{}",
            taken + 1,
            streets.first().cloned().unwrap_or_default(),
            if streets.len() > 1 { format!(" and {} more", streets.len() - 1) } else { String::new() }
        );
        let voters: usize = doors.iter().map(|d| d.voters.len()).sum();
        tx.execute(
            "INSERT INTO fld_lists (id, name, filters_json, described, doors, voters, sample, created_by, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9)",
            params![id, name, filters, described, doors.len() as i64, voters as i64, sample as i64, by, now],
        )?;
        let mut sd = tx.prepare_cached(
            "INSERT INTO fld_list_doors (list_id, seq, household_key, address, street, house_num, side, city, zip) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
        )?;
        let mut sv = tx.prepare_cached("INSERT OR IGNORE INTO fld_list_voters (list_id, voter_ref, household_key) VALUES (?1, ?2, ?3)")?;
        for (i, d) in doors.iter().enumerate() {
            sd.execute(params![id, i as i64 + 1, d.key, d.address(), d.street, d.house_num, d.side(), d.city, d.zip])?;
            for v in &d.voters {
                sv.execute(params![id, v, d.key])?;
            }
        }
        ids_out.push(id);
    }
    Ok(ids_out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn door(street: &str, n: i64, unit: Option<&str>, voters: usize) -> Door {
        Door {
            key: format!("80990|{}|{n}|{}", street.to_lowercase(), unit.unwrap_or("")),
            house_num: Some(n),
            house_text: Some(n.to_string()),
            street: street.into(),
            street_key: street.to_lowercase(),
            unit: unit.map(str::to_string),
            city: "Larkfield".into(),
            zip: "80990".into(),
            precinct: "101".into(),
            voters: (0..voters).map(|i| format!("v{n}{i}")).collect(),
        }
    }

    #[test]
    fn odd_side_up_even_side_back() {
        let mut d = vec![door("Elm St", 4, None, 1), door("Elm St", 1, None, 1), door("Elm St", 2, None, 1), door("Elm St", 3, None, 2), door("Elm St", 6, None, 1)];
        walk_order(&mut d);
        let nums: Vec<i64> = d.iter().map(|x| x.house_num.unwrap()).collect();
        assert_eq!(nums, vec![1, 3, 6, 4, 2]);
    }

    #[test]
    fn lists_keep_streets_together_and_stay_near_the_size() {
        let mut doors = Vec::new();
        for n in 1..=70 {
            doors.push(door("Long Rd", n, None, 1));
        }
        for n in 1..=20 {
            doors.push(door("Short Ln", n, None, 2));
        }
        for n in 1..=15 {
            doors.push(door("Tiny Ct", n, None, 1));
        }
        let lists = cut(doors, 50);
        let sizes: Vec<usize> = lists.iter().map(|l| l.len()).collect();
        assert_eq!(sizes.iter().sum::<usize>(), 105);
        assert!(sizes.iter().all(|&s| (17..=62).contains(&s)), "{sizes:?}");
        // A street that fits in one list is never split.
        for street in ["Short Ln", "Tiny Ct"] {
            let holding = lists.iter().filter(|l| l.iter().any(|d| d.street == street)).count();
            assert_eq!(holding, 1, "{street} split: {sizes:?}");
        }
    }
}
