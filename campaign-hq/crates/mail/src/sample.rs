//! The sample mailbox: about 25 made-up emails in the sample candidate's inbox (logistics, a reporter, volunteers,
//! donors) over two addresses, two of them shared with the team, and the practice mailbox the browser tests connect to. Every person,
//! group and address here is made up (example.org / example.com); nothing is said about the real candidate.

use chrono::Duration as CDuration;
use hq_core::prelude::*;

use crate::standin::{self, Mailbox, StandinMail};
use crate::{store, text};

/// (hours ago, from name, from address, subject, body, thread id, unread, needs reply)
type S = (i64, &'static str, &'static str, &'static str, &'static str, &'static str, bool, bool);

const MAILS: &[S] = &[
    (1, "Avery Ellery", "avery.ellery@example.org", "Forum on Thursday: run of show",
     "Hi {first},\n\nHere is the run of show for Thursday's community forum at the Maple Street Community Center:\n\n- 6:00 doors open\n- 6:30 welcome from the neighborhood association\n- 6:40 each speaker has 5 minutes\n- 7:20 questions from the audience\n- 8:00 wrap up\n\nParking is behind the building. Could you confirm you can be there by 6:15?\n\nThanks,\nMorgan\nMaple Street Neighborhood Association", "forum", true, true),
    (3, "Priya Natarajan", "priya.n@example.com", "Interview request: transit story",
     "Hello {first},\n\nI'm a reporter with the Front Range Ledger (a made-up paper for this sample). I'm writing about bus service on the west side and would love 15 minutes with you by phone this week. Wednesday or Thursday afternoon works best for me; my deadline is Friday at noon.\n\nBest,\nPriya Natarajan\nFront Range Ledger", "press", true, true),
    (5, "Sam Ortiz", "sam.ortiz@example.org", "Re: Saturday canvass",
     "Got it, I'll bring the clipboards and the extra lit. See you at 9 at the coffee shop.\n\nSam", "canvass", false, false),
    (30, "Casey Brooks", "casey.brooks@example.org", "Saturday canvass",
     "Hi {first},\n\nWe have 14 volunteers signed up for Saturday's canvass. We start at 9:00 at the Bluebird Coffee lot. Can you stop by at 9:15 to say a few words before they head out?\n\nCasey", "canvass", false, false),
    (6, "Lena Fischer", "lena.fischer@example.com", "Thank you for the call",
     "{first},\n\nThank you for calling last week. It meant a lot to hear about the campaign from you directly. I've put my monthly gift in and I'm happy to host a small coffee at my place in January if that would help.\n\nWarmly,\nLena", "lena", true, true),
    (9, "Riverside Teachers Circle", "events@example.org", "Endorsement questionnaire due Friday",
     "Hello,\n\nA reminder that the Riverside Teachers Circle endorsement questionnaire is due this Friday at 5 pm. It is 12 short questions. You can reply to this email with your answers.\n\nThank you,\nThe Riverside Teachers Circle (a made-up group for this sample)", "questionnaire", true, true),
    (12, "Dana Whitfield", "dana.w@example.org", "Volunteer: I can make calls",
     "Hi! I met you at the farmers market. I'm retired and have time on weekday mornings. I'd be glad to make phone calls or help in the office. What's the best way to get started?\n\nDana", "dana", true, false),
    (14, "Ari Bennett", "ari.bennett@example.com", "Yard sign request",
     "Hi there, could I get a yard sign? My address is on file from when I donated. Thanks!\n\nAri", "yardsign", false, false),
    (20, "Jordan Mills", "jordan.mills@example.org", "Re: Phone bank room",
     "The back room at the union hall is free Tuesday and Thursday evenings next week. It fits about 20 people and has wifi. Want me to hold Tuesday?\n\nJordan", "phonebank", false, true),
    (44, "Casey Brooks", "casey.brooks@example.org", "Phone bank room",
     "Jordan, do you know if the union hall's back room is free for a phone bank next week?\n\nCasey", "phonebank", false, false),
    (26, "Hollis Grant", "hollis.grant@example.com", "Coffee next week?",
     "{first}, it was good to see you at the dinner. I'd like to talk more about the small business ideas you mentioned. Are you free for coffee next week? Monday or Tuesday morning is best for me.\n\nHollis", "hollis", false, true),
    (32, "Westside Food Bank", "volunteer@example.org", "Thank you for volunteering",
     "Thank you for helping sort donations on Saturday! Our volunteers packed 320 boxes that morning. We hope to see you again soon.\n\nWestside Food Bank (made-up sample group)", "foodbank", false, false),
    (38, "Maya Chen", "maya.chen@example.org", "Photos from the town hall",
     "Hi {first}, here are the photos from Tuesday's town hall: https://example.org/photos/townhall\n\nI picked my favorite 12. Let me know which ones you want on social.\n\nMaya", "photos", false, false),
    (46, "Elliot Park", "elliot.park@example.com", "Question about your housing plan",
     "Hello,\n\nI live in an older apartment building and rents keep going up. What would you do about it? I'd like to hear before I decide who to vote for.\n\nElliot", "elliot", false, true),
    (52, "Front Range Ledger", "newsletter@example.com", "Morning newsletter",
     "Today's headlines: snow expected this weekend, the city council meets Tuesday, and a new library branch opens in March. Read more at https://example.com/news\n\nYou are getting this because you signed up for the newsletter.", "newsletter1", false, false),
    (60, "Rosa Delgado", "rosa.delgado@example.org", "Endorsement letter attached",
     "Dear {first},\n\nOur neighborhood council voted last night to endorse you. The letter is attached. Congratulations, and let us know how we can help.\n\nRosa Delgado\nNorth Hills Neighborhood Council (made-up sample group)", "endorse", false, false),
    (70, "Theo Larsen", "theo.larsen@example.com", "Can't make Saturday",
     "Sorry, I have to work this Saturday so I can't canvass. Put me down for the next one?\n\nTheo", "theo", false, false),
    (80, "Casey Brooks", "casey.brooks@example.org", "Mailer proof for review",
     "Hi {first}, the printer sent the proof of the next mailer. Can you look it over by Wednesday? The only change from last time is the photo on the back.\n\nCasey", "mailer", false, true),
    (90, "Grace Huang", "grace.huang@example.org", "Re: Debate prep",
     "Notes from today's prep are in the shared folder. Big ones: slow down on the opening, and keep the closing to one minute.\n\nGrace", "debate", false, false),
    (110, "Nadia Rahman", "nadia.rahman@example.com", "Small donor thank-you cards",
     "I finished writing 40 thank-you cards to small donors. They're on your desk to sign whenever you have ten minutes.\n\nNadia", "cards", false, false),
    (130, "Owen Fletcher", "owen.fletcher@example.org", "Parade lineup",
     "The holiday parade lineup is out. The campaign is group 23, lining up at 9:30 on Elm Street. Bring warm clothes!\n\nOwen", "parade", false, false),
    (150, "City Clerk's Office (sample)", "clerk@example.org", "Reminder: finance report due",
     "This is a reminder that the next campaign finance report is due on the 15th. Reports can be filed online.\n\n(This is a made-up sample email.)", "clerk", false, false),
    (170, "Bea Simmons", "bea.simmons@example.com", "House party in January",
     "Hi {first}, my neighbors would love to meet you. Could we do a small house party in mid-January? I can host up to 25 people.\n\nBea", "bea", false, true),
    (190, "Front Range Ledger", "newsletter@example.com", "Weekend newsletter",
     "This weekend: the winter market, a free concert in the park, and road work on 6th Avenue. More at https://example.com/news", "newsletter2", false, false),
    (210, "Kai Brandt", "kai.brandt@example.org", "Students want to help",
     "Hello! Our college Democrats club has about 15 students who want to volunteer over winter break. Who should I talk to?\n\nKai", "kai", false, false),
];

/// Threads shared with the team in the sample.
const SHARED: &[(&str, &str)] = &[
    ("forum", "Run of show for Thursday. Casey, can you get me there by 6:15?"),
    ("press", "Reporter wants 15 minutes this week. Can someone set up a call?"),
];

/// The sample candidate's two addresses, and the conversations that came to the second one.
pub const ADDRESS: &str = "candidate@example.org";
pub const ADDRESS_2: &str = "hello@example.org";
const SECOND: &[&str] = &["questionnaire", "dana", "yardsign", "elliot", "theo", "kai", "bea", "newsletter1", "newsletter2"];

pub const PRACTICE_USER_2: &str = "practice.two@example.org";
pub const PRACTICE_PASSWORD_2: &str = "practice-password-two";
pub const PRACTICE_USER_3: &str = "practice.three@example.org";
pub const PRACTICE_PASSWORD_3: &str = "practice-password-three";
pub const PRACTICE_USER: &str = "practice@example.org";
pub const PRACTICE_PASSWORD: &str = "practice-password";

fn fill(s: &str, first: &str) -> String {
    s.replace("{first}", first)
}

fn conv(thread: &str) -> String {
    format!("sample:{thread}")
}

/// Removes the sample mailbox (only accounts marked sample).
pub async fn clear(state: &AppState) -> Result<()> {
    let owners: Vec<String> = state
        .db
        .call(|c| {
            let mut st = c.prepare("SELECT user_id FROM mail_accounts WHERE sample = 1")?;
            let v = st.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<Vec<String>>>()?;
            Ok(v)
        })
        .await?;
    for o in owners {
        store::wipe(state, &o).await?;
    }
    Ok(())
}

/// Takes one person's sample mailbox away: they connected a real address, and made-up email has no place beside it.
pub async fn clear_for(state: &AppState, user_id: &str) -> Result<()> {
    for a in crate::sync::accounts(state, user_id).await?.iter().filter(|a| a.sample) {
        store::wipe(state, &a.user_id).await?;
    }
    Ok(())
}

/// Puts the sample mailbox in the sample candidate's inbox. Skipped when the candidate has connected a real one.
/// Returns how many emails were added.
pub async fn seed(state: &AppState) -> Result<usize> {
    clear(state).await?;
    let cand: Option<(String, String)> = state
        .db
        .call(|c| {
            Ok(c.query_row(
                "SELECT id, name FROM users WHERE role = 'candidate' AND disabled_at IS NULL ORDER BY (email = 'candidate@example.org') DESC, created_at LIMIT 1",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?)
        })
        .await?;
    let Some((uid, name)) = cand else { return Ok(0) };
    if !crate::sync::accounts(state, &uid).await?.is_empty() {
        return Ok(0);
    }
    let first = name.split_whitespace().next().unwrap_or("there").to_string();
    let second = store::new_mailbox_id(&uid);
    let box_of = |thread: &str| if SECOND.contains(&thread) { (&second, ADDRESS_2) } else { (&uid, ADDRESS) };
    let (u2, s2) = (uid.clone(), second.clone());
    state
        .db
        .call(move |c| {
            for (id, address) in [(&u2, ADDRESS), (&s2, ADDRESS_2)] {
                c.execute(
                    "INSERT INTO mail_accounts (user_id, kind, address, provider, tls, status, connected_at, last_sync_at, sample)
                     VALUES (?1, 'imap', ?2, 'sample', 1, 'connected', ?3, ?3, 1)",
                    params![id, address, time::now()],
                )?;
            }
            Ok(())
        })
        .await?;
    let now = time::now_utc();
    let mut n = 0;
    for (i, (hours, name, addr, subject, body, thread, unread, _)) in MAILS.iter().enumerate() {
        let body = fill(body, &first);
        let (mailbox, address) = box_of(thread);
        let p = text::Parsed {
            from_name: name.to_string(),
            from_addr: addr.to_string(),
            to: format!("{first} <{address}>"),
            subject: subject.to_string(),
            snippet: text::snippet_of(&body),
            body,
            message_id: format!("sample-{i}@example.org"),
            date: (now - CDuration::hours(*hours)).timestamp(),
            to_addrs: vec![address.to_string()],
            attachments: (*thread == "endorse") as usize,
            files: if *thread == "endorse" { vec![text::File { index: 0, name: "Endorsement letter.txt".into(), mime: "text/plain".into(), size: LETTER.len(), small: false }] } else { Vec::new() },
            ..Default::default()
        };
        let at = time::fmt(now - CDuration::hours(*hours));
        if store::save(state, mailbox, &format!("sample:{i}"), &conv(thread), &at, *unread, &p, true).await? {
            n += 1;
        }
    }
    let needs: Vec<(String, String)> = MAILS
        .iter()
        .filter(|m| m.7)
        .map(|m| {
            let mailbox = box_of(m.5).0;
            (mailbox.clone(), store::thread_key(mailbox, &conv(m.5)))
        })
        .collect();
    let shares: Vec<(String, String)> = SHARED.iter().map(|(t, note)| (store::thread_key(&uid, &conv(t)), note.to_string())).collect();
    let u3 = uid.clone();
    state
        .db
        .tx(move |tx| {
            for (mb, k) in &needs {
                tx.execute("INSERT OR REPLACE INTO mail_threads (user_id, thread_key, needs_reply) VALUES (?1, ?2, 1)", params![mb, k])?;
            }
            for (k, note) in &shares {
                tx.execute(
                    "INSERT INTO mail_shares (id, owner_id, thread_key, audience, note, created_at, sample) VALUES (?1, ?2, ?3, 'team', ?4, ?5, 1)",
                    params![ids::new_id("shr"), u3, k, note, time::now()],
                )?;
            }
            Ok(())
        })
        .await?;
    Ok(n)
}

/// A one-line PDF and a small picture, for the practice emails that have something attached.
pub const PDF: &[u8] = b"%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 120]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj\n4 0 obj<</Length 51>>stream\nBT /F1 14 Tf 20 60 Td (Practice: run of show) Tj ET\nendstream endobj\n5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n";
pub const PNG: &[u8] = &[
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 0x1f, 0x15, 0xc4, 0x89, 0, 0, 0, 0x0d, 0x49, 0x44,
    0x41, 0x54, 0x78, 0x9c, 0x63, 0x64, 0x60, 0xf8, 0xcf, 0, 0, 2, 7, 1, 1, 0x86, 0x5c, 0x0b, 0x2d, 0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
];

/// The sample letter attached to one of the sample emails.
pub const LETTER: &str = "North Hills Neighborhood Council (made-up sample group)\n\nThe council voted to endorse the campaign.\n";

/// The sample email that has the letter on it, whole.
pub fn letter_email() -> Vec<u8> {
    standin::email_with("Rosa Delgado <rosa.delgado@example.org>", ADDRESS, "Endorsement letter attached", "The letter is attached.", "sample-letter@example.org", None, 0, &[("Endorsement letter.txt", "text/plain", LETTER.as_bytes())])
}

/// The practice mailbox (dev mode with `HQ_MAIL_STANDIN=1`): a few made-up emails behind a made-up password.
pub fn practice_mailbox() -> Mailbox {
    let now = time::now_utc().timestamp();
    let me = PRACTICE_USER;
    let mails = vec![
        StandinMail {
            uid: 11,
            seen: false,
            deleted: false,
            at: now - 3600,
            raw: standin::email_with(
                "Avery Ellery <avery.ellery@example.org>",
                me,
                "Forum on Thursday: run of show",
                "Hi,\n\nDoors open at 6:00 and the forum starts at 6:30 at the Maple Street Community Center. Could you be there by 6:15?\n\nAvery",
                "practice-forum@example.org",
                None,
                now - 3600,
                &[("Run of show.pdf", "application/pdf", PDF), ("Map.png", "image/png", PNG)],
            ),
        },
        StandinMail {
            uid: 12,
            seen: false,
            deleted: false,
            at: now - 7200,
            raw: standin::email(
                "Priya Natarajan <priya.n@example.com>",
                me,
                "Interview request: transit story",
                "Hello,\n\nI'd love 15 minutes by phone this week about bus service. My deadline is Friday at noon.\n\nPriya",
                "practice-press@example.org",
                None,
                now - 7200,
            ),
        },
        StandinMail {
            uid: 13,
            seen: true,
            deleted: false,
            at: now - 86_400,
            raw: b"From: Westside Food Bank <volunteer@example.org>\r\nTo: practice@example.org\r\nSubject: Thank you for volunteering\r\nMessage-ID: <practice-food@example.org>\r\nMIME-Version: 1.0\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<html><head><style>p{color:red}</style><script>alert('no')</script></head><body><p>Thank you for helping on <b>Saturday</b>!</p><p>See the photos at <a href=\"https://example.org/photos\">our page</a>.</p></body></html>\r\n".to_vec(),
        },
    ];
    let two = PRACTICE_USER_2;
    let second = vec![
        StandinMail {
            uid: 21,
            seen: false,
            deleted: false,
            at: now - 1800,
            raw: format!(
                "From: Sam Ortiz <sam.ortiz@example.org>\r\nTo: {two}, Casey Brooks <casey.brooks@example.org>\r\nCc: Dana Whitfield <dana.w@example.org>\r\nSubject: Volunteer shifts next week\r\nDate: {}\r\nMessage-ID: <practice-shifts-2@example.org>\r\nIn-Reply-To: <practice-shifts-1@example.org>\r\nReferences: <practice-shifts-1@example.org>\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nWe need four more people on Tuesday evening. Can you ask your list?\r\n\r\nSam\r\n",
                chrono::DateTime::from_timestamp(now - 1800, 0).unwrap_or_default().to_rfc2822()
            )
            .into_bytes(),
        },
        StandinMail {
            uid: 22,
            seen: true,
            deleted: false,
            at: now - 90_000,
            raw: standin::email("Lena Fischer <lena.fischer@example.com>", two, "Coffee in January", "I'd be glad to host a small coffee. Would the 14th work?\n\nLena", "practice-coffee@example.com", None, now - 90_000),
        },
    ];
    let mut one = standin::Person::gmail(me, PRACTICE_PASSWORD, mails);
    // Only in All Mail: older than what is kept here, for trying "Search all of my email".
    let old = now - 200 * 86_400;
    one.put(
        "All Mail",
        standin::email("Harbor Street Neighbors <neighbors@example.org>", me, "Garden party photos", "Thank you for coming to the garden party in the spring. We hope to see you next year.", "practice-garden@example.org", None, old),
        old,
        true,
    );
    let two = standin::Person::gmail(two, PRACTICE_PASSWORD_2, second);
    let me = PRACTICE_USER_3;
    let third = [
        (31, false, 5_400, "Noor Haddad <noor.haddad@example.org>", "Yard signs are in", "The first box of yard signs came today. Where should I keep them?\n\nNoor"),
        (32, true, 180_000, "Riverside Library <events@example.org>", "Your room is booked", "The meeting room is yours on the 20th from 5 to 7.\n\nRiverside Library"),
    ]
    .map(|(uid, seen, ago, from, subject, body)| StandinMail {
        uid,
        seen,
        deleted: false,
        at: now - ago,
        raw: standin::email(from, me, subject, body, &format!("practice-three-{uid}@example.org"), None, now - ago),
    });
    let three = standin::Person::gmail(me, PRACTICE_PASSWORD_3, third.to_vec());
    Mailbox { people: vec![one, two, three], ..Default::default() }
}

/// The texts in the sample mailbox (for the tests that check no real person is named).
pub fn all_text() -> String {
    let mut s = String::new();
    for m in MAILS {
        s.push_str(&format!("{} {} {} {}\n", m.1, m.2, m.3, m.4));
    }
    for (_, n) in SHARED {
        s.push_str(n);
        s.push('\n');
    }
    s
}
