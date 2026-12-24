//! `HQ_PORT=4321 HQ_DEMO=1 cargo run -p hq-home --example home-dev` serves the kernel, this module and web/.
//!
//! With `HQ_DEMO=1` it also fills the tables Home reads with made-up sample data (see `sample/mod.rs`), and adds
//! `POST /api/homesample/gift` (owners and admins) which records a new sample gift, for trying live updates.
//! Neither exists in the real program.

#[path = "sample/mod.rs"]
mod sample;

use hq_core::prelude::*;

fn sample_module() -> ModuleDef {
    ModuleDef::new("homesample", || Router::new().route("/gift", post(add_gift))).start(|state| {
        Box::pin(async move {
            if std::env::var("HQ_DEMO").map(|v| v.trim() == "1").unwrap_or(false) {
                tokio::spawn(async move {
                    // The dev kit adds the five sample people after the start hooks run: wait for them.
                    for _ in 0..100 {
                        let n: i64 = state.db.call(|c| db::one(c, "SELECT COUNT(*) FROM users", [])).await.unwrap_or(0);
                        if n >= 5 {
                            break;
                        }
                        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
                    }
                    let tz = time::tz(&state);
                    let now = time::now_utc();
                    match state.db.call(move |c| sample::seed(c, now, tz)).await {
                        Ok(()) => tracing::info!("Home sample data added"),
                        Err(e) => tracing::warn!("Home sample data failed: {}", e.reason()),
                    }
                });
            }
            Ok(())
        })
    })
}

async fn add_gift(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<Value>) -> Result<Json<Value>> {
    if !matches!(user.role, Role::Owner | Role::Admin) {
        return Err(forbidden("Only an owner or admin can add a sample gift."));
    }
    let cents = b["amount_cents"].as_i64().unwrap_or(2500).clamp(100, 1_000_000);
    let tz = time::tz(&state);
    let id = state.db.call(move |c| sample::add_gift(c, time::now_utc(), tz, cents)).await?;
    state.bus.publish("actblue.contribution.new", json!({ "id": id }));
    let mut n = notify::Notice::new(notify::To::Everyone, "money", &format!("New gift: {}", money::fmt_whole(cents)));
    n.body = Some("A sample gift came in through ActBlue.".into());
    n.route = Some("/fundraising".into());
    n.tone = Some("mint".into());
    notify::send(&state, n).await?;
    Ok(Json(json!({ "id": id })))
}

fn main() {
    // Finance is mounted too: Home's bank number is Finance's own figure (GET /api/finance/summary). So are the
    // modules Home's other cards read: the Field card (imports), the morning brief (brief, which reads mail) and the
    // connections banner (connections).
    hq_devkit::serve(vec![
        hq_home::module(),
        hq_finance::module(),
        hq_imports::module(),
        hq_mail::module(),
        hq_brief::module(),
        hq_connections::module(),
        hq_flows::module(), // the sample data keeper reads its columns
        sample_module(),
    ]);
}
