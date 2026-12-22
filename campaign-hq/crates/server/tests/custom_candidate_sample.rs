//! The whole sample campaign (every sample seeder the server runs: shared sample data, imports, field, mail, the
//! morning brief, connections) for a real candidate: nothing anywhere says Jane Doe, claims an office ("State Senate",
//! "for-state-senate" in a form name) or a made-up record. Checked in every table, in what the main pages' API
//! answers say, and in the web pages' own hint text.

use hq_core::prelude::*;
use hq_devkit::test::app;

/// Words that mean the sample still talks about Jane Doe or claims an office. Compared in lower case.
const BANNED: &[&str] = &[
    "jane", "state senate", "state-senate", "statesenate", "for senate", "forsenate", "12th district",
    "former teacher", "proud to be endorsed", "shoreline families", "marshes", "for your endorsement",
    "post: endorsement", "school funding for small towns", "corporate pacs",
];

fn hits(text: &str) -> Option<&'static str> {
    let v = text.to_lowercase().replace("janet", "");
    // "Doe" only as a whole word ("does" and "doesn't" are fine).
    let doe = v.split(|c: char| !c.is_alphanumeric()).any(|w| w == "doe");
    if doe {
        return Some("doe");
    }
    BANNED.iter().copied().find(|b| v.contains(b))
}

fn every_text(c: &hq_core::rusqlite::Connection) -> Vec<(String, String, String)> {
    let tables: Vec<String> = {
        let mut st = c.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").unwrap();
        let rows = st.query_map([], |r| r.get::<_, String>(0)).unwrap();
        rows.map(|r| r.unwrap()).collect()
    };
    let mut out = Vec::new();
    for t in tables {
        let mut st = c.prepare(&format!("SELECT * FROM \"{t}\"")).unwrap();
        let cols: Vec<String> = st.column_names().iter().map(|s| s.to_string()).collect();
        let mut rows = st.query([]).unwrap();
        while let Some(r) = rows.next().unwrap() {
            for (i, col) in cols.iter().enumerate() {
                if let Ok(hq_core::rusqlite::types::ValueRef::Text(b)) = r.get_ref(i) {
                    out.push((t.clone(), col.clone(), String::from_utf8_lossy(b).into_owned()));
                }
            }
        }
    }
    out
}

/// Every string in a JSON answer, with its path. Lists of choices to pick from (`offices`, `options`) are left out:
/// "State Senate" as one office among many to pick is not a claim about the candidate.
fn strings(v: &Value, path: &str, out: &mut Vec<(String, String)>) {
    match v {
        Value::String(s) => out.push((path.to_string(), s.clone())),
        Value::Array(a) => a.iter().enumerate().for_each(|(i, x)| strings(x, &format!("{path}[{i}]"), out)),
        Value::Object(o) => {
            for (k, x) in o {
                if ["offices", "options", "office_options", "rule_sets"].contains(&k.as_str()) {
                    continue;
                }
                strings(x, &format!("{path}.{k}"), out);
            }
        }
        _ => {}
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_whole_sample_for_another_candidate_names_no_office_and_no_jane() {
    let t = app(hq_server::modules()).await;
    hq_demo::set_candidate(&t.state, "Jacque Howard").await.expect("candidate");
    hq_demo::set_owner(&t.state, "Juven").await.expect("owner");
    hq_server::seed_demo(&t.state).await.expect("seed");

    let campaign = hq_core::campaign::Campaign::load(&t.state).await.unwrap();
    assert_eq!(campaign.donate_url, "https://secure.actblue.com/donate/jacque-howard-campaign");
    let forms: Vec<String> = {
        let c = t.conn();
        let mut st = c.prepare("SELECT name FROM ab_forms").unwrap();
        let rows = st.query_map([], |r| r.get::<_, String>(0)).unwrap();
        rows.map(|r| r.unwrap()).collect()
    };
    assert!(forms.contains(&"jacque-howard-campaign".to_string()), "{forms:?}");

    // The owner has the chosen name, and nothing calls them (or anyone else) by the made-up one.
    let owner: String = t.conn().query_row("SELECT name FROM users WHERE email = 'owner@example.org'", [], |r| r.get(0)).unwrap();
    assert_eq!(owner, "Juven");
    let morgans: Vec<_> = every_text(&t.conn()).into_iter().filter(|(_, _, v)| v.contains("Morgan")).collect();
    assert!(morgans.is_empty(), "{morgans:#?}");

    // Every table.
    let found: Vec<String> = every_text(&t.conn())
        .into_iter()
        .filter_map(|(tb, col, v)| hits(&v).map(|b| format!("{tb}.{col} ({b}): {}", v.chars().take(140).collect::<String>())))
        .collect();
    assert!(found.is_empty(), "the sample still says: {found:#?}");

    // What the pages are given (sealed rows such as each person's email are only readable here).
    let pages = [
        "/api/bootstrap", "/api/home/overview", "/api/home/todos", "/api/home/announcements", "/api/brief",
        "/api/mail/threads", "/api/mail/account", "/api/mail/shared", "/api/finance/limits", "/api/finance/compliance",
        "/api/finance/compliance/settings", "/api/finance/summary", "/api/connections", "/api/connections/health",
        "/api/field/dashboard", "/api/field/lists", "/api/imports/field", "/api/imports/imports", "/api/fundraising/forms",
        "/api/fundraising/summary", "/api/inbox/conversations", "/api/inbox/replies", "/api/ai/answers", "/api/flows",
        "/api/broadcasts", "/api/growth", "/api/schedule/today", "/api/schedule/events", "/api/team/tasks",
    ];
    let mut problems = Vec::new();
    let mut answered = 0;
    for role in [Role::Owner, Role::Candidate] {
        for p in pages {
            let (s, d) = t.as_role(role).get(p).await;
            if s.as_u16() != 200 {
                continue;
            }
            answered += 1;
            let mut all = Vec::new();
            strings(&d, "", &mut all);
            for (path, v) in all {
                if let Some(b) = hits(&v) {
                    problems.push(format!("{role:?} {p}{path} ({b}): {}", v.chars().take(140).collect::<String>()));
                }
            }
        }
    }
    assert!(answered >= 30, "only {answered} of the pages answered");

    // Pledges and call-backs put on the schedule name the donor; a viewer sees only what kind of event it is.
    let pledgers: Vec<String> = {
        let c = t.conn();
        let mut st = c.prepare("SELECT DISTINCT p.name FROM fr_pledges p JOIN sch_events e ON e.ref_type = 'pledge' AND e.ref_id = p.id").unwrap();
        let rows = st.query_map([], |r| r.get::<_, String>(0)).unwrap();
        rows.map(|r| r.unwrap()).collect()
    };
    assert!(!pledgers.is_empty(), "the sample has pledges on the schedule");
    let today = hq_core::time::today(hq_core::time::tz(&t.state));
    let day = hq_core::time::parse_date(&today).unwrap();
    let range = format!("/api/schedule/events?from={}&to={}", day - hq_core::chrono::Duration::days(40), day + hq_core::chrono::Duration::days(40));
    for p in [range.as_str(), "/api/home/overview", "/api/schedule/today"] {
        let (s, d) = t.as_role(Role::Viewer).get(p).await;
        assert_eq!(s.as_u16(), 200, "{p}: {d}");
        let text = d.to_string();
        for n in &pledgers {
            assert!(!text.contains(n.as_str()), "a viewer is told {n} in {p}");
        }
        let (_, staff) = t.as_role(Role::Staff).get(p).await;
        if p == range {
            assert!(pledgers.iter().any(|n| staff.to_string().contains(n.as_str())), "staff still see who to call");
        }
    }
    assert!(problems.is_empty(), "the pages are told: {problems:#?}");
}

/// The web pages' own examples and hints never name Jane Doe or an office of hers.
#[test]
fn web_pages_carry_no_jane_examples() {
    fn walk(dir: &std::path::Path, out: &mut Vec<std::path::PathBuf>) {
        for e in std::fs::read_dir(dir).unwrap() {
            let p = e.unwrap().path();
            if p.is_dir() {
                walk(&p, out);
            } else if p.extension().is_some_and(|x| x == "js" || x == "html") {
                out.push(p);
            }
        }
    }
    let web = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../web");
    let mut files = Vec::new();
    walk(&web.join("js"), &mut files);
    let mut found = Vec::new();
    for f in files {
        let text = std::fs::read_to_string(&f).unwrap();
        for (n, line) in text.lines().enumerate() {
            let l = line.to_lowercase();
            if ["jane", "state senate", "state-senate", "janedoe", "forsenate"].iter().any(|b| l.contains(b)) {
                found.push(format!("{}:{}: {}", f.display(), n + 1, line.trim()));
            }
        }
    }
    assert!(found.is_empty(), "the web pages still say: {found:#?}");
}
