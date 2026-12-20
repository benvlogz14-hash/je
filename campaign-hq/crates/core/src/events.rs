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

/// How often an open stream checks that its session still exists (signed out, password changed, person removed).
pub const SESSION_CHECK: Duration = Duration::from_secs(30);

/// Resolves when the browser's session ends, so its stream closes instead of receiving events forever.
async fn session_ended(state: AppState, token: Option<String>) {
    let Some(token) = token else {
        return std::future::pending().await;
    };
    loop {
        tokio::time::sleep(SESSION_CHECK).await;
        let t = token.clone();
        let alive = state
            .db
            .call(move |c| crate::auth::session_user(c, &t, time::now_utc()))
            .await;
        match alive {
            Ok(Some(_)) => {}
            Ok(None) => return,
            // A busy database is not a reason to drop the stream; try again later.
            Err(_) => {}
        }
    }
}

/// `GET /api/events`: the live stream for a signed-in browser, with a keep-alive every 15 seconds.
/// The stream closes when the browser's session ends.
pub async fn sse(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    headers: axum::http::HeaderMap,
) -> Sse<impl Stream<Item = Result<SseEvent, Infallible>>> {
    let session = session_ended(state.clone(), crate::auth::cookie_token(&headers));
    let st = state.clone();
    let ended = async move {
        tokio::select! {
            _ = session => {}
            _ = crate::app::stopped(&st) => {}
        }
    };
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
    Sse::new(hello.chain(live).take_until(Box::pin(ended))).keep_alive(
        KeepAlive::new()
            .interval(Duration::from_secs(15))
            .text("keep-alive"),
    )
}
