# Campaign HQ

Campaign HQ is a private command center for one political campaign: the candidate, the two of us, a staffer and
anyone we invite. It is a website that only the team can sign in to, and it installs like an app on a PC, a Mac or a
phone. Everything stays in the campaign's own copy: nobody else's data is mixed in, and nothing is sent or posted
without a person saying yes.

It is separate from the Euclidean desktop app in the rest of this repository.

## The four pillars

1. **Fundraising, mirrored from ActBlue.** Every gift arrives within seconds (ActBlue's webhooks) and a sync every
   15 minutes catches anything missed. Donors, monthly donors, ref codes, forms, maps, goals and call time.
2. **Instagram and Facebook messages, automated like ManyChat.** One team inbox for both, visual automations
   (comment-to-DM, keywords, welcome messages, sign-ups), broadcasts and sequences, and Claude answering from the
   answers the team has approved. Drafts and anything risky wait in Approvals.
3. **The full financial picture.** Cash on hand, money in and out, budget, burn, runway to election day, reports
   and contribution limits.
4. **The schedule.** The campaign calendar, kept the same both ways as the candidate's Google Calendar, with
   briefings and requests.

Around them: Home (where things stand today, in plain words, with a **simple view** for the candidate), team chat,
tasks, approvals and the activity feed.

## Getting it running

**Recommended: hosted on Fly.io, about $4 to $6 a month.** It is always on, has a secure https address (ActBlue,
Meta and Google need one to send updates), and Fly keeps a snapshot of the data every day. Follow
[deploy/FLY.md](deploy/FLY.md); it takes about 30 minutes and Claude can do it with you.

Other ways, in [deploy/](deploy/):

| Where | Monthly cost | Good for |
| --- | --- | --- |
| [Fly.io](deploy/FLY.md) | about $4 to $6 | The real campaign (recommended) |
| [Your own small server](deploy/VPS.md) (Hetzner, DigitalOcean) | about $4 to $7 | If Fly does not suit; backups with Litestream |
| [A PC at home or the office](deploy/HOME-PC.md) with Cloudflare Tunnel | $0 plus electricity | Trying it out; the PC must stay on |
| [Docker](deploy/Dockerfile) anywhere | depends | Anyone who already runs containers |

**The programs** for Windows, macOS and Linux are built by GitHub every time Campaign HQ changes: open the repository
on GitHub, click **Actions**, open the newest **Campaign HQ** run, and download from **Artifacts** (you must be
signed in to GitHub). On Windows, unzip `campaign-hq-windows-x86_64` into a folder and double-click
**Start Campaign HQ.bat**: Campaign HQ starts and the browser opens it. On a Mac the program is not signed by Apple,
so use hosting instead unless you are comfortable with Terminal.

**The very first time** you open a new Campaign HQ, it asks you to create the owner account and fill in the campaign
basics. Do this straight after it starts: until someone does, the first person to open the address could.

**To look around first** with the made-up sample campaign (Jane Doe for State Senate), start the program with
`--demo --data demo-data`. It prints one-time sign-in links for a sample team. Never use the demo folder for the
real campaign.

**A demo for one candidate, opened with a double-click.** `--demo-owner "Name"` (or `HQ_DEMO_OWNER`, or
`HQ_BUILD_OWNER` in a build) names the person the demo is signed in as. `--demo-candidate "Name"` (or `HQ_DEMO_CANDIDATE`) makes
the sample campaign about that person instead of Jane Doe: their name everywhere, the office line "Campaign HQ demo",
no state or district, and plain sample wording wherever Jane's made-up record, positions or endorsements would be
(nothing is invented about a real person; the numbers are still sample numbers and the Sample data label stays).
`--open` is double-click mode: the sample campaign in a private folder in your app data (`%LOCALAPPDATA%\Campaign HQ
Demo` on Windows; filled the first time only), on this computer only (127.0.0.1, port 4300 or the next free one), and
the browser opens already signed in as the sample owner; opening it again while it runs opens the browser again. The
log goes to `campaign-hq.log` in that folder. A build made with `HQ_BUILD_CANDIDATE="Name"` starts in double-click
mode when opened with no arguments and uses that name; on Windows, cross-compile it with
`HQ_BUILD_CANDIDATE="Name" cargo build --release -p hq-server --target x86_64-pc-windows-gnu` (MinGW's `windres` puts
the icon and the name "Campaign HQ - Name demo" into the .exe). The plain build is unchanged.

## Setting it up on the candidate's computer (over TeamViewer)

1. On your own computer, sign in to Campaign HQ and open **Settings, People**. Invite the candidate with the role
   **Candidate** (or, if they are already listed, open the menu on their row and choose **Make a sign-in link**).
   Copy the link.
2. Connect to the candidate's computer with TeamViewer.
3. Open **Edge or Chrome** on their computer and go to the campaign's address (for example
   `https://hq.janedoeforsenate.org`).
4. Paste the link into the address bar and press Enter, then click **Sign in**. (An invite asks them to choose a
   password; type it with them, and save it in their browser or password manager.)
5. **Install it as an app:**
   - Edge: the menu (three dots), **Apps**, **Install Campaign HQ**.
   - Chrome: the install icon at the right of the address bar, or the menu, **Cast, save and share**,
     **Install page as app**.
   - Then right-click its icon on the taskbar and choose **Pin to taskbar**.
6. **Turn on the simple view:** open their menu (their name or picture) and switch on **Simple view** (also in
   Settings, Appearance). It shows only Home, Schedule, Approvals, Team chat and Call time, with larger text.
   Candidates start in it already; check it is on.
7. Allow notifications when the browser asks, so they hear about approvals waiting for them.
8. On their iPhone: open the address in Safari, sign in the same way, then Share, **Add to Home Screen**.

## Connecting the outside services

Each is a card on **Settings, Connections** (owners and admins only), with the exact steps and the addresses to copy.

**ActBlue** (Settings, Connections, ActBlue)

1. In the campaign's ActBlue dashboard, under **Admin**, open **API Credentials** and make a new credential.
2. Copy the client id and secret into the card. Campaign HQ loads the history and then syncs every 15 minutes.
3. In the card's **Webhooks** section, make the webhook password, then in ActBlue's **Integrations** tab request a
   new webhook with the address, username and password the card shows, once for each of the three kinds (new gifts,
   refunds, cancelled monthly gifts). ActBlue may take a few days to switch them on.
4. Webhooks need the https address, so do this once Campaign HQ is hosted.

**Instagram and Facebook (Meta)** (Settings, Connections, Instagram and Facebook)

1. Meta requires an app of our own that Meta has reviewed. The whole kit, ready to copy and paste, is in
   [docs/meta-app-review/](docs/meta-app-review/): what to submit, the screencast script and the legal pages.
2. A founder submits it from the verified Meta business account.
3. Put the app id and secrets in the card, copy the webhook address and token it shows into the Meta app, then
   click **Connect** and sign in with the account that manages the campaign's Page and Instagram.
4. Until the review is approved, only people listed on the Meta app can test it. The built-in phone simulator works
   without Meta at all.

**Google Calendar** (Settings, Connections, Google Calendar)

1. Follow the card's one-time setup: make the campaign's own Google sign-in (a Google Cloud project with the Google
   Calendar API turned on and an OAuth client), and paste its client id and secret into the card. The card shows the
   exact redirect address to give Google.
2. Click **Connect Google Calendar** and sign in with the Google account whose calendar the candidate uses.
3. Pick which calendars to show and where new events go. Nobody is ever invited or emailed by Campaign HQ.

**Claude** (Settings, Connections, Claude)

1. Make an API key in the campaign's own Anthropic account (console.anthropic.com, API keys) and add a card there.
2. Paste the key into the card.
3. Set the monthly budget (it starts at $40). The bell rings at 80%, and at 100% Claude stops until next month.

## What it costs each month

| What | Cost |
| --- | --- |
| Hosting on Fly.io (or a small server) | about $4 to $7 |
| A domain for the address (optional, recommended) | about $1 (about $10 to $15 a year) |
| Backups | included (Fly snapshots), or free to cents (Cloudflare R2 or Backblaze B2 with Litestream) |
| ActBlue, Meta (Instagram and Messenger) and Google Calendar connections | free |
| Claude | whatever cap you set; it starts at $40 and short replies cost a fraction of a cent each |
| **Usual total** | **about $10 to $50**, most of it the Claude cap you choose |

Prices change: check the providers' pricing pages before you sign up.

## Keeping it safe

- Only invite people the campaign trusts, with the smallest role that works (Settings, People).
- Once a week, an owner downloads a backup from **Settings, Data**. It holds donor names and addresses: keep it
  private.
- The secret key (`HQ_SECRET_KEY`, or the `secret.key` file in the data folder) unlocks the saved ActBlue, Meta,
  Google and Claude passwords. Keep a copy in the campaign's password manager.
- Never start the real campaign with `--dev` or `--demo`.

## Where things are

- [deploy/](deploy/): the hosting recipes and the Docker image.
- [docs/research/](docs/research/): the research behind each part, with sources (ActBlue data, Meta messaging rules,
  ManyChat features and reviews, compliance, Google Calendar, campaign finance and scheduling).
- [docs/meta-app-review/](docs/meta-app-review/): the kit for Meta's app review.
- [docs/UI-KIT.md](docs/UI-KIT.md): the look. [ARCHITECTURE.md](ARCHITECTURE.md): how it is built, for developers.

## For developers

```
cargo run -p hq-server -- --data ./data --port 4300      # the whole program
HQ_PORT=4300 HQ_DEMO=1 cargo run -p hq-server             # with the sample campaign and sign-in links
cargo test --workspace
docker build -f deploy/Dockerfile -t campaign-hq .         # the container image
```

Settings: `HQ_DATA`, `HQ_PORT`, `HQ_BIND`, `HQ_PUBLIC_URL`, `HQ_SECRET_KEY`, `HQ_WEB_DIR`. See `campaign-hq --help`.
