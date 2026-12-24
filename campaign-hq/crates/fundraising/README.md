# Fundraising (hq-fundraising)

Everything about the money raised: how much came in and from where, who gave, monthly donors, donate pages and
their tests, a map, goals with the pace needed, the contribution limits to watch, tracked donate links with QR codes,
and call time (lists of people to call, a calling screen, promises and whether they were kept).

It only **reads** the Finance ledger and the ActBlue copy (`ab_contributions`, `ab_lineitems`, `ab_donors`, `ab_recurring`, `ab_refunds`),
which the ActBlue module keeps up to date. Its own tables are `fr_refcodes`, `fr_refcode_costs`, `fr_goals`,
`fr_call_sheets`, `fr_call_items`, `fr_pledges` (in core's migrations) and `fr_call_sessions` (this crate's migration
`fundraising_001_call_sessions`). Short links use `hq_core::links`.

## What "raised" means

One definition, in `src/raised.rs`, used by Home, Analytics, the Fundraising overview and every goal: ActBlue gifts plus
the gifts in the Finance ledger (checks, cash, PAC, party, the candidate's own gifts: report lines 11a to 11d), less
refunds. A refund comes off on the day it is paid back, as in Finance. Loans, transfers and
interest are not counted. A typed ActBlue payout is counted only until the ActBlue gifts themselves are here. Donated
goods are shown apart. Days are the campaign's own. Gifts and donors leave out gifts wholly
given back, and one person who gave by check and on ActBlue counts once (Finance's name and ZIP match). Link
tags, donate pages, the map and goals limited to a link tag or page are ActBlue only.

## Screens

| Page | File | Who |
| --- | --- | --- |
| `/fundraising` Overview: totals, raised over time (split by link tag, monthly, new or not), latest gifts, goals, patterns, rules to watch | `web/js/pages/fundraising/overview.js` | everyone (viewer sees no names) |
| `/fundraising/refcodes` every link tag, names, costs, return per $1; `?build=1` the link builder with QR codes | `refcodes.js` | everyone; editing needs `edit_fundraising` |
| `/fundraising/donors` search, filters, sort, CSV for `export_data` | `donors.js` | not viewer |
| `/fundraising/donors/:id` one donor: gifts, monthly, limits, calls and promises, team notes and tags | `donor.js` | not viewer |
| `/fundraising/recurring` monthly donors, new vs cancelled, income | `recurring.js` | not viewer (the page); the totals API is open to everyone without names |
| `/fundraising/forms` donate pages and A/B tests | `forms.js` | everyone |
| `/fundraising/map` money by state and ZIP | `map.js` | everyone |
| `/fundraising/calltime` call lists, follow-ups, promises | `calltime.js` | `use_call_time` |
| `/fundraising/calltime/:id` the calling screen | `calltime-detail.js` | `use_call_time` |

Shared bits are in `shared.js`; styles in `web/css/pages/fundraising.css` (`fr-` prefix, loaded with `useCss`). Every
page reloads live on `actblue.*` and `fundraising.*` events.

## API (`/api/fundraising/...`)

Every route needs a signed-in person; non-GET requests also need the `X-HQ-Request: 1` header (core).

| Route | Permission |
| --- | --- |
| `GET summary, series, latest, map, patterns, forms, recurring, compliance` | `view_money` (names and donor ids only with `view_donors`; a viewer gets "A donor") |
| `GET refcodes, refcodes/{code}, refcodes/{code}/costs, link-forms, links, links/{id}/qr.svg, links/{id}/qr.png, qr.svg, qr.png` | `view_money` |
| `PATCH refcodes/{code}`, `POST refcodes/{code}/costs`, `DELETE refcodes/costs/{id}`, `POST links/build`, `POST links` | `edit_fundraising` |
| `GET goals, goals/active` | `view_money` |
| `POST goals`, `PATCH/DELETE goals/{id}` | `edit_fundraising` |
| `GET donors, donors/tags, donors/{id}, donors/{id}/summary` | `view_donors` |
| `PATCH donors/{id}` (tags, notes, do not contact) | `edit_fundraising` (the team's own notes; nothing goes to ActBlue) |
| `GET donors.csv` | `export_data` (cells starting with `= + - @` are prefixed so spreadsheets don't run them) |
| `GET calltime, calltime/suggest, calltime/sheets, calltime/sheets/{id}, calltime/pledges` | `use_call_time` |
| `POST calltime/sheets, calltime/sheets/{id}/items, calltime/sheets/{id}/clock, calltime/items/{id}/outcome`, `PATCH calltime/sheets/{id}, calltime/items/{id}, calltime/pledges/{id}`, `DELETE calltime/items/{id}` | `use_call_time` |
| `DELETE calltime/sheets/{id}` | `edit_fundraising`, or the person who made the list |

Filters, sort and search are checked against fixed lists and passed to SQLite as parameters; sort names map to known
columns only. Lists are capped at 200 a page with a cursor.

## Call time rules

- Suggested lists: `lapsed` (gave before, nothing lately), `top` (gave most), `lapsed_monthly` (stopped a monthly
  gift), `open_pledges` (promised, not given yet), `can_give_more` (most room under the limit). Do-not-contact donors
  are never added.
- The ask is their largest gift rounded up to a usual amount, capped at what they can still give.
- The clock: Start / Stop on the calling screen. Recording a call with no clock running starts one that began 3 minutes
  before; a clock with no call for 10 minutes closes itself at its last call. Raised per hour = money that arrived from
  promises made on calls, divided by clock hours.
- A promise is marked kept when that donor gives at least the promised amount after promising (checked whenever call
  time is opened and every 10 minutes by the `fundraising.match_pledges` job; `fundraising.close_idle_clocks` runs
  every 5 minutes); the person who made the list gets a notice.

## Limits

`finance.limits` (a setting owned by the Finance module) is read leniently: `per_election_cents` (or
`individual_cents`, `individual_limit_cents`, `limit_cents`), `itemize_cents` (or `itemization_cents`,
`itemize_over_cents`), optional `cycle_start` (`YYYY-MM-DD`) and `label`. Until it is set, the federal 2025-26 limits
are used ($3,500 per person per election, reported by name over $200) and the page says so.

## Try it

```sh
export CARGO_TARGET_DIR=$PWD/target/overnight
HQ_PORT=4312 HQ_DEMO=1 cargo run -p hq-fundraising --example fundraising-dev   # in campaign-hq/
# then open http://localhost:4312/dev/login?as=owner (or admin, staff, candidate, viewer)
cargo test -p hq-fundraising
node tests/e2e/fundraising.mjs        # needs the dev server; HQ_E2E_URL changes the address, HQ_E2E_QUICK=1 skips the width sweep
```

With `HQ_DEMO=1` the dev server fills a fresh data folder with the shared sample campaign and, if no ActBlue data is
there yet, made-up gifts from `tests/common/sample.rs` (260 donors with made-up names, `example.org` emails and
555 numbers, one over the limit, one close, a few missing employer details, monthly donors, an A/B test, link tag
names, costs and two goals). Nothing in it is a real person.
