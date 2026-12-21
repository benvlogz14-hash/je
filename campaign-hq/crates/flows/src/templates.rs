//! Ready campaign flows, written from docs/research/political-chat-automation.md (section 5, "Template gallery").
//! The Sender adds the "replies are automated" line to a person's first automated message, so the copy here does
//! not repeat it. Words in [square brackets] must be replaced before publishing (the checker says so).

use serde_json::{json, Value};

pub struct Template {
    pub key: &'static str,
    pub name: &'static str,
    pub description: &'static str,
    pub category: &'static str,
    /// What the flow is for, in a few words (shown on the card and counted as the goal).
    pub goal: &'static str,
    /// What the team has to fill in before publishing.
    pub needs: &'static [&'static str],
    /// Default ref code for donate buttons.
    pub refcode: Option<&'static str>,
    /// Custom fields the flow saves to: (key, label, type).
    pub fields: &'static [(&'static str, &'static str, &'static str)],
    pub triggers: Vec<(&'static str, Value)>,
    pub graph: Value,
}

// ----- small builders ----------------------------------------------------------------------------------------------

struct B {
    nodes: Vec<Value>,
}

impl B {
    fn new() -> B {
        B { nodes: Vec::new() }
    }
    fn add(&mut self, id: &str, kind: &str, title: &str, col: i32, row: i32, data: Value) -> &mut Self {
        self.nodes.push(json!({ "id": id, "type": kind, "x": 80 + col * 320, "y": 120 + row * 200, "title": title, "data": data }));
        self
    }
    fn graph(&self, start: &str) -> Value {
        json!({ "version": 1, "start": start, "nodes": self.nodes })
    }
}

fn text(t: &str) -> Value {
    json!([{ "kind": "text", "text": t }])
}
fn qr(id: &str, title: &str, next: &str) -> Value {
    json!({ "id": id, "title": title, "next": next })
}
fn say(t: &str, next: Option<&str>) -> Value {
    json!({ "parts": text(t), "next": next })
}
fn choose(t: &str, quick: Vec<Value>) -> Value {
    json!({ "parts": text(t), "quick_replies": quick })
}
fn tag(t: &str) -> Value {
    json!({ "kind": "add_tag", "tag": t })
}
fn goal(n: &str) -> Value {
    json!({ "kind": "goal", "name": n })
}
fn acts(list: Vec<Value>, next: &str) -> Value {
    json!({ "actions": list, "next": next })
}
fn ask(prompt: &str, save_to: &str, validate: &str, next: &str, fail: Option<&str>, skip: Option<&str>) -> Value {
    json!({ "prompt": prompt, "save_to": save_to, "validate": validate, "max_tries": 2, "next": next, "fail_next": fail, "skip_label": skip })
}
fn kw(words: &[&str]) -> Value {
    json!({ "match": "contains", "keywords": words, "exclude": [] })
}
fn comment(words: &[&str]) -> Value {
    json!({ "posts": "any", "match": "contains", "keywords": words, "exclude": [], "once_per_person": true,
            "public_replies": ["Sent! Check your DMs.", "On its way to your inbox.", "Just messaged you!"] })
}

/// Every template, in the order the gallery shows them.
pub fn all() -> Vec<Template> {
    vec![
        volunteer(),
        donate(),
        rsvp(),
        yard_sign(),
        issues(),
        register(),
        petition(),
        story_reply(),
        welcome(),
        default_reply(),
        endorsement(),
        press(),
        polling_place(),
        gotv(),
        check_in(),
        updates(),
        story_mention(),
        survey(),
    ]
}

pub fn get(key: &str) -> Option<Template> {
    all().into_iter().find(|t| t.key == key)
}

fn volunteer() -> Template {
    let mut b = B::new();
    b.add("hello", "message", "Ask how they want to help", 0, 0, choose(
        "Thank you for wanting to help, {{first_name}}! What sounds good to you?",
        vec![qr("doors", "Knock doors", "set_doors"), qr("calls", "Make calls", "set_calls"), qr("host", "Host an event", "set_host"), qr("other", "Something else", "person")],
    ))
    .add("set_doors", "action", "Knocking doors", 1, 0, acts(vec![json!({ "kind": "set_field", "key": "volunteer_interest", "value": "Knock doors" }), tag("vol_doors")], "zip"))
    .add("set_calls", "action", "Making calls", 1, 1, acts(vec![json!({ "kind": "set_field", "key": "volunteer_interest", "value": "Make calls" }), tag("vol_calls")], "zip"))
    .add("set_host", "action", "Hosting", 1, 2, acts(vec![json!({ "kind": "set_field", "key": "volunteer_interest", "value": "Host an event" }), tag("vol_host")], "zip"))
    .add("zip", "ask", "Their ZIP code", 2, 0, ask("Great choice. What is your ZIP code? We will find something near you.", "zip", "zip", "email", Some("email"), None))
    .add("email", "ask", "Their email", 3, 0, ask("Last thing: what email should our volunteer team use to reach you?", "email", "email", "done", Some("done"), Some("Skip")))
    .add("done", "action", "Save the sign-up", 4, 0, acts(vec![tag("volunteer"), goal("Volunteer sign-up"), json!({ "kind": "notify_team", "text": "New volunteer: {{name}} ({{field.zip}}) wants to {{field.volunteer_interest}}" })], "thanks"))
    .add("thanks", "message", "Say thanks", 5, 0, say("You are on the team, {{first_name}}! Someone from {{campaign}} will be in touch soon with a shift near you.", Some("end")))
    .add("person", "handoff", "Pass to a person", 1, 3, json!({ "message": "Love it. A person from the team will reply here to find the right fit for you.", "note": "Wants to volunteer in another way." }))
    .add("end", "end", "End", 6, 0, json!({}));
    Template {
        key: "volunteer",
        name: "Volunteer sign-up",
        description: "Someone comments or messages VOLUNTEER. Ask how they want to help, get their ZIP and email, and tell the team.",
        category: "Volunteers",
        goal: "Volunteer sign-ups",
        needs: &[],
        refcode: None,
        fields: &[("volunteer_interest", "Volunteer interest", "text")],
        triggers: vec![("comment", comment(&["volunteer"])), ("keyword", kw(&["volunteer", "help out"]))],
        graph: b.graph("hello"),
    }
}

fn donate() -> Template {
    let mut b = B::new();
    b.add("ask", "message", "Amount buttons", 0, 0, json!({
        "parts": text("Thank you for chipping in, {{first_name}}! Every dollar helps {{candidate}} reach more voters. Pick an amount:"),
        "buttons": [
            { "id": "d10", "title": "$10", "action": "donate", "amount_cents": 1000 },
            { "id": "d25", "title": "$25", "action": "donate", "amount_cents": 2500 },
            { "id": "d50", "title": "$50", "action": "donate", "amount_cents": 5000 }
        ],
        "quick_replies": [qr("other", "Other amount", "other")],
        "wait_minutes": 60, "next": "nudge"
    }))
    .add("other", "message", "Any amount", 1, 1, json!({
        "parts": text("Any amount helps. Pick yours on our secure ActBlue page:"),
        "buttons": [{ "id": "dany", "title": "Give any amount", "action": "donate" }], "next": "tag"
    }))
    .add("nudge", "message", "Gentle nudge", 1, 0, say("No pressure at all. If now is not a good time, sharing our latest post helps too.", Some("tag")))
    .add("tag", "action", "Remember the interest", 2, 0, acts(vec![tag("donate_intent"), goal("Donate button sent")], "end"))
    .add("end", "end", "End", 3, 0, json!({}));
    Template {
        key: "donate",
        name: "Donate with amount buttons",
        description: "Someone comments or messages DONATE. Send amount buttons that open your ActBlue page with this flow's ref code, so every gift is counted here.",
        category: "Fundraising",
        goal: "Gifts through ActBlue",
        needs: &["Add the campaign's ActBlue donate page in Settings, Campaign, if it is not there yet."],
        refcode: Some("dm-donate"),
        fields: &[],
        triggers: vec![("comment", comment(&["donate", "chip in"])), ("keyword", kw(&["donate", "chip in"]))],
        graph: b.graph("ask"),
    }
}

fn rsvp() -> Template {
    let mut b = B::new();
    b.add("invite", "message", "The invitation", 0, 0, choose(
        "Hi {{first_name}}! [Event name] is on [day] at [time], at [place]. Will you come?",
        vec![qr("yes", "Count me in", "going"), qr("no", "Not this time", "maybe")],
    ))
    .add("going", "action", "Save the RSVP", 1, 0, acts(vec![tag("rsvp"), goal("RSVP")], "remind"))
    .add("remind", "message", "Offer a reminder", 2, 0, choose(
        "You are on the list! Want a reminder here before it starts?",
        vec![qr("r", "Remind me", "remind_tag"), qr("n", "No thanks", "see_you")],
    ))
    .add("remind_tag", "action", "Wants a reminder", 3, 0, acts(vec![tag("rsvp_reminder")], "wait"))
    .add("wait", "delay", "Wait until reminder time", 4, 0, json!({ "seconds": 20 * 3600, "next": "reminder" }))
    .add("reminder", "message", "The reminder", 5, 0, say("Reminder: [event name] is coming up at [time], at [place]. See you there, {{first_name}}!", Some("end")))
    .add("see_you", "message", "See you there", 3, 1, say("See you there! Bringing a friend? Just forward them this chat.", Some("end")))
    .add("maybe", "message", "Next time", 1, 1, say("No problem. We will keep you posted about the next one.", Some("end")))
    .add("end", "end", "End", 6, 0, json!({}));
    Template {
        key: "event_rsvp",
        name: "Event RSVP with a reminder",
        description: "Someone comments RSVP on an event post. Take the RSVP and, if they want, send a reminder. The reminder is sent within Meta's 24 hour window, so keep the wait under a day.",
        category: "Events",
        goal: "RSVPs",
        needs: &["Replace the event name, day, time and place in the invitation and the reminder."],
        refcode: None,
        fields: &[],
        triggers: vec![("comment", comment(&["rsvp"])), ("keyword", kw(&["rsvp"]))],
        graph: b.graph("invite"),
    }
}

fn yard_sign() -> Template {
    let mut b = B::new();
    b.add("zip", "ask", "Their ZIP code", 0, 0, ask("Want a yard sign, {{first_name}}? First, what is your ZIP code?", "zip", "zip", "address", Some("person"), None))
    .add("address", "ask", "Street address", 1, 0, json!({ "prompt": "Thanks! What street address should we drop it at? Just the street and number is fine.", "save_to": "street_address", "validate": "text", "next": "save" }))
    .add("save", "action", "Save the request", 2, 0, acts(vec![
        tag("yard_sign"), goal("Yard sign request"),
        json!({ "kind": "create_task", "title": "Drop off a yard sign for {{name}} (ZIP {{field.zip}})" }),
    ], "thanks"))
    .add("thanks", "message", "Say thanks", 3, 0, say("You got it! Our team will drop off your sign soon. Thank you for showing your support for {{candidate}}.", Some("end")))
    .add("person", "handoff", "Pass to a person", 1, 1, json!({ "message": "No problem. Someone from the team will reply here to sort out your sign.", "note": "Wants a yard sign but the ZIP code did not come through." }))
    .add("end", "end", "End", 4, 0, json!({}));
    Template {
        key: "yard_sign",
        name: "Yard sign request",
        description: "Someone asks for a YARD SIGN. Collect their ZIP and street address and make a delivery task for the team.",
        category: "Volunteers",
        goal: "Yard sign requests",
        needs: &[],
        refcode: None,
        fields: &[("street_address", "Street address", "text")],
        triggers: vec![("keyword", kw(&["yard sign", "lawn sign"])), ("comment", comment(&["yard sign", "sign"]))],
        graph: b.graph("zip"),
    }
}

fn issues() -> Template {
    let mut b = B::new();
    b.add("q", "ask", "What do they want to know", 0, 0, json!({ "prompt": "Happy to help, {{first_name}}. What would you like to know about where {{candidate}} stands?", "validate": "text", "next": "ai" }))
    .add("ai", "ai", "Answer from approved answers", 1, 0, json!({
        "instructions": "Answer questions about the candidate's positions using only the approved answers.",
        "use_answers": true, "max_turns": 3, "next": "more", "handoff_next": "person"
    }))
    .add("more", "message", "Anything else", 2, 0, say("Hope that helps! If you have another question, type HUMAN and a person from the team will reply.", Some("end")))
    .add("person", "handoff", "Pass to a person", 2, 1, json!({ "message": "Good question. I am passing it to a person on our team so you get the right answer.", "note": "Asked a question the approved answers do not cover." }))
    .add("end", "end", "End", 3, 0, json!({}));
    Template {
        key: "issue_answers",
        name: "Issue questions from approved answers",
        description: "Someone asks where the candidate stands. The assistant answers only from your approved answers and hands anything else to a person.",
        category: "Voters",
        goal: "Questions answered",
        needs: &["Add approved answers under Automations, Approved answers, and connect the AI in Settings."],
        refcode: None,
        fields: &[],
        triggers: vec![("keyword", kw(&["issues", "where does", "stand on", "platform"]))],
        graph: b.graph("q"),
    }
}

fn register() -> Template {
    let mut b = B::new();
    let link = |t: &str| json!({ "parts": text(t), "buttons": [{ "id": "open", "title": "Open the official page", "action": "url", "url": "" }], "next": "end" });
    b.add("menu", "message", "What do they need", 0, 0, choose(
        "I can point you to the official pages, {{first_name}}. What do you need?",
        vec![qr("reg", "Register to vote", "reg"), qr("check", "Check my registration", "check"), qr("dates", "Deadlines", "dates"), qr("help", "Talk to a person", "person")],
    ))
    .add("reg", "message", "Register link", 1, 0, link("Here is the official page to register:"))
    .add("check", "message", "Check link", 1, 1, link("Here is the official page to check your registration:"))
    .add("dates", "message", "Deadlines link", 1, 2, link("Here are the official deadlines:"))
    .add("person", "handoff", "Pass to a person", 1, 3, json!({ "message": "Sure. A person from the team will reply here.", "note": "Needs help with voter registration." }))
    .add("end", "end", "End", 2, 0, json!({}));
    Template {
        key: "voter_registration",
        name: "Voter registration help",
        description: "Someone asks about registering. Send them to your state's official pages only; the flow never gives voting rules itself.",
        category: "Voters",
        goal: "Clicks to official pages",
        needs: &["Paste your state election office's official pages into the three Open the official page buttons."],
        refcode: None,
        fields: &[],
        triggers: vec![("keyword", kw(&["register", "registration"]))],
        graph: b.graph("menu"),
    }
}

fn petition() -> Template {
    let mut b = B::new();
    b.add("ask", "message", "Invite them to sign", 0, 0, choose(
        "Hi {{first_name}}! Want to add your name to the petition to [petition goal]?",
        vec![qr("yes", "Yes, add me", "email"), qr("no", "Not now", "later")],
    ))
    .add("email", "ask", "Their email", 1, 0, ask("Great. What email should we use to count your signature?", "email", "email", "zip", Some("later"), None))
    .add("zip", "ask", "Their ZIP code", 2, 0, ask("And your ZIP code?", "zip", "zip", "save", Some("save"), Some("Skip")))
    .add("save", "action", "Count the signature", 3, 0, acts(vec![tag("petition_signed"), goal("Petition signature")], "thanks"))
    .add("thanks", "message", "Thanks and a gentle ask", 4, 0, json!({
        "parts": text("Signed! Thank you, {{first_name}}. Petitions like this run on small donations. Could you chip in $5?"),
        "buttons": [{ "id": "five", "title": "Chip in $5", "action": "donate", "amount_cents": 500 }], "next": "end"
    }))
    .add("later", "message", "Maybe later", 1, 1, say("No problem. Thanks for taking a look!", Some("end")))
    .add("end", "end", "End", 5, 0, json!({}));
    Template {
        key: "petition",
        name: "Petition sign-up",
        description: "Someone comments SIGN on a petition post. Collect their email (and ZIP) to count the signature, then a small optional donate ask.",
        category: "Lists",
        goal: "Petition signatures",
        needs: &["Replace [petition goal] with what the petition asks for."],
        refcode: Some("dm-petition"),
        fields: &[],
        triggers: vec![("comment", comment(&["sign", "add me"])), ("keyword", kw(&["petition"]))],
        graph: b.graph("ask"),
    }
}

fn story_reply() -> Template {
    let mut b = B::new();
    b.add("thanks", "message", "Thank them", 0, 0, choose(
        "Thanks for the reply, {{first_name}}! Want to do one more thing for {{candidate}}?",
        vec![qr("vol", "Volunteer", "vol"), qr("upd", "Get updates", "upd"), qr("no", "Maybe later", "bye")],
    ))
    .add("vol", "action", "Interested in volunteering", 1, 0, acts(vec![tag("vol_lead"), json!({ "kind": "notify_team", "text": "{{name}} replied to a story and wants to volunteer." })], "vol_msg"))
    .add("vol_msg", "message", "Volunteer reply", 2, 0, say("Amazing. Someone from the team will reach out with ways to help.", Some("end")))
    .add("upd", "ask", "Email for updates", 1, 1, ask("What email should we send updates to?", "email", "email", "upd_ok", Some("bye"), None))
    .add("upd_ok", "action", "Join the list", 2, 1, acts(vec![tag("email_list"), goal("Joined the list")], "upd_thanks"))
    .add("upd_thanks", "message", "On the list", 3, 1, say("You are on the list. Thank you!", Some("end")))
    .add("bye", "message", "Bye", 1, 2, say("Anytime. Thanks for following along!", Some("end")))
    .add("end", "end", "End", 4, 0, json!({}));
    Template {
        key: "story_reply_thanks",
        name: "Story reply thank-you",
        description: "Someone replies to one of your stories. Thank them and offer a next step.",
        category: "Engagement",
        goal: "Next steps taken",
        needs: &[],
        refcode: None,
        fields: &[],
        triggers: vec![("story_reply", json!({ "keywords": [] }))],
        graph: b.graph("thanks"),
    }
}

fn welcome() -> Template {
    let mut b = B::new();
    b.add("hello", "message", "Front desk", 0, 0, json!({
        "parts": text("Hi {{first_name}}, thanks for writing to {{campaign}}! Real people read this inbox too. What can I help with?"),
        "quick_replies": [qr("vol", "Volunteer", "vol"), qr("events", "Events", "events"), qr("give", "Donate", "give"), qr("person", "Talk to a person", "person")],
        "other_reply_next": "person"
    }))
    .add("vol", "action", "Volunteer interest", 1, 0, acts(vec![tag("vol_lead"), json!({ "kind": "notify_team", "text": "{{name}} wants to volunteer." })], "vol_msg"))
    .add("vol_msg", "message", "Volunteer reply", 2, 0, say("Wonderful. Someone from the team will reach out with ways to help.", Some("end")))
    .add("events", "message", "Events", 1, 1, say("We post every event on our page. Comment RSVP on any event post and we will save you a spot.", Some("end")))
    .add("give", "message", "Donate", 1, 2, json!({ "parts": text("Thank you! You can give any amount on our secure ActBlue page:"), "buttons": [{ "id": "give", "title": "Donate", "action": "donate" }], "next": "end" }))
    .add("person", "handoff", "Pass to a person", 1, 3, json!({ "message": "Of course. A person from the team will reply here as soon as they can.", "note": "First-time messager asked for a person." }))
    .add("end", "end", "End", 3, 0, json!({}));
    Template {
        key: "welcome",
        name: "Welcome for first-time messagers",
        description: "Someone messages you for the first time. Greet them and offer the most common next steps.",
        category: "Engagement",
        goal: "Conversations started",
        needs: &[],
        refcode: Some("dm-welcome"),
        fields: &[],
        triggers: vec![("welcome", json!({}))],
        graph: b.graph("hello"),
    }
}

fn default_reply() -> Template {
    let mut b = B::new();
    b.add("hello", "message", "Default reply", 0, 0, choose(
        "Thanks for your message, {{first_name}}! A person from the team reads every message. Want someone to reply to this one?",
        vec![qr("yes", "Yes please", "person"), qr("no", "I am all set", "bye")],
    ))
    .add("person", "handoff", "Pass to a person", 1, 0, json!({ "message": "Got it. Someone from the team will reply here soon.", "note": "Asked for a reply from a person." }))
    .add("bye", "message", "All set", 1, 1, say("Sounds good. Thanks for reaching out!", Some("end")))
    .add("end", "end", "End", 2, 1, json!({}));
    Template {
        key: "default_reply",
        name: "Default reply with a person on standby",
        description: "Any message nothing else answered. Acknowledge it and offer a person. Sent at most once every 12 hours per person.",
        category: "Engagement",
        goal: "Messages acknowledged",
        needs: &[],
        refcode: None,
        fields: &[],
        triggers: vec![("default_reply", json!({ "cooldown_hours": 12 }))],
        graph: b.graph("hello"),
    }
}

fn endorsement() -> Template {
    let mut b = B::new();
    b.add("thanks", "message", "Thank them", 0, 0, choose(
        "Thank you so much for your support of {{candidate}}, {{first_name}}! Would you like to be listed as a supporter?",
        vec![qr("yes", "Yes, list me", "name"), qr("no", "Just saying thanks", "bye")],
    ))
    .add("name", "ask", "Name to list", 1, 0, json!({ "prompt": "Wonderful. What name (and title or group, if any) should we list?", "save_to": "endorsement_name", "validate": "text", "next": "email" }))
    .add("email", "ask", "Their email", 2, 0, ask("And an email so our team can confirm with you?", "email", "email", "save", Some("save"), Some("Skip")))
    .add("save", "action", "Tell the team", 3, 0, acts(vec![
        tag("endorser"), goal("Endorsement"),
        json!({ "kind": "create_task", "title": "Confirm the endorsement from {{field.endorsement_name}}" }),
    ], "done"))
    .add("done", "message", "Confirm", 4, 0, say("Thank you! Someone from the team will confirm with you before we list your name.", Some("end")))
    .add("bye", "message", "Thanks back", 1, 1, say("That means a lot. Thank you!", Some("end")))
    .add("end", "end", "End", 5, 0, json!({}));
    Template {
        key: "endorsement_thanks",
        name: "Endorsement thank-you",
        description: "Someone messages ENDORSE. Thank them and, if they want to be listed, collect the details for the team to confirm.",
        category: "Engagement",
        goal: "Endorsements",
        needs: &[],
        refcode: None,
        fields: &[("endorsement_name", "Name to list as a supporter", "text")],
        triggers: vec![("keyword", kw(&["endorse", "endorsement"]))],
        graph: b.graph("thanks"),
    }
}

fn press() -> Template {
    let mut b = B::new();
    b.add("hello", "message", "Acknowledge", 0, 0, say("Thanks for reaching out about a story. I will get you to the right person on our team.", Some("outlet")))
    .add("outlet", "ask", "Outlet", 1, 0, json!({ "prompt": "Which outlet are you with?", "save_to": "press_outlet", "validate": "text", "next": "email" }))
    .add("email", "ask", "Their email", 2, 0, ask("What is the best email to reach you?", "email", "email", "deadline", Some("deadline"), Some("Skip")))
    .add("deadline", "ask", "Deadline", 3, 0, json!({ "prompt": "And your deadline?", "save_to": "press_deadline", "validate": "text", "next": "save" }))
    .add("save", "action", "Tag it", 4, 0, acts(vec![tag("press"), goal("Press inquiry routed")], "person"))
    .add("person", "handoff", "Pass to a person", 5, 0, json!({
        "message": "Thank you. Our team has your request and will reply as soon as possible.",
        "note": "Press inquiry from {{field.press_outlet}}, deadline: {{field.press_deadline}}."
    }));
    Template {
        key: "press_inquiry",
        name: "Press inquiry routed to a person",
        description: "A reporter messages PRESS or INTERVIEW. Collect the outlet, email and deadline, then hand it to the team at once.",
        category: "Team",
        goal: "Press requests routed",
        needs: &[],
        refcode: None,
        fields: &[("press_outlet", "Press outlet", "text"), ("press_deadline", "Press deadline", "text")],
        triggers: vec![("keyword", kw(&["press", "reporter", "interview", "media inquiry"]))],
        graph: b.graph("hello"),
    }
}

fn polling_place() -> Template {
    let mut b = B::new();
    b.add("hello", "message", "Official lookup", 0, 0, json!({
        "parts": text("Good question, {{first_name}}. Your official polling place and hours are on your state's lookup page:"),
        "buttons": [{ "id": "lookup", "title": "Find my polling place", "action": "url", "url": "" }],
        "quick_replies": [qr("more", "I need more help", "person")],
        "wait_minutes": 30, "next": "end"
    }))
    .add("person", "handoff", "Pass to a person", 1, 0, json!({ "message": "Of course. A person from the team will reply here.", "note": "Needs help finding their polling place." }))
    .add("end", "end", "End", 1, 1, json!({}));
    Template {
        key: "polling_place",
        name: "Polling place help",
        description: "Someone asks where to vote. Send the official lookup page only; anything else goes to a person.",
        category: "Voters",
        goal: "Clicks to the official lookup",
        needs: &["Paste your state's official polling place lookup into the Find my polling place button."],
        refcode: None,
        fields: &[],
        triggers: vec![("keyword", kw(&["polling place", "where do i vote", "where to vote"]))],
        graph: b.graph("hello"),
    }
}

fn gotv() -> Template {
    let mut b = B::new();
    b.add("offer", "message", "Offer a reminder", 0, 0, choose(
        "Election Day is coming, {{first_name}}! Want us to remind you here?",
        vec![qr("yes", "Yes, remind me", "plan"), qr("no", "No thanks", "bye")],
    ))
    .add("plan", "ask", "How will they vote", 1, 0, json!({
        "prompt": "Got it. How are you planning to vote?", "save_to": "vote_plan", "validate": "text",
        "suggestions": ["Early", "By mail", "On Election Day", "Not sure"], "next": "save"
    }))
    .add("save", "action", "Save the plan", 2, 0, acts(vec![tag("gotv_reminder"), tag("plan_made"), goal("Vote plan made")], "thanks"))
    .add("thanks", "message", "Thanks", 3, 0, say("You are all set. We will send you a reminder here. Thank you for voting!", Some("end")))
    .add("bye", "message", "No reminder", 1, 1, say("No problem. Thanks for being a voter!", Some("end")))
    .add("end", "end", "End", 4, 0, json!({}));
    Template {
        key: "gotv_optin",
        name: "Get-out-the-vote reminder opt-in",
        description: "Someone comments or messages VOTE. Ask if they want a reminder, record how they plan to vote, and tag them for the reminder broadcast.",
        category: "Voters",
        goal: "Vote plans made",
        needs: &["Send the reminder later as a broadcast to people tagged gotv_reminder (Meta only allows it while their 24 hour window is open)."],
        refcode: None,
        fields: &[("vote_plan", "How they plan to vote", "text")],
        triggers: vec![("keyword", kw(&["vote", "remind me"])), ("comment", comment(&["vote", "plan"]))],
        graph: b.graph("offer"),
    }
}

fn check_in() -> Template {
    let mut b = B::new();
    b.add("name", "ask", "Their name", 0, 0, json!({ "prompt": "Welcome! Let's get you checked in. What is your full name?", "save_to": "name", "validate": "text", "next": "email" }))
    .add("email", "ask", "Their email", 1, 0, ask("Thanks, {{first_name}}. What email should we use to stay in touch?", "email", "email", "save", Some("save"), Some("Skip")))
    .add("save", "action", "Check them in", 2, 0, acts(vec![tag("checked_in"), goal("Event check-in")], "done"))
    .add("done", "message", "Checked in", 3, 0, say("You are checked in. Enjoy the event, and thank you for coming!", Some("end")))
    .add("end", "end", "End", 4, 0, json!({}));
    Template {
        key: "event_checkin",
        name: "Event check-in",
        description: "At an event, people scan a QR code or message CHECKIN. Take their name and email and mark them checked in.",
        category: "Events",
        goal: "Check-ins",
        needs: &["Make a QR code for the link word checkin under Growth tools and print it for the door."],
        refcode: None,
        fields: &[],
        triggers: vec![("keyword", kw(&["checkin", "check in"])), ("ref_link", json!({ "ref": "checkin" }))],
        graph: b.graph("name"),
    }
}

fn updates() -> Template {
    let mut b = B::new();
    b.add("email", "ask", "Their email", 0, 0, ask("Want campaign updates by email, {{first_name}}? Reply with your email address.", "email", "email", "save", Some("nope"), None))
    .add("save", "action", "Join the list", 1, 0, acts(vec![tag("email_list"), goal("Joined the list")], "thanks"))
    .add("thanks", "message", "On the list", 2, 0, say("Got it. You are on the list. Thank you!", Some("end")))
    .add("nope", "message", "No email", 1, 1, say("No problem. You can message UPDATES anytime to join.", Some("end")))
    .add("end", "end", "End", 3, 0, json!({}));
    Template {
        key: "get_updates",
        name: "Get updates list builder",
        description: "Someone comments or messages UPDATES. Collect their email for the campaign list.",
        category: "Lists",
        goal: "Emails collected",
        needs: &[],
        refcode: None,
        fields: &[],
        triggers: vec![("keyword", kw(&["updates", "subscribe"])), ("comment", comment(&["updates"]))],
        graph: b.graph("email"),
    }
}

fn story_mention() -> Template {
    let mut b = B::new();
    b.add("thanks", "message", "Thank them", 0, 0, choose(
        "Thank you for the shoutout, {{first_name}}! Sharing like this is how we win. Want to do one more thing?",
        vec![qr("vol", "Volunteer", "vol"), qr("give", "Chip in", "give"), qr("no", "That is all for now", "bye")],
    ))
    .add("vol", "action", "Volunteer interest", 1, 0, acts(vec![tag("sharer"), tag("vol_lead"), json!({ "kind": "notify_team", "text": "{{name}} shared us in their story and wants to volunteer." })], "vol_msg"))
    .add("vol_msg", "message", "Volunteer reply", 2, 0, say("Amazing. Someone from the team will reach out with ways to help.", Some("end")))
    .add("give", "message", "Donate", 1, 1, json!({ "parts": text("Thank you! Here is our secure ActBlue page:"), "buttons": [{ "id": "give", "title": "Chip in", "action": "donate" }], "next": "end" }))
    .add("bye", "message", "Thanks again", 1, 2, say("Thanks again for spreading the word!", Some("end")))
    .add("end", "end", "End", 3, 0, json!({}));
    Template {
        key: "story_mention_thanks",
        name: "Story mention thank-you",
        description: "Someone mentions you in their story. Thank them and offer a next step.",
        category: "Engagement",
        goal: "Next steps taken",
        needs: &[],
        refcode: Some("dm-story"),
        fields: &[],
        triggers: vec![("story_mention", json!({}))],
        graph: b.graph("thanks"),
    }
}

fn survey() -> Template {
    let mut b = B::new();
    b.add("issue", "ask", "Top issue", 0, 0, json!({
        "prompt": "{{candidate}} wants to hear from you, {{first_name}}. What matters most to you right now?",
        "save_to": "top_issue", "validate": "text",
        "suggestions": ["Cost of living", "Housing", "Schools", "Safety", "Something else"], "next": "why"
    }))
    .add("why", "ask", "In their words", 1, 0, json!({ "prompt": "Thanks. In a few words, what should {{candidate}} do about it?", "save_to": "survey_answer", "validate": "text", "skip_label": "Skip", "next": "save" }))
    .add("save", "action", "Save the answer", 2, 0, acts(vec![tag("survey_done"), goal("Survey answered")], "thanks"))
    .add("thanks", "message", "Thanks", 3, 0, say("Got it, thank you. The team reads every answer.", Some("end")))
    .add("end", "end", "End", 4, 0, json!({}));
    Template {
        key: "quick_survey",
        name: "Quick survey",
        description: "Someone messages SURVEY or replies to a survey story. Ask what matters most and why.",
        category: "Voters",
        goal: "Survey answers",
        needs: &[],
        refcode: None,
        fields: &[("top_issue", "Top issue", "text"), ("survey_answer", "Survey answer", "text")],
        triggers: vec![("keyword", kw(&["survey"]))],
        graph: b.graph("issue"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::graph::Graph;
    use crate::validate::{validate_with, Known};

    #[test]
    fn every_template_is_well_formed() {
        let ts = all();
        assert!(ts.len() >= 16);
        let mut keys = std::collections::HashSet::new();
        for t in &ts {
            assert!(keys.insert(t.key), "duplicate key {}", t.key);
            let g: Graph = serde_json::from_value(t.graph.clone()).unwrap_or_else(|e| panic!("{}: {e}", t.key));
            let fields = t.fields.iter().map(|f| f.0.to_string()).collect();
            let k = Known { fields: Some(fields), comment_started: t.triggers.iter().any(|x| x.0 == "comment"), ..Default::default() };
            let problems = validate_with(&g, &k);
            // Only the blanks the team must fill in may be errors.
            for p in problems.iter().filter(|p| p.is_error()) {
                assert!(
                    p.message.contains("square brackets") || p.message.contains("web address"),
                    "{}: {:?}",
                    t.key,
                    p
                );
                assert!(!t.needs.is_empty(), "{} has blanks but no needs", t.key);
            }
            for p in problems.iter().filter(|p| !p.is_error()) {
                assert!(!p.message.contains("Nothing leads"), "{}: {:?}", t.key, p);
                assert!(!p.message.contains("Nothing comes after"), "{}: {:?}", t.key, p);
            }
            for (kind, cfg) in &t.triggers {
                crate::triggers::clean_config(kind, cfg).unwrap_or_else(|e| panic!("{}: {}", t.key, e.reason()));
            }
            let all_text = serde_json::to_string(&t.graph).unwrap() + t.name + t.description;
            assert!(!all_text.contains('\u{2014}'), "{} has an em dash", t.key);
        }
    }
}
