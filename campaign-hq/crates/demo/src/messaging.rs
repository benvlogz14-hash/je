//! Messaging setup: the two simulator channels, tags, custom fields, posts, saved audiences and saved replies, and the
//! plan for about 400 people (written by the automation seeder together with their conversations).

use std::collections::HashSet;

use hq_core::chrono::DateTime;
use hq_core::chrono::Utc;
use hq_core::prelude::*;

use crate::names::*;
use crate::util::*;
use crate::Ctx;

/// What brought a person into the inbox; decides their conversation.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum Story {
    Welcome,
    Donate,
    Volunteer,
    Comment,
    Rsvp,
    YardSign,
    StoryMention,
    Question,
}

#[derive(Clone, Debug)]
#[allow(dead_code)]
pub(crate) struct Contact {
    pub id: String,
    pub channel_id: String,
    pub instagram: bool,
    pub external_id: String,
    pub name: String,
    pub first: String,
    pub username: Option<String>,
    pub email: Option<String>,
    pub phone: Option<String>,
    pub zip: Option<String>,
    pub town: String,
    pub issue: &'static str,
    pub first_seen: DateTime<Utc>,
    pub story: Story,
    pub donor: Option<usize>,
    /// Ties this person's conversation to one of their gifts (index into `cx.gifts`).
    pub gift: Option<usize>,
    pub tags: Vec<&'static str>,
    pub fields: serde_json::Map<String, Value>,
    pub is_follower: Option<bool>,
    pub follower_count: Option<i64>,
    pub source: String,
    pub opt_out: bool,
    pub blocked: bool,
    /// Wants a person: ends with an unanswered question in the inbox.
    pub needs_human: bool,
    pub assigned_to: Option<String>,
}

pub(crate) const TAGS: &[(&str, &str)] = &[
    ("volunteer", "sage"),
    ("donor", "mint"),
    ("monthly donor", "mint"),
    ("yard sign", "butter"),
    ("event rsvp", "peach"),
    ("healthcare", "rose"),
    ("schools", "sky"),
    ("environment", "sage"),
    ("cost of living", "peach"),
    ("needs reply", "rose"),
    ("press", "lavender"),
    ("vip", "butter"),
    ("story sharer", "lavender"),
    ("updates", "sky"),
    ("door knock", "sage"),
    ("from comment", "slate"),
];

pub(crate) const ISSUES: &[(&str, &str)] = &[
    ("Schools", "schools"),
    ("Healthcare", "healthcare"),
    ("Cost of living", "cost of living"),
    ("Environment", "environment"),
    ("Housing", "cost of living"),
];

/// Posts on the sample accounts: (channel is Instagram, external id, kind, caption, days ago).
pub(crate) const POSTS: &[(bool, &str, &str, &str, i64)] = &[
    (true, "sim_post_101", "reel", "Knocking doors in Guilford this morning. Thank you to everyone who came out!", 150),
    (true, "sim_post_102", "post", "Our schools need fair funding. Here is what I will fight for in Hartford.", 120),
    (true, "sim_post_103", "reel", "Comment PLAN and I will send you my plan to lower costs for shoreline families.", 11),
    (true, "sim_post_104", "post", "Thank you, Shoreline Teachers, for your endorsement!", 70),
    (true, "sim_post_105", "post", "Clean water and protected marshes: my plan for our coast.", 45),
    (true, "sim_post_106", "reel", "A day on the campaign trail, in 30 seconds.", 25),
    (true, "sim_post_107", "post", "Year-end match: every gift doubled until December 31.", 4),
    (true, "sim_post_108", "story", "Join us Saturday at 10 at the Branford office.", 1),
    (false, "sim_fbpost_201", "post", "We launched! Thank you to the 200 neighbors who joined us on the Branford green.", 540),
    (false, "sim_fbpost_202", "post", "Town hall on healthcare costs, Thursday at 7 in Madison.", 60),
    (false, "sim_fbpost_203", "post", "Comment PLAN to get Jane's plan for lowering costs.", 11),
    (false, "sim_fbpost_204", "post", "End-of-year toast in Madison: all are welcome.", 6),
];

pub(crate) fn seed(tx: &Transaction, cx: &mut Ctx) -> Result<()> {
    let mut rng = Rng::new(0x1A_2026);
    let t0 = cx.now - days(290);

    // Channels.
    let ig = sid(&mut rng, "chn", t0);
    let fb = sid(&mut rng, "chn", t0);
    for (id, name, username, platform, ext) in [
        (&ig, "@janedoe.sample (simulator)", "janedoe.sample", "instagram", "sim_ig_account"),
        (&fb, "Jane Doe for State Senate (simulator)", "janedoesample", "messenger", "sim_fb_page"),
    ] {
        ins(
            tx,
            "msg_channels",
            &[
                ("id", id),
                ("kind", &"simulator"),
                ("name", &name),
                ("external_id", &ext),
                ("username", &username),
                ("status", &"connected"),
                ("config_json", &js(&json!({ "platform": platform, "simulator": true, "sample": true }))),
                ("connected_at", &ts(t0)),
                ("connected_by", &cx.people.digital.id),
                // Made "now" so the Channels module's own phone simulator account, when it exists, stays the oldest
                // simulator and keeps being the one the simulator page uses.
                ("created_at", &ts(cx.now)),
            ],
        )?;
    }
    cx.channel_ig = ig.clone();
    cx.channel_fb = fb.clone();

    // Tags and fields.
    for (name, tone) in TAGS {
        ins_new(
            tx,
            "msg_tags",
            &[("id", &sid(&mut rng, "tag", t0)), ("name", name), ("tone", tone), ("created_at", &ts(t0))],
        )?;
    }
    let towns: Vec<&str> = DISTRICT_TOWNS.iter().map(|t| t.0).collect();
    for (key, label, kind, options) in [
        ("town", "Town", "choice", Some(json!(towns))),
        ("issue", "Issue they care about", "choice", Some(json!(ISSUES.iter().map(|i| i.0).collect::<Vec<_>>()))),
        (
            "volunteer_interest",
            "How they want to help",
            "choice",
            Some(json!(["Door knocking", "Phone banking", "Host an event", "Social media"])),
        ),
        ("rsvp_event", "Event they said yes to", "text", None),
        ("address", "Street address (for yard signs)", "text", None),
    ] {
        ins_new(
            tx,
            "msg_fields",
            &[
                ("key", &key),
                ("label", &label),
                ("type", &kind),
                ("options_json", &options.as_ref().map(js)),
                ("created_at", &ts(t0)),
            ],
        )?;
    }

    // Posts.
    for (is_ig, ext, kind, caption, ago) in POSTS {
        let at = cx.now - days(*ago) - hours(3);
        ins(
            tx,
            "msg_posts",
            &[
                ("id", &sid(&mut rng, "pst", at)),
                ("channel_id", if *is_ig { &ig } else { &fb }),
                ("external_id", ext),
                ("kind", kind),
                ("caption", caption),
                ("permalink", &format!("https://www.instagram.com/p/{ext}/")),
                ("posted_at", &ts(at)),
            ],
        )?;
    }

    // Saved audiences and saved replies.
    for (name, r) in [
        ("Volunteers", rules("all", &[("tag", "has", json!("volunteer"))])),
        ("Donors we can message now", rules("all", &[("is_donor", "is", json!(true)), ("can_message_now", "is", json!(true))])),
        ("People who want updates", rules("all", &[("tag", "has", json!("updates")), ("opted_out", "is", json!(false))])),
        ("Guilford and Madison", rules("any", &[("field.town", "is", json!("Guilford")), ("field.town", "is", json!("Madison"))])),
        ("Waiting on a reply", rules("all", &[("tag", "has", json!("needs reply"))])),
    ] {
        ins(
            tx,
            "msg_segments",
            &[
                ("id", &sid(&mut rng, "seg", t0)),
                ("name", &name),
                ("filter_json", &js(&r)),
                ("created_by", &cx.people.digital.id),
                ("created_at", &ts(t0 + days(10))),
            ],
        )?;
    }
    for (title, body, shortcut) in [
        ("Thanks for reaching out", "Thanks so much for reaching out, {{first_name}}! Let me check and get right back to you.", "thanks"),
        ("Volunteer sign-up", "We would love your help! You can sign up for a shift here: https://janedoe.example/volunteer", "vol"),
        ("Yard sign", "Happy to get you a yard sign. What's the street address?", "sign"),
        ("Where to vote", "You can look up your polling place on the Secretary of the State's website. Want me to send the link?", "vote"),
        ("Event details", "Our next event is the end-of-year toast in Madison. Want the address?", "event"),
        ("Press questions", "For press questions, please email press@janedoe.example and we will get right back to you.", "press"),
    ] {
        ins(
            tx,
            "msg_canned",
            &[
                ("id", &sid(&mut rng, "cnd", t0)),
                ("title", &title),
                ("body", &body),
                ("shortcut", &shortcut),
                ("created_by", &cx.people.staff.id),
                ("created_at", &ts(t0 + days(12))),
            ],
        )?;
    }

    // The people: 260 on Instagram, 140 on Messenger.
    let dm_donors: Vec<usize> = cx
        .gifts
        .iter()
        .enumerate()
        .filter(|(_, g)| g.refcode.as_deref() == Some("ig_dm_donate") && !g.refunded)
        .map(|(i, _)| i)
        .collect();
    let mut used_donors: HashSet<usize> = HashSet::new();
    let mut dm_iter = dm_donors.into_iter().rev();
    let mut out: Vec<Contact> = Vec::with_capacity(400);
    for i in 0..400usize {
        let instagram = i % 20 < 13;
        let channel_id = if instagram { ig.clone() } else { fb.clone() };
        let story = if instagram {
            rng.pick_w(&[
                (Story::Welcome, 0.13),
                (Story::Donate, 0.15),
                (Story::Volunteer, 0.13),
                (Story::Comment, 0.22),
                (Story::Rsvp, 0.09),
                (Story::YardSign, 0.07),
                (Story::StoryMention, 0.08),
                (Story::Question, 0.13),
            ])
        } else {
            rng.pick_w(&[
                (Story::Welcome, 0.2),
                (Story::Donate, 0.16),
                (Story::Volunteer, 0.15),
                (Story::Comment, 0.12),
                (Story::Rsvp, 0.12),
                (Story::YardSign, 0.1),
                (Story::Question, 0.15),
            ])
        };
        let age_days = (1.0 - rng.f().powf(0.55)) * 265.0;
        let mut first_seen = cx.now - days(age_days as i64) - mins(rng.range(0, 600));
        if story == Story::Comment && rng.chance(0.7) {
            // The PLAN reel took off eleven days ago.
            first_seen = cx.now - days(11) + hours(rng.range(0, 30)) + mins(rng.range(0, 59));
        }
        // Donor ties: people who gave through the DM donate flow, plus some who gave another way.
        let (mut donor, mut gift) = (None, None);
        if story == Story::Donate {
            for gi in dm_iter.by_ref() {
                let di = cx.gifts[gi].donor;
                if used_donors.insert(di) {
                    donor = Some(di);
                    gift = Some(gi);
                    first_seen = cx.gifts[gi].paid_at - mins(rng.range(4, 40));
                    break;
                }
            }
        } else if rng.chance(0.13) {
            let di = rng.range(0, cx.donors.len() as i64) as usize;
            if used_donors.insert(di) {
                donor = Some(di);
            }
        }
        let (first, last) = match donor {
            Some(di) => (cx.donors[di].first.clone(), cx.donors[di].last.clone()),
            None => (rng.pick(FIRST).to_string(), rng.pick(LAST).to_string()),
        };
        let name = format!("{first} {last}");
        let (town, zip) = match donor {
            Some(di) if cx.donors[di].state == "CT" => (cx.donors[di].city.clone(), cx.donors[di].zip.clone()),
            _ => {
                let t = rng.pick(DISTRICT_TOWNS);
                (t.0.to_string(), t.1.to_string())
            }
        };
        let username = instagram.then(|| {
            let style = rng.range(0, 3);
            match style {
                0 => format!("{}{}{}", first.to_lowercase(), last.to_lowercase(), rng.range(1, 99)),
                1 => format!("{}_{}", first.to_lowercase(), town.to_lowercase().replace(' ', "")),
                _ => format!("{}.{}", &first[..1].to_lowercase(), last.to_lowercase()),
            }
        });
        let issue = rng.pick(ISSUES);
        let mut tags: Vec<&'static str> = vec![issue.1];
        if donor.is_some() {
            tags.push("donor");
            if donor.map(|d| cx.donors[d].recurring_active).unwrap_or(false) {
                tags.push("monthly donor");
            }
        }
        if story == Story::Comment {
            tags.push("from comment");
        }
        let source = match story {
            Story::Welcome => {
                if rng.chance(0.3) {
                    tags.push("door knock");
                    "ref:doors".to_string()
                } else {
                    "dm".to_string()
                }
            }
            Story::Donate => "keyword:DONATE".into(),
            Story::Volunteer => "keyword:VOLUNTEER".into(),
            Story::Comment => format!("comment:{}", if instagram { "sim_post_103" } else { "sim_fbpost_203" }),
            Story::Rsvp => "keyword:RSVP".into(),
            Story::YardSign => "keyword:SIGN".into(),
            Story::StoryMention => "story".into(),
            Story::Question => "dm".into(),
        };
        if i % 47 == 5 {
            tags.push("vip");
        }
        if i % 89 == 7 {
            tags.push("press");
        }
        let mut fields = serde_json::Map::new();
        fields.insert("town".into(), json!(town));
        fields.insert("issue".into(), json!(issue.0));
        let email = donor.map(|d| cx.donors[d].email.clone());
        let phone = donor.and_then(|d| Some(cx.donors[d].phone.clone()).filter(|p| !p.is_empty()));
        let recent = (cx.now - first_seen).num_hours() < 72;
        let needs_human = (story == Story::Question && (recent || rng.chance(0.15))) || (recent && rng.chance(0.2));
        out.push(Contact {
            id: sid(&mut rng, "con", first_seen),
            channel_id,
            instagram,
            external_id: format!("sim_{}_{:06}", if instagram { "ig" } else { "fb" }, 104_300 + i * 7),
            name,
            first,
            username,
            email,
            phone,
            zip: Some(zip),
            town,
            issue: issue.0,
            first_seen,
            story,
            donor,
            gift,
            tags,
            fields,
            is_follower: instagram.then(|| rng.chance(0.72)),
            follower_count: instagram.then(|| rng.range(40, 2400)),
            source,
            opt_out: i % 53 == 11,
            blocked: i % 197 == 13,
            needs_human,
            assigned_to: None,
        });
    }
    // A few conversations in the last day or two that wait for a teammate, so the inbox has work in it.
    let mut k = 0;
    for c in out.iter_mut().filter(|c| c.story == Story::Question && !c.opt_out && !c.blocked).take(14) {
        c.first_seen = cx.now - hours(2 + k * 3) - mins(k * 7);
        c.needs_human = true;
        k += 1;
    }
    let assignees = [cx.people.staff.id.clone(), cx.people.digital.id.clone(), cx.people.field.id.clone()];
    for (n, c) in out.iter_mut().filter(|c| c.needs_human).enumerate() {
        if !c.tags.contains(&"needs reply") {
            c.tags.push("needs reply");
        }
        if n % 3 != 2 {
            c.assigned_to = Some(assignees[n % assignees.len()].clone());
        }
    }
    out.sort_by_key(|c| c.first_seen);
    cx.contacts = out;
    cx.report.contacts = cx.contacts.len();
    Ok(())
}
