//! One-to-one texts: everyone who texted or was texted, newest first, and a reply box.

use hq_core::prelude::*;

use crate::blasts::{file_url, picture};
use crate::provider::{self, Fail, Texter};
use crate::{clean, people::exists};

/// `GET /api/outreach/threads?show=unread&q=`.
#[derive(Deserialize, Default)]
#[serde(default)]
pub struct Q {
    q: String,
    show: String,
}

pub async fn list(State(state): State<AppState>, AuthUser(user): AuthUser, Query(q): Query<Q>) -> Result<Json<Value>> {
    user.need(Perm::ViewInbox)?;
    // A person is in this list once they wrote back or someone wrote to them alone; a mass text by itself is not a talk.
    let v = state
        .db
        .call(move |c| {
            let pat = format!("%{}%", q.q.trim().replace(['%', '_'], ""));
            let items = db::rows(
                c,
                "WITH t AS (SELECT person_id, MAX(at) AS at, SUM(direction = 'in' AND read_at IS NULL) AS unread FROM out_messages
                            WHERE channel = 'sms' AND person_id IS NOT NULL AND status NOT IN ('queued', 'blocked') GROUP BY person_id
                            HAVING SUM(direction = 'in' OR blast_id IS NULL) > 0)
                 SELECT p.id, p.name, p.phone, t.at, t.unread, p.no_sms_at,
                    (SELECT body FROM out_messages o WHERE o.person_id = p.id AND o.channel = 'sms' AND o.status NOT IN ('queued','blocked') ORDER BY o.at DESC, o.id DESC LIMIT 1) AS last,
                    (SELECT direction FROM out_messages o WHERE o.person_id = p.id AND o.channel = 'sms' AND o.status NOT IN ('queued','blocked') ORDER BY o.at DESC, o.id DESC LIMIT 1) AS last_way
                 FROM t JOIN ppl_people p ON p.id = t.person_id
                 WHERE (?1 = '%%' OR p.name LIKE ?1 OR p.phone LIKE ?1) AND (?2 != 'unread' OR t.unread > 0) ORDER BY t.at DESC LIMIT 200",
                params![pat, q.show],
            )?;
            let unread: i64 = c.query_row("SELECT COUNT(DISTINCT person_id) FROM out_messages WHERE channel = 'sms' AND direction = 'in' AND read_at IS NULL", [], |r| r.get(0))?;
            Ok(json!({ "items": items, "unread": unread }))
        })
        .await?;
    Ok(Json(v))
}

/// `GET /api/outreach/threads/{person}`: the whole talk; opening it marks it read.
pub async fn detail(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    user.need(Perm::ViewInbox)?;
    let (v, marked) = state
        .db
        .call(move |c| {
            let mut p = db::row(
                c,
                "SELECT id, name, phone, city, donor_id, no_sms_at, no_sms_why, sms_ok, line_type,
                    (SELECT COUNT(*) FROM out_stops s WHERE s.channel = 'sms' AND s.address = ppl_people.phone) AS stopped FROM ppl_people WHERE id = ?1",
                [&id],
            )?
            .ok_or_else(|| not_found("contact"))?;
            let stopped = p["stopped"].as_i64() != Some(0) || !p["no_sms_at"].is_null();
            p["stopped"] = Value::Bool(stopped);
            p["messages"] = json!(db::rows(
                c,
                "SELECT o.id, o.direction, o.body, o.image_url, o.status, o.error, o.at, o.practice, o.blast_id, b.name AS blast, u.name AS by_name
                 FROM out_messages o LEFT JOIN out_blasts b ON b.id = o.blast_id LEFT JOIN users u ON u.id = o.by_id
                 WHERE o.person_id = ?1 AND o.channel = 'sms' AND o.status NOT IN ('queued','blocked') ORDER BY o.at, o.id LIMIT 500",
                [&id]
            )?);
            let n = c.execute("UPDATE out_messages SET read_at = ?2 WHERE person_id = ?1 AND direction = 'in' AND read_at IS NULL", params![id, time::now()])?;
            Ok((p, n))
        })
        .await?;
    if marked > 0 {
        state.bus.publish("outreach.text.read", json!({ "person_id": v["id"] }));
    }
    Ok(Json(v))
}

#[derive(Deserialize)]
pub struct Send {
    #[serde(default)]
    body: String,
    image_id: Option<String>,
}

/// `POST /api/outreach/threads/{person}`: one text to one person, because someone pressed Send.
pub async fn send(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>, Json(b): Json<Send>) -> Result<Json<Value>> {
    text(&state, &user, &id, b.body, b.image_id).await.map(Json)
}

/// Sends that one text, for a person who pressed Send somewhere in the app (also used by call time follow-ups).
pub async fn text(state: &AppState, user: &User, id: &str, body: String, image_id: Option<String>) -> Result<Value> {
    user.need(Perm::ReplyInbox)?;
    let id = id.to_string();
    let body = clean(Some(body), 1500).unwrap_or_default();
    let image = match clean(image_id, 60) {
        Some(i) => Some(picture(state, &i).await?),
        None => None,
    };
    if body.is_empty() && image.is_none() {
        return Err(invalid("Please type a message."));
    }
    let practice = provider::practice(state).await?;
    let texter = Texter::load(state).await?;
    if !practice && texter.is_none() {
        return Err(invalid("Texting is not connected yet. An admin can connect Twilio in Settings, Connections."));
    }
    let img = image.as_deref().map(|i| file_url(state, i, practice)).transpose()?;
    let (pid, b2, i2, uid) = (id.clone(), body.clone(), img.clone(), user.id.clone());
    let (mid, phone) = state
        .db
        .tx(move |c| {
            exists(c, &pid)?;
            let phone: Option<String> = c.query_row("SELECT phone FROM ppl_people WHERE id = ?1", [&pid], |r| r.get(0))?;
            let phone = phone.ok_or_else(|| invalid("There is no phone number for them yet."))?;
            let no: i64 = c.query_row(
                "SELECT (SELECT COUNT(*) FROM out_stops WHERE channel = 'sms' AND address = ?1) + (SELECT COUNT(*) FROM ppl_people p LEFT JOIN ab_donors d ON d.id = p.donor_id WHERE p.id = ?2 AND (p.no_sms_at IS NOT NULL OR COALESCE(d.do_not_contact, 0) = 1))",
                [&phone, &pid],
                |r| r.get(0),
            )?;
            if no > 0 {
                return Err(invalid("They asked for no more texts, so Campaign HQ will not send one."));
            }
            let mid = ids::new_id("txt");
            c.execute(
                "INSERT INTO out_messages (id, person_id, channel, direction, address, body, image_url, status, practice, by_id, at) VALUES (?1, ?2, 'sms', 'out', ?3, ?4, ?5, 'sending', ?6, ?7, ?8)",
                params![mid, pid, phone, b2, i2, practice, uid, time::now()],
            )?;
            Ok((mid, phone))
        })
        .await?;
    let res = match (&texter, practice) {
        (_, true) => Ok(None),
        (Some(t), _) => t.send(state, &phone, &body, img.as_deref()).await.map(Some),
        _ => Err(Fail::Setup("Texting is not connected yet.".into())),
    };
    let (st, err, sid) = match &res {
        Ok(s) => (if practice { "delivered" } else { "sent" }, None, s.clone()),
        Err(e) => ("failed", Some(e.text()), None),
    };
    let (m2, stopped) = (mid.clone(), matches!(res, Err(Fail::Stopped)));
    let e2 = err.clone();
    state
        .db
        .call(move |c| {
            c.execute("UPDATE out_messages SET status = CASE WHEN status = 'sending' THEN ?2 ELSE status END, error = ?3, provider_id = ?4 WHERE id = ?1", params![m2, st, e2, sid])?;
            if stopped {
                crate::hooks::stop(c, "sms", &phone, "Replied STOP")?;
            }
            Ok(())
        })
        .await?;
    state.bus.publish("outreach.text.new", json!({ "person_id": id }));
    if let Some(e) = err {
        return Err(upstream(e));
    }
    Ok(json!({ "id": mid, "practice": practice }))
}
