# hq-ai: Claude inside Campaign HQ, careful and on a budget

The AI module. It connects the campaign's own Anthropic account and uses Claude for four things, always with a person
in charge and never past the monthly budget:

1. **Replies to supporters' DMs from approved answers only** (off until someone switches it on). When no approved
   answer covers a question, the assistant says so plainly, hands the conversation to the team and keeps the question
   so someone can write an answer.
2. **Drafts a person checks**: broadcasts, "Suggest a reply" in the inbox, an approved answer for a question nobody
   answered, and a flow from a plain description (returned as a flow graph).
3. **The candidate's weekly summary**, written from numbers the app counts itself.
4. **The `Ai` service** other modules call (`state.services.ai()`), with the same budget and usage records.

## How it is careful

- **Budget before every call.** `ai.monthly_budget_cents` (default 4000 = $40) is checked before each call; at or over
  it the call is refused with a plain 429 ("This month's AI budget is used up...") and nothing is sent to Anthropic.
  The bell rings for owners and admins at 80% and at 100% (once each a month). One call already under way can take
  spending a little past the limit; the next one is refused.
- **Usage and cost from Anthropic's own token counts.** Every call, good or failed, is a row in `ai_usage` (feature,
  model, input, output, cache read and cache write tokens, cost in micro-dollars, who, which contact, error).
  Prices live in one place, `src/prices.rs` (Anthropic list prices as of 2026-11-03: Haiku 5.5 $0.10 / $0.50 per
  million tokens in / out, $0.50 / $2.50 over 100K prompt tokens; Sonnet 5.5 $2 / $10; Opus 5.5 $4 / $20; cache writes
  1.25x input, cache reads 0.1x input). A model not in the table is charged at the highest rate, to be safe.
- **Prompt caching.** The approved answers go in the system prompt marked `cache_control: ephemeral`, ordered the same
  way every time, so repeat questions read them from the cache (about a tenth of the price).
- **Grounding checked in code, not just asked for.** The DM reply comes back as structured JSON (`known`,
  `wants_human`, `answer`, `used`). `answers::check_reply` refuses it (and hands off) when it is not known, when it
  cites no approved answer or an unknown one, when it contains a number, link or time that is in none of the answers
  it used, or when it asks for money and none of those answers does.
- **"Are you a bot?"** always gets a fixed, honest reply written in code (no AI), as `docs/research/compliance.md`
  asks. The automated-message disclosure itself is added by the Sender.
- **Quiet when a person is involved.** Opted-out, blocked and paused conversations are never answered, and a hand-off
  pauses automation on that conversation for `messaging.pause_hours`. At most `ai.dm_daily_limit` (12) replies a day
  to one person.
- **The weekly summary never invents.** The numbers are counted by SQL; Claude only rewords them, and its text is used
  only if every number in it is one of the counted ones. Otherwise (or without a key) the plain summary written in
  code is used.
- **Nothing is sent or posted by drafts.** Drafts come back as text for a person to edit and send.

## Endpoints (all under `/api/ai`, signed in; changes need the `X-HQ-Request: 1` header)

| Method and path | Permission | What it does |
| --- | --- | --- |
| `GET /status` | anyone signed in | `{ ready, model, budget_cents, spent_cents, month, connected, over_budget }` |
| `GET /settings` | manage_connections | key saved (hint only), models, budget, this month's spend, last test, DM limit, prices |
| `PATCH /settings` | manage_connections | `fast_model`, `smart_model`, `budget_cents`, `dm_daily_limit`, `weekly_summary` |
| `PUT /key` | manage_connections | `{ key, test? }`: checks the key with a tiny call, then saves it in secrets |
| `DELETE /key` | manage_connections | removes the key |
| `POST /test` | manage_connections | a tiny call with the saved key |
| `POST /dm-replies` | edit_automations | `{ on }`: the DM replies switch (needs a key and at least one answer switched on) |
| `GET /usage?days=` | manage_connections | cost per day per feature (micro-dollars), totals, by feature, the latest 12 calls |
| `GET /answers?q=&tag=&state=on\|off` | view_inbox | approved answers, tags with counts, totals |
| `POST /answers` | edit_automations | `{ title, body, tags, enabled, gap_id? }` (`gap_id` marks that question answered) |
| `GET/PATCH/DELETE /answers/{id}` | view_inbox / edit_automations | one answer |
| `GET /gaps?status=open\|resolved\|all` | view_inbox | questions the assistant could not answer, with who asked |
| `POST /gaps/{id}/dismiss` | edit_automations | set a question aside |
| `POST /ask` | use_ai + view_inbox | `{ question }`: "Ask as a supporter": the reply, the outcome and the answers used. Sends nothing, records no question |
| `POST /draft` | use_ai + per kind | `{ kind, prompt, context }` gives `{ text }`: `broadcast` (edit_automations), `reply` (reply_inbox, `context.contact_id`), `answer` (edit_automations, `context.gap_id` or `context.question`; also returns `title`), `flow` (edit_automations; also returns `graph`) |
| `GET /summary`, `POST /summary` | use_ai | the latest weekly summary; write it now |

Events (ids only): `ai.usage.added`, `ai.answer.changed`, `ai.answers.used`, `ai.gap.new`, `ai.gap.changed`,
`ai.handoff`, `ai.settings.changed`, `ai.summary.changed`; plus `inbox.conversation.changed` on a hand-off.
Audit lines for key changes, settings, the DM switch, answers, set-aside questions and summaries.

## Jobs and services

- `ai.weekly` every hour: on Monday from 8 a.m. campaign time, once a week, writes the summary and rings the
  candidate's bell. `ai.summary.now` writes it on demand.
- Start hook: `services.set_ai(ClaudeAi)` and `services.add_inbound(50, DmAssistant)` (handles text messages and story
  replies; returns false and lets later handlers run whenever it does not answer).

## Settings and secrets

Secret `ai.anthropic_key` (never returned, logged or put in events; the settings page shows "ends in 1234").
Settings: `ai.fast_model` (default `claude-haiku-5-5`), `ai.smart_model` (`claude-sonnet-5-5`),
`ai.monthly_budget_cents` (4000), `ai.dm_replies` (false), `ai.dm_daily_limit` (12), `ai.weekly_summary` (true),
plus kept state `ai.key_hint`, `ai.last_test`, `ai.budget_notice`, `ai.summary`.

Calls go to `http::endpoint("ANTHROPIC_API", "https://api.anthropic.com")/v1/messages` with `anthropic-version:
2026-10-21`, through the app's own HTTP client (the workspace takes no new dependencies, so the Rust SDK is not used).
Sonnet 5.5 and Opus 5.5 calls send `fallbacks: "default"` with the `server-side-fallback-2026-07-01` beta, so a refusal
by the model's safety checks is retried on a fallback model by Anthropic; a refusal that still comes back hands off.

## Pages

- `web/js/pages/automations/answers.js` (`/automations/answers`): the DM replies switch with what it does, approved
  answers (search, tags, on/off, editor sheet, "Have Claude draft it"), questions not answered yet ("Write an answer",
  "Set aside", a link to the conversation), "Ask as a supporter" and the weekly summary.
- `web/js/pages/settings/connections/ai.js` (`/settings/connections/ai`, `embedded` supported): key with Save and test,
  models with their prices, budget with the 80% / 100% rules, the daily limit, the summary switch, and what it cost by
  day and feature.
- `web/css/pages/ai.css` (prefix `ai-`).

## Sample data and the dev server

`HQ_PORT=4320 HQ_DEMO=1 cargo run -p hq-ai --example ai-dev` serves the module with the stand-in Anthropic server
(`src/standin.rs`) at `/dev-anthropic`. With `HQ_DEMO=1` it adds made-up data for "Jane Doe for State Senate": a dev key,
six approved answers, two questions from made-up supporters, 30 days of usage and a summary. `POST /dev-ai/sample-question`
(dev only) adds another made-up question. The stand-in accepts any key starting `sk-ant-` (`sk-ant-bad...` is refused,
`sk-ant-busy...` gets "overloaded"), answers from the closest approved answer word for word, and has test triggers
`INVENT` and `ASKMONEY` that must be caught.

## Tests

- `cargo test -p hq-ai`: unit tests (prices, request body, error wording, grounding checks, facts, prompt escaping,
  flow graph, summary check, stand-in) and API tests: sign-in and permissions for every role, the key (format, refusal,
  never echoed or stored in plain text, a bad replacement keeps the good key), answers CRUD and filters (with SQL-looking
  search text), answers only from approved answers, out-of-scope questions handed off and kept, bot question, DM replies
  end to end with a stand-in sender (off by default, opted-out, paused), the budget stop (429, nothing sent, bells at 80%
  and 100%), usage and costs with cache reads, drafts and the flow graph, the weekly summary, plain errors.
- `node tests/e2e/ai.mjs` with the dev server running: both pages at 1440, 834 and 390 px with no console errors or
  failed requests, every main action, live updates, and what viewers, the candidate and staff cannot reach.

## Not done

- No real Anthropic call was made from here (no key in the build session); everything ran against the stand-in.
- Price for cache reads on Haiku 5.5 is taken as 0.1x input like the other models (the table had no separate figure).
- The flow `ai` node and the inbox's "Suggest a reply" button belong to the flows and inbox modules; they call
  `services.ai()` and `POST /api/ai/draft`.
- The weekly summary is shown on this page; putting it on Home is the Home module's choice (`GET /api/ai/summary`).
