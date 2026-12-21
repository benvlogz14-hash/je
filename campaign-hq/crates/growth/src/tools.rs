//! Growth tools: friendly wrappers that own a flow, its trigger and a tracked link.
//!
//! Each kind is turned into a plan (what to store, which flows and triggers it owns, which links it needs), and the
//! plan is written in one transaction: `flow_flows` (live, `published_json` = the graph), `flow_triggers`, `links`,
//! `gr_tools`. A tool made here records the flows it owns in `config._flows`; a tool that points at someone else's
//! flow (the sample data does this) keeps that flow untouched and only its trigger settings change.

use hq_core::prelude::*;

pub const KINDS: &[&str] = &["comment_to_dm", "story_reply", "ref_link", "qr_code", "bio_page", "keyword", "ice_breakers", "menu", "welcome"];

#[derive(Clone, Debug, Deserialize, Serialize, Default)]
pub struct ButtonCfg {
    /// `donate`, `url` or `none`
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub amount_cents: Option<i64>,
}

#[derive(Clone, Debug, Deserialize, Serialize, Default)]
pub struct Message {
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub button: Option<ButtonCfg>,
}

fn check_message(m: &Message, what: &str) -> Result<Message> {
    let text = m.text.trim().to_string();
    if text.is_empty() {
        return Err(invalid(format!("Please write the {what}.")));
    }
    if text.chars().count() > 1000 {
        return Err(invalid(format!("Please keep the {what} under 1,000 characters.")));
    }
    let button = match &m.button {
        Some(b) if b.kind == "donate" || b.kind == "url" => {
            let title = b.title.trim().to_string();
            if title.is_empty() {
                return Err(invalid("Please give the button a label."));
            }
            if title.chars().count() > 20 {
                return Err(invalid("Please keep button labels to 20 characters."));
            }
            let url = b.url.trim().to_string();
            if b.kind == "url" && !(url.starts_with("https://") || url.starts_with("http://")) {
                return Err(invalid("A link button needs a full web address, starting with https://."));
            }
            if let Some(a) = b.amount_cents {
                if !(100..=330_000).contains(&a) {
                    return Err(invalid("A suggested amount must be between $1 and $3,300."));
                }
            }
            Some(ButtonCfg { kind: b.kind.clone(), title, url, amount_cents: b.amount_cents })
        }
        _ => None,
    };
    Ok(Message { text, button })
}

/// The flow a message becomes: one message step, with its button.
pub fn graph(title: &str, m: &Message) -> Value {
    let buttons: Vec<Value> = m
        .button
        .iter()
        .map(|b| {
            json!({
                "id": "b1", "title": b.title,
                "action": if b.kind == "donate" { "donate" } else { "url" },
                "url": if b.kind == "donate" { Value::Null } else { json!(b.url) },
                "amount_cents": b.amount_cents, "recurring": false, "next": null
            })
        })
        .collect();
    json!({
        "version": 1, "start": "n1",
        "nodes": [{
            "id": "n1", "type": "message", "x": 120, "y": 120, "title": title,
            "data": { "parts": [{ "kind": "text", "text": m.text }], "buttons": buttons, "quick_replies": [], "next": null }
        }]
    })
}

fn clean_words(v: &Value, max: usize) -> Result<Vec<String>> {
    let mut out: Vec<String> = Vec::new();
    let list: Vec<String> = match v {
        Value::Array(a) => a.iter().filter_map(|x| x.as_str().map(String::from)).collect(),
        Value::String(s) => s.split(',').map(String::from).collect(),
        _ => vec![],
    };
    for w in list {
        let t = w.trim().to_string();
        if t.is_empty() {
            continue;
        }
        if t.chars().count() > 40 {
            return Err(invalid("Please keep each word under 40 characters."));
        }
        if !out.iter().any(|o| o.eq_ignore_ascii_case(&t)) {
            out.push(t);
        }
    }
    if out.len() > max {
        return Err(invalid(format!("Please use up to {max} words.")));
    }
    Ok(out)
}

fn clean_ref(s: &str) -> Result<String> {
    let t = s.trim().to_lowercase();
    if t.is_empty() || t.len() > 40 || !t.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_' || b == b'-') {
        return Err(invalid("The link word may use lower-case letters, numbers, dashes and underscores, up to 40 characters."));
    }
    Ok(t)
}

fn clean_slug(s: &str) -> Result<String> {
    let t = s.trim().to_lowercase();
    if t.len() < 3 || t.len() > 40 || !t.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-') || t.starts_with('-') {
        return Err(invalid("The page address may use lower-case letters, numbers and dashes, 3 to 40 characters."));
    }
    Ok(t)
}

/// A connected account, as growth tools need it.
#[derive(Clone, Debug)]
pub struct Chan {
    pub id: String,
    pub name: String,
    /// `instagram` or `messenger` (a simulator account says which it stands in for)
    pub platform: String,
    pub username: Option<String>,
    pub external_id: Option<String>,
}

pub fn load_channel(c: &Connection, id: &str) -> Result<Option<Chan>> {
    let row: Option<(String, String, String, Option<String>, Option<String>, String)> = c
        .query_row(
            "SELECT id, kind, name, username, external_id, config_json FROM msg_channels WHERE id = ?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)),
        )
        .optional()?;
    Ok(row.map(|(id, kind, name, username, external_id, cfg)| {
        let cfg: Value = serde_json::from_str(&cfg).unwrap_or_default();
        let platform = match kind.as_str() {
            "instagram" | "messenger" => kind,
            _ => cfg["platform"].as_str().filter(|p| *p == "messenger").map(|_| "messenger").unwrap_or("instagram").to_string(),
        };
        Chan { id, name, platform, username: username.map(|u| u.trim_start_matches('@').to_string()), external_id }
    }))
}

/// The ig.me or m.me address that opens a chat with this account and passes `ref`.
pub fn ref_url(ch: &Chan, r: &str) -> Result<String> {
    let handle = ch
        .username
        .clone()
        .filter(|u| !u.is_empty())
        .or_else(|| if ch.platform == "messenger" { ch.external_id.clone() } else { None })
        .ok_or_else(|| invalid("This account has no username yet, so a chat link cannot be made for it. Reconnect it on Settings, Connections."))?;
    let safe: String = handle.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '.' || *c == '_').collect();
    Ok(if ch.platform == "messenger" {
        format!("https://m.me/{safe}?ref={r}")
    } else {
        format!("https://ig.me/m/{safe}?ref={r}")
    })
}

/// A flow the tool owns, keyed so an edit finds it again.
#[derive(Clone, Debug)]
pub struct FlowPlan {
    pub key: String,
    pub name: String,
    pub graph: Value,
    pub trigger_kind: &'static str,
    pub trigger_config: Value,
}

#[derive(Clone, Debug)]
pub struct LinkPlan {
    pub key: String,
    pub url: String,
    pub label: String,
    pub donate: bool,
    pub refcode: Option<String>,
}

#[derive(Clone, Debug)]
pub struct Plan {
    pub config: Value,
    pub flows: Vec<FlowPlan>,
    /// `main` is the tool's own link (its QR code); others are bio page buttons (`button:<n>`).
    pub links: Vec<LinkPlan>,
    /// What the page should write to the account through the Channels module (ice breakers, menu).
    pub channel_items: Option<Value>,
}

pub struct Ctx<'a> {
    pub kind: &'a str,
    pub name: &'a str,
    pub chan: Option<&'a Chan>,
    pub cfg: &'a Value,
    pub donate_url: &'a str,
    pub page_url: &'a dyn Fn(&str) -> String,
}

fn refcode_of(cfg: &Value, default: &str) -> Result<Option<String>> {
    match cfg["refcode"].as_str().filter(|s| !s.trim().is_empty()) {
        Some(r) => Ok(Some(links::clean_refcode(r)?)),
        None => Ok(Some(default.to_string())),
    }
}

fn need_chan<'a>(x: &Ctx<'a>) -> Result<&'a Chan> {
    x.chan.ok_or_else(|| invalid("Please pick which account this is for."))
}

/// Turns what the person filled in into what is stored and built.
pub fn plan(x: &Ctx) -> Result<Plan> {
    let cfg = x.cfg;
    let title = x.name;
    let msg = |key: &str, what: &str| -> Result<Message> {
        let m: Message = serde_json::from_value(cfg[key].clone()).unwrap_or_default();
        check_message(&m, what)
    };
    let mut config = json!({});
    let mut flows = Vec::new();
    let mut links_out = Vec::new();
    let mut channel_items = None;
    match x.kind {
        "comment_to_dm" => {
            need_chan(x)?;
            let m = msg("message", "message they get")?;
            let keywords = clean_words(&cfg["keywords"], 20)?;
            let posts: Value = match &cfg["posts"] {
                Value::Array(a) if !a.is_empty() => {
                    let ids: Vec<String> = a.iter().filter_map(|v| v.as_str()).map(|s| s.chars().take(120).collect()).collect();
                    json!(ids)
                }
                _ => match cfg["post_external_id"].as_str() {
                    Some(p) if !p.is_empty() => json!([p]),
                    _ => json!("any"),
                },
            };
            let replies: Vec<String> = clean_words(&cfg["public_replies"], 10)?.into_iter().map(|s| s.chars().take(200).collect()).collect();
            let once = cfg["once_per_person"].as_bool().unwrap_or(true);
            config = json!({ "posts": posts, "keywords": keywords, "public_replies": replies, "once_per_person": once,
                             "message": m, "refcode": refcode_of(cfg, "dm_comment")? });
            flows.push(FlowPlan {
                key: "main".into(),
                name: title.into(),
                graph: graph("Send the message", &m),
                trigger_kind: "comment",
                trigger_config: json!({ "posts": posts, "match": "contains", "keywords": keywords, "exclude": [], "once_per_person": once, "public_replies": replies }),
            });
        }
        "story_reply" => {
            need_chan(x)?;
            let m = msg("message", "message they get")?;
            let keywords = clean_words(&cfg["keywords"], 20)?;
            config = json!({ "keywords": keywords, "message": m, "refcode": refcode_of(cfg, "dm_story")? });
            flows.push(FlowPlan { key: "main".into(), name: title.into(), graph: graph("Answer the story reply", &m), trigger_kind: "story_reply", trigger_config: json!({ "keywords": keywords }) });
        }
        "keyword" => {
            let m = msg("message", "answer")?;
            let keywords = clean_words(&cfg["keywords"], 20)?;
            if keywords.is_empty() {
                return Err(invalid("Please add at least one word people can send."));
            }
            let mode = match cfg["match"].as_str() {
                Some("is") => "is",
                Some("starts_with") => "starts_with",
                _ => "contains",
            };
            config = json!({ "keywords": keywords, "match": mode, "message": m, "refcode": refcode_of(cfg, "dm_keyword")? });
            flows.push(FlowPlan { key: "main".into(), name: title.into(), graph: graph("Answer the keyword", &m), trigger_kind: "keyword", trigger_config: json!({ "match": mode, "keywords": keywords, "exclude": [] }) });
        }
        "welcome" => {
            let m = msg("message", "welcome message")?;
            config = json!({ "message": m, "refcode": refcode_of(cfg, "dm_welcome")? });
            flows.push(FlowPlan { key: "main".into(), name: title.into(), graph: graph("Say hello", &m), trigger_kind: "welcome", trigger_config: json!({}) });
        }
        "ref_link" | "qr_code" => {
            let ch = need_chan(x)?;
            let r = clean_ref(cfg["ref"].as_str().unwrap_or(""))?;
            let m = msg("message", "message they get")?;
            let url = ref_url(ch, &r)?;
            let label = cfg["label"].as_str().map(|s| s.trim().chars().take(80).collect::<String>()).filter(|s| !s.is_empty());
            config = json!({ "ref": r, "message": m, "label": label, "url": url, "refcode": refcode_of(cfg, &format!("dm_{r}"))? });
            flows.push(FlowPlan { key: "main".into(), name: title.into(), graph: graph("Say hello", &m), trigger_kind: "ref_link", trigger_config: json!({ "ref": r }) });
            links_out.push(LinkPlan { key: "main".into(), url, label: title.into(), donate: false, refcode: None });
        }
        "bio_page" => {
            let slug = clean_slug(cfg["slug"].as_str().unwrap_or(""))?;
            let page_title = cfg["title"].as_str().unwrap_or("").trim().chars().take(80).collect::<String>();
            let subtitle = cfg["subtitle"].as_str().unwrap_or("").trim().chars().take(200).collect::<String>();
            let photo = cfg["photo_url"].as_str().unwrap_or("").trim().to_string();
            if !photo.is_empty() && !photo.starts_with("https://") && !photo.starts_with("/files/public/") {
                return Err(invalid("The photo needs a web address starting with https://, or upload one."));
            }
            let mut buttons = Vec::new();
            let list = cfg["buttons"].as_array().cloned().unwrap_or_default();
            if list.is_empty() {
                return Err(invalid("Add at least one button to the page."));
            }
            if list.len() > 8 {
                return Err(invalid("A page can have up to 8 buttons."));
            }
            for (i, b) in list.iter().enumerate() {
                let label = b["label"].as_str().unwrap_or("").trim().chars().take(40).collect::<String>();
                if label.is_empty() {
                    return Err(invalid("Each button needs a label."));
                }
                let kind = match b["kind"].as_str() {
                    Some(k @ ("donate" | "volunteer" | "events" | "message" | "link")) => k,
                    _ => "link",
                };
                let mut url = b["url"].as_str().unwrap_or("").trim().to_string();
                if kind == "message" && url.is_empty() {
                    let ch = need_chan(x)?;
                    url = ref_url(ch, "bio")?;
                }
                let donate = kind == "donate";
                if donate && url.is_empty() {
                    if x.donate_url.is_empty() {
                        return Err(invalid("Add the campaign's ActBlue donate page in Settings, or paste a donate address for this button."));
                    }
                    url = x.donate_url.to_string();
                }
                if !(url.starts_with("https://") || url.starts_with("http://")) {
                    return Err(invalid(format!("The button \"{label}\" needs a full web address, starting with https://.")));
                }
                buttons.push(json!({ "label": label, "kind": kind, "url": url }));
                links_out.push(LinkPlan { key: format!("button:{i}"), url, label: label.clone(), donate, refcode: if donate { Some("bio".into()) } else { None } });
            }
            config = json!({ "slug": slug, "title": page_title, "subtitle": subtitle, "photo_url": photo, "buttons": buttons });
            links_out.insert(0, LinkPlan { key: "main".into(), url: (x.page_url)(&format!("/p/{slug}")), label: title.into(), donate: false, refcode: None });
        }
        "ice_breakers" => {
            need_chan(x)?;
            let list = cfg["questions"].as_array().cloned().unwrap_or_default();
            if list.is_empty() {
                return Err(invalid("Add at least one question people can tap."));
            }
            if list.len() > 4 {
                return Err(invalid("Meta allows up to 4 starter questions."));
            }
            let mut qs = Vec::new();
            let mut items = Vec::new();
            for (i, q) in list.iter().enumerate() {
                let (question, answer) = match q {
                    Value::String(s) => (s.clone(), Message::default()),
                    _ => (q["question"].as_str().unwrap_or("").to_string(), serde_json::from_value(q["answer"].clone()).unwrap_or_default()),
                };
                let question = question.trim().to_string();
                if question.is_empty() {
                    return Err(invalid("Each starter question needs some words."));
                }
                if question.chars().count() > 80 {
                    return Err(invalid("Please keep each starter question under 80 characters."));
                }
                let answer = check_message(&answer, &format!("answer to \"{question}\""))?;
                let payload = format!("ice_breaker:{}", i + 1);
                flows.push(FlowPlan {
                    key: format!("q:{i}"),
                    name: format!("{title}: {question}"),
                    graph: graph("Answer", &answer),
                    trigger_kind: "ice_breaker",
                    trigger_config: json!({ "question": question, "payload": payload }),
                });
                items.push(json!({ "question": question, "payload": payload }));
                qs.push(json!({ "question": question, "answer": answer }));
            }
            config = json!({ "questions": qs, "refcode": refcode_of(cfg, "dm_starter")? });
            channel_items = Some(json!(items));
        }
        "menu" => {
            need_chan(x)?;
            let list = cfg["items"].as_array().cloned().unwrap_or_default();
            if list.is_empty() {
                return Err(invalid("Add at least one menu item."));
            }
            if list.len() > 20 {
                return Err(invalid("A menu can have up to 20 items."));
            }
            let mut out = Vec::new();
            let mut items = Vec::new();
            for (i, it) in list.iter().enumerate() {
                let t = it["title"].as_str().unwrap_or("").trim().to_string();
                if t.is_empty() {
                    return Err(invalid("Each menu item needs a title."));
                }
                if t.chars().count() > 30 {
                    return Err(invalid("Please keep menu titles under 30 characters."));
                }
                let url = it["url"].as_str().unwrap_or("").trim().to_string();
                if !url.is_empty() {
                    if !(url.starts_with("https://") || url.starts_with("http://")) {
                        return Err(invalid("A menu link must start with https://"));
                    }
                    out.push(json!({ "title": t, "url": url }));
                    items.push(json!({ "title": t, "url": url }));
                } else {
                    let answer: Message = serde_json::from_value(it["answer"].clone()).unwrap_or_default();
                    let answer = check_message(&answer, &format!("answer to \"{t}\""))?;
                    let payload = format!("menu:{}", i + 1);
                    flows.push(FlowPlan { key: format!("m:{i}"), name: format!("{title}: {t}"), graph: graph("Answer", &answer), trigger_kind: "menu", trigger_config: json!({ "title": t, "payload": payload }) });
                    out.push(json!({ "title": t, "answer": answer }));
                    items.push(json!({ "title": t, "payload": payload }));
                }
            }
            config = json!({ "items": out, "refcode": refcode_of(cfg, "dm_menu")? });
            channel_items = Some(json!(items));
        }
        _ => return Err(invalid("Please pick a kind of growth tool.")),
    }
    Ok(Plan { config, flows, links: links_out, channel_items })
}

/// One line, in plain English, about what the tool does.
pub fn summary(kind: &str, cfg: &Value) -> String {
    let words = |k: &str| -> String {
        let w: Vec<String> = cfg[k].as_array().map(|a| a.iter().filter_map(|x| x.as_str().map(|s| s.to_uppercase())).collect()).unwrap_or_default();
        match w.len() {
            0 => String::new(),
            1 => w[0].clone(),
            _ => format!("{} or {}", w[..w.len() - 1].join(", "), w[w.len() - 1]),
        }
    };
    match kind {
        "comment_to_dm" => {
            let on = if cfg["posts"].is_string() || cfg["posts"].as_array().map(|a| a.is_empty()).unwrap_or(true) { "any post" } else { "the chosen post" };
            match words("keywords") {
                w if w.is_empty() => format!("Sends a message to anyone who comments on {on}."),
                w => format!("Sends a message to anyone who comments {w} on {on}."),
            }
        }
        "story_reply" => match words("keywords") {
            w if w.is_empty() => "Answers anyone who replies to a story.".into(),
            w => format!("Answers story replies that say {w}."),
        },
        "keyword" => format!("Answers anyone who sends {}.", words("keywords")),
        "welcome" => "Greets people the first time they message.".into(),
        "ref_link" => format!("A link that opens a chat and says hello (link word: {}).", cfg["ref"].as_str().unwrap_or("")),
        "qr_code" => format!("A QR code that opens a chat and says hello (link word: {}).", cfg["ref"].as_str().unwrap_or("")),
        // Older sample pages keep their buttons under "links".
        "bio_page" => match cfg["buttons"].as_array().or(cfg["links"].as_array()).map(|a| a.len()).unwrap_or(0) {
            0 => "A page for your bio link. It has no buttons yet.".into(),
            1 => "A page for your bio link with 1 button.".into(),
            n => format!("A page for your bio link with {n} buttons."),
        },
        "ice_breakers" => match cfg["questions"].as_array().map(|a| a.len()).unwrap_or(0) {
            1 => "1 question people can tap to start a chat.".into(),
            n => format!("{n} questions people can tap to start a chat."),
        },
        "menu" => match cfg["items"].as_array().map(|a| a.len()).unwrap_or(0) {
            1 => "A menu with 1 item in every chat.".into(),
            n => format!("A menu with {n} items in every chat."),
        },
        _ => String::new(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn chan(platform: &str) -> Chan {
        Chan { id: "chn_1".into(), name: "x".into(), platform: platform.into(), username: Some("janedoe.sample".into()), external_id: Some("123".into()) }
    }

    #[test]
    fn ref_links() {
        assert_eq!(ref_url(&chan("instagram"), "doors").unwrap(), "https://ig.me/m/janedoe.sample?ref=doors");
        assert_eq!(ref_url(&chan("messenger"), "event").unwrap(), "https://m.me/janedoe.sample?ref=event");
        let mut c = chan("instagram");
        c.username = Some("bad/name?x=<y>".into());
        assert_eq!(ref_url(&c, "a").unwrap(), "https://ig.me/m/badnamexy?ref=a");
        assert!(clean_ref("Doors!").is_err());
        assert_eq!(clean_ref(" Doors ").unwrap(), "doors");
    }

    #[test]
    fn plans() {
        let pu = |p: &str| format!("https://hq.example.org{p}");
        let ch = chan("instagram");
        let cfg = json!({ "keywords": ["plan", "PLAN", " "], "public_replies": ["Check your messages!"],
                          "message": { "text": "Here it is", "button": { "kind": "donate", "title": "Chip in" } } });
        let p = plan(&Ctx { kind: "comment_to_dm", name: "Plan", chan: Some(&ch), cfg: &cfg, donate_url: "", page_url: &pu }).unwrap();
        assert_eq!(p.config["keywords"], json!(["plan"]));
        assert_eq!(p.flows[0].trigger_config["posts"], "any");
        assert_eq!(p.flows[0].graph["nodes"][0]["data"]["buttons"][0]["action"], "donate");
        let cfg = json!({ "slug": "jane", "buttons": [{ "label": "Donate", "kind": "donate" }, { "label": "Message us", "kind": "message" }] });
        let p = plan(&Ctx { kind: "bio_page", name: "Bio", chan: Some(&ch), cfg: &cfg, donate_url: "https://secure.actblue.com/donate/x", page_url: &pu }).unwrap();
        assert_eq!(p.links.len(), 3);
        assert_eq!(p.links[0].url, "https://hq.example.org/p/jane");
        assert!(p.links[1].donate);
        assert_eq!(p.links[2].url, "https://ig.me/m/janedoe.sample?ref=bio");
        let bad = json!({ "slug": "jane", "photo_url": "javascript:alert(1)", "buttons": [{ "label": "x", "url": "https://a.b" }] });
        assert!(plan(&Ctx { kind: "bio_page", name: "Bio", chan: None, cfg: &bad, donate_url: "", page_url: &pu }).is_err());
        let qs = json!({ "questions": [{ "question": "How can I help?", "answer": { "text": "Thanks!" } }] });
        let p = plan(&Ctx { kind: "ice_breakers", name: "Q", chan: Some(&ch), cfg: &qs, donate_url: "", page_url: &pu }).unwrap();
        assert_eq!(p.channel_items.unwrap()[0]["payload"], "ice_breaker:1");
    }

    #[test]
    fn summaries() {
        assert_eq!(summary("keyword", &json!({ "keywords": ["donate", "give"] })), "Answers anyone who sends DONATE or GIVE.");
        // Older sample pages keep their buttons under "links"; counts read as plain words.
        assert_eq!(summary("bio_page", &json!({ "links": [{ "label": "Donate" }, { "label": "Volunteer" }] })), "A page for your bio link with 2 buttons.");
        assert_eq!(summary("bio_page", &json!({})), "A page for your bio link. It has no buttons yet.");
        assert_eq!(summary("menu", &json!({ "items": [{ "title": "Donate" }] })), "A menu with 1 item in every chat.");
    }
}
