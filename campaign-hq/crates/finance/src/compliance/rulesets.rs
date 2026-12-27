//! The compliance rule sets as data: federal (FEC, 2025-2026) and Colorado state offices, plus a rule set the campaign
//! fills in itself for any other state. Every figure carries the source it came from and whether that source was read
//! in full ("verified") or still needs checking. The research behind them is `docs/research/compliance-finance.md`
//! and `docs/research/compliance-colorado.md`.

use chrono::{Datelike, Duration, NaiveDate, Weekday};
use serde::{Deserialize, Serialize};

/// Where a figure comes from. Shown on the page as a "Source" link.
#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct Source {
    pub id: &'static str,
    pub label: &'static str,
    pub url: &'static str,
    pub verified: bool,
}

pub const SOURCES: &[Source] = &[
    Source { id: "fec_limits", label: "FEC: contribution limits", url: "https://www.fec.gov/help-candidates-and-committees/candidate-taking-receipts/contribution-limits/", verified: true },
    Source { id: "fec_itemize", label: "FEC: itemizing and aggregation", url: "https://www.fec.gov/help-candidates-and-committees/filing-reports/individual-contributions/", verified: true },
    Source { id: "fec_best_efforts", label: "FEC: best efforts to get donor details", url: "https://www.fec.gov/help-candidates-and-committees/best-efforts-document-receipts/", verified: true },
    Source { id: "fec_who", label: "FEC: who can and can't contribute", url: "https://www.fec.gov/help-candidates-and-committees/candidate-taking-receipts/who-can-and-cant-contribute/", verified: true },
    Source { id: "fec_contractors", label: "FEC: federal government contractors", url: "https://www.fec.gov/help-candidates-and-committees/federal-government-contractors/", verified: true },
    Source { id: "fec_foreign", label: "FEC: foreign nationals", url: "https://www.fec.gov/help-candidates-and-committees/foreign-nationals/", verified: true },
    Source { id: "fec_excess", label: "FEC: fixing an excessive contribution", url: "https://www.fec.gov/help-candidates-and-committees/candidate-taking-receipts/remedying-excessive-contribution/", verified: true },
    Source { id: "fec_questionable", label: "FEC: questionable contributions", url: "https://www.fec.gov/help-candidates-and-committees/candidate-taking-receipts/questionable-contributions/", verified: true },
    Source { id: "fec_48h", label: "FEC: 48-hour notices", url: "https://www.fec.gov/help-candidates-and-committees/filing-reports/48-hour-notices/", verified: true },
    Source { id: "fec_conduit", label: "FEC: gifts through conduits like ActBlue", url: "https://www.fec.gov/help-candidates-and-committees/filing-reports/contributions-received-through-conduits/", verified: true },
    Source { id: "fec_quarterly", label: "FEC: quarterly reports", url: "https://www.fec.gov/help-candidates-and-committees/filing-reports/quarterly-reports/", verified: true },
    Source { id: "fec_pre", label: "FEC: pre-election reports", url: "https://www.fec.gov/help-candidates-and-committees/filing-reports/pre-election-reports/", verified: true },
    Source { id: "fec_post", label: "FEC: post-general reports", url: "https://www.fec.gov/help-candidates-and-committees/filing-reports/post-general-election-reports/", verified: true },
    Source { id: "fec_dates", label: "FEC: dates and deadlines", url: "https://www.fec.gov/help-candidates-and-committees/dates-and-deadlines/", verified: true },
    Source { id: "fec_disclaimers", label: "FEC: advertising and disclaimers", url: "https://www.fec.gov/help-candidates-and-committees/advertising-and-disclaimers/", verified: true },
    Source { id: "fec_format", label: "FEC: .fec layouts (fecfile-validate)", url: "https://github.com/fecgov/fecfile-validate/tree/main/schema", verified: true },
    Source { id: "co_manual", label: "Colorado SOS: Campaign and Political Finance Manual", url: "https://www.coloradosos.gov/pubs/elections/CampaignFinance/files/CPFManual.pdf", verified: true },
    Source { id: "co_rules", label: "Colorado SOS: campaign finance rules (8 CCR 1505-6)", url: "https://www.coloradosos.gov/pubs/rule_making/CurrentRules/8CCR1505-6CPF.pdf", verified: true },
    Source { id: "co_limits", label: "Colorado SOS: contribution limits", url: "https://www.coloradosos.gov/pubs/elections/CampaignFinance/limits/contributions.html", verified: true },
    Source { id: "co_cycle", label: "Colorado SOS: election cycles", url: "https://www.coloradosos.gov/pubs/elections/CampaignFinance/limits/electionCycle.html", verified: true },
    Source { id: "co_cal_2026", label: "Colorado SOS: 2026 filing calendar", url: "https://www.sos.state.co.us/pubs/elections/CampaignFinance/calendars/2026/stateFrequent.html", verified: true },
    Source { id: "co_cal_2025", label: "Colorado SOS: 2025 quarterly calendar", url: "https://www.coloradosos.gov/pubs/elections/CampaignFinance/calendars/2025/2025StateInfrequentQtrly.pdf", verified: true },
    Source { id: "co_disclaimers", label: "Colorado SOS: disclaimer guidance", url: "https://www.coloradosos.gov/pubs/elections/CampaignFinance/files/DisclaimerStatementsGuidance.pdf", verified: true },
    Source { id: "custom", label: "Your own figures (check them with your treasurer)", url: "", verified: false },
];

pub fn source(id: &str) -> Option<&'static Source> {
    SOURCES.iter().find(|s| s.id == id)
}

/// What the campaign picked in Settings. Stored as `compliance.settings`.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct CompSettings {
    /// "" (not chosen yet) | federal | colorado | custom
    pub rule_set: String,
    /// federal: house | senate. colorado: statewide | state_senate | state_house | board_regent | district_attorney | other.
    pub office: String,
    /// YYYY-MM-DD, empty = worked out (Colorado's last Tuesday in June) or none.
    pub primary_date: String,
    /// YYYY-MM-DD, empty = the campaign's election date.
    pub general_date: String,
    /// The FEC committee id (C00000000), federal only.
    pub fec_committee_id: String,
    pub treasurer_name: String,
    /// Colorado: the registered agent (a person) named on disclaimers and filings.
    pub registered_agent: String,
    /// Used when rule_set is custom.
    pub custom: CustomRules,
}

impl Default for CompSettings {
    fn default() -> Self {
        CompSettings {
            rule_set: String::new(),
            office: String::new(),
            primary_date: String::new(),
            general_date: String::new(),
            fec_committee_id: String::new(),
            treasurer_name: String::new(),
            registered_agent: String::new(),
            custom: CustomRules::default(),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct CustomRules {
    pub limit_cents: i64,
    /// election | cycle
    pub per: String,
    pub itemize_cents: i64,
    pub occupation_cents: i64,
    pub cash_cap_cents: i64,
    pub anon_cap_cents: i64,
    pub notice_cents: i64,
    pub notice_days: i64,
    pub cycle_years: i64,
}

impl Default for CustomRules {
    fn default() -> Self {
        CustomRules {
            limit_cents: 0,
            per: "election".into(),
            itemize_cents: 0,
            occupation_cents: 0,
            cash_cap_cents: 0,
            anon_cap_cents: 0,
            notice_cents: 0,
            notice_days: 0,
            cycle_years: 2,
        }
    }
}

#[derive(Clone, Debug, Serialize)]
pub struct LimitRule {
    /// individual | business | pac | multicandidate_pac | party | candidate_committee | small_donor
    pub who: &'static str,
    pub label: String,
    /// election | cycle
    pub per: &'static str,
    pub cents: i64,
    pub unsure: bool,
    pub source: &'static str,
}

/// The late-gift notice: the federal 48-hour notice or Colorado's 24-hour major contribution report.
#[derive(Clone, Debug, Serialize)]
pub struct NoticeRule {
    pub name: &'static str,
    pub cents: i64,
    /// The window opens this many days before election day...
    pub open_days: i64,
    /// ...and closes this many days before it (gifts later than that are not in it).
    pub close_days: i64,
    /// Due this many hours after the gift arrives.
    pub due_hours: i64,
    pub source: &'static str,
}

#[derive(Clone, Debug, Serialize)]
pub struct Threshold {
    pub cents: i64,
    /// true: "this amount or more"; false: "more than this amount".
    pub inclusive: bool,
    /// cycle | period | one_time
    pub basis: &'static str,
    pub source: &'static str,
}

impl Threshold {
    pub fn hit(&self, cents: i64) -> bool {
        self.cents > 0 && if self.inclusive { cents >= self.cents } else { cents > self.cents }
    }
    pub fn words(&self) -> String {
        if self.inclusive {
            format!("{} or more", hq_core::money::fmt_whole(self.cents))
        } else {
            format!("over {}", hq_core::money::fmt_whole(self.cents))
        }
    }
}

/// One report or notice on the compliance calendar.
#[derive(Clone, Debug, Serialize)]
pub struct DueDate {
    pub key: String,
    pub name: String,
    pub from: Option<String>,
    pub through: Option<String>,
    pub due: String,
    pub source: &'static str,
    pub unsure: bool,
}

#[derive(Clone, Debug, Serialize)]
pub struct RuleSet {
    pub key: String,
    pub name: String,
    pub office: String,
    pub office_label: String,
    pub chosen: bool,
    pub limits: Vec<LimitRule>,
    pub itemize: Threshold,
    pub occupation: Threshold,
    /// Days to get missing employer and occupation (federal: the one best-efforts follow-up; Colorado: or return it).
    pub details_days: i64,
    /// follow_up (federal best efforts) | return (Colorado: return on day 31)
    pub details_action: &'static str,
    pub cash: Threshold,
    pub anonymous: Threshold,
    /// Days to fix a gift over the limit.
    pub excess_days: i64,
    pub excess_source: &'static str,
    /// refund | redesignate | reattribute
    pub excess_fixes: Vec<&'static str>,
    /// federal | colorado
    pub llc_rule: &'static str,
    pub contractors: bool,
    pub notice: Option<NoticeRule>,
    pub cycle_years: i64,
    pub cycle_start: String,
    pub cycle_end: String,
    pub primary: Option<String>,
    pub general: Option<String>,
    pub calendar: Vec<DueDate>,
    /// fecfile | tracer | other
    pub filing: &'static str,
    pub disclaimer_source: &'static str,
    pub notes: Vec<String>,
    pub sources: Vec<&'static Source>,
}

impl RuleSet {
    /// The limit that applies to a kind of giver, if any.
    pub fn limit_for(&self, who: &str) -> Option<&LimitRule> {
        let who = match who {
            "business" if self.llc_rule == "colorado" => "individual",
            "llc" => "individual",
            w => w,
        };
        self.limits.iter().find(|l| l.who == who)
    }
}

pub const OFFICES_FEDERAL: &[(&str, &str, i64)] = &[("house", "U.S. House", 2), ("senate", "U.S. Senate", 6)];
pub const OFFICES_COLORADO: &[(&str, &str, i64)] = &[
    ("statewide", "Governor or another statewide office", 4),
    ("state_senate", "State Senate", 4),
    ("state_house", "State House", 2),
    ("board_regent", "State Board of Education or CU Regent", 6),
    ("district_attorney", "District Attorney", 4),
    ("other", "Another office (enter limits yourself)", 4),
];

/// The first Tuesday after the first Monday in November: the general election day in federal and Colorado law.
pub fn general_day(year: i32) -> NaiveDate {
    let mut d = NaiveDate::from_ymd_opt(year, 11, 1).unwrap();
    while d.weekday() != Weekday::Mon {
        d += Duration::days(1);
    }
    d + Duration::days(1)
}

/// The last Tuesday in June: Colorado's primary.
pub fn colorado_primary(year: i32) -> NaiveDate {
    let mut d = NaiveDate::from_ymd_opt(year, 6, 30).unwrap();
    while d.weekday() != Weekday::Tue {
        d -= Duration::days(1);
    }
    d
}

/// The next general election on or after `today` in an even year.
pub fn next_general(today: NaiveDate) -> NaiveDate {
    let mut y = today.year();
    if y % 2 == 1 {
        y += 1;
    }
    let g = general_day(y);
    if g < today { general_day(y + 2) } else { g }
}

fn d(x: NaiveDate) -> String {
    x.format("%Y-%m-%d").to_string()
}

fn parse(s: &str) -> Option<NaiveDate> {
    NaiveDate::parse_from_str(s.trim(), "%Y-%m-%d").ok()
}

/// Builds the rule set the campaign uses. `election_date` is the campaign's own election date setting, `state`
/// its two-letter state.
pub fn build(s: &CompSettings, election_date: Option<&str>, state: &str, today: NaiveDate) -> RuleSet {
    let general = parse(&s.general_date)
        .or_else(|| election_date.and_then(parse))
        .unwrap_or_else(|| next_general(today));
    match s.rule_set.as_str() {
        "colorado" => colorado(s, general),
        "custom" => custom(s, general),
        _ => federal(s, general, state),
    }
}

fn office_of(list: &'static [(&'static str, &'static str, i64)], key: &str, default: usize) -> (&'static str, &'static str, i64) {
    *list.iter().find(|o| o.0 == key).unwrap_or(&list[default])
}

fn federal(s: &CompSettings, general: NaiveDate, state: &str) -> RuleSet {
    let (okey, olabel, years) = office_of(OFFICES_FEDERAL, &s.office, 0);
    // The FEC cycle for itemizing: the day after the last general election for this seat through this general.
    let cycle_start = general_day(general.year() - years as i32) + Duration::days(1);
    let primary = parse(&s.primary_date).or_else(|| state.eq_ignore_ascii_case("CO").then(|| colorado_primary(general.year())));
    // The 2025-2026 chart is the one published; elections after 2026 use indexed figures the FEC has not posted yet.
    let later = general.year() > 2026;
    let lim = |who: &'static str, label: &str, cents: i64, indexed: bool| LimitRule {
        who,
        label: label.into(),
        per: "election",
        cents,
        unsure: later && indexed,
        source: "fec_limits",
    };
    let mut notes = vec![
        "Each election (primary and general) has its own limit. Gifts not marked for an election count toward the next one.".to_string(),
        "Gifts through ActBlue are earmarked: report the original donor, dated when they gave.".to_string(),
    ];
    if later {
        notes.push("These are the 2025-2026 limits. The FEC raises the individual and non-multicandidate PAC limits for inflation in odd years; put in the new figures when they are posted.".into());
    }
    if primary.is_none() {
        notes.push("Add your primary date so primary and general gifts are counted separately.".into());
    }
    let mut calendar = fec_calendar(general, primary);
    calendar.sort_by(|a, b| a.due.cmp(&b.due));
    RuleSet {
        key: "federal".into(),
        name: "Federal (FEC)".into(),
        office: okey.into(),
        office_label: olabel.into(),
        chosen: s.rule_set == "federal",
        limits: vec![
            lim("individual", "A person", 350_000, true),
            lim("candidate_committee", "Another candidate's committee", 200_000, false),
            lim("multicandidate_pac", "A multicandidate PAC", 500_000, false),
            lim("pac", "A PAC that is not multicandidate", 350_000, true),
            lim("party", "A state, district or local party", 500_000, false),
        ],
        itemize: Threshold { cents: 20_000, inclusive: false, basis: "cycle", source: "fec_itemize" },
        occupation: Threshold { cents: 20_000, inclusive: false, basis: "cycle", source: "fec_best_efforts" },
        details_days: 30,
        details_action: "follow_up",
        cash: Threshold { cents: 10_000, inclusive: false, basis: "one_time", source: "fec_who" },
        anonymous: Threshold { cents: 5_000, inclusive: false, basis: "one_time", source: "fec_who" },
        excess_days: 60,
        excess_source: "fec_excess",
        excess_fixes: vec!["refund", "redesignate", "reattribute"],
        llc_rule: "federal",
        contractors: true,
        notice: Some(NoticeRule { name: "48-hour notice", cents: 100_000, open_days: 19, close_days: 3, due_hours: 48, source: "fec_48h" }),
        cycle_years: years,
        cycle_start: d(cycle_start),
        cycle_end: d(general),
        primary: primary.map(d),
        general: Some(d(general)),
        calendar,
        filing: "fecfile",
        disclaimer_source: "fec_disclaimers",
        notes,
        sources: ["fec_limits", "fec_itemize", "fec_best_efforts", "fec_who", "fec_contractors", "fec_foreign", "fec_excess", "fec_48h", "fec_conduit", "fec_quarterly", "fec_pre", "fec_post", "fec_dates", "fec_disclaimers", "fec_format"]
            .iter()
            .filter_map(|i| source(i))
            .collect(),
    }
}

/// Form 3 reports for the two years ending with `general`: quarterlies, pre-primary, pre-general, post-general and
/// year-end. Pre-election reports cover through the 20th day before and are due 12 days before; the post-general
/// covers through the 20th day after and is due 30 days after.
fn fec_calendar(general: NaiveDate, primary: Option<NaiveDate>) -> Vec<DueDate> {
    let y = general.year();
    let mut out = Vec::new();
    let md = |yy: i32, m: u32, dd: u32| NaiveDate::from_ymd_opt(yy, m, dd).unwrap();
    for yy in [y - 1, y] {
        for (q, (fm, tm, td, due_m)) in [(1, 3, 31, 4), (4, 6, 30, 7), (7, 9, 30, 10)].iter().enumerate() {
            let name = ["April quarterly", "July quarterly", "October quarterly"][q];
            out.push(DueDate {
                key: format!("fec:q{}:{yy}", q + 1),
                name: format!("{name} report"),
                from: Some(d(md(yy, *fm, 1))),
                through: Some(d(md(yy, *tm, *td))),
                due: d(md(yy, *due_m, 15)),
                source: "fec_quarterly",
                unsure: false,
            });
        }
        if yy == y - 1 {
            out.push(DueDate {
                key: format!("fec:ye:{yy}"),
                name: "Year-end report".into(),
                from: Some(d(md(yy, 10, 1))),
                through: Some(d(md(yy, 12, 31))),
                due: d(md(yy + 1, 1, 31)),
                source: "fec_quarterly",
                unsure: false,
            });
        }
    }
    let mut pre = |key: &str, name: &str, e: NaiveDate| {
        out.push(DueDate {
            key: format!("fec:{key}:{}", d(e)),
            name: name.into(),
            from: None,
            through: Some(d(e - Duration::days(20))),
            due: d(e - Duration::days(12)),
            source: "fec_pre",
            unsure: false,
        });
    };
    if let Some(p) = primary {
        pre("12p", "Pre-primary report", p);
    }
    pre("12g", "Pre-general report", general);
    out.push(DueDate {
        key: format!("fec:30g:{}", d(general)),
        name: "Post-general report".into(),
        from: None,
        through: Some(d(general + Duration::days(20))),
        due: d(general + Duration::days(30)),
        source: "fec_post",
        unsure: false,
    });
    out.push(DueDate {
        key: format!("fec:ye:{y}"),
        name: "Year-end report".into(),
        from: None,
        through: Some(d(md(y, 12, 31))),
        due: d(md(y + 1, 1, 31)),
        source: "fec_quarterly",
        unsure: false,
    });
    out
}

fn colorado(s: &CompSettings, general: NaiveDate) -> RuleSet {
    let (okey, olabel, years) = office_of(OFFICES_COLORADO, &s.office, 1);
    let primary = parse(&s.primary_date).unwrap_or_else(|| colorado_primary(general.year()));
    // A Colorado cycle starts 31 days after the last general election for the office and ends 30 days after this one.
    let cycle_start = general_day(general.year() - years as i32) + Duration::days(31);
    let cycle_end = general + Duration::days(30);
    // The 2023 figures are current "through 2027"; elections after that will have new ones.
    let later = general.year() > 2027;
    let person = match okey {
        "statewide" => Some(72_500),
        "state_senate" | "state_house" | "board_regent" | "district_attorney" => Some(22_500),
        _ => None,
    };
    let sdc = match okey {
        "statewide" => Some(782_500),
        "state_senate" | "state_house" | "board_regent" | "district_attorney" => Some(310_000),
        _ => None,
    };
    let party = match okey {
        "statewide" => Some((15_780_500, false)),
        // The SOS manual says $28,395, its limits table $20,500: the lower figure is used and marked for checking.
        "state_senate" => Some((2_050_000, true)),
        "state_house" | "board_regent" | "district_attorney" => Some((2_050_000, false)),
        _ => None,
    };
    let mut limits = Vec::new();
    if let Some(c) = person {
        limits.push(LimitRule { who: "individual", label: "A person, or a business that is not a corporation".into(), per: "election", cents: c, unsure: later, source: "co_limits" });
        limits.push(LimitRule { who: "pac", label: "A political committee".into(), per: "election", cents: c, unsure: later, source: "co_limits" });
    } else if s.custom.limit_cents > 0 {
        limits.push(LimitRule { who: "individual", label: "A person (your figure)".into(), per: "election", cents: s.custom.limit_cents, unsure: true, source: "custom" });
    }
    if let Some(c) = sdc {
        limits.push(LimitRule { who: "small_donor", label: "A small donor committee".into(), per: "election", cents: c, unsure: later, source: "co_limits" });
    }
    if let Some((c, unsure)) = party {
        limits.push(LimitRule { who: "party", label: "A political party (whole cycle)".into(), per: "cycle", cents: c, unsure: unsure || later, source: "co_limits" });
    }
    let mut notes = vec![
        "Limits apply separately to the primary and the general election.".to_string(),
        "Corporations and labor unions may not give to candidate committees. LLCs may, with a signed list of their members.".into(),
        "Reports are filed in TRACER by the registered agent.".into(),
    ];
    if later {
        notes.push("These are the 2023 limits, current through 2027. Colorado adjusts them in 2027: put in the new figures when the Secretary of State posts them.".into());
    }
    if okey == "state_senate" {
        notes.push("The Secretary of State's manual and its limits table differ on the party limit for State Senate ($28,395 vs $20,500). Ask cpfhelp@coloradosos.gov.".into());
    }
    if person.is_none() {
        notes.push("Enter the limit for your office under Your own figures.".into());
    }
    let calendar = co_calendar(general, primary);
    RuleSet {
        key: "colorado".into(),
        name: "Colorado state office".into(),
        office: okey.into(),
        office_label: olabel.into(),
        chosen: s.rule_set == "colorado",
        limits,
        itemize: Threshold { cents: 2_000, inclusive: true, basis: "period", source: "co_manual" },
        occupation: Threshold { cents: 10_000, inclusive: true, basis: "one_time", source: "co_rules" },
        details_days: 30,
        details_action: "return",
        cash: Threshold { cents: 10_000, inclusive: false, basis: "one_time", source: "co_manual" },
        anonymous: Threshold { cents: 2_000, inclusive: true, basis: "one_time", source: "co_manual" },
        excess_days: 10,
        excess_source: "co_rules",
        excess_fixes: vec!["refund"],
        llc_rule: "colorado",
        contractors: false,
        notice: Some(NoticeRule { name: "24-hour major contribution report", cents: 100_000, open_days: 30, close_days: 0, due_hours: 24, source: "co_manual" }),
        cycle_years: years,
        cycle_start: d(cycle_start),
        cycle_end: d(cycle_end),
        primary: Some(d(primary)),
        general: Some(d(general)),
        calendar,
        filing: "tracer",
        disclaimer_source: "co_disclaimers",
        notes,
        sources: ["co_manual", "co_rules", "co_limits", "co_cycle", "co_cal_2026", "co_cal_2025", "co_disclaimers"].iter().filter_map(|i| source(i)).collect(),
    }
}

/// The 2026 frequent-filer calendar as the Secretary of State published it; the 2025 quarterly pattern for odd years.
const CO_2026: &[(&str, &str, &str)] = &[
    ("2026-01-01", "2026-04-29", "2026-05-04"),
    ("2026-04-30", "2026-05-13", "2026-05-18"),
    ("2026-05-14", "2026-05-27", "2026-06-01"),
    ("2026-05-28", "2026-06-10", "2026-06-15"),
    ("2026-06-11", "2026-06-24", "2026-06-29"),
    ("2026-06-25", "2026-07-27", "2026-08-03"),
    ("2026-07-28", "2026-09-02", "2026-09-08"),
    ("2026-09-03", "2026-09-16", "2026-09-21"),
    ("2026-09-17", "2026-09-30", "2026-10-06"),
    ("2026-10-01", "2026-10-14", "2026-10-19"),
    ("2026-10-15", "2026-10-28", "2026-11-02"),
    ("2026-10-29", "2026-12-03", "2026-12-08"),
];

pub fn co_calendar(general: NaiveDate, _primary: NaiveDate) -> Vec<DueDate> {
    let mut out = Vec::new();
    let y = general.year();
    if y == 2026 {
        for (i, (f, t, due)) in CO_2026.iter().enumerate() {
            out.push(DueDate {
                key: format!("co:2026:{}", i + 1),
                name: "Contribution and expenditure report".into(),
                from: Some(f.to_string()),
                through: Some(t.to_string()),
                due: due.to_string(),
                source: "co_cal_2026",
                unsure: false,
            });
        }
    }
    // Off years: quarterly, due the 15th of January, April, July and October (the 2025 calendar's pattern).
    let off = y - 1;
    for (m, f, t) in [(4u32, (1u32, 1u32), (3u32, 31u32)), (7, (4, 1), (6, 30)), (10, (7, 1), (9, 30))] {
        out.push(DueDate {
            key: format!("co:q:{off}:{m}"),
            name: "Quarterly report".into(),
            from: Some(d(NaiveDate::from_ymd_opt(off, f.0, f.1).unwrap())),
            through: Some(d(NaiveDate::from_ymd_opt(off, t.0, t.1).unwrap())),
            due: d(NaiveDate::from_ymd_opt(off, m, 15).unwrap()),
            source: "co_cal_2025",
            unsure: off != 2025,
        });
    }
    out.push(DueDate {
        key: format!("co:q:{off}:1"),
        name: "Quarterly report".into(),
        from: Some(d(NaiveDate::from_ymd_opt(off, 10, 1).unwrap())),
        through: Some(d(NaiveDate::from_ymd_opt(off, 12, 31).unwrap())),
        due: d(NaiveDate::from_ymd_opt(off + 1, 1, 15).unwrap()),
        source: "co_cal_2025",
        unsure: off != 2025,
    });
    out.sort_by(|a, b| a.due.cmp(&b.due));
    out
}

fn custom(s: &CompSettings, general: NaiveDate) -> RuleSet {
    let c = &s.custom;
    let years = c.cycle_years.clamp(1, 6);
    let primary = parse(&s.primary_date);
    let mut limits = Vec::new();
    if c.limit_cents > 0 {
        limits.push(LimitRule { who: "individual", label: "A person".into(), per: if c.per == "cycle" { "cycle" } else { "election" }, cents: c.limit_cents, unsure: true, source: "custom" });
    }
    RuleSet {
        key: "custom".into(),
        name: "Other state (your own figures)".into(),
        office: s.office.clone(),
        office_label: "Your office".into(),
        chosen: true,
        limits,
        itemize: Threshold { cents: c.itemize_cents, inclusive: true, basis: "cycle", source: "custom" },
        occupation: Threshold { cents: c.occupation_cents, inclusive: true, basis: "cycle", source: "custom" },
        details_days: 30,
        details_action: "follow_up",
        cash: Threshold { cents: c.cash_cap_cents, inclusive: false, basis: "one_time", source: "custom" },
        anonymous: Threshold { cents: c.anon_cap_cents, inclusive: false, basis: "one_time", source: "custom" },
        excess_days: 30,
        excess_source: "custom",
        excess_fixes: vec!["refund"],
        llc_rule: "federal",
        contractors: false,
        notice: (c.notice_cents > 0 && c.notice_days > 0).then(|| NoticeRule {
            name: "Late-gift report",
            cents: c.notice_cents,
            open_days: c.notice_days,
            close_days: 0,
            due_hours: 48,
            source: "custom",
        }),
        cycle_years: years,
        cycle_start: d(general_day(general.year() - years as i32) + Duration::days(1)),
        cycle_end: d(general),
        primary: primary.map(d),
        general: Some(d(general)),
        calendar: Vec::new(),
        filing: "other",
        disclaimer_source: "custom",
        notes: vec!["These are your own figures. Check every one with your treasurer and your state's rules.".into()],
        sources: vec![source("custom").unwrap()],
    }
}

/// Cleans what a person sent before it is saved.
pub fn clean(mut s: CompSettings) -> hq_core::error::Result<CompSettings> {
    use hq_core::error::invalid;
    let t = |v: &str, n: usize| v.trim().chars().take(n).collect::<String>();
    s.rule_set = t(&s.rule_set, 20);
    if !["", "federal", "colorado", "custom"].contains(&s.rule_set.as_str()) {
        return Err(invalid("Please pick Federal, Colorado or Other state."));
    }
    s.office = t(&s.office, 40);
    let offices: Vec<&str> = match s.rule_set.as_str() {
        "federal" => OFFICES_FEDERAL.iter().map(|o| o.0).collect(),
        "colorado" => OFFICES_COLORADO.iter().map(|o| o.0).collect(),
        _ => Vec::new(),
    };
    if !offices.is_empty() && !s.office.is_empty() && !offices.contains(&s.office.as_str()) {
        return Err(invalid("Please pick an office from the list."));
    }
    for (v, what) in [(&mut s.primary_date, "primary date"), (&mut s.general_date, "general election date")] {
        *v = v.trim().to_string();
        if !v.is_empty() && parse(v).is_none() {
            return Err(invalid(&format!("The {what} should be a date.")));
        }
    }
    s.fec_committee_id = t(&s.fec_committee_id, 9).to_uppercase();
    if !s.fec_committee_id.is_empty()
        && !(s.fec_committee_id.len() == 9 && s.fec_committee_id.starts_with('C') && s.fec_committee_id[1..].chars().all(|c| c.is_ascii_digit()))
    {
        return Err(invalid("An FEC committee ID looks like C00123456."));
    }
    s.treasurer_name = t(&s.treasurer_name, 60);
    s.registered_agent = t(&s.registered_agent, 60);
    let c = &mut s.custom;
    for v in [&mut c.limit_cents, &mut c.itemize_cents, &mut c.occupation_cents, &mut c.cash_cap_cents, &mut c.anon_cap_cents, &mut c.notice_cents] {
        if *v < 0 || *v > 1_000_000_000 {
            return Err(invalid("Amounts should be between $0 and $10,000,000."));
        }
    }
    if !(0..=60).contains(&c.notice_days) {
        return Err(invalid("The late-gift window should be 0 to 60 days."));
    }
    c.cycle_years = c.cycle_years.clamp(1, 6);
    c.per = if c.per == "cycle" { "cycle".into() } else { "election".into() };
    Ok(s)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn day(s: &str) -> NaiveDate {
        NaiveDate::parse_from_str(s, "%Y-%m-%d").unwrap()
    }

    #[test]
    fn election_days() {
        assert_eq!(general_day(2026), day("2026-11-03"));
        assert_eq!(general_day(2028), day("2028-11-07"));
        assert_eq!(general_day(2024), day("2024-11-05"));
        assert_eq!(colorado_primary(2026), day("2026-06-30"));
        assert_eq!(next_general(day("2026-12-22")), day("2028-11-07"));
        assert_eq!(next_general(day("2026-11-03")), day("2026-11-03"));
    }

    #[test]
    fn cycle_length_follows_the_office() {
        let mut s = CompSettings { rule_set: "federal".into(), office: "house".into(), ..Default::default() };
        let r = build(&s, Some("2028-11-07"), "CO", day("2026-12-22"));
        assert_eq!((r.cycle_start.as_str(), r.cycle_end.as_str()), ("2026-11-04", "2028-11-07"));
        s.office = "senate".into();
        let r = build(&s, Some("2028-11-07"), "CO", day("2026-12-22"));
        assert_eq!(r.cycle_start, "2022-11-09");
        assert_eq!(r.cycle_years, 6);
        // Colorado: 31 days after the last general, 30 days after this one; State House 2 years, Senate 4.
        let co = CompSettings { rule_set: "colorado".into(), office: "state_house".into(), ..Default::default() };
        let r = build(&co, Some("2026-11-03"), "CO", day("2026-01-10"));
        assert_eq!((r.cycle_start.as_str(), r.cycle_end.as_str()), ("2024-12-06", "2026-12-03"));
        let co = CompSettings { office: "state_senate".into(), ..co };
        let r = build(&co, Some("2026-11-03"), "CO", day("2026-01-10"));
        assert_eq!(r.cycle_start, "2022-12-09");
        assert_eq!(r.primary.as_deref(), Some("2026-06-30"));
    }

    #[test]
    fn colorado_limits_and_thresholds() {
        let co = CompSettings { rule_set: "colorado".into(), office: "state_house".into(), ..Default::default() };
        let r = build(&co, Some("2026-11-03"), "CO", day("2026-01-10"));
        let p = r.limit_for("individual").unwrap();
        assert_eq!((p.cents, p.per, p.unsure), (22_500, "election", false));
        assert_eq!(r.limit_for("business").unwrap().cents, 22_500, "businesses that are not corporations give like people");
        assert!(r.itemize.hit(2_000) && !r.itemize.hit(1_999));
        assert!(r.occupation.hit(10_000) && !r.occupation.hit(9_999));
        assert!(r.anonymous.hit(2_000) && !r.anonymous.hit(1_999));
        assert!(r.cash.hit(10_001) && !r.cash.hit(10_000));
        assert_eq!(r.excess_days, 10);
        let st = build(&CompSettings { office: "statewide".into(), ..co.clone() }, Some("2026-11-03"), "CO", day("2026-01-10"));
        assert_eq!(st.limit_for("individual").unwrap().cents, 72_500);
        // 2028 figures are not out: still the 2023 numbers, marked to check.
        let later = build(&co, Some("2028-11-07"), "CO", day("2026-12-22"));
        assert!(later.limit_for("individual").unwrap().unsure);
        assert_eq!(r.calendar.iter().filter(|c| c.source == "co_cal_2026").count(), 12);
    }

    #[test]
    fn federal_thresholds_are_over_not_at() {
        let s = CompSettings { rule_set: "federal".into(), ..Default::default() };
        let r = build(&s, Some("2026-11-03"), "CO", day("2026-01-10"));
        assert!(!r.itemize.hit(20_000) && r.itemize.hit(20_001));
        assert!(!r.anonymous.hit(5_000) && r.anonymous.hit(5_001));
        assert_eq!(r.limit_for("individual").unwrap().cents, 350_000);
        assert!(!r.limit_for("individual").unwrap().unsure);
        assert_eq!(r.primary.as_deref(), Some("2026-06-30"), "a Colorado federal race uses the state primary");
        let pre = r.calendar.iter().find(|c| c.name == "Pre-general report").unwrap();
        assert_eq!((pre.through.as_deref(), pre.due.as_str()), (Some("2026-10-14"), "2026-10-22"));
        let post = r.calendar.iter().find(|c| c.name == "Post-general report").unwrap();
        assert_eq!(post.due, "2026-12-03");
    }

    #[test]
    fn settings_are_checked() {
        assert!(clean(CompSettings { rule_set: "mars".into(), ..Default::default() }).is_err());
        assert!(clean(CompSettings { rule_set: "federal".into(), office: "mayor".into(), ..Default::default() }).is_err());
        assert!(clean(CompSettings { fec_committee_id: "X123".into(), ..Default::default() }).is_err());
        let ok = clean(CompSettings { rule_set: "federal".into(), fec_committee_id: "c00123456".into(), ..Default::default() }).unwrap();
        assert_eq!(ok.fec_committee_id, "C00123456");
    }
}
