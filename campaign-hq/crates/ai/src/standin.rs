//! A stand-in for Anthropic's Messages API, for tests and the dev example. No real AI: it answers in a fixed,
//! predictable way from what it is sent, and counts tokens roughly (4 characters a token).
//!
//! - Keys must start `sk-ant-`; `sk-ant-bad...` is refused (401) and `sk-ant-busy...` gets "overloaded" (529). Models must start `claude-` (else 404).
//! - With a schema that has `known` (supporter replies): picks the approved answer sharing the most words with the
//!   question and returns its text word for word; no good match gives `known: false`. "human" / "a person" in the
//!   question gives `wants_human`. `INVENT` returns a number no answer has, `ASKMONEY` asks for a donation (both
//!   must be caught by the app's checks).
//! - With a schema that has `steps`: a three-step flow.
//! - With no schema: a short plain draft, or the weekly summary built from the fact lines it is given.

use std::collections::HashSet;
use std::sync::{Arc, Mutex};

use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use axum::{Json, Router};
use serde_json::{json, Value};

#[derive(Default)]
struct Inner {
    requests: usize,
    last: Option<Value>,
    recent: Vec<Value>,
    cached: HashSet<String>,
    fail_next: Option<u16>,
}

#[derive(Clone, Default)]
pub struct StandIn {
    inner: Arc<Mutex<Inner>>,
}

impl StandIn {
    pub fn new() -> StandIn {
        StandIn::default()
    }

    /// Mount at the address `HQ_URL_ANTHROPIC_API` points to (it serves `POST /v1/messages`).
    pub fn router(&self) -> Router {
        Router::new().route("/v1/messages", post(messages)).with_state(self.clone())
    }

    pub fn requests(&self) -> usize {
        self.inner.lock().expect("lock").requests
    }

    /// The last request body, as sent.
    pub fn last(&self) -> Option<Value> {
        self.inner.lock().expect("lock").last.clone()
    }

    /// The most recent request whose body contains `needle` (tests share one stand-in, so they look for their own).
    pub fn find(&self, needle: &str) -> Option<Value> {
        let g = self.inner.lock().expect("lock");
        g.recent.iter().rev().find(|b| b.to_string().contains(needle)).cloned()
    }

    /// The next request gets this HTTP status (429, 500, 529...).
    pub fn fail_next(&self, status: u16) {
        self.inner.lock().expect("lock").fail_next = Some(status);
    }

    /// Serves on a free port on this computer, on a thread of its own, and returns the base address.
    pub fn serve_local(&self) -> String {
        let std_listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind");
        std_listener.set_nonblocking(true).expect("nonblocking");
        let addr = std_listener.local_addr().expect("addr");
        let r = self.router();
        std::thread::spawn(move || {
            let rt = tokio::runtime::Builder::new_multi_thread().worker_threads(2).enable_all().build().expect("runtime");
            rt.block_on(async move {
                let listener = tokio::net::TcpListener::from_std(std_listener).expect("listener");
                let _ = axum::serve(listener, r).await;
            });
        });
        format!("http://{addr}")
    }
}

fn err(status: StatusCode, kind: &str, msg: &str) -> Response {
    (status, Json(json!({ "type": "error", "error": { "type": kind, "message": msg } }))).into_response()
}

fn tokens(s: &str) -> i64 {
    (s.chars().count() as i64 / 4).max(1)
}

fn words(s: &str) -> Vec<String> {
    s.to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| w.len() > 2)
        .filter(|w| !STOP.contains(w))
        .map(|w| w.trim_end_matches('s').to_string())
        .collect()
}

const STOP: &[&str] = &[
    "the", "and", "for", "you", "your", "are", "can", "what", "where", "when", "how", "does", "will", "with", "about",
    "this", "that", "have", "her", "she", "his", "him", "they", "their", "there", "from", "who", "why", "any", "get",
    "jane", "doe", "campaign", "want", "know", "tell", "please", "thank", "thanks", "hello", "would", "could", "like",
];

/// `<answer id="...">` blocks in the instructions: (id, title, body).
fn answers_in(system: &str) -> Vec<(String, String, String)> {
    let mut out = Vec::new();
    for part in system.split("<answer id=\"").skip(1) {
        let Some((id, rest)) = part.split_once('"') else { continue };
        let rest = rest.trim_start_matches('>');
        let body = rest.split("</answer>").next().unwrap_or("").trim();
        let (title, text) = match body.split_once("\nApproved answer:") {
            Some((t, b)) => (t.trim_start_matches("Question:").trim().to_string(), b.trim().to_string()),
            None => (String::new(), body.to_string()),
        };
        out.push((id.to_string(), title, text));
    }
    out
}

fn last_user(b: &Value) -> String {
    b["messages"]
        .as_array()
        .and_then(|m| m.iter().rev().find(|m| m["role"] == "user"))
        .map(|m| match &m["content"] {
            Value::String(s) => s.clone(),
            Value::Array(a) => a.iter().filter_map(|p| p["text"].as_str()).collect::<Vec<_>>().join("\n"),
            _ => String::new(),
        })
        .unwrap_or_default()
}

fn reply_for(system: &str, question: &str) -> Value {
    let q = question.to_lowercase();
    if q.contains("human") || q.contains("a person") || q.contains("real person") {
        return json!({ "known": false, "wants_human": true, "answer": "", "used": [] });
    }
    let list = answers_in(system);
    if question.contains("INVENT") {
        if let Some((id, _, body)) = list.first() {
            return json!({ "known": true, "wants_human": false, "answer": format!("{body} We have 4,812 volunteers."), "used": [id] });
        }
    }
    if question.contains("ASKMONEY") {
        if let Some((id, _, body)) = list.first() {
            return json!({ "known": true, "wants_human": false, "answer": format!("{body} Can you chip in $25 today?"), "used": [id] });
        }
    }
    let qw: HashSet<String> = words(question).into_iter().collect();
    let best = list
        .iter()
        .map(|(id, title, body)| {
            let aw: HashSet<String> = words(&format!("{title} {title} {body}")).into_iter().collect();
            (qw.intersection(&aw).count(), id, body)
        })
        .max_by_key(|(n, _, _)| *n);
    match best {
        Some((n, id, body)) if n >= 1 => json!({ "known": true, "wants_human": false, "answer": body, "used": [id] }),
        _ => json!({ "known": false, "wants_human": false, "answer": "", "used": [] }),
    }
}

fn flow_for(question: &str) -> Value {
    let short: String = question.chars().take(60).collect();
    let step = |id: &str, ty: &str, title: &str, text: &str, choices: Value, save: &str, validate: &str, tag: &str, next: &str| {
        json!({ "id": id, "type": ty, "title": title, "text": text, "choices": choices, "donate_button": "", "save_to": save,
                "validate": validate, "seconds": 0, "tag": tag, "next": next })
    };
    json!({
        "summary": format!("Welcomes the person, asks for their zip code, tags them and hands them to the team. Based on: {short}"),
        "steps": [
            step("s1", "message", "Welcome", "Thanks for reaching out to the campaign! Want to get involved?", json!([{ "title": "Yes", "go_to": "s2" }, { "title": "Not now", "go_to": "s5" }]), "none", "text", "", ""),
            step("s2", "ask", "Zip code", "Great! What is your zip code?", json!([]), "zip", "zip", "", "s3"),
            step("s3", "tag", "Tag", "", json!([]), "none", "text", "volunteer", "s4"),
            step("s4", "handoff", "To the team", "Someone from the team will follow up soon.", json!([]), "none", "text", "", ""),
            step("s5", "end", "", "", json!([]), "none", "text", "", "")
        ]
    })
}

fn text_for(system: &str, question: &str) -> String {
    if question.contains("The facts for the week") {
        // Reword the fact lines the app sent; nothing added.
        let facts: Vec<&str> = question.lines().filter_map(|l| l.strip_prefix("- ")).collect();
        let mut out = String::from("Here is how last week went. ");
        for f in facts.iter().take(6) {
            out.push_str(f);
            out.push_str(". ");
        }
        if question.contains("INVENTSUMMARY") {
            out.push_str("You also gained 9,999 followers.");
        }
        return out.trim().to_string();
    }
    if system.contains("broadcast messages") {
        return "Hi {first_name}, Jane here. We have a big week ahead and I would love your help. Reply YES to join us at the next event.".into();
    }
    if system.contains("draft an approved answer") {
        return "The campaign office is open on weekdays from 10 a.m. to 6 p.m. Stop by any time.".into();
    }
    if system.contains("suggest a reply") {
        return "Thanks so much for writing in! Someone from the team will get back to you with the details soon.".into();
    }
    "Thanks for writing in. The key works.".into()
}

async fn messages(State(s): State<StandIn>, headers: HeaderMap, Json(b): Json<Value>) -> Response {
    let fail = {
        let mut g = s.inner.lock().expect("lock");
        g.requests += 1;
        g.last = Some(b.clone());
        g.recent.push(b.clone());
        if g.recent.len() > 200 {
            g.recent.remove(0);
        }
        g.fail_next.take()
    };
    if let Some(code) = fail {
        let status = StatusCode::from_u16(code).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
        return err(status, "api_error", "The stand-in was told to fail.");
    }
    let key = headers.get("x-api-key").and_then(|v| v.to_str().ok()).unwrap_or("");
    if !key.starts_with("sk-ant-") || key.starts_with("sk-ant-bad") {
        return err(StatusCode::UNAUTHORIZED, "authentication_error", "invalid x-api-key");
    }
    if key.starts_with("sk-ant-busy") {
        return err(StatusCode::from_u16(529).expect("status"), "overloaded_error", "Overloaded");
    }
    if headers.get("anthropic-version").is_none() {
        return err(StatusCode::BAD_REQUEST, "invalid_request_error", "anthropic-version header is required");
    }
    let model = b["model"].as_str().unwrap_or("").to_string();
    if !model.starts_with("claude-") {
        return err(StatusCode::NOT_FOUND, "not_found_error", &format!("model: {model}"));
    }
    let system: String = match &b["system"] {
        Value::String(t) => t.clone(),
        Value::Array(a) => a.iter().filter_map(|p| p["text"].as_str()).collect::<Vec<_>>().join("\n"),
        _ => String::new(),
    };
    let cached = matches!(&b["system"], Value::Array(a) if a.iter().any(|p| p.get("cache_control").is_some()));
    let question = last_user(&b);
    let schema = &b["output_config"]["format"]["schema"];
    let text = if schema["properties"].get("known").is_some() {
        reply_for(&system, &question).to_string()
    } else if schema["properties"].get("steps").is_some() {
        flow_for(&question).to_string()
    } else {
        text_for(&system, &question)
    };
    let sys_tokens = tokens(&system);
    let (input, read, write) = if cached {
        let first = s.inner.lock().expect("lock").cached.insert(system.clone());
        if first {
            (tokens(&question), 0, sys_tokens)
        } else {
            (tokens(&question), sys_tokens, 0)
        }
    } else {
        (sys_tokens + tokens(&question), 0, 0)
    };
    Json(json!({
        "id": "msg_standin",
        "type": "message",
        "role": "assistant",
        "model": model,
        "content": [{ "type": "text", "text": text }],
        "stop_reason": "end_turn",
        "usage": {
            "input_tokens": input,
            "output_tokens": tokens(&text),
            "cache_read_input_tokens": read,
            "cache_creation_input_tokens": write
        }
    }))
    .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_answers_out_of_the_prompt() {
        let sys = "Rules\n<answer id=\"kb_1\">\nQuestion: Office hours\nApproved answer: The office is open weekdays 10 to 6.\n</answer>\n<answer id=\"kb_2\">\nQuestion: Yard signs\nApproved answer: Signs are free.\n</answer>";
        let a = answers_in(sys);
        assert_eq!(a.len(), 2);
        assert_eq!(a[0].0, "kb_1");
        assert_eq!(a[0].1, "Office hours");
        let r = reply_for(sys, "When is the office open?");
        assert_eq!(r["used"][0], "kb_1");
        let r = reply_for(sys, "Can I get a yard sign?");
        assert_eq!(r["used"][0], "kb_2");
        let r = reply_for(sys, "What is her position on zoning reform?");
        assert_eq!(r["known"], false);
    }
}
