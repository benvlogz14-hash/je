//! The sample field program (a made-up Colorado-style voter file, walk lists and two weeks of door knocks) for a
//! sample campaign about a real candidate: made-up streets and people only, nothing about the candidate, and seeding
//! twice gives the same.

use hq_core::prelude::*;
use hq_devkit::test::app;

fn texts(c: &hq_core::rusqlite::Connection) -> Vec<(String, String, String)> {
    let mut out = Vec::new();
    for t in ["fld_voters", "fld_elections", "fld_imports", "fld_lists", "fld_knocks", "imp_events"] {
        let mut st = c.prepare(&format!("SELECT * FROM \"{t}\"")).unwrap();
        let cols: Vec<String> = st.column_names().iter().map(|s| s.to_string()).collect();
        let mut rows = st.query([]).unwrap();
        while let Some(r) = rows.next().unwrap() {
            for (i, col) in cols.iter().enumerate() {
                if let Ok(hq_core::rusqlite::types::ValueRef::Text(b)) = r.get_ref(i) {
                    out.push((t.to_string(), col.clone(), String::from_utf8_lossy(b).into_owned()));
                }
            }
        }
    }
    out
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn sample_field_program_invents_nothing_about_the_candidate() {
    let t = app(hq_server::modules()).await;
    hq_demo::set_candidate(&t.state, "Jacque Howard").await.expect("candidate");
    hq_server::seed_demo(&t.state).await.expect("seed");

    let one = |sql: &str| -> i64 { t.conn().query_row(sql, [], |r| r.get(0)).unwrap() };
    let voters = one("SELECT COUNT(*) FROM fld_voters");
    assert!((1800..=2400).contains(&voters), "{voters} voters");
    assert_eq!(one("SELECT COUNT(*) FROM fld_elections"), 4);
    assert_eq!(one("SELECT COUNT(*) FROM fld_lists WHERE status = 'open'"), 3);
    let doors = one("SELECT COUNT(DISTINCT client_id) FROM fld_knocks");
    assert!((120..=180).contains(&doors), "{doors} doors knocked");
    assert!(one("SELECT COUNT(*) FROM fld_voters WHERE donor_id IS NOT NULL") >= 5);
    assert!(one("SELECT COUNT(DISTINCT by_name) FROM fld_knocks") >= 3);

    let banned = [
        "Jane", "jane", " Doe", "State Senate", "12th district", "former teacher", "proud to be endorsed", "fight for",
        "marshes", "Jacque", "Howard",
    ];
    let found: Vec<String> = texts(&t.conn())
        .into_iter()
        // "Janet" is one of the made-up first names, not Jane.
        .filter(|(_, _, v)| {
            let v = v.replace("Janet", "").replace("janet", "");
            banned.iter().any(|b| v.contains(b))
        })
        .map(|(t, c, v)| format!("{t}.{c}: {}", v.chars().take(120).collect::<String>()))
        .collect();
    assert!(found.is_empty(), "the sample field program says: {found:#?}");

    // The dashboard has numbers for everyone signed in.
    let (s, d) = t.as_role(Role::Viewer).get("/api/field/dashboard").await;
    assert_eq!(s.as_u16(), 200, "{d}");
    assert!(d["knocked"].as_i64().unwrap() >= 120, "{d}");

    // Seeding again replaces, never doubles.
    hq_field::sample::seed(&t.state).await.expect("again");
    assert_eq!(one("SELECT COUNT(*) FROM fld_voters"), voters);
    assert_eq!(one("SELECT COUNT(DISTINCT client_id) FROM fld_knocks"), doors);
    assert_eq!(one("SELECT COUNT(*) FROM fld_lists"), 3);
}
