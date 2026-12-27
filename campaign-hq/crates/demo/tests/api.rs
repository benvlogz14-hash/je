//! The sample data through the real app: every module mounted, seeded, every list endpoint asked, then cleared.

use hq_core::prelude::*;
use hq_devkit::test::{app, TestApp};

/// Tables the sample data fills. Counts are compared with a fresh app, since some modules add built-in rows
/// (categories, event types) of their own.
const TABLES: &[&str] = &[
    "ab_contributions", "ab_donors", "ab_recurring", "ab_imports", "ab_webhook_events", "ab_forms",
    "fr_refcodes", "fr_refcode_costs", "fr_goals", "fr_call_sheets", "fr_call_items", "fr_call_sessions", "fr_pledges",
    "fin_accounts", "fin_vendors", "fin_transactions", "fin_budgets", "fin_recurring", "fin_debts", "fin_periods",
    "msg_channels", "msg_contacts", "msg_tags", "msg_contact_tags", "msg_fields", "msg_messages", "msg_posts",
    "msg_comments", "msg_segments", "msg_canned", "msg_webhook_events",
    "flow_flows", "flow_triggers", "flow_runs", "flow_events", "bc_broadcasts", "bc_recipients",
    "seq_sequences", "seq_subscriptions", "gr_tools",
    "sch_calendars", "sch_events", "sch_call_sessions",
    "chat_messages", "chat_reads", "tasks", "approvals", "activity", "notifications", "notification_reads",
    "ai_usage", "kb_articles", "kb_gaps", "links", "link_clicks", "attributions",
];

/// List endpoints, by module. A 404 means the module has not built that page yet; it is reported, not failed.
const ENDPOINTS: &[&str] = &[
    "/api/bootstrap",
    "/api/notifications",
    "/api/team/approvals",
    "/api/team/approvals/count",
    "/api/team/tasks",
    "/api/team/chat/rooms",
    "/api/team/chat/unread",
    "/api/team/activity",
    "/api/team/people",
    "/api/team/data/summary",
    "/api/actblue/status",
    "/api/actblue/imports",
    "/api/actblue/webhooks",
    "/api/fundraising/summary",
    "/api/fundraising/series",
    "/api/fundraising/latest",
    "/api/fundraising/map",
    "/api/fundraising/patterns",
    "/api/fundraising/forms",
    "/api/fundraising/recurring",
    "/api/fundraising/compliance",
    "/api/fundraising/refcodes",
    "/api/fundraising/links",
    "/api/fundraising/goals",
    "/api/fundraising/donors",
    "/api/fundraising/donors/tags",
    "/api/fundraising/calltime/sheets",
    "/api/fundraising/calltime/pledges",
    "/api/finance/periods",
    "/api/finance/categories",
    "/api/finance/accounts",
    "/api/finance/vendors",
    "/api/finance/transactions",
    "/api/finance/recurring",
    "/api/finance/summary",
    "/api/finance/overview",
    "/api/finance/cash",
    "/api/finance/budget",
    "/api/finance/forecast",
    "/api/finance/debts",
    "/api/finance/limits",
    "/api/finance/reports/itemized",
    "/api/finance/reports/disbursements",
    "/api/channels",
    "/api/inbox/summary",
    "/api/inbox/conversations",
    "/api/inbox/teammates",
    "/api/inbox/channels",
    "/api/inbox/contacts",
    "/api/inbox/tags",
    "/api/inbox/fields",
    "/api/inbox/segments",
    "/api/inbox/replies",
    "/api/flows",
    "/api/broadcasts",
    "/api/broadcasts/sequences",
    "/api/growth",
    "/api/growth/tools",
    "/api/schedule/events",
    "/api/schedule/today",
    "/api/schedule/types",
    "/api/schedule/requests",
    "/api/schedule/key-dates",
    "/api/schedule/calendars",
    "/api/ai/usage",
    "/api/ai/answers",
    "/api/ai/gaps",
    "/api/home/overview",
    "/api/home/bell",
];

async fn counts(t: &TestApp) -> Vec<(String, i64)> {
    let c = t.conn();
    TABLES
        .iter()
        .map(|name| {
            let n: i64 = c.query_row(&format!("SELECT COUNT(*) FROM {name}"), [], |r| r.get(0)).unwrap_or(-1);
            (name.to_string(), n)
        })
        .collect()
}

fn items_len(v: &Value) -> Option<usize> {
    v.get("items").and_then(|i| i.as_array()).map(|a| a.len())
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn sample_data_fills_every_module_and_clears() {
    let t = app(hq_server::modules()).await;
    let before = counts(&t).await;

    let started = std::time::Instant::now();
    let report = hq_demo::seed(&t.state).await.expect("seed");
    let took = started.elapsed();
    println!("seed report: {report:?} in {took:?}");
    assert!(took.as_secs_f64() < 10.0, "seeding took {took:?}");

    let after = counts(&t).await;
    let mut empty = Vec::new();
    for ((name, b), (_, a)) in before.iter().zip(after.iter()) {
        println!("{name:22} {b:>6} -> {a:>6}");
        if a <= b {
            empty.push(name.clone());
        }
    }
    assert!(empty.is_empty(), "these tables got no sample rows: {empty:?}");
    assert!(report.contributions >= 3500, "{report:?}");
    assert!((1200..=1400).contains(&report.donors), "{report:?}");
    assert!(report.contacts == 400, "{report:?}");
    assert!(report.messages >= 1200, "{report:?}");
    assert!(report.flows >= 8, "{report:?}");

    // The label is on.
    let label: Option<bool> = t.state.settings.get("campaign.sample_data").await.unwrap();
    assert_eq!(label, Some(true));

    // Every list endpoint, as the owner: nothing empty.
    let owner = t.as_role(Role::Owner);
    let mut missing = Vec::new();
    let mut blank = Vec::new();
    for path in ENDPOINTS {
        let (status, body) = owner.get(path).await;
        if matches!(status.as_u16(), 404 | 405) {
            missing.push(*path);
            continue;
        }
        assert!(status.is_success(), "{path} answered {status}: {body}");
        let is_blank = match items_len(&body) {
            Some(n) => n == 0,
            None => body.is_null() || body.as_object().is_some_and(|o| o.is_empty()) || body.as_array().is_some_and(|a| a.is_empty()),
        };
        if is_blank {
            blank.push(*path);
        }
    }
    println!("not built yet (404): {missing:?}");
    assert!(blank.is_empty(), "these endpoints came back empty with sample data: {blank:?}");

    // Donor details never reach the viewer.
    let email: String = t
        .conn()
        .query_row("SELECT email FROM ab_donors WHERE email <> '' ORDER BY total_cents DESC LIMIT 1", [], |r| r.get(0))
        .unwrap();
    let viewer = t.as_role(Role::Viewer);
    for path in ENDPOINTS {
        let (status, body) = viewer.get(path).await;
        if status.is_success() {
            assert!(!body.to_string().contains(&email), "{path} showed a donor's email to the viewer");
        }
    }
    // Nobody signed out sees anything.
    let (status, _) = t.anonymous().get("/api/fundraising/donors").await;
    assert!(matches!(status.as_u16(), 401 | 404), "{status}");

    // Rows the app itself wrote while the endpoints were asked (sign-ins and the like) are not sample rows.
    let mid = counts(&t).await;
    let own: Vec<i64> = mid.iter().zip(after.iter()).map(|((_, m), (_, a))| m - a).collect();

    // Seeding again gives the same amount, not double.
    let again = hq_demo::seed(&t.state).await.expect("seed again");
    assert_eq!(again.contributions, report.contributions);
    assert_eq!(counts(&t).await, mid);

    // Clear: back to a fresh app.
    hq_demo::clear(&t.state).await.expect("clear");
    let cleared = counts(&t).await;
    let left: Vec<_> = before
        .iter()
        .zip(cleared.iter())
        .zip(own.iter())
        .filter(|(((_, b), (_, c)), o)| b + **o != *c)
        .map(|(((n, b), (_, c)), o)| format!("{n}: {b} before (+{o} the app's own), {c} after clear"))
        .collect();
    assert!(left.is_empty(), "clear left rows behind: {left:?}");
    let label: Option<bool> = t.state.settings.get("campaign.sample_data").await.unwrap();
    assert_eq!(label, Some(false));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn clear_leaves_a_persons_own_rows() {
    let t = app(hq_server::modules()).await;
    hq_demo::seed(&t.state).await.expect("seed");
    let owner = t.user(Role::Owner).id.clone();
    t.conn()
        .execute(
            "INSERT INTO tasks (id, title, status, created_by, created_at, updated_at) VALUES ('tsk_01jabcdefghjkmnpqrstvwxyz0', 'A real task', 'todo', ?1, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
            [&owner],
        )
        .unwrap();
    hq_demo::clear(&t.state).await.expect("clear");
    let n: i64 = t.conn().query_row("SELECT COUNT(*) FROM tasks", [], |r| r.get(0)).unwrap();
    assert_eq!(n, 1, "the person's own task should stay");
}

/// Every text value in every table, as `(table, column, text)`.
fn all_text(c: &hq_core::rusqlite::Connection) -> Vec<(String, String, String)> {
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

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn sample_data_for_another_candidate_names_them_and_invents_nothing() {
    let t = app(hq_server::modules()).await;
    hq_demo::set_candidate(&t.state, "Jacque Howard").await.expect("candidate");
    let report = hq_demo::seed(&t.state).await.expect("seed");
    assert!(report.contributions > 100);

    let campaign = hq_core::campaign::Campaign::load(&t.state).await.unwrap();
    assert_eq!(campaign.name, "Jacque Howard Campaign");
    assert_eq!(campaign.candidate_name, "Jacque Howard");
    assert_eq!(campaign.candidate_first_name, "Jacque");
    assert_eq!(campaign.office, hq_demo::NEUTRAL_OFFICE);
    assert_eq!(campaign.state, "");
    assert_eq!(campaign.district, "");
    let cand: String = t
        .conn()
        .query_row("SELECT name FROM users WHERE email = 'candidate@example.org'", [], |r| r.get(0))
        .unwrap();
    assert_eq!(cand, "Jacque Howard");

    let banned = [
        "Jane", "jane", " Doe", "State Senate", "12th district", "does not take money from corporate PACs", "former teacher",
        "proud to be endorsed", "shoreline families", "fight for", "marshes", "for your endorsement", "post: endorsement",
        "property taxes\\n", "school funding for small towns",
    ];
    let found: Vec<String> = all_text(&t.conn())
        .into_iter()
        .filter(|(_, col, v)| {
            // Record numbers are random letters, and now and then they spell a name.
            if col == "id" || col.ends_with("_id") {
                return false;
            }
            let v = v.replace("Janet", "").replace("janet", "");
            banned.iter().any(|b| v.contains(b))
        })
        .map(|(t, c, v)| format!("{t}.{c}: {}", v.chars().take(140).collect::<String>()))
        .collect();
    assert!(found.is_empty(), "sample text still says: {found:#?}");
    let texts = all_text(&t.conn());
    assert!(texts.iter().any(|(_, _, v)| v.contains("Jacque Howard Campaign")));
    assert!(texts.iter().any(|(_, _, v)| v.contains("Jacque's")));

    // Clearing removes the forms named after them too; seeding again gives the same amount.
    let again = hq_demo::seed(&t.state).await.expect("seed again");
    assert_eq!(again.contributions, report.contributions);
    hq_demo::clear(&t.state).await.expect("clear");
    let forms: i64 = t.conn().query_row("SELECT COUNT(*) FROM ab_forms WHERE name LIKE 'jacque-howard%'", [], |r| r.get(0)).unwrap();
    assert_eq!(forms, 0);

    // Back to Jane Doe.
    hq_demo::set_candidate(&t.state, "").await.unwrap();
    hq_demo::seed(&t.state).await.expect("seed as Jane");
    let campaign = hq_core::campaign::Campaign::load(&t.state).await.unwrap();
    assert_eq!(campaign.name, hq_demo::CAMPAIGN_NAME);
    assert_eq!(campaign.candidate_name, "Jane Doe");
    assert_eq!(campaign.office, "State Senate");
    assert_eq!(campaign.committee_name, "Friends of Jane Doe");
}

/// A build with none of the other modules still takes the sample out (their tables are not there).
#[tokio::test]
async fn clear_needs_no_other_module() {
    let t = app(Vec::new()).await;
    hq_demo::seed(&t.state).await.unwrap();
    hq_demo::clear(&t.state).await.unwrap();
    let n: i64 = t.conn().query_row("SELECT COUNT(*) FROM ab_contributions", [], |r| r.get(0)).unwrap();
    assert_eq!(n, 0);
}

/// Sample chat is stamped in waking hours, campaign time, and never in the future, whatever time it is filled at.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn sample_chat_is_in_the_daytime() {
    let t = app(hq_server::modules()).await;
    hq_demo::seed(&t.state).await.expect("seed");
    let tz = hq_core::campaign::Campaign::load(&t.state).await.unwrap().timezone;
    let tz: hq_core::chrono_tz::Tz = tz.parse().unwrap();
    let conn = t.conn();
    let mut st = conn.prepare("SELECT at FROM chat_messages").unwrap();
    let all: Vec<String> = st.query_map([], |r| r.get(0)).unwrap().map(Result::unwrap).collect();
    assert!(all.len() > 40, "{}", all.len());
    for at in all {
        let when = hq_core::chrono::DateTime::parse_from_rfc3339(&at).unwrap().with_timezone(&hq_core::chrono::Utc);
        assert!(when <= hq_core::chrono::Utc::now(), "{at}");
        let hour = hq_core::chrono::Timelike::hour(&when.with_timezone(&tz));
        assert!((8..=20).contains(&hour), "{at} is {hour}:00 for the campaign");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_sample_is_a_colorado_campaign_inside_its_own_limits() {
    let t = app(hq_server::modules()).await;
    hq_demo::seed(&t.state).await.expect("seed");
    let one = |sql: &str| -> i64 { t.conn().query_row(sql, [], |r| r.get(0)).unwrap() };
    // Nobody has given past the limit, and donor totals are what a real import would make of the gifts.
    assert_eq!(one("SELECT COUNT(*) FROM (SELECT donor_id FROM ab_contributions WHERE status != 'refunded' GROUP BY donor_id HAVING SUM(amount_cents) > 250000)"), 0);
    assert_eq!(one("SELECT COALESCE(SUM(total_cents), 0) FROM ab_donors"), one("SELECT COALESCE(SUM(amount_cents - COALESCE(refund_cents, 0)), 0) FROM ab_contributions"));
    assert_eq!(one("SELECT COUNT(*) FROM fr_call_items i JOIN ab_donors d ON d.id = i.donor_id WHERE i.ask_cents > 250000 - d.total_cents OR i.ask_cents <= 0"), 0);
    // Colorado towns and numbers, like the rules it is checked against.
    assert_eq!(one("SELECT COUNT(*) FROM ab_donors WHERE state = 'CT' OR city IN ('Branford', 'Guilford', 'Madison') OR phone LIKE '%203) 555%'"), 0);
    assert!(one("SELECT COUNT(*) FROM ab_donors WHERE city = 'Arvada' AND state = 'CO'") > 0);
    // Compliance shows a few recent things to fix, none past its deadline.
    let (status, body) = t.as_role(Role::Owner).get("/api/finance/compliance").await;
    assert!(status.is_success(), "{body}");
    let issues = body["issues"].as_array().unwrap();
    assert!((2..=4).contains(&issues.len()), "{issues:#?}");
    let today = body["today"].as_str().unwrap();
    assert!(issues.iter().all(|i| i["due_date"].as_str().unwrap_or("9999") >= today), "{issues:#?}");
    let (_, alerts) = t.as_role(Role::Owner).get("/api/finance/alerts").await;
    assert!(alerts["items"].as_array().unwrap().iter().all(|a| a["days_left"].as_i64().unwrap_or(0) >= 0), "nothing in the sample is late: {alerts}");
}
