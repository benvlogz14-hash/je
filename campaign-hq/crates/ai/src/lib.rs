//! The `ai` module: Claude inside Campaign HQ, careful and on a budget.
//!
//! - [`client`]: the one way the app calls Claude (Anthropic's Messages API), with the monthly budget checked before
//!   every call, every call's tokens and cost kept in `ai_usage`, and the bell rung at 80% and 100%.
//! - [`prices`]: the price table, in one place.
//! - [`answers`] and [`inbound`]: replies to supporters' DMs from approved answers only, and the hand-off to the
//!   team when there is no approved answer (the question is kept as a gap).
//! - [`drafts`]: drafts a person checks: broadcasts, inbox replies, approved answers and flows.
//! - [`summary`]: the candidate's weekly summary, from numbers the app counts itself.
//! - [`standin`]: a stand-in Anthropic server for tests and the dev example.
//!
//! See `README.md` in this crate.

use std::sync::Arc;

use hq_core::prelude::*;

pub mod answers;
pub mod client;
pub mod connector;
pub mod drafts;
pub mod inbound;
pub mod prices;
pub mod routes;
pub mod standin;
pub mod summary;

/// The module, as the server and the dev kit mount it.
pub fn module() -> ModuleDef {
    ModuleDef::new("ai", routes::routes).jobs(register).start(|state| {
        Box::pin(async move {
            state.services.set_ai(Arc::new(client::ClaudeAi));
            state.services.add_connector(Arc::new(connector::Claude));
            state.services.add_inbound(inbound::PRIORITY, Arc::new(inbound::DmAssistant));
            Ok(())
        })
    })
}

pub fn register(r: &mut JobRegistry) {
    r.on("ai.weekly", |state: AppState, _job: Job| async move {
        summary::weekly_tick(&state, time::now_utc()).await?;
        Ok(())
    });
    r.every("ai.weekly", Duration::from_secs(60 * 60));
    r.on("ai.summary.now", |state: AppState, _job: Job| async move {
        summary::write(&state, None).await?;
        Ok(())
    });
}
