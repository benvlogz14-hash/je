//! The `inbox` module: the team inbox and the people we message.
//!
//! Conversations (one per person), replies through the Sender with the human-agent allowance, team notes with
//! @mentions, assignment, open, closed and snoozed, automation pause, tags, custom fields, segments, saved replies,
//! CSV import and export, merging two people, and the numbers Home shows. See `README.md`.

use std::sync::Arc;

use axum::extract::DefaultBodyLimit;
use hq_core::messaging::InboundEvent;
use hq_core::prelude::*;
use hq_core::services::InboundHandler;

pub mod convo;
pub mod library;
pub mod people;
pub mod util;

/// The module, as the server and the dev kit mount it.
pub fn module() -> ModuleDef {
    ModuleDef::new("inbox", routes)
        .jobs(jobs)
        .start(|state| {
            Box::pin(async move {
                // Last in line: when no flow or AI answered, the conversation opens for the team.
                state.services.add_inbound(1000, Arc::new(OpenForTeam));
                Ok(())
            })
        })
}

/// Mounted at `/api/inbox`, for signed-in people only. Every handler checks its own permission.
pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/summary", get(convo::summary))
        .route("/conversations", get(convo::list))
        .route("/conversations/{id}", get(convo::get_one))
        .route("/conversations/{id}/reply", post(convo::reply))
        .route("/conversations/{id}/notes", post(convo::add_note))
        .route("/conversations/{id}/assign", post(convo::assign))
        .route("/conversations/{id}/status", post(convo::set_status))
        .route("/conversations/{id}/snooze", post(convo::snooze))
        .route("/conversations/{id}/automation", post(convo::automation))
        .route("/conversations/{id}/read", post(convo::mark_read))
        .route("/teammates", get(convo::teammates))
        .route("/channels", get(convo::channels))
        .route("/contacts", get(people::list))
        .route("/contacts/export", get(people::export))
        .route("/contacts/bulk-tag", post(people::bulk_tag))
        .route("/contacts/merge", post(people::merge))
        .route(
            "/contacts/import/preview",
            post(people::import_preview).layer(DefaultBodyLimit::max(people::IMPORT_MAX_BYTES + 256 * 1024)),
        )
        .route(
            "/contacts/import",
            post(people::import).layer(DefaultBodyLimit::max(people::IMPORT_MAX_BYTES + 256 * 1024)),
        )
        .route("/contacts/{id}", get(people::profile).patch(people::edit))
        .route("/contacts/{id}/tags", post(people::add_tag).delete(people::remove_tag))
        .route("/tags", get(library::tags).post(library::add_tag))
        .route("/tags/{id}", patch(library::edit_tag).delete(library::delete_tag))
        .route("/fields", get(library::fields).post(library::add_field))
        .route("/fields/{key}", patch(library::edit_field).delete(library::delete_field))
        .route("/segments", get(library::segments).post(library::add_segment))
        .route("/segments/{id}", patch(library::edit_segment).delete(library::delete_segment))
        .route("/audience/count", post(library::audience_count))
        .route("/replies", get(library::replies).post(library::add_reply))
        .route("/replies/{id}", patch(library::edit_reply).delete(library::delete_reply))
}

fn jobs(r: &mut JobRegistry) {
    // Safe to run twice: it only reopens conversations whose snooze time has passed.
    r.on("inbox.unsnooze", |state: AppState, _job: Job| async move {
        convo::wake_snoozed(&state, time::now_utc()).await?;
        Ok(())
    });
    r.every("inbox.unsnooze", Duration::from_secs(60));
}

/// Opens the conversation for the team when nothing else answered a message (the last step of the inbound order in
/// ARCHITECTURE.md). Also brings back a snoozed conversation when the person writes again.
struct OpenForTeam;

#[async_trait::async_trait]
impl InboundHandler for OpenForTeam {
    async fn handle(&self, state: &AppState, ev: &InboundEvent) -> Result<bool> {
        let id = ev.contact_id.clone();
        let n = state
            .db
            .call(move |c| {
                Ok(c.execute(
                    "UPDATE msg_contacts SET status = 'open', snoozed_until = NULL, updated_at = ?2
                     WHERE id = ?1 AND status != 'open'",
                    params![id, time::now()],
                )?)
            })
            .await?;
        if n > 0 {
            state
                .bus
                .publish("inbox.conversation.changed", json!({ "id": ev.contact_id }));
        }
        // Opening it for the team is not an answer: say "not handled" so the channel logs "open for the team" (and,
        // for a comment, "nothing was sent") instead of claiming an automation picked it up.
        Ok(false)
    }
}
