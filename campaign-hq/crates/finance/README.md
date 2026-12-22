# Finance (hq-finance)

Finance is the campaign's whole money picture in plain words: money in the bank, what came in and went out, the
budget, how long the money lasts, the filing calendar, report tie-outs, and the legal limits and timers. Every page
needs the view money permission; changes need edit finance; downloads need export data; donor names need view
donors.

## What works

- **Overview** (`/finance`, `web/js/pages/finance/overview.js`): money in the bank (and how much is free above the
  safety cushion), raised and spent this month, weeks of money left, days to the election; how money in the bank is
  worked out (opening balances + ActBlue + other money in - money out) with a switch for counting ActBlue money when
  given or when paid out; money in and out by week; the forecast line to election day with the cushion; spending by
  category; the budget this month; what is coming up (next report, debts). A banner when something is urgent. Record
  menu: a payment, or money in (a check, cash or a loan).
- **Money in and out** (`/finance/ledger`): one list of every payment and every check, cash gift, loan or refund,
  with search (who, what for, check number), money in / out, category, account and date filters, sorting, totals and
  Load more. Add or open an entry in a side sheet: date, amount, in kind, who (vendor suggestions; new vendors are
  saved), what for, category, account, how it was paid, check number, reconciled, a receipt (picture or PDF), and for
  money from a person their address, employer and occupation (only for roles that may see donors). Delete with Undo.
  More tools: bring in a bank file (CSV: columns are guessed, you can change them, a dry run shows new lines,
  duplicates and lines that could not be read, then it is brought in once), repeating bills (rent, software:
  posted on their date by the hourly job or "Post due bills now"), accounts (opening balances, archive), categories
  (colour, report line, archive when used), and a spreadsheet download.
- **Budget** (`/finance/budget`): plan by category and month (1, 3, 6 or 12 months at a time), typed amounts save by
  themselves, planned / spent / left per cell and in totals, over-budget cells marked, categories with no plan
  folded away, a chart, a starter budget split by share, and copy one month into others.
- **Forecast** (`/finance/forecast`): week by week to election day: online raising at the last four weeks' pace,
  monthly donors, checks, planned events, the budget (or the recent pace without one), repeating bills and debts
  due. Money on election day, the lowest point and when. "What if" sliders (raising, spending, events, extra money)
  redraw the line at once. Debts and candidate loans: add, edit, mark paid off, remove.
- **Reports** (`/finance/reports`): the filing calendar (FEC, Connecticut and New York presets for a year, or your
  own; open / due / late / filed with a Filed button; bell reminders before each due date), the tie-out (FEC Form 3
  lines for a period and the cycle, cash at start and end checked against the books, plain-English checks such as
  "every itemized gift has an employer"), a state layout you can edit (which sources feed which line), itemized
  receipts (donors over the listing line, with their running total; view donors only) and payments (by category and
  each itemized payee, with weak purposes like "misc" flagged). Spreadsheet downloads for receipts and payments.
- **Limits and rules** (`/finance/limits`): timers to act on (missing employer or occupation, gifts over the limit,
  cash over the cash limit, 48-hour notices for late large gifts, report due dates), each with Open and Handled
  (with Undo); the giving limits table (federal preset or Connecticut / New York offices, each row marked Confirmed
  or Check this) with its source; the numbers the rules use (listing line, cash limit, safety cushion, 48-hour amount
  and window, cycle start, ActBlue fees as spending).

`GET /api/finance/summary` returns exactly `{ cash_on_hand_cents, raised_cents, other_income_cents, spent_cents,
net_cents, burn_30d_cents, runway_days, days_to_election, budget_cents, budget_used_cents, debts_cents }` for other
modules (this month for raised, spent and budget).

## Endpoints

All under `/api/finance`. "View" = view money, "Edit" = edit finance, "Export" = export data, "Donors" = view donors.

| Method and path | Who | What |
| --- | --- | --- |
| `GET /ping`, `GET /summary`, `GET /overview`, `GET /cash` | View | headline numbers, the Overview page in one reply, the cash breakdown |
| `GET /settings` / `PATCH /settings` | View / Edit | how numbers are counted (basis, cushion, listing line, cash limit, 48-hour rule, cycle start, fees) |
| `GET POST /categories`, `PATCH DELETE /categories/{id}` | View / Edit | categories (delete archives one that is used) |
| `GET POST /accounts`, `PATCH DELETE /accounts/{id}` | View / Edit | bank accounts and opening balances |
| `GET /vendors?q=`, `POST /vendors`, `PATCH /vendors/{id}` | View / Edit | payees |
| `GET POST /transactions`, `GET PATCH DELETE /transactions/{id}`, `POST /transactions/{id}/restore` | View / Edit | the ledger; filters `q, direction, category, account, from, to, sort, dir, limit, cursor` |
| `GET /transactions/export` | Export | the ledger as CSV (names of people only with Donors) |
| `GET POST /recurring`, `PATCH DELETE /recurring/{id}`, `POST /recurring/run` | View / Edit | repeating bills |
| `POST /import`, `GET /import/{id}`, `POST /import/{id}/check`, `POST /import/{id}/commit` | Edit | bank CSV import (guess, dry run, bring in once) |
| `GET PUT /budget`, `POST /budget/starter`, `POST /budget/copy` | View / Edit | the budget grid |
| `GET /forecast` | View | the week-by-week forecast |
| `GET POST /debts`, `PATCH DELETE /debts/{id}` | View / Edit | debts and candidate loans |
| `GET POST /periods`, `POST /periods/presets`, `PATCH DELETE /periods/{id}`, `POST /periods/{id}/file` | View / Edit | the filing calendar |
| `GET /reports/tieout` | View | report lines, checks and notes (`profile=fec\|state`, `period_id` or `from`/`to`) |
| `GET PUT /reports/profiles/state` | View / Edit | the state report layout |
| `GET /reports/itemized`, `GET /reports/itemized/export` | Donors (+ Export) | itemized receipts |
| `GET /reports/disbursements`, `GET /reports/disbursements/export` | View (Export) | payments; refunds to people show no name unless Donors |
| `GET PUT /limits`, `POST /limits/preset` | View / Edit | giving limits |
| `GET /alerts`, `POST /alerts/done` | View / Edit | timers to act on; donor names only with Donors |
| `GET /compliance` | View | the Compliance page: rules, checks, deadlines, the Paid for by line (full for Edit; candidate: no names; viewers: counts) |
| `GET PUT /compliance/settings`, `POST /compliance/contractors` | View / Edit | the rule set (Federal, Colorado office, other state's own figures) and the federal contractor list |
| `POST /compliance/handled` | Edit | mark an item handled with a note (or open it again) |
| `GET /compliance/letter`, `GET /compliance/letter.txt` | Edit + Donors | draft letters: best efforts, over the limit, refund, LLC |
| `GET /compliance/report`, `GET /compliance/report.fec`, `GET /compliance/report.csv?kind=` | Edit (+ Export and Donors for files) | report preview, the draft .fec (federal), TRACER-style CSVs (Colorado) |
| `POST /compliance/disclaimer/check`, `POST /compliance/schedule` | View / Edit | warn on a missing Paid for by line; put deadlines on the schedule |

Privacy and safety: viewers never get a donor's name, address, employer, occupation, email or phone (the ledger
shows "A donor", alerts carry no `who`, refunds are hidden). Every query uses placeholders. CSV cells that start
with `=`, `+`, `-`, `@` are quoted so spreadsheets don't run them. Events carry ids only (`finance.transaction.*`,
`finance.category.changed`, `finance.account.changed`, `finance.vendor.changed`, `finance.budget.changed`,
`finance.settings.changed`, ...). Every change is in the audit log. Nothing is sent outside the app.

**Jobs:** `finance.compliance` (hourly: a bell notice for each new high-risk compliance item, deadlines onto Schedule, an owner to-do 3 days before), `finance.recurring` (hourly: posts repeating bills that are due; safe to run twice) and
`finance.reminders` (hourly: bell notices before report due dates and legal timers; each sent once).

**Settings:** `finance.settings`, `finance.limits`, `finance.profile.state`, `finance.alerts_done`,
`finance.alerts_notified`, `finance.seeded_v1`. No secrets. Reads core's campaign record (election day, timezone)
and the ActBlue tables (gifts, fees, refunds, payouts).

## Run it

```
export CARGO_TARGET_DIR=$PWD/target/overnight
cargo test -p hq-finance
HQ_PORT=4313 HQ_DEMO=1 cargo run -p hq-finance --example finance-dev
# sign in: http://localhost:4313/dev/login?as=owner (also admin, staff, candidate, viewer)
node tests/e2e/finance.mjs          # FIN_QUICK=1 skips the every-page sweep at three widths
```

The example adds sample money for "Jane Doe for State Senate" (made-up vendors and donors) when the ledger is
empty: accounts, categories with report lines, about four months of payments, checks and repeating bills, a budget,
debts, a filing calendar and limits. With `HQ_DEMO=1` the shared demo seeds first and the example adds nothing.

## Not done yet

- The giving limits are a starting point from background research; rows are marked "Check this" until the
  treasurer confirms them. The 2027 to 2028 federal figure is a placeholder.
- The tie-out follows FEC Form 3 lines; it does not file anything or produce the FEC's electronic format.
- A bank line that mentions ActBlue is left out of an import (ActBlue money is already counted from ActBlue). A
  payout recorded by hand as money in would still count twice.
- Receipts are matched to entries by hand; nothing reads receipts automatically.
- No bank connection (Plaid or similar): bank files are brought in as CSV.

## Needs from others

- Demo: give the demo's own finance categories ("PAC and party gifts", "Yard signs and literature", "Software and
  tools", "Food and supplies") a `report_line` (and `system_key` where one fits: refunds, loans), or use this
  crate's category names, so the tie-out puts them on the right lines.
- Home: Home's bank number and Finance's money in the bank should be the same figure; Home can read
  `GET /api/finance/summary` (`cash_on_hand_cents`) instead of adding it up itself.
