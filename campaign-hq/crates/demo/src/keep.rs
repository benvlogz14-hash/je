//! Taking the sample out of a copy people have worked in. A row the sample made stays when a person changed it or when
//! something real hangs off it: it gets an ordinary id of its own first ([`adopt`]), so from then on it is the campaign's
//! row like any other. What background jobs made out of sample records goes with them.

use crate::util::*;
use hq_core::prelude::*;
use hq_core::rusqlite::params_from_iter;
use hq_core::time;

/// A sample id somewhere inside a longer text (a link, a job's key).
const IN_TEXT: &str = "*_??????????5amp1e??????????*";

/// What the activity feed calls a thing, its table, and the lines that mean a person changed what it says. Ticking,
/// pausing or deciding something made up does not make it real.
const EDITED: &[(&str, &str, &[&str])] = &[
    ("task", "tasks", &["team.task.changed"]),
    ("event", "sch_events", &["schedule.event.changed"]),
    ("series", "sch_series", &["schedule.series.changed", "schedule.routine.changed"]),
    ("automation", "sch_rules", &["schedule.automation.changed"]),
    ("category", "fin_categories", &["finance.category.changed"]),
    ("account", "fin_accounts", &["finance.account.changed"]),
    ("vendor", "fin_vendors", &["finance.vendor.changed"]),
    ("transaction", "fin_transactions", &["finance.transaction.changed"]),
    ("recurring", "fin_recurring", &["finance.recurring.changed"]),
    ("debt", "fin_debts", &["finance.debt.changed"]),
    ("period", "fin_periods", &["finance.period.changed", "finance.period.filed"]),
    ("kb_article", "kb_articles", &["ai.answer.updated"]),
    ("saved_reply", "msg_canned", &["inbox.reply.edited"]),
    ("tag", "msg_tags", &["inbox.tag.edited"]),
    ("segment", "msg_segments", &["inbox.segment.edited"]),
    ("flow", "flow_flows", &["flows.flow.updated", "flows.flow.published", "flows.flow.version_restored", "flows.trigger.added", "flows.trigger.changed"]),
    ("sequence", "seq_sequences", &["broadcasts.sequence.updated"]),
    ("broadcast", "bc_broadcasts", &["broadcasts.broadcast.updated"]),
    ("growth_tool", "gr_tools", &["growth.tool.updated"]),
    ("goal", "fr_goals", &["fundraising.goal.changed"]),
    ("pledge", "fr_pledges", &["fundraising.pledge.changed"]),
    ("call_sheet", "fr_call_sheets", &["fundraising.calltime.sheet_changed", "fundraising.calltime.item_added"]),
];

/// The names the sample gives its lists, pathways, stages and accounts (these tables do not say who changed them).
const LISTS: &[&str] = &["Can get texts", "Monthly givers", "Gave before, not lately", "Gave $250 or more", "House party hosts", "Saturday canvass team"];
const PATHS: &[&str] = &["Volunteers", "Donors", "", "Partners and vendors"];
const STAGES: &[(usize, &str)] = &[
    (0, "Interested"), (0, "Contacted"), (0, "Signed up for a shift"), (0, "Showed up"), (0, "Leader"),
    (1, "To ask"), (1, "Asked"), (1, "Gave"), (1, "Thanked"), (1, "Asked to give monthly"),
    (3, "Looking into"), (3, "Talking"), (3, "Working together"), (3, "Not now"),
];

fn tables(tx: &Connection) -> Result<Vec<String>> {
    let mut st = tx.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")?;
    let v = st.query_map([], |r| r.get(0))?.collect::<std::result::Result<_, _>>()?;
    Ok(v)
}

/// `(column, may be empty)` of a table.
fn columns(tx: &Connection, table: &str) -> Result<Vec<(String, bool)>> {
    let mut st = tx.prepare("SELECT name, \"notnull\" = 0 AND pk = 0 FROM pragma_table_info(?1)")?;
    let v = st.query_map([table], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<std::result::Result<_, _>>()?;
    Ok(v)
}

fn q(name: &str) -> String {
    format!("\"{}\"", name.replace('"', ""))
}

/// Runs a statement when the tables it needs are part of this program. `?1` is the sample id pattern when it is used.
fn run(tx: &Connection, needs: &[&str], sql: &str) -> Result<usize> {
    for t in needs {
        if !has_table(tx, t)? {
            return Ok(0);
        }
    }
    Ok(if sql.contains("?1") { tx.execute(sql, [ID_GLOB])? } else { tx.execute(sql, [])? })
}

fn setting(tx: &Connection, key: &str) -> Result<Option<String>> {
    Ok(tx.query_row("SELECT value FROM settings WHERE key = ?1", [key], |r| r.get(0)).optional()?)
}

/// When the sample had been put in: anything dated later was done by a person or a job.
fn seeded_at(tx: &Connection) -> Result<String> {
    Ok(tx
        .query_row(
            "SELECT MAX(updated_at) FROM settings WHERE (key = 'campaign.sample_data' AND value = 'true') OR key IN ('connections.sample', 'demo.launch_seeded')",
            [],
            |r| r.get::<_, Option<String>>(0),
        )?
        .unwrap_or_else(|| "9999".into()))
}

/// Finds every sample row a person changed, or that real records need, and makes it an ordinary row.
pub(crate) fn adopt(tx: &Transaction) -> Result<usize> {
    let since = seeded_at(tx)?;
    tx.execute_batch("CREATE TEMP TABLE IF NOT EXISTS hq_keep (t TEXT NOT NULL, id TEXT NOT NULL, new TEXT, PRIMARY KEY (t, id)); DELETE FROM hq_keep;")?;
    let real = "actor_id IS NOT NULL AND id NOT GLOB ?1 AND target_id GLOB ?1";
    for (kind, table, lines) in EDITED {
        if !has_table(tx, table)? {
            continue;
        }
        for l in *lines {
            tx.execute(
                &format!(
                    "INSERT OR IGNORE INTO hq_keep (t, id) SELECT ?2, target_id FROM activity WHERE {real} AND target_type = ?3 AND kind = ?4
                       AND (?3 != 'task' OR summary LIKE '% updated the task: %')
                       AND (?3 != 'call_sheet' OR (summary NOT LIKE '% put away the call list %' AND summary NOT LIKE '% brought back the call list %'))"
                ),
                params![ID_GLOB, table, kind, l],
            )?;
        }
    }
    // Things that say themselves when they were changed.
    let mark = |t: &str, needs: &[&str], from: &str| -> Result<()> {
        for n in needs.iter().chain([&t]) {
            if !has_table(tx, n)? {
                return Ok(());
            }
        }
        let sql = format!("INSERT OR IGNORE INTO hq_keep (t, id) SELECT '{t}', {from}");
        if sql.contains("?2") {
            tx.execute(&sql, params![ID_GLOB, since])?;
        } else {
            tx.execute(&sql, [ID_GLOB])?;
        }
        Ok(())
    };
    mark("notes", &[], "id FROM notes WHERE id GLOB ?1 AND updated_at > ?2")?;
    mark("out_blasts", &[], "id FROM out_blasts WHERE id GLOB ?1 AND status = 'draft' AND updated_at > ?2")?;
    if has_col(tx, "flow_flows", "draft_rev")? {
        mark("flow_flows", &[], "id FROM flow_flows WHERE id GLOB ?1 AND draft_rev > 0 AND updated_at > ?2")?;
    }
    mark("ppl_notes", &[], "id FROM ppl_notes WHERE id GLOB ?1 AND edited_at > ?2")?;
    // A budget someone typed over a made-up one.
    mark(
        "fin_budgets",
        &[],
        "b.id FROM fin_budgets b JOIN activity a ON a.kind = 'finance.budget.changed' AND a.target_id = b.category_id AND json_extract(a.detail, '$.month') = b.month
         WHERE b.id GLOB ?1 AND a.actor_id IS NOT NULL AND a.id NOT GLOB ?1",
    )?;
    keep_people(tx, &since, &mark)?;
    // Lists, pathways and stages: with a real person in them, or renamed.
    mark(
        "ppl_lists",
        &["ppl_list_people"],
        "l.id FROM ppl_lists l WHERE l.id GLOB ?1 AND ((l.kind = 'smart' AND l.updated_at > ?2) OR EXISTS (SELECT 1 FROM ppl_list_people m JOIN ppl_people p ON p.id = m.person_id
           WHERE m.list_id = l.id AND (p.id NOT GLOB ?1 OR (m.at > ?2 AND p.id IN (SELECT id FROM hq_keep WHERE t = 'ppl_people')))))",
    )?;
    renamed(tx, "ppl_lists", LISTS)?;
    let stages: Vec<&str> = STAGES.iter().map(|s| s.1).collect();
    renamed(tx, "ppl_stages", &stages)?;
    renamed(tx, "ppl_paths", PATHS)?;
    mark(
        "ppl_paths",
        &["ppl_cards", "ppl_stages"],
        "p.id FROM ppl_paths p WHERE p.id GLOB ?1 AND (EXISTS (SELECT 1 FROM ppl_cards c JOIN ppl_people x ON x.id = c.person_id WHERE c.path_id = p.id AND (x.id NOT GLOB ?1 OR (c.moved_at > ?2 AND x.id IN (SELECT id FROM hq_keep WHERE t = 'ppl_people'))))
           OR EXISTS (SELECT 1 FROM ppl_stages s WHERE s.path_id = p.id AND (s.id NOT GLOB ?1 OR s.id IN (SELECT id FROM hq_keep WHERE t = 'ppl_stages'))))",
    )?;
    mark("ppl_stages", &[], "id FROM ppl_stages WHERE id GLOB ?1 AND path_id IN (SELECT id FROM hq_keep WHERE t = 'ppl_paths')")?;
    // Money: what a real payment uses comes with it. (Accounts do not: their opening balances are made up.)
    let accounts = ["Operating account (Shoreline Community Bank)", "Operating account (Front Range Community Bank)", "Savings (Shoreline Community Bank)", "Savings (Front Range Community Bank)", "Campaign debit card", "Petty cash"];
    renamed(tx, "fin_accounts", &accounts)?;
    let staying = |col: &str| {
        format!(
            "SELECT {col} FROM fin_transactions WHERE {col} GLOB ?1 AND ((id NOT GLOB ?1 AND COALESCE(recurring_id, '') NOT GLOB ?1) OR id IN (SELECT id FROM hq_keep WHERE t = 'fin_transactions'))
             UNION SELECT {col} FROM fin_recurring WHERE {col} GLOB ?1 AND (id NOT GLOB ?1 OR id IN (SELECT id FROM hq_keep WHERE t = 'fin_recurring'))"
        )
    };
    mark("fin_vendors", &["fin_transactions"], &format!("* FROM ({})", staying("vendor_id")))?;
    mark("fin_categories", &["fin_transactions"], &format!("* FROM ({})", staying("category_id")))?;
    mark("fin_categories", &[], "category_id FROM fin_budgets WHERE category_id GLOB ?1 AND (id NOT GLOB ?1 OR id IN (SELECT id FROM hq_keep WHERE t = 'fin_budgets'))")?;
    // Donors with real gifts, tags on real contacts, call lists with someone the team added.
    mark("ab_donors", &[], "donor_id FROM ab_contributions WHERE donor_id GLOB ?1 AND source != 'demo'")?;
    mark("msg_tags", &[], "tag_id FROM msg_contact_tags WHERE tag_id GLOB ?1 AND contact_id NOT GLOB ?1")?;
    mark("fr_call_sheets", &[], "sheet_id FROM fr_call_items WHERE sheet_id GLOB ?1 AND id NOT GLOB ?1 AND COALESCE(donor_id, '') NOT GLOB ?1")?;
    mark("out_blasts", &["out_messages"], "blast_id FROM out_messages WHERE blast_id GLOB ?1 AND person_id IS NOT NULL AND person_id NOT GLOB ?1")?;
    // Parts of what stays.
    mark("flow_flows", &[], "flow_id FROM gr_tools WHERE flow_id GLOB ?1 AND (id NOT GLOB ?1 OR id IN (SELECT id FROM hq_keep WHERE t = 'gr_tools'))")?;
    mark("flow_triggers", &[], "id FROM flow_triggers WHERE id GLOB ?1 AND flow_id IN (SELECT id FROM hq_keep WHERE t = 'flow_flows')")?;
    if has_col(tx, "sch_events", "series_id")? {
        mark("sch_events", &["sch_series"], "id FROM sch_events WHERE id GLOB ?1 AND series_id IN (SELECT id FROM hq_keep WHERE t = 'sch_series')")?;
    }
    // Only rows that are still there (someone may have changed a thing and then removed it).
    for t in tables(tx)? {
        if has_col(tx, &t, "id")? {
            tx.execute(&format!("DELETE FROM hq_keep WHERE t = ?1 AND id NOT IN (SELECT id FROM {})", q(&t)), [&t])?;
        }
    }
    settle(tx)?;
    rename_ids(tx)
}

fn renamed(tx: &Connection, table: &str, ours: &[&str]) -> Result<()> {
    if !has_table(tx, table)? {
        return Ok(());
    }
    let marks = vec!["?"; ours.len()].join(",");
    tx.execute(
        &format!("INSERT OR IGNORE INTO hq_keep (t, id) SELECT '{table}', id FROM {table} WHERE id GLOB '{ID_GLOB}' AND name NOT IN ({marks})"),
        params_from_iter(ours.iter()),
    )?;
    Ok(())
}

/// People someone wrote about or changed. Details typed on a made-up donor or Instagram contact are kept on the person,
/// since the made-up gifts, messages and account around them go.
fn keep_people(tx: &Transaction, since: &str, mark: &dyn Fn(&str, &[&str], &str) -> Result<()>) -> Result<()> {
    if !has_table(tx, "ppl_people")? {
        return Ok(());
    }
    // Notes on a made-up contact or donor.
    let mut found: Vec<(&str, String, Option<String>, Option<String>, Option<String>, Option<String>)> = Vec::new();
    {
        let mut st = tx.prepare(
            "SELECT id, name, email, phone, notes FROM msg_contacts c WHERE id GLOB ?1 AND (
               EXISTS (SELECT 1 FROM activity a WHERE a.kind = 'inbox.contact.edited' AND a.target_id = c.id AND a.actor_id IS NOT NULL AND a.id NOT GLOB ?1)
               OR EXISTS (SELECT 1 FROM msg_messages m WHERE m.contact_id = c.id AND m.direction = 'note' AND m.id NOT GLOB ?1 AND m.user_id IS NOT NULL))",
        )?;
        for r in st.query_map([ID_GLOB], |r| Ok(("contact_id", r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)))? {
            found.push(r?);
        }
        let mut st = tx.prepare(
            "SELECT id, NULL, NULL, NULL, notes FROM ab_donors d WHERE id GLOB ?1 AND COALESCE(TRIM(notes), '') != ''
               AND EXISTS (SELECT 1 FROM activity a WHERE a.kind = 'fundraising.donor.changed' AND a.target_id = d.id AND a.actor_id IS NOT NULL AND a.id NOT GLOB ?1)",
        )?;
        for r in st.query_map([ID_GLOB], |r| Ok(("donor_id", r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)))? {
            found.push(r?);
        }
    }
    let now = time::now();
    for (col, id, name, email, phone, notes) in found {
        let have: Option<String> = tx.query_row(&format!("SELECT id FROM ppl_people WHERE {col} = ?1"), [&id], |r| r.get(0)).optional()?;
        let pid = match have {
            Some(p) => {
                tx.execute(
                    "UPDATE ppl_people SET name = COALESCE(NULLIF(TRIM(?2), ''), name), email = COALESCE(?3, email), phone = COALESCE(?4, phone), updated_at = ?5 WHERE id = ?1",
                    params![p, name, email, phone, now],
                )?;
                p
            }
            None => {
                let p = ids::new_id("prs");
                let who = match (col, name) {
                    ("donor_id", _) => tx.query_row("SELECT TRIM(COALESCE(first_name, '') || ' ' || COALESCE(last_name, '')) FROM ab_donors WHERE id = ?1", [&id], |r| r.get::<_, String>(0))?,
                    (_, n) => n.unwrap_or_default(),
                };
                let who = if who.trim().is_empty() { "Someone from the inbox".to_string() } else { who };
                tx.execute(
                    "INSERT INTO ppl_people (id, kind, name, email, phone, source, created_at, updated_at) VALUES (?1, 'person', ?2, ?3, ?4, 'manual', ?5, ?5)",
                    params![p, who, email, phone, now],
                )?;
                p
            }
        };
        if is_sample_id(&pid) {
            tx.execute("INSERT OR IGNORE INTO hq_keep (t, id) VALUES ('ppl_people', ?1)", [&pid])?;
        }
        let mut said: Vec<(String, Option<String>)> = notes.filter(|n| !n.trim().is_empty()).map(|n| (n, None)).into_iter().collect();
        if col == "contact_id" {
            let mut st = tx.prepare("SELECT text, user_id FROM msg_messages WHERE contact_id = ?1 AND direction = 'note' AND id NOT GLOB ?2 AND user_id IS NOT NULL AND text IS NOT NULL ORDER BY at")?;
            for r in st.query_map([id.as_str(), ID_GLOB], |r| Ok((r.get(0)?, r.get(1)?)))? {
                said.push(r?);
            }
        }
        for (body, by) in said {
            tx.execute(
                "INSERT INTO ppl_notes (id, person_id, body, by_id, by_name, at) VALUES (?1, ?2, ?3, ?4, (SELECT name FROM users WHERE id = ?4), ?5)",
                params![ids::new_id("pnt"), pid, body, by, now],
            )?;
        }
    }
    // Written about, or their details typed over. A job may only have filled in blanks from the donor or the contact.
    mark("ppl_people", &["ppl_notes"], "person_id FROM ppl_notes WHERE person_id GLOB ?1 AND (id NOT GLOB ?1 OR id IN (SELECT id FROM hq_keep WHERE t = 'ppl_notes'))")?;
    let differs = |col: &str| {
        format!(
            "(p.{col} IS NOT NULL AND LOWER(p.{col}) NOT IN (SELECT LOWER({col}) FROM ab_donors WHERE id = p.donor_id AND {col} IS NOT NULL UNION SELECT LOWER({col}) FROM msg_contacts WHERE id = p.contact_id AND {col} IS NOT NULL))"
        )
    };
    let phone = "(p.phone IS NOT NULL AND SUBSTR(REPLACE(REPLACE(REPLACE(REPLACE(p.phone, '-', ''), ' ', ''), '(', ''), ')', ''), -10) NOT IN
        (SELECT SUBSTR(REPLACE(REPLACE(REPLACE(REPLACE(x, '-', ''), ' ', ''), '(', ''), ')', ''), -10) FROM (SELECT phone AS x FROM ab_donors WHERE id = p.donor_id AND phone IS NOT NULL UNION SELECT phone FROM msg_contacts WHERE id = p.contact_id AND phone IS NOT NULL)))";
    let name = "(p.name NOT IN (SELECT TRIM(COALESCE(first_name, '') || ' ' || COALESCE(last_name, '')) FROM ab_donors WHERE id = p.donor_id UNION SELECT COALESCE(NULLIF(TRIM(name), ''), '@' || username, 'Someone from the DMs') FROM msg_contacts WHERE id = p.contact_id))";
    mark(
        "ppl_people",
        &[],
        &format!(
            "p.id FROM ppl_people p WHERE p.id GLOB ?1 AND p.updated_at > ?2 AND (
               (p.donor_id IS NULL AND p.contact_id IS NULL) OR p.website IS NOT NULL OR {name} OR {} OR {phone})",
            differs("email")
        ),
    )?;
    let _ = since;
    Ok(())
}

/// What a kept row says about the made-up things around it is taken off, so it can stand on its own.
fn settle(tx: &Transaction) -> Result<()> {
    let kept = |t: &str| format!("id IN (SELECT id FROM hq_keep WHERE t = '{t}')");
    let up = |t: &str, set: &str| -> Result<()> {
        if has_table(tx, t)? {
            tx.execute(&format!("UPDATE {t} SET {set} WHERE {}", kept(t)), [])?;
        }
        Ok(())
    };
    // Without this the next sync would take the person away with the donor or contact they came from. The sample's "agreed
    // to texts" is made up, so it does not stay on someone who may now be real.
    up(
        "ppl_people",
        "source = 'manual', sms_ok = CASE WHEN sms_ok_how IN ('Agreed on ActBlue', 'Texted START') THEN 0 ELSE sms_ok END,
         sms_ok_how = CASE WHEN sms_ok_how IN ('Agreed on ActBlue', 'Texted START') THEN NULL ELSE sms_ok_how END,
         donor_id = CASE WHEN donor_id IN (SELECT id FROM hq_keep WHERE t = 'ab_donors') THEN donor_id END, contact_id = NULL",
    )?;
    up("fin_transactions", "source = CASE WHEN source = 'demo' THEN 'manual' ELSE source END")?;
    if has_col(tx, "sch_events", "read_only")? {
        up(
            "sch_events",
            "source = 'hq', external_id = NULL, etag = NULL, html_link = NULL, read_only = 0, sync_state = 'local', sync_error = NULL, calendar_id = CASE WHEN calendar_id LIKE '%5amp1e%' THEN NULL ELSE calendar_id END",
        )?;
    }
    up("sch_series", "source = 'hq', external_id = NULL, etag = NULL, read_only = 0, sync_state = 'local', sync_error = NULL, calendar_id = CASE WHEN calendar_id LIKE '%5amp1e%' THEN NULL ELSE calendar_id END")?;
    // A trigger with no account answers on every connected one, so what stays of an automation stays switched off.
    up("flow_flows", "status = CASE WHEN status = 'live' THEN 'paused' ELSE status END")?;
    up("flow_triggers", "enabled = CASE WHEN channel_id GLOB '*_??????????5amp1e??????????' THEN 0 ELSE enabled END")?;
    up("gr_tools", "enabled = 0")?;
    up("seq_sequences", "status = CASE WHEN status IN ('live', 'active') THEN 'paused' ELSE status END")?;
    up("bc_broadcasts", "status = CASE WHEN status IN ('scheduled', 'sending', 'needs_approval') THEN 'draft' ELSE status END, scheduled_at = NULL, approval_id = NULL")?;
    // A donor with real gifts keeps the sums of those only.
    up(
        "ab_donors",
        "gift_count = (SELECT COUNT(*) FROM ab_contributions c WHERE c.donor_id = ab_donors.id AND c.source != 'demo'),
         total_cents = (SELECT COALESCE(SUM(amount_cents - COALESCE(refund_cents, 0)), 0) FROM ab_contributions c WHERE c.donor_id = ab_donors.id AND c.source != 'demo'),
         largest_cents = (SELECT COALESCE(MAX(amount_cents), 0) FROM ab_contributions c WHERE c.donor_id = ab_donors.id AND c.source != 'demo'),
         refund_cents = (SELECT COALESCE(SUM(refund_cents), 0) FROM ab_contributions c WHERE c.donor_id = ab_donors.id AND c.source != 'demo'),
         first_gift_at = (SELECT MIN(paid_at) FROM ab_contributions c WHERE c.donor_id = ab_donors.id AND c.source != 'demo'),
         last_gift_at = (SELECT MAX(paid_at) FROM ab_contributions c WHERE c.donor_id = ab_donors.id AND c.source != 'demo'),
         recurring_active = 0, recurring_cents = 0, contact_id = NULL",
    )?;
    Ok(())
}

/// Gives every kept row an ordinary id, everywhere it is mentioned.
fn rename_ids(tx: &Transaction) -> Result<usize> {
    let kept: Vec<String> = {
        let mut st = tx.prepare("SELECT DISTINCT id FROM hq_keep")?;
        let v = st.query_map([], |r| r.get(0))?.collect::<std::result::Result<_, _>>()?;
        v
    };
    if kept.is_empty() {
        return Ok(0);
    }
    for id in &kept {
        let prefix = id.split('_').next().unwrap_or("row");
        tx.execute("UPDATE hq_keep SET new = ?2 WHERE id = ?1", [id, &ids::new_id(prefix)])?;
    }
    tx.execute_batch("PRAGMA defer_foreign_keys = ON; CREATE INDEX IF NOT EXISTS temp.hq_keep_id ON hq_keep (id);")?;
    for t in tables(tx)? {
        for (col, _) in columns(tx, &t)? {
            let (t, c) = (q(&t), q(&col));
            let any = |pat: &str| -> Result<bool> {
                Ok(tx.query_row(&format!("SELECT 1 FROM {t} WHERE typeof({c}) = 'text' AND {c} GLOB ?1 LIMIT 1"), [pat], |_| Ok(())).optional()?.is_some())
            };
            if any(ID_GLOB)? {
                tx.execute(&format!("UPDATE {t} SET {c} = (SELECT k.new FROM hq_keep k WHERE k.id = {t}.{c}) WHERE {c} IN (SELECT id FROM hq_keep)"), [])?;
            }
            // Inside links, keys and saved settings.
            let Ok(mut st) = tx.prepare(&format!("SELECT rowid, {c} FROM {t} WHERE typeof({c}) = 'text' AND LENGTH({c}) > 26 AND {c} GLOB ?1")) else { continue };
            let long: Vec<(i64, String)> = match st.query_map([IN_TEXT], |r| Ok((r.get(0)?, r.get(1)?))) {
                Ok(rows) => rows.collect::<std::result::Result<_, _>>()?,
                Err(_) => continue,
            };
            for (row, text) in long {
                if let Some(new) = swap(tx, &text)? {
                    tx.execute(&format!("UPDATE {t} SET {c} = ?2 WHERE rowid = ?1"), params![row, new])?;
                }
            }
        }
    }
    Ok(kept.len())
}

/// A text with the ids of kept rows replaced by their new ones; `None` when it names none of them.
fn swap(tx: &Connection, text: &str) -> Result<Option<String>> {
    let mut out = text.to_string();
    let mut from = 0;
    let mut hit = false;
    while let Some(i) = out[from..].find(MARK).map(|i| i + from) {
        from = i + MARK.len();
        // `<prefix>_<10>5amp1e<10>`
        let (Some(under), end) = (i.checked_sub(11), i + 16) else { continue };
        if !out.is_char_boundary(under) || !out.is_char_boundary(end.min(out.len())) || end > out.len() || out.as_bytes()[under] != b'_' {
            continue;
        }
        let start = out[..under].rfind(|c: char| !c.is_ascii_lowercase()).map(|p| p + out[p..].chars().next().map_or(1, char::len_utf8)).unwrap_or(0);
        let new: Option<String> = tx.prepare_cached("SELECT new FROM hq_keep WHERE id = ?1")?.query_row([&out[start..end]], |r| r.get(0)).optional()?;
        if let Some(n) = new {
            out.replace_range(start..end, &n);
            from = start + n.len();
            hit = true;
        }
    }
    Ok(hit.then_some(out))
}

/// Titles of what is about to go, so the bells about them can go too.
pub(crate) fn note_titles(tx: &Transaction) -> Result<()> {
    tx.execute_batch("CREATE TEMP TABLE IF NOT EXISTS hq_gone (title TEXT PRIMARY KEY); DELETE FROM hq_gone;")?;
    for t in ["sch_events", "tasks"] {
        tx.execute(&format!("INSERT OR IGNORE INTO hq_gone SELECT title FROM {t} WHERE id GLOB ?1 AND LENGTH(title) > 5"), [ID_GLOB])?;
    }
    Ok(())
}

/// True when a compliance key (`fix:over_limit:ab:812`) is about a gift or payment that is not there any more.
fn about_nothing(tx: &Connection, key: &str) -> Result<bool> {
    if key.contains(MARK) {
        return Ok(true);
    }
    for (tag, table, col) in [("ab:", "ab_contributions", "lineitem_id"), ("tx:", "fin_transactions", "id")] {
        let at = if key.starts_with(tag) { Some(0) } else { key.find(&format!(":{tag}")).map(|i| i + 1) };
        if let Some(i) = at {
            let id = &key[i + tag.len()..];
            return Ok(tx.query_row(&format!("SELECT 1 FROM {table} WHERE {col} = ?1"), [id], |_| Ok(())).optional()?.is_none());
        }
    }
    Ok(false)
}

/// What the jobs made out of sample records, and what was left pointing at them. Runs after the sample rows are gone;
/// `rules_gone` is true when the compliance rules were the sample's. Also repairs a copy an earlier program cleaned.
pub(crate) fn leftovers(tx: &Transaction, rules_gone: bool) -> Result<()> {
    let untouched = |t: &str, kind: &str, line: &str| {
        format!("NOT EXISTS (SELECT 1 FROM activity a WHERE a.target_type = '{kind}' AND a.target_id = {t}.id AND a.actor_id IS NOT NULL AND a.kind = '{line}' {})", if kind == "task" { "AND a.summary LIKE '% updated the task: %'" } else { "" })
    };
    let (task, event) = (untouched("tasks", "task", "team.task.changed"), untouched("sch_events", "event", "schedule.event.changed"));
    let mut drop: Vec<(&str, String)> = Vec::new();
    // Compliance deadlines and their to-dos.
    for (t, clean) in [("sch_events", &event), ("tasks", &task)] {
        if t == "sch_events" && !has_col(tx, t, "ref_type")? {
            continue;
        }
        let mut st = tx.prepare(&format!("SELECT id, COALESCE(ref_id, '') FROM {t} WHERE ref_type = 'compliance' AND {clean}"))?;
        let rows: Vec<(String, String)> = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<std::result::Result<_, _>>()?;
        for (id, key) in rows {
            if rules_gone || about_nothing(tx, &key)? {
                drop.push((t, id));
            }
        }
    }
    // To-dos and events a job made for something of the sample's: a routine's checklist, a pushed pledge, an automation.
    let sql = [
        ("tasks", "tasks", format!("SELECT id FROM tasks WHERE ref_id GLOB ?1 AND (ref_type = 'schedule_routine' OR created_by IS NULL) AND {task}")),
        ("sch_events", "sch_series", format!("SELECT id FROM sch_events WHERE (series_id GLOB ?1 OR (push_key IS NOT NULL AND (push_key GLOB ?1 OR ref_id GLOB ?1))) AND {event}")),
        ("tasks", "sch_rule_runs", format!("SELECT id FROM tasks WHERE id IN (SELECT made_id FROM sch_rule_runs WHERE rule_id GLOB ?1 OR dedupe_key GLOB ?1) AND {task}")),
        ("sch_events", "sch_rule_runs", format!("SELECT id FROM sch_events WHERE id IN (SELECT made_id FROM sch_rule_runs WHERE rule_id GLOB ?1 OR dedupe_key GLOB ?1) AND {event}")),
        // A made-up repeating bill that came due.
        ("fin_transactions", "fin_transactions", format!("SELECT id FROM fin_transactions WHERE recurring_id GLOB ?1 AND source = 'recurring' AND {}", untouched("fin_transactions", "transaction", "finance.transaction.changed"))),
    ];
    for (t, needs, s) in &sql {
        if !has_table(tx, needs)? || !has_table(tx, t)? {
            continue;
        }
        let mut st = tx.prepare(s)?;
        for r in st.query_map([IN_TEXT], |r| r.get::<_, String>(0))? {
            drop.push((t, r?));
        }
    }
    for (t, id) in &drop {
        if *t != "fin_transactions" {
            tx.execute(&format!("INSERT OR IGNORE INTO hq_gone SELECT title FROM {t} WHERE id = ?1 AND LENGTH(title) > 5"), [id])?;
        }
        tx.execute(&format!("DELETE FROM {t} WHERE id = ?1"), [id])?;
    }
    run(tx, &["sch_rule_runs"], &format!("DELETE FROM sch_rule_runs WHERE rule_id GLOB ?1 OR dedupe_key GLOB '{IN_TEXT}'"))?;
    run(tx, &[], "DELETE FROM approvals WHERE ref_id GLOB ?1")?;
    // A promise logged while trying a call list of made-up donors.
    run(tx, &[], "DELETE FROM fr_pledges WHERE donor_id GLOB ?1")?;
    // Runs, deliveries, reminders and the like whose owner is gone.
    run(tx, &[], "DELETE FROM flow_runs WHERE contact_id GLOB ?1 OR flow_id GLOB ?1")?;
    run(tx, &[], "DELETE FROM flow_events WHERE contact_id GLOB ?1 OR flow_id GLOB ?1 OR run_id GLOB ?1")?;
    run(tx, &[], "DELETE FROM seq_subscriptions WHERE contact_id GLOB ?1")?;
    run(tx, &["bc_seq_deliveries"], "DELETE FROM bc_seq_deliveries WHERE sequence_id GLOB ?1 OR contact_id GLOB ?1")?;
    run(tx, &["flows_versions"], "DELETE FROM flows_versions WHERE flow_id GLOB ?1")?;
    run(tx, &["flows_trigger_state"], "DELETE FROM flows_trigger_state WHERE trigger_id GLOB ?1")?;
    run(tx, &["out_messages"], "DELETE FROM out_messages WHERE person_id GLOB ?1")?;
    run(tx, &["ppl_moves"], "DELETE FROM ppl_moves WHERE person_id GLOB ?1 OR path_id GLOB ?1")?;
    run(tx, &[], "DELETE FROM links WHERE contact_id GLOB ?1")?;
    run(tx, &["ppl_fed"], "DELETE FROM ppl_fed WHERE path_id GLOB ?1")?;
    run(tx, &["sch_reminders"], "DELETE FROM sch_reminders WHERE event_id NOT IN (SELECT id FROM sch_events)")?;
    run(tx, &["sch_changes"], "DELETE FROM sch_changes WHERE event_id NOT IN (SELECT id FROM sch_events)")?;
    run(tx, &["sch_call_sessions"], "DELETE FROM sch_call_sessions WHERE event_id GLOB ?1")?;
    // Follow-ups after calls to made-up people, also ones tapped while trying it.
    run(tx, &["fu_results"], "DELETE FROM fu_results WHERE sample = 1 OR id GLOB ?1 OR person_id GLOB ?1")?;
    run(tx, &["fu_results"], "DELETE FROM tasks WHERE ref_type = 'followup' AND ref_id NOT IN (SELECT id FROM fu_results)")?;
    run(tx, &["fu_results"], "DELETE FROM fr_pledges WHERE source LIKE 'followup:%' AND substr(source, 10) NOT IN (SELECT id FROM fu_results)")?;
    run(tx, &["team_task_reminders"], "DELETE FROM team_task_reminders WHERE task_id NOT IN (SELECT id FROM tasks)")?;
    if has_table(tx, "fld_knocks")? {
        run(tx, &[], "DELETE FROM fld_knocks WHERE voter_ref NOT IN (SELECT id FROM fld_voters) AND list_id NOT IN (SELECT id FROM fld_lists)")?;
    }
    let forgot = remembered(tx, rules_gone)?;
    bells(tx, rules_gone || forgot)?;
    lost_lists(tx)?;
    // Real payments in a made-up account go to the campaign's own one.
    let own: Option<String> = tx.query_row("SELECT id FROM fin_accounts ORDER BY name = 'Campaign checking' DESC, archived, sort, name LIMIT 1", [], |r| r.get(0)).optional()?;
    for t in ["fin_transactions", "fin_recurring", "finance_imports"] {
        if has_table(tx, t)? {
            tx.execute(&format!("UPDATE {t} SET account_id = ?1 WHERE account_id IS NOT NULL AND account_id NOT IN (SELECT id FROM fin_accounts)"), [&own])?;
        }
    }
    // Links from real things to made-up ones that are gone now.
    for t in tables(tx)? {
        if matches!(t.as_str(), "activity" | "users") {
            continue;
        }
        for (col, may_be_empty) in columns(tx, &t)? {
            // A to-do of someone who is gone goes to the owner (`teammates`).
            if (t.as_str(), col.as_str()) == ("tasks", "assignee_id") {
                continue;
            }
            if may_be_empty && (col.ends_with("_id") || col == "assigned_to") {
                tx.execute(&format!("UPDATE {} SET {c} = NULL WHERE {c} GLOB ?1 AND {c} NOT IN (SELECT id FROM users)", q(&t), c = q(&col)), [ID_GLOB])?;
            }
        }
    }
    Ok(())
}

/// Bells about things that are gone.
fn bells(tx: &Transaction, compliance: bool) -> Result<()> {
    tx.execute("DELETE FROM notifications WHERE route GLOB ?1", [IN_TEXT])?;
    if compliance {
        tx.execute("DELETE FROM notifications WHERE route = '/finance/compliance'", [])?;
    }
    tx.execute("DELETE FROM hq_gone WHERE title IN (SELECT title FROM sch_events WHERE deleted_at IS NULL UNION SELECT title FROM tasks)", [])?;
    tx.execute("DELETE FROM notifications WHERE kind IN ('schedule', 'team', 'money') AND EXISTS (SELECT 1 FROM hq_gone g WHERE INSTR(notifications.title, g.title) > 0)", [])?;
    // The same two bells in a copy that was already cleaned, where the titles are not known any more.
    let rows: Vec<(String, String)> = {
        let mut st = tx.prepare("SELECT id, title FROM notifications WHERE kind = 'schedule' AND (title LIKE 'A request has waited %: %' OR (title LIKE '% in % days' AND body LIKE 'On 2___-__-__.'))")?;
        let v = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<std::result::Result<_, _>>()?;
        v
    };
    for (id, title) in rows {
        let about = if title.starts_with("A request has waited") { title.split_once(": ").map(|x| x.1) } else { title.rsplit_once(" in ").map(|x| x.0) };
        let there = tx.query_row("SELECT 1 FROM sch_events WHERE title = ?1", [about.unwrap_or("")], |_| Ok(())).optional()?.is_some();
        if !there {
            tx.execute("DELETE FROM notifications WHERE id = ?1", [&id])?;
        }
    }
    Ok(())
}

/// What the finance jobs remember having told people about, so a real gift with the same problem is told about too.
/// True when some of the compliance ones were about gifts that are gone.
fn remembered(tx: &Transaction, rules_gone: bool) -> Result<bool> {
    let mut forgot = false;
    for key in ["compliance.pushed", "compliance.tasked", "compliance.notified", "finance.alerts_notified"] {
        if rules_gone && key.starts_with("compliance.") {
            tx.execute("DELETE FROM settings WHERE key = ?1", [key])?;
            continue;
        }
        let Some(mut v) = setting(tx, key)?.and_then(|s| serde_json::from_str::<Value>(&s).ok()) else { continue };
        let mut gone = Vec::new();
        for k in v.as_object().map(|o| o.keys().cloned().collect::<Vec<_>>()).or_else(|| v.as_array().map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect())).unwrap_or_default() {
            if about_nothing(tx, &k)? {
                gone.push(k);
            }
        }
        if gone.is_empty() {
            continue;
        }
        forgot |= key.starts_with("compliance.");
        if let Some(o) = v.as_object_mut() {
            o.retain(|k, _| !gone.contains(k));
        } else if let Some(a) = v.as_array_mut() {
            a.retain(|x| x.as_str().is_none_or(|x| !gone.iter().any(|g| g == x)));
        }
        tx.execute("UPDATE settings SET value = ?2 WHERE key = ?1", params![key, v.to_string()])?;
    }
    if has_table(tx, "fin_compliance_marks")? {
        let keys: Vec<String> = {
            let mut st = tx.prepare("SELECT key FROM fin_compliance_marks")?;
            let v = st.query_map([], |r| r.get(0))?.collect::<std::result::Result<_, _>>()?;
            v
        };
        for k in keys {
            if about_nothing(tx, &k)? {
                tx.execute("DELETE FROM fin_compliance_marks WHERE key = ?1", [&k])?;
            }
        }
    }
    Ok(forgot)
}

/// An earlier program took the sample's lists and pathways away with real people still in them. Their ids say which one
/// each was, so they are put back.
fn lost_lists(tx: &Transaction) -> Result<()> {
    if !has_table(tx, "ppl_list_people")? || !has_table(tx, "ppl_cards")? {
        return Ok(());
    }
    tx.execute("DELETE FROM ppl_list_people WHERE person_id NOT IN (SELECT id FROM ppl_people)", [])?;
    tx.execute("DELETE FROM ppl_cards WHERE person_id NOT IN (SELECT id FROM ppl_people)", [])?;
    let gone = |sql: &str| -> Result<Vec<String>> {
        let mut st = tx.prepare(sql)?;
        let v = st.query_map([ID_GLOB], |r| r.get(0))?.collect::<std::result::Result<_, _>>()?;
        Ok(v)
    };
    let nth = |id: &str| id.get(id.len().saturating_sub(10)..).and_then(|n| n.parse::<usize>().ok()).unwrap_or(usize::MAX);
    let now = time::now();
    for id in gone("SELECT DISTINCT list_id FROM ppl_list_people WHERE list_id GLOB ?1 AND list_id NOT IN (SELECT id FROM ppl_lists)")? {
        let new = ids::new_id("lst");
        let name = LISTS.get(nth(&id)).copied().unwrap_or("A list you made");
        tx.execute("INSERT INTO ppl_lists (id, name, kind, created_at, updated_at) VALUES (?1, ?2, 'picked', ?3, ?3)", params![new, name, now])?;
        tx.execute("UPDATE ppl_list_people SET list_id = ?2 WHERE list_id = ?1", [&id, &new])?;
    }
    for id in gone("SELECT DISTINCT path_id FROM ppl_cards WHERE path_id GLOB ?1 AND path_id NOT IN (SELECT id FROM ppl_paths)")? {
        let n = nth(&id);
        let Some(name) = PATHS.get(n).filter(|p| !p.is_empty()) else { continue };
        let new = ids::new_id("pth");
        tx.execute("INSERT INTO ppl_paths (id, name, created_at, updated_at) VALUES (?1, ?2, ?3, ?3)", params![new, name, now])?;
        for (i, (_, stage)) in STAGES.iter().enumerate().filter(|(_, s)| s.0 == n) {
            let s = ids::new_id("stg");
            tx.execute("INSERT INTO ppl_stages (id, path_id, name, sort) VALUES (?1, ?2, ?3, ?4)", params![s, new, stage, i as i64])?;
            tx.execute("UPDATE ppl_cards SET stage_id = ?2 WHERE path_id = ?1 AND stage_id GLOB ?3", params![id, s, format!("stg_*{i:010}")])?;
        }
        tx.execute("UPDATE ppl_cards SET path_id = ?2 WHERE path_id = ?1", [&id, &new])?;
    }
    Ok(())
}

/// Takes away made-up teammates nobody has been: still under the made-up name, never signed in, no password. Their
/// open to-dos go to the owner. One that real records name is switched off instead of deleted.
pub(crate) fn teammates(tx: &Transaction, who: &[(String, String)]) -> Result<()> {
    let emails: Vec<&str> = who.iter().map(|w| w.0.as_str()).collect();
    let owner: Option<String> = tx
        .query_row(
            "SELECT id FROM users WHERE role = 'owner' AND disabled_at IS NULL ORDER BY LOWER(email) IN (SELECT value FROM json_each(?1)), created_at, id LIMIT 1",
            [json!(emails).to_string()],
            |r| r.get(0),
        )
        .optional()?;
    for (email, made_up) in who {
        let id: Option<String> = tx
            .query_row(
                "SELECT id FROM users u WHERE email = ?1 AND name = ?2 AND password_hash IS NULL
                   AND NOT EXISTS (SELECT 1 FROM sessions s WHERE s.user_id = u.id)
                   AND NOT EXISTS (SELECT 1 FROM invites i WHERE i.user_id = u.id AND i.used_at IS NOT NULL)
                   AND NOT EXISTS (SELECT 1 FROM activity a WHERE a.actor_id = u.id AND a.id NOT GLOB ?3)",
                params![email, made_up, ID_GLOB],
                |r| r.get(0),
            )
            .optional()?;
        let Some(id) = id else { continue };
        if owner.as_deref() == Some(id.as_str()) {
            continue;
        }
        tx.execute("UPDATE tasks SET assignee_id = ?2 WHERE assignee_id = ?1", params![id, owner])?;
        tx.execute("UPDATE notes SET owner_id = COALESCE(updated_by, ?2, owner_id) WHERE owner_id = ?1", params![id, owner])?;
        // Who made or leads what stays becomes the owner; their own markers (read, pinned) go.
        for t in tables(tx)? {
            if matches!(t.as_str(), "users" | "sessions" | "invites" | "activity") {
                continue;
            }
            for (col, _) in columns(tx, &t)? {
                if col == "user_id" {
                    let personal = matches!(t.as_str(), "note_prefs" | "chat_reads" | "notification_reads" | "announcement_recipients" | "note_shares" | "notifications");
                    if personal {
                        tx.execute(&format!("DELETE FROM {} WHERE user_id = ?1", q(&t)), [&id])?;
                    }
                } else if owner.is_some() && (col.ends_with("_by") || matches!(col.as_str(), "staff_lead_id" | "assignee_id" | "assigned_to" | "owner_id" | "by_id")) {
                    tx.execute(&format!("UPDATE OR IGNORE {} SET {c} = ?2 WHERE {c} = ?1", q(&t), c = q(&col)), params![id, owner])?;
                }
            }
        }
        let mut named = false;
        'look: for t in tables(tx)? {
            // Rows that go with the person, or only list who was told.
            if matches!(t.as_str(), "users" | "sessions" | "invites" | "notifications" | "notification_reads" | "announcement_recipients" | "note_prefs" | "chat_reads" | "activity" | "secrets" | "settings" | "jobs") {
                continue;
            }
            for (col, _) in columns(tx, &t)? {
                if tx.query_row(&format!("SELECT 1 FROM {} WHERE typeof({c}) = 'text' AND INSTR({c}, ?1) > 0 LIMIT 1", q(&t), c = q(&col)), [&id], |_| Ok(())).optional()?.is_some() {
                    named = true;
                    break 'look;
                }
            }
        }
        if named {
            tx.execute("UPDATE users SET disabled_at = COALESCE(disabled_at, ?2) WHERE id = ?1", params![id, time::now()])?;
        } else {
            tx.execute("DELETE FROM notifications WHERE user_id = ?1", [&id])?;
            tx.execute("DELETE FROM chat_reads WHERE user_id = ?1", [&id])?;
            // Someone a real record points at cannot be deleted; signed out for good does the same job.
            if tx.execute("DELETE FROM users WHERE id = ?1", [&id]).is_err() {
                tx.execute("UPDATE users SET disabled_at = ?2 WHERE id = ?1", params![id, time::now()])?;
            }
        }
    }
    // To-dos left with someone an earlier program deleted.
    if owner.is_some() {
        tx.execute("UPDATE tasks SET assignee_id = ?1 WHERE assignee_id IS NOT NULL AND assignee_id NOT IN (SELECT id FROM users)", [&owner])?;
    }
    Ok(())
}

/// Copies the database next to itself, as it is now, and checks the copy opens. Nothing is changed when this fails.
pub(crate) fn backup(c: &Connection, folder: &std::path::Path) -> Result<std::path::PathBuf> {
    let stamp = time::now().replace(':', "-").replace('T', " ").replace('Z', "");
    let mut path = folder.join(format!("before-real {stamp}.db"));
    let mut n = 1;
    while path.exists() {
        n += 1;
        path = folder.join(format!("before-real {stamp} {n}.db"));
    }
    let copy = || -> Result<()> {
        c.execute("VACUUM INTO ?1", [path.to_string_lossy().as_ref()])?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600))?;
        }
        std::fs::OpenOptions::new().write(true).open(&path)?.sync_all()?;
        let b = Connection::open(&path)?;
        let ok: String = b.query_row("PRAGMA quick_check(1)", [], |r| r.get(0))?;
        let count = |c: &Connection| c.query_row("SELECT (SELECT COUNT(*) FROM settings) + (SELECT COUNT(*) FROM users) + (SELECT COUNT(*) FROM notes) + (SELECT COUNT(*) FROM tasks)", [], |r| r.get::<_, i64>(0));
        if ok != "ok" || count(&b)? != count(c)? {
            return Err(AppError::Internal(hq_core::anyhow::anyhow!("the copy does not match: {ok}")));
        }
        Ok(())
    };
    if let Err(e) = copy() {
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(format!("{}-journal", path.display()));
        hq_core::tracing::error!(error = %e, "the safety copy could not be made");
        return Err(invalid("Campaign HQ could not make a safety copy of your records, so it changed nothing. The computer may be out of space. Free up some space, then open Campaign HQ again."));
    }
    Ok(path)
}
