//! `GET /api/broadcasts/insights?from&to&flow`: how the messaging is doing, counted from the shared tables.

use chrono::Duration as CDuration;
use hq_core::prelude::*;

#[derive(Deserialize)]
pub struct InsightsQ {
    from: Option<String>,
    to: Option<String>,
    /// The flow whose funnel to show (defaults to the busiest).
    flow: Option<String>,
}

pub async fn insights(State(state): State<AppState>, AuthUser(user): AuthUser, Query(q): Query<InsightsQ>) -> Result<Json<Value>> {
    user.need(Perm::ViewInbox)?;
    // Money totals only for people who may see money (everyone else gets null).
    let show_money = user.can(Perm::ViewMoney);
    let tz = time::tz(&state);
    let today = time::today(tz);
    let to = q.to.filter(|s| !s.is_empty()).unwrap_or(today.clone());
    let from = match q.from.filter(|s| !s.is_empty()) {
        Some(f) => f,
        None => {
            let t = time::parse_date(&to)?;
            (t - CDuration::days(29)).format("%Y-%m-%d").to_string()
        }
    };
    let (start, end) = time::range_bounds_utc(&from, &to, tz)?;
    let days = time::days_between(time::parse_date(&from)?, time::parse_date(&to)?);
    if days > 400 {
        return Err(invalid("Please pick a range of about a year or less."));
    }
    // Days in the campaign's zone: shift each stored UTC time by the zone's offset at the range's start.
    let offset_min = {
        use chrono::Offset;
        let s = time::parse(&start).unwrap_or_else(time::now_utc);
        s.with_timezone(&tz).offset().fix().local_minus_utc() / 60
    };
    let shift = format!("{offset_min:+} minutes");
    let flow_pick = q.flow.filter(|f| !f.is_empty());
    let v = state
        .db
        .call(move |c| build(c, &from, &to, &start, &end, &shift, flow_pick))
        .await?;
    let mut v = v;
    if !show_money {
        v["money"] = Value::Null;
    }
    Ok(Json(v))
}

fn all_days(from: &str, to: &str) -> Vec<String> {
    let (Ok(mut d), Ok(t)) = (time::parse_date(from), time::parse_date(to)) else { return vec![] };
    let mut out = Vec::new();
    while d <= t && out.len() < 500 {
        out.push(d.format("%Y-%m-%d").to_string());
        match d.succ_opt() {
            Some(n) => d = n,
            None => break,
        }
    }
    out
}

fn by_day(c: &Connection, sql: &str, p: impl rusqlite::Params, days: &[String]) -> Result<Vec<i64>> {
    let mut map = std::collections::HashMap::new();
    let mut st = c.prepare(sql)?;
    for r in st.query_map(p, |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))? {
        let (d, n) = r?;
        map.insert(d, n);
    }
    Ok(days.iter().map(|d| *map.get(d).unwrap_or(&0)).collect())
}

fn source_label(s: &str) -> &'static str {
    let k = s.split(':').next().unwrap_or("");
    match k {
        "comment" => "Comments on posts",
        "keyword" => "Keywords",
        "ref" => "Links and QR codes",
        "story" => "Story replies",
        "dm" => "Messaged us first",
        "import" => "Imported",
        "ad" => "Ads",
        _ => "Other",
    }
}

fn build(c: &Connection, from: &str, to: &str, start: &str, end: &str, shift: &str, flow_pick: Option<String>) -> Result<Value> {
    let days = all_days(from, to);
    let day_expr = |col: &str| format!("strftime('%Y-%m-%d', {col}, '{shift}')");
    // shift is built from a number only, never from what a person typed.
    let msgs_in = by_day(
        c,
        &format!("SELECT {} AS d, COUNT(*) FROM msg_messages WHERE direction = 'in' AND at >= ?1 AND at < ?2 GROUP BY d", day_expr("at")),
        params![start, end],
        &days,
    )?;
    let msgs_out_auto = by_day(
        c,
        &format!(
            "SELECT {} AS d, COUNT(*) FROM msg_messages WHERE direction = 'out' AND origin IN ('flow','broadcast','sequence','ai','system')
             AND status <> 'blocked' AND at >= ?1 AND at < ?2 GROUP BY d",
            day_expr("at")
        ),
        params![start, end],
        &days,
    )?;
    let msgs_out_team = by_day(
        c,
        &format!(
            "SELECT {} AS d, COUNT(*) FROM msg_messages WHERE direction = 'out' AND origin = 'agent' AND status <> 'blocked'
             AND at >= ?1 AND at < ?2 GROUP BY d",
            day_expr("at")
        ),
        params![start, end],
        &days,
    )?;
    let total_in: i64 = msgs_in.iter().sum();
    let total_auto: i64 = msgs_out_auto.iter().sum();
    let total_team: i64 = msgs_out_team.iter().sum();
    let automation_share = if total_auto + total_team > 0 { total_auto as f64 / (total_auto + total_team) as f64 } else { 0.0 };

    // First reply: for each message that starts a turn (the one before it, if any, was ours), how long until our next reply.
    let mut waits: Vec<f64> = Vec::new();
    {
        let mut st = c.prepare(
            "SELECT contact_id, direction, at FROM msg_messages WHERE direction IN ('in','out') AND status <> 'blocked'
             AND at >= ?1 AND at < ?2 ORDER BY contact_id, at LIMIT 200000",
        )?;
        let rows = st.query_map(params![start, end], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?)))?;
        let mut cur = String::new();
        let mut open: Option<chrono::DateTime<chrono::Utc>> = None;
        for r in rows {
            let (cid, dir, at) = r?;
            if cid != cur {
                cur = cid;
                open = None;
            }
            let Some(t) = time::parse(&at) else { continue };
            if dir == "in" {
                if open.is_none() {
                    open = Some(t);
                }
            } else if let Some(o) = open.take() {
                waits.push((t - o).num_seconds() as f64 / 60.0);
            }
        }
    }
    waits.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let median_first_reply = if waits.is_empty() { Value::Null } else { json!((waits[waits.len() / 2] * 10.0).round() / 10.0) };

    // New people by where they came from.
    let mut sources: std::collections::BTreeMap<&'static str, i64> = Default::default();
    {
        let mut st = c.prepare("SELECT COALESCE(source, ''), COUNT(*) FROM msg_contacts WHERE first_seen_at >= ?1 AND first_seen_at < ?2 GROUP BY source")?;
        for r in st.query_map(params![start, end], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))? {
            let (s, n) = r?;
            *sources.entry(source_label(&s)).or_default() += n;
        }
    }
    let mut new_by_source: Vec<Value> = sources.into_iter().map(|(k, v)| json!({ "label": k, "value": v })).collect();
    new_by_source.sort_by_key(|v| -v["value"].as_i64().unwrap_or(0));
    let new_contacts: i64 = new_by_source.iter().map(|v| v["value"].as_i64().unwrap_or(0)).sum();
    let new_per_day = by_day(
        c,
        &format!("SELECT {} AS d, COUNT(*) FROM msg_contacts WHERE first_seen_at >= ?1 AND first_seen_at < ?2 GROUP BY d", day_expr("first_seen_at")),
        params![start, end],
        &days,
    )?;

    // Flows.
    let flows = db::rows(
        c,
        "SELECT f.id, f.name, f.status,
           (SELECT COUNT(*) FROM flow_runs r WHERE r.flow_id = f.id AND r.started_at >= ?1 AND r.started_at < ?2) AS runs,
           (SELECT COUNT(*) FROM flow_runs r WHERE r.flow_id = f.id AND r.status = 'done' AND r.started_at >= ?1 AND r.started_at < ?2) AS done,
           (SELECT COUNT(DISTINCT r.contact_id) FROM flow_runs r WHERE r.flow_id = f.id AND r.started_at >= ?1 AND r.started_at < ?2) AS people,
           (SELECT COALESCE(SUM(a.amount_cents), 0) FROM attributions a WHERE a.source_type = 'flow' AND a.source_id = f.id AND a.at >= ?1 AND a.at < ?2) AS raised_cents,
           (SELECT COUNT(*) FROM attributions a WHERE a.source_type = 'flow' AND a.source_id = f.id AND a.at >= ?1 AND a.at < ?2) AS gifts
         FROM flow_flows f WHERE f.status <> 'archived' ORDER BY runs DESC, f.name LIMIT 100",
        params![start, end],
    )?;
    let flows: Vec<Value> = flows
        .into_iter()
        .map(|mut f| {
            let runs = f["runs"].as_i64().unwrap_or(0);
            let done = f["done"].as_i64().unwrap_or(0);
            f["completion_rate"] = if runs > 0 { json!(done as f64 / runs as f64) } else { Value::Null };
            f
        })
        .collect();
    let funnel_flow = flow_pick.or_else(|| flows.iter().find(|f| f["runs"].as_i64().unwrap_or(0) > 0).and_then(|f| f["id"].as_str().map(String::from)));
    let funnel = match &funnel_flow {
        Some(fid) => funnel_for(c, fid, start, end)?,
        None => Value::Null,
    };

    // Growth tools.
    let growth = db::rows(
        c,
        "SELECT g.id, g.kind, g.name, g.enabled,
           COALESCE((SELECT t.hits FROM flow_triggers t WHERE t.id = g.trigger_id), 0) AS trigger_hits,
           COALESCE((SELECT COUNT(*) FROM link_clicks k WHERE k.link_id = g.link_id AND k.at >= ?1 AND k.at < ?2), 0) AS clicks,
           COALESCE((SELECT COUNT(*) FROM flow_runs r WHERE r.trigger_id = g.trigger_id AND r.started_at >= ?1 AND r.started_at < ?2), 0) AS runs,
           COALESCE((SELECT SUM(a.amount_cents) FROM attributions a WHERE ((a.source_type = 'growth' AND a.source_id = g.id)
              OR (a.source_type = 'flow' AND a.source_id = g.flow_id AND g.kind IN ('comment_to_dm','story_reply','keyword'))) AND a.at >= ?1 AND a.at < ?2), 0) AS raised_cents
         FROM gr_tools g ORDER BY runs DESC, clicks DESC LIMIT 60",
        params![start, end],
    )?;

    // Broadcasts sent in the range.
    let broadcasts = db::rows(
        c,
        "SELECT id, name, status, started_at, finished_at, stats_json FROM bc_broadcasts
         WHERE status IN ('sent','sending','cancelled') AND COALESCE(started_at, updated_at) >= ?1 AND COALESCE(started_at, updated_at) < ?2
         ORDER BY started_at DESC LIMIT 30",
        params![start, end],
    )?;

    // Money raised through messages.
    let money_total: (i64, i64) = c.query_row(
        "SELECT COALESCE(SUM(amount_cents), 0), COUNT(*) FROM attributions WHERE source_type IN ('flow','broadcast','sequence','growth') AND at >= ?1 AND at < ?2",
        params![start, end],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    let money_by_source = db::rows(
        c,
        "SELECT a.source_type, a.source_id,
           COALESCE(f.name, b.name, q.name, g.name, a.source_type) AS label,
           SUM(a.amount_cents) AS raised_cents, COUNT(*) AS gifts
         FROM attributions a
           LEFT JOIN flow_flows f ON a.source_type = 'flow' AND f.id = a.source_id
           LEFT JOIN bc_broadcasts b ON a.source_type = 'broadcast' AND b.id = a.source_id
           LEFT JOIN seq_sequences q ON a.source_type = 'sequence' AND q.id = a.source_id
           LEFT JOIN gr_tools g ON a.source_type = 'growth' AND g.id = a.source_id
         WHERE a.source_type IN ('flow','broadcast','sequence','growth') AND a.at >= ?1 AND a.at < ?2
         GROUP BY a.source_type, a.source_id ORDER BY raised_cents DESC LIMIT 20",
        params![start, end],
    )?;
    let money_by_refcode = db::rows(
        c,
        "SELECT COALESCE(refcode, '') AS refcode, SUM(amount_cents) AS raised_cents, COUNT(*) AS gifts FROM attributions
         WHERE source_type IN ('flow','broadcast','sequence','growth') AND at >= ?1 AND at < ?2
         GROUP BY COALESCE(refcode, '') ORDER BY raised_cents DESC LIMIT 20",
        params![start, end],
    )?;

    // Opt-outs.
    let optouts = by_day(
        c,
        &format!("SELECT {} AS d, COUNT(*) FROM msg_contacts WHERE opted_out_at >= ?1 AND opted_out_at < ?2 GROUP BY d", day_expr("opted_out_at")),
        params![start, end],
        &days,
    )?;
    let people_total: i64 = db::one(c, "SELECT COUNT(*) FROM msg_contacts", [])?;

    Ok(json!({
        "from": from, "to": to,
        "days": days,
        "messages": { "in": msgs_in, "out_auto": msgs_out_auto, "out_team": msgs_out_team,
                      "total_in": total_in, "total_auto": total_auto, "total_team": total_team },
        "automation_share": automation_share,
        "median_first_reply_minutes": median_first_reply,
        "replies_measured": waits.len(),
        "new_contacts": new_contacts,
        "new_per_day": new_per_day,
        "new_by_source": new_by_source,
        "people_total": people_total,
        "flows": flows,
        "funnel_flow": funnel_flow,
        "funnel": funnel,
        "growth": growth,
        "broadcasts": broadcasts,
"money": { "raised_cents": money_total.0, "gifts": money_total.1, "by_source": money_by_source, "by_refcode": money_by_refcode },
        "optouts": optouts,
        "optouts_total": optouts.iter().sum::<i64>(),
    }))
}

/// A flow's funnel: runs started, then how many reached each step in the order the published graph walks them,
/// then gifts.
fn funnel_for(c: &Connection, flow_id: &str, start: &str, end: &str) -> Result<Value> {
    let row: Option<(String, Option<String>, String)> = c
        .query_row("SELECT name, published_json, graph_json FROM flow_flows WHERE id = ?1", [flow_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .optional()?;
    let Some((name, published, draft)) = row else { return Ok(Value::Null) };
    let graph: Value = serde_json::from_str(published.as_deref().unwrap_or(&draft)).unwrap_or_else(|_| json!({}));
    let nodes = graph["nodes"].as_array().cloned().unwrap_or_default();
    // Walk from the start, following every outgoing connection, breadth first.
    let mut order: Vec<Value> = Vec::new();
    let mut seen = std::collections::HashSet::new();
    let mut queue = std::collections::VecDeque::new();
    if let Some(s) = graph["start"].as_str() {
        queue.push_back(s.to_string());
    }
    while let Some(id) = queue.pop_front() {
        if !seen.insert(id.clone()) || order.len() > 40 {
            continue;
        }
        let Some(n) = nodes.iter().find(|n| n["id"] == id.as_str()) else { continue };
        order.push(n.clone());
        let d = &n["data"];
        let mut outs: Vec<String> = Vec::new();
        for k in ["next", "then", "else", "fail_next", "timeout_next", "other_reply_next", "handoff_next", "else_next"] {
            if let Some(s) = d[k].as_str() {
                outs.push(s.to_string());
            }
        }
        for list in ["buttons", "quick_replies", "branches"] {
            for b in d[list].as_array().into_iter().flatten() {
                if let Some(s) = b["next"].as_str() {
                    outs.push(s.to_string());
                }
            }
        }
        queue.extend(outs);
    }
    let started: i64 = db::one(c, "SELECT COUNT(*) FROM flow_runs WHERE flow_id = ?1 AND started_at >= ?2 AND started_at < ?3", params![flow_id, start, end])?;
    let mut steps = vec![json!({ "label": "Started", "value": started })];
    let mut st = c.prepare_cached(
        "SELECT COUNT(DISTINCT run_id) FROM flow_events WHERE flow_id = ?1 AND node_id = ?2 AND kind IN ('enter','sent') AND at >= ?3 AND at < ?4",
    )?;
    for n in order.iter().filter(|n| !matches!(n["type"].as_str(), Some("end") | Some("delay"))) {
        let nid = n["id"].as_str().unwrap_or("");
        let v: i64 = st.query_row(params![flow_id, nid, start, end], |r| r.get(0))?;
        let label = n["title"].as_str().filter(|s| !s.is_empty()).map(String::from).unwrap_or_else(|| step_word(n["type"].as_str().unwrap_or("")).to_string());
        steps.push(json!({ "label": label, "value": v, "node_id": nid }));
    }
    let clicks: i64 = db::one(c, "SELECT COUNT(DISTINCT run_id) FROM flow_events WHERE flow_id = ?1 AND kind = 'click' AND at >= ?2 AND at < ?3", params![flow_id, start, end])?;
    if clicks > 0 {
        steps.push(json!({ "label": "Tapped a link", "value": clicks }));
    }
    let gifts: i64 = db::one(c, "SELECT COUNT(*) FROM attributions WHERE source_type = 'flow' AND source_id = ?1 AND at >= ?2 AND at < ?3", params![flow_id, start, end])?;
    if gifts > 0 {
        steps.push(json!({ "label": "Gave", "value": gifts }));
    }
    Ok(json!({ "id": flow_id, "name": name, "steps": steps }))
}

fn step_word(t: &str) -> &'static str {
    match t {
        "message" => "Message",
        "ask" => "Question",
        "condition" => "Check",
        "split" => "Split",
        "action" => "Action",
        "ai" => "AI reply",
        "follow_gate" => "Follow check",
        "comment_reply" => "Public reply",
        "handoff" => "Handed to the team",
        "start_flow" => "Another flow",
        _ => "Step",
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn days_list() {
        assert_eq!(all_days("2026-12-01", "2026-12-03"), vec!["2026-12-01", "2026-12-02", "2026-12-03"]);
        assert_eq!(all_days("2026-12-01", "2026-12-01"), vec!["2026-12-01"]);
    }
}
