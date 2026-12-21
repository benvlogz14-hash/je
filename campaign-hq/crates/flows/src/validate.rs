//! `validate(&graph)`: the single checker used by publish and by the builder. Problems are plain English.

use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};

use crate::graph::*;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Problem {
    pub node_id: Option<String>,
    /// `error` (blocks publishing) or `warning`.
    pub level: String,
    pub message: String,
}

impl Problem {
    fn error(node: Option<&str>, msg: impl Into<String>) -> Problem {
        Problem {
            node_id: node.map(String::from),
            level: "error".into(),
            message: msg.into(),
        }
    }
    fn warning(node: Option<&str>, msg: impl Into<String>) -> Problem {
        Problem {
            node_id: node.map(String::from),
            level: "warning".into(),
            message: msg.into(),
        }
    }
    pub fn is_error(&self) -> bool {
        self.level == "error"
    }
}

/// What the checker can be told about the campaign (the API fills it in). `None` skips that check.
#[derive(Clone, Debug, Default)]
pub struct Known {
    /// Custom field keys (`msg_fields`). `email`, `phone`, `zip` and `name` are always known.
    pub fields: Option<Vec<String>>,
    /// Flow ids that exist (for `start_flow`).
    pub flows: Option<Vec<String>>,
    /// Teammate ids (for `assign` and handoff `assign_to`).
    pub users: Option<Vec<String>>,
    /// Whether the campaign's ActBlue donate page is set (donate buttons need it).
    pub donate_ready: Option<bool>,
    /// Whether the flow is started by a comment (its first message is the private reply).
    pub comment_started: bool,
}

pub const VALIDATE_KINDS: &[&str] = &["text", "email", "phone", "zip", "number", "date", "yes_no"];
const BUILTIN_FIELDS: &[&str] = &["email", "phone", "zip", "name"];

/// Checks a graph with nothing known about the campaign (field names are only checked for their shape).
pub fn validate(g: &Graph) -> Vec<Problem> {
    validate_with(g, &Known::default())
}

fn len(s: &str) -> usize {
    s.chars().count()
}

/// Checks a graph. Errors block publishing; warnings are shown in the builder.
pub fn validate_with(g: &Graph, k: &Known) -> Vec<Problem> {
    let mut p = Vec::new();
    if g.nodes.is_empty() {
        p.push(Problem::error(None, "The flow is empty. Add a first step."));
        return p;
    }
    let ids: HashSet<&str> = g.nodes.iter().map(|n| n.id.as_str()).collect();
    let mut seen = HashSet::new();
    for n in &g.nodes {
        if n.id.trim().is_empty() || n.id.contains(':') || n.id.len() > 60 {
            p.push(Problem::error(Some(&n.id), "This step has a name the app cannot use. Delete it and add it again."));
        }
        if !seen.insert(n.id.as_str()) {
            p.push(Problem::error(Some(&n.id), "Two steps share the same id. Delete one and add it again."));
        }
    }
    match g.start.as_deref() {
        None => p.push(Problem::error(None, "The flow has no first step. Pick which step starts it.")),
        Some(s) if !ids.contains(s) => p.push(Problem::error(None, "The first step no longer exists. Pick which step starts it.")),
        _ => {}
    }

    for n in &g.nodes {
        let id = Some(n.id.as_str());
        if !NODE_TYPES.contains(&n.kind.as_str()) {
            p.push(Problem::error(id, format!("The app does not know a step called \"{}\".", n.kind)));
            continue;
        }
        // Targets that point nowhere.
        for (label, target) in n.outlets() {
            if let Some(t) = target {
                if !ids.contains(t.as_str()) {
                    p.push(Problem::error(id, format!("A connection ({}) goes to a step that no longer exists.", plain_outlet(&label))));
                }
            }
        }
        check_node(n, k, &mut p);
    }

    // Comment-started flows: the private reply is one message, then nothing until the person answers.
    if k.comment_started {
        if let Some(first) = g.start.as_deref().and_then(|s| g.node(s)) {
            if first.kind == "message" {
                if let Ok(d) = first.data::<MessageData>() {
                    if d.parts.len() > 1 {
                        p.push(Problem::warning(Some(&first.id), "A comment gets one private message. Put everything in one part: the other parts only go out after the person answers."));
                    }
                    if !d.waits_for_tap() {
                        p.push(Problem::warning(Some(&first.id), "Add a button or quick reply to the first message. Meta only lets us send more after the person taps or writes back."));
                    }
                }
            }
        }
    }

    // Unreachable steps.
    if let Some(start) = g.start.as_deref().filter(|s| ids.contains(s)) {
        let mut reach = HashSet::new();
        let mut stack = vec![start.to_string()];
        while let Some(cur) = stack.pop() {
            if !reach.insert(cur.clone()) {
                continue;
            }
            if let Some(n) = g.node(&cur) {
                for (_, t) in n.outlets() {
                    if let Some(t) = t.filter(|t| ids.contains(t.as_str())) {
                        stack.push(t);
                    }
                }
            }
        }
        for n in &g.nodes {
            if !reach.contains(&n.id) {
                p.push(Problem::warning(Some(&n.id), "Nothing leads to this step, so nobody will reach it."));
            }
        }
    }

    // Loops that never wait for the person or for time.
    if let Some(cycle_node) = loop_without_wait(g, &ids) {
        p.push(Problem::error(Some(&cycle_node), "These steps go round in a circle without waiting for the person or a delay. Add a delay or a question inside the loop."));
    }
    p
}

fn plain_outlet(label: &str) -> String {
    if let Some(b) = label.strip_prefix("button:") {
        return format!("button {b}");
    }
    if let Some(q) = label.strip_prefix("quick_reply:") {
        return format!("quick reply {q}");
    }
    if let Some(b) = label.strip_prefix("branch:") {
        return format!("branch {b}");
    }
    label.replace('_', " ")
}

fn check_text(id: Option<&str>, text: &str, max: usize, p: &mut Vec<Problem>, what: &str) {
    if text.trim().is_empty() {
        p.push(Problem::error(id, format!("{what} needs some text.")));
    } else if len(text) > max {
        p.push(Problem::error(id, format!("{what} is {} characters. Meta allows {max}, so please shorten it.", len(text))));
    }
    if has_placeholder(text) {
        p.push(Problem::error(id, "Replace the words in square brackets before publishing."));
    }
}

/// Template blanks look like `[event name]`.
pub fn has_placeholder(text: &str) -> bool {
    match (text.find('['), text.rfind(']')) {
        (Some(a), Some(b)) => b > a + 1 && text[a + 1..b].chars().any(|c| c.is_alphabetic()),
        _ => false,
    }
}

fn web_url(u: &str) -> bool {
    let u = u.trim();
    (u.starts_with("https://") || u.starts_with("http://")) && u.len() > 10 && !u.contains(' ')
}

fn check_node(n: &Node, k: &Known, p: &mut Vec<Problem>) {
    let id = Some(n.id.as_str());
    let unreadable = |p: &mut Vec<Problem>| p.push(Problem::error(id, "The settings of this step could not be read. Open it and save it again."));
    let dead_end = |p: &mut Vec<Problem>, what: &str| {
        p.push(Problem::warning(id, format!("Nothing comes after {what}, so the flow stops there. Connect it to the next step or to an End step.")))
    };
    match n.kind.as_str() {
        "message" => {
            let Ok(d) = n.data::<MessageData>() else { return unreadable(p) };
            if d.parts.is_empty() {
                p.push(Problem::error(id, "This message is empty. Add some text, a picture or a card."));
            }
            let has_buttons = !d.buttons.is_empty();
            let max = if has_buttons { TEXT_MAX_WITH_BUTTONS } else { TEXT_MAX };
            for part in &d.parts {
                match part {
                    Part::Text { text } => check_text(id, text, max, p, "A text part"),
                    Part::Image { url } => {
                        if !web_url(url) {
                            p.push(Problem::error(id, "A picture needs a web address or an uploaded file."));
                        }
                    }
                    Part::Card { title, subtitle, image_url } => {
                        if title.trim().is_empty() {
                            p.push(Problem::error(id, "Each card needs a title."));
                        } else if len(title) > CARD_TITLE_MAX {
                            p.push(Problem::warning(id, format!("Card titles over {CARD_TITLE_MAX} characters may be cut off.")));
                        }
                        if subtitle.as_deref().map(len).unwrap_or(0) > CARD_TITLE_MAX {
                            p.push(Problem::warning(id, format!("Card subtitles over {CARD_TITLE_MAX} characters may be cut off.")));
                        }
                        if let Some(u) = image_url.as_deref().filter(|u| !u.trim().is_empty()) {
                            if !web_url(u) {
                                p.push(Problem::error(id, "A card picture needs a web address."));
                            }
                        }
                    }
                }
            }
            if (has_buttons || !d.quick_replies.is_empty())
                && !d.parts.iter().any(|x| matches!(x, Part::Text { .. } | Part::Card { .. }))
            {
                p.push(Problem::error(id, "Buttons and quick replies need a text or card part to sit under."));
            }
            if d.buttons.len() > hq_core::messaging::MAX_BUTTONS {
                p.push(Problem::error(id, "A message can have at most 3 buttons."));
            }
            if d.quick_replies.len() > hq_core::messaging::MAX_QUICK_REPLIES {
                p.push(Problem::error(id, "A message can have at most 13 quick replies."));
            }
            let mut outlet_ids = HashSet::new();
            for b in &d.buttons {
                if b.id.trim().is_empty() || b.id.contains(':') || !outlet_ids.insert(b.id.clone()) {
                    p.push(Problem::error(id, "Each button needs its own id. Delete the button and add it again."));
                }
                if b.title.trim().is_empty() {
                    p.push(Problem::error(id, "Each button needs a title."));
                } else if len(&b.title) > BUTTON_TITLE_MAX {
                    p.push(Problem::warning(id, format!("The button \"{}\" is long. Titles over {BUTTON_TITLE_MAX} characters may be cut off.", b.title)));
                }
                match b.action.as_str() {
                    "next" => {
                        if b.next.is_none() {
                            p.push(Problem::error(id, format!("The button \"{}\" does not go anywhere. Connect it to a step.", b.title)));
                        }
                    }
                    "url" => {
                        if !b.url.as_deref().map(web_url).unwrap_or(false) {
                            p.push(Problem::error(id, format!("The button \"{}\" needs a web address.", b.title)));
                        }
                    }
                    "donate" => {
                        if let Some(a) = b.amount_cents {
                            if a <= 0 {
                                p.push(Problem::error(id, format!("The button \"{}\" has an amount below $1.", b.title)));
                            }
                        }
                        if k.donate_ready == Some(false) {
                            p.push(Problem::error(id, "Donate buttons need the campaign's ActBlue page. Add it in Settings, Campaign."));
                        }
                    }
                    other => p.push(Problem::error(id, format!("The button \"{}\" has an action the app does not know ({other}).", b.title))),
                }
            }
            for q in &d.quick_replies {
                if q.id.trim().is_empty() || q.id.contains(':') || !outlet_ids.insert(q.id.clone()) {
                    p.push(Problem::error(id, "Each quick reply needs its own id. Delete it and add it again."));
                }
                if q.title.trim().is_empty() {
                    p.push(Problem::error(id, "Each quick reply needs a title."));
                } else if len(&q.title) > BUTTON_TITLE_MAX {
                    p.push(Problem::warning(id, format!("The quick reply \"{}\" is long. Titles over {BUTTON_TITLE_MAX} characters may be cut off.", q.title)));
                }
                if q.next.is_none() {
                    p.push(Problem::error(id, format!("The quick reply \"{}\" does not go anywhere. Connect it to a step.", q.title)));
                }
            }
            if let Some(w) = d.wait_minutes {
                if w < 1 {
                    p.push(Problem::error(id, "The wait for a tap must be at least 1 minute."));
                }
            }
            if !d.waits_for_tap() && d.next.is_none() {
                dead_end(p, "this message");
            }
        }
        "ask" => {
            let Ok(d) = n.data::<AskData>() else { return unreadable(p) };
            check_text(id, &d.prompt, TEXT_MAX, p, "The question");
            if !VALIDATE_KINDS.contains(&d.kind()) {
                p.push(Problem::error(id, "Pick what kind of answer to expect."));
            }
            if let Some(f) = d.save_to.as_deref().filter(|s| !s.trim().is_empty()) {
                let f = f.trim();
                if !BUILTIN_FIELDS.contains(&f) {
                    if !hq_core::contacts::valid_field_key(f) {
                        p.push(Problem::error(id, "The field to save to may use lower-case letters, numbers and underscores only."));
                    } else if let Some(known) = &k.fields {
                        if !known.iter().any(|x| x == f) {
                            p.push(Problem::error(id, format!("The answer is saved to \"{f}\", but there is no such field. Add it under People, Fields, or pick another.")));
                        }
                    }
                }
            }
            if d.max_tries.map(|m| m < 1).unwrap_or(false) {
                p.push(Problem::error(id, "Allow at least one try."));
            }
            let quick = d.suggestion_titles().len() + usize::from(d.skip_label.as_deref().map(|s| !s.trim().is_empty()).unwrap_or(false));
            if quick > hq_core::messaging::MAX_QUICK_REPLIES {
                p.push(Problem::error(id, "A question can offer at most 13 quick replies, counting Skip."));
            }
            if let Some(w) = d.wait_minutes {
                if w < 1 {
                    p.push(Problem::error(id, "The wait for an answer must be at least 1 minute."));
                }
            }
            if d.next.is_none() {
                dead_end(p, "this question");
            }
        }
        "condition" => {
            let Ok(d) = n.data::<ConditionData>() else { return unreadable(p) };
            for m in hq_core::audience::validate(&d.rules) {
                p.push(Problem::error(id, m));
            }
            if d.then.is_none() || d.else_.is_none() {
                dead_end(p, "one side of this condition");
            }
        }
        "split" => {
            let Ok(d) = n.data::<SplitData>() else { return unreadable(p) };
            if d.branches.len() < 2 {
                p.push(Problem::error(id, "A split needs at least two branches."));
            }
            let total: f64 = d.branches.iter().map(|b| b.weight.max(0.0)).sum();
            if total <= 0.0 {
                p.push(Problem::error(id, "Give the branches of this split their share (they add up to 100%)."));
            } else if (total - 100.0).abs() > 0.5 {
                p.push(Problem::warning(id, format!("The branches add up to {total:.0}%, not 100%. They are shared out in proportion.")));
            }
            let mut b_ids = HashSet::new();
            for b in &d.branches {
                if b.id.trim().is_empty() || !b_ids.insert(b.id.clone()) {
                    p.push(Problem::error(id, "Each branch needs its own id."));
                }
                if b.weight < 0.0 {
                    p.push(Problem::error(id, "A branch cannot have a negative share."));
                }
            }
            if d.branches.iter().any(|b| b.next.is_none()) {
                dead_end(p, "a branch of this split");
            }
        }
        "delay" => {
            let Ok(d) = n.data::<DelayData>() else { return unreadable(p) };
            match (&d.seconds, &d.until) {
                (None, None) => p.push(Problem::error(id, "Set how long to wait, or until when.")),
                (Some(s), None) if *s < 0 => p.push(Problem::error(id, "The wait cannot be negative.")),
                (Some(s), None) if *s > 60 * 60 * 24 * 60 => p.push(Problem::error(id, "The wait can be at most 60 days.")),
                (_, Some(u)) => {
                    if crate::engine::parse_hhmm(&u.time).is_none() {
                        p.push(Problem::error(id, "Write the time as hours and minutes, like 09:00."));
                    }
                    if u.days.iter().any(|d| *d > 7) {
                        p.push(Problem::error(id, "Days are numbered 1 (Monday) to 7 (Sunday)."));
                    }
                }
                _ => {}
            }
            if d.next.is_none() {
                dead_end(p, "this delay");
            }
        }
        "action" => {
            let Ok(d) = n.data::<ActionData>() else { return unreadable(p) };
            if d.actions.is_empty() {
                p.push(Problem::error(id, "Add at least one action to this step."));
            }
            for a in &d.actions {
                let blank = |o: &Option<String>| o.as_deref().map(|s| s.trim().is_empty()).unwrap_or(true);
                match a.kind.as_str() {
                    "add_tag" | "remove_tag" if blank(&a.tag) => p.push(Problem::error(id, "Pick the tag to add or remove.")),
                    "set_field" if blank(&a.key) => p.push(Problem::error(id, "Pick the field to set.")),
                    "set_field" => {
                        let key = a.key.as_deref().unwrap_or("").trim();
                        if !BUILTIN_FIELDS.contains(&key) && !hq_core::contacts::valid_field_key(key) {
                            p.push(Problem::error(id, "Field names may use lower-case letters, numbers and underscores only."));
                        }
                    }
                    "notify_team" if blank(&a.text) => p.push(Problem::error(id, "Write what the team should be told.")),
                    "assign" if blank(&a.user_id) => p.push(Problem::error(id, "Pick the teammate to assign.")),
                    "assign" => {
                        if let (Some(users), Some(u)) = (&k.users, &a.user_id) {
                            if !users.contains(u) {
                                p.push(Problem::error(id, "The teammate to assign is no longer on the team."));
                            }
                        }
                    }
                    "subscribe" | "unsubscribe" if blank(&a.sequence_id) => p.push(Problem::error(id, "Pick the sequence.")),
                    "create_task" if blank(&a.title) => p.push(Problem::error(id, "Give the task a title.")),
                    "webhook" => {
                        if !a.url.as_deref().map(|u| u.trim().starts_with("https://") && web_url(u)).unwrap_or(false) {
                            p.push(Problem::error(id, "A web address to notify must start with https://."));
                        }
                    }
                    "goal" if blank(&a.name) => p.push(Problem::error(id, "Name the goal so it can be counted.")),
                    k2 if !ACTION_KINDS.contains(&k2) => p.push(Problem::error(id, format!("The app does not know the action \"{k2}\"."))),
                    _ => {}
                }
            }
            let opts_out = d.actions.iter().any(|a| a.kind == "opt_out");
            if d.next.is_none() && !opts_out {
                dead_end(p, "these actions");
            }
        }
        "ai" => {
            let Ok(d) = n.data::<AiData>() else { return unreadable(p) };
            if d.max_turns < 1 || d.max_turns > 10 {
                p.push(Problem::error(id, "The assistant can answer between 1 and 10 times."));
            }
            if d.instructions.trim().is_empty() {
                p.push(Problem::warning(id, "Tell the assistant what this conversation is about."));
            }
            if d.handoff_next.is_none() {
                p.push(Problem::warning(id, "When the assistant is unsure, the conversation goes to the team. Connect \"Needs a person\" to a step if you want something else."));
            }
            if d.next.is_none() {
                dead_end(p, "the assistant");
            }
        }
        "follow_gate" => {
            let Ok(d) = n.data::<FollowGateData>() else { return unreadable(p) };
            check_text(id, &d.prompt, TEXT_MAX_WITH_BUTTONS, p, "The follow request");
            if d.next.is_none() {
                p.push(Problem::error(id, "Connect where people go once they follow."));
            }
        }
        "comment_reply" => {
            let Ok(d) = n.data::<CommentReplyData>() else { return unreadable(p) };
            if d.variants.iter().all(|v| v.trim().is_empty()) {
                p.push(Problem::error(id, "Write at least one public reply."));
            }
            for v in &d.variants {
                if len(v) > TEXT_MAX {
                    p.push(Problem::error(id, "A public reply can be at most 1,000 characters."));
                }
            }
            if d.next.is_none() {
                dead_end(p, "this public reply");
            }
        }
        "handoff" => {
            let Ok(d) = n.data::<HandoffData>() else { return unreadable(p) };
            if let Some(m) = &d.message {
                if len(m) > TEXT_MAX {
                    p.push(Problem::error(id, "The message is over 1,000 characters."));
                }
            }
            if let (Some(users), Some(u)) = (&k.users, d.assign_to.as_ref().filter(|s| !s.is_empty())) {
                if !users.contains(u) {
                    p.push(Problem::error(id, "The teammate to assign is no longer on the team."));
                }
            }
        }
        "start_flow" => {
            let Ok(d) = n.data::<StartFlowData>() else { return unreadable(p) };
            if d.flow_id.trim().is_empty() {
                p.push(Problem::error(id, "Pick the flow to start."));
            } else if let Some(flows) = &k.flows {
                if !flows.contains(&d.flow_id) {
                    p.push(Problem::error(id, "The flow to start no longer exists."));
                }
            }
        }
        _ => {}
    }
}

/// Edges that run straight on, without waiting for the person or for time.
fn instant_edges(n: &Node) -> Vec<String> {
    match n.kind.as_str() {
        "message" => match n.data::<MessageData>() {
            Ok(d) if !d.waits_for_tap() => d.next.into_iter().collect(),
            _ => vec![],
        },
        "delay" => match n.data::<DelayData>() {
            Ok(d) if d.until.is_none() && d.seconds.unwrap_or(0) <= 0 => d.next.into_iter().collect(),
            _ => vec![],
        },
        "condition" | "split" | "action" | "comment_reply" => n.outlets().into_iter().filter_map(|(_, t)| t).collect(),
        _ => vec![],
    }
}

fn loop_without_wait(g: &Graph, ids: &HashSet<&str>) -> Option<String> {
    let edges: HashMap<&str, Vec<String>> = g
        .nodes
        .iter()
        .map(|n| (n.id.as_str(), instant_edges(n).into_iter().filter(|t| ids.contains(t.as_str())).collect()))
        .collect();
    // 0 = new, 1 = on the stack, 2 = done
    let mut state: HashMap<&str, u8> = HashMap::new();
    fn visit<'a>(n: &'a str, edges: &'a HashMap<&str, Vec<String>>, state: &mut HashMap<&'a str, u8>) -> Option<String> {
        state.insert(n, 1);
        for t in edges.get(n).map(|v| v.as_slice()).unwrap_or(&[]) {
            match state.get(t.as_str()).copied().unwrap_or(0) {
                1 => return Some(t.clone()),
                0 => {
                    let key = edges.get_key_value(t.as_str()).map(|(k, _)| *k)?;
                    if let Some(c) = visit(key, edges, state) {
                        return Some(c);
                    }
                }
                _ => {}
            }
        }
        state.insert(n, 2);
        None
    }
    for n in &g.nodes {
        if state.get(n.id.as_str()).copied().unwrap_or(0) == 0 {
            if let Some(c) = visit(n.id.as_str(), &edges, &mut state) {
                return Some(c);
            }
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn g(v: serde_json::Value) -> Graph {
        serde_json::from_value(v).unwrap()
    }
    fn errors(p: &[Problem]) -> Vec<String> {
        p.iter().filter(|x| x.is_error()).map(|x| x.message.clone()).collect()
    }

    #[test]
    fn clean_graph_has_no_errors() {
        let graph = g(json!({ "start": "a", "nodes": [
            { "id": "a", "type": "message", "data": { "parts": [{ "kind": "text", "text": "Hi" }],
              "quick_replies": [{ "id": "q1", "title": "Yes", "next": "e" }] } },
            { "id": "e", "type": "end" } ] }));
        assert!(validate(&graph).is_empty(), "{:?}", validate(&graph));
    }

    #[test]
    fn finds_every_kind_of_problem() {
        let long = "x".repeat(700);
        let graph = g(json!({ "start": "zzz", "nodes": [
            { "id": "a", "type": "message", "data": { "parts": [{ "kind": "text", "text": long }],
              "buttons": [{ "id": "b1", "title": "One", "action": "next" }, { "id": "b2", "title": "Two", "action": "url" },
                          { "id": "b3", "title": "Three", "action": "next", "next": "e" }, { "id": "b4", "title": "Four", "action": "next", "next": "e" }],
              "quick_replies": (0..14).map(|i| json!({ "id": format!("q{i}"), "title": "Q", "next": "e" })).collect::<Vec<_>>() } },
            { "id": "k", "type": "ask", "data": { "prompt": "Email?", "save_to": "shoe_size", "next": "e" } },
            { "id": "l1", "type": "action", "data": { "actions": [{ "kind": "add_tag", "tag": "x" }], "next": "l2" } },
            { "id": "l2", "type": "condition", "data": { "rules": { "mode": "all", "rules": [] }, "then": "l1", "else": "e" } },
            { "id": "d", "type": "message", "data": { "parts": [{ "kind": "text", "text": "Bye" }] } },
            { "id": "e", "type": "end" } ] }));
        let k = Known { fields: Some(vec!["team".into()]), ..Default::default() };
        let p = validate_with(&graph, &k);
        let e = errors(&p).join(" | ");
        assert!(e.contains("first step no longer exists"), "{e}");
        assert!(e.contains("does not go anywhere"), "{e}");
        assert!(e.contains("at most 3 buttons"), "{e}");
        assert!(e.contains("at most 13 quick replies"), "{e}");
        assert!(e.contains("Meta allows 640"), "{e}");
        assert!(e.contains("needs a web address"), "{e}");
        assert!(e.contains("no such field"), "{e}");
        assert!(e.contains("go round in a circle"), "{e}");
        let warnings: Vec<_> = p.iter().filter(|x| !x.is_error()).map(|x| x.message.clone()).collect();
        assert!(warnings.iter().any(|w| w.contains("Nothing comes after this message")), "{warnings:?}");
        // a loop that waits is fine
        let ok = g(json!({ "start": "a", "nodes": [
            { "id": "a", "type": "ask", "data": { "prompt": "ZIP?", "validate": "zip", "save_to": "zip", "next": "b" } },
            { "id": "b", "type": "condition", "data": { "rules": { "mode": "all", "rules": [{ "field": "zip", "op": "is_set" }] }, "then": "e", "else": "a" } },
            { "id": "e", "type": "end" } ] }));
        assert!(errors(&validate(&ok)).is_empty(), "{:?}", validate(&ok));
        assert!(errors(&validate(&Graph::default())).iter().any(|m| m.contains("empty")));
    }
}
