//! Small helpers shared by the seeders: a fixed-seed random generator, sample ids, timestamps and a row writer.

use hq_core::chrono::{DateTime, Duration as CDuration, NaiveDate, NaiveTime, TimeZone, Utc};
use hq_core::chrono_tz::Tz;
use hq_core::prelude::*;
use hq_core::rusqlite::ToSql;
use hq_core::time;

/// Every id the sample data makes carries this marker right after the ULID's time part, so `clear` can find
/// exactly the sample rows and nothing a person added. The characters are valid lower-case Crockford base 32.
pub const MARK: &str = "5amp1e";

/// A `GLOB` pattern that matches a sample id with any prefix: `<prefix>_<10 time chars>5amp1e<10 chars>`.
pub const ID_GLOB: &str = "*_??????????5amp1e??????????";

const CROCKFORD: &[u8] = b"0123456789abcdefghjkmnpqrstvwxyz";
const CODE_ALPHABET: &[u8] = b"23456789abcdefghjkmnpqrstuvwxyz";

/// SplitMix64: small, fast and the same on every computer, so the sample data is the same every time.
#[derive(Clone)]
pub struct Rng(u64);

impl Rng {
    pub fn new(seed: u64) -> Rng {
        Rng(seed)
    }
    pub fn next_u64(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }
    /// A number in `[0, 1)`.
    pub fn f(&mut self) -> f64 {
        (self.next_u64() >> 11) as f64 / (1u64 << 53) as f64
    }
    /// A whole number in `[lo, hi)` (`lo` when the range is empty).
    pub fn range(&mut self, lo: i64, hi: i64) -> i64 {
        if hi <= lo {
            return lo;
        }
        lo + (self.next_u64() % (hi - lo) as u64) as i64
    }
    pub fn chance(&mut self, p: f64) -> bool {
        self.f() < p
    }
    pub fn pick<'a, T>(&mut self, xs: &'a [T]) -> &'a T {
        &xs[self.range(0, xs.len() as i64) as usize]
    }
    /// An index chosen with the given weights.
    pub fn weighted(&mut self, w: &[f64]) -> usize {
        let total: f64 = w.iter().sum();
        let mut x = self.f() * total;
        for (i, v) in w.iter().enumerate() {
            if x < *v {
                return i;
            }
            x -= v;
        }
        w.len() - 1
    }
    /// A value from `(value, weight)` pairs.
    pub fn pick_w<T: Copy>(&mut self, xs: &[(T, f64)]) -> T {
        let w: Vec<f64> = xs.iter().map(|x| x.1).collect();
        xs[self.weighted(&w)].0
    }
    /// A short link code (7 characters, same alphabet as the kernel's).
    pub fn code(&mut self) -> String {
        (0..7)
            .map(|_| CODE_ALPHABET[self.range(0, CODE_ALPHABET.len() as i64) as usize] as char)
            .collect()
    }
    pub fn shuffle<T>(&mut self, xs: &mut [T]) {
        for i in (1..xs.len()).rev() {
            let j = self.range(0, i as i64 + 1) as usize;
            xs.swap(i, j);
        }
    }
}

/// A sample id: `<prefix>_` + the ULID time part for `at` + the sample marker + 10 random characters.
pub fn sid(rng: &mut Rng, prefix: &str, at: DateTime<Utc>) -> String {
    let ms = at.timestamp_millis().max(0) as u64;
    let mut time = [0u8; 10];
    let mut t = ms;
    for i in (0..10).rev() {
        time[i] = CROCKFORD[(t & 31) as usize];
        t >>= 5;
    }
    let mut out = String::with_capacity(prefix.len() + 27);
    out.push_str(prefix);
    out.push('_');
    out.push_str(std::str::from_utf8(&time).unwrap_or("0000000000"));
    out.push_str(MARK);
    for _ in 0..10 {
        out.push(CROCKFORD[rng.range(0, 32) as usize] as char);
    }
    out
}

/// True when an id was made by the sample data.
pub fn is_sample_id(id: &str) -> bool {
    match id.split_once('_') {
        Some((_, rest)) => rest.len() == 26 && &rest[10..16] == MARK,
        None => false,
    }
}

/// `2026-12-20T08:25:00Z`
pub fn ts(dt: DateTime<Utc>) -> String {
    time::fmt(dt)
}

/// `2026-12-20`
pub fn ds(d: NaiveDate) -> String {
    d.format("%Y-%m-%d").to_string()
}

/// The UTC moment for a local date and time in the campaign zone.
pub fn at_local(d: NaiveDate, h: u32, m: u32, tz: Tz) -> DateTime<Utc> {
    time::local_to_utc(
        d,
        NaiveTime::from_hms_opt(h.min(23), m.min(59), 0).unwrap_or(NaiveTime::MIN),
        tz,
    )
}

/// The campaign-zone date of a UTC moment.
pub fn local_day(dt: DateTime<Utc>, tz: Tz) -> NaiveDate {
    tz.from_utc_datetime(&dt.naive_utc()).date_naive()
}

pub fn days(n: i64) -> CDuration {
    CDuration::days(n)
}
pub fn hours(n: i64) -> CDuration {
    CDuration::hours(n)
}
pub fn mins(n: i64) -> CDuration {
    CDuration::minutes(n)
}
pub fn secs(n: i64) -> CDuration {
    CDuration::seconds(n)
}

/// Writes one row. The statement is cached per column list, so writing thousands of rows stays fast.
pub fn ins(tx: &Transaction, table: &str, cols: &[(&str, &dyn ToSql)]) -> Result<()> {
    write_row(tx, "INSERT INTO ", table, cols)
}

/// `ins` for things that go by name (a tag, a field, a donation page, a link tag): one the campaign already has stays
/// as it is.
pub fn ins_new(tx: &Transaction, table: &str, cols: &[(&str, &dyn ToSql)]) -> Result<()> {
    write_row(tx, "INSERT OR IGNORE INTO ", table, cols)
}

fn write_row(tx: &Transaction, verb: &str, table: &str, cols: &[(&str, &dyn ToSql)]) -> Result<()> {
    let mut sql = String::with_capacity(64 + cols.len() * 12);
    sql.push_str(verb);
    sql.push_str(table);
    sql.push_str(" (");
    for (i, (c, _)) in cols.iter().enumerate() {
        if i > 0 {
            sql.push(',');
        }
        sql.push_str(c);
    }
    sql.push_str(") VALUES (");
    for i in 0..cols.len() {
        if i > 0 {
            sql.push(',');
        }
        sql.push('?');
        sql.push_str(&(i + 1).to_string());
    }
    sql.push(')');
    let mut st = tx.prepare_cached(&sql)?;
    // With another candidate's name, sample text naming Jane Doe is rewritten on its way in (see `Candidate`).
    let renamed: Vec<Option<String>> = match current_candidate() {
        Some(cand) => cols
            .iter()
            .map(|c| -> Result<Option<String>> {
                use hq_core::rusqlite::types::{ToSqlOutput, Value as SqlValue, ValueRef};
                let text = match c.1.to_sql()? {
                    ToSqlOutput::Borrowed(ValueRef::Text(b)) => String::from_utf8_lossy(b).into_owned(),
                    ToSqlOutput::Owned(SqlValue::Text(s)) => s,
                    _ => return Ok(None),
                };
                let out = cand.rewrite(&text);
                Ok((out != text).then_some(out))
            })
            .collect::<Result<_>>()?,
        None => Vec::new(),
    };
    let params: Vec<&dyn ToSql> = cols
        .iter()
        .enumerate()
        .map(|(i, c)| match renamed.get(i).and_then(|r| r.as_ref()) {
            Some(s) => s as &dyn ToSql,
            None => c.1,
        })
        .collect();
    st.execute(params.as_slice())?;
    Ok(())
}

/// Who the sample campaign is for. The default is the made-up Jane Doe; with another name (`--demo-candidate`) the
/// sample text uses that name instead, and anything the sample data says about Jane's office, district, record or
/// positions is replaced with plain sample wording, because nothing is known about the real person.
#[derive(Clone, Debug, PartialEq)]
pub struct Candidate {
    pub full: String,
    pub first: String,
    /// The campaign's name: "Jane Doe for State Senate", or "<name> Campaign".
    pub campaign: String,
    /// True when this is not the made-up Jane Doe.
    pub custom: bool,
}

impl Candidate {
    pub fn jane() -> Candidate {
        Candidate {
            full: "Jane Doe".into(),
            first: "Jane".into(),
            campaign: crate::CAMPAIGN_NAME.into(),
            custom: false,
        }
    }

    /// A candidate by name. Empty (or "Jane Doe") gives the made-up Jane Doe.
    pub fn named(name: &str) -> Candidate {
        let full: String = name
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .chars()
            .filter(|c| !c.is_control())
            .take(80)
            .collect();
        if full.is_empty() || full == "Jane Doe" {
            return Candidate::jane();
        }
        let first = full.split(' ').next().unwrap_or(&full).to_string();
        Candidate { campaign: format!("{full} Campaign"), full, first, custom: true }
    }

    /// `jane-doe`: for made-up page names and links.
    pub fn slug(&self) -> String {
        let mut out = String::new();
        for ch in self.full.to_lowercase().chars() {
            if ch.is_ascii_alphanumeric() {
                out.push(ch);
            } else if !out.ends_with('-') && !out.is_empty() {
                out.push('-');
            }
        }
        let out = out.trim_end_matches('-').to_string();
        if out.is_empty() {
            "candidate".into()
        } else {
            out
        }
    }

    /// The sample text with this candidate in Jane Doe's place (unchanged for Jane Doe herself).
    pub fn rewrite(&self, text: &str) -> String {
        if !self.custom {
            // Jane's sample campaign is in Colorado too, like the rules it is checked against.
            return to_colorado(text.to_string());
        }
        let mut s = text.to_string();
        for (from, to) in NEUTRAL {
            if s.contains(from) {
                s = s.replace(from, to);
            }
        }
        s = to_colorado(s);
        if !(s.contains("Jane") || s.contains("jane") || s.contains("State Senate")) {
            return s;
        }
        let slug = self.slug();
        let compact = slug.replace('-', "");
        let first_lower: String = self.first.to_lowercase().chars().filter(|c| c.is_ascii_alphanumeric()).collect();
        let first_lower = if first_lower.is_empty() { compact.clone() } else { first_lower };
        s = s
            .replace("Friends of Jane Doe", &self.campaign)
            .replace(crate::CAMPAIGN_NAME, &self.campaign)
            // The default form and page names say no office either: `jacque-howard-campaign`.
            .replace("jane-doe-for-state-senate", &format!("{slug}-campaign"))
            .replace("janedoeforstatesenate", &format!("{compact}campaign"))
            .replace("janedoeforsenate", &format!("{compact}campaign"))
            .replace("Jane Doe", &self.full)
            .replace("jane-doe", &slug)
            .replace("janedoe", &compact)
            .replace("State Senate", "office")
            .replace("state-senate", "campaign")
            .replace("state senate", "office");
        s = replace_word(&s, "Jane", &self.first);
        replace_word(&s, "jane", &first_lower)
    }
}

/// The founders' campaign is in Colorado, so the sample people live there: towns, state, ZIP and area
/// codes. Longer names come first ("North Branford" before "Branford"). No first or last name in the lists is a town.
fn to_colorado(mut s: String) -> String {
    if s == "CT" {
        return "CO".into();
    }
    for (from, to) in PLACES {
        if s.contains(from) {
            s = s.replace(from, to);
        }
    }
    for (from, to) in ZIPS {
        if s.contains(from) {
            s = replace_word(&s, from, to);
        }
    }
    s
}

const PLACES: &[(&str, &str)] = &[
    ("Guilford Green", "Olde Town Square"), ("North Branford", "Wheat Ridge"), ("Branford", "Arvada"), ("Guilford", "Lakewood"), ("Madison", "Golden"), ("Durham", "Littleton"),
    ("Killingworth", "Morrison"), ("New Haven", "Denver"), ("East Haven", "Englewood"), ("West Hartford", "Boulder"), ("Hartford", "Aurora"), ("Hamden", "Thornton"),
    ("Middletown", "Longmont"), ("Old Saybrook", "Castle Rock"), ("Wallingford", "Fort Collins"), ("Clinton", "Pueblo"), ("Stamford", "Greeley"),
    ("Shoreline", "Front Range"), ("shoreline", "Front Range"), ("Bayview", "Foothills"), ("Connecticut", "Colorado"), (", CT", ", CO"), ("\"CT\"", "\"CO\""),
    ("(203) 555", "(303) 555"), ("(860) 555", "(720) 555"), ("+1203555", "+1303555"), ("+1860555", "+1720555"), ("Foxon Road", "Ward Road"), ("Route 81", "Bear Creek Road"),
];

const ZIPS: &[(&str, &str)] = &[
    ("06405", "80002"), ("06437", "80226"), ("06443", "80401"), ("06471", "80033"), ("06422", "80120"), ("06419", "80465"), ("06511", "80203"), ("06517", "80229"), ("06103", "80012"),
    ("06457", "80501"), ("06512", "80110"), ("06413", "81003"), ("06475", "80104"), ("06492", "80521"), ("06107", "80302"), ("06901", "80631"),
];

/// Things the sample data says about Jane Doe's record, positions and endorsements. For a real person we know
/// nothing about, each becomes plain sample wording (`Jane` is then swapped for their first name).
const NEUTRAL: &[(&str, &str)] = &[
    ("Jane believes every town on the shoreline deserves fully funded schools. She supports fixing the state funding formula so small towns are not left behind.", SAMPLE_ANSWER),
    ("Jane does not take money from corporate PACs. Most of our gifts come from people giving $100 or less.", SAMPLE_ANSWER),
    ("Jane wants the state to pay its fair share for schools and roads so towns can hold the line on property taxes.", SAMPLE_ANSWER),
    ("Jane wants to protect the marshes and the coast, and to invest in clean water for every shoreline town.", SAMPLE_ANSWER),
    ("Jane supports capping what people pay for insulin and making it easier to compare hospital prices.", SAMPLE_ANSWER),
    ("Jane wants to hear from neighbors first and will hold a listening session in January.", SAMPLE_ANSWER),
    ("Jane is a former teacher and town council member from Branford running for State Senate in the 12th district.", "Sample answer: the team adds Jane's own short introduction here, in words Jane has approved."),
    ("Jane is proud to be endorsed by the Shoreline Teachers and many local leaders. The full list is at janedoe.example/endorsements.", "Sample answer: the team lists endorsements here once they are confirmed."),
    ("Here's Jane's plan to lower costs for shoreline families:", "Here's more about Jane and the campaign:"),
    ("Comment PLAN to get Jane's plan for lowering costs.", "Comment PLAN to hear more about Jane and the campaign."),
    ("Get Jane's school funding plan in front of shoreline readers.", "Introduce Jane to local readers."),
    ("; Jane hasn't taken a position yet.", "; stick to the approved answers."),
    ("Jane spoke about it at the Madison forum; I'll send you the recording.", "Let me check with the team and get back to you."),
    ("Garden club wants Jane to talk about the marshes.", "Garden club wants Jane to come and speak."),
    ("running for State Senate", "running for office"),
    // The candidate's own sample posts and talking points.
    ("Our schools need fair funding. Here is what I will fight for in Hartford.", "Thank you to everyone who stopped by the office this week."),
    ("Comment PLAN and I will send you my plan to lower costs for shoreline families.", "Comment PLAN and we will send you more about the campaign."),
    ("Thank you, Shoreline Teachers, for your endorsement!", "Thank you to every volunteer who knocked doors this month!"),
    ("Clean water and protected marshes: my plan for our coast.", "Behind the scenes at the campaign office."),
    ("Fair school funding for small towns", "Thank the hosts"),
    ("Holding the line on property taxes", "Why this campaign, in Jane's own words"),
    ("Protecting the marshes and the coast", "The ask"),
    ("Talk about protecting the marshes.", "A short talk, then questions."),
    ("Drive to Hartford for the caucus lunch", "Drive to the regional lunch"),
    ("fb_post_endorsement", "fb_post_thanks"),
    ("Facebook post: endorsement", "Facebook post: thank you"),
];

const SAMPLE_ANSWER: &str = "Sample answer: the team writes Jane's approved wording here. Claude only replies with answers the team has approved.";

/// Replaces `word` where it stands as a whole word (so "Jane" changes but "Janet" does not).
fn replace_word(s: &str, word: &str, with: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    let mut prev: Option<char> = None;
    while let Some(i) = rest.find(word) {
        let before = rest[..i].chars().next_back().or(prev);
        let after = rest[i + word.len()..].chars().next();
        let boundary = |c: Option<char>| c.map(|c| !c.is_alphanumeric()).unwrap_or(true);
        out.push_str(&rest[..i]);
        if boundary(before) && boundary(after) {
            out.push_str(with);
        } else {
            out.push_str(word);
        }
        prev = word.chars().next_back();
        rest = &rest[i + word.len()..];
    }
    out.push_str(rest);
    out
}

thread_local! {
    static CANDIDATE: std::cell::RefCell<Option<Candidate>> = const { std::cell::RefCell::new(None) };
}

/// The custom candidate `ins` is writing for on this thread, if any.
fn current_candidate() -> Option<Candidate> {
    CANDIDATE.with(|c| c.borrow().clone())
}

/// While alive, `ins` on this thread rewrites sample text for `cand` (nothing to do for Jane Doe).
pub(crate) struct Speaking;

impl Speaking {
    pub fn as_(cand: &Candidate) -> Speaking {
        CANDIDATE.with(|c| *c.borrow_mut() = Some(cand.clone()));
        Speaking
    }
}

impl Drop for Speaking {
    fn drop(&mut self) {
        CANDIDATE.with(|c| *c.borrow_mut() = None);
    }
}

/// True when a table exists (module tables are only there when that module is part of the program).
pub fn has_table(c: &Connection, name: &str) -> Result<bool> {
    Ok(c.query_row(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1",
        [name],
        |_| Ok(()),
    )
    .optional()?
    .is_some())
}

/// Whether a table has a column (module migrations add some).
pub fn has_col(c: &Connection, table: &str, col: &str) -> Result<bool> {
    Ok(c.query_row(
        "SELECT 1 FROM pragma_table_info(?1) WHERE name = ?2",
        [table, col],
        |_| Ok(()),
    )
    .optional()?
    .is_some())
}

/// JSON text for a `_json` column.
pub fn js(v: &Value) -> String {
    v.to_string()
}

/// `{ "mode": "all", "rules": [ { field, op, value } ] }`
pub fn rules(mode: &str, rs: &[(&str, &str, Value)]) -> Value {
    json!({
        "mode": mode,
        "rules": rs.iter().map(|(f, o, v)| json!({ "field": f, "op": o, "value": v })).collect::<Vec<_>>(),
    })
}

/// The first Tuesday after the first Monday of November, on or after `today`'s year (the next one still ahead).
pub fn election_day(today: NaiveDate) -> NaiveDate {
    use hq_core::chrono::{Datelike, Weekday};
    let for_year = |y: i32| {
        let mut d = NaiveDate::from_ymd_opt(y, 11, 1).unwrap();
        while d.weekday() != Weekday::Mon {
            d = d.succ_opt().unwrap();
        }
        d.succ_opt().unwrap()
    };
    let this = for_year(today.year());
    if this >= today {
        this
    } else {
        for_year(today.year() + 1)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sample_ids_are_marked_and_valid() {
        let mut r = Rng::new(7);
        let at = Utc.with_ymd_and_hms(2026, 12, 20, 8, 0, 0).unwrap();
        let id = sid(&mut r, "con", at);
        assert!(hq_core::ids::is_id(&id, "con"), "{id}");
        assert!(is_sample_id(&id));
        assert!(!is_sample_id(&hq_core::ids::new_id("con")));
        // Ids sort by time like real ULIDs.
        let later = sid(&mut r, "con", at + days(1));
        assert!(later > id);
        // The GLOB pattern used by `clear` matches it.
        let c = Connection::open_in_memory().unwrap();
        let m: i64 = c
            .query_row("SELECT ?1 GLOB ?2", params![id, ID_GLOB], |r| r.get(0))
            .unwrap();
        assert_eq!(m, 1);
        let m: i64 = c
            .query_row(
                "SELECT ?1 GLOB ?2",
                params![hq_core::ids::new_id("con"), ID_GLOB],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(m, 0);
    }

    #[test]
    fn another_candidate_rewrites_the_sample_text() {
        let j = Candidate::named("  ");
        assert_eq!(j, Candidate::jane());
        assert_eq!(j.rewrite("Hi Jane Doe for State Senate"), "Hi Jane Doe for State Senate");
        let c = Candidate::named("Jacque  Howard");
        assert_eq!(c.full, "Jacque Howard");
        assert_eq!(c.first, "Jacque");
        assert_eq!(c.campaign, "Jacque Howard Campaign");
        assert_eq!(c.slug(), "jacque-howard");
        assert_eq!(c.rewrite("Thanks for reaching out to the Jane Doe for State Senate team."), "Thanks for reaching out to the Jacque Howard Campaign team.");
        assert_eq!(c.rewrite("Waiting for Jane's yes. Janet said hi."), "Waiting for Jacque's yes. Janet said hi.");
        assert_eq!(c.rewrite("jane-doe-monthly at https://janedoe.example and jane@x"), "jacque-howard-monthly at https://jacquehoward.example and jacque@x");
        let r = c.rewrite("Jane is a former teacher and town council member from Branford running for State Senate in the 12th district.");
        assert!(r.starts_with("Sample answer") && r.contains("Jacque") && !r.contains("12th"), "{r}");
        assert_eq!(c.rewrite("janedoe.sample"), "jacquehoward.sample");
        // No office in the made-up form names for someone else.
        assert_eq!(c.rewrite(crate::DEFAULT_FORM), "jacque-howard-campaign");
        assert_eq!(c.rewrite("https://secure.actblue.com/donate/jane-doe-for-state-senate?refcode=x"), "https://secure.actblue.com/donate/jacque-howard-campaign?refcode=x");
        assert!(!c.rewrite("Jane does not take money from corporate PACs. Most of our gifts come from people giving $100 or less.").contains("PAC"));
    }

    #[test]
    fn same_seed_same_numbers() {
        let mut a = Rng::new(42);
        let mut b = Rng::new(42);
        for _ in 0..100 {
            assert_eq!(a.next_u64(), b.next_u64());
        }
        let x = a.range(3, 9);
        assert!((3..9).contains(&x));
    }

    #[test]
    fn election_day_rule() {
        let d = |y, m, dd| NaiveDate::from_ymd_opt(y, m, dd).unwrap();
        assert_eq!(election_day(d(2026, 12, 21)), d(2027, 11, 2));
        assert_eq!(election_day(d(2026, 1, 5)), d(2026, 11, 3));
        assert_eq!(election_day(d(2028, 11, 7)), d(2028, 11, 7));
        // 2025: November 1 is a Saturday, first Monday the 3rd, election the 4th.
        assert_eq!(election_day(d(2025, 6, 1)), d(2025, 11, 4));
    }
}
