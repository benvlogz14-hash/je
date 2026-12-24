# Home (hq-home)

Home is the first page everyone sees: where the campaign stands today, in plain words. This crate also answers the
search sheet (Ctrl+K or the search button) and the bell, and the front end has the welcome tour at `/welcome`.

## What works

- **Home** (`/`, `web/js/pages/home/home.js`): a greeting by time of day, raised this month with a sparkline and the
  change on the same days last month, the active goal as a ring with what is left and the pace needed each day,
  donors, average gift, monthly recurring and money in the bank, raised per day for 7 / 30 / 90 days with the
  goal's daily pace as a dotted line, where the money came from (ref codes, click one to open it in Fundraising)
  and by channel, the latest gifts, Needs you (approvals with a working Approve and a Look closer sheet,
  unassigned conversations, tasks due), Today's schedule with the next event, the inbox in numbers with the share
  answered by automation, and what the team did. It reloads by itself on gift, message, approval, task and
  schedule events, and a new gift shows a short note.
- **The candidate's simple view**: fewer, larger things: the money, the goal, Needs you and today.
- **Search**: `GET /api/home/search?q=` finds people in the inbox, donors (only for roles that may see donors),
  events (private ones only for owner, admin and candidate), flows, tasks and pages, grouped. The shell's search
  sheet shows them above its own page list (`setShellSearch`, set up in `web/js/pages/home/shell-hooks.js`).
- **The bell**: the alerts list with unread dots, mark one read by opening it, Mark all as read, and a live count
  (`setShellBell`, refreshed on `notify.new` and after a reconnect).
- **Welcome tour** (`/welcome`, `web/js/pages/welcome/welcome.js`): a laptop and a phone stay in place while four
  steps scroll past (money, inbox, an automation, the schedule); the screens inside change beneath a glass layer.
  Step text rises in with CSS scroll-driven animations (`animation-timeline: view()` / `scroll()`) where the
  browser has them; an IntersectionObserver picks the screen everywhere. Reduced motion keeps it still. It ends
  with buttons into the app (only the ones the person may open). The figures on the tour's screens are made up
  and say so in the code; nothing there reads the campaign's records.

## Endpoints

| Method and path | Who | What |
| --- | --- | --- |
| `GET /api/home/overview` | anyone signed in (view money) | everything Home draws, in one reply |
| `GET /api/home/search?q=` | anyone signed in | grouped results; each group only for roles that may see it |
| `GET /api/home/bell?limit=` | anyone signed in | `{ items, unread }`, newest first, their own alerts only |
| `POST /api/home/bell/read` | anyone signed in | `{ ids }` marks those alerts read (max 200) |
| `POST /api/home/bell/read-all` | anyone signed in | marks every alert read |
| `POST /api/home/approvals/{id}/decide` | approve permission | `{ decision: approve \| decline, note? }` through core's approvals |

Privacy: donor names (first name and last initial), donor ids and emails are only sent to roles with the view
donors permission; everyone else sees "A donor". Private events show as "Private time" with no place unless the
person is an owner, admin or the candidate. All SQL uses placeholders; search text has `%`, `_` and `\` escaped.

No jobs. Settings read: the campaign record (name, candidate, office, election day, goal) and
`campaign.sample_data` (hides the "no gifts yet" note while sample data is on).

## Run it

```
export CARGO_TARGET_DIR=$PWD/target/overnight
HQ_PORT=4321 HQ_DEMO=1 cargo run -p hq-home --example home-dev
# sign in: http://localhost:4321/dev/login?as=owner (also admin, staff, candidate, viewer)
node tests/e2e/home.mjs
```

The example adds its own sample data (`examples/sample/`: about 120 days of gifts from invented donors at
example.com, a quarter goal, a bank account, messages, flows, today's events, approvals, tasks and alerts) and
`POST /api/homesample/gift { amount_cents }` (owner or admin) to watch a gift arrive live with an alert.

## Where the money numbers come from

"Raised", gifts and donors are the shared definition in `hq_fundraising::raised` (ActBlue plus checks, cash and other
gifts in the Finance ledger, less refunds; see the Fundraising README). Money in the bank is
`hq_finance::common::cash_at`, so it always equals Finance's own number.

## Not done yet

- Setting or editing a goal from Home (Fundraising owns goals; Home links there).
- Search results carry their group in the subtitle; the kit's search sheet has no group headers.
- The bell and search hooks are installed when the Home page code first loads. Landing straight on another page
  leaves the shell's default bell until Home has been opened once (see needs below).

## Needs from others

- Shell / main.js: import `installShellHooks` from `/js/pages/home/shell-hooks.js` at start so the bell and
  search work from whatever page someone opens first.
- Kit: icon buttons in a card's corner open their hover hint past the right edge and widen the page at phone
  width; Home works around it in its own CSS.
