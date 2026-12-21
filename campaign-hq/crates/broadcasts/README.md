# hq-broadcasts: broadcasts, sequences and automation insights

Sends one message (or one flow) to many supporters, sends a few messages that follow one another, and adds up how
the automations are doing. Pages: `/automations/broadcasts` (and `/automations/broadcasts/:id`),
`/automations/sequences`, `/automations/insights` (files in `web/js/pages/automations/`, styles in
`web/css/pages/broadcasts.css`).

Files: `src/broadcasts.rs` (list, edit, audience preview, send, approve, cancel, copy, recipients), `src/send.rs`
(the jobs that send), `src/sequences.rs`, `src/insights.rs`, `src/util.rs` (people, merge tags, tracked links, the
24 hour window check), `src/lib.rs` (module, migration, routes).

## Broadcasts

A broadcast is a message (`Content`: text and up to 3 buttons; `{{donate}}` becomes the person's own tracked ActBlue
link) or a live flow, sent to an audience (an `audience::RuleSet`: tags, where they came from, gifts, dates, can be
messaged now, opted out...) on one account or all of them, now or at a time.

- **Audience preview** (`POST /api/broadcasts/audience/preview`): how many match, how many can be messaged now and,
  for the rest, why not (opted out, outside Meta's 24 hour window, blocked us, automation paused), with a few names of
  each. The composer shows it live.
- **A yes first**: with `automations.broadcast_approval` on (the default) Send makes an approval through
  `hq_core::approvals` (kind `broadcast`, with the preview and the message). The candidate or an admin approves or
  declines on the broadcast's page or in the approvals list; approving schedules it, declining sends it back to draft
  with the note. Only owners and admins change the setting.
- **Sending** (`broadcasts.start`, then `broadcasts.batch`): the audience is listed into `bc_recipients` once, then
  sent `broadcasts.batch_size` (20) at a time. Each person is checked again just before (opt-out, window, blocked,
  paused); people who cannot get it are recorded with the reason and never sent. Only messages that go out count
  toward the pace (`broadcasts.per_minute`, 60). Stop cancels the rest. A notification says when it is done.
- **Numbers** per broadcast: audience, sent, could not be sent (with reasons), failed, delivered, read, clicked,
  replied, raised and gifts (from links and refcodes). `broadcasts.stats` refreshes recent ones every 10 minutes.

## Sequences

Steps sent after a wait (hours or days after the step before) and, optionally, at a set time of day in the campaign's
time zone. A step is a message or a live flow. People are added from the sequence's People drawer, from their page
(`/api/broadcasts/sequences/for-contact/{id}` lists theirs) or by a flow action. `sequences.tick` (every minute) sends
due steps only inside the 24 hour window; outside it the step is skipped and the reason recorded in
`bc_seq_deliveries`. Opting out takes a person out of every sequence. A paused sequence sends nothing.

## Insights

`GET /api/broadcasts/insights?days=` or `?from=&to=`: messages in and out (automatic vs team), the share answered
automatically, median first reply time, new people per day and by source, flows (runs, completion), a step funnel for
one flow, growth tools (hits, taps, runs, raised), broadcasts, money by source and refcode (only with money access),
and opt-outs per day.

## Endpoints (all need sign-in; reading needs the inbox, changing needs automations or broadcasts access)

| | |
|---|---|
| `GET/POST /api/broadcasts` | list (with counts per status) / make a draft |
| `GET/PATCH/DELETE /api/broadcasts/{id}` | detail with numbers and the approval / edit a draft / delete one not sent |
| `POST /api/broadcasts/{id}/send` `{ when? }` | send now, at a time, or ask for a yes |
| `POST /api/broadcasts/{id}/decide` `{ decision, note }` | approve or decline (candidate, admin, owner) |
| `POST /api/broadcasts/{id}/cancel`, `/duplicate` | stop / make a copy |
| `GET /api/broadcasts/{id}/recipients?status&cursor` | each person, result and reason (gifts only with donor access) |
| `POST /api/broadcasts/audience/preview` | who gets it and who cannot, and why |
| `GET/PATCH /api/broadcasts/settings` | `broadcast_approval`, `per_minute` |
| `GET/POST /api/broadcasts/sequences`, `GET/PATCH/DELETE .../{id}` | sequences (archived when people have been in it) |
| `GET .../{id}/subscribers`, `POST .../{id}/subscribe` / `unsubscribe` `{ contact_id }` | people in it |
| `GET /api/broadcasts/sequences/for-contact/{contact_id}` | a person's sequences |
| `GET /api/broadcasts/insights` | the insights page |

Settings: `automations.broadcast_approval` (true), `broadcasts.batch_size` (20), `broadcasts.per_minute` (60).
Events (ids only): `broadcasts.broadcast.changed`, `broadcasts.sequence.changed`.

## Running it

    export CARGO_TARGET_DIR=$PWD/target/overnight
    cargo test -p hq-broadcasts
    HQ_PORT=4317 HQ_DEMO=1 cargo run -p hq-broadcasts --example broadcasts-dev    # channels, inbox, flows, growth too
    node tests/e2e/broadcasts.mjs

## Not done yet

- A broadcast's flow step and a sequence step can start a flow; a flow action that adds a person to a sequence needs
  the Flows engine to call `sequences::subscribe_contact`.
- The person page (Inbox) should show `for-contact` and the add / take out buttons.
- Messages are text with buttons; pictures and cards in the composer are not built.
