# Integrations: the tools Democratic campaigns use, and how Campaign HQ could connect to each

Research notes dated Monday 21 December 2026. Research only: nothing here is built yet. Campaign HQ already connects to
**ActBlue** (CSV API + webhooks), **Meta** (Instagram and Facebook messaging), **Google Calendar** and **Anthropic**
(see `README.md`, `docs/STATUS.md`, `docs/research/actblue-data.md`, `docs/research/meta-messaging-api.md`,
`docs/research/google-calendar.md`). This file covers everything else a campaign is likely to ask for, and ends with a
build list.

## How to read this file

| Tag | Meaning |
|---|---|
| **[VERIFIED]** | Read in full this session from the vendor's own published material: its developer docs page, or its own public source code on GitHub (named next to the fact). |
| **[VERIFIED, code]** | Read in a well-used open-source client that calls the real API (mostly [Parsons](https://github.com/move-coop/parsons), the Movement Cooperative's connector library used across progressive data teams). It proves how the API is called, not what the vendor promises. |
| **[REPORTED]** | Seen only in a search-result summary of the cited page (even an official page), or in a secondary source. Not read in full. |
| **[UNSURE]** | Our own inference or the researcher's memory. Check before building on it. |

**What could and could not be opened.** This cloud session's network blocks most vendor sites. Opened directly:
GitHub (public repositories, cloned read-only) and `developers.google.com`. **Blocked** (search summaries only):
`docs.ngpvan.com`, `developers.ngpvan.com`, `www.ngpvan.com`, **`ngpvaninterface.com`**, `docs.everyaction.com`,
`actionnetwork.org`, `daisychain.gitbook.io`, `help.anedot.com`, `learn.microsoft.com`, `prnewswire.com`. Anything we
want to rely on from those sites should be re-read on a PC (or after the session's network allows them) before code
depends on it.

**Two sources that turned out to be gold.**

1. **NGP VAN's own `van-cli`** ([github.com/NGPVAN/van-cli](https://github.com/NGPVAN/van-cli), Apache-2.0, last commit
   1 December 2026, version `0.0.1-beta.1`): NGP VAN's official, experimental TypeScript client and CLI for its API.
   Its code is the most reliable public statement of how the VAN API is called today (base URL, key format, database
   modes, endpoints, and a new user sign-in flow). It also ships an agent skill that says the authoritative API source
   is NGP VAN's private `NGPVAN/VAN` repository and that the public docs "are often incomplete or wrong".
2. **Mobilize's public API reference** ([github.com/mobilizeamerica/api](https://github.com/mobilizeamerica/api)),
   read in full.

---

## Bottom line

1. **NGP VAN is the one that matters most, and it is reachable without being a partner.** A campaign's VAN admin can
   request an API key for a named application from inside VAN (Administrative menu → API Integrations → Request an API
   Key); NGP VAN or the state party approves it [REPORTED]. With that key Campaign HQ can read and write people,
   contact history (canvass responses), activist codes, events and signups, contributions, and pull bulk changes with
   change-tracking export jobs [VERIFIED, `van-cli`]. Getting **listed** in VAN's marketplace, with prioritized security
   reviews and higher limits, is the separate **Integration Partner Program** (a signed Partnership Agreement and
   Integration Partner Addendum) [REPORTED].
2. **`ngpvaninterface.com` could not be opened or confirmed as NGP VAN's.** The name matches **NGP VAN Interface**, a
   real NGP VAN product announced 12 August 2026 (an MCP server, an open-source CLI and a Claude proof of concept, in
   closed beta) [REPORTED]. No search engine has indexed any page on that domain, so we cannot say what its
   "marketplace" lists. See [the section on it](#ngpvaninterfacecom-and-becoming-an-ngp-van-integration-partner).
3. **The second tier is easy and valuable:** Mobilize (events and RSVPs, Bearer key, published rate limits), Action
   Network (people, donations, webhooks, needs a paid partner account), OpenFEC (free key), Slack and Zoom.
4. **Texting and calling tools mostly have no public API.** Switchboard, Scale to Win, ThruText/GetThru, Hustle,
   CallHub and the call-time tools connect to VAN and ActBlue themselves. Campaign HQ should treat **VAN as the hub**:
   whatever they log there (texted, called, pledged) reaches Campaign HQ through VAN's change exports.
5. **Gmail is the trap.** Reading mail needs a **restricted** Google scope (`gmail.readonly` and every other read
   scope), and if Campaign HQ's server stores or passes on that data it must pass Google's verification **and an annual
   third-party security assessment** [VERIFIED, Google]. Sending only (`gmail.send`) is merely "sensitive". For reading
   the campaign inbox, IMAP with OAuth or a Workspace app password, or a per-campaign Google Cloud project the campaign
   owns, are the realistic routes.
6. **Voter files are not something we fetch.** Catalist and TargetSmart sell under signed licences; VAN's My Voters
   side carries the state party's voter file under the party's own rules. Campaign HQ should read voter data only
   through the campaign's own VAN key, and only what the key allows.

---

## Summary table

"Path" = the best way for Campaign HQ to connect. API = official API; Hook = the vendor pushes to us; Export = a
scheduled export file; CSV = the campaign uploads a file; Via VAN = read it from VAN after the tool syncs there.

| Tool | What it is | Public API? | Path for Campaign HQ |
|---|---|---|---|
| NGP VAN / VoteBuilder | Voter contact CRM (field) | Yes, key per app, approved in VAN | API + change exports |
| NGP 8 / EveryAction (Bonterra) | Fundraising & compliance CRM | Same API, database mode 1 | API (contributions) |
| NGP VAN Interface | NGP VAN's MCP server for AI | Closed beta | Watch; apply as a builder |
| ActBlue | Online donations | CSV API + webhooks (built) | Already built |
| ActBlue Field Tools (ex-Impactive) | Relational/volunteer app | Not public [UNSURE] | Via VAN / CSV |
| Mobilize | Events and volunteer shifts | Yes, Bearer key | API (poll) |
| Daisychain | Organizing automation | Yes, `X-API-Token` [code] | API (push actions in) |
| Action Network | Email, forms, events, donations | Yes, partners only | API + webhooks |
| Switchboard | Peer texting | Outgoing webhooks | Hook + via VAN |
| Scale to Win | Texting and calling | No public API found | Via VAN / CSV |
| ThruText / ThruTalk (GetThru) | Peer texting, dialler | Not confirmed | Via VAN / CSV |
| Spoke | Open-source peer texting | Self-hosted, own database | Self-host or CSV |
| Hustle | Peer texting | Yes, OAuth client credentials [code] | API (if they have keys) |
| CallHub | Calling and texting | Yes, API key + webhooks | API + Hook |
| Pingdex, CallTime.ai, Numero | Call-time software | No public API found | Via VAN / CSV |
| Catalist, TargetSmart | Voter data vendors | Licensed only | Via VAN; not direct |
| Google Workspace (Gmail) | Email | Yes, restricted scopes | IMAP/OAuth or campaign-owned project |
| Microsoft 365 (Outlook) | Email and calendar | Yes, Microsoft Graph | Graph (delegated) |
| Slack | Team chat | Yes | Bot token + incoming webhook |
| Zoom | Meetings | Yes | Server-to-Server OAuth |
| Mailchimp | Email newsletters | Yes, API key or OAuth | API |
| Twilio | SMS/voice infrastructure | Yes | API (needs 10DLC + Campaign Verify) |
| Anedot | Donations (used by some Dems, many GOP) | Yes, token + webhooks | Hook + API |
| OpenFEC | FEC filings | Yes, free api.data.gov key | API |
| BallotReady | Ballot/officeholder data | GraphQL API, sales-led | API (paid) |
| Ballotpedia | Elections/officeholder data | API, sales-led | API (paid) |
| WinRed | Republican donations | — | **Excluded** |

---

## 1. NGP VAN / VoteBuilder / NGP 8 / EveryAction

**What it is.** NGP VAN is the Democratic voter-contact and fundraising CRM, now part of Bonterra. "VAN"/"VoteBuilder"
is the field side (voters, canvassing, phone banks, events); "NGP 8" and "EveryAction" are the fundraising and
compliance side. One API serves all of them.

### How the API is called [VERIFIED, `van-cli` `src/client.ts`; matches Parsons `ngpvan/van_connector.py`]

- Base URL `https://api.securevan.com/v4`. A SOAP list service also exists at
  `https://api.securevan.com/Services/V3/ListService.asmx` [VERIFIED, code (Parsons)].
- **HTTP Basic auth**: username = the **application name**, password = **`<api key>|<database mode>`**.
- **Database mode** is the number after the pipe: **0 = My Voters** (the voter file), **1 = My Campaign** (the
  campaign's own contacts; also used for My Members and EveryAction). `van-cli` assumes 1 when the suffix is left out
  [VERIFIED]. Parsons maps `MyVoters → 0`, `MyCampaign / MyMembers / EveryAction → 1` [VERIFIED, code]. A key is made
  for one committee and one state, so a campaign may need more than one ("API Keys are specific to each committee and
  state") [REPORTED, Parsons docs]. A key is for one mode, so My Voters and My Campaign may need separate keys
  [REPORTED, [apis.io listing](https://apis.io/providers/bonterra-fka-everyaction/)].
- Retries on `429` and `5xx` with backoff, honouring `Retry-After` [VERIFIED, `van-cli`].
- NGP VAN warns not to email Basic headers, since the key decodes from them [REPORTED,
  [VAN FAQ](https://docs.ngpvan.com/docs/faqs)].

### How a campaign gets a key [REPORTED]

1. A VAN admin opens **Administrative menu → API Integrations → Request an API Key** and picks the integration
   (application) by name ([Texas Democrats](https://txdem.freshdesk.com/support/solutions/articles/67000462052-requesting-an-api-key),
   [Michigan Democrats](https://michigandems.freshdesk.com/support/solutions/articles/66000506635-requesting-an-api-key),
   [DFL](https://dflvan.freshdesk.com/support/solutions/articles/48001154396)).
2. The request goes to an approver (NGP VAN or the **state party**, which owns the VoteBuilder committee). Who may ask
   varies: "Only the top level user for a committee can request an API Key" in one state, a permission level in
   another. The state party may set an **expiry date** on keys (Texas, since January 2021).
3. Once approved, the admin generates the key on the API Integrations page and gives it to us.
   **Regenerating a key breaks every integration using the old one** ([GetThru](https://help.getthru.io/support/solutions/articles/44001063769)).
4. Lists only reach an integration when the saved list is shared with that integration's API user
   ([Daisychain's VAN guide](https://daisychain.gitbook.io/help/integrations/ngpvan)).

So the application ("Campaign HQ") has to exist in VAN's integration picker. Whether a new application can be added
without the partner program, and how, is **the first thing to ask NGP VAN** [UNSURE]. A developer **sandbox key** can be
requested ([Request Sandbox Key](https://docs.ngpvan.com/docs/api-key-request)) [REPORTED].

**Security review** [REPORTED, [Security Review Process](https://developers.ngpvan.com/docs/security-review-process)]:
"NGP VAN uses a tiered risk management structure to determine the level of security review an application must meet
before it can be used in production. The Platform Review is a onetime process and will 'stay' with the vendor across
their work with NGP VAN clients." Larger clients add their own **Tool review**. Voter-file data is held to a higher
standard. The tier criteria were not readable here.

**Key expiry** [REPORTED, [API Key Expirations](https://docs.ngpvan.com/reference/api-key-expirations)]: reviewers may
set an expiry date; NGP VAN recommends one for most keys; it shows on the API Integrations page or through an
"introspection" call. `van-cli` has `api-key-profiles` for this [VERIFIED]. Campaign HQ should show the expiry and warn
30 days ahead.

**Rate limits** [REPORTED, [Throttling guidelines](https://docs.ngpvan.com/docs/throttling-guidelines)]: guidelines
changed on 17 November 2025; before that the suggestion was "no more than 3 concurrent requests per API key". NGP VAN
says it is "now activating and publishing rate limits on the VAN API for integrations" [REPORTED, partner blog]. It asks
for a CSV-upload fallback when automated retries fail and for dry-run syncs before GOTV and end-of-quarter. Plan for one
request at a time per key, `429` handling, and no bulk syncs at quarter end [UNSURE on the exact number].

**Cost.** No API fee was found. VAN itself is licensed by the state party or bought from NGP VAN; partners mention
"tiered limits" [REPORTED]. [UNSURE]

### What can be read and written [VERIFIED: endpoint paths in `van-cli` `src/commands/*.ts`]

| Area | Endpoints | Read | Write |
|---|---|---|---|
| People | `GET /people/{vanId}`, `GET /people`, `/people/quickSearch`, `POST /people/findOrCreate`, `/people/create`, `POST /people/{vanId}` | yes | create, match, update |
| Contact history | `GET/POST /people/{vanId}/canvassResponses`; lookups `/canvassResponses/inputTypes`, `/resultCodes`, `/contactTypes` | yes | log a call, text, door knock with result and survey answers |
| Activist codes, survey questions | list, get | yes | applied through canvass responses |
| Notes | list, get, create, update, delete, categories | yes | yes |
| Custom fields | per-person get/set | yes | yes |
| Events, signups, locations, event types | full create/update/delete | yes | yes |
| **Contributions** | `GET /contributions/recentContributions`, `GET /contributions/{id}`, `POST /contributions`, `PUT /contributions/{id}` | yes | **yes: record a gift (e.g. from ActBlue) in NGP/EveryAction** |
| Designations | list, get | yes | no |
| Saved lists, folders | list, get | yes | no (lists are built in VAN) |
| **Export jobs** | `GET /exportJobTypes`, `POST /exportJobs` (a `savedListId`, a `webhookUrl`, survey question ids), `GET /exportJobs/{id}` | bulk CSV of a saved list | — |
| **Changed-entity exports** | `GET /changedEntityExportJobs/resources`, `/fields/{type}`, `/changeTypes/{type}`, `POST /changedEntityExportJobs` (`resourceType`, `dateChangedFrom`, `requestedFields`), `GET /changedEntityExportJobs/{id}` → `files` | everything changed since a date, per resource type the key may see | — |
| Bulk import | `/bulkImportJobs` create, upload, start, cancel, results, errors | — | bulk writes |
| Supporter groups, targets, scores, stories, targeted emails, codes | various | yes | some |

**Webhooks.** VAN has no general "something changed" webhook. Export jobs **require a `webhookUrl`**: "API consumers are
required to provide a webhook where the consumer will be notified once the job is complete. The JSON-formatted Export
Job object will be POSTed to the webhookUrl" [REPORTED, [Export Jobs](https://docs.ngpvan.com/reference/export-jobs-overview)].
Change tracking is by polling `changedEntityExportJobs` [VERIFIED].

**Best path for Campaign HQ.** Official API with a campaign-supplied key, My Campaign mode first:
- **Read in** every few hours with changed-entity exports (Contacts, contact history, contributions, event signups;
  whatever `…/resources` says the key may see), so texts and calls logged by Switchboard, GetThru, Pingdex and others
  show up on Campaign HQ's donor and volunteer pages.
- **Write out**, each behind an approval: ActBlue gifts as contributions (only if the campaign uses NGP for
  compliance and does not already run ActBlue's own NGP sync, or gifts double), Instagram/Facebook sign-ups and
  volunteer replies as people + an activist code, call-time results as canvass responses.
- **Never** write to My Voters without a separate key and the state party's say-so.

**Needed from the campaign:** a VAN admin requests a key for "Campaign HQ" (My Campaign), tells us the expiry, and
shares the saved lists we should read with the API user.

---

## ngpvaninterface.com and becoming an NGP VAN integration partner

### What the site is: not confirmed

- **It could not be opened.** `https://ngpvaninterface.com/#/marketplace` was refused by this session's network
  (proxy `403`) and does not resolve for the page reader. Because it is a single-page app (`#/marketplace`), the page
  scripts and their JSON calls would need reading even when reachable. We have **no first-hand look** at it.
- **No search engine has indexed it.** An exact search for `"ngpvaninterface.com"` returned only pages about NGP VAN's
  product called **NGP VAN Interface**, none on that domain [REPORTED].
- **The product it is named after is real and official.** NGP VAN's newsroom and PR Newswire (12 August 2026): NGP VAN
  Interface is "the most powerful Model Context Protocol (MCP) built for the Democratic and progressive movement",
  made of "an open-source Command Line Interface (CLI) that simplifies interactions with NGP VAN APIs, an MCP server
  with purpose-built authentication and permission controls for AI applications, and a proof-of-concept turnkey
  integration with Anthropic's Claude"; "currently in closed beta"; access through
  [ngpvan.com/solutions/interface](https://www.ngpvan.com/solutions/interface/) [REPORTED,
  [NGP VAN newsroom](https://www.ngpvan.com/resources/newsroom/ngp-van-launches-ngp-van-interface-bringing-agentic-ai-to-democratic-and-progressive-campaigns-ahead-of-midterm-elections/),
  [PR Newswire](https://www.prnewswire.com/news-releases/ngp-van-launches-ngp-van-interface-bringing-agentic-ai-to-democratic-and-progressive-campaigns-ahead-of-midterm-elections-302849380.html),
  [NGP VAN on X](https://x.com/NGPVAN/status/2089744196303261959)]. The open-source CLI is
  [NGPVAN/van-cli](https://github.com/NGPVAN/van-cli) [VERIFIED: in NGP VAN's GitHub organisation, reports to
  `security@ngpvan.com`, contact `sunil.sadasivan@ngpvan.com`].
- NGP VAN says it is recruiting "agencies and technology builders interested in co-developing agentic skills on top
  of Interface's capabilities", and that "several early partners are already using Interface to prototype AI-powered
  organizing and fundraising workflows" [REPORTED, same sources]. No published source describes an Interface
  "marketplace", a skills store or a listing process.

**Verdict: [UNSURE].** The domain is *probably* NGP VAN's own site for the Interface beta (the name is the product's,
and a beta portal with a marketplace of agent skills or connected apps fits the announcement), but **nothing we could
read links to it** and **`van-cli` does not mention it** (its sign-in goes to `api.securevan.com`). It could equally
be a lookalike. **How to settle it in five minutes on a normal PC:**
1. Open [ngpvan.com/solutions/interface](https://www.ngpvan.com/solutions/interface/) and see whether it links to
   `ngpvaninterface.com`.
2. Look up the domain's WHOIS / certificate owner.
3. On `ngpvaninterface.com`, click sign-in **without typing anything**: an NGP VAN site should hand off to NGP VAN's
   own sign-in (`van-cli` gets its identity-provider settings from `https://api.securevan.com/vanCli/api/v1/authConfig`).
   **Do not type VAN credentials into it until 1-3 check out.**
4. Or email the `van-cli` contact above and ask.

Once it is confirmed, read: what the marketplace lists (apps? MCP skills? partner integrations?), whether listings
link to the Integration Partner Program below, and whether it offers OAuth app registration for third parties.

### What `van-cli` shows about the direction NGP VAN is going [VERIFIED, `src/auth.ts`, `src/vanToken.ts`, `src/commands/login.ts`]

Besides API keys, `van-cli` has a **user sign-in**: OAuth 2.0 with PKCE (browser) or the device-code flow, scope
`openid profile email offline_access ngpvan.cli.bearer`, against an identity provider whose settings come from
`api.securevan.com/vanCli/api/v1/authConfig`. The CLI then trades that sign-in for a **VAN bearer token**
(`POST /vanCli/api/v1/token`) and the person picks one of their **committees** (`committeeName`, `stateId`); the bearer
token is treated as valid for 4 hours. This is NGP VAN's own client, so Campaign HQ cannot reuse it, but it means
"sign in with your VAN account" (no key from an admin) is being built. Whether third parties will get their own OAuth
clients is [UNSURE]; ask when applying.

### The Integration Partner Program [REPORTED]

- Launched August 2024 with **Pingdex** as the first strategic partner ([PR Newswire](https://prnewswire.com/news-releases/ngp-van-announces-new-partnerships-program-opening-platform-to-new-integrations-302221673.html)).
- NGP VAN's blog, ["Investing in partners building the infrastructure organizers deserve"](https://www.ngpvan.com/blog/investing-in-partners-building-the-infrastructure-organizers-deserve/):
  five principles (access, transparency, reliability, security, visibility); a **Partnership Agreement** and an
  **Integration Partner Addendum** that cover "implementation support, prioritized reviews, tiered limits, and
  marketplace benefits"; partners can "showcase integrations inside VAN so campaigns can find them"; security reviews
  "prioritized, with faster approval timelines"; you start by emailing the contact given in the post (not readable
  here). Partner directory by category: [ngpvan.com/partners](https://ngpvan.com/partners) (texting, email, advocacy,
  call time, IT).
- A developer FAQ mentions a guideline that partners at **security tier 2 or above, with 50+ active clients and adding
  clients regularly** may qualify for some listing feature. What that feature is could not be read [REPORTED, unclear,
  [FAQ](https://docs.ngpvan.com/docs/faqs)].
- **Costs:** none published [UNSURE].

### What this means for Campaign HQ: steps

1. **Now (no partnership needed):** build the VAN connector against a **sandbox key**, then use each campaign's own key
   (Section 1). This works for one campaign today if its admin can pick or add "Campaign HQ" as the application.
2. **Pass the Platform security review** at the lowest tier that fits. Campaign HQ already has a whole-app audit
   (`docs/INTEGRATION.md`); add NGP VAN's tier questionnaire answers (data stored, encryption, access, logging, breach
   process). My Campaign only (no voter file) should keep the tier low [UNSURE].
3. **Apply to the Integration Partner Program** once a few campaigns use it: the "50+ active clients" guideline means
   marketplace visibility is unlikely in year one [REPORTED].
4. **Apply to the Interface beta as a "technology builder"** in parallel: Campaign HQ already runs Claude, so
   "agentic skills" (find a donor in VAN, log a call, build a call-time list) are a natural fit. Ask for: the Interface
   developer docs, whether `ngpvaninterface.com` is theirs, OAuth clients for third parties, and the partner addendum.

---

## 2. ActBlue, ActBlue Field Tools (Impactive)

**ActBlue** is already built: CSV API (Basic auth, client UUID + secret; 4 report types; 10 creates a minute) and
webhooks (Basic auth, one per event type: donations, refunds, cancellations). Everything is in
`docs/research/actblue-data.md` [VERIFIED there]. Its webhook menu also offers "Ad Tracking", "Blue State Digital" and
"OSDI" types [REPORTED, [ActBlue webhooks guide](https://secure.actblue.com/docs/webhooks_guide/)].

**ActBlue Field Tools** (Impactive, bought by ActBlue in 2025 and renamed): a relational organizing / volunteer app.
It pulls ActBlue donors in through an ActBlue webhook (Tools → Integrations → Webhooks) and integrates with NGP VAN
[REPORTED, [ActBlue help](https://help.actblue.com/hc/en-us/setting-up-actblue-integration-impactive-help-center),
[Impactive integrations](https://www.impactive.io/solutions/integrations)]. No public API was found [UNSURE].
**Path:** via VAN (it syncs there), else a CSV export.

---

## 3. Events and organizing

### Mobilize [VERIFIED, [API reference](https://github.com/mobilizeamerica/api)]

Events, volunteer shifts and RSVPs; the most common Democratic event tool.
- `https://api.mobilize.us/v1`, JSON, cursor paging. Auth: "a key which we will provide you … passed as the token in a
  bearer auth header" (`Authorization: Bearer API_KEY`); bad keys get `403`.
- **Rate limits:** "15 requests per second for GET (read) endpoints and 5 requests per second for POST/PUT (write)
  endpoints" per IP; `429` when exceeded.
- **Read:** the organization's events (public and, with the key, private and unapproved), deleted events, people,
  **attendances** (all, or for one event), organizations, enums. **Write:** create/update/delete events, create
  attendances, affiliations, upload images; each write endpoint says "Please email support@mobilize.us to request
  access to this endpoint".
- **Webhooks:** none in the reference. Poll **List organization attendances** with `updated_since` ("Unix timestamp
  to filter by Attendances' `modified_date`") every few minutes [VERIFIED].
- Mobilize also syncs RSVPs into VAN itself (its own integration) [REPORTED,
  [Mobilize help](https://help.mobilize.us/en/articles/3547204-mobilizeamerica-van-integration-overview)].
- **Path:** official API, read-only first: events on the Schedule and RSVPs on each person's page.
  **Needed:** an API key from Mobilize support for the campaign's organization, plus the organization id.

### Daisychain

Organizing automation (texts, email, workflows) that the founders pushed NGP VAN to integrate with in 2025.
- **API exists** [VERIFIED, code ([Parsons `daisychain.py`](https://github.com/move-coop/parsons/blob/main/parsons/daisychain/daisychain.py))]:
  base `https://go.daisychain.app/api/v1/`, header `X-API-Token`; `POST people/match` (by email or phone) and an
  **action** endpoint that creates or matches a person and attaches an action with any JSON, which "can be used to
  trigger automations". Public docs for it were not found [REPORTED].
- Daisychain's own integrations: ActBlue, ControlShift, Mobilize, NGP VAN (imports VAN lists; opt-outs sync back)
  [REPORTED, [Daisychain help](https://daisychain.gitbook.io/help/integrations)].
- **Path:** API, **push** events from Campaign HQ (a DM sign-up, a pledge) as Daisychain actions so its automations
  fire. **Needed:** a Daisychain API token from the campaign's Daisychain admin.

### Action Network [REPORTED, [API docs](https://actionnetwork.org/docs), [v2](https://actionnetwork.org/docs/v2/), [webhooks](https://actionnetwork.org/docs/webhooks)]

Email, petitions, forms, events, donations; used by many progressive groups and some campaigns.
- OSDI-style HAL+JSON REST, header `OSDI-API-Token`. "Access to the API is a feature only available to paying
  partners"; the key is made on the **API & Sync** page (Start Organizing → Details); a key sees everything in its
  group or list.
- **Read/write:** people, tags, taggings, forms and submissions, events and attendances, petitions and signatures,
  **donations** (top-level collection and per person), lists, messages.
- **Webhooks:** created on the same page; fire on actions such as signatures, submissions, attendances and completed
  donations.
- **Path:** API + webhooks. **Needed:** a paid Action Network partner account and an API key.

### Bonterra (EveryAction)

Bonterra owns NGP VAN/EveryAction; the EveryAction 8 API is the same `api.securevan.com/v4` API (people, contributions,
recurring commitments) [REPORTED, [apis.io](https://apis.io/providers/bonterra-fka-everyaction/)]. Keys are requested on
EveryAction's API Integrations page [REPORTED, [Fundraise Up guide](https://fundraiseup.com/docs/everyaction/)]. Same
path as Section 1, mode 1.

---

## 4. Texting and calling

| Tool | API / webhooks | Path |
|---|---|---|
| **Switchboard** | Outgoing webhooks since June 2026: "set up a destination URL that you control to receive HTTP webhooks when certain events happen" (HTTPS POST). Its VAN link is list import + logging a canvass response (contact type `SMS_TEXT`, result `TEXTED`) on each matched VAN ID [REPORTED, [June 2026 update](https://switchboard-knowledge-base.help.usepylon.com/articles/6641452395-june-2026-product-update), [receiving webhooks](https://switchboard-knowledge-base.help.usepylon.com/articles/6470436503-receiving-webhooks), [VAN integration](https://switchboard-knowledge-base.help.usepylon.com/articles/4266328327-ngp-integration-with-switchboard)]. Event list and signing not readable. | **Hook** into Campaign HQ (replies, opt-outs), else via VAN |
| **Scale to Win** | No public API found; documents ActBlue, ActionKit and VAN integrations and webhook setups for those [REPORTED, [support](https://support.scaletowin.com/action-kit-sync-short-code-opt-ins), [ActBlue integration](https://scaletowin.freshdesk.com/support/solutions/articles/66000530955-actblue-integration)]. | Via VAN / CSV |
| **ThruText / ThruTalk (GetThru)** | Integrates by the campaign's VAN key (self-serve wizard) [REPORTED, [GetThru VAN](https://help.getthru.io/support/solutions/articles/44001063769)]. A public GetThru API is claimed by a listing site only [UNSURE]. | Via VAN / CSV |
| **Spoke** | Open source (MoveOn → transferred to StateVoices); self-hosted with Auth0 and Twilio; its own Postgres database [REPORTED, [Spoke wiki](https://github.com/MoveOnOrg/Spoke/wiki)]. | If the campaign self-hosts, read its database or CSV exports; else skip |
| **Hustle** | API exists: `https://api.hustle.com/v1/`, OAuth client-credentials (`POST oauth/token` with client id + secret, Bearer token); organizations, groups, agents, **leads** (create/update), tags, custom fields [VERIFIED, code, [Parsons `hustle.py`](https://github.com/move-coop/parsons/blob/main/parsons/hustle/hustle.py)]. How a customer gets credentials is not documented publicly [UNSURE]. | API to push leads in, if the campaign has credentials |
| **CallHub** | Public API with a key from Settings; webhooks for events like `vb.transfer`, `sb.reply`, `cc.notes`, `agent.activation`; full reference on its developer portal [REPORTED, [CallHub support](https://support.callhub.io/hc/en-us/articles/47242688288153)]. Rate limits not found. | API + Hook |
| **Twilio** (if Campaign HQ texts itself) | Standard REST + webhooks. A 527 political committee must be verified by **Campaign Verify** for the Political special use case on 10DLC (otherwise lowest throughput) [REPORTED, [Twilio docs](https://www.twilio.com/docs/messaging/compliance/a2p-10dlc/onboarding-for-government-and-non-profit-agencies)]; Campaign Verify tokens are reported as required on 10DLC, short code and toll-free from 17 Feb 2026, $95 [REPORTED, [Bandwidth](https://www.bandwidth.com/support/en/articles/16602824-campaign-verify-tokens-for-political-messaging)]. TCPA consent rules apply. | Only if Campaign HQ sends texts itself (not planned) |

---

## 5. Call time

| Tool | Finding | Path |
|---|---|---|
| **Pingdex** | First NGP VAN integration partner; syncs read-out notes, results and pledges to VAN [REPORTED, [PR Newswire](https://prnewswire.com/news-releases/ngp-van-announces-new-partnerships-program-opening-platform-to-new-integrations-302221673.html)]. No public API found. | Via VAN |
| **CallTime.ai** | Listed among ActBlue's self-serve integrations [REPORTED, [ActBlue](https://www.actblue.com/?p=9200)]. No public API found. | Via VAN / CSV |
| **Numero** | Donor database + call time; claims integration with NGP VAN, ActBlue and compliance firms [REPORTED, [numero.ai](https://numero.ai/)]. No public API found. | CSV |

Campaign HQ already has call time (lists, scripts, pledges). The value is getting pledges and results **into VAN**
(canvass responses / contributions) so these tools and Campaign HQ agree.

---

## 6. Voter and political data

- **Catalist**: a progressive data co-op; customers sign a Data Services and Licensing Agreement, pay a flat yearly
  fee per data tier; a lighter pilot for local campaigns exists [REPORTED, [catalist.us](https://catalist.us/data/),
  FEC filing]. Has an API (`https://api.catalist.us/mapi/`, OAuth client credentials from `auth.catalist.us`, matching
  via SFTP upload) [VERIFIED, code, [Parsons `catalist.py`](https://github.com/move-coop/parsons/blob/main/parsons/catalist/catalist.py)].
- **TargetSmart**: Democratic data vendor; API keys provisioned by Client Services, `x-api-key` header,
  `https://api.targetsmart.com/` [REPORTED, [docs](https://docs.targetsmart.com/developers/tsapis/authentication.html);
  VERIFIED, code (Parsons)].
- **Access rules.** Both are contract-only and the DNC/state parties have their own data-sharing rules for the voter
  file in VAN [REPORTED, [C&E](https://campaignsandelections.com/campaigntech/democratic-data-giants-set-for-courtroom-showdown/)].
  **Path:** not a Campaign HQ connector; the campaign's voter data arrives through its VAN key. Revisit only if a
  client asks for matching (append phones/emails to Instagram followers), and then only under the campaign's own
  licence.
- **OpenFEC**: free; key from [api.data.gov/signup](https://api.data.gov/signup); default 1,000 requests an hour per
  key, `DEMO_KEY` far lower, `429` when exceeded [REPORTED, [api.data.gov manual](https://api.data.gov/docs/developer-manual)].
  **Use:** filings, opponents' totals, deadlines on the Finance page. **Never** use FEC contributor lists for
  soliciting (`docs/research/compliance.md`).
- **BallotReady**: GraphQL API or data exports, sales-led pricing, free 3-week test keys [REPORTED,
  [BallotReady API](https://organizations.ballotready.org/ballotready-api)]. Use: offices, districts, opponents.
- **Ballotpedia**: [developer.ballotpedia.org](https://developer.ballotpedia.org/), `x-api-key`, 5 requests a second,
  daily quota, sales-led [REPORTED]. Same use as BallotReady; pick one.

---

## 7. Email, office and team tools

### Google Workspace (Gmail)

- **Scopes** [VERIFIED, [Gmail scopes](https://developers.google.com/workspace/gmail/api/auth/scopes)]:
  non-sensitive `gmail.labels`; sensitive `gmail.send`; **restricted** `https://mail.google.com/`, `gmail.readonly`,
  `gmail.compose`, `gmail.insert`, `gmail.modify`, `gmail.metadata`, `gmail.settings.*`. "If you store restricted scope
  data on servers (or transmit), then you must go through a security assessment."
- **Restricted-scope verification** ends with an annual assessment by a Google-approved third party (CASA) [REPORTED,
  [restricted scope verification](https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification),
  [security assessment](https://support.google.com/cloud/answer/13465431)]. Cost is paid to the assessor [UNSURE on
  amount].
- **Testing mode**: unverified apps show the warning screen, are capped at **100 users**, and refresh tokens expire
  after **7 days** while the app is in Testing [REPORTED, Google forum advisors and the production-readiness overview].
- **Alternatives:** Workspace accounts lost password sign-in for IMAP on 1 May 2025; use **IMAP with OAuth**, or an
  **app password** where Google still allows it [REPORTED, [Google admin](https://support.google.com/a/answer/6260879),
  [transition guide](https://knowledge.workspace.google.com/admin/sync/transition-from-less-secure-apps-to-oauth)].
  IMAP via OAuth still uses the restricted `https://mail.google.com/` scope [UNSURE]. **An internal app** (an OAuth
  client in the campaign's own Google Workspace, user type "Internal") avoids verification for that domain's users
  [UNSURE; check Google's verification-exceptions page].
- **Path:** (a) **send-only** (`gmail.send`, sensitive) for approved emails; (b) for reading, a Google Cloud project
  **owned by the campaign's Workspace** set to Internal, or IMAP + app password, set up through a guided screen; (c) only
  if Campaign HQ becomes a multi-campaign product, budget for CASA.

### Microsoft 365 / Outlook (Graph)

Delegated `Mail.Read` does not need admin consent; application `Mail.Read` (all mailboxes) and application `Mail.Send`
do [REPORTED, [graphpermissions](https://graphpermissions.merill.net/permission/Mail.Read.md)]. Many tenants turn off
user consent, so an admin may have to approve anyway [UNSURE]. Graph has change-notification subscriptions for mail and
calendar [UNSURE, from memory]. **Path:** delegated OAuth (`Mail.Read`, `Mail.Send`, `Calendars.ReadWrite`); calendar
sync like the Google one. Lower priority: most campaigns we work with use Google.

### Slack

Bot token (OAuth install) for posting and reading; incoming webhooks for one-way alerts. Since 29 May 2025, **new
non-Marketplace apps** get `conversations.history` at 1 request a minute and 15 messages per call; internal
customer-built apps are not affected [REPORTED, [Slack changelog](https://docs.slack.dev/changelog/2025/05/29/rate-limit-changes-for-non-marketplace-apps)].
**Path:** the campaign creates its own Slack app (internal) or uses an incoming webhook: post new big gifts, approvals
waiting, daily summary. Do not mirror Slack history.

### Zoom

Server-to-Server OAuth app made by the account admin (account id, client id, secret; one-hour tokens from the account
credentials grant) [REPORTED, [Zoom docs](https://developers.zoom.us/docs/internal-apps/create/)]. **Path:** create
meetings for Schedule events and add the link; read registrants for town halls.

### Mailchimp

API key per account, ending in a data-centre suffix (`-us6`) that sets the host; OAuth 2 for apps acting on other
people's accounts [REPORTED, [Mailchimp](https://mailchimp.com/developer/marketing/api-concepts/authentication/api-keys)];
base `https://<dc>.api.mailchimp.com/3.0/` [VERIFIED, code (Parsons)]. **Path:** API: sync donors/volunteers to an
audience with tags, read campaign stats.

---

## 8. Other donation platforms

- **Anedot**: donations, used by some Democrats and many Republicans. Webhooks for Action Page submissions, donations
  and commitments; donation payload has gross/net, fees, fund, product, `fees_paid_by_donor`; API token under
  Login and Security; a developer site with API reference, webhook management API and sandbox is listed by a third
  party [REPORTED, [Anedot webhooks](https://help.anedot.com/knowledge/webhooks), [apitracker](https://apitracker.io/a/anedot)].
  **Path:** Hook + API, mapped into the same gift mirror as ActBlue. Build only on request.
- **WinRed**: Republican. **Excluded.**

---

## 9. Prioritized build list (top 10 by value × feasibility)

| # | Connector | Why | Feasibility | What we need from the campaign |
|---|---|---|---|---|
| 1 | **NGP VAN / NGP 8: read** (people, contact history, contributions, event signups via changed-entity exports) | The campaign's system of record; shows every text, call and gift other tools log | High: documented API, NGP VAN's own client to copy | A VAN API key for "Campaign HQ" (My Campaign mode) from your VAN admin, its expiry date, and the saved lists to share with the API user. We need a sandbox key first (we request it). |
| 2 | **NGP VAN: write** (DM sign-ups as people + activist code, call-time results as canvass responses, optionally ActBlue gifts as contributions) | Ends double entry; Campaign HQ's inbox and call time feed VAN | High; every write behind an approval | Same key with write permission; which activist codes, survey questions and result codes to use; whether ActBlue already syncs to NGP (to avoid duplicate gifts) |
| 3 | **Mobilize** | Events and RSVPs on the Schedule and person pages | High: public reference, clear limits | Mobilize API key (email support@mobilize.us) and organization id |
| 4 | **Gmail send + read (campaign-owned)** | Finance and scheduling email in one place | Medium: restricted scopes | A Google Workspace admin to create an Internal OAuth client (we guide them), or an app password for IMAP |
| 5 | **Slack** | Alerts where the team already talks | High | Install the Campaign HQ Slack app or paste an incoming-webhook URL |
| 6 | **OpenFEC** (federal races) / state filings | Opponent totals, deadlines, our report tie-out | High, free | Nothing (our api.data.gov key) plus the committee and opponent FEC ids |
| 7 | **Daisychain** | Push sign-ups and pledges in to trigger its automations | Medium: API used in Parsons, public docs thin | A Daisychain API token from your Daisychain admin |
| 8 | **Action Network** | People, donations and events for campaigns using it | Medium: partner-only | A paid Action Network partner account and an API key from API & Sync |
| 9 | **Zoom** | Meeting links on events; town-hall registrants | High | Zoom admin creates a Server-to-Server OAuth app (we guide) |
| 10 | **Switchboard webhooks / CallHub API** | Texting replies and opt-outs in the inbox | Medium: event list unconfirmed | Switchboard admin adds our webhook URL; or CallHub API key |

Next tier: Mailchimp, Microsoft 365, Anedot, BallotReady or Ballotpedia, Hustle. Not as connectors: Catalist,
TargetSmart, Scale to Win, GetThru, Pingdex, CallTime.ai, Numero, Field Tools, Spoke (reach them through VAN or CSV).

**Two asks to send NGP VAN now** (for the founders): (1) a developer sandbox key and how to register "Campaign HQ" as
an application campaigns can pick; (2) whether `ngpvaninterface.com` is theirs, how to join the Interface beta as a
technology builder, and the Integration Partner Addendum's requirements and costs.

## Open questions to check on a normal PC

1. `ngpvaninterface.com`: owner, what `#/marketplace` lists, how listing works (steps above).
2. NGP VAN docs pages blocked here: security review tiers, current rate limits (post-Nov 2025), export job types for
   contributions and contact history, changed-entity resource names.
3. Mobilize: how long key requests take, and whether write access is granted to campaigns.
4. Switchboard webhook event names and signing.
5. Google: confirm the Internal-app exception for restricted Gmail scopes and the current CASA cost.
6. Action Network: donation webhook payload.

## Addendum (Dec 21, read at source on docs.ngpvan.com) [VERIFIED]

- **Sandbox key (us, the developer):** request one with the form at https://docs.ngpvan.com/docs/api-key-request. New developers get a Tier 1 sandbox key (send data in, no export) unless they ask for more; spec the endpoints first and apply at the tier they need (https://docs.ngpvan.com/docs/security-review-process). The sandbox holds fake data only.
- **Tiers that matter for Campaign HQ (My Campaign):** People, Canvass Responses, Events, Email, Activist Codes = Tier 1; Contributions, Commitments, Disbursements, Custom Fields, Designations = Tier 2; Changed Entities = Tier 4. Two reviews: NGP VAN's one-time Platform Review, then each client's own review.
- **Production key (the campaign):** the client requests it inside VAN under **API Integrations → Request an API Key**, picks our app if listed or uses "Submit a Support Request" and names Campaign HQ; the vendor can't request it for them. It gets the same permissions as our sandbox key (https://docs.ngpvan.com/docs/key-generation-and-usage). Users should add the key themselves inside the app; never in client-side JS, email or repos.
- **Cost:** no cost to use supported endpoints for existing clients (https://docs.ngpvan.com/docs/limitations-and-warnings).
- **Middleware warning:** connectors that move mission-critical data between VAN and other systems are only approved for single-client custom integrations, never for vendor integrations or voter-file environments. Campaign HQ must be a direct integration (its own app reading/writing for its own client), not a pass-through to other tools.
- **The VAN dropdown is not a marketplace:** apps get listed after Tier 2+, 50+ active clients and steady new clients (https://docs.ngpvan.com/docs/faqs).
- **Throttle:** about 5 requests/second, synchronous; findOrCreate 2/second.
