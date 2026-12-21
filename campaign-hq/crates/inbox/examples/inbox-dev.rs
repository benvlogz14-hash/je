//! `HQ_PORT=4315 HQ_DEMO=1 cargo run -p hq-inbox --example inbox-dev` serves the kernel, this module and web/.
//!
//! For a module run by itself this example also adds, inside this file only:
//! - a stand-in Sender (the real one lives in `hq-channels`), so replies in the dev inbox are recorded as sent and
//!   follow the same window rules;
//! - `POST /api/inboxdev/inbound` with `{ contact_id, text }`, which pretends a person wrote to us (for trying live
//!   updates and for the end-to-end test);
//! - sample conversations for the made-up "Jane Doe for State Senate" campaign when the inbox is empty
//!   (`HQ_INBOX_SAMPLE=0` turns that off). They are labelled sample data like everything else.

use std::sync::Arc;

use chrono::{Duration as CD, Utc};
use hq_core::messaging::{Content, OutMessage, SendOutcome, SendStatus};
use hq_core::prelude::*;
use hq_core::services::Sender;

fn main() {
    // Home is mounted too: the shell asks for its bell on every page, as in the full app.
    hq_devkit::serve(vec![hq_inbox::module(), hq_home::module(), dev_module()]);
}

fn dev_module() -> ModuleDef {
    ModuleDef::new("inboxdev", dev_routes).start(|state| {
        Box::pin(async move {
            if state.services.sender().is_err() {
                state.services.set_sender(Arc::new(DevSender));
            }
            let s = state.clone();
            tokio::spawn(async move {
                if std::env::var("HQ_INBOX_SAMPLE").map(|v| v == "0").unwrap_or(false) {
                    return;
                }
                if let Err(e) = seed_when_ready(&s).await {
                    eprintln!("Could not add the inbox sample data: {}", e.reason());
                }
            });
            Ok(())
        })
    })
}

fn dev_routes() -> Router<AppState> {
    Router::new().route("/inbound", post(inbound))
}

// ----- the stand-in Sender -------------------------------------------------------------------------------------------

struct DevSender;

#[async_trait::async_trait]
impl Sender for DevSender {
    async fn send(&self, state: &AppState, msg: OutMessage) -> Result<SendOutcome> {
        let now = time::now_utc();
        let mid = ids::new_id("msg");
        let m2 = mid.clone();
        let status = state
            .db
            .tx(move |tx| {
                let c = contacts::get(tx, &msg.contact_id)?.ok_or_else(|| not_found("person"))?;
                let w = if msg.human_agent { contacts::human_window(&c, now) } else { contacts::window(&c, now) };
                let status = if w.open { SendStatus::Sent } else { SendStatus::Blocked { reason: w.reason.clone() } };
                let (st, err) = match &status {
                    SendStatus::Sent => ("sent", None),
                    SendStatus::Blocked { reason } => ("blocked", Some(reason.clone())),
                    SendStatus::Failed { reason } => ("failed", Some(reason.clone())),
                };
                let user_id = match &msg.origin {
                    hq_core::messaging::Origin::Agent { user_id } => Some(user_id.clone()),
                    _ => None,
                };
                let at = time::fmt(now);
                tx.execute(
                    "INSERT INTO msg_messages (id, contact_id, channel_id, direction, kind, text, content_json, origin, user_id,
                       status, error, at)
                     VALUES (?1, ?2, ?3, 'out', ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
                    params![
                        m2,
                        c.id,
                        c.channel_id,
                        msg.content.kind(),
                        msg.content.preview(),
                        serde_json::to_string(&msg.content)?,
                        msg.origin.as_str(),
                        user_id,
                        st,
                        err,
                        at
                    ],
                )?;
                if st == "sent" {
                    tx.execute(
                        "UPDATE msg_contacts SET last_outbound_at = ?2, last_message_at = ?2, last_message_text = ?3,
                           last_message_dir = 'out', updated_at = ?2 WHERE id = ?1",
                        params![c.id, at, msg.content.preview()],
                    )?;
                }
                Ok(status)
            })
            .await?;
        Ok(SendOutcome { message_id: mid, status })
    }

    async fn reply_publicly(&self, _state: &AppState, _comment_id: &str, _text: &str) -> Result<()> {
        Ok(())
    }

    async fn is_follower(&self, state: &AppState, contact_id: &str) -> Result<Option<bool>> {
        let id = contact_id.to_string();
        Ok(state.db.call(move |c| Ok(contacts::get(c, &id)?.and_then(|c| c.is_follower))).await?)
    }
}

#[derive(Deserialize)]
struct InboundBody {
    contact_id: String,
    text: String,
}

/// Pretends the person wrote to us.
async fn inbound(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Json(b): Json<InboundBody>,
) -> Result<Json<Value>> {
    user.need(Perm::ReplyInbox)?;
    let mid = ids::new_id("msg");
    let (m2, cid, text) = (mid.clone(), b.contact_id.clone(), b.text.trim().to_string());
    if text.is_empty() {
        return Err(invalid("Type what they said."));
    }
    state
        .db
        .tx(move |tx| {
            let c = contacts::get(tx, &cid)?.ok_or_else(|| not_found("person"))?;
            let at = time::now();
            tx.execute(
                "INSERT INTO msg_messages (id, contact_id, channel_id, direction, kind, text, origin, status, at)
                 VALUES (?1, ?2, ?3, 'in', 'text', ?4, 'contact', 'received', ?5)",
                params![m2, c.id, c.channel_id, text, at],
            )?;
            tx.execute(
                "UPDATE msg_contacts SET last_inbound_at = ?2, last_message_at = ?2, last_message_text = ?3,
                   last_message_dir = 'in', unread = unread + 1,
                   status = 'open', snoozed_until = NULL, updated_at = ?2 WHERE id = ?1",
                params![c.id, at, text],
            )?;
            Ok(())
        })
        .await?;
    state.bus.publish("inbox.message.new", json!({ "id": mid, "contact_id": b.contact_id }));
    state.bus.publish("inbox.conversation.changed", json!({ "id": b.contact_id }));
    Ok(Json(json!({ "id": mid })))
}

// ----- sample data -----------------------------------------------------------------------------------------------------

async fn seed_when_ready(state: &AppState) -> Result<()> {
    // The dev kit makes the five sample people after the modules start.
    for _ in 0..60 {
        let n: i64 = state.db.call(|c| db::one(c, "SELECT COUNT(*) FROM users", [])).await?;
        if n >= 5 {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(250)).await;
    }
    tokio::time::sleep(std::time::Duration::from_millis(1500)).await;
    let n: i64 = state.db.call(|c| db::one(c, "SELECT COUNT(*) FROM msg_contacts", [])).await?;
    if n > 0 {
        return Ok(());
    }
    state.db.tx(|tx| seed(tx, Utc::now())).await?;
    state.settings.set("campaign.sample_data", &true, None).await?;
    state.bus.publish("inbox.conversation.changed", json!({ "bulk": true }));
    println!("Inbox sample data added.");
    Ok(())
}

struct Msg(&'static str, i64, &'static str, &'static str); // direction, minutes ago, origin, text

#[allow(clippy::too_many_arguments)]
fn seed(tx: &Transaction, now: chrono::DateTime<Utc>) -> Result<()> {
    let at = |mins: i64| time::fmt(now - CD::minutes(mins));
    let user = |role: &str| -> Result<String> {
        Ok(tx.query_row("SELECT id FROM users WHERE role = ?1 ORDER BY created_at LIMIT 1", [role], |r| r.get(0))?)
    };
    let (owner, admin, staff) = (user("owner")?, user("admin")?, user("staff")?);
    let ig = "chn_01dev0000000000000000ig";
    let fb = "chn_01dev0000000000000000fb";
    tx.execute(
        "INSERT INTO msg_channels (id, kind, name, external_id, username, status, connected_at, created_at)
         VALUES (?1, 'instagram', '@janedoeforsenate', '17841400000000001', 'janedoeforsenate', 'connected', ?2, ?2)",
        params![ig, at(60 * 24 * 40)],
    )?;
    tx.execute(
        "INSERT INTO msg_channels (id, kind, name, external_id, status, connected_at, created_at)
         VALUES (?1, 'messenger', 'Jane Doe for State Senate', '100000000000001', 'connected', ?2, ?2)",
        params![fb, at(60 * 24 * 40 - 1)],
    )?;
    for (name, tone) in [
        ("Volunteer", "mint"),
        ("Donor", "sage"),
        ("Press", "lavender"),
        ("Yard sign", "butter"),
        ("Event request", "rose"),
        ("Hartford", "sky"),
        ("Housing", "peach"),
        ("Needs follow-up", "rose"),
        ("Town hall", "sand"),
    ] {
        let id = contacts::ensure_tag(tx, name)?;
        tx.execute("UPDATE msg_tags SET tone = ?2 WHERE id = ?1", params![id, tone])?;
    }
    for (key, label, kind, opts) in [
        ("volunteer_shift", "Volunteer shift", "choice", Some(r#"["Weekday evenings","Saturdays","Sundays"]"#)),
        ("town", "Town", "text", None),
        ("registered_voter", "Registered voter", "yes_no", None),
        ("t_shirt_size", "T-shirt size", "choice", Some(r#"["S","M","L","XL"]"#)),
    ] {
        tx.execute(
            "INSERT INTO msg_fields (key, label, type, options_json, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![key, label, kind, opts, at(60 * 24 * 30)],
        )?;
    }
    for (title, shortcut, body) in [
        ("Donate link", "donate", "Thank you, {{first_name}}! Every gift helps us reach more neighbors. You can chip in here: https://secure.actblue.com/donate/jane-doe-for-state-senate"),
        ("Volunteer sign-up", "volunteer", "We would love your help, {{first_name}}. Which works better for you: weekday evenings or Saturdays? We will send the details."),
        ("Next town hall", "townhall", "Jane's next town hall is Thursday at 7 PM at the West Hartford Public Library. Everyone is welcome."),
        ("Thanks", "thanks", "Thanks so much for reaching out. A member of the team will follow up soon."),
        ("Yard sign", "sign", "Yes! We can drop off a yard sign. What is the street address and ZIP code?"),
    ] {
        tx.execute(
            "INSERT INTO msg_canned (id, title, body, shortcut, created_by, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![ids::new_id("cnd"), title, body, shortcut, owner, at(60 * 24 * 20)],
        )?;
    }
    for (name, rules) in [
        ("Volunteers", r#"{"mode":"all","rules":[{"field":"tag","op":"has","value":"Volunteer"}]}"#),
        ("Gave, not yet following", r#"{"mode":"all","rules":[{"field":"is_donor","op":"is","value":true},{"field":"is_follower","op":"is","value":false}]}"#),
        ("Can message now", r#"{"mode":"all","rules":[{"field":"can_message_now","op":"is","value":true}]}"#),
    ] {
        tx.execute(
            "INSERT INTO msg_segments (id, name, filter_json, created_by, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![ids::new_id("seg"), name, rules, owner, at(60 * 24 * 10)],
        )?;
    }
    // Two flows and a broadcast, so "what they went through" has something to show.
    let flow_housing = ids::new_id("flw");
    let flow_welcome = ids::new_id("flw");
    for (id, name) in [(&flow_housing, "Comment HOUSING, get the plan"), (&flow_welcome, "Welcome new followers")] {
        tx.execute(
            "INSERT INTO flow_flows (id, name, status, graph_json, version, created_by, created_at, updated_at)
             VALUES (?1, ?2, 'live', '{\"version\":1,\"start\":null,\"nodes\":[]}', 1, ?3, ?4, ?4)",
            params![id, name, owner, at(60 * 24 * 25)],
        )?;
    }
    let bc = ids::new_id("brd");
    tx.execute(
        "INSERT INTO bc_broadcasts (id, name, status, finished_at, created_by, created_at, updated_at)
         VALUES (?1, 'Town hall reminder', 'sent', ?2, ?3, ?2, ?2)",
        params![bc, at(60 * 24 * 3), owner],
    )?;

    struct P {
        name: &'static str,
        user: &'static str,
        ch: &'static str,
        follower: Option<bool>,
        email: Option<&'static str>,
        zip: Option<&'static str>,
        source: &'static str,
        status: &'static str,
        assigned: Option<String>,
        unread: i64,
        tags: &'static [&'static str],
        fields: &'static str,
        msgs: Vec<Msg>,
        gave: i64,
        paused: bool,
        snoozed: bool,
        opted_out: bool,
    }
    let people = vec![
        P { name: "Maya Patel", user: "mayap.votes", ch: ig, follower: Some(true), email: Some("maya.patel@example.com"), zip: Some("06105"),
            source: "keyword:volunteer", status: "open", assigned: None, unread: 2, tags: &["Volunteer", "Hartford"],
            fields: r#"{"volunteer_shift":"Saturdays","town":"Hartford","registered_voter":true}"#,
            msgs: vec![Msg("in", 95, "contact", "VOLUNTEER"),
                       Msg("out", 94, "flow", "Amazing, thank you! Which works better: weekday evenings or Saturdays?"),
                       Msg("in", 93, "contact", "Saturdays"),
                       Msg("out", 92, "flow", "Got it. Someone from the team will reach out with this week's door knocking plan."),
                       Msg("in", 14, "contact", "Hi! Is there parking near the field office on Saturday?"),
                       Msg("in", 12, "contact", "And can I bring my brother? He is 16.")],
            gave: 0, paused: false, snoozed: false, opted_out: false },
        P { name: "Marcus Bell", user: "marcusbell", ch: ig, follower: Some(true), email: None, zip: Some("06117"),
            source: "dm", status: "open", assigned: Some(staff.clone()), unread: 0, tags: &["Town hall"], fields: r#"{"town":"West Hartford"}"#,
            msgs: vec![Msg("in", 300, "contact", "When is the next town hall? I want to ask about the bus routes."),
                       Msg("out", 280, "agent", "Thursday at 7 PM at the West Hartford library. Bring your question, Jane wants to hear it!"),
                       Msg("in", 41, "contact", "Great. Will it be streamed for people who cannot make it?")],
            gave: 0, paused: true, snoozed: false, opted_out: false },
        P { name: "Rosa Alvarez", user: "", ch: fb, follower: None, email: Some("rosa.alvarez@example.com"), zip: Some("06106"),
            source: "ref:donate", status: "open", assigned: Some(owner.clone()), unread: 1, tags: &["Donor", "Hartford"],
            fields: r#"{"registered_voter":true}"#,
            msgs: vec![Msg("in", 2000, "contact", "I gave last month. How do I make it monthly?"),
                       Msg("out", 1990, "agent", "Thank you so much, Rosa! On the ActBlue page, tick \"Make it monthly\" before you give."),
                       Msg("in", 26, "contact", "Done! Set up $25 a month. Good luck Jane!")],
            gave: 27500, paused: false, snoozed: false, opted_out: false },
        P { name: "Devon Wright", user: "dwright_ct", ch: ig, follower: Some(false), email: None, zip: None,
            source: "comment:reel_housing", status: "closed", assigned: None, unread: 0, tags: &["Housing"], fields: "{}",
            msgs: vec![Msg("in", 1500, "contact", "HOUSING"),
                       Msg("out", 1499, "flow", "Here is Jane's plan to bring rents down: three steps, one page."),
                       Msg("in", 1490, "contact", "Thanks, sharing with my landlord lol")],
            gave: 0, paused: false, snoozed: false, opted_out: false },
        P { name: "Priya Shah", user: "priyashah", ch: ig, follower: Some(true), email: None, zip: Some("06107"),
            source: "keyword:sign", status: "snoozed", assigned: Some(staff.clone()), unread: 0, tags: &["Yard sign"],
            fields: r#"{"town":"West Hartford"}"#,
            msgs: vec![Msg("in", 600, "contact", "Can I get a yard sign?"),
                       Msg("out", 590, "agent", "Yes! What is the street address and ZIP code?"),
                       Msg("in", 580, "contact", "14 Maple Lane, 06107. Thank you!")],
            gave: 0, paused: false, snoozed: true, opted_out: false },
        P { name: "Lena Okafor", user: "lena.okafor", ch: ig, follower: Some(true), email: Some("lena.okafor@example.com"), zip: Some("06119"),
            source: "dm", status: "open", assigned: None, unread: 1, tags: &["Event request", "Needs follow-up"], fields: "{}",
            msgs: vec![Msg("in", 180, "contact", "Hi! I teach civics at a high school in Hartford. Could Jane speak to my seniors in January?")],
            gave: 0, paused: true, snoozed: false, opted_out: false },
        P { name: "Sam Nguyen", user: "samnguyen", ch: ig, follower: Some(true), email: None, zip: None,
            source: "story", status: "open", assigned: None, unread: 1, tags: &[], fields: "{}",
            msgs: vec![Msg("in", 7, "contact", "Replied to your story: this is the energy we need")],
            gave: 0, paused: false, snoozed: false, opted_out: false },
        P { name: "Grace Kim", user: "gracekim", ch: ig, follower: Some(false), email: Some("grace.kim@example.com"), zip: Some("06110"),
            source: "comment:reel_housing", status: "closed", assigned: None, unread: 0, tags: &["Donor", "Housing"], fields: "{}",
            msgs: vec![Msg("in", 4000, "contact", "HOUSING"),
                       Msg("out", 3999, "flow", "Here is Jane's plan to bring rents down. Want to help her get it done?"),
                       Msg("in", 3990, "contact", "Yes"),
                       Msg("out", 3989, "flow", "Chip in any amount here. Thank you!"),
                       Msg("in", 3900, "contact", "Just gave $50!")],
            gave: 5000, paused: false, snoozed: false, opted_out: false },
        P { name: "Omar Haddad", user: "omar.haddad", ch: ig, follower: Some(true), email: None, zip: None,
            source: "dm", status: "open", assigned: None, unread: 0, tags: &["Needs follow-up"], fields: "{}",
            msgs: vec![Msg("in", 60 * 24 * 9, "contact", "Where do I vote? I moved last spring.")],
            gave: 0, paused: false, snoozed: false, opted_out: false },
        P { name: "Hannah Brooks", user: "hbrooks_news", ch: ig, follower: Some(true), email: Some("hbrooks@example.com"), zip: None,
            source: "dm", status: "open", assigned: Some(admin.clone()), unread: 0, tags: &["Press"], fields: "{}",
            msgs: vec![Msg("in", 240, "contact", "Hi, I write for a local paper. Could Jane do a 10 minute phone interview this week?"),
                       Msg("note", 230, "agent", "Riley, can you take this one? Jane is free Wednesday after 3."),
                       Msg("out", 200, "agent", "Thanks for reaching out! Would Wednesday after 3 PM work?"),
                       Msg("in", 150, "contact", "Wednesday at 3:30 works.")],
            gave: 0, paused: false, snoozed: false, opted_out: false },
        P { name: "Tom Becker", user: "tbecker", ch: fb, follower: None, email: None, zip: None,
            source: "dm", status: "closed", assigned: None, unread: 0, tags: &[], fields: "{}",
            msgs: vec![Msg("in", 5000, "contact", "STOP"),
                       Msg("out", 4999, "system", "You will not get any more messages from us. Write START any time to hear from us again.")],
            gave: 0, paused: false, snoozed: false, opted_out: true },
        P { name: "Luis Romero", user: "", ch: ig, follower: None, email: Some("luis.romero@example.com"), zip: Some("06120"),
            source: "import", status: "closed", assigned: None, unread: 0, tags: &["Volunteer"], fields: r#"{"t_shirt_size":"L"}"#,
            msgs: vec![], gave: 0, paused: false, snoozed: false, opted_out: false },
    ];
    let extra = [
        ("Ava Thompson", "ava.t", "Volunteer"), ("Noah Rivera", "noahriv", "Housing"), ("Chloe Martin", "chloe.m", "Town hall"),
        ("Ethan Clark", "ethanc", "Yard sign"), ("Zoe Lewis", "zoelewis", "Volunteer"), ("Jack Walker", "jwalker", "Housing"),
        ("Mia Hall", "miahall", "Hartford"), ("Leo Young", "leoyoung", "Town hall"), ("Ella King", "ellaking", "Volunteer"),
        ("Ben Scott", "benscott", "Housing"),
    ];
    let mut all: Vec<(String, P)> = Vec::new();
    for p in people {
        all.push((ids::new_id("con"), p));
    }
    for (i, (n, u, tag)) in extra.iter().enumerate() {
        let mins = 60 * (30 + i as i64 * 17);
        all.push((ids::new_id("con"), P {
            name: n, user: u, ch: ig, follower: Some(i % 3 != 0), email: None, zip: None,
            source: if i % 2 == 0 { "comment:reel_housing" } else { "keyword:volunteer" },
            status: "closed", assigned: None, unread: 0, tags: if i % 2 == 0 { &["Housing"] } else { &["Volunteer"] }, fields: "{}",
            msgs: vec![Msg("in", mins, "contact", if i % 2 == 0 { "HOUSING" } else { "VOLUNTEER" }),
                       Msg("out", mins - 1, "flow", "Thank you! Here is what happens next.")],
            gave: if i % 4 == 1 { 2500 } else { 0 }, paused: false, snoozed: false, opted_out: false,
        }));
        let _ = tag;
    }
    for (k, (id, p)) in all.iter().enumerate() {
        let first_seen = p.msgs.iter().map(|m| m.1).max().unwrap_or(60 * 24 * 5) + 5;
        let ext = format!("{}{:04}", if p.ch == ig { "17841" } else { "2400" }, k);
        let username = if p.user.is_empty() { None } else { Some(p.user) };
        tx.execute(
            "INSERT INTO msg_contacts (id, channel_id, external_id, name, username, email, zip, is_follower, fields_json, source,
               first_seen_at, status, assigned_to, unread, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?11, ?11)",
            params![id, p.ch, ext, p.name, username, p.email, p.zip, p.follower.map(|b| b as i64), p.fields, p.source,
                    at(first_seen), p.status, p.assigned, p.unread],
        )?;
        for t in p.tags {
            contacts::add_tag(tx, id, t, "flow:sample")?;
        }
        let mut last_in: Option<String> = None;
        let mut last_out: Option<String> = None;
        let mut last: Option<(String, String, String)> = None;
        for (j, m) in p.msgs.iter().enumerate() {
            let mid = ids::new_id("msg");
            let when = at(m.1);
            let flow = (m.2 == "flow").then(|| if p.source.starts_with("comment") || p.source.starts_with("keyword") {
                flow_housing.clone()
            } else {
                flow_welcome.clone()
            });
            let uid = match (m.0, m.2) {
                ("note", _) | ("out", "agent") => Some(if p.assigned.is_some() { p.assigned.clone().unwrap() } else { owner.clone() }),
                _ => None,
            };
            let status = if m.0 == "in" { "received" } else { "sent" };
            let content = (m.0 == "out").then(|| serde_json::to_string(&Content::text(m.3)).unwrap_or_default());
            tx.execute(
                "INSERT INTO msg_messages (id, contact_id, channel_id, direction, kind, text, content_json, origin, user_id, flow_id,
                   status, at)
                 VALUES (?1, ?2, ?3, ?4, 'text', ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
                params![format!("{mid}{j}"), id, p.ch, m.0, m.3, content, m.2, uid, flow, status, when],
            )?;
            match m.0 {
                "in" => last_in = Some(when.clone()),
                "out" => last_out = Some(when.clone()),
                _ => {}
            }
            if m.0 != "note" {
                last = Some((when, m.3.to_string(), m.0.to_string()));
            }
        }
        let paused = p.paused.then(|| time::fmt(now + CD::hours(10)));
        let snooze = p.snoozed.then(|| time::fmt(now + CD::hours(20)));
        let opted = p.opted_out.then(|| at(4999));
        tx.execute(
            "UPDATE msg_contacts SET last_inbound_at = ?2, last_outbound_at = ?3, last_message_at = ?4, last_message_text = ?5,
               last_message_dir = ?6, automation_paused_until = ?7, snoozed_until = ?8, opted_out_at = ?9, donated_cents = ?10
             WHERE id = ?1",
            params![id, last_in, last_out, last.as_ref().map(|l| l.0.clone()), last.as_ref().map(|l| l.1.clone()),
                    last.as_ref().map(|l| l.2.clone()), paused, snooze, opted, p.gave],
        )?;
        // Flow runs for people who came in through a keyword or a comment.
        if p.msgs.iter().any(|m| m.2 == "flow") {
            let flow = if p.source.starts_with("comment") || p.source.starts_with("keyword") { &flow_housing } else { &flow_welcome };
            let start = at(p.msgs.iter().map(|m| m.1).max().unwrap_or(0));
            tx.execute(
                "INSERT INTO flow_runs (id, flow_id, flow_version, contact_id, trigger_kind, status, started_at, updated_at, ended_at, end_reason)
                 VALUES (?1, ?2, 1, ?3, ?4, 'done', ?5, ?5, ?5, 'Finished')",
                params![ids::new_id("run"), flow, id, if p.source.starts_with("comment") { "comment" } else { "keyword" }, start],
            )?;
        }
        if p.follower == Some(true) && k % 2 == 0 {
            tx.execute(
                "INSERT INTO bc_recipients (broadcast_id, contact_id, status, at) VALUES (?1, ?2, 'sent', ?3)",
                params![bc, id, at(60 * 24 * 3)],
            )?;
        }
        if p.gave > 0 {
            let did = ids::new_id("don");
            let mut parts = p.name.splitn(2, ' ');
            let (first, last_name) = (parts.next().unwrap_or(""), parts.next().unwrap_or(""));
            tx.execute(
                "INSERT INTO ab_donors (id, match_key, email, first_name, last_name, city, state, zip, first_gift_at, last_gift_at,
                   gift_count, total_cents, largest_cents, recurring_active, recurring_cents, first_refcode, last_refcode, contact_id,
                   created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, 'Hartford', 'CT', ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, 'ig_dm', 'ig_dm', ?14, ?7, ?8)",
                params![did, p.email.map(str::to_string).unwrap_or_else(|| format!("{first}|{last_name}|")), p.email, first, last_name,
                        p.zip, at(60 * 24 * 40), at(60 * 24 * 2), if p.gave > 10000 { 2 } else { 1 }, p.gave,
                        if p.gave > 10000 { 25000 } else { p.gave }, (p.gave > 10000) as i64, if p.gave > 10000 { 2500 } else { 0 }, id],
            )?;
            tx.execute("UPDATE msg_contacts SET donor_id = ?2 WHERE id = ?1", params![id, did])?;
            let gifts: Vec<(i64, i64)> = if p.gave > 10000 { vec![(25000, 60 * 24 * 40), (2500, 60 * 24 * 2)] } else { vec![(p.gave, 3900)] };
            for (n, (cents, mins)) in gifts.iter().enumerate() {
                let li = format!("li_dev_{k}_{n}");
                let paid = at(*mins);
                tx.execute(
                    "INSERT INTO ab_contributions (lineitem_id, receipt_id, paid_at, local_date, amount_cents, recurring, donor_id,
                       first_name, last_name, email, zip, state, refcode, refcode2, form_name, status, source, created_at, updated_at)
                     VALUES (?1, ?2, ?3, substr(?3, 1, 10), ?4, ?5, ?6, ?7, ?8, ?9, ?10, 'CT', 'ig_dm', ?11, 'jane-doe-for-state-senate',
                       'paid', 'demo', ?3, ?3)",
                    params![li, format!("AB{k}{n}0001"), paid, cents, (n == 1) as i64, did, first, last_name, p.email, p.zip,
                            format!("hq_dev{k}")],
                )?;
                tx.execute(
                    "INSERT INTO attributions (lineitem_id, contact_id, source_type, source_id, refcode, amount_cents, at)
                     VALUES (?1, ?2, 'flow', ?3, 'ig_dm', ?4, ?5)",
                    params![li, id, flow_housing, cents, paid],
                )?;
            }
        }
    }
    Ok(())
}
