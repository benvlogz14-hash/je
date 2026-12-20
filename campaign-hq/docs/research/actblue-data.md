# ActBlue data: how to get all of the campaign's own data into Campaign HQ

Research date: 2026-12-20. Audience: the engineers writing the Rust ingester and the SQLite mirror, and the founders.

## Bottom line

1. **Read this first: what was checked on ActBlue's own pages.** The first draft could open none of ActBlue's sites. A fact-check pass on 2026-12-20 opened ActBlue's developer documentation on `secure.actblue.com` in a browser: [CSV API](https://secure.actblue.com/docs/csv_api) (including its field-description table), [Custom Integrations](https://secure.actblue.com/docs/custom_integrations) (the webhook spec, with ActBlue's own Donation, Refund and Cancellation example payloads), [Third Party Integrations](https://secure.actblue.com/docs/third_party_integrations) (the webhook-type dropdown) and the [Report Builder data dictionary](https://secure.actblue.com/docs/report_builder). Facts read there are now [VERIFIED]. `help.actblue.com`, `support.actblue.com` and `www.actblue.com` (pricing, terms) were still unreachable, so fees, payouts, ActBlue's terms and the dashboard's Statistics pages remain [REPORTED] or [UNSURE]. Run the remaining items in [Verification checklist](#verification-checklist) with a founder's ActBlue login before code depends on them. A record of every change is in [Fact-check](#fact-check-2026-12-20).
2. **There are exactly three ways data comes out of ActBlue**, and we should use all three:
   - the **CSV API** (ask for a CSV for a date range, poll, download). This is the complete record. ActBlue: "We recommend using CSV reports as the source of truth for reporting and compliance purposes" [VERIFIED] ([ActBlue CSV API docs](https://secure.actblue.com/docs/csv_api));
   - **webhooks** (ActBlue POSTs JSON to our server for each contribution, refund and recurring cancellation; "A notification is sent for each line item"). This is the real-time feed [VERIFIED] ([Custom Integrations](https://secure.actblue.com/docs/custom_integrations));
   - **manual downloads** from the dashboard (Downloads page, Reporting Center, Report Builder). This is the fallback and the way to load history on day one [VERIFIED that these exist; see section 3.3].
   There is no general REST API to list or fetch contributions: the CSV API page says "There are currently two endpoints" [VERIFIED]. One implementer found `GET /api/v1/contributions` answers 404 [REPORTED] ([OhioPride PR 236](https://github.com/zachJCG/OhioPride/pull/236)).
3. **The CSV API is small.** `POST https://secure.actblue.com/api/v1/csvs` with HTTP Basic auth (client UUID as the username, client secret as the password) and a JSON body `{csv_type, date_range_start, date_range_end}` returns `202` and an `id`. `GET https://secure.actblue.com/api/v1/csvs/{id}` returns `status` (`in_progress` or `complete`) and a presigned `download_url` (null until done) that is "valid for 10 minutes after retrieval" and must be fetched with no auth header [VERIFIED] ([ActBlue CSV API docs](https://secure.actblue.com/docs/csv_api)). **A generated report is cached for two hours**: asking for the same report again within two hours returns no new data [VERIFIED, same page].
4. **Four `csv_type` values**: `paid_contributions`, `refunded_contributions`, `cancelled_recurring_contributions`, `managed_form_contributions` [VERIFIED] ([ActBlue CSV API docs](https://secure.actblue.com/docs/csv_api)).
5. **Limits to design around**: 10 successful create requests a minute, then a `429` and a 10-minute wait [VERIFIED]; one request covers at most 6 months [UNSURE: third-party code says so, ActBlue's API page does not mention any maximum]; the start date is inclusive and the end date exclusive [REPORTED, third-party; ActBlue's page does not say, though its example range `2020-01-01` to `2020-02-01` and its sample script's end date of "tomorrow" fit an exclusive end].
6. **The contribution CSV has 101 columns, seven of them all named `Reserved`**, and ActBlue adds columns at the end over time (91 columns in older fixtures, 101 in September 2026). Parse by header name, never by position, and handle the duplicate `Reserved` header [REPORTED] ([live header fixture](https://github.com/zachJCG/OhioPride/blob/HEAD/tests/fixtures/actblue-headers.mjs)).
7. **The stable key is the line item.** ActBlue: `Lineitem ID` "Uniquely identifies contributions across recurrences and recipients; each recurrence of a contribution will have a different value as will each recipient of a split contribution" [VERIFIED]. It equals `lineitems[].lineitemId` in webhooks ("A unique integer identifier for the line item") [VERIFIED as the same concept; same name and description on both pages]. `Receipt ID` in the CSVs equals `contribution.orderNumber` in webhooks (both "The ActBlue order number (e.g. AB999999)") and **stays the same for every recurrence of a recurring contribution**, so it is not unique per row [VERIFIED] ([Report Builder](https://secure.actblue.com/docs/report_builder): "Order Number ... will remain the same for each recurrence ... Equivalent to the 'Receipt ID' field in other CSV downloads"). Make `lineitem_id` the primary key of the mirror and upsert on it; then webhook retries and overlapping CSV pulls can never double-count.
8. **Timestamps in the CSVs are US Eastern wall-clock time with no offset** (`2026-05-09 17:33:08`) [VERIFIED: ActBlue describes `Payment Date` as "down to the second in Eastern Time", and the Report Builder's `Paid At`, "Equivalent to 'Date' in other CSV downloads", as using "the America/New_York database timezone"]; webhook timestamps are ISO 8601 with an offset (`2017-10-03T13:48:26-04:00`) [VERIFIED]. Store UTC and convert the CSV values with the `America/New_York` zone, including both daylight-saving changes.
9. **Webhooks are requested in the ActBlue dashboard** ("the Integrations tab of your Dashboard"), one webhook per event type chosen from a dropdown: "ActBlue Default" (on that page "Default" means Donations), "ActBlue Default Refunds", "ActBlue Default Cancellations". They use HTTP Basic auth with a username and password we supply and need a URL that begins with `https://` [VERIFIED] ([Custom Integrations](https://secure.actblue.com/docs/custom_integrations), [Third Party Integrations](https://secure.actblue.com/docs/third_party_integrations)). That a request needs approval before it goes live is [REPORTED] (help-centre and vendor guides; ActBlue's docs say only "let us know the username and password" and "Let us know when you are ready to receive a test notification").
10. **Test the Rust HTTP client against ActBlue early.** One team found on 17 December 2026 that ActBlue's front door answered a correct request with an HTML "ActBlue — Forbidden" 403 purely because of the client's TLS fingerprint (Python urllib3's default context was refused, Python's standard-library context was accepted) [REPORTED, one source] ([Common Cause connector](https://github.com/common-cause/ccef_connections/blob/HEAD/src/ccef_connections/connectors/actblue.py)). Try `reqwest` with both `rustls` and `native-tls` before choosing.

## How to read the confidence tags

| Tag | Meaning in this file |
|---|---|
| [VERIFIED] | Read on a primary source: ActBlue's developer docs on `secure.actblue.com/docs` (opened in the 2026-12-20 fact-check) or ActBlue's own GitHub repository. |
| [REPORTED] | From a search-engine extract of an ActBlue page, or from third-party code or docs read in full on GitHub. Where it matters the text says which. "Third-party" facts that several independent projects agree on are noted as such. |
| [UNSURE] | From the researcher's prior knowledge, by inference from column names and sample values, or a third-party claim that ActBlue's own page does not support. Treat as a hypothesis. |

A source link sits next to each claim. Links to `secure.actblue.com/docs/*` were opened in the fact-check. Links to `support.actblue.com`, `help.actblue.com` and `www.actblue.com` were returned by web search; they could not be opened.

## 1. The three channels at a glance

| Channel | What it gives | Latency | Completeness | Use it for |
|---|---|---|---|---|
| CSV API | Paid contributions, refunds, cancelled recurring series, contributions through forms we manage | Minutes (ask, poll, download) | Full row detail, including fee, disbursement, check, refund and recovery columns | Nightly reconcile, backfill, the financial dashboard |
| Webhooks | One JSON POST per line item of each contribution, refund, recurring cancellation | Seconds | Fee only as `amountLessAbFees` (amount minus ActBlue fees); no disbursement IDs, no donor ID (see section 9) | Live totals, thank-you flows, DM automation triggers |
| Manual downloads | The same CSVs by hand, plus check-level reports and custom reports | Manual | Same as CSV API for contributions | First import, recovery if credentials are lost |

ActBlue itself says to treat its CSVs, not its webhooks, as the source of truth: "CSVs will provide the most thorough and accurate data about your fundraising, which is why they should be used for compliance instead of using webhooks" [VERIFIED] ([ActBlue CSV API docs](https://secure.actblue.com/docs/csv_api)).

## 2. The CSV API

### 2.1 Credentials

| Item | Finding | Tag |
|---|---|---|
| What you get | A **client UUID** (used as the username) and a **client secret** (used as the password). "These credentials only give access to the API; they will not allow you to log in to secure.actblue.com" | [VERIFIED] ([ActBlue CSV API docs](https://secure.actblue.com/docs/csv_api)) |
| Where | "Click on the 'API Credentials' link under 'Admin'" in the dashboard | [VERIFIED] (same page). A third-party script's "Dashboard, Tools, API credentials" path is wrong or out of date |
| Who can create them | Not stated on ActBlue's API page. Expect it to need an admin on the entity's dashboard | [UNSURE] |
| Scope | "A credential only gives you access to data for the campaign or organization you generated it for - it will not give you access to any other campaign or organization's data, even if you have access to them through your ActBlue admin user account." A group with two entities needs two credentials | [VERIFIED] (same page; also observed by [Common Cause PR 5](https://github.com/common-cause/ccef_connections/pull/5)) |
| Is the secret shown only once? | Not confirmed. Assume yes: store it in the server's secret store the moment it is created | [UNSURE] |

### 2.2 Authentication and base URL

- Base URL: `https://secure.actblue.com/api/v1` ("All API endpoints start with https://secure.actblue.com/api/v1") [VERIFIED] ([ActBlue CSV API docs](https://secure.actblue.com/docs/csv_api)). Versioning is in the URL; only `v1` exists; ActBlue may add response properties without a new version, so tolerate unknown keys [VERIFIED].
- Auth: HTTP Basic on all endpoints, `Authorization: Basic base64(client_uuid + ":" + client_secret)`; SSL is required [VERIFIED] (same page).
- Send a JSON body with `Accept: application/json` (ActBlue's own sample script sets `accept: 'application/json'` and posts `json:`) [VERIFIED]. ActBlue's FAQ: a `404` on either endpoint usually means `http://` instead of `https://`, or the wrong method [VERIFIED].
- There is no OAuth flow and no "who am I" endpoint. A cheap way to test a credential without starting an export: `GET /csvs/00000000-0000-0000-0000-000000000000` answers `404` "CSV request not found" when the credential is good and `401` (JSON body) when it is bad [REPORTED, one source] ([Common Cause connector](https://github.com/common-cause/ccef_connections/blob/HEAD/src/ccef_connections/connectors/actblue.py)).

### 2.3 Endpoints

| Step | Request | Success | Tag |
|---|---|---|---|
| Create CSV | `POST https://secure.actblue.com/api/v1/csvs` with a JSON body | `202 Accepted`, JSON with `id` (a UUID string) | [VERIFIED] ([ActBlue CSV API docs](https://secure.actblue.com/docs/csv_api)) |
| Get CSV | `GET https://secure.actblue.com/api/v1/csvs/{id}`, no request body | `200 OK`, JSON with `id`, `download_url`, `status` | [VERIFIED] (same page) |
| Download | `GET {download_url}` with **no** Authorization header ("the CSV download URL is presigned") | The CSV file | [VERIFIED] (same page, FAQ) |

Request body:

```json
{
  "csv_type": "paid_contributions",
  "date_range_start": "2026-12-01",
  "date_range_end": "2026-12-20"
}
```

Response shapes. The first and last are ActBlue's own examples [VERIFIED] (ActBlue's create example has a stray trailing comma, which is not valid JSON; real responses should not, but parse leniently). The middle one is built from the docs' statement that `download_url` is "Null until CSV has finished generating":

```json
{ "id": "928759de-17a4-11eb-adc1-0242ac120002" }
```

```json
{ "id": "928759de-17a4-11eb-adc1-0242ac120002", "status": "in_progress", "download_url": null }
```

```json
{ "id": "928759de-17a4-11eb-adc1-0242ac120002", "download_url": "https://www.example.com/example.csv", "status": "complete" }
```

- `status` is "either 'in_progress' or 'complete'" [VERIFIED]. No failure status is documented. Treat any other value, or a missing `download_url` when the status is not `in_progress`, as failed.
- `download_url` is presigned [VERIFIED]; that it is an S3 link is [REPORTED, one source] (OhioPride). ActBlue's table labels its format "String (UUID)", which is evidently a copy error; it is a URL.
- The id is a UUID string [VERIFIED].

### 2.4 `csv_type` values

| `csv_type` | What the file contains | Columns | Tag |
|---|---|---|---|
| `paid_contributions` | ActBlue: "paid, non-refunded contributions to the campaign or organization you created the credential for. Equivalent to the 'Contributions over a specified time period' CSV on the Downloads page in your ActBlue dashboard." One row per line item, so each monthly or weekly instalment is its own row (each recurrence has its own `Lineitem ID`) | 101 (section 3.1) | [VERIFIED] wording ([ActBlue CSV API docs](https://secure.actblue.com/docs/csv_api)); column count [REPORTED, third-party fixture] |
| `refunded_contributions` | ActBlue: "contributions to the requesting campaign or organization that were refunded during the date range you specified". Same columns as paid, with `Refund ID` and `Refund Date` filled | Same 101 [REPORTED] | [VERIFIED] wording; layout [REPORTED] ([OhioPride](https://github.com/zachJCG/OhioPride/blob/HEAD/lib/actblue.mjs)) |
| `managed_form_contributions` | ActBlue: "contributions made through any form that is managed by the requesting entity, including contributions to other entities on tandem forms" | Same 101 [UNSURE]; the `Managed Entity Name` columns are filled | [VERIFIED] wording |
| `cancelled_recurring_contributions` | ActBlue: "recurring contributions that were cancelled between the dates you selected". One row per cancelled recurring series | 49, a different layout (section 3.2) | [VERIFIED] wording; layout [REPORTED] from [OhioPride](https://github.com/zachJCG/OhioPride/blob/HEAD/tests/fixtures/actblue-headers.mjs) and [Common Cause PR 5](https://github.com/common-cause/ccef_connections/pull/5) |

ActBlue's wording ("refunded during the date range", "cancelled between the dates") indicates that refunds are filtered by refund date and cancellations by cancellation date [VERIFIED as wording; not tested on live data]. Still pull overlapping windows and upsert.

### 2.5 Dates, range and time zone

| Item | Finding | Tag |
|---|---|---|
| Parameter names | `date_range_start`, `date_range_end` | [VERIFIED] ([ActBlue CSV API docs](https://secure.actblue.com/docs/csv_api)) |
| Format | "String, in YYYY-MM-DD format". A bad value returns `{"errors":[{"message":"date_range_start or date_range_end is invalid, please use a valid date with the format YYYY-MM-DD"}]}` | [VERIFIED] (same page) |
| Inclusive or exclusive | Start inclusive, end exclusive. To get all of January, send `2026-01-01` to `2026-02-01` | [REPORTED] (Parsons docstring; Common Cause connector). ActBlue's page does not say; its example uses exactly `2020-01-01` to `2020-02-01` and its sample script ends the range at tomorrow's date, which fits an exclusive end |
| Maximum range | 6 months per request | [UNSURE] Third-party only ([OhioPride](https://github.com/zachJCG/OhioPride/blob/HEAD/lib/actblue.mjs): "ActBlue caps a single CSV request at six months"; [csc-filer-kit](https://github.com/aina-votes/csc-filer-kit/blob/HEAD/.claude/skills/csc-filer/tools/actblue_pull.py): "The date range must be 6 months or less"). ActBlue's CSV API page, read in full on 2026-12-20, states no maximum. Keep windows at 180 days or less anyway; it costs nothing |
| Time zone of the timestamps inside the CSV | US Eastern wall clock, no offset. ActBlue: `Payment Date` "Payment timestamp down to the second in Eastern Time"; Report Builder's `Paid At` (= CSV `Date`) "uses the America/New_York database timezone". One team also matched 145 exported rows "to the second" using `America/New_York` | [VERIFIED] ([CSV API field descriptions](https://secure.actblue.com/docs/csv_api), [Report Builder](https://secure.actblue.com/docs/report_builder)) |
| Caching | "A generated report is cached for two hours, so if you retrieve the same report within two hours, you will not receive any new data." Whether a different date range counts as a different report is not stated | [VERIFIED] (CSV API page); the last point [UNSURE] |
| Time zone the date range is cut in | Not confirmed. Assume Eastern | [UNSURE] |
| Full ISO timestamps in the range fields | One client sends `2026-09-08T00:00:00.000Z` style values and reports that it works. Do not rely on it; send plain dates | [REPORTED, one source] |

### 2.6 Rate limits

- The create endpoint allows **10 successful requests per minute**. Past that the API answers **`429` (Too Many Requests)** and you "will need to wait 10 minutes before making further requests". ActBlue says the limits may change, so clients should handle `429` and slow down [VERIFIED] ([ActBlue CSV API docs](https://secure.actblue.com/docs/csv_api)).
- No limit on the status endpoint is documented in what was retrieved [UNSURE]. Poll every 3 to 5 seconds with backoff.
- Every POST starts a real export job on ActBlue's side, so never retry a POST blindly; retry only on `429` or a network failure where no `id` came back [REPORTED] ([Common Cause connector](https://github.com/common-cause/ccef_connections/blob/HEAD/src/ccef_connections/connectors/actblue.py)).

### 2.7 Download URL lifetime

The URL is "valid for 10 minutes after retrieval" and "until it expires, it could be used by anyone to download the CSV", so never log it [VERIFIED] ([ActBlue CSV API docs](https://secure.actblue.com/docs/csv_api)). If it has expired, "you'll need to make another request to the Get CSV endpoint, which will return a new URL"; no new export is needed [VERIFIED] (same page, FAQ).

### 2.8 Errors

| HTTP | When | Body | Tag |
|---|---|---|---|
| any `4xx`/`5xx` | ActBlue: "Requests that error will also have a response body with more details", shaped `{"errors":[{"message":"..."}]}` | JSON | [VERIFIED] ([ActBlue CSV API docs](https://secure.actblue.com/docs/csv_api)) |
| `401` | Wrong UUID or secret, or a revoked credential | JSON | [REPORTED] (Common Cause connector; OhioPride notes) |
| `403` with an HTML page titled "ActBlue — Forbidden" | The edge refused the client before auth (TLS fingerprint, see Bottom line 10) | HTML, not JSON | [REPORTED, one source] |
| `404` "CSV request not found" | Unknown CSV id | JSON | [REPORTED, one source]. ActBlue's FAQ also lists `404` for `http://` URLs and the wrong method [VERIFIED] |
| `4xx` with "date_range_start or date_range_end is invalid, please use a valid date with the format YYYY-MM-DD" | Bad date | JSON `errors` array | [VERIFIED] message; exact status code not stated [UNSURE] |
| `429` | More than 10 successful creates in a minute | Wait 10 minutes | [VERIFIED] |
| `5xx` | ActBlue side ("should be rare") | Retry the status poll a few times | [VERIFIED] meaning; retry policy is ours |

### 2.9 File format

| Property | Finding | Tag |
|---|---|---|
| Encoding | UTF-8 with a byte-order mark; strip it | [REPORTED] (Common Cause decodes `utf-8-sig`) |
| Line endings | CRLF | [REPORTED, one source] (OhioPride fixture notes) |
| Quoting | Standard CSV: fields with commas, quotes or newlines are wrapped in double quotes, quotes doubled | [REPORTED] |
| Booleans | `t` and `f`; blank means not applicable. ActBlue's field table describes most flags as "(true or false)" and `Recur Weekly` as `"t" if this contribution recurs weekly`, and lists an `Approved` column as `"y"`; so accept `t`/`f`/`true`/`false`/`y`/blank | [REPORTED] (Parsons and OhioPride fixtures); the wording [VERIFIED] ([CSV API field descriptions](https://secure.actblue.com/docs/csv_api)) |
| Money | Decimal dollars as text, `25.00` | [REPORTED] |
| Timestamps | `YYYY-MM-DD HH:MM:SS`, Eastern, no offset. `Check Date` is a bare date | [REPORTED] |
| Duplicate headers | `Reserved` appears 7 times | [REPORTED] |
| Empty range | Not confirmed; expect a header-only file | [UNSURE] |

### 2.10 Recommended ingester behaviour (Rust)

1. Keep a watermark per `csv_type`. Each run asks for `[watermark minus 7 days, tomorrow)` and upserts on `lineitem_id`. Overlap is free because the key is stable.
2. Three or four POSTs per run (paid, refunded, cancelled, and managed forms if the campaign manages tandem forms). That stays far below 10 a minute. Because ActBlue caches a generated report for two hours [VERIFIED], do not re-run the same `csv_type` and range more often than every two hours expecting new rows; for anything fresher, rely on webhooks.
3. Backfill history in windows of at most 180 days, oldest first, no more than 8 creates a minute.
4. On `429`, stop all ActBlue calls for 10 minutes.
5. Poll the status endpoint until `download_url` is present (ActBlue's sample polls every second; "some CSVs may take several minutes to generate"); give up after 15 minutes and record the failure.
6. Download immediately, without the auth header. If the URL has expired, GET the status endpoint again for a fresh URL [VERIFIED]. Save the raw file (it holds donor PII: encrypt at rest, restrict access) and the `id` in a `csv_pulls` table before parsing.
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

**The header strings and their order are [REPORTED]** (third-party fixture; ActBlue publishes descriptions, not the header order). **Meanings marked [VERIFIED] are quoted or closely paraphrased from ActBlue's own "CSV API Field Descriptions" table** at the bottom of [secure.actblue.com/docs/csv_api](https://secure.actblue.com/docs/csv_api) (read 2026-12-20); unmarked meanings are the researcher's reading and are [UNSURE]. Examples come from fixture rows (fake people, realistic shapes).

**Columns ActBlue describes that are not in the 101-column header recorded in September 2026** [VERIFIED as described; whether and where they appear in a file is UNSURE]: `Payment Created At` ("Timestamp for when the line item was initiated — the contribution date of record per FEC guidance. For ACH contributions, this is the date to report. For recurring contributions, this reflects the specific recurrence. Down to the second in Eastern Time."), `Approved` (`"y"` if approved), `Card AVS`, `Card Expiration`, `Card Last 4`, `Is Tip` ("whether or not the line item is a tip for ActBlue"), `Merchant ID` ("The ActBlue ID of the merchant account associated with this entity"). The Report Builder notes that the card columns are "Only available to groups who are required to report payment source info for compliance". The parser must accept them by name. `Payment Created At` matters for FEC reporting: if present, prefer it as the date of record.

| # | Header | Meaning | Format and example |
|---|---|---|---|
| 1 | `Receipt ID` | "The ActBlue order number (e.g. AB999999)" [VERIFIED]. Equals `contribution.orderNumber` in webhooks. **The same for every recurrence of a recurring contribution, so not unique per row** [VERIFIED] (Report Builder: Order Number "will remain the same for each recurrence ... Equivalent to the 'Receipt ID' field in other CSV downloads"). One third-party project's tests assume a new receipt per instalment; that is wrong | Text, `AB` then digits: `AB12345678` |
| 2 | `Date` | "Timestamp for the contribution" [VERIFIED]; the Report Builder's `Paid At` ("Payment timestamp down to the second in Eastern Time") is "Equivalent to 'Date' in other CSV downloads" [VERIFIED] | Eastern timestamp: `2020-01-01 04:33:42` |
| 3 | `Amount` | "The USD amount of the contribution, in decimal form (e.g. 25.90)" [VERIFIED]; per line item | Decimal: `25.00` |
| 4 | `Recurring Total Months` | "The number of pledged months a donor has specified, including the initial contribution"; `unlimited` if not limited; empty means not recurring [VERIFIED] | `36`, `unlimited`, or blank |
| 5 | `Recurrence Number` | "A count of the recurrences for this line item. One-time contributions will simply show '1'" [VERIFIED]. Note: the webhook's `sequence` and the Report Builder's `Recurrence Number` are **zero-based** ('0' for one-time) [VERIFIED], so this CSV value = webhook `sequence` + 1 | Integer: `4` |
| 6 | `Recipient` | "A descriptive name of the entity (e.g. Peter Gibbons for Congress)" [VERIFIED] | `Ohio Pride PAC` |
| 7 | `Fundraising Page` | "A link to the contribution form used" [VERIFIED]; the Report Builder's `Contribution Form URL` is its equivalent. Fixtures show only the form's slug, so accept either a slug or a full URL and normalise to the slug | `ohio-pride-pac` (fixture) |
| 8 | `Fundraising Partner` | "The name of the fundraising partner" [VERIFIED] | Text or blank |
| 9 | `Reference Code 2` | "An optional tracking code that you can add to the link of your contribution form" [VERIFIED]; the `refcode2` link value | Text or blank |
| 10 | `Reference Code` | Same description [VERIFIED]; the `refcode` link value | `website_donate_25` |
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
| 25 | `Check Number` | "The original check number for the disbursement of this contribution" [VERIFIED] | Text or blank |
| 26 | `Check Date` | "The date of the original disbursement that this contribution was part of" [VERIFIED] (Report Builder calls it `Disbursed At`) | Date: `2020-01-05` |
| 27 | `Employer Addr1` | Employer address, collected where a state requires it | Text or blank |
| 28 | `Employer Addr2` | | Text or blank |
| 29 | `Employer City` | | Text or blank |
| 30 | `Employer State` | | Text or blank |
| 31 | `Employer ZIP` | | Text or blank |
| 32 | `Employer Country` | | Text or blank |
| 33 | `Donor ID` | "Donor's ActBlue ID" [VERIFIED]. Not in webhooks [VERIFIED: absent from ActBlue's webhook spec]. Scope (global or per entity) not stated [UNSURE] | Integer text: `900001` |
| 34 | `Fundraiser ID` | "The ActBlue ID for the community or supporter form" [VERIFIED] (the form, not the person) | Text or blank |
| 35 | `Fundraiser Recipient ID` | "The name of the community or supporter form" [VERIFIED] (despite the header, a name) | Text or blank |
| 36 | `Fundraiser Contact Email` | "The email address of the ActBlue user that created the community or supporter form" [VERIFIED] | Text or blank |
| 37 | `Fundraiser Contact First Name` | | Text or blank |
| 38 | `Fundraiser Contact Last Name` | | Text or blank |
| 39 | `Partner ID` | "The ActBlue ID for the fundraising partner" [VERIFIED] | Text or blank |
| 40 | `Partner Contact Email` | | Text or blank |
| 41 | `Partner Contact First Name` | | Text or blank |
| 42 | `Partner Contact Last Name` | | Text or blank |
| 43 | `Reserved` | Unused | Blank |
| 44 | `Lineitem ID` | **"Uniquely identifies contributions across recurrences and recipients". Use as the primary key** [VERIFIED]. Equals `lineitems[].lineitemId` in webhooks | Integer text: `123456789` |
| 45 | `AB Test Name` | "the name of the test (e.g. branded_layout)" [VERIFIED] | Text or blank |
| 46 | `AB Variation` | "the name of the variation shown (e.g. control)" [VERIFIED] | Text or blank |
| 47 | `Recipient Committee` | "The committee name of the contribution recipient" [VERIFIED]; for groups without a committee, the display name [VERIFIED, Report Builder]. Corresponds to `lineitems[].committeeName` | `ActBlue Federal` |
| 48 | `Recipient ID` | "The ActBlue ID for the contribution recipient" [VERIFIED]. Corresponds to `lineitems[].entityId` | Integer text: `1234` |
| 49 | `Recipient Gov ID` | "The FEC or other government ID for the contribution recipient if it exists" [VERIFIED]. Corresponds to `lineitems[].fecId` | `C001231234` or blank |
| 50 | `Recipient Election` | "A description of the election that the contribution recipient is fundraising for" [VERIFIED] | Text or blank |
| 51 | `Reserved` | Unused. One fixture shows `f` here | |
| 52 | `Payment ID` | "The ActBlue ID of the payment associated with this line item, if it was disbursed" [VERIFIED] | Integer text: `987654321` |
| 53 | `Payment Date` | "Payment timestamp down to the second in Eastern Time" [VERIFIED] | Eastern timestamp |
| 54 | `Disbursement ID` | "The ActBlue ID of the disbursement associated with this line item, if it was disbursed" [VERIFIED]. Blank until paid out | Integer text or blank |
| 55 | `Disbursement Date` | "Timestamp of when the funds were disbursed to the entity" [VERIFIED] | Eastern timestamp or blank |
| 56 | `Recovery ID` | ActBlue: a contribution is "recovered" if a donor requests a refund after it was disbursed; "This ID corresponds to the disbursement ID the funds were subtracted from after the contribution was refunded" [VERIFIED]. Whether chargebacks also produce recoveries is not stated [UNSURE] | Text or blank |
| 57 | `Recovery Date` | "Timestamp of when the funds were recovered from the entity; this date should match the check date that the recovered contribution was subtracted from" [VERIFIED] | Timestamp or blank |
| 58 | `Refund ID` | "The ActBlue ID of the refund associated with this line item, if it was refunded" [VERIFIED]. Filled in `refunded_contributions` [REPORTED] (OhioPride) | Text or blank |
| 59 | `Refund Date` | "Timestamp of when ActBlue refunded the donor" [VERIFIED] | Timestamp or blank |
| 60 | `Fee` | "This amount is only the ActBlue fee" [VERIFIED] (so a Stripe merchant-account fee is separate: the Report Builder has `Stripe Fee Amount`). `0.08` on a `2.00` gift in one fixture | Decimal: `0.08` |
| 61 | `Recur Weekly` | `"t" if this contribution recurs weekly` [VERIFIED] | `t` / `f` / blank |
| 62 | `ActBlue Express Lane` | "Whether the contribution was made through ActBlue Express Lane" [VERIFIED] | `t` / `f` |
| 63 | `Reserved` | | |
| 64 | `Card Type` | "The issuer of the card used to pay for this contribution" [VERIFIED]; Report Builder: only available to groups required to report payment source info and groups accepting American Express, so usually blank [VERIFIED]. Was `Reserved` in 2020 | `visa` |
| 65 to 68 | `Reserved` (four times) | | |
| 69 | `Mobile` | "Whether the contribution was made on a mobile device" [VERIFIED] | `t` / `f` |
| 70 | `Recurring Upsell Shown` | "whether the donor saw a post-donation recurring upsell window" [VERIFIED] | `t` / `f` / blank |
| 71 | `Recurring Upsell Succeeded` | "whether the donor accepted a recurring upsell" [VERIFIED] | `t` / `f` / blank |
| 72 | `Double Down` | "Whether the line item was self-matched (true or false)" [VERIFIED] | `t` / `f` / blank |
| 73 | `Smart Recurring` | "if this was a contribution made via the Smart Recurring feature" (a different recurring amount from the initial gift) [VERIFIED] | `t` / `f` / blank |
| 74 | `Monthly Recurring Amount` | "the dollar amount that will be processed for each recurrence ... can be different than the 'amount' field when Smart Recurring is used. Will be null for one-time contributions" [VERIFIED] | Decimal; fixtures show `0.00` for one-time, so treat `0.00` and blank alike |
| 75 | `Apple Pay` | "Whether the contribution was made with Apple Pay" [VERIFIED]. Google Pay and Venmo have no CSV API column; the Report Builder's `Payment Method` lists 'Apple Pay®', 'Google Pay™', 'Card', 'PayPal™', 'Venmo™' [VERIFIED] | `t` / `f` |
| 76 | `Card Replaced by Account Updater` | Whether the card on a recurring contribution was automatically updated because it was lost or expired [VERIFIED] | `t` / `f` / blank |
| 77 | `ActBlue Express Donor` | "Whether the donor is an ActBlue Express user" [VERIFIED] | `t` / `f` |
| 78 | `Custom Field 1 Label` | "Label of custom field if one is included on the contribution form" [VERIFIED]. Only one custom field fits in the CSV; webhooks carry a list [VERIFIED] | Text or blank |
| 79 | `Custom Field 1 Value` | Donor's answer | Text or blank |
| 80 | `Donor US Passport Number` | "U.S. Passport number when required for international donors" [VERIFIED]. Sensitive: do not show in the app | Text or blank |
| 81 | `Text Message Opt In` | SMS consent. Equals `contribution.textMessageOption`. `unknown` if donors were not asked; ActBlue says to contact support@actblue.com before using donor numbers for texting [VERIFIED] | `unknown`, `opt_in`, `opt_out` [VERIFIED] |
| 82 | `Gift Identifier` | "For a form with enabled recurring gift promotion, the unique identifier you assign to the gift" [VERIFIED]. **Not merchandise**: merchandise-form purchases are only in the webhook's `merchandise[]` | Text or blank |
| 83 | `Gift Declined` | Donor opted out of the recurring-gift promotion's gift [VERIFIED] | `t` / `f` / blank |
| 84 | `Shipping Addr1` | Shipping address given for a recurring-gift promotion [VERIFIED] | Text or blank |
| 85 | `Shipping City` | | |
| 86 | `Shipping State` | | |
| 87 | `Shipping Zip` | | |
| 88 | `Shipping Country` | | |
| 89 | `Weekly Recurring Amount` | Amount processed each week for weekly recurring; null for one-time [VERIFIED] | Decimal or blank |
| 90 | `Smart Boost Amount` | "For a form with enabled smart boost post donation upsell, the amount upsold" [VERIFIED] | Decimal or blank |
| 91 | `Smart Boost Shown` | Whether the donor saw the Smart Boost window [VERIFIED] | `t` / `f` / blank |
| 92 | `Bump Recurring Seen` | "Indicates that a donor has landed on the bump request page" [VERIFIED] | `t` / `f` / blank |
| 93 | `Bump Recurring Succeeded` | "Indicates that the donor has confirmed to bump to a higher amount" [VERIFIED] | `t` / `f` / blank |
| 94 | `Weekly to Monthly Rollover Date` | Date a weekly recurring contribution has been or will be converted to monthly ("post-election") [VERIFIED] | Date or blank |
| 95 | `Weekly Recurring Sunset` | "the last date that the contribution will recur (e.g. '2020-05-01')" [VERIFIED] | Date or blank |
| 96 | `Recurring Type` | Kind of recurring pledge | ActBlue's documented values: `initially forever`, `initially monthly`, `initially weekly`, `initially monthly adjustable` [VERIFIED]. The fixture's `forever` is not a documented value; store as free text |
| 97 | `Recurring Pledged` | "The number of contributions the donor had pledged, including the first" [VERIFIED] | `1` for one-time, `forever` for open-ended [REPORTED, fixture] |
| 98 | `Paypal` | "Whether the contribution was made with PayPal" [VERIFIED] | `t` / `f` |
| 99 | `Kind` | Kind of form. Equals `form.kind` | `page` (default), `merchandise`, `event`, `embed`, `autogenerated` (created by donors via donor admin tools) [VERIFIED] |
| 100 | `Managed Entity Name` | "For managed forms, the display name of the entity that manages the form" [VERIFIED] | Text or blank |
| 101 | `Managed Entity Committee Name` | "For managed forms, the committee name of the entity that manages the form" [VERIFIED] | Text or blank |

Column history, for anyone reading older files [REPORTED]: 91 columns ending at `Smart Boost Shown` (2020, with column 64 `Reserved`); column 64 became `Card Type`; columns 92 to 101 were appended later.

### 3.2 Cancelled recurring CSV: `cancelled_recurring_contributions`

49 columns, live header recorded 2026-09-08 [REPORTED] ([fixture](https://github.com/zachJCG/OhioPride/blob/HEAD/tests/fixtures/actblue-headers.mjs)). A second project confirms independently that this export alone carries `Credit Card Expiration`, `Cancelled On` and `Cancelation Reason` [REPORTED] ([Common Cause PR 5](https://github.com/common-cause/ccef_connections/pull/5)). Two spellings are ActBlue's own and must be matched exactly: `Cancelation Reason` (one "l") and `Managed Entitity Name` (extra "ti").

```text
Receipt ID,Recurrence Amount,Total Amount,Initial Pledge Length,Recurrence Frequency,Initial Contribution Date,Cancelled On,Express Donor,Donor First Name,Donor Last Name,Donor Address,Donor City,Donor State,Donor ZIP,Donor Country,Donor Occupation,Donor Employer,Donor Email,Donor Phone,Reference Code,Bump Recurring Seen,Bump Recurring Succeeded,Contribution Form,Credit Card Expiration,Recurring Period,Recurring Duration,AB Test Name,Weekly Recurring Sunset,Is Paypal,Is Mobile,AB Test Variation,With Express Lane,Express Sign Up,Text Message Option,Gift Declined,Gift Identifier,Smart Boost Amount,Recur Completed,Cancelation Reason,Is Eligible For Express Lane,Sequence,FEC Id,Committee Name,Recurring Amount,Form Name,Form Kind,Managed Entitity Name,Managed Entity Committee Name,Owner Email
```

| # | Header | Meaning [UNSURE unless marked] | Example (fixture) |
|---|---|---|---|
| 1 | `Receipt ID` | Receipt of the series (its first contribution) | `AB300000101` |
| 2 | `Recurrence Amount` | Amount processed for each recurrence; may differ from the first gift under Smart Recurring [VERIFIED] | `19.69` |
| 3 | `Total Amount` | "The sum total (USD) of all recurrences of this line item" [VERIFIED] | `39.38` |
| 4 | `Initial Pledge Length` | Same as `Recurring Pledged`: "The number of contributions the donor had pledged, including the first" [VERIFIED] | `unlimited` |
| 5 | `Recurrence Frequency` | Same as `Recurring Period`: `once`, `weekly` or `monthly` [VERIFIED] | `monthly` |
| 6 | `Initial Contribution Date` | "Timestamp for the contribution" [VERIFIED]; the series' first gift | `2026-04-16 12:10:46` |
| 7 | `Cancelled On` | "Timestamp of the cancellation" [VERIFIED] | `2026-06-01 10:00:00` |
| 8 | `Express Donor` | Same as `ActBlue Express Donor` [VERIFIED] | `f` |
| 9 to 19 | `Donor First Name`, `Donor Last Name`, `Donor Address`, `Donor City`, `Donor State`, `Donor ZIP`, `Donor Country`, `Donor Occupation`, `Donor Employer`, `Donor Email`, `Donor Phone` | Note `Donor Address`, not `Donor Addr1` | |
| 20 | `Reference Code` | | `website_founding_stonewall` |
| 21, 22 | `Bump Recurring Seen`, `Bump Recurring Succeeded` | | |
| 23 | `Contribution Form` | Form name | `ohio-pride-pac` |
| 24 | `Credit Card Expiration` | Useful for "why did it lapse" analysis. (ActBlue's table lists `Card Expiration`; this header is from the fixture) | `MM/YYYY` in webhook samples |
| 25 | `Recurring Period` | | `monthly` |
| 26 | `Recurring Duration` | ActBlue: "For a cancelled monthly recurring contribution, this will display the number of times the contribution recurred. For a cancelled inifinitely recurring contribution, this will display 'infinity'" [VERIFIED]. The fixture shows `forever`, the webhook spec says `infinite`: accept all three | `forever` (fixture) |
| 27, 31 | `AB Test Name`, `AB Test Variation` | | |
| 28 | `Weekly Recurring Sunset` | | |
| 29, 30 | `Is Paypal`, `Is Mobile` | | |
| 32, 33 | `With Express Lane`, `Express Sign Up` | | |
| 34 | `Text Message Option` | | `unknown` |
| 35, 36 | `Gift Declined`, `Gift Identifier` | | |
| 37 | `Smart Boost Amount` | | |
| 38 | `Recur Completed` | "The number of recurring contributions that were completed prior to the cancellation, including the first" [VERIFIED] | `2` |
| 39 | `Cancelation Reason` | "The reason a donor decided to cancel a recurring contribution" [VERIFIED] | ActBlue's cancellation webhook example carries free text (`"I only wanted to donate once."`) [VERIFIED]; the fixture shows `donor_request`. Store as free text, not an enum |
| 40 | `Is Eligible For Express Lane` | "Whether the donor is eligible to donate through Express Lane" [VERIFIED] | |
| 41 | `Sequence` | Listed by ActBlue as a synonym of `Recurrence Number` [VERIFIED]; whether it is zero-based here is [UNSURE] | `2` |
| 42 | `FEC Id` | | |
| 43 | `Committee Name` | | `Ohio Pride PAC` |
| 44 | `Recurring Amount` | | `19.69` |
| 45, 46 | `Form Name`, `Form Kind` | | `ohio-pride-pac`, `page` |
| 47, 48 | `Managed Entitity Name`, `Managed Entity Committee Name` | | |
| 49 | `Owner Email` | "For community forms, the email of the user who owns the form" [VERIFIED] | |

There is **no `Lineitem ID` column** in this file. Key cancellations on `Receipt ID` [REPORTED] (a Community Tech Alliance pull request names `Receipt_ID` as the merge key for cancelled recurring and `Lineitem_ID` for refunds: [dbt-cta PR 522](https://github.com/community-tech-alliance/dbt-cta/pull/522), seen through search only).

This layout mirrors the webhook JSON key by key (`contributionForm`, `creditCardExpiration`, `recurringPeriod`, `recurringDuration`, `withExpressLane`, `expressSignup`, `textMessageOption`, `isEligibleForExpressLane`, `sequence`, `fecId`, `committeeName`, form `name`, `kind`, `ownerEmail`). That suggests the file is a flattened cancellation webhook [UNSURE, inference].

### 3.3 Manual exports from the dashboard

| Export | Where | What is known | Tag |
|---|---|---|---|
| Contribution CSV for a date range | Dashboard, "Downloads" page | ActBlue: `paid_contributions` is "Equivalent to the 'Contributions over a specified time period' CSV on the Downloads page", and "You can download the same CSV reports from your dashboard, by going to the Downloads page". So expect the same 101-column file | [VERIFIED] ([ActBlue CSV API docs](https://secure.actblue.com/docs/csv_api)); identical header still to be checked on a real download |
| Cancelled recurring CSV | Dashboard download | Covers only the **last 60 days**. The API has no such limit documented, so use the API for history | [REPORTED] ([How can I download recurring data? (Core ActBlue)](https://help.actblue.com/hc/en-us/articles/16870066688407-how-can-i-download-recurring-data)) |
| CSV for one disbursement check | Dashboard, "Reporting Center" ("Please visit the Reporting Center in your ActBlue Dashboard for contributions by disbursement" [VERIFIED], [Report Builder](https://secure.actblue.com/docs/report_builder)), then download the CSV for the check | Same column names as section 3.1 (the converter built on it reads the same 94 named columns) | [REPORTED] ([orestarblue README](https://github.com/rgalanakis/orestarblue/blob/HEAD/README.md)) |
| Custom report (Report Builder) | Dashboard | Users pick columns, filters and a date range; templates save columns and filters, but "a date range must be selected each time". Filters use the contribution's status when the report is generated; un-disbursed contributions are "pending". **Its column names differ from the CSV API's** (alias table below) | [VERIFIED] ([Report Builder data dictionary](https://secure.actblue.com/docs/report_builder)) |
| Contribution Search | Dashboard tab | A search screen for single contributions; not read | [REPORTED] (title only: [Understanding Your Contribution Search Tab](https://help.actblue.com/hc/en-us/articles/16870094881687-Understanding-Your-Contribution-Search-Tab)) |

**Report Builder column aliases** [VERIFIED] ([data dictionary](https://secure.actblue.com/docs/report_builder), which states each equivalence): `Order Number` = `Receipt ID` (not unique: same for every recurrence); `Paid At` = `Date`; `Refcode` = `Reference Code`; `Refcode 2` = `Reference Code 2`; `Contribution Form URL` = `Fundraising Page`; `Form Owner Email` = `Fundraiser Contact Email`; `Donor Address Line 1` = `Donor Addr1`; `Employer Address Line 1` = `Employer Addr1`; `Disbursed At` = `Check Date`; `Disbursement Check Number` = `Check Number`; `Recurring Amount` = `Monthly Recurring Amount`; `Gift Identifier Shown` = `Gift Identifier`; `Via Mobile` = `Mobile`; `Pledged Recurring Duration` ≈ `Recurring Total Months` (also covers weekly). **Trap:** the Report Builder's `Recurrence Number` is zero-based ('0' for one-time), unlike the CSV API's (`1` for one-time). Columns only in the Report Builder: `Payment Created At` (FEC date of record), `Refunded?`, `Form Branding Name`, `Form Owner Type` ('Managed by my group', 'Managed by another group', 'Managed by your supporters', 'Donor Dashboard'), `Donor U.S. Passport Verified`, `Bump Your Recurring Amount`, `Bump Your Recurring Link`, `Cancelled Recurring?`, `Initial Recurring Contribution Date`, `Is Recurring`, `Card AVS`, `Card Expiration`, `Card Last 4`, `Payment Method` ('Apple Pay®', 'Google Pay™', 'Card', 'PayPal™', 'Venmo™'), `Payment Processor` ('Stripe', 'WorldPay', 'PayPal'), `Stripe Fee Amount` (not refunded when the contribution is refunded), `ActBlue Express Contribution`, `Custom Field Label`, `Custom Field Value`.

Import rule for the app's "Upload an ActBlue file" button: detect the file kind from its header row, in this order (`Order Number` without `Receipt ID` means a Report Builder custom report, which may also have `Lineitem ID`, so check it first and map through the alias table, including the zero-based `Recurrence Number`; `Cancelled On` present means a cancellation file; `Receipt ID` plus `Lineitem ID` means a contribution file), map by name, and show the user which kind was recognised and how many rows were new.

## 4. Webhooks

### 4.1 Types

The dashboard's dropdown "includes ActBlue Default webhooks and webhooks specifically meant for a few third-party services" (Blue State Digital is the one with its own type; ActionKit 2.0, CallTime, Zapier, NGP Digital 8 and others now use ActBlue Default) [VERIFIED] ([Third Party Integrations](https://secure.actblue.com/docs/third_party_integrations); the old `docs/webhooks_guide` URL now redirects there). The first draft's "ActionKit 2.0 is its own type" is out of date. For our own endpoint pick ActBlue Default: "ActBlue Default webhooks can send notifications about contributions to a number of different third-party services, as well as your own custom endpoints" [VERIFIED].

The Default family covers three events, each requested as its own webhook ("contributions, refunds, or recurring contribution cancellations"; for refunds and cancellations "select 'ActBlue Default Refunds' or 'ActBlue Default Cancellations' from the dropdown menu") [VERIFIED] (same page):

| Webhook type to select | Fires when |
|---|---|
| `ActBlue Default` | A contribution is made, including each recurring instalment |
| `ActBlue Default Refunds` | A contribution is refunded |
| `ActBlue Default Cancellations` | A recurring contribution is cancelled |

ActBlue's spec lists exactly these three: "We have webhooks available for three different types of events ... Donations, Refunds, Cancellations" [VERIFIED] ([Custom Integrations](https://secure.actblue.com/docs/custom_integrations)). There is no disbursement, chargeback or donor-update webhook. `disbursedAt` and `recoveredAt` appear only on **refund** payloads [VERIFIED]. Declined contributions are sent on the Donations webhook (status `declined`) only "if your webhook is configured to notify for declined contributions" [VERIFIED].

The first draft quoted a search summary that ActBlue "does not currently have a supported API"; that wording is not on the current pages [UNSURE, likely out of date]. Webhooks plus the two-endpoint CSV API are still all there is.

### 4.2 How to turn them on

1. In the campaign's ActBlue dashboard open the **Integrations** tab ("You can request a new webhook in the Integrations tab of your Dashboard"; also called "the Webhooks Integrations tab") [VERIFIED] ([Custom Integrations](https://secure.actblue.com/docs/custom_integrations), [Third Party Integrations](https://secure.actblue.com/docs/third_party_integrations)). The exact menu path ("Tools, then Integrations, then Webhooks") is [REPORTED] (search extract of an older guide).
2. Request a new webhook, choose the type from the dropdown ("Default" means Donations), and give three things: a **URL that begins with `https://`**, a **username** and a **password** [VERIFIED] (Third Party Integrations).
3. Repeat for Refunds and Cancellations. ActBlue's ActionKit section says they "can use the same username, password, and endpoint" [VERIFIED].
4. The request is not live at once. The help-centre article describes requests appearing on the "Webhook Integrations" page under "Requested", where an admin opens them with Edit to review; vendor guides say ActBlue approves webhooks manually and emails when one is active [REPORTED] ([Setting Up a Webhook Integration](https://help.actblue.com/hc/en-us/articles/16870059784599-setting-up-a-webhook-integration); [Scale to Win guide](https://support.scaletowin.com/act-blue-integrations-how-to-set-up)). Who approves (a campaign admin, ActBlue staff, or both) and how long it takes were not confirmed [UNSURE]. Plan for days, not minutes.
5. The same page shows the account's **Entity ID**, which vendors ask for [REPORTED]. Store it: it is the `entityId` on our line items.
6. **Backfill**: "If you are setting up a webhook for the first time, and have previous donations ... we can send them to you with our 'backfill' feature. Please request a backfill date when you request a webhook in your dashboard" [VERIFIED] (Custom Integrations). ActBlue warns that backfill volume "can be very high". How far back it can go is not stated [UNSURE]. We do not need it: the CSV API backfills better, so leave the backfill date empty.
7. **Testing**: ActBlue offers a **Webhook Simulator** ([secure.actblue.com/webhook_simulations/new](https://secure.actblue.com/webhook_simulations/new)) that sends a mock ActBlue Default payload to any endpoint URL, and will also send a test notification on request [VERIFIED] (Custom Integrations). Use it before going live; delete the mock rows afterwards.

Recommendation: register three different paths on our server (`/hooks/actblue/contributions`, `/hooks/actblue/refunds`, `/hooks/actblue/cancellations`) so the event type is known from the URL and never has to be guessed from the body.

### 4.3 Authentication

HTTP Basic, with the username and password we gave ActBlue [VERIFIED] ("ActBlue webhooks include Basic Authentication credentials when sending a notification to your server"; "Our default webhook types use Basic Authentication"). ActBlue's spec mentions no signature header or HMAC, only Basic auth over HTTPS [VERIFIED that the spec mentions none]. So:

- generate a long random password, store only its hash, compare in constant time;
- answer `401` to anything else;
- serve only over HTTPS;
- treat the body as untrusted until the nightly CSV pull confirms it.

### 4.4 Delivery and retries

| Item | Finding | Tag |
|---|---|---|
| Method and body | HTTPS `POST`, JSON body; "A notification is sent for each line item", so a tandem gift to three recipients is three POSTs | [VERIFIED] ([Custom Integrations](https://secure.actblue.com/docs/custom_integrations)) |
| Retries | "we will retry a notification 10 times before logging it as failed." `2xx` = success; `3xx` = retried ("for security reasons we do not support redirects"); `4xx` = failed, not retried; `5xx` = retried | [VERIFIED] (same page) |
| Retry timing | "The length of time will grow between each retry attempt"; exact intervals not given | [VERIFIED]; intervals [UNSURE] |
| Pausing | Many non-`2xx` answers in a short time pause all notifications "for several hours", queued until sending resumes | [VERIFIED] |
| Volume | "we may send thousands of requests per minute" at peaks and during backfills; store and acknowledge with `200` before heavy processing | [VERIFIED] |
| Ordering | Not documented. Assume out of order | [UNSURE] |
| Duplicates | Expected (retries). Deduplicate on `lineitemId` plus event type | [REPORTED] |
| New fields | "We may add new data to the JSON payloads ... without warning" | [VERIFIED] |
| Deprecated fields | `refcode`, `refcode2` (use `refcodes`), `isRecurring` (use `recurringPeriod`), `uniqueIdentifier` and `paymentId` (use `lineitemId`) | [VERIFIED] (same page) |

Receiver rules that follow: write the raw body to a `webhook_inbox` table and answer `200` within a second or two; do all processing afterwards from the inbox; never answer `4xx` for a payload we merely fail to understand (ActBlue would not retry), answer `200` and flag it.

### 4.5 Payload schema

ActBlue's specification page is [secure.actblue.com/docs/custom_integrations](https://secure.actblue.com/docs/custom_integrations). **It was read in full in the 2026-12-20 fact-check, including ActBlue's own example payloads for Donations, Refunds and Cancellations.** Every field in the tables below that ActBlue's spec or examples list is [VERIFIED]; fields seen only in third-party code are marked. The third-party sources the first draft used:

- (A) [2018 sample, two line items](https://github.com/RagtagOpen/act-blue-knack/blob/HEAD/knackload/test/sample_act_blue_data.json)
- (B) [2019 sample](https://github.com/BluelinkData/software-eng-exercise/blob/HEAD/actblue/sample_donation.json)
- (C) [2023 sample](https://github.com/crystaljgong/switchboard-exercise/blob/97461a21df5bc36eb1713ac229232cebb534fee5/backend/tests/data/example_donation.json)
- (D) [strict schema written from the spec](https://github.com/Progressive-Victory/the-contracts/blob/03c130a3d360ff557d63a5c487c96318f1a359be/src/contracts/requests/ActBlueRequest.ts)
- (E) [type definitions](https://github.com/kampeynco/donation-hub-ninja/blob/06a14acc7f09d4118e666bff5b6a7f75745b65bc/src/types/actblue.ts)
- (F) [warehouse model that flattens live webhooks](https://github.com/amyharpersmith/data-analyst-technical-test/blob/HEAD/middleseat_dbt/models/staging/stg_actblue__donations.sql)
- (G) [webhook classifier](https://github.com/ClickOneTwo/stv-services/blob/HEAD/stv_services/act_blue/metadata.py)

The top level has four keys: `donor`, `contribution`, `lineitems`, `form` [VERIFIED]. The 2018 and 2019 third-party samples have no `form` key, so treat it as optional. In the Rust struct, the column "Seen in" below is kept for history; "ActBlue" means the field is in ActBlue's current spec or examples.

**`donor`**

| Field | Type | Notes | Seen in |
|---|---|---|---|
| `firstname` | string | | A to F |
| `lastname` | string | | A to F |
| `addr1` | string or null | No second address line in webhooks [VERIFIED: none in the spec] | ActBlue, A to F |
| `city` | string or null | | A to F |
| `state` | string or null | | A to F |
| `zip` | string or null | | A to F |
| `country` | string or null | Full name: `United States` | ActBlue, A to F |
| `isEligibleForExpressLane` | boolean | "Whether the donor is eligible to donate through Express Lane" | ActBlue, A to F |
| `employerData.employer` | string or null | | A to F |
| `employerData.occupation` | string or null | | A to F |
| `employerData.employerAddr1` | string or null | | A to F |
| `employerData.employerCity` | string or null | | A to F |
| `employerData.employerState` | string or null | | A to F |
| `employerData.employerZip` | string or null | In ActBlue's spec and examples (`"03031"`); absent only from the old third-party samples | ActBlue, D |
| `employerData.employerCountry` | string or null | | A to F |
| `email` | string, may be **absent** | ActBlue: "Donors are required to provide an email when contributing, but when a recipient organization does not manage the contribution form, donors have the option to withold sharing on their email and phone number" [VERIFIED]. That the key is then missing rather than null is [REPORTED] (D, Patron note) | ActBlue, A to F |
| `phone` | string, may be absent | Free format: ActBlue's example is `"925.186.6285 x99996"`; normalise, keep the raw value | ActBlue, A to F |

**`contribution`**

| Field | Type | Notes | Seen in |
|---|---|---|---|
| `createdAt` | ISO 8601 with offset | ActBlue: "ISO 8601 timestamp for the contribution". In ActBlue's examples it predates `paidAt` by years, consistent with the series' original creation time for recurrences [UNSURE inference]; one warehouse model names it "initial contribution created at" | ActBlue, A to F |
| `orderNumber` | string | "The ActBlue order number (e.g. AB999999)". Equals CSV `Receipt ID`; same for every recurrence | ActBlue, A to G |
| `contributionForm` | string | "A unique identifier you assign to the contribution form (e.g. xyz-form)" | ActBlue, A to F |
| `refcodes` | object | "An object with the names of your refcodes (tracking codes from form links) as the keys". ActBlue's example: `{"refcode": "r1", "refcode2": "r2", "refcodeCustom": "r3"}` | ActBlue, C to F |
| `refcode` | string or null | **DEPRECATED** ("use refcodes instead") but still sent. Read `refcodes.refcode` first, fall back to `refcode` | ActBlue, A, B, C, E, G |
| `refcode2` | string or null | **DEPRECATED**, same remark | ActBlue, A, B, C, E |
| `creditCardExpiration` | string or null | Month and year, `10/2021`; null for PayPal | ActBlue, A to F |
| `recurringPeriod` | string | `once`, `weekly`, `monthly` | ActBlue, A to F |
| `recurringDuration` | number or string or null | ActBlue: "For monthly recurring contributions, the total number of months - possible values are a number or the word 'infinite'". (The cancellation CSV says `infinity`.) | ActBlue, A to F |
| `weeklyRecurringSunset` | string or null | Last date a weekly recurring gift will recur, `'2020-05-01'` | ActBlue, C to F |
| `isRecurring` | boolean | **DEPRECATED** ("use recurringPeriod instead"; meant monthly recurring). ActBlue's example shows it as a placeholder string, so accept bool or string | ActBlue, A, B, C, E |
| `abTestName` | string or null | | A to F |
| `abTestVariation` | string or null | | A to F |
| `isPaypal` | boolean | | A to F |
| `isMobile` | boolean | | A to F |
| `isExpress` | boolean | Donor used an ActBlue Express account | A to F |
| `withExpressLane` | boolean | Given through an Express Lane link | A to F |
| `expressSignup` | boolean | Donor signed up for Express with this gift | A to F |
| `uniqueIdentifier` | string | **DEPRECATED** ("use lineitemId") | ActBlue, A to G |
| `textMessageOption` | string | `unknown`, `opt_in`, `opt_out` | ActBlue, C to F |
| `giftDeclined` | boolean or null | Recurring-gift promotion (not merchandise) | ActBlue, C to F |
| `giftIdentifier` | number or string or null | Recurring-gift promotion's gift ID; a number (`1001`) in ActBlue's example | ActBlue, C to F |
| `shippingName`, `shippingAddr1`, `shippingCity`, `shippingState`, `shippingZip`, `shippingCountry` | string or null | Shipping for a recurring-gift promotion. Country may be a code (`USA` in ActBlue's example) | ActBlue, C to F |
| `smartBoostAmount` | string or null | Decimal as text, `"2.5"` | ActBlue, C to F |
| `customFields` | array of `{label, answer}` | All custom questions; `label` as displayed when the gift was made | ActBlue, C to F |
| `merchandise` | array of `{name, itemId, details}` | For merchandise forms. `itemId` is numeric, the same for every variant, unique across ActBlue; `details` is an object (colour, size) or null | ActBlue, D, E |
| `bumpYourRecurring` | object or null: `{bumpRecurringLink, recurringUpsellSeen, recurringUpsellAccepted}` | Null in ActBlue's refund and cancellation examples | ActBlue, D, E |
| `status` | string | "Possible values are: approved, declined, or pending"; declined only if the webhook is configured for declined contributions | ActBlue, A to F |
| `thanksUrl` | string or null | Included when `approved` | ActBlue, A to F |
| `retryUrl` | string | Included when `declined` (neither URL when `pending`) | ActBlue, D, E |
| `recurringType` | string | **Cancellation payloads.** `initially forever`, `initially monthly`, `initially weekly`, `initially monthly adjustable` | ActBlue, F |
| `recurPledged`, `recurCompleted` | string or number | **Cancellation payloads.** Pledged and completed counts, including the first; ActBlue's example sends `recurPledged` as a string (`"3"`) and `recurCompleted` as a number (`5`), so accept both | ActBlue, F |
| `cancelledAt` | ISO 8601 | **Cancellation payloads only** | ActBlue, F, G |
| `cancelationReason` | string | **Cancellation payloads.** Free text (`"I only wanted to donate once."`); note the one-"l" spelling | ActBlue |
| `cancellationType` | string | **Cancellation payloads.** `Active` (donor cancelled), `Lapsed` (schedule completed, or cancelled by the system after too many declines), `Other` (no reason) | ActBlue |

**`lineitems[]`** (an array: one entry per recipient on the form)

| Field | Type | Notes | Seen in |
|---|---|---|---|
| `sequence` | number | "A zero-based count of the recurrences for this line item ('0' for one-time contributions)" | ActBlue, A to F |
| `entityId` | number | "A unique integer identifier for the entity". Corresponds to CSV `Recipient ID` | ActBlue, A to F |
| `fecId` | string or null | "The FEC ID for the entity"; ActBlue's own example text is `PENDING,999999999;`, so do not validate the format | ActBlue, A to F |
| `committeeName` | string | "A descriptive name of the entity (e.g. Peter Gibbons for Congress)" | ActBlue, A to F |
| `amount` | string | Decimal dollars as text: `"25.9"` | ActBlue, A to F |
| `recurringAmount` | string or null | Amount for each recurrence; null for one-time | ActBlue, D, E |
| `paidAt` | ISO 8601 with offset | When this payment was made; corresponds to CSV `Payment Date` / `Date` | ActBlue, A to G |
| `paymentId` | number or string | **DEPRECATED** ("use lineitemId") | ActBlue, C, E |
| `lineitemId` | number | **The key.** "A unique integer identifier for the line item". Equals CSV `Lineitem ID` | ActBlue, A to G |
| `amountLessAbFees` | string | "The USD amount of the contribution ... minus ActBlue fees". So the fee is `amount - amountLessAbFees` | ActBlue, D |
| `refundedAt` | ISO 8601 | **Refund payloads only.** "Timestamp of when ActBlue refunded the donor" | ActBlue, F, G |
| `disbursedAt`, `recoveredAt` | ISO 8601 or null | **Refund payloads only.** `disbursedAt` null if refunded before disbursement; `recoveredAt` null if refunded before disbursement or not recovered yet | ActBlue, F |

**`form`**

| Field | Type | Notes | Seen in |
|---|---|---|---|
| `name` | string | "A unique identifier you assign to the contribution form" | ActBlue, C to G |
| `kind` | string | `page` (default), `merchandise`, `event`, `embed`, `autogenerated` | ActBlue, C to F |
| `ownerEmail` | string or null | "For community forms, the email of the user who owns the form" | ActBlue, C to G |
| `managingEntityName` | string or null | For managed forms, display name of the managing entity | ActBlue, C to F |
| `managingEntityCommitteeName` | string or null | Its committee name | ActBlue, C to F |

**Telling the three events apart** when they share one endpoint [VERIFIED against ActBlue's three examples; the rule itself is from G]: a body with `contribution.cancelledAt` is a cancellation; otherwise a line item with `refundedAt` is a refund; otherwise it is a donation. Refund and cancellation payloads repeat the whole donation body (donor, contribution, lineitems, form) and add these keys.

**Example contribution payload.** Keys, order and value types are exactly those of third-party sample (C) from 2023; the donor's personal values were replaced with placeholders. ActBlue's own current Donation example (on the [spec page](https://secure.actblue.com/docs/custom_integrations)) has these extra keys, which the parser must expect [VERIFIED]: `donor.employerData.employerZip`, `contribution.retryUrl`, `contribution.bumpYourRecurring`, `contribution.merchandise`, `lineitems[].recurringAmount`, `lineitems[].amountLessAbFees`, and a third refcode key (`refcodeCustom`). Its `sequence` is `0` for the first payment; sample (C)'s `1` is presumably a second recurrence or an older numbering [UNSURE].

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

ActBlue publishes example Refund and Cancellation payloads on the same page (tabs above the Donation example) [VERIFIED]. The refund example's line item ends with `"refundedAt": "2017-10-03T13:48:26-04:00", "disbursedAt": null, "recoveredAt": null`; the cancellation example's `contribution` adds `"cancelledAt"`, `"recurringType": "initially weekly"`, `"cancelationReason"`, `"recurCompleted": 5`, `"recurPledged": "3"`, `"cancellationType": "Active"`. Still capture the first real ones in the inbox.

Parser rules for Rust: deserialize into a struct where every field except `contribution.orderNumber` and `lineitems[].lineitemId` is `Option`, keep unknown keys (`#[serde(flatten)] extra: Map<String, Value>`; ActBlue may add fields without warning), accept numbers or strings for `amount`, `recurringDuration`, `giftIdentifier`, `paymentId`, `recurPledged`, `recurCompleted` and `isRecurring`, and keep the raw JSON forever.

## 5. Ref codes and link parameters

### 5.1 What is established

| Fact | Tag |
|---|---|
| `refcode` and `refcode2` are URL parameters on a contribution form link ("Refcodes (short for reference codes) are URL parameters that you can add to your contribution form links"). They arrive as `Reference Code` and `Reference Code 2` in the CSVs and as `contribution.refcodes.refcode` and `.refcode2` in webhooks | [VERIFIED] ([Custom Integrations](https://secure.actblue.com/docs/custom_integrations), [CSV API field descriptions](https://secure.actblue.com/docs/csv_api)) |
| Extra, custom refcodes arrive in the webhook's `refcodes` object under their own key: ActBlue's example has `refcodeCustom` [VERIFIED]. That their names must begin with `refcode` is [REPORTED] (search extract of [ActBlue's embed guide](https://support.actblue.com/campaigns/working-with-contribution-forms/embeddable-forms-buttons-for-nonprofits): refcodes "must begin with the string 'refcode'"; `refcodeEmailReferrer` seen in [a warehouse model](https://github.com/amyharpersmith/data-analyst-technical-test/blob/HEAD/middleseat_dbt/models/staging/stg_actblue__donations.sql)) |
| The CSVs have columns for `refcode` and `refcode2` only (ActBlue's CSV field list has `Reference Code` and `Reference Code 2` and no other refcode field; the Report Builder has `Refcode` and `Refcode 2`). A custom refcode is therefore visible **only in webhooks** | [VERIFIED] |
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

**Status: partly checked.** ActBlue's field descriptions (CSV API, webhook spec, Report Builder) were read; ActBlue's pricing, payout and refund help pages (`www.actblue.com`, `help.actblue.com`, `support.actblue.com`) still could not be opened, so fee rates and payout schedules below come from search-engine extracts of those pages [REPORTED].

### 6.1 What the data proves

| Topic | What the exports show | Tag |
|---|---|---|
| Fee | A `Fee` column per line item ("This amount is only the ActBlue fee"); in webhooks, `amount - amountLessAbFees`. Merchant-account (Stripe) entities also have a separate `Stripe Fee Amount` in the Report Builder, which "will not be refunded" if the contribution is refunded. `0.08` on a `2.00` gift in one fixture, which is 3.95 percent rounded | [VERIFIED] descriptions; fixture value [REPORTED] |
| Payout | Each paid row later gains `Disbursement ID`, `Disbursement Date`, and `Check Number` / `Check Date` (the original disbursement; Report Builder calls them `Disbursement Check Number` / `Disbursed At` and speaks of "an associated check or wire date"). Un-disbursed contributions are "pending". The dashboard's Reporting Center lists contributions by disbursement | [VERIFIED] ([Report Builder](https://secure.actblue.com/docs/report_builder), [CSV API](https://secure.actblue.com/docs/csv_api)) |
| Refund | Refunded rows leave `paid_contributions` (it holds "paid, non-refunded" rows) and appear in `refunded_contributions` with `Refund ID` and `Refund Date`; the refund webhook carries `refundedAt`, `disbursedAt`, `recoveredAt` | [VERIFIED] descriptions; that a row moves between files is [REPORTED] |
| Money taken back after payout | `Recovery ID` / `Recovery Date`: a refund requested after disbursement is "recovered"; the Recovery ID "corresponds to the disbursement ID the funds were subtracted from", and the date "should match the check date that the recovered contribution was subtracted from" | [VERIFIED] |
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
