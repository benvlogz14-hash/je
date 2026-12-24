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
