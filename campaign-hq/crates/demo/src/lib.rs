//! Sample data for "Jane Doe for State Senate" (a made-up campaign in Colorado's 12th district). Only this crate
//! creates sample data, and the app labels it as sample while the setting `campaign.sample_data` is on.
//! With `set_candidate` the sample campaign is about another candidate instead: their name everywhere Jane's was,
//! a neutral office line, and sample wording in place of anything Jane's made-up record or positions would say.
//!
//! `seed` fills every area so each screen looks like a real, busy campaign on first run; `clear` removes exactly what
//! `seed` made and nothing a person added. Everything is made from a fixed random seed with dates relative to today,
//! so two runs on the same day give the same data. Every sample id carries the marker `5amp1e` after its time part
//! (see [`util::MARK`]); rows without an id of their own are marked by their `source`, their owner or their parent.

use hq_core::chrono::{DateTime, NaiveDate, Utc};
use hq_core::chrono_tz::Tz;
use hq_core::prelude::*;
use hq_core::time;
use std::collections::{BTreeMap, BTreeSet};

mod automation;
mod board;
mod finance;
mod fundraising;
mod keep;
mod messaging;
pub mod names;
mod routines;
mod schedule;
mod slack;
mod team;
pub mod util;

use util::*;
pub use util::Candidate;

/// The setting that names the sample campaign's candidate when it is not the made-up Jane Doe.
pub const CANDIDATE_SETTING: &str = "demo.candidate_name";

/// Makes the sample data (on the next `seed`) about another candidate: their name in Jane Doe's place, a neutral
/// office line and no made-up district, record or positions. An empty name goes back to Jane Doe.
pub async fn set_candidate(state: &AppState, name: &str) -> Result<Candidate> {
    let cand = Candidate::named(name);
    if cand.custom {
        state.settings.set(CANDIDATE_SETTING, &cand.full, None).await?;
    } else {
        state.settings.delete(CANDIDATE_SETTING).await?;
    }
    Ok(cand)
}

/// The setting holding the name of the sample owner (the person a demo is signed in as).
const OWNER_SETTING: &str = "demo.owner";

/// Gives the sample owner another name for a demo made for someone (empty: the made-up name stays).
pub async fn set_owner(state: &AppState, name: &str) -> Result<()> {
    let name: String = name.trim().chars().filter(|c| !c.is_control()).take(80).collect();
    if name.is_empty() {
        state.settings.delete(OWNER_SETTING).await
    } else {
        state.settings.set(OWNER_SETTING, &name, None).await
    }
}

/// Who the sample campaign is for (Jane Doe unless `set_candidate` named someone else).
pub async fn candidate(state: &AppState) -> Result<Candidate> {
    let name: Option<String> = state.settings.get(CANDIDATE_SETTING).await?;
    Ok(Candidate::named(name.as_deref().unwrap_or("")))
}

/// The office line used for a candidate the sample data knows nothing about.
pub const NEUTRAL_OFFICE: &str = "Campaign HQ demo";

/// The sample campaign's name; `seed` only changes the campaign settings when they are empty or already this.
pub const CAMPAIGN_NAME: &str = "Jane Doe for State Senate";

/// The default ActBlue form of the sample campaign (a made-up page name).
pub const DEFAULT_FORM: &str = "jane-doe-for-state-senate";

/// How many sample records `seed` made, by kind.
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct SeedReport {
    pub people: usize,
    pub contributions: usize,
    pub donors: usize,
    pub transactions: usize,
    pub contacts: usize,
    pub messages: usize,
    pub flows: usize,
    pub events: usize,
    pub tasks: usize,
    #[serde(default)]
    pub recurring: usize,
    #[serde(default)]
    pub flow_runs: usize,
    #[serde(default)]
    pub broadcasts: usize,
    #[serde(default)]
    pub chat_messages: usize,
    #[serde(default)]
    pub approvals: usize,
    #[serde(default)]
    pub millis: u128,
}

/// A teammate the sample data refers to.
#[derive(Clone, Debug)]
pub(crate) struct Person {
    pub id: String,
    pub name: String,
}

impl Person {
    pub fn first(&self) -> &str {
        self.name.split_whitespace().next().unwrap_or(&self.name)
    }
}

#[derive(Clone, Debug)]
#[allow(dead_code)]
pub(crate) struct People {
    pub owner: Person,
    pub admin: Person,
    pub staff: Person,
    pub candidate: Person,
    pub viewer: Person,
    /// Two more teammates the sample campaign invited.
    pub field: Person,
    pub digital: Person,
}

#[allow(dead_code)]
impl People {
    /// The people who do the work day to day (not the viewer).
    pub fn team(&self) -> Vec<&Person> {
        vec![&self.owner, &self.admin, &self.staff, &self.candidate, &self.field, &self.digital]
    }
    pub fn staffers(&self) -> Vec<&Person> {
        vec![&self.owner, &self.admin, &self.staff, &self.field, &self.digital]
    }
}

/// A fundraising event: on the calendar, and a spike in giving with its own ref code.
#[derive(Clone, Debug)]
pub(crate) struct PlanEvent {
    /// The calendar event's id (made up front so finance can tie spending to it).
    pub id: String,
    pub date: NaiveDate,
    pub title: String,
    pub town: String,
    pub refcode: String,
    pub goal_cents: i64,
    /// Extra gifts on the day and the day after.
    pub lift: f64,
}

/// One made-up donor, built by the fundraising seeder and used by messaging, call time and the schedule.
#[derive(Clone, Debug)]
#[allow(dead_code)]
pub(crate) struct Donor {
    pub id: String,
    pub first: String,
    pub last: String,
    pub email: String,
    pub phone: String,
    pub city: String,
    pub state: String,
    pub zip: String,
    pub total_cents: i64,
    pub gift_count: i64,
    pub largest_cents: i64,
    pub recurring_active: bool,
    pub refcodes: Vec<String>,
    pub contact_id: Option<String>,
}

/// One made-up gift (kept so messaging can tie some of them to people in the inbox).
#[derive(Clone, Debug)]
pub(crate) struct Gift {
    pub lineitem_id: String,
    pub donor: usize,
    pub paid_at: DateTime<Utc>,
    pub amount_cents: i64,
    pub refcode: Option<String>,
    pub refunded: bool,
}

/// Everything the seeders share.
pub(crate) struct Ctx {
    pub tz: Tz,
    pub now: DateTime<Utc>,
    pub today: NaiveDate,
    pub election: NaiveDate,
    pub people: People,
    pub fundraisers: Vec<PlanEvent>,
    pub donors: Vec<Donor>,
    pub gifts: Vec<Gift>,
    pub form_url: String,
    /// Filled by the automation seeder: (id, name) of each flow, by template key.
    pub flows: Vec<(String, String, String)>,
    pub broadcasts: Vec<(String, String)>,
    pub contacts: Vec<messaging::Contact>,
    pub channel_ig: String,
    pub channel_fb: String,
    pub call_sheets: Vec<String>,
    /// Schedule requests waiting for a yes: (event id, title, when in words).
    pub requests: Vec<(String, String, String)>,
    /// A few upcoming events the team talks about: (event id, title).
    pub upcoming: Vec<(String, String)>,
    pub report: SeedReport,
}

#[allow(dead_code)]
impl Ctx {
    pub fn flow(&self, key: &str) -> (String, String) {
        self.flows
            .iter()
            .find(|f| f.0 == key)
            .map(|f| (f.1.clone(), f.2.clone()))
            .unwrap_or_default()
    }
}

/// Fills the app with sample data and switches the "Sample data" label on. Safe to call again: the earlier sample
/// rows are removed first, then made afresh with today's dates. Nothing the campaign has of its own is written over.
pub async fn seed(state: &AppState) -> Result<SeedReport> {
    let started = std::time::Instant::now();
    clear_rows(state, false).await?;
    let cand = candidate(state).await?;
    let people = ensure_people(state, &cand).await?;
    campaign_settings(state, &cand).await?;
    state.settings.set("demo.form_slug", &cand.slug(), None).await?;
    let campaign = Campaign::load(state).await?;
    let tz = time::parse_tz(&campaign.timezone).unwrap_or(hq_core::chrono_tz::America::New_York);
    let now = time::now_utc();
    let today = local_day(now, tz);
    let election = election_day(today);
    let form_url = if campaign.donate_url.trim().is_empty() {
        format!("https://secure.actblue.com/donate/{}", cand.rewrite(DEFAULT_FORM))
    } else {
        campaign.donate_url.clone()
    };
    let cx = Ctx {
        tz,
        now,
        today,
        election,
        people,
        fundraisers: fundraising::plan_events(today),
        donors: Vec::new(),
        gifts: Vec::new(),
        form_url,
        flows: Vec::new(),
        broadcasts: Vec::new(),
        contacts: Vec::new(),
        channel_ig: String::new(),
        channel_fb: String::new(),
        call_sheets: Vec::new(),
        requests: Vec::new(),
        upcoming: Vec::new(),
        report: SeedReport::default(),
    };
    let made = state
        .db
        .tx(move |tx| {
            // Every row the seeders write goes through `ins`, which puts this candidate in Jane Doe's place.
            let _speaking = Speaking::as_(&cand);
            // The phone simulator's own account (made by the channels module) is named after the candidate too.
            tx.execute(
                "UPDATE msg_channels SET username = ?1 WHERE kind = 'simulator' AND external_id = 'sim_account'",
                [format!("{}.sample", cand.slug().replace('-', ""))],
            )?;
            let named = |sql: &str| -> Result<BTreeSet<String>> {
                let mut st = tx.prepare(sql)?;
                let v = st.query_map([], |r| r.get(0))?.collect::<std::result::Result<_, _>>()?;
                Ok(v)
            };
            let (forms, fields) = ("SELECT name FROM ab_forms", "SELECT key FROM msg_fields");
            let before = (named(forms)?, named(fields)?);
            let mut cx = cx;
            fundraising::seed(tx, &mut cx)?;
            finance::seed(tx, &mut cx)?;
            messaging::seed(tx, &mut cx)?;
            automation::seed(tx, &mut cx)?;
            schedule::seed(tx, &mut cx)?;
            team::seed(tx, &mut cx)?;
            slack::seed(tx, &mut cx)?;
            routines::seed(tx, &mut cx)?;
            board::seed(tx, &mut cx)?;
            // These have no id to go by, so the ones the sample brought are written down.
            let made = json!({
                "forms": named(forms)?.difference(&before.0).collect::<Vec<_>>(),
                "fields": named(fields)?.difference(&before.1).collect::<Vec<_>>(),
            });
            tx.execute(
                "INSERT INTO settings (key, value, updated_at) VALUES (?1, ?2, ?3) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
                params![MADE_NAMES, made.to_string(), time::now()],
            )?;
            Ok(cx.report)
        })
        .await;
    let mut report = match made {
        Ok(r) => r,
        Err(e) => {
            // Half a sample (its people and campaign details, without the label) must not stay in someone's campaign.
            clear(state).await?;
            return Err(e);
        }
    };
    state.settings.set("campaign.sample_data", &true, None).await?;
    finance::compliance_settings(state).await?;
    report.millis = started.elapsed().as_millis();
    state.bus.publish("demo.seeded", json!({ "label": "Sample data added" }));
    hq_core::tracing::info!(millis = report.millis as u64, "sample data added");
    Ok(report)
}

/// Removes the sample data and switches the label off. Rows a person added or changed are left alone, and so is every
/// setting that is not the sample's own value.
pub async fn clear(state: &AppState) -> Result<()> {
    clear_rows(state, true).await?;
    state.settings.delete(MADE_PEOPLE).await?;
    clear_settings(state).await?;
    state.settings.set("campaign.sample_data", &false, None).await?;
    state.bus.publish("demo.cleared", json!({ "label": "Sample data removed" }));
    Ok(())
}

/// The donation pages and contact fields the last `seed` added.
const MADE_NAMES: &str = "demo.names";
/// The campaign settings the last `seed` filled in, with what it wrote: `{ "campaign.office": "State Senate" }`.
const WROTE: &str = "demo.wrote";
/// The made-up people the sample added to the team: `{ "staff@example.org": "Casey Brooks" }`.
const MADE_PEOPLE: &str = "demo.made_people";

/// Everyone the sample may have been about: Jane Doe, the candidate named now, and the one before.
fn sample_names(cand: &Candidate, earlier: Option<&str>) -> Vec<Candidate> {
    let mut v = vec![Candidate::named(""), cand.clone()];
    if let Some(n) = earlier.and_then(|e| e.strip_suffix(" Campaign")) {
        v.push(Candidate::named(n));
    }
    v
}

/// Every value the sample gives a campaign setting.
fn made_up(key: &str, who: &[Candidate]) -> Vec<Value> {
    let each = |f: &dyn Fn(&Candidate) -> Vec<String>| who.iter().flat_map(f).map(Value::from).collect::<Vec<_>>();
    match key {
        "campaign.name" => each(&|c| vec![c.campaign.clone()]),
        "campaign.candidate_name" => each(&|c| vec![c.full.clone()]),
        "campaign.candidate_first_name" => each(&|c| vec![c.first.clone()]),
        "campaign.office" => vec![json!("State Senate"), json!(NEUTRAL_OFFICE)],
        "campaign.state" => vec![json!("CO"), json!("CT"), json!("")],
        "campaign.district" => vec![json!("12"), json!("")],
        "campaign.goal_cents" => vec![json!(30_000_000i64)],
        "campaign.donate_url" => each(&|c| vec![format!("https://secure.actblue.com/donate/{}", c.rewrite(DEFAULT_FORM))]),
        "campaign.committee_name" => each(&|c| vec![c.campaign.clone(), c.rewrite("Friends of Jane Doe")]),
        "campaign.paid_for_by" => each(&|c| vec![format!("Paid for by {}", c.campaign), c.rewrite("Paid for by Friends of Jane Doe")]),
        _ => Vec::new(),
    }
}

/// True when a setting is only what the sample put there. `wrote` is what the last `seed` wrote down; a copy filled by an
/// earlier program has no such list, so its values are compared with every value the sample ever used.
fn is_samples(key: &str, value: &Value, by: Option<&str>, wrote: Option<&BTreeMap<String, Value>>, who: &[Candidate]) -> bool {
    // Settings only saves what a person changed, so what one saved is theirs, also when the sample says the same ("State
    // Senate", "Pat Example Campaign"). Only words that can never be this campaign's go whoever saved them.
    if by.is_some() {
        let never = value.as_str().is_some_and(|v| v == NEUTRAL_OFFICE || (who.iter().any(|c| c.custom) && (v.contains("Jane Doe") || v.contains(DEFAULT_FORM))));
        return never && made_up(key, who).contains(value);
    }
    match wrote {
        Some(w) => w.get(key) == Some(value),
        None if key == "campaign.election_date" => {
            value.as_str().and_then(|d| time::parse_date(d).ok()).is_some_and(|d| election_day(d) == d)
        }
        None => made_up(key, who).contains(value),
    }
}

type Stored = BTreeMap<String, (Value, Option<String>)>;

/// The campaign's settings as stored, each with who saved it (`None`: the program itself).
async fn stored_campaign(state: &AppState) -> Result<Stored> {
    state
        .db
        .call(|c| {
            let mut st = c.prepare("SELECT key, value, updated_by FROM settings WHERE key LIKE 'campaign.%'")?;
            let rows = st.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, Option<String>>(2)?)))?;
            let mut out = Stored::new();
            for r in rows {
                let (k, v, by) = r?;
                out.insert(k, (serde_json::from_str(&v).unwrap_or(Value::Null), by));
            }
            Ok(out)
        })
        .await
}

/// Takes the sample's campaign settings out again. The campaign's name stays (a copy with no name asks to be set up).
async fn clear_settings(state: &AppState) -> Result<()> {
    let wrote: Option<BTreeMap<String, Value>> = state.settings.get(WROTE).await?;
    if wrote.is_none() && !state.settings.get_or("demo.campaign_set", false).await? {
        return Ok(());
    }
    let cand = candidate(state).await?;
    let earlier: Option<String> = state.settings.get("demo.campaign_name").await?;
    let who = sample_names(&cand, earlier.as_deref());
    for f in ["candidate_name", "candidate_first_name", "office", "state", "district", "election_date", "donate_url", "goal_cents", "committee_name", "paid_for_by"] {
        let key = format!("campaign.{f}");
        if let Some((v, by)) = stored_campaign(state).await?.get(&key) {
            if is_samples(&key, v, by.as_deref(), wrote.as_ref(), &who) {
                state.settings.delete(&key).await?;
            }
        }
    }
    state.settings.delete("demo.campaign_set").await?;
    state.settings.delete(WROTE).await
}

/// The ActBlue forms the sample data makes (forms are keyed by name, so they are removed by name).
pub(crate) const DEMO_FORMS: &[&str] = &[
    DEFAULT_FORM,
    "jane-doe-deadline",
    "jane-doe-monthly",
    "jane-doe-events",
    "jane-doe-dm",
];

/// Custom contact fields the sample data defines.
pub(crate) const DEMO_FIELDS: &[&str] = &["town", "issue", "volunteer_interest", "rsvp_event", "address"];

/// Built-in calendar event types. They are setup rather than sample records, so `clear` leaves them.
pub const EVENT_TYPES: &[(&str, &str, &str, i64)] = &[
    ("call_time", "Call time", "mint", 120),
    ("fundraiser", "Fundraiser", "butter", 120),
    ("meet_greet", "Meet and greet", "peach", 60),
    ("canvass", "Canvass", "sage", 180),
    ("phone_bank", "Phone bank", "sky", 120),
    ("forum", "Forum or debate", "lavender", 90),
    ("press", "Press", "rose", 45),
    ("community", "Community event", "peach", 90),
    ("staff", "Staff meeting", "sky", 60),
    ("travel", "Travel", "slate", 30),
    ("personal", "Personal", "slate", 60),
    ("deadline", "Deadline", "rose", 0),
    ("other", "Other", "slate", 60),
];

/// What the other modules' sample makers wrote (Field, imports, email, the brief, People). Their tables mark sample rows
/// with `sample = 1`; rows that hang off those have no mark of their own, so they go by what they belong to.
/// Returns the files on disk that went with them.
fn clear_marked(tx: &hq_core::rusqlite::Transaction) -> Result<Vec<std::path::PathBuf>> {
    let mut files = Vec::new();
    let mut gone = |sql: &str, folder: &str, prefix: &str| -> Result<()> {
        let mut st = tx.prepare(sql)?;
        for f in st.query_map([], |r| r.get::<_, String>(0))? {
            let f = f?;
            if ids::is_id(&f, prefix) {
                files.push(std::path::Path::new(folder).join(f));
            }
        }
        Ok(())
    };
    let imports = has_table(tx, "imp_batches")?;
    if imports {
        gone("SELECT f.path FROM files f JOIN imp_batches b ON b.file_id = f.id WHERE b.sample = 1", "files", "fil")?;
        tx.execute("DELETE FROM files WHERE id IN (SELECT file_id FROM imp_batches WHERE sample = 1)", [])?;
    }
    if has_table(tx, "fld_voters")? {
        gone("SELECT path FROM fld_imports WHERE sample = 1 AND path IS NOT NULL", "field/uploads", "fup")?;
        // A walk list with real voters on it stays, without the made-up ones.
        tx.execute(
            "UPDATE fld_lists SET sample = 0 WHERE sample = 1 AND id IN (SELECT l.list_id FROM fld_list_voters l JOIN fld_voters v ON v.id = l.voter_ref WHERE v.sample = 0)",
            [],
        )?;
        tx.execute("DELETE FROM fld_list_voters WHERE voter_ref IN (SELECT id FROM fld_voters WHERE sample = 1) AND list_id IN (SELECT id FROM fld_lists WHERE sample = 0)", [])?;
        tx.execute(
            "DELETE FROM fld_list_doors WHERE list_id IN (SELECT id FROM fld_lists WHERE sample = 0) AND NOT EXISTS (SELECT 1 FROM fld_list_voters l WHERE l.list_id = fld_list_doors.list_id AND l.household_key = fld_list_doors.household_key)",
            [],
        )?;
        tx.execute(
            "UPDATE fld_lists SET voters = (SELECT COUNT(*) FROM fld_list_voters l WHERE l.list_id = fld_lists.id), doors = (SELECT COUNT(*) FROM fld_list_doors d WHERE d.list_id = fld_lists.id) WHERE sample = 0",
            [],
        )?;
        for t in ["fld_shares", "fld_list_doors", "fld_list_voters"] {
            tx.execute(&format!("DELETE FROM {t} WHERE list_id IN (SELECT id FROM fld_lists WHERE sample = 1)"), [])?;
        }
        tx.execute("DELETE FROM fld_voter_changes WHERE voter_ref IN (SELECT id FROM fld_voters WHERE sample = 1)", [])?;
        tx.execute("DELETE FROM fld_history WHERE voter_id IN (SELECT voter_id FROM fld_voters WHERE sample = 1)", [])?;
        tx.execute("DELETE FROM fld_elections WHERE date NOT IN (SELECT DISTINCT election_date FROM fld_history)", [])?;
    }
    if has_table(tx, "mail_accounts")? {
        let boxes = "(SELECT user_id FROM mail_accounts WHERE sample = 1)";
        tx.execute(&format!("DELETE FROM mail_share_people WHERE share_id IN (SELECT id FROM mail_shares WHERE owner_id IN {boxes})"), [])?;
        tx.execute(&format!("DELETE FROM mail_shares WHERE owner_id IN {boxes}"), [])?;
        tx.execute(&format!("DELETE FROM mail_threads WHERE user_id IN {boxes}"), [])?;
        tx.execute(&format!("DELETE FROM mail_messages WHERE user_id IN {boxes}"), [])?;
    }
    if imports {
        // A person made by the sample stays when something real has been added about them since.
        tx.execute("DELETE FROM imp_events WHERE sample = 1", [])?;
        tx.execute("UPDATE imp_people SET sample = 0 WHERE sample = 1 AND id IN (SELECT person_id FROM imp_events)", [])?;
    }
    let marked: Vec<String> = {
        let mut st = tx.prepare(
            "SELECT m.name FROM sqlite_master m WHERE m.type = 'table'
               AND EXISTS (SELECT 1 FROM pragma_table_info(m.name) p WHERE p.name = 'sample')",
        )?;
        let v = st.query_map([], |r| r.get(0))?.collect::<std::result::Result<_, _>>()?;
        v
    };
    for t in marked {
        // The table name comes from sqlite_master, not from a person; quoted all the same.
        tx.execute(&format!("DELETE FROM \"{}\" WHERE sample = 1", t.replace('"', "")), [])?;
    }
    Ok(files)
}

/// Rows about people who went with the sample (their lists, tags and organizations).
fn clear_people_links(tx: &hq_core::rusqlite::Transaction) -> Result<()> {
    if !has_table(tx, "ppl_people")? {
        return Ok(());
    }
    for (t, col) in [("ppl_fed", "person_id"), ("ppl_list_people", "person_id"), ("ppl_org_people", "person_id"), ("ppl_tags", "person_id"), ("ppl_notes", "person_id"), ("ppl_cards", "person_id")] {
        tx.execute(&format!("DELETE FROM {t} WHERE {col} NOT IN (SELECT id FROM ppl_people)"), [])?;
    }
    Ok(())
}

/// Takes the sample's rows out. `people`: its made-up teammates too (not when it is only being made afresh).
async fn clear_rows(state: &AppState, people: bool) -> Result<()> {
    // Forms are removed by name; a sample campaign for another candidate named them after that candidate.
    let slug: Option<String> = state.settings.get("demo.form_slug").await?;
    let named: Option<BTreeMap<String, Vec<String>>> = state.settings.get(MADE_NAMES).await?;
    let (forms, fields) = match named {
        Some(mut n) => (n.remove("forms").unwrap_or_default(), n.remove("fields").unwrap_or_default()),
        None => {
            let mut forms: Vec<String> = DEMO_FORMS.iter().map(|f| f.to_string()).collect();
            if let Some(slug) = slug.filter(|s| !s.is_empty() && s != "jane-doe") {
                forms.extend(DEMO_FORMS.iter().map(|f| f.replace("jane-doe", &slug)));
                // The main form says no office for someone else (`Candidate::rewrite`): `<slug>-campaign`.
                forms.push(format!("{slug}-campaign"));
            }
            (forms, DEMO_FIELDS.iter().map(|f| f.to_string()).collect())
        }
    };
    let who = if people { made_people(state).await? } else { Vec::new() };
    let launch = state.settings.get::<i64>("demo.launch_sample").await?.is_some();
    let files = state
        .db
        .tx(move |tx| {
            // Names say what is the sample's only while it is in.
            let there = tx.query_row("SELECT 1 FROM ab_contributions WHERE source = 'demo' LIMIT 1", [], |_| Ok(())).optional()?.is_some();
            keep::adopt(tx)?;
            keep::note_titles(tx)?;
            let files = clear_marked(tx)?;
            slack::clear(tx)?;
            // Rows tied to sample rows through something other than their own id.
            tx.execute(
                "DELETE FROM attributions WHERE lineitem_id IN (SELECT lineitem_id FROM ab_contributions WHERE source = 'demo')
                   OR link_id GLOB ?1 OR contact_id GLOB ?1",
                [ID_GLOB],
            )?;
            tx.execute("DELETE FROM ab_recurring WHERE donor_id GLOB ?1", [ID_GLOB])?;
            tx.execute("DELETE FROM ab_contributions WHERE source = 'demo'", [])?;
            if has_table(tx, "ab_import_skips")? {
                tx.execute("DELETE FROM ab_import_skips WHERE import_id GLOB ?1", [ID_GLOB])?;
            }
            for f in forms.iter().filter(|_| there) {
                tx.execute("DELETE FROM ab_forms WHERE name = ?1 AND name NOT IN (SELECT form_name FROM ab_contributions WHERE form_name IS NOT NULL)", [f])?;
            }
            // A link tag stays when a real gift carries it or someone wrote its details.
            tx.execute(
                "UPDATE fr_refcodes SET created_by = NULL WHERE created_by = 'demo' AND (code IN (SELECT refcode FROM ab_contributions WHERE refcode IS NOT NULL UNION SELECT refcode2 FROM ab_contributions WHERE refcode2 IS NOT NULL)
                   OR code IN (SELECT target_id FROM activity WHERE kind IN ('fundraising.refcode.changed', 'fundraising.refcode.cost_added') AND actor_id IS NOT NULL AND id NOT GLOB ?1 AND summary NOT LIKE '% hid the link tag %' AND summary NOT LIKE '% brought back the link tag %'))",
                [ID_GLOB],
            )?;
            tx.execute("DELETE FROM fr_refcodes WHERE created_by = 'demo'", [])?;
            tx.execute("DELETE FROM fr_refcode_costs WHERE id GLOB ?1", [ID_GLOB])?;
            tx.execute(
                "DELETE FROM msg_contact_tags WHERE contact_id GLOB ?1 OR tag_id GLOB ?1",
                [ID_GLOB],
            )?;
            tx.execute(
                "DELETE FROM bc_recipients WHERE broadcast_id GLOB ?1 OR contact_id GLOB ?1",
                [ID_GLOB],
            )?;
            for f in fields.iter().filter(|_| there) {
                tx.execute(
                    "DELETE FROM msg_fields WHERE key = ?1 AND NOT EXISTS (SELECT 1 FROM msg_contacts WHERE id NOT GLOB ?2 AND json_extract(fields_json, '$.' || ?1) IS NOT NULL)",
                    [f.as_str(), ID_GLOB],
                )?;
            }
            tx.execute(
                "DELETE FROM notification_reads WHERE notification_id GLOB ?1",
                [ID_GLOB],
            )?;
            if has_table(tx, "team_threads")? {
                tx.execute(
                    "DELETE FROM team_threads WHERE room GLOB ?1",
                    [format!("thread:*:{ID_GLOB}")],
                )?;
            }
            if has_table(tx, "team_task_reminders")? {
                tx.execute("DELETE FROM team_task_reminders WHERE task_id GLOB ?1", [ID_GLOB])?;
            }
            // Every table with an id column: remove the rows whose id carries the sample marker. Children first, so
            // nothing is left pointing at a removed parent.
            let mut tables: Vec<String> = {
                let mut st = tx.prepare(
                    "SELECT m.name FROM sqlite_master m WHERE m.type = 'table'
                       AND m.name != 'users' AND EXISTS (SELECT 1 FROM pragma_table_info(m.name) p WHERE p.name = 'id')",
                )?;
                let rows = st.query_map([], |r| r.get::<_, String>(0))?;
                rows.collect::<std::result::Result<_, _>>()?
            };
            let order = |t: &str| match t {
                "msg_channels" | "flow_flows" | "seq_sequences" | "bc_broadcasts" | "fr_call_sheets" => 2,
                "msg_contacts" | "msg_tags" => 1,
                _ => 0,
            };
            tables.sort_by_key(|t| order(t));
            for t in tables {
                // The table name comes from sqlite_master, not from a person; quoted all the same.
                tx.execute(
                    &format!("DELETE FROM \"{}\" WHERE id GLOB ?1", t.replace('"', "")),
                    [ID_GLOB],
                )?;
            }
            tx.execute(
                "DELETE FROM chat_reads WHERE room NOT IN (SELECT DISTINCT room FROM chat_messages)
                   OR user_id GLOB ?1",
                [ID_GLOB],
            )?;
            clear_people_links(tx)?;
            let rules_gone = clear_rules(tx)?;
            keep::leftovers(tx, rules_gone)?;
            keep::teammates(tx, &who)?;
            if launch && people {
                clear_simulator(tx)?;
            }
            // From here the safety copy is the only place what went still is: it is not replaced by a later one.
            tx.execute("DELETE FROM settings WHERE key = ?1", [BACKUP])?;
            Ok(files)
        })
        .await?;
    for f in files {
        let _ = hq_core::tokio::fs::remove_file(state.cfg.data_dir.join(f)).await;
    }
    // The sample connection states ("Connected both ways") belong to the sample too.
    state.settings.delete("connections.sample").await?;
    state.settings.delete(MADE_NAMES).await
}

/// Takes the sample's compliance rules out: its limits are not this campaign's. Rules someone picked stay.
fn clear_rules(tx: &Transaction) -> Result<bool> {
    tx.execute("DELETE FROM settings WHERE key = 'demo.compliance_set'", [])?;
    let now: Option<String> = tx.query_row("SELECT value FROM settings WHERE key = 'compliance.settings' AND updated_by IS NULL", [], |r| r.get(0)).optional()?;
    let ours = now.and_then(|v| serde_json::from_str::<Value>(&v).ok()).is_some_and(|v| v == finance::sample_rules());
    if ours {
        tx.execute("DELETE FROM settings WHERE key = 'compliance.settings'", [])?;
    }
    Ok(ours)
}

/// The phone simulator's pretend account and its three posts. The simulator page makes them again when it is opened.
fn clear_simulator(tx: &Transaction) -> Result<()> {
    tx.execute(
        "DELETE FROM msg_channels WHERE kind = 'simulator' AND external_id = 'sim_account' AND id NOT IN (SELECT channel_id FROM msg_contacts)",
        [],
    )?;
    tx.execute("DELETE FROM msg_posts WHERE external_id LIKE 'sim_post_%' AND channel_id NOT IN (SELECT id FROM msg_channels)", [])?;
    Ok(())
}

/// The made-up teammates: everyone but the owner and the candidate.
const TEAMMATES: &[(&str, &str)] = &[
    ("admin@example.org", "Riley Chen"),
    ("staff@example.org", "Casey Brooks"),
    ("viewer@example.org", "Taylor Quinn"),
    ("field@example.org", "Avery Patel"),
    ("digital@example.org", "Jordan Rivera"),
];

/// The made-up people who go with the sample: those it added to the team, and on someone's own computer every made-up
/// teammate (an earlier program put them all in).
async fn made_people(state: &AppState) -> Result<Vec<(String, String)>> {
    let mut out: BTreeMap<String, String> = state.settings.get(MADE_PEOPLE).await?.unwrap_or_default();
    let launch = state.settings.get::<i64>("demo.launch_sample").await?.is_some();
    for (email, name) in TEAMMATES {
        // The last two are only ever made by the sample.
        if launch || matches!(*email, "field@example.org" | "digital@example.org") {
            out.entry(email.to_string()).or_insert_with(|| name.to_string());
        }
    }
    Ok(out.into_iter().collect())
}

/// The setting naming the safety copy `start_real` made, until the sample is out.
const BACKUP: &str = "demo.before_real";

/// Copies the database next to itself before a used folder is changed. Fails, with nothing changed, when it cannot.
/// A new folder (nobody in it yet) has nothing to copy.
pub async fn back_up(state: &AppState) -> Result<()> {
    let people: i64 = state.db.call(|c| Ok(c.query_row("SELECT COUNT(*) FROM users", [], |r| r.get(0))?)).await?;
    if people == 0 {
        return Ok(());
    }
    // The one this same start made a moment ago will do. One from an earlier start that did not finish is replaced: people
    // may have worked since, and a start that keeps failing must not fill the disk.
    let earlier = state.settings.get::<String>(BACKUP).await?.filter(|f| f.starts_with("before-real ") && !f.contains(['/', '\\'])).map(|f| state.cfg.data_dir.join(f));
    let just_now = |p: &std::path::PathBuf| p.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).is_some_and(|age| age.as_secs() < 60);
    if earlier.as_ref().is_some_and(just_now) {
        return Ok(());
    }
    let dir = state.cfg.data_dir.clone();
    let path = state.db.call(move |c| keep::backup(c, &dir)).await?;
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    hq_core::tracing::info!(file = %name, "made a safety copy of the records before taking the sample out");
    state.settings.set(BACKUP, &name, None).await?;
    if let Some(old) = earlier.filter(|p| *p != path) {
        let _ = std::fs::remove_file(old);
    }
    Ok(())
}

/// The program on someone's own computer, starting for real: nothing made up in it, only the campaign's name, the team's
/// account and the candidate's. Also turns a copy an older program filled with the sample campaign into that; what
/// people added, changed or connected themselves stays. A copy that was used before is copied to a file first.
pub async fn start_real(state: &AppState, timezone: Option<&str>) -> Result<()> {
    back_up(state).await?;
    // From here on this is the program on someone's own computer (`made_people`, the simulator).
    if state.settings.get::<i64>("demo.launch_sample").await?.is_none() {
        state.settings.set("demo.launch_sample", &0, None).await?;
    }
    let cand = candidate(state).await?;
    let earlier: Option<String> = state.settings.get("demo.campaign_name").await?;
    let who = sample_names(&cand, earlier.as_deref());
    let owner: Option<String> = state.settings.get(OWNER_SETTING).await?;
    let candidate_names: Vec<String> = who.iter().map(|c| c.full.clone()).collect();
    let full = cand.full.clone();
    hq_core::app::ensure_sample_people(state).await?;
    state
        .db
        .call(move |c| {
            for n in &candidate_names {
                c.execute("UPDATE users SET name = ?1 WHERE email = 'candidate@example.org' AND name = ?2", [&full, n])?;
            }
            if let Some(o) = owner {
                c.execute("UPDATE users SET name = ?1, title = 'Campaign team' WHERE email = 'owner@example.org' AND name = ?2", params![o, hq_core::app::SAMPLE_PEOPLE[0].1])?;
            }
            Ok(())
        })
        .await?;
    clear(state).await?;
    let now = stored_campaign(state).await?;
    let ours = |f: &str| {
        let key = format!("campaign.{f}");
        match now.get(&key) {
            None => true,
            Some((v, by)) => v.as_str().is_some_and(|s| s.trim().is_empty()) || is_samples(&key, v, by.as_deref(), None, &who),
        }
    };
    let mut put = Vec::new();
    if ours("name") {
        put.push(("campaign.name".to_string(), json!(format!("{} Campaign", cand.full))));
    }
    if ours("candidate_name") {
        put.push(("campaign.candidate_name".to_string(), json!(cand.full)));
        put.push(("campaign.candidate_first_name".to_string(), json!(cand.first)));
    }
    // Legal words the sample made up are not left standing for the real ones: these are typed in by the campaign. A copy
    // an earlier program cleaned can still have them.
    for f in ["office", "committee_name", "paid_for_by", "donate_url"] {
        let key = format!("campaign.{f}");
        if now.get(&key).is_some_and(|(v, by)| is_samples(&key, v, by.as_deref(), None, &who)) {
            state.settings.delete(&key).await?;
        }
    }
    if let Some(tz) = timezone.map(str::trim).filter(|t| time::parse_tz(t).is_some()) {
        if state.settings.get::<String>("campaign.timezone").await?.is_none() {
            put.push(("campaign.timezone".to_string(), json!(tz)));
        }
    }
    if !put.is_empty() {
        state.settings.set_many(put, None).await?;
    }
    state.settings.delete(BACKUP).await
}

/// The five sample people (made by the kernel when missing) and two teammates the sample campaign invited.
async fn ensure_people(state: &AppState, cand: &Candidate) -> Result<People> {
    let had: BTreeSet<String> = state
        .db
        .call(|c| {
            // One of ours that was switched off when an earlier sample was taken out comes back.
            let mut back = Vec::new();
            for (email, name) in TEAMMATES {
                if c.execute("UPDATE users SET disabled_at = NULL WHERE email = ?1 AND name = ?2 AND password_hash IS NULL AND disabled_at IS NOT NULL", [email, name])? > 0 {
                    back.push(*email);
                }
            }
            let mut st = c.prepare("SELECT LOWER(email) FROM users")?;
            let mut v: BTreeSet<String> = st.query_map([], |r| r.get(0))?.collect::<std::result::Result<_, _>>()?;
            v.retain(|e| !back.contains(&e.as_str()));
            Ok(v)
        })
        .await?;
    let base = hq_core::app::ensure_sample_people(state).await?;
    // The sample candidate (a sample-only email) carries the chosen candidate's name.
    if let Some(u) = base.iter().find(|u| u.role == Role::Candidate && u.name != cand.full) {
        let (id, name) = (u.id.clone(), cand.full.clone());
        state
            .db
            .call(move |c| {
                c.execute(
                    "UPDATE users SET name = ?1 WHERE id = ?2 AND email = 'candidate@example.org'",
                    params![name, id],
                )?;
                Ok(())
            })
            .await?;
    }
    // So does the sample owner, unless the person already changed the name themselves.
    if let Some(name) = state.settings.get::<String>(OWNER_SETTING).await? {
        state
            .db
            .call(move |c| {
                c.execute(
                    "UPDATE users SET name = ?1, title = 'Campaign team' WHERE email = 'owner@example.org' AND name = ?2",
                    params![name, hq_core::app::SAMPLE_PEOPLE[0].1],
                )?;
                Ok(())
            })
            .await?;
    }
    let base = hq_core::app::ensure_sample_people(state).await?;
    let find = |r: Role| -> Result<Person> {
        base.iter()
            .find(|u| u.role == r)
            .map(|u| Person { id: u.id.clone(), name: u.name.clone() })
            .ok_or_else(|| AppError::Internal(hq_core::anyhow::anyhow!("sample person missing")))
    };
    let owner = find(Role::Owner)?;
    let admin = find(Role::Admin)?;
    let staff = find(Role::Staff)?;
    let candidate = find(Role::Candidate)?;
    let viewer = find(Role::Viewer)?;
    let extra = state
        .db
        .tx(|tx| {
            let mut rng = Rng::new(0x7EA4);
            let now = time::now_utc();
            let mut out = Vec::new();
            for (name, email, title, tone) in [
                ("Avery Patel", "field@example.org", "Field director", "sage"),
                ("Jordan Rivera", "digital@example.org", "Digital director", "rose"),
            ] {
                let found: Option<(String, String)> = tx
                    .query_row(
                        "SELECT id, name FROM users WHERE email = ?1",
                        [email],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .optional()?;
                let p = match found {
                    Some((id, name)) => Person { id, name },
                    None => {
                        let id = sid(&mut rng, "usr", now - days(200));
                        ins(
                            tx,
                            "users",
                            &[
                                ("id", &id),
                                ("email", &email),
                                ("name", &name),
                                ("role", &"staff"),
                                ("title", &title),
                                ("tone", &tone),
                                ("last_seen_at", &ts(now - hours(2))),
                                ("created_at", &ts(now - days(200))),
                                ("created_by", &"demo"),
                            ],
                        )?;
                        Person { id, name: name.to_string() }
                    }
                };
                out.push(p);
            }
            Ok(out)
        })
        .await?;
    // Whoever was not on the team before came with the sample and goes with it.
    let mut made: BTreeMap<String, String> = state.settings.get(MADE_PEOPLE).await?.unwrap_or_default();
    let new: BTreeMap<String, String> = state
        .db
        .call(move |c| {
            let mut st = c.prepare("SELECT LOWER(email), name FROM users")?;
            let v: BTreeMap<String, String> = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<std::result::Result<_, _>>()?;
            Ok(v.into_iter().filter(|(e, _)| !had.contains(e)).collect())
        })
        .await?;
    made.extend(new);
    if !made.is_empty() {
        state.settings.set(MADE_PEOPLE, &made, None).await?;
    }
    Ok(People {
        owner,
        admin,
        staff,
        candidate,
        viewer,
        field: extra[0].clone(),
        digital: extra[1].clone(),
    })
}

/// Fills the campaign basics that are empty or still an earlier sample's, and writes down what it filled in. A campaign
/// with a name of its own is left as it is.
async fn campaign_settings(state: &AppState, cand: &Candidate) -> Result<()> {
    let c = Campaign::load(state).await?;
    let earlier: Option<String> = state.settings.get("demo.campaign_name").await?;
    let who = sample_names(cand, earlier.as_deref());
    if !c.name.trim().is_empty() && !who.iter().any(|w| w.campaign == c.name) {
        return Ok(());
    }
    let tz = time::parse_tz(&c.timezone).unwrap_or(hq_core::chrono_tz::America::New_York);
    let election = election_day(time::parse_date(&time::today(tz)).unwrap_or_else(|_| Utc::now().date_naive()));
    let (office, st, district) = if cand.custom {
        // Nothing is known here about the real person's race: no office, state or district is made up.
        (NEUTRAL_OFFICE, "", "")
    } else {
        ("State Senate", "CO", "12")
    };
    let committee = if cand.custom { cand.campaign.clone() } else { "Friends of Jane Doe".to_string() };
    let want = [
        ("campaign.name", json!(cand.campaign)),
        ("campaign.candidate_name", json!(cand.full)),
        ("campaign.candidate_first_name", json!(cand.first)),
        ("campaign.office", json!(office)),
        ("campaign.state", json!(st)),
        ("campaign.district", json!(district)),
        ("campaign.election_date", json!(ds(election))),
        ("campaign.donate_url", json!(format!("https://secure.actblue.com/donate/{}", cand.rewrite(DEFAULT_FORM)))),
        ("campaign.goal_cents", json!(30_000_000i64)),
        ("campaign.paid_for_by", json!(format!("Paid for by {committee}"))),
        ("campaign.committee_name", json!(committee)),
    ];
    // What the last sample wrote may be written over; anything else only when it is empty.
    let wrote: Option<BTreeMap<String, Value>> = state.settings.get(WROTE).await?;
    let filled = wrote.is_some() || state.settings.get_or("demo.campaign_set", false).await?;
    let now = stored_campaign(state).await?;
    let mut mine: BTreeMap<String, Value> = BTreeMap::new();
    let mut pairs = Vec::new();
    for (key, v) in want {
        let free = match now.get(key) {
            None => true,
            Some((old, by)) => {
                old.is_null() || old == &json!("") || old == &json!(0) || (filled && is_samples(key, old, by.as_deref(), wrote.as_ref(), &who)) || (key == "campaign.name" && by.is_none())
            }
        };
        if free {
            // Leaving something empty is not worth writing down.
            if v != json!("") || now.contains_key(key) {
                pairs.push((key.to_string(), v.clone()));
            }
            mine.insert(key.to_string(), v);
        }
    }
    pairs.push(("demo.campaign_name".into(), json!(cand.campaign)));
    pairs.push(("demo.campaign_set".into(), json!(true)));
    pairs.push((WROTE.into(), json!(mine)));
    state.settings.set_many(pairs, None).await
}
