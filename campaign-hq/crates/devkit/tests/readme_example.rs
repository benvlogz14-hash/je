//! The worked example from `crates/core/README.md`, compiled and tested. The part between the markers is copied
//! into the README word for word; `the_readme_shows_this_code` fails if the two drift apart.

// --- example start ---
use hq_core::prelude::*;

const MIGRATIONS: &[(&str, &str)] = &[(
    "notes_001_items",
    "CREATE TABLE notes_items (
       id         TEXT PRIMARY KEY,
       title      TEXT NOT NULL,
       tags_json  TEXT NOT NULL DEFAULT '[]',
       created_by TEXT,
       created_at TEXT NOT NULL
     );",
)];

pub fn module() -> ModuleDef {
    ModuleDef::new("notes", routes) // mounted at /api/notes, signed-in people only
        .migrations(MIGRATIONS)
        .jobs(jobs)
}

fn routes() -> Router<AppState> {
    Router::new().route("/", get(list).post(add))
}

/// `GET /api/notes`: `{ items: [{ id, title, tags, created_at }], next: null }`
async fn list(State(state): State<AppState>, AuthUser(user): AuthUser) -> Result<Json<Value>> {
    user.need(Perm::UseTeam)?;
    let items = state
        .db
        .call(|c| {
            // tags_json comes back as "tags": [...]
            db::rows(
                c,
                "SELECT id, title, tags_json, created_at FROM notes_items ORDER BY created_at DESC",
                [],
            )
        })
        .await?;
    Ok(Json(json!({ "items": items, "next": null })))
}

#[derive(Deserialize)]
struct NewNote {
    title: String,
    #[serde(default)]
    tags: Vec<String>,
}

/// `POST /api/notes` with `{ title, tags }`
async fn add(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Json(b): Json<NewNote>,
) -> Result<Json<Value>> {
    user.need(Perm::EditFinance)?; // staff and up
    let title = b.title.trim().to_string();
    if title.is_empty() {
        return Err(invalid("Please give the note a title."));
    }
    let id = ids::new_id("not");
    let (nid, t, by) = (id.clone(), title.clone(), user.id.clone());
    let tags = db::json_text(&b.tags)?;
    state
        .db
        .tx(move |tx| {
            tx.execute(
                "INSERT INTO notes_items (id, title, tags_json, created_by, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
                params![nid, t, tags, by, time::now()],
            )?;
            Ok(())
        })
        .await?;
    let summary = format!("{} added a note: {}", user.first_name(), title);
    audit::log(
        &state,
        Some(&user),
        "notes.note.added",
        &summary,
        Some(("note", &id)),
        json!({}),
    )
    .await?;
    state.bus.publish("notes.note.added", json!({ "id": id })); // ids only, never the text
    state
        .jobs
        .enqueue_unique("notes.count", "notes.count", json!({}), time::now_utc())
        .await?;
    Ok(Json(json!({ "id": id })))
}

fn jobs(r: &mut JobRegistry) {
    // Safe to run twice: it only reads and writes one setting.
    r.on("notes.count", |state: AppState, _job: Job| async move {
        let n: i64 = state
            .db
            .call(|c| db::one(c, "SELECT COUNT(*) FROM notes_items", []))
            .await?;
        state.settings.set("notes.count", &n, None).await?;
        Ok(())
    });
    r.every("notes.count", Duration::from_secs(60 * 60));
}
// --- example end ---

// --- test start ---
#[tokio::test]
async fn notes_module_works() {
    let app = hq_devkit::test::app(vec![module()]).await;

    let (status, _) = app.anonymous().get("/api/notes").await;
    assert_eq!(status, 401);
    let (status, body) = app.as_role(Role::Viewer).get("/api/notes").await;
    assert_eq!(status, 403);
    assert_eq!(body["error"]["code"], "forbidden");

    let mut events = app.state.bus.subscribe();
    let (status, body) = app
        .as_role(Role::Staff)
        .post(
            "/api/notes",
            json!({ "title": "Order yard signs", "tags": ["print"] }),
        )
        .await;
    assert_eq!(status, 200);
    let id = body["id"].as_str().unwrap().to_string();
    assert_eq!(events.recv().await.unwrap().topic, "team.activity.new");
    assert_eq!(events.recv().await.unwrap().topic, "notes.note.added");

    let (_, body) = app.as_role(Role::Candidate).get("/api/notes").await;
    assert_eq!(body["items"][0]["id"], id.as_str());
    assert_eq!(body["items"][0]["tags"], json!(["print"]));

    let (status, body) = app
        .as_role(Role::Staff)
        .post("/api/notes", json!({ "title": " " }))
        .await;
    assert_eq!(status, 422);
    assert_eq!(body["error"]["message"], "Please give the note a title.");

    app.run_jobs().await;
    let n: i64 = app.state.settings.get_or("notes.count", 0).await.unwrap();
    assert_eq!(n, 1);
}
// --- test end ---

#[test]
fn the_readme_shows_this_code() {
    let me = include_str!("readme_example.rs");
    let readme = include_str!("../../core/README.md");
    for (start, end) in [
        ("// --- example start ---\n", "// --- example end ---"),
        ("// --- test start ---\n", "// --- test end ---"),
    ] {
        let a = me.find(start).unwrap() + start.len();
        let b = me.find(end).unwrap();
        let code = &me[a..b];
        assert!(
            readme.contains(code),
            "crates/core/README.md no longer shows the code between `{}` in crates/devkit/tests/readme_example.rs",
            start.trim()
        );
    }
}
