# hq-channels: Instagram, Messenger and the phone simulator

This crate connects Campaign HQ to Meta (Instagram and Facebook Messenger) and
adds a built-in phone simulator that goes through exactly the same path, so
automations can be tried without a Meta account or a public web address.

## What it does

- **Setup (Settings, Connections, Instagram and Facebook).** The founders paste
  their own Meta app's App ID and App secret (and optionally a separate
  Instagram Login app). Secrets go to `state.secrets` and are never shown again.
  The card shows the webhook callback URL, a verify token (with New token), the
  OAuth redirect URI, the data deletion and deauthorize URLs, when Meta last
  checked the webhook and the last deliveries. With no public https address it
  says so in plain words and points to the simulator.
- **Connecting accounts.** `/oauth/meta/start?kind=facebook|instagram` (owner or
  admin only) stores a one-time `state` (30 minutes) and sends the person to
  Meta; `/oauth/meta/callback` checks and deletes that state, swaps the code for
  a long-lived token, lists the Pages (and linked Instagram accounts), saves each
  as a `msg_channels` row and subscribes it to webhooks. Each token is stored as
  the secret `channel.<id>.token`. A job refreshes tokens every 12 hours.
  Each account has Test (plain checklist), Fix the subscription, Starter
  questions (ice breakers), Menu (persistent menu) and Disconnect.
- **Webhooks.** `GET /hooks/meta` answers Meta's handshake only with the right
  verify token. `POST /hooks/meta` checks `X-Hub-Signature-256` against the raw
  body with the app secret **before** parsing anything; a missing or wrong
  signature is refused with 403. Deliveries are stored once in
  `msg_webhook_events` (deduped by a hash of the body), then a job turns them
  into `InboundEvent`s: messages, quick replies, postbacks, comments, story
  replies and mentions, follows, echoes of the team's own replies. Contacts are
  upserted, their profile is fetched once, and the event goes to
  `dispatch_inbound`. If nothing handles it, the conversation opens for the team.
- **The Sender** (`sender.rs`) is the only way a message leaves. Before every
  send it checks: opted out (STOP), Meta's 24 hour rule (with a plain reason),
  the 7 day human agent window for replies a person writes, one private reply
  per comment within 7 days, the "replies are automated" disclosure on the first
  automated message, an hourly cap with backoff, a busy-post governor that
  rotates public reply wordings, and a pause when a teammate replies by hand.
  Content that a channel can't show is degraded (buttons to text links, cards to
  text plus image). Every attempt is a row in `msg_messages` with its status and
  a plain error, and `inbox.message.new` is published with ids only.
- **Data deletion.** `POST /hooks/meta/data-deletion` checks Meta's
  `signed_request`, removes the person's messages and contact links, and returns
  a confirmation code; `/legal/deletion-status?code=` shows the result.
  `POST /hooks/meta/deauthorize` marks the account disconnected.
- **Phone simulator** (`/simulator`, `sim.rs`). A pretend Instagram account with
  four made-up supporters and sample posts. Commenting, messaging, tapping quick
  replies, story replies and mentions, follow on or off, and replying as the
  campaign all go through the same ingest and Sender code. The right column
  shows every step ("An automation picked this up", "Did not send: they asked us
  to stop messaging them"). Start over wipes only the simulator's own data.

## Endpoints

All `/api` routes need a signed-in user; the permission is listed.

| Route | Permission |
| --- | --- |
| `GET /api/channels` | any signed-in user (no contact details) |
| `GET /api/channels/{id}/posts` | view inbox |
| `GET /api/channels/{id}/comments` | view inbox (per-comment delivery log) |
| `POST /api/channels/{id}/ice-breakers`, `/menu` | edit automations |
| `POST /api/channels/{id}/test`, `/subscribe`, `DELETE /api/channels/{id}` | manage connections |
| `GET/POST /api/channels/meta/setup`, `POST /api/channels/meta/verify-token` | manage connections |
| `GET /api/channels/simulator`, `/simulator/thread` | view inbox |
| `POST /api/channels/simulator/comment`, `message`, `story-reply`, `story-mention`, `follow`, `team-reply` | reply to inbox |
| `POST /api/channels/simulator/reset` | edit automations |

Public (no sign-in, each verified on its own): `GET/POST /hooks/meta`,
`POST /hooks/meta/data-deletion`, `POST /hooks/meta/deauthorize`,
`GET /oauth/meta/start` (needs a signed-in owner or admin),
`GET /oauth/meta/callback` (needs a stored state), `GET /legal/deletion-status`.

## Jobs

`channels.webhook` (turn a stored delivery into events), `channels.echo`,
`channels.send` (paced sends and retries), `channels.profile` (fetch a profile
once), `channels.refresh_tokens` (every 12 hours).

## Settings and secrets

Settings: `channels.meta.app_id`, `channels.instagram.app_id`,
`channels.meta.verify_token`, `channels.meta.verified_at`,
`channels.meta.last_webhook_at`, `channels.hourly_cap`,
`channels.busy_post_per_10min`, `channels.public_reply_wordings`,
`messaging.pause_hours`, `messaging.stop_words`, `messaging.human_words`.

Secrets: `channels.meta.app_secret`, `channels.instagram.app_secret`,
`channel.<id>.token`. None of these ever appear in replies, logs or events.

Graph API version: `v27.0` (`graph.rs`). Base URLs come from
`http::endpoint("META_GRAPH")` and `http::endpoint("IG_GRAPH")`, so tests point
them at a stand-in with `HQ_URL_META_GRAPH` / `HQ_URL_IG_GRAPH`.

## Sample data and the dev server

Sample data lives only in `examples/dev.rs` and the tests (the made-up campaign
"Jane Doe for State Senate"). `examples/dev.rs` also registers a tiny sample bot
so the simulator answers TOWNHALL / VOLUNTEER comments, "hi", quick replies and
story mentions. Run it with:

```
HQ_PORT=4314 HQ_DEMO=1 cargo run -p hq-channels --example channels-dev
```

then open `http://localhost:4314/dev/login?as=owner` and go to `/simulator`.

## Tests

- `cargo test -p hq-channels`: 10 unit tests and 10 API tests against a stand-in
  Graph server. They prove a tampered or unsigned webhook is refused before
  parsing, a message 24 hours and 1 second old is blocked with a plain reason,
  nothing is sent after STOP, a comment gets exactly one private reply, data
  deletion works, viewers and signed-out users are kept out, and ice breakers and
  the menu are written to Meta.
- `node tests/e2e/channels.mjs` (dev server on 4314): drives the simulator and
  the Meta card at 1440, 834 and 390 px, fails on console errors or failed
  requests, checks the app secret never reaches the page or the API, and that a
  viewer sees neither the simulator nor donor details. Screenshots go to
  `tests/e2e/shots/channels/`.

## Not done

- Not tested against the real Meta Graph API or a real Meta app (no Meta account
  or public address in the build environment). App Review steps are not covered.
- The Settings page `web/js/pages/settings/connection.js` belongs to another
  module; the e2e test stands in for it until it exists.
- Automations come from the flows module, which should register its inbound
  handler and send through this crate's Sender.
