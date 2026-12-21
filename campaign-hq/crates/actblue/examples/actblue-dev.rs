//! `HQ_PORT=4311 HQ_DEMO=1 cargo run -p hq-actblue --example actblue-dev` serves the kernel, this module and web/.
//!
//! For dev runs only, it also:
//! - mounts a stand-in for ActBlue's CSV API at `/dev-actblue` and points `HQ_URL_ACTBLUE_API` at it, so Connect,
//!   Test, Sync now and the history load all work without ActBlue (client id and secret printed below);
//! - with `HQ_DEMO=1`, fills in made-up sample gifts through the real paths: an uploaded CSV for the older history,
//!   the stand-in API for the last two weeks, and a few webhook deliveries for the last two days;
//! - serves a stand-in for the Settings, Connections detail page while that page (another builder's) does not exist,
//!   so `/settings/connections/actblue` shows this module's card.

use std::sync::OnceLock;

use hq_actblue::standin::{Dataset, FakeCancel, FakeGift, StandIn};
use hq_core::prelude::*;

pub const DEV_CLIENT_ID: &str = "4b8f6c1e-2a37-4f0e-9d55-7c1a0e9b2d41";
pub const DEV_CLIENT_SECRET: &str = "sample-secret-for-dev-only";
pub const DEV_HOOK_USER: &str = "campaignhq-devhook";
pub const DEV_HOOK_PASS: &str = "dev-webhook-password-not-for-real-use";

static STANDIN: OnceLock<StandIn> = OnceLock::new();

fn main() {
    let port: u16 = std::env::var("HQ_PORT").ok().and_then(|p| p.trim().parse().ok()).unwrap_or(4311);
    std::env::set_var("HQ_PORT", port.to_string());
    if std::env::var("HQ_URL_ACTBLUE_API").map(|v| v.trim().is_empty()).unwrap_or(true) {
        std::env::set_var("HQ_URL_ACTBLUE_API", format!("http://localhost:{port}/dev-actblue"));
    }
    let s = StandIn::new();
    *s.base.lock().expect("lock") = format!("http://localhost:{port}/dev-actblue");
    let (_, recent, cancels) = sample();
    s.set_client(
        DEV_CLIENT_ID,
        Dataset {
            secret: DEV_CLIENT_SECRET.into(),
            gifts: recent,
            cancels,
            slow: false,
        },
    );
    let _ = STANDIN.set(s);
    println!();
    println!("Stand-in ActBlue CSV API: client id {DEV_CLIENT_ID}, secret {DEV_CLIENT_SECRET}");
    // Home is mounted too: the shell asks for its bell on every page, as in the full app.
    hq_devkit::serve(vec![hq_actblue::module(), hq_home::module(), dev_module()]);
}

fn dev_module() -> ModuleDef {
    ModuleDef::new("actbluedev", Router::new)
        .public_routes(dev_public)
        .start(|state| {
            Box::pin(async move {
                // The stand-in answers at once, so the dev server polls it quickly and loads history briskly.
                state.settings.set("actblue.poll_ms", &500u64, None).await?;
                state.settings.set("actblue.backfill_gap_ms", &1500u64, None).await?;
                let demo = std::env::var("HQ_DEMO").map(|v| v.trim() == "1").unwrap_or(false);
                if demo {
                    // After the sample people exist (the dev kit adds them right after start hooks).
                    tokio::spawn(async move {
                        tokio::time::sleep(std::time::Duration::from_millis(1500)).await;
                        if let Err(e) = seed(&state).await {
                            eprintln!("ActBlue sample data was not added: {}", e.reason());
                        }
                    });
                }
                Ok(())
            })
        })
}

fn dev_public() -> Router<AppState> {
    let s = STANDIN.get().cloned().unwrap_or_default();
    Router::new()
        .nest("/dev-actblue", s.router())
        .route("/js/pages/settings/connection.js", get(connection_page))
}

/// The real Settings, Connections detail page if it exists, else a small stand-in that shows this module's card.
async fn connection_page() -> axum::response::Response {
    use axum::response::IntoResponse;
    let real = hq_devkit::web_dir().join("js/pages/settings/connection.js");
    let body = match tokio::fs::read_to_string(&real).await {
        Ok(t) => t,
        Err(_) => "import { html } from '/js/lib/html.js';\n\
             import ActBlueCard from '/js/pages/settings/connections/actblue.js';\n\
             // Dev stand-in (crates/actblue/examples/actblue-dev.rs): the real page belongs to the Settings builder.\n\
             export default function ConnectionPage({ route }) { return html`<${ActBlueCard} route=${route} />`; }\n"
            .to_string(),
    };
    (
        [
            (axum::http::header::CONTENT_TYPE, "text/javascript; charset=utf-8"),
            (axum::http::header::CACHE_CONTROL, "no-store"),
        ],
        body,
    )
        .into_response()
}

// ---------------------------------------------------------------------------------------------------------------
// Made-up sample gifts.

const FIRST: &[&str] = &[
    "Avery", "Blake", "Casey", "Drew", "Emery", "Finley", "Gray", "Harper", "Indie", "Jordan", "Kai", "Logan", "Morgan",
    "Noel", "Oakley", "Parker", "Quinn", "Reese", "Sage", "Tatum", "Umi", "Vale", "Wren", "Xen", "Yael", "Zion",
];
const LAST: &[&str] = &[
    "Samplesson", "Exampleton", "Placeholder", "Demoforth", "Mockridge", "Fictiv", "Madeupski", "Notreal", "Testwell",
    "Pretendo", "Fauxley", "Imaginary",
];
const ZIPS: &[(&str, &str)] = &[
    ("06103", "Hartford"),
    ("06510", "New Haven"),
    ("06902", "Stamford"),
    ("06810", "Danbury"),
    ("06457", "Middletown"),
    ("06040", "Manchester"),
];
const REFS: &[Option<&str>] = &[
    Some("ig_bio"),
    Some("ig_story_dec"),
    Some("fb_ad_1"),
    Some("em_dec_push"),
    Some("em_dec_push"),
    Some("sms_gotv"),
    Some("qr_townhall"),
    Some("dm_flow_welcome"),
    None,
];
const AMOUNTS: &[&str] = &["5.00", "10.00", "15.00", "25.00", "25.00", "27.00", "50.00", "50.00", "100.00", "250.00"];

struct Rng(u64);
impl Rng {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        self.0 >> 33
    }
    fn pick<'a, T>(&mut self, v: &'a [T]) -> &'a T {
        &v[(self.next() as usize) % v.len()]
    }
}

fn eastern(days_ago: i64, minutes: i64) -> String {
    let now = chrono::Utc::now().with_timezone(&hq_actblue::model::ACTBLUE_TZ);
    let d = now.date_naive() - chrono::Duration::days(days_ago);
    let t = chrono::NaiveTime::from_hms_opt(0, 0, 0).unwrap() + chrono::Duration::minutes(minutes);
    let mut at = d.and_time(t);
    // Nothing in the future: today's gifts are moved to a few minutes ago.
    let latest = now.naive_local() - chrono::Duration::minutes(5);
    if at > latest {
        at = latest - chrono::Duration::minutes(minutes % 120);
    }
    at.format("%Y-%m-%d %H:%M:%S").to_string()
}

/// `(history older than two weeks, the last two weeks, cancellations)`. Deterministic.
fn sample() -> (Vec<FakeGift>, Vec<FakeGift>, Vec<FakeCancel>) {
    let mut r = Rng(20261220);
    let mut all = Vec::new();
    let mut next_id = 7_100_000u64;
    let mut receipt = 31_000u64;
    // One-time gifts over 120 days, more near the end of the month and the end of the year.
    for day in (0..120).rev() {
        let n = 1 + (r.next() % 3) + if day % 30 < 3 { 3 } else { 0 } + if day < 12 { 2 } else { 0 };
        for _ in 0..n {
            next_id += 1;
            receipt += 1;
            let (zip, city) = *r.pick(ZIPS);
            let mut g = FakeGift::new(
                &next_id.to_string(),
                &format!("AB{receipt}"),
                &eastern(day, 7 * 60 + (r.next() % 900) as i64),
                r.pick(AMOUNTS),
                r.pick(FIRST),
                r.pick(LAST),
            );
            g.zip = zip.into();
            g.city = city.into();
            g.refcode = r.pick(REFS).map(str::to_string);
            g.mobile = r.next() % 3 != 0;
            g.express = r.next() % 4 == 0;
            if r.next() % 12 == 0 {
                g.form = "holiday-party".into();
                g.form_kind = "event".into();
            }
            if r.next() % 40 == 0 {
                g.refund_date = Some(eastern((day - 2).max(0), 10 * 60));
            }
            all.push(g);
        }
    }
    // Monthly donors: a charge every 30 days.
    let mut cancels = Vec::new();
    for k in 0..12 {
        receipt += 1;
        let first = FIRST[(k * 5 + 3) % FIRST.len()];
        let last = LAST[(k * 7 + 1) % LAST.len()];
        let each = ["10.00", "15.00", "25.00", "20.26"][k % 4];
        let start_day = 110 - (k as i64 * 7);
        let mut charge = 0;
        let mut d = start_day;
        let mut last_gift = None;
        while d >= 0 {
            charge += 1;
            next_id += 1;
            let mut g = FakeGift::new(&next_id.to_string(), &format!("AB{receipt}"), &eastern(d, 9 * 60 + k as i64), each, first, last);
            g.recurring = Some(("monthly".into(), charge, None, each.into()));
            g.refcode = Some(if k % 2 == 0 { "em_monthly" } else { "dm_flow_welcome" }.into());
            g.form = "jane-doe-monthly".into();
            last_gift = Some(g.clone());
            all.push(g);
            d -= 30;
        }
        if k % 5 == 4 {
            if let Some(g) = last_gift {
                cancels.push(FakeCancel {
                    gift: g,
                    cancelled: eastern(3 + k as i64, 11 * 60),
                    reason: "I only wanted to donate once.".into(),
                    completed: charge,
                });
            }
        }
    }
    // A possible duplicate: the same name with another email in another town.
    next_id += 1;
    receipt += 1;
    let mut twin = FakeGift::new(&next_id.to_string(), &format!("AB{receipt}"), &eastern(20, 600), "35.00", "Avery", "Samplesson");
    twin.email = Some("avery.s.other@example.com".into());
    twin.zip = "06510".into();
    all.push(twin);
    // A big gift this morning (it rings the bell when its webhook arrives).
    next_id += 1;
    receipt += 1;
    let mut big = FakeGift::new(&next_id.to_string(), &format!("AB{receipt}"), &eastern(0, 8 * 60 + 12), "1000.00", "Harper", "Demoforth");
    big.refcode = Some("em_dec_push".into());
    all.push(big);
    let cutoff = eastern(14, 0);
    let (recent, history): (Vec<FakeGift>, Vec<FakeGift>) = all.into_iter().partition(|g| g.date >= cutoff);
    (history, recent, cancels)
}

async fn seed(state: &AppState) -> Result<()> {
    let have: i64 = state.db.call(|c| db::one(c, "SELECT COUNT(*) FROM ab_contributions", [])).await?;
    let owner: Option<User> = state
        .db
        .call(|c| Ok(hq_core::auth::list_users(c)?.into_iter().find(|u| u.role == Role::Owner)))
        .await?;
    let by = owner.as_ref().map(|u| u.id.clone());
    if have > 0 {
        // The shared sample campaign already brought gifts: only connect the stand-in API and switch webhooks on, so
        // Sync now, history loads and webhook deliveries work the same way.
        connect(state, by.as_deref()).await?;
        println!("ActBlue: the stand-in API is connected and webhooks are on (the sample campaign already has gifts).");
        println!("Webhook sign-in for the stand-in: {DEV_HOOK_USER} / {DEV_HOOK_PASS}");
        return Ok(());
    }
    let (history, recent, _) = sample();

    // 1. The older history as an uploaded CSV, with two rows ActBlue's file would not normally have.
    let mut rows: Vec<Vec<(&str, String)>> = history.iter().map(|g| g.csv_row(false)).collect();
    let mut no_id = history[0].csv_row(false);
    no_id.retain(|(k, _)| *k != "Lineitem ID");
    rows.push(no_id);
    let mut zero = history[1].csv_row(false);
    zero.retain(|(k, _)| *k != "Amount" && *k != "Lineitem ID");
    zero.push(("Amount", "0.00".into()));
    zero.push(("Lineitem ID", "7999999".into()));
    rows.push(zero);
    let csv = hq_actblue::csvfile::build_csv(hq_actblue::csvfile::CONTRIBUTION_HEADER, &rows);
    let f = hq_core::files::store(state, "actblue-contributions-history.csv", Some("text/csv"), csv.into_bytes(), Some("import"), by.as_deref()).await?;
    let import_id = hq_actblue::run::create_import(
        state,
        hq_actblue::run::NewImport {
            kind: "csv_upload",
            filename: Some(f.name.clone()),
            csv_type: None,
            date_from: None,
            date_to: None,
            by: by.clone(),
            file_id: Some(f.id.clone()),
            detected: Some("contributions".into()),
            note: Some("Waiting to start".into()),
        },
    )
    .await?;
    state
        .jobs
        .enqueue("actblue.import.csv", json!({ "import_id": import_id, "file_id": f.id, "by": by }))
        .await?;
    // The refunds file for the same period.
    let refunds = hq_actblue::standin::refunded_csv(&history);
    let f2 = hq_core::files::store(state, "actblue-refunds.csv", Some("text/csv"), refunds.into_bytes(), Some("import"), by.as_deref()).await?;
    let import2 = hq_actblue::run::create_import(
        state,
        hq_actblue::run::NewImport {
            kind: "csv_upload",
            filename: Some(f2.name.clone()),
            csv_type: None,
            date_from: None,
            date_to: None,
            by: by.clone(),
            file_id: Some(f2.id.clone()),
            detected: Some("contributions".into()),
            note: Some("Waiting to start".into()),
        },
    )
    .await?;
    state
        .jobs
        .enqueue_at("actblue.import.csv", json!({ "import_id": import2, "file_id": f2.id, "by": by }), time::now_utc() + chrono::Duration::seconds(4))
        .await?;

    // 2. The API is connected (the stand-in), so the scheduled sync brings in the last two weeks. 3. Webhooks are on.
    connect(state, by.as_deref()).await?;
    state
        .jobs
        .enqueue_at("actblue.sync", json!({ "manual": true }), time::now_utc() + chrono::Duration::seconds(8))
        .await?;

    // The last two days' gifts arrived as webhook deliveries (stored, then processed).
    let two_days = eastern(2, 0);
    for g in recent.iter().filter(|g| g.date >= two_days) {
        let body = g.webhook(false);
        let id = ids::new_id("abw");
        let (ids_list, amount) = hq_actblue::webhook::summary(&body);
        let (wid, text) = (id.clone(), body.to_string());
        state
            .db
            .call(move |c| {
                c.execute(
                    "INSERT INTO ab_webhook_events (id, received_at, kind, payload, status, lineitem_ids, amount_cents)
                     VALUES (?1, ?2, 'contribution', ?3, 'new', ?4, ?5)",
                    params![wid, time::now(), text, ids_list.join(","), amount],
                )?;
                Ok(())
            })
            .await?;
        state.jobs.enqueue("actblue.webhook.process", json!({ "id": id })).await?;
    }
    println!("ActBlue sample data: {} older gifts by file upload, {} recent ones by the stand-in API and webhooks.", history.len(), recent.len());
    println!("Webhook sign-in for the stand-in: {DEV_HOOK_USER} / {DEV_HOOK_PASS}");
    Ok(())
}

/// Connects the stand-in CSV API and switches webhooks on with the dev sign-in.
async fn connect(state: &AppState, by: Option<&str>) -> Result<()> {
    state.secrets.set(hq_actblue::jobs::SECRET_ID, DEV_CLIENT_ID).await?;
    state.secrets.set(hq_actblue::jobs::SECRET_KEY, DEV_CLIENT_SECRET).await?;
    let meta = json!({ "api_connected_at": time::now(), "api_by": by, "api_hint": "ends in 2d41",
                       "last_test_at": time::now(), "last_test_ok": true, "last_test_message": "ActBlue accepted the credentials.",
                       "webhook_user": DEV_HOOK_USER, "webhook_created_at": time::now() });
    state.settings.set("actblue.connection", &meta, None).await?;
    state
        .secrets
        .set("actblue.webhook_password_hash", &hq_actblue::routes::hook_digest(DEV_HOOK_USER, DEV_HOOK_PASS))
        .await?;
    Ok(())
}
