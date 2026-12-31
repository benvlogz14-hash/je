//! Mass texts, picture texts and emails. A person writes it, picks who gets it, tries it on themselves and presses
//! Send; by default the candidate or an admin says yes first. `mode = "one"` is person-to-person: the app lines the
//! texts up and a person presses Send for each.
//!
//! Jobs: `outreach.start { id }` freezes who gets it, `outreach.batch { id }` sends the next few and queues itself.
//! A message is marked `sending` before it goes out, so a crash can never send it twice.

use hq_core::approvals::NewApproval;
use hq_core::notify::{Notice, To};
use hq_core::prelude::*;
use hq_core::rusqlite::params_from_iter;

use crate::filter::{Filter, CAN_EMAIL, CAN_TEXT, FROM};
use crate::provider::{self, segments, Fail, Mail, Mailer, Texter};
use crate::{clean, email_ok, e164, hooks, threads};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/setup", get(setup))
        .route("/audience", post(audience))
        .route("/texts/refresh", post(crate::poll::refresh))
        .route("/blasts", get(list).post(create))
        .route("/blasts/{id}", get(detail).patch(update).delete(remove))
        .route("/blasts/{id}/preview", get(preview))
        .route("/blasts/{id}/test", post(test))
        .route("/blasts/{id}/send", post(send))
        .route("/blasts/{id}/pause", post(pause))
        .route("/blasts/{id}/resume", post(resume))
        .route("/blasts/{id}/cancel", post(cancel))
        .route("/blasts/{id}/next", get(next_one).post(send_one))
        .route("/threads", get(threads::list))
        .route("/threads/{id}", get(threads::detail).post(threads::send))
}

pub fn jobs(r: &mut JobRegistry) {
    r.on("outreach.start", |state: AppState, job: Job| async move { start(&state, job.payload["id"].as_str().unwrap_or("")).await });
    r.on("outreach.money", |state: AppState, _job: Job| async move { crate::money::watch(&state).await });
    r.every("outreach.money", Duration::from_secs(60));
    r.on("outreach.batch", |state: AppState, job: Job| async move { batch(&state, job.payload["id"].as_str().unwrap_or("")).await });
    r.on("outreach.approved", |state: AppState, job: Job| async move { decided(&state, job.payload["id"].as_str().unwrap_or(""), true).await });
    r.on("outreach.declined", |state: AppState, job: Job| async move { decided(&state, job.payload["id"].as_str().unwrap_or(""), false).await });
}

const BATCH: i64 = 20;
/// Texts only between these hours, campaign time.
const HOURS: (u32, u32) = (9, 20);

fn blast_changed(state: &AppState, id: &str) {
    state.bus.publish("outreach.blast.changed", json!({ "id": id }));
}

// ------------------------------------------------------------------ Pictures

/// A picture uploaded for a message: its address path. Phones take JPG, PNG and GIF up to 5 MB.
pub async fn picture(state: &AppState, id: &str) -> Result<String> {
    let (i, cfg) = (id.to_string(), state.cfg.clone());
    let f = state.db.call(move |c| hq_core::files::get(c, &cfg, &i)).await?.ok_or_else(|| not_found("picture"))?;
    if f.purpose.as_deref() != Some("flow_image") || !matches!(f.mime.as_str(), "image/jpeg" | "image/png" | "image/gif") {
        return Err(invalid("Please use a JPG, PNG or GIF picture."));
    }
    if f.size > 5 * 1024 * 1024 {
        return Err(invalid("That picture is over 5 MB, too big for a text. Please use a smaller one."));
    }
    let u = f.public_url.ok_or_else(|| not_found("picture"))?;
    // Kept as a path, so it still works when the address of the app changes.
    Ok(u.find("/files/").map(|i| u[i..].to_string()).unwrap_or(u))
}

/// The address the phone company fetches. It needs the app to be online.
pub fn file_url(state: &AppState, path: &str, practice: bool) -> Result<String> {
    if practice {
        return Ok(path.to_string());
    }
    if !state.cfg.public_url.as_deref().is_some_and(|u| u.starts_with("https://")) {
        return Err(invalid("Picture messages need Campaign HQ to be online (its own web address), so phones can load the picture."));
    }
    Ok(state.cfg.url(path))
}

// ------------------------------------------------------------------ Words

/// `{first_name}` and `{name}`, with something sensible when we don't know.
pub fn fill(text: &str, first: Option<&str>, name: &str) -> String {
    let f = first.map(str::trim).filter(|f| !f.is_empty() && !f.starts_with(['@', '+'])).unwrap_or("there");
    let n = if name.starts_with(['@', '+']) || name.contains('@') { f } else { name };
    text.replace("{first_name}", f).replace("{name}", n)
}

/// Who pays, once ("Paid for by Friends of Jane").
pub fn paid(c: &Campaign) -> String {
    let p = c.paid_for_by.trim().trim_end_matches('.');
    if p.is_empty() {
        return String::new();
    }
    if p.to_lowercase().starts_with("paid for by") { p.to_string() } else { format!("Paid for by {p}") }
}

pub fn sms_text(b: &Blast, c: &Campaign, first: Option<&str>, name: &str) -> String {
    let mut t = fill(b.body.trim(), first, name);
    if let Some(l) = crate::money::link(b) {
        t = format!("{t}\n{l}");
    }
    let p = paid(c);
    let stop = !t.to_lowercase().contains("reply stop");
    let tail = [(!p.is_empty() && !t.to_lowercase().contains("paid for by")).then(|| format!("{p}.")), stop.then(|| "Reply STOP to opt out.".to_string())].into_iter().flatten().collect::<Vec<_>>().join(" ");
    if tail.is_empty() { t } else { format!("{t}\n{tail}") }
}

fn esc(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

/// `(subject, plain text, html)`.
pub fn email_text(b: &Blast, c: &Campaign, mailing: &str, first: Option<&str>, name: &str, image: Option<&str>, unsub: &str) -> (String, String, String) {
    let subject = fill(b.subject.as_deref().unwrap_or(""), first, name).replace(['\r', '\n'], " ");
    let body = fill(b.body.trim(), first, name);
    let label = b.link_label.as_deref().filter(|l| !l.is_empty()).unwrap_or("Open");
    let foot: Vec<String> = [paid(c), mailing.trim().to_string()].into_iter().filter(|s| !s.is_empty()).collect();
    let mut text = body.clone();
    let mut h = String::new();
    if let Some(i) = image {
        h.push_str(&format!("<img src=\"{}\" alt=\"\" width=\"536\" style=\"display:block;width:100%;max-width:536px;height:auto;border-radius:12px;margin:0 0 20px\">", esc(i)));
    }
    for p in body.split("\n\n").map(str::trim).filter(|p| !p.is_empty()) {
        h.push_str(&format!("<p style=\"margin:0 0 16px\">{}</p>", esc(p).replace('\n', "<br>")));
    }
    if let Some(l) = crate::money::link(b) {
        text.push_str(&format!("\n\n{label}: {l}"));
        h.push_str(&format!("<p style=\"margin:24px 0\"><a href=\"{}\" style=\"display:inline-block;background:#1f3a6e;color:#ffffff;text-decoration:none;font-weight:700;padding:13px 24px;border-radius:12px\">{}</a></p>", esc(&l), esc(label)));
    }
    text.push_str(&format!("\n\n--\n{}\nUnsubscribe: {unsub}", foot.join("\n")));
    let html = format!(
        "<!doctype html><html><body style=\"margin:0;background:#f3f4f8;padding:24px 12px\"><div style=\"max-width:536px;margin:0 auto;background:#ffffff;border-radius:18px;padding:32px;font:16px/1.55 -apple-system,Segoe UI,Arial,sans-serif;color:#20242e\">{h}</div>\
         <div style=\"max-width:536px;margin:16px auto 0;text-align:center;font:13px/1.5 -apple-system,Segoe UI,Arial,sans-serif;color:#5d6474\">{}<br><a href=\"{}\" style=\"color:#5d6474\">Unsubscribe</a></div></body></html>",
        foot.iter().map(|f| esc(f)).collect::<Vec<_>>().join("<br>"),
        esc(unsub)
    );
    (subject, text, html)
}

// ------------------------------------------------------------------ The record

#[derive(Clone, Debug, Default, Serialize)]
pub struct Blast {
    pub id: String,
    pub channel: String,
    pub mode: String,
    pub name: String,
    pub subject: Option<String>,
    pub body: String,
    pub image_id: Option<String>,
    pub image_url: Option<String>,
    pub link_label: Option<String>,
    pub link_url: Option<String>,
    pub filter: Filter,
    pub status: String,
    pub send_at: Option<String>,
    pub practice: bool,
    pub total: i64,
    pub approval_id: Option<String>,
    pub note: Option<String>,
    pub created_by: Option<String>,
    pub created_at: String,
    pub started_at: Option<String>,
    pub finished_at: Option<String>,
}

pub fn load(c: &Connection, id: &str) -> Result<Blast> {
    c.query_row(
        "SELECT id, channel, mode, name, subject, body, image_id, image_url, link_label, link_url, filter_json, status, send_at, practice, total, approval_id, note, created_by, created_at, started_at, finished_at
         FROM out_blasts WHERE id = ?1",
        [id],
        |r| {
            Ok(Blast {
                id: r.get(0)?,
                channel: r.get(1)?,
                mode: r.get(2)?,
                name: r.get(3)?,
                subject: r.get(4)?,
                body: r.get(5)?,
                image_id: r.get(6)?,
                image_url: r.get(7)?,
                link_label: r.get(8)?,
                link_url: r.get(9)?,
                filter: serde_json::from_str(&r.get::<_, String>(10)?).unwrap_or(Filter { list: Some("unreadable".into()), ..Default::default() }),
                status: r.get(11)?,
                send_at: r.get(12)?,
                practice: r.get(13)?,
                total: r.get(14)?,
                approval_id: r.get(15)?,
                note: r.get(16)?,
                created_by: r.get(17)?,
                created_at: r.get(18)?,
                started_at: r.get(19)?,
                finished_at: r.get(20)?,
            })
        },
    )
    .optional()?
    .ok_or_else(|| not_found("message"))
}

/// `money`: whether this person may see what it raised.
fn stats(c: &Connection, b: &Blast, money: bool) -> Result<Value> {
    let mut v = db::row(
        c,
        "SELECT COUNT(*) AS total, COALESCE(SUM(status = 'queued'), 0) AS waiting, COALESCE(SUM(status IN ('sent','delivered','opened','clicked')), 0) AS sent,
            COALESCE(SUM(status IN ('delivered','opened','clicked')), 0) AS delivered, COALESCE(SUM(status IN ('opened','clicked')), 0) AS opened, COALESCE(SUM(status = 'clicked'), 0) AS clicked,
            COALESCE(SUM(status = 'failed'), 0) AS failed, COALESCE(SUM(status = 'blocked'), 0) AS blocked
         FROM out_messages WHERE blast_id = ?1",
        [&b.id],
    )?
    .unwrap_or(Value::Null);
    let since = b.started_at.clone().unwrap_or_else(|| "9999".into());
    let until = time::parse(&since).map(|t| time::fmt(t + chrono::Duration::days(7))).unwrap_or_default();
    v["replies"] = json!(c.query_row(
        "SELECT COUNT(DISTINCT o.person_id) FROM out_messages o WHERE o.direction = 'in' AND o.channel = ?2 AND o.at >= ?3 AND o.at < ?4 AND EXISTS (SELECT 1 FROM out_messages x WHERE x.blast_id = ?1 AND x.address = o.address)",
        params![b.id, b.channel, since, until],
        |r| r.get::<_, i64>(0),
    )?);
    v["opt_outs"] = json!(c.query_row(
        "SELECT COUNT(*) FROM out_stops s JOIN out_messages o ON o.address = s.address AND o.channel = s.channel WHERE o.blast_id = ?1 AND s.at >= ?2 AND s.at < ?3",
        params![b.id, since, until],
        |r| r.get::<_, i64>(0),
    )?);
    if let Some((cents, gifts)) = if money { crate::money::raised(c, b)? } else { None } {
        v["raised_cents"] = json!(cents);
        v["gifts"] = json!(gifts);
    }
    Ok(v)
}

// ------------------------------------------------------------------ Who gets it

fn count_audience(c: &Connection, channel: &str, f: &Filter) -> Result<Value> {
    let (w, v) = f.sql(c)?;
    let (addr, ok) = if channel == "sms" { ("p.phone", CAN_TEXT) } else { ("p.email", CAN_EMAIL) };
    let stopped = if channel == "sms" { "p.no_sms_at" } else { "p.no_email_at" };
    let agreed = if channel == "sms" { "p.sms_ok = 1" } else { "1" };
    let land = if channel == "sms" { format!("{addr} IS NOT NULL AND {stopped} IS NULL AND COALESCE(d.do_not_contact, 0) = 0 AND {agreed} AND p.line_type IN ('landline', 'tollfree')") } else { "0".into() };
    let sql = format!(
        "SELECT COUNT(*) AS matched, COUNT(DISTINCT CASE WHEN {ok} THEN {addr} END) AS reach, COALESCE(SUM({addr} IS NULL), 0) AS no_address,
            COALESCE(SUM({addr} IS NOT NULL AND ({stopped} IS NOT NULL OR COALESCE(d.do_not_contact, 0) = 1)), 0) AS stopped,
            COALESCE(SUM({addr} IS NOT NULL AND {stopped} IS NULL AND COALESCE(d.do_not_contact, 0) = 0 AND NOT ({agreed})), 0) AS not_agreed,
            COALESCE(SUM({land}), 0) AS landlines, COALESCE(SUM({ok} AND p.line_type IS NULL), 0) AS unchecked
         FROM {FROM} WHERE {w}"
    );
    Ok(db::row(c, &sql, params_from_iter(v))?.unwrap_or(Value::Null))
}

#[derive(Deserialize)]
struct AudienceBody {
    channel: String,
    #[serde(default)]
    filter: Filter,
}

/// `POST /api/outreach/audience`: how many would get it, and who is left out and why.
async fn audience(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<AudienceBody>) -> Result<Json<Value>> {
    user.need(Perm::ViewInbox)?;
    user.need(Perm::ViewDonors)?;
    Ok(Json(state.db.call(move |c| count_audience(c, &b.channel, &b.filter)).await?))
}

/// `GET /api/outreach/setup`: what is connected and what is still missing, in plain words.
async fn setup(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    user.need(Perm::ViewInbox)?;
    let online = state.cfg.public_url.as_deref().is_some_and(|u| u.starts_with("https://"));
    let c = Campaign::load(&state).await?;
    let mailing: String = state.settings.get_or("channels.legal.mailing_address", String::new()).await?;
    let hook = if user.can(Perm::ManageConnections) { Some(state.cfg.url(&format!("/hooks/sendgrid/{}", hooks::sendgrid_token(&state).await?))) } else { None };
    Ok(Json(json!({
        "practice": provider::practice(&state).await?,
        "sms": Texter::load(&state).await?.is_some(), "email": Mailer::load(&state).await?.is_some(),
        "online": online, "paid_for_by": paid(&c), "mailing_address": mailing,
        "approval": state.settings.get_or("automations.broadcast_approval", true).await?,
        "hours": { "from": HOURS.0, "to": HOURS.1 },
        "inbound_url": state.cfg.url("/hooks/twilio/inbound"), "sendgrid_url": hook,
        "texts": crate::poll::status(&state, crate::poll::TEXTS).await?, "email_stops": crate::poll::status(&state, crate::poll::EMAIL).await?,
    })))
}

// ------------------------------------------------------------------ Writing one

async fn list(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    user.need(Perm::ViewInbox)?;
    let money = user.can(Perm::ViewMoney);
    let items = state
        .db
        .call(move |c| {
            let ids: Vec<String> = {
                let mut st = c.prepare("SELECT id FROM out_blasts ORDER BY COALESCE(started_at, send_at, created_at) DESC LIMIT 200")?;
                let v = st.query_map([], |r| r.get(0))?.collect::<hq_core::rusqlite::Result<_>>()?;
                v
            };
            ids.iter()
                .map(|i| {
                    let b = load(c, i)?;
                    let mut v = json!(b);
                    v["stats"] = stats(c, &b, money)?;
                    Ok(v)
                })
                .collect::<Result<Vec<_>>>()
        })
        .await?;
    Ok(Json(json!({ "items": items })))
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct Body {
    channel: Option<String>,
    mode: Option<String>,
    name: Option<String>,
    subject: Option<String>,
    body: Option<String>,
    /// `""` takes the picture off.
    image_id: Option<String>,
    link_label: Option<String>,
    link_url: Option<String>,
    filter: Option<Filter>,
}

async fn apply(state: &AppState, b: &mut Blast, x: Body) -> Result<()> {
    if let Some(ch) = x.channel {
        if !matches!(ch.as_str(), "sms" | "email") {
            return Err(invalid("Please pick text or email."));
        }
        b.channel = ch;
    }
    if let Some(m) = x.mode {
        b.mode = if m == "one" && b.channel == "sms" { "one".into() } else { "all".into() };
    }
    if let Some(n) = x.name {
        b.name = clean(Some(n), 100).unwrap_or_else(|| "Untitled".into());
    }
    if x.subject.is_some() {
        b.subject = clean(x.subject, 200);
    }
    if let Some(t) = x.body {
        b.body = t.chars().take(if b.channel == "sms" { 1500 } else { 50_000 }).collect();
    }
    if let Some(i) = x.image_id {
        match clean(Some(i), 60) {
            Some(i) => {
                b.image_url = Some(picture(state, &i).await?);
                b.image_id = Some(i);
            }
            None => {
                b.image_url = None;
                b.image_id = None;
            }
        }
    }
    if x.link_label.is_some() {
        b.link_label = clean(x.link_label, 60);
    }
    if let Some(l) = x.link_url {
        b.link_url = match clean(Some(l), 1000) {
            None => None,
            Some(l) => {
                let full = if l.contains("://") { l } else { format!("https://{l}") };
                match url::Url::parse(&full) {
                    Ok(u) if matches!(u.scheme(), "https" | "http") && u.host_str().is_some_and(|h| h.contains('.')) => Some(full),
                    _ => return Err(invalid("That link does not look right. It should start with https://")),
                }
            }
        };
    }
    if let Some(f) = x.filter {
        b.filter = f;
    }
    Ok(())
}

fn store(c: &Connection, b: &Blast) -> Result<()> {
    b.filter.sql(c)?;
    c.execute(
        "INSERT INTO out_blasts (id, channel, mode, name, subject, body, image_id, image_url, link_label, link_url, filter_json, created_by, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)
         ON CONFLICT (id) DO UPDATE SET channel = ?2, mode = ?3, name = ?4, subject = ?5, body = ?6, image_id = ?7, image_url = ?8, link_label = ?9, link_url = ?10, filter_json = ?11, updated_at = ?14",
        params![b.id, b.channel, b.mode, b.name, b.subject, b.body, b.image_id, b.image_url, b.link_label, b.link_url, db::json_text(&b.filter)?, b.created_by, b.created_at, time::now()],
    )?;
    Ok(())
}

async fn create(State(state): State<AppState>, AuthUser(user): AuthUser, Json(x): Json<Body>) -> Result<Json<Value>> {
    user.need(Perm::SendBroadcasts)?;
    let mut b = Blast { id: ids::new_id("bls"), channel: "sms".into(), mode: "all".into(), name: "Untitled".into(), created_by: Some(user.id.clone()), created_at: time::now(), ..Default::default() };
    apply(&state, &mut b, x).await?;
    let id = b.id.clone();
    state.db.call(move |c| store(c, &b)).await?;
    blast_changed(&state, &id);
    Ok(Json(json!({ "id": id })))
}

async fn get_blast(state: &AppState, id: &str) -> Result<Blast> {
    let i = id.to_string();
    state.db.call(move |c| load(c, &i)).await
}

async fn detail(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    user.need(Perm::ViewInbox)?;
    let (names, money) = (user.can(Perm::ViewDonors), user.can(Perm::ViewMoney));
    let v = state
        .db
        .call(move |c| {
            let b = load(c, &id)?;
            let mut v = json!(b);
            v["stats"] = stats(c, &b, money)?;
            if names {
                v["recipients"] = json!(db::rows(
                    c,
                    "SELECT o.id, o.person_id, p.name, o.address, o.status, o.error FROM out_messages o LEFT JOIN ppl_people p ON p.id = o.person_id WHERE o.blast_id = ?1
                     ORDER BY o.status = 'failed' DESC, o.at DESC, p.name LIMIT 300",
                    [&id]
                )?);
            }
            Ok(v)
        })
        .await?;
    Ok(Json(v))
}

async fn update(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>, Json(x): Json<Body>) -> Result<Json<Value>> {
    user.need(Perm::SendBroadcasts)?;
    let mut b = get_blast(&state, &id).await?;
    if b.status != "draft" {
        return Err(conflict("Only a draft can be changed. Cancel it first, or make a copy."));
    }
    apply(&state, &mut b, x).await?;
    state
        .db
        .tx(move |c| {
            // Someone may have pressed Send while this was being typed.
            if load(c, &b.id)?.status != "draft" {
                return Err(conflict("It was sent off meanwhile, so it can't be changed."));
            }
            store(c, &b)
        })
        .await?;
    blast_changed(&state, &id);
    Ok(Json(json!({ "ok": true })))
}

async fn remove(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    user.need(Perm::SendBroadcasts)?;
    let i = id.clone();
    let n = state.db.call(move |c| Ok(c.execute("DELETE FROM out_blasts WHERE id = ?1 AND status IN ('draft', 'cancelled') AND started_at IS NULL", [&i])?)).await?;
    if n == 0 {
        return Err(conflict("Only a draft can be deleted, so there is always a record of what was sent."));
    }
    blast_changed(&state, &id);
    Ok(Json(json!({ "ok": true })))
}

/// `GET /blasts/{id}/preview`: exactly what the first person on the list would get.
async fn preview(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    user.need(Perm::ViewInbox)?;
    let b = get_blast(&state, &id).await?;
    let c = Campaign::load(&state).await?;
    let first = Some("Alex");
    if b.channel == "sms" {
        let t = sms_text(&b, &c, first, "Alex Rivera");
        return Ok(Json(json!({ "text": t, "segments": segments(&t), "image_url": b.image_url })));
    }
    let mailing: String = state.settings.get_or("channels.legal.mailing_address", String::new()).await?;
    let (s, t, _) = email_text(&b, &c, &mailing, first, "Alex Rivera", None, "#");
    Ok(Json(json!({ "subject": s, "text": t, "image_url": b.image_url })))
}

fn ready(b: &Blast, mailing: &str, c: &Campaign) -> Result<()> {
    if b.body.trim().is_empty() && !(b.channel == "sms" && b.image_url.is_some()) {
        return Err(invalid("Please write the message first."));
    }
    if paid(c).is_empty() {
        return Err(invalid("Campaign messages must say who paid. Fill in \"Paid for by\" in Settings, Campaign."));
    }
    if b.channel == "email" {
        if b.subject.as_deref().unwrap_or("").is_empty() {
            return Err(invalid("Please write a subject."));
        }
        if mailing.trim().is_empty() {
            return Err(invalid("Mass email must show a mailing address. Add it in Settings, Connections, Instagram and Facebook, under Privacy pages."));
        }
    }
    Ok(())
}

async fn connected(state: &AppState, b: &Blast) -> Result<()> {
    if b.channel == "sms" && Texter::load(state).await?.is_none() {
        return Err(invalid("Texting is not connected yet. An admin can connect Twilio in Settings, Connections."));
    }
    if b.channel == "email" {
        if Mailer::load(state).await?.is_none() {
            return Err(invalid("Mass email is not connected yet. An admin can connect SendGrid in Settings, Connections."));
        }
        if !state.cfg.public_url.as_deref().is_some_and(|u| u.starts_with("https://")) {
            return Err(invalid("Mass email needs Campaign HQ to be online (its own web address), so the unsubscribe link works."));
        }
    }
    if let Some(i) = &b.image_url {
        file_url(state, i, false)?;
    }
    Ok(())
}

#[derive(Deserialize)]
struct TestBody {
    to: String,
}

/// `POST /blasts/{id}/test { to }`: the real message to one number or address you typed.
async fn test(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>, Json(t): Json<TestBody>) -> Result<Json<Value>> {
    user.need(Perm::SendBroadcasts)?;
    let b = get_blast(&state, &id).await?;
    let c = Campaign::load(&state).await?;
    let mailing: String = state.settings.get_or("channels.legal.mailing_address", String::new()).await?;
    ready(&b, &mailing, &c)?;
    let to = if b.channel == "sms" { e164(&t.to).ok_or_else(|| invalid("Please type a phone number with its area code."))? } else { email_ok(&t.to).ok_or_else(|| invalid("Please type an email address."))? };
    if provider::practice(&state).await? {
        return Ok(Json(json!({ "practice": true })));
    }
    connected(&state, &b).await?;
    let (ch, addr) = (b.channel.clone(), to.clone());
    let no: i64 = state.db.call(move |c| Ok(c.query_row("SELECT COUNT(*) FROM out_stops WHERE channel = ?1 AND address = ?2", [&ch, &addr], |r| r.get(0))?)).await?;
    if no > 0 {
        return Err(invalid("That one asked for no more messages, so Campaign HQ will not send to it."));
    }
    let first = user.name.split_whitespace().next();
    let img = b.image_url.as_deref().map(|i| file_url(&state, i, false)).transpose()?;
    let res = if b.channel == "sms" {
        let Some(x) = Texter::load(&state).await? else { return Err(invalid("Texting is not connected yet.")) };
        x.send(&state, &to, &sms_text(&b, &c, first, &user.name), img.as_deref()).await
    } else {
        let Some(m) = Mailer::load(&state).await? else { return Err(invalid("Mass email is not connected yet.")) };
        let unsub = state.cfg.url("/u/test");
        let (s, text, html) = email_text(&b, &c, &mailing, first, &user.name, img.as_deref(), &unsub);
        m.send(Mail { id: "test", to: &to, subject: &format!("[Test] {s}"), text: &text, html: &html, unsubscribe: &unsub }).await
    };
    res.map_err(|e| upstream(e.text()))?;
    audit::log(&state, Some(&user), "outreach.test", &format!("{} sent a test of \"{}\"", user.first_name(), b.name), Some(("blast", &id)), json!({})).await?;
    Ok(Json(json!({ "practice": false })))
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct SendBody {
    /// UTC; missing = now.
    send_at: Option<String>,
}

/// `POST /blasts/{id}/send`: asks for a yes when that is on, else lines it up.
async fn send(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>, Json(x): Json<SendBody>) -> Result<Json<Value>> {
    user.need(Perm::SendBroadcasts)?;
    let b = get_blast(&state, &id).await?;
    if b.status != "draft" {
        return Err(conflict("This one was already sent off."));
    }
    let c = Campaign::load(&state).await?;
    let mailing: String = state.settings.get_or("channels.legal.mailing_address", String::new()).await?;
    let practice = provider::practice(&state).await?;
    if !practice {
        ready(&b, &mailing, &c)?;
        connected(&state, &b).await?;
    } else if b.body.trim().is_empty() && b.image_url.is_none() {
        return Err(invalid("Please write the message first."));
    }
    let at = match clean(x.send_at, 40) {
        Some(s) => {
            let t = time::parse(&s).ok_or_else(|| invalid("Please pick a day and time."))?;
            if t < time::now_utc() - chrono::Duration::minutes(5) {
                return Err(invalid("That time has passed. Please pick a later one."));
            }
            Some(time::fmt(t))
        }
        None => None,
    };
    let (f, ch) = (b.filter.clone(), b.channel.clone());
    let who = state.db.call(move |c| count_audience(c, &ch, &f)).await?;
    let n = who["reach"].as_i64().unwrap_or(0);
    if n == 0 {
        return Err(invalid(if b.channel == "sms" { "Nobody on this list can be texted. People must have a number and have agreed to texts." } else { "Nobody on this list can be emailed." }));
    }
    let ask = state.settings.get_or("automations.broadcast_approval", true).await?;
    let to = if ask { "waiting" } else { "scheduled" };
    let (i, a2) = (id.clone(), at.clone());
    let took = state
        .db
        .call(move |c| Ok(c.execute("UPDATE out_blasts SET status = ?2, send_at = ?3, practice = ?4, note = NULL, updated_at = ?5 WHERE id = ?1 AND status = 'draft'", params![i, to, a2, practice, time::now()])?))
        .await?;
    if took == 0 {
        return Err(conflict("This one was already sent off."));
    }
    let kind = if b.channel == "sms" { if b.image_url.is_some() { "picture text" } else { "text" } } else { "email" };
    if ask {
        let shown = if b.channel == "sms" { sms_text(&b, &c, Some("Alex"), "Alex Rivera") } else { format!("{}\n\n{}", b.subject.clone().unwrap_or_default(), fill(&b.body, Some("Alex"), "Alex Rivera")) };
        let made = approvals::request(
            &state,
            NewApproval {
                kind: "broadcast".into(),
                title: format!("Send the {kind} \"{}\"", b.name),
                summary: Some(format!("To {n} {}{}", if n == 1 { "person" } else { "people" }, if practice { " (practice: nothing really goes out)" } else { "" })),
                preview: json!({ "text": shown, "audience": n, "send_at": at }),
                ref_type: Some("blast".into()),
                ref_id: Some(id.clone()),
                requested_by: Some(user.id.clone()),
                for_role: None,
                on_approve_job: Some("outreach.approved".into()),
                on_decline_job: Some("outreach.declined".into()),
                job_payload: json!({ "id": id }),
            },
        )
        .await;
        let ap = match made {
            Ok(a) => a,
            Err(e) => {
                let i = id.clone();
                state.db.call(move |c| Ok(c.execute("UPDATE out_blasts SET status = 'draft' WHERE id = ?1", [&i])?)).await?;
                return Err(e);
            }
        };
        let i = id.clone();
        state.db.call(move |c| Ok(c.execute("UPDATE out_blasts SET approval_id = ?2 WHERE id = ?1", [&i, &ap])?)).await?;
    } else {
        queue_start(&state, &id, at.as_deref()).await?;
    }
    audit::log(&state, Some(&user), "outreach.requested", &format!("{} {} the {kind} \"{}\"", user.first_name(), if ask { "asked for a yes to send" } else { "sent off" }, b.name), Some(("blast", &id)), json!({ "people": n, "practice": practice })).await?;
    blast_changed(&state, &id);
    Ok(Json(json!({ "status": to, "people": n, "practice": practice })))
}

async fn queue_start(state: &AppState, id: &str, at: Option<&str>) -> Result<()> {
    let when = at.and_then(time::parse).unwrap_or_else(time::now_utc);
    state.jobs.enqueue_unique("outreach.start", &format!("outreach.start:{id}"), json!({ "id": id }), when).await?;
    Ok(())
}

async fn decided(state: &AppState, id: &str, yes: bool) -> Result<()> {
    let b = get_blast(state, id).await?;
    if b.status != "waiting" {
        return Ok(());
    }
    let i = id.to_string();
    state
        .db
        .call(move |c| {
            Ok(if yes {
                c.execute("UPDATE out_blasts SET status = 'scheduled' WHERE id = ?1 AND status = 'waiting'", [&i])?
            } else {
                c.execute("UPDATE out_blasts SET status = 'draft', note = 'The answer was no. Change it and ask again.' WHERE id = ?1 AND status = 'waiting'", [&i])?
            })
        })
        .await?;
    if yes {
        queue_start(state, id, b.send_at.as_deref()).await?;
    }
    blast_changed(state, id);
    Ok(())
}

// ------------------------------------------------------------------ Sending

/// Freezes who gets it: one message per number or address, whoever shares it.
async fn start(state: &AppState, id: &str) -> Result<()> {
    let practice = provider::practice(state).await?;
    let i = id.to_string();
    let go = state
        .db
        .tx(move |c| {
            let b = load(c, &i)?;
            if b.status != "scheduled" {
                return Ok(None);
            }
            // Lined up as practice, or while real: a switch in between needs a fresh press of Send.
            if b.practice != practice {
                c.execute("UPDATE out_blasts SET status = 'draft', note = 'Sample data was switched on or off meanwhile. Check it and press Send again.' WHERE id = ?1", [&i])?;
                return Ok(None);
            }
            let (w, v) = b.filter.sql(c)?;
            let (addr, ok) = if b.channel == "sms" { ("p.phone", CAN_TEXT) } else { ("p.email", CAN_EMAIL) };
            let people: Vec<(String, String)> = {
                let mut st = c.prepare(&format!("SELECT p.id, {addr} FROM {FROM} WHERE {w} AND {ok} ORDER BY p.created_at, p.id"))?;
                let v = st.query_map(params_from_iter(v), |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<hq_core::rusqlite::Result<_>>()?;
                v
            };
            let now = time::now();
            for (p, a) in &people {
                let token = (b.channel == "email").then(ids::token);
                c.execute(
                    "INSERT OR IGNORE INTO out_messages (id, blast_id, person_id, channel, direction, address, image_url, status, token, practice, by_id, at) VALUES (?1, ?2, ?3, ?4, 'out', ?5, ?6, 'queued', ?7, ?8, ?9, ?10)",
                    params![ids::new_id("txt"), i, p, b.channel, a, b.image_url, token, practice, b.created_by, now],
                )?;
            }
            let n: i64 = c.query_row("SELECT COUNT(*) FROM out_messages WHERE blast_id = ?1", [&i], |r| r.get(0))?;
            c.execute("UPDATE out_blasts SET status = 'sending', total = ?2, started_at = ?3 WHERE id = ?1", params![i, n, now])?;
            Ok(Some(b.mode))
        })
        .await?;
    blast_changed(state, id);
    if go.as_deref() == Some("all") {
        state.jobs.enqueue_unique("outreach.batch", &format!("outreach.batch:{id}"), json!({ "id": id }), time::now_utc()).await?;
    }
    Ok(())
}

/// The next moment texts may go, when it is outside the hours now.
pub fn wait_until(tz: chrono_tz::Tz) -> Option<chrono::DateTime<chrono::Utc>> {
    use chrono::Timelike;
    let now = time::now_utc();
    let l = now.with_timezone(&tz);
    if (HOURS.0..HOURS.1).contains(&l.hour()) {
        return None;
    }
    let day = if l.hour() >= HOURS.1 { l.date_naive() + chrono::Duration::days(1) } else { l.date_naive() };
    Some(time::local_to_utc(day, chrono::NaiveTime::from_hms_opt(HOURS.0, 0, 0)?, tz))
}

struct Ctx {
    blast: Blast,
    campaign: Campaign,
    mailing: String,
    texter: Option<Texter>,
    mailer: Option<Mailer>,
}

async fn context(state: &AppState, id: &str) -> Result<Ctx> {
    Ok(Ctx {
        blast: get_blast(state, id).await?,
        campaign: Campaign::load(state).await?,
        mailing: state.settings.get_or("channels.legal.mailing_address", String::new()).await?,
        texter: Texter::load(state).await?,
        mailer: Mailer::load(state).await?,
    })
}

/// Takes one waiting message and sends it. `Ok(None)` = someone else took it or it may not go.
async fn deliver(state: &AppState, x: &Ctx, mid: &str) -> Result<std::result::Result<(), String>> {
    let b = &x.blast;
    let (m, bid) = (mid.to_string(), b.id.clone());
    let who = state
        .db
        .tx(move |c| {
            let taken = c.execute(
                "UPDATE out_messages SET status = 'sending', at = ?2 WHERE id = ?1 AND status = 'queued' AND EXISTS (SELECT 1 FROM out_blasts WHERE id = ?3 AND status = 'sending')",
                params![m, time::now(), bid],
            )?;
            if taken == 0 {
                return Ok(None);
            }
            let r: (String, Option<String>, Option<String>, Option<String>, i64, bool) = c.query_row(
                "SELECT o.address, o.token, p.first_name, p.name,
                    (SELECT COUNT(*) FROM out_stops s WHERE s.channel = o.channel AND s.address = o.address) + COALESCE(d.do_not_contact, 0)
                    + (p.id IS NULL) + (CASE o.channel WHEN 'sms' THEN p.no_sms_at ELSE p.no_email_at END IS NOT NULL),
                    o.channel = 'sms' AND COALESCE(p.line_type, '') IN ('landline', 'tollfree')
                 FROM out_messages o LEFT JOIN ppl_people p ON p.id = o.person_id LEFT JOIN ab_donors d ON d.id = p.donor_id WHERE o.id = ?1",
                [&m],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)),
            )?;
            if r.4 > 0 {
                c.execute("UPDATE out_messages SET status = 'blocked', error = 'They opted out.' WHERE id = ?1", [&m])?;
                return Ok(None);
            }
            // Learned after the list was made (a check, an import, a failed text).
            if r.5 {
                c.execute("UPDATE out_messages SET status = 'blocked', error = 'This number is a landline.' WHERE id = ?1", [&m])?;
                return Ok(None);
            }
            Ok(Some(r))
        })
        .await?;
    let Some((addr, token, first, name, _, _)) = who else { return Ok(Ok(())) };
    let name = name.unwrap_or_default();
    let img = b.image_url.as_deref().map(|i| file_url(state, i, b.practice)).transpose()?;
    let (body, res) = if b.channel == "sms" {
        let t = sms_text(b, &x.campaign, first.as_deref(), &name);
        let r = match (&x.texter, b.practice) {
            (_, true) => Ok(String::new()),
            (Some(tx), _) => tx.send(state, &addr, &t, img.as_deref()).await,
            _ => Err(Fail::Setup("Texting is not connected any more. Connect Twilio, then press Resume.".into())),
        };
        (t, r)
    } else {
        let unsub = state.cfg.url(&format!("/u/{}", token.unwrap_or_default()));
        let (s, t, h) = email_text(b, &x.campaign, &x.mailing, first.as_deref(), &name, img.as_deref(), &unsub);
        let r = match (&x.mailer, b.practice) {
            (_, true) => Ok(String::new()),
            (Some(ml), _) => ml.send(Mail { id: mid, to: &addr, subject: &s, text: &t, html: &h, unsubscribe: &unsub }).await,
            _ => Err(Fail::Setup("Mass email is not connected any more. Connect SendGrid, then press Resume.".into())),
        };
        (format!("{s}\n\n{}", fill(&b.body, first.as_deref(), &name)), r)
    };
    let (m, practice, ch) = (mid.to_string(), b.practice, b.channel.clone());
    let mut halt = None;
    let (st, err, pid) = match res {
        Ok(p) => (if practice { "delivered" } else { "sent" }, None, Some(p).filter(|p| !p.is_empty())),
        // Not this person's fault: put it back in line.
        Err(Fail::Setup(e)) => {
            halt = Some(e);
            ("queued", None, None)
        }
        Err(Fail::Stopped) => ("blocked", Some("They opted out.".to_string()), None),
        Err(e) => ("failed", Some(e.text()), None),
    };
    let stopped = st == "blocked";
    state
        .db
        .tx(move |c| {
            // A delivery report can arrive before this line does.
            c.execute("UPDATE out_messages SET status = CASE WHEN status = 'sending' THEN ?2 ELSE status END, error = COALESCE(?3, error), provider_id = ?4, body = ?5 WHERE id = ?1", params![m, st, err, pid, body])?;
            if stopped {
                hooks::stop(c, &ch, &addr, "Replied STOP")?;
            }
            Ok(())
        })
        .await?;
    Ok(match halt {
        Some(h) => Err(h),
        None => Ok(()),
    })
}

async fn hold(state: &AppState, b: &Blast, why: &str) -> Result<()> {
    let (i, w) = (b.id.clone(), why.to_string());
    state.db.call(move |c| Ok(c.execute("UPDATE out_blasts SET status = 'paused', note = ?2 WHERE id = ?1 AND status = 'sending'", [&i, &w])?)).await?;
    let mut n = Notice::new(To::Perm(Perm::SendBroadcasts), "problem", &format!("\"{}\" is paused", b.name));
    n.body = Some(why.to_string());
    n.route = Some(format!("/outreach/{}", b.id));
    notify::send(state, n).await?;
    blast_changed(state, &b.id);
    Ok(())
}

async fn batch(state: &AppState, id: &str) -> Result<()> {
    let x = context(state, id).await?;
    let b = &x.blast;
    // Stopped while one was on its way: nothing else will ever look at that one again.
    if b.status == "cancelled" {
        return sweep(state, id).await;
    }
    if b.status != "sending" || b.mode == "one" {
        return Ok(());
    }
    if b.practice != provider::practice(state).await? {
        return hold(state, b, "Sample data was switched on or off. Cancel this one and make a new one.").await;
    }
    if b.channel == "sms" && !b.practice {
        if let Some(t) = wait_until(time::tz(state)) {
            // Say so, or it looks stuck at "Sending" all night.
            note(state, id, Some(QUIET_NOTE)).await?;
            state.jobs.enqueue_at("outreach.batch", json!({ "id": id }), t).await?;
            return Ok(());
        }
        if b.note.as_deref() == Some(QUIET_NOTE) {
            note(state, id, None).await?;
        }
    }
    let i = id.to_string();
    let ids: Vec<String> = state
        .db
        .call(move |c| {
            leftovers(c, &i)?;
            let mut st = c.prepare("SELECT id FROM out_messages WHERE blast_id = ?1 AND status = 'queued' ORDER BY id LIMIT ?2")?;
            let v = st.query_map(params![i, if b_fast(c, &i)? { 200 } else { BATCH }], |r| r.get(0))?.collect::<hq_core::rusqlite::Result<_>>()?;
            Ok(v)
        })
        .await?;
    if ids.is_empty() {
        let i = id.to_string();
        let open: i64 = state.db.call(move |c| Ok(c.query_row("SELECT COUNT(*) FROM out_messages WHERE blast_id = ?1 AND status = 'sending'", [&i], |r| r.get(0))?)).await?;
        if open > 0 {
            // Another run is still sending one, or a crash left it: look again in a while.
            state.jobs.enqueue_at("outreach.batch", json!({ "id": id }), time::now_utc() + chrono::Duration::minutes(2)).await?;
            return Ok(());
        }
        return finish(state, b).await;
    }
    let pace = if b.practice { 0 } else { state.settings.get_or("outreach.pause_ms", if b.channel == "sms" { 1000i64 } else { 100 }).await? };
    for m in &ids {
        if let Err(why) = deliver(state, &x, m).await? {
            return hold(state, b, &why).await;
        }
        if pace > 0 {
            tokio::time::sleep(Duration::from_millis(pace as u64)).await;
        }
    }
    blast_changed(state, id);
    state.jobs.enqueue_at("outreach.batch", json!({ "id": id }), time::now_utc()).await?;
    Ok(())
}

/// Left over from a crash: it may have gone, so it is never sent again. A fresh one is still being sent.
fn leftovers(c: &Connection, id: &str) -> Result<()> {
    c.execute(
        "UPDATE out_messages SET status = 'failed', error = 'Campaign HQ was closed while sending, so this one may or may not have gone.' WHERE blast_id = ?1 AND status = 'sending' AND at < ?2",
        params![id, time::fmt(time::now_utc() - chrono::Duration::minutes(5))],
    )?;
    Ok(())
}

/// For a stopped one: clears the leftovers, and looks again later while any is still marked "Sending".
async fn sweep(state: &AppState, id: &str) -> Result<()> {
    let i = id.to_string();
    let open: i64 = state
        .db
        .call(move |c| {
            leftovers(c, &i)?;
            Ok(c.query_row("SELECT COUNT(*) FROM out_messages WHERE blast_id = ?1 AND status = 'sending'", [&i], |r| r.get(0))?)
        })
        .await?;
    if open > 0 {
        state.jobs.enqueue_at("outreach.batch", json!({ "id": id }), time::now_utc() + chrono::Duration::minutes(6)).await?;
    }
    blast_changed(state, id);
    Ok(())
}

const QUIET_NOTE: &str = "Texts only go between 9 AM and 8 PM. The rest goes out by itself when that time comes.";

async fn note(state: &AppState, id: &str, text: Option<&'static str>) -> Result<()> {
    let i = id.to_string();
    state.db.call(move |c| Ok(c.execute("UPDATE out_blasts SET note = ?2 WHERE id = ?1 AND status = 'sending'", params![i, text])?)).await?;
    blast_changed(state, id);
    Ok(())
}

fn b_fast(c: &Connection, id: &str) -> Result<bool> {
    Ok(c.query_row("SELECT practice FROM out_blasts WHERE id = ?1", [id], |r| r.get(0))?)
}

async fn finish(state: &AppState, b: &Blast) -> Result<()> {
    let i = b.id.clone();
    let done = state
        .db
        .call(move |c| {
            Ok(c.execute(
                "UPDATE out_blasts SET status = 'sent', finished_at = ?2 WHERE id = ?1 AND status = 'sending' AND NOT EXISTS (SELECT 1 FROM out_messages WHERE blast_id = ?1 AND status IN ('queued', 'sending'))",
                params![i, time::now()],
            )?)
        })
        .await?;
    if done > 0 {
        let mut n = Notice::new(To::Perm(Perm::SendBroadcasts), "automation", &format!("\"{}\" is sent{}", b.name, if b.practice { " (practice)" } else { "" }));
        n.route = Some(format!("/outreach/{}", b.id));
        notify::send(state, n).await?;
        blast_changed(state, &b.id);
    }
    Ok(())
}

async fn flip(state: &AppState, id: &str, from: &[&str], to: &str, sorry: &str) -> Result<()> {
    let b = get_blast(state, id).await?;
    if !from.contains(&b.status.as_str()) {
        return Err(conflict(sorry.to_string()));
    }
    let (i, was, to) = (id.to_string(), b.status, to.to_string());
    let n = state.db.call(move |c| Ok(c.execute("UPDATE out_blasts SET status = ?2, note = NULL, updated_at = ?4 WHERE id = ?1 AND status = ?3", params![i, to, was, time::now()])?)).await?;
    if n == 0 {
        return Err(conflict("It changed just now. Please look again."));
    }
    blast_changed(state, id);
    Ok(())
}

async fn pause(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    user.need(Perm::SendBroadcasts)?;
    flip(&state, &id, &["sending"], "paused", "It is not sending right now.").await?;
    Ok(Json(json!({ "ok": true })))
}

async fn resume(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    user.need(Perm::SendBroadcasts)?;
    flip(&state, &id, &["paused"], "sending", "It is not paused.").await?;
    state.jobs.enqueue_at("outreach.batch", json!({ "id": id }), time::now_utc()).await?;
    Ok(Json(json!({ "ok": true })))
}

async fn cancel(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    user.need(Perm::SendBroadcasts)?;
    let b = get_blast(&state, &id).await?;
    // Nothing went out yet: back to a draft. Partly sent: stopped for good.
    let to = if b.started_at.is_none() { "draft" } else { "cancelled" };
    flip(&state, &id, &["waiting", "scheduled", "sending", "paused"], to, "There is nothing to cancel.").await?;
    if let Some(a) = &b.approval_id {
        approvals::cancel(&state, a).await?;
    }
    state.jobs.cancel_key(&format!("outreach.start:{id}")).await?;
    let i = id.clone();
    state.db.call(move |c| Ok(c.execute("UPDATE out_messages SET status = 'blocked', error = 'Cancelled before it went.' WHERE blast_id = ?1 AND status = 'queued'", [&i])?)).await?;
    if to == "cancelled" {
        sweep(&state, &id).await?;
    }
    audit::log(&state, Some(&user), "outreach.cancelled", &format!("{} stopped \"{}\"", user.first_name(), b.name), Some(("blast", &id)), json!({})).await?;
    Ok(Json(json!({ "status": to })))
}

/// `GET /blasts/{id}/next` (person to person): the next text, ready to look at.
async fn next_one(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    user.need(Perm::SendBroadcasts)?;
    let camp = Campaign::load(&state).await?;
    let v = state
        .db
        .call(move |c| {
            let b = load(c, &id)?;
            let left: i64 = c.query_row("SELECT COUNT(*) FROM out_messages WHERE blast_id = ?1 AND status = 'queued'", [&id], |r| r.get(0))?;
            let row: Option<(String, String, Option<String>, String)> = c
                .query_row(
                    "SELECT o.id, p.name, p.first_name, o.address FROM out_messages o JOIN ppl_people p ON p.id = o.person_id WHERE o.blast_id = ?1 AND o.status = 'queued' ORDER BY o.id LIMIT 1",
                    [&id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
                )
                .optional()?;
            Ok(json!({ "left": left, "total": b.total, "next": row.map(|(m, n, f, a)| json!({ "message_id": m, "name": n, "address": a, "text": sms_text(&b, &camp, f.as_deref(), &n) })) }))
        })
        .await?;
    Ok(Json(v))
}

#[derive(Deserialize)]
struct One {
    message_id: String,
    #[serde(default)]
    skip: bool,
}

async fn send_one(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>, Json(o): Json<One>) -> Result<Json<Value>> {
    user.need(Perm::SendBroadcasts)?;
    let x = context(&state, &id).await?;
    if x.blast.mode != "one" || x.blast.status != "sending" {
        return Err(conflict("This one is not being sent person to person right now."));
    }
    let (m, b) = (o.message_id.clone(), id.clone());
    let mine: i64 = state.db.call(move |c| Ok(c.query_row("SELECT COUNT(*) FROM out_messages WHERE id = ?1 AND blast_id = ?2", [&m, &b], |r| r.get(0))?)).await?;
    if mine == 0 {
        return Err(not_found("message"));
    }
    if o.skip {
        let m = o.message_id.clone();
        state.db.call(move |c| Ok(c.execute("UPDATE out_messages SET status = 'blocked', error = 'Skipped.' WHERE id = ?1 AND status = 'queued'", [&m])?)).await?;
    } else {
        if x.blast.practice != provider::practice(&state).await? {
            return Err(conflict("Sample data was switched on or off. Cancel this one and make a new one."));
        }
        if !x.blast.practice && wait_until(time::tz(&state)).is_some() {
            return Err(invalid("It is outside texting hours (9 AM to 8 PM). Please carry on tomorrow."));
        }
        if let Err(why) = deliver(&state, &x, &o.message_id).await? {
            return Err(upstream(why));
        }
    }
    finish(&state, &x.blast).await?;
    blast_changed(&state, &id);
    Ok(Json(json!({ "ok": true })))
}
