//! `/api/people`: the contacts, their notes and tags, lists, and the spreadsheet import. Donor names are in here, so
//! everything needs ViewDonors (viewers never see it).

use hq_core::axum::extract::DefaultBodyLimit;
use hq_core::axum::http::header;
use hq_core::axum::response::{IntoResponse, Response};
use hq_core::prelude::*;
use hq_core::rusqlite::params_from_iter;

use base64::Engine as _;

use crate::filter::{Filter, CAN_EMAIL, CAN_TEXT, FROM};
use crate::{clean, e164, email_ok};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/", get(list).post(create))
        .route("/facets", get(facets))
        .route("/bulk", post(bulk))
        .route("/import", post(import).layer(DefaultBodyLimit::max(30 * 1024 * 1024)))
        .route("/merges/{id}/undo", post(crate::merge::undo))
        .route("/export.csv", get(export))
        .route("/lines", get(crate::lines::state_of).post(crate::lines::check))
        .route("/notes/{id}", patch(edit_note).delete(delete_note))
        .route("/lists", get(lists).post(create_list))
        .route("/lists/{id}", get(get_list).patch(update_list).delete(delete_list))
        .route("/lists/{id}/people", post(list_people))
        .merge(crate::pathways::routes())
        .route("/{id}", get(detail).patch(update).delete(remove))
        .route("/{id}/notes", post(add_note))
        .route("/{id}/people", post(org_people))
        .route("/{id}/merge", post(crate::merge::merge))
}

pub(crate) fn changed(state: &AppState, id: &str) {
    state.bus.publish("people.person.changed", json!({ "id": id }));
}

pub(crate) fn exists(c: &Connection, id: &str) -> Result<()> {
    let n: i64 = c.query_row("SELECT COUNT(*) FROM ppl_people WHERE id = ?1 AND merged_into IS NULL", [id], |r| r.get(0))?;
    if n == 0 {
        return Err(not_found("contact"));
    }
    Ok(())
}

const COLS: &str = "p.id, p.kind, p.name, p.first_name, p.email, p.phone, p.city, p.state, p.source, p.donor_id, p.contact_id, p.created_at, p.line_type,
    p.no_sms_at, p.no_email_at, COALESCE(d.total_cents, 0) AS total_cents, COALESCE(d.gift_count, 0) AS gifts, d.last_gift_at, COALESCE(d.recurring_active, 0) AS monthly,
    COALESCE(d.do_not_contact, 0) AS do_not_contact, m.username,
    (SELECT json_group_array(tag) FROM (SELECT tag FROM ppl_tags t WHERE t.person_id = p.id ORDER BY tag)) AS tags_json,
    (SELECT COUNT(*) FROM ppl_notes n WHERE n.person_id = p.id) AS notes,
    (SELECT body FROM ppl_notes n WHERE n.person_id = p.id ORDER BY n.at DESC LIMIT 1) AS last_note,
    (SELECT MAX(at) FROM ppl_notes n WHERE n.person_id = p.id) AS last_note_at,
    (SELECT o.name FROM ppl_org_people op JOIN ppl_people o ON o.id = op.org_id WHERE op.person_id = p.id LIMIT 1) AS org,
    (SELECT x.name FROM ppl_org_people op JOIN ppl_people x ON x.id = op.person_id WHERE op.org_id = p.id ORDER BY x.name LIMIT 1) AS main_contact";

fn cols() -> String {
    format!("{COLS}, {CAN_TEXT} AS can_text, {CAN_EMAIL} AS can_email")
}

/// `tags_json` as `tags`.
fn tidy(mut v: Value) -> Value {
    // `db::rows` may have read the `_json` column already.
    let t = match v["tags_json"].take() {
        Value::String(s) => serde_json::from_str(&s).unwrap_or_else(|_| json!([])),
        Value::Null => v.get("tags").cloned().filter(Value::is_array).unwrap_or_else(|| json!([])),
        other => other,
    };
    v["tags"] = t;
    if let Some(o) = v.as_object_mut() {
        o.remove("tags_json");
        for k in ["can_text", "can_email", "monthly", "do_not_contact"] {
            let b = o.get(k).and_then(|x| x.as_i64()).unwrap_or(0) != 0;
            o.insert(k.into(), Value::Bool(b));
        }
    }
    v
}

fn order(sort: &str) -> Result<&'static str> {
    Ok(match sort {
        "" | "name" => "p.name COLLATE FOLD, p.id",
        "newest" => "p.created_at DESC, p.id",
        "gave" => "COALESCE(d.total_cents, 0) DESC, p.name COLLATE FOLD",
        "last_gift" => "d.last_gift_at IS NULL, d.last_gift_at DESC, p.name COLLATE FOLD",
        "noted" => "last_note_at IS NULL, last_note_at DESC, p.name COLLATE FOLD",
        "city" => "p.city IS NULL, p.city COLLATE FOLD, p.name COLLATE FOLD",
        _ => return Err(invalid("Please pick one of the ways to sort.")),
    })
}

#[derive(Deserialize)]
struct ListQ {
    #[serde(default)]
    sort: String,
    limit: Option<i64>,
    offset: Option<i64>,
}

/// `GET /api/people?q=&source=&tag=&can=&gave=&list=&sort=&limit=&offset=`: `{ items, total }`.
async fn list(State(state): State<AppState>, AuthUser(user): AuthUser, Query(f): Query<Filter>, Query(q): Query<ListQ>) -> Result<Json<Value>> {
    user.need(Perm::ViewDonors)?;
    let ord = order(&q.sort)?;
    let (limit, offset) = (q.limit.unwrap_or(60).clamp(1, 500), q.offset.unwrap_or(0).max(0));
    let out = state
        .db
        .call(move |c| {
            let (w, v) = f.sql(c)?;
            let items = db::rows(c, &format!("SELECT {} FROM {FROM} WHERE {w} ORDER BY {ord} LIMIT {limit} OFFSET {offset}", cols()), params_from_iter(v))?;
            Ok(json!({ "items": items.into_iter().map(tidy).collect::<Vec<_>>(), "total": f.count(c)? }))
        })
        .await?;
    Ok(Json(out))
}

/// `GET /api/people/facets`: tags with counts, places, and how many can be reached.
async fn facets(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    user.need(Perm::ViewDonors)?;
    let v = state
        .db
        .call(|c| {
            let one = |w: &str| -> Result<i64> { Ok(c.query_row(&format!("SELECT COUNT(*) FROM {FROM} WHERE p.merged_into IS NULL AND {w}"), [], |r| r.get(0))?) };
            Ok(json!({
                "tags": db::rows(c, "SELECT tag, COUNT(*) AS n FROM ppl_tags GROUP BY tag ORDER BY n DESC, tag LIMIT 200", [])?,
                "cities": db::rows(c, "SELECT city, COUNT(*) AS n FROM ppl_people WHERE city IS NOT NULL AND merged_into IS NULL GROUP BY city COLLATE NOCASE ORDER BY n DESC LIMIT 60", [])?,
                "total": one("1")?, "orgs": one("p.kind = 'org'")?, "donors": one("p.donor_id IS NOT NULL")?, "dms": one("p.contact_id IS NOT NULL")?,
                "can_text": one(CAN_TEXT)?, "landlines": one("p.line_type = 'landline'")?, "unchecked": one("p.phone IS NOT NULL AND p.line_type IS NULL")?, "can_email": one(CAN_EMAIL)?,
            }))
        })
        .await?;
    Ok(Json(v))
}

#[derive(Deserialize, Default)]
#[serde(default)]
pub struct PersonBody {
    kind: Option<String>,
    name: Option<String>,
    email: Option<String>,
    phone: Option<String>,
    website: Option<String>,
    address: Option<String>,
    city: Option<String>,
    state: Option<String>,
    zip: Option<String>,
    /// They agreed to campaign texts, and how ("Signed the sheet at the fair").
    sms_ok: Option<bool>,
    sms_ok_how: Option<String>,
    /// Stop texting or emailing them.
    no_sms: Option<bool>,
    no_email: Option<bool>,
    tags: Option<Vec<String>>,
    note: Option<String>,
    list_id: Option<String>,
}

fn check_email(s: &Option<String>) -> Result<Option<String>> {
    match clean(s.clone(), 254) {
        None => Ok(None),
        Some(e) => email_ok(&e).map(Some).ok_or_else(|| invalid("That email address does not look right.")),
    }
}

fn check_phone(s: &Option<String>) -> Result<Option<String>> {
    match clean(s.clone(), 40) {
        None => Ok(None),
        Some(p) => e164(&p).map(Some).ok_or_else(|| invalid("Please type the phone number with its area code, like 303-555-0142.")),
    }
}

fn check_site(s: &Option<String>) -> Result<Option<String>> {
    let Some(w) = clean(s.clone(), 300) else { return Ok(None) };
    let full = if w.contains("://") { w } else { format!("https://{w}") };
    match url::Url::parse(&full) {
        Ok(u) if matches!(u.scheme(), "http" | "https") && u.host_str().is_some_and(|h| h.contains('.')) => Ok(Some(full)),
        _ => Err(invalid("That website address does not look right.")),
    }
}

pub(crate) fn set_tags(c: &Connection, id: &str, tags: &[String]) -> Result<()> {
    c.execute("DELETE FROM ppl_tags WHERE person_id = ?1", [id])?;
    for t in tags.iter().filter_map(|t| clean(Some(t.clone()), 40)).take(40) {
        c.execute("INSERT OR IGNORE INTO ppl_tags (person_id, tag) VALUES (?1, ?2)", [id, t.as_str()])?;
    }
    Ok(())
}

fn write_note(c: &Connection, person: &str, body: &str, user: &User) -> Result<String> {
    let id = ids::new_id("pnt");
    c.execute(
        "INSERT INTO ppl_notes (id, person_id, body, by_id, by_name, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![id, person, body, user.id, user.name, time::now()],
    )?;
    Ok(id)
}

/// `POST /api/people`: a person or an organization typed in by hand.
async fn create(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<PersonBody>) -> Result<Json<Value>> {
    user.need(Perm::ViewDonors)?;
    let name = clean(b.name.clone(), 160).ok_or_else(|| invalid("Please type a name."))?;
    let kind = if b.kind.as_deref() == Some("org") { "org" } else { "person" };
    let (email, phone, site) = (check_email(&b.email)?, check_phone(&b.phone)?, check_site(&b.website)?);
    let u = user.clone();
    let id = state
        .db
        .tx(move |c| {
            if kind == "person" {
                let twin: Option<String> = c
                    .query_row("SELECT name FROM ppl_people WHERE email = ?1 AND ?1 IS NOT NULL AND kind = 'person' AND merged_into IS NULL", [&email], |r| r.get(0))
                    .optional()?;
                if let Some(t) = twin {
                    return Err(conflict(format!("{t} is already here with that email address. Search for them instead.")));
                }
            }
            let id = ids::new_id("ppl");
            let first = (kind == "person").then(|| name.split_whitespace().next().unwrap_or("").to_string());
            let ok = b.sms_ok.unwrap_or(false);
            c.execute(
                "INSERT INTO ppl_people (id, kind, name, first_name, email, phone, website, address, city, state, zip, source, sms_ok, sms_ok_how, created_by, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, 'manual', ?12, ?13, ?14, ?15, ?15)",
                params![id, kind, name, first, email, phone, site, clean(b.address, 200), clean(b.city, 80), clean(b.state, 40), clean(b.zip, 12), ok,
                    ok.then(|| clean(b.sms_ok_how, 160).unwrap_or_else(|| format!("Added by {}", u.name))), u.id, time::now()],
            )?;
            set_tags(c, &id, &b.tags.unwrap_or_default())?;
            if let Some(n) = clean(b.note, 5000) {
                write_note(c, &id, &n, &u)?;
            }
            if let Some(l) = b.list_id.filter(|l| !l.is_empty()) {
                add_to_list(c, &l, std::slice::from_ref(&id))?;
            }
            Ok(id)
        })
        .await?;
    changed(&state, &id);
    Ok(Json(json!({ "id": id })))
}

/// `GET /api/people/{id}`: everything about one contact, with one timeline of gifts, calls, texts, emails and notes.
async fn detail(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    user.need(Perm::ViewDonors)?;
    let v = state
        .db
        .call(move |c| {
            hq_imports::text::prepare(c)?;
            let mut p = db::row(
                c,
                &format!("SELECT {}, p.website, p.address, p.zip, p.sms_ok, p.sms_ok_how, p.no_sms_why, p.no_email_why, p.line_carrier, p.line_from, p.line_at, d.occupation, d.employer FROM {FROM} WHERE p.id = ?1 AND p.merged_into IS NULL", cols()),
                [&id],
            )?
            .map(tidy)
            .ok_or_else(|| not_found("contact"))?;
            p["sms_ok"] = Value::Bool(p["sms_ok"].as_i64() == Some(1));
            p["note_list"] = json!(db::rows(c, "SELECT id, body, by_id, by_name, at, edited_at FROM ppl_notes WHERE person_id = ?1 ORDER BY at DESC", [&id])?);
            p["people"] = json!(db::rows(c, "SELECT x.id, x.name, x.phone, x.email FROM ppl_org_people o JOIN ppl_people x ON x.id = o.person_id WHERE o.org_id = ?1 ORDER BY x.name", [&id])?);
            p["orgs"] = json!(db::rows(c, "SELECT x.id, x.name FROM ppl_org_people o JOIN ppl_people x ON x.id = o.org_id WHERE o.person_id = ?1 ORDER BY x.name", [&id])?);
            p["lists"] = json!(db::rows(c, "SELECT l.id, l.name, l.tone FROM ppl_list_people lp JOIN ppl_lists l ON l.id = lp.list_id WHERE lp.person_id = ?1 ORDER BY l.name", [&id])?);
            p["cards"] = json!(db::rows(
                c,
                "SELECT k.id, k.path_id, k.stage_id, a.name AS path, s.name AS stage, s.tone, k.assigned_to, u.name AS assigned_name
                 FROM ppl_cards k JOIN ppl_paths a ON a.id = k.path_id JOIN ppl_stages s ON s.id = k.stage_id LEFT JOIN users u ON u.id = k.assigned_to WHERE k.person_id = ?1 ORDER BY a.name",
                [&id]
            )?);
            let donor = p["donor_id"].as_str().unwrap_or("").to_string();
            let mut line: Vec<Value> = db::rows(
                c,
                "SELECT 'gift' AS kind, paid_at AS at, amount_cents AS cents, refcode AS text FROM ab_contributions WHERE donor_id = ?1 AND donor_id != '' ORDER BY paid_at DESC LIMIT 40",
                [&donor],
            )?;
            line.extend(db::rows(
                c,
                "SELECT 'call' AS kind, called_at AS at, pledged_cents AS cents, status AS text, notes AS body FROM fr_call_items WHERE donor_id = ?1 AND donor_id != '' AND called_at IS NOT NULL ORDER BY called_at DESC LIMIT 20",
                [&donor],
            )?);
            line.extend(db::rows(c, "SELECT channel AS kind, direction, at, body, status AS text FROM out_messages WHERE person_id = ?1 AND status != 'queued' ORDER BY at DESC LIMIT 40", [&id])?);
            line.extend(db::rows(c, "SELECT 'move' AS kind, at, what AS text, by_name AS body FROM ppl_moves WHERE person_id = ?1 ORDER BY at DESC LIMIT 20", [&id])?);
            line.extend(knocks(c, &id)?);
            line.sort_by(|a, b| b["at"].as_str().unwrap_or("").cmp(a["at"].as_str().unwrap_or("")));
            line.truncate(60);
            p["timeline"] = json!(&line);
            facts(c, &mut p, &id, &donor)?;
            let door = line.iter().filter(|t| t["kind"] == "door" && t["text"] == "Talked").filter_map(|t| t["at"].as_str()).max();
            if door > p["last_talked"].as_str() {
                p["last_talked"] = json!(door);
            }
            p["merges"] = json!(db::rows(c, "SELECT id, gone_name, by_name, at FROM ppl_merges WHERE keep_id = ?1 ORDER BY at DESC", [&id])?);
            p["dupes"] = json!(db::rows(
                c,
                "SELECT x.id, x.name, x.phone, x.email, x.city FROM ppl_people x JOIN ppl_people p ON p.id = ?1
                 WHERE x.id != p.id AND x.merged_into IS NULL AND x.kind = p.kind AND NOT (x.donor_id IS NOT NULL AND p.donor_id IS NOT NULL) AND NOT (x.contact_id IS NOT NULL AND p.contact_id IS NOT NULL)
                   AND (x.id IN (SELECT id FROM ppl_people WHERE name = p.name COLLATE FOLD) OR x.id IN (SELECT id FROM ppl_people WHERE email = p.email)
                        OR x.id IN (SELECT id FROM ppl_people WHERE phone = p.phone AND substr(name, 1, 3) = substr(p.name, 1, 3) COLLATE FOLD))
                 ORDER BY x.name LIMIT 4",
                [&id]
            )?);
            Ok(p)
        })
        .await?;
    Ok(Json(v))
}

/// Door knocks (Field) for the same person: matched by donor, social media contact, email, or phone and first name.
fn knocks(c: &Connection, id: &str) -> Result<Vec<Value>> {
    let there: i64 = c.query_row("SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'imp_events'", [], |r| r.get(0))?;
    if there == 0 {
        return Ok(Vec::new());
    }
    db::rows(
        c,
        "SELECT 'door' AS kind, e.at, e.result AS text, e.detail AS body, e.by_name FROM imp_events e
         WHERE e.kind = 'door' AND e.person_id IN (
            SELECT i.id FROM ppl_people p JOIN imp_people i ON i.donor_id = p.donor_id WHERE p.id = ?1
            UNION SELECT i.id FROM ppl_people p JOIN imp_people i ON i.contact_id = p.contact_id WHERE p.id = ?1
            UNION SELECT i.id FROM ppl_people p JOIN imp_people i ON i.email = p.email WHERE p.id = ?1
            UNION SELECT i.id FROM ppl_people p JOIN imp_people i ON i.phone IN (p.phone, substr(p.phone, 3)) AND i.first_name = p.first_name COLLATE FOLD WHERE p.id = ?1)
         ORDER BY e.at DESC LIMIT 20",
        [id],
    )
}

/// How long they have been a contact, and when somebody last actually talked with them (a call that was answered, a
/// text or message either way; mass messages and unanswered calls don't count).
fn facts(c: &Connection, p: &mut Value, id: &str, donor: &str) -> Result<()> {
    let one = |sql: &str, key: &str| -> Result<Option<String>> { Ok(c.query_row(sql, [key], |r| r.get::<_, Option<String>>(0)).optional()?.flatten()) };
    let contact = p["contact_id"].as_str().unwrap_or("").to_string();
    let since = [
        p["created_at"].as_str().map(str::to_string),
        one("SELECT first_gift_at FROM ab_donors WHERE id = ?1", donor)?,
        one("SELECT first_seen_at FROM msg_contacts WHERE id = ?1", &contact)?,
    ]
    .into_iter()
    .flatten()
    .min();
    let talked = [
        one("SELECT MAX(called_at) FROM fr_call_items WHERE donor_id = ?1 AND donor_id != '' AND status NOT IN ('no_answer', 'left_message', 'todo', 'skipped')", donor)?,
        one("SELECT MAX(at) FROM out_messages WHERE person_id = ?1 AND blast_id IS NULL AND status NOT IN ('queued', 'failed', 'blocked')", id)?,
        one("SELECT last_message_at FROM msg_contacts WHERE id = ?1", &contact)?,
    ]
    .into_iter()
    .flatten()
    .max();
    p["since"] = json!(since);
    p["last_talked"] = json!(talked);
    Ok(())
}

/// `PATCH /api/people/{id}`: only the boxes sent change; an empty box clears it.
async fn update(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>, Json(b): Json<PersonBody>) -> Result<Json<Value>> {
    user.need(Perm::ViewDonors)?;
    let (pid, u) = (id.clone(), user.clone());
    let email = check_email(&b.email)?;
    let phone = check_phone(&b.phone)?;
    let site = check_site(&b.website)?;
    state
        .db
        .tx(move |c| {
            exists(c, &pid)?;
            let now = time::now();
            let put = |col: &str, v: Option<String>| c.execute(&format!("UPDATE ppl_people SET {col} = ?2, updated_at = ?3 WHERE id = ?1"), params![pid, v, now]);
            if let Some(n) = b.name {
                let n = clean(Some(n), 160).ok_or_else(|| invalid("Please type a name."))?;
                let first = n.split_whitespace().next().map(str::to_string);
                put("name", Some(n))?;
                put("first_name", first)?;
            }
            if b.email.is_some() {
                put("email", email)?;
            }
            if b.phone.is_some() {
                // A new number has not agreed to anything yet.
                c.execute("UPDATE ppl_people SET sms_ok = 0, sms_ok_how = NULL, line_type = NULL, line_carrier = NULL, line_from = NULL, line_at = NULL WHERE id = ?1 AND COALESCE(phone, '') != COALESCE(?2, '')", params![pid, phone])?;
                put("phone", phone)?;
            }
            if b.website.is_some() {
                put("website", site)?;
            }
            for (col, v, max) in [("address", b.address, 200), ("city", b.city, 80), ("state", b.state, 40), ("zip", b.zip, 12)] {
                if v.is_some() {
                    put(col, clean(v, max))?;
                }
            }
            if let Some(ok) = b.sms_ok {
                c.execute(
                    "UPDATE ppl_people SET sms_ok = ?2, sms_ok_how = ?3, updated_at = ?4 WHERE id = ?1",
                    params![pid, ok, ok.then(|| clean(b.sms_ok_how, 160).unwrap_or_else(|| format!("Marked by {}", u.name))), now],
                )?;
            }
            for (chan, flag) in [("sms", b.no_sms), ("email", b.no_email)] {
                let Some(stop) = flag else { continue };
                let addr: Option<String> = c.query_row(&format!("SELECT {} FROM ppl_people WHERE id = ?1", if chan == "sms" { "phone" } else { "email" }), [&pid], |r| r.get(0))?;
                if stop {
                    if let Some(a) = addr {
                        crate::hooks::stop(c, chan, &a, "Marked by your team")?;
                    }
                    c.execute(&format!("UPDATE ppl_people SET no_{chan}_at = COALESCE(no_{chan}_at, ?2), no_{chan}_why = COALESCE(no_{chan}_why, 'Marked by your team') WHERE id = ?1"), params![pid, now])?;
                } else {
                    // Their own STOP can only be undone by them.
                    let own: i64 = c.query_row("SELECT COUNT(*) FROM out_stops WHERE channel = ?1 AND address = ?2 AND why != 'Marked by your team'", params![chan, addr], |r| r.get(0))?;
                    if own > 0 {
                        return Err(invalid(if chan == "sms" { "They replied STOP themselves. Only they can turn texts back on, by texting START." } else { "They unsubscribed themselves, so emails stay off." }));
                    }
                    c.execute("DELETE FROM out_stops WHERE channel = ?1 AND address = ?2", params![chan, addr])?;
                    c.execute(&format!("UPDATE ppl_people SET no_{chan}_at = NULL, no_{chan}_why = NULL WHERE id = ?1"), [&pid])?;
                }
            }
            if let Some(t) = b.tags {
                set_tags(c, &pid, &t)?;
            }
            Ok(())
        })
        .await?;
    changed(&state, &id);
    Ok(Json(json!({ "ok": true })))
}

/// `DELETE /api/people/{id}`: contacts a person or a file added. Donors and DM contacts belong to their own records.
async fn remove(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    user.need(Perm::EditFundraising)?;
    let pid = id.clone();
    state
        .db
        .tx(move |c| {
            exists(c, &pid)?;
            let n = c.execute("DELETE FROM ppl_people WHERE id = ?1 AND donor_id IS NULL AND contact_id IS NULL", [&pid])?;
            if n == 0 {
                return Err(invalid("This contact comes from your donors or DMs, so it can't be deleted here. You can tag them or stop texts and emails."));
            }
            c.execute("DELETE FROM ppl_people WHERE merged_into = ?1", [&pid])?;
            c.execute("DELETE FROM ppl_merges WHERE keep_id = ?1", [&pid])?;
            for (t, col) in [("ppl_notes", "person_id"), ("ppl_tags", "person_id"), ("ppl_list_people", "person_id"), ("ppl_cards", "person_id"), ("ppl_org_people", "person_id"), ("ppl_org_people", "org_id"), ("ppl_moves", "person_id")] {
                c.execute(&format!("DELETE FROM {t} WHERE {col} = ?1"), [&pid])?;
            }
            Ok(())
        })
        .await?;
    changed(&state, &id);
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
struct NoteBody {
    body: String,
}

async fn add_note(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>, Json(b): Json<NoteBody>) -> Result<Json<Value>> {
    user.need(Perm::ViewDonors)?;
    let body = clean(Some(b.body), 5000).ok_or_else(|| invalid("Please type the note."))?;
    let pid = id.clone();
    let nid = state
        .db
        .call(move |c| {
            exists(c, &pid)?;
            write_note(c, &pid, &body, &user)
        })
        .await?;
    changed(&state, &id);
    Ok(Json(json!({ "id": nid })))
}

/// The person who wrote it, or someone who runs the campaign's people.
fn own_note(c: &Connection, id: &str, user: &User) -> Result<String> {
    let (person, by): (String, Option<String>) =
        c.query_row("SELECT person_id, by_id FROM ppl_notes WHERE id = ?1", [id], |r| Ok((r.get(0)?, r.get(1)?))).optional()?.ok_or_else(|| not_found("note"))?;
    if by.as_deref() != Some(&user.id) && !user.can(Perm::ManagePeople) {
        return Err(forbidden("Only the person who wrote this note, or an admin, can change it."));
    }
    Ok(person)
}

async fn edit_note(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>, Json(b): Json<NoteBody>) -> Result<Json<Value>> {
    user.need(Perm::ViewDonors)?;
    let body = clean(Some(b.body), 5000).ok_or_else(|| invalid("Please type the note."))?;
    let person = state
        .db
        .call(move |c| {
            let p = own_note(c, &id, &user)?;
            c.execute("UPDATE ppl_notes SET body = ?2, edited_at = ?3 WHERE id = ?1", params![id, body, time::now()])?;
            Ok(p)
        })
        .await?;
    changed(&state, &person);
    Ok(Json(json!({ "ok": true })))
}

async fn delete_note(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    user.need(Perm::ViewDonors)?;
    let person = state
        .db
        .call(move |c| {
            let p = own_note(c, &id, &user)?;
            c.execute("DELETE FROM ppl_notes WHERE id = ?1", [&id])?;
            Ok(p)
        })
        .await?;
    changed(&state, &person);
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
struct OrgPeople {
    #[serde(default)]
    add: Vec<String>,
    #[serde(default)]
    remove: Vec<String>,
}

/// `POST /api/people/{org}/people`: who works at an organization.
async fn org_people(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>, Json(b): Json<OrgPeople>) -> Result<Json<Value>> {
    user.need(Perm::ViewDonors)?;
    let oid = id.clone();
    state
        .db
        .tx(move |c| {
            let kind: Option<String> = c.query_row("SELECT kind FROM ppl_people WHERE id = ?1", [&oid], |r| r.get(0)).optional()?;
            if kind.as_deref() != Some("org") {
                return Err(invalid("People can only be added to an organization."));
            }
            for p in &b.add {
                exists(c, p)?;
                c.execute("INSERT OR IGNORE INTO ppl_org_people (org_id, person_id) VALUES (?1, ?2)", [&oid, p])?;
            }
            for p in &b.remove {
                c.execute("DELETE FROM ppl_org_people WHERE org_id = ?1 AND person_id = ?2", [&oid, p])?;
            }
            Ok(())
        })
        .await?;
    changed(&state, &id);
    Ok(Json(json!({ "ok": true })))
}

// ------------------------------------------------------------------ Many at once

#[derive(Deserialize)]
struct Bulk {
    #[serde(default)]
    ids: Vec<String>,
    /// Everyone matching, instead of the ticked ones.
    filter: Option<Filter>,
    /// tag | untag | list | unlist | stage
    action: String,
    value: String,
}

async fn bulk(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<Bulk>) -> Result<Json<Value>> {
    user.need(Perm::ViewDonors)?;
    let val = clean(Some(b.value), 80).ok_or_else(|| invalid("Please pick or type a value."))?;
    let n = state
        .db
        .tx(move |c| {
            let ids = match &b.filter {
                Some(f) => f.ids(c)?,
                None => b.ids,
            };
            if ids.is_empty() {
                return Err(invalid("Nobody is picked yet."));
            }
            match b.action.as_str() {
                "tag" => {
                    for i in &ids {
                        c.execute("INSERT OR IGNORE INTO ppl_tags (person_id, tag) SELECT id, ?2 FROM ppl_people WHERE id = ?1", [i, &val])?;
                    }
                }
                "untag" => {
                    for i in &ids {
                        c.execute("DELETE FROM ppl_tags WHERE person_id = ?1 AND tag = ?2", [i, &val])?;
                    }
                }
                "list" => add_to_list(c, &val, &ids)?,
                "unlist" => {
                    for i in &ids {
                        c.execute("DELETE FROM ppl_list_people WHERE list_id = ?2 AND person_id = ?1", [i, &val])?;
                    }
                }
                "stage" => {
                    for i in &ids {
                        crate::pathways::put_card(c, &val, i, None, Some(&user.name))?;
                    }
                }
                _ => return Err(invalid("Please pick what to do with them.")),
            }
            Ok(ids.len())
        })
        .await?;
    state.bus.publish("people.person.changed", json!({ "count": n }));
    state.bus.publish("people.path.changed", json!({}));
    Ok(Json(json!({ "count": n })))
}

// ------------------------------------------------------------------ Lists

fn add_to_list(c: &Connection, list: &str, ids: &[String]) -> Result<()> {
    let kind: Option<String> = c.query_row("SELECT kind FROM ppl_lists WHERE id = ?1", [list], |r| r.get(0)).optional()?;
    match kind.as_deref() {
        None => return Err(not_found("list")),
        Some("smart") => return Err(invalid("A smart list picks its own people. Change its filter instead, or use a hand-picked list.")),
        _ => {}
    }
    for i in ids {
        c.execute("INSERT OR IGNORE INTO ppl_list_people (list_id, person_id, at) SELECT ?1, id, ?3 FROM ppl_people WHERE id = ?2", params![list, i, time::now()])?;
    }
    c.execute("UPDATE ppl_lists SET updated_at = ?2 WHERE id = ?1", params![list, time::now()])?;
    Ok(())
}

fn list_json(c: &Connection, mut l: Value) -> Result<Value> {
    let on = Filter { list: l["id"].as_str().map(str::to_string), ..Default::default() };
    l["count"] = json!(on.count(c)?);
    l["can_text"] = json!(Filter { can: Some("text".into()), ..on.clone() }.count(c)?);
    l["can_email"] = json!(Filter { can: Some("email".into()), ..on.clone() }.count(c)?);
    let (w, v) = on.sql(c)?;
    l["faces"] = json!(db::rows(c, &format!("SELECT p.name FROM {FROM} WHERE {w} ORDER BY COALESCE(d.total_cents, 0) DESC, p.name LIMIT 4"), params_from_iter(v))?
        .into_iter()
        .map(|x| x["name"].clone())
        .collect::<Vec<_>>());
    Ok(l)
}

const LIST_COLS: &str = "SELECT id, name, kind, filter_json, tone, created_at, updated_at FROM ppl_lists";

async fn lists(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    user.need(Perm::ViewDonors)?;
    let items = state
        .db
        .call(|c| db::rows(c, &format!("{LIST_COLS} ORDER BY name COLLATE NOCASE"), [])?.into_iter().map(|l| list_json(c, l)).collect::<Result<Vec<_>>>())
        .await?;
    Ok(Json(json!({ "items": items })))
}

async fn get_list(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    user.need(Perm::ViewDonors)?;
    let v = state
        .db
        .call(move |c| {
            let l = db::row(c, &format!("{LIST_COLS} WHERE id = ?1"), [&id])?.ok_or_else(|| not_found("list"))?;
            list_json(c, l)
        })
        .await?;
    Ok(Json(v))
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct ListBody {
    name: Option<String>,
    kind: Option<String>,
    filter: Option<Filter>,
    tone: Option<String>,
    ids: Vec<String>,
}

pub(crate) const TONES: &[&str] = &["sky", "mint", "peach", "lavender", "butter", "rose", "sage", "sand", "slate"];

pub(crate) fn tone(t: Option<String>, or: &str) -> String {
    t.filter(|t| TONES.contains(&t.as_str())).unwrap_or_else(|| or.to_string())
}

/// `POST /api/people/lists`: `{ name, kind: "picked" | "smart", filter?, ids? }`.
async fn create_list(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<ListBody>) -> Result<Json<Value>> {
    user.need(Perm::ViewDonors)?;
    let name = clean(b.name, 80).ok_or_else(|| invalid("Please name the list."))?;
    let smart = b.kind.as_deref() == Some("smart");
    let f = b.filter.unwrap_or_default();
    if smart && f == Filter::default() {
        return Err(invalid("Please pick at least one filter for a smart list."));
    }
    let id = state
        .db
        .tx(move |c| {
            f.sql(c)?;
            let id = ids::new_id("lst");
            c.execute(
                "INSERT INTO ppl_lists (id, name, kind, filter_json, tone, created_by, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)",
                params![id, name, if smart { "smart" } else { "picked" }, db::json_text(&f)?, tone(b.tone, "sky"), user.id, time::now()],
            )?;
            if !smart && !b.ids.is_empty() {
                add_to_list(c, &id, &b.ids)?;
            }
            Ok(id)
        })
        .await?;
    state.bus.publish("people.list.changed", json!({ "id": id }));
    Ok(Json(json!({ "id": id })))
}

async fn update_list(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>, Json(b): Json<ListBody>) -> Result<Json<Value>> {
    user.need(Perm::ViewDonors)?;
    let lid = id.clone();
    state
        .db
        .tx(move |c| {
            let n: i64 = c.query_row("SELECT COUNT(*) FROM ppl_lists WHERE id = ?1", [&lid], |r| r.get(0))?;
            if n == 0 {
                return Err(not_found("list"));
            }
            if let Some(n) = b.name {
                let n = clean(Some(n), 80).ok_or_else(|| invalid("Please name the list."))?;
                c.execute("UPDATE ppl_lists SET name = ?2, updated_at = ?3 WHERE id = ?1", params![lid, n, time::now()])?;
            }
            if let Some(f) = b.filter {
                if f == Filter::default() {
                    return Err(invalid("Please keep at least one filter."));
                }
                c.execute("UPDATE ppl_lists SET filter_json = ?2, updated_at = ?3 WHERE id = ?1 AND kind = 'smart'", params![lid, db::json_text(&f)?, time::now()])?;
                Filter { list: Some(lid.clone()), ..Default::default() }.sql(c)?;
            }
            if b.tone.is_some() {
                c.execute("UPDATE ppl_lists SET tone = ?2 WHERE id = ?1", params![lid, tone(b.tone, "sky")])?;
            }
            Ok(())
        })
        .await?;
    state.bus.publish("people.list.changed", json!({ "id": id }));
    Ok(Json(json!({ "ok": true })))
}

async fn delete_list(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    user.need(Perm::ViewDonors)?;
    let lid = id.clone();
    state
        .db
        .tx(move |c| {
            let used: Option<String> = c
                .query_row("SELECT name FROM out_blasts WHERE json_extract(filter_json, '$.list') = ?1 AND status IN ('waiting','scheduled','sending','paused') LIMIT 1", [&lid], |r| r.get(0))
                .optional()?;
            if let Some(u) = used {
                return Err(conflict(format!("\"{u}\" is about to be sent to this list. Cancel it first.")));
            }
            if c.execute("DELETE FROM ppl_lists WHERE id = ?1", [&lid])? == 0 {
                return Err(not_found("list"));
            }
            c.execute("DELETE FROM ppl_list_people WHERE list_id = ?1", [&lid])?;
            c.execute("UPDATE ppl_paths SET feed_list_id = NULL WHERE feed_list_id = ?1", [&lid])?;
            Ok(())
        })
        .await?;
    state.bus.publish("people.list.changed", json!({ "id": id }));
    Ok(Json(json!({ "ok": true })))
}

/// `POST /api/people/lists/{id}/people` with `{ add, remove }`.
async fn list_people(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>, Json(b): Json<OrgPeople>) -> Result<Json<Value>> {
    user.need(Perm::ViewDonors)?;
    let lid = id.clone();
    state
        .db
        .tx(move |c| {
            add_to_list(c, &lid, &b.add)?;
            for p in &b.remove {
                c.execute("DELETE FROM ppl_list_people WHERE list_id = ?1 AND person_id = ?2", [&lid, p])?;
            }
            Ok(())
        })
        .await?;
    state.bus.publish("people.list.changed", json!({ "id": id }));
    Ok(Json(json!({ "ok": true })))
}

// ------------------------------------------------------------------ Spreadsheets in and out

#[derive(Deserialize)]
struct Import {
    /// The spreadsheet's text, or (`data`, base64) the file itself: CSV, tab or semicolon separated, or Excel .xlsx.
    #[serde(default)]
    text: String,
    #[serde(default)]
    data: Option<String>,
    #[serde(default)]
    file_name: String,
    tag: Option<String>,
    list_name: Option<String>,
    /// The person importing says these people agreed to campaign texts.
    #[serde(default)]
    agreed: bool,
    agreed_how: Option<String>,
    /// Only count, change nothing.
    #[serde(default)]
    preview: bool,
}

fn column(h: &str) -> Option<&'static str> {
    let k: String = h.to_lowercase().chars().filter(|c| c.is_alphanumeric()).collect();
    Some(match k.as_str() {
        "name" | "fullname" | "contact" | "contactname" => "name",
        "firstname" | "first" | "donorfirstname" | "fname" => "first",
        "lastname" | "last" | "donorlastname" | "lname" | "surname" => "last",
        "email" | "emailaddress" | "donoremail" | "preferredemail" => "email",
        "phone" | "phonenumber" | "mobile" | "cell" | "cellphone" | "mobilephone" | "donorphone" | "preferredphone" => "phone",
        "address" | "address1" | "street" | "streetaddress" | "mailingaddress" => "address",
        "city" | "town" => "city",
        "state" | "stateprovince" => "state",
        "zip" | "zipcode" | "postalcode" | "zip5" => "zip",
        "notes" | "note" | "comments" => "note",
        "organization" | "company" | "org" => "org",
        "tags" | "tag" => "tags",
        "phonetype" | "linetype" | "numbertype" | "preferredphonetype" => "line",
        _ => return None,
    })
}

/// `POST /api/people/import`: adds new people, fills empty boxes on people already here (matched by email, then by
/// phone and name).
async fn import(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<Import>) -> Result<Json<Value>> {
    user.need(Perm::EditFundraising)?;
    let bytes = match &b.data {
        Some(d) => base64::engine::general_purpose::STANDARD.decode(d).map_err(|_| invalid("That file did not arrive whole. Please pick it again."))?,
        None => b.text.clone().into_bytes(),
    };
    if bytes.len() > 20 * 1024 * 1024 {
        return Err(invalid("That file is very big. Please split it into smaller ones."));
    }
    let table = hq_imports::table::read(&b.file_name, &bytes).map_err(invalid)?;
    let mut all = vec![table.headers];
    all.extend(table.rows);
    let usable = |r: &[String]| r.iter().any(|h| matches!(column(h), Some("name" | "first" | "email" | "phone")));
    // Some sheets start with a title line or two above the column names.
    let at = all.iter().take(8).position(|r| usable(r)).ok_or_else(|| invalid("The first row needs column names such as Name, Email or Phone."))?;
    let heads: Vec<String> = all[at].iter().map(|h| h.trim().to_string()).collect();
    let map: Vec<Option<&'static str>> = heads.iter().map(|h| column(h)).collect();
    let mut rows: Vec<std::collections::HashMap<&'static str, String>> = Vec::new();
    for r in all.iter().skip(at + 1).filter(|r| r.iter().any(|v| !v.trim().is_empty())).take(100_000) {
        let mut m = std::collections::HashMap::new();
        for (i, v) in r.iter().enumerate() {
            let v = v.trim();
            if let (Some(Some(k)), false) = (map.get(i), v.is_empty()) {
                m.entry(*k).or_insert_with(|| v.to_string());
            }
        }
        rows.push(m);
    }
    let used: Vec<String> = heads.iter().zip(&map).filter(|(_, m)| m.is_some()).map(|(h, _)| h.clone()).collect();
    let u = user.clone();
    let (preview, agreed) = (b.preview, b.agreed);
    let out = state
        .db
        .tx(move |c| {
            hq_imports::text::prepare(c)?;
            let (mut new, mut updated, mut skipped, mut phones) = (0, 0, 0, 0);
            let now = time::now();
            let tag = clean(b.tag, 40);
            let mut ids_in = Vec::new();
            // A preview saves nothing, so it has to remember the file's own rows to count a repeat the way the import will.
            let mut seen_rows = std::collections::HashSet::new();
            // Entries with only a name, by (name, city) as they sound. Read once: looking each row up in the table
            // grew with the square of the file and held up every other save.
            let mut name_only = std::collections::HashMap::<(String, String), String>::new();
            {
                let mut st = c.prepare("SELECT id, name, COALESCE(city, '') FROM ppl_people WHERE email IS NULL AND phone IS NULL AND kind = 'person' AND merged_into IS NULL")?;
                let mut found = st.query([])?;
                while let Some(r) = found.next()? {
                    name_only.entry((hq_imports::text::fold(&r.get::<_, String>(1)?), hq_imports::text::fold(&r.get::<_, String>(2)?))).or_insert(r.get::<_, String>(0)?);
                }
            }
            let how = agreed.then(|| clean(b.agreed_how, 160).unwrap_or_else(|| format!("Imported by {}, who said they agreed", u.name)));
            for m in &rows {
                let g = |k: &str| m.get(k).cloned();
                let email = g("email").as_deref().and_then(email_ok);
                let phone = g("phone").as_deref().and_then(e164);
                let name = g("name")
                    .or_else(|| {
                        let n = format!("{} {}", g("first").unwrap_or_default(), g("last").unwrap_or_default()).trim().to_string();
                        (!n.is_empty()).then_some(n)
                    })
                    .or_else(|| email.clone())
                    .and_then(|n| clean(Some(n), 160));
                let Some(name) = name else {
                    skipped += 1;
                    continue;
                };
                phones += phone.is_some() as i64;
                let mut hit: Option<String> = None;
                if let Some(e) = &email {
                    hit = c.query_row("SELECT id FROM ppl_people WHERE email = ?1 AND kind = 'person' AND merged_into IS NULL LIMIT 1", [e], |r| r.get(0)).optional()?;
                }
                if let (None, Some(p)) = (&hit, &phone) {
                    hit = c.query_row("SELECT id FROM ppl_people WHERE phone = ?1 AND name = ?2 COLLATE FOLD AND merged_into IS NULL LIMIT 1", [p, &name], |r| r.get(0)).optional()?;
                }
                // Someone who was merged away is found as the one they were merged into.
                if let (None, Some(e)) = (&hit, &email) {
                    hit = c.query_row("SELECT merged_into FROM ppl_people WHERE email = ?1 AND kind = 'person' AND merged_into IS NOT NULL LIMIT 1", [e], |r| r.get(0)).optional()?;
                }
                // A row with only a name is the same person as an entry with that name and no way to reach them.
                let city = g("city").unwrap_or_default();
                let alone_key = (email.is_none() && phone.is_none()).then(|| (hq_imports::text::fold(&name), hq_imports::text::fold(&city)));
                if let (None, Some(k)) = (&hit, &alone_key) {
                    hit = name_only.get(k).cloned();
                }
                let mut here = hit.is_some();
                if preview {
                    let alone = (email.is_none() && phone.is_none()).then(|| format!("{} / {}", hq_imports::text::fold(&name), hq_imports::text::fold(&city)));
                    let keys = [email.clone(), phone.as_ref().map(|p| format!("{p} {}", hq_imports::text::fold(&name))), alone];
                    here |= keys.iter().flatten().any(|k| seen_rows.contains(k));
                    seen_rows.extend(keys.into_iter().flatten());
                }
                if here { updated += 1 } else { new += 1 }
                if preview {
                    continue;
                }
                let first = g("first").or_else(|| name.split_whitespace().next().filter(|f| !f.contains('@')).map(str::to_string));
                let id = match hit {
                    Some(id) => {
                        // Agreeing covers the number in this file, not another one already on the contact.
                        c.execute(
                            "UPDATE ppl_people SET email = COALESCE(email, ?2), phone = COALESCE(phone, ?3), address = COALESCE(address, ?4), city = COALESCE(city, ?5),
                                state = COALESCE(state, ?6), zip = COALESCE(zip, ?7), updated_at = ?8 WHERE id = ?1",
                            params![id, email, phone, g("address"), g("city"), g("state"), g("zip"), now],
                        )?;
                        c.execute("UPDATE ppl_people SET sms_ok = 1, sms_ok_how = COALESCE(sms_ok_how, ?3) WHERE id = ?1 AND ?3 IS NOT NULL AND phone = ?2", params![id, phone, how])?;
                        id
                    }
                    None => {
                        let id = ids::new_id("ppl");
                        let ok = how.is_some() && phone.is_some();
                        c.execute(
                            "INSERT INTO ppl_people (id, kind, name, first_name, email, phone, address, city, state, zip, source, sms_ok, sms_ok_how, created_by, created_at, updated_at)
                             VALUES (?1, 'person', ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 'import', ?10, ?11, ?12, ?13, ?13)",
                            params![id, name, first, email, phone, g("address"), g("city"), g("state"), g("zip"), ok, if ok { how.clone() } else { None }, u.id, now],
                        )?;
                        if let Some(k) = alone_key {
                            name_only.insert(k, id.clone());
                        }
                        id
                    }
                };
                // VAN and most lists already say which phones are cells: no need to pay for a check.
                if let (Some(l), Some(p)) = (g("line").as_deref().and_then(crate::lines::from_file), &phone) {
                    c.execute("UPDATE ppl_people SET line_type = ?3, line_from = 'the file', line_at = ?4 WHERE id = ?1 AND phone = ?2 AND line_type IS NULL", params![id, p, l, now])?;
                }
                let mut tags: Vec<String> = g("tags").map(|t| t.split([',', ';', '|']).map(|s| s.trim().to_string()).collect()).unwrap_or_default();
                tags.extend(tag.clone());
                for t in tags.into_iter().filter_map(|t| clean(Some(t), 40)) {
                    c.execute("INSERT OR IGNORE INTO ppl_tags (person_id, tag) VALUES (?1, ?2)", [&id, &t])?;
                }
                if let Some(n) = clean(g("note"), 5000) {
                    let seen: i64 = c.query_row("SELECT COUNT(*) FROM ppl_notes WHERE person_id = ?1 AND body = ?2", [&id, &n], |r| r.get(0))?;
                    if seen == 0 {
                        write_note(c, &id, &n, &u)?;
                    }
                }
                if let Some(o) = clean(g("org"), 160) {
                    let org: Option<String> = c.query_row("SELECT id FROM ppl_people WHERE kind = 'org' AND name = ?1 COLLATE NOCASE LIMIT 1", [&o], |r| r.get(0)).optional()?;
                    let org = match org {
                        Some(x) => x,
                        None => {
                            let x = ids::new_id("ppl");
                            c.execute("INSERT INTO ppl_people (id, kind, name, source, created_by, created_at, updated_at) VALUES (?1, 'org', ?2, 'import', ?3, ?4, ?4)", params![x, o, u.id, now])?;
                            x
                        }
                    };
                    c.execute("INSERT OR IGNORE INTO ppl_org_people (org_id, person_id) VALUES (?1, ?2)", [&org, &id])?;
                }
                ids_in.push(id);
            }
            let mut list = None;
            if let (Some(n), false) = (clean(b.list_name, 80), preview || ids_in.is_empty()) {
                let l = ids::new_id("lst");
                c.execute("INSERT INTO ppl_lists (id, name, kind, created_by, created_at, updated_at) VALUES (?1, ?2, 'picked', ?3, ?4, ?4)", params![l, n, u.id, now])?;
                add_to_list(c, &l, &ids_in)?;
                list = Some(l);
            }
            Ok(json!({ "new": new, "updated": updated, "skipped": skipped, "phones": phones, "columns": used, "list_id": list }))
        })
        .await?;
    if !preview {
        audit::log(&state, Some(&user), "people.imported", &format!("{} imported {} contacts", user.first_name(), out["new"].as_i64().unwrap_or(0) + out["updated"].as_i64().unwrap_or(0)), None, json!({ "agreed_to_texts": agreed })).await?;
        state.bus.publish("people.person.changed", json!({}));
    }
    Ok(Json(out))
}

/// `GET /api/people/export.csv` with the page's filters (ExportData).
async fn export(State(state): State<AppState>, AuthUser(user): AuthUser, Query(f): Query<Filter>) -> Result<Response> {
    user.need(Perm::ExportData)?;
    let rows = state
        .db
        .call(move |c| {
            let (w, v) = f.sql(c)?;
            db::rows(c, &format!("SELECT {}, p.address, p.zip FROM {FROM} WHERE {w} ORDER BY p.name COLLATE FOLD", cols()), params_from_iter(v))
        })
        .await?;
    let mut wr = csv::Writer::from_writer(Vec::new());
    let heads = ["name", "email", "phone", "address", "city", "state", "zip", "org", "last_note"];
    let bad = |_| internal("the spreadsheet could not be made");
    wr.write_record(["Name", "Email", "Phone", "Address", "City", "State", "Zip", "Organization", "Last note", "Tags", "Given"]).map_err(bad)?;
    let n = rows.len();
    for r in rows.into_iter().map(tidy) {
        // A cell that starts like a formula is quoted, so opening the file never runs anything.
        let safe = |s: &str| if s.starts_with(['=', '+', '-', '@']) && !s[1..].chars().all(|c| c.is_ascii_digit()) { format!("'{s}") } else { s.to_string() };
        let mut rec: Vec<String> = heads.iter().map(|h| safe(r[*h].as_str().unwrap_or(""))).collect();
        rec.push(safe(&r["tags"].as_array().map(|t| t.iter().filter_map(|x| x.as_str()).collect::<Vec<_>>().join(", ")).unwrap_or_default()));
        rec.push(format!("{:.2}", r["total_cents"].as_i64().unwrap_or(0) as f64 / 100.0));
        wr.write_record(rec).map_err(bad)?;
    }
    let mut bytes = wr.into_inner().map_err(|_| internal("the spreadsheet could not be made"))?;
    // The mark Excel needs to show accents (José, Peña) correctly.
    bytes.splice(0..0, [0xEF, 0xBB, 0xBF]);
    audit::log(&state, Some(&user), "people.exported", &format!("{} downloaded {n} contacts", user.first_name()), None, json!({})).await?;
    Ok(([(header::CONTENT_TYPE, "text/csv; charset=utf-8"), (header::CONTENT_DISPOSITION, "attachment; filename=\"people.csv\"")], bytes).into_response())
}
