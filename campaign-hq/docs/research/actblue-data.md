# ActBlue data: how to get all of the campaign's own data into Campaign HQ

Research date: 2026-12-20. Audience: the engineers writing the Rust ingester and the SQLite mirror, and the founders.

## Bottom line

1. **Read this first: ActBlue's own pages could not be opened from the research session.** `secure.actblue.com`, `support.actblue.com` and `help.actblue.com` are blocked by the session's network settings, and the shared web-search budget ran out part-way. So almost nothing below is tagged [VERIFIED]. The facts come from (a) search-engine extracts of ActBlue's pages and (b) open-source clients on GitHub that talk to ActBlue today, several of which say they checked against live ActBlue data in September to December 2026. Before code depends on a fact, run the 20-minute check in [Verification checklist](#verification-checklist). A founder with an ActBlue login can do it.
2. **There are exactly three ways data comes out of ActBlue**, and we should use all three:
   - the **CSV API** (ask for a CSV for a date range, poll, download). This is the complete record and the one to treat as the source of truth [REPORTED];
   - **webhooks** (ActBlue POSTs JSON to our server for each contribution, refund and recurring cancellation). This is the real-time feed [REPORTED];
   - **manual downloads** from the dashboard (Downloads tab, check reports, Report Builder). This is the fallback and the way to load history on day one [REPORTED].
   There is no general REST API to list or fetch contributions. One implementer found `GET /api/v1/contributions` answers 404 [REPORTED] ([OhioPride PR 236](https://github.com/zachJCG/OhioPride/pull/236)).
3. **The CSV API is small.** `POST https://secure.actblue.com/api/v1/csvs` with HTTP Basic auth (client UUID as the username, client secret as the password) and a JSON body `{csv_type, date_range_start, date_range_end}` returns `202` and an `id`. `GET https://secure.actblue.com/api/v1/csvs/{id}` returns `status` (`in_progress`, then `complete`) and a `download_url` that works for about 10 minutes with no auth [REPORTED] ([ActBlue CSV API docs](https://secure.actblue.com/docs/csv_api), [Parsons client](https://github.com/move-coop/parsons/blob/main/parsons/actblue/actblue.py)).
4. **Four `csv_type` values**: `paid_contributions`, `refunded_contributions`, `cancelled_recurring_contributions`, `managed_form_contributions` [REPORTED] ([ActBlue CSV API docs](https://secure.actblue.com/docs/csv_api)).
5. **Limits to design around**: 10 successful create requests a minute, then a `429` and a 10-minute wait [REPORTED, from ActBlue's page]; one request covers at most 6 months [REPORTED, third-party only]; the start date is inclusive and the end date exclusive [REPORTED].
6. **The contribution CSV has 101 columns, seven of them all named `Reserved`**, and ActBlue adds columns at the end over time (91 columns in older fixtures, 101 in September 2026). Parse by header name, never by position, and handle the duplicate `Reserved` header [REPORTED] ([live header fixture](https://github.com/zachJCG/OhioPride/blob/HEAD/tests/fixtures/actblue-headers.mjs)).
7. **The stable key is the line item.** `Lineitem ID` in the CSVs equals `lineitems[].lineitemId` in webhooks. `Receipt ID` in the CSVs equals `contribution.orderNumber` in webhooks. Make `lineitem_id` the primary key of the mirror and upsert on it; then webhook retries and overlapping CSV pulls can never double-count [REPORTED].
8. **Timestamps in the CSVs are US Eastern wall-clock time with no offset** (`2026-05-09 17:33:08`); webhook timestamps are ISO 8601 with an offset (`2023-06-09T15:59:27-04:00`). Store UTC and convert the CSV values with the `America/New_York` zone, including both daylight-saving changes [REPORTED].
9. **Webhooks are set up in the ActBlue dashboard** (Tools, Integrations, Webhooks), one webhook per event type: "ActBlue Default" (contributions), "ActBlue Default Refunds", "ActBlue Default Cancellations". They use HTTP Basic auth with a username and password we choose, need an `https://` URL, and a request has to be approved before it goes live [REPORTED] ([ActBlue webhook guide](https://secure.actblue.com/docs/webhooks_guide)).
10. **Test the Rust HTTP client against ActBlue early.** One team found on 17 December 2026 that ActBlue's front door answered a correct request with an HTML "ActBlue — Forbidden" 403 purely because of the client's TLS fingerprint (Python urllib3's default context was refused, Python's standard-library context was accepted) [REPORTED, one source] ([Common Cause connector](https://github.com/common-cause/ccef_connections/blob/HEAD/src/ccef_connections/connectors/actblue.py)). Try `reqwest` with both `rustls` and `native-tls` before choosing.

## How to read the confidence tags

| Tag | Meaning in this file |
|---|---|
| [VERIFIED] | Read in full this session on a primary source. Only ActBlue's own GitHub repository qualifies, because its websites were unreachable. |
| [REPORTED] | From a search-engine extract of an ActBlue page, or from third-party code or docs read in full on GitHub. Where it matters the text says which. "Third-party" facts that several independent projects agree on are noted as such. |
| [UNSURE] | From the researcher's prior knowledge or by inference from column names and sample values. Not confirmed this session. Treat as a hypothesis. |

A source link sits next to each claim. Links to `secure.actblue.com`, `support.actblue.com` and `help.actblue.com` were returned by web search this session; they were not opened.

## 1. The three channels at a glance

| Channel | What it gives | Latency | Completeness | Use it for |
|---|---|---|---|---|
| CSV API | Paid contributions, refunds, cancelled recurring series, contributions through forms we manage | Minutes (ask, poll, download) | Full row detail, including fee, disbursement, check, refund and recovery columns | Nightly reconcile, backfill, the financial dashboard |
| Webhooks | One JSON POST per contribution, refund, recurring cancellation | Seconds | No fee column documented, no disbursement IDs, no donor ID (see section 9) | Live totals, thank-you flows, DM automation triggers |
| Manual downloads | The same CSVs by hand, plus check-level reports and custom reports | Manual | Same as CSV API for contributions | First import, recovery if credentials are lost |

One research note that went to primary sources on 2026-12-02 states that ActBlue itself says to treat its CSVs, not its webhooks, as the source of truth for compliance [REPORTED] ([Patron research note](https://github.com/fubfrug/patron/blob/HEAD/docs/research/tec-actblue-square.md)).

## 2. The CSV API

### 2.1 Credentials

| Item | Finding | Tag |
|---|---|---|
| What you get | A **client UUID** (acts as the username) and a **client secret** (acts as the password) | [REPORTED] ([ActBlue help: CSV API](https://help.actblue.com/hc/en-us/articles/16870067970455-CSV-API)) |
| Where | An "API Credentials" tab in the entity's ActBlue dashboard | [REPORTED] (same article) |
| Menu path | Sources disagree: "Admin, then API Credentials" ([kitworkflows guide](https://www.kitworkflows.com/guides/actblue-export-data-cleaning/actblue-export-data-cleaning-crm-integration/)) versus "Dashboard, Tools, API credentials" ([csc-filer-kit script](https://github.com/aina-votes/csc-filer-kit/blob/HEAD/.claude/skills/csc-filer/tools/actblue_pull.py)) | [UNSURE] |
| Who can create them | Not confirmed. Expect it to need an admin on the entity's dashboard | [UNSURE] |
| Scope | One credential belongs to one entity (one campaign committee or organization). A group with two entities needs two credentials; a credential for one entity returned no rows for the other | [REPORTED] ([Common Cause PR 5](https://github.com/common-cause/ccef_connections/pull/5)) |
| Is the secret shown only once? | Not confirmed. Assume yes: store it in the server's secret store the moment it is created | [UNSURE] |

### 2.2 Authentication and base URL

- Base URL: `https://secure.actblue.com/api/v1` [REPORTED] ([ActBlue CSV API docs](https://secure.actblue.com/docs/csv_api); also hard-coded in [Parsons](https://github.com/move-coop/parsons/blob/main/parsons/actblue/actblue.py), [4US](https://github.com/Schweitzer-Labs/4US-Backend/blob/HEAD/services/src/clients/actblue/actblue.client.ts) and [OhioPride](https://github.com/zachJCG/OhioPride/blob/HEAD/lib/actblue.mjs)).
- Auth: HTTP Basic. `Authorization: Basic base64(client_uuid + ":" + client_secret)` on both endpoints [REPORTED] (the ActBlue help article says the UUID is "your username" and the secret "your password", used "in the POST request Authorization header"; five independent clients do exactly this).
- Send `Content-Type: application/json` and `Accept: application/json` [REPORTED, third-party clients].
- There is no OAuth flow and no "who am I" endpoint. A cheap way to test a credential without starting an export: `GET /csvs/00000000-0000-0000-0000-000000000000` answers `404` "CSV request not found" when the credential is good and `401` (JSON body) when it is bad [REPORTED, one source] ([Common Cause connector](https://github.com/common-cause/ccef_connections/blob/HEAD/src/ccef_connections/connectors/actblue.py)).

### 2.3 Endpoints

| Step | Request | Success | Tag |
|---|---|---|---|
| Create CSV | `POST https://secure.actblue.com/api/v1/csvs` with a JSON body | `202 Accepted`, JSON with `id` | [REPORTED] (ActBlue's page, via search extract: "Create CSV endpoint URL: https://secure.actblue.com/api/v1/csvs Method: POST Successful Response Code: 202 (Accepted)") |
| Get CSV | `GET https://secure.actblue.com/api/v1/csvs/{id}` | `200`, JSON with `id`, `status`, `download_url` | [REPORTED] (four third-party clients) |
| Download | `GET {download_url}` with **no** Authorization header | The CSV file | [REPORTED] |

Request body:

```json
{
  "csv_type": "paid_contributions",
  "date_range_start": "2026-12-01",
  "date_range_end": "2026-12-20"
}
```

Response shapes. These are illustrations built from what the clients parse, not copied from ActBlue's page:

```json
{ "id": "5f0c2a1e-0000-0000-0000-000000000000" }
```

```json
{ "id": "5f0c2a1e-0000-0000-0000-000000000000", "status": "in_progress", "download_url": null }
```

```json
{ "id": "5f0c2a1e-0000-0000-0000-000000000000", "status": "complete", "download_url": "https://<signed storage link>" }
```

- `status` values seen: `in_progress` and `complete` [REPORTED] ([OhioPride client, "verified live 2026-09-08"](https://github.com/zachJCG/OhioPride/blob/HEAD/lib/actblue.mjs), [csc-filer-kit](https://github.com/aina-votes/csc-filer-kit/blob/HEAD/.claude/skills/csc-filer/tools/actblue_pull.py)). No source documents a failure status. Treat any other value, or a missing `download_url` when the status is not `in_progress`, as failed.
- `download_url` is reported to be a signed S3 link [REPORTED, one source] (OhioPride).
- The id is a UUID-shaped string [REPORTED, third-party].

### 2.4 `csv_type` values

| `csv_type` | What the file contains | Columns | Tag |
|---|---|---|---|
| `paid_contributions` | "paid, non-refunded contributions to the entity (campaign or organization) you created the credential for, during the specified date range". One row per payment, so each monthly or weekly instalment is its own row | 101 (section 3.1) | [REPORTED] ([ActBlue CSV API docs](https://secure.actblue.com/docs/csv_api); [Parsons docstring](https://github.com/move-coop/parsons/blob/main/parsons/actblue/actblue.py)) |
| `refunded_contributions` | "contributions to your entity that were refunded, during the specified date range". Same columns as paid, with `Refund ID` and `Refund Date` filled | Same 101 | [REPORTED] (Parsons docstring; [OhioPride](https://github.com/zachJCG/OhioPride/blob/HEAD/lib/actblue.mjs)) |
| `managed_form_contributions` | "contributions made through any form that is managed by your entity, during the specified date range - including contributions to other entities via that form if it is a tandem form" | Same 101 [UNSURE]; the `Managed Entity Name` columns are filled | [REPORTED] (Parsons docstring) |
| `cancelled_recurring_contributions` | One row per cancelled recurring series | 49, a different layout (section 3.2) | [REPORTED] (ActBlue's page lists the value; layout from [OhioPride](https://github.com/zachJCG/OhioPride/blob/HEAD/tests/fixtures/actblue-headers.mjs) and [Common Cause PR 5](https://github.com/common-cause/ccef_connections/pull/5)) |

Not confirmed: whether "during the specified date range" for refunds means the refund date or the original contribution date, and the same question for cancellations [UNSURE]. Design for either: pull overlapping windows and upsert.

### 2.5 Dates, range and time zone

| Item | Finding | Tag |
|---|---|---|
| Parameter names | `date_range_start`, `date_range_end` | [REPORTED] (ActBlue's page) |
| Format | `YYYY-MM-DD`. A bad value returns an error that asks for "a valid date in YYYY-MM-DD format" | [REPORTED] (ActBlue's page, via search extract) |
| Inclusive or exclusive | Start inclusive, end exclusive. To get all of January, send `2026-01-01` to `2026-02-01` | [REPORTED] (Parsons docstring; Common Cause connector) |
| Maximum range | 6 months per request | [REPORTED, third-party only] ([OhioPride](https://github.com/zachJCG/OhioPride/blob/HEAD/lib/actblue.mjs): "ActBlue caps a single CSV request at six months"; [csc-filer-kit](https://github.com/aina-votes/csc-filer-kit/blob/HEAD/.claude/skills/csc-filer/tools/actblue_pull.py): "The date range must be 6 months or less") |
| Time zone of the timestamps inside the CSV | US Eastern wall clock, no offset. One team matched 145 exported rows against known instants "to the second" using `America/New_York` | [REPORTED, one source] ([OhioPride sync notes](https://github.com/zachJCG/OhioPride/blob/HEAD/docs/actblue-sync.md)) |
| Time zone the date range is cut in | Not confirmed. Assume Eastern | [UNSURE] |
| Full ISO timestamps in the range fields | One client sends `2026-09-08T00:00:00.000Z` style values and reports that it works. Do not rely on it; send plain dates | [REPORTED, one source] |

### 2.6 Rate limits

- The create endpoint allows **10 successful requests per minute**. Past that the API answers **`429`** and "you will need to wait 10 minutes before making further requests". ActBlue says the limits may change, so clients should handle `429` and slow down [REPORTED] ([ActBlue CSV API docs](https://secure.actblue.com/docs/csv_api), via search extract; the same figures are in the [Patron research note](https://github.com/fubfrug/patron/blob/HEAD/docs/research/tec-actblue-square.md)).
- No limit on the status endpoint is documented in what was retrieved [UNSURE]. Poll every 3 to 5 seconds with backoff.
- Every POST starts a real export job on ActBlue's side, so never retry a POST blindly; retry only on `429` or a network failure where no `id` came back [REPORTED] ([Common Cause connector](https://github.com/common-cause/ccef_connections/blob/HEAD/src/ccef_connections/connectors/actblue.py)).

### 2.7 Download URL lifetime

The URL is "valid for 10 minutes after retrieval" and anyone holding it can download the file until it expires, so never log it [REPORTED] ([Parsons docstring](https://github.com/move-coop/parsons/blob/main/parsons/actblue/actblue.py); Common Cause and Patron notes say the same). If the download fails after expiry, call the status endpoint again or start a new export [UNSURE which].

### 2.8 Errors

| HTTP | When | Body | Tag |
|---|---|---|---|
| `401` | Wrong UUID or secret, or a revoked credential | JSON | [REPORTED] (Common Cause connector; OhioPride notes) |
| `403` with an HTML page titled "ActBlue — Forbidden" | The edge refused the client before auth (TLS fingerprint, see Bottom line 10) | HTML, not JSON | [REPORTED, one source] |
| `404` "CSV request not found" | Unknown CSV id | JSON | [REPORTED, one source] |
| `4xx` with a message that `date_range_start` or `date_range_end` is invalid | Bad date | Asks for `YYYY-MM-DD` | [REPORTED] (ActBlue's page; exact status code not retrieved) |
| `429` | More than 10 creates in a minute | Wait 10 minutes | [REPORTED] (ActBlue's page) |
| `5xx` | ActBlue side | Retry the status poll a few times | [UNSURE] |

### 2.9 File format

| Property | Finding | Tag |
|---|---|---|
| Encoding | UTF-8 with a byte-order mark; strip it | [REPORTED] (Common Cause decodes `utf-8-sig`) |
| Line endings | CRLF | [REPORTED, one source] (OhioPride fixture notes) |
| Quoting | Standard CSV: fields with commas, quotes or newlines are wrapped in double quotes, quotes doubled | [REPORTED] |
| Booleans | `t` and `f`; blank means not applicable | [REPORTED] (Parsons and OhioPride fixtures) |
| Money | Decimal dollars as text, `25.00` | [REPORTED] |
| Timestamps | `YYYY-MM-DD HH:MM:SS`, Eastern, no offset. `Check Date` is a bare date | [REPORTED] |
| Duplicate headers | `Reserved` appears 7 times | [REPORTED] |
| Empty range | Not confirmed; expect a header-only file | [UNSURE] |

### 2.10 Recommended ingester behaviour (Rust)

1. Keep a watermark per `csv_type`. Each run asks for `[watermark minus 7 days, tomorrow)` and upserts on `lineitem_id`. Overlap is free because the key is stable.
2. Three or four POSTs per run (paid, refunded, cancelled, and managed forms if the campaign manages tandem forms). That stays far below 10 a minute.
3. Backfill history in windows of at most 180 days, oldest first, no more than 8 creates a minute.
4. On `429`, stop all ActBlue calls for 10 minutes.
5. Poll the status endpoint until `download_url` is present; give up after 10 minutes and record the failure.
6. Download immediately, without the auth header. Save the raw file (it holds donor PII: encrypt at rest, restrict access) and the `id` in a `csv_pulls` table before parsing.
7. Parse with the `csv` crate reading headers as a list, not a map, because of the repeated `Reserved`. Build `HashMap<header, first index>` for the non-reserved names. Log any header not known to the code instead of failing: ActBlue appends columns.
8. Convert timestamps from `America/New_York` with `chrono-tz`.
9. Run a credential check (the nil-UUID `GET`) from the Settings screen so a non-technical user sees "ActBlue is connected" or a plain reason.

## 3. CSV column reference

### 3.1 Contribution CSV: `paid_contributions`, `refunded_contributions`, `managed_form_contributions`

The header below is the live header recorded on 2026-09-08 by one project [REPORTED] ([fixture](https://github.com/zachJCG/OhioPride/blob/HEAD/tests/fixtures/actblue-headers.mjs)). It is corroborated three ways: the first 91 names match the [Parsons test file](https://github.com/move-coop/parsons/blob/main/test/test_actblue/test_csv_data.csv) exactly and in order; all 94 non-reserved names match the [Parsons docstring](https://github.com/move-coop/parsons/blob/main/parsons/actblue/actblue.py) and the [orestarblue struct](https://github.com/rgalanakis/orestarblue/blob/HEAD/csvtypes.go) in order; a [2020 copy](https://github.com/signedcodes/www/blob/HEAD/actblue.go) differs only in column 64, then `Reserved`, now `Card Type`.

The exact header line:

```text
Receipt ID,Date,Amount,Recurring Total Months,Recurrence Number,Recipient,Fundraising Page,Fundraising Partner,Reference Code 2,Reference Code,Donor First Name,Donor Last Name,Donor Addr1,Donor Addr2,Donor City,Donor State,Donor ZIP,Donor Country,Donor Occupation,Donor Employer,Donor Email,Donor Phone,New Express Signup,Comments,Check Number,Check Date,Employer Addr1,Employer Addr2,Employer City,Employer State,Employer ZIP,Employer Country,Donor ID,Fundraiser ID,Fundraiser Recipient ID,Fundraiser Contact Email,Fundraiser Contact First Name,Fundraiser Contact Last Name,Partner ID,Partner Contact Email,Partner Contact First Name,Partner Contact Last Name,Reserved,Lineitem ID,AB Test Name,AB Variation,Recipient Committee,Recipient ID,Recipient Gov ID,Recipient Election,Reserved,Payment ID,Payment Date,Disbursement ID,Disbursement Date,Recovery ID,Recovery Date,Refund ID,Refund Date,Fee,Recur Weekly,ActBlue Express Lane,Reserved,Card Type,Reserved,Reserved,Reserved,Reserved,Mobile,Recurring Upsell Shown,Recurring Upsell Succeeded,Double Down,Smart Recurring,Monthly Recurring Amount,Apple Pay,Card Replaced by Account Updater,ActBlue Express Donor,Custom Field 1 Label,Custom Field 1 Value,Donor US Passport Number,Text Message Opt In,Gift Identifier,Gift Declined,Shipping Addr1,Shipping City,Shipping State,Shipping Zip,Shipping Country,Weekly Recurring Amount,Smart Boost Amount,Smart Boost Shown,Bump Recurring Seen,Bump Recurring Succeeded,Weekly to Monthly Rollover Date,Weekly Recurring Sunset,Recurring Type,Recurring Pledged,Paypal,Kind,Managed Entity Name,Managed Entity Committee Name
```

A different project counted 96 columns in `paid_contributions` on 2026-09-29 [REPORTED] ([Common Cause PR 5](https://github.com/common-cause/ccef_connections/pull/5)). The two counts were not reconciled (the layout may differ by entity type, or the count was taken after duplicate headers collapsed). This is one more reason to read by name.

**The header strings are [REPORTED]. The meanings are [UNSURE] unless marked**: ActBlue's own definitions page was not retrieved, so the "Meaning" column is the researcher's reading of the name plus the sample values in the fixtures. Examples come from fixture rows (fake people, realistic shapes).

| # | Header | Meaning | Format and example |
|---|---|---|---|
| 1 | `Receipt ID` | ActBlue's order number for the contribution. Equals `contribution.orderNumber` in webhooks. One project models every recurring instalment as having its own receipt [REPORTED, one source] | Text, `AB` then digits: `AB12345678` |
| 2 | `Date` | When this payment was made | Eastern timestamp: `2020-01-01 04:33:42` |
| 3 | `Amount` | Dollars to this recipient on this line | Decimal: `25.00` |
| 4 | `Recurring Total Months` | Length of the recurring pledge. Blank for one-time | `36`, `unlimited`, or blank |
| 5 | `Recurrence Number` | Which instalment this row is. `1` for a one-time gift and for the first instalment [REPORTED] ([Patron note](https://github.com/fubfrug/patron/blob/HEAD/docs/research/tec-actblue-square.md)) | Integer: `4` |
| 6 | `Recipient` | Display name of the receiving entity | `Ohio Pride PAC` |
| 7 | `Fundraising Page` | The contribution form (its URL name) | `ohio-pride-pac` |
| 8 | `Fundraising Partner` | Partner organisation tied to the form, if any | Text or blank |
| 9 | `Reference Code 2` | The `refcode2` value on the link | Text or blank |
| 10 | `Reference Code` | The `refcode` value on the link | `website_donate_25` |
| 11 | `Donor First Name` | | Text |
| 12 | `Donor Last Name` | | Text |
| 13 | `Donor Addr1` | Street address | Text |
| 14 | `Donor Addr2` | Second address line. Not present in webhooks | Text or blank |
| 15 | `Donor City` | | Text |
| 16 | `Donor State` | Two-letter state. Normalise case | `OH` |
| 17 | `Donor ZIP` | 5 digits or ZIP+4 | `45202`, `45202-1234` |
| 18 | `Donor Country` | Full name, not a code | `United States` |
| 19 | `Donor Occupation` | | Text |
| 20 | `Donor Employer` | | Text |
| 21 | `Donor Email` | May be blank on forms the entity does not manage [REPORTED] (Patron note) | Text |
| 22 | `Donor Phone` | Digits only in fixtures | `5135550100` |
| 23 | `New Express Signup` | Donor created an ActBlue Express account with this gift | `t` / `f` |
| 24 | `Comments` | Free text | Text or blank |
| 25 | `Check Number` | Number of the ActBlue disbursement check that paid this out | Text or blank |
| 26 | `Check Date` | Date of that check | Date: `2020-01-05` |
| 27 | `Employer Addr1` | Employer address, collected where a state requires it | Text or blank |
| 28 | `Employer Addr2` | | Text or blank |
| 29 | `Employer City` | | Text or blank |
| 30 | `Employer State` | | Text or blank |
| 31 | `Employer ZIP` | | Text or blank |
| 32 | `Employer Country` | | Text or blank |
| 33 | `Donor ID` | ActBlue's identifier for the donor. Not in webhooks [REPORTED] (Patron note). Scope (global or per entity) not confirmed | Integer text: `900001` |
| 34 | `Fundraiser ID` | ID of the person or group who created the form | Text or blank |
| 35 | `Fundraiser Recipient ID` | | Text or blank |
| 36 | `Fundraiser Contact Email` | Email of the form's creator | Text or blank |
| 37 | `Fundraiser Contact First Name` | | Text or blank |
| 38 | `Fundraiser Contact Last Name` | | Text or blank |
| 39 | `Partner ID` | | Text or blank |
| 40 | `Partner Contact Email` | | Text or blank |
| 41 | `Partner Contact First Name` | | Text or blank |
| 42 | `Partner Contact Last Name` | | Text or blank |
| 43 | `Reserved` | Unused | Blank |
| 44 | `Lineitem ID` | **Unique ID of this line. Use as the primary key.** Equals `lineitems[].lineitemId` in webhooks [REPORTED] | Integer text: `123456789` |
| 45 | `AB Test Name` | Name of the A/B test the donor was in | Text or blank |
| 46 | `AB Variation` | Variation shown | Text or blank |
| 47 | `Recipient Committee` | Legal committee name. Equals `lineitems[].committeeName` | `ActBlue Federal` |
| 48 | `Recipient ID` | ActBlue entity ID of the recipient. Equals `lineitems[].entityId` | Integer text: `1234` |
| 49 | `Recipient Gov ID` | Government committee ID (FEC ID for federal). Equals `lineitems[].fecId` | `C001231234` or blank |
| 50 | `Recipient Election` | Election the gift is designated to | Text or blank |
| 51 | `Reserved` | Unused. One fixture shows `f` here | |
| 52 | `Payment ID` | ID of the card or PayPal charge | Integer text: `987654321` |
| 53 | `Payment Date` | When the charge was made | Eastern timestamp |
| 54 | `Disbursement ID` | ID of the payout batch that sent this money to the campaign. Blank until paid out | Integer text or blank |
| 55 | `Disbursement Date` | When it was paid out | Eastern timestamp or blank |
| 56 | `Recovery ID` | ID of a recovery: ActBlue taking back money it had already paid out (refund or dispute after disbursement) | Text or blank |
| 57 | `Recovery Date` | | Timestamp or blank |
| 58 | `Refund ID` | ID of the refund. Filled in `refunded_contributions` [REPORTED] (OhioPride) | Text or blank |
| 59 | `Refund Date` | | Timestamp or blank |
| 60 | `Fee` | ActBlue's processing fee on this line, in dollars. `0.08` on a `2.00` gift in one fixture | Decimal: `0.08` |
| 61 | `Recur Weekly` | Weekly recurring | `t` / `f` / blank |
| 62 | `ActBlue Express Lane` | Given through an Express Lane link | `t` / `f` |
| 63 | `Reserved` | | |
| 64 | `Card Type` | Card brand. Was `Reserved` in 2020 | `visa` |
| 65 to 68 | `Reserved` (four times) | | |
| 69 | `Mobile` | Given on a phone | `t` / `f` |
| 70 | `Recurring Upsell Shown` | The "make it monthly" pop-up was shown | `t` / `f` / blank |
| 71 | `Recurring Upsell Succeeded` | Donor accepted it | `t` / `f` / blank |
| 72 | `Double Down` | Donor accepted a "double down" prompt | `t` / `f` / blank |
| 73 | `Smart Recurring` | Came through the Smart Recurring feature | `t` / `f` / blank |
| 74 | `Monthly Recurring Amount` | Monthly amount pledged | Decimal: `0.00` |
| 75 | `Apple Pay` | Paid with Apple Pay | `t` / `f` |
| 76 | `Card Replaced by Account Updater` | Card details were refreshed automatically | `t` / `f` / blank |
| 77 | `ActBlue Express Donor` | Donor has an ActBlue Express account | `t` / `f` |
| 78 | `Custom Field 1 Label` | Label of the form's custom question. Only one custom field fits in the CSV; webhooks carry a list | Text or blank |
| 79 | `Custom Field 1 Value` | Donor's answer | Text or blank |
| 80 | `Donor US Passport Number` | For US citizens giving from abroad. Sensitive: do not show in the app | Text or blank |
| 81 | `Text Message Opt In` | SMS consent. Equals `contribution.textMessageOption` | `unknown`, `opt_in`, `opt_out` [REPORTED] |
| 82 | `Gift Identifier` | Merchandise item ID | Text or blank |
| 83 | `Gift Declined` | Donor declined the merchandise | `t` / `f` / blank |
| 84 | `Shipping Addr1` | Merchandise shipping address | Text or blank |
| 85 | `Shipping City` | | |
| 86 | `Shipping State` | | |
| 87 | `Shipping Zip` | | |
| 88 | `Shipping Country` | | |
| 89 | `Weekly Recurring Amount` | Weekly amount pledged | Decimal or blank |
| 90 | `Smart Boost Amount` | Extra amount added through Smart Boost | Decimal or blank |
| 91 | `Smart Boost Shown` | Smart Boost prompt was shown | `t` / `f` / blank |
| 92 | `Bump Recurring Seen` | Donor saw the prompt to raise an existing recurring gift | `t` / `f` / blank |
| 93 | `Bump Recurring Succeeded` | Donor raised it | `t` / `f` / blank |
| 94 | `Weekly to Monthly Rollover Date` | When a weekly pledge switches to monthly | Date or blank |
| 95 | `Weekly Recurring Sunset` | When a weekly pledge ends | Date or blank |
| 96 | `Recurring Type` | Kind of recurring pledge | `forever` or blank [REPORTED, fixture] |
| 97 | `Recurring Pledged` | Number of instalments pledged | `1` for one-time, `forever` for open-ended [REPORTED, fixture] |
| 98 | `Paypal` | Paid with PayPal | `t` / `f` |
| 99 | `Kind` | Kind of form. Equals `form.kind` | `page`, `event` [REPORTED, fixture] |
| 100 | `Managed Entity Name` | Entity that manages the form | Text or blank |
| 101 | `Managed Entity Committee Name` | Its committee name | Text or blank |

Column history, for anyone reading older files [REPORTED]: 91 columns ending at `Smart Boost Shown` (2020, with column 64 `Reserved`); column 64 became `Card Type`; columns 92 to 101 were appended later.

### 3.2 Cancelled recurring CSV: `cancelled_recurring_contributions`

49 columns, live header recorded 2026-09-08 [REPORTED] ([fixture](https://github.com/zachJCG/OhioPride/blob/HEAD/tests/fixtures/actblue-headers.mjs)). A second project confirms independently that this export alone carries `Credit Card Expiration`, `Cancelled On` and `Cancelation Reason` [REPORTED] ([Common Cause PR 5](https://github.com/common-cause/ccef_connections/pull/5)). Two spellings are ActBlue's own and must be matched exactly: `Cancelation Reason` (one "l") and `Managed Entitity Name` (extra "ti").

```text
Receipt ID,Recurrence Amount,Total Amount,Initial Pledge Length,Recurrence Frequency,Initial Contribution Date,Cancelled On,Express Donor,Donor First Name,Donor Last Name,Donor Address,Donor City,Donor State,Donor ZIP,Donor Country,Donor Occupation,Donor Employer,Donor Email,Donor Phone,Reference Code,Bump Recurring Seen,Bump Recurring Succeeded,Contribution Form,Credit Card Expiration,Recurring Period,Recurring Duration,AB Test Name,Weekly Recurring Sunset,Is Paypal,Is Mobile,AB Test Variation,With Express Lane,Express Sign Up,Text Message Option,Gift Declined,Gift Identifier,Smart Boost Amount,Recur Completed,Cancelation Reason,Is Eligible For Express Lane,Sequence,FEC Id,Committee Name,Recurring Amount,Form Name,Form Kind,Managed Entitity Name,Managed Entity Committee Name,Owner Email
```

| # | Header | Meaning [UNSURE unless marked] | Example (fixture) |
|---|---|---|---|
| 1 | `Receipt ID` | Receipt of the series (its first contribution) | `AB300000101` |
| 2 | `Recurrence Amount` | Amount of each instalment | `19.69` |
| 3 | `Total Amount` | Total given across the series before cancellation | `39.38` |
| 4 | `Initial Pledge Length` | Pledged length | `unlimited` |
| 5 | `Recurrence Frequency` | | `monthly` |
| 6 | `Initial Contribution Date` | When the series started | `2026-04-16 12:10:46` |
| 7 | `Cancelled On` | When it was cancelled | `2026-06-01 10:00:00` |
| 8 | `Express Donor` | | `f` |
| 9 to 19 | `Donor First Name`, `Donor Last Name`, `Donor Address`, `Donor City`, `Donor State`, `Donor ZIP`, `Donor Country`, `Donor Occupation`, `Donor Employer`, `Donor Email`, `Donor Phone` | Note `Donor Address`, not `Donor Addr1` | |
| 20 | `Reference Code` | | `website_founding_stonewall` |
| 21, 22 | `Bump Recurring Seen`, `Bump Recurring Succeeded` | | |
| 23 | `Contribution Form` | Form name | `ohio-pride-pac` |
| 24 | `Credit Card Expiration` | Useful for "why did it lapse" analysis | `MM/YYYY` in webhook samples |
| 25 | `Recurring Period` | | `monthly` |
| 26 | `Recurring Duration` | | `forever` |
| 27, 31 | `AB Test Name`, `AB Test Variation` | | |
| 28 | `Weekly Recurring Sunset` | | |
| 29, 30 | `Is Paypal`, `Is Mobile` | | |
| 32, 33 | `With Express Lane`, `Express Sign Up` | | |
| 34 | `Text Message Option` | | `unknown` |
| 35, 36 | `Gift Declined`, `Gift Identifier` | | |
| 37 | `Smart Boost Amount` | | |
| 38 | `Recur Completed` | Instalments paid before cancellation | `2` |
| 39 | `Cancelation Reason` | Why it ended | `donor_request` [REPORTED, fixture]; other values not known |
| 40 | `Is Eligible For Express Lane` | | |
| 41 | `Sequence` | | `2` |
| 42 | `FEC Id` | | |
| 43 | `Committee Name` | | `Ohio Pride PAC` |
| 44 | `Recurring Amount` | | `19.69` |
| 45, 46 | `Form Name`, `Form Kind` | | `ohio-pride-pac`, `page` |
| 47, 48 | `Managed Entitity Name`, `Managed Entity Committee Name` | | |
| 49 | `Owner Email` | Email of the form's owner | |

There is **no `Lineitem ID` column** in this file. Key cancellations on `Receipt ID` [REPORTED] (a Community Tech Alliance pull request names `Receipt_ID` as the merge key for cancelled recurring and `Lineitem_ID` for refunds: [dbt-cta PR 522](https://github.com/community-tech-alliance/dbt-cta/pull/522), seen through search only).

This layout mirrors the webhook JSON key by key (`contributionForm`, `creditCardExpiration`, `recurringPeriod`, `recurringDuration`, `withExpressLane`, `expressSignup`, `textMessageOption`, `isEligibleForExpressLane`, `sequence`, `fecId`, `committeeName`, form `name`, `kind`, `ownerEmail`). That suggests the file is a flattened cancellation webhook [UNSURE, inference].

### 3.3 Manual exports from the dashboard

| Export | Where | What is known | Tag |
|---|---|---|---|
| Contribution CSV for a date range | Dashboard, "Downloads" tab | ActBlue's help centre says the Downloads tab offers date-range CSVs and refunded contributions. The column layout is expected to be the same 101-column file as the API's `paid_contributions`; this was not confirmed on ActBlue's page | [REPORTED] for the tab ([How do I download my Core ActBlue fundraising data?](https://help.actblue.com/hc/en-us/articles/16870104426135-How-do-I-download-my-fundraising-data), [Download Contribution Data](https://support.actblue.com/campaigns/the-dashboard/download-contribution-data/)); [UNSURE] for "same layout" |
| Cancelled recurring CSV | Dashboard download | Covers only the **last 60 days**. The API has no such limit documented, so use the API for history | [REPORTED] ([How can I download recurring data? (Core ActBlue)](https://help.actblue.com/hc/en-us/articles/16870066688407-how-can-i-download-recurring-data)) |
| CSV for one disbursement check | Dashboard, "Reporting", then download the CSV for the check | Same column names as section 3.1 (the converter built on it reads the same 94 named columns) | [REPORTED] ([orestarblue README](https://github.com/rgalanakis/orestarblue/blob/HEAD/README.md)) |
| Custom report (Report Builder) | Dashboard | A custom report labels the receipt column `Order Number`, not `Receipt ID`, and its columns are whatever the user picked. Accept `Order Number` as an alias on import | [REPORTED, one source] ([OhioPride code](https://github.com/zachJCG/OhioPride/blob/HEAD/lib/actblue.mjs)); ActBlue's pages on it were not read: [Report Builder docs](https://secure.actblue.com/docs/report_builder), [How do I build a custom report](https://help.actblue.com/hc/en-us/articles/16870091011735-How-do-I-build-a-custom-report) |
| Contribution Search | Dashboard tab | A search screen for single contributions; not read | [REPORTED] (title only: [Understanding Your Contribution Search Tab](https://help.actblue.com/hc/en-us/articles/16870094881687-Understanding-Your-Contribution-Search-Tab)) |

Import rule for the app's "Upload an ActBlue file" button: detect the file kind from its header row (`Lineitem ID` present means a contribution file; `Cancelled On` present means a cancellation file; `Order Number` without `Receipt ID` means a custom report), map by name, and show the user which kind was recognised and how many rows were new.

## 4. Webhooks

### 4.1 Types

ActBlue's guide names these webhook types: **ActBlue Default**, **ActionKit 2.0** and **Blue State Digital** [REPORTED] ([Guide to ActBlue Webhook Types](https://secure.actblue.com/docs/webhooks_guide), via search extract). For our own endpoint the guide says to pick ActBlue Default: "ActBlue Default webhooks can send notifications about contributions to a number of different third-party services, as well as your own custom endpoints."

The Default family covers three events, each requested as its own webhook [REPORTED] (ActBlue's guide: "contributions, refunds, or recurring contribution cancellations"; the type names come from the [ActionKit manual](https://docs.actionkit.com/docs/manual/integrations.html), read in a [GitHub copy](https://github.com/markristaino/rst_markdown_test_ak/blob/HEAD/integrations.md)):

| Webhook type to select | Fires when |
|---|---|
| `ActBlue Default` | A contribution is made, including each recurring instalment |
| `ActBlue Default Refunds` | A contribution is refunded |
| `ActBlue Default Cancellations` | A recurring contribution is cancelled |

No other event types (disbursement, chargeback, donor update) were found [UNSURE]. Third-party code does read `disbursedAt` and `recoveredAt` on line items (section 4.5), so later states may arrive as re-sent contribution payloads; this is not confirmed.

The same guide is summarised by search as saying ActBlue "does not currently have a supported API" and that webhooks notify you of an event rather than answer questions [REPORTED, wording not checked]. That fits section 1: webhooks plus the CSV API are all there is.

### 4.2 How to turn them on

1. In the campaign's ActBlue dashboard open **Tools, then Integrations, then Webhooks** [REPORTED] (ActBlue's guide, via search extract: "under the 'Integrations' tab under the 'Tools' heading, then select 'Webhooks'").
2. Request a new webhook, choose the type, and give three things: an **endpoint URL that starts with `https://`**, a **username** and a **password** [REPORTED] (ActBlue's guide).
3. Repeat for Refunds and Cancellations. They may reuse the same URL, username and password [REPORTED] (ActBlue's guide; ActionKit manual).
4. The request is not live at once. The help-centre article describes requests appearing on the "Webhook Integrations" page under "Requested", where an admin opens them with Edit to review; vendor guides say ActBlue approves webhooks manually and emails when one is active [REPORTED] ([Setting Up a Webhook Integration](https://help.actblue.com/hc/en-us/articles/16870059784599-setting-up-a-webhook-integration); [Scale to Win guide](https://support.scaletowin.com/act-blue-integrations-how-to-set-up)). Who approves (a campaign admin, ActBlue staff, or both) and how long it takes were not confirmed [UNSURE]. Plan for days, not minutes.
5. The same page shows the account's **Entity ID**, which vendors ask for [REPORTED]. Store it: it is the `entityId` on our line items.
6. **Backfill**: when a webhook is set up for the first time and the account already has contributions, ActBlue can replay past contributions to the endpoint [REPORTED] (ActBlue's guide: "you can receive these notifications with our backfill feature"; the ActionKit manual describes asking ActBlue to run it). Whether the backfill is self-service and how far back it goes was not confirmed [UNSURE]. We do not need it: the CSV API backfills better.

Recommendation: register three different paths on our server (`/hooks/actblue/contributions`, `/hooks/actblue/refunds`, `/hooks/actblue/cancellations`) so the event type is known from the URL and never has to be guessed from the body.

### 4.3 Authentication

HTTP Basic, with the username and password we typed into the request form [REPORTED] (ActBlue's guide: "Default webhook types use Basic Authentication"). No signature header or shared-secret HMAC was found in any source [UNSURE that none exists]. So:

- generate a long random password, store only its hash, compare in constant time;
- answer `401` to anything else;
- serve only over HTTPS;
- treat the body as untrusted until the nightly CSV pull confirms it.

### 4.4 Delivery and retries

| Item | Finding | Tag |
|---|---|---|
| Method and body | HTTPS `POST`, JSON body | [REPORTED] ([Patron note](https://github.com/fubfrug/patron/blob/HEAD/docs/research/tec-actblue-square.md), citing ActBlue's custom integrations page) |
| Retries | 10 retries when the endpoint answers `3xx` or `5xx`. No retry on `4xx` | [REPORTED, one source] (same note) |
| Retry timing | Not found | [UNSURE] |
| Ordering | Not documented in what was retrieved. Assume out of order | [UNSURE] |
| Duplicates | Expected (retries). Deduplicate on `lineitemId` plus event type | [REPORTED] |
| Deprecated identifiers | `uniqueIdentifier` and `paymentId` are deprecated; use `lineitemId` and `orderNumber` | [REPORTED, one source] (same note) |

Receiver rules that follow: write the raw body to a `webhook_inbox` table and answer `200` within a second or two; do all processing afterwards from the inbox; never answer `4xx` for a payload we merely fail to understand (ActBlue would not retry), answer `200` and flag it.

### 4.5 Payload schema

ActBlue's specification page is [secure.actblue.com/docs/custom_integrations](https://secure.actblue.com/docs/custom_integrations) (cited as the spec by three codebases; it could not be opened this session). The schema below is assembled from code written against that page and from sample payloads [REPORTED]:

- (A) [2018 sample, two line items](https://github.com/RagtagOpen/act-blue-knack/blob/HEAD/knackload/test/sample_act_blue_data.json)
- (B) [2019 sample](https://github.com/BluelinkData/software-eng-exercise/blob/HEAD/actblue/sample_donation.json)
- (C) [2023 sample](https://github.com/crystaljgong/switchboard-exercise/blob/97461a21df5bc36eb1713ac229232cebb534fee5/backend/tests/data/example_donation.json)
- (D) [strict schema written from the spec](https://github.com/Progressive-Victory/the-contracts/blob/03c130a3d360ff557d63a5c487c96318f1a359be/src/contracts/requests/ActBlueRequest.ts)
- (E) [type definitions](https://github.com/kampeynco/donation-hub-ninja/blob/06a14acc7f09d4118e666bff5b6a7f75745b65bc/src/types/actblue.ts)
- (F) [warehouse model that flattens live webhooks](https://github.com/amyharpersmith/data-analyst-technical-test/blob/HEAD/middleseat_dbt/models/staging/stg_actblue__donations.sql)
- (G) [webhook classifier](https://github.com/ClickOneTwo/stv-services/blob/HEAD/stv_services/act_blue/metadata.py)

The top level has four keys: `donor`, `contribution`, `lineitems`, `form`. The 2018 and 2019 samples have no `form` key, so treat it as optional.

**`donor`**

| Field | Type | Notes | Seen in |
|---|---|---|---|
| `firstname` | string | | A to F |
| `lastname` | string | | A to F |
| `addr1` | string or null | No second address line in webhooks | A to F |
| `city` | string or null | | A to F |
| `state` | string or null | | A to F |
| `zip` | string or null | | A to F |
| `country` | string or null | Full name: `United States` | A to F |
| `isEligibleForExpressLane` | boolean | | A to F |
| `employerData.employer` | string or null | | A to F |
| `employerData.occupation` | string or null | | A to F |
| `employerData.employerAddr1` | string or null | | A to F |
| `employerData.employerCity` | string or null | | A to F |
| `employerData.employerState` | string or null | | A to F |
| `employerData.employerZip` | string or null | Only in D; absent from the samples | D |
| `employerData.employerCountry` | string or null | | A to F |
| `email` | string, may be **absent** | "Donors may withhold their email and phone on a form that your committee does not manage"; when withheld the key is missing, not null | A to F; D and Patron note |
| `phone` | string, may be absent | Digits only in samples | A to F |

**`contribution`**

| Field | Type | Notes | Seen in |
|---|---|---|---|
| `createdAt` | ISO 8601 with offset | When the contribution (for a recurring series, the original pledge) was created. One warehouse model names it "initial contribution created at" | A to F |
| `orderNumber` | string | `AB` then digits. Equals CSV `Receipt ID` | A to G |
| `contributionForm` | string | Form name | A to F |
| `refcodes` | object | Every refcode on the link, keyed by parameter name: `{"refcode": "ref-Crane"}`. Also carries custom keys such as `refcodeEmailReferrer` | C to F |
| `refcode` | string or null | Top-level copy. Present in the samples; D's strict schema omits it, which suggests the spec now lists only `refcodes`. Read `refcodes.refcode` first, fall back to `refcode` | A, B, C, E, G |
| `refcode2` | string or null | Same remark | A, B, C, E |
| `creditCardExpiration` | string or null | `02/2023`. Null for PayPal | A to F |
| `recurringPeriod` | string | `once`, `weekly`, `monthly` | A to F |
| `recurringDuration` | number or string or null | Number of instalments pledged; `1` for one-time; a comment in D says it can be the string `infinite` | A to F |
| `weeklyRecurringSunset` | string or null | | C to F |
| `isRecurring` | boolean | In the samples and E; absent from D | A, B, C, E |
| `abTestName` | string or null | | A to F |
| `abTestVariation` | string or null | | A to F |
| `isPaypal` | boolean | | A to F |
| `isMobile` | boolean | | A to F |
| `isExpress` | boolean | Donor used an ActBlue Express account | A to F |
| `withExpressLane` | boolean | Given through an Express Lane link | A to F |
| `expressSignup` | boolean | Donor signed up for Express with this gift | A to F |
| `uniqueIdentifier` | string | UUID in 2018 and 2019, short token in 2023. Reported deprecated | A to G |
| `textMessageOption` | string | `unknown`, `opt_in`, `opt_out` | C to F |
| `giftDeclined` | boolean or null | Merchandise | C to F |
| `giftIdentifier` | string or null | Merchandise item | C to F |
| `shippingName`, `shippingAddr1`, `shippingCity`, `shippingState`, `shippingZip`, `shippingCountry` | string or null | Merchandise shipping | C to F |
| `smartBoostAmount` | string or null | | C to F |
| `customFields` | array of `{label, answer}` | All custom questions, not just the first | C to F |
| `merchandise` | array of `{name, itemId, details}` | `details` holds options such as colour and size | D, E |
| `bumpYourRecurring` | object or null: `{bumpRecurringLink, recurringUpsellSeen, recurringUpsellAccepted}` | | D, E |
| `status` | string | `approved`. D's comments name `declined` and `pending` too, and say declined notices arrive only if the campaign asked for them | A to F |
| `thanksUrl` | string or null | Present when approved | A to F |
| `retryUrl` | string | Present when declined | D, E |
| `recurringType` | string | Seen in a warehouse model only | F |
| `recurPledged`, `recurCompleted` | number | Seen in a warehouse model only; match the cancellation CSV's `Recur Completed` | F |
| `cancelledAt` | ISO 8601 | **Present only on cancellation webhooks** | F, G |

**`lineitems[]`** (an array: one entry per recipient on the form)

| Field | Type | Notes | Seen in |
|---|---|---|---|
| `sequence` | number | Position of this payment in a recurring series, counting from 0 | A to F; Patron note |
| `entityId` | number | ActBlue entity ID of the recipient. Equals CSV `Recipient ID` | A to F |
| `fecId` | string or null | Equals CSV `Recipient Gov ID` | A to F |
| `committeeName` | string | Equals CSV `Recipient Committee` | A to F |
| `amount` | string | Decimal dollars as text: `"5.0"`, `"1000.0"` | A to F |
| `recurringAmount` | string or null | | D, E |
| `paidAt` | ISO 8601 with offset | When this payment was charged. Equals CSV `Payment Date` | A to G |
| `paymentId` | number | Equals CSV `Payment ID`. Reported deprecated | C, E |
| `lineitemId` | number | **The key.** Equals CSV `Lineitem ID` | A to G |
| `amountLessAbFees` | string | Amount after ActBlue's fee. Only in D. If it is really sent, `amount - amountLessAbFees` is the fee | D |
| `refundedAt` | ISO 8601 | **Present only on refund webhooks** | F, G |
| `disbursedAt`, `recoveredAt` | ISO 8601 | Seen in a warehouse model only | F |

**`form`**

| Field | Type | Notes | Seen in |
|---|---|---|---|
| `name` | string | Form name | C to G |
| `kind` | string | `page` in the sample; the CSV `Kind` column also shows `event` | C to F |
| `ownerEmail` | string or null | Email of the form's creator | C to G |
| `managingEntityName` | string or null | | C to F |
| `managingEntityCommitteeName` | string or null | | C to F |

**Telling the three events apart** when they share one endpoint [REPORTED] (G): a body with `contribution.cancelledAt` is a cancellation; otherwise a first line item with `paidAt` and no `refundedAt` is a contribution; a first line item with `refundedAt` is a refund.

**Example contribution payload.** Keys, order and value types are exactly those of sample (C); the donor's personal values were replaced with placeholders.

```json
{
  "donor": {
    "firstname": "Jane",
    "lastname": "Donor",
    "addr1": "123 Main St",
    "city": "Washington",
    "state": "DC",
    "zip": "20001",
    "country": "United States",
    "isEligibleForExpressLane": false,
    "employerData": {
      "employer": "Example Co",
      "occupation": "Engineer",
      "employerAddr1": null,
      "employerCity": null,
      "employerState": null,
      "employerCountry": null
    },
    "email": "jane@example.com",
    "phone": "8885551234"
  },
  "contribution": {
    "createdAt": "2023-06-09T15:59:27-04:00",
    "orderNumber": "AB1111",
    "contributionForm": "sticker103",
    "refcodes": { "refcode": "ref-Crane" },
    "refcode": "ref-Crane",
    "refcode2": null,
    "creditCardExpiration": null,
    "recurringPeriod": "once",
    "recurringDuration": 1,
    "weeklyRecurringSunset": null,
    "abTestName": null,
    "isRecurring": false,
    "isPaypal": true,
    "isMobile": false,
    "abTestVariation": null,
    "isExpress": false,
    "withExpressLane": false,
    "expressSignup": false,
    "uniqueIdentifier": "AqxHMqZAvjA",
    "textMessageOption": "opt_in",
    "giftDeclined": null,
    "giftIdentifier": null,
    "shippingName": null,
    "shippingAddr1": null,
    "shippingCity": null,
    "shippingState": null,
    "shippingZip": null,
    "shippingCountry": null,
    "smartBoostAmount": null,
    "customFields": [],
    "status": "approved",
    "thanksUrl": null
  },
  "lineitems": [
    {
      "sequence": 1,
      "entityId": 1,
      "fecId": "C00000",
      "committeeName": "Eric for Dogcatcher",
      "amount": "5.0",
      "paidAt": "2023-08-27T04:59:45-04:00",
      "paymentId": 242184335,
      "lineitemId": 600314606
    }
  ],
  "form": {
    "name": "sticker103",
    "kind": "page",
    "ownerEmail": null,
    "managingEntityName": "Eric for Dogcatcher",
    "managingEntityCommitteeName": "Eric for Dogcatcher"
  }
}
```

No sample refund or cancellation payload was found in public code. Capture the first real ones in the inbox and extend the parser from them.

Parser rules for Rust: deserialize into a struct where every field except `contribution.orderNumber` and `lineitems[].lineitemId` is `Option`, keep unknown keys (`#[serde(flatten)] extra: Map<String, Value>`), accept numbers or strings for `amount`, `recurringDuration`, `giftIdentifier` and `paymentId`, and keep the raw JSON forever.

## 5. Ref codes and link parameters

### 5.1 What is established

| Fact | Tag |
|---|---|
| `refcode` and `refcode2` are query-string parameters on a contribution form link. They arrive as `Reference Code` and `Reference Code 2` in the CSVs and as `contribution.refcodes.refcode` and `.refcode2` in webhooks | [REPORTED] (CSV headers and samples above) |
| Extra, custom refcodes are possible. Their parameter names must begin with `refcode`, and they arrive in the webhook's `refcodes` object under the same key (for example `refcodeEmailReferrer`) | [REPORTED] (search extract of [ActBlue's embed guide](https://support.actblue.com/campaigns/working-with-contribution-forms/embeddable-forms-buttons-for-nonprofits): refcodes "must begin with the string 'refcode'"; key seen in [a warehouse model](https://github.com/amyharpersmith/data-analyst-technical-test/blob/HEAD/middleseat_dbt/models/staging/stg_actblue__donations.sql)) |
| The CSVs have columns for `refcode` and `refcode2` only. A custom refcode is therefore visible **only in webhooks** | [REPORTED] (no such column in either header) |
| ActBlue's embed script takes refcodes as an object: `actblue.requestContribution({ token, amount, refcodes: { refcode } })` | [VERIFIED] ([ActBlue's WordPress plugin source](https://github.com/actblue/actblue_wordpress_plugin/blob/HEAD/actblue-contributions/public/js/actblue-contributions.js)) |
| Embeddable forms are offered to 501(c)(3) and 501(c)(4) nonprofits, not to candidate committees. The plugin text may be out of date | [VERIFIED] as the plugin's wording ([plugin readme](https://github.com/actblue/actblue_wordpress_plugin/blob/HEAD/actblue-contributions/readme.txt)) |
| ActBlue has a "Custom URL Builder" in the dashboard for composing these links | [REPORTED] (title only: [Using the Custom URL Builder](https://support.actblue.com/campaigns/working-with-contribution-forms/using-the-custom-url-builder/)) |

### 5.2 Link parameters seen in real campaign emails

These were read from links in a public archive of 2019 presidential campaign emails [REPORTED: observed in the wild, 2019; ActBlue's own parameter list was not retrieved] ([candidate-emails dataset](https://github.com/fivethirtyeight/candidate-emails)). Form paths seen: `https://secure.actblue.com/donate/<form-name>` and the older `https://secure.actblue.com/contribute/page/<form-name>`.

| Parameter | Example | Effect |
|---|---|---|
| `refcode` | `refcode=em_fr_20190606_LD` | Attribution code |
| `amount` | `amount=25` | Pre-selects that dollar amount |
| `amounts` | `amounts=5,10,25,50,100,250` | Replaces the amount buttons |
| `recurring` | `recurring=1`, `recurring=auto`, `recurring=off` | Controls the monthly option. Exact meaning of each value not confirmed [UNSURE] |
| `express_lane` | `express_lane=true&amount=5` | Express Lane link: a donor signed in to ActBlue Express is charged that amount on click |
| `email`, `firstname`, `lastname`, `addr1`, `addr2`, `city`, `zip` | `email=...&zip=10031` | Pre-fill donor details |
| `utm_source`, `utm_medium`, `utm_campaign`, `utm_content`, `utm_term`, `source` | | Passed for the sender's own analytics; no evidence ActBlue stores them |

Not confirmed [UNSURE]: `refcode2` usage rules, a `state`, `phone`, `occupation` or `employer` pre-fill, a weekly-recurring parameter, allowed characters and maximum length of a refcode, and case sensitivity. Until ActBlue's page is read, generate refcodes from `[a-z0-9_-]` only, lower case, 64 characters or fewer; that is safe under any plausible rule. One warehouse model lower-cases and trims refcodes before use, which hints that case is not reliable across senders.

### 5.3 How we should use them

- Campaign HQ should mint every tracked link itself (one refcode per post, DM flow, email, QR code, person) and keep a `refcodes` table: code, channel, created by, created at, target form, note.
- Use `refcode` for the specific source and `refcode2` for a second dimension the campaign chooses (for example the DM flow step). One integrator notes that using both can break attribution in tools that expect only one [REPORTED] (ActionKit manual), which does not affect our own mirror.
- For DM automation, a custom key such as `refcodeFlow` would let a webhook tell us which flow produced a gift within seconds. It will not appear in the CSVs, so the nightly pull cannot repair it if a webhook is lost. Prefer encoding everything needed into `refcode` itself.

### 5.4 How ActBlue's dashboard reports refcodes

Not retrieved. The pages to read are [Sending & Evaluating Contribution Forms](https://help.actblue.com/hc/en-us/articles/16870066833687-Sending-Evaluating-Contribution-Forms) and [Spotlight on refcodes](https://www.actblue.com/posts/spotlight-on-refcodes/) (URLs from search, not opened). See section 7.

## 6. Money mechanics

**Status: thin.** The search budget ran out before ActBlue's pages on fees, payouts, refunds and recurring were retrieved. What the data itself proves is listed first; everything else is prior knowledge and must be confirmed.

### 6.1 What the data proves

| Topic | What the exports show | Tag |
|---|---|---|
| Fee | A `Fee` column per line item. `0.08` on a `2.00` gift in one fixture, which is 3.95 percent rounded | [REPORTED, fixture] |
| Payout | Each paid row later gains `Disbursement ID`, `Disbursement Date`, and, when paid by check, `Check Number` and `Check Date`. The dashboard has a per-check report under Reporting | [REPORTED] |
| Refund | Refunded rows leave `paid_contributions` (it holds "paid, non-refunded" rows) and appear in `refunded_contributions` with `Refund ID` and `Refund Date` | [REPORTED] |
| Money taken back after payout | `Recovery ID` and `Recovery Date` | [REPORTED] header; meaning [UNSURE] |
| Recurring | Each instalment is its own row with `Recurrence Number`; `Recurring Total Months` is `unlimited` or a number; weekly pledges have `Recur Weekly`, `Weekly Recurring Amount`, `Weekly Recurring Sunset`, `Weekly to Monthly Rollover Date` | [REPORTED] |
| Cancellation | Own CSV and own webhook, with `Cancelation Reason` (`donor_request` seen) | [REPORTED] |
| Express | `ActBlue Express Donor`, `ActBlue Express Lane`, `New Express Signup` columns; `isExpress`, `withExpressLane`, `expressSignup` in webhooks | [REPORTED] |
| Tandem forms | One order can carry several line items, one per recipient. Our credential sees our own line items in `paid_contributions`; `managed_form_contributions` also shows other recipients' lines on forms we manage | [REPORTED] |
| Merchandise | `Gift Identifier`, `Gift Declined`, `Shipping *` columns; `merchandise[]` in webhooks | [REPORTED] |
| Events | `Kind` = `event` on rows from event forms | [REPORTED, fixture] |
| Wallets | `Apple Pay`, `Paypal`, `Card Type` columns | [REPORTED] |

### 6.2 Prior knowledge to confirm [UNSURE]

- ActBlue's processing fee has long been 3.95 percent of each contribution, with no setup or monthly charge. Confirm the current rate on ActBlue's pricing page before the financial dashboard hard-codes anything. Better: never compute the fee; sum the `Fee` column.
- Payouts have been by weekly check, with electronic transfer available on request. Confirm the current schedule and method with the campaign's own Reporting tab.
- A refund made after payout is recovered from a later payout. Disputed charges (chargebacks) are handled the same way. Whether the fee is returned on a refund is not known.
- Recurring gifts are monthly by default and run until cancelled; weekly recurring is an option that ends on a sunset date chosen by the campaign and can roll into monthly.
- ActBlue Express is a saved-payment account that lets a donor give on any ActBlue form without re-entering details; Express Lane links charge such a donor on a single click.

### 6.3 What the financial dashboard should do with this

- Net raised = sum(`Amount`) minus sum(`Fee`) over paid rows, minus refunds. Show gross, fees and net separately.
- Cash actually received = rows grouped by `Disbursement ID` (or `Check Number`), so each payout can be matched to a bank deposit.
- "In transit" = paid rows with no `Disbursement ID` yet.
- Recoveries reduce a later payout; show them as their own line so the bank match still works.
- Recurring forecast = active series (first instalment seen, no cancellation row) times their amount.

## 7. ActBlue's own dashboard and Statistics pages

**Status: not retrieved.** No ActBlue page describing the dashboard's widgets could be read, so a widget-by-widget list would be invention. What is established about the dashboard's sections [REPORTED] (titles and extracts of ActBlue's help pages, and third-party setup guides):

| Dashboard area | Evidence |
|---|---|
| Downloads tab (date-range contribution CSVs, refunded contributions, cancelled recurring for the last 60 days) | Help-centre articles in section 3.3 |
| Reporting (per-check reports with a CSV download) | orestarblue README |
| Contribution Search tab | Help-centre article title |
| Report Builder (custom reports) | Help-centre article title; ActBlue docs page |
| Tools, Integrations, Webhooks (with the Entity ID) | ActBlue webhook guide |
| API Credentials | Help-centre article |
| Custom URL Builder | Support article title |
| Contribution forms, A/B tests | The `AB Test Name` and `AB Variation` columns prove the feature exists |

Because every underlying fact is in the contribution CSV, Campaign HQ can compute all of the following itself without knowing ActBlue's layout. This is the proposed mirror, and each item names the columns it needs:

| Our widget | Built from |
|---|---|
| Total raised, number of contributions, average gift, unique donors (today, 7 days, 30 days, cycle, custom) | `Amount`, `Date`, `Donor ID` or `Donor Email` |
| Raised over time (hour, day, week, month) | `Date` |
| Time-of-day and day-of-week heat map | `Date` converted to the campaign's local zone |
| Contribution brackets (under $10, $10 to $24.99, $25 to $49.99, $50 to $99.99, $100 to $199.99, $200 to $499.99, $500 to $999.99, $1,000 and over) | `Amount`. The $200 line matters for FEC itemisation, so keep it as a boundary |
| Refcode report (raised, count, average, recurring share, mobile share per `refcode`, with `refcode2` as a drill-down) | `Reference Code`, `Reference Code 2` |
| Form statistics (raised and count per form, per kind) | `Fundraising Page`, `Kind` |
| A/B test results (per test, per variation: count, total, average) | `AB Test Name`, `AB Variation`. Conversion rate needs visit counts, which ActBlue does not export |
| Recurring: active series, new this month, cancelled this month, pledged monthly total, churn, cancellation reasons | `Recurrence Number`, `Recurring Total Months`, `Monthly Recurring Amount`, the cancellation CSV |
| Upsell performance | `Recurring Upsell Shown` / `Succeeded`, `Smart Boost Shown` / `Amount`, `Bump Recurring Seen` / `Succeeded`, `Double Down` |
| Mobile, Express, Express Lane, Apple Pay, PayPal shares | `Mobile`, `ActBlue Express Donor`, `ActBlue Express Lane`, `Apple Pay`, `Paypal`, `Card Type` |
| New versus returning donors | First `Date` per `Donor ID` |
| Geography (state, ZIP, in-district versus out) | `Donor State`, `Donor ZIP` |
| Employer and occupation tables | `Donor Employer`, `Donor Occupation` |
| Refunds and refund rate | `refunded_contributions` |
| Fees, payouts, in-transit, recoveries | `Fee`, `Disbursement *`, `Check *`, `Recovery *` |
| SMS opt-in rate | `Text Message Opt In` |

## 8. New in 2025 and 2026, and terms on data use

**Status: mostly not retrieved.** What surfaced this session:

| Item | Finding | Tag |
|---|---|---|
| Two product lines in the help centre | Help articles are now labelled "(Core ActBlue)" or "(Raise by ActBlue)", for example "How can I download recurring data? (Core ActBlue)" and "Contributions, Data, and Compliance (Raise by ActBlue)". What Raise is, and whether its data comes out through the same CSV API and webhooks, was not retrieved | [REPORTED] (article titles: [Core](https://help.actblue.com/hc/en-us/articles/16870066688407-how-can-i-download-recurring-data), [Raise](https://help.actblue.com/hc/en-us/articles/32249626175127-contributions-data-and-compliance-raise-by-actblue)) |
| Help centre location | ActBlue help now lives at `help.actblue.com` (article IDs in the URL) alongside the older `support.actblue.com` pages | [REPORTED] |
| Fourth CSV type | `cancelled_recurring_contributions` is in ActBlue's API page and in clients written in 2026, but not in older clients (Parsons still lists three). Treat it as a newer addition | [REPORTED] |
| Ten newer contribution columns | `Bump Recurring Seen` through `Managed Entity Committee Name` (columns 92 to 101) are absent from older fixtures | [REPORTED] |
| Report Builder | A documented custom-report feature exists | [REPORTED] (title only) |
| Edge blocking by TLS fingerprint | Observed 17 December 2026 by one team | [REPORTED, one source] |

Not retrieved, and needed before launch: ActBlue's terms of use for campaign data (what a campaign may store, share with vendors, and for how long), any 2025 or 2026 security or policy changes that affect integrations, and any announced API changes. Federal law separately restricts use of contributor data taken from FEC reports; that is a different question from ActBlue's contract and belongs in the compliance research file.

Safe defaults until the terms are read: the data belongs to the campaign and stays in the campaign's own workspace; encrypt the mirror and raw files at rest; never show `Donor US Passport Number`; never export donor lists to third parties from the app; keep API secrets out of logs; give each team member the least access that works (the candidate sees totals, the treasurer sees rows).

## 9. Proposed unified contribution record

One row per ActBlue **line item**. This is the grain all three sources share. Columns are named for SQLite.

Legend for "Only in": **C** = contribution CSV (API or manual), **W** = webhook, **both** = present in both.

### 9.1 `contributions`

| Column | Type | From the CSV (section 3.1) | From the webhook (section 4.5) | Only in |
|---|---|---|---|---|
| `lineitem_id` | INTEGER PRIMARY KEY | `Lineitem ID` | `lineitems[].lineitemId` | both |
| `receipt_id` | TEXT | `Receipt ID` (alias `Order Number` in custom reports) | `contribution.orderNumber` | both |
| `entity_id` | INTEGER | `Recipient ID` | `lineitems[].entityId` | both |
| `recipient_name` | TEXT | `Recipient` | none | C |
| `recipient_committee` | TEXT | `Recipient Committee` | `lineitems[].committeeName` | both |
| `recipient_gov_id` | TEXT | `Recipient Gov ID` | `lineitems[].fecId` | both |
| `recipient_election` | TEXT | `Recipient Election` | none | C |
| `contributed_at` | TEXT (UTC ISO) | `Date` (Eastern, convert) | `lineitems[].paidAt` for instalments; `contribution.createdAt` is the original pledge time | both |
| `order_created_at` | TEXT (UTC ISO) | none | `contribution.createdAt` | W |
| `paid_at` | TEXT (UTC ISO) | `Payment Date` | `lineitems[].paidAt` | both |
| `amount_cents` | INTEGER | `Amount` | `lineitems[].amount` | both |
| `fee_cents` | INTEGER | `Fee` | `amount - amountLessAbFees` if that field is sent, else null | C (reliably) |
| `payment_id` | INTEGER | `Payment ID` | `lineitems[].paymentId` (deprecated) | both |
| `status` | TEXT (`approved`, `refunded`, `declined`, `pending`) | Implied: `approved` from `paid_contributions`, `refunded` from `refunded_contributions` | `contribution.status`, or `refunded` when `refundedAt` is set | both |
| `refcode` | TEXT | `Reference Code` | `contribution.refcodes.refcode`, else `contribution.refcode` | both |
| `refcode2` | TEXT | `Reference Code 2` | `contribution.refcodes.refcode2`, else `contribution.refcode2` | both |
| `refcodes_extra` | TEXT (JSON) | none | Remaining keys of `contribution.refcodes` | W |
| `form_name` | TEXT | `Fundraising Page` | `contribution.contributionForm`, `form.name` | both |
| `form_kind` | TEXT | `Kind` | `form.kind` | both |
| `form_owner_email` | TEXT | `Fundraiser Contact Email` | `form.ownerEmail` | both |
| `form_managing_entity` | TEXT | `Managed Entity Name` | `form.managingEntityName` | both |
| `form_managing_committee` | TEXT | `Managed Entity Committee Name` | `form.managingEntityCommitteeName` | both |
| `fundraising_partner` | TEXT | `Fundraising Partner` | none | C |
| `fundraiser_id`, `fundraiser_recipient_id`, `fundraiser_first_name`, `fundraiser_last_name` | TEXT | `Fundraiser ID`, `Fundraiser Recipient ID`, `Fundraiser Contact First Name`, `Fundraiser Contact Last Name` | none | C |
| `partner_id`, `partner_email`, `partner_first_name`, `partner_last_name` | TEXT | `Partner ID`, `Partner Contact Email`, `Partner Contact First Name`, `Partner Contact Last Name` | none | C |
| `ab_test_name` | TEXT | `AB Test Name` | `contribution.abTestName` | both |
| `ab_test_variation` | TEXT | `AB Variation` | `contribution.abTestVariation` | both |
| `is_recurring` | INTEGER | Derived: `Recurring Total Months` not blank, or `Recur Weekly` = `t`, or `Recurrence Number` > 1 | `contribution.recurringPeriod` not `once` (or `isRecurring`) | both |
| `recurring_period` | TEXT (`once`, `monthly`, `weekly`) | Derived from the same columns | `contribution.recurringPeriod` | both |
| `recurring_duration` | TEXT | `Recurring Total Months`, `Recurring Pledged` | `contribution.recurringDuration` | both |
| `recurring_type` | TEXT | `Recurring Type` | `contribution.recurringType` (reported) | both |
| `recurrence_number` | INTEGER (1-based) | `Recurrence Number` | `lineitems[].sequence + 1` (sequence counts from 0; confirm on real data) | both |
| `monthly_recurring_amount_cents` | INTEGER | `Monthly Recurring Amount` | `lineitems[].recurringAmount` | both |
| `weekly_recurring_amount_cents` | INTEGER | `Weekly Recurring Amount` | none | C |
| `weekly_recurring_sunset` | TEXT | `Weekly Recurring Sunset` | `contribution.weeklyRecurringSunset` | both |
| `weekly_to_monthly_rollover_date` | TEXT | `Weekly to Monthly Rollover Date` | none | C |
| `recurring_upsell_shown`, `recurring_upsell_succeeded` | INTEGER | `Recurring Upsell Shown`, `Recurring Upsell Succeeded` | `contribution.bumpYourRecurring.recurringUpsellSeen`, `.recurringUpsellAccepted` (same idea; confirm they are the same flags) | both |
| `bump_recurring_seen`, `bump_recurring_succeeded` | INTEGER | `Bump Recurring Seen`, `Bump Recurring Succeeded` | none confirmed | C |
| `double_down`, `smart_recurring` | INTEGER | `Double Down`, `Smart Recurring` | none | C |
| `smart_boost_amount_cents` | INTEGER | `Smart Boost Amount` | `contribution.smartBoostAmount` | both |
| `smart_boost_shown` | INTEGER | `Smart Boost Shown` | none | C |
| `is_mobile` | INTEGER | `Mobile` | `contribution.isMobile` | both |
| `is_express_donor` | INTEGER | `ActBlue Express Donor` | `contribution.isExpress` | both |
| `with_express_lane` | INTEGER | `ActBlue Express Lane` | `contribution.withExpressLane` | both |
| `new_express_signup` | INTEGER | `New Express Signup` | `contribution.expressSignup` | both |
| `express_lane_eligible` | INTEGER | none | `donor.isEligibleForExpressLane` | W |
| `is_paypal` | INTEGER | `Paypal` | `contribution.isPaypal` | both |
| `is_apple_pay` | INTEGER | `Apple Pay` | none | C |
| `card_type` | TEXT | `Card Type` | none | C |
| `card_expiration` | TEXT | none (only in the cancellation CSV) | `contribution.creditCardExpiration` | W |
| `card_replaced_by_updater` | INTEGER | `Card Replaced by Account Updater` | none | C |
| `text_message_option` | TEXT | `Text Message Opt In` | `contribution.textMessageOption` | both |
| `comments` | TEXT | `Comments` | none | C |
| `custom_fields` | TEXT (JSON array of `{label, answer}`) | One entry from `Custom Field 1 Label` and `Custom Field 1 Value` | `contribution.customFields` (all of them) | both; full list W only |
| `gift_identifier` | TEXT | `Gift Identifier` | `contribution.giftIdentifier` | both |
| `gift_declined` | INTEGER | `Gift Declined` | `contribution.giftDeclined` | both |
| `merchandise` | TEXT (JSON) | none | `contribution.merchandise` | W |
| `shipping_name` | TEXT | none | `contribution.shippingName` | W |
| `shipping_addr1`, `shipping_city`, `shipping_state`, `shipping_zip`, `shipping_country` | TEXT | `Shipping Addr1`, `Shipping City`, `Shipping State`, `Shipping Zip`, `Shipping Country` | `contribution.shippingAddr1` and so on | both |
| `donor_id` | INTEGER | `Donor ID` | none | C |
| `donor_first_name`, `donor_last_name` | TEXT | `Donor First Name`, `Donor Last Name` | `donor.firstname`, `donor.lastname` | both |
| `donor_addr1` | TEXT | `Donor Addr1` | `donor.addr1` | both |
| `donor_addr2` | TEXT | `Donor Addr2` | none | C |
| `donor_city`, `donor_state`, `donor_zip`, `donor_country` | TEXT | `Donor City`, `Donor State`, `Donor ZIP`, `Donor Country` | `donor.city`, `donor.state`, `donor.zip`, `donor.country` | both |
| `donor_email` | TEXT | `Donor Email` | `donor.email` (may be absent) | both |
| `donor_phone` | TEXT | `Donor Phone` | `donor.phone` (may be absent) | both |
| `donor_occupation`, `donor_employer` | TEXT | `Donor Occupation`, `Donor Employer` | `donor.employerData.occupation`, `.employer` | both |
| `employer_addr1`, `employer_city`, `employer_state`, `employer_zip`, `employer_country` | TEXT | `Employer Addr1`, `Employer City`, `Employer State`, `Employer ZIP`, `Employer Country` | `donor.employerData.employerAddr1`, `.employerCity`, `.employerState`, `.employerZip`, `.employerCountry` | both |
| `employer_addr2` | TEXT | `Employer Addr2` | none | C |
| `donor_passport_number` | TEXT (encrypt, never display) | `Donor US Passport Number` | none | C |
| `disbursement_id` | INTEGER | `Disbursement ID` | none | C |
| `disbursed_at` | TEXT | `Disbursement Date` | `lineitems[].disbursedAt` (reported) | both |
| `check_number`, `check_date` | TEXT | `Check Number`, `Check Date` | none | C |
| `refund_id` | INTEGER | `Refund ID` | none | C |
| `refunded_at` | TEXT | `Refund Date` | `lineitems[].refundedAt` | both |
| `recovery_id` | INTEGER | `Recovery ID` | none | C |
| `recovered_at` | TEXT | `Recovery Date` | `lineitems[].recoveredAt` (reported) | both |
| `thanks_url`, `retry_url` | TEXT | none | `contribution.thanksUrl`, `contribution.retryUrl` | W |
| `unique_identifier` | TEXT | none | `contribution.uniqueIdentifier` (deprecated) | W |
| `first_source` | TEXT (`webhook`, `csv_api`, `csv_upload`) | set by the ingester | set by the ingester | |
| `csv_confirmed_at` | TEXT | time the row was last seen in a CSV pull | null until then | |
| `raw_webhook_id`, `raw_csv_pull_id` | INTEGER | link to the stored raw input | link to the stored raw input | |
| `extra` | TEXT (JSON) | any CSV column the code does not know | any JSON key the code does not know | |

Merge rule: a CSV value always overwrites a webhook value for the same column, except that a non-empty webhook value is kept when the CSV cell is blank. Webhook-only columns are never cleared by a CSV pull.

### 9.2 Companion tables

| Table | Grain | Filled from |
|---|---|---|
| `recurring_cancellations` | One row per cancelled series, keyed on `receipt_id` | `cancelled_recurring_contributions` (all 49 columns kept, with `cancelled_at`, `cancelation_reason`, `recur_completed`, `recurrence_amount_cents`, `total_amount_cents`, `initial_contribution_at`, `card_expiration`) and the cancellation webhook (`contribution.cancelledAt`) |
| `webhook_inbox` | One row per POST received: path, received time, Basic-auth user, body, processing result | Webhooks |
| `csv_pulls` | One row per export: `csv_type`, range, ActBlue `id`, status, row count, stored file path, hash | CSV API and manual uploads |
| `disbursements` | One row per `Disbursement ID`: date, check number, gross, fees, net, row count | Derived from `contributions` |
| `refcodes` | One row per code we minted | Campaign HQ itself |
| `forms` | One row per `form_name`: kind, managing entity, first and last gift seen | Derived |

### 9.3 Fields that exist in only one source

- **CSV only**: `Fee` (reliably), `Donor ID`, `Donor Addr2`, `Employer Addr2`, `Recipient`, `Recipient Election`, `Comments`, `Check Number`, `Check Date`, `Disbursement ID`, `Refund ID`, `Recovery ID`, `Card Type`, `Apple Pay`, `Card Replaced by Account Updater`, `Double Down`, `Smart Recurring`, `Smart Boost Shown`, `Bump Recurring Seen`, `Bump Recurring Succeeded`, `Weekly Recurring Amount`, `Weekly to Monthly Rollover Date`, `Fundraising Partner`, the `Fundraiser *` and `Partner *` contact columns, `Donor US Passport Number`.
- **Webhook only**: `contribution.status` values other than paid or refunded (`declined`, `pending`), `thanksUrl`, `retryUrl`, `creditCardExpiration` (also in the cancellation CSV), `uniqueIdentifier`, `donor.isEligibleForExpressLane`, custom refcode keys inside `refcodes`, every custom field after the first, `merchandise[]`, `shippingName`, `bumpYourRecurring.bumpRecurringLink`, `contribution.createdAt` as distinct from the payment time.
- **Cancellation CSV only**: `Cancelation Reason`, `Recur Completed`, `Total Amount`, `Initial Pledge Length`.

## Verification checklist

Open each page while signed in to the campaign's ActBlue account, and tick each fact. Change the code or this file where reality differs.

| Page | Facts to check |
|---|---|
| [secure.actblue.com/docs/csv_api](https://secure.actblue.com/docs/csv_api) | The four `csv_type` values and their descriptions; the 6-month maximum; whether the date range is cut in Eastern time; start inclusive and end exclusive; the `status` values and any failure status; the 10-minute URL life; the 10-per-minute limit and 10-minute lockout; the exact error bodies and codes |
| Dashboard, API Credentials | The menu path; which roles can create a credential; whether the secret is shown once; whether credentials can be rotated or revoked |
| [secure.actblue.com/docs/custom_integrations](https://secure.actblue.com/docs/custom_integrations) | The full field list for contributions, refunds and cancellations; which fields are deprecated; the retry count and timing; whether `amountLessAbFees`, `disbursedAt`, `recoveredAt`, `recurPledged`, `recurCompleted` exist; whether a payload carries only our entity's line items |
| [secure.actblue.com/docs/webhooks_guide](https://secure.actblue.com/docs/webhooks_guide) and Dashboard, Tools, Integrations, Webhooks | The request form's fields; who approves; whether backfill is self-service |
| Dashboard, Downloads | That the date-range contribution CSV has the same header as section 3.1 (paste the header row into the app's importer test) |
| ActBlue's page that defines the CSV columns (linked from the Downloads help article) | Every "Meaning" in section 3.1, especially `Date` versus `Payment Date`, `Receipt ID` across recurring instalments, `Donor ID` scope, `Recovery`, `Double Down`, `Smart Recurring` |
| ActBlue's refcode and Custom URL Builder help pages | The full list of link parameters; refcode length and character rules; where the dashboard reports refcodes |
| ActBlue's fees and payout help pages, and the campaign's Reporting tab | Fee rate; payout method and schedule; refund window; how chargebacks appear |
| ActBlue's terms of use and privacy policy | What a campaign may do with and how it must protect contributor data |

## Open questions

1. Which dashboard roles can create CSV API credentials, and is the secret shown only once?
2. Is the 6-month maximum range ActBlue's documented rule, and in which time zone are `date_range_start` and `date_range_end` interpreted?
3. For `refunded_contributions` and `cancelled_recurring_contributions`, does the date range filter on the refund or cancellation date, or on the original contribution date?
4. Does each recurring instalment have its own `Receipt ID` in the CSV while the webhook keeps one `orderNumber` for the series? One implementer's tests assume a new receipt per instalment; the cancellation CSV keys a whole series on one receipt.
5. Why did one team count 96 columns in `paid_contributions` when another recorded 101 three weeks earlier? Does the header vary by entity type?
6. What do refund and cancellation webhook bodies look like exactly? No public sample exists. Are `refundedAt`, `cancelledAt`, `recurCompleted`, `disbursedAt` and `recoveredAt` in ActBlue's current spec?
7. Is the fee available in webhooks (`amountLessAbFees`), or only in the CSV?
8. Does a webhook for a tandem form carry only our line item or every recipient's?
9. Who approves a webhook request, how long does it take, and is backfill self-service?
10. Is there any signature on webhook requests beyond Basic auth?
11. What are ActBlue's documented rules for refcodes (characters, length, case) and the complete list of form link parameters in 2026, including weekly recurring?
12. What is the current fee, the payout schedule and method, the refund window, and the treatment of chargebacks?
13. What exactly do ActBlue's Statistics pages show, tab by tab? (Needed only if the founders want a like-for-like copy; section 7 covers the same ground from the raw data.)
14. What is "Raise by ActBlue", is the campaign on it or on Core ActBlue, and does Raise data come out through the same CSV API and webhooks?
15. What do ActBlue's terms say about storing contributor data in a third-party system such as Campaign HQ, and about sharing it with vendors?
16. Will `reqwest` with `rustls` pass ActBlue's edge, given the TLS-fingerprint block one team hit in December 2026?
