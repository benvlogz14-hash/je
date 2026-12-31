//! Putting two entries for the same person together, and taking them apart again. The one that goes is only hidden
//! (`merged_into`), and everything that moved is written down, so undo puts it all back.

use hq_core::prelude::*;

use crate::people::{changed, exists};

/// Columns the kept contact takes from the other one when its own box is empty.
const FILL: &[&str] = &["first_name", "email", "phone", "website", "address", "city", "state", "zip", "donor_id", "contact_id"];
/// Tables whose rows carry their own id.
const MOVED: &[&str] = &["ppl_notes", "ppl_moves", "out_messages", "ppl_cards", "fu_results"];
/// Tables where a row is just the pair `(other, person)`.
const PAIRS: &[(&str, &str, &str)] = &[("ppl_tags", "tag", "person_id"), ("ppl_list_people", "list_id", "person_id"), ("ppl_org_people", "org_id", "person_id"), ("ppl_org_people", "person_id", "org_id"), ("ppl_fed", "path_id", "person_id")];

#[derive(Deserialize)]
pub struct MergeBody {
    other: String,
}

#[derive(Serialize, Deserialize, Default)]
struct Undo {
    keep: serde_json::Map<String, Value>,
    set: serde_json::Map<String, Value>,
    gone: serde_json::Map<String, Value>,
    moved: Vec<(String, String)>,
    /// (table, other column, person column, the other value, whether the kept one had it already, the row's `at`)
    pairs: Vec<(String, String, String, String, bool, Option<String>)>,
    note: Option<String>,
}

fn has_table(c: &Connection, t: &str) -> Result<bool> {
    Ok(c.query_row("SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?1", [t], |r| r.get::<_, i64>(0))? > 0)
}

fn record(c: &Connection, id: &str) -> Result<serde_json::Map<String, Value>> {
    let v = db::row(c, "SELECT kind, name, first_name, email, phone, website, address, city, state, zip, donor_id, contact_id, sms_ok, sms_ok_how, no_sms_at, no_sms_why, no_email_at, no_email_why, line_type, line_carrier, line_from, line_at, created_at FROM ppl_people WHERE id = ?1", [id])?
        .ok_or_else(|| not_found("contact"))?;
    Ok(v.as_object().cloned().unwrap_or_default())
}

fn put(c: &Connection, id: &str, col: &str, v: &Value) -> Result<()> {
    let sql = format!("UPDATE ppl_people SET {col} = ?2 WHERE id = ?1");
    match v {
        Value::Null => c.execute(&sql, params![id, Option::<String>::None])?,
        Value::String(s) => c.execute(&sql, params![id, s])?,
        other => c.execute(&sql, params![id, other.as_i64()])?,
    };
    Ok(())
}

fn blank(v: Option<&Value>) -> bool {
    v.map_or(true, |v| v.is_null() || v.as_str() == Some(""))
}

/// Folds `gone` into `keep` and returns the merge's id.
pub fn join(c: &Connection, keep: &str, gone: &str, user: &User) -> Result<String> {
    if keep == gone {
        return Err(invalid("Please pick a second contact."));
    }
    exists(c, keep)?;
    exists(c, gone)?;
    let (k, g) = (record(c, keep)?, record(c, gone)?);
    if k["kind"] != g["kind"] {
        return Err(invalid("A person and an organization can't be merged."));
    }
    let name = |m: &serde_json::Map<String, Value>| m["name"].as_str().unwrap_or("").to_string();
    for (col, what) in [("donor_id", "giving history"), ("contact_id", "social media chat")] {
        if !blank(k.get(col)) && !blank(g.get(col)) {
            return Err(invalid(format!("{} and {} each have their own {what}, so they can't be merged. Tag them or add a note instead.", name(&k), name(&g))));
        }
    }
    let mut u = Undo { keep: k.clone(), gone: g.clone(), ..Default::default() };
    for col in FILL {
        if blank(k.get(*col)) && !blank(g.get(*col)) {
            u.set.insert((*col).into(), g[*col].clone());
        }
    }
    // Agreeing to texts and the phone check belong to a number: they travel only with it.
    let same_phone = k["phone"] == g["phone"] && !blank(g.get("phone"));
    if u.set.contains_key("phone") || (same_phone && k["sms_ok"].as_i64() != Some(1) && g["sms_ok"].as_i64() == Some(1)) {
        for col in ["sms_ok", "sms_ok_how", "line_type", "line_carrier", "line_from", "line_at"] {
            if k[col] != g[col] {
                u.set.insert(col.into(), g[col].clone());
            }
        }
    }
    // A "no" from either one stands.
    for (at, why) in [("no_sms_at", "no_sms_why"), ("no_email_at", "no_email_why")] {
        if blank(k.get(at)) && !blank(g.get(at)) {
            u.set.insert(at.into(), g[at].clone());
            u.set.insert(why.into(), g[why].clone());
        }
    }
    if g["created_at"].as_str() < k["created_at"].as_str() {
        u.set.insert("created_at".into(), g["created_at"].clone());
    }
    // These two may only be on one contact at a time.
    c.execute("UPDATE ppl_people SET donor_id = NULL, contact_id = NULL WHERE id = ?1", [gone])?;
    for (col, v) in &u.set {
        put(c, keep, col, v)?;
    }
    for t in MOVED {
        if !has_table(c, t)? {
            continue;
        }
        let ids: Vec<String> = {
            // A card the kept contact already has in that stage stays behind.
            let extra = if *t == "ppl_cards" { " AND stage_id NOT IN (SELECT stage_id FROM ppl_cards WHERE person_id = ?2)" } else { " AND ?2 IS NOT NULL" };
            let mut st = c.prepare(&format!("SELECT id FROM {t} WHERE person_id = ?1{extra}"))?;
            let v = st.query_map([gone, keep], |r| r.get(0))?.collect::<hq_core::rusqlite::Result<_>>()?;
            v
        };
        for id in ids {
            c.execute(&format!("UPDATE {t} SET person_id = ?2 WHERE id = ?1"), [&id, keep])?;
            u.moved.push(((*t).into(), id));
        }
    }
    for (t, other, person) in PAIRS {
        let at = if matches!(*t, "ppl_list_people") { "at" } else { "NULL" };
        let rows: Vec<(String, Option<String>)> = {
            let mut st = c.prepare(&format!("SELECT {other}, {at} FROM {t} WHERE {person} = ?1"))?;
            let v = st.query_map([gone], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<hq_core::rusqlite::Result<_>>()?;
            v
        };
        for (val, at) in rows {
            let had: i64 = c.query_row(&format!("SELECT COUNT(*) FROM {t} WHERE {person} = ?1 AND {other} = ?2"), [keep, &val], |r| r.get(0))?;
            if had == 0 {
                c.execute(&format!("UPDATE {t} SET {person} = ?3 WHERE {person} = ?1 AND {other} = ?2"), [gone, &val, keep])?;
            } else {
                c.execute(&format!("DELETE FROM {t} WHERE {person} = ?1 AND {other} = ?2"), [gone, &val])?;
            }
            u.pairs.push(((*t).into(), (*other).into(), (*person).into(), val, had > 0, at));
        }
    }
    // A second number or email is kept where it can still be read.
    let spare: Vec<String> = [("phone", "Other phone"), ("email", "Other email"), ("address", "Other address")]
        .iter()
        .filter(|(col, _)| !blank(k.get(*col)) && !blank(g.get(*col)) && k[*col] != g[*col])
        .map(|(col, label)| format!("{label}: {}", g[*col].as_str().unwrap_or("")))
        .collect();
    if !spare.is_empty() {
        let nid = ids::new_id("pnt");
        c.execute(
            "INSERT INTO ppl_notes (id, person_id, body, by_id, by_name, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![nid, keep, format!("Merged with {}. {}", name(&g), spare.join(". ")), user.id, user.name, time::now()],
        )?;
        u.note = Some(nid);
    }
    let now = time::now();
    c.execute("UPDATE ppl_people SET merged_into = ?2, updated_at = ?3 WHERE id = ?1", params![gone, keep, now])?;
    let id = ids::new_id("mrg");
    c.execute(
        "INSERT INTO ppl_merges (id, keep_id, gone_id, gone_name, undo_json, by_name, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![id, keep, gone, name(&g), db::json_text(&u)?, user.name, now],
    )?;
    Ok(id)
}

/// Takes a merge apart again. Returns (kept, the one that comes back).
pub fn split(c: &Connection, merge: &str) -> Result<(String, String)> {
    let (keep, gone, json): (String, String, String) = c
        .query_row("SELECT keep_id, gone_id, undo_json FROM ppl_merges WHERE id = ?1", [merge], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .optional()?
        .ok_or_else(|| invalid("This merge was already undone."))?;
    exists(c, &keep).map_err(|_| invalid("Undo the later merge first."))?;
    let u: Undo = serde_json::from_str(&json).map_err(|_| internal("that merge could not be read"))?;
    let now = record(c, &keep)?;
    for (col, v) in &u.set {
        // Only what is still as the merge left it; anything typed since stays.
        if now.get(col) == Some(v) {
            put(c, &keep, col, u.keep.get(col).unwrap_or(&Value::Null))?;
        }
    }
    for col in ["donor_id", "contact_id"] {
        put(c, &gone, col, u.gone.get(col).unwrap_or(&Value::Null))?;
    }
    c.execute("UPDATE ppl_people SET merged_into = NULL, updated_at = ?2 WHERE id = ?1", params![gone, time::now()])?;
    for (t, id) in &u.moved {
        c.execute(&format!("UPDATE OR IGNORE {t} SET person_id = ?2 WHERE id = ?1"), [id, &gone])?;
    }
    for (t, other, person, val, had, at) in &u.pairs {
        if !had {
            c.execute(&format!("DELETE FROM {t} WHERE {person} = ?1 AND {other} = ?2"), [&keep, val])?;
        }
        match at {
            Some(at) => c.execute(&format!("INSERT OR IGNORE INTO {t} ({other}, {person}, at) VALUES (?1, ?2, ?3)"), [val, &gone, at])?,
            None => c.execute(&format!("INSERT OR IGNORE INTO {t} ({other}, {person}) VALUES (?1, ?2)"), [val, &gone])?,
        };
    }
    if let Some(n) = &u.note {
        c.execute("DELETE FROM ppl_notes WHERE id = ?1", [n])?;
    }
    c.execute("DELETE FROM ppl_merges WHERE id = ?1", [merge])?;
    Ok((keep, gone))
}

/// `POST /api/people/{id}/merge` with `{ other }`: `id` stays.
pub async fn merge(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>, Json(b): Json<MergeBody>) -> Result<Json<Value>> {
    user.need(Perm::EditFundraising)?;
    let (keep, u) = (id.clone(), user.clone());
    let mid = state.db.tx(move |c| join(c, &keep, &b.other, &u)).await?;
    audit::log(&state, Some(&user), "people.merged", &format!("{} merged two contacts", user.first_name()), None, json!({ "merge": mid })).await?;
    changed(&state, &id);
    state.bus.publish("people.path.changed", json!({}));
    Ok(Json(json!({ "merge_id": mid })))
}

/// `POST /api/people/merges/{id}/undo`.
pub async fn undo(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    user.need(Perm::EditFundraising)?;
    let (keep, gone) = state.db.tx(move |c| split(c, &id)).await?;
    changed(&state, &keep);
    changed(&state, &gone);
    state.bus.publish("people.path.changed", json!({}));
    Ok(Json(json!({ "id": gone })))
}
