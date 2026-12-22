//! The sample imports (VAN door knocks, NGP gifts, texts, a sign-in source) for a sample campaign about a real
//! candidate: made-up lines only, nothing about the candidate, and seeding twice gives the same.

use hq_core::prelude::*;
use hq_devkit::test::app;

fn texts(c: &hq_core::rusqlite::Connection) -> Vec<(String, String, String)> {
    let mut out = Vec::new();
    for t in ["imp_batches", "imp_people", "imp_events", "imp_sources", "imp_layouts"] {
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
async fn sample_imports_invent_nothing_about_the_candidate() {
    let t = app(hq_server::modules()).await;
    hq_demo::set_candidate(&t.state, "Jacque Howard").await.expect("candidate");
    hq_demo::seed(&t.state).await.expect("seed");
    let r = hq_imports::sample::seed(&t.state).await.expect("sample imports");
    assert!(r.doors > 10, "{r:?}");
    assert!(r.people_unmatched >= 10, "{r:?}");

    let banned = [
        "Jane", " Doe", "State Senate", "12th district", "former teacher", "proud to be endorsed", "fight for", "marshes",
        "Jacque", "Howard",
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
    assert!(found.is_empty(), "sample imports say: {found:#?}");

    // Some sample donors were knocked before they gave; a sign-in source waits for its first sign-in.
    let (_, f) = t.as_role(Role::Staff).get("/api/imports/field").await;
    assert!(f["knocked_then_gave"].as_i64().unwrap() >= 3, "{f}");
    assert!(f["doors_week"].as_i64().unwrap() >= 1, "{f}");
    let status: String = t.conn().query_row("SELECT status FROM imp_sources WHERE sample = 1", [], |r| r.get(0)).unwrap();
    assert_eq!(status, "needs_signin");

    // Seeding again replaces, never doubles.
    let lines: i64 = t.conn().query_row("SELECT COUNT(*) FROM imp_events", [], |r| r.get(0)).unwrap();
    hq_imports::sample::seed(&t.state).await.expect("again");
    let again: i64 = t.conn().query_row("SELECT COUNT(*) FROM imp_events", [], |r| r.get(0)).unwrap();
    assert_eq!(lines, again);
    let sources: i64 = t.conn().query_row("SELECT COUNT(*) FROM imp_sources", [], |r| r.get(0)).unwrap();
    assert_eq!(sources, 1);
}
