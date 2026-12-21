//! The importer: header guesses for typical exports, the matching order, importing twice, fixing a column,
//! the timeline and field numbers, and what viewers may not see.

use hq_core::prelude::*;
use hq_devkit::test::{app, TestApp};
use hq_imports::{detect, table};

fn fixture(name: &str) -> Vec<u8> {
    std::fs::read(std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures").join(name)).expect("fixture")
}

fn headers(name: &str) -> Vec<String> {
    table::read(name, &fixture(name)).expect("reads").headers
}

#[test]
fn guesses_columns_of_typical_exports() {
    let cases: &[(&str, &str, &str, &[(&str, &str)])] = &[
        ("van-contact-history.csv", "contact_history", "van", &[("van_id", "VANID"), ("date", "Date Canvassed"), ("result", "Result"), ("contact_type", "Contact Type"), ("by_name", "Canvassed By"), ("email", "Preferred Email"), ("phone", "Preferred Phone"), ("zip", "Zip5")]),
        ("ngp-contributions.tsv", "contributions", "ngp", &[("row_id", "Contribution ID"), ("amount", "Amount"), ("date", "Date Received"), ("zip", "Zip/Postal"), ("van_id", "VANID")]),
        ("ngp-pledges.csv", "pledges", "ngp", &[("row_id", "Pledge ID"), ("amount", "Pledge Amount"), ("date", "Pledge Date"), ("due_date", "Due Date"), ("status", "Pledge Status"), ("by_name", "Solicitor")]),
        ("switchboard-messages.csv", "messages", "switchboard", &[("phone", "phone_number"), ("message", "message_body"), ("direction", "direction"), ("date", "sent_at"), ("by_name", "sender")]),
        ("scale-to-win.csv", "messages", "scale_to_win", &[("phone", "Phone"), ("message", "Message"), ("date", "Sent At"), ("by_name", "Texter")]),
        ("ngp-email.csv", "messages", "ngp_email", &[("email", "Email Address"), ("subject", "Subject"), ("date", "Date Sent")]),
    ];
    for (file, kind, tool, want) in cases {
        let d = detect::detect(&headers(file));
        assert_eq!(d.kind, *kind, "{file}");
        assert_eq!(d.tool, *tool, "{file}");
        for (field, col) in want.iter() {
            assert_eq!(d.mapping.get(*field).map(String::as_str), Some(*col), "{file}: {field}");
        }
    }
}

async fn upload(t: &TestApp, role: Role, name: &str, bytes: &[u8]) -> Value {
    let c = t.as_role(role);
    let up = c.upload("/api/files", name, "text/csv", bytes, Some("import")).await;
    assert_eq!(up.status, 200, "{}", up.text());
    let fid = up.json()["id"].as_str().expect("file id").to_string();
    let (s, v) = c.post("/api/imports/batches", json!({ "file_id": fid })).await;
    assert_eq!(s, 200, "{v}");
    v
}

async fn import(t: &TestApp, id: &str) -> Value {
    let (s, v) = t.as_role(Role::Staff).post(&format!("/api/imports/batches/{id}/import"), json!({})).await;
    assert_eq!(s, 200, "{v}");
    v["outcome"].clone()
}

fn add_donor(t: &TestApp, id: &str, first: &str, last: &str, email: Option<&str>, phone: Option<&str>, zip: &str) {
    let now = time::now();
    t.conn()
        .execute(
            "INSERT INTO ab_donors (id, match_key, email, first_name, last_name, phone, zip, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)",
            params![id, format!("k-{id}"), email, first, last, phone, zip, now],
        )
        .unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn matching_order_and_importing_twice() {
    let t = app(vec![hq_imports::module()]).await;
    // Avery by email, Blake by phone, Casey by name and ZIP; Riley matches nobody.
    add_donor(&t, "abd_avery", "Avery", "Sample", Some("avery@example.org"), None, "06511");
    add_donor(&t, "abd_blake", "Blake", "Example", None, Some("+1 203 555 0102"), "06513");
    add_donor(&t, "abd_casey", "Casey", "Placeholder", None, None, "06515-2222");
    // A different person with Avery's name and ZIP but another email: email wins, so Avery is not tied to her.
    add_donor(&t, "abd_other", "Avery", "Sample", Some("someone.else@example.org"), None, "06511");

    let b = upload(&t, Role::Staff, "van.csv", &fixture("van-contact-history.csv")).await;
    assert_eq!(b["kind"], "contact_history");
    assert_eq!(b["preview"]["rows_new"], 4, "{b}");
    let id = b["id"].as_str().unwrap().to_string();
    // The preview did not write anything.
    let n: i64 = t.conn().query_row("SELECT COUNT(*) FROM imp_events", [], |r| r.get(0)).unwrap();
    assert_eq!(n, 0);
    let out = import(&t, &id).await;
    assert_eq!(out["rows_new"], 4);
    assert_eq!(out["people_matched"], 3);
    assert_eq!(out["people_unmatched"], 1);
    assert_eq!(out["counts"]["door"], 3);
    assert_eq!(out["counts"]["call"], 1);
    let how = |van: &str| -> (Option<String>, Option<String>) {
        t.conn().query_row("SELECT donor_id, match_how FROM imp_people WHERE van_id = ?1", [van], |r| Ok((r.get(0)?, r.get(1)?))).unwrap()
    };
    assert_eq!(how("101201"), (Some("abd_avery".into()), Some("email".into())));
    assert_eq!(how("101202"), (Some("abd_blake".into()), Some("phone".into())));
    assert_eq!(how("101203"), (Some("abd_casey".into()), Some("name_zip".into())));
    assert_eq!(how("101204"), (None, None));

    // The same file again: nothing doubles.
    let again = upload(&t, Role::Staff, "van-again.csv", &fixture("van-contact-history.csv")).await;
    assert_eq!(again["layout_remembered"], true);
    assert_eq!(again["preview"]["rows_new"], 0);
    let out = import(&t, again["id"].as_str().unwrap()).await;
    assert_eq!(out["rows_new"], 0);
    assert_eq!(out["rows_dupe"], 4);
    let n: i64 = t.conn().query_row("SELECT COUNT(*) FROM imp_events", [], |r| r.get(0)).unwrap();
    assert_eq!(n, 4);

    // NGP gifts: the one with a VAN ID joins the person already known by that VAN ID (no second person).
    let g = upload(&t, Role::Staff, "ngp.tsv", &fixture("ngp-contributions.tsv")).await;
    let out = import(&t, g["id"].as_str().unwrap()).await;
    assert_eq!(out["counts"]["donation"], 2);
    let avery: i64 = t.conn().query_row("SELECT COUNT(*) FROM imp_people WHERE van_id = '101201'", [], |r| r.get(0)).unwrap();
    assert_eq!(avery, 1);
    let cents: i64 = t.conn().query_row("SELECT SUM(amount_cents) FROM imp_events WHERE kind = 'donation'", [], |r| r.get(0)).unwrap();
    assert_eq!(cents, 125_000);
    // NGP gifts are not added to ActBlue totals.
    let total: i64 = t.conn().query_row("SELECT total_cents FROM ab_donors WHERE id = 'abd_avery'", [], |r| r.get(0)).unwrap();
    assert_eq!(total, 0);

    // Avery's timeline: the knock, the NGP gift and (after the texts import) the text and the reply, newest first.
    let s = upload(&t, Role::Staff, "sw.csv", &fixture("switchboard-messages.csv")).await;
    import(&t, s["id"].as_str().unwrap()).await;
    t.conn().execute("UPDATE ab_donors SET phone = '203-555-0101' WHERE id = 'abd_avery'", []).unwrap();
    let (st, tl) = t.as_role(Role::Candidate).get("/api/imports/timeline?donor_id=abd_avery").await;
    assert_eq!(st, 200, "{tl}");
    let items = tl["items"].as_array().unwrap();
    let titles: Vec<&str> = items.iter().map(|i| i["title"].as_str().unwrap()).collect();
    assert!(titles.contains(&"Door knock: Talked to"), "{titles:?}");
    assert!(titles.iter().any(|x| x.starts_with("Gift recorded in NGP: $250")), "{titles:?}");
    let ats: Vec<&str> = items.iter().map(|i| i["at"].as_str().unwrap()).collect();
    let mut sorted = ats.clone();
    sorted.sort_by(|a, b| b.cmp(a));
    assert_eq!(ats, sorted, "newest first");
    assert!(items.iter().all(|i| i["source"].as_str().unwrap().starts_with("From ")));
    assert!(items.iter().any(|i| i["source"].as_str().unwrap().starts_with("From VAN export")));

    // Unmatched people are listed for staff.
    let (_, un) = t.as_role(Role::Staff).get("/api/imports/unmatched").await;
    assert!(un["items"].as_array().unwrap().iter().any(|p| p["first_name"] == "Riley"), "{un}");
    // ...and can be tied by hand.
    let pid = un["items"].as_array().unwrap().iter().find(|p| p["first_name"] == "Riley").unwrap()["id"].as_str().unwrap().to_string();
    add_donor(&t, "abd_riley", "Riley", "Unknown", Some("riley@example.org"), None, "06519");
    let (s, _) = t.as_role(Role::Staff).post(&format!("/api/imports/people/{pid}/link"), json!({ "donor_id": "abd_riley" })).await;
    assert_eq!(s, 200);
    let (_, tl) = t.as_role(Role::Staff).get("/api/imports/timeline?donor_id=abd_riley").await;
    assert_eq!(tl["items"][0]["title"], "Door knock: Refused");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn fixing_a_column_is_remembered_for_that_layout() {
    let t = app(vec![hq_imports::module()]).await;
    let csv = "Who,When,What happened,Kind\nMorgan Lane,2026-12-18,Talked to,Walk\n";
    let b = upload(&t, Role::Staff, "odd.csv", csv.as_bytes()).await;
    let id = b["id"].as_str().unwrap().to_string();
    // "Who" and "When" are not guessed: the screen says what is missing.
    assert!(!b["problems"].as_array().unwrap().is_empty(), "{b}");
    let (s, v) = t
        .as_role(Role::Staff)
        .patch(&format!("/api/imports/batches/{id}"), json!({ "kind": "contact_history", "tool": "van", "mapping": { "full_name": "Who", "date": "When", "result": "What happened", "contact_type": "Kind" } }))
        .await;
    assert_eq!(s, 200, "{v}");
    assert_eq!(v["problems"].as_array().unwrap().len(), 0, "{v}");
    assert_eq!(v["preview"]["rows_new"], 1);
    // A column that is not in the file is refused.
    let (s, _) = t.as_role(Role::Staff).patch(&format!("/api/imports/batches/{id}"), json!({ "mapping": { "email": "Nope" } })).await;
    assert_eq!(s, 422);
    import(&t, &id).await;
    // The next file with the same columns (in another order) is read the same way.
    let csv2 = "When,Who,Kind,What happened\n2026-12-19,Morgan Lane,Walk,Not Home\n";
    let b2 = upload(&t, Role::Staff, "odd2.csv", csv2.as_bytes()).await;
    assert_eq!(b2["layout_remembered"], true);
    assert_eq!(b2["kind"], "contact_history");
    assert_eq!(b2["preview"]["rows_new"], 1);
    assert!(b2["problems"].as_array().unwrap().is_empty());
    // Excel files read the same as CSV.
    let x = hq_imports::xlsx::build_for_tests(&[vec!["When", "Who", "Kind", "What happened"], vec!["2026-12-20", "Morgan Lane", "Walk", "Talked to"]]);
    let c = t.as_role(Role::Staff);
    let up = c.upload("/api/files", "odd3.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", &x, Some("import")).await;
    assert_eq!(up.status, 200, "{}", up.text());
    let (s, b3) = c.post("/api/imports/batches", json!({ "file_id": up.json()["id"] })).await;
    assert_eq!(s, 200, "{b3}");
    assert_eq!(b3["layout_remembered"], true);
    assert_eq!(b3["preview"]["rows_new"], 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn viewers_never_see_people() {
    let t = app(vec![hq_imports::module()]).await;
    add_donor(&t, "abd_avery", "Avery", "Sample", Some("avery@example.org"), None, "06511");
    // Avery gave after the knock: the field card counts her.
    t.conn()
        .execute(
            "INSERT INTO ab_contributions (lineitem_id, donor_id, paid_at, local_date, amount_cents, status, source, created_at, updated_at) VALUES ('L1', 'abd_avery', '2026-12-19T15:00:00Z', '2026-12-19', 5000, 'paid', 'csv', '2026-12-19T15:00:00Z', '2026-12-19T15:00:00Z')",
            [],
        )
        .unwrap();
    let b = upload(&t, Role::Staff, "van.csv", &fixture("van-contact-history.csv")).await;
    import(&t, b["id"].as_str().unwrap()).await;

    let viewer = t.as_role(Role::Viewer);
    assert_eq!(viewer.get("/api/imports/timeline?donor_id=abd_avery").await.0, 403);
    assert_eq!(viewer.get("/api/imports/unmatched").await.0, 403);
    assert_eq!(viewer.get("/api/imports/batches").await.0, 403);
    assert_eq!(viewer.get(&format!("/api/imports/batches/{}", b["id"].as_str().unwrap())).await.0, 403);
    let (s, f) = viewer.get("/api/imports/field?today=2026-12-20").await;
    assert_eq!(s, 200, "{f}");
    assert_eq!(f["names_hidden"], true);
    assert_eq!(f["people"].as_array().unwrap().len(), 0);
    assert!(!f.to_string().contains("Avery"), "{f}");
    // Doors Monday Dec 14 to Sunday Dec 20: three knocks.
    assert_eq!(f["doors_week"], 3, "{f}");
    let (_, f2) = t.as_role(Role::Staff).get("/api/imports/field?today=2026-12-20").await;
    assert_eq!(f2["knocked_then_gave"], 1, "{f2}");
    assert_eq!(f2["knocked_then_gave_cents"], 5000);
    assert_eq!(f2["people"][0]["name"], "Avery Sample");
    assert_eq!(f["knocked_then_gave"], 1);
    // A candidate (no import rights) may read the timeline but sees no people's details in a batch preview.
    assert_eq!(t.as_role(Role::Candidate).get(&format!("/api/imports/batches/{}", b["id"].as_str().unwrap())).await.0, 403);
    assert_eq!(t.as_role(Role::Candidate).get("/api/imports/timeline?donor_id=abd_avery").await.0, 200);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn sign_in_sources_keep_to_public_addresses() {
    let t = app(vec![hq_imports::module()]).await;
    let o = t.as_role(Role::Owner);
    for u in ["http://192.168.1.1/", "http://localhost:4300/", "https://www.votebuilder.com/"] {
        let (s, _) = o.post("/api/imports/signin", json!({ "name": "x", "start_url": u })).await;
        assert_eq!(s, 422, "{u}");
    }
}
