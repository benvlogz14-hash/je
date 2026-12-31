//! Call time follow-ups. After each call the caller taps what happened (promised, voicemail, call back, talked, said no).
//! When they press Done, a message is ready for each person, from the team's own words. They look them over and press
//! Send all: email goes from the caller's own mailbox, texts from the campaign's number and only to people who said yes.
//!
//! Later, a kind of message can be switched to send by itself ([`words::Kind::auto`]). Even then anything out of the
//! ordinary waits for a person ([`drafts`]), and the rest waits ten minutes so it can be stopped.
//!
//! ActBlue's Call Time page is never read: Campaign HQ only knows what the caller tapped here, or logged on the app's
//! own call lists.

pub mod drafts;
pub mod results;
mod routes;
pub mod sample;
pub mod words;

use hq_core::prelude::*;

const MIGRATIONS: &[(&str, &str)] = &[("followups_001_start", include_str!("followups.sql"))];

pub fn module() -> ModuleDef {
    ModuleDef::new("followups", routes::routes).migrations(MIGRATIONS).jobs(|r| {
        r.on("followups.tick", |state: AppState, _job: Job| async move { drafts::tick(&state).await });
        r.every("followups.tick", Duration::from_secs(60));
        r.on("followups.go", |state: AppState, _job: Job| async move { drafts::go(&state).await });
        r.on("followups.line", |state: AppState, job: Job| async move {
            let (id, uid) = (job.payload["id"].as_str().unwrap_or(""), job.payload["user_id"].as_str().unwrap_or(""));
            match load_user(&state, uid).await? {
                Some(u) => drafts::line(&state, id, &u).await,
                None => Ok(()),
            }
        });
    })
}

pub(crate) async fn load_user(state: &AppState, uid: &str) -> Result<Option<User>> {
    let u = uid.to_string();
    state
        .db
        .call(move |c| {
            let off: i64 = c.query_row("SELECT COUNT(*) FROM users WHERE id = ?1 AND disabled_at IS NOT NULL", [&u], |r| r.get(0))?;
            if off > 0 { Ok(None) } else { hq_core::auth::get_user(c, &u) }
        })
        .await
}
