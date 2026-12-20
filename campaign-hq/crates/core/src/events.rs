//! Live updates. Every signed-in browser receives every event over `GET /api/events` (server-sent events).
//! An event is a signal, not data: ids and a short label only, never an email, an address, a token or a body.
//!
//! Each SSE message is a default `message` event whose data is `{"topic": "...", "data": {...}, "at": "...Z"}`.
//! If a browser falls behind, it gets `{"topic":"events.lagged"}` and should reload what it shows.

use std::convert::Infallible;
use std::time::Duration;

use axum::extract::State;
use axum::response::sse::{Event as SseEvent, KeepAlive, Sse};
use futures::stream::{Stream, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::broadcast;
use tokio_stream::wrappers::{errors::BroadcastStreamRecvError, BroadcastStream};

use crate::auth::AuthUser;
use crate::state::AppState;
use crate::time;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Event {
    pub topic: String,
    pub data: Value,
    pub at: String,
}

#[derive(Clone)]
pub struct EventBus {
    tx: broadcast::Sender<Event>,
}

impl Default for EventBus {
    fn default() -> Self {
        Self::new()
    }
}

impl EventBus {
    pub fn new() -> EventBus {
        let (tx, _) = broadcast::channel(1024);
        EventBus { tx }
    }

    /// `state.bus.publish("finance.transaction.added", json!({ "id": id }))`.
    /// Topic names are `<module>.<thing>.<verb>`.
    pub fn publish(&self, topic: &str, data: Value) {
        let _ = self.tx.send(Event {
            topic: topic.to_string(),
            data,
            at: time::now(),
        });
    }

    /// For tests and for modules that react to other modules' events inside the server.
    pub fn subscribe(&self) -> broadcast::Receiver<Event> {
        self.tx.subscribe()
    }
}

/// `GET /api/events`: the live stream for a signed-in browser, with a keep-alive every 15 seconds.
pub async fn sse(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
) -> Sse<impl Stream<Item = Result<SseEvent, Infallible>>> {
    let rx = state.bus.subscribe();
    let guard = state.presence.connect(&state, &user.id);
    let hello = futures::stream::once(async {
        Ok::<_, Infallible>(
            SseEvent::default()
                .data(json!({ "topic": "hello", "data": {}, "at": time::now() }).to_string()),
        )
    });
    let live = BroadcastStream::new(rx).map(move |item| {
        // The guard lives as long as the stream: dropping the stream marks the person as gone.
        let _keep = &guard;
        let ev = match item {
            Ok(ev) => ev,
            Err(BroadcastStreamRecvError::Lagged(_)) => Event {
                topic: "events.lagged".into(),
                data: json!({}),
                at: time::now(),
            },
        };
        Ok::<_, Infallible>(
            SseEvent::default().data(serde_json::to_string(&ev).unwrap_or_default()),
        )
    });
    Sse::new(hello.chain(live)).keep_alive(
        KeepAlive::new()
            .interval(Duration::from_secs(15))
            .text("keep-alive"),
    )
}
