//! `HQ_PORT=4320 HQ_DEMO=1 cargo run -p hq-ai --example ai-dev` serves the kernel, this module and web/.
//!
//! For dev runs only, it also:
//! - mounts the stand-in Anthropic server at `/dev-anthropic` and points `HQ_URL_ANTHROPIC_API` at it, so Save and
//!   test, Ask as a supporter, drafts and the summary all work without a real key (any key starting `sk-ant-` works);
//! - with `HQ_DEMO=1`, adds made-up sample data for "Jane Doe for State Senate": a saved dev key, approved answers,
//!   two unanswered questions from made-up supporters, 30 days of Claude usage and a weekly summary
//!   (`POST /dev-ai/sample-question` adds another made-up question, for the browser test);
//! - serves a stand-in for the Settings, Connections detail page while that page (another builder's) does not exist,
//!   so `/settings/connections/ai` shows this module's card.

use hq_ai::standin::StandIn;
use hq_core::prelude::*;

pub const DEV_KEY: &str = "sk-ant-dev-sample-key-not-real-0042";

fn main() {
    let port: u16 = std::env::var("HQ_PORT").ok().and_then(|p| p.trim().parse().ok()).unwrap_or(4320);
    std::env::set_var("HQ_PORT", port.to_string());
    if std::env::var("HQ_URL_ANTHROPIC_API").map(|v| v.trim().is_empty()).unwrap_or(true) {
        std::env::set_var("HQ_URL_ANTHROPIC_API", format!("http://localhost:{port}/dev-anthropic"));
    }
    println!();
    println!("Stand-in Anthropic API at /dev-anthropic: any key starting sk-ant- works (sk-ant-bad... is refused).");
    hq_devkit::serve(vec![hq_ai::module(), dev_module()]);
}

fn dev_module() -> ModuleDef {
    ModuleDef::new("aidev", Router::new).public_routes(dev_public).start(|state| {
        Box::pin(async move {
            let demo = std::env::var("HQ_DEMO").map(|v| v.trim() == "1").unwrap_or(false);
            if demo {
                tokio::spawn(async move {
                    // After the sample people exist (the dev kit adds them right after start hooks).
                    tokio::time::sleep(std::time::Duration::from_millis(1500)).await;
                    if let Err(e) = seed(&state).await {
                        eprintln!("AI sample data was not added: {}", e.reason());
                    }
                });
            }
            Ok(())
        })
    })
}

fn dev_public() -> Router<AppState> {
    Router::new()
        .nest_service("/dev-anthropic", StandIn::new().router())
        .route("/js/pages/settings/connection.js", get(connection_page))
        .route("/dev-ai/sample-question", post(sample_question))
}

/// Dev only: adds a made-up question the assistant could not answer (the browser test uses it, so every run has one).
async fn sample_question(State(state): State<AppState>) -> Result<Json<Value>> {
    let id = hq_ai::answers::record_gap(&state, &format!("Will there be childcare at the {} rally?", ids::new_id("r")), None).await?;
    Ok(Json(json!({ "id": id })))
}

/// The real Settings, Connections detail page if it exists, else a small stand-in that shows this module's card.
async fn connection_page() -> axum::response::Response {
    use axum::response::IntoResponse;
    let real = hq_devkit::web_dir().join("js/pages/settings/connection.js");
    let body = match tokio::fs::read_to_string(&real).await {
        Ok(t) => t,
        Err(_) => "import { html } from '/js/lib/html.js';\n\
             import ClaudeCard from '/js/pages/settings/connections/ai.js';\n\
             // Dev stand-in (crates/ai/examples/ai-dev.rs): the real page belongs to the Settings builder.\n\
             export default function ConnectionPage({ route }) { return html`<${ClaudeCard} route=${route} />`; }\n"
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
// Made-up sample data.

const ANSWERS: &[(&str, &str, &[&str])] = &[
    (
        "Where is the campaign office and when is it open?",
        "The campaign office is at 12 Main Street, Springfield. It is open weekdays from 10 a.m. to 6 p.m. and Saturdays from 10 a.m. to 2 p.m.",
        &["office"],
    ),
    (
        "How do I get a yard sign?",
        "Yard signs are free. Pick one up at the office at 12 Main Street, or reply with your street address and a volunteer will drop one off within a week.",
        &["signs", "volunteer"],
    ),
    (
        "How can I volunteer?",
        "Thank you! Sign up at janedoeforsenate.example/volunteer and pick door knocking, phone calls or events. New volunteers get a short training every Tuesday at 6 p.m. at the office.",
        &["volunteer"],
    ),
    (
        "Where does Jane stand on public schools?",
        "Jane wants every school in the district fully funded, smaller class sizes in the early grades and free school meals for every student. Her full plan is at janedoeforsenate.example/schools.",
        &["issues", "schools"],
    ),
    (
        "How can I donate?",
        "You can give at janedoeforsenate.example/donate. Every gift, of any size, goes to reaching voters before election day.",
        &["money"],
    ),
    (
        "When is the next town hall?",
        "The next town hall is on the campaign calendar at janedoeforsenate.example/events. Reply with your zip code and we will tell you about events near you.",
        &["events"],
    ),
];

async fn seed(state: &AppState) -> Result<()> {
    // The stand-in key is saved even when the shared sample data already added answers, so drafting works here.
    if state.settings.get::<Value>("ai.key_hint").await?.is_none() {
        state.secrets.set(hq_ai::client::SECRET_KEY, DEV_KEY).await?;
        state.settings.set("ai.key_hint", "ends in 0042", None).await?;
        state
            .settings
            .set("ai.last_test", &json!({ "ok": true, "at": time::now(), "model": hq_ai::client::DEFAULT_FAST, "message": "Claude answered." }), None)
            .await?;
    }
    // This server's own answers replace the shared sample ones, so the checks in tests/e2e/ai.mjs know what to expect.
    let already: i64 = state
        .db
        .call(|c| db::one(c, "SELECT COUNT(*) FROM kb_articles WHERE title = ?1", [ANSWERS[0].0]))
        .await?;
    if already > 0 {
        return Ok(());
    }
    state.db.call(|c| Ok(c.execute("DELETE FROM kb_articles", [])?)).await?;
    let now = time::now_utc();
    state
        .db
        .tx(move |c| {
            for (i, (title, body, tags)) in ANSWERS.iter().enumerate() {
                let at = time::fmt(now - chrono::Duration::days(20 - i as i64 * 3));
                c.execute(
                    "INSERT INTO kb_articles (id, title, body, tags_json, enabled, uses, updated_by, updated_at, created_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, NULL, ?7, ?7)",
                    params![
                        ids::new_id("kb"),
                        title,
                        body,
                        serde_json::to_string(tags)?,
                        (i != 5) as i64,
                        [14, 9, 22, 6, 11, 0][i],
                        at
                    ],
                )?;
            }
            // Two made-up supporters with questions nobody had an answer for.
            let t = time::fmt(now);
            c.execute(
                "INSERT OR IGNORE INTO msg_channels (id, kind, name, created_at) VALUES ('ch_aidev', 'simulator', '@janedoe_sample', ?1)",
                params![t],
            )?;
            for (cid, name, q, hours) in [
                ("con_aidev_1", "Avery Samplesson", "Does Jane support the new bus line to the airport?", 5),
                ("con_aidev_2", "Blake Exampleton", "Is there parking near the office?", 30),
            ] {
                c.execute(
                    "INSERT OR IGNORE INTO msg_contacts (id, channel_id, external_id, name, first_seen_at, status, created_at, updated_at)
                     VALUES (?1, 'ch_aidev', ?1, ?2, ?3, 'open', ?3, ?3)",
                    params![cid, name, t],
                )?;
                c.execute(
                    "INSERT INTO kb_gaps (id, question, contact_id, at) VALUES (?1, ?2, ?3, ?4)",
                    params![ids::new_id("gap"), q, cid, time::fmt(now - chrono::Duration::hours(hours))],
                )?;
            }
            // 30 days of usage, priced with the real table.
            let mut seed: u64 = 7;
            let mut rnd = |n: u64| {
                seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
                (seed >> 33) % n
            };
            for d in 0..30i64 {
                let calls = 2 + rnd(9);
                for k in 0..calls {
                    let (feature, model, inp, out) = match rnd(10) {
                        0..=5 => ("dm_reply", hq_ai::client::DEFAULT_FAST, 120 + rnd(200) as i64, 60 + rnd(90) as i64),
                        6 | 7 => ("draft", hq_ai::client::DEFAULT_SMART, 600 + rnd(400) as i64, 150 + rnd(200) as i64),
                        8 => ("flow_draft", hq_ai::client::DEFAULT_SMART, 900, 1400 + rnd(600) as i64),
                        _ => ("ask_test", hq_ai::client::DEFAULT_FAST, 140, 70),
                    };
                    let cache_read = if feature == "dm_reply" || feature == "ask_test" { 1800 } else { 0 };
                    let tokens = hq_ai::prices::Tokens { input: inp, output: out, cache_read, cache_write: 0 };
                    let cost = hq_ai::prices::cost_micros(model, tokens);
                    let at = time::fmt(now - chrono::Duration::days(d) - chrono::Duration::minutes((k * 37 + rnd(30)) as i64));
                    c.execute(
                        "INSERT INTO ai_usage (id, at, feature, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_micros, ok)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 0, ?8, 1)",
                        params![ids::new_id("aiu"), at, feature, model, inp, out, cache_read, cost],
                    )?;
                }
            }
            Ok(())
        })
        .await?;
    hq_ai::summary::write(state, None).await?;
    println!("AI sample data added: 6 approved answers, 2 unanswered questions, 30 days of usage, a weekly summary.");
    Ok(())
}
