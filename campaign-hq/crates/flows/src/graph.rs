//! The flow graph (ARCHITECTURE.md, "Flow graph"): its types, the typed `data` of every node type, tap payloads
//! and merge tags.

use hq_core::audience::RuleSet;
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// Every node type the engine knows.
pub const NODE_TYPES: &[&str] = &[
    "message",
    "ask",
    "condition",
    "split",
    "delay",
    "action",
    "ai",
    "follow_gate",
    "comment_reply",
    "handoff",
    "start_flow",
    "end",
];

/// Every trigger kind (`flow_triggers.kind`).
pub const TRIGGER_KINDS: &[&str] = &[
    "keyword",
    "comment",
    "story_reply",
    "story_mention",
    "welcome",
    "default_reply",
    "ref_link",
    "ice_breaker",
    "menu",
    "live_comment",
];

/// Meta's text limits as ManyChat states them for Instagram [REPORTED]: 1,000 characters, 640 with buttons.
pub const TEXT_MAX: usize = 1000;
pub const TEXT_MAX_WITH_BUTTONS: usize = 640;
/// Titles: from memory, not confirmed [UNSURE], so only a warning.
pub const BUTTON_TITLE_MAX: usize = 20;
pub const CARD_TITLE_MAX: usize = 80;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Graph {
    #[serde(default = "one")]
    pub version: i64,
    #[serde(default)]
    pub start: Option<String>,
    #[serde(default)]
    pub nodes: Vec<Node>,
}

fn one() -> i64 {
    1
}

impl Default for Graph {
    fn default() -> Self {
        Graph {
            version: 1,
            start: None,
            nodes: Vec::new(),
        }
    }
}

impl Graph {
    pub fn node(&self, id: &str) -> Option<&Node> {
        self.nodes.iter().find(|n| n.id == id)
    }

    /// A new flow: one message, ready to edit.
    pub fn starter() -> Graph {
        serde_json::from_value(serde_json::json!({
            "version": 1, "start": "n1",
            "nodes": [{ "id": "n1", "type": "message", "x": 80, "y": 120, "title": "Say hello",
                        "data": { "parts": [{ "kind": "text", "text": "Hi {{first_name}}! Thanks for writing to {{campaign}}." }], "next": null } }]
        }))
        .expect("starter graph")
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Node {
    pub id: String,
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(default)]
    pub x: f64,
    #[serde(default)]
    pub y: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default)]
    pub data: Value,
}

impl Node {
    pub fn data<T: for<'de> Deserialize<'de> + Default>(&self) -> Result<T, String> {
        if self.data.is_null() {
            return Ok(T::default());
        }
        serde_json::from_value(self.data.clone()).map_err(|e| e.to_string())
    }

    /// Where this node can go next: `(outlet label, target)`. Used by the checker and the builder's numbers.
    pub fn outlets(&self) -> Vec<(String, Option<String>)> {
        let mut out = Vec::new();
        match self.kind.as_str() {
            "message" => {
                if let Ok(d) = self.data::<MessageData>() {
                    for b in &d.buttons {
                        if b.action == "next" {
                            out.push((format!("button:{}", b.id), b.next.clone()));
                        }
                    }
                    for q in &d.quick_replies {
                        out.push((format!("quick_reply:{}", q.id), q.next.clone()));
                    }
                    out.push(("next".into(), d.next.clone()));
                    if d.other_reply_next.is_some() {
                        out.push(("other_reply".into(), d.other_reply_next.clone()));
                    }
                }
            }
            "ask" => {
                if let Ok(d) = self.data::<AskData>() {
                    out.push(("next".into(), d.next.clone()));
                    if d.fail_next.is_some() {
                        out.push(("fail".into(), d.fail_next.clone()));
                    }
                    if d.timeout_next.is_some() {
                        out.push(("timeout".into(), d.timeout_next.clone()));
                    }
                }
            }
            "condition" => {
                if let Ok(d) = self.data::<ConditionData>() {
                    out.push(("then".into(), d.then.clone()));
                    out.push(("else".into(), d.else_.clone()));
                }
            }
            "split" => {
                if let Ok(d) = self.data::<SplitData>() {
                    for b in &d.branches {
                        out.push((format!("branch:{}", b.id), b.next.clone()));
                    }
                }
            }
            "delay" | "action" | "comment_reply" => {
                let next = self.data.get("next").and_then(|v| v.as_str()).map(String::from);
                out.push(("next".into(), next));
            }
            "ai" => {
                if let Ok(d) = self.data::<AiData>() {
                    out.push(("next".into(), d.next.clone()));
                    out.push(("handoff".into(), d.handoff_next.clone()));
                }
            }
            "follow_gate" => {
                if let Ok(d) = self.data::<FollowGateData>() {
                    out.push(("next".into(), d.next.clone()));
                    if d.else_next.is_some() {
                        out.push(("else".into(), d.else_next.clone()));
                    }
                }
            }
            _ => {}
        }
        out
    }
}

/// Reads a node id that may be written as a string, null or missing.
fn de_opt_id<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<String>, D::Error> {
    let v = Option::<Value>::deserialize(d)?;
    Ok(match v {
        Some(Value::String(s)) if !s.trim().is_empty() => Some(s),
        _ => None,
    })
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Part {
    Text {
        #[serde(default)]
        text: String,
    },
    Image {
        #[serde(default)]
        url: String,
    },
    Card {
        #[serde(default)]
        title: String,
        #[serde(default)]
        subtitle: Option<String>,
        #[serde(default)]
        image_url: Option<String>,
    },
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Default)]
pub struct ButtonDef {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub title: String,
    #[serde(default = "next_action")]
    pub action: String,
    #[serde(default, deserialize_with = "de_opt_id")]
    pub next: Option<String>,
    #[serde(default)]
    pub url: Option<String>,
    #[serde(default)]
    pub amount_cents: Option<i64>,
    #[serde(default)]
    pub recurring: bool,
}

fn next_action() -> String {
    "next".into()
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Default)]
pub struct QuickReplyDef {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub title: String,
    #[serde(default, deserialize_with = "de_opt_id")]
    pub next: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Default)]
pub struct MessageData {
    #[serde(default)]
    pub parts: Vec<Part>,
    #[serde(default)]
    pub buttons: Vec<ButtonDef>,
    #[serde(default)]
    pub quick_replies: Vec<QuickReplyDef>,
    #[serde(default)]
    pub typing_seconds: Option<f32>,
    #[serde(default, deserialize_with = "de_opt_id")]
    pub next: Option<String>,
    #[serde(default)]
    pub wait_minutes: Option<i64>,
    #[serde(default, deserialize_with = "de_opt_id")]
    pub other_reply_next: Option<String>,
}

impl MessageData {
    pub fn waits_for_tap(&self) -> bool {
        self.buttons.iter().any(|b| b.action == "next") || !self.quick_replies.is_empty()
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Default)]
pub struct AskData {
    #[serde(default)]
    pub prompt: String,
    #[serde(default)]
    pub save_to: Option<String>,
    #[serde(default)]
    pub validate: Option<String>,
    #[serde(default)]
    pub retry_text: Option<String>,
    #[serde(default)]
    pub max_tries: Option<i64>,
    /// Quick replies offered with the question: plain strings or `{ title }`.
    #[serde(default)]
    pub suggestions: Vec<Value>,
    #[serde(default)]
    pub skip_label: Option<String>,
    #[serde(default, deserialize_with = "de_opt_id")]
    pub next: Option<String>,
    #[serde(default, deserialize_with = "de_opt_id")]
    pub fail_next: Option<String>,
    #[serde(default)]
    pub wait_minutes: Option<i64>,
    #[serde(default, deserialize_with = "de_opt_id")]
    pub timeout_next: Option<String>,
}

impl AskData {
    pub fn kind(&self) -> &str {
        self.validate.as_deref().filter(|s| !s.is_empty()).unwrap_or("text")
    }
    pub fn suggestion_titles(&self) -> Vec<String> {
        self.suggestions
            .iter()
            .filter_map(|v| match v {
                Value::String(s) => Some(s.clone()),
                Value::Object(o) => o.get("title").and_then(|t| t.as_str()).map(String::from),
                _ => None,
            })
            .filter(|s| !s.trim().is_empty())
            .collect()
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Default)]
pub struct ConditionData {
    #[serde(default)]
    pub rules: RuleSet,
    #[serde(default, deserialize_with = "de_opt_id")]
    pub then: Option<String>,
    #[serde(default, rename = "else", deserialize_with = "de_opt_id")]
    pub else_: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Default)]
pub struct Branch {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub weight: f64,
    #[serde(default, deserialize_with = "de_opt_id")]
    pub next: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Default)]
pub struct SplitData {
    #[serde(default)]
    pub branches: Vec<Branch>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Default)]
pub struct Until {
    #[serde(default)]
    pub time: String,
    #[serde(default)]
    pub days: Vec<u32>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Default)]
pub struct DelayData {
    #[serde(default)]
    pub seconds: Option<i64>,
    #[serde(default)]
    pub until: Option<Until>,
    #[serde(default, deserialize_with = "de_opt_id")]
    pub next: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Default)]
pub struct ActionData {
    #[serde(default)]
    pub actions: Vec<ActionDef>,
    #[serde(default, deserialize_with = "de_opt_id")]
    pub next: Option<String>,
}

pub const ACTION_KINDS: &[&str] = &[
    "add_tag",
    "remove_tag",
    "set_field",
    "notify_team",
    "assign",
    "open_conversation",
    "close_conversation",
    "subscribe",
    "unsubscribe",
    "create_task",
    "webhook",
    "goal",
    "opt_out",
];

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Default)]
pub struct ActionDef {
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub tag: Option<String>,
    #[serde(default)]
    pub key: Option<String>,
    #[serde(default)]
    pub value: Option<Value>,
    #[serde(default)]
    pub text: Option<String>,
    #[serde(default)]
    pub user_id: Option<String>,
    #[serde(default)]
    pub sequence_id: Option<String>,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub url: Option<String>,
    #[serde(default)]
    pub name: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct AiData {
    #[serde(default)]
    pub instructions: String,
    #[serde(default = "yes")]
    pub use_answers: bool,
    #[serde(default = "three")]
    pub max_turns: i64,
    #[serde(default, deserialize_with = "de_opt_id")]
    pub next: Option<String>,
    #[serde(default, deserialize_with = "de_opt_id")]
    pub handoff_next: Option<String>,
}

fn yes() -> bool {
    true
}
fn three() -> i64 {
    3
}

impl Default for AiData {
    fn default() -> Self {
        AiData {
            instructions: String::new(),
            use_answers: true,
            max_turns: 3,
            next: None,
            handoff_next: None,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Default)]
pub struct FollowGateData {
    #[serde(default)]
    pub prompt: String,
    #[serde(default)]
    pub button_title: Option<String>,
    #[serde(default)]
    pub not_yet_text: Option<String>,
    #[serde(default, deserialize_with = "de_opt_id")]
    pub next: Option<String>,
    #[serde(default, deserialize_with = "de_opt_id")]
    pub else_next: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Default)]
pub struct CommentReplyData {
    #[serde(default)]
    pub variants: Vec<String>,
    #[serde(default, deserialize_with = "de_opt_id")]
    pub next: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Default)]
pub struct HandoffData {
    #[serde(default)]
    pub message: Option<String>,
    #[serde(default)]
    pub note: Option<String>,
    #[serde(default)]
    pub assign_to: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Default)]
pub struct StartFlowData {
    #[serde(default)]
    pub flow_id: String,
}

// ----- tap payloads --------------------------------------------------------------------------------------------------

/// `flow:<run_id>:<node_id>:<outlet_id>`
pub fn payload(run_id: &str, node_id: &str, outlet: &str) -> String {
    format!("flow:{run_id}:{node_id}:{outlet}")
}

#[derive(Debug, Clone, PartialEq)]
pub struct Tap {
    pub run_id: String,
    pub node_id: String,
    pub outlet: String,
}

pub fn parse_payload(p: &str) -> Option<Tap> {
    let rest = p.strip_prefix("flow:")?;
    let mut it = rest.splitn(3, ':');
    let run_id = it.next()?.to_string();
    let node_id = it.next()?.to_string();
    let outlet = it.next()?.to_string();
    if run_id.is_empty() || node_id.is_empty() || outlet.is_empty() {
        return None;
    }
    Some(Tap {
        run_id,
        node_id,
        outlet,
    })
}

// ----- merge tags ----------------------------------------------------------------------------------------------------

/// What merge tags are filled from.
#[derive(Default, Clone)]
pub struct MergeCtx {
    pub first_name: Option<String>,
    pub name: Option<String>,
    pub username: Option<String>,
    pub candidate: String,
    pub campaign: String,
    pub fields: Value,
    pub email: Option<String>,
    pub phone: Option<String>,
    pub zip: Option<String>,
    pub vars: Value,
}

/// Fills `{{first_name}}`, `{{name}}`, `{{username}}`, `{{candidate}}`, `{{campaign}}`, `{{field.<key>}}` and
/// `{{var.<name>}}`. A missing value becomes an empty string ("there" for `{{first_name}}`, plain words for an unnamed
/// campaign or candidate). Unknown tags are left
/// out too, so a person never sees curly braces.
pub fn merge(text: &str, m: &MergeCtx) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(start) = rest.find("{{") {
        out.push_str(&rest[..start]);
        let after = &rest[start + 2..];
        let Some(end) = after.find("}}") else {
            out.push_str(&rest[start..]);
            return out;
        };
        let tag = after[..end].trim();
        out.push_str(&value_of(tag, m));
        rest = &after[end + 2..];
    }
    out.push_str(rest);
    out
}

fn text_of(v: Option<&Value>) -> String {
    match v {
        None | Some(Value::Null) => String::new(),
        Some(Value::String(s)) => s.clone(),
        Some(Value::Bool(b)) => (if *b { "yes" } else { "no" }).to_string(),
        Some(other) => other.to_string(),
    }
}

fn value_of(tag: &str, m: &MergeCtx) -> String {
    let nonempty = |o: &Option<String>| o.clone().filter(|s| !s.trim().is_empty());
    match tag {
        "first_name" => nonempty(&m.first_name).unwrap_or_else(|| "there".into()),
        "name" => nonempty(&m.name).unwrap_or_default(),
        "username" => nonempty(&m.username).unwrap_or_default(),
        // Before the campaign is named, a message must still read as a sentence.
        "candidate" => nonempty(&Some(m.candidate.clone())).unwrap_or_else(|| "our candidate".into()),
        "campaign" => nonempty(&Some(m.campaign.clone())).unwrap_or_else(|| "the campaign".into()),
        _ => {
            if let Some(k) = tag.strip_prefix("field.") {
                match k {
                    "email" => nonempty(&m.email).unwrap_or_default(),
                    "phone" => nonempty(&m.phone).unwrap_or_default(),
                    "zip" => nonempty(&m.zip).unwrap_or_default(),
                    "name" => nonempty(&m.name).unwrap_or_default(),
                    _ => text_of(m.fields.get(k)),
                }
            } else if let Some(k) = tag.strip_prefix("var.") {
                text_of(m.vars.get(k))
            } else {
                String::new()
            }
        }
    }
}

/// The merge tags a person may use (for the builder's picker).
pub const MERGE_TAGS: &[&str] = &[
    "{{first_name}}",
    "{{name}}",
    "{{username}}",
    "{{candidate}}",
    "{{campaign}}",
    "{{field.<key>}}",
    "{{var.<name>}}",
];

#[cfg(test)]
mod tests {
    #[test]
    fn an_unnamed_campaign_still_reads() {
        let m = super::MergeCtx::default();
        assert_eq!(super::merge("Someone from {{campaign}} and {{candidate}}, {{first_name}}.", &m), "Someone from the campaign and our candidate, there.");
    }

    use super::*;
    use serde_json::json;

    #[test]
    fn payloads_round_trip() {
        let p = payload("run_1", "n2", "b1");
        assert_eq!(p, "flow:run_1:n2:b1");
        let t = parse_payload(&p).unwrap();
        assert_eq!(t.node_id, "n2");
        assert_eq!(t.outlet, "b1");
        assert!(parse_payload("flow:run_1:n2").is_none());
        assert!(parse_payload("menu:x").is_none());
    }

    #[test]
    fn merge_tags() {
        let m = MergeCtx {
            first_name: None,
            candidate: "Jane Doe".into(),
            campaign: "Jane Doe for State Senate".into(),
            fields: json!({ "team": "north" }),
            vars: json!({ "shift": "Saturday" }),
            zip: Some("12345".into()),
            ..Default::default()
        };
        assert_eq!(
            merge("Hi {{first_name}}, {{candidate}} says thanks. {{field.team}} {{var.shift}} {{field.zip}} {{nope}}!", &m),
            "Hi there, Jane Doe says thanks. north Saturday 12345 !"
        );
        assert_eq!(merge("broken {{first_name", &m), "broken {{first_name");
    }

    #[test]
    fn nodes_parse_and_list_outlets() {
        let n: Node = serde_json::from_value(json!({
            "id": "n1", "type": "message", "x": 1, "y": 2,
            "data": { "parts": [{ "kind": "text", "text": "Hi" }],
                      "buttons": [{ "id": "b1", "title": "Yes", "action": "next", "next": "n2" },
                                  { "id": "b2", "title": "Give", "action": "donate", "amount_cents": 2500 }],
                      "quick_replies": [{ "id": "q1", "title": "Later", "next": "" }], "next": null }
        }))
        .unwrap();
        let o = n.outlets();
        assert_eq!(o[0], ("button:b1".into(), Some("n2".into())));
        assert_eq!(o[1], ("quick_reply:q1".into(), None));
        let d: MessageData = n.data().unwrap();
        assert!(d.waits_for_tap());
        let c: Node = serde_json::from_value(json!({ "id": "c", "type": "condition",
            "data": { "rules": { "mode": "all", "rules": [{ "field": "tag", "op": "has", "value": "volunteer" }] }, "then": "a", "else": "b" } })).unwrap();
        let cd: ConditionData = c.data().unwrap();
        assert_eq!(cd.else_.as_deref(), Some("b"));
    }
}
