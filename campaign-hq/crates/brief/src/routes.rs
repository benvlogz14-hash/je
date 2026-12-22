//! `/api/brief`: the signed-in person's own brief (never anyone else's), their settings, and "Brief me now".

use hq_core::chrono::Duration as CDuration;
use hq_core::prelude::*;

pub fn routes() -> Router<AppState> {
    Router::new().route("/", get(latest)).route("/refresh", post(refresh)).route("/prefs", patch(set_prefs)).route("/{id}", get(one))
}

fn need(user: &User) -> Result<()> {
    if !user.can(Perm::UseTeam) {
        return Err(forbidden("The morning brief is for the campaign team."));
    }
    Ok(())
}

async fn history(state: &AppState, uid: &str) -> Result<Vec<Value>> {
    let u = uid.to_string();
    state
        .db
        .call(move |c| db::rows(c, "SELECT id, local_date AS date, written_at, by_ AS by FROM briefs WHERE user_id = ?1 ORDER BY written_at DESC, id DESC", [&u]))
        .await
}

async fn last_written(state: &AppState, uid: &str) -> Result<Option<String>> {
    let u = uid.to_string();
    state
        .db
        .call(move |c| Ok(c.query_row("SELECT MAX(written_at) FROM briefs WHERE user_id = ?1 AND trigger_ <> 'morning' AND sample = 0", [&u], |r| r.get::<_, Option<String>>(0))?))
        .await
}

async fn latest(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    need(&user)?;
    let brief = crate::read(&state, &user.id, None).await?;
    let prefs = crate::prefs(&state, &user).await?;
    let today = crate::today(&state).to_string();
    let next_refresh = last_written(&state, &user.id)
        .await?
        .and_then(|w| time::parse(&w))
        .map(|w| w + CDuration::minutes(crate::REFRESH_MIN))
        .filter(|w| *w > time::now_utc())
        .map(time::fmt);
    let is_today = brief.as_ref().is_some_and(|b| b["date"] == json!(today));
    Ok(Json(json!({
        "brief": brief,
        "today": today,
        "is_today": is_today,
        "prefs": prefs,
        "next_refresh_at": next_refresh,
        "ai_ready": state.services.ai().is_some(),
        "history": history(&state, &user.id).await?,
    })))
}

async fn one(State(state): State<AppState>, AuthUser(user): AuthUser, Path(id): Path<String>) -> Result<Json<Value>> {
    need(&user)?;
    Ok(Json(crate::read(&state, &user.id, Some(&id)).await?.ok_or_else(|| not_found("brief"))?))
}

async fn refresh(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    need(&user)?;
    if let Some(w) = last_written(&state, &user.id).await?.and_then(|w| time::parse(&w)) {
        if time::now_utc() - w < CDuration::minutes(crate::REFRESH_MIN) {
            return Err(AppError::TooMany("It was just written. You can write it again in a few minutes.".into()));
        }
    }
    let today = crate::today(&state);
    let had_today = crate::read(&state, &user.id, None).await?.is_some_and(|b| b["date"] == json!(today.to_string()));
    let v = crate::write(&state, &user, today, time::now_utc(), if had_today { "refresh" } else { "now" }).await?;
    let id = v["id"].as_str().unwrap_or("").to_string();
    Ok(Json(json!({ "brief": crate::read(&state, &user.id, Some(&id)).await? })))
}

#[derive(Deserialize)]
struct PrefsIn {
    on: Option<bool>,
    at: Option<String>,
}

async fn set_prefs(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<PrefsIn>) -> Result<Json<Value>> {
    need(&user)?;
    let cur = crate::prefs(&state, &user).await?;
    let on = b.on.unwrap_or(cur.on);
    let at = match b.at {
        Some(a) => crate::parse_hm(&a)?,
        None => cur.at,
    };
    let (uid, a2) = (user.id.clone(), at.clone());
    state
        .db
        .call(move |c| {
            c.execute(
                "INSERT INTO brief_prefs (user_id, on_, at, updated_at) VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT(user_id) DO UPDATE SET on_ = excluded.on_, at = excluded.at, updated_at = excluded.updated_at",
                params![uid, on as i64, a2, time::now()],
            )?;
            Ok(())
        })
        .await?;
    Ok(Json(json!({ "prefs": { "on": on, "at": at } })))
}
