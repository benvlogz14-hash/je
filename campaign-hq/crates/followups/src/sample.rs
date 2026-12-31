//! A finished call time in the sample campaign: a few made-up people, their messages ready to look over.

use hq_core::chrono::Duration as CDuration;
use hq_core::prelude::*;

/// Who made calls, and what came of each. Everyone sees only their own, so the people running the campaign have a few too.
/// Each caller gets different people.
const CALLS: [(&str, &[(&str, Option<i64>)]); 3] = [
    ("candidate", &[("promised", Some(5_000)), ("voicemail", None), ("promised", Some(10_000)), ("callback", None), ("talked", None)]),
    ("owner", &[("promised", Some(2_500)), ("voicemail", None), ("talked", None)]),
    ("admin", &[("promised", Some(5_000)), ("voicemail", None)]),
];

/// `5amp1e` is in every id made here, so clearing the sample finds them, like the rest of the sample.
pub async fn seed(state: &AppState) -> Result<()> {
    let users = state
        .db
        .tx(|c| {
            c.execute("DELETE FROM fu_results WHERE id LIKE '%5amp1e%'", [])?;
            let mut folks = {
                let mut st = c.prepare(
                    "SELECT id, name, first_name, email, phone FROM ppl_people WHERE id LIKE '%5amp1e%' AND kind = 'person' AND donor_id IS NOT NULL AND email IS NOT NULL AND first_name IS NOT NULL AND no_email_at IS NULL ORDER BY id LIMIT 10",
                )?;
                let v = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)))?.collect::<rusqlite::Result<Vec<(String, String, Option<String>, Option<String>, Option<String>)>>>()?;
                v.into_iter().enumerate()
            };
            let mut users = Vec::new();
            for (role, calls) in CALLS {
                let uid: Option<String> = c.query_row("SELECT id FROM users WHERE role = ?1 AND disabled_at IS NULL ORDER BY created_at LIMIT 1", [role], |r| r.get(0)).optional()?;
                let Some(uid) = uid else { continue };
                for (k, ((i, p), (outcome, amount))) in folks.by_ref().take(calls.len()).zip(calls).enumerate() {
                    let at = time::now_utc() - CDuration::minutes(60 - k as i64 * 6);
                    let back = (*outcome == "callback").then(|| (time::now_utc() + CDuration::days(2)).date_naive().to_string());
                    c.execute(
                        "INSERT INTO fu_results (id, user_id, person_id, name, first_name, email, phone, outcome, amount_cents, callback_date, sample, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 1, ?11)",
                        params![format!("fur_5amp1e{i:04}"), uid, p.0, p.1, p.2, p.3, p.4, outcome, amount, back, time::fmt(at)],
                    )?;
                }
                users.extend(hq_core::auth::get_user(c, &uid)?);
            }
            Ok(users)
        })
        .await?;
    for u in &users {
        crate::drafts::write_sample(state, u).await?;
    }
    Ok(())
}
