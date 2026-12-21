//! Picking up exports from a folder: only files whose size held steady and that are 30 seconds old, each file once,
//! files with an unknown layout listed but not imported, and the person's files never touched. Plus the reminder.

use chrono::{Duration, TimeZone};
use hq_core::prelude::*;
use hq_devkit::test::app;
use hq_imports::folder;

const VAN_HEAD: &str = "VANID,Last Name,First Name,Zip5,Contact Type,Result,Date Canvassed,Canvassed By\n";

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn picks_up_mapped_exports_once() {
    let t = app(vec![hq_imports::module()]).await;
    let dir = tempfile::tempdir().unwrap();
    let owner = t.as_role(Role::Owner);

    // A server with no such folder explains it is for the desktop version.
    let (s, v) = owner.put("/api/imports/folder", json!({ "on": true, "path": "/no/such/folder/here" })).await;
    assert_eq!(s, 422);
    assert!(v["error"]["message"].as_str().unwrap_or(&v.to_string()).contains("desktop"), "{v}");
    let (s, v) = owner.put("/api/imports/folder", json!({ "on": true, "path": dir.path().to_string_lossy() })).await;
    assert_eq!(s, 200, "{v}");
    assert_eq!(v["on"], true);

    // The layout is mapped once by hand.
    let first = format!("{VAN_HEAD}900,Sample,Avery,06511,Walk,Talked to,12/18/2026,Rosa M.\n");
    let c = t.as_role(Role::Staff);
    let up = c.upload("/api/files", "van.csv", "text/csv", first.as_bytes(), Some("import")).await;
    let (_, b) = c.post("/api/imports/batches", json!({ "file_id": up.json()["id"] })).await;
    c.post(&format!("/api/imports/batches/{}/import", b["id"].as_str().unwrap()), json!({})).await;

    let p = |n: &str| dir.path().join(n);
    std::fs::write(p("VAN export Dec 19.csv"), format!("{VAN_HEAD}901,Example,Blake,06513,Walk,Not Home,12/19/2026,Rosa M.\n902,Placeholder,Casey,06515,Walk,Talked to,12/19/2026,Devin P.\n")).unwrap();
    std::fs::write(p("budget.csv"), "Line,Amount\nPrinting,100\n").unwrap();
    std::fs::write(p("still downloading.csv"), VAN_HEAD).unwrap();
    std::fs::write(p("notes.pdf"), "not a table").unwrap();

    let now = time::now_utc();
    // First look: everything waits.
    let r = folder::scan(&t.state, now).await.unwrap();
    assert_eq!(r.looked_at, 3, "{r:?}");
    assert_eq!(r.waiting, 3);
    assert!(r.imported.is_empty());
    // Five seconds later the files are steady but too new.
    let r = folder::scan(&t.state, now + Duration::seconds(5)).await.unwrap();
    assert!(r.imported.is_empty(), "{r:?}");
    // One file is still growing.
    std::fs::write(p("still downloading.csv"), format!("{VAN_HEAD}903,Unknown,Riley,06519,Walk,Refused,12/20/2026,Tomas K.\n")).unwrap();
    let r = folder::scan(&t.state, now + Duration::seconds(40)).await.unwrap();
    assert_eq!(r.imported, vec!["VAN export Dec 19.csv".to_string()], "{r:?}");
    assert_eq!(r.no_layout, vec!["budget.csv".to_string()]);
    assert_eq!(r.waiting, 1, "the growing file waits for another look");
    let doors: i64 = t.conn().query_row("SELECT COUNT(*) FROM imp_events WHERE kind = 'door'", [], |r| r.get(0)).unwrap();
    assert_eq!(doors, 3);
    let notice: String = t.conn().query_row("SELECT title FROM notifications ORDER BY at DESC, rowid DESC LIMIT 1", [], |r| r.get(0)).unwrap();
    assert_eq!(notice, "2 door knocks came in from VAN");

    // Next look: the grown file is steady now and old enough.
    let r = folder::scan(&t.state, now + Duration::seconds(80)).await.unwrap();
    assert_eq!(r.imported, vec!["still downloading.csv".to_string()], "{r:?}");
    // Nothing is looked at twice.
    let r = folder::scan(&t.state, now + Duration::seconds(120)).await.unwrap();
    assert!(r.imported.is_empty() && r.no_layout.is_empty(), "{r:?}");
    // The same file saved again under another name is not imported again.
    std::fs::copy(p("VAN export Dec 19.csv"), p("VAN export Dec 19 (1).csv")).unwrap();
    folder::scan(&t.state, now + Duration::seconds(130)).await.unwrap();
    let r = folder::scan(&t.state, now + Duration::seconds(170)).await.unwrap();
    assert_eq!(r.duplicates, vec!["VAN export Dec 19 (1).csv".to_string()], "{r:?}");
    let doors: i64 = t.conn().query_row("SELECT COUNT(*) FROM imp_events WHERE kind = 'door'", [], |r| r.get(0)).unwrap();
    assert_eq!(doors, 4);

    // The person's files are all still there, unchanged.
    for n in ["VAN export Dec 19.csv", "VAN export Dec 19 (1).csv", "budget.csv", "still downloading.csv", "notes.pdf"] {
        assert!(p(n).exists(), "{n}");
    }
    // The page lists the one that needs a layout, and it can be opened to map.
    let (_, v) = owner.get("/api/imports/folder").await;
    let found = v["files"].as_array().unwrap().iter().find(|f| f["name"] == "budget.csv").unwrap().clone();
    assert_eq!(found["note"], "Found, not imported: pick a layout");
    let (s, o) = c.post("/api/imports/folder/open", json!({ "path": found["path"] })).await;
    assert_eq!(s, 200, "{o}");
    // Any other path is refused.
    let (s, _) = c.post("/api/imports/folder/open", json!({ "path": "/etc/passwd" })).await;
    assert_eq!(s, 404);

    // Switched off: nothing is looked at.
    owner.put("/api/imports/folder", json!({ "on": false })).await;
    std::fs::write(p("later.csv"), format!("{VAN_HEAD}904,Lane,Morgan,06511,Walk,Talked to,12/21/2026,Rosa M.\n")).unwrap();
    let r = folder::scan(&t.state, now + Duration::seconds(400)).await.unwrap();
    assert_eq!(r.looked_at, 0);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn weekday_reminder() {
    let tz = chrono_tz::America::New_York;
    // Saturday Dec 19, 2026 at noon -> Monday Dec 21 at 9:00 (14:00 UTC).
    let sat = tz.with_ymd_and_hms(2026, 12, 19, 12, 0, 0).unwrap().with_timezone(&chrono::Utc);
    let next = folder::next_weekday_at(sat, "09:00", tz).unwrap();
    assert_eq!(time::fmt(next), "2026-12-21T14:00:00Z");
    // Monday 8:00 -> the same day at 9.
    let mon = tz.with_ymd_and_hms(2026, 12, 21, 8, 0, 0).unwrap().with_timezone(&chrono::Utc);
    assert_eq!(time::fmt(folder::next_weekday_at(mon, "09:00", tz).unwrap()), "2026-12-21T14:00:00Z");

    let t = app(vec![hq_imports::module()]).await;
    let (s, v) = t.as_role(Role::Staff).put("/api/imports/reminder", json!({ "on": true, "time": "09:00" })).await;
    assert_eq!(s, 200, "{v}");
    assert!(v["next_at"].is_string());
    let n: i64 = t.conn().query_row("SELECT COUNT(*) FROM jobs WHERE kind = 'imports.reminder' AND status = 'queued'", [], |r| r.get(0)).unwrap();
    assert_eq!(n, 1);
    // Turning it on again does not add a second one.
    t.as_role(Role::Staff).put("/api/imports/reminder", json!({ "on": true, "time": "09:00" })).await;
    let n: i64 = t.conn().query_row("SELECT COUNT(*) FROM jobs WHERE kind = 'imports.reminder' AND status = 'queued'", [], |r| r.get(0)).unwrap();
    assert_eq!(n, 1);
}
