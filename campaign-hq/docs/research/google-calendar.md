# Google Calendar two-way sync: developer reference

Written 2026-12-20 for the Campaign HQ engine (Rust, axum, SQLite). Scope: a two-way sync between the campaign schedule in our app and the candidate's own Google Calendar, using only Google's official OAuth 2.0 and Calendar API v3.

## How to read the tags (and what could not be checked)

| Tag | Meaning in this file |
|---|---|
| **[VERIFIED]** | Read this session on a primary source: Google's live Calendar API discovery document (revision `20261216`), Google's OpenID discovery document, live responses from Google's own endpoints, or source code and docs in Google-owned GitHub repositories. The source is linked next to the claim. |
| **[REPORTED]** | A web-search summary that quoted Google's page, or a secondary source. The page itself was not opened. |
| **[UNSURE]** | From the author's memory of Google's documentation or common practice. Not confirmed this session. A "confirm at" link says where to check. |

**Read this before trusting the tags.** In this session `developers.google.com` and `support.google.com` could not be opened (they are outside the session's allowed network), and the shared web-search budget ran out after four searches. So:

- Everything about **API calls, parameters, field names, scopes per method and OAuth endpoints** (sections 2, 4, most of 5) is VERIFIED against machine-readable Google sources and is safe to code from.
- Everything about **consent-screen policy, verification, quota numbers, channel lifetimes and other calendar apps' refresh timing** (sections 3, parts of 5, 6, 7) is REPORTED or UNSURE. The rules are stated as best known, each with the page to confirm on. Budget one hour for a founder or engineer to open those pages and tick them off (checklist in "Open questions").
- Links marked † were recalled, not opened or seen in search results this session. They follow Google's current URL pattern but could have moved.
- Text in double quotes is copied from the linked source. Quotation marks inside a quoted passage are shown as single quotes. JSON and HTTP examples use real field and parameter names with made-up values, unless a line says the response was observed live.

---

## Bottom line

1. **Use two narrow scopes, not full calendar access.** `calendar.events.owned` (read and write events on calendars she owns) plus `calendar.calendarlist.readonly` (list her calendars for a picker) cover every call we need: `calendarList.list`, `events.list/get/instances/insert/patch/update/delete/watch`, `channels.stop`, `colors.get`. [VERIFIED per-method scope lists, [discovery][D]] With `calendarId=primary` the first scope alone is enough.
2. **Never connect the candidate while the Google project is in "Testing".** In Testing, an External app's refresh token expires after 7 days, so she would have to reconnect every week. [VERIFIED in Google's Node client README, [NODEREADME]] [REPORTED from Google's OAuth page, [OAUTH2]] Publish the app to "In production" (personal Gmail) or make it "Internal" (Google Workspace) before she connects.
3. **For a five-person campaign, Google verification is probably not required, but she will see a one-time "Google hasn't verified this app" warning** unless we verify, use a Workspace Internal app, or restrict ourselves to non-sensitive scopes. [UNSURE, section 3] Plan to walk her through that screen on a call.
4. **Always send `sendUpdates=none` and never write `attendees`.** The live API definition says the default for `sendUpdates` is `externalOnly`, not "none". [VERIFIED, [discovery][D]] With no attendees on our events there is nobody to email.
5. **Sync with sync tokens.** One full `events.list` (optionally with `timeMin`), keep `nextSyncToken`, then call again with only `syncToken`. Deleted events come back as `status: "cancelled"`. HTTP 410 means throw the token away and do a full sync. `syncToken` cannot be combined with `timeMin`, `timeMax`, `orderBy`, `q`, `updatedMin`, `iCalUID` or the extended-property filters. [VERIFIED, [discovery][D]; Google samples [JAVASYNC], [GAS]]
6. **Make writes idempotent and loop-free with three things Google gives us:** a client-chosen event `id` (our UUID as 32 lowercase hex characters is a valid id), `extendedProperties.private` to store our own id, and `etag` with `If-Match` (HTTP 412 when the event changed underneath us). [VERIFIED, [discovery][D], [JAVACOND]]
7. **Push notifications are a hint, not a feed.** `events.watch` posts header-only messages to an HTTPS webhook; channels expire and must be re-created. Keep an incremental poll every 10 minutes as the safety net (144 cheap calls a day per calendar). [VERIFIED headers and channel fields, [JAVAHDR], [discovery][D]] [UNSURE on lifetimes and quota numbers]
8. **A dead refresh token shows up as `invalid_grant` from the token endpoint, not as a Calendar API error.** Treat it as "disconnected": stop syncing, keep all data, show a Reconnect button, and run a full resync after she reconnects. [VERIFIED error name in Google's auth library, [NODEAUTH]]
9. **Privacy decision for the founders:** mirroring her whole primary calendar puts doctor's appointments and family events in front of the team. Default to a calendar she picks (ideally a dedicated "Campaign" calendar) and offer "busy only" for the rest. (Design recommendation, section 8.)
10. **The no-project fallbacks are one-way and slow.** Her "secret address in iCal format" gives HQ a read-only copy; our own `.ics` feed gives phones a read-only copy of HQ. Neither replaces two-way sync. [UNSURE on refresh timing, section 7]

---

## 1. What is new since most tutorials were written

All from the live discovery document, revision `20261216`. [VERIFIED, [discovery][D]]

| Change | Why it matters to us |
|---|---|
| 18 OAuth scopes, including granular ones such as `calendar.events.owned`, `calendar.events.owned.readonly`, `calendar.calendarlist.readonly`, `calendar.app.created`, `calendar.events.freebusy` | We can ask for far less than `auth/calendar`. |
| `sendUpdates` is documented as "The default is externalOnly" on insert, patch, update, delete, move | Old tutorials say the default is no email. Pass it explicitly every time. |
| On `events.insert`, the value `none` carries a warning: "Using the value none can have significant adverse effects, including events not syncing to external calendars or events being lost altogether for some users." | Applies to events with guests. We do not add guests (section 4.14). |
| Event labels: `eventLabelId` on events, `labelProperties.eventLabels` on calendars, request parameter `eventLabelVersion` (0 or 1). With version 1, "the colorId field is ignored". | `colorId` still works at the default version 0. Use `colorId` in v1 of our sync. |
| Access role `writerWithoutPrivateAccess` | Handle it as "can write, cannot see private events". |
| Event types `birthday`, `focusTime`, `fromGmail`, `outOfOffice`, `workingLocation` next to `default` | Only `default` events are normal, editable events. |
| "Data owner" of a calendar (`dataOwner`, `calendars.transferOwnership`); Google says not to create calendars with a service account | Create any secondary calendar as the candidate, through her OAuth grant. |

---

## 2. OAuth 2.0 for our server-side web app

### 2.1 Endpoints

| Purpose | URL | Source |
|---|---|---|
| Authorization | `https://accounts.google.com/o/oauth2/v2/auth` | [VERIFIED, [OpenID discovery][OIDC]] |
| Token (code exchange and refresh) | `https://oauth2.googleapis.com/token` | [VERIFIED, [OIDC]] |
| Revocation | `https://oauth2.googleapis.com/revoke` | [VERIFIED, [OIDC]] |
| Token info (debugging only) | `https://oauth2.googleapis.com/tokeninfo` | [VERIFIED, [NODEAUTH]] |
| Calendar API base | `https://www.googleapis.com/calendar/v3/` | [VERIFIED, [discovery][D]] |

Also in Google's OpenID discovery document [VERIFIED, [OIDC]]:

- `code_challenge_methods_supported`: `plain`, `S256` (PKCE is supported).
- `token_endpoint_auth_methods_supported`: `client_secret_post`, `client_secret_basic`.
- `grant_types_supported` includes `authorization_code` and `refresh_token`.
- `authorization_response_iss_parameter_supported`: `true` (the redirect back carries `iss`; check it equals `https://accounts.google.com`).

### 2.2 Step 1: send her to Google

Exact URL for our recommended setup (line breaks added for reading; the string was generated with real percent-encoding, and the `code_challenge` shown is the RFC 7636 test vector for the verifier `dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk`, recomputed locally):

```
https://accounts.google.com/o/oauth2/v2/auth
  ?client_id=123456789012-abcdefghijklmnopqrstuvwxyz012345.apps.googleusercontent.com
  &redirect_uri=https%3A%2F%2Fhq.example.org%2Foauth%2Fgoogle%2Fcallback
  &response_type=code
  &scope=https%3A%2F%2Fwww.googleapis.com%2Fauth%2Fcalendar.calendarlist.readonly%20https%3A%2F%2Fwww.googleapis.com%2Fauth%2Fcalendar.events.owned
  &access_type=offline
  &prompt=consent
  &include_granted_scopes=true
  &state=kq3J0mEo1mXv8a9R2tq0Qd5Zc1sN7uYb
  &code_challenge=E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM
  &code_challenge_method=S256
```

| Parameter | Value for us | What Google says | Tag |
|---|---|---|---|
| `client_id` | From the Cloud console | Required. | [VERIFIED, [PHPWEB], [NODEAUTH]] |
| `redirect_uri` | `https://<our domain>/oauth/google/callback` | Required. "The value must exactly match one of the authorized redirect URIs ... the `http` or `https` scheme, case, and trailing slash ('/') must all match." Mismatch gives `redirect_uri_mismatch`. | [VERIFIED, [PHPWEB]] |
| `response_type` | `code` | Google's own library always sends `code` for this flow. | [VERIFIED, [NODEAUTH]] |
| `scope` | Space-delimited list | Required. "These values inform the consent screen that Google displays to the user." | [VERIFIED, [PHPWEB]] |
| `access_type` | `offline` | Recommended. Values `online` (default) and `offline`. Offline "instructs the Google authorization server to return a refresh token and an access token the first time that your application exchanges an authorization code for tokens." | [VERIFIED, [PHPWEB], [NODEAUTH]] |
| `prompt` | `consent` | Optional. Space-delimited, case-sensitive. Values `none`, `consent`, `select_account`. Without it "the user will be prompted only the first time your app requests access." | [VERIFIED, [PHPWEB], [NODEAUTH]] |
| `include_granted_scopes` | `true` | Optional. Incremental authorization: the new token "will also cover any scopes to which the user previously granted the application access." | [VERIFIED, [PHPWEB]] |
| `state` | Random, single-use, bound to her session | Recommended. Returned unchanged; use it against cross-site request forgery. | [VERIFIED, [PHPWEB]] |
| `code_challenge`, `code_challenge_method` | Base64url(SHA-256(verifier)) without padding, and `S256` | Both marked "Recommended" in Google's library. The method must be `S256` or `plain`, and falls back to `plain` when a challenge is sent without it, so always send `S256`. Verifier characters: `A-Z a-z 0-9 - . _ ~`. | [VERIFIED in Google's auth library, [NODEAUTH]; support confirmed by [OIDC]] |
| `login_hint` | Her address, if we know it | Optional. Prefills the account. | [VERIFIED, [PHPWEB]] |
| `hd` | A Workspace domain, optional | UI hint only. "Don't rely on this UI optimization to control who can access your app." | [VERIFIED, [NODEAUTH]] |

Why `prompt=consent`: "The `refresh_token` is only returned on the first authorization." [VERIFIED, [NODEREADME]] If she has connected before (or we lost the token), a plain request returns no refresh token. Send `prompt=consent` on every Connect and Reconnect so we always get one.

Whether Google's live "web server applications" page lists the PKCE parameters is [UNSURE]: one search of that page found no mention ([WEBSERVER]). The parameters are documented in Google's own library and advertised by the authorization server, and they are harmless to send. Our client is confidential, so `client_secret` is still required at the token endpoint whether or not we use PKCE.

### 2.3 Step 2: the callback

Google redirects to our `redirect_uri` with either `?error=access_denied` (she cancelled) or `?code=...` plus our `state`. [VERIFIED, [PHPWEB]]

Do, in this order:

1. Compare `state` with the value stored in her session. Reject on mismatch.
2. If an `iss` parameter is present, require `https://accounts.google.com`. [VERIFIED that Google advertises it, [OIDC]]
3. Exchange the code server-side, then redirect her to a clean URL. Google's guide: "we recommend that the server first handle the request, then redirect to another URL that doesn't include the response parameters." [VERIFIED, [PHPWEB]]

### 2.4 Step 3: exchange the code

Form fields exactly as Google's own library sends them. [VERIFIED, [NODEAUTH]]

```
POST https://oauth2.googleapis.com/token
Content-Type: application/x-www-form-urlencoded

client_id=123456789012-abc...apps.googleusercontent.com
&client_secret=<secret>
&code=<code from the callback>
&code_verifier=dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk
&grant_type=authorization_code
&redirect_uri=https%3A%2F%2Fhq.example.org%2Foauth%2Fgoogle%2Fcallback
```

Response (values illustrative; field names and meanings VERIFIED in [NODECRED]):

```json
{
  "access_token": "ya29.a0Ad52N3...",
  "expires_in": 3599,
  "refresh_token": "1//0gLx...",
  "scope": "https://www.googleapis.com/auth/calendar.calendarlist.readonly https://www.googleapis.com/auth/calendar.events.owned",
  "token_type": "Bearer"
}
```

- `refresh_token`: "only present if the access_type parameter was set to offline". [VERIFIED, [NODECRED]]
- `expires_in`: "The remaining lifetime of the access token in seconds." Read it; do not hard-code an hour. [VERIFIED field, [NODECRED]] The usual value is about 3600. [UNSURE]
- `scope`: "The scopes of access granted by the access_token", space-delimited. **Check it.** Google can show a checkbox per scope and she may leave one unticked (section 3.7). If a scope we need is missing, show a plain "Please tick both boxes" screen and send her back with `prompt=consent`.
- A wrong client id or secret returns HTTP 401 `{"error": "invalid_client", "error_description": "The OAuth client was not found."}`. [VERIFIED, live call to the token endpoint with a made-up client, 2026-12-20]

### 2.5 Refreshing

[VERIFIED request shape, [NODEAUTH]]

```
POST https://oauth2.googleapis.com/token
Content-Type: application/x-www-form-urlencoded

client_id=...&client_secret=...&refresh_token=1%2F%2F0gLx...&grant_type=refresh_token
```

The response has a new `access_token`, `expires_in`, `scope`, `token_type`. Normally there is no new `refresh_token`; if one ever appears, store it. [UNSURE; confirm at [WEBSERVER]]

Engine rules:

- Refresh when under 5 minutes remain, behind a per-connection lock so two tasks never refresh at once.
- If the Calendar API answers 401 (section 6.2), refresh once and retry once.
- If the token endpoint answers `invalid_grant`, the grant is dead. Do not retry. Go to "needs reconnect" (section 8.6).

### 2.6 Revoking (Disconnect button)

```
POST https://oauth2.googleapis.com/revoke?token=<refresh token>
Content-Type: application/x-www-form-urlencoded
```

Google's library sends a POST with the token as the `token` parameter. [VERIFIED, [NODEAUTH]] A made-up token returns HTTP 400 `{"error": "invalid_token"}`; treat that as "already revoked". [VERIFIED, live call, 2026-12-20] "Following a successful revocation response, it might take some time before the revocation has full effect." [VERIFIED, [PHPWEB]] Revoking a combined (incremental) authorization revokes all of its scopes at once. [VERIFIED, [PHPWEB]]

Order on Disconnect: stop the push channel (`channels.stop` needs a working token), then revoke, then delete our stored tokens. She can also revoke from her own Google Account page (`https://myaccount.google.com/permissions`, linked from [NODEREADME]); we find out through `invalid_grant`.

### 2.7 Token lifetimes and why refresh tokens stop working

| Thing | Lifetime | Tag |
|---|---|---|
| Access token | `expires_in` seconds, about one hour | [VERIFIED field, [NODECRED]]; typical value [UNSURE] |
| Refresh token, app "In production" or "Internal" | No fixed expiry; ends on the events below | [REPORTED, [OAUTH2]] |
| Refresh token, External app in "Testing" | 7 days | [VERIFIED, [NODEREADME]] [REPORTED, [OAUTH2]] |
| Sync token | Unspecified; server answers 410 when it is no longer valid | [VERIFIED, [discovery][D]] |
| Push channel | Until the `expiration` in the watch response | [VERIFIED field, [discovery][D]]; maximum [UNSURE] |

Reasons a refresh token stops working, as listed by Google:

- "The user has revoked your app's access." [VERIFIED, [NODEREADME]]
- "The refresh token has not been used for 6 months." [VERIFIED, [NODEREADME]]
- "The user changed passwords and the refresh token contains Gmail scopes." (Not our case: we ask for no Gmail scopes.) [VERIFIED, [NODEREADME]]
- "The user account has exceeded a max number of live refresh tokens." [VERIFIED, [NODEREADME]] The current page is reported to say "a limit of 100 refresh tokens per Google Account per OAuth 2.0 client ID", and that when the limit is reached "creating a new refresh token automatically invalidates the oldest refresh token without warning"; a localized copy still says 50. [REPORTED, [OAUTH2]] Consequence: keep one refresh token per connection and do not run the consent flow on every login.
- "The application has a status of 'Testing' and the consent screen is configured for an external user type, causing the token to expire in 7 days." [VERIFIED, [NODEREADME]] The current page adds the exception "unless the only OAuth scopes requested are a subset of name, email address, and user profile". [REPORTED, [OAUTH2]]
- The user granted time-based access and it expired; or a Workspace admin's session-control policy applies. [REPORTED, [OAUTH2]]
- One reported community answer: a refresh token issued while the app was in Testing keeps its 7-day limit after the app is published, so get a fresh token after publishing. [REPORTED, community thread found by search; treat as likely]

### 2.8 Scopes

All 18 scopes and their consent-screen wording are from the live API definition. [VERIFIED, [discovery][D]] Each full scope string is `https://www.googleapis.com/auth/` plus the short name below.

The **class** column is what decides whether verification applies. It could not be read from Google's scope page this session ([AUTHPAGE]). It is the author's recollection, except where marked. **Confirm it in one minute:** in the Google Cloud console, add the scopes on the consent screen's data-access page; the console sorts them under "non-sensitive", "sensitive" and "restricted".

| Short name | Consent text shown to her | Class |
|---|---|---|
| `calendar.app.created` | Make secondary Google calendars, and see, create, change, and delete events on them | non-sensitive [UNSURE] |
| `calendar.calendarlist.readonly` | See the list of Google calendars you're subscribed to | non-sensitive [UNSURE] |
| `calendar.events.freebusy` | See the availability on Google calendars you have access to | non-sensitive [UNSURE] |
| `calendar.events.public.readonly` | See the events on public calendars | non-sensitive [REPORTED, third-party page via search] |
| `calendar.freebusy` | View your availability in your calendars | non-sensitive [UNSURE] |
| `calendar.settings.readonly` | View your Calendar settings | non-sensitive [UNSURE] |
| `calendar.events.owned` | See, create, change, and delete events on Google calendars you own | sensitive [UNSURE] |
| `calendar.events.owned.readonly` | See the events on Google calendars you own | sensitive [UNSURE] |
| `calendar.events` | View and edit events on all your calendars | sensitive [REPORTED, third-party page via search] |
| `calendar.events.readonly` | View events on all your calendars | sensitive [REPORTED, third-party page via search] |
| `calendar.calendarlist` | See, add, and remove Google calendars you're subscribed to | sensitive [UNSURE] |
| `calendar.calendars` | See and change the properties of Google calendars you have access to, and create secondary calendars | sensitive [UNSURE] |
| `calendar.calendars.readonly` | See the title, description, default time zone, and other properties of Google calendars you have access to | sensitive [UNSURE] |
| `calendar.acls` | See and change the sharing permissions of Google calendars you own | sensitive [UNSURE] |
| `calendar.acls.readonly` | See the sharing permissions of Google calendars you own | sensitive [UNSURE] |
| `calendar.settings` | View and edit your Calendar settings | [UNSURE, not recalled] |
| `calendar.readonly` | See and download any calendar you can access using your Google Calendar | sensitive [UNSURE] |
| `calendar` | See, edit, share, and permanently delete all the calendars you can access using Google Calendar | sensitive [UNSURE] |

No Calendar scope is believed to be "restricted" (the class that needs a paid security assessment). [UNSURE; confirm at [AUTHPAGE]]

**Which scope lets us call what** (every cell VERIFIED from the `scopes` array of each method in the [discovery][D] document):

| Call | `events.owned` | `events` | `calendarlist.readonly` | `app.created` | `events.freebusy` | `events.owned.readonly` |
|---|---|---|---|---|---|---|
| `calendarList.list` | no | no | **yes** | no | no | no |
| `calendarList.get` | no | no | **yes** | yes | no | no |
| `events.list`, `events.get`, `events.instances`, `events.watch` | **yes** | yes | no | yes | yes | yes |
| `events.insert`, `events.patch`, `events.update`, `events.delete`, `events.import` | **yes** | yes | no | yes | no | no |
| `events.move` | yes | yes | no | no | no | no |
| `channels.stop` | **yes** | yes | **yes** | yes | yes | yes |
| `colors.get` | **yes** | **no** | **yes** | yes | yes | yes |
| `calendars.get` (calendar details, event labels) | no | no | no | yes | no | no |
| `calendars.insert` (create a secondary calendar) | no | no | no | yes | no | no |
| `freebusy.query` | no | no | no | no | yes | no |

Notes:

- `colors.get` does not accept `calendar.events`; it does accept `calendar.events.owned` and `calendar.calendarlist.readonly`.
- `calendars.get` needs `calendar.calendars.readonly`, `calendar.calendars`, `calendar.app.created`, `calendar.readonly` or `calendar`. We do not need it: `calendarList` entries and the `events.list` response both carry the calendar's `timeZone`.
- What "calendars you own" means for a calendar that someone else created and shared with her as an owner is [UNSURE]. If the campaign calendar belongs to another account, plan on `calendar.events` instead of `calendar.events.owned`.

### 2.9 Scope sets to choose from

| Option | Scopes | What she gets | Cost |
|---|---|---|---|
| **A. Recommended** | `calendar.events.owned` + `calendar.calendarlist.readonly` | True two-way sync on any calendar she owns; a picker to choose which | Sensitive scope (if the class is as recalled): unverified-app warning or verification, see section 3 |
| A-minimal | `calendar.events.owned` only, `calendarId=primary` | Two-way on her main calendar, one line on the consent screen | Same class; no picker, so no dedicated campaign calendar |
| B. Wider | `calendar.events` + `calendar.calendarlist.readonly` | Also calendars shared with her | Same class, broader consent text |
| **N. No sensitive scopes** | `calendar.app.created` (+ `calendar.events.freebusy`) | We create a "Campaign HQ" calendar in her account and sync it both ways; her other calendars appear in HQ only as busy blocks | If these are non-sensitive as recalled: no warning screen, no verification, and private events stay private. Cost: events she adds to her main calendar do not reach HQ with details; she has to pick the Campaign HQ calendar when adding an event on her phone |

Option N is the fallback if the warning screen is unacceptable and verification is too slow. It also happens to be the most private design.

---

## 3. Consent-screen rules that bite small private apps

Nothing in this section except the items tagged otherwise could be read on Google's pages this session. The rules are stable and widely documented, but confirm each on the linked page before the candidate connects.

### 3.1 The two settings that matter

| Setting | Values | Effect |
|---|---|---|
| User type | **Internal**: only accounts in our own Google Workspace organization can connect. **External**: any Google Account. | [UNSURE; confirm at [AUDIENCE]†] |
| Publishing status (External only) | **Testing**: only listed test users can connect. **In production**: anyone can. | [UNSURE; confirm at [AUDIENCE]†] |

Google's current overview of these states is "OAuth app state overview" ([APPSTATE], found by search, not read).

### 3.2 Testing status

- Only accounts on the test-user list can authorize. Others get a generic "Access blocked" error. [REPORTED, [GWS]]
- The list is capped at 100 test users, counted over the life of the project. [UNSURE; confirm at [AUDIENCE]†]
- Refresh tokens expire after 7 days for any scope beyond name, email and profile. [VERIFIED, [NODEREADME]] [REPORTED, [OAUTH2]]
- Test users still see the "Google hasn't verified this app" screen and continue through **Advanced**, then **Go to <app name> (unsafe)**. [REPORTED, [GWS]]

Testing is for our own developer accounts only.

### 3.3 In production but unverified

- An app that asks for sensitive or restricted scopes and has not passed verification shows the unverified-app warning before the consent screen. [UNSURE on the exact rule; confirm at [UNVERIFIED]] Google's guide does say: "If you see unverified app on the screen when testing your application, you must submit a verification request to remove it." [VERIFIED, [PHPWEB]]
- Unverified production apps are limited to 100 users in total. [UNSURE; confirm at [UNVERIFIED]]
- The 7-day refresh-token expiry does not apply; that rule is tied to Testing status. [REPORTED, [OAUTH2]]

### 3.4 When verification is required, and what it involves

- Google's guide: "If your public application uses scopes that permit access to certain user data, it must pass review." [VERIFIED, [PHPWEB]]
- Cases Google lists as not needing verification include personal use (an app used by fewer than 100 users whom you know), internal use (Internal user type), and development or testing. The app keeps the warning screen and the 100-user cap. [UNSURE; confirm at [VERIFFAQ] and [VERIFHELP]†] A community project in Google's own GitHub organization puts it this way: "This is safe for personal use; verification is only required to publish the app to other users." [REPORTED, [GWS]]
- What verification of sensitive scopes involves: an app home page and a privacy policy on a domain we have proven we own, a written justification for each scope, and a short video showing the consent flow and how the app uses the data. No paid security assessment (that is for restricted scopes). [UNSURE; confirm at [VERIFHELP]†]
- Time: plan for weeks, not days. [UNSURE]

### 3.5 Internal user type (Google Workspace)

- Available only when the Cloud project belongs to a Google Workspace or Cloud Identity organization. Only that organization's accounts can connect. No test-user list, no verification, no unverified-app screen, no 100-user cap, no 7-day expiry. [UNSURE; confirm at [AUDIENCE]†]
- The organization's administrator can still restrict which apps may access Calendar data and may need to mark ours as trusted in the Admin console. [UNSURE]

### 3.6 Recommended setup

**Candidate uses a personal Gmail account**

1. Create one Google Cloud project owned by a shared campaign or agency Google account, with a second owner. Enable the Google Calendar API.
2. Consent screen: user type External; app name "Campaign HQ"; add the scopes of Option A.
3. Create an OAuth client of type "Web application" with the exact redirect URI. Save the client secret when it is shown.
4. Build and test in Testing with developer accounts as test users. Expect weekly reconnects there; that is normal.
5. **Before she connects, switch publishing status to "In production".** Do not submit for verification yet.
6. Connect her account together on a call: she signs in, sees "Google hasn't verified this app", chooses Advanced, then "Go to Campaign HQ (unsafe)", ticks every box, and allows. This happens once.
7. Use a token issued after the switch to production, not one from Testing (section 2.7).
8. If the word "unsafe" in front of a candidate is not acceptable: either submit for verification (needs the home page, privacy policy and video; allow weeks), or use Option N scopes, which should avoid the warning entirely if they are non-sensitive.

The team stays far below 100 users: only accounts that connect a Google Calendar count, not every HQ login.

**Campaign has Google Workspace, and her calendar is on a Workspace account**

1. Create the project inside the Workspace organization and choose user type **Internal**.
2. If the administrator restricts third-party app access, mark the app as trusted in the Admin console.
3. No warning screen, no verification, no weekly expiry.

If the campaign has Workspace but her calendar lives on a personal Gmail account, Internal will not let that account connect. Use the personal-Gmail path, or move the campaign schedule to a calendar on her Workspace account.

**Two things to ask her before the call** [both UNSURE, worth one question each]

- Is her Google account enrolled in Google's Advanced Protection Program? It limits access by unverified apps and may block the connection.
- Is the account managed by an employer or another organization? Its administrator may block apps that are not on an allow-list.

### 3.7 The checkbox trap (granular consent)

Google can show a separate checkbox for each requested scope, and the user can grant some and not others. [REPORTED: Google publishes "How to handle granular permissions", [GRANULAR]; [GWS] tells users "If scope checkboxes appear, select required scopes"] The token response's `scope` field lists what was actually granted. [VERIFIED, [NODECRED]] Always compare it with what we need (section 2.4).

### 3.8 An alternative that avoids the consent screen altogether

Sharing her calendar with a service account's email address ("Make changes to events") lets a server read and write that calendar with no OAuth consent, no refresh token and no verification. [UNSURE: common practice, not confirmed this session] Known limits: "Service accounts need to use domain-wide delegation of authority to populate the attendee list" [VERIFIED, [discovery][D]]; Google advises against a service account owning calendars [VERIFIED, [discovery][D]]; events it creates show the service account as creator. Worth a 30-minute spike if the OAuth warning screen turns out to be a blocker.

---

## 4. Calendar API calls

### 4.0 Basics

- Base URL `https://www.googleapis.com/calendar/v3/`. Send `Authorization: Bearer <access token>`. [VERIFIED, [discovery][D]]
- `calendarId` is the calendar's id, URL-encoded (`candidate%40example.com`), or the keyword `primary`. [VERIFIED, [discovery][D]]
- Every method accepts `fields` ("Selector specifying which fields to include in a partial response") and `quotaUser`. [VERIFIED, [discovery][D]]
- 64-bit integers are JSON **strings** in Google APIs. `Channel.expiration` is declared `type: string, format: int64`. In Rust, deserialize it with a string-or-number helper. [VERIFIED, [discovery][D]]
- Error envelope, observed live on 2026-12-20 by calling `calendarList.list` with a made-up token [VERIFIED]:

```json
{
  "error": {
    "code": 401,
    "message": "Request had invalid authentication credentials. Expected OAuth 2 access token, login cookie or other valid authentication credential. See https://developers.google.com/identity/sign-in/web/devconsole-project.",
    "errors": [
      {
        "message": "Invalid Credentials",
        "domain": "global",
        "reason": "authError",
        "location": "Authorization",
        "locationType": "header"
      }
    ],
    "status": "UNAUTHENTICATED"
  }
}
```

Parse `error.code`, `error.errors[0].reason` and `error.status`, and tolerate unknown reasons: "Additional error types may be added in the future". [VERIFIED, [discovery][D]]

### 4.1 `calendarList.list`: which calendars she has

```
GET https://www.googleapis.com/calendar/v3/users/me/calendarList?maxResults=250
Authorization: Bearer ya29...
```

Parameters [VERIFIED, [discovery][D]]: `maxResults` (default 100, maximum 250), `pageToken`, `minAccessRole` (`freeBusyReader`, `reader`, `writerWithoutPrivateAccess`, `writer`, `owner`), `showHidden`, `showDeleted`, `syncToken`. `minAccessRole` cannot be combined with `syncToken`.

Response (illustrative values, real field names):

```json
{
  "kind": "calendar#calendarList",
  "etag": "\"p32g9nb5bt6fok0o\"",
  "nextSyncToken": "CPDAlvWDx90CEhhjYW5kaWRhdGVAZXhhbXBsZS5jb20=",
  "items": [
    {
      "kind": "calendar#calendarListEntry",
      "etag": "\"1766220000000000\"",
      "id": "candidate@example.com",
      "summary": "candidate@example.com",
      "timeZone": "America/New_York",
      "colorId": "14",
      "backgroundColor": "#9fe1e7",
      "foregroundColor": "#000000",
      "selected": true,
      "accessRole": "owner",
      "defaultReminders": [{ "method": "popup", "minutes": 30 }],
      "primary": true
    },
    {
      "kind": "calendar#calendarListEntry",
      "etag": "\"1766220000001000\"",
      "id": "c_4f6b1e2a9d3c@group.calendar.google.com",
      "summary": "Campaign",
      "timeZone": "America/New_York",
      "accessRole": "owner",
      "dataOwner": "candidate@example.com"
    }
  ]
}
```

Use in HQ: show entries whose `accessRole` is `owner` or `writer` as choices for two-way sync; show the rest as read-only. `primary: true` marks her main calendar; `dataOwner` is "Set only for secondary calendars"; `hidden` is "only returned when the calendar is hidden". [VERIFIED, [discovery][D]]

### 4.2 `events.list`

```
GET https://www.googleapis.com/calendar/v3/calendars/{calendarId}/events
```

Parameters we use [all VERIFIED, [discovery][D]]:

| Parameter | Exact behaviour |
|---|---|
| `maxResults` | Default 250, never more than 2500. A page "may be less than this value, or none at all, even if there are more events matching the query". Keep paging while `nextPageToken` is present. |
| `pageToken` | Next page. The last page has `nextSyncToken` instead of `nextPageToken`. |
| `timeMin` | "Lower bound (exclusive) for an event's **end** time" (emphasis added). RFC 3339 "with mandatory time zone offset", for example `2011-06-03T10:00:00-07:00` or `2011-06-03T10:00:00Z`. Milliseconds are ignored. |
| `timeMax` | "Upper bound (exclusive) for an event's **start** time" (emphasis added). Must be greater than `timeMin`. Together they select events that overlap the window. |
| `singleEvents` | `true` expands recurring events into instances and omits the series itself. Default `false`. |
| `orderBy` | `startTime` (only with `singleEvents=true`) or `updated`. Default "an unspecified, stable order". |
| `showDeleted` | Include events with `status` `cancelled`. Default `false`. |
| `syncToken` | Return only what changed since the token was issued. Deleted events are always included and "it is not allowed to set showDeleted to False". Cannot be combined with `iCalUID`, `orderBy`, `privateExtendedProperty`, `q`, `sharedExtendedProperty`, `timeMin`, `timeMax`, `updatedMin`. "All other query parameters should be the same as for the initial synchronization to avoid undefined behavior." |
| `updatedMin` | Lower bound on last modification time; deleted entries since then are always included. Not usable with `syncToken`. |
| `eventTypes` | Repeatable: `birthday`, `default`, `focusTime`, `fromGmail`, `outOfOffice`, `workingLocation`. Unset returns all. |
| `privateExtendedProperty` | `propertyName=value`, repeatable, matches private properties only. |
| `timeZone` | "Time zone used in the response. Optional. The default is the time zone of the calendar." |
| `iCalUID` | Look an event up by its iCalendar UID. |

**(a) Window query for a screen** (not for sync):

```
GET .../calendars/candidate%40example.com/events?timeMin=2027-01-01T00%3A00%3A00-05%3A00&timeMax=2027-02-01T00%3A00%3A00-05%3A00&singleEvents=true&orderBy=startTime&maxResults=2500
```

**(b) First full sync.** Google's own samples limit the first sync with `timeMin` and nothing else: "Sync tokens aren't compatible with most filters, but you may want to limit your full sync to only a certain date range." [VERIFIED, [JAVASYNC]; the Apps Script sample uses 30 days back, [GAS]]

```
GET .../calendars/candidate%40example.com/events?maxResults=2500&timeMin=2026-11-20T00%3A00%3A00Z
```

Follow `nextPageToken` until a page carries `nextSyncToken`; store that token only after every page has been applied.

**(c) Incremental sync.** Same parameters as (b) minus `timeMin`, plus the token:

```
GET .../calendars/candidate%40example.com/events?maxResults=2500&syncToken=CPDAlvWDx90CEPDAlvWDx90CGAU=
```

Response (illustrative values, real field names): one changed event and one deleted event.

```json
{
  "kind": "calendar#events",
  "etag": "\"p33gdl9v8jq8oi0o\"",
  "summary": "candidate@example.com",
  "updated": "2026-12-20T16:41:07.512Z",
  "timeZone": "America/New_York",
  "accessRole": "owner",
  "defaultReminders": [{ "method": "popup", "minutes": 30 }],
  "nextSyncToken": "CKjR4_SGx90CEKjR4_SGx90CGAU=",
  "items": [
    {
      "kind": "calendar#event",
      "etag": "\"3533812345678000\"",
      "id": "6f1c2d3e4b5a49788c9d0e1f2a3b4c5d",
      "status": "confirmed",
      "htmlLink": "https://www.google.com/calendar/event?eid=NmYxYzJk",
      "created": "2026-12-19T22:15:00.000Z",
      "updated": "2026-12-20T16:41:07.512Z",
      "summary": "Town hall - Riverside library",
      "location": "Riverside Public Library, 12 Main St",
      "creator": { "email": "candidate@example.com", "self": true },
      "organizer": { "email": "candidate@example.com", "self": true },
      "start": { "dateTime": "2027-01-05T18:00:00-05:00", "timeZone": "America/New_York" },
      "end": { "dateTime": "2027-01-05T19:30:00-05:00", "timeZone": "America/New_York" },
      "iCalUID": "6f1c2d3e4b5a49788c9d0e1f2a3b4c5d@google.com",
      "sequence": 1,
      "extendedProperties": { "private": { "hqEventId": "6f1c2d3e-4b5a-4978-8c9d-0e1f2a3b4c5d" } },
      "reminders": { "useDefault": true },
      "eventType": "default"
    },
    {
      "kind": "calendar#event",
      "etag": "\"3533812399999000\"",
      "id": "0a1b2c3d4e5f46a7b8c9d0e1f2a3b4c5",
      "status": "cancelled"
    }
  ]
}
```

**The 410 rule.** "If the syncToken expires, the server will respond with a 410 GONE response code and the client should clear its storage and perform a full synchronization without any syncToken." [VERIFIED, [discovery][D]] Google's Java sample checks for status 410, clears its store and starts again [VERIFIED, [JAVASYNC]]; its Apps Script sample matches the error message "Sync token is no longer valid, a full sync is required." [VERIFIED, [GAS]] Branch on the status code, not the text.

**Deleted events.** A deleted event arrives with `status: "cancelled"`; "Deleted events are only guaranteed to have the id field populated." [VERIFIED, [discovery][D]]

**Do not use `updated` to detect change.** "Updating event reminders will not cause this to change." [VERIFIED, [discovery][D]] Compare `etag`.

### 4.3 `events.insert`

```
POST https://www.googleapis.com/calendar/v3/calendars/candidate%40example.com/events?sendUpdates=none
Authorization: Bearer ya29...
Content-Type: application/json

{
  "id": "6f1c2d3e4b5a49788c9d0e1f2a3b4c5d",
  "summary": "Town hall - Riverside library",
  "location": "Riverside Public Library, 12 Main St",
  "description": "Doors open 5:30 pm. Press check-in at the side entrance.",
  "start": { "dateTime": "2027-01-05T18:00:00-05:00", "timeZone": "America/New_York" },
  "end":   { "dateTime": "2027-01-05T19:30:00-05:00", "timeZone": "America/New_York" },
  "reminders": { "useDefault": true },
  "extendedProperties": { "private": { "hqEventId": "6f1c2d3e-4b5a-4978-8c9d-0e1f2a3b4c5d" } },
  "source": { "title": "Campaign HQ", "url": "https://hq.example.org/schedule/6f1c2d3e-4b5a-4978-8c9d-0e1f2a3b4c5d" }
}
```

- Required in the body: `start` and `end`. [VERIFIED: the definition marks them required for insert, import and update, [discovery][D]]
- The response is the full event, including the server's `etag`. Store `id`, `etag`, `updated`.
- **Our own `id`.** "When creating new single or recurring events, you can specify their IDs." Rules: characters "lowercase letters a-v and digits 0-9" (base32hex), length 5 to 1024, unique per calendar; Google recommends "an established UUID algorithm such as one described in RFC4122". [VERIFIED, [discovery][D]] A UUID written as 32 lowercase hex characters without dashes satisfies this (checked locally against `[a-v0-9]{5,1024}`).
- Send either `id` or `iCalUID`, not both: "only one of them should be supplied at event creation time". [VERIFIED, [discovery][D]]
- Retrying an insert with the same `id` should answer 409 instead of creating a second event. [UNSURE on the exact status and reason; confirm at [ERRGUIDE]†] Treat 409 as "already there": fetch with `events.get` and reconcile.
- `source`: "Can only be seen or modified by the creator of the event"; URL scheme must be HTTP or HTTPS. A free link back to the HQ event. [VERIFIED, [discovery][D]]

### 4.4 `events.patch` (and when to use `events.update`)

```
PATCH https://www.googleapis.com/calendar/v3/calendars/candidate%40example.com/events/6f1c2d3e4b5a49788c9d0e1f2a3b4c5d?sendUpdates=none
Authorization: Bearer ya29...
Content-Type: application/json
If-Match: "3533812345678000"

{
  "summary": "Town hall - Riverside library (moved to 6:30)",
  "start": { "dateTime": "2027-01-05T18:30:00-05:00", "timeZone": "America/New_York" },
  "end":   { "dateTime": "2027-01-05T20:00:00-05:00", "timeZone": "America/New_York" }
}
```

- `events.patch`: "Updates an event. This method supports patch semantics." `events.update` (PUT) replaces the event. Same parameters and scopes. [VERIFIED, [discovery][D]]
- Use PATCH with only the fields HQ owns. It leaves her reminders, guests, attachments, conference link and anything else untouched.
- In a patch, an array you send replaces the whole stored array. [UNSURE; confirm at the `events.patch` reference page†] We send no arrays except `recurrence` when HQ owns the series.
- Switching between all-day and timed: send both keys and null the unused one, for example `"start": {"date": "2027-01-12", "dateTime": null, "timeZone": null}`. [UNSURE, standard practice; test in the spike]

### 4.5 `events.delete`

```
DELETE https://www.googleapis.com/calendar/v3/calendars/candidate%40example.com/events/6f1c2d3e4b5a49788c9d0e1f2a3b4c5d?sendUpdates=none
Authorization: Bearer ya29...
If-Match: "3533812345678000"
```

No response body. [VERIFIED: the method defines no response, [discovery][D]] Success is HTTP 204 and deleting an already-deleted event answers 410. [UNSURE; confirm at [ERRGUIDE]†] Treat 404 and 410 as success for a delete.

"On the organizer's calendar, cancelled events continue to expose event details (summary, location, etc.) so that they can be restored (undeleted)." [VERIFIED, [discovery][D]] So a delete from HQ can be undone in Google Calendar's bin.

### 4.6 `sendUpdates`

Query parameter on insert, patch, update, delete and move. [VERIFIED, [discovery][D]]

| Value | Meaning |
|---|---|
| `all` | "Notifications are sent to all guests." |
| `externalOnly` | "Notifications are sent to non-Google Calendar guests only." **Documented default.** |
| `none` | "No notifications are sent." |

`sendNotifications` is "Deprecated. Please use sendUpdates instead." and "some emails might still be sent even if you set the value to false". [VERIFIED, [discovery][D]]

### 4.7 ETags and `If-Match`

- Every event, calendar-list entry and collection has an `etag` field. [VERIFIED, [discovery][D]]
- Conditional write: send the stored etag in `If-Match`. "A 412 status code, 'Precondition failed', indicates that the etag values didn't match, and the event was updated on the server since we last retrieved it." [VERIFIED, Google's sample for `events.update`, [JAVACOND]; same pattern in [GAS]]
- Conditional read: `If-None-Match` with the stored etag returns 304 "Not modified" when nothing changed. [VERIFIED, [JAVACONDGET]]
- Send the `etag` value exactly as received, including its own double quotes. [UNSURE on the quoting detail; the samples pass `event.getEtag()` unchanged]
- Google's samples show `If-Match` on `update`. That `patch` and `delete` honor it the same way is expected but [UNSURE]; confirm at [ETAGGUIDE]† and in the spike.

### 4.8 `extendedProperties.private`: our id on her event

- `extendedProperties.private`: "Properties that are private to the copy of the event that appears on this calendar." Values are strings. `extendedProperties.shared` is copied to guests' calendars; do not use it. [VERIFIED, [discovery][D]]
- Find an event by our id: `GET .../events?privateExtendedProperty=hqEventId%3D6f1c2d3e-4b5a-4978-8c9d-0e1f2a3b4c5d`. Not allowed together with `syncToken`. [VERIFIED, [discovery][D]]
- Size limits (key about 44 characters, value about 1024, a few hundred properties per event): [UNSURE; confirm at [EXTPROPS]†]. We store one short key.
- Other apps with write access can read and change these properties. Never trust them alone; our table keyed by Google event id is the truth.

### 4.9 All-day and timed events, time zones

`start` and `end` are `EventDateTime` objects. [VERIFIED, [discovery][D]]

| Kind | Shape | Rules |
|---|---|---|
| Timed | `{"dateTime": "2027-01-05T18:00:00-05:00", "timeZone": "America/New_York"}` | `dateTime` is RFC 3339. "A time zone offset is required unless a time zone is explicitly specified in timeZone." |
| All-day | `{"date": "2027-01-12"}` | "The date, in the format 'yyyy-mm-dd', if this is an all-day event." |

- `end` is exclusive: "The (exclusive) end time of the event." A one-day all-day event on 12 January has `start.date` `2027-01-12` and `end.date` `2027-01-13`. [VERIFIED, [discovery][D]]
- `timeZone` is "an IANA Time Zone Database name, e.g. 'Europe/Zurich'". "For recurring events this field is required and specifies the time zone in which the recurrence is expanded. For single events this field is optional". [VERIFIED, [discovery][D]]
- Responses use the calendar's time zone unless the request sets `timeZone`. [VERIFIED, [discovery][D]]
- `endTimeUnspecified`: an end time is still provided even when it is true. [VERIFIED, [discovery][D]]

Storage rule for HQ: keep the instant in UTC plus the IANA zone name for timed events; keep plain local dates for all-day events and never convert them through UTC (a date shifted by a time zone lands on the wrong day).

### 4.10 Recurring events and instances

- A series is one event with `recurrence`: "List of RRULE, EXRULE, RDATE and EXDATE lines for a recurring event, as specified in RFC5545. Note that DTSTART and DTEND lines are not allowed in this field". [VERIFIED, [discovery][D]]
- A changed or cancelled occurrence is a separate event with `recurringEventId` (the series id) and `originalStartTime` (which occurrence it replaces; "Immutable"). [VERIFIED, [discovery][D]]
- "Cancelled exceptions of an uncancelled recurring event indicate that this instance should no longer be presented to the user. Clients should store these events for the lifetime of the parent recurring event." They are "only guaranteed to have values for the id, recurringEventId and originalStartTime fields populated". [VERIFIED, [discovery][D]]
- With `singleEvents=false` (default) the list returns the series and its exceptions. With `singleEvents=true` it returns expanded occurrences only. [VERIFIED, [discovery][D]]
- `events.instances`: `GET .../events/{recurringEventId}/instances?timeMin=...&timeMax=...` returns the occurrences; `originalStart` selects one. [VERIFIED, [discovery][D]]
- Occurrence ids are opaque. They usually look like the series id plus the original start time; do not build them by hand. [UNSURE]

Creating a weekly series (4 January 2027 is a Monday):

```json
{
  "summary": "Weekly staff call",
  "start": { "dateTime": "2027-01-04T09:00:00", "timeZone": "America/New_York" },
  "end":   { "dateTime": "2027-01-04T09:30:00", "timeZone": "America/New_York" },
  "recurrence": ["RRULE:FREQ=WEEKLY;BYDAY=MO;UNTIL=20271101T140000Z"]
}
```

Recommendation: sync with `singleEvents=false`, store series and exceptions as Google sends them, and expand locally (the `rrule` crate). How far `singleEvents=true` expands an endless series when no `timeMax` can be given (it cannot be combined with `syncToken`) is [UNSURE]; avoid depending on it. In v1, let HQ create simple series and edit whole series; show "Edit in Google Calendar" (`htmlLink`) for single-occurrence edits to series that came from Google.

### 4.11 Reminders

- `reminders.useDefault` (the calendar's defaults apply) or `reminders.overrides`, at most 5. [VERIFIED, [discovery][D]]
- Each override: `method` `email` or `popup`; `minutes` "between 0 and 40320 (4 weeks in minutes)". [VERIFIED, [discovery][D]]
- Reminders are "for the authenticated user", and changing them does not change `updated`. [VERIFIED, [discovery][D]]

Use `{"useDefault": true}` unless HQ sets a reminder; then `{"useDefault": false, "overrides": [{"method": "popup", "minutes": 30}]}`. Avoid `email` reminders so HQ never causes mail to her inbox.

### 4.12 `colorId` and event labels

- `colorId`: "an ID referring to an entry in the event section of the colors definition (see the colors endpoint)". `GET https://www.googleapis.com/calendar/v3/colors` returns `event` and `calendar` palettes mapping id to `background` and `foreground`. [VERIFIED, [discovery][D]]
- Google's sample uses `colorId: 11` with the comment "Red background. Use Calendar.Colors.get() for the full list." [VERIFIED, [GAS]] The event palette has ids `1` to `11`. [UNSURE; call `colors.get` once and cache it]
- Event labels (`eventLabelId`, `eventLabelVersion=1`) supersede `colorId` for clients that opt in. Leave `eventLabelVersion` at its default 0 in v1. [VERIFIED, [discovery][D]]

### 4.13 `conferenceData` (Meet links)

- Read: `hangoutLink` (read-only) and `conferenceData.entryPoints[]` with `entryPointType` (`video`, `phone`, `sip`, `more`) and `uri`. [VERIFIED, [discovery][D]]
- `conferenceDataVersion` request parameter: "Version 0 assumes no conference data support and ignores conference data in the event's body. Version 1 enables support for copying of ConferenceData as well as for creating new conferences ... The default is 0." [VERIFIED, [discovery][D]] At the default, our writes do not touch an existing Meet link.
- Create a Meet link: send `conferenceDataVersion=1` and

```json
"conferenceData": {
  "createRequest": {
    "requestId": "b6c1f0a2-7d3e-4f51-9c2a-1e5d8a7b9c01",
    "conferenceSolutionKey": { "type": "hangoutsMeet" }
  }
}
```

  "The data is generated asynchronously"; `createRequest.status.statusCode` is `pending`, `success` or `failure`. Use a fresh `requestId` each time. Google warns that reusing Meet data across events "can cause access issues and expose meeting details to unintended users". [VERIFIED, [discovery][D]]

### 4.14 Attendees, and how to avoid emailing anyone

Rules for HQ, each resting on a verified fact [[discovery][D]]:

1. **Never send `attendees` on events HQ creates.** No guests means no invitations.
2. **Pass `sendUpdates=none` on every insert, patch, update and delete.** The documented default is `externalOnly`.
3. **Do not send the deprecated `sendNotifications`.**
4. **Use PATCH and leave `attendees` out of the body**, so guests she added herself are preserved and not re-notified by us.
5. **For events that already have guests, do not change time or place from HQ in v1.** With `none`, guests are not told; with anything else, HQ sends mail. Offer "Open in Google Calendar" instead.
6. **No `email` reminders** (4.11).
7. Adding a guest whose `responseStatus` is not `needsAction` can reset responses; another reason not to write guests. [VERIFIED warning text]

Reading guests is fine: `attendees[]` has `email`, `displayName`, `responseStatus`, `self`, `organizer`, `optional`; `maxAttendees` trims long lists and sets `attendeesOmitted`.

### 4.15 Events HQ should treat as read-only

| Signal | Meaning | Tag |
|---|---|---|
| `organizer.self` is false | Someone else's event she was invited to. Edits belong to the organizer. | [VERIFIED field, [discovery][D]] |
| `locked: true` | "a locked event copy where no changes can be made to the main event fields" | [VERIFIED] |
| `eventType` other than `default` | Birthdays, working location, focus time, out of office, events from Gmail. `eventType` "cannot be modified after the event is created"; `fromGmail` "cannot be created". | [VERIFIED] |
| `visibility` `private` or `confidential` | Show to the team only if she opted in (section 8.1). | [VERIFIED field] |
| `status: "cancelled"` | Deleted, or a cancelled occurrence. | [VERIFIED] |
| Calendar `accessRole` below `writer` | No write access to that calendar. | [VERIFIED] |

---

## 5. Push notifications

### 5.1 Start a channel: `events.watch`

```
POST https://www.googleapis.com/calendar/v3/calendars/candidate%40example.com/events/watch
Authorization: Bearer ya29...
Content-Type: application/json

{
  "id": "5b0f4a6e-2f0b-4c56-9a0d-3c1e8f1b7a21",
  "type": "web_hook",
  "address": "https://hq.example.org/hooks/google-calendar",
  "token": "kT9v2Qm4r8Xc1Zb7Lw3Np6Hs",
  "expiration": "1798362000000"
}
```

Channel fields [VERIFIED, [discovery][D]]:

| Field | Meaning |
|---|---|
| `id` | "A UUID or similar unique string that identifies this channel." We choose it; new one per channel. |
| `type` | `web_hook` (or `webhook`). |
| `address` | "The address where notifications are delivered for this channel." |
| `token` | "An arbitrary string delivered to the target address with each notification". Our shared secret. |
| `expiration` | "Unix timestamp, in milliseconds. Optional." A request for a lifetime; the response holds what Google granted. The example value is 2026-12-27T09:00:00Z. |
| `params` | "Additional parameters controlling delivery channel behavior. Optional." |
| `resourceId` | In the response: "An opaque ID that identifies the resource being watched on this channel. Stable across different API versions." Needed to stop the channel. |
| `resourceUri` | In the response: "A version-specific identifier for the watched resource." |

Response (illustrative values):

```json
{
  "kind": "api#channel",
  "id": "5b0f4a6e-2f0b-4c56-9a0d-3c1e8f1b7a21",
  "resourceId": "o3hgv1538sdjfh",
  "resourceUri": "https://www.googleapis.com/calendar/v3/calendars/candidate%40example.com/events?alt=json",
  "token": "kT9v2Qm4r8Xc1Zb7Lw3Np6Hs",
  "expiration": "1798362000000"
}
```

From Google's client library: save the channel "before calling the watch method because notifications may start arriving before the watch method returns", and again afterwards because the resource id will then be correct "and that's needed to stop a subscription". "Different services may have different limits on how long a subscription lasts. Check the response from the watch() method to see the value the service has set for an expiration time." [VERIFIED, [PYCHAN]]

`events.watch` accepts the same read scopes as `events.list`, including `calendar.events.owned`. [VERIFIED, [discovery][D]]

### 5.2 What arrives at our webhook

An HTTP POST with these headers. Names are VERIFIED from Google's Java client ([JAVAHDR]):

| Header | Meaning |
|---|---|
| `X-Goog-Channel-ID` | "the notification channel UUID provided by the client in the watch request" |
| `X-Goog-Channel-Token` | "the notification channel token (an opaque string) provided by the client in the watch request" |
| `X-Goog-Channel-Expiration` | "the notification channel expiration time" |
| `X-Goog-Resource-ID` | "the opaque ID for the watched resource that is stable across API versions" |
| `X-Goog-Resource-URI` | "the opaque ID (in the form of a canonicalized URI) for the watched resource that is sensitive to the API version" |
| `X-Goog-Resource-State` | The resource state, below |
| `X-Goog-Message-Number` | "a monotonically increasing value starting with 1" |
| `X-Goog-Changed` | "the type of change performed on the resource" (not relied on for Calendar) |

Resource states [VERIFIED, [JAVASTATES], [PYCHAN]]:

| State | Meaning | What we do |
|---|---|---|
| `sync` | "Notification that the subscription is alive (comes with no payload)." Sent when the channel starts. | Mark the channel live. No sync needed. |
| `exists` | "Resource exists, for example on a create or update." | Queue an incremental sync of that calendar. |
| `not_exists` | "Resource does not exist, for example on a delete." | Queue an incremental sync; expect 404 or 410 if the calendar is gone. |

Compare the state without regard to case: Google's Java constants are upper case (`SYNC`), the Python example uses lower case (`sync`), and "headers aren't guaranteed to always be upper case". [VERIFIED, [JAVASTATES], [PYCHAN]]

Calendar notifications carry no event data, only "something changed". [UNSURE; confirm at [PUSHGUIDE]†] Either way, the handler must not trust the body; it runs an incremental sync.

Handler rules for the axum route:

1. Look up `X-Goog-Channel-ID`. Unknown channel: answer 200 and drop it (it is an old channel running out).
2. Compare `X-Goog-Channel-Token` with the stored secret in constant time. Mismatch: answer 403 and log.
3. Answer 2xx at once; do the work on a queue. Google's library notes that notifications are not de-duplicated for us ("that's up to the receiver"). [VERIFIED, [PYCHAN]]
4. Coalesce: many notifications within a few seconds become one sync.

### 5.3 Webhook requirements

- The address must be HTTPS with a certificate from a public authority that matches the host name (not self-signed, not expired). [UNSURE; confirm at [PUSHGUIDE]†] A normal Let's Encrypt certificate on our domain fits.
- Whether the receiving domain must still be registered or verified in the Cloud console is [UNSURE]; older guides required it. If `events.watch` answers 401 or 403 mentioning the callback domain, that is the cause.
- Local development needs a public HTTPS tunnel.

### 5.4 Expiry and renewal

- Every channel expires. The granted time is `expiration` in the watch response and the `X-Goog-Channel-Expiration` header. [VERIFIED fields]
- The default and maximum lifetime for Calendar event channels (about a week by default is the common report) is [UNSURE; confirm at [PUSHGUIDE]†]. **Do not hard-code it.** Store the returned `expiration`.
- There is no renew call. Create a new channel with a new `id` before the old one ends, then stop the old one. During the overlap both deliver; our coalescing absorbs that. [UNSURE; confirm at [PUSHGUIDE]†]
- Rule: a job every hour renews any channel with less than 24 hours left (or less than a third of its granted lifetime, whichever is larger).

Stop a channel [VERIFIED method and body type, [discovery][D]]:

```
POST https://www.googleapis.com/calendar/v3/channels/stop
Authorization: Bearer ya29...
Content-Type: application/json

{ "id": "5b0f4a6e-2f0b-4c56-9a0d-3c1e8f1b7a21", "resourceId": "o3hgv1538sdjfh" }
```

### 5.5 Polling fallback

Notifications can be delayed or lost, and a channel can lapse while the server is down. Run an incremental sync per connected calendar on a timer regardless:

| Interval | Calls per calendar per day |
|---|---|
| 5 minutes | 288 |
| **10 minutes (recommended)** | **144** |
| 15 minutes | 96 |

An incremental sync with nothing changed is one small request. With one to three calendars this is a few hundred calls a day, with jitter so they do not land on the minute. Section 6.1 explains why this is far inside any quota.

---

## 6. Quotas, rate limits, errors

### 6.1 Quotas

- The Calendar API itself is free of charge. [UNSURE; confirm at [QUOTAGUIDE]†]
- Limits are enforced per minute, both per project and per user within a project; the default numbers are shown in the Cloud console under the Calendar API's quotas. [UNSURE; the numbers could not be read this session. Confirm at [QUOTAGUIDE]†]
- Separate "Calendar use limits" protect the service from accounts that create or change very large numbers of events or invitations in a short time. [UNSURE; confirm at [USELIMITS]†]

Our load: about 150 to 400 requests a day per connected calendar (polls, syncs triggered by notifications, and a handful of writes), and never more than a few per second. Historical defaults were on the order of a million requests a day per project and several hundred per minute per user [UNSURE]; we are three or more orders of magnitude below that. The one place to be careful is the first full sync and any resync: page with `maxResults=2500` and run one calendar at a time.

Good habits either way: exponential backoff with jitter on rate-limit errors; never fire syncs for all calendars on the same second; set `quotaUser` to a stable id per connection so per-user accounting is attributed sensibly ("An opaque string that represents a user for quota purposes. Must not exceed 40 characters." [VERIFIED, [discovery][D]]).

### 6.2 Error handling table

Status codes and `reason` strings below are [UNSURE] unless tagged: they are recalled from Google's error guide ([ERRGUIDE]†). Branch on the HTTP status first, use `reason` to refine, and log anything unknown.

| Where | Status | `reason` or `error` | Meaning | What the engine does |
|---|---|---|---|---|
| Calendar API | 400 | `badRequest`, `invalid`, `required`, `timeRangeEmpty` | Our request is wrong | Do not retry. Mark the outbound change failed and surface it. |
| Calendar API | 401 | `authError` "Invalid Credentials"; `required` "Login Required." when no credential was sent | Access token expired, revoked or missing | [VERIFIED live, 2026-12-20] Refresh once, retry once. Still 401: treat as disconnected. |
| Calendar API | 403 | `rateLimitExceeded`, `userRateLimitExceeded` | Too many requests | Backoff with jitter (1 s, 2 s, 4 s ... up to 5 tries), then leave it to the next poll. |
| Calendar API | 403 | `quotaExceeded` | A Calendar use limit was hit | Stop writing for that calendar for an hour; alert a founder. |
| Calendar API | 403 | `forbiddenForNonOrganizer`, insufficient permission or scope | Not allowed to change this event, or a scope is missing | Mark the event read-only. If a scope is missing, ask her to reconnect with all boxes ticked. |
| Calendar API | 404 | `notFound` | Event or calendar is gone or no longer shared | For an event write: treat as deleted in Google. For a calendar: pause that calendar and tell the user. |
| Calendar API | 409 | `duplicate` | An event with that id already exists | Idempotent insert already succeeded: `events.get` and reconcile. |
| Calendar API | 410 | `fullSyncRequired`; message "Sync token is no longer valid, a full sync is required." | Sync token invalid | [VERIFIED status and message, [discovery][D], [GAS]] Drop the token, full sync (section 8.5). |
| Calendar API | 410 | `deleted` | The event was already deleted | Treat as success for delete; as "deleted in Google" for patch. |
| Calendar API | 412 | `conditionNotMet` | `If-Match` etag did not match | [VERIFIED status, [JAVACOND]] Fetch the event and run the conflict rule (section 8.3). |
| Calendar API | 429 | `rateLimitExceeded` | Too many requests | Same as the 403 rate-limit row. |
| Calendar API | 500, 503 | `backendError` | Google-side fault | Backoff and retry; safe for our idempotent writes. |
| Token endpoint | 400 | `invalid_grant` | Refresh token expired or revoked (causes in section 2.7), or an authorization code reused or expired | [VERIFIED error name, [NODEAUTH]; status per RFC 6749, UNSURE] Stop. Mark the connection "needs reconnect". |
| Token endpoint | 401 | `invalid_client` | Wrong client id or secret | [VERIFIED live] Configuration fault on our side. Alert; do not mark her connection broken. |
| Token endpoint | 400 | `redirect_uri_mismatch` | Redirect URI differs from the registered one | [VERIFIED name, [PHPWEB]] Configuration fault. |
| Token endpoint | 5xx, timeouts | | Temporary | Retry with backoff. Never treat as revoked. |

**On "401 invalid_grant":** these are two different signals. `invalid_grant` comes from the token endpoint when we try to refresh. A 401 comes from the Calendar API when the access token is bad. Only `invalid_grant` (or a 401 that survives a fresh token) means she must reconnect.

Google's auth library notes that `invalid_grant` can carry an `error_description` mentioning "ReAuth" on accounts under reauthentication policies. [VERIFIED, [NODEAUTH]] Same handling: reconnect.

---

## 7. Read-only alternatives that need no Google project

### 7.1 Her "secret address in iCal format" (Google to HQ, one way)

- Google Calendar on the web: Settings, the calendar's own settings, "Integrate calendar", "Secret address in iCal format". It is a private URL to an `.ics` file of that calendar, usable without sign-in; she can reset it, which breaks the old address. [UNSURE; confirm at [ICALHELP]†]
- Anyone holding the URL can read every event in that calendar, with guests' email addresses. Store it encrypted and never show it back in full.
- On a Workspace account the administrator can turn this feature off. [UNSURE]
- Refresh delay: the file is produced when fetched, so HQ sees changes on its next download; whether Google caches it for some minutes is [UNSURE]. Poll every 10 to 15 minutes and send `If-None-Match` or `If-Modified-Since` if the server offers validators.
- What the file is like: a `VCALENDAR` with `METHOD:PUBLISH`, `X-WR-CALNAME`, `X-WR-TIMEZONE`, `VTIMEZONE` blocks, one `VEVENT` per event or series (with `RRULE`), and extra `VEVENT`s with `RECURRENCE-ID` for changed occurrences. Deleted events simply disappear, so deletion is detected by absence. [UNSURE]
- Limits: read-only, no push, no etags per event, whole file every time. Good as a "connect in 30 seconds" option or a fallback when OAuth is blocked.

### 7.2 Our own schedule as an iCalendar feed (HQ to phones, one way)

Serve `GET https://hq.example.org/feeds/<long random token>/schedule.ics` with `Content-Type: text/calendar; charset=utf-8`. The token is the only protection, because calendar apps cannot send our login cookie. One token per person, revocable.

**Required content** (RFC 5545†; the property lists below match the widely used `icalendar` parser's own tables, and the example was parsed successfully with `icalendar` 7.3.3 this session):

| Level | Required | Notes |
|---|---|---|
| `VCALENDAR` | `VERSION:2.0`, `PRODID` | [REPORTED: parser's required list; RFC text not opened] |
| `VEVENT` | `UID`, `DTSTAMP` | `DTSTART` is required when the calendar has no `METHOD`; always send it. [REPORTED and UNSURE on the METHOD clause] |
| `VEVENT` | `DTEND` or `DURATION`, never both | |
| File format | CRLF line endings; lines longer than 75 octets folded with CRLF plus one space; in text values escape `\`, `;`, `,` and write newlines as `\n` | [UNSURE, RFC 5545 from memory] |

Rules that make feeds behave:

- `UID` must be stable forever for the same event (`<our uuid>@hq.example.org`). A changed UID is a new event to the subscriber.
- Bump `SEQUENCE` and `LAST-MODIFIED` on edits. Remove deleted events from the feed (or send `STATUS:CANCELLED` for a while).
- Timed events in UTC (`DTSTART:20270105T230000Z`): no `VTIMEZONE` needed and every client shows local time. All-day events as `DTSTART;VALUE=DATE:20270112` with an exclusive `DTEND;VALUE=DATE:20270113`.
- Export recurring series as expanded single events in UTC inside a window (for example 30 days back, 12 months ahead). An `RRULE` in UTC drifts by an hour across daylight-saving changes; doing it correctly needs `TZID` plus a `VTIMEZONE` block.
- Calendar name: `X-WR-CALNAME` (understood by Google and Apple) and `NAME` (RFC 7986†). Refresh hints: `REFRESH-INTERVAL;VALUE=DURATION:PT1H` (RFC 7986†) and `X-PUBLISHED-TTL:PT1H`. Clients may ignore both.
- Send `ETag` and `Last-Modified` so clients can make cheap conditional requests.

Validated example:

```
BEGIN:VCALENDAR
VERSION:2.0
PRODID:-//Campaign HQ//Schedule feed 1.0//EN
CALSCALE:GREGORIAN
METHOD:PUBLISH
NAME:Campaign schedule
X-WR-CALNAME:Campaign schedule
REFRESH-INTERVAL;VALUE=DURATION:PT1H
X-PUBLISHED-TTL:PT1H
BEGIN:VEVENT
UID:6f1c2d3e4b5a49788c9d0e1f2a3b4c5d@hq.example.org
DTSTAMP:20261220T170000Z
LAST-MODIFIED:20261219T221500Z
SEQUENCE:2
DTSTART:20270105T230000Z
DTEND:20270106T003000Z
SUMMARY:Town hall - Riverside library
LOCATION:Riverside Public Library\, 12 Main St
DESCRIPTION:Doors open 5:30 pm.\nPress check-in at the side entrance.
STATUS:CONFIRMED
TRANSP:OPAQUE
END:VEVENT
BEGIN:VEVENT
UID:0a1b2c3d4e5f46a7b8c9d0e1f2a3b4c5@hq.example.org
DTSTAMP:20261220T170000Z
DTSTART;VALUE=DATE:20270112
DTEND;VALUE=DATE:20270113
SUMMARY:Filing deadline (all day)
TRANSP:TRANSPARENT
END:VEVENT
END:VCALENDAR
```

**How quickly subscribers see changes** [all UNSURE; none could be confirmed this session]

| App | How to subscribe | Refresh |
|---|---|---|
| Google Calendar | On the web: Other calendars, "From URL". The URL must be reachable from Google's servers without sign-in. | Google decides; its help text says changes can take up to about 12 hours, and reports of 24 hours are common. No manual refresh. Confirm at [URLSUBHELP]†. |
| Apple Calendar | A `webcal://` link opens the subscribe sheet on iPhone and Mac. | The user picks an auto-refresh interval (from minutes to weekly) on Mac; iPhone follows its fetch settings. |
| Outlook | "Add calendar", "Subscribe from web". | Microsoft decides; hours, sometimes more than a day. |

Conclusion: the feed suits staff and volunteers who want the schedule on their phones. It is too slow and one-directional to be "the sync" for the candidate.

---

## 8. Recommended sync design

Everything in this section is a design recommendation built on the facts above.

### 8.1 What syncs

- She picks calendars from `calendarList`. Default suggestion: a dedicated "Campaign" calendar in two-way mode. Her main calendar is offered as two-way **or** "busy only" (HQ stores start, end and "Busy", nothing else).
- Per connection, a switch "Show my private events to the team" that is off by default. Events with `visibility` `private` or `confidential` are stored as busy blocks unless it is on.
- Import only `eventType` `default` and `fromGmail` (travel and reservations). Skip `workingLocation`, `focusTime`, `birthday`; import `outOfOffice` as a busy block. Filter on our side, not with `eventTypes`, so the sync request never changes shape.
- Writable from HQ: events on a two-way calendar where `organizer.self` is true, `locked` is false, `eventType` is `default`, and there are no guests. Everything else is read-only with an "Open in Google Calendar" link.

### 8.2 Field mapping

| HQ field | Google field | Direction | Notes |
|---|---|---|---|
| `id` (UUID) | `id` (UUID as 32 hex) for HQ-made events; `extendedProperties.private.hqEventId` always | HQ to Google | Google-made events keep Google's id; HQ assigns its own UUID and stores the pair. |
| `title` | `summary` | both | |
| `notes` | `description` | both | "Can contain HTML": strip to safe text on the way in; send plain text. |
| `location` | `location` | both | Free text. |
| `all_day`, `start_date`, `end_date` | `start.date`, `end.date` | both | Google's end is exclusive; HQ shows inclusive. |
| `starts_at`, `ends_at` (UTC), `tz` | `start.dateTime` + `start.timeZone`, same for `end` | both | Send offset and zone. If Google omits `timeZone`, use the calendar's. |
| `status` | `status` (`confirmed`, `tentative`, `cancelled`) | both | `cancelled` in Google means deleted. |
| `category` | `colorId` | HQ to Google | Fixed table of 11 colours; ignore colour changes made in Google or map them back, product choice. |
| `show_as_busy` | `transparency` (`opaque`, `transparent`) | both | |
| `private` | `visibility` | Google to HQ | Controls what teammates see. |
| `recurrence` | `recurrence[]`, `recurringEventId`, `originalStartTime` | both, limited in v1 | Section 4.10. |
| `reminder_minutes` | `reminders` | HQ to Google | Popup only. |
| link back | `source.title`, `source.url` | HQ to Google | |
| | `htmlLink`, `hangoutLink`, `conferenceData.entryPoints` | Google to HQ | "Open in Google Calendar" and "Join" buttons. |
| | `attendees[]`, `organizer`, `creator` | Google to HQ | Display and editability only; never written. |
| | `etag`, `updated`, `sequence`, `iCalUID`, `eventType` | Google to HQ | Sync bookkeeping. |

Suggested SQLite tables:

```sql
CREATE TABLE gcal_connection (
  id INTEGER PRIMARY KEY,
  hq_user_id TEXT NOT NULL,
  google_account TEXT,                 -- id of the primary calendar, for display and mismatch checks
  refresh_token_enc BLOB NOT NULL,     -- encrypted at rest
  access_token_enc BLOB, access_expires_at INTEGER,
  granted_scopes TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ok',   -- ok | needs_reconnect | disconnected
  status_reason TEXT, status_at INTEGER
);
CREATE TABLE gcal_calendar (
  id INTEGER PRIMARY KEY,
  connection_id INTEGER NOT NULL REFERENCES gcal_connection(id),
  google_calendar_id TEXT NOT NULL,
  summary TEXT, time_zone TEXT, access_role TEXT,
  mode TEXT NOT NULL,                  -- two_way | read_only | busy_only | off
  sync_token TEXT, last_full_sync_at INTEGER, last_sync_at INTEGER,
  channel_id TEXT, channel_resource_id TEXT, channel_token TEXT, channel_expires_at INTEGER,
  UNIQUE (connection_id, google_calendar_id)
);
CREATE TABLE gcal_event_link (
  hq_event_id TEXT NOT NULL,
  calendar_id INTEGER NOT NULL REFERENCES gcal_calendar(id),
  google_event_id TEXT NOT NULL,
  etag TEXT, google_updated TEXT,
  recurring_event_id TEXT, original_start TEXT,
  writable INTEGER NOT NULL DEFAULT 0,
  local_rev INTEGER NOT NULL DEFAULT 0,   -- bumped by every HQ edit
  pushed_rev INTEGER NOT NULL DEFAULT 0,  -- last revision Google accepted
  pending_delete INTEGER NOT NULL DEFAULT 0,
  UNIQUE (calendar_id, google_event_id),
  UNIQUE (calendar_id, hq_event_id)
);
```

### 8.3 Which side wins

**Google wins a true conflict; HQ never loses the overwritten version.**

A true conflict is the same event changed on both sides between two syncs. It is rare when notifications arrive in seconds and HQ pushes its edits at once.

Why Google wins: her phone is where last-minute truth lands; other people and devices see Google, not HQ; and `If-Match` lets us detect the conflict before we overwrite anything. "Latest timestamp wins" is avoided on purpose: it depends on two clocks and on delivery delay.

Rules:

1. **HQ edit, outbound.** Save locally, bump `local_rev`, send PATCH with `If-Match: <etag>`.
   - 200: store the new `etag`; set `pushed_rev` to the revision we sent.
   - 412: Google changed first. Fetch the event. If the fields HQ changed are untouched in Google's version, re-apply the patch on the new etag. Otherwise keep Google's version, save HQ's as a history entry, and show "This was changed in Google Calendar. Your edit was not applied. Apply it again?"
   - 404 or 410: deleted in Google. Remove from the schedule, keep in history with "Restore" (which inserts a new event).
2. **Google change, inbound.**
   - `etag` equals the stored etag: our own echo. Skip.
   - `local_rev == pushed_rev` (nothing pending): apply.
   - Pending local edit: a conflict; resolve as in the 412 case.
3. **Deletes.** HQ delete: DELETE with `If-Match`; on 412 cancel the delete, re-import Google's version and tell the user. Google delete (`status: "cancelled"`): soft-delete in HQ; if a local edit was pending, keep it in history.
4. Read-only events: never written, so Google always wins.

### 8.4 Loops and duplicates

- **No write-backs from inbound changes.** Applying a Google change never bumps `local_rev`.
- **Echo detection by etag.** Our own PATCH comes back through the notification and the next sync with the etag we already stored.
- **Idempotent inserts.** Client-chosen `id`. A timeout followed by a retry cannot create a second event.
- **Database guards.** The two unique indexes above.
- **Full resync matches before it inserts.** By Google event id first, then by `extendedProperties.private.hqEventId`. Never by title and time.
- **One writer.** A single queue per calendar serializes sync runs and outbound writes, so a sync never interleaves with our own writes.
- **Copies made in Google.** Duplicating an event in Google Calendar may copy `hqEventId` to the copy. If two Google events claim one `hqEventId`, the one whose `id` matches our link keeps it; the other is imported as a new Google-made event.

### 8.5 The loop

```
on connect:
  calendarList.list -> she picks calendars and modes
  per calendar: full sync (timeMin = now - 30 days), store nextSyncToken,
                events.watch -> store channel id, resourceId, token, expiration

on webhook "exists" / every 10 min / after each outbound write:
  incremental sync with syncToken
    410 -> drop the token, full sync
  push pending outbound changes (If-Match)

hourly:  renew channels close to expiry
nightly: optional full reconcile of one calendar at a time, with jitter
```

Full sync after a 410 or a reconnect: fetch everything in the window; upsert by id; any linked event in the window that Google no longer returns is treated as deleted in Google; any HQ event never pushed is pushed.

### 8.6 When the token is revoked or expires

1. Trigger: the token endpoint answers `invalid_grant`, or the Calendar API still answers 401 after one successful refresh.
2. Set the connection to `needs_reconnect` with the time and reason. Stop polling and pushing for its calendars. Stop renewing channels (they cannot be stopped without a token; they run out on their own, and the webhook answers 200 and ignores them).
3. Keep every event and every pending local edit. The schedule keeps working inside HQ.
4. Tell people in plain words. To the founders: "Google Calendar is disconnected for <name> since <time>. Changes are not syncing." To her: one button, "Reconnect Google Calendar".
5. Reconnect uses `prompt=consent` (and `login_hint` with the stored account). After the exchange, read the primary calendar id: if it differs from `google_account`, she picked another account, so treat it as a new connection and ask before linking calendars.
6. On success: drop all sync tokens, run a full sync per calendar, then replay pending local edits with their old etags. Stale ones come back 412 and go through the conflict rule.
7. Repeated failures are the signal to check the project's publishing status first: a weekly cycle means the app is still in Testing.

---

## 9. Rust notes

Crate versions read from crates.io on 2026-12-20. [VERIFIED, crates.io API]

| Crate | Version | Use |
|---|---|---|
| [`oauth2`](https://crates.io/crates/oauth2) | 5.0.0 | Authorization-code flow with PKCE, refresh, revocation. |
| [`google-calendar3`](https://crates.io/crates/google-calendar3) | 7.0.0+20251214 | Generated client. Built from the December 2025 API definition, a year behind the live one (`20261216`), so it may lack newer fields such as `eventLabelVersion`. |
| [`yup-oauth2`](https://crates.io/crates/yup-oauth2) | 12.1.2 | "device", "service account" and "installed" flows; not the web-server redirect flow. |
| [`rrule`](https://crates.io/crates/rrule) | 0.14.0 | Expanding `RRULE` lines locally. |
| [`icalendar`](https://crates.io/crates/icalendar) | 0.17.17 | Building and parsing `.ics` (feed out, secret address in). |
| [`chrono-tz`](https://crates.io/crates/chrono-tz) | 0.10.4 | IANA time zones. |

The surface we need is about ten endpoints. Hand-written `reqwest` calls with `serde` structs taken from section 4 are a reasonable choice and avoid depending on a generated client that lags the API. Whichever way:

- Mark every response struct field `Option` or `#[serde(default)]`. Cancelled events carry almost nothing.
- Deserialize int64 fields from strings (`expiration`).
- Keep `etag` as an opaque string, quotes included.
- Unknown `eventType`, `accessRole` or error `reason` values must not fail parsing.

---

## Open questions

Checklist of what could not be confirmed, most important first.

1. **Scope classes.** Are `calendar.events.owned` and `calendar.calendarlist.readonly` classed sensitive and non-sensitive as recalled? Is `calendar.app.created` non-sensitive (Option N)? Check the console's data-access page or [AUTHPAGE].
2. **Unverified production app.** Confirm on [UNVERIFIED] and [VERIFFAQ] that an External app in production with a sensitive Calendar scope works for under 100 users with only the warning screen, and that the 7-day expiry is limited to Testing.
3. **Her account.** Advanced Protection? Managed by an organization? Either can block an unverified app.
4. **Verification, if we want the warning gone:** current requirements and realistic duration ([VERIFHELP]†, [APPSTATE]).
5. **Quota numbers** for the Calendar API in our project (console), and the text of [QUOTAGUIDE]†.
6. **Push channel lifetime**: default and maximum for `events.watch`, whether a `ttl` entry in `params` is honored, and whether the webhook domain must be registered ([PUSHGUIDE]†).
7. **`If-Match` on `events.patch` and `events.delete`**: confirm with a spike (create, edit in Google, patch with the old etag, expect 412).
8. **Status and reason strings** in section 6.2 ([ERRGUIDE]†), especially 409 on a repeated insert and 410 on a repeated delete.
9. **`calendar.events.owned` on shared calendars**: does it cover a calendar another account created and shared with her as owner?
10. **`sendUpdates` default.** The live definition says `externalOnly`; older documentation said no notifications. We always pass `none`, so only the warning attached to `none` on insert matters, and it concerns events with guests.
11. **`singleEvents=true` with `syncToken`**: expansion horizon for endless series. We avoid it; confirm before anyone changes that.
12. **Google's refresh interval for calendars added by URL**, and caching of the secret iCal address ([URLSUBHELP]†, [ICALHELP]†).
13. **Service-account sharing** (section 3.8) as a no-consent alternative: still workable for consumer accounts in 2026?
14. **Sender-constrained tokens.** A search summary of Google's OAuth pages mentioned "DPoP-bound" refresh tokens obtained with `prompt=consent`. New and optional; not investigated.
15. **OAuth inside the installed web app on iPhone.** The redirect to Google leaves the app window; test that the callback returns her to HQ and that Google does not reject the embedded browser.
16. **Product decision:** whole-calendar mirror, dedicated Campaign calendar, or Option N. This sets the scopes and the privacy posture.

---

## Sources

**Read directly this session (primary)**

- Calendar API discovery document, revision `20261216`: [https://www.googleapis.com/discovery/v1/apis/calendar/v3/rest][D] (same content at `https://calendar-json.googleapis.com/$discovery/rest?version=v3`)
- Google OpenID discovery document: [https://accounts.google.com/.well-known/openid-configuration][OIDC]
- Live calls on 2026-12-20, with made-up credentials only, to `https://www.googleapis.com/calendar/v3/users/me/calendarList`, `https://www.googleapis.com/calendar/v3/calendars/primary/events`, `https://oauth2.googleapis.com/token`, `https://oauth2.googleapis.com/revoke`
- Google auth library for Node.js, OAuth2 client source: [oauth2client.ts][NODEAUTH], [credentials.ts][NODECRED]
- Google APIs Node.js client README: [README.md][NODEREADME]
- Google APIs PHP client, "Using OAuth 2.0 for Web Server Applications": [oauth-web.md][PHPWEB] (Google's own copy of the guide; may trail the live page)
- Google API Java client, webhook constants: [WebhookHeaders.java][JAVAHDR], [ResourceStates.java][JAVASTATES]
- Google API Python client, channel module: [channel.py][PYCHAN]
- Google Workspace Java samples, Calendar sync: [SyncTokenSample.java][JAVASYNC], [ConditionalModificationSample.java][JAVACOND], [ConditionalRetrievalSample.java][JAVACONDGET]
- Google Workspace Apps Script samples: [advanced/calendar.gs][GAS]
- crates.io API for the six crates in section 9
- `collective/icalendar` source (property tables) and the `icalendar` 7.3.3 parser used to validate the feed example: [event.py](https://raw.githubusercontent.com/collective/icalendar/main/src/icalendar/cal/event.py), [calendar.py](https://raw.githubusercontent.com/collective/icalendar/main/src/icalendar/cal/calendar.py)

**Seen only through web search (pages exist; content reported, not read)**

- Choose Google Calendar API scopes: [https://developers.google.com/workspace/calendar/api/auth][AUTHPAGE]
- Using OAuth 2.0 for Web Server Applications: [https://developers.google.com/identity/protocols/oauth2/web-server][WEBSERVER]
- Using OAuth 2.0 to Access Google APIs (refresh token expiration): [https://developers.google.com/identity/protocols/oauth2][OAUTH2]
- OAuth app state overview: [https://developers.google.com/identity/protocols/oauth2/production-readiness/overview][APPSTATE]
- How to handle granular permissions: [https://developers.google.com/identity/protocols/oauth2/resources/granular-permissions][GRANULAR]
- Events: list and Events: insert reference pages: [list](https://developers.google.com/workspace/calendar/api/v3/reference/events/list), [insert](https://developers.google.com/workspace/calendar/api/v3/reference/events/insert)
- Community project in the `googleworkspace` GitHub organization (describes itself as not an officially supported Google product), read directly but secondary: [README.md][GWS]

**Linked from Google's own guide, not opened**

- Unverified apps: [https://support.google.com/cloud/answer/7454865][UNVERIFIED]
- App verification FAQ: [https://support.google.com/cloud/answer/9110914][VERIFFAQ]

**Recalled addresses, not opened and not seen in search results (†)**

- Calendar guides: [sync][SYNCGUIDE], [push][PUSHGUIDE], [quota][QUOTAGUIDE], [errors][ERRGUIDE], [recurring events][RECURGUIDE], [extended properties][EXTPROPS], [etags][ETAGGUIDE]
- Cloud console help: [Manage App Audience][AUDIENCE], [OAuth App Verification Help Center][VERIFHELP]
- Workspace admin help, Calendar use limits: [USELIMITS]
- Google Calendar help: [iCal address][ICALHELP], [add a calendar by URL][URLSUBHELP]
- RFC 5545 (iCalendar) `https://www.rfc-editor.org/rfc/rfc5545`, RFC 7986 (new iCalendar properties) `https://www.rfc-editor.org/rfc/rfc7986`, RFC 7636 (PKCE) `https://www.rfc-editor.org/rfc/rfc7636`, RFC 6749 (OAuth 2.0) `https://www.rfc-editor.org/rfc/rfc6749`

[D]: https://www.googleapis.com/discovery/v1/apis/calendar/v3/rest
[OIDC]: https://accounts.google.com/.well-known/openid-configuration
[NODEAUTH]: https://raw.githubusercontent.com/googleapis/google-auth-library-nodejs/main/src/auth/oauth2client.ts
[NODECRED]: https://raw.githubusercontent.com/googleapis/google-auth-library-nodejs/main/src/auth/credentials.ts
[NODEREADME]: https://raw.githubusercontent.com/googleapis/google-api-nodejs-client/main/README.md
[PHPWEB]: https://raw.githubusercontent.com/googleapis/google-api-php-client/main/docs/oauth-web.md
[JAVAHDR]: https://raw.githubusercontent.com/googleapis/google-api-java-client/main/google-api-client-servlet/src/main/java/com/google/api/client/googleapis/extensions/servlet/notifications/WebhookHeaders.java
[JAVASTATES]: https://raw.githubusercontent.com/googleapis/google-api-java-client/main/google-api-client/src/main/java/com/google/api/client/googleapis/notifications/ResourceStates.java
[PYCHAN]: https://raw.githubusercontent.com/googleapis/google-api-python-client/main/googleapiclient/channel.py
[JAVASYNC]: https://raw.githubusercontent.com/googleworkspace/java-samples/main/calendar/sync/src/main/java/com/google/api/services/samples/calendar/sync/SyncTokenSample.java
[JAVACOND]: https://raw.githubusercontent.com/googleworkspace/java-samples/main/calendar/sync/src/main/java/com/google/api/services/samples/calendar/sync/ConditionalModificationSample.java
[JAVACONDGET]: https://raw.githubusercontent.com/googleworkspace/java-samples/main/calendar/sync/src/main/java/com/google/api/services/samples/calendar/sync/ConditionalRetrievalSample.java
[GAS]: https://raw.githubusercontent.com/googleworkspace/apps-script-samples/main/advanced/calendar.gs
[GWS]: https://raw.githubusercontent.com/googleworkspace/cli/main/README.md
[AUTHPAGE]: https://developers.google.com/workspace/calendar/api/auth
[WEBSERVER]: https://developers.google.com/identity/protocols/oauth2/web-server
[OAUTH2]: https://developers.google.com/identity/protocols/oauth2
[APPSTATE]: https://developers.google.com/identity/protocols/oauth2/production-readiness/overview
[GRANULAR]: https://developers.google.com/identity/protocols/oauth2/resources/granular-permissions
[UNVERIFIED]: https://support.google.com/cloud/answer/7454865
[VERIFFAQ]: https://support.google.com/cloud/answer/9110914
[SYNCGUIDE]: https://developers.google.com/workspace/calendar/api/guides/sync
[PUSHGUIDE]: https://developers.google.com/workspace/calendar/api/guides/push
[QUOTAGUIDE]: https://developers.google.com/workspace/calendar/api/guides/quota
[ERRGUIDE]: https://developers.google.com/workspace/calendar/api/guides/errors
[RECURGUIDE]: https://developers.google.com/workspace/calendar/api/guides/recurringevents
[EXTPROPS]: https://developers.google.com/workspace/calendar/api/guides/extended-properties
[ETAGGUIDE]: https://developers.google.com/workspace/calendar/api/guides/version-resources
[AUDIENCE]: https://support.google.com/cloud/answer/15549945
[VERIFHELP]: https://support.google.com/cloud/answer/13463073
[USELIMITS]: https://support.google.com/a/answer/2905486
[ICALHELP]: https://support.google.com/calendar/answer/37648
[URLSUBHELP]: https://support.google.com/calendar/answer/37100
