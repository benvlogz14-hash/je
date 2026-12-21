# hq-flows: the Flows engine

The engine behind every DM automation: triggers, runs, every step type, waits that survive a restart, templates,
versions and the numbers per flow and per step. There are no screens here yet; the visual builder is built on this API.

Files: `src/graph.rs` (the flow graph contract from ARCHITECTURE.md, payloads, merge tags), `src/validate.rs` (the
problem list), `src/engine.rs` (runs), `src/triggers.rs` (the inbound handler at priority 10 and the `FlowStarter`),
`src/templates.rs` (18 campaign flows), `src/api.rs` (routes), `src/lib.rs` (module, migration, jobs, link clicks).

## How a message is handled

Channels turns a delivery into an `InboundEvent` (after STOP, START and HUMAN words) and calls the inbound handlers in
priority order. Flows is first (10), then the assistant (50), then the inbox (1000). Flows:

1. Leaves the person alone when they opted out, blocked us or a teammate is handling them (automation paused).
2. A tap (`flow:<run>:<node>:<outlet>`) moves that run, if the run is theirs. The same tap twice is handled once.
3. A run waiting for their words (a question, the assistant, a message that could not go out) gets the text.
4. A comment: the comment triggers (chosen posts beat any post, stronger keyword matches win), once per person,
   the first message goes as the private reply, and a public reply is posted under the comment (rotated so the same
   words never appear twice in a row).
5. Otherwise the best trigger: ref link (20), ice breaker / menu (15), keyword (10 + 3 exact, 2 starts with,
   1 contains), story reply, story mention and live comment (5 to 9), welcome for a new person (2).
6. The default reply, at most once per quiet period per person.
7. Nothing matched: later handlers (assistant, inbox) get it.

One active run per person per flow: a new trigger replaces the old run. Runs keep the version they started on.

## Step types

`message` (text, image and card parts, up to 3 buttons: next / url / donate, up to 13 quick replies, typing, a wait
with a timeout path, an "other reply" path), `ask` (checks email, phone, ZIP, number, date, yes/no or text, retries,
saves to email / phone / zip / name or a custom field, suggestions, skip), `condition` (any audience rule, flow
variables included), `split` (weights), `delay` (seconds, or until a time on chosen days in the campaign's time zone),
`action` (add/remove tag, set field, notify team, assign, open/close conversation, subscribe/unsubscribe a sequence,
create task, webhook, goal, opt out), `ai` (the assistant with approved answers; hands to a person when missing or
unsure), `follow_gate` (Instagram follow check with a "I followed" button), `comment_reply` (public reply under the
comment that started the run), `handoff` (message, note, assign, pauses automation for 7 days, opens the
conversation, tells the team), `start_flow` (up to 5 deep), `end`.

Donate buttons become a tracked link made for that one person (`links::create`, kind `donate`, the flow's ref code,
the node and the person), so a gift is tied to the person, the step and the flow. Any URL button is tracked the same
way (kind `generic`). Opening a flow link is counted as a `click` on that step.

Every step writes `flow_events`: `start`, `enter`, `sent`, `click`, `reply`, `input_ok`, `input_bad`, `branch`,
`goal`, `handoff`, `error`, `end`. Money comes from `attributions` (`source_type = 'flow'`).

When a message cannot go out because Meta's 24-hour window is closed, the run waits on that step and carries on when
the person writes again. Someone who opts out or blocks us mid-run is taken out.

## Permissions

| Who | Can |
| --- | --- |
| Signed out | nothing (401) |
| Everyone signed in (viewer included) | list flows, read a flow, templates, problems, versions, export, numbers (counts and totals only, no people) |
| `view_inbox` (not viewers) | the runs list and one run's steps (they name people) |
| `edit_automations` (owner, admin, staff) | create, save, publish, pause, archive, duplicate, import, triggers, start, test, stop a run |

Every change is in the activity log. Live events carry ids only: `flows.flow.changed { id }`,
`flows.run.changed { id, flow_id }`. Changes need the `X-HQ-Request: 1` header like every `/api` change.

## Endpoints (all under `/api/flows`)

Errors come back as the kernel's usual `{ "error": { "code", "message" } }` with plain messages.

**`GET /api/flows?status=draft|live|paused|archived|all&q=`** (archived only when asked)

```json
{ "items": [ { "id": "flw_...", "name": "Volunteer sign-up", "status": "live", "description": "...", "folder": "Volunteers",
  "version": 2, "template_key": "volunteer", "updated_at": "...", "published_at": "...",
  "triggers": [ { "id": "ftr_...", "kind": "comment", "summary": "A comment that contains VOLUNTEER on any post", "enabled": true } ],
  "runs_7d": 41, "completion_rate": 0.732, "raised_cents": 0 } ] }
```

**`POST /api/flows`** `{ "name": "Rally RSVP", "description": "...", "folder": "Events", "refcode": "dm-rally", "graph": {...} }`
→ the flow (below). With no graph it starts with one message.

**`GET /api/flows/:id`** →

```json
{ "id": "flw_...", "name": "...", "status": "draft", "graph": { "version": 1, "start": "n1", "nodes": [...] },
  "version": 0, "draft_rev": 3, "refcode": null, "template_key": null, "unpublished_changes": true, "has_published": false,
  "triggers": [ { "id": "ftr_...", "kind": "keyword", "config": { "match": "contains", "keywords": ["rally"], "exclude": [] },
                  "channel_id": null, "enabled": true, "hits": 0, "last_hit_at": null, "summary": "A message that contains RALLY" } ],
  "problems": { "ok": true, "errors": 0, "warnings": 1, "problems": [ { "node_id": "n4", "level": "warning", "message": "..." } ] } }
```

**`PATCH /api/flows/:id`** `{ "name", "description", "folder", "refcode" }` → the flow.

**`DELETE /api/flows/:id`** → `{ "ok": true }` (drafts and archived flows; live ones must be archived first).

**`PUT /api/flows/:id/graph`** `{ "graph": {...}, "base_rev": 3 }` → `{ "draft_rev": 4, "problems": {...} }`. When someone
saved since `base_rev`: 409 "Someone else saved this flow while you were editing...". Unknown step types are refused.

**`POST /api/flows/validate`** `{ "graph": {...}, "comment_started": true }` and **`POST /api/flows/:id/validate`** →
`{ "ok": false, "errors": 2, "warnings": 0, "problems": [ { "node_id": "a", "level": "error", "message": "The button \"Go\" does not go anywhere. Connect it to a step." } ] }`.
Checks: no start, unknown or missing steps, dead ends that are not an end (warning), buttons and quick replies without a
destination, more than 3 buttons or 13 quick replies, text over Meta's limits (1000, or 640 with buttons; titles 20),
ask saving to an unknown field, a loop with no wait, words in [square brackets] left from a template, donate buttons
with no donate page set, webhook addresses that are not https, unknown teammates and flows, unreachable steps.

**`POST /api/flows/:id/publish`** `{ "note": "New words" }` → the flow (status `live`, `version` + 1). Refused with the
first error ("Fix this before publishing: ...").

**`POST /api/flows/:id/pause`**, **`/resume`**, **`/archive`** (stops everyone in it), **`/restore`** (paused if it was
published, else draft), **`/duplicate`** ("Copy of ...", a draft) → the flow.

**`GET /api/flows/:id/export`** → `{ "format": "campaign-hq-flow", "format_version": 1, "name", "description", "refcode", "template_key", "graph", "triggers": [{ "kind", "config", "enabled" }], "exported_at" }`
(no people, no numbers). **`POST /api/flows/import`** with that file → a new draft; its triggers start switched off.

**`POST /api/flows/:id/start`** `{ "contact_id": "con_..." }` → `{ "run_id": "run_..." }`. The flow must be live; people who
opted out, blocked us or are with the team are refused (422).

**`POST /api/flows/:id/test`** `{ "supporter": "sim_u1" }` or `{ "contact_id": "con_..." }` → `{ "run_id", "contact_id" }`.
Runs the saved draft (snapshotted as a negative version) for a sample supporter in the phone simulator only. Test runs
are left out of the numbers unless `?test=1`.

**`GET /api/flows/:id/stats?days=30&version=&test=`** →

```json
{ "flow_id": "flw_...", "version": 2, "days": 30, "started": 120, "completed": 88, "completion_rate": 0.733, "stopped": 4,
  "failed": 0, "in_progress": 28, "people": 117, "sent": 340, "clicked": 96, "replied": 70, "answers_saved": 61,
  "handoffs": 3, "errors": 0, "goals": [ { "name": "Volunteer sign-up", "count": 52 } ],
  "raised_cents": 125000, "gifts": 31, "donors": 27,
  "by_trigger": [ { "trigger": "comment", "started": 90, "completed": 70 } ], "events": { "sent": { "count": 340, "people": 117 } } }
```

**`GET /api/flows/:id/stats/nodes?days=30`** → `{ "flow_id", "nodes": { "n1": { "entered": 120, "people": 117, "sent": 120,
"clicked": 80, "replied": 10, "answers_saved": 0, "answers_rejected": 0, "errors": 0, "ended_here": 2,
"outlets": { "yes": 70, "no": 10 }, "raised_cents": 0, "gifts": 0 } } }`.

**`GET /api/flows/:id/runs?status=live|active|waiting|done|stopped|failed&limit=100`** (view_inbox) →
`{ "items": [ { "id", "flow_version", "contact_id", "contact_name", "contact_username", "trigger_kind", "status", "node_id", "waiting_for", "wait_until", "started_at", "ended_at", "end_reason", "test" } ] }`.

**`GET /api/flows/runs/:run_id`** (view_inbox) → the run with `flow_name` and `events: [{ id, node_id, kind, detail, at }]`.

**`POST /api/flows/runs/:run_id/stop`** → `{ "ok": true }`.

**`GET /api/flows/templates`** → `{ "items": [ { "key": "volunteer", "name", "description", "category", "goal", "needs": [], "refcode", "steps": 10, "fields": [{ "key", "label", "type" }], "triggers": [{ "kind", "config", "summary" }], "graph" } ] }`.

**`POST /api/flows/from-template`** `{ "key": "donate", "name": "Year-end ask" }` → the new draft plus `needs` and `goal`.
Custom fields the template saves to are added to the field list if missing.

**`GET /api/flows/merge-tags`** → `{ "items": [ { "tag": "{{first_name}}", "label": "first name" }, ... custom fields ], "node_types", "trigger_kinds" }`.

**`GET /api/flows/lookups`** (added for the visual builder; needs `view_inbox`, so viewers get 403) → the names the
builder's pickers need, in one call: `fields` (`key, label, type` of custom fields), `tags` (`name, tone`, up to 500),
`teammates` (`id, name, role`: no emails or phone numbers), `sequences` and `flows` (`id, name, status`, not archived),
`channels` (`id, kind, name, username, status`), `donate_ready` (whether the campaign's donate page is set) and
`campaign` (`name, candidate, candidate_first_name`). No supporter's details are in it. Tested by `builder_lookups`.

**`GET /api/flows/:id/versions`** → `{ "items": [ { "version": 2, "note", "published_at", "published_by_name", "runs": 40 } ] }`;
**`GET /api/flows/:id/versions/:v`** → `{ "graph", "triggers", "note", "published_at" }`;
**`POST /api/flows/:id/versions/:v/restore`** copies it into the draft → the flow.

**`GET /api/flows/:id/triggers`** → `{ "items": [...] }`; **`POST /api/flows/:id/triggers`** `{ "kind": "comment", "config":
{ "posts": "any", "match": "contains", "keywords": ["townhall"], "exclude": [], "once_per_person": true,
"public_replies": ["Sent! Check your DMs."] }, "channel_id": null, "enabled": true }` → the trigger;
**`PATCH /api/flows/triggers/:tid`** `{ "config", "enabled", "channel_id" }`; **`DELETE /api/flows/triggers/:tid`**.
Trigger configs: `keyword` (match, keywords, exclude), `comment` (posts, match, keywords, exclude, once_per_person,
public_replies), `story_reply` and `live_comment` (keywords), `story_mention`, `welcome`, `default_reply`
(cooldown_hours, default 12), `ref_link` (ref), `ice_breaker` (question), `menu` (title). At most 20 per flow.

`FlowStarter` (for broadcasts, sequences, the inbox): `start(state, flow_id, contact_id, why)` and
`stop_for(state, contact_id, why)`.

## Jobs

| Kind | What |
| --- | --- |
| `flows.resume` | A wait ran out (delay, message or question timeout). Key `flows.resume:<run_id>`; payload `{ run_id, node_id, until }`. Does nothing if the run moved on; re-queues itself if it ran early. Lives in the jobs table, so waits survive a restart. |
| `flows.webhook` | A webhook action: POSTs `{ event, flow_id, flow_name, run_id, node_id, contact_id, at }` (ids only) to a public https address, retried by the queue. |

## Tables and settings

Migration `flows_001_versions`: `flows_versions` (each published version and test snapshot), `flow_flows.draft_rev`,
`flows_trigger_state` (which public reply / comment reply variant went last). Uses the kernel's `flow_flows`,
`flow_triggers`, `flow_runs`, `flow_events`, `attributions`, `links`, `msg_*`.

No settings of its own. It reads the campaign's name, candidate, time zone (for "until" delays) and donate page.
The Sender adds the "replies are automated" line, so flow copy never repeats it.

## Sample data

None in `crates/demo`. Tests make their own made-up people (Sam Rivera, Priya Patel and others, the simulator's sample
supporters). The dev example mounts Channels too, so the phone simulator is a real Sender:
`HQ_PORT=4316 HQ_DEMO=1 cargo run -p hq-flows --example flows-dev`, sign in at `/dev/login?as=owner`, make a flow from
a template, publish it and comment as a sample supporter in the simulator.

## Tests

`cargo test -p hq-flows`: unit tests (graph, merge tags, payloads, answer checks, time zone waits, keyword matching,
trigger configs, the problem checker, every template) and API tests against a stand-in Sender: every step type and
trigger kind, a wait across a restart (a second server on the same data folder), opted-out and paused people never
entering, comment to DM end to end (private reply, rotated public replies, once per person, tracked links), the
24-hour window parking a run, versions and 409 conflicts, templates, donate links and money per step, permissions for
every write, hostile input, events with ids only, and the real simulator path. `node tests/e2e/flows.mjs` runs the same
journey through the dev server.

## The builder screens

The Flows list (`/automations`) and the visual builder (`/automations/flows/:id`) are built on this API; see
`docs/FLOW-BUILDER.md` and `node tests/e2e/flow-builder.mjs`.

## Not done yet

* Image parts are sent as their own message; cards go as one card (no carousels yet).
* `subscribe` / `unsubscribe` only write `seq_subscriptions`; the Sequences owner sends the steps.
* Real Meta testing (the follow check, private replies and public replies were only tested with stand-ins and the
  simulator).
* Per-flow sending caps and quiet hours are left to the Sender's rules.
