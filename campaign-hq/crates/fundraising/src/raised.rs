//! What "raised" means, in one place. Home, Analytics, Fundraising and the goals all add up these entries, so they can
//! never disagree.
//!
//! Raised = gifts that came in, less money given back:
//! - ActBlue gifts at their full amount (before fees), on the campaign's own calendar day (`local_date`);
//! - gifts typed into the Finance ledger: checks, cash, PAC, party and the candidate's own gifts, sorted by the same
//!   report lines Finance uses (11a to 11d). Loans, transfers, interest and other money in are not gifts;
//! - a refund comes off on the day it is paid back, for ActBlue and for the ledger alike (the way Finance and the
//!   report tie-out do it). So a refund can lower a later month, and never changes a month that is over.
//!
//! Goods and services given ([`in_kind`]) move no money and are added up apart. ActBlue's payouts to the bank are the
//! same gifts again, so a ledger line that is one is left out as soon as there are ActBlue gifts to count.
//!
//! Gifts and donors count the gifts that were kept (not wholly given back). The person behind a check is matched to
//! their ActBlue gifts the way Finance matches them (name and ZIP), so one person counts once.

use std::collections::{HashMap, HashSet};

use hq_core::chrono::NaiveDate;
use hq_core::chrono_tz::Tz;
use hq_core::prelude::*;
use hq_finance::common::{ab_person_key, ds, end_utc, start_utc, People};

/// Said next to the number.
pub const INCLUDES: &str = "ActBlue, checks and cash, after refunds. Loans and donated goods are not counted.";
/// The name for everything that did not come through ActBlue.
pub const OFFLINE: &str = "Checks and cash";

/// Money in (a gift) or money given back.
#[derive(Clone, Debug, Default)]
pub struct Entry {
    pub day: NaiveDate,
    /// What it adds to the total: a gift's full amount, or a refund as a negative number.
    pub cents: i64,
    /// A gift that was not wholly given back: it counts as a gift and its giver as a donor.
    pub counts: bool,
    /// For a gift: the amount less whatever was given back since.
    pub kept: i64,
    /// From the Finance ledger, not ActBlue.
    pub offline: bool,
    /// Who gave, as a key for counting. Never shown.
    pub who: String,
    pub refcode: String,
    pub refcode2: String,
    pub form: String,
    pub test: String,
    pub variation: String,
    pub kind: String,
    pub recurring: bool,
    pub state: String,
    pub zip: String,
    pub city: String,
    pub paid_at: String,
}

fn text(r: &Value, k: &str) -> String {
    r[k].as_str().unwrap_or("").trim().to_string()
}

/// ActBlue gifts given from `f` to `t`, and ActBlue refunds paid back in those days.
pub fn actblue(c: &Connection, f: NaiveDate, t: NaiveDate, tz: Tz) -> Result<Vec<Entry>> {
    let mut st = c.prepare(
        "SELECT lineitem_id, donor_id, email, first_name, last_name, zip, state, city, local_date, paid_at, amount_cents, status,
                refunded_at, refund_cents, refcode, refcode2, form_name, ab_test_name, ab_test_variation, kind, recurring
         FROM ab_contributions
         WHERE local_date BETWEEN ?1 AND ?2 OR (refunded_at IS NOT NULL AND refunded_at >= ?3 AND refunded_at < ?4)",
    )?;
    let mut out = Vec::new();
    let mut rows = st.query(params![ds(f), ds(t), start_utc(f, tz), end_utc(t, tz)])?;
    while let Some(r) = rows.next()? {
        let s = |k: &str| -> rusqlite::Result<String> { Ok(r.get::<_, Option<String>>(k)?.unwrap_or_default().trim().to_string()) };
        let Ok(day) = NaiveDate::parse_from_str(&s("local_date")?, "%Y-%m-%d") else { continue };
        let amount: i64 = r.get("amount_cents")?;
        let refund: Option<i64> = r.get("refund_cents")?;
        let refunded_at = s("refunded_at")?;
        let whole = s("status")? == "refunded";
        let back = if whole || !refunded_at.is_empty() { refund.unwrap_or(amount) } else { refund.unwrap_or(0) };
        // A refund with no date of its own comes off on the gift's day.
        let back_day = time::parse(&refunded_at).map(|x| x.with_timezone(&tz).date_naive()).unwrap_or(day);
        let (first, last) = (s("first_name")?, s("last_name")?);
        let (donor, email) = (s("donor_id")?, s("email")?);
        let zip = s("zip")?;
        let who = if donor.is_empty() && email.is_empty() && first.is_empty() && last.is_empty() {
            format!("g:{}", s("lineitem_id")?) // nothing to tell them by: one gift, one person
        } else {
            ab_person_key(&json!({ "donor_id": donor, "email": email, "first_name": first, "last_name": last, "zip": zip }))
        };
        let gift = Entry {
            day,
            cents: amount,
            counts: !whole && back < amount,
            kept: amount - back,
            offline: false,
            who,
            refcode: s("refcode")?,
            refcode2: s("refcode2")?,
            form: s("form_name")?,
            test: s("ab_test_name")?,
            variation: s("ab_test_variation")?,
            kind: s("kind")?,
            recurring: r.get::<_, Option<i64>>("recurring")?.unwrap_or(0) == 1,
            state: s("state")?.to_uppercase(),
            zip: zip.chars().take(5).collect(),
            city: s("city")?,
            paid_at: s("paid_at")?,
        };
        if back != 0 && back_day >= f && back_day <= t {
            out.push(Entry { day: back_day, cents: -back, counts: false, kept: 0, ..gift.clone() });
        }
        if day >= f && day <= t {
            out.push(gift);
        }
    }
    Ok(out)
}

/// Finance's report line for money in: the category's own line, with a PAC, party or candidate moved off the line for
/// people. With no category, who gave it decides.
fn line_in<'a>(report_line: &'a str, giver: &str) -> &'a str {
    match (report_line, giver) {
        ("" | "11a", "pac") => "11c",
        ("" | "11a", "party") => "11b",
        ("" | "11a", "candidate") => "11d",
        ("", "individual") => "11a",
        ("", _) => "15",
        (l, _) => l,
    }
}

/// A ledger line that is really ActBlue moving the same gifts again: sending them on to the bank, or taking a refund
/// back. A named giver whose note only talks about ActBlue ("check deposit, ActBlue would not take her card") is a gift.
fn is_actblue_move(payee: &str, memo: &str) -> bool {
    let squash = |s: &str| s.to_lowercase().replace([' ', '-', '*', ':'], "");
    if squash(payee).contains("actblue") {
        return true;
    }
    let m = squash(memo);
    if payee.trim().is_empty() && m.contains("actblue") {
        return true;
    }
    ["payout", "deposit", "transfer", "disburse", "technical"].iter().any(|w| m.contains(&format!("actblue{w}")))
        || ["payout", "deposit", "transfer", "disbursement"].iter().any(|w| m.contains(&format!("{w}fromactblue")))
}

/// Gifts and refunds typed into the Finance ledger. The second list is goods and services given.
fn ledger(c: &Connection, f: NaiveDate, t: NaiveDate) -> Result<(Vec<Entry>, Vec<Entry>)> {
    // Finance's own columns are not there in an app that runs without the Finance module.
    let full: bool = db::one(
        c,
        "SELECT (SELECT COUNT(*) FROM pragma_table_info('fin_categories') WHERE name = 'report_line')
              + (SELECT COUNT(*) FROM pragma_table_info('fin_transactions') WHERE name = 'contributor_zip') = 2",
        [],
    )?;
    let (line, zip) = if full { ("k.report_line", "t.contributor_zip") } else { ("NULL", "NULL") };
    let rows = db::rows(
        c,
        &format!(
            "SELECT t.id, t.date, t.direction, t.amount_cents, t.in_kind, t.payee, t.memo, t.contributor_type, t.created_at,
                    k.system_key, {line} AS report_line, {zip} AS zip
             FROM fin_transactions t LEFT JOIN fin_categories k ON k.id = t.category_id
             WHERE t.deleted_at IS NULL AND t.date BETWEEN ?1 AND ?2 AND (t.direction = 'in' OR k.id IS NOT NULL)"
        ),
        params![ds(f), ds(t)],
    )?;
    // Until the gifts themselves are here, a typed payout is all there is to count, so it stays in.
    let has_actblue: bool = db::one(c, "SELECT EXISTS (SELECT 1 FROM ab_contributions)", [])?;
    let (mut money, mut goods) = (Vec::new(), Vec::new());
    let mut people: Option<People> = None;
    for r in rows {
        let Ok(day) = NaiveDate::parse_from_str(&text(&r, "date"), "%Y-%m-%d") else { continue };
        let cents = r["amount_cents"].as_i64().unwrap_or(0);
        let (key, report_line) = (text(&r, "system_key"), text(&r, "report_line"));
        let kind_given = r["in_kind"].as_i64() == Some(1) || key == "in_kind";
        let (payee, memo) = (text(&r, "payee"), text(&r, "memo"));
        if has_actblue && is_actblue_move(&payee, &memo) {
            continue;
        }
        let mut e = Entry { day, offline: true, kind: "offline".into(), paid_at: text(&r, "created_at"), ..Default::default() };
        if text(&r, "direction") == "out" {
            if !kind_given && (report_line.starts_with("20") || key == "refunds") {
                e.cents = -cents;
                money.push(e);
            }
            continue;
        }
        let giver = text(&r, "contributor_type");
        if !line_in(&report_line, &giver).starts_with("11") {
            continue;
        }
        e.cents = cents;
        e.kept = cents;
        e.counts = cents > 0;
        e.who = if payee.is_empty() {
            format!("t:{}", text(&r, "id"))
        } else {
            if people.is_none() {
                people = Some(People::load(c)?);
            }
            people.as_ref().map(|p| p.key(&payee, &text(&r, "zip"))).unwrap_or_default()
        };
        if kind_given { &mut goods } else { &mut money }.push(e);
    }
    Ok((money, goods))
}

/// Every gift and refund from `f` to `t`: the entries that make up "raised".
pub fn load(c: &Connection, f: NaiveDate, t: NaiveDate, tz: Tz) -> Result<Vec<Entry>> {
    let mut all = actblue(c, f, t, tz)?;
    all.extend(ledger(c, f, t)?.0);
    Ok(all)
}

/// Before any gift.
pub fn dawn() -> NaiveDate {
    NaiveDate::from_ymd_opt(1990, 1, 1).unwrap_or_default()
}

/// The value of goods and services given from `f` to `t`. Never part of raised.
pub fn in_kind(c: &Connection, f: NaiveDate, t: NaiveDate) -> Result<i64> {
    Ok(ledger(c, f, t)?.1.iter().map(|e| e.cents).sum())
}

/// The day of each person's first gift, however they gave.
pub fn first_days(c: &Connection, through: NaiveDate, tz: Tz) -> Result<HashMap<String, NaiveDate>> {
    let mut out: HashMap<String, NaiveDate> = HashMap::new();
    for e in load(c, dawn(), through, tz)?.into_iter().filter(|e| e.counts) {
        out.entry(e.who).and_modify(|d| *d = (*d).min(e.day)).or_insert(e.day);
    }
    Ok(out)
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Totals {
    pub raised: i64,
    /// The part that came by check, cash and so on.
    pub offline: i64,
    /// What was given back (already taken off `raised`).
    pub back: i64,
    pub gifts: i64,
    pub donors: i64,
    /// The average gift, after refunds.
    pub avg: i64,
}

/// Adds up the entries between two days, both included.
pub fn totals(all: &[Entry], f: NaiveDate, t: NaiveDate) -> Totals {
    sum(all.iter().filter(|e| e.day >= f && e.day <= t))
}

pub fn sum<'a>(entries: impl Iterator<Item = &'a Entry>) -> Totals {
    let mut o = Totals::default();
    let (mut kept, mut who) = (0i64, HashSet::new());
    for e in entries {
        o.raised += e.cents;
        if e.offline {
            o.offline += e.cents;
        }
        if e.cents < 0 {
            o.back -= e.cents;
        }
        if e.counts {
            o.gifts += 1;
            kept += e.kept;
            who.insert(e.who.as_str());
        }
    }
    o.donors = who.len() as i64;
    o.avg = if o.gifts > 0 { kept / o.gifts } else { 0 };
    o
}

/// The same sums for each value of `key`.
pub fn group<'a, K: std::hash::Hash + Eq>(entries: impl Iterator<Item = &'a Entry>, key: impl Fn(&Entry) -> K) -> HashMap<K, Totals> {
    let mut lists: HashMap<K, Vec<&Entry>> = HashMap::new();
    for e in entries {
        lists.entry(key(e)).or_default().push(e);
    }
    lists.into_iter().map(|(k, v)| (k, sum(v.into_iter()))).collect()
}

/// A goal's progress in money, donors or first-time donors from `f` to `t`. A goal for one link tag or one donate page
/// is about ActBlue links, so only ActBlue gifts through it count.
pub fn toward(c: &Connection, kind: &str, f: NaiveDate, t: NaiveDate, tz: Tz, refcode: Option<&str>, form: Option<&str>) -> Result<i64> {
    let scoped = refcode.is_some() || form.is_some();
    let all = if scoped { actblue(c, f, t, tz)? } else { load(c, f, t, tz)? };
    let mine = |e: &&Entry| refcode.is_none_or(|r| e.refcode == r) && form.is_none_or(|x| e.form == x);
    if kind == "new_donors" {
        let first = first_days(c, t, tz)?;
        let who: HashSet<&str> =
            all.iter().filter(mine).filter(|e| e.counts && first.get(&e.who) == Some(&e.day)).map(|e| e.who.as_str()).collect();
        return Ok(who.len() as i64);
    }
    let s = sum(all.iter().filter(mine));
    Ok(if kind == "donors" { s.donors } else { s.raised })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lines_and_payouts() {
        assert_eq!(line_in("", "individual"), "11a");
        assert_eq!(line_in("", "party"), "11b");
        assert_eq!(line_in("11a", "pac"), "11c");
        assert_eq!(line_in("13a", "candidate"), "13a", "a loan from the candidate stays a loan");
        assert_eq!(line_in("", ""), "15", "money in from nobody in particular is not a gift");
        assert!(is_actblue_move("ActBlue", ""));
        assert!(is_actblue_move("ACT BLUE *PAYOUT", ""));
        assert!(is_actblue_move("First Bank", "Act-Blue deposit"));
        assert!(is_actblue_move("First Bank", "Weekly transfer from ActBlue"));
        assert!(is_actblue_move("", "ActBlue, week of May 3"));
        assert!(!is_actblue_move("Jordan Sample", "also gives on ActBlue"));
        assert!(!is_actblue_move("Jordan Sample", "Check in Friday's deposit, ActBlue would not take the card"));
    }
}
