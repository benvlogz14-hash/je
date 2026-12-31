//! `/api/followups`. A person sees and sends only the messages after their own calls; the team sees counts.

use hq_core::chrono::Duration as CDuration;
use hq_core::prelude::*;

use crate::drafts::{self, SendThese};
use crate::results::{self, changed, clean, Fix, New};
use crate::words::{self, Kind, Settings, OUTCOMES};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/", get(all))
        .route("/today", get(today))
        .route("/find", get(find))
        .route("/results", post(log))
        .route("/results/{id}", patch(fix).delete(undo))
        .route("/write", post(write))
        .route("/send", post(send))
        .route("/stop", post(stop))
        .route("/drafts/{id}", patch(edit))
        .route("/drafts/{id}/skip", post(skip))
        .route("/drafts/{id}/back", post(back))
        .route("/settings", get(settings).patch(change_settings))
        .route("/preview", post(preview))
        .route("/from", post(from))
        .route("/team", get(team))
}

fn need(u: &User) -> Result<()> {
    u.need(Perm::UseCallTime)?;
    u.need(Perm::ViewDonors)
}

#[derive(Deserialize)]
struct FindQ {
    #[serde(default)]
    q: String,
}

/// A few people whose name, phone or email matches, while the caller types.
async fn find(State(state): State<AppState>, AuthUser(user): AuthUser, Query(q): Query<FindQ>) -> Result<Json<Value>> {
    need(&user)?;
    let words: Vec<String> = q.q.split_whitespace().take(5).map(|w| w.chars().take(60).collect::<String>().replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_")).collect();
    if words.concat().chars().count() < 2 {
        return Ok(Json(json!({ "items": [] })));
    }
    let digits: String = q.q.chars().filter(char::is_ascii_digit).collect();
    let items = state
        .db
        .call(move |c| {
            let mut sql = format!(
                "SELECT p.id, p.name, p.city, p.email, p.phone, {} AS can_text, {} AS can_email, p.no_sms_at IS NOT NULL AS no_texts, p.sms_ok
                 FROM ppl_people p LEFT JOIN ab_donors d ON d.id = p.donor_id WHERE p.merged_into IS NULL AND p.kind = 'person' AND ((",
                hq_outreach::filter::CAN_TEXT,
                hq_outreach::filter::CAN_EMAIL
            );
            let mut args: Vec<String> = Vec::new();
            for (i, w) in words.iter().enumerate() {
                if i > 0 {
                    sql.push_str(" AND ");
                }
                // The start of a word in their name.
                args.push(format!("% {w}%"));
                sql.push_str(&format!("' ' || p.name LIKE ?{} ESCAPE '\\'", args.len()));
            }
            sql.push(')');
            if digits.len() >= 4 {
                args.push(format!("%{digits}%"));
                sql.push_str(&format!(" OR p.phone LIKE ?{}", args.len()));
            }
            sql.push_str(") ORDER BY COALESCE(d.last_gift_at, '') DESC, p.name LIMIT 6");
            db::rows(c, &sql, rusqlite::params_from_iter(args))
        })
        .await?;
    let items: Vec<Value> = items
        .into_iter()
        .map(|mut i| {
            for k in ["can_text", "can_email", "no_texts", "sms_ok"] {
                i[k] = json!(i[k].as_i64().unwrap_or(0) != 0);
            }
            i
        })
        .collect();
    Ok(Json(json!({ "items": items })))
}

async fn log(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<New>) -> Result<Json<Value>> {
    need(&user)?;
    results::log(&state, &user, b).await.map(Json)
}

async fn undo(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    results::undo(&state, &user, &id).await?;
    Ok(Json(json!({ "ok": true })))
}

async fn fix(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>, Json(b): Json<Fix>) -> Result<Json<Value>> {
    need(&user)?;
    results::fix(&state, &user, &id, b).await?;
    drafts::write(&state, &user).await?;
    Ok(Json(json!({ "ok": true })))
}

/// The calls written down since the last Done, for the small panel.
async fn today(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    need(&user)?;
    let uid = user.id.clone();
    let items = state.db.call(move |c| db::rows(c, "SELECT id, name, outcome, amount_cents, callback_date, at FROM fu_results WHERE user_id = ?1 AND written_at IS NULL AND item_id IS NULL ORDER BY at DESC, id DESC", [uid])).await?;
    Ok(Json(json!({ "items": items })))
}

async fn write(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    need(&user)?;
    let (start, uid) = (time::now(), user.id.clone());
    let made = drafts::write(&state, &user).await?;
    let none: i64 = state.db.call(move |c| Ok(c.query_row("SELECT COUNT(*) FROM fu_results WHERE user_id = ?1 AND written_at >= ?2 AND why_none IS NOT NULL AND outcome != 'declined'", [uid, start], |r| r.get(0))?)).await?;
    Ok(Json(json!({ "written": made, "none": none })))
}

/// Everything the Follow-ups page shows.
async fn all(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    need(&user)?;
    let (uid, week) = (user.id.clone(), time::fmt(time::now_utc() - CDuration::days(7)));
    let (rows, none, sent, unwritten, streak) = state
        .db
        .tx(move |c| {
            crate::results::settle(c)?;
            const R: &str = "r.name, r.outcome, r.amount_cents, r.note, r.personal, r.callback_date, r.at AS called_at";
            let rows = db::rows(
                c,
                &format!("SELECT d.id, d.result_id, d.channel, d.address, d.subject, d.body, d.status, d.hold, d.auto, d.edited, d.error, d.send_at, d.rev, {R}
                  FROM fu_drafts d JOIN fu_results r ON r.id = d.result_id WHERE d.user_id = ?1 AND d.status NOT IN ('sent', 'skipped') ORDER BY r.at, d.channel"),
                [&uid],
            )?;
            let none = db::rows(c, &format!("SELECT r.id, r.why_none, r.email, r.phone, r.leave_alone, {R} FROM fu_results r WHERE r.user_id = ?1 AND r.why_none IS NOT NULL AND r.at > ?2 AND r.outcome != 'declined' ORDER BY r.at DESC LIMIT 50"), [&uid, &week])?;
            let sent = db::rows(
                c,
                &format!("SELECT d.id, d.channel, d.address, d.subject, d.body, d.status, d.sent_at, d.practice, d.auto, {R}
                  FROM fu_drafts d JOIN fu_results r ON r.id = d.result_id WHERE d.user_id = ?1 AND d.status IN ('sent', 'skipped') AND d.updated_at > ?2 ORDER BY d.updated_at DESC LIMIT 60"),
                [&uid, &week],
            )?;
            let unwritten: i64 = c.query_row("SELECT COUNT(*) FROM fu_results WHERE user_id = ?1 AND written_at IS NULL", [&uid], |r| r.get(0))?;
            // Which kind has gone out ten times in a row without a word changed.
            let mut streak = None;
            for o in OUTCOMES {
                let (n, touched): (i64, i64) = c.query_row(
                    "SELECT COUNT(*), COALESCE(SUM(edited), 0) FROM (SELECT d.edited FROM fu_drafts d JOIN fu_results r ON r.id = d.result_id WHERE d.user_id = ?1 AND r.outcome = ?2 AND d.status = 'sent' AND d.auto = 0 ORDER BY d.sent_at DESC LIMIT 10)",
                    [&uid, &o.to_string()],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )?;
                if n == 10 && touched == 0 && streak.is_none() {
                    streak = Some(o.to_string());
                }
            }
            Ok((rows, none, sent, unwritten, streak))
        })
        .await?;
    let s = Settings::load(&state).await?;
    let practice = hq_outreach::provider::practice(&state).await?;
    let (from, why) = match drafts::mailbox(&state, &user.id).await? {
        Ok(a) => (Some(json!({ "id": a.user_id, "address": a.address })), None),
        Err(w) => (None, (!practice).then_some(w)),
    };
    let boxes: Vec<Value> = hq_mail::sync::accounts(&state, &user.id).await?.into_iter().filter(|a| hq_mail::send::can_send(a).is_ok()).map(|a| json!({ "id": a.user_id, "address": a.address })).collect();
    let donate = !Campaign::load(&state).await?.donate_url.trim().is_empty();
    let by_itself: Vec<&str> = OUTCOMES.iter().copied().filter(|o| s.kind(o).on && s.kind(o).auto).collect();
    Ok(Json(json!({
        "items": rows, "none": none, "sent": sent, "unwritten": unwritten, "from": from, "why_no_email": why, "boxes": boxes,
        "texting": practice || hq_outreach::provider::Texter::load(&state).await?.is_some(), "practice": practice, "donate_link": donate,
        "by_itself": by_itself, "suggest": streak.filter(|o| !s.kind(o).auto && user.can(Perm::Approve)), "can_edit": may_set(&user), "can_auto": user.can(Perm::Approve),
    })))
}

#[derive(Deserialize)]
struct Edit {
    subject: Option<String>,
    body: Option<String>,
}

async fn edit(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>, Json(b): Json<Edit>) -> Result<Json<Value>> {
    need(&user)?;
    let subject = b.subject.map(|s| s.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(200).collect::<String>());
    if subject.as_deref() == Some("") {
        return Err(invalid("Please give the email a subject."));
    }
    let body = match b.body {
        Some(t) => Some(clean(Some(&t.replace("\r\n", "\n")), 5_000).ok_or_else(|| invalid("The message is empty."))?),
        None => None,
    };
    let paid = hq_outreach::blasts::paid(&Campaign::load(&state).await?);
    let uid = user.id.clone();
    let v = state
        .db
        .tx(move |c| {
            let ch: String = c.query_row("SELECT channel FROM fu_drafts WHERE id = ?1 AND user_id = ?2", [&id, &uid], |r| r.get(0)).optional()?.ok_or_else(|| not_found("message"))?;
            let body = body.map(|t| if ch == "sms" { words::with_tail(&t, &paid) } else { t });
            if ch == "sms" && body.as_deref().is_some_and(|b| b.chars().count() > 1_000) {
                return Err(invalid("That is long for a text. Please shorten it."));
            }
            let n = c.execute(
                "UPDATE fu_drafts SET subject = COALESCE(?3, subject), body = COALESCE(?4, body), edited = 1, status = 'waiting', auto = 0, send_at = NULL, error = NULL, updated_at = ?5
                 WHERE id = ?1 AND user_id = ?2 AND status IN ('writing', 'waiting', 'queued', 'failed', 'check')",
                params![id, uid, subject.filter(|_| ch == "email"), body, time::now()],
            )?;
            if n == 0 {
                return Err(conflict("This one has already gone."));
            }
            Ok(db::row(c, "SELECT id, subject, body, rev FROM fu_drafts WHERE id = ?1", [&id])?.unwrap_or(Value::Null))
        })
        .await?;
    changed(&state, &user.id);
    Ok(Json(v))
}

async fn set_status(state: &AppState, user: &User, id: String, from: &'static str, to: &'static str) -> Result<Json<Value>> {
    need(user)?;
    let uid = user.id.clone();
    let n = state
        .db
        .call(move |c| Ok(c.execute(&format!("UPDATE fu_drafts SET status = ?3, auto = 0, send_at = NULL, error = NULL, updated_at = ?4 WHERE id = ?1 AND user_id = ?2 AND status IN ({from})"), [&id, &uid, to, &time::now()])?))
        .await?;
    if n == 0 {
        return Err(conflict("This one has already gone."));
    }
    changed(state, &user.id);
    Ok(Json(json!({ "ok": true })))
}

async fn skip(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    set_status(&state, &user, id, "'writing', 'waiting', 'queued', 'failed', 'check'", "skipped").await
}

async fn back(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    set_status(&state, &user, id, "'skipped', 'queued'", "waiting").await
}

async fn send(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<SendThese>) -> Result<Json<Value>> {
    need(&user)?;
    drafts::send(&state, &user, b).await.map(Json)
}

async fn stop(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    need(&user)?;
    Ok(Json(json!({ "stopped": drafts::stop(&state, &user).await? })))
}

#[derive(Deserialize)]
struct From {
    id: String,
}

/// Which of their own mailboxes the emails go from.
async fn from(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<From>) -> Result<Json<Value>> {
    need(&user)?;
    if !hq_mail::sync::accounts(&state, &user.id).await?.iter().any(|a| a.user_id == b.id) {
        return Err(not_found("mailbox"));
    }
    state.settings.set(&format!("followups.from.{}", user.id), &b.id, Some(&user.id)).await?;
    changed(&state, &user.id);
    Ok(Json(json!({ "ok": true })))
}

fn may_set(u: &User) -> bool {
    u.can(Perm::EditSchedule)
}

fn settings_json(s: &Settings, user: &User) -> Value {
    let kinds: Vec<Value> = OUTCOMES
        .iter()
        .map(|o| {
            let mut v = json!(s.kind(o));
            let u = words::usual(o);
            v["id"] = json!(o);
            v["usual"] = json!({ "subject": u.0, "body": u.1, "text": u.2 });
            v
        })
        .collect();
    json!({ "kinds": kinds, "look_over_cents": s.look_over_cents, "can_edit": may_set(user), "can_auto": user.can(Perm::Approve) })
}

async fn settings(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    need(&user)?;
    Ok(Json(settings_json(&Settings::load(&state).await?, &user)))
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct Change {
    kind: Option<String>,
    on: Option<bool>,
    auto: Option<bool>,
    via: Option<String>,
    subject: Option<String>,
    body: Option<String>,
    text: Option<String>,
    look_over_cents: Option<i64>,
}

/// The blanks a template may have.
const BLANKS: &[&str] = &["first_name", "amount", "day", "me", "personal", "link"];

fn blanks_ok(t: &str) -> Result<()> {
    let mut rest = t;
    while let Some(i) = rest.find('{') {
        let after = &rest[i + 1..];
        let name = after.split('}').next().unwrap_or("");
        if !after.contains('}') || !BLANKS.contains(&name) {
            return Err(invalid(format!("We do not know the blank {{{}}}. Use the ones listed under the box.", name.chars().take(20).collect::<String>())));
        }
        rest = &after[name.len()..];
    }
    Ok(())
}

async fn change_settings(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<Change>) -> Result<Json<Value>> {
    need(&user)?;
    if !may_set(&user) {
        return Err(forbidden("Only the campaign team can change this."));
    }
    let mut s = Settings::load(&state).await?;
    let mut said = "changed the call follow-ups".to_string();
    if let Some(a) = b.look_over_cents {
        if !(100..=100_000_000).contains(&a) {
            return Err(invalid("Please type an amount of at least $1."));
        }
        s.look_over_cents = a;
    }
    if let Some(o) = b.kind.as_deref() {
        if !OUTCOMES.contains(&o) {
            return Err(invalid("Please pick a kind of call."));
        }
        let k: &mut Kind = s.kind_mut(o);
        if let Some(on) = b.on {
            k.on = on;
        }
        if let Some(auto) = b.auto {
            // Turning it off is anyone's; letting messages go unseen needs the owner, an admin or the candidate.
            if auto {
                user.need(Perm::Approve)?;
            }
            k.auto = auto;
            said = format!("{} call follow-ups send by themselves ({o})", if auto { "let" } else { "stopped letting" });
        }
        if let Some(v) = b.via {
            if !["email", "text", "both"].contains(&v.as_str()) {
                return Err(invalid("Please pick email, text or both."));
            }
            k.via = v;
        }
        for (new, have, max) in [(b.subject, &mut k.subject, 150), (b.body, &mut k.body, 4_000), (b.text, &mut k.text, 600)] {
            if let Some(n) = new {
                blanks_ok(&n)?;
                // Empty means "the usual words", which `load` puts back.
                *have = clean(Some(&n), max).unwrap_or_default();
            }
        }
    }
    state.settings.set(words::KEY, &s, Some(&user.id)).await?;
    audit::log(&state, Some(&user), "followups.settings", &format!("{} {said}", user.first_name()), None, json!({ "kind": b.kind })).await?;
    changed(&state, &user.id);
    Ok(Json(settings_json(&Settings::load(&state).await?, &user)))
}

#[derive(Deserialize)]
struct Preview {
    #[serde(default)]
    subject: String,
    #[serde(default)]
    body: String,
    #[serde(default)]
    text: String,
}

/// How a template reads for a made-up person.
async fn preview(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<Preview>) -> Result<Json<Value>> {
    need(&user)?;
    let camp = Campaign::load(&state).await?;
    let day = (time::now_utc() + CDuration::days(3)).date_naive().to_string();
    let f = words::Facts {
        first_name: "Alex".into(),
        amount_cents: Some(5_000),
        callback_date: Some(day),
        personal: "I loved hearing about your work at the library.".into(),
        link: words::donate_link(&camp.donate_url, Some(5_000)),
        me: user.name.clone(),
        paid: hq_outreach::blasts::paid(&camp),
    };
    let k = Kind { subject: b.subject, body: b.body, text: b.text, ..Default::default() };
    let (subject, body) = words::message(&k, &f, "email");
    Ok(Json(json!({ "subject": subject, "body": body, "text": words::message(&k, &f, "sms").1 })))
}

/// Seven days in numbers, for the people who run the campaign: no names and no words of a message.
async fn team(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    user.need(Perm::UseTeam)?;
    let week = time::fmt(time::now_utc() - CDuration::days(7));
    let v = state
        .db
        .call(move |c| {
            let who = db::rows(
                c,
                "SELECT u.name, COUNT(*) AS calls, SUM(r.outcome IN ('promised', 'gave')) AS promised, COALESCE(SUM(r.amount_cents), 0) AS cents,
                   (SELECT COUNT(*) FROM fu_drafts d WHERE d.user_id = u.id AND d.status = 'sent' AND d.sent_at > ?1) AS sent,
                   (SELECT COUNT(*) FROM fu_drafts d WHERE d.user_id = u.id AND d.status IN ('waiting', 'failed', 'check')) AS waiting
                 FROM fu_results r JOIN users u ON u.id = r.user_id WHERE r.at > ?1 GROUP BY u.id ORDER BY calls DESC",
                [&week],
            )?;
            let (cents, gifts): (i64, i64) = c.query_row(
                "SELECT COALESCE(SUM(amount_cents - COALESCE(refund_cents, 0)), 0), COUNT(*) FROM ab_contributions WHERE refcode = ?1 COLLATE NOCASE AND status != 'refunded'",
                [words::REFCODE],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?;
            Ok(json!({ "people": who, "raised_cents": cents, "gifts": gifts }))
        })
        .await?;
    Ok(Json(v))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_known_blanks() {
        assert!(blanks_ok("Hi {first_name}, {amount} {link}").is_ok());
        for bad in ["Hi {name}", "Hi {first_name", "{", "{{first_name}}"] {
            assert!(blanks_ok(bad).is_err(), "{bad}");
        }
    }
}
