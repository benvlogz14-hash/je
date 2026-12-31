//! The sample campaign's two made-up Slack channels. Everything here is practice: nothing is ever sent anywhere.

use hq_core::prelude::*;

use crate::util::{has_table, ins, mins, ts};
use crate::Ctx;

pub const FIELD: &str = "C5AMP1EFIELD";
pub const PRESS: &str = "C5AMP1EPRESS";

pub(crate) fn seed(tx: &Transaction, cx: &mut Ctx) -> Result<()> {
    if !has_table(tx, "sl_channels")? {
        return Ok(());
    }
    let p = &cx.people;
    for (id, name) in [("U5AMP1EDANA", "Dana Sample"), ("U5AMP1EPRIYA", "Priya Example")] {
        tx.execute("INSERT OR REPLACE INTO sl_users (id, name, bot, fetched_at) VALUES (?1, ?2, 0, ?3)", params![id, name, ts(cx.now)])?;
    }
    // (who: a teammate or a volunteer in Slack only, minutes ago, words, is a reply to the first line)
    type Line<'a> = (Option<&'a str>, &'a str, i64, &'a str, bool);
    let field: Vec<Line> = vec![
        (None, "U5AMP1EDANA", 1500, "Saturday canvass: we have *12 people* signed up :tada:", false),
        (Some(p.field.id.as_str()), "", 1470, "Great. Meet at the office at 10. I'll bring the clipboards.", true),
        (None, "U5AMP1EPRIYA", 300, "Do we have more yard signs? The north side is asking.", false),
        (Some(p.field.id.as_str()), "", 280, "Yes, a new box came in this morning.", false),
        (None, "U5AMP1EDANA", 45, "Lawn team is out until 6. :+1:", false),
    ];
    let press: Vec<Line> = vec![
        (Some(p.digital.id.as_str()), "", 2900, "Draft of the library hours statement is ready for a read.", false),
        (None, "U5AMP1EPRIYA", 2840, "Reads well. One typo in the second line.", true),
        (Some(p.candidate.id.as_str()), "", 180, "I like it. Send it over when it's approved.", false),
        (Some(p.digital.id.as_str()), "", 60, "Photo from the town hall is in the shared folder :camera:", false),
    ];
    for (channel, name, lines) in [(FIELD, "field-team", field), (PRESS, "press", press)] {
        let mut first_ts = String::new();
        let mut stamps = Vec::new();
        for (i, (user, slack, ago, words, reply)) in lines.iter().enumerate() {
            let at = cx.now - mins(*ago);
            let stamp = format!("{:010}.{:06}", at.timestamp(), i + 1);
            if i == 0 {
                first_ts = stamp.clone();
            }
            let id = format!("slm_5amp1e{}{i}", name.replace('-', ""));
            ins(
                tx,
                "sl_messages",
                &[
                    ("id", &id),
                    ("channel", &channel),
                    ("ts", &stamp),
                    ("sort", &stamp),
                    ("thread_ts", &reply.then(|| first_ts.clone())),
                    ("slack_user", &(!slack.is_empty()).then(|| slack.to_string())),
                    ("user_id", &user.map(str::to_string)),
                    ("text", words),
                    ("at", &ts(at)),
                ],
            )?;
            stamps.push(stamp);
        }
        // The last line or two still count as new.
        let seen = stamps.get(stamps.len().saturating_sub(2)).cloned().unwrap_or_default();
        tx.execute(
            "INSERT OR REPLACE INTO sl_channels (id, name, private, audience, sample, picked_at, picked_ts, last_ts, synced_at)
             VALUES (?1, ?2, 0, 'team', 1, ?3, ?4, ?5, ?3)",
            params![channel, name, ts(cx.now), seen, stamps.last()],
        )?;
    }
    Ok(())
}

pub(crate) fn clear(tx: &Transaction) -> Result<()> {
    if !has_table(tx, "sl_channels")? {
        return Ok(());
    }
    for ch in [FIELD, PRESS] {
        tx.execute("DELETE FROM sl_reacts WHERE message_id IN (SELECT id FROM sl_messages WHERE channel = ?1)", [ch])?;
        tx.execute("DELETE FROM sl_messages WHERE channel = ?1", [ch])?;
        tx.execute("DELETE FROM sl_reads WHERE channel = ?1", [ch])?;
        tx.execute("DELETE FROM sl_channels WHERE id = ?1", [ch])?;
        tx.execute("DELETE FROM notifications WHERE route = ?1", [format!("/team?room=slack:{ch}")])?;
    }
    tx.execute("DELETE FROM sl_users WHERE id LIKE 'U5AMP1E%'", [])?;
    Ok(())
}
