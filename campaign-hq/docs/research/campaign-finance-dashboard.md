# Campaign finance dashboard: what "full" has to mean

Research for the Finance area of Campaign HQ. Written 2026-12-20.

**Who this is for:** the engineers building the Finance area, and the founders deciding what goes in version 1.

**How this was researched, and its limits.** Read this before trusting any line below.

- Page fetching did not work in this session (every outside site was blocked, including fec.gov and the vendors' help centres). So nothing here was read on a vendor or agency web page directly.
- What *was* read in full, word for word:
  - Federal regulations (eCFR text of 11 CFR 103.3, 104.3, 104.5 and 104.7, version dated 2026-03-23) and two Federal Register notices, through the Legal Data Hunter connector. That connector hit its daily free-plan limit part-way through (it resets 2026-12-21 08:45 UTC; pricing at https://legaldatahunter.com/pricing), so 11 CFR 100.3, 102.8, 102.9, 104.11, 104.13, 110.1 and all state statutes could **not** be read.
  - The FEC's own open-source code on GitHub: its Form 3 schema, its disbursement and receipt schemas, its website constants and its public API code.
- Web search worked for about 20 queries and then the shared search budget ran out. Search gives a summary of a page, not the page. Those facts are tagged [REPORTED].
- Sections 4, 5 and 6 (existing tools, call time, public financing) are therefore thinner and less certain than sections 1, 2 and 7. The "Open questions" list at the end says exactly what still needs checking.

**Tags used on every load-bearing fact**

| Tag | Meaning |
|---|---|
| [VERIFIED] | Read in full this session on a primary source (regulation text, Federal Register, or the FEC's own code). |
| [REPORTED] | From a search-result summary of the page linked, or from a secondary source. The page itself was not opened. |
| [UNSURE] | From background knowledge only, not checked this session, or the sources disagree. Do not ship as fact. |
| [OURS] | A definition or design choice we are making. Not a claim about the outside world. |

---

## Bottom line

1. **Build one ledger and show it two ways.** The candidate sees five plain numbers. The treasurer sees the same money sorted into official report lines. Give every transaction a report-line code from day one. The FEC's own filing schema does exactly this: an individual donation is `SA11AI` or `SA11AII`, an operating expense is `SB17` [VERIFIED] ([receipt schema](https://raw.githubusercontent.com/fecgov/fecfile-validate/main/schema/INDIVIDUAL_RECEIPT.json), [disbursement schema](https://raw.githubusercontent.com/fecgov/fecfile-validate/main/schema/DISBURSEMENTS.json)).
2. **Decide the jurisdiction first.** FEC Form 3 only applies to House and Senate candidates. A state or local candidate files a different report on a different calendar with different limits. Build the report mapping, the calendar and the limits as a configurable "report profile", with Form 3 as the first profile and the model for the rest [OURS].
3. **Three dates matter for every dollar, and they are different.** The day the donor gave, the day the money reached the bank, and the day the books close for a report. Federal pattern: quarterly reports due April 15, July 15, October 15 and January 31; a pre-election report due 12 days before an election with books closing 20 days before; a post-general report due 30 days after with books closing 20 days after [VERIFIED] ([11 CFR 104.5](https://www.ecfr.gov/current/title-11/part-104)).
4. **Limits are settings, never constants.** The federal individual limit was $3,500 per election from 2024-11-06 to 2026-11-03 [VERIFIED] ([Federal Register, 2025-01-30](https://www.federalregister.gov/documents/2025/01/30/2025-01941/price-index-adjustments-for-contribution-and-expenditure-limitations-and-lobbyist-bundling)). The figure for the period that began 2026-11-04 was not found; no source located this session shows it published [UNSURE]. State and local limits differ again.
5. **Show "raised" before fees and "you keep" after fees, side by side.** ActBlue's listed fee is 3.95% per contribution, and 3.5% on its "Raise" product for state and local campaigns [REPORTED] ([ActBlue pricing](https://www.actblue.com/pricing/)). Official reports count the full donation, so the dashboard's "raised" must be the gross figure or it will never match a report.
6. **The $200 line drives federal reporting.** A donor whose total for the election cycle goes over $200 must be listed by name, with employer and occupation [VERIFIED] ([11 CFR 104.3(a)(4)(i)](https://www.ecfr.gov/current/title-11/part-104), [receipt schema](https://raw.githubusercontent.com/fecgov/fecfile-validate/main/schema/INDIVIDUAL_RECEIPT.json)). "Small-dollar share" has two different definitions because of this. Label which one is shown.
7. **Four legal timers make cheap, high-value alerts**: deposit within 10 days, ask for missing donor details within 30 days, fix or refund an over-limit gift within 60 days, report a $1,000+ gift within 48 hours in the last 20 days before an election [VERIFIED] ([11 CFR 103.3](https://www.ecfr.gov/current/title-11/part-103), [104.7](https://www.ecfr.gov/current/title-11/part-104), [104.5(f)](https://www.ecfr.gov/current/title-11/part-104)).
8. **A campaign budget is a week-by-week cash plan, not an annual budget.** The commonly quoted rule of thumb is 60 to 75% of spending on direct voter contact [REPORTED] ([Levi Asher](https://leviasher.substack.com/p/how-to-budget-a-100k-campaign), [Aristotle blog](https://www.aristotle.com/blog/2014/10/budgeting-your-campaign-the-right-way-building-a-business-to-go-out-of-business/)). The screens that matter are budget against actual by category, and projected cash for every week through election day.
9. **Call time is the one fundraising channel the candidate personally controls.** Every competing tool centres on call lists, one-tap logging and pledge chasing [REPORTED] ([Numero](https://www.numero.ai/), [Numero help](https://help.numero.ai/article/160-how-can-i-view-and-filter-my-call-time-results-post-call-time)). A simple built-in version plus "raised per hour on the phone" is realistic for us.
10. **Do not build a filing tool in version 1.** Build a tie-out page (our numbers laid out as the report's summary lines) and a clean export for the treasurer's filing software. The FEC publishes its filing schemas as open source if we ever go further [VERIFIED] ([fecfile-validate](https://raw.githubusercontent.com/fecgov/fecfile-validate/main/README.md)).

---

## 1. The KPIs, with exact formulas

### 1.0 Ground rules that every formula below depends on [OURS]

These are decisions. Make them once, write them into the engine, and show them in a "How we count" help sheet.

| Rule | Decision | Why |
|---|---|---|
| Money type | Store integer cents. Never floats. | Report totals must match to the cent. |
| A "gift" | One donation of money from someone outside the campaign: a person, a PAC, a party committee, another committee. | Keeps fundraising KPIs honest. |
| Not a gift | The candidate's own money, any loan, any non-cash gift (in-kind), a vendor refund, interest, public funds. Each gets its own line. | A candidate who lends herself $50,000 has not "raised" $50,000. Reports separate these too: Lines 11(d), 13(a), 13(b), 14, 15 [VERIFIED] ([Form 3 schema](https://raw.githubusercontent.com/fecgov/fecfile-validate/main/schema/F3.json)). |
| Gift date | `given_on` = the day the donor gave. For an online gift this is the processor's contribution date. | Matches the processor's own dashboard, and the donor's memory. |
| Cash date | `banked_on` = the day the money reached the campaign's bank account. | Cash on hand follows the bank. A processor pays out later than the donor gives. |
| Which date for "raised" | `given_on`. Which date for "cash on hand": `banked_on`. | This matches federal reporting of gifts that come through a conduit such as ActBlue. The FEC's own filing software labels the date on such a gift "Date received from contributor by conduit", and puts the conduit on a separate memo line dated "Date received from conduit" [VERIFIED] ([EARMARK.model.ts](https://raw.githubusercontent.com/fecgov/fecfile-web-app/develop/front-end/src/app/shared/models/transaction-types/common-types/EARMARK.model.ts), [EARMARK_MEMO.model.ts](https://raw.githubusercontent.com/fecgov/fecfile-web-app/develop/front-end/src/app/shared/models/transaction-types/common-types/EARMARK_MEMO.model.ts)). |
| Refunds | Counted in the period the refund is paid, as a separate negative line. Never by editing the original gift. | Federal reports show refunds as their own disbursement lines 20(a) to 20(c) in the period refunded [VERIFIED] ([Form 3 schema](https://raw.githubusercontent.com/fecgov/fecfile-validate/main/schema/F3.json)). |
| A "donor" | One de-duplicated person or organisation. Spouses are two donors. | Limits apply per person. |
| Period | Inclusive start and end dates in the campaign's own time zone. | Federal electronic filing deadlines are 11:59 p.m. Eastern [VERIFIED] ([11 CFR 104.5(e)](https://www.ecfr.gov/current/title-11/part-104)). |

Symbols: `P` is the chosen period. `Σ` means "add up". `E` is election day. `today` is today.

### 1.1 The KPI table

| # | KPI (finance term) | Exact formula [OURS unless tagged] | Why it matters | Ties to |
|---|---|---|---|---|
| 1 | **Cash on hand** | `COH(d) = opening cash + Σ cash in (banked_on ≤ d) − Σ cash out (paid_on ≤ d)` | The only number that says what the campaign can actually spend. It is also the headline the press and opponents read off a public report. | Form 3 Line 27, copied to Line 8 [VERIFIED lines] ([schema](https://raw.githubusercontent.com/fecgov/fecfile-validate/main/schema/F3.json)) |
| 1a | Available cash | `COH − unpaid bills − refunds owed − money that may not be spent yet − reserve` | Cash on hand overstates what is free to spend. | Unpaid bills = Line 10 |
| 2 | **Burn rate** (weekly) | `Σ cash out (last 28 days) ÷ 4` | How fast money leaves. | Lines 17 to 21 |
| 2a | Net burn (weekly) | `(Σ cash out − Σ cash in) over last 28 days ÷ 4` | Whether the campaign is living within what it raises. | |
| 3 | **Days of cash** | `COH ÷ (Σ cash out (last 28 days) ÷ 28)` | "If no more money came in, how long could we keep going?" | |
| 3a | **Runway to election day** | `Projected COH(d) = COH(today) + Σ expected income (today..d) − Σ planned spending (today..d)`. Runway is safe when `Projected COH(d) ≥ reserve` for every `d` up to `E`. The **shortfall date** is the first `d` where it is not. | Catches a cash crunch weeks ahead, in time to cut spending or raise more. | Budget and forecast |
| 4 | **Raised, gross** | `Σ gift amount where given_on ∈ P` | The number that matches reports and public bragging rights. | Line 11(a) to (c) |
| 4a | Fees | `Σ processor fee on gifts where given_on ∈ P` | A real cost, 3.95% on core ActBlue [REPORTED] ([pricing](https://www.actblue.com/pricing/)). | Reported as spending, see 2.4 |
| 4b | **Raised, net of fees** ("you keep") | `gross − fees` | What reaches the bank. | |
| 4c | Raised, net of refunds | `gross − Σ refunds paid in P` | The official idea of "net contributions" is total contributions less refunds [VERIFIED] ([11 CFR 104.3(c)(1)](https://www.ecfr.gov/current/title-11/part-104)). | Line 6(c) |
| 5 | **Average gift** | `Σ gift amount ÷ count of gifts`, over `P` | Tells whether the campaign runs on many small gifts or a few large ones. | |
| 5a | **Median gift** | Sort gift amounts in `P`. Take the middle one. If the count is even, average the two middle ones. | One $3,500 cheque drags the average up. The median shows the typical gift. | |
| 6 | **Donor count** | `count(distinct donor with Σ(amount − refunded) > 0, given_on ∈ P)` | Breadth of support. Also the number most public-financing programmes test. | |
| 7 | **New donors** | Donors in `P` whose first gift ever to this campaign has `given_on ∈ P` | Growth of the list. | |
| 7a | **Returning donors** | `donor count(P) − new donors(P)` | Loyalty. | |
| 8 | **Donor retention** | `count(donors in previous period AND in current period) ÷ count(donors in previous period)` | Keeping a donor is cheaper than finding one. | |
| 8a | Second-gift rate | Of donors whose first gift fell in a given month: the share who gave again within 90 days | The earliest warning that new donors are not sticking. | |
| 9 | **Recurring monthly revenue** | `Σ monthly amount of every plan active on day d`. A weekly plan counts as `amount × 52 ÷ 12`. | Predictable income the budget can rely on. | |
| 9a | **Recurring churn** (by count) | `plans that ended during the month ÷ plans active on the first of the month` | Shows whether monthly donors are leaking away. | |
| 9b | Recurring churn (by dollars) | `monthly amount lost to ended plans ÷ recurring monthly revenue on the first of the month` | Losing one $100 plan hurts more than five $5 plans. | |
| 9c | Recurring still to come | `Σ over active plans of (monthly amount × charges due between today and E)` | Feeds the cash forecast. | Forecast |
| 10 | **Small-dollar share, by gift** | `Σ amount of gifts of $200.00 or less ÷ Σ amount of all gifts from individuals`, over `P` | A grassroots signal, and the simplest version to explain. | |
| 10a | **Small-dollar share, by donor** | `Σ gifts from individuals whose cycle total is $200.00 or less ÷ Σ all gifts from individuals` | This is the version the public can compute from a federal report. | Line 11(a)(ii) ÷ Line 11(a)(iii) |
| 11 | **Cost to raise a dollar** | `fundraising costs (P) ÷ raised gross (P)` | Shows whether fundraising effort is worth it. $0.20 means twenty cents spent per dollar raised. | Needs expense tagging |
| 12 | **Return by channel / ref code** | For channel or code `c`: `revenue(c) = Σ gifts tagged c`; `cost(c) = Σ expenses tagged c`; `return per $1 = revenue ÷ cost`; `ROI = (revenue − cost) ÷ cost`; `cost per new donor = cost ÷ new donors tagged c` | Tells the team which email, ad, text or event to repeat and which to stop. | |
| 13 | **Maxed-out donors** | Donor is maxed out when `remaining(donor, election) = 0` for every election still open | Stops staff asking someone who cannot legally give more. | Limits config |
| 13a | **Remaining capacity** | `remaining(donor, election) = max(0, limit(donor type, election) − Σ counted contributions to that election + Σ refunds of them)` | Builds the "can still give" call list. | Limits config |
| 14 | **Pledges outstanding** | `Σ max(0, pledged − received so far)` over pledges not cancelled | Promised money is not money. This is the chase list. | |
| 14a | Pledge fulfilment rate | For pledges made in a period: `Σ received against them ÷ Σ pledged` | Tells how much to discount pledges in the forecast. | Forecast |
| 15 | **Call-time yield** | `dollars per hour = Σ gifts attributed to call time ÷ Σ hours of call sessions` | The candidate's time is the scarcest thing the campaign has. | |
| 16 | **Pace against goal** | `progress = raised to date ÷ goal`. `needed per day = max(0, goal − raised to date) ÷ days left, counting today and the closing day`. `pace = raised to date ÷ planned to date`. | Turns a big goal into "we need $X a day". | |
| 16a | Pace against the filing deadline | Same formulas, with the period set to the current reporting period and the end date set to the day the **books close**, not the day the report is **due** | Money raised after the books close does not appear on that report. | Reporting calendar, section 2.5 |

### 1.2 Notes an engineer will need

**Cash on hand (1).** The regulation's definition is wider than a bank balance: currency, balances at banks and other depositories, traveller's cheques, certificates of deposit, treasury bills and other investments valued at cost [VERIFIED] ([11 CFR 104.3(a)(1)](https://www.ecfr.gov/current/title-11/part-104)). Keep three figures and reconcile them [OURS]:

- *Bank balance*: what the bank says today.
- *Book cash*: the ledger figure, which is what a report shows.
- *Money on the way*: donations a processor has taken but not yet paid out. The regulation says contributions sitting in the merchant account of a payment processor "described in 11 CFR 102.8(d)" are not yet receipts of the committee [VERIFIED] ([11 CFR 103.3(a)(1)](https://www.ecfr.gov/current/title-11/part-103)). Section 102.8(d) was not read this session, so whether that wording covers ActBlue, which acts as a conduit, is unconfirmed [UNSURE].

`book cash = bank balance + deposits not yet cleared − cheques not yet cashed`. Show the difference when it does not balance.

**"Money that may not be spent yet" (1a).** A federal candidate who takes general-election donations before the primary generally may not spend them on the primary, and must give them back if she loses the primary [UNSURE: 11 CFR 102.9(e), not read this session]. State rules vary. Track primary and general money separately from the start even if version 1 only displays one total [OURS].

**Burn (2).** Use 28 days, not 30, so every window holds exactly four of each weekday; payroll and ad invoices are weekly or fortnightly [OURS]. Offer a "running costs only" switch that leaves out one-off media buys, loan repayments and donor refunds.

**Runway (3a).** Expected income should be built from parts that can each be explained [OURS]: recurring still to come (9c), pledges outstanding × fulfilment rate (14, 14a), scheduled events at their goal × a haircut, and a baseline equal to the trailing 28-day daily average of unprompted online gifts. Never one opaque number.

**Raised (4).** Exclude by default: candidate money, loans, in-kind, public funds. Show each on its own tile underneath. The Form 3 total "contributions (other than loans)" on Line 6(a) *does* include candidate contributions and in-kind gifts, so the tie-out page (section 7) must add them back [VERIFIED] ([FEC summary code](https://raw.githubusercontent.com/fecgov/fecfile-web-api/develop/django-backend/fecfiler/reports/form_3/summary.py), [line mappings](https://raw.githubusercontent.com/fecgov/fecfile-web-api/develop/django-backend/fecfiler/transactions/line_mappings.py)).

**Donor counts (6 to 8).** Results depend entirely on de-duplication. ActBlue gives no stable cross-campaign donor ID that was confirmed this session [UNSURE]. Match on normalised email first, then name + ZIP + street number, and keep a manual "merge these two" action [OURS].

**Retention (8).** Useful period pairs for a campaign [OURS]: last cycle to this cycle, last quarter to this quarter, and "gave in the first half of the campaign, gave again in the second half". The non-profit world's standard measure is year over year; campaigns are too short for that alone.

**Small-dollar share (10, 10a).** The FEC's own public API groups individual giving into these size bands: $200 and under; $200.01 to $499.99; $500 to $999.99; $1,000 to $1,999.99; $2,000 and over. Its "$200 and under" band combines small itemised gifts with unitemised ones [VERIFIED] ([openFEC docs.py](https://raw.githubusercontent.com/fecgov/openFEC/develop/webservices/docs.py)). Use the same bands for the gift-size chart so our chart can be compared with public data [OURS].

**Cost to raise a dollar (11).** Fundraising costs = processor fees + fundraising consultant fees and commissions + fundraising event costs + ads and texts whose purpose is donations + fundraising mail (print and postage) + call-time software and staff + list rental [OURS]. This only works if every expense carries a yes/no "this was to raise money" flag. Make it a required field with a sensible default per category.

**Return by ref code (12).** ActBlue's per-form statistics show, for each ref code, money raised, conversion rate, mobile share and recurring figures; a second code, `refcode2`, is only in the exported spreadsheet [REPORTED] ([ActBlue Refcodes](https://help.actblue.com/hc/en-us/articles/16870087678615-Refcodes), [Sending and evaluating forms](https://help.actblue.com/hc/en-us/articles/16870066833687-Sending-Evaluating-Contribution-Forms)). For an Instagram or Facebook DM automation, give every flow its own ref code so the two halves of the product meet here [OURS].

**Limits (13).** What "counted contributions" means [OURS, with the federal facts tagged]:

- Federal limits are per election; the notice describes the $3,500 figure as a per-candidate, per-election limit under 52 U.S.C. 30116(a)(1)(A) [VERIFIED] ([Federal Register](https://www.federalregister.gov/documents/2025/01/30/2025-01941/price-index-adjustments-for-contribution-and-expenditure-limitations-and-lobbyist-bundling)). Primary and general count as separate elections [UNSURE: 11 CFR 110.1 not read this session].
- Non-cash gifts count toward the limit [UNSURE, same reason].
- The limits table needs these columns: jurisdiction, donor type, amount, per what (election, calendar year, cycle), valid from, valid to.
- An over-limit gift that was deposited must be re-assigned (to another election, or to a spouse who co-signed) or refunded within 60 days of receipt [VERIFIED] ([11 CFR 103.3(b)(3)](https://www.ecfr.gov/current/title-11/part-103)). Show a countdown.

**Call-time yield (15).** Report both "pledged per hour" and "collected per hour"; they diverge. Attribute a gift to call time when it is linked to a pledge logged in a call session, or arrives within 14 days of a logged conversation with that donor [OURS]. Supporting rates: `dials per hour`, `connect rate = conversations ÷ dials`, `pledge rate = pledges ÷ conversations`, `average pledge`. Numero's own guidance names average calls per hour and average dollars raised per call as the things to track [REPORTED] ([Numero blog](https://www.numero.ai/blog/best-practices-for-call-time/)).

**Pace (16).** A straight line is the wrong plan: giving bunches at the end of a quarter and before an election [UNSURE: common experience, not sourced]. Let the finance director set a planned curve; default to a straight line and say so on screen. `projected finish = raised to date + (average per day over the last 14 days × days left)` [OURS].

### 1.3 Compliance counters that belong beside the KPIs

| Counter | Rule | Source |
|---|---|---|
| Cheques and cash not yet deposited | All receipts must be deposited within 10 days of the treasurer receiving them. | [VERIFIED] [11 CFR 103.3(a)(1)](https://www.ecfr.gov/current/title-11/part-103) |
| Donors over $200 missing job or employer | The committee must make at least one follow-up request within 30 days of receiving the gift. The request may thank the donor but may not ask for more money. | [VERIFIED] [11 CFR 104.7(b)(2)](https://www.ecfr.gov/current/title-11/part-104) |
| Over-limit gifts awaiting a fix | Re-assign or refund within 60 days of receipt. | [VERIFIED] [11 CFR 103.3(b)(3)](https://www.ecfr.gov/current/title-11/part-103) |
| Gifts of doubtful legality | Refund within 30 days of receipt if legality cannot be established. | [VERIFIED] [11 CFR 103.3(b)(1)](https://www.ecfr.gov/current/title-11/part-103) |
| Late large gifts | A gift of $1,000 or more received after the 20th day before an election, and more than 48 hours before election day begins, must be reported within 48 hours. | [VERIFIED] [11 CFR 104.5(f)](https://www.ecfr.gov/current/title-11/part-104) |
| Payees over $200 with a weak description | Each payee paid more than $200 in the cycle must be listed with date, amount and purpose. "Miscellaneous", "expenses", "outside services", "get-out-the-vote" are named as not good enough. "Media", "salary", "polling", "travel", "catering costs" are named as acceptable. | [VERIFIED] [11 CFR 104.3(b)(4)(i)](https://www.ecfr.gov/current/title-11/part-104) |
| Petty cash | Spending must be by cheque or transfer from the campaign account, except petty cash payments of $100 or less. | [VERIFIED] [11 CFR 103.3(a)(2)](https://www.ecfr.gov/current/title-11/part-103) |

These are federal rules. For a state or local race, each row becomes a setting in the report profile.

---

## 2. The official reports the numbers must tie to

### 2.1 FEC Form 3, line by line

Form 3 is the "Report of Receipts and Disbursements for an Authorized Committee" [VERIFIED] ([schema title](https://raw.githubusercontent.com/fecgov/fecfile-validate/main/schema/F3.json)). It has a Summary Page (Lines 6 to 10) and a Detailed Summary Page (Lines 11 to 27). Column A is "this period". Column B is the election cycle to date for an authorized committee [VERIFIED] ([11 CFR 104.3(a)(3) and (b)(2)](https://www.ecfr.gov/current/title-11/part-104)).

Every line label in the "Official label" column below is copied from the FEC's own schema [VERIFIED] ([F3.json](https://raw.githubusercontent.com/fecgov/fecfile-validate/main/schema/F3.json)). The plain-English column is ours.

**Summary Page**

| Line | Official label | Columns | Plain English [OURS] | Where it comes from |
|---|---|---|---|---|
| 6(a) | Total Contributions (NO Loans) | A, B | All donations, not counting loans | Line 11(e) [VERIFIED] ([FEC summary code](https://raw.githubusercontent.com/fecgov/fecfile-web-api/develop/django-backend/fecfiler/reports/form_3/summary.py)) |
| 6(b) | Total Contribution Refunds | A, B | Donations given back | Line 20(d) [UNSURE: same label; the FEC code does not compute this line yet] |
| 6(c) | Net Contributions | A, B | Donations after refunds | 6(a) − 6(b) [VERIFIED] ([11 CFR 104.3(c)(1)](https://www.ecfr.gov/current/title-11/part-104)) |
| 7(a) | Total Operating Expenditures | A, B | Campaign spending | Line 17 [VERIFIED] ([FEC summary code](https://raw.githubusercontent.com/fecgov/fecfile-web-api/develop/django-backend/fecfiler/reports/form_3/summary.py)) |
| 7(b) | Total Offsets to Operating Expenditures | A, B | Money back from vendors | Line 14 [VERIFIED] (same file) |
| 7(c) | NET Operating Expenditures | A, B | Spending after money back | 7(a) − 7(b) [VERIFIED] ([11 CFR 104.3(c)(2)](https://www.ecfr.gov/current/title-11/part-104), same file) |
| 8 | Cash on hand at close | A only | Money in the bank at the end | Line 27 [REPORTED] ([Form 3 instructions](https://www.fec.gov/resources/cms-content/documents/policy-guidance/fecfrm3i.pdf)) |
| 9 | Debts to (totals from Schedule C and/or D) | A only | Money owed to us | Schedules C, D |
| 10 | Debts by (totals from Schedule C and/or D) | A only | Bills and loans we still owe | Schedules C, D |

**Detailed Summary Page: receipts ("money in")**

| Line | Official label | Plain English [OURS] | What goes in |
|---|---|---|---|
| 11(a)(i) | Individuals Itemized | Donors listed by name | Gifts from people (and other non-committee persons) whose cycle total is over $200 [VERIFIED] ([104.3(a)(4)(i)](https://www.ecfr.gov/current/title-11/part-104)) |
| 11(a)(ii) | Individuals Unitemized | Small donors, lumped together | Everyone else. No names on the report. |
| 11(a)(iii) | Individual Contribution Total | All donations from people | (i) + (ii) |
| 11(b) | Political Party Committees | From the party | |
| 11(c) | Other Political Committees | From PACs and other committees | |
| 11(d) | The Candidate | The candidate's own money, as a gift | Not loans; those go on 13(a) [VERIFIED] ([104.3(a)(3)(ii)](https://www.ecfr.gov/current/title-11/part-104)) |
| 11(e) | Total Contributions | All donations | 11(a)(iii) + 11(b) + 11(c) + 11(d) |
| 12 | Transfers From Other Authorized Committees | Moved in from the candidate's other committees | |
| 13(a) | Loans made or guaranteed by the Candidate | The candidate's own money, as a loan | Includes loans drawn on her bank, brokerage, credit card or home equity line [VERIFIED] ([104.3(a)(3)(vii)(B)](https://www.ecfr.gov/current/title-11/part-104)) |
| 13(b) | All Other Loans | Other loans | |
| 13(c) | Total Loans | All loans | 13(a) + 13(b) |
| 14 | Offsets to Operating Expenditures | Money back from vendors | Refunds and rebates [VERIFIED] ([104.3(a)(3)(ix)](https://www.ecfr.gov/current/title-11/part-104)) |
| 15 | Other Receipts | Interest and other income | Dividends, interest [VERIFIED] ([104.3(a)(3)(x)](https://www.ecfr.gov/current/title-11/part-104)) |
| 16 | Total Receipts | Total money in | 11(e) + 12 + 13(c) + 14 + 15 |

**Detailed Summary Page: disbursements ("money out")**

| Line | Official label | Plain English [OURS] | What goes in |
|---|---|---|---|
| 17 | Operating Expenditures | Campaign spending | Everything spent to run the campaign |
| 18 | Transfers to Other Authorized Committees | Moved out to the candidate's other committees | |
| 19(a) | (Loan repayments) Of Loans made or guaranteed by the Candidate | Paying the candidate back | |
| 19(b) | Loan Repayments, All Other Loans | Paying other lenders back | |
| 19(c) | Total Loan Repayments | All loan repayments | 19(a) + 19(b) |
| 20(a) | Refund / Individuals Other than Political Committees | Donations given back to people | |
| 20(b) | Refund / Political Party Committees | Given back to the party | |
| 20(c) | Refund / Other Political Committees | Given back to PACs | |
| 20(d) | Total Contribution Refunds | All donations given back | 20(a) + 20(b) + 20(c) |
| 21 | Other Disbursements | Other money out | Anything not above, for example gifts to other candidates |
| 22 | Total Disbursements | Total money out | 17 + 18 + 19(c) + 20(d) + 21 |

**Detailed Summary Page: cash summary** (Column A only)

| Line | Official label | Plain English [OURS] | Rule |
|---|---|---|---|
| 23 | Cash Beginning Reporting Period | Money in the bank at the start | Must equal Line 27 of the report before [OURS: the first tie-out check] |
| 24 | Total Receipts this Period | Money in | Line 16, Column A |
| 25 | Subtotals | Start plus money in | 23 + 24 |
| 26 | Total Disbursements this Period | Money out | Line 22, Column A |
| 27 | Cash on hand at Close Period | Money in the bank at the end | 25 − 26 [REPORTED] ([Form 3 instructions](https://www.fec.gov/resources/cms-content/documents/policy-guidance/fecfrm3i.pdf)) |

The additions in the "What goes in" and "Rule" columns follow from the "Total" labels and from the category list in the regulation [VERIFIED for the categories] ([11 CFR 104.3(a)(3), (b)(2)](https://www.ecfr.gov/current/title-11/part-104)). They were not read off the printed form itself this session. Two of them are confirmed by the FEC's own calculation code: 11(a)(iii) = 11(a)(i) + 11(a)(ii), and 11(e) = 11(a)(iii) + 11(b) + 11(c) + 11(d) [VERIFIED] ([FEC summary code](https://raw.githubusercontent.com/fecgov/fecfile-web-api/develop/django-backend/fecfiler/reports/form_3/summary.py)).

Five more facts from the FEC's code that change our data model [VERIFIED] ([line mappings](https://raw.githubusercontent.com/fecgov/fecfile-web-api/develop/django-backend/fecfiler/transactions/line_mappings.py), [summary code](https://raw.githubusercontent.com/fecgov/fecfile-web-api/develop/django-backend/fecfiler/reports/form_3/summary.py), [IN_KIND.model.ts](https://raw.githubusercontent.com/fecgov/fecfile-web-app/develop/front-end/src/app/shared/models/transaction-types/common-types/IN_KIND.model.ts)):

- **Non-cash gifts are entered twice.** An in-kind receipt goes on Line 11, and the software "will automatically create an in-kind out" on Line 17 for the same amount, with the description prefixed "In-Kind:". Cash on hand is unchanged, but both "donations" and "spending" on the report go up. Our tie-out page must do the same.
- **Memo lines never count toward a total.** The code sums each line excluding rows flagged as memo. Card, reimbursement and payroll detail lines are memo rows.
- **A gift through a conduit sits on Line 11(a)** as an "earmark receipt" described "Earmarked through [conduit]", with a required memo row for the conduit.
- **Line 12 also takes transfers from a joint fundraising committee, and Line 21 takes contributions to other federal candidates and committees.**
- **Column B is summed from the start of the election cycle to the last day the report covers.**

Lines 6, 7 and 11 to 22 exist in both columns. Lines 8, 9, 10 and 23 to 27 exist in Column A only [VERIFIED] ([F3.json](https://raw.githubusercontent.com/fecgov/fecfile-validate/main/schema/F3.json)). The FEC's newer web filing code carries three sets of figures per line, named `_period`, `_ytd` and `_ect` (election cycle total) [VERIFIED] ([form-3.model.ts](https://raw.githubusercontent.com/fecgov/fecfile-web-app/develop/front-end/src/app/shared/models/reports/form-3.model.ts)). Store all three.

### 2.2 The schedules behind the summary lines

| Schedule | Holds | Our source table |
|---|---|---|
| A | Itemised receipts, one schedule per line (form types `SA11AI`, `SA11AII` and so on) [VERIFIED] ([receipt schema](https://raw.githubusercontent.com/fecgov/fecfile-validate/main/schema/INDIVIDUAL_RECEIPT.json)) | Donations |
| B | Itemised disbursements (form types `SB17`, `SB21` and so on) [VERIFIED] ([disbursement schema](https://raw.githubusercontent.com/fecgov/fecfile-validate/main/schema/DISBURSEMENTS.json)) | Expenses |
| C and C-1 | Loans; C-1 carries the terms of a bank loan or line of credit, and the loan agreement must be attached [VERIFIED] ([11 CFR 104.3(d)](https://www.ecfr.gov/current/title-11/part-104)) | Loans |
| D | Debts and obligations owed by or to the committee [VERIFIED] ([11 CFR 104.3(d)](https://www.ecfr.gov/current/title-11/part-104)) | Unpaid bills |

**Fields a donation record needs to produce a Schedule A line** [VERIFIED] ([receipt schema](https://raw.githubusercontent.com/fecgov/fecfile-validate/main/schema/INDIVIDUAL_RECEIPT.json)):

- Required always: last name, first name, street, city, state, ZIP, date, amount, aggregate total for the donor.
- Required once the donor's aggregate passes $200: employer and occupation.
- Required on Form 3: an election code in the pattern one letter plus a four-digit year. Letters allowed: G, P, R, S, C, E, O. Example in the schema: `P2012`.
- Optional: purpose description, memo flag and memo text, and a tag marking a gift as re-assigned to another election or another person.

**Fields an expense record needs to produce a Schedule B line** [VERIFIED] ([disbursement schema](https://raw.githubusercontent.com/fecgov/fecfile-validate/main/schema/DISBURSEMENTS.json)):

- Required: payee street, city, state, ZIP, date, amount, aggregate, and a purpose description.
- Optional: a category code from 001 to 012 (see 7.2), election code, memo flag.

The FEC's web filing code also models a credit card payment, a staff reimbursement and a payroll payment as one parent payment with "memo" lines underneath for the real vendors [VERIFIED] ([schb-transaction.model.ts](https://raw.githubusercontent.com/fecgov/fecfile-web-app/develop/front-end/src/app/shared/models/schb-transaction.model.ts)). Our expense model needs the same parent and child shape, or card spending cannot be reported properly.

### 2.3 Itemisation thresholds to store as settings

| What | Federal rule | Source |
|---|---|---|
| Donors listed by name | Aggregate over $200 in the election cycle | [VERIFIED] [104.3(a)(4)(i)](https://www.ecfr.gov/current/title-11/part-104) |
| Committees that give | Always listed, any amount | [VERIFIED] [104.3(a)(4)(ii)](https://www.ecfr.gov/current/title-11/part-104) |
| Lenders | Always listed | [VERIFIED] [104.3(a)(4)(iv)](https://www.ecfr.gov/current/title-11/part-104) |
| Vendor refunds, interest | Over $200 in the cycle from one source | [VERIFIED] [104.3(a)(4)(v), (vi)](https://www.ecfr.gov/current/title-11/part-104) |
| Payees | Over $200 in the cycle to one payee | [VERIFIED] [104.3(b)(4)(i)](https://www.ecfr.gov/current/title-11/part-104) |

### 2.4 Fees and gross amounts

Whether a processor's fee is reported as campaign spending, with the full gift reported as the donation, was **not** confirmed on a primary source this session [UNSURE]. It is the long-standing practice as understood by this researcher. The dashboard design in this file assumes it. Confirm with the treasurer before the tie-out page is built.

### 2.5 The federal reporting calendar

All of the following is from the regulation text [VERIFIED] ([11 CFR 104.5(a), (e), (f)](https://www.ecfr.gov/current/title-11/part-104)).

| Report | Who | Books close | Due |
|---|---|---|---|
| Quarterly | House and Senate campaign committees, in election years **and** non-election years | Last day of the calendar quarter | April 15, July 15, October 15; the fourth-quarter report is due January 31 |
| Pre-election (primary and general) | A candidate in that election | 20th day before the election | 12 days before the election (posted by the 15th day before if sent by registered or certified mail) |
| Post-general | A candidate in the general election | 20th day after the general election | 30 days after the general election |
| 48-hour notice | Any authorized committee | n/a | Within 48 hours of receiving $1,000 or more, in the window after the 20th day before and more than 48 hours before election day begins |

Details that change code:

- A quarterly report is waived when a pre-election report is due between the 5th and the 15th day after the quarter closes.
- An electronic filing must be received and validated by 11:59 p.m. Eastern on the due date.
- There is no post-primary report in the regulation, only post-general.
- Semi-annual filing in non-election years is for PACs and party committees, not for candidate committees. One search summary got this wrong; the regulation is clear.
- Special elections get their own dates, set by the FEC.

Report-type codes the FEC uses in its data, useful as our internal enum [VERIFIED] ([openFEC docs.py](https://raw.githubusercontent.com/fecgov/openFEC/develop/webservices/docs.py)): `Q1` April Quarterly, `Q2` July Quarterly, `Q3` October Quarterly, `YE` Year-End, `12P` Pre-Primary, `12G` Pre-General, `12R` Pre-Run-Off, `12S` Pre-Special, `30G` Post-General, `30R` Post-Run-Off, `30S` Post-Special, `TER` Termination.

Actual dates found for the cycle just ended [REPORTED] ([FEC 2026 quarterly filers](https://www.fec.gov/help-candidates-and-committees/dates-and-deadlines/2026-reporting-dates/2026-quarterly-filers/), [FEC year-end notice](https://www.fec.gov/help-candidates-and-committees/dates-and-deadlines/2026-reporting-dates/year-end-report-notice-congressional-committees-2026)):

| Report | Covers | Due |
|---|---|---|
| October Quarterly 2026 | through 2026-09-30 | 2026-10-15 |
| Pre-General 2026 | through 2026-10-14 | 2026-10-22 |
| Post-General 2026 | through 2026-11-23 | 2026-12-03 |
| Year-End 2026, general-election candidates | 2026-11-24 to 2026-12-31 | 2027-01-31 |
| Year-End 2026, other candidates | 2026-10-01 to 2026-12-31 | 2027-01-31 |

The due dates and the Year-End coverage dates are from the FEC pages. The "covers through" dates in the first three rows are computed from the regulation for an election on 2026-11-03 (20 days before is 2026-10-14; 20 days after is 2026-11-23), and they agree with the Year-End period starting 2026-11-24. For 2027, an FEC webinar document says campaign committees file quarterly: April 15, July 15, October 15 and January 31 [REPORTED] ([FEC October Quarterly 2026 webinar](https://www.fec.gov/resources/cms-content/documents/2026_Q3_Candidate_Reporting_PB1X0ep.pdf)). The FEC states that deadlines are not moved when they fall on a weekend, and 2027-01-31 is a Sunday [REPORTED] ([FEC dates and deadlines](https://www.fec.gov/help-candidates-and-committees/dates-and-deadlines/)).

**Do not hand-type these dates.** The FEC's public API has `/v1/reporting-dates/`, `/v1/election-dates/`, `/v1/calendar-dates/` and `/v1/calendar-dates/export/`, and the last one returns CSV or ICS "for downloading directly into calendar applications like Google, Outlook" [VERIFIED] ([api_setup.py](https://raw.githubusercontent.com/fecgov/openFEC/develop/webservices/api_setup.py), [docs.py](https://raw.githubusercontent.com/fecgov/openFEC/develop/webservices/docs.py)). That feeds both the Finance area and the Google Calendar schedule.

### 2.6 What state and local reports generally ask for

No state statute or state agency page could be read this session. The pattern below is from one transcription of California's form plus background knowledge. Treat the whole subsection as a starting checklist to confirm against the candidate's actual filing office.

California's Form 460 ("Campaign Disclosure Statement, Recipient Committee") is used for pre-election, semi-annual, quarterly, termination and amended statements, and is laid out as [REPORTED] ([California Civic Data Coalition, forms.csv](https://raw.githubusercontent.com/california-civic-data-coalition/django-calaccess-raw-data/master/calaccess_raw/annotations/forms.csv), [sections.csv](https://raw.githubusercontent.com/california-civic-data-coalition/django-calaccess-raw-data/master/calaccess_raw/annotations/sections.csv)):

| Part | Holds |
|---|---|
| Cover page | Who is filing, period covered, type of statement |
| Summary page | Totals |
| Schedule A | Monetary contributions received |
| Schedule B (parts 1 to 3) | Loans received, loan guarantors, outstanding balance |
| Schedule C | Non-monetary contributions received |
| Schedule D | Spending in support of or against other candidates, measures and committees |
| Schedule E | Payments made |
| Schedule F | Accrued expenses (unpaid bills) |
| Schedule G | Payments made by an agent or contractor on the committee's behalf |
| Schedule H | Loans made to others |
| Schedule I | Miscellaneous increases to cash |

The shape is the same as the federal one: a summary page, then donations of money, non-cash donations, loans, payments, unpaid bills, and odd cash increases. A generic state "report profile" therefore needs [OURS]:

1. A list of summary lines, each defined as a filter over our ledger.
2. Itemisation thresholds for donors and for payees, and whether they aggregate per calendar year, per election or per cycle.
3. Which donor details are required (employer, occupation, and in some places a statement about contracts or lobbying).
4. An expense code list, if the state has one, mapped from our categories.
5. Limits by donor type, and per what.
6. The filing calendar: fixed dates, days-before-election reports, days-after-election reports, and any "report within N hours" rule for large late gifts.
7. Whether sub-vendor detail is required for consultants and card payments.
8. The time zone and hour of the deadline.

Examples of how far states diverge from the federal pattern, from background knowledge only [UNSURE, every item]: New York uses lettered schedules A to R and files periodic reports in January and July plus 32-day and 11-day pre-election and 27-day post-election reports; Connecticut candidate committees file SEEC Form 30 quarterly on the 10th of January, April, July and October plus a report 7 days before an election, and lump small gifts together below a low threshold; many states itemise from $100 or even $50, not $200.

---

## 3. Budgeting practice

### 3.1 What a campaign budget is

A campaign is a business built to close on a fixed date. Its budget is a cash plan laid out against the calendar, not an annual budget. The practitioner sources found agree on the method [REPORTED] ([Aristotle blog, 2014](https://www.aristotle.com/blog/2014/10/budgeting-your-campaign-the-right-way-building-a-business-to-go-out-of-business/), [Campaign Deputy](https://www.campaigndeputy.com/how-to-set-a-fundraising-budget-for-a-mayoral-campaign/), [Polapp](https://polapp.co/blog/budget-for-political-campaigns/)):

- Lay spending categories against months, then against weeks, and against days in the final stretch.
- Split the budget into money that persuades voters and money that does not.
- Start from the number of votes needed to win, price the voter contact needed to reach them, then fit staff, compliance and fundraising costs around it.
- Keep three versions (low, expected, high) so spending can follow what is actually raised.

All of these sources are vendor or consultant blogs. No party training manual or academic source could be opened this session.

### 3.2 Standard categories and typical shares

Shares found, all rules of thumb from blogs [REPORTED]:

| Share | Figure quoted | Source |
|---|---|---|
| Direct voter contact (ads, mail, field literature, get-out-the-vote) | About 70% is the most quoted benchmark. One source says 60 to 75%. One cites a "65% rule". One says to draft at 80/20 and add overhead only when it supports voter contact. | [Levi Asher](https://leviasher.substack.com/p/how-to-budget-a-100k-campaign), [DemCAMP slides](https://www.slideshare.net/LisaAWalker/demcamp-political-campaign-fundraising-and-budgeting), [Léo Operations](https://leooperations.com/guides/political-campaign-budget/) |
| Staff | 15 to 25%. One full-time hire can use most of a small campaign's overhead. | [Levi Asher](https://leviasher.substack.com/p/how-to-budget-a-100k-campaign) |
| Fundraising costs | 5 to 12% in some sources, 10 to 15% in another (donor software, events, call infrastructure). | [The Political Group](https://www.thepoliticalgroup.com/news/how-to-build-a-political-campaign-budget-line-items-by-office-level-2026-guide) |
| Administration | 5 to 10% | [Aristotle blog](https://www.aristotle.com/blog/2014/10/budgeting-your-campaign-the-right-way-building-a-business-to-go-out-of-business/) |
| Research and polling | 2 to 5% | [Aristotle blog](https://www.aristotle.com/blog/2014/10/budgeting-your-campaign-the-right-way-building-a-business-to-go-out-of-business/) |
| Earned media (press) | 1 to 3% | [Aristotle blog](https://www.aristotle.com/blog/2014/10/budgeting-your-campaign-the-right-way-building-a-business-to-go-out-of-business/) |
| Held back for the final get-out-the-vote push | 15 to 20% | [SMG Company](https://www.smgcompanyllc.com/post/strategic-political-campaign-budgeting-examples-and-allocation-models-for-2026) |

These ranges overlap and do not add to 100 because each source cuts the pie differently (staff who knock doors can be counted as voter contact or as staff). The app should not present any of them as a standard. It should show the campaign's own split and, at most, a quiet note: "Many campaigns aim to put roughly two thirds or more into reaching voters" [OURS].

**Starter template for a new small state or local campaign** [OURS: editable defaults, loosely inside the reported ranges, adding to 100; not a sourced benchmark]:

| Category | Starter share | Counts as voter contact? |
|---|---|---|
| Direct mail | 25% | Yes |
| Digital (ads, texting, email tools, website) | 15% | Yes |
| Paid media (TV, radio, streaming, print, outdoor) | 10% | Yes |
| Field (canvass, phones, voter file, literature, signs, get-out-the-vote) | 15% | Yes |
| Staff and consultants | 15% | No |
| Fundraising costs | 8% | No |
| Events and travel | 3% | No |
| Office and admin | 3% | No |
| Compliance, legal and accounting | 3% | No |
| Fees (bank, filing, ballot access) | 1% | No |
| Reserve | 2% | No |

Voter contact in this template: 65%.

### 3.3 Budget against actual

What finance directors actually track, as the design for our table [OURS]:

| Column | Meaning |
|---|---|
| Planned | The budget for this category and period. |
| Committed | Approved and promised to a vendor but not yet paid: a signed contract, a booked ad buy, an order placed. |
| Paid | Money that has left the bank. This is the column that ties to official reports. |
| Left | `planned − committed − paid` |
| Over / under | `paid + committed − planned`, shown in red only when over by more than a set tolerance (default 10% and at least $100). |

Rules that keep it honest [OURS]:

- Unpaid bills are tracked the day the bill arrives, not the day it is paid. Federal reports require outstanding debts to be disclosed on their own schedule, so the treasurer needs this list anyway [VERIFIED] ([11 CFR 104.3(d)](https://www.ecfr.gov/current/title-11/part-104)).
- Every change to the plan creates a new budget version with a date and a name. "The budget" is always the latest approved version; earlier ones stay viewable.
- Review weekly. The screen should open on "what changed since last week".
- An expense paid on a card or reimbursed to a staffer is categorised by what was bought, not as "credit card" (see the parent and child shape in 2.2).

### 3.4 Cash-flow forecasting

The forecast is a weekly grid from this week through election day and four to eight weeks beyond it, because bills, final payroll, refunds and reports continue after the vote [OURS].

```
                      wk 1    wk 2    wk 3   ...   election wk   +1 ...
Opening cash
+ Monthly donors (already scheduled)
+ Pledges due (× fulfilment rate)
+ Events (goal × haircut)
+ Online baseline (trailing average)
+ Call time (hours planned × dollars per hour)
+ Cheques expected (PACs, party)
+ Public funds expected
− Spending by category (from the budget's timing)
− Unpaid bills falling due
= Closing cash
```

What the screen must make obvious:

- The **lowest week**: the week with the least closing cash, and whether it dips below the reserve.
- **Commit-by dates**: the last day an order can be placed and paid for a mail piece or ad to land before voting starts. Many vendors and all postage are paid up front [UNSURE: common practice, not sourced]. These dates belong on the shared calendar.
- **Three scenarios** side by side: low, expected, high income, each with the spending it would unlock ("at the high number we add a second mail piece").
- Each income line is explainable by tapping it (see 1.2, Runway).

### 3.5 Why this matters more for a small race

On a small campaign one cheque or one mail piece moves every ratio. Percentages mislead when totals are small. Show dollars first and percentages second, and never colour a tile red on a percentage alone when the dollar difference is trivial [OURS].

---

## 4. What existing tools show

### 4.1 How much of this section can be trusted

The shared search budget ran out after four of the tools had been looked up. For NGP, ActBlue, Numero, CallTime.AI and Campaign Deputy there are search summaries of the vendors' own pages. For ISPolitical, Aristotle, Quorum, Givebutter, Anedot, WinRed, Crowdskout and Trail Blazer nothing was retrieved, so those rows hold background knowledge only and are marked [UNSURE]. Independent user reviews (Capterra, G2, forums) were not retrieved for any tool. Nothing in the "praise and complaints" column should be quoted as research.

### 4.2 Tool by tool

| Tool | What it is | Dashboard widgets and reports found | Praise and complaints found |
|---|---|---|---|
| **NGP VAN / NGP 8** | The Democratic side's main fundraising and compliance database. | The dashboard is the default landing page; the home page can be customised with frequent searches, reports and fundraising graphs. "Customizable dashboards, widgets" for progress and metrics. A fundraising dashboard of performance and activity, including number of supporter forms submitted. An event dashboard keeping history such as total raised. Reports generated automatically for the specific jurisdiction. A mobile call-time donor record. [REPORTED] ([NGP 8 snapshot, 2020](https://www.ngpvan.com/blog/ngp8-2020-snapshot/), [PAC software page](https://www.ngpvan.com/blog/what-is-pac-management-software/), [fundraising page](https://www.ngpvan.com/data-visualization/), [events page](https://www.ngpvan.com/event-management/)) | None retrieved. Background impression: seen as the standard, and as costly and hard to learn for a small campaign [UNSURE]. |
| **ActBlue (Core)** | The Democratic side's donation processor. A fundraising dashboard, not a finance system. | **Overview tab**, the dashboard home: a "Fundraising Performance" module for the last seven days with total dollars raised, one-time dollars, recurring dollars, number of contributions and average contribution; other ranges selectable (week, month, year, custom). **Contributions Search**: every contribution. **Reporting tab**: cheques and wires sent to the campaign. **Downloads tab**: reports including All-Time Contributions and Refunded Contributions, as CSV or Google Sheet, kept 24 hours. **Report Builder**: saved templates re-run for any date range. **Recurring tab**: three exports (active recurring, recurring projections, cancelled recurring). **Form statistics**: per ref code, money raised, conversion rate, mobile share, recurring count and dollars, a ref-code chart, per-code export. [REPORTED] ([Overview tab](https://help.actblue.com/hc/en-us/articles/16870065067031-understanding-your-overview-tab), [dashboard guide](https://help.actblue.com/hc/en-us/articles/16870066785687-getting-to-know-your-actblue-fundraising-dashboard), [downloading data](https://help.actblue.com/hc/en-us/articles/16870104426135-How-do-I-download-my-fundraising-data), [recurring data](https://help.actblue.com/hc/en-us/articles/16870066688407-how-can-i-download-recurring-data), [report builder](https://help.actblue.com/hc/en-us/articles/16870091011735-how-do-i-build-a-custom-report), [evaluating forms](https://help.actblue.com/hc/en-us/articles/16870066833687-Sending-Evaluating-Contribution-Forms)) | None retrieved. By design it shows no spending, no cash on hand and no budget [OURS: inference from the feature list]. |
| **ActBlue CSV API** | Machine access to the same data. | Three CSV types: paid contributions, refunded contributions, and contributions through forms the entity manages. Requested by date range, start inclusive and end exclusive. [REPORTED] ([Parsons ActBlue connector](https://raw.githubusercontent.com/move-coop/parsons/main/parsons/actblue/actblue.py)) | |
| **Raise by ActBlue** | ActBlue's product for state and local campaigns, 3.5% fee. | A separate Reporting tab; an "All contributions" CSV of everything since the campaign started on Raise. [REPORTED] ([Raise help](https://help.actblue.com/hc/en-us/articles/32249626175127-Contributions-Data-and-Compliance-Raise-by-ActBlue), [pricing](https://www.actblue.com/pricing/)) | |
| **Numero** | "A donor database built for call time": database, call time, texting and payments in one app. | Call lists as saved searches, fixed or self-updating. A mobile app that logs calls, notes and contact edits and shows progress through a list. One-tap text and email follow-up templates. Each call list's "About" tab shows the interactions, pledges and contributions tied to it. A dashboard shortcut for "All Unfulfilled Pledges". Scheduled exports: a nightly recap of the day's calls, and a pledge and follow-up export with amounts, commitment level and notes. ActBlue import plus a webhook so new gifts arrive in real time. [REPORTED] ([Numero](https://www.numero.ai/), [key terms](https://help.numero.ai/article/321-numero-key-terms), [post-call-time review](https://help.numero.ai/article/160-how-can-i-view-and-filter-my-call-time-results-post-call-time), [recommended exports](https://help.numero.ai/article/205-top-3-recommended-exports), [dashboard insights](https://help.numero.ai/article/232-dashboard-insights-to-act-on-now), [app listing](https://apps.apple.com/us/app/numero-calltime/id1545066954)) | Comparison pages describe fast dialling and easy logging, and one says it is more than a single small down-ballot race needs. The search summary did not say which page made which remark, and one of the two pages belongs to a competitor [REPORTED] ([Sutton & Smart](https://suttonsmart.com/political-consulting/call-time-manager-software-ngp-van-vs-numero-vs-calltime-ai/), [Campaign Deputy](https://www.campaigndeputy.com/best-call-time-software-for-judicial-candidates/)). |
| **CallTime.AI** | Call-time software for Democratic and progressive campaigns with automated donor research. | Automated research, AI-built call lists, donor scores, call-log management, analytics, donor profiles with federal, state and local giving history. Add-ons: power dialler, unlimited texts. Plans are month to month. [REPORTED] ([pricing page](https://www.calltime.ai/pricing), [AI Campaign Stack listing](https://aicampaignstack.org/tools/calltime)) | A competitor lists its price at $1,100 to $2,200 a month depending on list size [REPORTED, competitor's claim, not the vendor's page] ([Numero](https://www.numero.ai/)). |
| **Campaign Deputy** | A newer all-in-one for Democratic candidates: call time, email, texting, web forms and finance reports. | A call-time screen with pledges, notes and asks in one view. Compliance reports drawn from the same donor record as call time. Claims FEC plus 18 or more state reports on one page, and a shorter list of states in its app listing. [REPORTED, vendor marketing] ([landing page](https://www.campaigndeputy.com/lp/ngp-van-alternative-1/), [app listing](https://apps.apple.com/us/app/campaign-deputy/id6503261695)) | No independent review found. Its own state-coverage claims disagree with each other. |
| **FECfile** | The FEC's free filing software for treasurers. | The FEC is building a browser-based version: an Angular front end and Django API on cloud.gov, signing in with login.gov [VERIFIED] ([README](https://raw.githubusercontent.com/fecgov/fecfile-web-app/develop/README.md)). Its development branch has a Form 3 model with every summary line and the transaction types that feed them [VERIFIED] ([form-3.model.ts](https://raw.githubusercontent.com/fecgov/fecfile-web-app/develop/front-end/src/app/shared/models/reports/form-3.model.ts)). That branch's Form 3 calculation fills in only some lines and sets the rest to zero, so Form 3 support looked unfinished on the day it was read [VERIFIED] ([summary code](https://raw.githubusercontent.com/fecgov/fecfile-web-api/develop/django-backend/fecfiler/reports/form_3/summary.py)). Whether candidate committees can use the web version in production today was not confirmed [UNSURE]. It is a data-entry and filing tool: no charts, no budget, no forecasting [UNSURE: background knowledge]. | None retrieved. |
| **ISPolitical** | Compliance and treasury software used by professional treasurers. | Not retrieved [UNSURE]. | Not retrieved. |
| **Aristotle** | Long-established bipartisan campaign and PAC software (donor management, compliance, voter data). | Not retrieved [UNSURE]. Its blog is the source of the budgeting method in section 3. | Not retrieved. |
| **Quorum** | Public affairs software; its finance side is PAC management, not candidate campaigns. | Not retrieved [UNSURE]. Probably not a model for us. | Not retrieved. |
| **Givebutter** | A non-profit fundraising platform. | Not retrieved [UNSURE]. Worth a look for friendly dashboard design, not for compliance. | Not retrieved. |
| **Anedot** | A donation processor used heavily on the Republican side and by churches and non-profits. | Not retrieved [UNSURE]. | Not retrieved. |
| **WinRed and its ecosystem** | The Republican side's counterpart to ActBlue. | Not retrieved [UNSURE]. | Not retrieved. |
| **Crowdskout** | A supporter database with analytics dashboards. | Not retrieved; current status unknown [UNSURE]. | Not retrieved. |
| **Trail Blazer** | A campaign manager suite with donor management and finance reporting. | Not retrieved [UNSURE]. | Not retrieved. |

### 4.3 The widget inventory, across the tools that were confirmed

| Widget or report | Seen in | In our spec as |
|---|---|---|
| Raised in the last 7 days, with one-time and recurring split | ActBlue | P0 "Raised" tile |
| Number of contributions and average contribution | ActBlue | P0 "Donors" tile |
| Date-range switcher (week, month, year, custom) | ActBlue | P0 period presets |
| Per-link performance: raised, conversion rate, mobile share, recurring | ActBlue | P0 "Where donations come from" |
| Recurring: active, projected, cancelled | ActBlue | P0 "Monthly donors" |
| Refund report | ActBlue | P0 ledger filter |
| Payouts (cheques and wires sent to the campaign) | ActBlue | P0 "Money on the way" |
| Saved custom reports | ActBlue, NGP | P1 |
| Customisable home page with graphs and saved searches | NGP | P2 (we ship one good default instead) |
| Event totals | NGP | P1 event profit and loss |
| Jurisdiction-specific compliance reports | NGP, Campaign Deputy | P0 tie-out page, P2 filing |
| Call lists, one-tap logging, list progress | Numero, CallTime.AI, Campaign Deputy, NGP | P1 call time |
| Unfulfilled pledges list | Numero | P1 pledges |
| Nightly recap of calls | Numero | P1 daily digest |
| Donor research and scoring | CallTime.AI | P2 |

### 4.4 The gap this leaves for us [OURS]

- The fundraising tools show money in. None of the confirmed ones shows cash on hand, spending, a budget or a forecast.
- The compliance tools hold the whole ledger but speak in report lines, for a treasurer.
- Call-time tools are a separate subscription. If the competitor-quoted CallTime.AI price is even roughly right, a dedicated call-time tool alone costs more than ten times our whole monthly budget.
- Nobody found gives a non-technical candidate one screen that answers: how much do we have, how long will it last, are we on track, and what must I do today.

---

## 5. Call time

### 5.1 How candidate call time is organised

"Call time" is the block of hours in which the candidate personally phones people and asks for money. Only two practitioner facts were confirmed this session, both from one vendor [REPORTED]:

- Track average calls per hour and average dollars raised per call ([Numero blog](https://www.numero.ai/blog/best-practices-for-call-time/)).
- Build the next call list from the last session's pledges and follow-ups, and build lists from unfulfilled pledges by pledge amount ([Numero recommended exports](https://help.numero.ai/article/205-top-3-recommended-exports), [Numero dashboard insights](https://help.numero.ai/article/232-dashboard-insights-to-act-on-now)).

Everything else in this subsection is the standard practice as this researcher understands it, not checked against a source this session [UNSURE]. It matches the feature lists of the call-time tools in section 4, which is some comfort, but confirm it with the founders' own fundraiser before building.

**People.** The candidate talks. A call-time manager (a staffer or volunteer) prepares the list, dials or hands over the phone, logs each result and sends follow-ups. On a small campaign the candidate often does all of this alone, which is exactly when a tool helps most.

**The call sheet.** One screen or page per person:

| On the sheet | Why |
|---|---|
| Name, how to say it, phone numbers, best time | Basics |
| How they know the candidate | The opening line |
| What they gave this campaign, and when | Thank them first |
| What they give to similar candidates | Sets the size of the ask |
| The ask amount | Decided before the call, never on it |
| How much they may still legally give | The ask must not exceed it |
| Spouse or partner | A second donor with a separate limit |
| Job and employer | Needed for reports once they pass the itemisation threshold |
| Notes from last time, and what was promised | Continuity |

**Order of calls**, highest return first:

1. People who promised and have not yet given.
2. Past donors who can still legally give more.
3. Donors from an earlier campaign who have not given this time.
4. People who know the candidate personally and have never given.
5. Strangers who give to similar candidates.

**What happens on each call**, as a fixed set of outcomes: no answer; left a message; wrong number; call back at a set time; said no; promised an amount by a date; gave on the spot; do not call again.

**After the call.** A thank-you with a personal donation link goes out the same day. Reminders follow on a schedule until the promise is kept or written off. A promise is not counted as raised until the money arrives.

One legal point that affects the follow-up templates: a request for a donor's missing job or employer details may include a thank-you but may not include another request for money [VERIFIED] ([11 CFR 104.7(b)(2)](https://www.ecfr.gov/current/title-11/part-104)). Keep "we need your employer" and "please give again" as two separate messages.

### 5.2 What a simple built-in call-time screen should have [OURS]

| Part | Behaviour |
|---|---|
| Today's list | Already ordered by the rule above. Shows how many are left and the total being asked for. |
| The person card | The call sheet, in large type, one person at a time. "Can still give $X" in the corner. |
| Call button | A plain `tel:` link, so the phone's own dialler makes the call. No telephony service, no cost. |
| Outcome buttons | The eight outcomes above, one tap each. "Promised" asks for amount and date. "Call back" asks for a time and puts it on the calendar. |
| Quick note | One line, dictated or typed. |
| Follow-up | A pre-written text or email with the donation link. The link carries a ref code for the session and a second code for the person, so the gift is matched to the promise automatically when it arrives. ActBlue supports a second code, `refcode2`, which appears in exports [REPORTED] ([ActBlue Refcodes](https://help.actblue.com/hc/en-us/articles/16870087678615-Refcodes)). |
| Session clock | Starts on the first call, stops when the list is closed or after ten idle minutes. This is the "hours" in dollars per hour. |
| End-of-session card | Calls made, conversations, amount promised, amount already received. Offered as a message to send to the team. |
| Promises board | Every open promise with its age. One tap to send a reminder. Turns green when the matching gift arrives. |
| Guard rails | Hides anyone marked do-not-call. Will not suggest an ask above the legal amount left. Quiet hours by the person's time zone. |
| Calendar | Call-time blocks live on the shared Google Calendar. The event opens today's list. Hours planned against hours done are shown weekly. |

What to leave out of version 1: automatic dialling, call recording, voicemail drops, donor research and scoring. Each needs a paid service or raises legal questions.

---

## 6. Public financing trackers

### 6.1 Status of this section

No public financing statute or agency page could be read this session. The generic model in 6.2 and 6.3 is a design. The programme examples in 6.4 are recalled from background knowledge, every one tagged [UNSURE], and are there only to show the range the settings must cover. **Do not configure a real campaign from 6.4.** Enter the figures from the programme's own current handbook.

### 6.2 What these programmes have in common

Three families [UNSURE: background knowledge]:

| Family | How it works |
|---|---|
| Full grant ("clean elections") | The candidate collects a set number of very small "qualifying contributions" from voters in the district, promises to obey a spending limit and to take little or no other private money, and receives a lump sum. |
| Matching funds | Small gifts from residents are multiplied with public money once the candidate passes a threshold of donors and dollars. A spending limit and an audit come with it. |
| Vouchers | Residents are given vouchers to assign to a candidate, who redeems them for money. |

What a candidate in any of them watches day to day [OURS]:

1. **Qualifying donors counted** against the number required, counting only donors in the right place (district, city or state).
2. **Qualifying dollars counted** against the amount required, counting only the part of each gift that the rules count.
3. **Donations at risk**: ones that will probably be thrown out on review. Typical reasons: missing signed form or address, donor lives outside the area, over the maximum, cash above the cash limit, a business or committee cheque, a duplicate.
4. **The buffer**: how far above the threshold the campaign is after removing the at-risk ones. Programmes reject some donations on review, so campaigns aim well past the minimum [UNSURE].
5. **Deadlines**: the last day to qualify, the application date, each date on which a claim for payment can be filed.
6. **Public money expected**: for each countable gift, `min(gift, matchable cap) × match rate`, added up and capped at the programme's maximum.
7. **Spending against the cap**, separately for primary and general where the programme separates them.
8. **Limits on private money**: the lower contribution limit for participants, the cap on early "seed" money, the cap on the candidate's own money.
9. **Paperwork completeness**: every qualifying donation has its backing document attached. The audit is where campaigns lose public money already spent.

### 6.3 A settings shape that covers all three families [OURS]

```json
{
  "program_name": "Example City Matching Funds",
  "family": "match | grant | voucher",
  "office": "City Council",
  "qualifying_window": { "opens": "2027-01-01", "closes": "2027-08-01" },
  "thresholds": {
    "min_donors": 75,
    "min_dollars_cents": 500000,
    "donor_must_live_in": "district | city | state"
  },
  "what_counts": {
    "donor_types": ["individual"],
    "min_gift_cents": 1000,
    "max_counted_per_donor_cents": 17500,
    "max_total_per_donor_cents": 100000,
    "cash_limit_cents": 10000,
    "required_documents": ["signed_card", "address"]
  },
  "match": { "tiers": [ { "up_to_cents": 17500, "rate": 8 } ], "max_public_cents": 0 },
  "grant": { "amounts_cents": { "primary": 0, "general": 0 } },
  "spending_caps_cents": { "primary": 0, "general": 0 },
  "private_money": { "max_gift_cents": 0, "seed_cap_cents": 0, "candidate_own_cap_cents": 0 },
  "claim_dates": ["2027-06-15", "2027-08-15"],
  "buffer_target_percent": 15
}
```

Every number above is a placeholder, not a real rule. Each donation then gets a computed status: `counts`, `counts_partly`, `at_risk` (with a reason) or `does_not_count` (with a reason). The tracker is three progress rings (donors, dollars, paperwork) and a list of at-risk donations with a "fix" action each.

### 6.4 Programme examples, recalled and unverified

| Programme | Family | Recalled outline | Status |
|---|---|---|---|
| New York City Campaign Finance Board | Match | 8 to 1 on the first $250 (citywide offices) or $175 (borough president, council) from city residents; thresholds of in-area donors and dollars that rise with the office | [UNSURE] |
| New York State Public Campaign Finance Program | Match | Tiered match on $5 to $250 gifts from in-district residents for legislative races; a flat match for statewide races | [UNSURE] |
| Connecticut Citizens' Election Program | Grant | Small qualifying contributions with an indexed maximum; a required number of donors from towns in the district (150 for state representative, 300 for state senator); an indexed dollar threshold; then a grant | [UNSURE] |
| Maine Clean Election Act | Grant | $5 qualifying contributions from registered voters in the district (60 for House, 175 for Senate); capped seed money | [UNSURE] |
| Arizona Citizens Clean Elections | Grant | $5 qualifying contributions (200 for the legislature) | [UNSURE] |
| Seattle Democracy Vouchers | Voucher | Four $25 vouchers per eligible resident | [UNSURE] |
| Federal presidential primary matching | Match | Over $5,000 raised in each of 20 states in gifts of $250 or less, then a match on the first $250 per donor | [UNSURE] |

---

## 7. Prioritised spec for our Finance area [OURS]

Everything in this section is a recommendation. Where it leans on an outside fact, the fact is tagged in the section named.

### 7.1 Screens

| Screen | For | Purpose |
|---|---|---|
| **Money** (Finance home) | Candidate, everyone | Five numbers and what to do today |
| **Money in** | Finance director | Donations: list, charts, sources |
| **Money out** | Staff, treasurer | Spending: list, add an expense, bills to pay |
| **Budget** | Finance director, manager | Plan against actual |
| **Forecast** | Finance director, manager | Cash week by week to election day |
| **Donors** | Finance director | Counts, loyalty, who can still give |
| **Call time** | Candidate, call-time manager | Today's calls and open promises |
| **Reports** | Treasurer | Tie-out, deadlines, exports |
| **Public funds** | Candidate, treasurer | Only shown when a programme is switched on |
| **Finance settings** | Treasurer, founders | Report profile, limits, categories, goals, accounts |

### 7.2 Widgets and screens by priority

**P0: needed for the Finance area to be honest and useful on day one**

| # | Screen | Widget | Shows | KPI |
|---|---|---|---|---|
| 1 | Money | Money in the bank | Cash on hand, with "after bills" underneath | 1, 1a |
| 2 | Money | Raised | Gross for the period, "you keep" after fees, change on the period before | 4, 4b |
| 3 | Money | Spent | Total for the period, biggest category | 2 |
| 4 | Money | How long the money lasts | Days of cash; a warning if the plan runs short before election day | 3, 3a |
| 5 | Money | Are we on track? | Goal ring, "we need $X a day", "books close in N days" | 16, 16a |
| 6 | Money | Do today | The compliance counters from 1.3 as plain tasks | 1.3 |
| 7 | Money in | Raised over time | Daily bars, running total line, goal line | 4, 16 |
| 8 | Money in | Donors | Number of donors, new against returning, average gift, typical gift | 5 to 7 |
| 9 | Money in | Gift sizes | Bars in the FEC's five size bands (see 1.2) | 10 |
| 10 | Money in | Where donations come from | Table by channel and link tag: raised, gifts, average, conversion where the processor supplies it | 12 |
| 11 | Money in | Monthly donors | Monthly income, active, joined and stopped this month | 9, 9a |
| 12 | Money in | Money on the way | Processor payouts expected, last sync time | 1 |
| 13 | Money out | Spending by category | Bars; against the budget when one exists | 3.3 |
| 14 | Money out | Ledger | Every payment and bill, search and filter, receipt photo, add and edit | |
| 15 | Money out | Bills to pay | Unpaid bills by due date | 1a |
| 16 | Donors | Who can still give | Donors with legal room left, and the maxed-out list | 13, 13a |
| 17 | Reports | Tie-out | Our ledger laid out as the report profile's summary lines (Form 3 Lines 6 to 27 first), with a drill-down per line | 2.1 |
| 18 | Reports | Deadlines | Next books-close date and next due date, and the list for the year | 2.5 |
| 19 | Reports | Export for the treasurer | Donations and spending for a period as CSV, with every field from 2.2 | 2.2 |
| 20 | Settings | Manual entry and opening balance | Cheques, cash, non-cash gifts, loans, the candidate's own money, starting cash | 1.0 |
| 21 | Settings | Report profile, limits, categories, goals | The settings named in 2.6 and 1.2 | |

**P1: the things that make it a finance director's tool**

| # | Screen | Widget | Shows | KPI |
|---|---|---|---|---|
| 22 | Budget | Budget planner | Category by week; planned, committed, paid, left; versions | 3.3 |
| 23 | Forecast | Cash to election day | Weekly grid and line chart, lowest week, three scenarios, commit-by dates | 3.4 |
| 24 | Call time | Today's list, person card, outcomes, session clock | See 5.2 | 15 |
| 25 | Call time | Promises board | Open promises by age, reminders, automatic matching | 14, 14a |
| 26 | Money in | Cost to raise $1 and return by channel | Needs expenses tagged to channels | 11, 12 |
| 27 | Donors | Loyalty | Retention, second-gift rate, lapsed donors list | 8, 8a |
| 28 | Money in | Monthly donors trend | Churn over time, recurring still to come | 9a to 9c |
| 29 | Money in | Event results | Per event: raised, cost, net, guests | |
| 30 | Money out | Payees | Spend per payee, the over-$200 flag, weak-description warning | 1.3 |
| 31 | Reports | Bank match-up | Import a bank CSV, match to the ledger, show what does not match | 1.2 |
| 32 | Public funds | Tracker | Three rings and the at-risk list (P0 if the candidate is in a programme) | 6.2 |
| 33 | Money | Weekly money note | A short plain-English summary sent to the candidate and team | |
| 34 | Donors | Where donors live | In-district share and a simple map | |
| 35 | Reports | Primary and general money | Separate balances where the profile requires it | 1.2 |
| 36 | Calendar link | Deadlines, call-time blocks, commit-by dates on Google Calendar | See 7.7 | |

**P2: later, or only if asked for**

| # | Widget | Note |
|---|---|---|
| 37 | Filing-file generation | The FEC publishes its schemas [VERIFIED] ([README](https://raw.githubusercontent.com/fecgov/fecfile-validate/main/README.md)). States each differ. Large and risky. |
| 38 | Bank feeds, bill pay, payroll import | Paid services. Outside the $100 a month budget. |
| 39 | Donor research and scoring | Legal limit to respect: the regulations refer to a ban on using contributor names copied from filed reports to solicit contributions, and let committees plant fake names to catch it [VERIFIED that the mechanism exists] ([11 CFR 104.3(e)](https://www.ecfr.gov/current/title-11/part-104)). The ban itself, 11 CFR 104.15, was not read. |
| 40 | Opponent and peer comparison | For federal races the public API has committee totals and reports [VERIFIED] ([api_setup.py](https://raw.githubusercontent.com/fecgov/openFEC/develop/webservices/api_setup.py)). State data is manual. |
| 41 | Ask-a-question over the ledger, anomaly alerts | Keep donor names out of AI prompts; send totals only. |
| 42 | Custom dashboards and a report builder | One good default beats a builder for this user. |
| 43 | Several committees, joint fundraising, wind-down and debt settlement | |

### 7.3 Default categories

**Money in**

| Our category | Plain label | Form 3 line |
|---|---|---|
| Individual, online | Online donations | 11(a) |
| Individual, cheque or cash | Cheques and cash | 11(a) |
| PAC or other committee | From PACs | 11(c) |
| Party committee | From the party | 11(b) |
| Candidate contribution | Your own money (gift) | 11(d) |
| Candidate loan | Your own money (loan) | 13(a) |
| Other loan | Other loans | 13(b) |
| In-kind | Gifts of goods or services | 11, by donor type |
| Transfer in | From your other committees | 12 |
| Vendor refund or rebate | Money back from vendors | 14 |
| Interest and other | Interest and other income | 15 |
| Public funds | Public funds | Depends on the programme |

Line numbers are from the FEC schema [VERIFIED] ([F3.json](https://raw.githubusercontent.com/fecgov/fecfile-validate/main/schema/F3.json)). A non-cash gift is entered on both sides of a federal report, as a receipt and as matching spending (see 2.1). Channel (email, text, DM flow, event, call time, mail) is a separate tag on a donation, not a category.

**Money out**

The FEC's optional expense category codes are [VERIFIED] ([label.utils.ts](https://raw.githubusercontent.com/fecgov/fecfile-web-app/develop/front-end/src/app/shared/utils/label.utils.ts), [disbursement schema](https://raw.githubusercontent.com/fecgov/fecfile-validate/main/schema/DISBURSEMENTS.json)):

| Code | FEC label |
|---|---|
| 001 | Administrative/Salary/Overhead Expenses |
| 002 | Travel Expenses, including travel reimbursement expenses |
| 003 | Solicitation and Fundraising Expenses |
| 004 | Advertising Expenses, including general public political advertising |
| 005 | Polling Expenses |
| 006 | Campaign Materials |
| 007 | Campaign Event Expenses |
| 008 | Transfers |
| 009 | Loan Repayments |
| 010 | Refunds of Contributions |
| 011 | Political Contributions |
| 012 | Donations |

Our default list, with a suggested mapping. The mapping is ours and the treasurer must be able to override it per expense:

| Our category | Examples | Voter contact? | Fundraising cost by default? | Suggested FEC code |
|---|---|---|---|---|
| Staff | Pay, payroll taxes, benefits, stipends | No | No | 001 |
| Consultants | General, media, mail, digital, field, fundraising, compliance | No | Only the fundraising consultant | 001, or 003 / 004 by type |
| Digital | Online ads, texting, email tools, website | Yes | Only ads and texts that ask for money | 004, or 003 |
| Direct mail | Design, printing, postage, lists | Yes | Only fundraising mail | 004 or 006, or 003 |
| Paid media | TV, radio, streaming, print, outdoor; production and placement | Yes | No | 004 |
| Field | Canvass, phones, voter file, literature, signs, election-day operation | Yes | No | 006 for printed items, otherwise 001 |
| Events | Rallies, town halls, venue, sound, food | No | No | 007 |
| Fundraising costs | Processor fees, fundraising events, call-time tools, donor database | No | Yes | 003 |
| Research and polling | Polls, opposition research, focus groups | No | No | 005 |
| Compliance, legal and accounting | Treasurer, compliance firm, lawyers, filing software | No | No | 001 |
| Office and admin | Rent, utilities, phones, supplies, software, insurance | No | No | 001 |
| Travel | Mileage, fares, lodging, meals on the road | No | No | 002 |
| Fees | Bank fees, filing fees, ballot access, permits | No | No | 001 |
| Gifts to other campaigns and groups | Other candidates, party dinners, dues, charity | No | No | 011, 012 or 008 |
| Loan repayments | To the candidate or a lender | No | No | 009 |
| Refunds to donors | | No | No | 010 |
| Reserve | Budget line only, never an expense | No | No | n/a |

Each category should carry two or three suggested purpose descriptions that pass the federal test, taken from the regulation's own list of acceptable wording: "salary", "media", "polling", "travel", "travel expense reimbursement", "phone banks", "catering costs", "dinner expenses", "party fees" [VERIFIED] ([11 CFR 104.3(b)(4)(i)(A)](https://www.ecfr.gov/current/title-11/part-104)). Block or warn on the wording the regulation rejects: "advance", "election day expenses", "other expenses", "expenses", "expense reimbursement", "miscellaneous", "outside services", "get-out-the-vote", "voter registration".

### 7.4 KPI formulas

Use the table in 1.1 as the specification. Implementation notes:

- Compute every KPI in SQL over the ledger, on demand, with no stored totals except per-report snapshots. SQLite handles a small campaign's whole history in milliseconds, and nothing can drift out of step.
- Take a frozen snapshot of the tie-out lines when a report is marked "filed". Later edits to that period then show up as "changed since filing", which is the prompt to amend.
- Every tile opens the list of transactions that make it up. A number nobody can drill into will not be trusted.
- Do not rely on a built-in median function in SQLite. Compute it with an ordered query or in Rust.
- Make "election cycle" a real record with a start date and an end date, and keep each donor's cycle-to-date total against it. The FEC's own filing code does exactly this: a user-entered cycle with office, type, year, start and end, a per-donor "election cycle to date" total, and an itemisation threshold constant of 200 [VERIFIED] ([election cycle model](https://raw.githubusercontent.com/fecgov/fecfile-web-api/develop/django-backend/fecfiler/election_cycles/models.py), [aggregation code](https://raw.githubusercontent.com/fecgov/fecfile-web-api/develop/django-backend/fecfiler/transactions/aggregation.py), [managers.py](https://raw.githubusercontent.com/fecgov/fecfile-web-api/develop/django-backend/fecfiler/transactions/managers.py)).

### 7.5 Reporting-period presets

| Preset | Start | End |
|---|---|---|
| Today | today | today |
| Last 7 days | today − 6 | today |
| Last 28 days | today − 27 | today |
| This month / last month | calendar month | |
| This quarter / last quarter | calendar quarter | |
| This year | 1 January | today |
| **This report** | The day after the last report's books closed | The day the next report's books close |
| **Last report** | The previous reporting period | |
| Since we launched | The campaign's first transaction | today |
| This election so far | The cycle start in the report profile | today |
| Primary | Launch | Primary day |
| General | The day after primary day | General election day |
| Final stretch | 19 days before election day | Election day |
| Custom | chosen | chosen |

Notes:

- "This report" and "Last report" come from the report profile's calendar, so they are right for a state race as well as a federal one.
- Federal quarter-end reports close on the last day of the quarter; pre-election reports close 20 days before the election; the post-general report closes 20 days after [VERIFIED] ([11 CFR 104.5(a)](https://www.ecfr.gov/current/title-11/part-104)).
- "Final stretch" starts the day after the pre-election books close, which is also when the federal 48-hour rule for large gifts begins [VERIFIED] ([11 CFR 104.5(f)](https://www.ecfr.gov/current/title-11/part-104)).
- "This election so far" for a federal race: the cycle starts the day after the previous general election [UNSURE: 11 CFR 100.3(b) not read; the Federal Register notice does show the per-election limit window running from the day after one general election to the day of the next] ([Federal Register](https://www.federalregister.gov/documents/2025/01/30/2025-01941/price-index-adjustments-for-contribution-and-expenditure-limitations-and-lobbyist-bundling)).
- Every preset offers "compare with the period before".

### 7.6 Plain-English labels

Show the plain label first. Show the finance term small beside it, so the candidate learns the word her treasurer uses.

| Finance term | Label on screen | One-line help |
|---|---|---|
| Cash on hand | Money in the bank | What the campaign has right now. |
| Available cash | Money free to spend | Money in the bank, minus bills we already owe. |
| Receipts | Money in | Everything that came in, from any source. |
| Disbursements | Money out | Everything the campaign paid. |
| Contributions | Donations | Money people gave. Loans and your own money are shown separately. |
| Gross raised | Raised | The full amount donors gave. This is the number on official reports. |
| Net of fees | You keep | Raised, minus what the payment company charges. |
| Refunds | Given back | Donations returned to donors. |
| Net contributions | Donations after refunds | |
| Operating expenditures | Campaign spending | What it costs to run the campaign. |
| Debts and obligations owed by the committee | Bills we still owe | Includes loans not yet repaid. |
| Burn rate | What we spend in a typical week | Average of the last four weeks. |
| Days of cash / runway | How long the money lasts | If nothing more came in. |
| Shortfall date | When we would run short | The first week the plan dips below our safety cushion. |
| Average gift | Average gift | |
| Median gift | Typical gift | Half of gifts are bigger, half are smaller. |
| New / returning donors | First-time donors / Gave before | |
| Donor retention | Donors who came back | |
| Recurring monthly revenue | Monthly donor income | What monthly donors give in a normal month. |
| Recurring churn | Monthly donors who stopped | |
| Small-dollar share | Share from small gifts ($200 or less) | |
| Itemised / unitemised | Donors listed by name / Small donors, lumped together | Reports name each donor once their total passes the legal threshold. |
| Aggregate | Total from this donor so far | |
| Contribution limit | The most one person may give | Set by law. It can differ by election. |
| Maxed out | Has given the most the law allows | |
| Remaining capacity | Can still give | |
| Excessive contribution | Over the limit: fix needed | We must move part of it or give it back by the date shown. |
| Redesignation / reattribution | Move to the next election / Move to the spouse | The treasurer arranges this with the donor. |
| Best efforts | Missing donor details | We must ask for their job and employer. |
| In-kind contribution | Gift of goods or services | No cash changes hands, but it is still reported as a donation. |
| Candidate loan | Your own money (loan) | The campaign can pay you back. |
| Ref code | Link tag | Tells us which message, post or flow a donation came from. |
| Cost to raise a dollar | What it costs to raise $1 | |
| Return on investment | What we got back per $1 spent | |
| Pledge | Promise | Promised but not yet received. Not counted as raised. |
| Call-time yield | Raised per hour on the phone | |
| Budget variance | Over or under plan | |
| Committed | Promised to a vendor | Ordered or signed, not yet paid. |
| Reporting period | This report | The dates the next official report covers. |
| Close of books | Books close | Donations after this date go on the next report. |
| Filing deadline | Report due | The treasurer must file by this date. |
| 48-hour notice | Big late gift: report within 2 days | |
| Election cycle to date | This election so far | |
| Qualifying contribution | Counts toward public funds | |
| Tie-out | Does it match the report? | |

### 7.7 Hooks into the schedule and Google Calendar

The Finance area should write these to the shared campaign calendar, each as an all-day or timed event that opens the right screen:

| Event | Source |
|---|---|
| Books close | Report profile calendar. For federal races, loadable from the FEC's public dates API, which also offers an ICS export [VERIFIED] ([dates.py](https://raw.githubusercontent.com/fecgov/openFEC/develop/webservices/resources/dates.py), [docs.py](https://raw.githubusercontent.com/fecgov/openFEC/develop/webservices/docs.py)). |
| Report due | Same. Remind the treasurer 7, 3 and 1 days ahead. |
| Big-late-gift window opens | 19 days before each election (federal rule; a profile setting elsewhere). |
| Call-time blocks | Set in the Call time screen. The event links to today's list. |
| Call backs | Created by the "call back at" outcome. |
| Fundraising events | With the goal and, afterwards, the result. |
| Commit-by dates | From the Forecast: the last day to order and pay for mail or ads. |
| Bills due and payroll | From Bills to pay. |
| Public-funds claim dates | From the programme settings. |

And read one thing back: hours actually spent in a call-time block against hours scheduled.

### 7.8 Tie-out and data checks to run automatically

| Check | Rule |
|---|---|
| Cash roll-forward | Opening cash of this report = closing cash of the last one (Line 23 = previous Line 27). |
| Cash equation | Line 27 = Line 23 + Line 24 − Line 26. |
| Bank match | Book cash = bank balance + deposits not yet cleared − cheques not yet cashed. |
| Cycle column | Each Column B figure = the sum of Column A for every report in the cycle. |
| Processor match | Paid donations in our ledger for a date range = the processor's paid-contributions export for the same range; same for refunds [REPORTED export types] ([Parsons ActBlue connector](https://raw.githubusercontent.com/move-coop/parsons/main/parsons/actblue/actblue.py)). |
| Payout match | Each processor payout = gross of the gifts in it − fees − refunds. |
| Donor totals | Each donor's "total so far" = the sum of their gifts in the cycle, net of refunds. |
| Unpaid bills | Open bills in the ledger = the debts figure on the report (Line 10). |
| Loans | Loans received − repayments − amounts forgiven = balance still owed. |
| After filing | For a federal committee, compare our snapshot with what the FEC's public API shows for the filed report [VERIFIED endpoint exists] ([api_setup.py](https://raw.githubusercontent.com/fecgov/openFEC/develop/webservices/api_setup.py)). |

### 7.9 Who sees what

| Role | Sees |
|---|---|
| Candidate | Money, Call time, Donors (names and totals), Public funds |
| Finance director, founders | Everything |
| Treasurer | Everything, plus the only role that can mark a report as filed |
| Staffer | Money out (add expenses, upload receipts), totals on Money; no donor list unless granted |
| Invited teammate | Read-only Money screen with totals only |

Donor names, addresses, employers and giving history are sensitive. Keep them out of notifications, out of shared links, and out of any AI prompt.

### 7.10 Cost

All KPIs are plain SQL and cost nothing to run. The only AI use suggested for version 1 is the weekly plain-English money note, written from a dozen totals. That is a few cents a week and leaves the hosting and AI budget of about $100 a month almost untouched.

---

## Open questions

**Decisions only the founders or the campaign can make**

1. Which office, in which state, in which year? This fixes the report form, the calendar, the limits and whether Form 3 applies at all.
2. Is the candidate in, or planning to join, a public financing programme? If yes the tracker moves to P0 and the programme's current handbook is needed.
3. Who is the treasurer, and what do they file with? That decides the export format in widget 19.
4. Does the campaign use core ActBlue (3.95%) or Raise by ActBlue (3.5%)? Do the CSV API and webhooks exist on Raise?
5. Is there candidate money, a loan, or both primary and general money in play? That decides how early the separate balances are needed.
6. Does the founders' fundraiser agree with the call-time practice in 5.1 and the outcome list?
7. Is there an existing budget template from a consultant? Use it for the default categories and shares instead of the starter template in 3.2.

**Facts not confirmed this session**

8. The federal per-election limit for 2027 to 2028. Check the FEC's contribution-limits page and the Federal Register in January to March 2027.
9. Whether processor fees are reported as spending with the gift reported gross. Sources to read: the FEC Campaign Guide for Congressional Candidates and Committees, and 11 CFR 102.8 and 110.6. (The date question is settled for federal conduit gifts: see 1.0.)
10. Regulation sections cited from memory and not read: 11 CFR 100.3 (election cycle), 102.8(d) (payment processors), 102.9(e) (primary and general money), 104.11 (reporting debts), 104.15 (use of contributor information), 110.1 (per-election limits, whether non-cash gifts count toward them, re-assigning gifts), 110.4 (cash and anonymous gifts).
11. The Form 3 summary-line mapping 6(b) from 20(d), and the cash lines 23 to 27 as printed. Read the Form 3 instructions.
12. Every state and local detail in 2.6, and every programme figure in 6.4.
13. Whether the FEC's web version of FECfile is open to candidate committees.
14. Whether ActBlue exposes a stable donor identifier, and whether its webhook or CSV carries the fee per gift.
15. The dashboards of ISPolitical, Aristotle, Quorum, Givebutter, Anedot, WinRed, Crowdskout and Trail Blazer, and independent user reviews of every tool in section 4.
16. An authoritative source for budget shares on small races. Only blogs were found.
17. Rules on texting donors and on recording calls. Not researched; needed before the call-time follow-up templates ship.

**To finish this research**, allow these hosts for page fetching and re-run: fec.gov, ecfr.gov, help.actblue.com, support.actblue.com, secure.actblue.com, ngpvan.com, help.numero.ai, calltime.ai, ispolitical.com, the candidate's state election agency, and the public financing programme's site.

---

## Sources

**Read in full this session**

| Source | Used for |
|---|---|
| [11 CFR Part 103](https://www.ecfr.gov/current/title-11/part-103), section 103.3 (eCFR version dated 2026-03-23, via Legal Data Hunter) | Deposit, refund and re-assignment deadlines; petty cash; processor wording |
| [11 CFR Part 104](https://www.ecfr.gov/current/title-11/part-104), sections 104.3, 104.5, 104.7 (same version) | Report contents, thresholds, purpose descriptions, filing calendar, 48-hour notices, follow-up for missing donor details |
| [Federal Register, 2025-01-30, FEC Notice 2025-01](https://www.federalregister.gov/documents/2025/01/30/2025-01941/price-index-adjustments-for-contribution-and-expenditure-limitations-and-lobbyist-bundling) | $3,500 limit and its dates |
| [Federal Register, 2026-03-03, FEC Notice 2026-01](https://www.federalregister.gov/documents/2026/03/03/2026-04137/price-index-adjustments-for-contribution-and-expenditure-limitations-and-lobbyist-bundling) | Confirmed that the 2026 notice adjusted party spending limits and the bundling threshold only, not the individual limit |
| [fecfile-validate F3.json](https://raw.githubusercontent.com/fecgov/fecfile-validate/main/schema/F3.json) | Every Form 3 line and which column it is in |
| [fecfile-validate INDIVIDUAL_RECEIPT.json](https://raw.githubusercontent.com/fecgov/fecfile-validate/main/schema/INDIVIDUAL_RECEIPT.json) | Donation fields, employer rule, election code |
| [fecfile-validate DISBURSEMENTS.json](https://raw.githubusercontent.com/fecgov/fecfile-validate/main/schema/DISBURSEMENTS.json) | Expense fields, category codes |
| [fecfile-validate README](https://raw.githubusercontent.com/fecgov/fecfile-validate/main/README.md), [fecfile-web-app README](https://raw.githubusercontent.com/fecgov/fecfile-web-app/develop/README.md) | The FEC's web filing project |
| [fecfile-web-app form-3.model.ts](https://raw.githubusercontent.com/fecgov/fecfile-web-app/develop/front-end/src/app/shared/models/reports/form-3.model.ts), [label.utils.ts](https://raw.githubusercontent.com/fecgov/fecfile-web-app/develop/front-end/src/app/shared/utils/label.utils.ts), [schb-transaction.model.ts](https://raw.githubusercontent.com/fecgov/fecfile-web-app/develop/front-end/src/app/shared/models/schb-transaction.model.ts) | Period, year and cycle columns; category code labels; card, reimbursement and payroll shapes |
| [fec-cms constants.py](https://raw.githubusercontent.com/fecgov/fec-cms/develop/fec/data/constants.py) | Cross-check of Form 3 line labels |
| [openFEC docs.py](https://raw.githubusercontent.com/fecgov/openFEC/develop/webservices/docs.py), [api_setup.py](https://raw.githubusercontent.com/fecgov/openFEC/develop/webservices/api_setup.py), [dates.py](https://raw.githubusercontent.com/fecgov/openFEC/develop/webservices/resources/dates.py) | Size bands, report-type codes, dates and calendar endpoints |

**Search summaries only (the page was not opened)**

| Source | Used for |
|---|---|
| [FEC Form 3 instructions](https://www.fec.gov/resources/cms-content/documents/policy-guidance/fecfrm3i.pdf) | Lines 6(a), 8, 27 |
| [FEC 2026 quarterly filers](https://www.fec.gov/help-candidates-and-committees/dates-and-deadlines/2026-reporting-dates/2026-quarterly-filers/), [Year-End notice 2026](https://www.fec.gov/help-candidates-and-committees/dates-and-deadlines/2026-reporting-dates/year-end-report-notice-congressional-committees-2026), [dates and deadlines](https://www.fec.gov/help-candidates-and-committees/dates-and-deadlines/), [October Quarterly 2026 webinar](https://www.fec.gov/resources/cms-content/documents/2026_Q3_Candidate_Reporting_PB1X0ep.pdf) | 2026 and 2027 dates |
| [ActBlue pricing](https://www.actblue.com/pricing/) | Fees |
| ActBlue help: [Overview tab](https://help.actblue.com/hc/en-us/articles/16870065067031-understanding-your-overview-tab), [dashboard](https://help.actblue.com/hc/en-us/articles/16870066785687-getting-to-know-your-actblue-fundraising-dashboard), [downloads](https://help.actblue.com/hc/en-us/articles/16870104426135-How-do-I-download-my-fundraising-data), [recurring](https://help.actblue.com/hc/en-us/articles/16870066688407-how-can-i-download-recurring-data), [report builder](https://help.actblue.com/hc/en-us/articles/16870091011735-how-do-i-build-a-custom-report), [ref codes](https://help.actblue.com/hc/en-us/articles/16870087678615-Refcodes), [evaluating forms](https://help.actblue.com/hc/en-us/articles/16870066833687-Sending-Evaluating-Contribution-Forms), [Raise](https://help.actblue.com/hc/en-us/articles/32249626175127-Contributions-Data-and-Compliance-Raise-by-ActBlue) | Dashboard contents |
| NGP VAN: [NGP 8 snapshot](https://www.ngpvan.com/blog/ngp8-2020-snapshot/), [PAC software](https://www.ngpvan.com/blog/what-is-pac-management-software/), [fundraising](https://www.ngpvan.com/data-visualization/), [events](https://www.ngpvan.com/event-management/) | Dashboard contents |
| Numero: [site](https://www.numero.ai/), [key terms](https://help.numero.ai/article/321-numero-key-terms), [post-call-time review](https://help.numero.ai/article/160-how-can-i-view-and-filter-my-call-time-results-post-call-time), [exports](https://help.numero.ai/article/205-top-3-recommended-exports), [dashboard insights](https://help.numero.ai/article/232-dashboard-insights-to-act-on-now), [call-time best practices](https://www.numero.ai/blog/best-practices-for-call-time/), [app listing](https://apps.apple.com/us/app/numero-calltime/id1545066954) | Call-time features and metrics |
| CallTime.AI: [pricing](https://www.calltime.ai/pricing), [AI Campaign Stack listing](https://aicampaignstack.org/tools/calltime) | Features |
| Campaign Deputy: [landing page](https://www.campaigndeputy.com/lp/ngp-van-alternative-1/), [app listing](https://apps.apple.com/us/app/campaign-deputy/id6503261695), [judicial call-time page](https://www.campaigndeputy.com/best-call-time-software-for-judicial-candidates/), [mayoral budget page](https://www.campaigndeputy.com/how-to-set-a-fundraising-budget-for-a-mayoral-campaign/) | Features, vendor claims |
| [Sutton & Smart comparison](https://suttonsmart.com/political-consulting/call-time-manager-software-ngp-van-vs-numero-vs-calltime-ai/) | Remarks on call-time tools |
| Budget blogs: [Levi Asher](https://leviasher.substack.com/p/how-to-budget-a-100k-campaign), [Aristotle](https://www.aristotle.com/blog/2014/10/budgeting-your-campaign-the-right-way-building-a-business-to-go-out-of-business/), [DemCAMP slides](https://www.slideshare.net/LisaAWalker/demcamp-political-campaign-fundraising-and-budgeting), [Léo Operations](https://leooperations.com/guides/political-campaign-budget/), [The Political Group](https://www.thepoliticalgroup.com/news/how-to-build-a-political-campaign-budget-line-items-by-office-level-2026-guide), [SMG Company](https://www.smgcompanyllc.com/post/strategic-political-campaign-budgeting-examples-and-allocation-models-for-2026), [Polapp](https://polapp.co/blog/budget-for-political-campaigns/) | Budget shares and method |

**Secondary sources read in full**

| Source | Used for |
|---|---|
| [Parsons ActBlue connector](https://raw.githubusercontent.com/move-coop/parsons/main/parsons/actblue/actblue.py) | ActBlue CSV API report types |
| California Civic Data Coalition: [forms.csv](https://raw.githubusercontent.com/california-civic-data-coalition/django-calaccess-raw-data/master/calaccess_raw/annotations/forms.csv), [sections.csv](https://raw.githubusercontent.com/california-civic-data-coalition/django-calaccess-raw-data/master/calaccess_raw/annotations/sections.csv) | Layout of California Form 460 |

