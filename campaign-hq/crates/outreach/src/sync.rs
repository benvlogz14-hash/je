//! Copies donors and people from the DMs into `ppl_people` once a minute. A person who is both (same email or phone)
//! is one contact. What someone typed on a contact is never overwritten: only empty boxes are filled.

use hq_core::prelude::*;

/// The contact's id carries the same time and marker as the record it came from, so clearing sample data clears it.
fn id_from(other: &str) -> String {
    format!("ppl_{}", other.split_once('_').map(|x| x.1).unwrap_or(other))
}

struct Src {
    id: String,
    first: Option<String>,
    name: String,
    email: Option<String>,
    phone: Option<String>,
    addr: Option<String>,
    city: Option<String>,
    state: Option<String>,
    zip: Option<String>,
    sms_ok: bool,
}

fn find(tx: &Connection, col: &str, email: &Option<String>, phone: &Option<String>, name: &str) -> Result<Option<String>> {
    if let Some(e) = email {
        let hit = tx
            .query_row(
                &format!("SELECT id FROM ppl_people WHERE email = ?1 AND kind = 'person' AND {col} IS NULL AND merged_into IS NULL LIMIT 1"),
                [e],
                |r| r.get(0),
            )
            .optional()?;
        if hit.is_some() {
            return Ok(hit);
        }
    }
    // Families share a phone, so a number alone only counts with the same name.
    if let Some(p) = phone {
        return Ok(tx
            .query_row(
                &format!("SELECT id FROM ppl_people WHERE phone = ?1 AND name = ?2 COLLATE FOLD AND kind = 'person' AND {col} IS NULL AND merged_into IS NULL LIMIT 1"),
                [p.as_str(), name],
                |r| r.get(0),
            )
            .optional()?);
    }
    Ok(None)
}

fn upsert(tx: &Connection, col: &str, source: &str, s: Src) -> Result<bool> {
    let now = time::now();
    let email = s.email.as_deref().and_then(crate::email_ok);
    let phone = s.phone.as_deref().and_then(crate::e164);
    let have: Option<String> = tx.query_row(&format!("SELECT id FROM ppl_people WHERE {col} = ?1"), [&s.id], |r| r.get(0)).optional()?;
    let have = match have {
        Some(h) => Some(h),
        None => find(tx, col, &email, &phone, &s.name)?,
    };
    if let Some(id) = have {
        let n = tx.execute(
            &format!(
                "UPDATE ppl_people SET {col} = ?2, first_name = COALESCE(first_name, ?3), email = COALESCE(email, ?4), phone = COALESCE(phone, ?5),
                    address = COALESCE(address, ?6), city = COALESCE(city, ?7), state = COALESCE(state, ?8), zip = COALESCE(zip, ?9),
                    sms_ok_how = CASE WHEN sms_ok = 0 AND ?10 = 1 THEN 'Agreed on ActBlue' ELSE sms_ok_how END,
                    sms_ok = MAX(sms_ok, ?10), updated_at = ?11
                 WHERE id = ?1 AND ({col} IS NULL OR (first_name IS NULL AND ?3 IS NOT NULL) OR (email IS NULL AND ?4 IS NOT NULL) OR (phone IS NULL AND ?5 IS NOT NULL)
                    OR (address IS NULL AND ?6 IS NOT NULL) OR (city IS NULL AND ?7 IS NOT NULL) OR (zip IS NULL AND ?9 IS NOT NULL) OR sms_ok < ?10)"
            ),
            params![id, s.id, s.first, email, phone, s.addr, s.city, s.state, s.zip, s.sms_ok, now],
        )?;
        return Ok(n > 0);
    }
    tx.execute(
        &format!(
            "INSERT INTO ppl_people (id, kind, name, first_name, email, phone, address, city, state, zip, {col}, source, sms_ok, sms_ok_how, created_at, updated_at)
             VALUES (?1, 'person', ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?14)"
        ),
        params![id_from(&s.id), s.name, s.first, email, phone, s.addr, s.city, s.state, s.zip, s.id, source, s.sms_ok, s.sms_ok.then_some("Agreed on ActBlue"), now],
    )?;
    Ok(true)
}

/// People that Mobilize and Action Network brought in (`con_pulled`, kept by Connections). Someone already here is
/// matched like an import: email first, then number and name. Only a yes given there counts as a yes to texts.
fn pulled(tx: &Connection) -> Result<usize> {
    if db::one::<i64>(tx, "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'con_pulled'", [])? == 0 {
        return Ok(0);
    }
    struct Row(String, String, Option<String>, Option<String>, Option<String>, Option<String>, Option<String>, bool, bool, bool, Option<String>);
    let rows: Vec<Row> = {
        let mut st = tx.prepare(
            "SELECT source, ext_id, first_name, last_name, email, phone, zip, sms_agreed, no_email, no_sms, came_from FROM con_pulled WHERE added_at IS NULL ORDER BY updated_at LIMIT 5000",
        )?;
        let v = st
            .query_map([], |r| Ok(Row(r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?, r.get(7)?, r.get(8)?, r.get(9)?, r.get(10)?)))?
            .collect::<hq_core::rusqlite::Result<_>>()?;
        v
    };
    let mut n = 0;
    for Row(source, ext, first, last, email, phone, zip, agreed, no_email, no_sms, from) in rows {
        let now = time::now();
        let service = if source == "mobilize" { "Mobilize" } else { "Action Network" };
        let full = |s: Option<String>| s.map(|x| x.trim().to_string()).filter(|x| !x.is_empty());
        let (first, last, zip) = (full(first), full(last), full(zip));
        let (email, phone) = (email.as_deref().and_then(crate::email_ok), phone.as_deref().and_then(crate::e164));
        let name = format!("{} {}", first.clone().unwrap_or_default(), last.unwrap_or_default()).trim().to_string();
        let name = if name.is_empty() { email.clone().or(phone.clone()).unwrap_or_else(|| format!("Someone from {service}")) } else { name };
        let stopped = |p: &str| db::one::<i64>(tx, "SELECT COUNT(*) FROM out_stops WHERE channel = 'sms' AND address = ?1", [p]).map(|x| x > 0);
        let yes = agreed && !no_sms && match &phone { Some(p) => !stopped(p)?, None => false };
        let how = yes.then(|| format!("Agreed to texts on {service}"));
        let mut hit: Option<String> = None;
        if let Some(e) = &email {
            hit = tx.query_row("SELECT COALESCE(merged_into, id) FROM ppl_people WHERE email = ?1 AND kind = 'person' ORDER BY merged_into IS NOT NULL LIMIT 1", [e], |r| r.get(0)).optional()?;
        }
        if let (None, Some(p)) = (&hit, &phone) {
            hit = tx.query_row("SELECT id FROM ppl_people WHERE phone = ?1 AND name = ?2 COLLATE FOLD AND kind = 'person' AND merged_into IS NULL LIMIT 1", [p, &name], |r| r.get(0)).optional()?;
        }
        let id = match hit {
            Some(id) => {
                tx.execute(
                    "UPDATE ppl_people SET first_name = COALESCE(first_name, ?2), email = COALESCE(email, ?3), phone = COALESCE(phone, ?4), zip = COALESCE(zip, ?5), updated_at = ?6 WHERE id = ?1",
                    params![id, first, email, phone, zip, now],
                )?;
                // A yes covers the number it was given for, not another one already on the contact.
                tx.execute("UPDATE ppl_people SET sms_ok = 1, sms_ok_how = COALESCE(sms_ok_how, ?3) WHERE id = ?1 AND ?3 IS NOT NULL AND phone = ?2", params![id, phone, how])?;
                id
            }
            None => {
                let id = ids::new_id("ppl");
                tx.execute(
                    "INSERT INTO ppl_people (id, kind, name, first_name, email, phone, zip, source, sms_ok, sms_ok_how, created_at, updated_at) VALUES (?1, 'person', ?2, ?3, ?4, ?5, ?6, 'import', ?7, ?8, ?9, ?9)",
                    params![id, name, first, email, phone, zip, yes, how, now],
                )?;
                id
            }
        };
        tx.execute("INSERT OR IGNORE INTO ppl_tags (person_id, tag) VALUES (?1, ?2)", [id.as_str(), service])?;
        if let Some(b) = full(from) {
            if db::one::<i64>(tx, "SELECT COUNT(*) FROM ppl_notes WHERE person_id = ?1 AND body = ?2", [&id, &b])? == 0 {
                tx.execute("INSERT INTO ppl_notes (id, person_id, body, by_name, at) VALUES (?1, ?2, ?3, ?4, ?5)", params![ids::new_id("pnt"), id, b, service, now])?;
            }
        }
        // Written again now that there is a contact to carry it.
        let why = format!("Unsubscribed in {service}");
        if let (true, Some(e)) = (no_email, &email) {
            crate::hooks::stop(tx, "email", e, &why)?;
        }
        if let (true, Some(p)) = (no_sms, &phone) {
            crate::hooks::stop(tx, "sms", p, &why)?;
        }
        tx.execute("UPDATE con_pulled SET added_at = ?3 WHERE source = ?1 AND ext_id = ?2", params![source, ext, now])?;
        n += 1;
    }
    Ok(n)
}

/// How many contacts were added or filled in.
pub fn copy(tx: &Connection) -> Result<usize> {
    hq_imports::text::prepare(tx)?;
    // Records that are gone (sample data cleared, a person erased) let go of their contact.
    for sql in [
        "DELETE FROM ppl_people WHERE source = 'donor' AND donor_id NOT IN (SELECT id FROM ab_donors)",
        "DELETE FROM ppl_people WHERE source = 'dm' AND contact_id NOT IN (SELECT id FROM msg_contacts)",
        "UPDATE ppl_people SET donor_id = NULL WHERE donor_id NOT IN (SELECT id FROM ab_donors)",
        "UPDATE ppl_people SET contact_id = NULL WHERE contact_id NOT IN (SELECT id FROM msg_contacts)",
    ] {
        tx.execute(sql, [])?;
    }
    let donors: Vec<Src> = {
        let mut st = tx.prepare(
            "SELECT d.id, d.first_name, d.last_name, d.email, d.phone, d.addr1, d.city, d.state, d.zip,
                    EXISTS (SELECT 1 FROM ab_contributions c WHERE c.donor_id = d.id AND c.text_opt_in = 1)
             FROM ab_donors d LEFT JOIN ppl_people p ON p.donor_id = d.id WHERE p.id IS NULL OR d.updated_at >= p.updated_at",
        )?;
        let v = st
            .query_map([], |r| {
                let (f, l): (Option<String>, Option<String>) = (r.get(1)?, r.get(2)?);
                let name = format!("{} {}", f.clone().unwrap_or_default(), l.unwrap_or_default()).trim().to_string();
                Ok(Src { id: r.get(0)?, first: f, name, email: r.get(3)?, phone: r.get(4)?, addr: r.get(5)?, city: r.get(6)?, state: r.get(7)?, zip: r.get(8)?, sms_ok: r.get(9)? })
            })?
            .collect::<hq_core::rusqlite::Result<_>>()?;
        v
    };
    let mut n = 0;
    for mut s in donors {
        if s.name.is_empty() {
            s.name = s.email.clone().unwrap_or_else(|| "Someone who gave".into());
        }
        n += upsert(tx, "donor_id", "donor", s)? as usize;
    }
    let dms: Vec<(Src, Option<String>)> = {
        let mut st = tx.prepare(
            "SELECT m.id, m.name, m.username, m.email, m.phone, m.zip, m.donor_id FROM msg_contacts m
             LEFT JOIN ppl_people p ON p.contact_id = m.id WHERE p.id IS NULL OR m.updated_at >= p.updated_at",
        )?;
        let v = st
            .query_map([], |r| {
                let (name, user): (Option<String>, Option<String>) = (r.get(1)?, r.get(2)?);
                let name = name.filter(|n| !n.trim().is_empty());
                let first = name.as_ref().and_then(|n| n.split_whitespace().next()).map(str::to_string);
                let shown = name.or(user.map(|u| format!("@{u}"))).unwrap_or_else(|| "Someone from the DMs".into());
                Ok((Src { id: r.get(0)?, first, name: shown, email: r.get(3)?, phone: r.get(4)?, addr: None, city: None, state: None, zip: r.get(5)?, sms_ok: false }, r.get(6)?))
            })?
            .collect::<hq_core::rusqlite::Result<_>>()?;
        v
    };
    for (s, donor) in dms {
        // The inbox already knows which donor this is.
        if let Some(d) = donor {
            tx.execute(
                "UPDATE ppl_people SET contact_id = ?1 WHERE donor_id = ?2 AND contact_id IS NULL AND NOT EXISTS (SELECT 1 FROM ppl_people x WHERE x.contact_id = ?1)",
                [&s.id, &d],
            )?;
        }
        n += upsert(tx, "contact_id", "dm", s)? as usize;
    }
    for (t, col) in [("ppl_notes", "person_id"), ("ppl_tags", "person_id"), ("ppl_list_people", "person_id"), ("ppl_cards", "person_id"), ("ppl_org_people", "person_id"), ("ppl_org_people", "org_id"), ("ppl_moves", "person_id"), ("ppl_fed", "person_id")] {
        tx.execute(&format!("DELETE FROM {t} WHERE {col} NOT IN (SELECT id FROM ppl_people)"), [])?;
    }
    n += pulled(tx)?;
    n += crate::pathways::feed(tx)?;
    n += crate::pathways::auto(tx)?;
    Ok(n)
}

pub async fn run(state: &AppState) -> Result<usize> {
    let n = state.db.tx(|tx| copy(tx)).await?;
    if n > 0 {
        state.bus.publish("people.person.changed", json!({ "count": n }));
    }
    Ok(n)
}
