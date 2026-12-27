//! Drafts a person copies or downloads and sends themselves: the best-efforts follow-up for missing donor details,
//! the letters for a gift over the limit, refunds, and Colorado's LLC member statement. Plus the "Paid for by" line.
//! Nothing here is ever sent by Campaign HQ.

use hq_core::campaign::Campaign;
use hq_core::money;
use serde_json::{json, Value};

use super::checks::{Gift, Issue};
use super::rulesets::{CompSettings, RuleSet};

/// The federal best-efforts statement (FEC, "Best efforts to document receipts"), word for word.
pub const FEC_BEST_EFFORTS: &str = "Federal law requires us to use our best efforts to collect and report the name, mailing address, occupation and name of employer of individuals whose contributions exceed $200 in an election cycle.";

fn committee(c: &Campaign) -> String {
    let n = c.committee_name.trim();
    if !n.is_empty() {
        n.to_string()
    } else if !c.name.trim().is_empty() {
        c.name.trim().to_string()
    } else {
        "our campaign".into()
    }
}

fn first_of(g: &Gift) -> String {
    let f = g.first.trim();
    if f.is_empty() { "friend".into() } else { f.to_string() }
}

fn long_date(d: &str) -> String {
    chrono::NaiveDate::parse_from_str(d, "%Y-%m-%d").map(|x| x.format("%B %-d, %Y").to_string()).unwrap_or_else(|_| d.to_string())
}

/// The "Paid for by" line for this rule set, and the notes that go with it.
pub fn disclaimer(rules: &RuleSet, cs: &CompSettings, c: &Campaign) -> Value {
    let base = c.paid_for_by.trim();
    let mut line = if base.to_lowercase().starts_with("paid for by") {
        base.trim_end_matches('.').to_string()
    } else {
        format!("Paid for by {}", committee(c))
    };
    line.push('.');
    let mut notes = Vec::new();
    let mut missing = Vec::new();
    if rules.key == "colorado" {
        // The committee is not a natural person, so its registered agent is named too.
        let agent = cs.registered_agent.trim();
        if agent.is_empty() {
            missing.push("registered_agent");
            line.push_str(" Registered Agent: [name of your registered agent].");
        } else {
            line.push_str(&format!(" Registered Agent: {agent}."));
        }
        notes.push("Colorado: needed on communications when the campaign spends over $1,000 a year on them; the Secretary of State recommends it on every communication, whatever it costs.".to_string());
        notes.push("Online ads too small for it may link to a page that shows it.".into());
    } else if rules.key == "federal" {
        notes.push("Federal: needed on public communications (TV, radio, print, outdoor, paid online ads, mail or calls to over 500 people), the campaign website and email sent to over 500 people.".to_string());
        notes.push("It must be easy to read: as big as most of the other text, with good contrast. In video, on screen at least 4 seconds.".into());
        notes.push("On anything that asks for money, also include the best-efforts statement.".into());
    } else {
        notes.push("Check your state's rules for where the line is needed and what else it must say.".to_string());
    }
    if c.committee_name.trim().is_empty() && base.is_empty() {
        missing.push("committee_name");
    }
    json!({ "line": line, "notes": notes, "missing": missing, "source": rules.disclaimer_source, "best_efforts": if rules.key == "federal" { Some(FEC_BEST_EFFORTS) } else { None } })
}

/// Warns (never blocks) when a message or ad is missing the line.
pub fn check_text(rules: &RuleSet, cs: &CompSettings, c: &Campaign, text: &str) -> Value {
    let t = text.to_lowercase();
    let mut warnings = Vec::new();
    if !t.contains("paid for by") {
        warnings.push("It doesn't say \"Paid for by\".".to_string());
    } else {
        let name = committee(c).to_lowercase();
        if name != "our campaign" && !t.contains(&name) {
            warnings.push(format!("It doesn't name the committee ({}).", committee(c)));
        }
    }
    if rules.key == "colorado" && !t.contains("registered agent") {
        warnings.push(if cs.registered_agent.trim().is_empty() {
            "Colorado: add \"Registered Agent:\" and your agent's name.".to_string()
        } else {
            format!("Colorado: add \"Registered Agent: {}\".", cs.registered_agent.trim())
        });
    }
    let asks = ["donate", "contribute", "chip in", "give $", "actblue"].iter().any(|w| t.contains(w));
    if rules.key == "federal" && asks && !t.contains("best efforts") {
        warnings.push("It asks for money: add the best-efforts statement.".into());
    }
    json!({ "ok": warnings.is_empty(), "warnings": warnings })
}

/// A short thank-you for one gift, to copy and send by hand. It asks for nothing.
pub fn thank_you(rules: &RuleSet, cs: &CompSettings, c: &Campaign, name: &str, cents: i64, date: &str) -> Value {
    let first = name.split_whitespace().next().unwrap_or("friend");
    let cm = committee(c);
    let paid = disclaimer(rules, cs, c)["line"].as_str().unwrap_or("").to_string();
    let body = format!(
        "Dear {first},\n\nThank you for your gift of {} on {} to {cm}. Support like yours is what keeps this campaign going.\n\nWith thanks,\n{cm}\n\n{paid}",
        money::fmt(cents),
        long_date(date)
    );
    json!({ "subject": "Thank you", "body": body })
}

/// The draft for an issue. `kind` is the issue's letter (best_efforts | excess | refund | llc).
pub fn draft(kind: &str, rules: &RuleSet, cs: &CompSettings, c: &Campaign, g: &Gift, issue: &Issue) -> Option<Value> {
    let cm = committee(c);
    let amount = money::fmt(g.cents);
    let when = long_date(&g.date);
    let sign = format!("{}\n{}", if cs.treasurer_name.trim().is_empty() { "Treasurer".to_string() } else { format!("{}, Treasurer", cs.treasurer_name.trim()) }, cm);
    let paid = disclaimer(rules, cs, c)["line"].as_str().unwrap_or("").to_string();
    let due = issue.due_date.as_deref().map(long_date).unwrap_or_default();
    // An over-limit item can stand for several gifts: it then carries the first one's date and the whole excess, while
    // `g` is only the latest. Such a letter gives the election's total instead of naming one gift.
    let several = issue.date != g.date || issue.cents > g.cents;
    let total = rules
        .limit_for(&g.kind)
        .or_else(|| rules.limit_for("individual"))
        .map(|l| format!(" of {}", money::fmt(l.cents + issue.cents)))
        .unwrap_or_default();
    let (subject, body, how): (String, String, Vec<String>) = match kind {
        "excess" if rules.key == "colorado" && several => (
            "Returning part of your contributions".into(),
            format!(
                "Dear {first},\n\nThank you for your contributions to {cm}.\n\nColorado limits how much one person may give a candidate for each election. Your gifts for the {el} election add up to a total{total}, which is more than the limit, so we are returning {over}, the amount over it, with this letter.\n\nThank you for your generous support.\n\n{sign}\n\n{paid}",
                first = first_of(g),
                el = g.election,
                over = money::fmt(issue.cents)
            ),
            vec![format!("Colorado: the excess goes back within 10 days of receiving each gift. The first of those deadlines is {due}. Record the refund in Finance."), "Keep a copy with the refund check or receipt.".into()],
        ),
        "best_efforts" if rules.key == "colorado" => (
            "Your occupation and employer".into(),
            format!(
                "Dear {first},\n\nThank you for your contribution of {amount} on {when} to {cm}.\n\nColorado law requires us to report the occupation and employer of anyone who gives $100 or more at one time. We don't have yours yet. Could you reply with them?\n\nOccupation: ______________________\nEmployer: ______________________\n\nIf we can't get them within 30 days of your gift, the law requires us to return it.\n\nThank you,\n{sign}\n\n{paid}",
                first = first_of(g)
            ),
            vec![
                format!("Send it now: you have until {due}. If the details don't come, return the gift by the 31st day."),
                "Keep a copy of what you sent and any reply.".into(),
            ],
        ),
        "best_efforts" => (
            "A quick question about your contribution".into(),
            format!(
                "Dear {first},\n\nThank you for your contribution of {amount} on {when} to {cm}.\n\n{FEC_BEST_EFFORTS}\n\nWe don't have your occupation and the name of your employer on file. Could you reply with them?\n\nOccupation: ______________________\nEmployer: ______________________\n\nThank you again,\n{sign}\n\n{paid}",
                first = first_of(g)
            ),
            vec![
                format!("Send it once, by {due} (within 30 days of the gift). It may thank them, but it must not ask for more money or talk about anything else."),
                "By mail: include a pre-addressed return envelope. By phone: write a short note of the call and keep it.".into(),
                "Keep a copy: it is your record of best efforts. If they answer later, the treasurer amends the report or adds a memo line.".into(),
            ],
        ),
        "excess" if rules.key == "colorado" => (
            "Returning part of your contribution".into(),
            format!(
                "Dear {first},\n\nThank you for your contribution of {amount} on {when} to {cm}.\n\nColorado limits how much one person may give a candidate for each election. Your gifts for the {el} election came to more than the limit, so we are returning {over}, the amount over it, with this letter.\n\nThank you for your generous support.\n\n{sign}\n\n{paid}",
                first = first_of(g),
                el = g.election,
                over = money::fmt(issue.cents)
            ),
            vec![format!("Colorado: return the excess within 10 days of receiving it, by {due}. Record the refund in Finance."), "Keep a copy with the refund check or receipt.".into()],
        ),
        "excess" => {
            let other = if g.election == "primary" { "general" } else { "primary" };
            let (thanks, so) = if several {
                (format!("your contributions to {cm}"), format!("Your gifts for the {} election add up to a total{total}", g.election) + ", which is")
            } else {
                (format!("your contribution of {amount} on {when} to {cm}"), format!("With this gift, your total for the {} election is", g.election))
            };
            (
                "About your contribution".into(),
                format!(
                    "Dear {first},\n\nThank you for {thanks}.\n\nFederal law limits how much one person may give a candidate for each election. {so} {over} more than the limit. You can choose one of these:\n\n[ ] Refund the {over} to me.\n[ ] Use the {over} for the {other} election instead (redesignation).\n[ ] Part of this came from a joint account: count {over} as a gift from the other account holder, who also signs below (reattribution).\n\nSignature: ______________________   Date: __________\nSecond signature (joint account only): ______________________\n\nIf we don't hear from you by {due}, we will refund the {over}.\n\nThank you,\n{sign}\n\n{paid}",
                    first = first_of(g),
                    over = money::fmt(issue.cents)
                ),
                vec![
                    format!("The signed form, or the refund, has to happen within 60 days of receiving the gift: by {due}."),
                    "Don't spend the extra meanwhile: keep enough cash to refund it.".into(),
                    "Moving money to the general only works if the candidate is on the general ballot; money moved to the primary only if primary debts cover it.".into(),
                    "Keep the signed form and proof of its date for three years.".into(),
                ],
            )
        }
        "refund" => (
            "Returning your contribution".into(),
            format!(
                "Dear {first},\n\nThank you for your contribution of {amount} on {when} to {cm}.\n\nWe can only accept contributions the law allows, and we are not able to accept this one ({why}). We are returning {back} with this letter.\n\nThank you for understanding.\n\n{sign}\n\n{paid}",
                first = first_of(g),
                why = issue.title.to_lowercase(),
                back = money::fmt(issue.cents)
            ),
            vec![
                "Check with your treasurer first: if the gift turns out to be allowed, keep a note of why and mark it handled instead.".into(),
                if rules.key == "federal" { format!("Federal: confirm or refund questionable gifts within 30 days: by {due}.") } else { "Return it as soon as you can and record the refund in Finance.".into() },
            ],
        ),
        "llc" if rules.key == "colorado" => (
            "Statement we need for your LLC's contribution".into(),
            format!(
                "Dear {name},\n\nThank you for the contribution of {amount} on {when} to {cm}.\n\nColorado law lets an LLC contribute only with a written statement that it is allowed to, and it counts the gift against each member's own limit. Please send us a signed statement that includes:\n\n1. That the LLC is eligible to contribute (no member is a corporation, labor union, foreign national or foreign government, or a lobbyist, and the LLC is not taxed as a corporation or publicly traded).\n2. The name and address of every member.\n3. How much of the contribution goes to each member, by their share of ownership.\n4. The occupation and employer of each member given $100 or more.\n\nIf we don't receive it within 30 days of the gift, the law requires us to return it.\n\nThank you,\n{sign}\n\n{paid}",
                name = if g.name.is_empty() { "friend".to_string() } else { g.name.clone() }
            ),
            vec![format!("Return the gift by {due} if the statement doesn't come."), "Keep the statement for one year after the cycle ends.".into(), "Report the LLC and each member, at any amount.".into()],
        ),
        "llc" => (
            "A question about your LLC's contribution".into(),
            format!(
                "Dear {name},\n\nThank you for the contribution of {amount} on {when} to {cm}.\n\nFederal law treats an LLC's contribution differently depending on how the LLC is taxed. Could you tell us:\n\n1. Is the LLC taxed as a partnership, or as a corporation? Is it publicly traded?\n2. Who are its members, and how much of the contribution should be counted for each?\n\nThank you,\n{sign}\n\n{paid}",
                name = if g.name.is_empty() { "friend".to_string() } else { g.name.clone() }
            ),
            vec!["An LLC taxed as a corporation, or publicly traded, may not give: refund it.".into(), "Keep the LLC's answer with the record of the gift.".into()],
        ),
        _ => return None,
    };
    Some(json!({ "kind": kind, "subject": subject, "body": body, "how": how, "to": g.name, "draft": true }))
}

#[cfg(test)]
mod tests {
    use super::super::checks::{run, Gift};
    use super::super::rulesets::build;
    use super::*;
    use hq_core::money;
    use std::collections::HashSet;

    fn camp() -> Campaign {
        Campaign { committee_name: "Friends of Sam Rivera".into(), name: "Sam Rivera for Congress".into(), ..Default::default() }
    }

    #[test]
    fn best_efforts_letter_has_the_statement_and_no_ask() {
        let r = build(&CompSettings { rule_set: "federal".into(), ..Default::default() }, Some("2026-11-03"), "CO", chrono::NaiveDate::from_ymd_opt(2026, 1, 5).unwrap());
        let g = Gift { id: "a".into(), date: "2026-03-01".into(), cents: 25_000, kind: "individual".into(), name: "Pat Lee".into(), first: "Pat".into(), donor_key: "x".into(), election: "primary".into(), ..Default::default() };
        let issues = run(&r, std::slice::from_ref(&g), &HashSet::new());
        let i = issues.iter().find(|i| i.kind == "details").unwrap();
        let d = draft("best_efforts", &r, &CompSettings::default(), &camp(), &g, i).unwrap();
        let body = d["body"].as_str().unwrap();
        assert!(body.contains(FEC_BEST_EFFORTS));
        assert!(body.contains("Dear Pat") && body.contains("$250.00") && body.contains("March 1, 2026"));
        for ask in ["donate", "chip in", "actblue", "http"] {
            assert!(!body.to_lowercase().contains(ask), "no new ask: {ask}");
        }
        assert!(d["how"][0].as_str().unwrap().contains("March 31, 2026"));
    }

    #[test]
    fn a_letter_about_several_gifts_names_the_total_not_one_small_gift() {
        for set in ["colorado", "federal"] {
            let mut cs = CompSettings { rule_set: set.into(), ..Default::default() };
            if set == "colorado" {
                cs.office = "other".into();
                cs.custom.limit_cents = 250_000;
                cs.custom.per = "election".into();
            }
            let r = build(&cs, Some("2026-11-03"), "CO", chrono::NaiveDate::from_ymd_opt(2026, 10, 20).unwrap());
            let limit = r.limit_for("individual").expect("a limit").cents;
            let gift = |id: &str, date: &str, cents: i64| Gift { id: id.into(), date: date.into(), cents, kind: "individual".into(), name: "Pat Lee".into(), first: "Pat".into(), donor_key: "x".into(), election: "general".into(), ..Default::default() };
            let gifts = [gift("a", "2026-07-01", limit + 100_000), gift("b", "2026-10-12", 25_100)];
            let issues = run(&r, &gifts, &HashSet::new());
            let i = issues.iter().find(|i| i.kind == "over_limit").unwrap();
            let d = draft("excess", &r, &cs, &camp(), &gifts[1], i).unwrap();
            let body = d["body"].as_str().unwrap();
            assert!(!body.contains("$251.00") && !body.contains("October 12"), "{set}: {body}");
            assert!(body.contains(&money::fmt(limit + 125_100)) && body.contains("$1,251.00"), "{set}: {body}");
            // One gift over on its own is still named.
            let one = [gift("c", "2026-10-12", limit + 500)];
            let issues = run(&r, &one, &HashSet::new());
            let d = draft("excess", &r, &cs, &camp(), &one[0], issues.iter().find(|i| i.kind == "over_limit").unwrap()).unwrap();
            assert!(d["body"].as_str().unwrap().contains("October 12, 2026"));
        }
    }

    #[test]
    fn disclaimer_lines() {
        let fed = build(&CompSettings { rule_set: "federal".into(), ..Default::default() }, Some("2026-11-03"), "CO", chrono::NaiveDate::from_ymd_opt(2026, 1, 5).unwrap());
        assert_eq!(disclaimer(&fed, &CompSettings::default(), &camp())["line"], "Paid for by Friends of Sam Rivera.");
        let cs = CompSettings { rule_set: "colorado".into(), registered_agent: "Alex Moreno".into(), ..Default::default() };
        let co = build(&cs, Some("2026-11-03"), "CO", chrono::NaiveDate::from_ymd_opt(2026, 1, 5).unwrap());
        assert_eq!(disclaimer(&co, &cs, &camp())["line"], "Paid for by Friends of Sam Rivera. Registered Agent: Alex Moreno.");
        let w = check_text(&co, &cs, &camp(), "Vote Tuesday! Paid for by Friends of Sam Rivera.");
        assert_eq!(w["ok"], false);
        assert!(w["warnings"][0].as_str().unwrap().contains("Registered Agent: Alex Moreno"));
        assert_eq!(check_text(&co, &cs, &camp(), "Paid for by Friends of Sam Rivera. Registered Agent: Alex Moreno.")["ok"], true);
        let w = check_text(&fed, &cs, &camp(), "Chip in $5 today! Paid for by Friends of Sam Rivera.");
        assert!(w["warnings"][0].as_str().unwrap().contains("best-efforts"));
    }
}
