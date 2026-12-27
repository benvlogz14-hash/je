//! Field: voter file import (big, again, history), target lists, cutting walk lists, canvassing (offline queue
//! sends twice), share links, permissions and the results download.

use axum::body::Body;
use axum::http::{Method, Request};
use hq_core::prelude::*;
use hq_devkit::test::{app, Client, TestApp};

fn modules() -> Vec<ModuleDef> {
    vec![hq_imports::module(), hq_field::module()]
}

const HEAD: &str = "VOTER_ID,COUNTY,LAST_NAME,FIRST_NAME,MIDDLE_NAME,PRECINCT_NAME,HOUSE_NUM,STREET_NAME,STREET_TYPE,UNIT_TYPE,UNIT_NUM,RESIDENTIAL_CITY,RESIDENTIAL_ZIP_CODE,STATUS,BIRTH_YEAR,PARTY,PHONE_NUM,STATE_HOUSE";

/// A made-up voter row.
fn row(id: i64, last: &str, first: &str, num: i64, street: &str, unit: &str, city: &str, zip: &str, year: i64, party: &str) -> String {
    let (name, kind) = street.rsplit_once(' ').unwrap();
    format!(
        "{id},SAMPLE,{last},{first},,10{},{num},{name},{kind},{},{unit},{city},{zip},Active,{year},{party},,61",
        id % 3,
        if unit.is_empty() { "" } else { "APT" }
    )
}

async fn upload(c: &Client, t: &TestApp, name: &str, text: &str) -> String {
    let mut b = Request::builder().method(Method::POST).uri("/api/field/files").header("x-hq-request", "1").header("x-file-name", name);
    if let Some(tok) = c.session() {
        b = b.header("cookie", format!("hq_session={tok}"));
    }
    let r = c.raw(b.body(Body::from(text.as_bytes().to_vec())).unwrap()).await;
    assert_eq!(r.status, 200, "{}", r.text());
    let _ = t;
    r.json()["id"].as_str().unwrap().to_string()
}

async fn import(c: &Client, t: &TestApp, name: &str, text: &str) -> Value {
    let id = upload(c, t, name, text).await;
    let (s, v) = c.post(&format!("/api/field/imports/{id}/start"), json!({ "agree": true })).await;
    assert_eq!(s, 200, "{v}");
    t.run_jobs().await;
    let (_, v) = c.get(&format!("/api/field/imports/{id}")).await;
    assert_eq!(v["import"]["status"], "done", "{v}");
    v["import"]["counts"].clone()
}

fn small_file() -> String {
    let mut s = format!("{HEAD}\n");
    // Elm St: odd 1, 3, 5; even 2, 4 (two voters at 4); Oak Ave: a building with two units.
    for (i, (num, first)) in [(1, "Avery"), (3, "Bruno"), (5, "Celia"), (2, "Dario"), (4, "Elsie"), (4, "Felix")].iter().enumerate() {
        s.push_str(&row(1000 + i as i64, "Sample", first, *num, "Elm St", "", "Larkfield", "80990", 1990 - i as i64 * 10, if i % 2 == 0 { "DEM" } else { "UAF" }));
        s.push('\n');
    }
    s.push_str(&row(1010, "Example", "Greta", 10, "Oak Ave", "1", "Larkfield", "80990", 2001, "DEM"));
    s.push('\n');
    s.push_str(&row(1011, "Example", "Hollis", 10, "Oak Ave", "2", "Larkfield", "80990", 1960, "REP"));
    s.push('\n');
    s.push_str(&row(1012, "Placeholder", "Ines", 7, "Pine Ct", "", "Brindle Creek", "80991", 1975, "DEM"));
    s.push('\n');
    s
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn imports_two_hundred_thousand_rows() {
    let t = app(modules()).await;
    let c = t.as_role(Role::Staff);
    let n = 200_000i64;
    let mut text = String::with_capacity(n as usize * 110);
    text.push_str(HEAD);
    text.push('\n');
    for i in 0..n {
        let street = ["Elm St", "Oak Ave", "Pine Ct", "Larch Way", "Kestrel Ln"][(i % 5) as usize];
        text.push_str(&row(5_000_000 + i, "Sample", "Avery", 1 + (i / 5) % 900, street, "", ["Larkfield", "Quillmont"][(i % 2) as usize], "80990", 1950 + i % 50, ["DEM", "REP", "UAF"][(i % 3) as usize]));
        text.push('\n');
    }
    let started = std::time::Instant::now();
    let counts = import(&c, &t, "statewide.txt", &text).await;
    let secs = started.elapsed().as_secs_f64();
    println!("FIELD 200k import: {secs:.1} s ({} rows)", counts["rows"]);
    assert_eq!(counts["new"], n);
    let total: i64 = t.conn().query_row("SELECT COUNT(*) FROM fld_voters", [], |r| r.get(0)).unwrap();
    assert_eq!(total, n);
    // The universe count over all of them stays quick.
    let started = std::time::Instant::now();
    let (s, v) = c.post("/api/field/universe/count", json!({ "filters": { "parties": ["DEM"], "cities": ["Larkfield"] } })).await;
    assert_eq!(s, 200, "{v}");
    println!("FIELD universe count over 200k: {} ms", started.elapsed().as_millis());
    assert!(v["voters"].as_i64().unwrap() > 30_000);
    // Importing the same file again changes nothing.
    let counts = import(&c, &t, "statewide.txt", &text).await;
    assert_eq!(counts["same"], n, "{counts}");
    assert_eq!(counts["new"], 0);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_newer_file_updates_voters_and_marks_removed_ones() {
    let t = app(modules()).await;
    let c = t.as_role(Role::Staff);
    // The first import needs the tick.
    let id = upload(&c, &t, "list.csv", &small_file()).await;
    let (s, _) = c.post(&format!("/api/field/imports/{id}/start"), json!({})).await;
    assert_eq!(s, 422);
    let first = import(&c, &t, "list.csv", &small_file()).await;
    assert_eq!(first["new"], 9, "{first}");
    // The agreement is remembered.
    let (_, st) = c.get("/api/field/status").await;
    assert!(st["agreed"]["at"].is_string());

    // A newer copy: Celia changed party, Avery moved away (not in the file), one new voter.
    let newer = small_file()
        .lines()
        .filter(|l| !l.starts_with("1000,"))
        .map(|l| if l.starts_with("1002,") { l.replace(",DEM,", ",REP,") } else { l.to_string() })
        .collect::<Vec<_>>()
        .join("\n")
        + "\n"
        + &row(1020, "Newcomer", "Juno", 9, "Elm St", "", "Larkfield", "80990", 2004, "DEM")
        + "\n";
    let id = upload(&c, &t, "list.csv", &newer).await;
    let (_, v) = c.get(&format!("/api/field/imports/{id}")).await;
    assert_eq!(v["import"]["preset"], "co_voters", "{v}");
    let (s, _) = c.post(&format!("/api/field/imports/{id}/start"), json!({})).await;
    assert_eq!(s, 200);
    t.run_jobs().await;
    let (_, v) = c.get(&format!("/api/field/imports/{id}")).await;
    let k = &v["import"]["counts"];
    assert_eq!((k["new"].as_i64(), k["changed"].as_i64(), k["same"].as_i64(), k["removed"].as_i64()), (Some(1), Some(1), Some(7), Some(1)), "{k}");
    let (party, removed): (String, Option<String>) =
        t.conn().query_row("SELECT party, removed_at FROM fld_voters WHERE voter_id = '1002'", [], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
    assert_eq!((party.as_str(), removed), ("REP", None));
    let gone: Option<String> = t.conn().query_row("SELECT removed_at FROM fld_voters WHERE voter_id = '1000'", [], |r| r.get(0)).unwrap();
    assert!(gone.is_some(), "Avery is marked removed, not deleted");
    let change: (String, String) = t
        .conn()
        .query_row("SELECT before_json, after_json FROM fld_voter_changes WHERE what = 'changed'", [], |r| Ok((r.get(0)?, r.get(1)?)))
        .unwrap();
    assert!(change.0.contains("DEM") && change.1.contains("REP"), "{change:?}");
    // Avery comes back in a later file.
    let back = import(&c, &t, "list.csv", &small_file()).await;
    assert_eq!(back["back"], 1, "{back}");

    // Vote history: two elections; importing it twice never doubles.
    let hist = "VOTER_ID,ELECTION_TYPE,ELECTION_DATE,ELECTION_DESCRIPTION,VOTING_METHOD,PARTY,COUNTY_NAME\n\
1001,GENERAL,11/05/2024,2024 GENERAL,MAIL BALLOT,,SAMPLE\n1001,GENERAL,11/08/2022,2022 GENERAL,MAIL BALLOT,,SAMPLE\n\
1003,GENERAL,11/05/2024,2024 GENERAL,IN PERSON,,SAMPLE\n";
    let h = import(&c, &t, "history.txt", hist).await;
    assert_eq!((h["votes"].as_i64(), h["elections"].as_i64()), (Some(3), Some(2)), "{h}");
    import(&c, &t, "history.txt", hist).await;
    let n: i64 = t.conn().query_row("SELECT COUNT(*) FROM fld_history", [], |r| r.get(0)).unwrap();
    assert_eq!(n, 3);
    // Voted in 2 of the last 2: only Bruno (1001).
    let (_, v) = c.post("/api/field/universe/count", json!({ "filters": { "voted_min": 2, "voted_of": 2 } })).await;
    assert_eq!(v["voters"], 1, "{v}");
}

async fn small_program(t: &TestApp) -> (Client, String) {
    let c = t.as_role(Role::Staff);
    import(&c, t, "list.csv", &small_file()).await;
    let (s, v) = c.post("/api/field/lists/cut", json!({ "filters": { "cities": ["Larkfield"] }, "per": 50 })).await;
    assert_eq!(s, 200, "{v}");
    let list = v["ids"][0].as_str().unwrap().to_string();
    (c, list)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn filters_and_walk_lists() {
    let t = app(modules()).await;
    let c = t.as_role(Role::Staff);
    import(&c, &t, "list.csv", &small_file()).await;
    let count = |f: Value| {
        let c = c.clone();
        async move { c.post("/api/field/universe/count", json!({ "filters": f })).await.1 }
    };
    let all = count(json!({})).await;
    assert_eq!((all["voters"].as_i64(), all["doors"].as_i64()), (Some(9), Some(8)), "{all}");
    assert_eq!(count(json!({ "parties": ["DEM"] })).await["voters"], 5);
    assert_eq!(count(json!({ "cities": ["brindle creek"] })).await["voters"], 1);
    assert_eq!(count(json!({ "zips": ["80991"] })).await["voters"], 1);
    assert_eq!(count(json!({ "streets": ["Oak Ave"] })).await["doors"], 2);
    let year = chrono::Utc::now().format("%Y").to_string().parse::<i64>().unwrap();
    let young = count(json!({ "age_max": year - 1985 })).await;
    assert_eq!(young["voters"], 2, "Avery (1990) and Greta (2001): {young}");
    assert!(count(json!({ "parties": ["DEM"], "age_min": 30 })).await["described"].as_str().unwrap().starts_with("Democrat, ages 30"));

    // One list: Elm St odd side up (1, 3, 5), even side back (4, 2), then Oak Ave units 1 and 2. Two voters at 4 Elm
    // share one door.
    let (s, v) = c.post("/api/field/lists/cut", json!({ "filters": { "cities": ["Larkfield"] } })).await;
    assert_eq!(s, 200, "{v}");
    let id = v["ids"][0].as_str().unwrap();
    let (_, l) = c.get(&format!("/api/field/lists/{id}")).await;
    let addrs: Vec<&str> = l["doors"].as_array().unwrap().iter().map(|d| d["address"].as_str().unwrap()).collect();
    assert_eq!(addrs, vec!["1 Elm St", "3 Elm St", "5 Elm St", "4 Elm St", "2 Elm St", "10 Oak Ave, Apt 1", "10 Oak Ave, Apt 2"], "{l}");
    assert_eq!(l["doors"][3]["voters"], 2);
    assert_eq!(l["list"]["doors"], 7);
    // Leaving out doors already on an open list.
    assert_eq!(count(json!({ "skip_listed": true })).await["doors"], 1);
    // Nobody home last time / never knocked.
    assert_eq!(count(json!({ "contact": "never" })).await["voters"], 9);
}

fn door_of(list: &Value, address: &str) -> (String, Vec<String>) {
    let d = list["doors"].as_array().unwrap().iter().find(|d| d["address"] == address).unwrap();
    (d["key"].as_str().unwrap().to_string(), d["voters"].as_array().unwrap().iter().map(|v| v["id"].as_str().unwrap().to_string()).collect())
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn offline_results_sent_twice_are_saved_once() {
    let t = app(modules()).await;
    let (c, list) = small_program(&t).await;
    let (s, p) = c.get(&format!("/api/field/canvass/{list}")).await;
    assert_eq!(s, 200, "{p}");
    assert!(p["script"].as_str().unwrap().len() > 20);
    let (door, voters) = door_of(&p, "4 Elm St");
    let (door2, _) = door_of(&p, "1 Elm St");
    let batch = json!({ "results": [
        { "client_id": "phone-1", "door": door, "voter_ids": [voters[0]], "result": "talked", "support": 2, "issues": ["Schools"], "notes": "=HYPERLINK(\"http://x\")", "follow": ["yard_sign"] },
        { "client_id": "phone-2", "door": door2, "result": "not_home" },
    ]});
    let (s, v) = c.post(&format!("/api/field/canvass/{list}/results"), batch.clone()).await;
    assert_eq!(s, 200, "{v}");
    assert_eq!((v["new"].as_i64(), v["already"].as_i64()), (Some(2), Some(0)), "{v}");
    // The phone lost its connection before it heard back and sends the same queue again.
    let (_, v) = c.post(&format!("/api/field/canvass/{list}/results"), batch).await;
    assert_eq!((v["new"].as_i64(), v["already"].as_i64()), (Some(0), Some(2)), "{v}");
    assert_eq!(v["accepted"].as_array().unwrap().len(), 2);
    let knocks: i64 = t.conn().query_row("SELECT COUNT(*) FROM fld_knocks", [], |r| r.get(0)).unwrap();
    assert_eq!(knocks, 2, "one voter talked to, one door not home (one voter)");
    let events: i64 = t.conn().query_row("SELECT COUNT(*) FROM imp_events WHERE kind = 'door' AND batch_id = 'field'", [], |r| r.get(0)).unwrap();
    assert_eq!(events, 2);
    // The to-do for the yard sign.
    let task: String = t.conn().query_row("SELECT title FROM tasks ORDER BY created_at DESC LIMIT 1", [], |r| r.get(0)).unwrap();
    assert!(task.contains("yard sign"), "{task}");
    // The person's timeline says where it came from.
    let (_, vp) = c.get(&format!("/api/field/voters/{}", voters[0])).await;
    let person = vp["voter"]["person_id"].as_str().unwrap().to_string();
    let (s, tl) = c.get(&format!("/api/imports/timeline?person_id={person}")).await;
    assert_eq!(s, 200, "{tl}");
    let item = &tl["items"][0];
    assert!(item["title"].as_str().unwrap().contains("Talked"), "{item}");
    assert!(item["source"].as_str().unwrap().starts_with("From door knocking in Campaign HQ"), "{item}");
    // The Fundraising Field card counts it too.
    let (_, f) = c.get("/api/imports/field").await;
    assert!(f["doors_week"].as_i64().unwrap() >= 1, "{f}");
    // Dashboard.
    let (_, d) = c.get("/api/field/dashboard").await;
    assert_eq!((d["knocked"].as_i64(), d["talked"].as_i64()), (Some(2), Some(1)), "{d}");
    assert_eq!(d["support"][1], 1);
    // Bad results are refused, not saved.
    let (_, v) = c.post(&format!("/api/field/canvass/{list}/results"), json!({ "results": [
        { "client_id": "phone-3", "door": "not|a|door", "result": "talked" },
        { "client_id": "phone-4", "door": door2, "result": "exploded" },
    ]})).await;
    assert_eq!(v["refused"].as_array().unwrap().len(), 2, "{v}");

    // The download never lets a spreadsheet run a note as a formula.
    let owner = t.as_role(Role::Owner);
    let r = owner.send(Method::GET, "/api/field/export.csv", None).await;
    assert_eq!(r.status, 200);
    let text = r.text();
    assert!(text.contains("\"'=HYPERLINK(\"\"http://x\"\")\""), "{text}");
    assert!(!text.contains(",=HYPERLINK"));
    let (s, _) = c.get("/api/field/export.csv").await;
    assert_eq!(s, 403, "staff cannot download voter data");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn who_can_see_what() {
    let t = app(modules()).await;
    let (c, list) = small_program(&t).await;
    let (door, _) = door_of(&c.get(&format!("/api/field/canvass/{list}")).await.1, "3 Elm St");
    c.post(&format!("/api/field/canvass/{list}/results"), json!({ "results": [{ "client_id": "a1", "door": door, "result": "talked", "support": 1 }] })).await;

    let viewer = t.as_role(Role::Viewer);
    for path in ["/api/field/voters", "/api/field/lists", &format!("/api/field/canvass/{list}"), "/api/field/status", "/api/field/options", "/api/field/mine"] {
        let (s, _) = viewer.get(path).await;
        assert_eq!(s, 403, "viewer on {path}");
    }
    let (s, _) = viewer.post("/api/field/universe/count", json!({})).await;
    assert_eq!(s, 403);
    let (s, d) = viewer.get("/api/field/dashboard").await;
    assert_eq!(s, 200);
    assert_eq!(d["knocked"], 1);
    let text = d.to_string();
    assert!(!text.contains("Elm") && !text.contains("Larkfield") && !text.contains("Sample"), "no names or addresses for viewers: {text}");
    assert!(d["volunteers"].as_array().unwrap().is_empty());

    // The candidate sees the dashboard (with names of lists), not the voter file.
    let cand = t.as_role(Role::Candidate);
    assert_eq!(cand.get("/api/field/dashboard").await.0, 200);
    assert_eq!(cand.get("/api/field/voters").await.0, 403);
    assert_eq!(cand.get(&format!("/api/field/canvass/{list}")).await.0, 403);
    // ...unless the list is given to them to walk.
    let cand_id = t.user(Role::Candidate).id.clone();
    let (s, v) = c.patch(&format!("/api/field/lists/{list}"), json!({ "assignee_id": cand_id, "due_date": "2027-01-05" })).await;
    assert_eq!(s, 200, "{v}");
    assert_eq!(cand.get(&format!("/api/field/canvass/{list}")).await.0, 200);
    assert_eq!(cand.get("/api/field/mine").await.1["lists"].as_array().unwrap().len(), 1);
    let viewer_id = t.user(Role::Viewer).id.clone();
    assert_eq!(c.patch(&format!("/api/field/lists/{list}"), json!({ "assignee_id": viewer_id })).await.0, 422);
    assert_eq!(t.as_role(Role::Candidate).post("/api/field/lists/cut", json!({})).await.0, 403);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn share_links_open_one_list_with_little_shown() {
    let t = app(modules()).await;
    let (c, list) = small_program(&t).await;
    // A second list in another town.
    let (_, v) = c.post("/api/field/lists/cut", json!({ "filters": { "cities": ["Brindle Creek"] } })).await;
    let other = v["ids"][0].as_str().unwrap().to_string();
    let (_, other_list) = c.get(&format!("/api/field/canvass/{other}")).await;
    let (other_door, other_voters) = door_of(&other_list, "7 Pine Ct");

    let (s, sh) = c.post(&format!("/api/field/lists/{list}/shares"), json!({ "name": "Pat Volunteer", "days": 3 })).await;
    assert_eq!(s, 200, "{sh}");
    let path = sh["path"].as_str().unwrap().to_string();
    let token = path.trim_start_matches("/walk/").to_string();
    let anon = t.anonymous();
    let (s, p) = anon.get(&format!("/api/walk/{token}")).await;
    assert_eq!(s, 200, "{p}");
    let text = p.to_string();
    assert!(text.contains("Avery S."), "first name and last initial: {text}");
    assert!(!text.contains("Sample\"") && !text.contains("\"voter_id\"") && !text.contains("1000"), "no last names or voter ids: {text}");
    assert!(p["doors"][0]["voters"][0]["age"].is_number());
    // Results for this list are taken; another list's door or voter is not.
    let (door, voters) = door_of(&p, "5 Elm St");
    let (s, v) = anon
        .post(&format!("/api/walk/{token}/results"), json!({ "results": [
            { "client_id": "s1", "door": door, "result": "talked", "support": 1 },
            { "client_id": "s2", "door": other_door, "result": "talked" },
            { "client_id": "s3", "door": door, "voter_ids": other_voters, "result": "talked" },
        ]}))
        .await;
    assert_eq!(s, 200, "{v}");
    assert_eq!(v["new"], 1, "{v}");
    assert_eq!(v["refused"].as_array().unwrap().len(), 2, "{v}");
    let by: String = t.conn().query_row("SELECT by_name FROM fld_knocks WHERE voter_ref = ?1", [&voters[0]], |r| r.get(0)).unwrap();
    assert_eq!(by, "Pat Volunteer");
    // A made-up token, and the link once it is turned off or out of date.
    assert_eq!(anon.get("/api/walk/abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG").await.0, 404);
    let sid = sh["id"].as_str().unwrap();
    assert_eq!(c.delete(&format!("/api/field/shares/{sid}")).await.0, 200);
    let (s, v) = anon.get(&format!("/api/walk/{token}")).await;
    assert_eq!(s, 404);
    assert!(v.to_string().contains("expired or was turned off"), "{v}");
    let (_, sh2) = c.post(&format!("/api/field/lists/{list}/shares"), json!({ "name": "Sam", "days": 1 })).await;
    let tok2 = sh2["path"].as_str().unwrap().trim_start_matches("/walk/").to_string();
    t.conn().execute("UPDATE fld_shares SET expires_at = '2020-01-01T00:00:00Z' WHERE id = ?1", [sh2["id"].as_str().unwrap()]).unwrap();
    assert_eq!(anon.get(&format!("/api/walk/{tok2}")).await.0, 404);
    assert_eq!(anon.post(&format!("/api/walk/{tok2}/results"), json!({ "results": [] })).await.0, 404);
    // The token is never stored as typed.
    let stored: i64 = t.conn().query_row("SELECT COUNT(*) FROM fld_shares WHERE token_hash = ?1", [&tok2], |r| r.get(0)).unwrap();
    assert_eq!(stored, 0);
}

#[test]
fn capitals_in_names_read_like_names() {
    let t = hq_field::voterfile::title_case;
    assert_eq!(t("O\u{2019}BRIEN"), "O\u{2019}Brien");
    assert_eq!(t("SMITH-JONES"), "Smith-Jones");
    assert_eq!(t("JOE'S WAY NE"), "Joe's Way NE");
}
