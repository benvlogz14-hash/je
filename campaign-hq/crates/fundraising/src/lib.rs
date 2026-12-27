//! The `fundraising` module: everything about the ActBlue money.
//!
//! It reads the ActBlue mirror (`ab_*` tables, written by `hq-actblue`) and keeps the campaign's own fundraising
//! objects (`fr_*`): what each ref code means and what it cost, goals, call sheets, promises and call-time sessions.
//! Donor tags, notes and "do not contact" live on `ab_donors` (columns the ingest never overwrites).
//!
//! Who sees what: anyone signed in (`ViewMoney`) sees totals and charts. Names, emails, phones, addresses and employers
//! need `ViewDonors`; endpoints that mix both blank the personal fields for a viewer. Changes need `EditFundraising`,
//! call time needs `UseCallTime` (plus `ViewDonors`, since a call sheet is a list of people), exports need `ExportData`.

use std::collections::HashMap;

use hq_core::chrono::{Datelike, NaiveDate};
use hq_core::prelude::*;

pub mod calltime;
pub mod donors;
pub mod goals;
pub mod qr;
pub mod raised;
pub mod refcodes;
pub mod stats;

/// Tables this module adds (everything else is in `crates/core/migrations/002_fundraising.sql`).
pub const MIGRATIONS: &[(&str, &str)] = &[(
    "fundraising_001_call_sessions",
    "CREATE TABLE fr_call_sessions (
       id         TEXT PRIMARY KEY,
       sheet_id   TEXT NOT NULL,
       user_id    TEXT,
       started_at TEXT NOT NULL,
       last_at    TEXT NOT NULL,
       ended_at   TEXT,
       calls      INTEGER NOT NULL DEFAULT 0
     );
     CREATE INDEX fr_cs_sheet ON fr_call_sessions(sheet_id, started_at);
     CREATE INDEX fr_pledges_status ON fr_pledges(status);
     CREATE INDEX fr_pledges_donor ON fr_pledges(donor_id);",
)];

/// The module, as the server and the dev kit mount it.
pub fn module() -> ModuleDef {
    ModuleDef::new("fundraising", routes)
        .migrations(MIGRATIONS)
        .jobs(jobs)
}

/// Mounted at `/api/fundraising`, for signed-in people only. Every handler checks its own permission.
pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/ping", get(ping))
        // Numbers and charts (ViewMoney).
        .route("/summary", get(stats::summary))
        .route("/series", get(stats::series))
        .route("/latest", get(stats::latest))
        .route("/map", get(stats::map))
        .route("/patterns", get(stats::patterns))
        .route("/forms", get(stats::forms))
        .route("/recurring", get(stats::recurring))
        .route("/compliance", get(donors::compliance))
        // Ref codes, costs, links and QR codes.
        .route("/refcodes", get(refcodes::list))
        .route("/refcodes/costs/{id}", delete(refcodes::delete_cost))
        .route("/refcodes/{code}", get(refcodes::detail).patch(refcodes::edit))
        .route("/refcodes/{code}/costs", get(refcodes::costs).post(refcodes::add_cost))
        .route("/link-forms", get(refcodes::link_forms))
        .route("/links/build", post(refcodes::build_preview))
        .route("/links", get(refcodes::links).post(refcodes::create_link))
        .route("/links/{id}/qr.svg", get(refcodes::link_qr_svg))
        .route("/links/{id}/qr.png", get(refcodes::link_qr_png))
        .route("/qr.svg", get(refcodes::qr_svg))
        .route("/qr.png", get(refcodes::qr_png))
        // Goals.
        .route("/goals", get(goals::list).post(goals::create))
        .route("/goals/active", get(goals::active))
        .route("/goals/{id}", patch(goals::edit).delete(goals::remove))
        // Donors (ViewDonors).
        .route("/donors", get(donors::list))
        .route("/donors.csv", get(donors::export_csv))
        .route("/donors/tags", get(donors::tags))
        .route("/donors/{id}", get(donors::detail).patch(donors::edit))
        .route("/donors/{id}/summary", get(donors::summary))
        // Call time (UseCallTime + ViewDonors).
        .route("/calltime", get(calltime::overview))
        .route("/calltime/suggest", get(calltime::suggest))
        .route("/calltime/sheets", get(calltime::sheets).post(calltime::create_sheet))
        .route(
            "/calltime/sheets/{id}",
            get(calltime::sheet).patch(calltime::edit_sheet).delete(calltime::delete_sheet),
        )
        .route("/calltime/sheets/{id}/items", post(calltime::add_item))
        .route("/calltime/sheets/{id}/clock", post(calltime::clock))
        .route(
            "/calltime/items/{id}",
            patch(calltime::edit_item).delete(calltime::delete_item),
        )
        .route("/calltime/items/{id}/outcome", post(calltime::outcome))
        .route("/calltime/pledges", get(calltime::pledges))
        .route("/calltime/pledges/{id}", patch(calltime::edit_pledge))
}

async fn ping() -> Json<Value> {
    Json(json!({ "module": "fundraising", "ok": true }))
}

fn jobs(r: &mut JobRegistry) {
    // Ties promises from call time to the gift that keeps them. Safe to run twice: a matched promise is skipped.
    r.on("fundraising.match_pledges", |state: AppState, _job: Job| async move {
        calltime::match_pledges(&state).await?;
        Ok(())
    });
    r.every("fundraising.match_pledges", Duration::from_secs(10 * 60));
    // Closes call-time clocks nobody touched for ten minutes.
    r.on("fundraising.close_idle_clocks", |state: AppState, _job: Job| async move {
        calltime::close_idle(&state, time::now_utc()).await?;
        Ok(())
    });
    r.every("fundraising.close_idle_clocks", Duration::from_secs(5 * 60));
}

// ---------------------------------------------------------------------------------------------------------------
// Shared helpers.

/// Query string values, read by name with plain-English errors.
pub struct Q(pub HashMap<String, String>);

impl Q {
    pub fn get(&self, k: &str) -> Option<&str> {
        self.0.get(k).map(|s| s.trim()).filter(|s| !s.is_empty())
    }
    pub fn int(&self, k: &str, what: &str) -> Result<Option<i64>> {
        match self.get(k) {
            None => Ok(None),
            Some(v) => v
                .parse::<i64>()
                .map(Some)
                .map_err(|_| invalid(format!("Please give {what} as a whole number."))),
        }
    }
    pub fn flag(&self, k: &str) -> Option<bool> {
        self.get(k).map(|v| matches!(v, "1" | "true" | "yes" | "on"))
    }
    pub fn date(&self, k: &str) -> Result<Option<String>> {
        match self.get(k) {
            None => Ok(None),
            Some(v) => Ok(Some(time::parse_date(v)?.format("%Y-%m-%d").to_string())),
        }
    }
}

/// A date range in the campaign zone, both ends inclusive.
#[derive(Clone, Debug, PartialEq)]
pub struct Range {
    pub from: NaiveDate,
    pub to: NaiveDate,
}

impl Range {
    pub fn f(&self) -> String {
        self.from.format("%Y-%m-%d").to_string()
    }
    pub fn t(&self) -> String {
        self.to.format("%Y-%m-%d").to_string()
    }
    pub fn days(&self) -> i64 {
        (self.to - self.from).num_days() + 1
    }
    /// The period of the same length just before this one.
    pub fn prev(&self) -> Range {
        let to = self.from.pred_opt().unwrap_or(self.from);
        let from = to - hq_core::chrono::Duration::days(self.days() - 1);
        Range { from, to }
    }
    /// `?from&to`, defaulting to the last 30 days ending `today`.
    pub fn from_query(q: &Q, today: NaiveDate) -> Result<Range> {
        let to = match q.get("to") {
            Some(t) => time::parse_date(t)?,
            None => today,
        };
        let from = match q.get("from") {
            Some(f) => time::parse_date(f)?,
            None => to - hq_core::chrono::Duration::days(29),
        };
        if to < from {
            return Err(invalid("The end date is before the start date."));
        }
        if (to - from).num_days() > 366 * 25 {
            return Err(invalid("Please pick a shorter date range."));
        }
        Ok(Range { from, to })
    }
}

/// Today in the campaign's zone.
pub fn today(state: &AppState) -> NaiveDate {
    let tz = time::tz(state);
    time::now_utc().with_timezone(&tz).date_naive()
}

pub fn ymd(d: NaiveDate) -> String {
    d.format("%Y-%m-%d").to_string()
}

/// Monday of the week a date falls in.
pub fn week_start(d: NaiveDate) -> NaiveDate {
    d - hq_core::chrono::Duration::days(d.weekday().num_days_from_monday() as i64)
}

pub fn month_start(d: NaiveDate) -> NaiveDate {
    NaiveDate::from_ymd_opt(d.year(), d.month(), 1).unwrap_or(d)
}

pub fn next_month(d: NaiveDate) -> NaiveDate {
    let (y, m) = if d.month() == 12 { (d.year() + 1, 1) } else { (d.year(), d.month() + 1) };
    NaiveDate::from_ymd_opt(y, m, 1).unwrap_or(d)
}

/// The SQL expression that names one donor on a contribution row (the ingest's donor id, else the email).
pub const DK: &str = "COALESCE(donor_id, LOWER(email), lineitem_id)";

/// "Jane D." style name for lists, or `None` when the person may not see names.
pub fn short_name(first: Option<&str>, last: Option<&str>) -> String {
    let f = first.unwrap_or("").trim();
    let l = last.unwrap_or("").trim();
    match (f.is_empty(), l.chars().next()) {
        (false, Some(c)) => format!("{f} {}.", c.to_uppercase()),
        (false, None) => f.to_string(),
        (true, Some(_)) => l.to_string(),
        (true, None) => "A donor".to_string(),
    }
}

pub fn full_name(first: Option<&str>, last: Option<&str>) -> String {
    let n = format!("{} {}", first.unwrap_or("").trim(), last.unwrap_or("").trim());
    let n = n.trim().to_string();
    if n.is_empty() {
        "A donor".into()
    } else {
        n
    }
}

/// Contribution limits used by the compliance checks and call time.
#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct Limits {
    pub per_election_cents: i64,
    pub itemize_cents: i64,
    /// "Federal limit for 2025 to 2026" or the label from Finance's settings.
    pub label: String,
    /// `settings` (from Finance, Limits and rules) or `federal_default`.
    pub source: String,
    /// Only gifts on or after this date count toward the limits (the cycle), when known.
    pub cycle_start: Option<String>,
}

impl Limits {
    pub fn federal() -> Limits {
        // 52 U.S.C. 30116(a)(1)(A) as adjusted for 2025 to 2026 ($3,500 per candidate, per election) and the
        // itemisation line of more than $200 in the cycle (11 CFR 104.3(a)(4)(i)); see docs/research/campaign-finance-dashboard.md.
        Limits {
            per_election_cents: 350_000,
            itemize_cents: 20_000,
            label: "Federal limit for 2025 to 2026 ($3,500 per person, per election)".into(),
            source: "federal_default".into(),
            cycle_start: None,
        }
    }

    /// Reads the setting `finance.limits` (owned by the Finance module) leniently: any of
    /// `per_election_cents` / `individual_cents` / `limit_cents`, `itemize_cents` / `itemization_cents`, `label`,
    /// `cycle_start`. Anything missing falls back to the federal defaults.
    pub fn from_setting(v: Option<&Value>) -> Limits {
        let mut l = Limits::federal();
        let Some(v) = v else { return l };
        let pick = |keys: &[&str]| keys.iter().find_map(|k| v.get(*k).and_then(|x| x.as_i64()));
        let mut found = false;
        if let Some(c) = pick(&["per_election_cents", "individual_cents", "individual_limit_cents", "limit_cents"]) {
            if c > 0 {
                l.per_election_cents = c;
                found = true;
            }
        }
        if let Some(c) = pick(&["itemize_cents", "itemization_cents", "itemize_over_cents"]) {
            if c > 0 {
                l.itemize_cents = c;
                found = true;
            }
        }
        if let Some(s) = v.get("cycle_start").and_then(|x| x.as_str()) {
            if time::parse_date(s).is_ok() {
                l.cycle_start = Some(s.to_string());
            }
        }
        if found {
            l.source = "settings".into();
            l.label = v
                .get("label")
                .and_then(|x| x.as_str())
                .map(|s| s.to_string())
                .unwrap_or_else(|| format!("Your limit: {} per person, per election", money::fmt_whole(l.per_election_cents)));
        }
        l
    }

    /// Reads Finance's own format: `finance.limits` = `{ preset, rows: [{ who, amount_cents, from, to, label }] }`
    /// (the "individual" row in force on `today`), plus `itemize_cents` and `cycle_start` from `finance.settings`
    /// when the campaign saved them. Falls back to [`Limits::from_setting`] for the older flat format.
    pub fn from_finance(limits: Option<&Value>, settings: Option<&Value>, today: &str) -> Limits {
        let mut l = Limits::from_setting(limits);
        if let Some(rows) = limits.and_then(|v| v.get("rows")).and_then(|r| r.as_array()) {
            let active = |r: &&Value| {
                let from = r.get("from").and_then(|x| x.as_str()).unwrap_or("");
                let to = r.get("to").and_then(|x| x.as_str()).unwrap_or("");
                r.get("who").and_then(|x| x.as_str()) == Some("individual")
                    && r.get("amount_cents").and_then(|x| x.as_i64()).unwrap_or(0) > 0
                    && (from.is_empty() || from <= today)
                    && (to.is_empty() || to >= today)
            };
            let pick = rows.iter().find(active).or_else(|| {
                rows.iter().find(|r| r.get("who").and_then(|x| x.as_str()) == Some("individual") && r.get("amount_cents").and_then(|x| x.as_i64()).unwrap_or(0) > 0)
            });
            if let Some(r) = pick {
                let cents = r.get("amount_cents").and_then(|x| x.as_i64()).unwrap_or(0);
                let preset = limits.and_then(|v| v.get("preset")).and_then(|x| x.as_str()).unwrap_or("");
                l.per_election_cents = cents;
                if preset == "federal" && cents == 350_000 {
                    // Finance's federal preset, same numbers as the built-in default.
                    l.source = "finance_federal".into();
                    l.label = format!("Federal limit from Finance ({} per person, per election)", money::fmt_whole(cents));
                } else {
                    l.source = "settings".into();
                    l.label = format!("Your limit from Finance: {} per person, per election", money::fmt_whole(cents));
                }
            }
        }
        if let Some(s) = settings {
            if let Some(c) = s.get("itemize_cents").and_then(|x| x.as_i64()).filter(|c| *c > 0) {
                l.itemize_cents = c;
            }
            if let Some(d) = s.get("cycle_start").and_then(|x| x.as_str()).filter(|d| time::parse_date(d).is_ok()) {
                l.cycle_start = Some(d.to_string());
            }
        }
        l
    }

    pub async fn load(state: &AppState) -> Result<Limits> {
        let mut v: Option<Value> = state.settings.get("finance.limits").await?;
        if v.is_none() {
            // The campaign may have picked its rules (Colorado, say) without saving any limits: Finance then works
            // them out from the rules, and donor pages and call time must show the same figure, not the federal one.
            let l = hq_finance::rules::load_limits(state).await?;
            if l.preset != "federal" {
                v = serde_json::to_value(&l).ok();
            }
        }
        let s: Option<Value> = state.settings.get("finance.settings").await?;
        let today = today(state).format("%Y-%m-%d").to_string();
        Ok(Limits::from_finance(v.as_ref(), s.as_ref(), &today))
    }
}

/// Rounds an ask up to a number people actually ask for ($25, $50, $100, $250, ...).
pub fn nice_ask(cents: i64) -> i64 {
    const STEPS: [i64; 14] = [
        2_500, 5_000, 10_000, 15_000, 25_000, 50_000, 75_000, 100_000, 150_000, 200_000, 250_000, 350_000, 500_000,
        1_000_000,
    ];
    for s in STEPS {
        if cents <= s {
            return s;
        }
    }
    (cents + 99_999) / 100_000 * 100_000
}

/// Escapes `%`, `_` and `\` for a `LIKE ... ESCAPE '\'` pattern.
pub fn like_escape(s: &str) -> String {
    let mut o = String::with_capacity(s.len());
    for ch in s.chars() {
        if matches!(ch, '%' | '_' | '\\') {
            o.push('\\');
        }
        o.push(ch);
    }
    o
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ranges() {
        let r = Range { from: NaiveDate::from_ymd_opt(2026, 12, 1).unwrap(), to: NaiveDate::from_ymd_opt(2026, 12, 10).unwrap() };
        assert_eq!(r.days(), 10);
        let p = r.prev();
        assert_eq!(ymd(p.from), "2026-11-21");
        assert_eq!(ymd(p.to), "2026-11-30");
        let mut m = HashMap::new();
        m.insert("from".to_string(), "2026-12-05".to_string());
        m.insert("to".to_string(), "2026-12-01".to_string());
        assert!(Range::from_query(&Q(m), r.to).is_err());
        let d = Range::from_query(&Q(HashMap::new()), r.to).unwrap();
        assert_eq!(d.days(), 30);
    }

    #[test]
    fn weeks_and_months() {
        let d = NaiveDate::from_ymd_opt(2026, 12, 20).unwrap(); // a Sunday
        assert_eq!(ymd(week_start(d)), "2026-12-14");
        assert_eq!(ymd(month_start(d)), "2026-12-01");
        assert_eq!(ymd(next_month(d)), "2027-01-01");
    }

    #[test]
    fn names_and_asks() {
        assert_eq!(short_name(Some("Ann"), Some("lee")), "Ann L.");
        assert_eq!(short_name(None, None), "A donor");
        assert_eq!(nice_ask(3_000), 5_000);
        assert_eq!(nice_ask(260_000), 350_000);
        assert_eq!(like_escape("50%_a\\"), "50\\%\\_a\\\\");
    }

    #[test]
    fn limits_from_setting() {
        assert_eq!(Limits::from_setting(None).source, "federal_default");
        let l = Limits::from_setting(Some(&json!({ "individual_cents": 100000, "label": "State limit" })));
        assert_eq!(l.per_election_cents, 100_000);
        assert_eq!(l.itemize_cents, 20_000);
        assert_eq!(l.source, "settings");
        assert_eq!(l.label, "State limit");
        let bad = Limits::from_setting(Some(&json!({ "per_election_cents": "lots" })));
        assert_eq!(bad.source, "federal_default");
    }

    #[test]
    fn limits_from_finance_rows() {
        let rows = json!({ "preset": "ct", "rows": [
            { "who": "pac", "amount_cents": 500000, "from": null, "to": null },
            { "who": "individual", "amount_cents": 90000, "from": "2020-01-01", "to": "2021-12-31" },
            { "who": "individual", "amount_cents": 100000, "from": null, "to": null }
        ] });
        let l = Limits::from_finance(Some(&rows), None, "2026-12-21");
        assert_eq!(l.per_election_cents, 100_000);
        assert_eq!(l.source, "settings");
        assert!(l.label.contains("$1,000"), "{}", l.label);
        assert_eq!(l.cycle_start, None);
        let fed = json!({ "preset": "federal", "rows": [
            { "who": "individual", "amount_cents": 350000, "from": "2024-11-06", "to": "2026-11-03" },
            { "who": "individual", "amount_cents": 350000, "from": "2026-11-04", "to": null }
        ] });
        let s = json!({ "itemize_cents": 25000, "cycle_start": "2026-11-04" });
        let l = Limits::from_finance(Some(&fed), Some(&s), "2026-12-21");
        assert_eq!(l.source, "finance_federal");
        assert_eq!(l.itemize_cents, 25_000);
        assert_eq!(l.cycle_start.as_deref(), Some("2026-11-04"));
        assert_eq!(Limits::from_finance(None, None, "2026-12-21").source, "federal_default");
    }
}
