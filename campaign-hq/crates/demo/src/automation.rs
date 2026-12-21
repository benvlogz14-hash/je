//! Automation and conversations: 8 live flows (and one draft) built on the flow graph contract, their triggers, the
//! conversations each person had (messages, runs and flow events that agree with one another), comments on posts,
//! three broadcasts, two sequences, growth tools, tracked links, gifts tied back to the flow that asked for them,
//! approved answers and AI usage.

use std::collections::HashMap;

use hq_core::chrono::{DateTime, Datelike, Utc, Weekday};
use hq_core::prelude::*;

use crate::messaging::{Contact, Story};
use crate::util::*;
use crate::Ctx;

type Dt = DateTime<Utc>;

struct Msg {
    c: usize,
    dir: &'static str,
    kind: &'static str,
    text: String,
    content: Option<Value>,
    payload: Option<String>,
    origin: &'static str,
    user: Option<String>,
    flow: Option<usize>,
    node: Option<&'static str>,
    run: Option<usize>,
    bc: Option<usize>,
    comment: Option<String>,
    status: &'static str,
    error: Option<String>,
    at: Dt,
}

struct Run {
    id: String,
    flow: usize,
    c: usize,
    trigger: Option<String>,
    trigger_kind: &'static str,
    status: &'static str,
    node: Option<&'static str>,
    waiting_for: Option<&'static str>,
    wait_until: Option<Dt>,
    vars: Value,
    comment_id: Option<String>,
    started: Dt,
    updated: Dt,
    ended: Option<Dt>,
    end_reason: Option<&'static str>,
}

struct Ev {
    run: usize,
    node: Option<&'static str>,
    kind: &'static str,
    detail: Option<Value>,
    at: Dt,
}

struct FlowDef {
    key: &'static str,
    id: String,
    name: &'static str,
    desc: &'static str,
    folder: &'static str,
    status: &'static str,
    graph: Value,
    refcode: Option<&'static str>,
    created: Dt,
    version: i64,
    /// (id, kind, config, channel)
    triggers: Vec<(String, &'static str, Value, Option<String>)>,
}

struct Link {
    id: String,
    code: String,
    url: String,
    kind: &'static str,
    label: String,
    refcode: Option<String>,
    source_type: &'static str,
    source_id: String,
    node: Option<&'static str>,
    contact: Option<usize>,
    clicks: Vec<Dt>,
    created: Dt,
}

/// Everything being written, in memory first, so the rows agree with one another.
struct W<'a> {
    cx: &'a Ctx,
    rng: Rng,
    flows: Vec<FlowDef>,
    msgs: Vec<Msg>,
    runs: Vec<Run>,
    evs: Vec<Ev>,
    links: Vec<Link>,
    disclosed: Vec<Option<Dt>>,
    extra_tags: Vec<Vec<&'static str>>,
    fields: Vec<serde_json::Map<String, Value>>,
    comments: Vec<(usize, String, String, String, Dt, Option<String>, Option<String>, Option<Dt>)>,
    attributions: Vec<(usize, usize, usize)>, // (gift, link, contact)
    ai_rows: Vec<(Dt, &'static str, Option<usize>, Option<String>)>,
    tasks: Vec<(String, Option<usize>, Dt)>,
    seq_subs: Vec<(usize, usize, i64, &'static str, Dt, Option<Dt>)>, // (seq, contact, step, status, started, next)
    seq_ids: [String; 2],
}

const DISCLOSURE: &str = hq_core::campaign::DEFAULT_DISCLOSURE;

fn txt(text: &str) -> Value {
    json!({ "type": "text", "text": text, "quick_replies": [], "buttons": [] })
}

impl<'a> W<'a> {
    fn c(&self, c: usize) -> &Contact {
        &self.cx.contacts[c]
    }
    fn fill(&self, c: usize, s: &str) -> String {
        s.replace("{{first_name}}", &self.c(c).first)
            .replace("{{name}}", &self.c(c).name)
            .replace("{{candidate}}", "Jane")
    }
    fn flow_idx(&self, key: &str) -> usize {
        self.flows.iter().position(|f| f.key == key).unwrap_or(0)
    }
    fn trigger(&self, f: usize, kind: &str) -> Option<String> {
        self.flows[f].triggers.iter().find(|t| t.1 == kind).map(|t| t.0.clone())
    }
    fn status_for(&mut self, at: Dt) -> &'static str {
        let age = (self.cx.now - at).num_hours();
        if age > 24 {
            if self.rng.chance(0.8) {
                "read"
            } else {
                "delivered"
            }
        } else if age > 1 {
            if self.rng.chance(0.5) {
                "read"
            } else {
                "delivered"
            }
        } else {
            "delivered"
        }
    }
    fn tick(&mut self, t: &mut Dt, lo: i64, hi: i64) {
        *t += secs(self.rng.range(lo, hi.max(lo + 1)));
    }

    fn inbound(&mut self, c: usize, t: &mut Dt, kind: &'static str, text: &str, payload: Option<String>, run: Option<usize>) {
        if *t > self.cx.now {
            return;
        }
        let (flow, node) = match run {
            Some(r) => (Some(self.runs[r].flow), self.runs[r].node),
            None => (None, None),
        };
        self.msgs.push(Msg {
            c,
            dir: "in",
            kind,
            text: text.to_string(),
            content: None,
            payload,
            origin: "contact",
            user: None,
            flow,
            node,
            run,
            bc: None,
            comment: None,
            status: "received",
            error: None,
            at: *t,
        });
    }

    fn disclose(&mut self, c: usize, at: Dt) {
        if self.disclosed[c].is_none() {
            self.disclosed[c] = Some(at);
            self.msgs.push(Msg {
                c,
                dir: "out",
                kind: "text",
                text: DISCLOSURE.to_string(),
                content: Some(txt(DISCLOSURE)),
                payload: None,
                origin: "system",
                user: None,
                flow: None,
                node: None,
                run: None,
                bc: None,
                comment: None,
                status: "read",
                error: None,
                at,
            });
        }
    }

    /// A message from a flow node: records the message and the node's `enter` and `sent` events.
    fn send(&mut self, r: usize, node: &'static str, t: &mut Dt, content: Value) {
        if *t > self.cx.now {
            return;
        }
        let c = self.runs[r].c;
        self.disclose(c, *t - secs(1));
        let text = content.get("text").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let text = if text.is_empty() {
            content
                .pointer("/card/title")
                .and_then(|v| v.as_str())
                .unwrap_or("Card")
                .to_string()
        } else {
            text
        };
        let status = self.status_for(*t);
        let flow = self.runs[r].flow;
        self.msgs.push(Msg {
            c,
            dir: "out",
            kind: content.get("type").and_then(|v| v.as_str()).map(|k| if k == "card" { "card" } else { "text" }).unwrap_or("text"),
            text,
            content: Some(content),
            payload: None,
            origin: "flow",
            user: None,
            flow: Some(flow),
            node: Some(node),
            run: Some(r),
            bc: None,
            comment: self.runs[r].comment_id.clone(),
            status,
            error: None,
            at: *t,
        });
        self.enter(r, node, *t);
        self.ev(r, Some(node), "sent", None, *t);
        self.runs[r].node = Some(node);
        self.runs[r].updated = *t;
    }

    fn enter(&mut self, r: usize, node: &'static str, at: Dt) {
        self.ev(r, Some(node), "enter", None, at);
        self.runs[r].node = Some(node);
        self.runs[r].updated = at;
    }

    fn ev(&mut self, r: usize, node: Option<&'static str>, kind: &'static str, detail: Option<Value>, at: Dt) {
        if at > self.cx.now {
            return;
        }
        self.evs.push(Ev { run: r, node, kind, detail, at });
    }

    fn start(&mut self, c: usize, key: &str, kind: &'static str, at: Dt, comment: Option<String>) -> usize {
        let f = self.flow_idx(key);
        let trigger = self.trigger(f, kind);
        let id = sid(&mut self.rng, "run", at);
        self.runs.push(Run {
            id,
            flow: f,
            c,
            trigger,
            trigger_kind: kind,
            status: "active",
            node: None,
            waiting_for: None,
            wait_until: None,
            vars: json!({}),
            comment_id: comment,
            started: at,
            updated: at,
            ended: None,
            end_reason: None,
        });
        let r = self.runs.len() - 1;
        self.ev(r, None, "start", Some(json!({ "trigger": kind })), at);
        r
    }

    fn end(&mut self, r: usize, at: Dt, reason: &'static str) {
        if at > self.cx.now {
            // Not there yet: the run is still waiting.
            self.wait(r, "delay", at);
            return;
        }
        let node = self.runs[r].node;
        self.ev(r, node, "end", Some(json!({ "reason": reason })), at);
        let run = &mut self.runs[r];
        run.status = if reason == "stopped" || reason == "timed out" { "stopped" } else { "done" };
        run.ended = Some(at);
        run.end_reason = Some(reason);
        run.updated = at;
        run.waiting_for = None;
        run.wait_until = None;
    }

    fn wait(&mut self, r: usize, what: &'static str, until: Dt) {
        let run = &mut self.runs[r];
        run.status = "waiting";
        run.waiting_for = Some(what);
        run.wait_until = Some(until);
    }

    /// The person tapped a quick reply or button made by a flow node.
    fn tap(&mut self, r: usize, node: &'static str, outlet: &str, title: &str, t: &mut Dt) {
        self.tick(t, 6, 140);
        if *t > self.cx.now {
            return;
        }
        let c = self.runs[r].c;
        let payload = format!("flow:{}:{}:{}", self.runs[r].id, node, outlet);
        self.inbound(c, t, "quick_reply", title, Some(payload), Some(r));
        self.ev(r, Some(node), "reply", Some(json!({ "outlet": outlet, "title": title })), *t);
    }

    fn typed(&mut self, r: usize, node: &'static str, text: &str, t: &mut Dt) {
        self.tick(t, 15, 300);
        if *t > self.cx.now {
            return;
        }
        let c = self.runs[r].c;
        self.inbound(c, t, "text", text, None, Some(r));
        self.ev(r, Some(node), "reply", None, *t);
    }

    fn agent(&mut self, c: usize, user: &str, text: &str, t: &mut Dt) {
        if *t > self.cx.now {
            return;
        }
        let status = self.status_for(*t);
        self.msgs.push(Msg {
            c,
            dir: "out",
            kind: "text",
            text: text.to_string(),
            content: Some(txt(text)),
            payload: None,
            origin: "agent",
            user: Some(user.to_string()),
            flow: None,
            node: None,
            run: None,
            bc: None,
            comment: None,
            status,
            error: None,
            at: *t,
        });
    }

    fn note(&mut self, c: usize, user: &str, text: &str, t: Dt) {
        if t > self.cx.now {
            return;
        }
        self.msgs.push(Msg {
            c,
            dir: "note",
            kind: "text",
            text: text.to_string(),
            content: None,
            payload: None,
            origin: "agent",
            user: Some(user.to_string()),
            flow: None,
            node: None,
            run: None,
            bc: None,
            comment: None,
            status: "sent",
            error: None,
            at: t,
        });
    }

    fn ai(&mut self, r: Option<usize>, c: usize, text: &str, t: &mut Dt) {
        if *t > self.cx.now {
            return;
        }
        self.disclose(c, *t - secs(1));
        let status = self.status_for(*t);
        let (flow, node) = match r {
            Some(r) => (Some(self.runs[r].flow), Some("n1")),
            None => (None, None),
        };
        self.msgs.push(Msg {
            c,
            dir: "out",
            kind: "text",
            text: text.to_string(),
            content: Some(txt(text)),
            payload: None,
            origin: "ai",
            user: None,
            flow,
            node,
            run: r,
            bc: None,
            comment: None,
            status,
            error: None,
            at: *t,
        });
        let cid = self.c(c).id.clone();
        self.ai_rows.push((*t, "dm_reply", Some(c), Some(cid)));
        if let Some(r) = r {
            self.ev(r, Some("n1"), "sent", Some(json!({ "by": "ai" })), *t);
        }
    }

    fn tag(&mut self, c: usize, tag: &'static str) {
        if !self.c(c).tags.contains(&tag) && !self.extra_tags[c].contains(&tag) {
            self.extra_tags[c].push(tag);
        }
    }

    fn field(&mut self, c: usize, key: &str, v: Value) {
        self.fields[c].insert(key.to_string(), v);
    }

    fn donate_link(&mut self, r: usize, amount: Option<i64>, at: Dt) -> usize {
        let c = self.runs[r].c;
        let code = self.rng.code();
        let url = hq_core::links::donate_url(&self.cx.form_url, Some("ig_dm_donate"), Some(&format!("hq_{code}")), amount, false)
            .unwrap_or_else(|_| self.cx.form_url.clone());
        let id = sid(&mut self.rng, "lnk", at);
        let flow_id = self.flows[self.runs[r].flow].id.clone();
        self.links.push(Link {
            id,
            code,
            url,
            kind: "donate",
            label: format!("Donate button for {}", self.c(c).first),
            refcode: Some("ig_dm_donate".into()),
            source_type: "flow",
            source_id: flow_id,
            node: Some("n1"),
            contact: Some(c),
            clicks: Vec::new(),
            created: at,
        });
        self.links.len() - 1
    }
}

fn node(id: &str, kind: &str, x: i64, y: i64, title: &str, data: Value) -> Value {
    json!({ "id": id, "type": kind, "x": x, "y": y, "title": title, "data": data })
}

fn graph(nodes: Vec<Value>) -> Value {
    json!({ "version": 1, "start": "n1", "nodes": nodes })
}

fn flows(rng: &mut Rng, cx: &Ctx, seq_volunteer: &str) -> Vec<FlowDef> {
    let start = cx.now - days(262);
    let mut out = Vec::new();
    let mut def = |rng: &mut Rng, key, name, desc, folder, refcode, created: Dt, version, g: Value, trig: Vec<(&'static str, Value, Option<String>)>| {
        let id = sid(rng, "flw", created);
        let triggers = trig.into_iter().map(|(k, cfg, ch)| (sid(rng, "trg", created), k, cfg, ch)).collect();
        out.push(FlowDef { key, id, name, desc, folder, status: "live", graph: g, refcode, created, version, triggers });
    };
    let ig = Some(cx.channel_ig.clone());

    // Welcome. The start_flow nodes are filled in once every flow has an id.
    def(
        rng,
        "welcome",
        "Welcome new people",
        "Says hello to anyone who messages for the first time and points them to the right place.",
        "Basics",
        None,
        start,
        4,
        graph(vec![
            node("n1", "message", 80, 120, "Say hello", json!({
                "parts": [{ "kind": "text", "text": "Hi {{first_name}}! Thanks for reaching out to the Jane Doe for State Senate team. What can we help with?" }],
                "buttons": [],
                "quick_replies": [
                    { "id": "q1", "title": "Volunteer", "next": "n2" },
                    { "id": "q2", "title": "Donate", "next": "n3" },
                    { "id": "q3", "title": "Events", "next": "n4" },
                    { "id": "q4", "title": "Ask a question", "next": "n5" }
                ],
                "other_reply_next": "n5", "next": null, "wait_minutes": null, "typing_seconds": 1
            })),
            node("n2", "start_flow", 420, 20, "Volunteer flow", json!({ "flow_id": "" })),
            node("n3", "start_flow", 420, 120, "Donate flow", json!({ "flow_id": "" })),
            node("n4", "start_flow", 420, 220, "Event flow", json!({ "flow_id": "" })),
            node("n5", "ai", 420, 340, "Answer the question", json!({
                "instructions": "Answer from the approved answers only. Keep it short and friendly.",
                "use_answers": true, "max_turns": 3, "next": "n6", "handoff_next": "n7"
            })),
            node("n6", "end", 760, 300, "Done", json!({})),
            node("n7", "handoff", 760, 400, "Hand to the team", json!({
                "message": "Good question! A teammate will reply here soon.",
                "note": "Question from the welcome flow that the assistant could not answer.",
                "assign_to": null
            })),
        ]),
        vec![("welcome", json!({}), None), ("ref_link", json!({ "ref": "doors" }), ig.clone())],
    );
    def(
        rng,
        "donate",
        "Donate keyword",
        "Anyone who sends DONATE, GIVE or CHIP IN gets a donate card with their own tracked link.",
        "Fundraising",
        Some("ig_dm_donate"),
        start + days(3),
        6,
        graph(vec![
            node("n1", "message", 80, 120, "Donate card", json!({
                "parts": [{ "kind": "text", "text": "Thank you for wanting to chip in, {{first_name}}! Every gift goes straight to reaching voters across the shoreline." }],
                "buttons": [
                    { "id": "b1", "title": "Give $25", "action": "donate", "amount_cents": 2500, "recurring": false, "next": null, "url": null },
                    { "id": "b2", "title": "Give $50", "action": "donate", "amount_cents": 5000, "recurring": false, "next": null, "url": null },
                    { "id": "b3", "title": "Another amount", "action": "donate", "amount_cents": null, "recurring": false, "next": null, "url": null }
                ],
                "quick_replies": [], "next": "n2", "wait_minutes": 1440, "other_reply_next": null
            })),
            node("n2", "condition", 420, 120, "Did they give?", json!({
                "rules": rules("all", &[("is_donor", "is", json!(true))]), "then": "n3", "else": "n4"
            })),
            node("n3", "message", 760, 40, "Say thank you", json!({
                "parts": [{ "kind": "text", "text": "We got your gift. Thank you, {{first_name}}! Jane will be thrilled." }],
                "buttons": [], "quick_replies": [], "next": "n5"
            })),
            node("n4", "message", 760, 220, "No pressure", json!({
                "parts": [{ "kind": "text", "text": "No pressure at all! If you would rather help another way, just reply VOLUNTEER." }],
                "buttons": [], "quick_replies": [], "next": "n6"
            })),
            node("n5", "action", 1080, 40, "Tag as donor", json!({ "actions": [{ "kind": "add_tag", "tag": "donor" }, { "kind": "goal", "name": "Gave" }], "next": "n6" })),
            node("n6", "end", 1080, 220, "Done", json!({})),
        ]),
        vec![
            ("keyword", json!({ "match": "is", "keywords": ["DONATE", "GIVE", "CHIP IN"], "exclude": [] }), None),
            ("ice_breaker", json!({ "question": "How can I donate?" }), ig.clone()),
        ],
    );
    def(
        rng,
        "volunteer",
        "Volunteer sign-up",
        "Collects email, ZIP and how they want to help, tags them and tells Avery.",
        "Field",
        None,
        start + days(5),
        3,
        graph(vec![
            node("n1", "message", 80, 120, "Thank them", json!({
                "parts": [{ "kind": "text", "text": "Amazing, thank you! Three quick questions and you're in." }],
                "buttons": [], "quick_replies": [], "next": "n2"
            })),
            node("n2", "ask", 380, 120, "Email", json!({
                "prompt": "What's the best email for you?", "save_to": "email", "validate": "email",
                "retry_text": "That doesn't look like an email address. Could you try again?", "max_tries": 2,
                "suggestions": [], "skip_label": null, "next": "n3", "fail_next": "n3", "wait_minutes": 1440, "timeout_next": null
            })),
            node("n3", "ask", 680, 120, "ZIP code", json!({
                "prompt": "And your ZIP code?", "save_to": "zip", "validate": "zip",
                "retry_text": "Could you send the five-digit ZIP code?", "max_tries": 2,
                "suggestions": [], "skip_label": "Skip", "next": "n4", "fail_next": "n4", "wait_minutes": 1440, "timeout_next": null
            })),
            node("n4", "ask", 980, 120, "How to help", json!({
                "prompt": "What would you like to help with?", "save_to": "volunteer_interest", "validate": "text",
                "retry_text": null, "max_tries": 2,
                "suggestions": ["Door knocking", "Phone banking", "Host an event", "Social media"],
                "skip_label": null, "next": "n5", "fail_next": "n5", "wait_minutes": 1440, "timeout_next": null
            })),
            node("n5", "action", 1280, 120, "Tag and tell the team", json!({
                "actions": [
                    { "kind": "add_tag", "tag": "volunteer" },
                    { "kind": "notify_team", "text": "New volunteer: {{name}} ({{field.volunteer_interest}})" },
                    { "kind": "create_task", "title": "Call new volunteer {{name}}" },
                    { "kind": "subscribe", "sequence_id": seq_volunteer }
                ],
                "next": "n6"
            })),
            node("n6", "message", 1580, 120, "You're in", json!({
                "parts": [{ "kind": "text", "text": "You're in! Avery, our field director, will reach out this week. Our next canvass is Saturday at 10 from the Branford office." }],
                "buttons": [], "quick_replies": [], "next": "n7"
            })),
            node("n7", "end", 1880, 120, "Done", json!({})),
        ]),
        vec![
            ("keyword", json!({ "match": "contains", "keywords": ["VOLUNTEER", "HELP OUT"], "exclude": ["STOP"] }), None),
            ("ice_breaker", json!({ "question": "How can I volunteer?" }), ig.clone()),
            // Comment VOLUNTEER on any post (the phone simulator's canvass post says to) and the sign-up starts by DM.
            ("comment", json!({
                "posts": "any", "match": "contains", "keywords": ["VOLUNTEER"], "exclude": ["STOP"],
                "once_per_person": true, "public_replies": ["Sent you a message!", "Check your DMs!", "Thank you! Look in your messages."]
            }), None),
        ],
    );
    def(
        rng,
        "comment_to_dm",
        "Comment PLAN for the plan",
        "Anyone who comments PLAN on the cost-of-living reel gets the plan by DM and a public reply.",
        "Growth",
        None,
        cx.now - days(12),
        2,
        graph(vec![
            node("n1", "comment_reply", 80, 120, "Reply under the comment", json!({
                "variants": ["Check your messages!", "Just sent it to you.", "On its way to your inbox."], "next": "n2"
            })),
            node("n2", "message", 380, 120, "Send the plan", json!({
                "parts": [{ "kind": "text", "text": "Here's Jane's plan to lower costs for shoreline families:" }],
                "buttons": [{ "id": "b1", "title": "Read the plan", "action": "url", "url": "https://janedoe.example/plan", "next": null, "amount_cents": null, "recurring": false }],
                "quick_replies": [], "next": "n3"
            })),
            node("n3", "message", 680, 120, "Ask about updates", json!({
                "parts": [{ "kind": "text", "text": "Want short updates from Jane now and then?" }],
                "buttons": [],
                "quick_replies": [{ "id": "q1", "title": "Yes please", "next": "n4" }, { "id": "q2", "title": "No thanks", "next": "n5" }],
                "next": "n5", "wait_minutes": 1440
            })),
            node("n4", "action", 980, 60, "Tag for updates", json!({ "actions": [{ "kind": "add_tag", "tag": "updates" }], "next": "n5" })),
            node("n5", "end", 980, 200, "Done", json!({})),
        ]),
        vec![
            ("comment", json!({
                "posts": ["sim_post_103", "sim_fbpost_203", "sim_post_schools"], "match": "contains", "keywords": ["PLAN"], "exclude": [],
                "once_per_person": true, "public_replies": ["Check your messages!", "Just sent it to you.", "On its way to your inbox."]
            }), None),
        ],
    );
    def(
        rng,
        "event_rsvp",
        "Event RSVP",
        "Invites people to the next event, saves their answer and reminds them the day before.",
        "Events",
        None,
        start + days(40),
        5,
        graph(vec![
            node("n1", "message", 80, 120, "Invite", json!({
                "parts": [{ "kind": "text", "text": "Jane would love to see you! Our next event is the end-of-year toast in Madison. Can you make it?" }],
                "buttons": [],
                "quick_replies": [
                    { "id": "q1", "title": "I'll be there", "next": "n2" },
                    { "id": "q2", "title": "Maybe", "next": "n4" },
                    { "id": "q3", "title": "Can't make it", "next": "n5" }
                ],
                "next": "n7", "wait_minutes": 2880
            })),
            node("n2", "action", 400, 40, "Save the RSVP", json!({
                "actions": [{ "kind": "add_tag", "tag": "event rsvp" }, { "kind": "set_field", "key": "rsvp_event", "value": "End-of-year toast" }],
                "next": "n3"
            })),
            node("n3", "message", 700, 40, "Confirm", json!({
                "parts": [{ "kind": "text", "text": "Wonderful! We'll send the address the day before." }],
                "buttons": [], "quick_replies": [], "next": "n6"
            })),
            node("n4", "message", 700, 160, "Maybe", json!({
                "parts": [{ "kind": "text", "text": "No problem, we'll send you a reminder." }],
                "buttons": [], "quick_replies": [], "next": "n6"
            })),
            node("n5", "message", 700, 280, "Next time", json!({
                "parts": [{ "kind": "text", "text": "Thanks anyway! We'll let you know about the next one." }],
                "buttons": [], "quick_replies": [], "next": "n7"
            })),
            node("n6", "delay", 1000, 100, "Wait a day", json!({ "seconds": 86400, "next": "n8" })),
            node("n8", "message", 1300, 100, "Reminder", json!({
                "parts": [{ "kind": "text", "text": "See you tomorrow at 6 pm at Bayview Hall in Madison!" }],
                "buttons": [], "quick_replies": [], "next": "n7"
            })),
            node("n7", "end", 1600, 200, "Done", json!({})),
        ]),
        vec![
            ("keyword", json!({ "match": "is", "keywords": ["RSVP", "EVENT"], "exclude": [] }), None),
            ("ref_link", json!({ "ref": "event" }), Some(cx.channel_fb.clone())),
        ],
    );
    def(
        rng,
        "yard_sign",
        "Yard sign requests",
        "Takes the address for a yard sign and makes a task for the drop-off.",
        "Field",
        None,
        start + days(60),
        2,
        graph(vec![
            node("n1", "ask", 80, 120, "Address", json!({
                "prompt": "We'd love to put a sign in your yard! What's the street address?", "save_to": "address", "validate": "text",
                "retry_text": null, "max_tries": 2, "suggestions": [], "skip_label": null, "next": "n2", "fail_next": "n2", "wait_minutes": 1440, "timeout_next": null
            })),
            node("n2", "ask", 380, 120, "ZIP code", json!({
                "prompt": "And the ZIP code?", "save_to": "zip", "validate": "zip",
                "retry_text": "Could you send the five-digit ZIP code?", "max_tries": 2, "suggestions": [], "skip_label": null,
                "next": "n3", "fail_next": "n3", "wait_minutes": 1440, "timeout_next": null
            })),
            node("n3", "action", 680, 120, "Tag and make a task", json!({
                "actions": [{ "kind": "add_tag", "tag": "yard sign" }, { "kind": "create_task", "title": "Drop off a yard sign for {{name}}" }],
                "next": "n4"
            })),
            node("n4", "message", 980, 120, "Confirm", json!({
                "parts": [{ "kind": "text", "text": "Thank you! A volunteer will drop it off within a week." }],
                "buttons": [], "quick_replies": [], "next": "n5"
            })),
            node("n5", "end", 1280, 120, "Done", json!({})),
        ]),
        vec![("keyword", json!({ "match": "is", "keywords": ["SIGN", "YARD SIGN", "YARDSIGN"], "exclude": [] }), None)],
    );
    def(
        rng,
        "story_mention",
        "Story mention thank-you",
        "Thanks anyone who mentions the campaign in their Instagram story.",
        "Basics",
        None,
        start + days(20),
        1,
        graph(vec![
            node("n1", "message", 80, 120, "Thank you", json!({
                "parts": [{ "kind": "text", "text": "Thank you for sharing, {{first_name}}! It really helps." }],
                "buttons": [], "quick_replies": [], "next": "n2"
            })),
            node("n2", "action", 380, 120, "Tag", json!({ "actions": [{ "kind": "add_tag", "tag": "story sharer" }], "next": "n3" })),
            node("n3", "end", 680, 120, "Done", json!({})),
        ]),
        vec![("story_mention", json!({}), ig.clone())],
    );
    def(
        rng,
        "questions",
        "Questions and answers",
        "When nothing else matched, the assistant answers from the approved answers or hands the person to the team.",
        "Basics",
        None,
        start + days(30),
        3,
        graph(vec![
            node("n1", "ai", 80, 120, "Answer from approved answers", json!({
                "instructions": "Answer questions about Jane and the campaign using only the approved answers. Keep it short and friendly.",
                "use_answers": true, "max_turns": 3, "next": "n2", "handoff_next": "n3"
            })),
            node("n2", "end", 420, 60, "Done", json!({})),
            node("n3", "handoff", 420, 200, "Hand to the team", json!({
                "message": "Good question. A teammate will get back to you here.",
                "note": "The assistant could not answer this one.", "assign_to": null
            })),
        ]),
        vec![("default_reply", json!({ "cooldown_hours": 12 }), None)],
    );
    // One draft, not live yet.
    let created = cx.now - days(2);
    let id = sid(rng, "flw", created);
    out.push(FlowDef {
        key: "election_day",
        id,
        name: "Election day reminders",
        desc: "Draft: polling place lookup and a reminder to vote.",
        folder: "Elections",
        status: "draft",
        graph: graph(vec![
            node("n1", "message", 80, 120, "Remind", json!({
                "parts": [{ "kind": "text", "text": "Election day is coming up! Want help finding your polling place?" }],
                "buttons": [], "quick_replies": [{ "id": "q1", "title": "Yes", "next": "n2" }, { "id": "q2", "title": "I know where", "next": "n3" }], "next": null
            })),
            node("n2", "message", 380, 60, "Link", json!({
                "parts": [{ "kind": "text", "text": "You can look it up on the Secretary of the State's website." }],
                "buttons": [{ "id": "b1", "title": "Find my polling place", "action": "url", "url": "https://janedoe.example/vote", "next": null, "amount_cents": null, "recurring": false }],
                "quick_replies": [], "next": "n3"
            })),
            node("n3", "end", 680, 120, "Done", json!({})),
        ]),
        refcode: None,
        created,
        version: 0,
        triggers: vec![],
    });
    // Point the welcome flow's start_flow nodes at the real flows.
    let ids: HashMap<&str, String> = out.iter().map(|f| (f.key, f.id.clone())).collect();
    if let Some(nodes) = out[0].graph.get_mut("nodes").and_then(|n| n.as_array_mut()) {
        for (nid, key) in [("n2", "volunteer"), ("n3", "donate"), ("n4", "event_rsvp")] {
            if let Some(n) = nodes.iter_mut().find(|n| n["id"] == nid) {
                n["data"]["flow_id"] = json!(ids.get(key).cloned().unwrap_or_default());
            }
        }
    }
    out
}

const QUESTIONS: &[(&str, &str, bool)] = &[
    ("Where does Jane stand on school funding?", "Jane believes every town on the shoreline deserves fully funded schools. She supports fixing the state funding formula so small towns are not left behind.", true),
    ("When is the election?", "The general election is on the first Tuesday after the first Monday in November. We will send reminders before then!", true),
    ("How do I register to vote?", "You can register online through the Secretary of the State's website, or in person at your town hall. Want the link?", true),
    ("Is Jane taking corporate PAC money?", "Jane does not take money from corporate PACs. Most of our gifts come from people giving $100 or less.", true),
    ("What's Jane's plan for property taxes?", "Jane wants the state to pay its fair share for schools and roads so towns can hold the line on property taxes.", true),
    ("Can Jane come speak to our garden club?", "", false),
    ("I had a problem with my donation, can someone help?", "", false),
    ("Is the canvass still on if it rains?", "", false),
    ("Who do I talk to about hosting a house party?", "", false),
    ("What does Jane think about the new bridge project?", "", false),
];

const HUMAN_REPLIES: &[&str] = &[
    "Thanks for asking! Let me check with Jane's scheduler and get back to you today.",
    "So sorry about that. Can you send me the email you used? I'll look it up right away.",
    "Yes, rain or shine! We'll have ponchos at the office.",
    "That would be wonderful. I'll have Riley reach out about dates.",
    "Great question. Jane spoke about it at the Madison forum; I'll send you the recording.",
];

pub(crate) fn seed(tx: &Transaction, cx: &mut Ctx) -> Result<()> {
    let sum = build(tx, cx)?;
    cx.report.flows = sum.flows.len();
    cx.report.messages = sum.messages;
    cx.report.flow_runs = sum.runs;
    cx.report.broadcasts = sum.broadcasts.len();
    cx.report.tasks += sum.tasks;
    cx.flows = sum.flows;
    cx.broadcasts = sum.broadcasts;
    Ok(())
}

struct Summary {
    flows: Vec<(String, String, String)>,
    broadcasts: Vec<(String, String)>,
    messages: usize,
    runs: usize,
    tasks: usize,
}

fn build(tx: &Transaction, cx: &Ctx) -> Result<Summary> {
    let mut rng = Rng::new(0xA7_2026);
    let seq_ids = [sid(&mut rng, "seq", cx.now - days(250)), sid(&mut rng, "seq", cx.now - days(200))];
    let flow_defs = flows(&mut rng, cx, &seq_ids[0]);
    let n = cx.contacts.len();
    let mut w = W {
        cx,
        rng,
        flows: flow_defs,
        msgs: Vec::with_capacity(2000),
        runs: Vec::with_capacity(600),
        evs: Vec::with_capacity(5000),
        links: Vec::new(),
        disclosed: vec![None; n],
        extra_tags: vec![Vec::new(); n],
        fields: cx.contacts.iter().map(|c| c.fields.clone()).collect(),
        comments: Vec::new(),
        attributions: Vec::new(),
        ai_rows: Vec::new(),
        tasks: Vec::new(),
        seq_subs: Vec::new(),
        seq_ids,
    };

    for c in 0..n {
        converse(&mut w, c);
    }
    extra_comments(&mut w);
    let broadcasts = broadcasts(&mut w);
    let cx = w.cx;

    // People, with their latest message and inbox state.
    let tag_ids: HashMap<String, String> = {
        let mut st = tx.prepare("SELECT name, id FROM msg_tags")?;
        let rows = st.query_map([], |r| Ok((r.get::<_, String>(0)?.to_lowercase(), r.get::<_, String>(1)?)))?;
        rows.collect::<std::result::Result<_, _>>()?
    };
    w.msgs.sort_by_key(|m| m.at);
    let mut last_in: Vec<Option<Dt>> = vec![None; n];
    let mut last_out: Vec<Option<Dt>> = vec![None; n];
    let mut last: Vec<Option<usize>> = vec![None; n];
    let mut last_agent: Vec<Option<Dt>> = vec![None; n];
    let mut unread: Vec<i64> = vec![0; n];
    for (i, m) in w.msgs.iter().enumerate() {
        match m.dir {
            "in" => {
                last_in[m.c] = Some(m.at);
                unread[m.c] += 1;
            }
            "out" => {
                last_out[m.c] = Some(m.at);
                unread[m.c] = 0;
                if m.origin == "agent" {
                    last_agent[m.c] = Some(m.at);
                }
            }
            _ => {}
        }
        if m.dir != "note" {
            last[m.c] = Some(i);
        }
    }
    let mut first_seen: Vec<Dt> = cx.contacts.iter().map(|c| c.first_seen).collect();
    for m in &w.msgs {
        if m.at < first_seen[m.c] {
            first_seen[m.c] = m.at;
        }
    }
    for (i, c) in cx.contacts.iter().enumerate() {
        let lm = last[i].map(|k| &w.msgs[k]);
        let open = c.needs_human && !c.opt_out && !c.blocked;
        let status = if open {
            "open"
        } else if i % 61 == 9 {
            "snoozed"
        } else {
            "closed"
        };
        let paused = last_agent[i].map(|t| t + hours(12)).filter(|t| *t > cx.now);
        let donated = c.donor.map(|d| cx.donors[d].total_cents).unwrap_or(0);
        let opted = c.opt_out.then(|| last_in[i].unwrap_or(c.first_seen));
        let blocked = c.blocked.then(|| last_out[i].unwrap_or(c.first_seen) + days(2));
        let created = ts(first_seen[i]);
        ins(
            tx,
            "msg_contacts",
            &[
                ("id", &c.id),
                ("channel_id", &c.channel_id),
                ("external_id", &c.external_id),
                ("name", &c.name),
                ("username", &c.username),
                ("email", &w.fields[i].get("email").and_then(|v| v.as_str()).map(String::from).or(c.email.clone())),
                ("phone", &c.phone),
                ("zip", &w.fields[i].get("zip").and_then(|v| v.as_str()).map(String::from).or(c.zip.clone())),
                ("is_follower", &c.is_follower),
                ("follower_count", &c.follower_count),
                ("fields_json", &js(&Value::Object(strip_core_fields(&w.fields[i])))),
                ("source", &c.source),
                ("first_seen_at", &created),
                ("last_inbound_at", &last_in[i].map(ts)),
                ("last_outbound_at", &last_out[i].map(ts)),
                ("last_message_at", &lm.map(|m| ts(m.at))),
                ("last_message_text", &lm.map(|m| m.text.chars().take(140).collect::<String>())),
                ("last_message_dir", &lm.map(|m| m.dir)),
                ("unread", &if open { unread[i].max(1) } else { 0 }),
                ("status", &status),
                ("snoozed_until", &(status == "snoozed").then(|| ts(cx.now + days(2)))),
                ("assigned_to", &c.assigned_to),
                ("automation_paused_until", &paused.map(ts)),
                ("opted_out_at", &opted.map(ts)),
                ("blocked_at", &blocked.map(ts)),
                ("disclosed_at", &w.disclosed[i].map(ts)),
                ("donor_id", &c.donor.map(|d| cx.donors[d].id.clone())),
                ("donated_cents", &donated),
                ("notes", &c.tags.contains(&"vip").then_some("Close friend of the campaign. Jane likes to answer personally.")),
                ("created_at", &created),
                ("updated_at", &lm.map(|m| ts(m.at)).unwrap_or_else(|| created.clone())),
            ],
        )?;
        for tag in c.tags.iter().chain(w.extra_tags[i].iter()) {
            if let Some(tid) = tag_ids.get(&tag.to_lowercase()) {
                tx.execute(
                    "INSERT OR IGNORE INTO msg_contact_tags (contact_id, tag_id, at, by) VALUES (?1, ?2, ?3, ?4)",
                    params![c.id, tid, created, if w.extra_tags[i].contains(tag) { "flow" } else { "import" }],
                )?;
            }
        }
        if let Some(d) = c.donor {
            tx.execute("UPDATE ab_donors SET contact_id = ?1 WHERE id = ?2", params![c.id, cx.donors[d].id])?;
        }
    }

    // Flows and triggers.
    let mut hits: HashMap<String, (i64, Dt)> = HashMap::new();
    for r in &w.runs {
        if let Some(t) = &r.trigger {
            let e = hits.entry(t.clone()).or_insert((0, r.started));
            e.0 += 1;
            if r.started > e.1 {
                e.1 = r.started;
            }
        }
    }
    for f in &w.flows {
        let g = js(&f.graph);
        let live = f.status == "live";
        let updated = if live { cx.now - days(3 + (f.version % 5)) } else { f.created };
        ins(
            tx,
            "flow_flows",
            &[
                ("id", &f.id),
                ("name", &f.name),
                ("description", &f.desc),
                ("folder", &f.folder),
                ("status", &f.status),
                ("graph_json", &g),
                ("published_json", &live.then(|| g.clone())),
                ("version", &f.version),
                ("published_at", &live.then(|| ts(updated))),
                ("published_by", &live.then(|| cx.people.digital.id.clone())),
                ("template_key", &f.key),
                ("refcode", &f.refcode),
                ("created_by", &cx.people.digital.id),
                ("created_at", &ts(f.created)),
                ("updated_at", &ts(updated)),
            ],
        )?;
        for (tid, kind, cfg, ch) in &f.triggers {
            let (h, at) = hits.get(tid).cloned().map(|(h, a)| (h, Some(a))).unwrap_or((0, None));
            ins(
                tx,
                "flow_triggers",
                &[
                    ("id", tid),
                    ("flow_id", &f.id),
                    ("kind", kind),
                    ("channel_id", ch),
                    ("config_json", &js(cfg)),
                    ("enabled", &true),
                    ("hits", &h),
                    ("last_hit_at", &at.map(ts)),
                    ("created_at", &ts(f.created)),
                ],
            )?;
        }
    }

    // Runs and their events.
    for r in &w.runs {
        let f = &w.flows[r.flow];
        ins(
            tx,
            "flow_runs",
            &[
                ("id", &r.id),
                ("flow_id", &f.id),
                ("flow_version", &f.version),
                ("contact_id", &cx.contacts[r.c].id),
                ("trigger_id", &r.trigger),
                ("trigger_kind", &r.trigger_kind),
                ("status", &r.status),
                ("node_id", &r.node),
                ("waiting_for", &r.waiting_for),
                ("wait_until", &r.wait_until.map(ts)),
                ("vars_json", &js(&r.vars)),
                ("comment_id", &r.comment_id),
                ("started_at", &ts(r.started)),
                ("updated_at", &ts(r.updated)),
                ("ended_at", &r.ended.map(ts)),
                ("end_reason", &r.end_reason),
            ],
        )?;
    }
    let mut erng = Rng::new(0xE5E5);
    for e in &w.evs {
        let r = &w.runs[e.run];
        let f = &w.flows[r.flow];
        ins(
            tx,
            "flow_events",
            &[
                ("id", &sid(&mut erng, "fev", e.at)),
                ("run_id", &r.id),
                ("flow_id", &f.id),
                ("flow_version", &f.version),
                ("node_id", &e.node),
                ("contact_id", &cx.contacts[r.c].id),
                ("kind", &e.kind),
                ("detail_json", &e.detail.as_ref().map(js)),
                ("at", &ts(e.at)),
            ],
        )?;
    }

    // Broadcasts (written before messages, which point at them).
    for b in &broadcasts {
        ins(
            tx,
            "bc_broadcasts",
            &[
                ("id", &b.id),
                ("name", &b.name),
                ("channel_id", &b.channel),
                ("audience_json", &js(&b.audience)),
                ("content_json", &js(&b.content)),
                ("status", &b.status),
                ("scheduled_at", &b.scheduled.map(ts)),
                ("started_at", &b.started.map(ts)),
                ("finished_at", &b.finished.map(ts)),
                ("approval_id", &b.approval_id),
                ("refcode", &b.refcode),
                ("stats_json", &js(&b.stats)),
                ("created_by", &b.by),
                ("created_at", &ts(b.created)),
                ("updated_at", &ts(b.started.unwrap_or(b.created))),
            ],
        )?;
    }

    // Messages.
    let mut mrng = Rng::new(0x3E55);
    let mut ext = 7_700_000i64;
    let mut message_ids: Vec<String> = Vec::with_capacity(w.msgs.len());
    for m in &w.msgs {
        let id = sid(&mut mrng, "msg", m.at);
        ext += mrng.range(1, 9);
        let external = (m.dir != "note" && m.status != "blocked").then(|| format!("sim_mid_{ext}"));
        let (flow, node, run) = match m.run {
            Some(r) => (Some(w.flows[w.runs[r].flow].id.clone()), m.node, Some(w.runs[r].id.clone())),
            None => (m.flow.map(|f| w.flows[f].id.clone()), m.node, None),
        };
        let delivered = matches!(m.status, "delivered" | "read").then(|| ts(m.at + secs(2)));
        let read = (m.status == "read").then(|| ts(m.at + secs(40 + (ext % 900))));
        ins(
            tx,
            "msg_messages",
            &[
                ("id", &id),
                ("contact_id", &cx.contacts[m.c].id),
                ("channel_id", &cx.contacts[m.c].channel_id),
                ("direction", &m.dir),
                ("kind", &m.kind),
                ("text", &m.text),
                ("content_json", &m.content.as_ref().map(js)),
                ("payload", &m.payload),
                ("external_id", &external),
                ("origin", &m.origin),
                ("user_id", &m.user),
                ("flow_id", &flow),
                ("node_id", &node),
                ("run_id", &run),
                ("broadcast_id", &m.bc.map(|b| broadcasts[b].id.clone())),
                ("comment_id", &m.comment),
                ("status", &m.status),
                ("error", &m.error),
                ("at", &ts(m.at)),
                ("delivered_at", &delivered),
                ("read_at", &read),
            ],
        )?;
        message_ids.push(id);
    }

    // Broadcast recipients.
    for b in &broadcasts {
        for (c, status, reason, at) in &b.recipients {
            let mid = w
                .msgs
                .iter()
                .position(|m| m.c == *c && m.bc.is_some_and(|x| broadcasts[x].id == b.id) && m.dir == "out")
                .map(|k| message_ids[k].clone());
            ins(
                tx,
                "bc_recipients",
                &[
                    ("broadcast_id", &b.id),
                    ("contact_id", &cx.contacts[*c].id),
                    ("status", status),
                    ("reason", reason),
                    ("message_id", &mid),
                    ("at", &at.map(ts)),
                ],
            )?;
        }
    }

    // Comments on posts.
    let trig = w.flows[w.flow_idx("comment_to_dm")].triggers.first().map(|t| t.0.clone());
    for (c, cid, post, text, at, public, from, private) in &w.comments {
        let contact = (*c != usize::MAX).then(|| cx.contacts[*c].clone());
        let is_ig = post.starts_with("sim_post");
        ins(
            tx,
            "msg_comments",
            &[
                ("id", &sid(&mut w.rng, "cmt", *at)),
                ("channel_id", if is_ig { &cx.channel_ig } else { &cx.channel_fb }),
                ("post_external_id", post),
                ("external_id", cid),
                ("contact_id", &contact.as_ref().map(|c| c.id.clone())),
                ("from_external_id", &contact.as_ref().map(|c| c.external_id.clone()).or(from.clone())),
                ("username", &contact.as_ref().and_then(|c| c.username.clone()).or_else(|| from.as_ref().map(|f| f.replace("sim_user_", "neighbor_")))),
                ("text", text),
                ("at", &ts(*at)),
                ("trigger_id", &public.as_ref().and(trig.clone())),
                ("public_reply", public),
                ("private_reply_at", &private.map(ts)),
                ("hidden", &(cid.ends_with('3') && contact.is_none() && text.contains("spam"))),
            ],
        )?;
    }

    // Sequences and who is in them.
    let seqs = [
        (
            "New volunteer welcome",
            json!([
                { "id": "s1", "wait_hours": 2, "content": txt("Here is a five-minute video on how door knocking works: https://janedoe.example/training") },
                { "id": "s2", "wait_hours": 48, "content": txt("Can you join a shift this week? Saturday 10 am and Tuesday 5 pm from the Branford office.") },
                { "id": "s3", "wait_hours": 168, "content": txt("Thank you for being part of the team! Reply SHIFT any time to grab a shift.") }
            ]),
            cx.now - days(250),
        ),
        (
            "First-time donor thank-you",
            json!([
                { "id": "s1", "wait_hours": 1, "content": txt("A personal note from Jane: thank you for your gift. It means the world to this campaign.") },
                { "id": "s2", "wait_hours": 336, "content": txt("Here is what your gift did this month: 2,300 doors knocked and 4,100 calls made.") },
                { "id": "s3", "wait_hours": 720, "content": txt("Would you consider becoming a monthly supporter? Even $10 a month helps us plan ahead.") }
            ]),
            cx.now - days(200),
        ),
    ];
    for (k, (name, steps, created)) in seqs.iter().enumerate() {
        ins(
            tx,
            "seq_sequences",
            &[
                ("id", &w.seq_ids[k]),
                ("name", name),
                ("status", &"live"),
                ("steps_json", &js(steps)),
                ("created_by", &cx.people.digital.id),
                ("created_at", &ts(*created)),
                ("updated_at", &ts(*created + days(30))),
            ],
        )?;
    }
    for (s, c, step, status, started, next) in &w.seq_subs {
        ins(
            tx,
            "seq_subscriptions",
            &[
                ("id", &sid(&mut w.rng, "sqs", *started)),
                ("sequence_id", &w.seq_ids[*s]),
                ("contact_id", &cx.contacts[*c].id),
                ("step", step),
                ("next_at", &next.map(ts)),
                ("status", status),
                ("started_at", &ts(*started)),
            ],
        )?;
    }

    // Growth tools and their links.
    growth(tx, &mut w)?;

    // Tracked links (per-person donate buttons, the QR code, the bio page) and their clicks.
    for l in &w.links {
        ins(
            tx,
            "links",
            &[
                ("id", &l.id),
                ("code", &l.code),
                ("url", &l.url),
                ("kind", &l.kind),
                ("label", &l.label),
                ("refcode", &l.refcode),
                ("refcode2", &(l.kind == "donate").then(|| format!("hq_{}", l.code))),
                ("source_type", &l.source_type),
                ("source_id", &l.source_id),
                ("node_id", &l.node),
                ("contact_id", &l.contact.map(|c| cx.contacts[c].id.clone())),
                ("clicks", &(l.clicks.len() as i64)),
                ("created_by", &cx.people.digital.id),
                ("created_at", &ts(l.created)),
            ],
        )?;
        for at in &l.clicks {
            ins(
                tx,
                "link_clicks",
                &[
                    ("id", &sid(&mut w.rng, "clk", *at)),
                    ("link_id", &l.id),
                    ("at", &ts(*at)),
                    ("contact_id", &l.contact.map(|c| cx.contacts[c].id.clone())),
                    ("ua", &"Instagram in-app browser"),
                    ("ip_hash", &format!("sample{:x}", at.timestamp() % 99_991)),
                ],
            )?;
        }
    }
    // Gifts tied back to the flow that asked for them.
    for (g, l, c) in &w.attributions {
        let gift = &cx.gifts[*g];
        let link = &w.links[*l];
        tx.execute(
            "UPDATE ab_contributions SET refcode2 = ?1 WHERE lineitem_id = ?2",
            params![format!("hq_{}", link.code), gift.lineitem_id],
        )?;
        ins(
            tx,
            "attributions",
            &[
                ("lineitem_id", &gift.lineitem_id),
                ("link_id", &link.id),
                ("contact_id", &cx.contacts[*c].id),
                ("source_type", &"flow"),
                ("source_id", &link.source_id),
                ("node_id", &link.node),
                ("refcode", &gift.refcode),
                ("amount_cents", &gift.amount_cents),
                ("at", &ts(gift.paid_at)),
            ],
        )?;
    }
    // A broadcast gift or two for the sent broadcast would come later; the year-end one is still waiting for a yes.

    // Approved answers and the questions the assistant could not answer.
    let kb: &[(&str, &str, &[&str])] = &[
        ("Where does Jane stand on school funding?", QUESTIONS[0].1, &["schools"]),
        ("When is the election?", QUESTIONS[1].1, &["voting"]),
        ("How do I register to vote?", QUESTIONS[2].1, &["voting"]),
        ("Does Jane take corporate PAC money?", QUESTIONS[3].1, &["money"]),
        ("What is Jane's plan for property taxes?", QUESTIONS[4].1, &["taxes", "cost of living"]),
        ("How can I volunteer?", "Reply VOLUNTEER and we will get you set up, or come to the Branford office on Saturdays at 10.", &["volunteer"]),
        ("How can I get a yard sign?", "Reply SIGN with your address and a volunteer will drop one off within a week.", &["volunteer"]),
        ("How do I donate?", "Reply DONATE for a quick link, or give at janedoe.example/donate. Thank you!", &["money"]),
        ("Where is the campaign office?", "Our field office is at 120 Main Street in Branford, open weekdays 10 to 6 and Saturdays 9 to 2.", &["office"]),
        ("What does Jane think about the environment?", "Jane wants to protect the marshes and the coast, and to invest in clean water for every shoreline town.", &["environment"]),
        ("What about healthcare costs?", "Jane supports capping what people pay for insulin and making it easier to compare hospital prices.", &["healthcare"]),
        ("Who is Jane Doe?", "Jane is a former teacher and town council member from Branford running for State Senate in the 12th district.", &["about"]),
        ("How do I host a house party?", "We would love that! Reply HOST and our events lead will reach out with everything you need.", &["events"]),
        ("Is Jane endorsed by anyone?", "Jane is proud to be endorsed by the Shoreline Teachers and many local leaders. The full list is at janedoe.example/endorsements.", &["about"]),
    ];
    for (i, (title, body, tags)) in kb.iter().enumerate() {
        let created = cx.now - days(250 - i as i64 * 9);
        ins(
            tx,
            "kb_articles",
            &[
                ("id", &sid(&mut w.rng, "kba", created)),
                ("title", title),
                ("body", body),
                ("tags_json", &js(&json!(tags))),
                ("enabled", &(i != 13)),
                ("uses", &(w.rng.range(3, 60))),
                ("updated_by", &cx.people.digital.id),
                ("updated_at", &ts(created + days(20))),
                ("created_at", &ts(created)),
            ],
        )?;
    }
    for (i, q) in QUESTIONS.iter().filter(|q| !q.2).enumerate() {
        let at = cx.now - days(i as i64 * 4 + 1);
        ins(
            tx,
            "kb_gaps",
            &[
                ("id", &sid(&mut w.rng, "kbg", at)),
                ("question", &q.0),
                ("at", &ts(at)),
                ("resolved_at", &(i == 4).then(|| ts(at + days(1)))),
            ],
        )?;
    }
    // AI usage: replies in the inbox plus the team's drafts and summaries this month and last.
    for d in 0..55 {
        let at = cx.now - days(d) - hours(w.rng.range(1, 10));
        let feature = *w.rng.pick(&["draft", "summary", "draft", "flow_draft", "ask", "classify"]);
        w.ai_rows.push((at, feature, None, None));
    }
    for (at, feature, _c, contact_id) in &w.ai_rows {
        let smart = matches!(*feature, "draft" | "flow_draft" | "summary");
        let (inp, outp) = (w.rng.range(900, 4200), w.rng.range(60, 600));
        let cost = if smart { inp * 3 + outp * 15 } else { inp + outp * 5 };
        ins(
            tx,
            "ai_usage",
            &[
                ("id", &sid(&mut w.rng, "aiu", *at)),
                ("at", &ts(*at)),
                ("feature", feature),
                ("model", &if smart { "claude-sonnet-4-5" } else { "claude-haiku-4-5" }),
                ("input_tokens", &inp),
                ("output_tokens", &outp),
                ("cache_read_tokens", &(inp * 2 / 3)),
                ("cost_micros", &cost),
                ("user_id", &(!smart).then_some(()).map_or(Some(cx.people.digital.id.clone()), |_| None)),
                ("contact_id", contact_id),
            ],
        )?;
    }

    // Tasks the flows made (picked up by the team seeder too).
    for (title, c, at) in &w.tasks {
        let done = (cx.now - *at).num_days() > 5;
        ins(
            tx,
            "tasks",
            &[
                ("id", &sid(&mut w.rng, "tsk", *at)),
                ("title", title),
                ("notes", &"Made by a flow."),
                ("status", &if done { "done" } else { "todo" }),
                ("assignee_id", &cx.people.field.id),
                ("due_date", &ds(local_day(*at, cx.tz) + days(3))),
                ("ref_type", &c.map(|_| "contact")),
                ("ref_id", &c.map(|c| cx.contacts[c].id.clone())),
                ("created_by", &"flow"),
                ("created_at", &ts(*at)),
                ("updated_at", &ts(*at)),
                ("done_at", &done.then(|| ts(*at + days(2)))),
            ],
        )?;
    }
    Ok(Summary {
        flows: w.flows.iter().map(|f| (f.key.to_string(), f.id.clone(), f.name.to_string())).collect(),
        broadcasts: broadcasts.iter().map(|b| (b.id.clone(), b.name.to_string())).collect(),
        messages: w.msgs.len(),
        runs: w.runs.len(),
        tasks: w.tasks.len(),
    })
}


/// `email`, `phone`, `zip` and `name` have their own columns.
fn strip_core_fields(m: &serde_json::Map<String, Value>) -> serde_json::Map<String, Value> {
    m.iter()
        .filter(|(k, _)| !matches!(k.as_str(), "email" | "phone" | "zip" | "name"))
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect()
}

fn hello(rng: &mut Rng) -> &'static str {
    *rng.pick(&["Hi!", "Hello", "hey there", "Hi Jane!", "Hi, I live in town and wanted to say hello", "hello!"])
}

/// One person's whole conversation. People who want a person end on their own message, waiting in the inbox.
fn converse(w: &mut W, c: usize) {
    converse_inner(w, c);
    let contact = w.c(c).clone();
    if !contact.needs_human || contact.opt_out || contact.blocked {
        return;
    }
    let last = w.msgs.iter().filter(|m| m.c == c).map(|m| m.at).max().unwrap_or(contact.first_seen);
    let now = w.cx.now;
    let mut t2 = (last + mins(w.rng.range(5, 90))).min(now - mins(w.rng.range(1, 20)));
    if t2 <= last {
        t2 = (last + mins(1)).min(now);
    }
    let line = if contact.story == Story::Question {
        *w.rng.pick(&["Thank you! Whenever someone has a minute.", "Ok thanks. It's for our meeting next month.", "Great, I'll keep an eye out here."])
    } else {
        *w.rng.pick(&[
            "Can someone call me about hosting a meet and greet?",
            "Is Jane going to be at the Guilford fair?",
            "My neighbor wants a sign too, can I grab two?",
            "Who can I talk to about a press interview?",
        ])
    };
    w.inbound(c, &mut t2, "text", line, None, None);
}

fn converse_inner(w: &mut W, c: usize) {
    let contact = w.c(c).clone();
    let mut t = contact.first_seen;
    if contact.opt_out {
        let h = hello(&mut w.rng);
        w.inbound(c, &mut t, "text", h, None, None);
        let r = w.start(c, "welcome", "welcome", t + secs(2), None);
        let mut tt = t + secs(3);
        let content = welcome_content(w, r, c);
        w.send(r, "n1", &mut tt, content);
        tt += mins(w.rng.range(2, 300));
        w.inbound(c, &mut tt, "text", "STOP", None, None);
        w.end(r, tt, "stopped");
        tt += secs(2);
        let bye = "You won't get any more messages from us. Reply START any time to change your mind.";
        w.msgs.push(Msg {
            c,
            dir: "out",
            kind: "text",
            text: bye.into(),
            content: Some(txt(bye)),
            payload: None,
            origin: "system",
            user: None,
            flow: None,
            node: None,
            run: None,
            bc: None,
            comment: None,
            status: "delivered",
            error: None,
            at: tt.min(w.cx.now),
        });
        return;
    }
    match contact.story {
        Story::Welcome => {
            let h = hello(&mut w.rng);
        w.inbound(c, &mut t, "text", h, None, None);
            let kind = if contact.source == "ref:doors" { "ref_link" } else { "welcome" };
            let r = w.start(c, "welcome", kind, t + secs(1), None);
            t += secs(3);
            let content = welcome_content(w, r, c);
            w.send(r, "n1", &mut t, content);
            let pick = w.rng.weighted(&[0.3, 0.2, 0.18, 0.12, 0.2]);
            match pick {
                0 => {
                    w.tap(r, "n1", "q1", "Volunteer", &mut t);
                    w.enter(r, "n2", t);
                    w.end(r, t, "started another flow");
                    volunteer(w, c, &mut t, "start_flow");
                }
                1 => {
                    w.tap(r, "n1", "q2", "Donate", &mut t);
                    w.enter(r, "n3", t);
                    w.end(r, t, "started another flow");
                    donate(w, c, &mut t, "start_flow");
                }
                2 => {
                    w.tap(r, "n1", "q3", "Events", &mut t);
                    w.enter(r, "n4", t);
                    w.end(r, t, "started another flow");
                    rsvp(w, c, &mut t, "start_flow");
                }
                3 => {
                    w.tap(r, "n1", "q4", "Ask a question", &mut t);
                    let q = w.rng.range(0, 5) as usize;
                    w.typed(r, "n1", QUESTIONS[q].0, &mut t);
                    w.enter(r, "n5", t);
                    t += secs(4);
                    w.ai(Some(r), c, QUESTIONS[q].1, &mut t);
                    w.enter(r, "n6", t);
                    w.end(r, t + secs(1), "finished");
                }
                _ => {
                    // Never tapped anything.
                    let until = t + hours(24);
                    if until > w.cx.now {
                        w.wait(r, "choice", until);
                    } else {
                        w.end(r, until, "timed out");
                    }
                }
            }
        }
        Story::Donate => {
            let kw = *w.rng.pick(&["DONATE", "Donate", "give", "chip in"]);
            w.inbound(c, &mut t, "text", kw, None, None);
            donate(w, c, &mut t, "keyword");
        }
        Story::Volunteer => {
            let kw = *w.rng.pick(&["VOLUNTEER", "volunteer", "I want to volunteer!", "How can I help out? volunteer"]);
            w.inbound(c, &mut t, "text", kw, None, None);
            volunteer(w, c, &mut t, "keyword");
        }
        Story::Comment => {
            let post = if contact.instagram { "sim_post_103" } else { "sim_fbpost_203" };
            let text = *w.rng.pick(&["PLAN", "Plan please!", "PLAN", "plan", "PLAN!", "Yes PLAN", "plan pls"]);
            let cid = format!("sim_cmt_{}", 5_000_000 + c * 13);
            let public = w.rng.pick(&["Check your messages!", "Just sent it to you.", "On its way to your inbox."]).to_string();
            w.msgs.push(Msg {
                c,
                dir: "in",
                kind: "comment",
                text: text.into(),
                content: None,
                payload: None,
                origin: "contact",
                user: None,
                flow: None,
                node: None,
                run: None,
                bc: None,
                comment: Some(cid.clone()),
                status: "received",
                error: None,
                at: t,
            });
            let r = w.start(c, "comment_to_dm", "comment", t + secs(2), Some(cid.clone()));
            t += secs(3);
            w.enter(r, "n1", t);
            w.ev(r, Some("n1"), "sent", Some(json!({ "public_reply": public })), t);
            t += secs(2);
            w.comments.push((c, cid, post.into(), text.into(), contact.first_seen, Some(public), None, Some(t)));
            w.send(
                r,
                "n2",
                &mut t,
                json!({ "type": "text", "text": "Here's Jane's plan to lower costs for shoreline families:", "quick_replies": [],
                        "buttons": [{ "type": "url", "title": "Read the plan", "url": "https://janedoe.example/plan" }] }),
            );
            if w.rng.chance(0.45) {
                w.ev(r, Some("n2"), "click", Some(json!({ "button": "b1" })), t + secs(30));
            }
            t += secs(2);
            let content = qr(w, r, "n3", "Want short updates from Jane now and then?", &[("q1", "Yes please"), ("q2", "No thanks")]);
            w.send(r, "n3", &mut t, content);
            let roll = w.rng.f();
            if roll < 0.6 {
                w.tap(r, "n3", "q1", "Yes please", &mut t);
                w.enter(r, "n4", t);
                w.tag(c, "updates");
                w.enter(r, "n5", t);
                w.end(r, t, "finished");
            } else if roll < 0.75 {
                w.tap(r, "n3", "q2", "No thanks", &mut t);
                w.enter(r, "n5", t);
                w.end(r, t, "finished");
            } else {
                let until = t + hours(24);
                w.end(r, until, "finished");
            }
            if w.rng.chance(0.25) {
                let mut t2 = t + mins(w.rng.range(5, 300));
                let line = *w.rng.pick(&["This is great, thank you!", "Love this. When's the next town hall?", "Thanks! Sharing with my neighbors."]);
                w.inbound(c, &mut t2, "text", line, None, None);
            }
        }
        Story::Rsvp => {
            let kw = *w.rng.pick(&["RSVP", "rsvp", "EVENT"]);
            w.inbound(c, &mut t, "text", kw, None, None);
            rsvp(w, c, &mut t, "keyword");
        }
        Story::YardSign => {
            let kw = *w.rng.pick(&["SIGN", "yard sign", "Can I get a yard SIGN?"]);
            w.inbound(c, &mut t, "text", kw, None, None);
            let r = w.start(c, "yard_sign", "keyword", t + secs(1), None);
            t += secs(3);
            w.send(r, "n1", &mut t, txt("We'd love to put a sign in your yard! What's the street address?"));
            if w.rng.chance(0.12) {
                let until = t + hours(24);
                if until > w.cx.now {
                    w.wait(r, "reply", until);
                } else {
                    w.end(r, until, "timed out");
                }
                return;
            }
            let addr = format!("{} {}", w.rng.range(10, 900), w.rng.pick(crate::names::STREETS));
            w.typed(r, "n1", &addr, &mut t);
            w.ev(r, Some("n1"), "input_ok", Some(json!({ "save_to": "address" })), t);
            w.field(c, "address", json!(addr));
            t += secs(2);
            w.send(r, "n2", &mut t, txt("And the ZIP code?"));
            let zip = contact.zip.clone().unwrap_or_else(|| "06405".into());
            w.typed(r, "n2", &zip, &mut t);
            w.ev(r, Some("n2"), "input_ok", Some(json!({ "save_to": "zip" })), t);
            w.field(c, "zip", json!(zip));
            w.enter(r, "n3", t);
            w.tag(c, "yard sign");
            w.tasks.push((format!("Drop off a yard sign for {}", contact.name), Some(c), t));
            t += secs(2);
            w.send(r, "n4", &mut t, txt("Thank you! A volunteer will drop it off within a week."));
            w.enter(r, "n5", t);
            w.end(r, t, "finished");
            if w.rng.chance(0.3) {
                let mut t2 = t + days(w.rng.range(2, 6)) + hours(3);
                w.inbound(c, &mut t2, "text", "The sign looks great, thank you!", None, None);
            }
        }
        Story::StoryMention => {
            w.inbound(c, &mut t, "story_mention", "Mentioned you in their story", None, None);
            let r = w.start(c, "story_mention", "story_mention", t + secs(1), None);
            t += secs(4);
            let text = w.fill(c, "Thank you for sharing, {{first_name}}! It really helps.");
            w.send(r, "n1", &mut t, txt(&text));
            w.enter(r, "n2", t);
            w.tag(c, "story sharer");
            w.enter(r, "n3", t);
            w.end(r, t, "finished");
        }
        Story::Question => {
            let q = w.rng.range(0, QUESTIONS.len() as i64) as usize;
            let q = if contact.needs_human { 5 + (c % 5) } else { q };
            let (question, answer, known) = QUESTIONS[q];
            w.inbound(c, &mut t, "text", question, None, None);
            let r = w.start(c, "questions", "default_reply", t + secs(1), None);
            t += secs(5);
            w.enter(r, "n1", t);
            if known {
                w.ai(Some(r), c, answer, &mut t);
                w.enter(r, "n2", t);
                w.end(r, t + secs(1), "finished");
                if w.rng.chance(0.4) {
                    let mut t2 = t + mins(w.rng.range(1, 30));
                    w.inbound(c, &mut t2, "text", "Thank you!", None, None);
                }
            } else {
                w.enter(r, "n3", t);
                w.ev(r, Some("n3"), "handoff", None, t);
                let ho = "Good question. A teammate will get back to you here.";
                w.send(r, "n3", &mut t, txt(ho));
                w.end(r, t, "handed to the team");
                let cid = w.c(c).id.clone();
                w.ai_rows.push((t, "dm_reply", Some(c), Some(cid)));
                if contact.needs_human {
                    if let Some(a) = &contact.assigned_to {
                        let note_t = t + mins(w.rng.range(5, 40));
                        w.note(c, a, "I'll take this one.", note_t);
                    }
                    return;
                }
                let staff = [w.cx.people.staff.id.clone(), w.cx.people.digital.id.clone(), w.cx.people.admin.id.clone()];
                let who = staff[c % 3].clone();
                let mut t2 = t + mins(w.rng.range(20, 400));
                let reply = HUMAN_REPLIES[q - 5];
                w.agent(c, &who, reply, &mut t2);
                let mut t3 = t2 + mins(w.rng.range(3, 120));
                w.inbound(c, &mut t3, "text", "Thank you so much!", None, None);
                if c % 4 == 0 {
                    let mut t4 = t3 + mins(w.rng.range(2, 30));
                    w.agent(c, &who, "Any time! Let us know if anything else comes up.", &mut t4);
                }
            }
        }
    }
    // Some people come back weeks later and chat with a teammate.
    if c % 9 == 4 && !contact.needs_human {
        let mut t2 = t + days(w.rng.range(3, 40)) + hours(w.rng.range(0, 8));
        if t2 < w.cx.now {
            let who = [w.cx.people.staff.id.clone(), w.cx.people.field.id.clone()][c % 2].clone();
            let lines: &[(&str, bool)] = &[
                ("Hi again! Is there a canvass this weekend?", false),
                ("Yes! Saturday at 10 from the Branford office. Can we count you in?", true),
                ("Count me in. Can I bring my daughter?", false),
                ("Of course, the more the merrier. See you Saturday!", true),
            ];
            for (line, ours) in lines {
                if *ours {
                    t2 += mins(w.rng.range(10, 120));
                    w.agent(c, &who, line, &mut t2);
                } else {
                    t2 += mins(w.rng.range(1, 60));
                    w.inbound(c, &mut t2, "text", line, None, None);
                }
            }
            w.note(c, &who, "Added them to Saturday's canvass list.", t2 + mins(5));
        }
    }
}

fn welcome_content(w: &mut W, r: usize, c: usize) -> Value {
    let text = w.fill(c, "Hi {{first_name}}! Thanks for reaching out to the Jane Doe for State Senate team. What can we help with?");
    qr(w, r, "n1", &text, &[("q1", "Volunteer"), ("q2", "Donate"), ("q3", "Events"), ("q4", "Ask a question")])
}

fn qr(w: &W, r: usize, node: &str, text: &str, options: &[(&str, &str)]) -> Value {
    let run = &w.runs[r].id;
    json!({
        "type": "text", "text": text, "buttons": [],
        "quick_replies": options.iter().map(|(id, title)| json!({ "title": title, "payload": format!("flow:{run}:{node}:{id}") })).collect::<Vec<_>>(),
    })
}

fn donate(w: &mut W, c: usize, t: &mut Dt, kind: &'static str) {
    let r = w.start(c, "donate", kind, *t + secs(1), None);
    *t += secs(3);
    let l25 = w.donate_link(r, Some(2500), *t);
    let l50 = w.donate_link(r, Some(5000), *t);
    let lother = w.donate_link(r, None, *t);
    let short = |w: &W, l: usize| format!("https://hq.janedoe.example/l/{}", w.links[l].code);
    let text = w.fill(c, "Thank you for wanting to chip in, {{first_name}}! Every gift goes straight to reaching voters across the shoreline.");
    let content = json!({
        "type": "text", "text": text, "quick_replies": [],
        "buttons": [
            { "type": "url", "title": "Give $25", "url": short(w, l25) },
            { "type": "url", "title": "Give $50", "url": short(w, l50) },
            { "type": "url", "title": "Another amount", "url": short(w, lother) }
        ]
    });
    w.send(r, "n1", t, content);
    let gift = w.c(c).gift;
    let clicked = gift.is_some() || w.rng.chance(0.45);
    if clicked {
        let which = match gift.map(|g| w.cx.gifts[g].amount_cents) {
            Some(2500) => l25,
            Some(5000) => l50,
            Some(_) => lother,
            None => *w.rng.pick(&[l25, l50, lother]),
        };
        let at = *t + secs(w.rng.range(20, 200));
        if at <= w.cx.now {
            w.links[which].clicks.push(at);
            w.ev(r, Some("n1"), "click", Some(json!({ "button": "donate" })), at);
        }
        if let Some(g) = gift {
            w.attributions.push((g, which, c));
            let paid = w.cx.gifts[g].paid_at;
            w.ev(r, Some("n1"), "goal", Some(json!({ "name": "Gave", "amount_cents": w.cx.gifts[g].amount_cents })), paid);
        }
    }
    let next = *t + hours(24);
    if next > w.cx.now {
        w.wait(r, "delay", next);
        return;
    }
    let mut t2 = next;
    w.enter(r, "n2", t2);
    w.ev(r, Some("n2"), "branch", Some(json!({ "result": gift.is_some() })), t2);
    if gift.is_some() {
        let text = w.fill(c, "We got your gift. Thank you, {{first_name}}! Jane will be thrilled.");
        w.send(r, "n3", &mut t2, txt(&text));
        w.enter(r, "n5", t2);
        w.tag(c, "donor");
        w.enter(r, "n6", t2);
        w.end(r, t2, "finished");
        let mut t3 = t2 + hours(1);
        if t3 <= w.cx.now && w.c(c).first_seen > w.cx.now - days(200) {
            w.seq_subs.push((1, c, 1, if t3 < w.cx.now - days(30) { "done" } else { "active" }, t3 - hours(1), (t3 > w.cx.now - days(30)).then(|| t3 + days(14))));
            let s = txt("A personal note from Jane: thank you for your gift. It means the world to this campaign.");
            push_sequence(w, c, &mut t3, s);
            if w.rng.chance(0.5) {
                let mut t4 = t3 + mins(w.rng.range(5, 200));
                w.inbound(c, &mut t4, "text", "Happy to help! Go Jane!", None, None);
            }
        }
    } else {
        w.send(r, "n4", &mut t2, txt("No pressure at all! If you would rather help another way, just reply VOLUNTEER."));
        w.enter(r, "n6", t2);
        w.end(r, t2, "finished");
    }
}

fn push_sequence(w: &mut W, c: usize, t: &mut Dt, content: Value) {
    if *t > w.cx.now {
        return;
    }
    let status = w.status_for(*t);
    w.msgs.push(Msg {
        c,
        dir: "out",
        kind: "text",
        text: content["text"].as_str().unwrap_or("").to_string(),
        content: Some(content),
        payload: None,
        origin: "sequence",
        user: None,
        flow: None,
        node: None,
        run: None,
        bc: None,
        comment: None,
        status,
        error: None,
        at: *t,
    });
}

fn volunteer(w: &mut W, c: usize, t: &mut Dt, kind: &'static str) {
    let r = w.start(c, "volunteer", kind, *t + secs(1), None);
    *t += secs(3);
    w.send(r, "n1", t, txt("Amazing, thank you! Three quick questions and you're in."));
    *t += secs(2);
    w.send(r, "n2", t, txt("What's the best email for you?"));
    if w.rng.chance(0.15) {
        let until = *t + hours(24);
        if until > w.cx.now {
            w.wait(r, "reply", until);
        } else {
            w.end(r, until, "timed out");
        }
        return;
    }
    let contact = w.c(c).clone();
    let email = contact
        .email
        .clone()
        .unwrap_or_else(|| crate::names::email(&contact.first, contact.name.split(' ').nth(1).unwrap_or("x"), c, "example.com"));
    if w.rng.chance(0.12) {
        let bad = email.replace('@', " at ");
        w.typed(r, "n2", &bad, t);
        w.ev(r, Some("n2"), "input_bad", Some(json!({ "validate": "email" })), *t);
        *t += secs(2);
        w.send(r, "n2", t, txt("That doesn't look like an email address. Could you try again?"));
    }
    w.typed(r, "n2", &email, t);
    w.ev(r, Some("n2"), "input_ok", Some(json!({ "save_to": "email" })), *t);
    w.field(c, "email", json!(email));
    *t += secs(2);
    w.send(r, "n3", t, txt("And your ZIP code?"));
    let zip = contact.zip.clone().unwrap_or_else(|| "06437".into());
    w.typed(r, "n3", &zip, t);
    w.ev(r, Some("n3"), "input_ok", Some(json!({ "save_to": "zip" })), *t);
    w.field(c, "zip", json!(zip));
    *t += secs(2);
    let choices = ["Door knocking", "Phone banking", "Host an event", "Social media"];
    let content = json!({
        "type": "text", "text": "What would you like to help with?", "buttons": [],
        "quick_replies": choices.iter().map(|s| json!({ "title": s, "payload": s })).collect::<Vec<_>>(),
    });
    w.send(r, "n4", t, content);
    if w.rng.chance(0.1) {
        let until = *t + hours(24);
        if until > w.cx.now {
            w.wait(r, "reply", until);
        } else {
            w.end(r, until, "timed out");
        }
        return;
    }
    let choice = *w.rng.pick(&choices);
    w.typed(r, "n4", choice, t);
    w.ev(r, Some("n4"), "input_ok", Some(json!({ "save_to": "volunteer_interest" })), *t);
    w.field(c, "volunteer_interest", json!(choice));
    w.enter(r, "n5", *t);
    w.tag(c, "volunteer");
    w.tasks.push((format!("Call new volunteer {}", contact.name), Some(c), *t));
    *t += secs(2);
    w.send(r, "n6", t, txt("You're in! Avery, our field director, will reach out this week. Our next canvass is Saturday at 10 from the Branford office."));
    w.enter(r, "n7", *t);
    w.end(r, *t, "finished");
    // The welcome sequence: the first step goes out two hours later, inside the 24 hour window.
    let mut t2 = *t + hours(2);
    let step = if t2 < w.cx.now - days(7) { 3 } else if t2 < w.cx.now - days(2) { 2 } else { 1 };
    let status = if step == 3 { "done" } else { "active" };
    let next = (step < 3).then(|| *t + hours(if step == 1 { 48 } else { 168 }));
    w.seq_subs.push((0, c, step, status, *t, next));
    push_sequence(w, c, &mut t2, txt("Here is a five-minute video on how door knocking works: https://janedoe.example/training"));
}

fn rsvp(w: &mut W, c: usize, t: &mut Dt, kind: &'static str) {
    let r = w.start(c, "event_rsvp", kind, *t + secs(1), None);
    *t += secs(3);
    let content = qr(w, r, "n1", "Jane would love to see you! Our next event is the end-of-year toast in Madison. Can you make it?", &[("q1", "I'll be there"), ("q2", "Maybe"), ("q3", "Can't make it")]);
    w.send(r, "n1", t, content);
    match w.rng.weighted(&[0.55, 0.2, 0.15, 0.1]) {
        0 => {
            w.tap(r, "n1", "q1", "I'll be there", t);
            w.enter(r, "n2", *t);
            w.tag(c, "event rsvp");
            w.field(c, "rsvp_event", json!("End-of-year toast"));
            *t += secs(2);
            w.send(r, "n3", t, txt("Wonderful! We'll send the address the day before."));
            w.enter(r, "n6", *t);
            let remind = *t + hours(24);
            if remind > w.cx.now {
                w.wait(r, "delay", remind);
            } else {
                let mut t2 = remind;
                w.send(r, "n8", &mut t2, txt("See you tomorrow at 6 pm at Bayview Hall in Madison!"));
                w.enter(r, "n7", t2);
                w.end(r, t2, "finished");
            }
        }
        1 => {
            w.tap(r, "n1", "q2", "Maybe", t);
            *t += secs(2);
            w.send(r, "n4", t, txt("No problem, we'll send you a reminder."));
            w.enter(r, "n6", *t);
            let remind = *t + hours(24);
            if remind > w.cx.now {
                w.wait(r, "delay", remind);
            } else {
                let mut t2 = remind;
                w.send(r, "n8", &mut t2, txt("See you tomorrow at 6 pm at Bayview Hall in Madison!"));
                w.enter(r, "n7", t2);
                w.end(r, t2, "finished");
            }
        }
        2 => {
            w.tap(r, "n1", "q3", "Can't make it", t);
            *t += secs(2);
            w.send(r, "n5", t, txt("Thanks anyway! We'll let you know about the next one."));
            w.enter(r, "n7", *t);
            w.end(r, *t, "finished");
        }
        _ => {
            let until = *t + hours(48);
            if until > w.cx.now {
                w.wait(r, "choice", until);
            } else {
                w.enter(r, "n7", until);
                w.end(r, until, "timed out");
            }
        }
    }
}

/// Comments from people who never messaged (cheers, questions, a bit of spam).
fn extra_comments(w: &mut W) {
    let lines = [
        "Go Jane!",
        "Proud to support you!",
        "When is the next town hall?",
        "This is exactly what our town needs.",
        "Saw you at the farmers market, great conversation.",
        "Will you be in Durham soon?",
        "Thank you for standing up for our schools.",
        "Shared with my book club!",
        "Click here for free followers spam",
    ];
    let mut k = 0;
    for (is_ig, post, _, _, ago) in crate::messaging::POSTS {
        let n = if *post == "sim_post_103" { 30 } else { 9 };
        for _ in 0..n {
            let at = w.cx.now - days(*ago) + hours(w.rng.range(1, 70));
            if at > w.cx.now {
                continue;
            }
            k += 1;
            let text = if *post == "sim_post_103" && w.rng.chance(0.5) { "Love this" } else { lines[k % lines.len()] };
            let from = format!("sim_user_{}", 880_000 + k * 3);
            let _ = is_ig;
            w.comments.push((usize::MAX, format!("sim_cmt_x{}", 7_000_000 + k), post.to_string(), text.to_string(), at, None, Some(from), None));
        }
    }
}

struct Bc {
    id: String,
    name: &'static str,
    channel: Option<String>,
    audience: Value,
    content: Value,
    status: &'static str,
    scheduled: Option<Dt>,
    started: Option<Dt>,
    finished: Option<Dt>,
    approval_id: Option<String>,
    refcode: Option<&'static str>,
    stats: Value,
    by: String,
    created: Dt,
    recipients: Vec<(usize, &'static str, Option<String>, Option<Dt>)>,
}

/// Three broadcasts: one sent (inside Meta's 24 hour window for most people), one waiting for the candidate's yes, one
/// scheduled for Saturday.
fn broadcasts(w: &mut W) -> Vec<Bc> {
    let cx = w.cx;
    let mut out = Vec::new();
    // 1. Sent the evening after the PLAN reel took off.
    let sent_at = cx.now - days(11) + hours(31);
    let last_dm = |w: &W, c: usize, before: Dt| -> Option<Dt> {
        w.msgs
            .iter()
            .filter(|m| m.c == c && m.dir == "in" && m.kind != "comment" && m.at <= before)
            .map(|m| m.at)
            .max()
    };
    let id1 = sid(&mut w.rng, "brd", sent_at - hours(3));
    out.push(Bc {
        id: id1,
        name: "Town hall invite for PLAN commenters",
        channel: Some(cx.channel_ig.clone()),
        audience: rules("all", &[("tag", "has", json!("from comment")), ("opted_out", "is", json!(false))]),
        content: json!({ "type": "text", "text": "Thanks for asking for the plan! Jane is holding a town hall on costs Thursday at 7 in Madison. Want to come?",
                         "quick_replies": [{ "title": "I'll come", "payload": "bc:townhall:yes" }, { "title": "Maybe", "payload": "bc:townhall:maybe" }], "buttons": [] }),
        status: "sent",
        scheduled: Some(sent_at),
        started: Some(sent_at),
        finished: Some(sent_at + mins(4)),
        approval_id: None,
        refcode: None,
        stats: json!({}),
        by: cx.people.digital.id.clone(),
        created: sent_at - hours(3),
        recipients: Vec::new(),
    });
    let (mut sent, mut blocked, mut replied, mut read) = (0, 0, 0, 0);
    let mut recips = Vec::new();
    for (c, contact) in cx.contacts.iter().enumerate() {
        if !(contact.tags.contains(&"from comment")) || contact.first_seen > sent_at || contact.opt_out {
            continue;
        }
        let ok = last_dm(w, c, sent_at).map(|t| sent_at - t < hours(24)).unwrap_or(false);
        let at = sent_at + secs(sent as i64 * 3 + blocked as i64);
        if ok {
            sent += 1;
            let status = w.status_for(at);
            if status == "read" {
                read += 1;
            }
            let content = out[0].content.clone();
            w.msgs.push(Msg {
                c,
                dir: "out",
                kind: "text",
                text: content["text"].as_str().unwrap_or("").into(),
                content: Some(content),
                payload: None,
                origin: "broadcast",
                user: None,
                flow: None,
                node: None,
                run: None,
                bc: Some(0),
                comment: None,
                status,
                error: None,
                at,
            });
            recips.push((c, "sent", None, Some(at)));
            if w.rng.chance(0.35) {
                replied += 1;
                let mut t = at + mins(w.rng.range(2, 180));
                let (title, payload) = if w.rng.chance(0.7) { ("I'll come", "bc:townhall:yes") } else { ("Maybe", "bc:townhall:maybe") };
                w.inbound(c, &mut t, "quick_reply", title, Some(payload.into()), None);
                if let Some(last) = w.msgs.last_mut() {
                    last.bc = Some(0);
                }
            }
        } else {
            blocked += 1;
            recips.push((
                c,
                "blocked",
                Some("Outside Meta's 24 hour window: they last wrote more than a day before the broadcast.".to_string()),
                Some(at),
            ));
        }
    }
    out[0].stats = json!({ "audience": sent + blocked, "eligible": sent, "sent": sent, "blocked": blocked, "failed": 0,
                           "delivered": sent, "read": read, "clicked": 0, "replied": replied, "raised_cents": 0 });
    out[0].recipients = recips;

    // 2. Year-end match: drafted, waiting for Jane's yes.
    let created = cx.now - hours(20);
    let id2 = sid(&mut w.rng, "brd", created);
    let code = w.rng.code();
    let link_id = sid(&mut w.rng, "lnk", created);
    let url = hq_core::links::donate_url(&cx.form_url, Some("ig_dm_yearend"), Some(&format!("hq_{code}")), None, false)
        .unwrap_or_else(|_| cx.form_url.clone());
    w.links.push(Link {
        id: link_id,
        code: code.clone(),
        url,
        kind: "donate",
        label: "Year-end match broadcast".into(),
        refcode: Some("ig_dm_yearend".into()),
        source_type: "broadcast",
        source_id: id2.clone(),
        node: None,
        contact: None,
        clicks: Vec::new(),
        created,
    });
    let audience2 = rules("all", &[("tag", "has", json!("donor")), ("can_message_now", "is", json!(true)), ("opted_out", "is", json!(false))]);
    let recips2: Vec<_> = cx
        .contacts
        .iter()
        .enumerate()
        .filter(|(c, k)| (k.donor.is_some() || w.extra_tags[*c].contains(&"donor")) && !k.opt_out)
        .take(60)
        .map(|(c, _)| (c, "pending", None, None))
        .collect();
    out.push(Bc {
        id: id2,
        name: "Year-end match: double your gift",
        channel: Some(cx.channel_ig.clone()),
        audience: audience2,
        content: json!({ "type": "card", "card": {
            "title": "Every gift doubled until December 31",
            "subtitle": "A group of supporters will match every gift, up to $10,000.",
            "image_url": null,
            "buttons": [{ "type": "url", "title": "Double my gift", "url": format!("https://hq.janedoe.example/l/{code}") }]
        } }),
        status: "needs_approval",
        scheduled: Some(cx.now + hours(20)),
        started: None,
        finished: None,
        approval_id: None,
        refcode: Some("ig_dm_yearend"),
        stats: json!({ "audience": recips2.len(), "eligible": 0, "sent": 0, "blocked": 0, "failed": 0, "delivered": 0, "read": 0, "clicked": 0, "replied": 0, "raised_cents": 0 }),
        by: cx.people.digital.id.clone(),
        created,
        recipients: recips2,
    });

    // 3. Saturday canvass reminder for volunteers, scheduled.
    let mut sat = cx.today + days(1);
    while sat.weekday() != Weekday::Sat {
        sat = sat.succ_opt().unwrap_or(sat);
    }
    let when = at_local(sat, 8, 0, cx.tz);
    let created = cx.now - days(1);
    let id3 = sid(&mut w.rng, "brd", created);
    let recips3: Vec<_> = cx
        .contacts
        .iter()
        .enumerate()
        .filter(|(c, k)| (k.tags.contains(&"volunteer") || w.extra_tags[*c].contains(&"volunteer")) && !k.opt_out)
        .map(|(c, _)| (c, "pending", None, None))
        .collect();
    out.push(Bc {
        id: id3,
        name: "Saturday canvass reminder",
        channel: None,
        audience: rules("all", &[("tag", "has", json!("volunteer")), ("can_message_now", "is", json!(true))]),
        content: txt("Canvass today at 10 from the Branford office! Coffee and clipboards are ready. Reply HERE when you arrive."),
        status: "scheduled",
        scheduled: Some(when),
        started: None,
        finished: None,
        approval_id: None,
        refcode: None,
        stats: json!({ "audience": recips3.len(), "eligible": 0, "sent": 0, "blocked": 0, "failed": 0, "delivered": 0, "read": 0, "clicked": 0, "replied": 0, "raised_cents": 0 }),
        by: cx.people.field.id.clone(),
        created,
        recipients: recips3,
    });
    out
}

/// Growth tools, each wrapping a trigger or a link.
fn growth(tx: &Transaction, w: &mut W) -> Result<()> {
    let cx = w.cx;
    let created = cx.now - days(200);
    let qr_code = w.rng.code();
    let qr_id = sid(&mut w.rng, "lnk", created);
    let welcome = w.flow_idx("welcome");
    let mut clicks = Vec::new();
    for _ in 0..64 {
        let at = cx.now - days(w.rng.range(1, 190)) - hours(w.rng.range(0, 10));
        clicks.push(at);
    }
    clicks.sort();
    w.links.push(Link {
        id: qr_id.clone(),
        code: qr_code,
        url: "https://ig.me/m/janedoe.sample?ref=doors".into(),
        kind: "generic",
        label: "QR code on door hangers".into(),
        refcode: Some("door_qr".into()),
        source_type: "growth",
        source_id: String::new(),
        node: None,
        contact: None,
        clicks,
        created,
    });
    let bio_code = w.rng.code();
    let bio_id = sid(&mut w.rng, "lnk", created);
    let mut bio_clicks: Vec<Dt> = (0..120).map(|_| cx.now - days(w.rng.range(0, 240)) - hours(w.rng.range(0, 20))).collect();
    bio_clicks.sort();
    w.links.push(Link {
        id: bio_id.clone(),
        code: bio_code,
        url: format!("{}?refcode=ig_bio", cx.form_url),
        kind: "generic",
        label: "Link in bio page".into(),
        refcode: Some("ig_bio".into()),
        source_type: "growth",
        source_id: String::new(),
        node: None,
        contact: None,
        clicks: bio_clicks,
        created,
    });
    let ev_code = w.rng.code();
    let ev_id = sid(&mut w.rng, "lnk", cx.now - days(30));
    w.links.push(Link {
        id: ev_id.clone(),
        code: ev_code,
        url: "https://m.me/janedoesample?ref=event".into(),
        kind: "generic",
        label: "Event sign-up link".into(),
        refcode: None,
        source_type: "growth",
        source_id: String::new(),
        node: None,
        contact: None,
        clicks: vec![cx.now - days(3), cx.now - days(2), cx.now - hours(30), cx.now - hours(5)],
        created: cx.now - days(30),
    });
    let trig = |w: &W, key: &str, kind: &str| -> (String, Option<String>) {
        let f = w.flow_idx(key);
        (w.flows[f].id.clone(), w.trigger(f, kind))
    };
    let (f_c2d, t_c2d) = trig(w, "comment_to_dm", "comment");
    let (f_wel, t_ref) = trig(w, "welcome", "ref_link");
    let (_, t_wel) = trig(w, "welcome", "welcome");
    let (f_ev, t_ev) = trig(w, "event_rsvp", "ref_link");
    let (f_don, t_kw) = trig(w, "donate", "keyword");
    let (_, t_ice) = trig(w, "donate", "ice_breaker");
    let _ = welcome;
    let tools: Vec<(&str, String, Option<String>, Option<String>, Option<String>, Option<String>, Value, Dt)> = vec![
        (
            "comment_to_dm",
            "Comment PLAN on the cost-of-living reel".into(),
            Some(cx.channel_ig.clone()),
            Some(f_c2d),
            t_c2d,
            None,
            json!({ "post_external_id": "sim_post_103", "keywords": ["PLAN"], "public_replies": ["Check your messages!", "Just sent it to you.", "On its way to your inbox."] }),
            cx.now - days(12),
        ),
        (
            "qr_code",
            "Door hanger QR code".into(),
            Some(cx.channel_ig.clone()),
            Some(f_wel.clone()),
            t_ref,
            Some(qr_id.clone()),
            json!({ "ref": "doors", "label": "Scan to message Jane's team", "size": 600 }),
            created,
        ),
        (
            "ref_link",
            "Event sign-up link".into(),
            Some(cx.channel_fb.clone()),
            Some(f_ev),
            t_ev,
            Some(ev_id.clone()),
            json!({ "ref": "event" }),
            cx.now - days(30),
        ),
        (
            "keyword",
            "DONATE keyword".into(),
            None,
            Some(f_don.clone()),
            t_kw,
            None,
            json!({ "keywords": ["DONATE", "GIVE", "CHIP IN"] }),
            cx.now - days(259),
        ),
        (
            "bio_page",
            "Link in bio page".into(),
            Some(cx.channel_ig.clone()),
            None,
            None,
            Some(bio_id.clone()),
            json!({ "title": "Jane Doe for State Senate", "links": [
                { "label": "Donate", "url": format!("{}?refcode=ig_bio", cx.form_url) },
                { "label": "Volunteer", "url": "https://ig.me/m/janedoe.sample?ref=volunteer" },
                { "label": "Events", "url": "https://janedoe.example/events" },
                { "label": "Read the plan", "url": "https://janedoe.example/plan" }
            ] }),
            created,
        ),
        (
            "ice_breakers",
            "Questions people can tap".into(),
            Some(cx.channel_ig.clone()),
            Some(f_don),
            t_ice,
            None,
            json!({ "questions": ["How can I donate?", "How can I volunteer?", "When is the next event?", "Where does Jane stand on schools?"] }),
            cx.now - days(240),
        ),
        (
            "welcome",
            "Welcome message".into(),
            None,
            Some(f_wel),
            t_wel,
            None,
            json!({}),
            cx.now - days(262),
        ),
    ];
    for (kind, name, ch, flow, trigger, link, cfg, at) in tools {
        let id = sid(&mut w.rng, "grt", at);
        if let Some(l) = link.as_ref() {
            if let Some(x) = w.links.iter_mut().find(|x| &x.id == l) {
                x.source_id = id.clone();
            }
        }
        ins(
            tx,
            "gr_tools",
            &[
                ("id", &id),
                ("kind", &kind),
                ("name", &name),
                ("channel_id", &ch),
                ("flow_id", &flow),
                ("trigger_id", &trigger),
                ("link_id", &link),
                ("config_json", &js(&cfg)),
                ("enabled", &true),
                ("created_by", &cx.people.digital.id),
                ("created_at", &ts(at)),
                ("updated_at", &ts(at + days(2))),
            ],
        )?;
    }
    // Raw deliveries from the simulator, for Settings, Data.
    for k in 0..6 {
        let at = cx.now - mins(17 * (k + 1));
        ins(
            tx,
            "msg_webhook_events",
            &[
                ("id", &sid(&mut w.rng, "mwe", at)),
                ("received_at", &ts(at)),
                ("source", &"instagram"),
                ("payload", &js(&json!({ "sample": true, "object": "instagram", "entry": [{ "id": "sim_ig_account", "time": at.timestamp() }] }))),
                ("status", &"done"),
            ],
        )?;
    }
    Ok(())
}
