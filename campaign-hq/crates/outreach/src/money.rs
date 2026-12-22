//! Which message is raising money. An ActBlue link in a mass text or email carries a link tag of its own (ActBlue's
//! `refcode`), and ActBlue sends that tag back with every gift, so gifts are counted for the message that brought them.
//! Someone who sees the text and gives later through another link is not counted.

use hq_core::notify::{Notice, To};
use hq_core::prelude::*;

use crate::blasts::Blast;

/// Told at each of these, once per message.
const STEPS: &[i64] = &[100, 25_000, 100_000, 500_000, 1_000_000, 2_500_000];

fn actblue(link: &str) -> Option<url::Url> {
    let u = url::Url::parse(link).ok()?;
    let h = u.host_str()?;
    (h == "actblue.com" || h.ends_with(".actblue.com")).then_some(u)
}

/// The tag gifts from this message come back with: the one already on the link, else one of its own.
pub fn code(b: &Blast) -> Option<String> {
    let u = actblue(b.link_url.as_deref()?)?;
    let own = u.query_pairs().find(|(k, v)| k == "refcode" && !v.is_empty()).map(|(_, v)| v.into_owned());
    let tail: String = b.id.chars().rev().take(8).collect::<Vec<_>>().into_iter().rev().collect::<String>().to_lowercase();
    own.or_else(|| Some(format!("{}_{tail}", if b.channel == "sms" { "text" } else { "email" })))
}

/// The link as it goes out.
pub fn link(b: &Blast) -> Option<String> {
    let l = b.link_url.clone().filter(|l| !l.is_empty())?;
    let Some(mut u) = actblue(&l) else { return Some(l) };
    if !u.query_pairs().any(|(k, v)| k == "refcode" && !v.is_empty()) {
        u.query_pairs_mut().append_pair("refcode", &code(b)?);
    }
    Some(u.to_string())
}

/// `(cents after refunds, gifts)` since it started going out. `None` without an ActBlue link.
pub fn raised(c: &Connection, b: &Blast) -> Result<Option<(i64, i64)>> {
    let (Some(code), Some(since)) = (code(b), b.started_at.as_deref()) else { return Ok(None) };
    let there: i64 = c.query_row("SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'ab_contributions'", [], |r| r.get(0))?;
    if there == 0 {
        return Ok(None);
    }
    Ok(Some(c.query_row(
        "SELECT COALESCE(SUM(amount_cents - COALESCE(refund_cents, 0)), 0), COUNT(*) FROM ab_contributions WHERE refcode = ?1 COLLATE NOCASE AND paid_at >= ?2 AND status != 'refunded'",
        [&code, since],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?))
}

fn dollars(c: i64) -> String {
    let s = (c / 100).to_string();
    let mut out = String::new();
    for (i, ch) in s.chars().enumerate() {
        if i > 0 && (s.len() - i) % 3 == 0 {
            out.push(',');
        }
        out.push(ch);
    }
    format!("${out}")
}

/// Every minute: tells the people who may see money when a message of the last two weeks starts raising it, and again
/// at $250, $1,000, $5,000...
pub async fn watch(state: &AppState) -> Result<()> {
    let since = time::fmt(time::now_utc() - chrono::Duration::days(14));
    let news = state
        .db
        .tx(move |c| {
            let rows: Vec<(String, i64)> = {
                let mut st = c.prepare("SELECT id, told_cents FROM out_blasts WHERE started_at >= ?1 AND practice = 0 AND link_url IS NOT NULL")?;
                let v = st.query_map([&since], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<hq_core::rusqlite::Result<_>>()?;
                v
            };
            let mut out = vec![];
            for (id, told) in rows {
                let b = crate::blasts::load(c, &id)?;
                let Some((cents, gifts)) = raised(c, &b)? else { continue };
                let step = STEPS.iter().rev().find(|s| cents >= **s).copied().unwrap_or(0);
                if step > told {
                    c.execute("UPDATE out_blasts SET told_cents = ?2 WHERE id = ?1", params![id, step])?;
                    out.push((id, b.name, cents, gifts));
                }
            }
            Ok(out)
        })
        .await?;
    for (id, name, cents, gifts) in news {
        let mut n = Notice::new(To::Perm(Perm::ViewMoney), "fundraising", &format!("{name} is raising money: {} so far", dollars(cents)));
        n.body = Some(if gifts == 1 { "1 gift through its link".into() } else { format!("{gifts} gifts through its link") });
        n.route = Some(format!("/outreach/{id}"));
        notify::send(state, n).await?;
        state.bus.publish("outreach.blast.changed", json!({ "id": id }));
    }
    Ok(())
}
