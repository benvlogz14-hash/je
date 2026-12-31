//! What happened on each call: written down the moment it is tapped, so nothing is lost if the window closes.

use hq_core::prelude::*;

use crate::words::{self, OUTCOMES};

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Called {
    pub id: String,
    pub user_id: String,
    pub item_id: Option<String>,
    pub person_id: Option<String>,
    pub name: String,
    pub first_name: Option<String>,
    pub email: Option<String>,
    pub phone: Option<String>,
    pub typed: bool,
    pub outcome: String,
    pub amount_cents: Option<i64>,
    pub callback_date: Option<String>,
    pub note: Option<String>,
    pub personal: Option<String>,
    pub leave_alone: bool,
    pub why_none: Option<String>,
    pub written_at: Option<String>,
    pub sample: bool,
    pub at: String,
}

pub const COLS: &str = "id, user_id, item_id, person_id, name, first_name, email, phone, typed, outcome, amount_cents, callback_date, note, personal, leave_alone, why_none, written_at, sample, at";

pub fn called(r: &rusqlite::Row) -> rusqlite::Result<Called> {
    Ok(Called {
        id: r.get(0)?,
        user_id: r.get(1)?,
        item_id: r.get(2)?,
        person_id: r.get(3)?,
        name: r.get(4)?,
        first_name: r.get(5)?,
        email: r.get(6)?,
        phone: r.get(7)?,
        typed: r.get(8)?,
        outcome: r.get(9)?,
        amount_cents: r.get(10)?,
        callback_date: r.get(11)?,
        note: r.get(12)?,
        personal: r.get(13)?,
        leave_alone: r.get(14)?,
        why_none: r.get(15)?,
        written_at: r.get(16)?,
        sample: r.get(17)?,
        at: r.get(18)?,
    })
}

pub fn one(c: &Connection, id: &str, uid: &str) -> Result<Called> {
    c.query_row(&format!("SELECT {COLS} FROM fu_results WHERE id = ?1 AND user_id = ?2"), params![id, uid], called).optional()?.ok_or_else(|| not_found("call"))
}

pub fn clean(s: Option<&str>, max: usize) -> Option<String> {
    s.map(|s| s.trim().chars().filter(|c| !c.is_control() || *c == '\n').take(max).collect::<String>()).filter(|s| !s.trim().is_empty())
}

/// "Ana" from "Ana Ruiz"; nothing from an @name, a number or an initial.
pub fn first_of(name: &str) -> Option<String> {
    let w = name.split_whitespace().next()?.trim_matches(',');
    (w.chars().count() > 1 && w.chars().all(|c| c.is_alphabetic() || matches!(c, '-' | '\'' | '\u{2019}'))).then(|| w.to_string())
}

#[derive(Deserialize, Default, Clone)]
#[serde(default)]
pub struct New {
    pub person_id: Option<String>,
    pub name: Option<String>,
    pub outcome: String,
    pub amount_cents: Option<i64>,
    pub email: Option<String>,
    pub phone: Option<String>,
    /// "They said OK to texts": written on the contact, with where it came from.
    pub text_ok: bool,
    pub note: Option<String>,
    pub callback_date: Option<String>,
    /// "Asked us not to contact them": nothing goes to them again, from anywhere in the app.
    pub leave_alone: bool,
}

fn addresses(b: &New) -> Result<(Option<String>, Option<String>)> {
    let email = match clean(b.email.as_deref(), 254) {
        Some(e) => Some(hq_outreach::email_ok(&e).ok_or_else(|| invalid("That email does not look right. Check it, or leave it empty."))?),
        None => None,
    };
    let phone = match clean(b.phone.as_deref(), 40) {
        Some(p) => Some(hq_outreach::e164(&p).ok_or_else(|| invalid("That phone number does not look right. Check it, or leave it empty."))?),
        None => None,
    };
    Ok((email, phone))
}

/// The parts of a contact a call can change.
const TOUCHED: &[&str] = &["email", "phone", "sms_ok", "sms_ok_how", "no_sms_at", "no_sms_why", "no_email_at", "no_email_why"];

fn snapshot(c: &Connection, person: &str) -> Result<Value> {
    let mut v = db::row(c, &format!("SELECT {} FROM ppl_people WHERE id = ?1", TOUCHED.join(", ")), [person])?.unwrap_or(Value::Null);
    v["dnc"] = json!(c.query_row("SELECT COALESCE(d.do_not_contact, 0) FROM ppl_people p JOIN ab_donors d ON d.id = p.donor_id WHERE p.id = ?1", [person], |r| r.get::<_, i64>(0)).optional()?);
    Ok(v)
}

/// Puts the contact back as it was before the call, except for anything that changed again since.
fn put_back(c: &Connection, person: &str, at: &str, b: &Value) -> Result<()> {
    for s in b["stops"].as_array().into_iter().flatten() {
        let (Some(ch), Some(a)) = (s[0].as_str(), s[1].as_str()) else { continue };
        c.execute("DELETE FROM out_stops WHERE channel = ?1 AND address = ?2 AND why = 'Asked on a call'", [ch, a])?;
        let (col, k) = if ch == "sms" { ("phone", "sms") } else { ("email", "email") };
        c.execute(&format!("UPDATE ppl_people SET no_{k}_at = NULL, no_{k}_why = NULL WHERE {col} = ?1 AND id != ?2 AND no_{k}_why = 'Asked on a call' AND no_{k}_at >= ?3"), [a, person, at])?;
    }
    if b["new"] == true {
        let used: i64 = c.query_row(
            "SELECT (SELECT COUNT(*) FROM ppl_notes WHERE person_id = ?1) + (SELECT COUNT(*) FROM out_messages WHERE person_id = ?1) + (SELECT COUNT(*) FROM ppl_cards WHERE person_id = ?1)
                  + (SELECT COUNT(*) FROM ppl_tags WHERE person_id = ?1) + (SELECT COUNT(*) FROM ppl_list_people WHERE person_id = ?1) + (SELECT COUNT(*) FROM fu_results WHERE person_id = ?1)
                  + (SELECT COUNT(*) FROM ppl_people WHERE id = ?1 AND (donor_id IS NOT NULL OR contact_id IS NOT NULL OR merged_into IS NOT NULL))",
            [person],
            |r| r.get(0),
        )?;
        if used == 0 {
            c.execute("DELETE FROM ppl_people WHERE id = ?1", [person])?;
            return Ok(());
        }
    }
    let now = snapshot(c, person)?;
    for k in TOUCHED {
        if b["was"][k] != b["then"][k] && now[k] == b["then"][k] {
            let v = match &b["was"][k] {
                Value::String(s) => rusqlite::types::Value::Text(s.clone()),
                Value::Number(n) => rusqlite::types::Value::Integer(n.as_i64().unwrap_or(0)),
                _ => rusqlite::types::Value::Null,
            };
            c.execute(&format!("UPDATE ppl_people SET {k} = ?2 WHERE id = ?1"), params![person, v])?;
        }
    }
    if b["was"]["dnc"] == 0 && b["then"]["dnc"] == 1 {
        c.execute("UPDATE ab_donors SET do_not_contact = 0 WHERE id = (SELECT donor_id FROM ppl_people WHERE id = ?1)", [person])?;
    }
    Ok(())
}

/// `POST /api/followups/results`: one call, as tapped on the small panel beside ActBlue.
pub async fn log(state: &AppState, user: &User, b: New) -> Result<Value> {
    user.need(Perm::UseCallTime)?;
    let outcome = b.outcome.trim().to_string();
    if !OUTCOMES.contains(&outcome.as_str()) || outcome == "gave" {
        return Err(invalid("Please pick what happened on the call."));
    }
    let amount = match outcome.as_str() {
        "promised" => Some(b.amount_cents.filter(|a| (100..=100_000_000).contains(a)).ok_or_else(|| invalid("Please type how much they promised (at least $1)."))?),
        _ => None,
    };
    let back = match clean(b.callback_date.as_deref(), 10).filter(|_| outcome == "callback") {
        Some(d) => Some(words::callback_ok(&d, time::now_utc())?),
        None => None,
    };
    let (email, phone) = addresses(&b)?;
    let (name, note) = (clean(b.name.as_deref(), 120), clean(b.note.as_deref(), 600));
    let (uid, uname, o2, pid) = (user.id.clone(), user.name.clone(), outcome.clone(), clean(b.person_id.as_deref(), 60));
    let (text_ok, leave) = (b.text_ok, b.leave_alone && outcome == "declined");
    let sample = hq_outreach::provider::practice(state).await?;
    let (id, who) = state
        .db
        .tx(move |c| {
            let now = time::now();
            let found = match &pid {
                Some(p) => {
                    let ok: Option<String> = c.query_row("SELECT id FROM ppl_people WHERE id = ?1 AND merged_into IS NULL", [p], |r| r.get(0)).optional()?;
                    Some(ok.ok_or_else(|| not_found("contact"))?)
                }
                // Someone typed in who is already a contact: the same email, or the same phone and name.
                None => match (&email, &phone, &name) {
                    (Some(e), _, _) => c.query_row("SELECT id FROM ppl_people WHERE email = ?1 AND merged_into IS NULL AND kind = 'person' LIMIT 1", [e], |r| r.get(0)).optional()?,
                    (None, Some(p), Some(n)) => c.query_row("SELECT id FROM ppl_people WHERE phone = ?1 AND name = ?2 COLLATE NOCASE AND merged_into IS NULL LIMIT 1", [p, n], |r| r.get(0)).optional()?,
                    _ => None,
                },
            };
            let typed = email.is_some() || phone.is_some();
            let was = match &found {
                Some(p) => snapshot(c, p)?,
                None => Value::Null,
            };
            let mut stops: Vec<(&str, String)> = Vec::new();
            let person = match found {
                Some(p) => {
                    // What was typed fills an empty box; it never replaces an address the campaign already has.
                    c.execute("UPDATE ppl_people SET email = COALESCE(email, ?2), phone = COALESCE(phone, ?3), updated_at = ?4 WHERE id = ?1", params![p, email, phone, now])?;
                    Some(p)
                }
                None => match &name {
                    None => return Err(invalid("Who did you call? Type their name.")),
                    Some(n) if typed => {
                        let p = ids::new_id("ppl");
                        c.execute(
                            "INSERT INTO ppl_people (id, kind, name, first_name, email, phone, source, created_by, created_at, updated_at) VALUES (?1, 'person', ?2, ?3, ?4, ?5, 'manual', ?6, ?7, ?7)",
                            params![p, n, first_of(n), email, phone, uid, now],
                        )?;
                        Some(p)
                    }
                    Some(_) => None,
                },
            };
            let (mut full, mut first, mut mail, mut tel, mut donor) = (name.clone().unwrap_or_default(), None, email.clone(), phone.clone(), None);
            if let Some(p) = &person {
                let r: (String, Option<String>, Option<String>, Option<String>, Option<String>) =
                    c.query_row("SELECT name, first_name, email, phone, donor_id FROM ppl_people WHERE id = ?1", [p], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)))?;
                (full, first, donor) = (r.0, r.1, r.4);
                mail = mail.or(r.2);
                // The yes is about the number they were called on: another number than the contact's gets no texts.
                let same = phone.is_none() || phone == r.3;
                tel = tel.or(r.3);
                if text_ok && tel.is_some() && same {
                    // A yes on a call does not undo a STOP they texted: carriers keep that until they text START.
                    c.execute("UPDATE ppl_people SET sms_ok = 1, sms_ok_how = 'Said yes on a call' WHERE id = ?1 AND no_sms_at IS NULL AND sms_ok = 0", [p])?;
                }
            }
            let first = first.filter(|f| !f.trim().is_empty()).or_else(|| first_of(&full));
            if leave {
                for (ch, a) in [("email", &mail), ("sms", &tel)] {
                    if let Some(a) = a {
                        let had: i64 = c.query_row("SELECT COUNT(*) FROM out_stops WHERE channel = ?1 AND address = ?2", [ch, a.as_str()], |r| r.get(0))?;
                        if had == 0 {
                            stops.push((ch, a.clone()));
                        }
                        hq_outreach::hooks::stop(c, ch, a, "Asked on a call")?;
                    }
                }
                if let Some(p) = &person {
                    c.execute("UPDATE ppl_people SET no_sms_at = COALESCE(no_sms_at, ?2), no_email_at = COALESCE(no_email_at, ?2), no_sms_why = 'Asked on a call', no_email_why = 'Asked on a call' WHERE id = ?1", params![p, now])?;
                }
                if let Some(d) = &donor {
                    c.execute("UPDATE ab_donors SET do_not_contact = 1 WHERE id = ?1", [d])?;
                }
            }
            let id = ids::new_id("fur");
            let pledge = match amount {
                Some(a) => {
                    let p = ids::new_id("plg");
                    c.execute(
                        "INSERT INTO fr_pledges (id, donor_id, name, amount_cents, pledged_at, status, source, notes, created_by, created_at) VALUES (?1, ?2, ?3, ?4, ?5, 'open', ?6, ?7, ?8, ?5)",
                        params![p, donor, full, a, now, format!("followup:{id}"), note, uid],
                    )?;
                    Some(p)
                }
                None => None,
            };
            let line = {
                let what = match (o2.as_str(), amount) {
                    ("promised", Some(a)) => format!("Call: promised {}.", words::dollars(a)),
                    ("voicemail", _) => "Call: left a voicemail.".into(),
                    ("callback", _) => match &back { Some(d) => format!("Call: asked for a call back on {d}."), None => "Call: asked for a call back.".into() },
                    ("declined", _) if leave => "Call: said no, and asked not to be contacted.".into(),
                    ("declined", _) => "Call: said no.".into(),
                    _ => "Call: talked.".to_string(),
                };
                match &note { Some(n) => format!("{what} {n}"), None => what }
            };
            let note_id = match &person {
                Some(p) => {
                    let n = ids::new_id("pnt");
                    c.execute("INSERT INTO ppl_notes (id, person_id, body, by_id, by_name, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)", params![n, p, line, uid, uname, now])?;
                    Some(n)
                }
                None => None,
            };
            let before = match &person {
                Some(p) => Some(json!({ "new": was.is_null(), "was": was, "then": snapshot(c, p)?, "stops": stops }).to_string()),
                None => None,
            };
            c.execute(
                "INSERT INTO fu_results (id, user_id, person_id, name, first_name, email, phone, typed, outcome, amount_cents, callback_date, note, leave_alone, pledge_id, note_id, sample, at, before)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)",
                params![id, uid, person, full, first, mail, tel, typed, o2, amount, back, note, leave, pledge, note_id, sample, now, before],
            )?;
            Ok((id, (full, back)))
        })
        .await?;
    if outcome == "callback" {
        let t = tasks::create(
            state,
            tasks::NewTask { title: format!("Call {} back", who.0), assignee_id: Some(user.id.clone()), due_date: who.1.clone(), ref_type: Some("followup".into()), ref_id: Some(id.clone()), created_by: Some(user.id.clone()), ..Default::default() },
        )
        .await?;
        let i = id.clone();
        state.db.call(move |c| Ok(c.execute("UPDATE fu_results SET task_id = ?2 WHERE id = ?1", [&i, &t])?)).await?;
    }
    if outcome == "promised" {
        state.bus.publish("fundraising.pledge.changed", json!({ "id": id }));
    }
    changed(state, &user.id);
    Ok(json!({ "id": id, "name": who.0 }))
}

/// Takes back a call tapped by mistake: its promise, to-do and note go too. Not once a message about it has gone.
pub async fn undo(state: &AppState, user: &User, id: &str) -> Result<()> {
    user.need(Perm::UseCallTime)?;
    let (i, uid) = (id.to_string(), user.id.clone());
    let task: Option<String> = state
        .db
        .tx(move |c| {
            let r = one(c, &i, &uid)?;
            let gone: i64 = c.query_row("SELECT COUNT(*) FROM fu_drafts WHERE result_id = ?1 AND status IN ('sending', 'sent', 'check')", [&i], |r| r.get(0))?;
            if gone > 0 {
                return Err(invalid("A message about this call has already gone, so it stays."));
            }
            if r.item_id.is_some() {
                return Err(invalid("This one came from a call list. Change it there."));
            }
            let (pledge, task, note, before): (Option<String>, Option<String>, Option<String>, Option<String>) =
                c.query_row("SELECT pledge_id, task_id, note_id, before FROM fu_results WHERE id = ?1", [&i], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?;
            c.execute("UPDATE fr_pledges SET status = 'cancelled' WHERE id = ?1 AND status = 'open'", [&pledge])?;
            c.execute("DELETE FROM ppl_notes WHERE id = ?1", [&note])?;
            c.execute("DELETE FROM tasks WHERE id = ?1 AND status != 'done'", [&task])?;
            c.execute("DELETE FROM fu_results WHERE id = ?1", [&i])?;
            if let (Some(p), Some(b)) = (&r.person_id, before.and_then(|b| serde_json::from_str::<Value>(&b).ok())) {
                put_back(c, p, &r.at, &b)?;
            }
            Ok(task)
        })
        .await?;
    if let Some(t) = task {
        state.bus.publish("team.task.changed", json!({ "id": t }));
    }
    state.bus.publish("fundraising.pledge.changed", json!({}));
    changed(state, &user.id);
    Ok(())
}

#[derive(Deserialize, Default)]
#[serde(default)]
pub struct Fix {
    pub email: Option<String>,
    pub phone: Option<String>,
    pub text_ok: bool,
}

/// Adds the address that was missing, on the call and on the contact, so a message can be written after all.
pub async fn fix(state: &AppState, user: &User, id: &str, f: Fix) -> Result<()> {
    user.need(Perm::UseCallTime)?;
    let (email, phone) = addresses(&New { email: f.email, phone: f.phone, ..Default::default() })?;
    if email.is_none() && phone.is_none() && !f.text_ok {
        return Err(invalid("Please type their email or phone number."));
    }
    let (i, uid) = (id.to_string(), user.id.clone());
    state
        .db
        .tx(move |c| {
            let r = one(c, &i, &uid)?;
            if r.leave_alone {
                return Err(invalid("They asked not to be contacted."));
            }
            let now = time::now();
            let person = match &r.person_id {
                Some(p) => p.clone(),
                None => {
                    let known: Option<String> = match &email {
                        Some(e) => c.query_row("SELECT id FROM ppl_people WHERE email = ?1 AND merged_into IS NULL AND kind = 'person' LIMIT 1", [e], |r| r.get(0)).optional()?,
                        None => None,
                    };
                    match known {
                        Some(p) => p,
                        None => {
                            let p = ids::new_id("ppl");
                            c.execute("INSERT INTO ppl_people (id, kind, name, first_name, source, created_by, created_at, updated_at) VALUES (?1, 'person', ?2, ?3, 'manual', ?4, ?5, ?5)", params![p, r.name, r.first_name, uid, now])?;
                            p
                        }
                    }
                }
            };
            c.execute("UPDATE ppl_people SET email = COALESCE(email, ?2), phone = COALESCE(phone, ?3), updated_at = ?4 WHERE id = ?1", params![person, email, phone, now])?;
            if f.text_ok {
                c.execute("UPDATE ppl_people SET sms_ok = 1, sms_ok_how = 'Said yes on a call' WHERE id = ?1 AND no_sms_at IS NULL AND sms_ok = 0 AND (?2 IS NULL OR phone = ?2)", params![person, phone])?;
            }
            c.execute(
                "UPDATE fu_results SET person_id = ?2, email = COALESCE(?3, email), phone = COALESCE(?4, phone), typed = 1, why_none = NULL, written_at = NULL WHERE id = ?1",
                params![i, person, email, phone],
            )?;
            Ok(())
        })
        .await?;
    changed(state, &user.id);
    Ok(())
}

/// The answers on a call list that a message can follow.
const LISTED: &str = "'pledged', 'left_message', 'reached', 'declined', 'gave'";

fn outcome_of(status: &str, back: bool) -> &'static str {
    match status {
        "pledged" => "promised",
        "left_message" => "voicemail",
        "declined" => "declined",
        "gave" => "gave",
        _ if back => "callback",
        _ => "talked",
    }
}

/// Keeps the messages true to the call lists: when an answer there was taken back, changed, or someone else called
/// since, what was written about the old answer goes, unless it was already sent. Run in the same step as every send.
pub fn settle(c: &Connection) -> Result<()> {
    let gone = "SELECT 1 FROM fu_drafts d WHERE d.result_id = r.id AND d.status IN ('sending', 'sent', 'check')";
    let rows = db::rows(
        c,
        &format!(
            "SELECT r.id, r.outcome, r.amount_cents, r.note, i.status, i.pledged_cents, i.notes, i.follow_up_date, EXISTS ({gone}) AS gone,
                    EXISTS (SELECT 1 FROM fu_drafts d WHERE d.result_id = r.id AND d.edited = 1) AS edited,
                    i.id IS NOT NULL AND i.called_by = r.user_id AND i.status IN ({LISTED}) AS there
             FROM fu_results r LEFT JOIN fr_call_items i ON i.id = r.item_id
             WHERE r.item_id IS NOT NULL AND (r.written_at IS NULL OR EXISTS (SELECT 1 FROM fu_drafts d WHERE d.result_id = r.id AND d.status IN ('writing', 'waiting', 'queued', 'failed', 'skipped')) OR NOT EXISTS ({gone}))"
        ),
        [],
    )?;
    for r in rows {
        let s = |k: &str| r[k].as_str().map(str::to_string).filter(|x| !x.trim().is_empty());
        let yes = |k: &str| r[k].as_i64() == Some(1);
        let Some(id) = s("id") else { continue };
        let (back, note) = (s("follow_up_date"), s("notes"));
        let outcome = outcome_of(r["status"].as_str().unwrap_or(""), back.is_some());
        let amount = r["pledged_cents"].as_i64().filter(|_| outcome == "promised");
        // A gift that came in before the thank-you went: the words already say so.
        let had = r["outcome"].as_str().unwrap_or("");
        let thanked = had == "gave" && outcome == "promised";
        let same = thanked || (had == outcome && r["amount_cents"].as_i64().filter(|_| outcome == "promised") == amount);
        if yes("there") && same {
            if note != s("note") {
                // A new note is a reason to look, never a reason to lose words someone changed by hand.
                c.execute("UPDATE fu_results SET note = ?2 WHERE id = ?1", params![id, note])?;
                if !yes("edited") && !yes("gone") {
                    c.execute("DELETE FROM fu_drafts WHERE result_id = ?1", [&id])?;
                    c.execute("UPDATE fu_results SET personal = NULL, why_none = NULL, written_at = NULL WHERE id = ?1", [&id])?;
                } else {
                    c.execute("UPDATE fu_drafts SET status = 'waiting', auto = 0, send_at = NULL WHERE result_id = ?1 AND status = 'queued' AND auto = 1", [&id])?;
                }
            }
            continue;
        }
        c.execute("DELETE FROM fu_drafts WHERE result_id = ?1 AND status IN ('writing', 'waiting', 'queued', 'failed', 'skipped')", [&id])?;
        if yes("gone") {
            continue;
        }
        if yes("there") {
            c.execute(
                "UPDATE fu_results SET outcome = ?2, amount_cents = ?3, callback_date = ?4, note = ?5, personal = NULL, why_none = NULL, written_at = NULL WHERE id = ?1",
                params![id, outcome, amount, back, note],
            )?;
        } else {
            c.execute("DELETE FROM fu_results WHERE id = ?1", [&id])?;
        }
    }
    Ok(())
}

/// Calls this person logged on the app's own call lists in the last day and a half count too.
pub fn from_lists(c: &Connection, uid: &str, sample: bool) -> Result<()> {
    settle(c)?;
    let since = time::fmt(time::now_utc() - hq_core::chrono::Duration::hours(36));
    let items = db::rows(
        c,
        &format!(
            "SELECT i.id, i.name, i.email, i.phone, i.status, i.pledged_cents, i.notes, i.follow_up_date, i.called_at, p.id AS person_id, p.first_name, p.email AS p_email, p.phone AS p_phone
             FROM fr_call_items i LEFT JOIN ppl_people p ON p.donor_id = i.donor_id AND i.donor_id IS NOT NULL AND p.merged_into IS NULL
             WHERE i.called_by = ?1 AND i.called_at > ?2 AND i.status IN ({LISTED}) AND NOT EXISTS (SELECT 1 FROM fu_results r WHERE r.item_id = i.id AND r.user_id = ?1)"
        ),
        params![uid, since],
    )?;
    for i in items {
        let s = |k: &str| i[k].as_str().map(str::to_string).filter(|x| !x.trim().is_empty());
        let (Some(id), Some(name)) = (s("id"), s("name")) else { continue };
        let back = s("follow_up_date");
        let outcome = outcome_of(i["status"].as_str().unwrap_or(""), back.is_some());
        let amount = i["pledged_cents"].as_i64().filter(|_| outcome == "promised");
        let email = s("p_email").or_else(|| s("email")).and_then(|e| hq_outreach::email_ok(&e));
        let phone = s("p_phone").or_else(|| s("phone")).and_then(|p| hq_outreach::e164(&p));
        let first = s("first_name").or_else(|| first_of(&name));
        c.execute(
            "INSERT INTO fu_results (id, user_id, item_id, person_id, name, first_name, email, phone, outcome, amount_cents, callback_date, note, sample, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)",
            params![ids::new_id("fur"), uid, id, s("person_id"), name, first, email, phone, outcome, amount, back, s("notes"), sample, s("called_at").unwrap_or_else(time::now)],
        )?;
    }
    Ok(())
}

pub fn changed(state: &AppState, uid: &str) {
    state.bus.publish("followups.changed", json!({ "user_id": uid }));
}
