//! Home's board and Notes: to-dos the team sent the candidate, announcements (one big one still waiting for the
//! candidate's Got it, one already read), and shared, private and sticky notes. Plain campaign logistics only: the
//! sample says nothing about the candidate's positions, office or record.

use hq_core::prelude::*;

use crate::util::*;
use crate::{Ctx, Person};

pub(crate) fn seed(tx: &Transaction, cx: &mut Ctx) -> Result<()> {
    let mut rng = Rng::new(0xB0A2D);
    let p = cx.people.clone();
    let now = cx.now;
    let today = cx.today;

    // ---- To-dos sent to the candidate (Team tasks assigned to them, made by someone else).
    // (title, notes, from, due in days, due time, priority, done)
    let todos: &[(&str, &str, &Person, Option<i64>, Option<&str>, i64, bool)] = &[
        (
            "Look over Sunday's forum briefing",
            "It's in Calendar, under Sunday. Ten minutes is plenty.",
            &p.staff,
            Some(0),
            Some("18:00"),
            2,
            false,
        ),
        (
            "Record a 30-second thank-you video for volunteers",
            "Phone video is fine. Jordan will add captions.",
            &p.digital,
            Some(1),
            Some("12:00"),
            1,
            false,
        ),
        (
            "Sign the volunteer appreciation cards",
            "They're on the front desk at the office.",
            &p.admin,
            Some(2),
            None,
            0,
            false,
        ),
        (
            "Call back the garden club host",
            "She asked about dates in January.",
            &p.staff,
            Some(-1),
            None,
            1,
            false,
        ),
        (
            "Pick a photo for the newsletter header",
            "",
            &p.digital,
            Some(4),
            None,
            0,
            false,
        ),
        (
            "Approve the year-end email draft",
            "",
            &p.digital,
            Some(-1),
            None,
            1,
            true,
        ),
    ];
    for (i, (title, notes, from, due, at, prio, done)) in todos.iter().enumerate() {
        let made = now - hours(30 - i as i64 * 3);
        let notes: Option<&str> = (!notes.is_empty()).then_some(*notes);
        let due_date = due.map(|d| ds(today + days(d)));
        let due_time = at.map(|s| s.to_string());
        let status = if *done { "done" } else { "todo" };
        let done_at = done.then(|| ts(now - hours(20)));
        ins(
            tx,
            "tasks",
            &[
                ("id", &sid(&mut rng, "tsk", made)),
                ("title", title),
                ("notes", &notes),
                ("status", &status),
                ("assignee_id", &p.candidate.id),
                ("due_date", &due_date),
                ("due_time", &due_time),
                ("priority", prio),
                ("sort", &(-(10.0 + i as f64))),
                ("created_by", &from.id),
                ("created_at", &ts(made)),
                ("updated_at", &ts(made)),
                ("done_at", &done_at),
            ],
        )?;
        cx.report.tasks += 1;
    }
    // Two the owner keeps for themselves.
    for (i, (title, due)) in [
        ("Confirm Saturday's office hours", 1i64),
        ("Order coffee for the phone bank", 3),
    ]
    .iter()
    .enumerate()
    {
        let made = now - hours(6 + i as i64);
        ins(
            tx,
            "tasks",
            &[
                ("id", &sid(&mut rng, "tsk", made)),
                ("title", title),
                ("status", &"todo"),
                ("assignee_id", &p.owner.id),
                ("due_date", &ds(today + days(*due))),
                ("priority", &0i64),
                ("sort", &(-(20.0 + i as f64))),
                ("created_by", &p.owner.id),
                ("created_at", &ts(made)),
                ("updated_at", &ts(made)),
            ],
        )?;
        cx.report.tasks += 1;
    }

    // ---- Announcements.
    let everyone: Vec<&Person> = vec![
        &p.owner,
        &p.admin,
        &p.staff,
        &p.candidate,
        &p.field,
        &p.digital,
        &p.viewer,
    ];
    // (headline, body, importance, audience, from, hours ago, recipients, read: recipient index -> hours ago read)
    struct Ann<'a> {
        headline: &'a str,
        body: &'a str,
        importance: &'a str,
        audience: &'a str,
        from: &'a Person,
        ago: i64,
        to: Vec<&'a Person>,
        read: Vec<(usize, i64)>,
    }
    let team_but = |me: &Person| -> Vec<&Person> {
        everyone.iter().copied().filter(|x| x.id != me.id).collect()
    };
    let anns = vec![
        Ann {
            headline: "Thursday call time moves to 2 PM",
            body: "Same list, same room. Riley has the new sheets ready in Fundraising. Press Got it so we know you saw this.",
            importance: "big",
            audience: "candidate",
            from: &p.owner,
            ago: 2,
            to: vec![&p.candidate],
            read: vec![],
        },
        Ann {
            headline: "Welcome to Campaign HQ",
            body: "Everything for the campaign now lives here: money, messages, the schedule and our to-dos. Ask in Team chat if anything is confusing.",
            importance: "big",
            audience: "team",
            from: &p.owner,
            ago: 96,
            to: team_but(&p.owner),
            read: vec![(0, 95), (1, 94), (2, 90), (3, 80), (4, 70)],
        },
        Ann {
            headline: "Saturday canvass: meet at the office at 9:30",
            body: "Clipboards and water are on the front table. Drivers, please text Avery when you leave.",
            importance: "normal",
            audience: "team",
            from: &p.field,
            ago: 5,
            to: team_but(&p.field),
            read: vec![(0, 4), (1, 3)],
        },
        Ann {
            headline: "Office closed Monday morning",
            body: "The building is doing maintenance until noon. Work from home that morning.",
            importance: "normal",
            audience: "team",
            from: &p.admin,
            ago: 30,
            to: team_but(&p.admin),
            read: vec![(0, 29), (1, 28), (2, 26), (3, 20), (4, 12)],
        },
    ];
    for a in &anns {
        let at = now - hours(a.ago);
        let id = sid(&mut rng, "ann", at);
        ins(
            tx,
            "announcements",
            &[
                ("id", &id),
                ("headline", &a.headline),
                ("body", &a.body),
                ("importance", &a.importance),
                ("audience", &a.audience),
                ("sent_by", &a.from.id),
                ("sent_at", &ts(at)),
            ],
        )?;
        for (k, who) in a.to.iter().enumerate() {
            let read = a
                .read
                .iter()
                .find(|(i, _)| *i == k)
                .map(|(_, h)| ts(now - hours(*h)));
            tx.execute(
                "INSERT OR IGNORE INTO announcement_recipients (announcement_id, user_id, read_at) VALUES (?1, ?2, ?3)",
                params![id, who.id, read],
            )?;
        }
    }

    // ---- Notes.
    // (owner, title, body, color, tags, share, team can edit, shared with [(person, can edit)], hours ago)
    struct Note<'a> {
        owner: &'a Person,
        title: &'a str,
        body: &'a str,
        color: &'a str,
        tags: &'a [&'a str],
        share: &'a str,
        team_edit: bool,
        with: Vec<(&'a Person, bool)>,
        ago: i64,
        // (person, pinned, sticky, x, y)
        prefs: Vec<(&'a Person, bool, bool, f64, f64)>,
    }
    let notes = vec![
        Note {
            owner: &p.field,
            title: "Saturday canvass drivers",
            body: "Need four drivers. Meet at the office at 9:30.\n- [x] Avery\n- [x] Casey\n- [ ] One more from the phone bank\n- [ ] Someone with a van for the signs\n\nRoutes and turf maps: https://example.org/turf",
            color: "butter",
            tags: &["canvass", "volunteers"],
            share: "team",
            team_edit: true,
            with: vec![],
            ago: 3,
            prefs: vec![(&p.owner, true, true, 0.02, 16.0), (&p.field, true, true, 0.02, 16.0)],
        },
        Note {
            owner: &p.admin,
            title: "Call time prep for Jane",
            body: "**Thursday, 2 PM**, the small conference room.\n- [x] Print the call sheets\n- [ ] Charge the spare phone\n- [ ] Water and a snack\n- [ ] Pens for notes\n\nThe sheets are in Fundraising, under Call time.",
            color: "mint",
            tags: &["call time"],
            share: "people",
            team_edit: false,
            with: vec![(&p.candidate, true), (&p.owner, false)],
            ago: 6,
            prefs: vec![(&p.candidate, true, true, 0.02, 16.0), (&p.admin, false, true, 0.02, 16.0)],
        },
        Note {
            owner: &p.candidate,
            title: "Things to ask the team",
            body: "- [ ] Who is driving me on Saturday?\n- [ ] When is the next volunteer thank-you event?\n- [x] Where do I find the call sheets?",
            color: "rose",
            tags: &[],
            share: "private",
            team_edit: false,
            with: vec![],
            ago: 20,
            prefs: vec![(&p.candidate, false, true, 0.36, 16.0)],
        },
        Note {
            owner: &p.candidate,
            title: "Thank-you list",
            body: "People to thank this week:\n- [ ] The garden club host\n- [ ] Saturday's drivers\n- [ ] The phone bank team",
            color: "lavender",
            tags: &["thank you"],
            share: "people",
            team_edit: false,
            with: vec![(&p.owner, true), (&p.admin, false)],
            ago: 28,
            prefs: vec![(&p.candidate, false, true, 0.70, 16.0)],
        },
        Note {
            owner: &p.digital,
            title: "Post ideas for next week",
            body: "- Volunteer of the week photo\n- Behind the scenes at the phone bank\n- **Reminder** about Saturday's canvass\n\nPhoto drive: www.example.org/photos",
            color: "sky",
            tags: &["social"],
            share: "team",
            team_edit: false,
            with: vec![],
            ago: 9,
            prefs: vec![(&p.digital, true, false, 0.0, 0.0)],
        },
        Note {
            owner: &p.owner,
            title: "Sunday forum logistics",
            body: "Doors open at 6:30. Arrive by 6:00.\n- [x] Confirm the room\n- [ ] Bring the banner\n- [ ] Two volunteers at the sign-in table\n- [ ] Water at the podium",
            color: "peach",
            tags: &["events"],
            share: "people",
            team_edit: false,
            with: vec![(&p.staff, true), (&p.candidate, false), (&p.viewer, false)],
            ago: 12,
            prefs: vec![(&p.owner, false, true, 0.36, 16.0), (&p.candidate, false, true, 0.02, 276.0)],
        },
        Note {
            owner: &p.staff,
            title: "Office supplies",
            body: "- [ ] Printer paper\n- [ ] Tape\n- [x] Clipboards\n- [ ] Coffee filters",
            color: "sage",
            tags: &["office"],
            share: "team",
            team_edit: true,
            with: vec![],
            ago: 40,
            prefs: vec![(&p.staff, false, true, 0.02, 16.0), (&p.owner, false, true, 0.70, 16.0)],
        },
        Note {
            owner: &p.owner,
            title: "Questions for Riley about the budget",
            body: "Private for now.\n- Can we move some of the print budget to digital?\n- When is the next filing due?",
            color: "slate",
            tags: &["budget"],
            share: "private",
            team_edit: false,
            with: vec![],
            ago: 50,
            prefs: vec![],
        },
    ];
    for (i, n) in notes.iter().enumerate() {
        let at = now - hours(n.ago);
        let id = sid(&mut rng, "not", at);
        let tags = serde_json::to_string(&n.tags)?;
        ins(
            tx,
            "notes",
            &[
                ("id", &id),
                ("owner_id", &n.owner.id),
                ("title", &n.title),
                ("body", &n.body),
                ("color", &n.color),
                ("tags_json", &tags),
                ("share", &n.share),
                ("team_can_edit", &(n.team_edit as i64)),
                ("version", &1i64),
                ("created_at", &ts(at - hours(24))),
                ("updated_at", &ts(at)),
                ("updated_by", &n.owner.id),
            ],
        )?;
        for (who, edit) in &n.with {
            tx.execute(
                "INSERT OR IGNORE INTO note_shares (note_id, user_id, can_edit) VALUES (?1, ?2, ?3)",
                params![id, who.id, *edit as i64],
            )?;
        }
        for (who, pinned, sticky, x, y) in &n.prefs {
            tx.execute(
                "INSERT OR IGNORE INTO note_prefs (note_id, user_id, pinned, sticky, x, y, z) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![id, who.id, *pinned as i64, *sticky as i64, x, y, i as i64 + 1],
            )?;
        }
    }
    Ok(())
}
