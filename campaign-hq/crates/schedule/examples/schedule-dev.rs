//! `HQ_PORT=4319 HQ_DEMO=1 cargo run -p hq-schedule --example schedule-dev` serves the kernel, this module and web/.
//!
//! Unless `HQ_URL_GOOGLE_API` is already set, Google's sign-in and Calendar API are the in-memory stand-in
//! (`hq_schedule::standin`), so the Google Calendar card can be tried end to end: paste any client ID ending in
//! `.apps.googleusercontent.com` and any secret, press Connect, and a few made-up events come in.

use hq_schedule::standin::StandIn;
use serde_json::json;

fn main() {
    if std::env::var("HQ_URL_GOOGLE_API").is_err() {
        let g = StandIn::new();
        let base = g.serve_and_point();
        let tz: chrono_tz::Tz = "America/New_York".parse().expect("zone");
        let today = chrono::Utc::now().with_timezone(&tz).date_naive();
        let at = |days: i64, h: u32, m: u32| {
            let d = today + chrono::Duration::days(days);
            d.and_hms_opt(h, m, 0).expect("time").and_local_timezone(tz).earliest().expect("local").to_rfc3339()
        };
        for (id, title, d, h, mins, private) in [
            ("gsample1", "School pickup", 0, 15, 30, true),
            ("gsample2", "Call with the field director", 1, 9, 30, false),
            ("gsample3", "Family dinner", 2, 18, 90, true),
            ("gsample4", "Podcast taping: Shoreline Voices", 3, 11, 60, false),
        ] {
            g.put(
                StandIn::PRIMARY,
                json!({ "id": id, "summary": title, "visibility": if private { "private" } else { "default" },
                        "start": { "dateTime": at(d, h, 0) }, "end": { "dateTime": at(d, h + (mins / 60) as u32, (mins % 60) as u32) } }),
            );
        }
        eprintln!("Google stand-in at {base} (sign-in says yes at once; nothing leaves this computer).");
    }
    hq_devkit::serve(vec![hq_schedule::module()]);
}
