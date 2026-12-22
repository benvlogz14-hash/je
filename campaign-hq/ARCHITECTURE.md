# Campaign HQ: how it is built

Campaign HQ is a private command center for one political campaign: the candidate, the two founders, a staffer and
whoever they invite. It lives in this folder and is separate from the Euclidean desktop app in the rest of the repository.

This file is the contract every builder works from. If something here is wrong or missing, say so in your report; do not
quietly work around it.

## What it does

| Area | What it is |
| --- | --- |
| Home | Where the campaign stands today, in plain words. A simple view for the candidate. |
| Fundraising | A full mirror of the campaign's own ActBlue data: every gift, donors, ref codes, forms, recurring, maps, goals, call time. |
| Finance | The full financial picture: money in the bank, money in and out, budget, burn, runway, reports, limits. |
| Inbox | One team inbox for Instagram and Facebook messages, with the person's tags and giving history beside the chat. |
| Automations | The ManyChat-style suite: visual flows, comment-to-DM and other growth tools, broadcasts, sequences, people, insights, approved answers for the AI. |
| Schedule | The campaign calendar, synced both ways with the candidate's Google Calendar, with briefings and requests. |
| Team | Chat, tasks, approvals, activity. |
| Settings | The campaign, people, connections (ActBlue, Instagram and Facebook, Google Calendar, AI), appearance, data. |

## Shape

```
campaign-hq/
  Cargo.toml              Rust workspace
  crates/
    core/        hq-core         the kernel: database, sign-in, events, jobs, settings, shared types and helpers
    devkit/      hq-devkit       run one module by itself; test helpers
    demo/        hq-demo         sample data
    team/        hq-team         people, invites, chat, tasks, approvals, activity, campaign settings, data export
    actblue/     hq-actblue      ActBlue ingest: CSV upload, CSV API, webhooks; donors and recurring kept up to date
    fundraising/ hq-fundraising  fundraising numbers, ref codes, donors, goals, call time
    finance/     hq-finance      ledger, budget, cash, burn, runway, reports, limits
    channels/    hq-channels     Instagram, Messenger and the built-in simulator: webhooks in, messages out
    inbox/       hq-inbox        conversations, people, tags, fields, segments, saved replies
    flows/       hq-flows        the flow engine: triggers, runs, templates, per-step numbers
    broadcasts/  hq-broadcasts   broadcasts and sequences
    growth/      hq-growth       growth tools: comment-to-DM, ref links, QR codes, bio page
    schedule/    hq-schedule     events, requests, briefings, Google Calendar and iCal
    ai/          hq-ai           Claude: replies from approved answers, drafts, summaries, the monthly budget
    home/        hq-home         the Home overview, search, the bell
    mail/        hq-mail         each person's own email, read only and private (IMAP app password or Gmail read-only)
    brief/       hq-brief        the morning brief: facts counted by the app, written by Claude or a template
    server/      hq-server       the program people run: every module, the web files, one binary
  web/                    the screen layer: plain ES modules (Preact + htm), plain CSS, no build step
  docs/                   research, guides, the Meta app review kit, UI-KIT.md
  tests/e2e/              Playwright scripts (all.mjs runs every one of them plus a crawl of every page and role)
  deploy/                 Dockerfile and hosting recipes
  demo-site/              the clickable demo: the real screens answering from recorded sample data
  design-lab/             the three design takes the founders chose from (DECISION.md says which)
```

Rust does the work (data, rules, automation, sync, security). The browser only draws. One server binary serves the API
and the web files; SQLite (WAL mode) is the database, one file in the data folder.

## Rules for every builder

1. **Stay in your lane.** You own the crate and the web folder named in your task. Do not edit another crate, `crates/core`,
   the migrations in `crates/core/migrations`, `web/js/lib`, `web/js/ui`, `web/css/*.css` (top level), `web/js/pages/registry.js`
   or the workspace `Cargo.toml`. If you need something from one of those, build it locally in your own crate or page folder
   and list it under "needs from core" in your report. Never run a git command that changes state (no add, commit, stash,
   checkout, reset): one person commits at the end.
2. **Schema.** The tables already exist (`crates/core/migrations/*.sql`, read the ones for your area). If you need a new table
   or column, add a migration to your own module (`ModuleDef::migrations`, ids prefixed with your module name). Never edit an
   existing migration.
3. **Write for beginners** (the repository's CLAUDE.md working rules apply here too): plain-English messages, no JSON, config
   files or terminal for the people using it, setup through buttons. Sentence case. No em dashes in anything a person reads.
4. **Nothing leaves without a person.** The app never sends a broadcast, posts publicly, emails or texts on its own unless a
   person switched that exact automation on. Automated DMs are replies inside Meta's rules (see "Sending rules").
   Money data and donor details stay inside this app.
5. **Every control works.** No dead buttons, no "coming soon". If a feature cannot work yet, do not draw it.
6. **No invented facts.** Sample data is only created by `hq-demo` and is labelled as sample in the UI. Never fabricate API
   field names: the research files in `docs/research/` say what the real ActBlue, Meta and Google payloads look like and
   which parts are unverified.
7. **Test what you build.** Rust: unit tests plus API tests through `hq_devkit::test`. Screens: a Playwright script in
   `tests/e2e/<area>.mjs` that opens every page you built at 1440 and 390 px wide, fails on any console error, clicks the
   main actions and saves screenshots to `tests/e2e/shots/<area>/` (not committed). Look at your screenshots.
   Before saving, `node tests/e2e/all.mjs` (after `cargo build --workspace --release --bins --examples`) runs every script
   against the release build plus a crawl of every page as the owner, staff, the candidate and a viewer.
   Do not run the Euclidean app's own `npm run selftest`.
8. **Security is part of done.** Every `/api` route checks who is asking and what they may do. Queries are parameterised.
   Text from outside (messages, names, CSV cells) is never put into HTML unescaped (htm escapes by default; never use
   `dangerouslySetInnerHTML` with it). Secrets go through `state.secrets`, never into `settings`, logs, events or API replies.

## The kernel (`hq-core`)

`use hq_core::prelude::*;` brings in the items below plus axum's `Router`, `Json`, `State`, `Path`, `Query`, the routing
functions, serde's `Serialize`/`Deserialize`, `serde_json::{json, Value}` and rusqlite's `params!`, `named_params!`,
`OptionalExtension`.

### State

```rust
#[derive(Clone)] pub struct AppState(/* Arc<Inner> */);   // Deref to Inner
pub struct Inner {
    pub db: Db,
    pub bus: EventBus,
    pub jobs: JobQueue,
    pub settings: Settings,
    pub secrets: Secrets,
    pub services: Services,
    pub http: reqwest::Client,       // 30 s timeout, rustls
    pub cfg: Config,
}
pub struct Config {
    pub data_dir: PathBuf,           // database, files, secret.key
    pub public_url: Option<String>,  // e.g. https://hq.example.org (no trailing slash); needed for webhooks and links
    pub dev: bool,
    pub version: String,
}
impl Config { pub fn url(&self, path: &str) -> String; }   // public_url + path, or http://localhost:<port> + path in dev
```

### Errors

```rust
pub enum AppError { BadRequest(String), Unauthorized, Forbidden(String), NotFound(String), Conflict(String),
                    Unprocessable(String), TooMany(String), Upstream(String), Internal(anyhow::Error) }
pub type Result<T, E = AppError> = std::result::Result<T, E>;
pub fn bad(msg: impl Into<String>) -> AppError;        // 400
pub fn invalid(msg: impl Into<String>) -> AppError;    // 422, a form problem the person can fix
pub fn not_found(what: &str) -> AppError;              // 404 "We could not find that <what>."
pub fn forbidden(msg: impl Into<String>) -> AppError;  // 403
pub fn upstream(msg: impl Into<String>) -> AppError;   // 502, ActBlue / Meta / Google / Claude said no
```

Every error becomes `{"error":{"code":"not_found","message":"We could not find that flow."}}`. The message is shown to the
person as is, so write it for them. `Internal` logs the detail and shows "Something went wrong on our side."
`From` is implemented for rusqlite, r2d2, serde_json, reqwest, io and anyhow errors (all become `Internal`), so `?` works.

### Database

```rust
impl Db {
    pub async fn call<T>(&self, f: impl FnOnce(&mut Connection) -> Result<T> + Send + 'static) -> Result<T>;  // on a blocking thread
    pub async fn tx<T>(&self, f: impl FnOnce(&Transaction) -> Result<T> + Send + 'static) -> Result<T>;       // BEGIN IMMEDIATE ... COMMIT
    pub fn conn(&self) -> Result<PooledConn>;                                                                 // for startup code and tests
}
pub mod db {
    pub fn rows(c: &Connection, sql: &str, p: impl Params) -> Result<Vec<Value>>;   // each row as a JSON object keyed by column name
    pub fn row(c: &Connection, sql: &str, p: impl Params) -> Result<Option<Value>>;
    pub fn one<T: FromSql>(c: &Connection, sql: &str, p: impl Params) -> Result<T>; // a single value, e.g. COUNT(*)
    pub fn exec(c: &Connection, sql: &str, p: impl Params) -> Result<usize>;
}
```

`rows` and `row` parse any column whose name ends in `_json` and return it under the name without the suffix
(`fields_json` comes back as `"fields": {...}`). Flags stay 0 or 1. Never hold a connection across an `.await`: do the
database work inside one `call` or `tx` closure.

### Who is asking

```rust
pub struct User { pub id, pub email, pub name, pub role: Role, pub title: Option<String>, pub tone: String, pub simple_view: bool }
pub enum Role { Owner, Admin, Staff, Candidate, Viewer }            // serialised in snake_case
pub enum Perm { ViewMoney, ViewDonors, ExportData, EditFundraising, UseCallTime, EditFinance, ViewInbox, ReplyInbox,
                EditAutomations, SendBroadcasts, Approve, EditSchedule, UseTeam, UseAi, ManagePeople, ManageConnections, ManageSettings }
impl User { pub fn can(&self, p: Perm) -> bool; pub fn need(&self, p: Perm) -> Result<()>; }
pub struct AuthUser(pub User);     // axum extractor; 401 when not signed in
```

| Perm | owner | admin | staff | candidate | viewer |
| --- | --- | --- | --- | --- | --- |
| ViewMoney | yes | yes | yes | yes | yes |
| ViewDonors (names and contact details) | yes | yes | yes | yes | no |
| ExportData | yes | yes | no | no | no |
| EditFundraising | yes | yes | yes | no | no |
| UseCallTime | yes | yes | yes | yes | no |
| EditFinance | yes | yes | yes | no | no |
| ViewInbox, ReplyInbox | yes | yes | yes | yes | no |
| EditAutomations | yes | yes | yes | no | no |
| SendBroadcasts | yes | yes | yes | no | no |
| Approve | yes | yes | no | yes | no |
| EditSchedule | yes | yes | yes | yes | no |
| UseTeam, UseAi | yes | yes | yes | yes | no |
| ManagePeople, ManageConnections, ManageSettings | yes | yes | no | no | no |

A viewer sees totals and charts but never a donor's name, email, address, phone or employer: endpoints that return those
call `user.need(Perm::ViewDonors)?` or blank the fields.

Sign-in is a session cookie (`hq_session`, HttpOnly, SameSite=Lax, Secure on https, 90 days, renewed on use). Passwords are
hashed with Argon2id. Every non-GET request under `/api` must carry the header `X-HQ-Request: 1` (the web client adds it);
the server rejects it otherwise. Core routes: `POST /api/auth/login|logout|setup|accept-invite|password`, `GET /api/auth/me`,
`GET /api/auth/invite/{token}`, `GET|POST /auth/link/{token}` (one-time sign-in link: the GET shows a Sign in button, the
POST uses the link), `GET /api/bootstrap`, `GET /api/events` (SSE), `GET|PATCH /api/settings/campaign`,
`GET|PATCH /api/settings/appearance`, `GET /api/notifications`, `POST /api/notifications/read`, `GET /api/jobs/{id}`,
`POST /api/files`, `GET /files/{id}`, `GET /files/public/{id}/{name}`, `GET /l/{code}`, `GET /healthz`.

### Events (live updates)

```rust
state.bus.publish("finance.transaction.added", json!({ "id": id }));
```

Every signed-in browser receives every event over `/api/events`. So an event is a signal, not data: ids and a short label
only, never an email, an address, a token or a message body. Topic names are `<module>.<thing>.<verb>`:
`actblue.contribution.new`, `actblue.import.progress`, `fundraising.goal.changed`, `finance.transaction.added`,
`inbox.message.new`, `inbox.conversation.changed`, `flows.flow.changed`, `flows.run.changed`, `broadcasts.broadcast.changed`,
`schedule.event.changed`, `team.chat.new`, `team.task.changed`, `team.approval.changed`, `team.activity.new`,
`team.note.changed`, `team.note.arranged`, `home.announcement.changed`, `notify.new`, `jobs.progress`, `settings.changed`,
`presence.changed`.

### Jobs (anything delayed, repeated or slow)

```rust
state.jobs.enqueue("actblue.sync", json!({})).await?;
state.jobs.enqueue_at("flows.resume", json!({ "run_id": id }), when_utc).await?;
state.jobs.enqueue_unique("schedule.sync", "schedule.sync", json!({}), when_utc).await?;   // one live job per key
state.jobs.cancel_key("flows.resume:<run_id>").await?;

fn jobs(r: &mut JobRegistry) {
    r.on("actblue.sync", |state: AppState, job: Job| async move { /* ... */ Ok(()) });
    r.every("actblue.sync", Duration::from_secs(15 * 60));     // repeats while the server runs
}
```

A failed job is retried with a growing delay up to `max_attempts` (5), then marked failed with a plain reason and shown
under Settings, Data. Jobs survive a restart. Handlers must be safe to run twice.

### Settings and secrets

```rust
state.settings.get::<T>("finance.limits").await?            // Option<T>
state.settings.get_or("ai.monthly_budget_cents", 4000).await?
state.settings.set("finance.limits", &value, Some(&user.id)).await?
state.secrets.set("actblue.client_secret", &secret).await?   // encrypted at rest with <data>/secret.key or HQ_SECRET_KEY
state.secrets.get("channel.<id>.token").await?               // Option<String>
```

Keys are `<module>.<name>`. `Campaign::load(&state).await?` gives the typed campaign settings: `name`, `candidate_name`,
`candidate_first_name`, `office`, `state`, `district`, `election_date`, `timezone` (IANA, default `America/New_York`),
`committee_name`, `donate_url` (the default ActBlue form), `paid_for_by`, `disclosure_line`, `goal_cents`.

### Shared helpers

- `ids::new_id("con")` gives `con_01jf...` (prefix + lower-case ULID). Prefixes: `usr`, `con` (contact), `msg`, `flw`, `run`,
  `trg`, `brd`, `seq`, `lnk`, `evt` (schedule event), `txn`, `tsk`, `apr`, `job`, `chn`, `don` (donor), `imp`.
  Ids made one after another by the running program sort in the order they were made, even within one millisecond
  (a monotonic ULID generator), so `ORDER BY at, id` is a stable order for rows made in the same second.
- `time::now()` gives `2026-12-20T08:25:00Z`; `time::now_utc()` a `DateTime<Utc>`; `time::tz(&state)` the campaign zone;
  `time::local_date(dt, tz)` gives `2026-12-20`; `time::day_bounds_utc(date, tz)` gives the UTC start and end of a local day.
  Logic that depends on the time takes `now` as a parameter so it can be tested.
- `money::parse("1,234.50")` gives `123450` cents; `money::fmt(123450)` gives `$1,234.50`.
- `audit::log(&state, Some(&user), "finance.expense.added", "Morgan added a $240 expense for yard signs", Some(("transaction", &id)), json!({}))`
  writes the activity feed (plain English, past tense, starts with the person's first name).
- `notify::send(&state, Notice { to: To::Everyone | To::User(id) | To::Role(Role::Admin), kind, title, body, route, tone })`
  puts a line under the bell and publishes `notify.new`.
- `approvals::request(&state, NewApproval { kind, title, summary, preview, ref_type, ref_id, requested_by, for_role, on_approve_job, on_decline_job, job_payload })`
  returns the approval id. When a person decides, the named job is queued with `job_payload` plus `approval_id` and `decided_by`.
- `tasks::create(&state, NewTask { title, notes, assignee_id, due_date, ref_type, ref_id, created_by })`.
- `contacts::*` (the people we message): `get`, `upsert_external(conn, channel_id, external_id, seed) -> (Contact, bool /*new*/)`,
  `add_tag(conn, contact_id, tag_name, by)`, `remove_tag`, `tags(conn, contact_id)`, `set_field(conn, contact_id, key, value)`
  (`email`, `phone`, `zip`, `name` go to their own columns, anything else to `fields_json`),
  `window(contact, now) -> Window { open, closes_at, reason }` (Meta's 24 hour rule).
- `audience::{RuleSet, Rule}`: one filter language for flow conditions, segments and broadcast audiences.
  `RuleSet { mode: "all" | "any", rules: [ { field, op, value } ] }`. Fields: `tag`, `channel`, `status`, `opted_out`,
  `is_follower`, `has_email`, `has_phone`, `is_donor`, `donated_cents`, `last_inbound_days`, `can_message_now`,
  `first_seen_days`, `source`, `assigned_to`, `zip`, `field.<key>`, and inside a flow `var.<name>`.
  Ops: `is`, `is_not`, `has`, `has_not`, `contains`, `gt`, `gte`, `lt`, `lte`, `is_set`, `is_not_set`.
  `audience::matches(conn, contact_id, &rules, &vars)`, `audience::where_sql(&rules) -> (String, Vec<SqlValue>)` (a WHERE
  fragment over `msg_contacts c`), `audience::count(conn, &rules)`, `audience::describe(&rules)` (plain English).
- `links::create(&state, NewLink { url, kind, label, refcode, source_type, source_id, node_id, contact_id, created_by })`
  returns a `Link` whose `short_url` is `<public_url>/l/<code>`. For `kind: "donate"` the stored `url` is the ActBlue form
  address with `refcode=<refcode>` and `refcode2=hq_<code>`, built by `links::donate_url(form_url, refcode, refcode2, amount_cents, recurring)`.
  `links::attribute(conn, lineitem_id, refcode, refcode2, amount_cents, paid_at)` is called by the ActBlue ingest for every
  new gift: when `refcode2` is `hq_<code>` it writes `attributions`, ties the donor to the contact and returns what it found.
- `http::endpoint("META_GRAPH", "https://graph.facebook.com")` returns the base address for an outside service, or the value
  of `HQ_URL_META_GRAPH` when set (tests point it at a stand-in). Names in use: `META_GRAPH`, `IG_GRAPH`, `ACTBLUE_API`,
  `GOOGLE_OAUTH`, `GOOGLE_API`, `ANTHROPIC_API`. `http::check_public_url(url)` refuses addresses on this computer or a
  private network (used before fetching any address a person typed).

### Messaging types (`hq_core::messaging`)

```rust
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Content {
    Text  { text: String, quick_replies: Vec<QuickReply>, buttons: Vec<Button> },   // at most 13 quick replies, 3 buttons
    Image { url: String, caption: Option<String> },
    Card  { card: Card },
    Cards { cards: Vec<Card> },                                                     // at most 10
}
pub struct Card { pub title: String, pub subtitle: Option<String>, pub image_url: Option<String>, pub buttons: Vec<Button> }
pub struct QuickReply { pub title: String, pub payload: String }
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Button { Url { title: String, url: String }, Postback { title: String, payload: String } }

pub struct OutMessage {
    pub contact_id: String,
    pub content: Content,
    pub origin: Origin,                       // Flow { flow_id, node_id, run_id } | Broadcast { id } | Sequence { id } | Agent { user_id } | Ai | System
    pub human_agent: bool,                    // a person is replying: Meta allows 7 days instead of 24 hours
    pub reply_to_comment: Option<String>,     // send as the private reply to this comment id
    pub typing_seconds: Option<f32>,
}
pub struct SendOutcome { pub message_id: String, pub status: SendStatus }
pub enum SendStatus { Sent, Blocked { reason: String }, Failed { reason: String } }   // reasons are plain English

pub struct InboundEvent {
    pub channel_id: String, pub contact_id: String, pub is_new_contact: bool,
    pub kind: InboundKind,                    // Message | QuickReply | Postback | Comment | LiveComment | StoryReply | StoryMention | Referral
    pub text: Option<String>, pub payload: Option<String>,
    pub message_id: Option<String>,           // msg_messages.id
    pub comment: Option<CommentRef>,          // { comment_id, post_external_id, text }
    pub referral: Option<String>,
    pub at: String,
}
```

### Services (how modules talk without depending on each other)

```rust
#[async_trait] pub trait Sender: Send + Sync        { async fn send(&self, state: &AppState, msg: OutMessage) -> Result<SendOutcome>;
                                                      async fn reply_publicly(&self, state: &AppState, comment_id: &str, text: &str) -> Result<()>;
                                                      async fn is_follower(&self, state: &AppState, contact_id: &str) -> Result<Option<bool>>; }
#[async_trait] pub trait InboundHandler: Send + Sync { async fn handle(&self, state: &AppState, ev: &InboundEvent) -> Result<bool /* handled */>; }
#[async_trait] pub trait FlowStarter: Send + Sync    { async fn start(&self, state: &AppState, flow_id: &str, contact_id: &str, why: &str) -> Result<String /* run id */>;
                                                      async fn stop_for(&self, state: &AppState, contact_id: &str, why: &str) -> Result<usize>; }
#[async_trait] pub trait Ai: Send + Sync             { async fn ask(&self, state: &AppState, req: AiRequest) -> Result<AiReply>; }

state.services.set_sender(arc);             state.services.sender()? -> Arc<dyn Sender>        // Err: "Messaging is not connected yet."
state.services.add_inbound(priority, arc);  state.services.dispatch_inbound(&state, &ev).await -> bool
state.services.set_flows(arc);              state.services.flows() -> Option<Arc<dyn FlowStarter>>
state.services.set_ai(arc);                 state.services.ai() -> Option<Arc<dyn Ai>>

pub struct AiRequest { pub feature: String, pub system: String, pub messages: Vec<AiMessage /* role, text */>,
                       pub max_tokens: u32, pub tier: AiTier /* Fast | Smart */, pub json_schema: Option<Value>,
                       pub user_id: Option<String>, pub contact_id: Option<String>, pub cache_system: bool }
pub struct AiReply   { pub text: String, pub json: Option<Value>, pub model: String, pub cost_micros: i64 }
```

`hq-channels` registers the `Sender`. `hq-flows` registers the `FlowStarter` and an `InboundHandler` (priority 10).
`hq-ai` registers the `Ai` and an `InboundHandler` (priority 50) that answers from approved answers when no flow did.
Modules register in their `start` hook. Anything that uses a service must behave well when it is missing.

### A module

```rust
pub fn module() -> ModuleDef {
    ModuleDef::new("finance", routes)          // routes(): Router<AppState>, mounted at /api/finance, signed-in people only
        .migrations(MIGRATIONS)                // optional, module-owned
        .public_routes(public_routes)          // optional, mounted at the root exactly as written: /hooks/<module>/..., /oauth/<module>/...
        .jobs(jobs)                            // optional
        .start(|state| Box::pin(async move { Ok(()) }))   // optional, once at startup
}
```

### Kernel notes (as built, 2026-12-20)

What the kernel does beyond, or slightly differently from, the text above. `crates/core/README.md` is the practical guide.

- **Routes** use axum 0.8 syntax: path parameters are written `/{id}`, not `/:id`. Module routes that match nothing
  under `/api/<module>/...` answer a JSON 404, never the app shell.
- **Sign-in links:** `GET /auth/link/{token}` only shows a page with a Sign in button (mail and chat apps open links on
  their own to preview them, which would use up a one-time link); the button posts to the same address, which signs in
  and redirects to `/`. Links last 24 hours by default; invites 7 days. People, invites and links are made with
  `hq_core::auth::{insert_user, create_invite, create_login_link, pending_invites, revoke_invite, list_users,
  delete_sessions_for}`.
- **Sign-in limit:** 5 failures per email and 20 per address in 15 minutes ("Too many sign-in attempts. Please wait 15
  minutes and try again, or ask a teammate for a sign-in link."). A wrong password answers 422 (not 401, so the sign-in
  page shows the message). `X-Forwarded-For` is only trusted from a proxy on the same computer, and only its last entry.
- **Bootstrap:** signed in, the reply is `{ user, campaign, perms, appearance, people_online, sample_data, setup_needed,
  version }`; `setup_needed` is true while the campaign has no name. Signed out it says `setup_code_required` while no
  owner exists. `appearance` is
  `{ theme: "auto" | "light" | "dark", text_size: "small" | "default" | "large" | "larger" | "largest", reduce_motion,
  reduce_transparency, simple_view }` (stored per person; `"system"` is accepted as `"auto"`). The screens are light
  only since 2026-12-21: `theme` is still stored and accepted, but the web client always draws the light theme.
- **Events over SSE:** each message is a default `message` event whose data is `{ "topic", "data", "at" }`. The first is
  `hello`; a browser that falls behind gets `events.lagged` (reload what you show). The kernel also publishes
  `links.link.clicked` (`{ id, source_type, source_id }`). Keep-alive every 15 s. A stream closes when its session ends
  (checked every 30 s: signed out, password changed, person removed) and when the server stops.
- **Config** also has `port` (used by `url()` when there is no public address), `Config::new(data_dir)` and `https()`.
  The server reads `HQ_BIND` too (default `0.0.0.0`). `--dev` / `HQ_DEV=1` mount `/dev` and `/dev/login`; without them
  those addresses do not exist.
- **Campaign** also has `disclosure_enabled` (default true) and `days_to_election(today)`. Each field is stored as its
  own setting `campaign.<field>`; `campaign.sample_data` is the sample label.
- **Links:** `NewLink` also has `amount_cents` and `recurring` (donate links only) and derives `Default`
  (`NewLink { kind: "donate".into(), ..Default::default() }`). Codes are 7 characters and ignore case.
  `links::attribute` takes `Option<&str>` for `refcode` and `refcode2` and returns `Option<Attribution>` with `new`.
- **Outside addresses:** besides `http::check_public_url`, use `http::fetch_public(url)` (or `http::public_client()`)
  for any address a person typed: the client refuses names that point inside and redirects to inside addresses, which a
  check before fetching cannot catch. `state.http` is for the known services (`http::endpoint`).
- **Jobs:** `hq_core::jobs::insert(tx, kind, key, &payload, when, None)` queues a job inside your own transaction (call
  `state.jobs.wake()` after it commits); `state.jobs.cancel(id)`, `retry(id)`, `get(id)`; `hq_core::jobs::recent(c,
  status, limit)` for Settings, Data. A job whose kind has no handler in the running program waits. At most 4 run at once;
  a stop gives running jobs 10 s, and anything still running is queued again at the next start.
- **Approvals:** `for_role: Option<Role>`: `Some(Role::Candidate)` = only the candidate, `Some(Role::Admin)` = owners and
  admins, `None` = anyone with Approve. Also `approvals::{list, get, decide, cancel, may_decide}`.
- **Files:** `hq_core::files::store(&state, name, mime, bytes, purpose, by)` for files a module makes. Viewers may
  download only pictures (flow images, avatars) and their own uploads, and may upload only an avatar. Anything that is
  not a picture, PDF, CSV or plain text is sent as a download, never shown as a page.
- **Ids:** the kernel also uses `ses`, `inv`, `act` (activity), `ntf`, `fil`, `clk` and `tag`.
- **Test helpers** beyond the three above: `hq_devkit::test::app_empty` (nobody signed up yet), `app_with(modules,
  |cfg| ...)`, `app.user(role)`, `app.as_user(id)`, `app.run_jobs()` (the worker does not run in tests; retries are due
  at once), `app.conn()`, and on a client `send` (full reply with headers), `upload`, `delete`, `put`,
  `without_request_header()`, `with_header`, `with_session`. Module crates that derive `Deserialize` list `serde` in
  their `Cargo.toml` (the stubs already do).

### HTTP conventions

- JSON, snake_case keys. Money is integer cents in fields ending `_cents`. Times are UTC `...Z` strings; dates are
  `YYYY-MM-DD` in the campaign's zone. Lists reply `{ "items": [...], "next": "<cursor>" | null }` (and `"total"` when cheap).
- Date ranges are `?from=YYYY-MM-DD&to=YYYY-MM-DD`, both inclusive, campaign zone. Paging is `?limit=&cursor=`.
  Sorting is `?sort=<field>&dir=asc|desc`.
- A change writes the activity feed (`audit::log`) and publishes an event so other screens update.
- Public routes are only: webhooks (`/hooks/...`, verified by signature or basic auth), OAuth callbacks (`/oauth/...`),
  tracked links (`/l/:code`), legal pages (`/legal/...`), the invite and sign-in pages, and static files.

### Endpoints other modules and screens rely on (owners must keep these exact)

Each was called on the running server with the sample campaign on 2026-12-21 and gave at least these keys; replies may
carry more (for example `latest` items also have `donor_id`, `name`, `refcode_label` and `status`).

| Endpoint | Reply |
| --- | --- |
| `GET /api/fundraising/summary?from&to` | `{ raised_cents, net_cents, fees_cents, refunds_cents, gifts, donors, new_donors, avg_cents, median_cents, recurring_monthly_cents, small_dollar_share, prev: { ...same keys for the period before } }` |
| `GET /api/fundraising/series?from&to&by=day\|week\|month&split=none\|refcode\|form\|kind\|donor_type` | `{ buckets: ["2026-12-01", ...], series: [{ key, label, cents: [...], gifts: [...] }] }` |
| `GET /api/fundraising/refcodes?from&to` | `{ items: [{ code, label, channel, campaign, raised_cents, gifts, donors, avg_cents, cost_cents, return_ratio, clicks, last_gift_at }] }` |
| `GET /api/fundraising/latest?limit` | `{ items: [{ lineitem_id, first_name, last_initial, amount_cents, recurring, refcode, form_name, state, paid_at }] }` |
| `GET /api/fundraising/goals/active` | `{ items: [{ id, name, kind, target, progress, start_date, end_date, days_left, pace_needed_per_day, on_track }] }` |
| `GET /api/fundraising/donors/:id/summary` | `{ donor, gifts: [...], recurring: [...] }` (ViewDonors) |
| `GET /api/finance/summary?from&to` | `{ cash_on_hand_cents, raised_cents, other_income_cents, spent_cents, net_cents, burn_30d_cents, runway_days, days_to_election, budget_cents, budget_used_cents, debts_cents }` |
| `GET /api/inbox/summary` | `{ open, unread, mine, unassigned, automation_share_7d, median_first_reply_minutes }` |
| `GET /api/inbox/tags`, `GET /api/inbox/fields`, `GET /api/inbox/segments` | `{ items: [...] }` |
| `POST /api/inbox/audience/count` with `{ rules }` | `{ total, can_message_now, opted_out }` |
| `GET /api/channels` | `{ items: [{ id, kind, name, username, avatar_url, status, last_error }] }` |
| `GET /api/channels/:id/posts` | `{ items: [{ external_id, kind, caption, permalink, thumb_url, posted_at }] }` |
| `GET /api/flows?status=draft\|live\|paused\|archived\|all` | `{ items: [{ id, name, status, description, triggers: [{ id, kind, summary, enabled }], runs_7d, completion_rate, raised_cents, updated_at }] }` |
| `POST /api/flows/:id/start` with `{ contact_id }` | `{ run_id }` |
| `GET /api/schedule/events?from&to` | `{ items: [event...] }` |
| `GET /api/schedule/today` | `{ date, items: [event...], next: event \| null }` |
| `GET /api/team/people` | `{ items: [{ id, name, role, title, tone, online, last_seen_at }] }` |
| `GET /api/team/approvals?status=pending` | `{ items: [{ id, kind, title, summary, preview, requested_by_name, requested_at, for_role }] }` |
| `POST /api/team/approvals/:id/decide` with `{ decision: "approve" \| "decline", note }` | the approval |
| `GET /api/ai/status` | `{ ready, connected, over_budget, model, budget_cents, spent_cents, month }` |
| `POST /api/ai/draft` with `{ kind, prompt, context }` | `{ text }` |
| `GET /api/home/overview` | everything the Home screen shows, in one reply |
| `GET /api/home/todos` | `{ items: [task + { overdue, due_today, done, sent_by_other }], counts: { open, overdue }, today, now }`: the signed-in person's own tasks (Team's `tasks` table) |
| `GET /api/home/announcements` | `{ big: [unread big ones for me], items: [mine, last 30 days, with read_at], sent: [with recipients, read_count, total], unread, can_send }` |
| `POST /api/home/send/todo`, `POST /api/home/announcements` | owner, admin and staff only (403 otherwise); in-app only, nothing is emailed or texted |
| `GET /api/team/notes?q&tag&show=all\|mine\|shared\|stickies` | `{ items: [note + { mine, can_edit, can_share, pinned, sticky, x, y, z, tags }], tags }` (only notes you may see) |
| `PATCH /api/team/notes/:id` with `{ version, ... }` | the note with `version + 1`, or 409 "Someone else just changed this note" |

### To-dos, announcements and notes (2026-12-21)

Migration `core_008_notes_announcements` adds `tasks.due_time` ("HH:MM", only with a `due_date`), `announcements` and
`announcement_recipients` (one row per person, `read_at` is the read receipt), `notes` (owner, plain-text body,
colour, tags, share `private | people | team`, `team_can_edit`, `version` for the edit check, soft delete),
`note_shares` (person, `can_edit`) and `note_prefs` (each person's own pin, sticky and board spot `x` (share of the
width), `y` (px), `z`). Home's board lives in `hq-home` (`crates/home/src/board.rs`) and only calls `/api/home/*`, so
Home still runs without the Team module; Notes and Stickies are Team tabs (`crates/team/src/notes.rs`). Who may do what:
sending a to-do or an announcement to someone else is owner, admin and staff (role-based, no new `Perm`); anyone signed
in keeps their own to-dos; notes are open to every role, but a viewer can never create or edit one, only read what is
shared with them and keep their own pin or sticky. A note someone may not see answers 404, never 403. Share changes and
announcements go to Activity (a note's title only when it is shared with the whole team).

## Sending rules (enforced in one place: the `Sender` in `hq-channels`)

1. Never message someone who opted out or blocked us. "STOP" (and the words in `messaging.stop_words`) opts a person out,
   with one confirmation message.
2. Meta's window: an automated message goes out only inside 24 hours of the person's last message. A teammate's own reply may use the
   human-agent allowance when the channel has it. A private reply to a comment is one message, inside 7 days of the comment.
   Outside the window the send is `Blocked` with a plain reason; it is recorded, never retried silently.
3. The first automated message a person ever receives carries the disclosure line (`campaign.disclosure_line`, default on):
   they are told the replies are automated and that a person is a message away. "HUMAN" (and `messaging.human_words`) hands
   the conversation to the team and pauses automation for that person.
4. Per-channel pacing keeps well under Meta's rate limits; a rate-limit error backs off and is retried as a job.
5. When a teammate replies by hand, automation pauses for that person for `messaging.pause_hours` (default 12).
6. Only Meta's official APIs. No private APIs, no browser automation, no scraping.

## Flow graph (the contract between the engine, the builder, templates and AI drafts)

A flow's `graph_json` and `published_json`:

```json
{ "version": 1, "start": "n1",
  "nodes": [ { "id": "n1", "type": "message", "x": 80, "y": 120, "title": "Say hello", "data": { ... } } ] }
```

Every node has `id`, `type`, `x`, `y`, an optional `title`, and `data`. Connections are stored on the node that they
leave, as node ids (`next` and friends) or `null`.

| Type | `data` |
| --- | --- |
| `message` | `parts`: `[ { kind: "text", text } \| { kind: "image", url } \| { kind: "card", title, subtitle, image_url } ]` (sent in order); `buttons`: up to 3 of `{ id, title, action: "next" \| "url" \| "donate", next, url, amount_cents, recurring }`; `quick_replies`: up to 13 of `{ id, title, next }`; `typing_seconds`; `next` (where to go straight after sending when there is nothing to tap, or when nothing is tapped and `wait_minutes` passes); `wait_minutes`; `other_reply_next` (the person typed something else instead of tapping). |
| `ask` | `prompt`, `save_to` (`email`, `phone`, `zip`, `name` or a custom field key), `validate` (`text`, `email`, `phone`, `zip`, `number`, `date`, `yes_no`), `retry_text`, `max_tries` (default 2), `suggestions` (quick replies), `skip_label`, `next`, `fail_next`, `wait_minutes`, `timeout_next`. |
| `condition` | `rules` (an `audience::RuleSet`), `then`, `else`. |
| `split` | `branches`: `[ { id, label, weight, next } ]` (weights are percentages). |
| `delay` | `seconds`, or `until` `{ time: "09:00", days: [1,2,3,4,5] }` in the campaign zone; `next`. |
| `action` | `actions`: any of `{ kind: "add_tag", tag }`, `remove_tag`, `{ kind: "set_field", key, value }`, `{ kind: "notify_team", text }`, `{ kind: "assign", user_id }`, `open_conversation`, `close_conversation`, `{ kind: "subscribe", sequence_id }`, `{ kind: "unsubscribe", sequence_id }`, `{ kind: "create_task", title }`, `{ kind: "webhook", url }`, `{ kind: "goal", name }`, `opt_out`; `next`. |
| `ai` | `instructions`, `use_answers` (approved answers only, default true), `max_turns` (default 3), `next` (after the turns), `handoff_next` (the AI is unsure or the person asks for a human). |
| `follow_gate` | `prompt`, `button_title`, `not_yet_text`, `next` (follows), `else_next`. Instagram only. |
| `comment_reply` | `variants`: public replies under the comment that started the run (one is picked); `next`. |
| `handoff` | `message` (to the person), `note` (to the team), `assign_to`. Ends the run and pauses automation for the person. |
| `start_flow` | `flow_id`. |
| `end` | nothing. |

Text may use merge tags: `{{first_name}}`, `{{name}}`, `{{username}}`, `{{candidate}}`, `{{campaign}}`, `{{field.<key>}}`,
`{{var.<name>}}`. A missing value becomes an empty string (and "there" for `{{first_name}}`).

A button with `action: "donate"` becomes a URL button to a tracked link made for that one person
(`links::create` with `kind: "donate"`, the flow's ref code, this node and contact), so a gift is tied to the person, the
node and the flow. Button and quick-reply taps arrive as payloads `flow:<run_id>:<node_id>:<outlet_id>`.

Triggers (`flow_triggers.kind` and `config_json`):

| Kind | Config |
| --- | --- |
| `keyword` | `match`: `is` \| `contains` \| `starts_with`; `keywords`: `[...]`; `exclude`: `[...]` |
| `comment` | `posts`: `"any"` or a list of post ids; `match` and `keywords` (empty = any comment); `exclude`; `once_per_person` (default true); `public_replies`: `[...]` |
| `story_reply` | `keywords` (empty = any reply) |
| `story_mention` | none |
| `welcome` | none (the first message from someone new) |
| `default_reply` | `cooldown_hours` (default 12) |
| `ref_link` | `ref` (the word in the m.me or ig.me link, or in a QR code) |
| `ice_breaker` | `question` |
| `menu` | `title` |
| `live_comment` | `keywords` |

What an inbound message does, in order: opt-out and human words; a person the team is handling (automation paused) goes
to the inbox; a run waiting for this person continues; a tap payload routes to its node; triggers are matched
(keyword, comment, story, ref link, welcome); then the default reply flow; then the AI answers from approved answers if that
is switched on; otherwise the conversation is opened for the team.

`hq_flows::validate(&graph) -> Vec<Problem { node_id, level: "error" | "warning", message }>` is the single checker used by
publish and by the builder.

## The screen layer (`web/`)

See `docs/UI-KIT.md` for the kit, tokens, charts and formatting. The rest:

```js
import { html, useState, useEffect, useMemo, useRef, useCallback } from '/js/lib/html.js';
import { api, useApi } from '/js/lib/api.js';          // api.get(path, params) / post / patch / put / del / upload(path, file, { onProgress })
import { useLive, onLive } from '/js/lib/live.js';     // useLive(['finance.*'], (event) => ...)
import { navigate, useRoute, Link } from '/js/lib/router.js';
import { useSession } from '/js/lib/store.js';         // { user, campaign, can('edit_finance'), simple }
import { useCss } from '/js/lib/css.js';               // useCss('/css/pages/finance.css') loads a stylesheet once
```

- `useApi(path, { params, live, skip })` returns `{ data, loading, error, reload }`. `live` is a list of event patterns that
  reload it (at most every 250 ms: a throttle, so progress never freezes).
- `api.*` throws `ApiError { status, code, message }` and by default shows the message as a toast; pass `{ quiet: true }` to
  handle it yourself. A 401 sends the person to the sign-in page.
- Routes are real paths (`/finance/ledger`). `useRoute()` gives `{ path, params, query }`.
- A page is a module with a default export: `export default function LedgerPage({ route }) { return html\`<${Page} ...>\`; }`.
  Pages are listed in `web/js/pages/registry.js` (already filled in; you replace the stub file for your page).
- Your page's own CSS goes in `web/css/pages/<area>.css`, classes prefixed with the area (`fin-`, `fr-`, `inb-`, `flow-`,
  `sch-`, `team-`, `set-`, `home-`). Use tokens for every colour, radius and space.
- Money, dates and numbers always go through `/js/lib/format.js`.
- Every list has an empty state that says what to do next. Every slow thing shows a skeleton, not a spinner page.
- Sample data is labelled: when `campaign.sample_data` is on, the shell shows a "Sample data" pill; do not add your own.
- The candidate's simple view (`useSession().simple`) shows fewer, larger things. Pages listed for it are Home, Schedule,
  Approvals, Team chat and Call time.

## Running a module by itself

```bash
cd campaign-hq
HQ_PORT=4313 HQ_DEMO=1 cargo run -p hq-finance --example finance-dev   # serves core + your module + web/ with sample data
cargo test -p hq-finance
```

`examples/<module>-dev.rs` in each module crate (for example `examples/finance-dev.rs`; one shared name would collide in
the shared build folder) is `hq_devkit::serve(vec![hq_finance::module()])`. It makes a fresh data folder
(or uses `HQ_DATA`), creates five people (owner, admin, staff, candidate, viewer), and prints sign-in links.
In dev mode `GET /dev/login?as=owner|admin|staff|candidate|viewer` signs the browser in and goes to `/`.
Only your own crate and the kernel are compiled, so another builder's half-written crate cannot break your build.
All crates share one `target/` folder: if cargo says it is waiting for a file lock, another builder is compiling; wait.

Dev ports: server 4300, team 4310, actblue 4311, fundraising 4312, finance 4313, channels 4314, inbox 4315, flows 4316,
broadcasts 4317, growth 4318, schedule 4319, ai 4320, home 4321, demo 4322, and flows again on 4323 for
`tests/e2e/flow-builder.mjs`. `tests/e2e/all.mjs` uses 4800 and up (and 4724 for the kit) so it never collides with them.

API tests:

```rust
let app = hq_devkit::test::app(vec![hq_finance::module()]).await;      // fresh database, migrations run, start hooks run
let (status, body) = app.as_role(Role::Staff).post("/api/finance/transactions", json!({ ... })).await;
let (status, body) = app.anonymous().get("/api/finance/summary").await;   // expect 401
app.seed_demo().await;                                                  // optional sample data
```

## The whole program

```bash
cargo run -p hq-server -- --data ./data --port 4300        # every module
```

Environment: `HQ_DATA`, `HQ_PORT`, `HQ_PUBLIC_URL`, `HQ_SECRET_KEY` (base64, 32 bytes; otherwise `<data>/secret.key`),
`HQ_WEB_DIR` (serve the web files from disk instead of the copy built into the binary), `HQ_DEV=1`.
