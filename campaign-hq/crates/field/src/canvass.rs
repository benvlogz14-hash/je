//! Canvassing: the list a volunteer walks, and the results they send back.
//!
//! The same list and the same results come from two places: the team's own phones (`/api/field/canvass/{list}`,
//! signed in) and **share links** for outside volunteers (`/api/walk/{token}`, no account). A share link opens one
//! list only, shows the least it can (first name, last initial, age and party, and the address), expires, and can be
//! turned off. The token is 32 random bytes; only its SHA-256 is stored.
//!
//! Results carry an id made on the phone (`client_id`), so a phone that sends the same results twice (it went
//! offline in the middle, or the volunteer pressed Sync again) saves them once. Each new result is written to the
//! person's timeline (the imports module's `imp_events`, kind `door`), so the donor's page, the Fundraising Field
//! card and the Field dashboard all count it; follow-ups (volunteer, yard sign, donate) become to-dos.

use std::collections::{HashMap, HashSet};

use chrono_tz::Tz;
use hq_core::prelude::*;
use hq_imports::ingest::{self, Known, PersonKeys};

use crate::voterfile::{party_label, this_year};

pub const RESULTS: &[(&str, &str)] = &[
    ("not_home", "Not home"),
    ("talked", "Talked"),
    ("refused", "Refused"),
    ("moved", "Moved"),
    ("inaccessible", "Inaccessible"),
    ("come_back", "Come back later"),
];

pub const FOLLOWS: &[(&str, &str)] = &[("volunteer", "Wants to volunteer"), ("yard_sign", "Wants a yard sign"), ("donate", "Wants to donate")];

pub fn result_label(code: &str) -> &'static str {
    RESULTS.iter().find(|r| r.0 == code).map(|r| r.1).unwrap_or("Contact")
}

/// The default script, until staff write their own (Field, Walk lists, Script).
pub const DEFAULT_SCRIPT: &str = "Hi, I'm a volunteer with the campaign. We're talking with neighbors about the election. \
Can I ask what issue matters most to you this year? (Listen.) Can we count on your support? Thank you for your time!";

pub fn public_routes() -> Router<AppState> {
    Router::new().route("/api/walk/{token}", get(share_list)).route("/api/walk/{token}/results", post(share_results))
}

// ------------------------------------------------------------------------------------------------- the list

/// What the phone shows for one list. `share` = the minimal version for a share link (no last names, no voter IDs).
pub fn list_payload(c: &Connection, list_id: &str, share: bool) -> Result<Value> {
    let list = db::row(
        c,
        "SELECT l.id, l.name, l.described, l.due_date, l.status, l.doors, l.voters, u.name AS assignee_name
         FROM fld_lists l LEFT JOIN users u ON u.id = l.assignee_id WHERE l.id = ?1",
        [list_id],
    )?
    .ok_or_else(|| not_found("walk list"))?;
    let year = this_year();
    let mut voters_by: HashMap<String, Vec<Value>> = HashMap::new();
    {
        let mut st = c.prepare(
            "SELECT v.id, v.first_name, v.last_name, v.birth_year, v.party, v.gender, lv.household_key,
                    (SELECT k.result FROM fld_knocks k WHERE k.voter_ref = v.id ORDER BY k.at DESC LIMIT 1) AS last_result,
                    (SELECT k.support FROM fld_knocks k WHERE k.voter_ref = v.id AND k.support IS NOT NULL ORDER BY k.at DESC LIMIT 1) AS support
             FROM fld_list_voters lv JOIN fld_voters v ON v.id = lv.voter_ref WHERE lv.list_id = ?1 ORDER BY v.birth_year, v.first_name",
        )?;
        let mut rows = st.query([list_id])?;
        while let Some(r) = rows.next()? {
            let first: Option<String> = r.get(1)?;
            let last: Option<String> = r.get(2)?;
            let by: Option<i64> = r.get(3)?;
            let party: String = r.get::<_, Option<String>>(4)?.unwrap_or_else(|| "OTH".into());
            let name = if share {
                format!("{} {}", first.clone().unwrap_or_default(), last.as_deref().and_then(|l| l.chars().next()).map(|c| format!("{c}.")).unwrap_or_default())
            } else {
                format!("{} {}", first.clone().unwrap_or_default(), last.clone().unwrap_or_default())
            };
            voters_by.entry(r.get(6)?).or_default().push(json!({
                "id": r.get::<_, String>(0)?,
                "name": name.trim(),
                "age": by.map(|y| year - y),
                "party": party_label(&party),
                "last_result": r.get::<_, Option<String>>(7)?,
                "support": r.get::<_, Option<i64>>(8)?,
            }));
        }
    }
    let doors = db::rows(
        c,
        "SELECT d.seq, d.household_key AS key, d.address, d.street, d.house_num, d.side, d.city, d.zip,
                (SELECT k.result FROM fld_knocks k WHERE k.list_id = d.list_id AND k.household_key = d.household_key ORDER BY k.at DESC LIMIT 1) AS result,
                (SELECT k.at FROM fld_knocks k WHERE k.list_id = d.list_id AND k.household_key = d.household_key ORDER BY k.at DESC LIMIT 1) AS knocked_at
         FROM fld_list_doors d WHERE d.list_id = ?1 ORDER BY d.seq",
        [list_id],
    )?;
    let mut done = 0;
    let doors: Vec<Value> = doors
        .into_iter()
        .map(|mut d| {
            let key = d["key"].as_str().unwrap_or("").to_string();
            if !d["result"].is_null() {
                done += 1;
            }
            d["voters"] = json!(voters_by.remove(&key).unwrap_or_default());
            if let Some(r) = d["result"].as_str() {
                d["result_label"] = json!(result_label(r));
            }
            d
        })
        .collect();
    let script: String = c
        .query_row("SELECT value FROM settings WHERE key = 'field.script'", [], |r| r.get::<_, String>(0))
        .optional()?
        .and_then(|s| serde_json::from_str::<String>(&s).ok())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| DEFAULT_SCRIPT.to_string());
    let campaign: Option<String> = c
        .query_row("SELECT value FROM settings WHERE key = 'campaign.name'", [], |r| r.get::<_, String>(0))
        .optional()?
        .and_then(|s| serde_json::from_str::<String>(&s).ok());
    Ok(json!({
        "list": {
            "id": list["id"], "name": list["name"], "described": list["described"], "due_date": list["due_date"], "status": list["status"],
            "doors": list["doors"], "voters": list["voters"], "assignee_name": if share { Value::Null } else { list["assignee_name"].clone() },
        },
        "campaign": campaign,
        "script": script,
        "doors": doors,
        "done": done,
        "results": RESULTS.iter().map(|(v, l)| json!({ "value": v, "label": l })).collect::<Vec<_>>(),
        "follows": FOLLOWS.iter().map(|(v, l)| json!({ "value": v, "label": l })).collect::<Vec<_>>(),
        "issues": ISSUES,
    }))
}

/// Issue tags offered on the phone (staff can type others).
pub const ISSUES: &[&str] = &["Housing costs", "Schools", "Health care", "Jobs", "Roads", "Water", "Public safety", "Climate", "Taxes"];

// ------------------------------------------------------------------------------------------------- results

/// One result as the phone sends it.
#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(default)]
pub struct ResultIn {
    pub client_id: String,
    /// The door (its household key, as the list gave it).
    pub door: String,
    /// The voters it is about (empty = everyone on the list at that door).
    pub voter_ids: Vec<String>,
    pub result: String,
    pub support: Option<i64>,
    pub issues: Vec<String>,
    pub notes: Option<String>,
    pub follow: Vec<String>,
    /// When it happened on the phone (UTC); a time in the future or more than 30 days back is replaced by now.
    pub at: Option<String>,
}

/// Who sent results.
#[derive(Clone, Debug)]
pub struct Sender {
    pub user_id: Option<String>,
    pub share_id: Option<String>,
    pub name: String,
}

#[derive(Debug, Default, Serialize)]
pub struct Saved {
    /// client ids saved now or before (the phone can drop them from its queue).
    pub accepted: Vec<String>,
    pub new: i64,
    pub already: i64,
    /// client ids refused, with why.
    pub refused: Vec<(String, String)>,
    /// To-dos to make after the transaction: (title, notes, voter ref).
    #[serde(skip)]
    pub follow_ups: Vec<(String, String, String)>,
}

fn clean_text(s: &str, max: usize) -> String {
    s.chars().filter(|c| !c.is_control() || *c == '\n').take(max).collect::<String>().trim().to_string()
}

/// Saves results for one list, once each. Runs inside a transaction.
pub fn save_results(tx: &Transaction, list_id: &str, items: &[ResultIn], who: &Sender, tz: Tz, now: chrono::DateTime<chrono::Utc>, sample: bool) -> Result<Saved> {
    let mut out = Saved::default();
    let status: Option<String> = tx.query_row("SELECT status FROM fld_lists WHERE id = ?1", [list_id], |r| r.get(0)).optional()?;
    match status.as_deref() {
        None => return Err(not_found("walk list")),
        Some("archived") => return Err(invalid("This walk list was put away by the campaign. Results can no longer be added.")),
        _ => {}
    }
    // The list's voters by door.
    let mut at_door: HashMap<String, Vec<String>> = HashMap::new();
    {
        let mut st = tx.prepare("SELECT household_key, voter_ref FROM fld_list_voters WHERE list_id = ?1")?;
        let mut rows = st.query([list_id])?;
        while let Some(r) = rows.next()? {
            at_door.entry(r.get(0)?).or_default().push(r.get(1)?);
        }
    }
    let mut known: Option<Known> = None;
    let now_s = time::fmt(now);
    for it in items.iter().take(500) {
        let cid = it.client_id.trim().to_string();
        if cid.is_empty() || cid.len() > 64 || !cid.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
            out.refused.push((cid, "This result has no proper id.".into()));
            continue;
        }
        let Some(door_voters) = at_door.get(&it.door) else {
            out.refused.push((cid, "That door is not on this list.".into()));
            continue;
        };
        if !RESULTS.iter().any(|r| r.0 == it.result) {
            out.refused.push((cid, "Pick what happened at the door.".into()));
            continue;
        }
        let voters: Vec<String> = if it.voter_ids.is_empty() {
            door_voters.clone()
        } else {
            let set: HashSet<&String> = door_voters.iter().collect();
            if !it.voter_ids.iter().all(|v| set.contains(v)) {
                out.refused.push((cid, "Someone in this result is not on this list.".into()));
                continue;
            }
            it.voter_ids.clone()
        };
        let already: i64 = db::one(tx, "SELECT COUNT(*) FROM fld_knocks WHERE client_id = ?1 AND list_id = ?2", params![cid, list_id])?;
        if already > 0 {
            out.already += 1;
            out.accepted.push(cid);
            continue;
        }
        let at = it
            .at
            .as_deref()
            .and_then(time::parse)
            .filter(|t| *t <= now + chrono::Duration::minutes(5) && *t >= now - chrono::Duration::days(30))
            .unwrap_or(now);
        let local = time::local_date(at, tz);
        let support = it.support.filter(|s| (1..=5).contains(s));
        let issues: Vec<String> = it.issues.iter().map(|s| clean_text(s, 40)).filter(|s| !s.is_empty()).take(10).collect();
        let notes = it.notes.as_deref().map(|n| clean_text(n, 1000)).filter(|n| !n.is_empty());
        let follow: Vec<String> = it.follow.iter().filter(|f| FOLLOWS.iter().any(|x| x.0 == f.as_str())).cloned().collect();
        let issues_json = serde_json::to_string(&issues)?;
        let follow_json = serde_json::to_string(&follow)?;
        for v in &voters {
            let kid = ids::new_id("knk");
            tx.execute(
                "INSERT OR IGNORE INTO fld_knocks (id, client_id, list_id, household_key, voter_ref, result, support, issues_json, notes, follow_json,
                   by_user, by_share, by_name, at, local_date, sample, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)",
                params![
                    kid, cid, list_id, it.door, v, it.result, support, issues_json, notes, follow_json, who.user_id, who.share_id, who.name,
                    time::fmt(at), local, sample as i64, now_s
                ],
            )?;
            // The person's timeline.
            let person = person_for(tx, v, &mut known, sample)?;
            let mut detail: Vec<String> = Vec::new();
            if let Some(s) = support {
                detail.push(format!("Support {s} of 5"));
            }
            if !issues.is_empty() {
                detail.push(format!("Cares about {}", issues.join(", ")));
            }
            if let Some(n) = &notes {
                detail.push(n.clone());
            }
            for f in &follow {
                detail.push(FOLLOWS.iter().find(|x| x.0 == f).map(|x| x.1).unwrap_or("").to_string());
            }
            tx.execute(
                "INSERT OR IGNORE INTO imp_events (id, row_key, batch_id, person_id, kind, at, local_date, result, direction, amount_cents, by_name, detail, sample, created_at)
                 VALUES (?1, ?2, 'field', ?3, 'door', ?4, ?5, ?6, NULL, NULL, ?7, ?8, ?9, ?10)",
                params![
                    ids::new_id("iev"),
                    format!("field|{cid}|{v}"),
                    person,
                    time::fmt(at),
                    local,
                    result_label(&it.result),
                    who.name,
                    (!detail.is_empty()).then(|| detail.join(". ")),
                    sample as i64,
                    now_s
                ],
            )?;
        }
        if !follow.is_empty() {
            let name: String = tx
                .query_row(
                    "SELECT TRIM(COALESCE(first_name, '') || ' ' || COALESCE(last_name, '')) FROM fld_voters WHERE id = ?1",
                    [&voters[0]],
                    |r| r.get(0),
                )
                .optional()?
                .unwrap_or_default();
            let address: String =
                tx.query_row("SELECT address FROM fld_list_doors WHERE list_id = ?1 AND household_key = ?2", params![list_id, it.door], |r| r.get(0)).optional()?.unwrap_or_default();
            for f in &follow {
                let what = match f.as_str() {
                    "volunteer" => "wants to volunteer",
                    "yard_sign" => "wants a yard sign",
                    _ => "wants to donate",
                };
                out.follow_ups.push((
                    format!("Follow up: {name} {what}"),
                    format!("From door knocking at {address} by {}.{}", who.name, notes.as_deref().map(|n| format!(" Notes: {n}")).unwrap_or_default()),
                    voters[0].clone(),
                ));
            }
        }
        out.new += 1;
        out.accepted.push(cid);
    }
    Ok(out)
}

/// The imports module's person for a voter (made the first time they are knocked, tied to a donor or contact by the
/// same matching as imports).
fn person_for(tx: &Transaction, voter_ref: &str, known: &mut Option<Known>, sample: bool) -> Result<String> {
    let row: (Option<String>, Option<String>, Option<String>, Option<String>, Option<String>, Option<String>, Option<String>) = tx.query_row(
        "SELECT person_id, first_name, last_name, zip, phone, donor_id, contact_id FROM fld_voters WHERE id = ?1",
        [voter_ref],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?)),
    )?;
    if let Some(p) = &row.0 {
        let exists: i64 = db::one(tx, "SELECT COUNT(*) FROM imp_people WHERE id = ?1", [p])?;
        if exists > 0 {
            return Ok(p.clone());
        }
    }
    if known.is_none() {
        *known = Some(Known::load(tx)?);
    }
    let keys = PersonKeys { van_id: None, email: None, phone: row.4.clone(), first: row.1.clone(), last: row.2.clone(), zip: row.3.clone() };
    let (pid, _) = ingest::resolve_person(tx, &keys, known.as_ref().expect("known"), sample)?;
    // The voter file's own link wins when the person had none.
    tx.execute(
        "UPDATE imp_people SET donor_id = COALESCE(donor_id, ?2), contact_id = COALESCE(contact_id, ?3) WHERE id = ?1",
        params![pid, row.5, row.6],
    )?;
    tx.execute("UPDATE fld_voters SET person_id = ?2 WHERE id = ?1", params![voter_ref, pid])?;
    Ok(pid)
}

/// After the results are in: to-dos for follow-ups, events, and the activity line.
pub async fn after_save(state: &AppState, list_id: &str, saved: &Saved, who: &Sender, actor: Option<&User>) -> Result<()> {
    for (title, notes, voter) in &saved.follow_ups {
        let _ = tasks::create(
            state,
            tasks::NewTask {
                title: title.clone(),
                notes: Some(notes.clone()),
                assignee_id: None,
                due_date: Some(time::local_date(time::now_utc() + chrono::Duration::days(2), time::tz(state))),
                ref_type: Some("field_voter".into()),
                ref_id: Some(voter.clone()),
                created_by: who.user_id.clone(),
            },
        )
        .await;
    }
    if saved.new > 0 {
        state.bus.publish("field.knock.new", json!({ "list_id": list_id, "n": saved.new }));
        state.bus.publish("imports.events.changed", json!({}));
        let first = who.name.split_whitespace().next().unwrap_or("A volunteer").to_string();
        let lid = list_id.to_string();
        let name: String = state
            .db
            .call(move |c| Ok(c.query_row("SELECT name FROM fld_lists WHERE id = ?1", [lid], |r| r.get(0)).optional()?.unwrap_or_default()))
            .await?;
        audit::log(
            state,
            actor,
            "field.knocks.saved",
            &format!("{first} recorded {} on {name}", if saved.new == 1 { "1 door".to_string() } else { format!("{} doors", saved.new) }),
            Some(("field_list", list_id)),
            json!({}),
        )
        .await?;
    }
    Ok(())
}

// ------------------------------------------------------------------------------------------------- share links

pub fn hash_token(t: &str) -> String {
    ids::sha256_hex(t)
}

/// The share for a token, if it is live: (share id, list id, name).
pub fn share_for(c: &Connection, token: &str, now: &str) -> Result<(String, String, String)> {
    if token.len() < 20 || token.len() > 100 || !token.chars().all(|ch| ch.is_ascii_alphanumeric() || ch == '-' || ch == '_') {
        return Err(not_found("walk list link"));
    }
    let r: Option<(String, String, String, String, Option<String>)> = c
        .query_row(
            "SELECT id, list_id, name, expires_at, revoked_at FROM fld_shares WHERE token_hash = ?1",
            [hash_token(token)],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
        )
        .optional()?;
    match r {
        Some((id, list, name, exp, None)) if exp.as_str() > now => Ok((id, list, name)),
        _ => Err(AppError::NotFound("This walk list link has expired or was turned off. Ask the campaign for a new one.".into())),
    }
}

async fn share_list(State(state): State<AppState>, Path(token): Path<String>) -> Result<Json<Value>> {
    let v = state
        .db
        .call(move |c| {
            let (sid, list, name) = share_for(c, &token, &time::now())?;
            c.execute("UPDATE fld_shares SET last_used_at = ?2 WHERE id = ?1", params![sid, time::now()])?;
            let mut p = list_payload(c, &list, true)?;
            p["volunteer"] = json!(name);
            p["share"] = json!(true);
            Ok(p)
        })
        .await?;
    Ok(Json(v))
}

#[derive(Deserialize)]
pub struct ResultsBody {
    pub results: Vec<ResultIn>,
}

async fn share_results(State(state): State<AppState>, Path(token): Path<String>, Json(b): Json<ResultsBody>) -> Result<Json<Value>> {
    let tz = time::tz(&state);
    let (saved, list, who) = state
        .db
        .tx(move |tx| {
            let (sid, list, name) = share_for(tx, &token, &time::now())?;
            let who = Sender { user_id: None, share_id: Some(sid), name };
            let saved = save_results(tx, &list, &b.results, &who, tz, time::now_utc(), false)?;
            Ok((saved, list, who))
        })
        .await?;
    after_save(&state, &list, &saved, &who, None).await?;
    Ok(Json(json!({ "accepted": saved.accepted, "new": saved.new, "already": saved.already, "refused": saved.refused })))
}
