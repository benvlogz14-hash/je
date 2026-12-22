//! The Field dashboard and the results download.

use hq_core::prelude::*;

use crate::canvass::result_label;

/// Counts for the dashboard. `names` = false for viewers: no list or volunteer names, only totals.
pub fn dashboard(c: &Connection, names: bool, list_ids: Option<&[String]>) -> Result<Value> {
    // A volunteer sees only their own lists' numbers; everyone else the whole program.
    let (scope, vals): (String, Vec<String>) = match list_ids {
        Some(ids) if ids.is_empty() => ("0".into(), vec![]),
        Some(ids) => (
            format!("list_id IN ({})", (1..=ids.len()).map(|i| format!("?{i}")).collect::<Vec<_>>().join(", ")),
            ids.to_vec(),
        ),
        None => ("1".into(), vec![]),
    };
    let p = || rusqlite::params_from_iter(vals.iter());
    // A door counts once per visit: one result for one door at one moment (several voters may share it).
    let doors_sql = format!("SELECT COUNT(DISTINCT client_id) FROM fld_knocks WHERE {scope}");
    let knocked: i64 = c.query_row(&doors_sql, p(), |r| r.get(0))?;
    let talked: i64 = c.query_row(&format!("SELECT COUNT(DISTINCT client_id) FROM fld_knocks WHERE {scope} AND result = 'talked'"), p(), |r| r.get(0))?;
    let people: i64 = c.query_row(&format!("SELECT COUNT(DISTINCT voter_ref) FROM fld_knocks WHERE {scope} AND result = 'talked'"), p(), |r| r.get(0))?;
    let mut by_result = Vec::new();
    {
        let mut st = c.prepare(&format!("SELECT result, COUNT(DISTINCT client_id) FROM fld_knocks WHERE {scope} GROUP BY result ORDER BY 2 DESC"))?;
        let mut rows = st.query(p())?;
        while let Some(r) = rows.next()? {
            let code: String = r.get(0)?;
            by_result.push(json!({ "result": code, "label": result_label(&code), "n": r.get::<_, i64>(1)? }));
        }
    }
    let mut support = vec![0i64; 5];
    {
        // Each voter's latest support score.
        let mut st = c.prepare(&format!(
            "SELECT support FROM (SELECT voter_ref, support, ROW_NUMBER() OVER (PARTITION BY voter_ref ORDER BY at DESC) AS rn
               FROM fld_knocks WHERE {scope} AND support IS NOT NULL) WHERE rn = 1"
        ))?;
        let mut rows = st.query(p())?;
        while let Some(r) = rows.next()? {
            let s: i64 = r.get(0)?;
            if (1..=5).contains(&s) {
                support[(s - 1) as usize] += 1;
            }
        }
    }
    let mut by_day = Vec::new();
    {
        let mut st = c.prepare(&format!(
            "SELECT local_date, COUNT(DISTINCT client_id), COUNT(DISTINCT CASE WHEN result = 'talked' THEN client_id END)
             FROM fld_knocks WHERE {scope} GROUP BY local_date ORDER BY local_date DESC LIMIT 60"
        ))?;
        let mut rows = st.query(p())?;
        while let Some(r) = rows.next()? {
            by_day.push(json!({ "date": r.get::<_, String>(0)?, "doors": r.get::<_, i64>(1)?, "talked": r.get::<_, i64>(2)? }));
        }
    }
    by_day.reverse();
    let list_where = match list_ids {
        Some(_) => format!("l.id IN (SELECT value FROM json_each(?1))"),
        None => "l.status != 'archived'".into(),
    };
    let ids_json = serde_json::to_string(&list_ids.unwrap_or(&[]))?;
    let lists_sql = format!(
        "SELECT l.id, l.name, l.status, l.doors, l.due_date, u.name AS assignee_name,
                (SELECT COUNT(DISTINCT k.household_key) FROM fld_knocks k WHERE k.list_id = l.id) AS knocked,
                (SELECT COUNT(DISTINCT k.household_key) FROM fld_knocks k WHERE k.list_id = l.id AND k.result = 'talked') AS talked
         FROM fld_lists l LEFT JOIN users u ON u.id = l.assignee_id WHERE {list_where} ORDER BY l.created_at DESC LIMIT 200"
    );
    let mut lists = if list_ids.is_some() { db::rows(c, &lists_sql, [ids_json])? } else { db::rows(c, &lists_sql, [])? };
    if !names {
        for l in lists.iter_mut() {
            l["name"] = Value::Null;
            l["assignee_name"] = Value::Null;
            l["id"] = Value::Null;
        }
    }
    let volunteers = if names {
        db::rows(
            c,
            &format!(
                "SELECT by_name AS name, COUNT(DISTINCT client_id) AS doors,
                        COUNT(DISTINCT CASE WHEN result = 'talked' THEN client_id END) AS talked, MAX(at) AS last_at
                 FROM fld_knocks WHERE {} GROUP BY by_name ORDER BY doors DESC LIMIT 100",
                scope.replace("?", "?")
            ),
            rusqlite::params_from_iter(vals.iter()),
        )?
    } else {
        vec![]
    };
    let voters: i64 = db::one(c, "SELECT COUNT(*) FROM fld_voters WHERE removed_at IS NULL", [])?;
    let list_doors: i64 = match list_ids {
        Some(_) => c.query_row("SELECT COALESCE(SUM(doors), 0) FROM fld_lists WHERE id IN (SELECT value FROM json_each(?1))", [serde_json::to_string(&list_ids.unwrap_or(&[]))?], |r| r.get(0))?,
        None => db::one(c, "SELECT COALESCE(SUM(doors), 0) FROM fld_lists WHERE status = 'open'", [])?,
    };
    Ok(json!({
        "voters": voters,
        "doors_on_lists": list_doors,
        "knocked": knocked,
        "talked": talked,
        "people_talked": people,
        "contact_rate": if knocked > 0 { (talked as f64) / (knocked as f64) } else { 0.0 },
        "by_result": by_result,
        "support": support,
        "by_day": by_day,
        "lists": lists,
        "volunteers": volunteers,
    }))
}

/// A CSV cell that a spreadsheet will never run as a formula.
pub fn csv_cell(s: &str) -> String {
    let mut t = s.to_string();
    if t.starts_with(['=', '+', '-', '@', '\t', '\r']) && t.parse::<f64>().is_err() {
        t = format!("'{t}");
    }
    if t.contains([',', '"', '\n', '\r']) {
        format!("\"{}\"", t.replace('"', "\"\""))
    } else {
        t
    }
}

/// Every knock as CSV: one row per voter per visit.
pub fn export_csv(c: &Connection) -> Result<(String, i64)> {
    let mut out = String::from("Date,Time (UTC),Walk list,Voter ID,First name,Last name,Address,City,ZIP,Party,Result,Support (1-5),Issues,Notes,Follow-up,Knocked by\n");
    let mut st = c.prepare(
        "SELECT k.local_date, k.at, l.name, v.voter_id, v.first_name, v.last_name, v.address, v.city, v.zip, v.party, k.result, k.support,
                k.issues_json, k.notes, k.follow_json, k.by_name
         FROM fld_knocks k JOIN fld_voters v ON v.id = k.voter_ref LEFT JOIN fld_lists l ON l.id = k.list_id ORDER BY k.at, v.last_name",
    )?;
    let mut rows = st.query([])?;
    let mut n = 0;
    while let Some(r) = rows.next()? {
        let s = |i: usize| -> rusqlite::Result<String> { Ok(r.get::<_, Option<String>>(i)?.unwrap_or_default()) };
        let list_of = |j: String| -> String { serde_json::from_str::<Vec<String>>(&j).unwrap_or_default().join("; ") };
        let at = s(1)?;
        let cells = [
            s(0)?,
            at.get(11..16).unwrap_or("").to_string(),
            s(2)?,
            s(3)?,
            s(4)?,
            s(5)?,
            s(6)?,
            s(7)?,
            s(8)?,
            crate::voterfile::party_label(&s(9)?).to_string(),
            result_label(&s(10)?).to_string(),
            r.get::<_, Option<i64>>(11)?.map(|x| x.to_string()).unwrap_or_default(),
            list_of(s(12)?),
            s(13)?,
            list_of(s(14)?).replace("yard_sign", "yard sign"),
            s(15)?,
        ];
        out.push_str(&cells.iter().map(|x| csv_cell(x)).collect::<Vec<_>>().join(","));
        out.push('\n');
        n += 1;
    }
    Ok((out, n))
}

#[cfg(test)]
mod tests {
    use super::csv_cell;

    #[test]
    fn formulas_are_neutralised() {
        assert_eq!(csv_cell("=HYPERLINK(\"x\")"), "\"'=HYPERLINK(\"\"x\"\")\"");
        assert_eq!(csv_cell("+1 555"), "'+1 555");
        assert_eq!(csv_cell("@cmd"), "'@cmd");
        assert_eq!(csv_cell("-3"), "-3");
        assert_eq!(csv_cell("plain, text"), "\"plain, text\"");
    }
}
