//! Sample data for "Jane Doe for State Senate" (a made-up campaign in Connecticut's 12th district). Only this crate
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

mod automation;
mod board;
mod finance;
mod fundraising;
mod messaging;
pub mod names;
mod routines;
mod schedule;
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
/// rows are removed first, then made afresh with today's dates.
pub async fn seed(state: &AppState) -> Result<SeedReport> {
    let started = std::time::Instant::now();
    clear_rows(state).await?;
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
    let mut report = state
        .db
        .tx(move |tx| {
            // Every row the seeders write goes through `ins`, which puts this candidate in Jane Doe's place.
            let _speaking = Speaking::as_(&cand);
            // The phone simulator's own account (made by the channels module) is named after the candidate too.
            tx.execute(
                "UPDATE msg_channels SET username = ?1 WHERE kind = 'simulator' AND external_id = 'sim_account'",
                [format!("{}.sample", cand.slug().replace('-', ""))],
            )?;
            let mut cx = cx;
            fundraising::seed(tx, &mut cx)?;
            finance::seed(tx, &mut cx)?;
            messaging::seed(tx, &mut cx)?;
            automation::seed(tx, &mut cx)?;
            schedule::seed(tx, &mut cx)?;
            team::seed(tx, &mut cx)?;
            routines::seed(tx, &mut cx)?;
            board::seed(tx, &mut cx)?;
            Ok(cx.report)
        })
        .await?;
    state.settings.set("campaign.sample_data", &true, None).await?;
    finance::compliance_settings(state).await?;
    report.millis = started.elapsed().as_millis();
    state.bus.publish("demo.seeded", json!({ "label": "Sample data added" }));
    hq_core::tracing::info!(millis = report.millis as u64, "sample data added");
    Ok(report)
}

/// Removes the sample data and switches the label off. Rows a person added are left alone.
pub async fn clear(state: &AppState) -> Result<()> {
    clear_rows(state).await?;
    if state
        .settings
        .get::<bool>("demo.campaign_set")
        .await?
        .unwrap_or(false)
    {
        for f in ["state", "district", "election_date", "donate_url", "goal_cents", "candidate_first_name"] {
            state.settings.delete(&format!("campaign.{f}")).await?;
        }
        state.settings.delete("demo.campaign_set").await?;
    }
    state.settings.set("campaign.sample_data", &false, None).await?;
    state.bus.publish("demo.cleared", json!({ "label": "Sample data removed" }));
    Ok(())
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
    for (t, col) in [("ppl_fed", "person_id"), ("ppl_list_people", "person_id"), ("ppl_org_people", "person_id"), ("ppl_tags", "person_id")] {
        tx.execute(&format!("DELETE FROM {t} WHERE {col} NOT IN (SELECT id FROM ppl_people)"), [])?;
    }
    Ok(())
}

async fn clear_rows(state: &AppState) -> Result<()> {
    // Forms are removed by name; a sample campaign for another candidate named them after that candidate.
    let slug: Option<String> = state.settings.get("demo.form_slug").await?;
    let mut forms: Vec<String> = DEMO_FORMS.iter().map(|f| f.to_string()).collect();
    if let Some(slug) = slug.filter(|s| !s.is_empty() && s != "jane-doe") {
        forms.extend(DEMO_FORMS.iter().map(|f| f.replace("jane-doe", &slug)));
        // The main form says no office for someone else (`Candidate::rewrite`): `<slug>-campaign`.
        forms.push(format!("{slug}-campaign"));
    }
    let files = state
        .db
        .tx(move |tx| {
            let files = clear_marked(tx)?;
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
            for f in &forms {
                tx.execute("DELETE FROM ab_forms WHERE name = ?1", [f])?;
            }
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
            for f in DEMO_FIELDS {
                tx.execute("DELETE FROM msg_fields WHERE key = ?1", [f])?;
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
                       AND EXISTS (SELECT 1 FROM pragma_table_info(m.name) p WHERE p.name = 'id')",
                )?;
                let rows = st.query_map([], |r| r.get::<_, String>(0))?;
                rows.collect::<std::result::Result<_, _>>()?
            };
            let order = |t: &str| match t {
                "msg_channels" | "flow_flows" | "seq_sequences" | "bc_broadcasts" | "fr_call_sheets" | "users" => 2,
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
            Ok(files)
        })
        .await?;
    for f in files {
        let _ = hq_core::tokio::fs::remove_file(state.cfg.data_dir.join(f)).await;
    }
    // The sample connection states ("Connected both ways") belong to the sample too.
    state.settings.delete("connections.sample").await?;
    Ok(())
}

/// The made-up teammates: everyone but the owner and the candidate.
const TEAMMATES: &[&str] = &["admin@example.org", "staff@example.org", "viewer@example.org", "field@example.org", "digital@example.org"];

/// The program on someone's own computer, starting for real: nothing made up in it, only the campaign's name, the team's
/// account and the candidate's. Also turns a copy an older program filled with the sample campaign into that; what
/// people added or connected themselves stays.
pub async fn start_real(state: &AppState, timezone: Option<&str>) -> Result<()> {
    clear(state).await?;
    let cand = candidate(state).await?;
    let owner: Option<String> = state.settings.get(OWNER_SETTING).await?;
    let full = cand.full.clone();
    hq_core::app::ensure_sample_people(state).await?;
    state
        .db
        .call(move |c| {
            c.execute("UPDATE users SET name = ?1 WHERE email = 'candidate@example.org'", [full])?;
            if let Some(o) = owner {
                c.execute("UPDATE users SET name = ?1, title = 'Campaign team' WHERE email = 'owner@example.org' AND name = ?2", params![o, hq_core::app::SAMPLE_PEOPLE[0].1])?;
            }
            for e in TEAMMATES {
                // Someone a real record points at cannot be deleted; signed out for good does the same job.
                if c.execute("DELETE FROM users WHERE email = ?1", [e]).is_err() {
                    c.execute("UPDATE users SET disabled_at = ?2 WHERE email = ?1", params![e, time::now()])?;
                }
            }
            Ok(())
        })
        .await?;
    let c = Campaign::load(state).await?;
    let sample_name: Option<String> = state.settings.get("demo.campaign_name").await?;
    if c.name.trim().is_empty() || Some(&c.name) == sample_name.as_ref() {
        state.settings.set("campaign.name", &format!("{} Campaign", cand.full), None).await?;
    }
    // Legal words the sample made up are not left standing for the real ones: these are typed in by the campaign.
    for f in ["office", "committee_name", "paid_for_by"] {
        let key = format!("campaign.{f}");
        let now: Option<String> = state.settings.get(&key).await?;
        let made_up = [c.name.clone(), format!("{} Campaign", cand.full), format!("Paid for by {}", c.name), format!("Paid for by {} Campaign", cand.full), "Campaign HQ demo".into()];
        if now.is_some_and(|v| made_up.contains(&v)) {
            state.settings.delete(&key).await?;
        }
    }
    state.settings.set("campaign.candidate_first_name", &cand.first, None).await?;
    if let Some(tz) = timezone.map(str::trim).filter(|t| time::parse_tz(t).is_some()) {
        if state.settings.get::<String>("campaign.timezone").await?.is_none() {
            state.settings.set("campaign.timezone", &tz, None).await?;
        }
    }
    Ok(())
}

/// The five sample people (made by the kernel when missing) and two teammates the sample campaign invited.
async fn ensure_people(state: &AppState, cand: &Candidate) -> Result<People> {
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

/// Fills the campaign basics when they are empty or already the sample campaign's.
async fn campaign_settings(state: &AppState, cand: &Candidate) -> Result<()> {
    let c = Campaign::load(state).await?;
    let earlier: Option<String> = state.settings.get("demo.campaign_name").await?;
    let ours = c.name.trim().is_empty()
        || c.name == CAMPAIGN_NAME
        || c.name == cand.campaign
        || earlier.as_deref() == Some(c.name.as_str());
    if !ours {
        return Ok(());
    }
    let tz = time::parse_tz(&c.timezone).unwrap_or(hq_core::chrono_tz::America::New_York);
    let election = election_day(time::parse_date(&time::today(tz)).unwrap_or_else(|_| Utc::now().date_naive()));
    if cand.custom {
        // Nothing is known here about the real person's race: no office, state or district is made up.
        let mut pairs: Vec<(String, Value)> = vec![
            ("campaign.name".into(), json!(cand.campaign)),
            ("campaign.candidate_name".into(), json!(cand.full)),
            ("campaign.candidate_first_name".into(), json!(cand.first)),
            ("campaign.office".into(), json!(NEUTRAL_OFFICE)),
            ("campaign.state".into(), json!("")),
            ("campaign.district".into(), json!("")),
            ("campaign.election_date".into(), json!(ds(election))),
            (
                "campaign.donate_url".into(),
                json!(format!("https://secure.actblue.com/donate/{}", cand.rewrite(DEFAULT_FORM))),
            ),
            ("campaign.goal_cents".into(), json!(30_000_000i64)),
            ("demo.campaign_name".into(), json!(cand.campaign)),
            ("demo.campaign_set".into(), json!(true)),
        ];
        let sample_committee = |v: &str| v.trim().is_empty() || v.contains("Jane Doe") || earlier.as_deref().is_some_and(|e| v.contains(e));
        if sample_committee(&c.committee_name) {
            pairs.push(("campaign.committee_name".into(), json!(cand.campaign)));
        }
        if sample_committee(&c.paid_for_by) {
            pairs.push(("campaign.paid_for_by".into(), json!(format!("Paid for by {}", cand.campaign))));
        }
        return state.settings.set_many(pairs, None).await;
    }
    let mut pairs: Vec<(String, Value)> = vec![
        ("campaign.name".into(), json!(CAMPAIGN_NAME)),
        ("campaign.candidate_name".into(), json!("Jane Doe")),
        ("campaign.candidate_first_name".into(), json!("Jane")),
        ("campaign.office".into(), json!("State Senate")),
        ("campaign.state".into(), json!("CT")),
        ("campaign.district".into(), json!("12")),
        ("campaign.election_date".into(), json!(ds(election))),
        (
            "campaign.donate_url".into(),
            json!(format!("https://secure.actblue.com/donate/{DEFAULT_FORM}")),
        ),
        ("campaign.goal_cents".into(), json!(30_000_000i64)),
        ("demo.campaign_name".into(), json!(CAMPAIGN_NAME)),
    ];
    if c.committee_name.trim().is_empty() || earlier.as_deref().is_some_and(|e| e != CAMPAIGN_NAME && c.committee_name == e) {
        pairs.push(("campaign.committee_name".into(), json!("Friends of Jane Doe")));
    }
    if c.paid_for_by.trim().is_empty() || earlier.as_deref().is_some_and(|e| e != CAMPAIGN_NAME && c.paid_for_by == format!("Paid for by {e}")) {
        pairs.push(("campaign.paid_for_by".into(), json!("Paid for by Friends of Jane Doe")));
    }
    pairs.push(("demo.campaign_set".into(), json!(true)));
    state.settings.set_many(pairs, None).await
}
