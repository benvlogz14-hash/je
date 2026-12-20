# hq-core: the kernel, for module builders

Every module (`hq-finance`, `hq-inbox`, ...) is built on this crate. Start each file with:

```rust
use hq_core::prelude::*;
```

That brings in `AppState`, `Config`, `Db`, `AuthUser`, `MaybeUser`, `User`, `Role`, `Perm`, `Campaign`, `ModuleDef`,
`Job`, `JobRegistry`, `EventBus`, the error helpers (`bad`, `invalid`, `not_found`, `forbidden`, `conflict`,
`upstream`, `internal`, `AppError`, `Result`), the helper modules (`approvals`, `audience`, `audit`, `contacts`, `db`,
`http`, `ids`, `links`, `messaging`, `money`, `notify`, `tasks`, `time`), axum's `Router`, `Json`, `State`, `Path`,
`Query` and `get`/`post`/`patch`/`put`/`delete`, serde's `Serialize`/`Deserialize`, `json!`/`Value`, rusqlite's
`params!`, `named_params!`, `Connection`, `Transaction`, `OptionalExtension`, and `std::time::Duration`.

`ARCHITECTURE.md` is the contract. This page is the short practical version, with one complete module at the end that
is compiled and tested on every `cargo test` (`crates/devkit/tests/readme_example.rs`).

## A module in five steps

1. `crates/<name>/src/lib.rs` has `pub fn module() -> ModuleDef` (see the example; the stub crate's `Cargo.toml`
   already lists `hq-core`, `axum`, `tokio`, `serde`, `serde_json`, `rusqlite`, `chrono`, `async-trait`, `tracing`). Its routes are mounted at
   `/api/<name>` and only signed-in people reach them; public routes (`/hooks/<name>/...`, `/oauth/<name>/...`) are
   mounted at the root exactly as written and check their own signatures.
2. Every handler takes `AuthUser(user)` and checks a permission first: `user.need(Perm::EditFinance)?;` (a 403 with a
   plain message). Anything that shows a donor's name, email, address, phone or employer needs `Perm::ViewDonors`.
3. Database work happens inside one `state.db.call(|c| ...)` or `state.db.tx(|tx| ...)` closure. Never hold a
   connection across an `.await`. Queries are always parameterised (`params![...]`).
4. A change writes the activity feed (`audit::log`) and publishes an event (`state.bus.publish`) with ids only.
5. Anything slow, delayed or repeated is a job (`state.jobs.enqueue...`, handlers in `ModuleDef::jobs`). Handlers must
   be safe to run twice.

New tables go in your own migration (`ModuleDef::migrations`), ids starting with `<module>_`. The runner refuses an
id without the prefix, and refuses to start if a migration that already ran was edited later: add a new one instead.

## The pieces you will use most

| What | How |
| --- | --- |
| Rows as JSON | `db::rows(c, sql, params)`, `db::row`, `db::one::<T>`, `db::exec`. A column ending `_json` is parsed and returned without the suffix (`fields_json` becomes `"fields": {...}`; text that is not JSON stays text). Flags stay 0 or 1. `db::json_text(&value)` writes one. |
| Errors | `invalid("Please ...")` (422, a form problem), `bad` (400), `not_found("flow")` ("We could not find that flow."), `forbidden`, `conflict` (409), `upstream` (502, an outside service said no). `?` works on database, JSON, web and file errors: they become "Something went wrong on our side." and the detail goes to the log. |
| Events | `state.bus.publish("finance.transaction.added", json!({ "id": id }))`. Every signed-in browser receives every event, so never put names, emails, tokens or message text in one. |
| Jobs | `state.jobs.enqueue(kind, payload)`, `enqueue_at(kind, payload, when_utc)`, `enqueue_unique(kind, key, payload, when_utc)` (one queued or running job per key; returns the live one's id), `cancel_key(key)`. Inside your own transaction: `hq_core::jobs::insert(tx, kind, key, &payload, when, None)` then `state.jobs.wake()` after it commits. In a handler: `job.progress(&state, 0.5, "Halfway").await?` (publishes `jobs.progress`), `job.attempts`, `job.last_attempt()`. Failures retry after 30 s, 2 min, 8 min, 32 min, then the job is marked failed with its reason. `r.every(kind, interval)` repeats while the server runs (the first run is at startup). At most 4 jobs run at once. |
| Settings | `state.settings.get::<T>("finance.limits").await?` (Option), `get_or(key, default)`, `set(key, &value, Some(&user.id))` (publishes `settings.changed` with the key), `set_many`, `with_prefix`, `delete`. Keys are `<module>.<name>`. |
| Secrets | `state.secrets.set("channel.<id>.token", &token)`, `get` (Option), `has`, `delete`, `delete_prefix`. Encrypted at rest; never put them in settings, logs, events or replies. |
| Campaign | `Campaign::load(&state).await?` gives `name`, `candidate_name`, `candidate_first_name`, `office`, `state`, `district`, `election_date`, `timezone`, `committee_name`, `donate_url`, `paid_for_by`, `disclosure_line`, `disclosure_enabled`, `goal_cents`; `days_to_election(today)`. |
| Time | `time::now()` ("2026-12-20T08:25:00Z"), `time::now_utc()`, `time::tz(&state)`, `time::today(tz)`, `time::local_date(dt, tz)`, `time::day_bounds_utc(date, tz)`, `time::range_bounds_utc(from, to, tz)` (for `?from&to`: UTC start inclusive, end exclusive, as stored-time strings), `time::parse`, `time::parse_date`, `time::local_to_utc`. Logic that depends on the time takes `now` as a parameter. |
| Money | Integer cents. `money::parse("1,234.50")` = 123450, `money::fmt(123450)` = "$1,234.50", `money::fmt_whole`. |
| Ids | `ids::new_id("txn")` = `txn_01jf...`; `ids::is_id(s, "txn")`; `ids::token()` (a secret); `ids::short_code(7)`. |
| People we message | `contacts::get`, `by_external`, `upsert_external(c, channel_id, external_id, seed)` returns `(Contact, is_new)`, `add_tag`, `remove_tag`, `tags`, `set_field` (`email`, `phone`, `zip`, `name` go to their own columns, anything else to `fields_json`), `window(&contact, now)` (Meta's 24 hours) and `human_window` (7 days). |
| Filters | `audience::RuleSet { mode, rules }`: `where_sql(&rules)` gives a WHERE fragment over `msg_contacts c` plus its parameters; `matches(c, contact_id, &rules, &vars)`, `count`, `describe` (plain English), `validate`. The SQL and Rust sides are tested to agree on every field, op and value. |
| Links | `links::create(&state, NewLink { kind: "donate".into(), refcode, source_type, source_id, node_id, contact_id, .. })` gives a `Link` with `short_url`; `links::donate_url(form, refcode, refcode2, amount_cents, recurring)`; `links::attribute(c, lineitem_id, refcode, refcode2, amount_cents, paid_at)` (safe to call twice). |
| Approvals | `approvals::request(&state, NewApproval { kind, title, for_role, on_approve_job, job_payload, .. })`; when a person decides, the named job runs with `job_payload` plus `approval_id` and `decided_by`. `approvals::list`, `get`, `decide`, `cancel`. |
| Bell, tasks, feed | `notify::send(&state, Notice::new(To::Role(Role::Admin), "money", "Big gift"))`; `tasks::create(&state, NewTask { .. })`; `audit::log(&state, Some(&user), kind, summary, Some(("transaction", &id)), json!({}))` (plain English, past tense, starts with the first name: `user.first_name()`). Inside your own transaction: `audit::write` / `notify::write`, then `audit::published` / publish `notify.new` after the commit. |
| Files | `POST /api/files` (multipart `file` + `purpose`: receipt, flow_image, avatar, import, export). From code: `hq_core::files::store(&state, name, mime, bytes, purpose, by)`. `flow_image` pictures get a `public_url` Meta can fetch. |
| Outside services | `http::endpoint("META_GRAPH", "https://graph.facebook.com")` (tests set `HQ_URL_META_GRAPH` to a stand-in) with `state.http`. For any address a person typed (a webhook, a feed, a page), use `http::fetch_public(url)` or `http::check_public_url` plus `http::public_client()`: they refuse this computer and private networks, including through redirects and names that point inside. |
| Messaging and services | `hq_core::messaging::{Content, OutMessage, Origin, SendOutcome, SendStatus, InboundEvent, ...}`; `state.services.sender()?` (Err "Messaging is not connected yet."), `dispatch_inbound`, `flows()`, `ai()` (both Option). Register yours in your `start` hook: `state.services.set_sender(Arc::new(MySender))`. Everything that uses a service must work when it is missing. |

Core routes the screens use: `POST /api/auth/login|logout|setup|accept-invite|password`, `GET /api/auth/me`,
`GET /api/auth/invite/{token}`, `GET /auth/link/{token}` (a page with a Sign in button that posts to the same address,
so link previews do not use it up), `GET /api/bootstrap`, `GET /api/events`, `GET|PATCH /api/settings/campaign`,
`GET|PATCH /api/settings/appearance`, `GET /api/notifications`, `POST /api/notifications/read`, `GET /api/jobs/{id}`,
`POST /api/files`, `GET /files/{id}`, `GET /files/public/{id}/{name}`, `GET /l/{code}`, `GET /healthz`.
People, invites and links are made with `hq_core::auth::{insert_user, create_invite, create_login_link, pending_invites,
revoke_invite, list_users, delete_sessions_for}` (the Team module owns those screens).

Axum 0.8 writes path parameters as `/{id}` (not `/:id`).

## Running and testing

```bash
cd campaign-hq
export CARGO_TARGET_DIR=$PWD/target/<yours>        # optional: your own build folder
HQ_PORT=4313 HQ_DEMO=1 cargo run -p hq-finance --example finance-dev
cargo test -p hq-finance
```

The dev server prints sign-in links for the five sample people (Morgan Lee, owner; Riley Chen, admin; Casey Brooks,
staff; Jane Doe, candidate; Taylor Quinn, viewer) and `/dev/login?as=<role>` signs a browser in. That route only exists
in dev mode (`hq_devkit::serve`, `--dev` or `HQ_DEV=1`).

In tests, `hq_devkit::test::app(vec![module()]).await` gives a fresh database with every migration, the five sample
people and your start hooks run. `app.as_role(Role::Staff)`, `app.anonymous()`, `app.as_user(id)` give clients with
`get`, `post`, `patch`, `put`, `delete`, `upload` and `send` (full reply with headers). Requests carry `X-HQ-Request: 1`
unless you call `without_request_header()`. The job worker does not run in tests: `app.run_jobs().await` runs what is
due (retries are due at once). `app.conn()` gives a connection for checks, `app.state` the state,
`app.state.bus.subscribe()` the events. `hq_devkit::test::app_empty` starts with nobody signed up; `app_with(modules,
|cfg| cfg.dev = true)` changes the config.

## Worked example: a small "notes" module

Routes with a permission check, a query with `db::rows` (and the `_json` rule), a change with `audit::log` and an event,
a job (queued once per key, and repeated hourly), and its API test.

```rust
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
```

The test (in `tests/`, next to the module):

```rust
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
```
