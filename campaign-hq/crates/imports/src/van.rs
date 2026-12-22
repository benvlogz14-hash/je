//! VAN's official API (optional). NOT TESTED WITH A REAL VAN ACCOUNT: written from VAN's public documentation and
//! tested only against a stand-in server.
//!
//! VAN gives API keys to campaigns through their VAN administrator, and new applications usually start with
//! "write only" access (they may send data in but not read it out) until VAN approves more. So this is behind a
//! settings form, and the main way in stays file import.
//!
//! Everything here only READS: the key's profile (to test it), one person by VAN ID, and an export job of a saved
//! list (VAN makes the file; we download and import it like any other file). Nothing is ever written to VAN.
//!
//! - Address: `https://api.securevan.com/v4` (`HQ_URL_VAN_API` points it at a stand-in for tests).
//! - Sign-in: HTTP Basic, user = the application name, password = `<api key>|<mode>` (0 = My Voters, 1 = My Campaign).
//! - The key lives in the campaign's secrets (`van.api_key`), never in settings or logs.

use hq_core::prelude::*;

use crate::routes::{create_batch, finish_import, load_batch};
use crate::{need_connections, need_import, table};

pub(crate) const SECRET: &str = "van.api_key";

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct VanSettings {
    #[serde(default)]
    pub app_name: String,
    /// "voters" (My Voters) or "campaign" (My Campaign).
    #[serde(default = "campaign")]
    pub mode: String,
    #[serde(default)]
    pub last_test: Option<Value>,
}
fn campaign() -> String {
    "campaign".into()
}

fn base() -> String {
    http::endpoint("VAN_API", "https://api.securevan.com/v4").trim_end_matches('/').to_string()
}

async fn creds(state: &AppState) -> Result<(String, String)> {
    let s: VanSettings = state.settings.get("van").await?.unwrap_or_default();
    let key = state.secrets.get(SECRET).await?;
    match key {
        Some(k) if !s.app_name.is_empty() => {
            let mode = if s.mode == "voters" { 0 } else { 1 };
            Ok((s.app_name, format!("{k}|{mode}")))
        }
        _ => Err(invalid("Add the application name and API key first.")),
    }
}

/// What VAN's answer means, in plain words.
pub fn explain(status: u16, body: &str) -> String {
    let b = body.to_lowercase();
    match status {
        401 => "VAN did not accept this application name and key. Check both with your VAN administrator, and check My Voters or My Campaign.".into(),
        403 if b.contains("write") || b.contains("permission") || b.contains("not authorized") || b.contains("forbidden") =>
            "VAN says this key can only send data in, not read it out. Ask your VAN admin for export access.".into(),
        403 => "VAN says this key may not do that. Ask your VAN admin for export access.".into(),
        404 => "VAN could not find that. Check the number and try again.".into(),
        429 => "VAN asked us to slow down. Try again in a minute.".into(),
        500..=599 => "VAN is having trouble right now. Try again later.".into(),
        _ => format!("VAN answered with an error (code {status})."),
    }
}

pub(crate) async fn call(state: &AppState, method: reqwest::Method, path: &str, body: Option<Value>) -> Result<Value> {
    let (user, pass) = creds(state).await?;
    let mut req = state.http.request(method, format!("{}{path}", base())).basic_auth(user, Some(pass)).header("Accept", "application/json");
    if let Some(b) = body {
        req = req.json(&b);
    }
    let res = req.send().await.map_err(|_| upstream("We could not reach VAN. Check the internet connection and try again."))?;
    let status = res.status().as_u16();
    let text = res.text().await.unwrap_or_default();
    if !(200..300).contains(&status) {
        return Err(upstream(explain(status, &text)));
    }
    Ok(serde_json::from_str(&text).unwrap_or(Value::Null))
}

pub fn jobs(r: &mut JobRegistry) {
    r.on("imports.van.export", |state: AppState, job: Job| async move { export_job(&state, &job).await });
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/van", get(get_van).put(put_van).delete(remove_van))
        .route("/van/test", post(test_van))
        .route("/van/person", post(person))
        .route("/van/export", post(start_export))
}

async fn view(state: &AppState) -> Result<Value> {
    let s: VanSettings = state.settings.get("van").await?.unwrap_or_default();
    Ok(json!({
        "app_name": s.app_name, "mode": s.mode, "has_key": state.secrets.has(SECRET).await?,
        "last_test": s.last_test, "tested_with_real_van": false,
    }))
}

async fn get_van(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    need_import(&user)?;
    view(&state).await.map(Json)
}

#[derive(Deserialize)]
struct PutVan {
    app_name: String,
    mode: String,
    /// Left out or empty keeps the saved key.
    api_key: Option<String>,
}

async fn put_van(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<PutVan>) -> Result<Json<Value>> {
    need_connections(&user)?;
    let app = b.app_name.trim().to_string();
    if app.is_empty() || app.len() > 120 {
        return Err(invalid("Please type the application name VAN gave you."));
    }
    if !matches!(b.mode.as_str(), "voters" | "campaign") {
        return Err(invalid("Pick My Voters or My Campaign."));
    }
    if let Some(k) = b.api_key.map(|k| k.trim().to_string()).filter(|k| !k.is_empty()) {
        if k.len() > 200 || k.contains('|') || k.chars().any(char::is_whitespace) {
            return Err(invalid("That does not look like a VAN API key. Copy it again from the email VAN sent."));
        }
        state.secrets.set(SECRET, &k).await?;
    }
    let mut s: VanSettings = state.settings.get("van").await?.unwrap_or_default();
    s.app_name = app;
    s.mode = b.mode;
    s.last_test = None;
    state.settings.set("van", &s, Some(&user.id)).await?;
    let first = user.name.split_whitespace().next().unwrap_or("Someone").to_string();
    audit::log(&state, Some(&user), "imports.van.saved", &format!("{first} saved the VAN connection"), None, json!({})).await?;
    view(&state).await.map(Json)
}

async fn remove_van(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    need_connections(&user)?;
    state.secrets.delete(SECRET).await?;
    state.settings.delete("van").await?;
    let first = user.name.split_whitespace().next().unwrap_or("Someone").to_string();
    audit::log(&state, Some(&user), "imports.van.removed", &format!("{first} removed the VAN connection"), None, json!({})).await?;
    view(&state).await.map(Json)
}

/// Tests the key: who VAN says it is, then whether it can read a person (a read the key's profile cannot show).
async fn test_van(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    need_connections(&user)?;
    let mut lines: Vec<Value> = Vec::new();
    let ok;
    match call(&state, reqwest::Method::GET, "/apiKeyProfiles", None).await {
        Ok(v) => {
            let p = v.get("items").and_then(|i| i.get(0)).cloned().unwrap_or(v.clone());
            let db_name = p["databaseName"].as_str().unwrap_or("VAN");
            let committee = p["committeeName"].as_str().unwrap_or("");
            lines.push(json!({ "ok": true, "text": format!("VAN accepted the key ({db_name}{}).", if committee.is_empty() { String::new() } else { format!(", {committee}") }) }));
            // Reading: a person lookup that cannot match anyone still tells us whether reading is allowed.
            match call(&state, reqwest::Method::POST, "/people/find", Some(json!({ "firstName": "Campaign", "lastName": "HQ Test", "email": "nobody@example.invalid" }))).await {
                Ok(_) => {
                    lines.push(json!({ "ok": true, "text": "This key can read people from VAN." }));
                    ok = true;
                }
                Err(e) if e.reason().contains("could not find") => {
                    lines.push(json!({ "ok": true, "text": "This key can read people from VAN." }));
                    ok = true;
                }
                Err(e) => {
                    lines.push(json!({ "ok": false, "text": e.reason() }));
                    ok = false;
                }
            }
        }
        Err(e) => {
            lines.push(json!({ "ok": false, "text": e.reason() }));
            ok = false;
        }
    }
    let mut s: VanSettings = state.settings.get("van").await?.unwrap_or_default();
    s.last_test = Some(json!({ "at": time::now(), "ok": ok, "lines": lines }));
    state.settings.set("van", &s, Some(&user.id)).await?;
    Ok(Json(json!({ "ok": ok, "lines": lines })))
}

#[derive(Deserialize)]
struct PersonBody {
    van_id: String,
}

/// One person by VAN ID (names, phones, emails, addresses as VAN keeps them). Shown, not stored.
async fn person(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<PersonBody>) -> Result<Json<Value>> {
    need_import(&user)?;
    user.need(Perm::ViewDonors)?;
    let id = b.van_id.trim();
    if id.is_empty() || id.len() > 20 || !id.chars().all(|c| c.is_ascii_digit()) {
        return Err(invalid("A VAN ID is a number, like 100234."));
    }
    let v = call(&state, reqwest::Method::GET, &format!("/people/{id}?$expand=phones,emails,addresses"), None).await?;
    let first = |arr: &Value, k: &str| arr.as_array().and_then(|a| a.first()).and_then(|x| x[k].as_str()).map(str::to_string);
    Ok(Json(json!({
        "van_id": v["vanId"], "first_name": v["firstName"], "last_name": v["lastName"],
        "email": first(&v["emails"], "email"), "phone": first(&v["phones"], "phoneNumber"),
        "zip": v["addresses"].as_array().and_then(|a| a.first()).and_then(|x| x["zipOrPostalCode"].as_str()),
    })))
}

#[derive(Deserialize)]
struct ExportBody {
    saved_list_id: i64,
}

async fn start_export(State(state): State<AppState>, AuthUser(user): AuthUser, Json(b): Json<ExportBody>) -> Result<Json<Value>> {
    need_import(&user)?;
    if b.saved_list_id <= 0 {
        return Err(invalid("Type the saved list's number from VAN."));
    }
    creds(&state).await?;
    let v = call(&state, reqwest::Method::POST, "/exportJobs", Some(json!({ "savedListId": b.saved_list_id, "type": 4, "webhookUrl": null }))).await?;
    let job_id = v["exportJobId"].as_i64().ok_or_else(|| upstream("VAN did not start the export."))?;
    let job = state
        .jobs
        .enqueue_at("imports.van.export", json!({ "export_job_id": job_id, "by": user.id, "tries": 0 }), time::now_utc() + chrono::Duration::seconds(2))
        .await?;
    Ok(Json(json!({ "export_job_id": job_id, "job": job, "status": "waiting" })))
}

/// Checks VAN's export job; when the file is ready, downloads it and makes an import to map.
async fn export_job(state: &AppState, job: &Job) -> Result<()> {
    let id = job.payload["export_job_id"].as_i64().unwrap_or(0);
    let tries = job.payload["tries"].as_i64().unwrap_or(0);
    let by = job.payload["by"].as_str().map(str::to_string);
    let v = call(state, reqwest::Method::GET, &format!("/exportJobs/{id}"), None).await?;
    let status = v["status"].as_str().unwrap_or("").to_lowercase();
    if status == "requested" || status == "pending" || status.is_empty() && v["downloadUrl"].is_null() {
        if tries < 60 {
            state
                .jobs
                .enqueue_at("imports.van.export", json!({ "export_job_id": id, "by": by, "tries": tries + 1 }), time::now_utc() + chrono::Duration::seconds(20))
                .await?;
        }
        return Ok(());
    }
    let url = v["downloadUrl"].as_str().ok_or_else(|| upstream("VAN's export finished without a file."))?.to_string();
    // A download under VAN's own address uses the sign-in; anything else must be a public address.
    let res = if url.starts_with(&base()) {
        let (u, p) = creds(state).await?;
        state.http.get(&url).basic_auth(u, Some(p)).send().await.map_err(|_| upstream("We could not download VAN's file."))?
    } else {
        http::fetch_public(&url).await?
    };
    let bytes = http::read_capped(res, 50 * 1024 * 1024).await?.ok_or_else(|| upstream("VAN's file is too big to bring in."))?;
    let name = format!("VAN export {id}.csv");
    let t = table::read(&name, &bytes).map_err(invalid)?;
    let stored = hq_core::files::store(state, &name, Some("text/csv"), bytes, Some("import"), by.as_deref()).await?;
    let bid = create_batch(state, "van_api", Some(&id.to_string()), &name, Some(stored.id), &t, by.as_deref()).await?;
    // A layout mapped before is imported straight away; a new one waits on the mapping screen.
    let key = crate::detect::layout_key(&t.headers);
    let known: i64 = state.db.call(move |c| db::one(c, "SELECT COUNT(*) FROM imp_layouts WHERE key = ?1", [key])).await?;
    let b2 = bid.clone();
    let (b, _) = state.db.call(move |c| load_batch(c, &b2)).await?.ok_or_else(|| not_found("import"))?;
    let mut n = hq_core::notify::Notice::new(
        match &by {
            Some(u) => hq_core::notify::To::User(u.clone()),
            None => hq_core::notify::To::Perm(Perm::EditFundraising),
        },
        "team",
        "",
    );
    if known > 0 {
        let out = finish_import(state, &b, None, false).await?;
        n.title = format!("VAN export came in: {}", crate::ingest::describe_counts(&out.counts));
    } else {
        n.title = "VAN export is ready to check".into();
        n.body = Some("Check how its columns are read, then import it.".into());
    }
    n.route = Some(format!("/settings/connections/imports?batch={bid}"));
    hq_core::notify::send(state, n).await?;
    Ok(())
}
