//! "Remove the sample data" takes every made-up record away, in every module, and leaves what is real. The program on
//! someone's own computer starts without any of it.

use hq_core::prelude::*;
use hq_devkit::test::{app, TestApp};
use std::collections::BTreeMap;

fn counts(t: &TestApp) -> BTreeMap<String, i64> {
    let c = t.conn();
    let mut st = c.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").unwrap();
    let names: Vec<String> = st.query_map([], |r| r.get(0)).unwrap().map(|r| r.unwrap()).collect();
    names
        .into_iter()
        .map(|t| {
            let n = c.query_row(&format!("SELECT COUNT(*) FROM \"{t}\""), [], |r| r.get(0)).unwrap_or(-1);
            (t, n)
        })
        .collect()
}

/// Bookkeeping that is not a record of the campaign.
const NOT_RECORDS: &[&str] = &["activity", "imp_layouts", "invites", "secrets", "sessions", "settings"];

fn left(before: &BTreeMap<String, i64>, after: &BTreeMap<String, i64>) -> Vec<String> {
    after
        .iter()
        .filter(|(k, n)| **n > before.get(*k).copied().unwrap_or(0) && !NOT_RECORDS.contains(&k.as_str()))
        .map(|(k, n)| format!("{k}: {n}"))
        .collect()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn removing_the_sample_data_leaves_what_is_real() {
    let t = app(hq_server::modules()).await;
    let before = counts(&t);
    hq_demo::set_candidate(&t.state, "Pat Example").await.unwrap();
    hq_server::seed_demo(&t.state).await.unwrap();
    // A real address beside the sample ones, with one email in it, and an event of the team's own.
    let owner = t.as_role(Role::Owner);
    let (s, e) = owner.post("/api/schedule/events", json!({ "title": "A real event", "date": "2026-12-28", "start_time": "10:00" })).await;
    assert_eq!(s, 201, "{e}");
    {
        let c = t.conn();
        let cand: String = c.query_row("SELECT id FROM users WHERE email = 'candidate@example.org'", [], |r| r.get(0)).unwrap();
        c.execute(
            "INSERT INTO mail_accounts (user_id, kind, address, provider, tls, status, connected_at) VALUES (?1, 'imap', 'real@example.com', 'gmail', 1, 'connected', '2026-12-24T00:00:00Z')",
            [format!("{cand}~real")],
        )
        .unwrap();
        c.execute(
            "INSERT INTO mail_messages (id, user_id, external_id, thread_key, received_at, nonce, sealed, created_at) VALUES ('m1', ?1, 'imap:1:1', 'k', '2026-12-24T00:00:00Z', x'00', x'00', '2026-12-24T00:00:00Z')",
            [format!("{cand}~real")],
        )
        .unwrap();
    }
    let (s, b) = owner.post("/api/team/data/sample", json!({ "on": false })).await;
    assert_eq!(s, 200, "{b}");
    let c = t.conn();
    let one = |sql: &str| c.query_row(sql, [], |r| r.get::<_, String>(0)).unwrap();
    assert_eq!(one("SELECT group_concat(address) FROM mail_accounts"), "real@example.com");
    assert_eq!(one("SELECT group_concat(id) FROM mail_messages"), "m1");
    assert_eq!(one("SELECT group_concat(title) FROM sch_events"), "A real event");
    c.execute_batch("DELETE FROM mail_accounts; DELETE FROM mail_messages; DELETE FROM sch_events;").unwrap();
    let mut rest = left(&before, &counts(&t));
    rest.retain(|r| !r.starts_with("sch_changes"));
    assert!(rest.is_empty(), "left behind: {rest:#?}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_program_on_a_computer_starts_real() {
    let t = app(hq_server::modules()).await;
    hq_demo::set_candidate(&t.state, "Pat Example").await.unwrap();
    hq_demo::set_owner(&t.state, "Sam").await.unwrap();
    // One an older program filled with the sample.
    hq_server::seed_demo(&t.state).await.unwrap();
    hq_demo::start_real(&t.state, Some("America/Denver")).await.unwrap();
    let c = t.conn();
    let people: String = c.query_row("SELECT group_concat(name, ', ') FROM (SELECT name FROM users WHERE disabled_at IS NULL ORDER BY name)", [], |r| r.get(0)).unwrap();
    assert_eq!(people, "Pat Example, Sam");
    for table in ["ab_contributions", "msg_contacts", "sch_events", "mail_accounts", "fld_voters", "ppl_people"] {
        let n: i64 = c.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0)).unwrap();
        assert_eq!(n, 0, "{table}");
    }
    let camp = Campaign::load(&t.state).await.unwrap();
    assert_eq!((camp.name.as_str(), camp.timezone.as_str()), ("Pat Example Campaign", "America/Denver"));
    for f in ["office", "committee_name", "paid_for_by"] {
        assert_eq!(t.state.settings.get::<String>(&format!("campaign.{f}")).await.unwrap(), None, "{f} is left for the campaign to type");
    }
    assert!(!t.state.settings.get_or("campaign.sample_data", true).await.unwrap());
}

fn set_by(c: &hq_core::rusqlite::Connection, key: &str, value: Value, by: &str) {
    c.execute(
        "INSERT INTO settings (key, value, updated_at, updated_by) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by",
        params![key, value.to_string(), time::now(), by],
    )
    .unwrap();
}

fn text(c: &hq_core::rusqlite::Connection, sql: &str) -> String {
    c.query_row(sql, [], |r| r.get::<_, Option<String>>(0)).optional().unwrap().flatten().unwrap_or_default()
}

fn num(c: &hq_core::rusqlite::Connection, sql: &str) -> i64 {
    c.query_row(sql, [], |r| r.get(0)).unwrap()
}

/// Ids the sample made, anywhere in any table but the activity feed (which says what people did).
fn sample_ids(c: &hq_core::rusqlite::Connection) -> Vec<String> {
    let mut st = c.prepare("SELECT m.name, p.name FROM sqlite_master m, pragma_table_info(m.name) p WHERE m.type = 'table' AND m.name NOT LIKE 'sqlite_%' AND m.name != 'activity'").unwrap();
    let cols: Vec<(String, String)> = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).unwrap().map(|r| r.unwrap()).collect();
    cols.into_iter()
        .filter(|(t, col)| num(c, &format!("SELECT COUNT(*) FROM \"{t}\" WHERE typeof(\"{col}\") = 'text' AND \"{col}\" GLOB '*_??????????5amp1e??????????*'")) > 0)
        .map(|(t, col)| format!("{t}.{col}"))
        .collect()
}

/// The hourly jobs that make things out of what they find.
async fn background(t: &TestApp) {
    for k in ["finance.compliance", "finance.reminders", "finance.recurring", "schedule.reminders", "people.sync"] {
        if t.state.jobs.registry().has(k) {
            t.state.jobs.enqueue(k, json!({})).await.unwrap();
        }
    }
    t.run_jobs().await;
}

/// A copy the older program filled, used for a while (its jobs ran), with the team's own things in it.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_used_sample_copy_turns_real_and_keeps_what_people_did() {
    let t = app(hq_server::modules()).await;
    hq_demo::set_candidate(&t.state, "Pat Example").await.unwrap();
    hq_demo::set_owner(&t.state, "Sam").await.unwrap();
    hq_server::seed_demo(&t.state).await.unwrap();
    t.state.settings.set("demo.launch_sample", &2, None).await.unwrap();
    // An older program wrote none of this down.
    for k in ["demo.wrote", "demo.names", "demo.made_people"] {
        t.state.settings.delete(k).await.unwrap();
    }
    background(&t).await;
    assert!(num(&t.conn(), "SELECT COUNT(*) FROM sch_events WHERE ref_type = 'compliance'") > 0, "the jobs made deadlines out of the sample's rules");
    let owner = t.as_role(Role::Owner);
    let (s, b) = owner
        .patch("/api/settings/campaign", json!({ "office": "State Senate", "committee_name": "Pat Example Campaign", "state": "CO", "district": "5", "goal_cents": 30_000_000, "donate_url": "https://secure.actblue.com/donate/the-real-page", "election_date": "2027-11-02" }))
        .await;
    assert_eq!(s, 200, "{b}");
    let glob = "GLOB '*_??????????5amp1e??????????'";
    let (event, task, lst, rows_before);
    {
        let c = t.conn();
        event = text(&c, &format!("SELECT id FROM sch_events WHERE id {glob} AND series_id IS NULL AND source = 'hq' AND status = 'confirmed' AND start_date > date('now', '+2 days') AND ref_type IS NULL LIMIT 1"));
        task = text(&c, &format!("SELECT id FROM tasks WHERE id {glob} AND status = 'todo' AND ref_type IS NULL LIMIT 1"));
        lst = text(&c, "SELECT id FROM ppl_lists WHERE name = 'Saturday canvass team'");
        rows_before = num(&c, "SELECT COUNT(*) FROM ab_contributions");
    }
    assert!(rows_before > 1000);
    let (s, b) = owner.patch(&format!("/api/schedule/events/{event}"), json!({ "title": "Our own title" })).await;
    assert_eq!(s, 200, "{b}");
    let (s, b) = owner.patch(&format!("/api/team/tasks/{task}"), json!({ "title": "Our own to-do" })).await;
    assert_eq!(s, 200, "{b}");
    {
        let c = t.conn();
        let id = |p: &str| ids::new_id(p);
        let now = time::now();
        let casey = text(&c, "SELECT id FROM users WHERE email = 'staff@example.org'");
        c.execute("UPDATE users SET name = 'Our Driver' WHERE id = ?1", [&casey]).unwrap();
        c.execute("INSERT INTO tasks (id, title, assignee_id, created_at, updated_at) VALUES (?1, 'Drive on Saturday', ?2, ?3, ?3)", params![id("tsk"), casey, now]).unwrap();
        let riley = text(&c, "SELECT id FROM users WHERE email = 'admin@example.org'");
        c.execute("INSERT INTO tasks (id, title, assignee_id, created_at, updated_at) VALUES (?1, 'Given to nobody real', ?2, ?3, ?3)", params![id("tsk"), riley, now]).unwrap();
        let acct = text(&c, "SELECT id FROM fin_accounts WHERE name LIKE 'Operating account%'");
        c.execute(
            "INSERT INTO fin_transactions (id, date, direction, amount_cents, account_id, payee, source, created_at, updated_at) VALUES (?1, '2026-12-24', 'out', 4321, ?2, 'A real printer', 'manual', ?3, ?3)",
            params![id("txn"), acct, now],
        )
        .unwrap();
        let p = id("ppl");
        c.execute("INSERT INTO ppl_people (id, name, source, created_at, updated_at) VALUES (?1, 'A real neighbor', 'manual', ?2, ?2)", params![p, now]).unwrap();
        c.execute("INSERT INTO ppl_list_people (list_id, person_id, at) VALUES (?1, ?2, ?3)", params![lst, p, now]).unwrap();
        let sample_person = text(&c, "SELECT id FROM ppl_people WHERE donor_id IS NOT NULL LIMIT 1");
        c.execute("INSERT INTO ppl_notes (id, person_id, body, at) VALUES (?1, ?2, 'Our own note', ?3)", params![id("pnt"), sample_person, now]).unwrap();
    }
    hq_server::launch_real(&t.state, "Pat Example", "Sam", Some("America/Denver")).await.unwrap();
    background(&t).await;
    let c = t.conn();
    let copies: Vec<_> = std::fs::read_dir(&t.state.cfg.data_dir).unwrap().filter_map(|e| e.ok()).filter(|e| e.file_name().to_string_lossy().starts_with("before-real ")).collect();
    assert_eq!(copies.len(), 1);
    let copy = hq_core::rusqlite::Connection::open(copies[0].path()).unwrap();
    assert_eq!(num(&copy, "SELECT COUNT(*) FROM ab_contributions"), rows_before, "the copy is from before");
    assert_eq!(text(&c, "SELECT group_concat(name) FROM (SELECT name FROM users ORDER BY name)"), "Our Driver,Pat Example,Sam");
    assert_eq!(text(&c, "SELECT group_concat(t.title || ': ' || u.name, '; ') FROM (SELECT * FROM tasks ORDER BY title) t JOIN users u ON u.id = t.assignee_id WHERE t.title IN ('Drive on Saturday', 'Given to nobody real')"), "Drive on Saturday: Our Driver; Given to nobody real: Sam");
    assert_eq!(num(&c, "SELECT COUNT(*) FROM tasks"), 3);
    assert_eq!(num(&c, "SELECT COUNT(*) FROM tasks WHERE title = 'Our own to-do'"), 1);
    assert_eq!(text(&c, "SELECT group_concat(title) FROM sch_events"), "Our own title", "no made-up deadlines");
    assert_eq!(text(&c, "SELECT a.name FROM fin_transactions x JOIN fin_accounts a ON a.id = x.account_id"), "Campaign checking");
    assert_eq!(text(&c, "SELECT l.name || ': ' || p.name FROM ppl_list_people m JOIN ppl_lists l ON l.id = m.list_id JOIN ppl_people p ON p.id = m.person_id WHERE p.name = 'A real neighbor'"), "Saturday canvass team: A real neighbor");
    assert_eq!(num(&c, "SELECT COUNT(*) FROM ppl_people p JOIN ppl_notes n ON n.person_id = p.id WHERE n.body = 'Our own note' AND p.source = 'manual'"), 1, "the sync job leaves them alone too");
    // Typed by a person, so theirs, also where the sample says the same words.
    for (k, v) in [("office", json!("State Senate")), ("committee_name", json!("Pat Example Campaign")), ("state", json!("CO")), ("district", json!("5")), ("goal_cents", json!(30_000_000)), ("donate_url", json!("https://secure.actblue.com/donate/the-real-page")), ("election_date", json!("2027-11-02")), ("candidate_name", json!("Pat Example")), ("name", json!("Pat Example Campaign"))] {
        assert_eq!(t.state.settings.get::<Value>(&format!("campaign.{k}")).await.unwrap(), Some(v), "{k}");
    }
    assert_eq!(t.state.settings.get::<Value>("compliance.settings").await.unwrap(), None);
    for table in ["msg_channels", "msg_posts", "ab_contributions", "bc_seq_deliveries", "notifications WHERE kind = 'money'"] {
        assert_eq!(num(&c, &format!("SELECT COUNT(*) FROM {table}")), 0, "{table}");
    }
    assert_eq!(sample_ids(&c), Vec::<String>::new());
    // Once is enough.
    t.state.settings.set("campaign.office", &"Mayor", None).await.unwrap();
    hq_server::launch_real(&t.state, "Pat Example", "Sam", None).await.unwrap();
    assert_eq!(t.state.settings.get::<String>("campaign.office").await.unwrap().as_deref(), Some("Mayor"));
}

/// Looking at the sample in a real campaign: nothing of its own is written over, and taking the sample out gives back
/// exactly what was there.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn trying_the_sample_in_a_real_campaign_changes_nothing_real() {
    let t = app(hq_server::modules()).await;
    hq_server::launch_real(&t.state, "Pat Example", "Sam", None).await.unwrap();
    let owner = t.as_role(Role::Owner);
    {
        let c = t.conn();
        set_by(&c, "campaign.donate_url", json!("https://secure.actblue.com/donate/the-real-page"), "usr_x");
        set_by(&c, "campaign.state", json!("CO"), "usr_x");
        set_by(&c, "campaign.office", json!("State Senate"), "usr_x");
        set_by(&c, "campaign.committee_name", json!("Pat Example Campaign"), "usr_x");
        set_by(&c, "campaign.paid_for_by", json!("Paid for by Pat Example Campaign"), "usr_x");
        set_by(&c, "compliance.settings", json!({ "rule_set": "federal", "office": "house", "custom": { "limit_cents": null, "per": "election" } }), "usr_x");
        c.execute("INSERT INTO msg_fields (key, label, type, created_at) VALUES ('address', 'Our own field', 'text', ?1)", [time::now()]).unwrap();
        c.execute("INSERT INTO msg_tags (id, name, created_at) VALUES (?1, 'Volunteer', ?2)", params![ids::new_id("tag"), time::now()]).unwrap();
        c.execute("INSERT INTO ab_forms (name, is_default) VALUES ('pat-example-campaign', 1)", []).unwrap();
    }
    // The settings with who saved them, but not the program's own notes.
    let state = |c: &hq_core::rusqlite::Connection| text(c, "SELECT group_concat(key || '=' || value || COALESCE(updated_by, ''), char(10)) FROM (SELECT * FROM settings WHERE key LIKE 'campaign.%' OR key LIKE 'compliance.settings' ORDER BY key)");
    let before = state(&t.conn());
    let people = text(&t.conn(), "SELECT group_concat(name) FROM (SELECT name FROM users WHERE disabled_at IS NULL ORDER BY name)");
    assert_eq!(people, "Pat Example,Sam");
    for round in 0..2 {
        let (s, b) = owner.post("/api/team/data/sample", json!({ "on": true })).await;
        assert_eq!(s, 200, "{b}");
        let c = t.conn();
        assert_eq!(text(&c, "SELECT value FROM settings WHERE key = 'campaign.donate_url'"), "\"https://secure.actblue.com/donate/the-real-page\"");
        assert_eq!(num(&c, "SELECT COUNT(*) FROM users WHERE disabled_at IS NULL"), 7, "round {round}");
        background(&t).await;
        let (s, b) = owner.post("/api/team/data/sample", json!({ "on": false })).await;
        assert_eq!(s, 200, "{b}");
        assert_eq!(state(&c), before, "round {round}");
        assert_eq!(text(&c, "SELECT group_concat(name) FROM (SELECT name FROM users WHERE disabled_at IS NULL ORDER BY name)"), people);
        assert_eq!(text(&c, "SELECT group_concat(label) FROM msg_fields"), "Our own field");
        assert_eq!(text(&c, "SELECT group_concat(name) FROM msg_tags"), "Volunteer");
        assert_eq!(text(&c, "SELECT group_concat(name) FROM ab_forms"), "pat-example-campaign");
        assert_eq!(sample_ids(&c), Vec::<String>::new(), "round {round}");
    }
}

/// A sample somebody put in by hand since version 3 is theirs to take out.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_sample_put_in_by_hand_stays() {
    let t = app(hq_server::modules()).await;
    t.state.settings.set("demo.launch_sample", &3, None).await.unwrap();
    hq_demo::seed(&t.state).await.unwrap();
    hq_server::launch_real(&t.state, "Pat Example", "Sam", None).await.unwrap();
    assert!(num(&t.conn(), "SELECT COUNT(*) FROM ab_contributions") > 1000);
    assert_eq!(t.state.settings.get::<i64>("demo.launch_sample").await.unwrap(), Some(4));
}

fn copies(t: &TestApp) -> Vec<String> {
    let mut v: Vec<String> = std::fs::read_dir(&t.state.cfg.data_dir).unwrap().filter_map(|e| e.ok()).map(|e| e.file_name().to_string_lossy().into_owned()).filter(|n| n.starts_with("before-real ")).collect();
    v.sort();
    v
}

/// Taking the sample out can go wrong: then nothing is changed, the program opens anyway, and the next start finishes it.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_clean_that_fails_changes_nothing_and_is_tried_again() {
    let t = app(hq_server::modules()).await;
    hq_demo::set_candidate(&t.state, "Pat Example").await.unwrap();
    hq_server::seed_demo(&t.state).await.unwrap();
    t.state.settings.set("demo.launch_sample", &2, None).await.unwrap();
    let before = counts(&t);
    // No copy, no cleaning: a folder with the sample in it stops.
    let dir = t.state.cfg.data_dir.clone();
    let away = dir.with_extension("away");
    std::fs::rename(&dir, &away).unwrap();
    let r = hq_server::launch_real(&t.state, "Pat Example", "Sam", None).await;
    std::fs::rename(&away, &dir).unwrap();
    assert!(r.unwrap_err().reason().contains("could not make a safety copy"));
    assert_eq!(left(&before, &counts(&t)), Vec::<String>::new());
    assert_eq!(num(&t.conn(), "SELECT COUNT(*) FROM ab_contributions"), before["ab_contributions"]);
    // The cleaning itself fails.
    t.conn().execute_batch("CREATE TRIGGER stop_it BEFORE DELETE ON ab_contributions BEGIN SELECT RAISE(ABORT, 'no'); END").unwrap();
    hq_server::launch_real(&t.state, "Pat Example", "Sam", None).await.unwrap();
    let mut same = counts(&t);
    same.insert("settings".into(), before["settings"]);
    assert_eq!(same, before);
    assert!(t.state.settings.get_or("campaign.sample_data", false).await.unwrap());
    assert_eq!(copies(&t).len(), 1);
    // Next time, a while later: the copy is made anew, since people may have worked in between.
    let old = dir.join(&copies(&t)[0]);
    let earlier = dir.join("before-real 2026-01-01 00-00-00.db");
    std::fs::rename(&old, &earlier).unwrap();
    std::fs::File::options().write(true).open(&earlier).unwrap().set_modified(std::time::SystemTime::now() - std::time::Duration::from_secs(3600)).unwrap();
    t.state.settings.set("demo.before_real", &"before-real 2026-01-01 00-00-00.db", None).await.unwrap();
    t.conn().execute_batch("DROP TRIGGER stop_it; CREATE TRIGGER stop_it BEFORE DELETE ON settings WHEN OLD.key = 'campaign.goal_cents' BEGIN SELECT RAISE(ABORT, 'no'); END").unwrap();
    hq_server::launch_real(&t.state, "Pat Example", "Sam", None).await.unwrap();
    assert_eq!(copies(&t).len(), 1);
    assert!(!earlier.exists());
    // This time it was cut off after the rows went, so that copy is the last with them in it: the next start keeps it.
    assert_eq!(num(&t.conn(), "SELECT COUNT(*) FROM ab_contributions"), 0);
    assert!(t.state.settings.get_or("campaign.sample_data", false).await.unwrap());
    let good = dir.join(&copies(&t)[0]);
    std::fs::File::options().write(true).open(&good).unwrap().set_modified(std::time::SystemTime::now() - std::time::Duration::from_secs(3600)).unwrap();
    t.conn().execute_batch("DROP TRIGGER stop_it").unwrap();
    hq_server::launch_real(&t.state, "Pat Example", "Sam", None).await.unwrap();
    assert!(good.exists() && copies(&t).len() == 2);
    assert_eq!(t.state.settings.get::<i64>("demo.launch_sample").await.unwrap(), Some(4));
    assert_eq!(t.state.settings.get::<i64>("campaign.goal_cents").await.unwrap(), None);
}

/// A copy the last program cleaned already has nothing made up to hide, so no room for a safety copy does not keep it shut.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_real_copy_opens_without_room_for_a_safety_copy() {
    let t = app(hq_server::modules()).await;
    hq_server::launch_real(&t.state, "Pat Example", "Sam", None).await.unwrap();
    let had = copies(&t).len();
    t.state.settings.set("demo.launch_sample", &3, None).await.unwrap();
    let dir = t.state.cfg.data_dir.clone();
    let away = dir.with_extension("away");
    std::fs::rename(&dir, &away).unwrap();
    let r = hq_server::launch_real(&t.state, "Pat Example", "Sam", None).await;
    std::fs::rename(&away, &dir).unwrap();
    r.unwrap();
    assert_eq!(t.state.settings.get::<i64>("demo.launch_sample").await.unwrap(), Some(3), "tried again next time");
    hq_server::launch_real(&t.state, "Pat Example", "Sam", None).await.unwrap();
    assert_eq!((copies(&t).len(), t.state.settings.get::<i64>("demo.launch_sample").await.unwrap()), (had + 1, Some(4)));
}

/// Adding the sample goes wrong half way: none of it stays, without a label, in a real campaign.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_sample_that_cannot_be_added_leaves_nothing() {
    let t = app(hq_server::modules()).await;
    hq_server::launch_real(&t.state, "Pat Example", "Sam", None).await.unwrap();
    let campaign = |c: &hq_core::rusqlite::Connection| text(c, "SELECT group_concat(key || '=' || value, char(10)) FROM (SELECT * FROM settings WHERE key LIKE 'campaign.%' ORDER BY key)");
    let (before, was) = (counts(&t), campaign(&t.conn()));
    t.conn().execute_batch("CREATE TRIGGER stop_it BEFORE INSERT ON sch_events BEGIN SELECT RAISE(ABORT, 'no'); END").unwrap();
    assert!(hq_demo::seed(&t.state).await.is_err());
    assert_eq!(left(&before, &counts(&t)), Vec::<String>::new());
    assert_eq!(campaign(&t.conn()), was);
}
