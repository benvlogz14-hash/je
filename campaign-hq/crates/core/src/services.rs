//! How modules talk without depending on each other. `hq-channels` registers the `Sender`, `hq-flows` the
//! `FlowStarter` and an `InboundHandler` (priority 10), `hq-ai` the `Ai` and an `InboundHandler` (priority 50).
//! Modules register in their `start` hook. Anything that uses a service must behave well when it is missing.

use std::sync::{Arc, RwLock};

use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::connectors::Connector;
use crate::error::{invalid, Result};
use crate::messaging::{InboundEvent, OutMessage, SendOutcome};
use crate::state::AppState;

#[async_trait]
pub trait Sender: Send + Sync {
    async fn send(&self, state: &AppState, msg: OutMessage) -> Result<SendOutcome>;
    async fn reply_publicly(&self, state: &AppState, comment_id: &str, text: &str) -> Result<()>;
    async fn is_follower(&self, state: &AppState, contact_id: &str) -> Result<Option<bool>>;
}

#[async_trait]
pub trait InboundHandler: Send + Sync {
    /// Returns true when this handler dealt with the event (later handlers are skipped).
    async fn handle(&self, state: &AppState, ev: &InboundEvent) -> Result<bool>;
}

#[async_trait]
pub trait FlowStarter: Send + Sync {
    /// Returns the run id.
    async fn start(
        &self,
        state: &AppState,
        flow_id: &str,
        contact_id: &str,
        why: &str,
    ) -> Result<String>;
    /// Stops every run for a person; returns how many.
    async fn stop_for(&self, state: &AppState, contact_id: &str, why: &str) -> Result<usize>;
}

#[async_trait]
pub trait Ai: Send + Sync {
    async fn ask(&self, state: &AppState, req: AiRequest) -> Result<AiReply>;
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum AiTier {
    #[default]
    Fast,
    Smart,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct AiMessage {
    /// `user` or `assistant`
    pub role: String,
    pub text: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct AiRequest {
    /// dm_reply | summary | draft | flow_draft | ask | classify
    pub feature: String,
    pub system: String,
    pub messages: Vec<AiMessage>,
    pub max_tokens: u32,
    pub tier: AiTier,
    pub json_schema: Option<Value>,
    pub user_id: Option<String>,
    pub contact_id: Option<String>,
    pub cache_system: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct AiReply {
    pub text: String,
    pub json: Option<Value>,
    pub model: String,
    pub cost_micros: i64,
}

#[derive(Default)]
pub struct Services {
    sender: RwLock<Option<Arc<dyn Sender>>>,
    inbound: RwLock<Vec<(i32, Arc<dyn InboundHandler>)>>,
    flows: RwLock<Option<Arc<dyn FlowStarter>>>,
    ai: RwLock<Option<Arc<dyn Ai>>>,
    connectors: RwLock<Vec<Arc<dyn Connector>>>,
}

impl Services {
    pub fn set_sender(&self, s: Arc<dyn Sender>) {
        *self.sender.write().unwrap() = Some(s);
    }

    /// Err: "Messaging is not connected yet."
    pub fn sender(&self) -> Result<Arc<dyn Sender>> {
        self.sender
            .read()
            .unwrap()
            .clone()
            .ok_or_else(|| invalid("Messaging is not connected yet."))
    }

    /// Handlers run from the lowest priority number up.
    pub fn add_inbound(&self, priority: i32, h: Arc<dyn InboundHandler>) {
        let mut v = self.inbound.write().unwrap();
        v.push((priority, h));
        v.sort_by_key(|(p, _)| *p);
    }

    /// Offers the event to each handler in order until one handles it. Errors are logged and the next handler
    /// gets a turn. Returns whether anyone handled it.
    pub async fn dispatch_inbound(&self, state: &AppState, ev: &InboundEvent) -> bool {
        let handlers: Vec<(i32, Arc<dyn InboundHandler>)> = self.inbound.read().unwrap().clone();
        for (prio, h) in handlers {
            match h.handle(state, ev).await {
                Ok(true) => return true,
                Ok(false) => {}
                Err(e) => {
                    tracing::warn!(priority = prio, error = %e.reason(), "an inbound handler failed");
                }
            }
        }
        false
    }

    pub fn set_flows(&self, f: Arc<dyn FlowStarter>) {
        *self.flows.write().unwrap() = Some(f);
    }

    pub fn flows(&self) -> Option<Arc<dyn FlowStarter>> {
        self.flows.read().unwrap().clone()
    }

    pub fn set_ai(&self, a: Arc<dyn Ai>) {
        *self.ai.write().unwrap() = Some(a);
    }

    pub fn ai(&self) -> Option<Arc<dyn Ai>> {
        self.ai.read().unwrap().clone()
    }

    /// Adds a card to Settings, Connections (see [`crate::connectors`]). A second one with the same id replaces it.
    pub fn add_connector(&self, c: Arc<dyn Connector>) {
        let id = c.info().id;
        let mut v = self.connectors.write().unwrap();
        v.retain(|x| x.info().id != id);
        v.push(c);
    }

    /// Every registered connector, in group then card order.
    pub fn connectors(&self) -> Vec<Arc<dyn Connector>> {
        let mut v = self.connectors.read().unwrap().clone();
        v.sort_by_key(|c| {
            let i = c.info();
            (crate::connectors::group_rank(i.group), i.order, i.name)
        });
        v
    }

    pub fn connector(&self, id: &str) -> Option<Arc<dyn Connector>> {
        self.connectors.read().unwrap().iter().find(|c| c.info().id == id).cloned()
    }
}
