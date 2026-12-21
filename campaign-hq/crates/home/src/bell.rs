//! The bell: the newest notices for the signed-in person over the kernel's notification tables.

use hq_core::prelude::*;

#[derive(Deserialize, Default)]
pub struct ListQuery {
    #[serde(default)]
    pub limit: Option<i64>,
}

/// `GET /api/home/bell?limit=`: `{ items: [{ id, at, kind, title, body, route, tone, read }], unread }`.
/// Everyone signed in has a bell; each person only sees notices for them or for everyone.
pub async fn list(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Query(q): Query<ListQuery>,
) -> Result<Json<Value>> {
    let limit = q.limit.unwrap_or(30).clamp(1, 100);
    let out = state
        .db
        .call(move |c| {
            let mut items = notify::list(c, &user, limit)?;
            for it in items.iter_mut() {
                // Routes come from our own code, but only ever hand the page a path inside the app.
                let ok = it["route"]
                    .as_str()
                    .map(|r| r.starts_with('/') && !r.starts_with("//"))
                    .unwrap_or(false);
                if !ok {
                    it["route"] = Value::Null;
                }
            }
            let unread = notify::unread_count(c, &user)?;
            Ok(json!({ "items": items, "unread": unread }))
        })
        .await?;
    Ok(Json(out))
}

#[derive(Deserialize, Default)]
pub struct ReadBody {
    #[serde(default)]
    pub ids: Vec<String>,
}

/// `POST /api/home/bell/read` with `{ ids }`: marks those notices read. An empty list marks nothing (use read-all).
pub async fn read(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Json(b): Json<ReadBody>,
) -> Result<Json<Value>> {
    let list: Vec<String> = b
        .ids
        .into_iter()
        .filter(|i| ids::is_id(i, "ntf"))
        .take(200)
        .collect();
    if list.is_empty() {
        return Err(invalid("Please pick which alerts to mark as read."));
    }
    let u = user.clone();
    let (marked, unread) = state
        .db
        .call(move |c| {
            let n = notify::mark_read(c, &u, &list)?;
            Ok((n, notify::unread_count(c, &u)?))
        })
        .await?;
    Ok(Json(json!({ "marked": marked, "unread": unread })))
}

/// `POST /api/home/bell/read-all`: marks every notice this person can see as read.
pub async fn read_all(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    let u = user.clone();
    let marked = state.db.call(move |c| notify::mark_read(c, &u, &[])).await?;
    Ok(Json(json!({ "marked": marked, "unread": 0 })))
}
