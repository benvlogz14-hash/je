//! The morning brief: each morning at the person's chosen time (7:00 in the campaign's time zone unless changed),
//! a short note on their Home, "Good morning, <name>. Here is your day.", written from facts the app counts itself
//! ([`facts`]): today's schedule (and tomorrow's early start), their own unread and needs-a-reply email, money since
//! yesterday evening and toward the goal, pledges due, their to-dos and new announcements, the call-time list on deck
//! and doors knocked yesterday.
//!
//! Claude (through the AI module, with its budget and usage records) rewords the facts into five short sections; the
//! code then checks every number in the text is one of the facts and falls back to a plain brief written from the
//! same facts when it is not, or when Claude is not connected or over budget (marked "written without Claude").
//! Briefs are sealed with a key of the person's own, like their email, and only they can read theirs. The last 14
//! are kept.

pub mod facts;
mod routes;
pub mod sample;

use base64::Engine;
use chacha20poly1305::aead::{Aead, KeyInit, Payload};
use chacha20poly1305::{XChaCha20Poly1305, XNonce};
use hq_core::chrono::{DateTime, NaiveDate, NaiveTime, Utc};
use hq_core::notify::{Notice, To};
use hq_core::prelude::*;
use hq_core::services::{AiMessage, AiRequest, AiTier};
use rand::RngCore;

use facts::{Facts, SECTIONS};

/// How many briefs are kept per person.
pub const KEEP: i64 = 14;
/// The time a brief is written when the person has not picked one.
pub const DEFAULT_AT: &str = "07:00";
/// The least time between two briefs written on request.
pub const REFRESH_MIN: i64 = 10;

pub const MIGRATIONS: &[(&str, &str)] = &[(
    "brief_001_briefs",
    "CREATE TABLE brief_prefs (
        user_id TEXT PRIMARY KEY,
        on_ INTEGER NOT NULL DEFAULT 1,
        at TEXT NOT NULL DEFAULT '07:00',
        updated_at TEXT NOT NULL
    );
    -- `sealed` holds the text and the facts it was written from, encrypted with the person's own brief key.
    CREATE TABLE briefs (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        local_date TEXT NOT NULL,
        written_at TEXT NOT NULL,
        by_ TEXT NOT NULL,               -- claude | template
        trigger_ TEXT NOT NULL,          -- morning | refresh | now
        model TEXT,
        nonce BLOB NOT NULL,
        sealed BLOB NOT NULL,
        sample INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX briefs_user ON briefs (user_id, written_at);",
)];

pub fn module() -> ModuleDef {
    ModuleDef::new("brief", routes::routes).migrations(MIGRATIONS).jobs(jobs)
}

fn jobs(r: &mut JobRegistry) {
    r.on("brief.tick", |state: AppState, _job: Job| async move {
        tick(&state, time::now_utc()).await?;
        Ok(())
    });
    r.every("brief.tick", Duration::from_secs(60));
    r.on("brief.write", |state: AppState, job: Job| async move {
        let uid = job.payload["user_id"].as_str().unwrap_or("").to_string();
        let date = job.payload["date"].as_str().unwrap_or("").to_string();
        let Some(user) = load_user(&state, &uid).await? else { return Ok(()) };
        // Written once per day per person: a second job for the same day does nothing.
        let (u2, d2) = (uid.clone(), date.clone());
        let done: i64 = state.db.call(move |c| Ok(c.query_row("SELECT COUNT(*) FROM briefs WHERE user_id = ?1 AND local_date = ?2", params![u2, d2], |r| r.get(0))?)).await?;
        if done > 0 {
            return Ok(());
        }
        let today = time::parse_date(&date)?;
        write(&state, &user, today, time::now_utc(), "morning").await?;
        let mut n = Notice::new(To::User(uid), "system", "Your morning brief is ready");
        n.route = Some("/".into());
        notify::send(&state, n).await?;
        Ok(())
    });
}

async fn load_user(state: &AppState, uid: &str) -> Result<Option<User>> {
    let u = uid.to_string();
    let user = state.db.call(move |c| { let disabled: i64 = c.query_row("SELECT COUNT(*) FROM users WHERE id = ?1 AND disabled_at IS NOT NULL", [&u], |r| r.get(0))?; if disabled > 0 { return Ok(None) } hq_core::auth::get_user(c, &u) }).await?;
    Ok(user)
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Prefs {
    pub on: bool,
    pub at: String,
}

/// The person's brief settings: on by default for the candidate, off for everyone else until they turn it on.
pub async fn prefs(state: &AppState, user: &User) -> Result<Prefs> {
    let uid = user.id.clone();
    let row: Option<(i64, String)> = state
        .db
        .call(move |c| Ok(c.query_row("SELECT on_, at FROM brief_prefs WHERE user_id = ?1", [&uid], |r| Ok((r.get(0)?, r.get(1)?))).optional()?))
        .await?;
    Ok(match row {
        Some((on, at)) => Prefs { on: on != 0, at },
        None => Prefs { on: user.role == Role::Candidate, at: DEFAULT_AT.into() },
    })
}

/// The scheduler, every minute: queues a brief for each person whose time has come today and who has none yet.
pub async fn tick(state: &AppState, now: DateTime<Utc>) -> Result<usize> {
    let tz = time::tz(state);
    let local = now.with_timezone(&tz);
    let today = local.date_naive().to_string();
    let hm = local.time().format("%H:%M").to_string();
    let t2 = today.clone();
    let due: Vec<String> = state
        .db
        .call(move |c| {
            let mut st = c.prepare(
                "SELECT u.id FROM users u LEFT JOIN brief_prefs p ON p.user_id = u.id
                 WHERE u.disabled_at IS NULL AND u.role <> 'viewer'
                   AND COALESCE(p.on_, CASE WHEN u.role = 'candidate' THEN 1 ELSE 0 END) = 1
                   AND COALESCE(p.at, '07:00') <= ?1
                   AND NOT EXISTS (SELECT 1 FROM briefs b WHERE b.user_id = u.id AND b.local_date = ?2)",
            )?;
            let v = st.query_map(params![hm, t2], |r| r.get(0))?.collect::<rusqlite::Result<Vec<String>>>()?;
            Ok(v)
        })
        .await?;
    for uid in &due {
        state
            .jobs
            .enqueue_unique("brief.write", &format!("brief:{uid}:{today}"), json!({ "user_id": uid, "date": today }), time::now_utc())
            .await?;
    }
    Ok(due.len())
}

// ----------------------------------------------------------------------------------- sealing

fn key_name(uid: &str) -> String {
    format!("brief.{uid}.key")
}

async fn key(state: &AppState, uid: &str) -> Result<[u8; 32]> {
    if let Some(k) = state.secrets.get(&key_name(uid)).await? {
        let b = base64::engine::general_purpose::STANDARD.decode(k.trim()).map_err(|_| internal("bad brief key"))?;
        return b.try_into().map_err(|_| internal("bad brief key"));
    }
    let mut k = [0u8; 32];
    rand::rng().fill_bytes(&mut k);
    state.secrets.set(&key_name(uid), &base64::engine::general_purpose::STANDARD.encode(k)).await?;
    Ok(k)
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Sealed {
    pub text: String,
    pub facts: Facts,
}

fn seal(k: &[u8; 32], aad: &str, s: &Sealed) -> Result<(Vec<u8>, Vec<u8>)> {
    let mut nonce = [0u8; 24];
    rand::rng().fill_bytes(&mut nonce);
    let ct = XChaCha20Poly1305::new(k.into())
        .encrypt(XNonce::from_slice(&nonce), Payload { msg: &serde_json::to_vec(s)?, aad: aad.as_bytes() })
        .map_err(|_| internal("could not seal a brief"))?;
    Ok((nonce.to_vec(), ct))
}

fn open(k: &[u8; 32], aad: &str, nonce: &[u8], ct: &[u8]) -> Option<Sealed> {
    if nonce.len() != 24 {
        return None;
    }
    let pt = XChaCha20Poly1305::new(k.into()).decrypt(XNonce::from_slice(nonce), Payload { msg: ct, aad: aad.as_bytes() }).ok()?;
    serde_json::from_slice(&pt).ok()
}

// ----------------------------------------------------------------------------------- writing

/// The greeting every brief opens with.
pub fn greeting(first: &str) -> String {
    if first.trim().is_empty() { "Good morning. Here is your day.".into() } else { format!("Good morning, {first}. Here is your day.") }
}

/// The brief written in code from the facts (used without Claude, or when Claude's wording does not check out).
pub fn template(f: &Facts) -> String {
    let mut s = vec![greeting(&f.first_name)];
    for sec in &f.sections {
        s.push(String::new());
        s.push(sec.title.clone());
        for l in &sec.lines {
            s.push(format!("- {l}"));
        }
    }
    s.join("\n")
}

/// The numbers in a text, as plain digit runs ("$1,250.00" gives 1250 and 00; "7:30" gives 7 and 30).
fn numbers(s: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let chars: Vec<char> = s.chars().collect();
    for (i, c) in chars.iter().enumerate() {
        if c.is_ascii_digit() {
            cur.push(*c);
        } else if *c == ',' && !cur.is_empty() && chars.get(i + 1).is_some_and(|n| n.is_ascii_digit()) {
            continue;
        } else if !cur.is_empty() {
            out.push(std::mem::take(&mut cur));
        }
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out.into_iter().map(|n| n.trim_start_matches('0').to_string()).map(|n| if n.is_empty() { "0".into() } else { n }).collect()
}

/// True when every number in `text` is one of the facts' numbers (or the day of the month), and the text keeps to
/// the brief's sections.
pub fn checks_out(text: &str, f: &Facts) -> bool {
    let allowed: std::collections::HashSet<String> = numbers(&format!("{} {}", f.text(), f.date)).into_iter().collect();
    if !numbers(text).iter().all(|n| allowed.contains(n)) {
        return false;
    }
    if text.len() > 4000 || text.contains('<') {
        return false;
    }
    // Every line is the greeting, one of the sections we gave, or a bullet.
    text.lines().map(str::trim).filter(|l| !l.is_empty()).all(|l| {
        let h = l.trim_end_matches(':').trim_matches('*').trim();
        l.starts_with("- ") || SECTIONS.contains(&h) || h.starts_with("Good morning")
    })
}

fn tidy(text: &str) -> String {
    text.lines()
        .map(|l| {
            let l = l.trim_end().replace('\u{2014}', ",");
            let t = l.trim_start();
            // Markdown headings and bold are shown as plain words.
            let t = t.trim_start_matches('#').trim();
            let t = t.replace("**", "");
            if let Some(b) = t.strip_prefix("* ").or_else(|| t.strip_prefix("• ")) {
                format!("- {b}")
            } else {
                t.to_string()
            }
        })
        .map(|l| l.trim_end_matches(':').to_string())
        .collect::<Vec<_>>()
        .join("\n")
        .trim()
        .to_string()
}

const SYSTEM: &str = "You write a short morning brief for one person on a political campaign. They are busy and not technical. \
Use only the facts given. Never add a name, number, time, place or event that is not in the facts, never round or work out a number, \
and never guess why something happened. Keep it short, plain and warm. Start with the exact first line you are given. \
Then use these headings, each on its own line, in this order, leaving out any with no facts: Schedule, People to get back to, Money, To-dos, Heads-up. \
Under each heading write one to four short bullet lines starting with \"- \". No other headings, no closing line, no em dashes, no markdown.";

/// Writes a brief for `user` for `today` (a campaign date) and keeps it. `trigger` is morning | refresh | now.
pub async fn write(state: &AppState, user: &User, today: NaiveDate, now: DateTime<Utc>, trigger: &str) -> Result<Value> {
    let f = facts::gather(state, user, today, now).await?;
    let mut text = template(&f);
    let mut by = "template";
    let mut model: Option<String> = None;
    if let Some(ai) = state.services.ai() {
        let first_line = greeting(&f.first_name);
        let msg = format!("First line: {first_line}\n\nThe facts:\n{}", f.text());
        let req = AiRequest {
            feature: "morning_brief".into(),
            system: SYSTEM.into(),
            messages: vec![AiMessage { role: "user".into(), text: msg }],
            max_tokens: 700,
            tier: AiTier::Fast,
            json_schema: None,
            user_id: Some(user.id.clone()),
            contact_id: None,
            cache_system: true,
        };
        match ai.ask(state, req).await {
            Ok(r) => {
                let t = tidy(&r.text);
                let t = if t.starts_with("Good morning") { t } else { format!("{first_line}\n\n{t}") };
                if !t.trim().is_empty() && checks_out(&t, &f) {
                    text = t;
                    by = "claude";
                    model = Some(r.model);
                } else {
                    tracing::info!("the morning brief used the plain wording (Claude's did not check out)");
                }
            }
            Err(e) => tracing::info!(reason = %e, "the morning brief was written without Claude"),
        }
    }
    save(state, &user.id, &f, &text, by, trigger, model.as_deref(), false).await
}

/// Keeps a brief (sealed) and lets go of all but the newest [`KEEP`].
#[allow(clippy::too_many_arguments)]
pub async fn save(state: &AppState, uid: &str, f: &Facts, text: &str, by: &str, trigger: &str, model: Option<&str>, sample: bool) -> Result<Value> {
    let k = key(state, uid).await?;
    let id = ids::new_id("brf");
    let (nonce, sealed) = seal(&k, &format!("{uid}|{id}"), &Sealed { text: text.to_string(), facts: f.clone() })?;
    let (i2, u2, d, b, t, m, at) = (id.clone(), uid.to_string(), f.date.clone(), by.to_string(), trigger.to_string(), model.map(str::to_string), time::now());
    state
        .db
        .tx(move |tx| {
            tx.execute(
                "INSERT INTO briefs (id, user_id, local_date, written_at, by_, trigger_, model, nonce, sealed, sample) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
                params![i2, u2, d, at, b, t, m, nonce, sealed, sample as i64],
            )?;
            tx.execute(
                "DELETE FROM briefs WHERE user_id = ?1 AND id NOT IN (SELECT id FROM briefs WHERE user_id = ?1 ORDER BY written_at DESC, id DESC LIMIT ?2)",
                params![u2, KEEP],
            )?;
            Ok(())
        })
        .await?;
    state.bus.publish("brief.changed", json!({ "user_id": uid }));
    Ok(json!({ "id": id }))
}

/// One of the person's own briefs, opened. Never anyone else's.
pub async fn read(state: &AppState, uid: &str, id: Option<&str>) -> Result<Option<Value>> {
    let (u, i) = (uid.to_string(), id.map(str::to_string));
    let row: Option<(String, String, String, String, String, Option<String>, Vec<u8>, Vec<u8>)> = state
        .db
        .call(move |c| {
            let sql = format!(
                "SELECT id, local_date, written_at, by_, trigger_, model, nonce, sealed FROM briefs WHERE user_id = ?1 {} ORDER BY written_at DESC, id DESC LIMIT 1",
                if i.is_some() { "AND id = ?2" } else { "" }
            );
            let map = |r: &rusqlite::Row| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?, r.get(7)?));
            Ok(match &i {
                Some(i) => c.query_row(&sql, params![u, i], map).optional()?,
                None => c.query_row(&sql, params![u], map).optional()?,
            })
        })
        .await?;
    let Some((id, date, at, by, trigger, model, nonce, sealed)) = row else { return Ok(None) };
    let k = key(state, uid).await?;
    let Some(s) = open(&k, &format!("{uid}|{id}"), &nonce, &sealed) else { return Ok(None) };
    Ok(Some(json!({
        "id": id, "date": date, "written_at": at, "by": by, "trigger": trigger, "model": model,
        "text": s.text, "facts": s.facts,
    })))
}

/// Today's date in the campaign's time zone.
pub fn today(state: &AppState) -> NaiveDate {
    time::now_utc().with_timezone(&time::tz(state)).date_naive()
}

pub fn parse_hm(s: &str) -> Result<String> {
    NaiveTime::parse_from_str(s.trim(), "%H:%M").map(|t| t.format("%H:%M").to_string()).map_err(|_| invalid("Pick a time like 7:00."))
}

#[cfg(test)]
mod tests {
    use super::*;
    use facts::Section;

    fn f() -> Facts {
        Facts {
            first_name: "Sam".into(),
            date: "2026-12-22".into(),
            day_label: "Tuesday, December 22".into(),
            sections: vec![
                Section { title: "Schedule".into(), lines: vec!["9 AM to 10 AM: Coffee with volunteers".into()] },
                Section { title: "Money".into(), lines: vec!["Since 5 PM yesterday: $1,250 from 4 gifts.".into()] },
            ],
        }
    }

    #[test]
    fn invented_numbers_are_caught() {
        let ok = "Good morning, Sam. Here is your day.\n\nSchedule\n- Coffee with volunteers at 9 AM.\n\nMoney\n- $1,250 came in overnight from 4 gifts.";
        assert!(checks_out(ok, &f()));
        assert!(!checks_out("Good morning, Sam.\n- You raised $5,000.", &f()));
        assert!(!checks_out("Good morning, Sam.\n- Coffee at 11 AM.", &f()));
        assert!(!checks_out("Good morning, Sam.\nFun facts:\n- Coffee.", &f()));
    }

    #[test]
    fn the_template_uses_every_fact() {
        let t = template(&f());
        assert!(t.starts_with("Good morning, Sam. Here is your day."));
        assert!(t.contains("- Since 5 PM yesterday: $1,250 from 4 gifts."));
        assert!(checks_out(&t, &f()));
    }
}
