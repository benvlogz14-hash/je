//! The sample brief: today's brief for the sample candidate, written from the sample data's own facts by the
//! template (so it is the same every time and never needs Claude).

use hq_core::prelude::*;

pub async fn seed(state: &AppState) -> Result<bool> {
    let user: Option<User> = state
        .db
        .call(|c| {
            let id: Option<String> = c
                .query_row(
                    "SELECT id FROM users WHERE role = 'candidate' AND disabled_at IS NULL ORDER BY (email = 'candidate@example.org') DESC, created_at LIMIT 1",
                    [],
                    |r| r.get(0),
                )
                .optional()?;
            match id {
                Some(i) => hq_core::auth::get_user(c, &i),
                None => Ok(None),
            }
        })
        .await?;
    let Some(user) = user else { return Ok(false) };
    let uid = user.id.clone();
    state.db.call(move |c| Ok(c.execute("DELETE FROM briefs WHERE user_id = ?1", [&uid])?)).await?;
    let today = crate::today(state);
    let f = crate::facts::gather(state, &user, today, time::now_utc()).await?;
    crate::save(state, &user.id, &f, &crate::template(&f), "template", "morning", None, true).await?;
    Ok(true)
}
