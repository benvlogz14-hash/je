//! The checks run on every gift: over the limit, missing employer and occupation, possible prohibited sources, late
//! gifts that need a 48-hour or 24-hour notice, likely duplicates, and Colorado's LLC rule. Pure functions over a list
//! of gifts, so each rule can be tested on its own; `load_gifts` reads the list from ActBlue's mirror and the ledger.

use std::collections::{HashMap, HashSet};

use chrono::{Duration, NaiveDate};
use hq_core::prelude::*;
use serde::Serialize;

use super::rulesets::RuleSet;

#[derive(Clone, Debug, Default, Serialize)]
pub struct Gift {
    /// `ab:<lineitem>` or `tx:<id>`.
    pub id: String,
    /// actblue | ledger
    pub source: String,
    pub date: String,
    /// What was given, less anything already refunded.
    pub cents: i64,
    pub refunded_cents: i64,
    /// check | cash | card | ach | in_kind | other
    pub method: String,
    /// individual | business | llc | corporation | pac | party | candidate | candidate_loan | loan | other
    pub kind: String,
    pub in_kind: bool,
    pub name: String,
    pub first: String,
    pub last: String,
    pub addr: String,
    pub city: String,
    pub state: String,
    pub zip: String,
    pub country: String,
    pub employer: String,
    pub occupation: String,
    /// Same giver, same key.
    pub donor_key: String,
    /// primary | general
    pub election: String,
    /// The giver said which election (otherwise it counts toward the next one).
    pub designated: bool,
    /// Earmarked through a conduit (ActBlue).
    pub conduit: Option<String>,
    pub memo: String,
    /// Money in that is neither a gift from a person nor a committee and has no category (bank interest): checked, but
    /// on the report it is other money in, not a gift.
    pub other_money: bool,
}

#[derive(Clone, Debug, Serialize)]
pub struct Fix {
    pub key: &'static str,
    pub label: &'static str,
}

#[derive(Clone, Debug, Serialize)]
pub struct Issue {
    pub key: String,
    /// over_limit | details | prohibited | llc | notice | duplicate
    pub kind: &'static str,
    /// high | medium | low
    pub severity: &'static str,
    pub title: String,
    pub detail: String,
    pub gift_id: String,
    pub who: Option<String>,
    pub cents: i64,
    pub date: String,
    pub due_date: Option<String>,
    pub fixes: Vec<Fix>,
    /// A letter or notice we can draft for it.
    pub letter: Option<&'static str>,
    pub source: &'static str,
    pub route: String,
}

fn words(s: &str) -> Vec<String> {
    s.to_lowercase()
        .split(|c: char| !c.is_alphanumeric() && c != '.')
        .map(|w| w.trim_matches('.').replace('.', ""))
        .filter(|w| !w.is_empty())
        .collect()
}

/// "Acme LLC", "Smith Holdings L.L.C." and "limited liability company".
pub fn looks_llc(name: &str) -> bool {
    let w = words(name);
    w.iter().any(|x| x == "llc" || x == "pllc" || x == "lc") || name.to_lowercase().contains("limited liability")
}

/// "Acme Inc", "Big Corp.", "Smith & Co", "Jones PC", "Widgets Ltd", "Bright Foundation".
pub fn looks_corporation(name: &str) -> bool {
    if looks_llc(name) {
        return false;
    }
    let w = words(name);
    let hit = |x: &str| w.iter().any(|y| y == x);
    ["inc", "incorporated", "corp", "corporation", "co", "company", "pc", "ltd", "limited", "plc", "foundation", "association"]
        .iter()
        .any(|x| hit(x))
}

const US_STATES: &[&str] = &[
    "AL", "AK", "AZ", "AR", "CA", "CO", "CT", "DE", "DC", "FL", "GA", "HI", "ID", "IL", "IN", "IA", "KS", "KY", "LA", "ME", "MD", "MA", "MI", "MN", "MS",
    "MO", "MT", "NE", "NV", "NH", "NJ", "NM", "NY", "NC", "ND", "OH", "OK", "OR", "PA", "RI", "SC", "SD", "TN", "TX", "UT", "VT", "VA", "WA", "WV", "WI",
    "WY", "PR", "GU", "VI", "AS", "MP", "AA", "AE", "AP",
];

/// An address outside the United States (a hint only: green-card holders may give).
pub fn foreign_address(g: &Gift) -> bool {
    let c = g.country.trim().to_uppercase();
    if !c.is_empty() && !["US", "USA", "UNITED STATES", "UNITED STATES OF AMERICA", "U.S.", "U.S.A."].contains(&c.as_str()) {
        return true;
    }
    let st = g.state.trim().to_uppercase();
    !st.is_empty() && !US_STATES.contains(&st.as_str())
}

pub fn anonymous(g: &Gift) -> bool {
    let n = g.name.trim().to_lowercase();
    n.is_empty() || n == "anonymous" || n == "anon" || n == "unknown"
}

/// Which election a gift counts toward: the one it was marked for, else the next one after the day it was made.
pub fn election_for(date: &str, marked: &str, primary: Option<&str>) -> (String, bool) {
    let m = marked.to_lowercase();
    if m.contains("primary") {
        return ("primary".into(), true);
    }
    if m.contains("general") {
        return ("general".into(), true);
    }
    match primary {
        Some(p) if date <= p => ("primary".into(), false),
        _ => ("general".into(), false),
    }
}

fn plus(date: &str, days: i64) -> Option<String> {
    NaiveDate::parse_from_str(date, "%Y-%m-%d").ok().map(|d| (d + Duration::days(days)).format("%Y-%m-%d").to_string())
}

fn money(c: i64) -> String {
    hq_core::money::fmt(c)
}

/// The kinds that a limit is counted for. The candidate's own money and bank loans have none.
fn limit_who(g: &Gift) -> Option<&'static str> {
    match g.kind.as_str() {
        "individual" => Some("individual"),
        "business" | "llc" => Some("business"),
        "pac" => Some("pac"),
        "party" => Some("party"),
        _ => None,
    }
}

/// Every check, over the gifts in date order. `contractors` are lower-case names from the federal contractor list
/// the campaign uploaded.
pub fn run(rules: &RuleSet, gifts: &[Gift], contractors: &HashSet<String>) -> Vec<Issue> {
    let mut out = Vec::new();
    let mut sorted: Vec<&Gift> = gifts.iter().filter(|g| g.cents > 0).collect();
    sorted.sort_by(|a, b| a.date.cmp(&b.date).then(a.id.cmp(&b.id)));
    let in_cycle = |g: &Gift| g.date.as_str() >= rules.cycle_start.as_str() && g.date.as_str() <= rules.cycle_end.as_str();
    let route = |g: &Gift| if g.source == "actblue" { "/fundraising/donors".to_string() } else { "/finance/ledger".to_string() };

    // 1. Over the limit: each giver's running total per election (or per cycle where the limit is per cycle). One
    // item per giver and election: later gifts over the limit add to it and give it a new key (so a handled item
    // opens again when more comes in), while the deadline stays the first gift's.
    let mut running: HashMap<(String, String), i64> = HashMap::new();
    let mut open_item: HashMap<(String, String), (usize, usize)> = HashMap::new();
    for g in sorted.iter().filter(|g| in_cycle(g)) {
        let Some(who) = limit_who(g) else { continue };
        let Some(limit) = rules.limit_for(who).or_else(|| if who == "business" { rules.limit_for("individual") } else { None }) else { continue };
        let bucket = if limit.per == "cycle" { "cycle".to_string() } else { g.election.clone() };
        let k = (g.donor_key.clone(), bucket.clone());
        let total = running.entry(k.clone()).or_default();
        *total += g.cents;
        if *total <= limit.cents {
            continue;
        }
        let total = *total;
        let over_all = total - limit.cents;
        let per = if limit.per == "cycle" { "for the cycle".to_string() } else { format!("for the {} election", g.election) };
        let how = if rules.excess_days == 10 { "return the excess (Colorado)" } else { "refund it, or get a signed redesignation or reattribution" };
        if let Some((i, n)) = open_item.get_mut(&k) {
            *n += 1;
            let it: &mut Issue = &mut out[*i];
            it.key = format!("over_limit:{}", g.id);
            it.gift_id = g.id.clone();
            it.cents = over_all;
            it.title = format!("{} over the limit", money(over_all));
            it.detail = format!(
                "Their gifts {per} come to {}; the limit is {}. {} gifts went over it. Fix it within {} days of receiving each: {how}. The first deadline is shown.",
                money(total),
                money(limit.cents),
                n,
                rules.excess_days
            );
            continue;
        }
        let over = over_all.min(g.cents);
        let mut fixes = vec![Fix { key: "refund", label: "Refund the amount over the limit" }];
        if rules.excess_fixes.contains(&"redesignate") && g.kind == "individual" {
            fixes.push(Fix { key: "redesignate", label: if g.election == "primary" { "Ask to move the extra to the general election" } else { "Ask to move the extra to the primary (only if primary debts cover it)" } });
        }
        if rules.excess_fixes.contains(&"reattribute") && g.kind == "individual" {
            fixes.push(Fix { key: "reattribute", label: "Ask to split it with a spouse or joint account holder" });
        }
        open_item.insert(k, (out.len(), 1));
        out.push(Issue {
            key: format!("over_limit:{}", g.id),
            kind: "over_limit",
            severity: "high",
            title: format!("{} over the limit", money(over)),
            detail: format!(
                "This gift brings the giver to {} {per}; the limit is {}. They had given {} before it. Fix it within {} days of receiving it: {how}.",
                money(total),
                money(limit.cents),
                money(total - g.cents),
                rules.excess_days
            ),
            gift_id: g.id.clone(),
            who: Some(g.name.clone()),
            cents: over,
            date: g.date.clone(),
            due_date: plus(&g.date, rules.excess_days),
            fixes,
            letter: Some("excess"),
            source: rules.excess_source,
            route: route(g),
        });
    }

    // 2. Missing employer and occupation.
    let person = |g: &Gift| g.kind == "individual";
    let missing = |g: &Gift| g.employer.trim().is_empty() || g.occupation.trim().is_empty();
    let mut known: HashMap<String, (String, String)> = HashMap::new();
    for g in &sorted {
        if !g.employer.trim().is_empty() && !g.occupation.trim().is_empty() {
            known.insert(g.donor_key.clone(), (g.employer.clone(), g.occupation.clone()));
        }
    }
    if rules.occupation.basis == "one_time" {
        for g in sorted.iter().filter(|g| person(g) && missing(g) && rules.occupation.hit(g.cents)) {
            out.push(details_issue(rules, g, g.cents, known.get(&g.donor_key), route(g)));
        }
    } else {
        let mut agg: HashMap<&str, i64> = HashMap::new();
        let mut flagged: HashSet<&str> = HashSet::new();
        for g in sorted.iter().filter(|g| person(g) && in_cycle(g)) {
            let t = agg.entry(g.donor_key.as_str()).or_default();
            *t += g.cents;
            if rules.occupation.hit(*t) && missing(g) && flagged.insert(g.donor_key.as_str()) {
                out.push(details_issue(rules, g, *t, known.get(&g.donor_key), route(g)));
            }
        }
    }

    // 3. Possible prohibited sources.
    for g in &sorted {
        let mut push = |key: &str, title: String, detail: String, days: Option<i64>, source: &'static str, cents: i64| {
            out.push(Issue {
                key: format!("{key}:{}", g.id),
                kind: "prohibited",
                severity: "high",
                title,
                detail,
                gift_id: g.id.clone(),
                who: Some(g.name.clone()),
                cents,
                date: g.date.clone(),
                due_date: days.and_then(|n| plus(&g.date, n)),
                fixes: vec![Fix { key: "refund", label: "Refund it" }, Fix { key: "confirm", label: "Confirm it is allowed and note why" }],
                letter: Some("refund"),
                source,
                route: route(g),
            });
        };
        let fed = rules.key == "federal";
        if g.kind == "corporation" || (matches!(g.kind.as_str(), "individual" | "business" | "other") && looks_corporation(&g.name)) {
            push(
                "corporate",
                "This may be from a corporation".into(),
                "The name looks like a company. Corporations (and nonprofit corporations) may not give to a candidate. Check who really gave: a person's own money is fine.".into(),
                fed.then_some(30),
                if fed { "fec_questionable" } else { "co_manual" },
                g.cents,
            );
        }
        if foreign_address(g) {
            push(
                "foreign",
                "Address outside the United States".into(),
                "Foreign nationals may not give in any U.S. election. Green-card holders may. Ask the giver to confirm they are a U.S. citizen or permanent resident.".into(),
                fed.then_some(30),
                if fed { "fec_foreign" } else { "co_manual" },
                g.cents,
            );
        }
        if rules.contractors && !contractors.is_empty() && contractors.contains(&g.name.trim().to_lowercase()) {
            push(
                "contractor",
                "Name matches your federal contractor list".into(),
                "Federal contractors may not give to federal candidates while their contract runs (their spouses and employees may, from personal funds). Check it is the same person.".into(),
                Some(30),
                "fec_contractors",
                g.cents,
            );
        }
        if g.method == "cash" && rules.cash.hit(g.cents) {
            push(
                "cash",
                format!("{} in cash", money(g.cents)),
                format!("A campaign may not take more than {} in cash from one giver. Give back the amount over {}.", money(rules.cash.cents), money(rules.cash.cents)),
                Some(if fed { 30 } else { 10 }),
                rules.cash.source,
                g.cents - rules.cash.cents,
            );
        }
        if anonymous(g) && rules.anonymous.hit(g.cents) {
            push(
                "anonymous",
                "Anonymous gift over the cap".into(),
                if fed {
                    "Anonymous cash over $50 has to be given away (to charity, not used for the campaign). Keep a note of what you did.".into()
                } else {
                    "Colorado does not allow anonymous gifts of $20 or more. Give it back if you can find who gave it, otherwise ask your treasurer.".into()
                },
                Some(30),
                rules.anonymous.source,
                g.cents,
            );
        }
    }

    // 4. LLCs.
    for g in sorted.iter().filter(|g| g.kind == "llc" || (matches!(g.kind.as_str(), "individual" | "business" | "other") && looks_llc(&g.name))) {
        let co = rules.llc_rule == "colorado";
        out.push(Issue {
            key: format!("llc:{}", g.id),
            kind: "llc",
            severity: "medium",
            title: "A gift from an LLC".into(),
            detail: if co {
                "Colorado counts an LLC's gift against each member's own limit, split by how much of the company each owns. Get the LLC's signed statement listing every member's name and address (and occupation and employer for anyone given $100 or more), itemize it at any amount, and give it back within 30 days if the statement doesn't come.".into()
            } else {
                "An LLC taxed as a partnership gives like a partnership: it counts against its own limit and each partner's share. An LLC taxed as a corporation, or publicly traded, may not give. Ask how it is taxed and who its members are.".into()
            },
            gift_id: g.id.clone(),
            who: Some(g.name.clone()),
            cents: g.cents,
            date: g.date.clone(),
            due_date: if co { plus(&g.date, 30) } else { None },
            fixes: vec![Fix { key: "affirmation", label: if co { "The signed member list came in" } else { "Confirmed how it is taxed" } }, Fix { key: "refund", label: "Refund it" }],
            letter: Some("llc"),
            source: if co { "co_rules" } else { "fec_who" },
            route: route(g),
        });
    }

    // 5. Late gifts that need a notice, for the primary and the general (loans and in-kind gifts included).
    if let Some(n) = &rules.notice {
        for (label, e) in [("primary", rules.primary.as_deref()), ("general", rules.general.as_deref())] {
            let Some(e) = e.and_then(|s| NaiveDate::parse_from_str(s, "%Y-%m-%d").ok()) else { continue };
            let open = e - Duration::days(n.open_days);
            let close = e - Duration::days(n.close_days);
            for g in &sorted {
                let Ok(day) = NaiveDate::parse_from_str(&g.date, "%Y-%m-%d") else { continue };
                if day < open || day > close || g.cents < n.cents {
                    continue;
                }
                out.push(Issue {
                    key: format!("notice:{label}:{}", g.id),
                    kind: "notice",
                    severity: "high",
                    title: format!("{} needs a {}", money(g.cents), n.name),
                    detail: format!(
                        "Gifts of {} or more{} between {} and {} before the {label} election have to be reported within {} hours.",
                        money(n.cents),
                        if g.kind.ends_with("loan") { " (loans included)" } else if g.in_kind { " (in-kind gifts included)" } else { "" },
                        if n.open_days == 19 { "the 20th day".to_string() } else { format!("{} days", n.open_days) },
                        if n.close_days == 3 { "48 hours".to_string() } else { "election day".to_string() },
                        n.due_hours
                    ),
                    gift_id: g.id.clone(),
                    who: Some(g.name.clone()),
                    cents: g.cents,
                    date: g.date.clone(),
                    due_date: plus(&g.date, n.due_hours / 24),
                    fixes: vec![Fix { key: "filed", label: "The notice was filed" }],
                    letter: None,
                    source: n.source,
                    route: "/finance/compliance".into(),
                });
            }
        }
    }

    // 6. Likely the same gift twice: in ActBlue and typed into the ledger too (same name, amount and day).
    let mut seen: HashMap<(String, i64, String), &Gift> = HashMap::new();
    for g in &sorted {
        let k = (g.name.trim().to_lowercase(), g.cents, g.date.clone());
        if let Some(first) = seen.get(&k) {
            if first.source != g.source {
                out.push(Issue {
                    key: format!("duplicate:{}", g.id),
                    kind: "duplicate",
                    severity: "low",
                    title: "This may be entered twice".into(),
                    detail: format!(
                        "The same name, amount and day are in {} and {}. ActBlue gifts come in by themselves: if you also typed it into the ledger, remove the copy so it isn't counted twice.",
                        if first.source == "actblue" { "ActBlue" } else { "the ledger" },
                        if g.source == "actblue" { "ActBlue" } else { "the ledger" }
                    ),
                    gift_id: g.id.clone(),
                    who: Some(g.name.clone()),
                    cents: g.cents,
                    date: g.date.clone(),
                    due_date: None,
                    fixes: vec![Fix { key: "not_duplicate", label: "They are two different gifts" }],
                    letter: None,
                    source: "fec_conduit",
                    route: "/finance/ledger".into(),
                });
            }
        } else {
            seen.insert(k, g);
        }
    }
    out
}

fn details_issue(rules: &RuleSet, g: &Gift, total: i64, known: Option<&(String, String)>, route: String) -> Issue {
    let co = rules.details_action == "return";
    let mut detail = if co {
        format!(
            "Colorado needs the occupation and employer for any one gift of $100 or more. Get them within {} days, or give the gift back by day {}.",
            rules.details_days,
            rules.details_days + 1
        )
    } else {
        format!(
            "Their total this cycle is {}, over $200, so the report needs their occupation and employer. Send one follow-up request within {} days of the gift (no new ask for money).",
            money(total),
            rules.details_days
        )
    };
    if let Some((e, o)) = known {
        detail.push_str(&format!(" Another gift of theirs lists {o} at {e}: you may use that."));
    }
    Issue {
        key: format!("details:{}", if co { g.id.clone() } else { g.donor_key.clone() }),
        kind: "details",
        severity: "medium",
        title: "Missing occupation or employer".into(),
        detail,
        gift_id: g.id.clone(),
        who: Some(g.name.clone()),
        cents: g.cents,
        date: g.date.clone(),
        due_date: plus(&g.date, rules.details_days),
        fixes: vec![Fix { key: "got_it", label: "We have it now" }, Fix { key: "asked", label: "We asked once (best efforts)" }],
        letter: Some("best_efforts"),
        source: rules.occupation.source,
        route,
    }
}

/// Every gift the checks look at: ActBlue's mirror plus money in on the ledger that counts as a gift or a loan.
pub fn load_gifts(c: &Connection, primary: Option<&str>) -> Result<Vec<Gift>> {
    let mut out = Vec::new();
    let ab = db::rows(
        c,
        "SELECT lineitem_id, donor_id, first_name, last_name, email, addr1, city, state, zip, country, employer, occupation,
                local_date, amount_cents, COALESCE(refund_cents, 0) AS refund_cents, recipient_election, payment_method, status
         FROM ab_contributions",
        [],
    )?;
    let s = |r: &Value, k: &str| r[k].as_str().unwrap_or("").trim().to_string();
    for r in ab {
        let date = s(&r, "local_date");
        let refund = if s(&r, "status") == "refunded" { r["amount_cents"].as_i64().unwrap_or(0) } else { r["refund_cents"].as_i64().unwrap_or(0) };
        let (election, designated) = election_for(&date, &s(&r, "recipient_election"), primary);
        out.push(Gift {
            id: format!("ab:{}", s(&r, "lineitem_id")),
            source: "actblue".into(),
            cents: r["amount_cents"].as_i64().unwrap_or(0) - refund,
            refunded_cents: refund,
            method: "card".into(),
            kind: "individual".into(),
            name: format!("{} {}", s(&r, "first_name"), s(&r, "last_name")).trim().to_string(),
            first: s(&r, "first_name"),
            last: s(&r, "last_name"),
            addr: s(&r, "addr1"),
            city: s(&r, "city"),
            state: s(&r, "state"),
            zip: s(&r, "zip"),
            country: s(&r, "country"),
            employer: s(&r, "employer"),
            occupation: s(&r, "occupation"),
            donor_key: crate::common::ab_person_key(&r),
            election,
            designated,
            conduit: Some("ActBlue".into()),
            date,
            ..Default::default()
        });
    }
    let led = db::rows(
        c,
        "SELECT t.id, t.date, t.amount_cents, t.payee, t.method, t.contributor_type, t.in_kind, t.memo, t.contributor_addr,
                t.contributor_city, t.contributor_state, t.contributor_zip, t.contributor_employer, t.contributor_occupation,
                COALESCE(k.system_key, '') AS skey, COALESCE(k.report_line, '') AS line
         FROM fin_transactions t LEFT JOIN fin_categories k ON k.id = t.category_id
         WHERE t.deleted_at IS NULL AND t.direction = 'in'
           AND (k.system_key IN ('checks', 'pac', 'party', 'candidate_gift', 'candidate_loan', 'other_loan', 'in_kind')
                OR k.report_line IN ('11a', '11b', '11c', '11d', '13a', '13b')
                OR (COALESCE(k.system_key, '') = '' AND COALESCE(k.report_line, '') = '' AND t.contributor_type IS NOT NULL))",
        [],
    )?;
    let people = crate::common::People::load(c)?;
    for r in led {
        let date = s(&r, "date");
        let payee = s(&r, "payee");
        let ctype = s(&r, "contributor_type");
        let skey = s(&r, "skey");
        let line = s(&r, "line");
        let kind = match (skey.as_str(), line.as_str()) {
            ("candidate_loan", _) | (_, "13a") => "candidate_loan",
            ("other_loan", _) | (_, "13b") => "loan",
            ("candidate_gift", _) | (_, "11d") => "candidate",
            ("pac", _) | (_, "11c") => "pac",
            ("party", _) | (_, "11b") => "party",
            _ => match ctype.as_str() {
                "pac" => "pac",
                "party" => "party",
                "candidate" => "candidate",
                _ if looks_llc(&payee) => "llc",
                "other" => "business",
                _ => "individual",
            },
        };
        let (first, last) = split_name(&payee);
        let (election, designated) = election_for(&date, &s(&r, "memo"), primary);
        out.push(Gift {
            id: format!("tx:{}", s(&r, "id")),
            source: "ledger".into(),
            cents: r["amount_cents"].as_i64().unwrap_or(0),
            method: s(&r, "method"),
            kind: kind.into(),
            in_kind: r["in_kind"].as_i64().unwrap_or(0) == 1 || skey == "in_kind",
            donor_key: people.key(&payee, &s(&r, "contributor_zip")),
            first,
            last,
            name: payee,
            addr: s(&r, "contributor_addr"),
            city: s(&r, "contributor_city"),
            state: s(&r, "contributor_state"),
            zip: s(&r, "contributor_zip"),
            employer: s(&r, "contributor_employer"),
            occupation: s(&r, "contributor_occupation"),
            memo: s(&r, "memo"),
            other_money: skey.is_empty() && line.is_empty() && ctype == "other",
            election,
            designated,
            date,
            ..Default::default()
        });
    }
    Ok(out)
}

/// "Pat Lee" -> ("Pat", "Lee"); "Lee" -> ("", "Lee").
pub fn split_name(n: &str) -> (String, String) {
    let n = n.trim();
    match n.rsplit_once(' ') {
        Some((f, l)) => (f.trim().to_string(), l.trim().to_string()),
        None => (String::new(), n.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::super::rulesets::{build, CompSettings};
    use super::*;

    fn day(s: &str) -> NaiveDate {
        NaiveDate::parse_from_str(s, "%Y-%m-%d").unwrap()
    }

    fn fed() -> RuleSet {
        build(&CompSettings { rule_set: "federal".into(), office: "house".into(), primary_date: "2026-06-30".into(), ..Default::default() }, Some("2026-11-03"), "CO", day("2026-01-10"))
    }

    fn co() -> RuleSet {
        build(&CompSettings { rule_set: "colorado".into(), office: "state_house".into(), ..Default::default() }, Some("2026-11-03"), "CO", day("2026-01-10"))
    }

    fn gift(id: &str, date: &str, cents: i64, name: &str) -> Gift {
        let (election, designated) = election_for(date, "", Some("2026-06-30"));
        Gift {
            id: id.into(),
            source: "ledger".into(),
            date: date.into(),
            cents,
            method: "check".into(),
            kind: "individual".into(),
            name: name.into(),
            donor_key: format!("l:{}", name.to_lowercase()),
            employer: "School".into(),
            occupation: "Teacher".into(),
            state: "CO".into(),
            election,
            designated,
            ..Default::default()
        }
    }

    fn kinds(v: &[Issue], kind: &str) -> Vec<String> {
        v.iter().filter(|i| i.kind == kind).map(|i| i.gift_id.clone()).collect()
    }

    #[test]
    fn primary_and_general_limits_are_separate_and_aggregate() {
        let r = fed();
        // $2,000 + $1,500 before the primary is exactly $3,500: fine. Another $100 is over by $100.
        let mut g = vec![gift("a", "2026-03-01", 200_000, "Kim Ward"), gift("b", "2026-04-01", 150_000, "Kim Ward")];
        assert!(kinds(&run(&r, &g, &HashSet::new()), "over_limit").is_empty());
        g.push(gift("c", "2026-05-01", 10_000, "Kim Ward"));
        let issues = run(&r, &g, &HashSet::new());
        let over: Vec<&Issue> = issues.iter().filter(|i| i.kind == "over_limit").collect();
        assert_eq!(over.len(), 1);
        assert_eq!((over[0].gift_id.as_str(), over[0].cents), ("c", 10_000));
        // 60 days to fix it, and the fixes include redesignating to the general.
        assert_eq!(over[0].due_date.as_deref(), Some("2026-06-30"));
        assert!(over[0].fixes.iter().any(|f| f.key == "redesignate"));
        // After the primary, gifts count toward the general's own $3,500.
        let g2 = vec![gift("a", "2026-03-01", 350_000, "Kim Ward"), gift("d", "2026-08-01", 350_000, "Kim Ward")];
        assert!(kinds(&run(&r, &g2, &HashSet::new()), "over_limit").is_empty());
        // A gift marked for the general counts there even before the primary.
        let mut g3 = vec![gift("a", "2026-03-01", 350_000, "Kim Ward"), gift("e", "2026-04-01", 100_000, "Kim Ward")];
        g3[1].election = "general".into();
        assert!(kinds(&run(&r, &g3, &HashSet::new()), "over_limit").is_empty());
        // Later gifts over the limit join the same item (new key, total over, first deadline kept).
        let g4 = vec![gift("a", "2026-03-01", 350_000, "Kim Ward"), gift("b", "2026-03-10", 5_000, "Kim Ward"), gift("c", "2026-03-20", 7_000, "Kim Ward")];
        let over: Vec<Issue> = run(&r, &g4, &HashSet::new()).into_iter().filter(|i| i.kind == "over_limit").collect();
        assert_eq!(over.len(), 1);
        assert_eq!((over[0].key.as_str(), over[0].cents, over[0].due_date.as_deref()), ("over_limit:c", 12_000, Some("2026-05-09")));
        // Colorado: $225 per election, the excess back within 10 days, refund only.
        let issues = run(&co(), &[gift("x", "2026-03-01", 20_000, "Ana Ruiz"), gift("y", "2026-03-05", 5_000, "Ana Ruiz")], &HashSet::new());
        let over = issues.iter().find(|i| i.kind == "over_limit").unwrap();
        assert_eq!((over.cents, over.due_date.as_deref()), (2_500, Some("2026-03-15")));
        assert_eq!(over.fixes.len(), 1);
    }

    #[test]
    fn employer_and_occupation_thresholds() {
        // Federal: over $200 for the cycle, counted across gifts; one issue per donor; 30 days.
        let mut a = gift("a", "2026-03-01", 15_000, "Lee Park");
        let mut b = gift("b", "2026-03-10", 6_000, "Lee Park");
        a.employer.clear();
        b.employer.clear();
        let issues = run(&fed(), &[a.clone(), b.clone()], &HashSet::new());
        let d = issues.iter().filter(|i| i.kind == "details").collect::<Vec<_>>();
        assert_eq!(d.len(), 1);
        assert_eq!((d[0].gift_id.as_str(), d[0].due_date.as_deref()), ("b", Some("2026-04-09")));
        assert_eq!(d[0].letter, Some("best_efforts"));
        // Exactly $200 is not over.
        let mut c = gift("c", "2026-03-01", 20_000, "Sam Fox");
        c.occupation.clear();
        assert!(kinds(&run(&fed(), &[c.clone()], &HashSet::new()), "details").is_empty());
        // Colorado: $100 or more in one gift, not the total.
        let mut e = gift("e", "2026-03-01", 10_000, "Sam Fox");
        e.occupation.clear();
        assert_eq!(kinds(&run(&co(), &[e.clone()], &HashSet::new()), "details"), vec!["e"]);
        let mut f = gift("f", "2026-03-01", 9_000, "Sam Fox");
        f.occupation.clear();
        let mut f2 = f.clone();
        f2.id = "f2".into();
        assert!(kinds(&run(&co(), &[f, f2], &HashSet::new()), "details").is_empty(), "two $90 gifts never need it in Colorado");
    }

    #[test]
    fn prohibited_sources_cash_and_anonymous() {
        let r = fed();
        let corp = gift("corp", "2026-03-01", 50_000, "Acme Widgets Inc.");
        let mut foreign = gift("for", "2026-03-01", 5_000, "Jo Bloggs");
        foreign.country = "United Kingdom".into();
        foreign.state = String::new();
        let mut cash = gift("cash", "2026-03-01", 15_000, "Ray Cole");
        cash.method = "cash".into();
        let mut anon = gift("anon", "2026-03-01", 6_000, "");
        anon.method = "cash".into();
        let contractor = gift("k", "2026-03-01", 5_000, "Dana Builder");
        let list: HashSet<String> = ["dana builder".to_string()].into_iter().collect();
        let issues = run(&r, &[corp, foreign, cash, anon, contractor], &list);
        let keys: Vec<&str> = issues.iter().filter(|i| i.kind == "prohibited").map(|i| i.key.as_str()).collect();
        for k in ["corporate:corp", "foreign:for", "cash:cash", "anonymous:anon", "contractor:k"] {
            assert!(keys.contains(&k), "{k} in {keys:?}");
        }
        let cash = issues.iter().find(|i| i.key == "cash:cash").unwrap();
        assert_eq!(cash.cents, 5_000, "only the amount over $100 goes back");
        // $100 in cash exactly, and $50 anonymous, are fine federally; Colorado bars anonymous $20.
        let mut ok = gift("ok", "2026-03-01", 10_000, "Ray Cole");
        ok.method = "cash".into();
        let mut a50 = gift("a50", "2026-03-01", 5_000, "Anonymous");
        a50.method = "cash".into();
        assert!(kinds(&run(&r, &[ok, a50.clone()], &HashSet::new()), "prohibited").is_empty());
        assert_eq!(kinds(&run(&co(), &[a50], &HashSet::new()), "prohibited"), vec!["a50"]);
        assert!(looks_corporation("Smith & Co") && looks_corporation("Jones PC") && !looks_corporation("Coco Martin"));
    }

    #[test]
    fn colorado_llc_attribution() {
        let llc = gift("llc", "2026-03-01", 5_000, "Front Range Holdings LLC");
        let issues = run(&co(), &[llc.clone()], &HashSet::new());
        let i = issues.iter().find(|i| i.kind == "llc").unwrap();
        assert!(i.detail.contains("each member's own limit"));
        assert_eq!(i.due_date.as_deref(), Some("2026-03-31"), "returned within 30 days without the member list");
        assert!(!issues.iter().any(|i| i.key.starts_with("corporate:")), "an LLC is not flagged as a corporation");
        let fed_i = run(&fed(), &[llc], &HashSet::new());
        assert!(fed_i.iter().find(|i| i.kind == "llc").unwrap().detail.contains("partnership"));
    }

    #[test]
    fn notice_windows_exclude_the_last_48_hours_and_include_loans() {
        let r = fed();
        // General Nov 3: the 48-hour window is Oct 15 to Oct 31.
        let mut loan = gift("loan", "2026-10-20", 500_000, "Candidate");
        loan.kind = "candidate_loan".into();
        let early = gift("early", "2026-10-14", 100_000, "Ann Bell");
        let first = gift("first", "2026-10-15", 100_000, "Bo Chen");
        let last = gift("last", "2026-10-31", 100_000, "Cy Dunn");
        let late = gift("late", "2026-11-01", 100_000, "Di Ely");
        let small = gift("small", "2026-10-20", 99_999, "Ed Fay");
        let mut inkind = gift("inkind", "2026-10-21", 120_000, "Fi Gray");
        inkind.in_kind = true;
        // Primary June 30: window June 11 to June 27.
        let p = gift("p", "2026-06-27", 100_000, "Gu Hale");
        let p_late = gift("p_late", "2026-06-28", 100_000, "Hu Ives");
        let mut got = kinds(&run(&r, &[loan, early, first, last, late, small, inkind, p, p_late], &HashSet::new()), "notice");
        got.sort();
        assert_eq!(got, vec!["first", "inkind", "last", "loan", "p"]);
        let i = run(&r, &[gift("first", "2026-10-15", 100_000, "Bo Chen")], &HashSet::new()).into_iter().find(|i| i.kind == "notice").unwrap();
        assert_eq!(i.due_date.as_deref(), Some("2026-10-17"));
        // Colorado: 30 days before each election through election day, due in 24 hours.
        let c = co();
        let mut got = kinds(
            &run(&c, &[gift("a", "2026-10-03", 100_000, "A"), gift("b", "2026-10-04", 100_000, "B"), gift("c", "2026-11-03", 100_000, "C"), gift("d", "2026-05-31", 100_000, "D")], &HashSet::new()),
            "notice",
        );
        got.sort();
        assert_eq!(got, vec!["b", "c", "d"]);
    }

    #[test]
    fn duplicates_across_actblue_and_the_ledger() {
        let a = gift("ab:1", "2026-03-01", 2_500, "Pat Lee");
        let mut ab = a.clone();
        ab.source = "actblue".into();
        let mut led = a.clone();
        led.id = "tx:9".into();
        let got = kinds(&run(&fed(), &[ab, led], &HashSet::new()), "duplicate");
        assert_eq!(got, vec!["tx:9"]);
    }
}
