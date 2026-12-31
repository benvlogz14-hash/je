//! Writing the messages after a call time, and sending the ones a person (or a switched-on automation) said yes to.

use std::collections::HashMap;

use hq_core::chrono::Duration as CDuration;
use hq_core::notify::{Notice, To};
use hq_core::prelude::*;
use hq_core::services::{AiMessage, AiRequest, AiTier};

use crate::results::{self, changed, Called, COLS};
use crate::words::{self, Facts, Settings};

/// How long an automatic message waits, so it can still be stopped.
pub const AUTO_WAIT_MIN: i64 = 10;
/// The moment after "Send all" in which Stop still works.
const UNDO_SECS: i64 = 6;
/// Calls nobody pressed Done on are written up after this long.
const LEFT_MIN: i64 = 90;

/// Everything the words need that is the same for each person.
struct Base {
    settings: Settings,
    me_email: String,
    me_text: String,
    donate: String,
    paid: String,
    texting: bool,
    ai: bool,
    sample: bool,
}

async fn base(state: &AppState, user: &User) -> Result<Base> {
    let camp = Campaign::load(state).await?;
    let me_text = if user.role == Role::Candidate || camp.name.trim().is_empty() { user.name.clone() } else { format!("{} with {}", user.name, camp.name.trim()) };
    let sample = hq_outreach::provider::practice(state).await?;
    Ok(Base {
        settings: Settings::load(state).await?,
        me_email: user.name.clone(),
        me_text,
        donate: camp.donate_url.clone(),
        paid: hq_outreach::blasts::paid(&camp),
        texting: sample || hq_outreach::provider::Texter::load(state).await?.is_some(),
        ai: state.services.ai().is_some(),
        sample,
    })
}

fn facts(b: &Base, r: &Called, channel: &str) -> Facts {
    Facts {
        first_name: r.first_name.clone().unwrap_or_default(),
        amount_cents: r.amount_cents,
        callback_date: r.callback_date.clone(),
        personal: r.personal.clone().unwrap_or_default(),
        link: if r.outcome == "promised" { words::donate_link(&b.donate, r.amount_cents) } else { String::new() },
        me: if channel == "email" { b.me_email.clone() } else { b.me_text.clone() },
        paid: b.paid.clone(),
    }
}

/// `(email, text)`: which of the two may be used for this person right now, and why not.
fn ways(c: &Connection, r: &Called) -> Result<(Option<String>, Option<String>, String)> {
    let stopped = |ch: &str, a: &str| -> Result<bool> { Ok(c.query_row("SELECT COUNT(*) FROM out_stops WHERE channel = ?1 AND address = ?2", [ch, a], |r| r.get::<_, i64>(0))? > 0) };
    let p: Option<(bool, bool, bool, bool, Option<String>)> = match &r.person_id {
        Some(p) => c
            .query_row(
                "SELECT p.no_email_at IS NOT NULL, p.no_sms_at IS NOT NULL, p.sms_ok = 1 AND COALESCE(p.line_type, '') NOT IN ('landline', 'tollfree'), COALESCE(d.do_not_contact, 0) = 1, p.phone
                 FROM ppl_people p LEFT JOIN ab_donors d ON d.id = p.donor_id WHERE p.id = ?1",
                [p],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
            )
            .optional()?,
        None => None,
    };
    let (no_mail, no_text, text_ok, alone, tel) = p.unwrap_or_default();
    if alone || r.leave_alone {
        return Ok((None, None, "They asked not to be contacted.".into()));
    }
    let email = match &r.email {
        Some(e) if !no_mail && !stopped("email", e)? => Some(e.clone()),
        _ => None,
    };
    // Texts go to the number on the contact, the one their yes belongs to, never to another one typed on a call.
    let phone = match &tel {
        Some(p) if text_ok && !no_text && !stopped("sms", p)? => Some(p.clone()),
        _ => None,
    };
    let why = match (&r.email, &r.phone) {
        (Some(_), _) if email.is_none() => "They asked for no more emails.",
        (None, Some(_)) if no_text => "They asked for no more texts, and there is no email for them.",
        (None, Some(_)) => "There is no email for them, and they have not said OK to texts.",
        _ => "There is no email or phone number for them.",
    };
    Ok((email, phone, why.into()))
}

/// Why this one is not ordinary, so a person looks at it even when its kind goes by itself.
fn hold(c: &Connection, b: &Base, r: &Called, address: &str) -> Result<Option<String>> {
    if r.note.is_some() {
        return Ok(Some("You wrote a note about this call.".into()));
    }
    if r.amount_cents.is_some_and(|a| a >= b.settings.look_over_cents) {
        return Ok(Some("It is a big promise.".into()));
    }
    if r.typed {
        return Ok(Some("The address was typed in by hand.".into()));
    }
    if r.first_name.is_none() {
        return Ok(Some("We are not sure of their first name.".into()));
    }
    if r.outcome == "promised" && b.donate.trim().is_empty() {
        return Ok(Some("There is no donate link yet.".into()));
    }
    let since = time::fmt(time::now_utc() - CDuration::days(3));
    let n: i64 = c.query_row("SELECT COUNT(*) FROM fu_drafts WHERE address = ?1 AND result_id != ?2 AND status IN ('sent', 'check', 'sending') AND started_at > ?3", params![address, r.id, since], |r| r.get(0))?;
    Ok((n > 0).then(|| "You wrote to them in the last few days.".into()))
}

/// Writes every message that is not written yet. Returns how many are there now. The result ids that wait for a line
/// from Claude come back too.
fn write_all(c: &Connection, b: &Base, uid: &str) -> Result<(usize, Vec<String>)> {
    results::from_lists(c, uid, b.sample)?;
    let todo: Vec<Called> = {
        let mut st = c.prepare(&format!("SELECT {COLS} FROM fu_results WHERE user_id = ?1 AND written_at IS NULL ORDER BY at, id"))?;
        let v = st.query_map([uid], results::called)?.collect::<rusqlite::Result<_>>()?;
        v
    };
    let now = time::now();
    let (mut made, mut lines) = (0, Vec::new());
    for r in &todo {
        let k = b.settings.kind(&r.outcome);
        let (email, phone, why) = ways(c, r)?;
        // Two calls to one person: the newest one is what the message is about.
        c.execute(
            "DELETE FROM fu_drafts WHERE status IN ('writing', 'waiting', 'queued', 'failed') AND user_id = ?1 AND result_id IN (SELECT id FROM fu_results WHERE id != ?2 AND at <= ?3 AND ((person_id IS NOT NULL AND person_id = ?4) OR (email IS NOT NULL AND email = ?5)))",
            params![uid, r.id, r.at, r.person_id, r.email],
        )?;
        c.execute("DELETE FROM fu_drafts WHERE result_id = ?1 AND status IN ('writing', 'waiting', 'queued', 'failed', 'skipped')", [&r.id])?;
        let mut use_ways: Vec<(&str, String)> = Vec::new();
        let mut none = why;
        if !k.on {
            none = "Your team does not write after this kind of call.".into();
        } else {
            let phone = phone.filter(|_| b.texting);
            if r.phone.is_some() && email.is_none() && phone.is_none() && !b.texting {
                none = "There is no email for them, and texting is not connected yet.".into();
            }
            match (k.via.as_str(), email, phone) {
                ("both", e, p) => {
                    use_ways.extend(e.map(|e| ("email", e)));
                    use_ways.extend(p.map(|p| ("sms", p)));
                }
                ("text", _, Some(p)) | (_, None, Some(p)) => use_ways.push(("sms", p)),
                (_, Some(e), _) => use_ways.push(("email", e)),
                _ => {}
            }
        }
        let line = b.ai && r.note.is_some() && r.personal.is_none() && !use_ways.is_empty();
        for (ch, to) in &use_ways {
            let (subject, body) = words::message(k, &facts(b, r, ch), ch);
            let held = hold(c, b, r, to)?;
            let auto = k.auto && held.is_none();
            let (status, send_at) = if line {
                ("writing", None)
            } else if auto {
                ("queued", Some(time::fmt(time::now_utc() + CDuration::minutes(AUTO_WAIT_MIN))))
            } else {
                ("waiting", None)
            };
            c.execute(
                "INSERT INTO fu_drafts (id, result_id, user_id, channel, address, subject, body, status, hold, auto, practice, send_at, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?13)",
                params![ids::new_id("fud"), r.id, uid, ch, to, subject, body, status, held.filter(|_| k.auto), auto, b.sample, send_at, now],
            )?;
            made += 1;
        }
        if line {
            lines.push(r.id.clone());
        }
        c.execute("UPDATE fu_results SET written_at = ?2, why_none = ?3 WHERE id = ?1", params![r.id, now, use_ways.is_empty().then_some(none)])?;
    }
    Ok((made, lines))
}

/// "I'm done": writes the messages for this person's calls.
pub async fn write(state: &AppState, user: &User) -> Result<usize> {
    let b = base(state, user).await?;
    write_with(state, user, b).await
}

/// The sample's own messages: Claude is never asked about made-up people nobody has looked at.
pub(crate) async fn write_sample(state: &AppState, user: &User) -> Result<usize> {
    let mut b = base(state, user).await?;
    b.ai = false;
    write_with(state, user, b).await
}

async fn write_with(state: &AppState, user: &User, b: Base) -> Result<usize> {
    user.need(Perm::UseCallTime)?;
    let uid = user.id.clone();
    let (made, lines) = state.db.tx(move |c| write_all(c, &b, &uid)).await?;
    for id in lines {
        state.jobs.enqueue("followups.line", json!({ "id": id, "user_id": user.id })).await?;
    }
    changed(state, &user.id);
    Ok(made)
}

/// One warm line from the caller's note, by Claude, into the messages nobody has touched yet. Whatever goes wrong, the
/// messages are ready without it.
pub async fn line(state: &AppState, rid: &str, user: &User) -> Result<()> {
    let (i, uid) = (rid.to_string(), user.id.clone());
    let Ok(r) = state.db.call(move |c| results::one(c, &i, &uid)).await else { return Ok(()) };
    let note = r.note.clone().unwrap_or_default();
    let mut personal = None;
    if let (Some(ai), false) = (state.services.ai(), note.is_empty()) {
        let ask = ai.ask(
            state,
            AiRequest {
                feature: "followup".into(),
                system: words::PERSONAL_SYSTEM.into(),
                messages: vec![AiMessage { role: "user".into(), text: format!("The caller's note:\n<note>\n{note}\n</note>") }],
                max_tokens: 120,
                tier: AiTier::Fast,
                user_id: Some(user.id.clone()),
                ..Default::default()
            },
        );
        match tokio::time::timeout(Duration::from_secs(30), ask).await {
            Ok(Ok(a)) => personal = words::personal_ok(&a.text, &note),
            Ok(Err(e)) => tracing::info!(error = %e.reason(), "a follow-up was written without Claude"),
            Err(_) => tracing::info!("Claude took too long on a follow-up"),
        }
    }
    let b = base(state, user).await?;
    let r = Called { personal: personal.clone(), ..r };
    state
        .db
        .tx(move |c| {
            c.execute("UPDATE fu_results SET personal = ?2 WHERE id = ?1", params![r.id, personal])?;
            for ch in ["email", "sms"] {
                let (subject, body) = words::message(b.settings.kind(&r.outcome), &facts(&b, &r, ch), ch);
                c.execute(
                    "UPDATE fu_drafts SET subject = ?3, body = ?4, status = 'waiting', updated_at = ?5 WHERE result_id = ?1 AND channel = ?2 AND status = 'writing'",
                    params![r.id, ch, subject, body, time::now()],
                )?;
            }
            Ok(())
        })
        .await?;
    changed(state, &user.id);
    Ok(())
}

/// The mailbox a person's follow-ups go from: the one they picked, else the first of theirs that can send.
pub async fn mailbox(state: &AppState, uid: &str) -> Result<std::result::Result<hq_mail::sync::Account, String>> {
    let all = hq_mail::sync::accounts(state, uid).await?;
    let pick: Option<String> = state.settings.get(&format!("followups.from.{uid}")).await?;
    let mut why = "Connect your email first, so these can go from you.".to_string();
    let mut fine = Vec::new();
    for a in all {
        match hq_mail::send::can_send(&a) {
            Ok(()) if a.status != "error" => fine.push(a),
            Ok(()) => why = "Your email needs to be connected again before these can go.".into(),
            Err(e) => why = e.to_string(),
        }
    }
    let at = pick.and_then(|p| fine.iter().position(|a| a.user_id == p)).unwrap_or(0);
    Ok(if fine.is_empty() { Err(why) } else { Ok(fine.swap_remove(at)) })
}

#[derive(Deserialize)]
pub struct SendThese {
    /// The messages as they were on screen: `{ id, seen }`, `seen` being their `rev`.
    pub items: Vec<Seen>,
}

#[derive(Deserialize)]
pub struct Seen {
    pub id: String,
    pub seen: i64,
}

/// "Send all": lines them up. They start going a few seconds later, and Stop takes back what has not gone.
pub async fn send(state: &AppState, user: &User, b: SendThese) -> Result<Value> {
    user.need(Perm::UseCallTime)?;
    if b.items.is_empty() || b.items.len() > 500 {
        return Err(invalid("There is nothing to send."));
    }
    let (uid, sample) = (user.id.clone(), hq_outreach::provider::practice(state).await?);
    let no_box = if sample { None } else { mailbox(state, &user.id).await?.err() };
    let at = time::fmt(time::now_utc() + CDuration::seconds(UNDO_SECS));
    let (n, moved) = state
        .db
        .tx(move |c| {
            let (mut n, mut moved) = (0, 0);
            let mine: i64 = c.query_row("SELECT COUNT(*) FROM fu_drafts WHERE user_id = ?1 AND id IN (SELECT value FROM json_each(?2))", params![uid, json!(b.items.iter().map(|i| &i.id).collect::<Vec<_>>()).to_string()], |r| r.get(0))?;
            if mine == 0 {
                return Err(not_found("message"));
            }
            results::settle(c)?;
            for i in &b.items {
                let ch: Option<String> = c.query_row("SELECT channel FROM fu_drafts WHERE id = ?1 AND user_id = ?2", [&i.id, &uid], |r| r.get(0)).optional()?;
                match (ch.as_deref(), &no_box) {
                    // The call it was about was changed or taken back since.
                    (None, _) => {
                        moved += 1;
                        continue;
                    }
                    (Some("email"), Some(why)) => return Err(invalid(why.clone())),
                    _ => {}
                }
                // Only the words the person was looking at.
                let done = c.execute(
                    "UPDATE fu_drafts SET status = 'queued', auto = 0, error = NULL, send_at = ?4, updated_at = ?5 WHERE id = ?1 AND user_id = ?2 AND rev = ?3 AND status IN ('waiting', 'failed', 'check')",
                    params![i.id, uid, i.seen, at, time::now()],
                )?;
                if done == 1 { n += 1 } else { moved += 1 }
            }
            Ok((n, moved))
        })
        .await?;
    if n > 0 {
        state.jobs.enqueue_at("followups.go", json!({}), time::now_utc() + CDuration::seconds(UNDO_SECS)).await?;
        audit::log(state, Some(user), "followups.send", &format!("{} pressed Send on {}", user.first_name(), count(n, "call follow-up")), None, json!({ "n": n })).await?;
    }
    changed(state, &user.id);
    Ok(json!({ "sending": n, "changed": moved }))
}

/// Takes back everything of this person's that has not gone yet.
pub async fn stop(state: &AppState, user: &User) -> Result<usize> {
    let uid = user.id.clone();
    let n = state
        .db
        .call(move |c| Ok(c.execute("UPDATE fu_drafts SET status = 'waiting', auto = 0, send_at = NULL, updated_at = ?2 WHERE user_id = ?1 AND status = 'queued'", [&uid, &time::now()])?))
        .await?;
    changed(state, &user.id);
    Ok(n)
}

pub fn count(n: usize, what: &str) -> String {
    if n == 1 { format!("1 {what}") } else { format!("{n} {what}s") }
}

enum End {
    Sent,
    /// Nothing went: try again at this time.
    Later(String),
    Failed(String),
    /// It may have gone.
    Unsure(String),
    /// Not to be sent as it is: back to the person.
    Look(String),
}

/// Sends what is due, one at a time. Safe to run twice at once: each message is claimed before it goes.
pub async fn go(state: &AppState) -> Result<()> {
    let mut by_user: HashMap<String, (usize, usize)> = HashMap::new();
    for _ in 0..200 {
        let row = state
            .db
            .tx(|c| {
                let now = time::now();
                results::settle(c)?;
                let d = db::row(
                    c,
                    "SELECT id, user_id, result_id, channel, address, subject, body, auto, edited FROM fu_drafts WHERE status = 'queued' AND send_at <= ?1 ORDER BY send_at, created_at, id LIMIT 1",
                    [&now],
                )?;
                if let Some(d) = &d {
                    c.execute("UPDATE fu_drafts SET status = 'sending', started_at = ?2 WHERE id = ?1", [d["id"].as_str().unwrap_or(""), now.as_str()])?;
                }
                Ok(d)
            })
            .await?;
        let Some(d) = row else { break };
        let s = |k: &str| d[k].as_str().unwrap_or("").to_string();
        let end = match deliver(state, &d).await {
            Ok(e) => e,
            Err(e) => sorted(e),
        };
        let (st, err, at) = match &end {
            End::Sent => ("sent", None, None),
            End::Later(at) => ("queued", None, Some(at.clone())),
            End::Failed(e) => ("failed", Some(e.clone()), None),
            End::Unsure(e) => ("check", Some(e.clone()), None),
            End::Look(e) => ("waiting", Some(e.clone()), None),
        };
        let id = s("id");
        state
            .db
            .call(move |c| {
                let now = time::now();
                c.execute(
                    "UPDATE fu_drafts SET status = ?2, error = ?3, send_at = COALESCE(?4, send_at), sent_at = CASE WHEN ?2 = 'sent' THEN ?5 END, updated_at = ?5 WHERE id = ?1",
                    params![id, st, err, at, now],
                )?;
                Ok(())
            })
            .await?;
        if d["auto"].as_i64() == Some(1) {
            let t = by_user.entry(s("user_id")).or_default();
            match end {
                End::Sent => t.0 += 1,
                End::Later(_) => {}
                _ => t.1 += 1,
            }
        }
        changed(state, &s("user_id"));
    }
    for (uid, (sent, not)) in by_user {
        if sent + not == 0 {
            continue;
        }
        let title = if not == 0 { format!("{} went out after your calls", count(sent, "message")) } else { format!("{} after your calls did not go", count(not, "message")) };
        let mut n = Notice::new(To::User(uid), if not == 0 { "automation" } else { "problem" }, &title);
        n.body = (not > 0).then(|| "Open Follow-ups to see why.".into());
        n.route = Some("/followups".into());
        notify::send(state, n).await?;
    }
    Ok(())
}

/// What an error says about whether anything went out.
fn sorted(e: AppError) -> End {
    let t = match &e {
        AppError::Internal(_) => {
            tracing::warn!(error = %e.reason(), "a follow-up was not sent");
            return End::Unsure("Something went wrong while this was going. Check your Sent mail before you send it again.".into());
        }
        AppError::TooMany(_) => return End::Later(time::fmt(time::now_utc() + CDuration::minutes(15))),
        _ => e.to_string(),
    };
    if t.contains("before you try again") || t.contains("may or may not") { End::Unsure(t) } else { End::Failed(t) }
}

async fn deliver(state: &AppState, d: &Value) -> Result<End> {
    let s = |k: &str| d[k].as_str().unwrap_or("").to_string();
    let Some(user) = crate::load_user(state, &s("user_id")).await? else { return Ok(End::Failed("This person can't sign in any more.".into())) };
    if !user.can(Perm::UseCallTime) {
        return Ok(End::Failed("This person can't use call time any more.".into()));
    }
    let auto = d["auto"].as_i64() == Some(1);
    let (rid, uid, ch, address) = (s("result_id"), user.id.clone(), s("channel"), s("address"));
    let (c2, a2) = (ch.clone(), address.clone());
    let (r, open, gave) = state
        .db
        .call(move |c| {
            let r = results::one(c, &rid, &uid)?;
            let (email, phone, _) = ways(c, &r)?;
            let open = if c2 == "email" { email.as_deref() == Some(&a2) } else { phone.as_deref() == Some(&a2) };
            // A thank-you with a donate link reads badly to someone whose gift already came.
            let gave: i64 = c.query_row(
                "SELECT COUNT(*) FROM ab_contributions x JOIN ppl_people p ON p.donor_id = x.donor_id WHERE p.id = ?1 AND x.paid_at >= ?2 AND x.status = 'paid'",
                params![r.person_id, r.at],
                |r| r.get(0),
            )?;
            Ok((r, open, gave > 0))
        })
        .await?;
    if !open {
        return Ok(End::Failed(if ch == "email" { "They asked for no more emails, so this was not sent." } else { "Their number changed, or they have not said OK to texts, so this was not sent." }.into()));
    }
    if gave && r.outcome == "promised" {
        let b = base(state, &user).await?;
        let (rid, did) = (r.id.clone(), s("id"));
        let thanks = Called { outcome: "gave".into(), ..r };
        let words: Vec<(&str, String, String)> = ["email", "sms"]
            .into_iter()
            .map(|c| {
                let (subject, body) = words::message(&b.settings.gave, &facts(&b, &thanks, c), c);
                (c, subject.unwrap_or_default(), body)
            })
            .collect();
        const NEW: &str = "Good news: their gift came in before this went. We changed the words to a thank-you. Look it over and send it.";
        const OWN: &str = "Good news: their gift came in before this went. You changed these words yourself, so check they still fit.";
        state
            .db
            .tx(move |c| {
                c.execute("UPDATE fu_results SET outcome = 'gave' WHERE id = ?1", [&rid])?;
                for (ch, subject, body) in &words {
                    c.execute(
                        "UPDATE fu_drafts SET subject = CASE WHEN channel = 'email' THEN ?3 END, body = ?4 WHERE result_id = ?1 AND channel = ?2 AND edited = 0 AND status NOT IN ('sent', 'check')",
                        params![rid, ch, subject, body],
                    )?;
                }
                // The other message to them waits too.
                c.execute(
                    "UPDATE fu_drafts SET status = 'waiting', auto = 0, send_at = NULL, error = CASE WHEN edited = 1 THEN ?3 ELSE ?4 END WHERE result_id = ?1 AND id != ?2 AND status IN ('waiting', 'queued', 'failed')",
                    params![rid, did, OWN, NEW],
                )?;
                Ok(())
            })
            .await?;
        return Ok(End::Look(if d["edited"].as_i64() == Some(1) { OWN } else { NEW }.into()));
    }
    if auto && !Settings::load(state).await?.kind(&r.outcome).auto {
        return Ok(End::Look("Sending by itself was switched off, so this waits for you.".into()));
    }
    let practice = hq_outreach::provider::practice(state).await?;
    if ch == "sms" {
        if !practice {
            if let Some(at) = hq_outreach::blasts::wait_until(time::tz(state)) {
                return Ok(End::Later(time::fmt(at)));
            }
        }
        let Some(p) = r.person_id else { return Ok(End::Failed("They are not in your contacts, so a text can't go.".into())) };
        hq_outreach::threads::text(state, &user, &p, s("body"), None).await?;
        return Ok(End::Sent);
    }
    let acct = match mailbox(state, &user.id).await? {
        Ok(a) => a,
        Err(_) if practice => return Ok(End::Sent),
        Err(why) => return Ok(End::Failed(why)),
    };
    // With made-up people on screen nothing may leave, even from a real mailbox.
    if practice && !hq_mail::send::is_practice(&acct) {
        return Ok(End::Sent);
    }
    hq_mail::send::send(state, &user, &acct, hq_mail::send::Outgoing { to: vec![address], subject: s("subject"), body: s("body"), ..Default::default() }).await?;
    Ok(End::Sent)
}

/// Every minute: what is due goes, what got stuck comes back to a person, and calls nobody pressed Done on are written up.
pub async fn tick(state: &AppState) -> Result<()> {
    let left: Vec<String> = state
        .db
        .tx(|c| {
            let ago = |m: i64| time::fmt(time::now_utc() - CDuration::minutes(m));
            let now = time::now();
            c.execute("UPDATE fu_drafts SET status = 'waiting', updated_at = ?1 WHERE status = 'writing' AND created_at < ?2", [&now, &ago(3)])?;
            c.execute(
                "UPDATE fu_drafts SET status = 'check', error = 'The app closed while this was going. Check your Sent mail before you send it again.', updated_at = ?1 WHERE status = 'sending' AND started_at < ?2",
                [&now, &ago(10)],
            )?;
            // The computer was off when it should have gone: a day later the words may be wrong.
            c.execute(
                "UPDATE fu_drafts SET status = 'waiting', auto = 0, send_at = NULL, error = 'The app was closed when this should have gone. Look it over and send it.', updated_at = ?1 WHERE status = 'queued' AND send_at < ?2",
                [&now, &ago(12 * 60)],
            )?;
            let mut st = c.prepare("SELECT user_id FROM fu_results WHERE written_at IS NULL GROUP BY user_id HAVING MAX(at) < ?1")?;
            let v = st.query_map([ago(LEFT_MIN)], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
            Ok(v)
        })
        .await?;
    for uid in left {
        let Some(user) = crate::load_user(state, &uid).await? else { continue };
        if !user.can(Perm::UseCallTime) {
            continue;
        }
        let n = write(state, &user).await?;
        if n > 0 {
            let mut x = Notice::new(To::User(uid), "team", &format!("{} ready after your calls", count(n, "message")));
            x.body = Some("Look them over and press Send.".into());
            x.route = Some("/followups".into());
            notify::send(state, x).await?;
        }
    }
    go(state).await
}
