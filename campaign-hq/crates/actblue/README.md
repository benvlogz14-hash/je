# hq-actblue: every gift into Campaign HQ, kept current

The campaign's ActBlue data, copied into Campaign HQ and kept up to date. Fundraising, Finance, Home and the Inbox read
the tables this module fills (`ab_contributions`, `ab_donors`, `ab_recurring`, `ab_forms`); nobody else writes them.

Facts about ActBlue (column headers, the CSV API, webhook payloads) come from `docs/research/actblue-data.md`. Nothing
here depends on a field that file marks unverified: such fields are kept when present and never required.

## Three ways in, one ingest

| Path | How it works | Code |
| --- | --- | --- |
| File upload | A person downloads a contributions, refunds or cancelled-recurring file from the ActBlue dashboard and drops it on the ActBlue data page. The header is recognised (`csvfile::parse`, the real 101-column contribution export, the cancellation export, Report Builder files, re-saves from a spreadsheet program), a preview shows the first rows and what each column became, then job `actblue.import.csv` imports it with progress over live events. | `csvfile.rs`, `jobs.rs` |
| CSV API | An admin pastes the API client id and secret on the ActBlue card (kept with `state.secrets`, never shown again; a Test button checks them). Job `actblue.sync` runs every 15 minutes: it asks for paid and refunded contributions (and cancellations) for a window overlapping the last sync, waits for the file, downloads it and ingests it. A 429 pauses for 10 minutes; revoked credentials stop the sync with a plain message. **Load history** (job `actblue.backfill`) walks back from a chosen start date in month-sized windows. | `api.rs`, `jobs.rs` |
| Webhooks | `POST /hooks/actblue` (or `/hooks/actblue/contributions`, `/refunds`, `/cancellations`, one address per ActBlue Default webhook type). HTTP basic auth is checked before the body is read; the card makes the username and a random password (stored only as a keyed fingerprint, shown once). Each delivery is stored in `ab_webhook_events` and answered 200 at once; job `actblue.webhook.process` turns it into gifts, refunds or a cancelled pledge. | `webhook.rs`, `routes.rs` |

Every path produces `model::Record`s and calls `ingest::ingest` inside one transaction:

- idempotent by line item id (upsert); the same gift through all three paths is one row (tested);
- a CSV is ActBlue's record of truth: once a CSV has confirmed a gift, a later webhook only fills blanks;
- a refund sets `status = 'refunded'`, `refunded_at` and `refund_cents`, and an older "paid" copy never undoes it;
- donors are matched by lower-cased email, else first name, last name and ZIP (a donor first seen without an email takes
  it later); totals are net of refunds, with first, last and largest gift, ref codes and recurring;
- `ab_recurring` is recomputed from its charges (keyed by receipt id) and cancellations mark it cancelled or lapsed;
- `ab_forms` records every form; `local_date` is the gift's day in the campaign zone;
- `links::attribute` is called for every new gift (and any gift with a `refcode2`).

After the transaction (`run.rs`): `actblue.contribution.new` (ids only) for each new gift, an audit line per import, and a
bell notice for gifts at or above `actblue.big_gift_cents` (default $500; viewers never get these).

## Endpoints

Mounted at `/api/actblue`. The data page needs `edit_fundraising` (staff, admins, owners); the connection needs
`manage_connections` (owners, admins). Viewers and the candidate get 403 everywhere here.

| Route | What |
| --- | --- |
| `GET /status` | each path's state, totals, running imports, the alert threshold |
| `GET /imports?kind=csv_upload\|csv_api\|backfill&limit&cursor` | import history with new, updated, unchanged and skipped counts |
| `GET /imports/{id}`, `GET /imports/{id}/skipped.csv` | one import with skip reasons; the skipped rows as a download (cells guarded against spreadsheet formulas) |
| `POST /imports/{id}/stop` | stop a running import |
| `POST /uploads/preview` `{ file_id }`, `POST /uploads/import` `{ file_id }` | preview and import a file uploaded through `POST /api/files` (purpose `import`, only the uploader's own) |
| `POST /sync`, `POST /backfill` `{ from }` | Sync now; Load history |
| `GET /webhooks`, `POST /webhooks/{id}/retry` | latest deliveries; try a failed one again |
| `GET /check` | data check: gifts without a ref code, possible duplicate donors, refunds this month |
| `GET /connection` | the card (never a secret) |
| `POST /connection/api` `{ client_id, client_secret }`, `DELETE /connection/api`, `POST /connection/api/test` | connect, disconnect, test |
| `POST /connection/webhook`, `DELETE /connection/webhook` | make a new webhook password (shown once), turn webhooks off |
| `PATCH /settings` `{ big_gift_cents, auto_sync }` | alert threshold; pause or resume the 15-minute sync |

Public: `POST /hooks/actblue[/{kind}]` (basic auth, 1 MB limit).

Events: `actblue.contribution.new`, `actblue.contribution.updated`, `actblue.import.changed`, `actblue.import.progress`,
`actblue.status.changed`, `actblue.webhook.received`, `actblue.webhook.processed`, `actblue.connection.changed` (ids and
numbers only).

## Settings and secrets

- Secrets: `actblue.api_client_id`, `actblue.api_client_secret`, `actblue.webhook_password_hash`.
- Settings: `actblue.big_gift_cents` (50000), `actblue.auto_sync` (true), `actblue.connection` (what the card shows, no
  secrets), the sync state, `actblue.poll_ms` and `actblue.backfill_gap_ms` (dev and tests only).
- `http::endpoint("ACTBLUE_API", "https://secure.actblue.com")`: `HQ_URL_ACTBLUE_API` points it at a stand-in.

## Migration

`actblue_001_ingest` adds a few columns the core schema lacks (`csv_seen_at`, `recurring_amount_cents`, import progress
and counts, webhook results) and `ab_import_skips` (one row per skipped line with its reason).

## Pages

- `web/js/pages/fundraising/data.js`: `/fundraising/data`.
- `web/js/pages/settings/connections/actblue.js`: the ActBlue card under Settings, Connections.
- `web/css/pages/actblue.css` (prefix `ab-`).

## Running and testing

```bash
export CARGO_TARGET_DIR=$PWD/target/overnight
cargo test -p hq-actblue                                            # unit + API tests
HQ_PORT=4311 HQ_DEMO=1 cargo run -p hq-actblue --example actblue-dev   # then http://localhost:4311/dev/login?as=owner
node tests/e2e/actblue.mjs                                         # against a fresh dev server; HQ_E2E_URL overrides
```

The dev example mounts a stand-in for the CSV API at `/dev-actblue` (its client id and secret are printed) and a known
webhook sign-in, so Connect, Test, Sync now, Load history and webhooks all work offline. Start the e2e script against a
fresh dev server: it makes a new webhook password, after which the printed one no longer works.

## Convincing sample data

What `HQ_DEMO=1` fills in through the real paths (made-up people only, surnames like "Samplesson" and "Fictiv"):
about 120 days of gifts for "Jane Doe for State Senate", busier at each month's end and in the last two weeks; mostly
$5 to $100 with a few $250 gifts and the odd $1,000; some monthly recurring pledges with charges and cancellations;
ref codes for each channel (`ig_bio`, `ig_story_dec`, `fb_ad_1`, `em_dec_push`, `sms_gotv`, `qr_townhall`,
`dm_flow_welcome`) and some gifts with none, so the data check has something to show; Connecticut ZIPs; a few refunds;
the older history arriving as an uploaded file (with two rows that have to be skipped, to show the reasons), the last two
weeks through the stand-in CSV API, and the last two days as webhook deliveries.

## Not done

- Live ActBlue has not been called: everything is tested against the stand-in and payloads written from the research.
  Items in the research file's verification checklist (who can create API credentials, the zone the date range is cut
  in, whether one request may span more than six months) still need a founder's ActBlue login.
- Disbursements are kept per gift but there is no payouts view; donor merge (for the possible duplicates) is left to the
  Fundraising module's donor pages.
