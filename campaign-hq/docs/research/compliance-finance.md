# Campaign finance compliance: research for a Campaign HQ compliance module

Research notes dated 2026-12-21. This is product research, not legal advice. A campaign's treasurer and a
compliance professional or election lawyer must review anything here before the campaign relies on it, and the
rules change (inflation adjustments every odd year, court decisions, new state laws).

Companion file: [compliance.md](compliance.md) covers DM automation, bot disclosure, Meta's messaging policy and
donor-data privacy. This file covers money: limits, sources, reporting, filing formats and disclaimers.

## How to read this file

| Tag | Meaning |
|---|---|
| **[VERIFIED]** | Read in full this session on the publisher's own site (fec.gov) or in the FEC's own published code (github.com/fecgov, via raw.githubusercontent.com). |
| **[REPORTED]** | Seen only in a search-result summary, even when the result was an official page. Not read in full. |
| **[UNSURE]** | From the researcher's memory or our own inference. Check before building on it. |

**What could not be reached.** Only www.fec.gov and raw.githubusercontent.com were reachable. These were blocked by
the session's network rules: ecfr.gov, law.cornell.edu, govinfo.gov, fcc.gov, api.open.fec.gov, efilingapps.fec.gov,
fecfile.fec.gov, docquery.fec.gov, fecgov.github.io, elec.nj.gov, elections.ny.gov, pcfb.ny.gov, nyccfb.info,
portal.ct.gov / seec.ct.gov. So the regulation text (11 CFR) is cited through the FEC's own explanatory pages and its
2021 Campaign Guide, every state figure is [REPORTED], and the TCPA section is [REPORTED]. "Open questions" at the
end lists exactly what to check.

## Summary

1. **Federal limits 2025-2026** (FEC chart, [VERIFIED]): individual to candidate **$3,500 per election**; another
   candidate's committee **$2,000**; multicandidate PAC **$5,000**; non-multicandidate PAC **$3,500**; state/local
   party **$5,000 combined**; national party **$5,000**. Primary, general, runoff and special are separate elections.
   Individual and non-multicandidate figures are "indexed for inflation in odd-numbered years"; the **2027-2028 figures
   were not on fec.gov on 2026-12-21**. Keep limits as dated, editable presets (the current `finance.limits` design).
2. **Itemize over $200 per election cycle** for a candidate committee (the House cycle running now is 11/4/2026 to
   11/7/2028) [VERIFIED]. Campaign HQ already uses `cycle_start = 2026-11-04` and a $200 line; that matches.
3. **Best efforts** = the request with the exact-style statement in the solicitation, plus one follow-up within 30
   days of receipt that "may not include an additional solicitation" [VERIFIED]. Campaign HQ can draft these.
4. **Prohibited sources**: corporations (including nonprofits, professional corporations, corporate-taxed LLCs),
   union treasuries, national banks, federal contractors, foreign nationals, contributions in the name of another;
   cash over $100 per source; anonymous cash over $50 [VERIFIED].
5. **Fix an excessive gift within 60 days** of receipt (refund, redesignation or reattribution); presumptive
   redesignation/reattribution needs written notice within 60 days with a refund offer [VERIFIED]. Deposit within
   10 days; questionable gifts: seek evidence of legality within 30 days [VERIFIED].
6. **ActBlue gifts are earmarked contributions**: the original donor goes on Schedule A line 11(a)(i) with ActBlue as
   the conduit memo; the date of receipt is when the donor gave to the conduit; the conduit must forward within 10
   days [VERIFIED].
7. **The $250,000 candidate-loan repayment limit is gone**: struck down in *FEC v. Ted Cruz for Senate* (May 16, 2022);
   the FEC deleted 11 CFR 116.11/116.12 [VERIFIED]. Candidate loans are still itemized at any amount and carried on
   Schedule C until repaid.
8. **Reports for House/Senate committees are quarterly** (Apr 15, Jul 15, Oct 15, Jan 31 year-end) plus pre-election
   (12 days before, books close day 20) and post-general (30 days after, books close day 20). Monthly is not an option
   for House/Senate committees. **48-hour notices** (Form 6) for gifts of $1,000+ received from day 20 to 48 hours
   before an election [VERIFIED].
9. **Electronic filing is mandatory over $50,000** a year; filings must be **validated** and **uploaded** (not
   emailed) by 11:59 p.m. ET, in the current format version (FECFile 8.5.1.0 for the 2026 post-general) [VERIFIED].
   Any software that produces a properly formatted file may be used; the FEC "does not officially endorse or
   approve" software [VERIFIED].
10. **A .fec file is a CRLF-separated text file of records whose fields are separated by the ASCII FS character
    (0x1C)**, starting with an `HDR` record [VERIFIED from the FEC's own FECfile Online code]. The field layout per
    form is published as JSON Schema in `fecgov/fecfile-validate` [VERIFIED]. Campaign HQ can produce a draft Form 3
    file; the treasurer validates and submits it with their own credentials.
11. **Only the treasurer or assistant treasurer can create the e-filing password** [VERIFIED]. Campaign HQ should
    never hold it or submit on its own.
12. **"Paid for by"** is required on all public communications, committee websites, internet ads placed for a fee,
    and email over 500 substantially similar messages; plus the best-efforts statement on solicitations [VERIFIED].
    Texts: [UNSURE], default ON.
13. **The FEC has no quorum** (its own pages say guidance will be updated "once the Commission regains a quorum")
    [VERIFIED], and the Supreme Court struck down party coordinated expenditure limits on June 30, 2026 [VERIFIED].
    Expect stale guidance in places.
14. **States differ a lot.** New Jersey: $5,500 per election to non-gubernatorial candidates (2025-2026), rising to
    about $5,800 in 2027, $200 reporting threshold. New York State: $5,000 Senate / $3,000 Assembly per election
    (2026), itemize over $99. Connecticut: $1,000 State Senate / $250 State Representative per election; Citizens'
    Election Program qualifying gifts capped at $340 in 2026. All [REPORTED].
15. **Recommended scope**: Campaign HQ checks, warns, drafts and previews; the treasurer decides, signs and files.

---

## Part 1. Federal (FEC) campaigns

Applies to House, Senate (and presidential) candidate committees. Main sources:
[FEC contribution limits](https://www.fec.gov/help-candidates-and-committees/candidate-taking-receipts/contribution-limits/),
[FEC Campaign Guide for Congressional Candidates and Committees, Oct 2021 (PDF)](https://www.fec.gov/resources/cms-content/documents/candgui.pdf)
(older than some rules below; used only where it agrees with current pages).

### 1.1 Contribution limits, 2025-2026 [VERIFIED]

From the [FEC limits chart](https://www.fec.gov/help-candidates-and-committees/candidate-taking-receipts/contribution-limits/):

| Donor | To a candidate committee |
|---|---|
| Individual | **$3,500\* per election** |
| Candidate committee | $2,000 per election |
| PAC, multicandidate | $5,000 per election |
| PAC, non-multicandidate | $3,500\* per election |
| Party committee, state/district/local | $5,000 per election (combined) |
| Party committee, national | $5,000 per election (plus up to $62,000 combined with its Senatorial committee per campaign to each Senate candidate) |
| The candidate's own funds | No limit (["Using personal funds"](https://www.fec.gov/help-candidates-and-committees/candidate-taking-receipts/using-personal-funds-candidate/)) |

\* "Indexed for inflation in odd-numbered years." The page shows only "Contribution limits for 2025-2026 federal
elections" on 2026-12-21; **the 2027-2028 figures are not yet published** [VERIFIED absence]. Campaign HQ's federal
preset already marks the 2027-2028 row as an unsure placeholder; keep it that way until the FEC posts the new chart.

How limits work (same page) [VERIFIED]:
- **Each election is separate**: "A primary, general, runoff and special election are each considered a separate
  election with a separate limit." A party convention counts as an election only if it can pick the nominee under
  state law (the page names **Connecticut**, Utah and Virginia).
- **Unopposed / no election held** still gets a limit; the would-be election date counts.
- **Primary losers have no general limit**: general-election money taken before the primary must be refunded,
  redesignated or reattributed **within 60 days of the primary** (or of withdrawing), and "may not be used to repay
  primary election debt". The FEC says committees "should ensure they have enough cash on hand to make those refunds".
  Campaigns "must adopt an accounting system to distinguish" primary from general money.
- **Designation**: designated gifts count toward the named election; undesignated gifts count toward the candidate's
  **next** election (determined by the date the gift is *made*). Keep copies of written designations for three years.
- **Dates**: an electronic contribution is *made* when the contributor authorizes it, and *received* (the reporting
  date) when the committee obtains the authorization; keep a record tying it to its deposit (e.g. a batch number). A
  mailed gift is made on the postmark; an in-kind on the day goods/services are provided.
- **Family members** are ordinary individuals: "a candidate's parent or spouse may not contribute more than the
  individual contribution limit per election" ([personal funds page](https://www.fec.gov/help-candidates-and-committees/candidate-taking-receipts/using-personal-funds-candidate/)).
- **Joint gifts** (one check, two signers) are split as the signers say, otherwise equally ([types of contributions](https://www.fec.gov/help-candidates-and-committees/candidate-taking-receipts/types-contributions/)).
- **Partnerships** count against the partnership's limit and proportionately against each partner's
  ([who can contribute](https://www.fec.gov/help-candidates-and-committees/candidate-taking-receipts/who-can-and-cant-contribute/)).
- **Fundraiser tickets and merchandise**: the whole price is a contribution ($100 dinner = $100 contribution)
  ([types](https://www.fec.gov/help-candidates-and-committees/candidate-taking-receipts/types-contributions/)).

### 1.2 Aggregation and the $200 itemization line [VERIFIED]

- A candidate committee itemizes an individual on Schedule A (line 11(a)(i)) when a gift "exceeds $200 or aggregates
  over $200 when added to other contributions received from the same source during the **election cycle**"
  ([individual contributions](https://www.fec.gov/help-candidates-and-committees/filing-reports/individual-contributions/)).
  Disclosed: name, mailing address, employer, occupation, election designation, date of receipt, amount and
  cycle-to-date aggregate.
- The election cycle "begins the day after the previous general election ... and ends on the date of the general
  election". House 2028 cycle: **11/4/2026 - 11/7/2028**; Senate 2028: 11/9/2022 - 11/7/2028; Senate 2030: 11/6/2024 -
  11/5/2030 ([election cycle and aggregation](https://www.fec.gov/help-candidates-and-committees/filing-reports/election-cycle-aggregation/)).
  Note: PACs and parties aggregate by **calendar year**, not cycle ([best efforts page](https://www.fec.gov/help-candidates-and-committees/best-efforts-document-receipts/)).
- Disbursements are itemized on Schedule B (line 17) when one payment exceeds $200 or payments to the same payee
  aggregate over $200 in the cycle ([operating expenditures](https://www.fec.gov/help-candidates-and-committees/filing-reports/operating-expenditures/)).
- **Candidate loans are itemized regardless of amount** ([candidate loans](https://www.fec.gov/help-candidates-and-committees/filing-reports/candidate-personal-funds-loans/)).

Campaign HQ check: `FinSettings.cycle_start` should be derived from the office (House vs Senate cycle), not fixed at
2026-11-04, for Senate campaigns [our inference].

### 1.3 Best efforts for employer and occupation [VERIFIED]

From [Best efforts to document receipts](https://www.fec.gov/help-candidates-and-committees/best-efforts-document-receipts/):

- **In the solicitation**: an "accurate and clear statement of the law's requirements". Acceptable wording for a
  candidate committee:
  > "Federal law requires us to use our best efforts to collect and report the name, mailing address, occupation and
  > name of employer of individuals whose contributions exceed $200 in an election cycle."

  or "To comply with Federal law, we must use our best efforts to obtain, maintain and submit the name, mailing
  address, occupation and name of employer of individuals whose contributions exceed $200 per election cycle."
  (PACs/parties say "calendar year".)
- **Clear and conspicuous**: not if it is "printed in smaller type than the solicitation and response materials",
  "difficult to read", or "placed where it can be easily overlooked". On response materials, the notice and request
  go on those materials.
- **Follow-up**: "at least one request ... after the contribution is received", for solicited or unsolicited gifts
  over the threshold. "The request must be made **within 30 days of receipt**; it **may not include an additional
  solicitation or material on any other subject, but it may thank the contributor**." It may be oral or written,
  including email; mailed requests need a **pre-addressed return envelope**; phone requests "must be documented in a
  memorandum"; keep records of follow-ups. The follow-up must repeat the clear and conspicuous statement of the law.
- **Use what you already have**: if the donor doesn't answer but the committee's own records or prior reports in the
  same cycle have the information, it "must use that information".
- **Late answers**: amend the original report or file a memo Schedule A with the next report, cross-referencing the
  earlier report (current two-year cycle only).

Campaign HQ: the follow-up is a good automatic *draft* (email or letter template with the statement, a thank-you and
nothing else: no donate button, no event plug). The send should be a person's click, and the log of sending is the
record the FEC asks for.

### 1.4 Prohibited sources and amounts [VERIFIED]

From [Who can and can't contribute](https://www.fec.gov/help-candidates-and-committees/candidate-taking-receipts/who-can-and-cant-contribute/),
[Federal government contractors](https://www.fec.gov/help-candidates-and-committees/federal-government-contractors/),
[Foreign nationals](https://www.fec.gov/help-candidates-and-committees/foreign-nationals/) and the limits page:

| Prohibited | Notes |
|---|---|
| Corporations | Includes nonprofit corporations, trade associations, incorporated membership groups and co-ops, **professional corporations** (law/medical PCs), and LLCs taxed as corporations or publicly traded. A "mom and pop" store's business account can't give. Corporate SSFs (PACs) are fine. |
| Labor organizations' treasuries | Their SSFs (PACs) are fine. |
| National banks, federally chartered corporations | Barred in any election, federal, state or local. |
| Federal government contractors | Partnerships/LLCs with federal contracts, and individuals/sole proprietors under federal contract (business *and* personal funds). From RFP or start of negotiations until performance ends. Spouses and employees may give personal funds. Applies to federal elections only. |
| Foreign nationals | Barred in "any federal, state or local election", including soliciting. Partnerships/LLCs can't attribute any share to a foreign-national partner. Green-card holders are not foreign nationals [UNSURE, from memory of 52 U.S.C. 30121(b); the FEC page was read in the companion file]. |
| Contributions in the name of another | Straw donors, employer reimbursements, giving money to a maxed-out donor's friend to give. |
| Cash over $100 | "may not accept more than $100 in cash from a particular source" per campaign. |
| Anonymous cash over $50 | Excess "must be promptly disposed of" for a non-federal purpose. |

Also: minors may give if the decision and the money are their own; testamentary trusts allowed; LLCs taxed as
partnerships follow partnership rules.

Questionable gifts ([Handling questionable contributions](https://www.fec.gov/help-candidates-and-committees/candidate-taking-receipts/questionable-contributions/)):
within **10 days** return it or deposit it; if deposited, don't spend it (keep enough cash or a separate account), keep
a written note of why it may be prohibited and include it when reporting; within **30 days** request evidence of
legality and either confirm or refund. Prohibited money discovered later is refunded or disgorged (U.S. Treasury via
pay.gov) **within 30 days of discovery**.

### 1.5 Excessive gifts: refund, redesignate, reattribute (60 days) [VERIFIED]

From [Remedying an excessive contribution](https://www.fec.gov/help-candidates-and-committees/candidate-taking-receipts/remedying-excessive-contribution/):

1. Deposit within 10 days of the treasurer's receipt (or return it).
2. Decide whether it's excessive; the FEC "encourages" doing so within 30 days.
3. Don't spend it; keep enough to refund. Keep a written note of why it may be excessive and report it.
4. Ask the donor for a **written, signed** redesignation (to another election) or reattribution (to a joint account
   holder, signed by all), and say they may have a refund instead. Electronic redesignations are allowed with
   "sufficient degree of assurance of the contributor's identity and intent" (76 Fed. Reg. 16233, 2011).
5. **Within 60 days of receipt**, either the signed statement arrives or the excess is refunded.
6. Keep proof of the date (postmarked envelope, date-stamped statement, or the donor-dated statement) for three years.

**Presumptive (no signature needed)**, with written notice to the donor **within 60 days** and a refund offer:
- **Redesignation** of an excessive, undesignated individual (or non-multicandidate PAC) gift *made before the
  primary* to the general, if that doesn't break another limit; or of the excess of an undesignated post-primary gift
  to the primary if primary net debts cover it. Same cycle only; never for a written designation; never for a
  multicandidate PAC.
- **Reattribution** of the excess on a check imprinted with two names but signed by one.

Reporting: same-period fixes are memo entries under the original line 11(a)(i); cross-period fixes add a memo of the
original plus memos of the change ([Redesignating and reattributing](https://www.fec.gov/help-candidates-and-committees/filing-reports/redesignating-and-reattributing-contributions/)).
The .fec schema has a `reattribution_redesignation_tag` on Schedule A ([SchA.json](https://raw.githubusercontent.com/fecgov/fecfile-validate/main/schema/SchA.json)).

### 1.6 Earmarked gifts through conduits (ActBlue) [VERIFIED]

- An earmarked contribution is one the donor directs "to a clearly identified candidate ... through an intermediary or
  conduit" ([types](https://www.fec.gov/help-candidates-and-committees/candidate-taking-receipts/types-contributions/)).
- **Reporting**: the original donor on Schedule A line 11(a)(i) (itemized if over $200 in the cycle), **date of receipt
  = the date they gave to the conduit**; the conduit as a memo item with the date it passed the money on, and the memo
  "total earmarked through conduit: limit not affected"
  ([contributions received through conduits](https://www.fec.gov/help-candidates-and-committees/filing-reports/contributions-received-through-conduits/)).
  The .fec Schedule A has `conduit_name` and conduit address fields.
- **Forwarding**: the conduit must forward an earmarked gift and its transmittal report **within 10 days**; for gifts
  over $50 the report gives name, address, date and amount, over $200 also occupation and employer, and the election
  designation if any (Campaign Guide, Appendix A, citing 11 CFR 102.8 and 110.6; [PDF](https://www.fec.gov/resources/cms-content/documents/candgui.pdf), p. 144-145). The Guide cites AO 2014-13 (ActBlue) on direction or control.
- **48-hour notices**: for gifts through a conduit, file notices for the original contributions, not the conduit
  ([reporting 48-hour notices](https://www.fec.gov/help-candidates-and-committees/filing-reports/reporting-48-hour-notices/)).
- An earmarked contribution "is considered made during the election cycle in which the contribution is actually made"
  (limits page).

Campaign HQ: the ActBlue mirror already gives donor-level rows. The ledger must report ActBlue gifts at the **gross**
amount with the donor's authorization date as the receipt date, and ActBlue's fee as a disbursement (Campaign HQ's
`fees_as_spending` default matches) [our inference on fee treatment; confirm with treasurer].

### 1.7 In-kind contributions [VERIFIED]

- Goods or services free or below the usual charge, someone paying a campaign bill, or a coordinated expenditure are
  in-kind contributions; valued at "the usual and normal charge" and counted against the limit like money
  ([types](https://www.fec.gov/help-candidates-and-committees/candidate-taking-receipts/types-contributions/)).
  Received on the day provided. Volunteer services (unpaid by anyone) are not contributions.
- A person paying a campaign expense from personal funds or credit is making an in-kind contribution until reimbursed
  ([advances](https://www.fec.gov/help-candidates-and-committees/handling-loans-debts-and-advances/advances-individuals/)).
- Reported as a receipt (Schedule A) and an equal memo-matched operating expenditure, so cash on hand is unchanged
  [UNSURE about exact line mechanics; see [in-kind reporting](https://www.fec.gov/help-candidates-and-committees/filing-reports/in-kind-contributions/), fetched but not read in detail].

### 1.8 Candidate loans [VERIFIED]

- Candidate loans and contributions from personal funds are unlimited but reported; a loan is itemized on Schedule A
  line 13(a) at any amount and carried on **Schedule C every report until paid**, showing terms, payments and balance;
  write "none" rather than leaving due date / interest blank
  ([candidate loans](https://www.fec.gov/help-candidates-and-committees/filing-reports/candidate-personal-funds-loans/)).
- Money given or lent *to the candidate* by anyone "for the purpose of influencing" the election isn't personal funds;
  it's that person's contribution, subject to limits. Bank loans used for the campaign are from the bank
  ([personal loans](https://www.fec.gov/help-candidates-and-committees/handling-loans-debts-and-advances/personal-loans-candidate/)).
- Forgiving a loan requires a signed statement (Form 99 PDF attachment for e-filers) (same page).
- **The $250,000 rule is dead.** The Supreme Court affirmed on May 16, 2022 that BCRA section 304 (52 U.S.C. 30116(j)),
  which limited repaying over $250,000 of candidate loans from post-election contributions, is unconstitutional
  ([case page](https://www.fec.gov/legal-resources/court-cases/ted-cruz-for-senate-et-al-v-fec/)); the FEC removed
  11 CFR 110.1(b)(3)(ii)(C), 116.11 and 116.12 by interim final rule (REG 2022-03, effective about Nov 30, 2022)
  ([FEC update](https://www.fec.gov/updates/reg-2022-03-interim-final-rule-on-repayment-of-candidate-loans/)).
  Campaign HQ should not implement a $250k block. Note the FEC's loans page still links 116.11/116.12 as citations;
  that page is stale.
- Other people's loans are contributions to the extent unpaid; "a loan exceeding the limit is unlawful even if it is
  repaid in full" ([loans, debts and advances](https://www.fec.gov/help-candidates-and-committees/handling-loans-debts-and-advances/)).

### 1.9 Disbursement purposes and categories [VERIFIED except codes]

- Every itemized disbursement needs a "brief but specific" purpose; test: could an outsider "easily discern why the
  disbursement was made by reading the name of the recipient and the purpose"
  ([purposes of disbursement](https://www.fec.gov/help-candidates-and-committees/purposes-disbursement/), list revised 8/21/2018).
- **Inadequate** (examples): Admin., Campaign Expense, Consulting, Expenses, Fees, Field, GOTV, Miscellaneous, Operating
  Expenses, Outreach, Payment, Professional Services, Reimbursement, Services Rendered, Technology, Voter Contact;
  some only when paid **to an individual** (Fundraising, Office Supplies, Event Supplies, Utilities).
- **Adequate** (examples): Accounting Services, Advertising - Radio/TV/Print, Airfare, Bank Fee, Catering, Canvassing,
  Compliance/Reporting/Filing Services, Credit Card Fee/Merchant Fee, Database Services, Direct Mail Services, Food
  and/or Beverage, Graphic Design, Legal Fees, Lodging, Mileage, Polling, Postage, Printing, Rent, Salary, Software,
  Survey Research, Telephone Service, Travel/Transportation.
- Reimbursements to staff and credit-card payments may require memo entries naming the original vendors
  ([operating expenditures](https://www.fec.gov/help-candidates-and-committees/filing-reports/operating-expenditures/)).
- The .fec Schedule B also has a `category_code`: "001, 002, ... 012" for non-presidential committees, "101-107"
  presidential ([SchB.json](https://raw.githubusercontent.com/fecgov/fecfile-validate/main/schema/SchB.json)) [VERIFIED].
  The names of the codes (001 Administrative/Salary/Overhead, 002 Travel, 003 Solicitation and Fundraising, 004
  Advertising, 005 Polling, 006 Campaign Materials, 007 Campaign Event Expenses, 008 Transfers, 009 Loan Repayments,
  010 Refunds of Contributions, 011 Political Contributions, 012 Donations) are [UNSURE, from memory]; check the FEC
  format spreadsheet in the vendor pack.

Campaign HQ: keep the ledger's plain-language categories, but map each to (a) an FEC-adequate purpose phrase and
(b) a category code, and flag any free-text purpose that matches the inadequate list.

### 1.10 Reports and deadlines [VERIFIED]

House and Senate committees file **Form 3**:

| Report | Covers | Due |
|---|---|---|
| April Quarterly | Jan 1 - Mar 31 | Apr 15 |
| July Quarterly | Apr 1 - Jun 30 | Jul 15 |
| October Quarterly | Jul 1 - Sep 30 | Oct 15 |
| Year-End | Oct 1 (or close of last report) - Dec 31 | Jan 31 |
| Pre-election (each primary, runoff, general, special; even unopposed) | Start of quarter - **20th day before** the election | **12 days before** |
| Post-general | Close of last report - **20 days after** the general | **30 days after** |

Sources: [quarterly](https://www.fec.gov/help-candidates-and-committees/filing-reports/quarterly-reports/),
[pre-election](https://www.fec.gov/help-candidates-and-committees/filing-reports/pre-election-reports/),
[post-general](https://www.fec.gov/help-candidates-and-committees/filing-reports/post-general-election-reports/),
[2026 post-general reminder](https://www.fec.gov/updates/post-general-reporting-reminder-2026/) (2026 post-general due
Dec 3, 2026; covers Oct 15 - Nov 23; uses the Post-Election Detailed Summary Page because it spans two cycles).
- Monthly filing is for presidential committees, PACs and parties, not House/Senate committees.
- A quarterly may be waived when a pre-election report is due 5-15 days after quarter end (the FEC publicizes it).
- First report includes everything since the start, including testing-the-waters money.
- Committees keep filing quarterly after the candidate drops out, until terminated.
- Registration/reporting is triggered when a campaign exceeds $5,000 in contributions or expenditures (2026
  post-general reminder).
- Current year's exact dates: [Dates and deadlines](https://www.fec.gov/help-candidates-and-committees/dates-and-deadlines/).
  Year-End 2026 is due Jan 31, 2027 ([FEC update](https://www.fec.gov/updates/fec-to-host-year-end-reporting-and-fecfile-webinars-in-january-2027/)).

**48-hour notices (Form 6)** ([48-hour notices](https://www.fec.gov/help-candidates-and-committees/filing-reports/48-hour-notices/),
[reporting them](https://www.fec.gov/help-candidates-and-committees/filing-reports/reporting-48-hour-notices/)):
contributions of **$1,000 or more** received "less than 20 days but more than 48 hours before the day of an election",
due within 48 hours of receipt; election day begins at 12:01 a.m.; every election type, even unopposed. Includes
in-kind, earmarked (file for the original donor), candidate contributions and loans, non-bank loans, loan guarantees,
advances, and the candidate's draws on personal credit cards. Electronic filers must file Form 6 electronically. Still
recommended if late, as long as it's before the election. Itemize them again in the next Form 3.

Campaign HQ: today's 48-hour rule uses "the last 20 days"; it should exclude the final 48 hours and also apply to
loans and in-kind gifts, and to each election (primary and general), not only election day [our reading of the
pages above against `crates/finance/src/rules.rs`].

### 1.11 Cash on hand and reconciliation [VERIFIED for lines; method our inference]

Form 3's summary page ties out: line 23 cash at beginning + line 24 total receipts = line 25 subtotal; minus line 22
total disbursements = cash on hand at close (line 8; the detailed-summary line number for the close figure is [UNSURE])
([F3.json](https://raw.githubusercontent.com/fecgov/fecfile-validate/main/schema/F3.json): fields `L23_...`, `L24_...`,
`L25_subtotals_period`, `L8_cash_on_hand_at_close_period`). Column B carries cycle-to-date totals.

What a preview should check before the treasurer files [our inference]:
- Beginning cash equals the previous report's ending cash (a mismatch is a classic RAD letter).
- Ending cash equals the bank balance(s) at close of books, adjusted for outstanding checks and deposits in transit
  (bank reconciliation is a treasurer duty; the FEC page "Keeping records" requires records but the reconciliation
  method is ours).
- Itemized + unitemized = line totals; every Schedule A/B row's aggregate is consistent.
- Debts (Schedule C/D) carried forward.
- Deposits within 10 days (11 CFR 103.3(a), via the Campaign Guide).

### 1.12 Record keeping [VERIFIED]

- The treasurer keeps records of receipts and disbursements **for three years from the filing date of the report** they
  relate to ([Keeping records](https://www.fec.gov/help-candidates-and-committees/keeping-records/)).
- Designations, redesignation/reattribution proof, best-efforts follow-ups (including phone memos), questionable-gift
  notes: three years (pages above).
- Electronic contributions: a record tying each to its deposit (batch number) (limits page).

Campaign HQ: never hard-delete a gift, refund, letter or audit row inside that window; export everything on request.

---

## Part 2. The FEC electronic filing format (.fec)

### 2.1 What the FEC says [VERIFIED]

- **Mandatory** over $50,000 in a calendar year, or reason to expect it (e.g. over $12,500 by end of Q1 or $25,000 by
  mid-year for a new committee); then also for the next two calendar years; voluntary filers must stay electronic
  for the rest of the year ([Electronic filing](https://www.fec.gov/help-candidates-and-committees/filing-reports/electronic-filing/)).
- **Validate, then upload**: "The FEC's filing system won't accept reports that aren't successfully validated.";
  "Electronic filings must be uploaded. Emailed reports will not be accepted." A receipt email with a validation
  number confirms the filing (same page). Filings must be "received and validated by ... 11:59 p.m. Eastern Time on
  the filing date"; otherwise the committee is a non-filer ([2026 post-general reminder](https://www.fec.gov/updates/post-general-reporting-reminder-2026/)).
- **Version**: "All reports filed must be filed in version 8.5.1.0 of the electronic filing software. Reports filed in
  previous versions of the software will not be accepted. Filers may also use commercial or privately developed
  software as long as the software meets the Commission's format specifications" (same reminder). FECFile 8.5.1.1 was
  released Nov 12, 2026 ([FECFile](https://www.fec.gov/help-candidates-and-committees/filing-reports/fecfile-software/)).
- **Password**: "Only a committee treasurer or assistant treasurer can create an electronic filing password"; a new
  treasurer needs a new password (Electronic filing page).
- **Third-party software is allowed**: the FEC "doesn't endorse or approve any software, but it does maintain a list" of
  vendors; "Any software package or other computer process that can produce and upload properly formatted files may
  be used." Vendor tools: format specifications, **validation software** with sample files, and an **upload utility
  and report image rendering** ([Other filing software](https://www.fec.gov/help-candidates-and-committees/filing-reports/other-filing-software/)).
  Vendor registration is on efilingapps.fec.gov (blocked here).
- **FECFile** (desktop) is Windows-only (Java 8); there is also **FECfile Online**, the FEC's web app
  (`fecgov/fecfile-web-app`, `fecfile-web-api`, `fecfile-validate`) ([README](https://raw.githubusercontent.com/fecgov/fecfile-validate/main/README.md)).
  Whether FECfile Online currently supports Form 3 for candidate committees, and whether it can **import** a .fec or
  CSV, is [UNSURE]; FECFile desktop has an "Importing data into FECFile" guide (linked from the FECFile page, not read).

### 2.2 The file itself [VERIFIED from FEC code]

From the FEC's own FECfile Online serializer
([dot_fec_serializer.py](https://raw.githubusercontent.com/fecgov/fecfile-web-api/develop/django-backend/fecfiler/web_services/dot_fec/dot_fec_serializer.py),
[dot_fec_composer.py](https://raw.githubusercontent.com/fecgov/fecfile-web-api/develop/django-backend/fecfiler/web_services/dot_fec/dot_fec_composer.py)):
- One record per line, lines end **CRLF**; fields separated by **ASCII FS (0x1C)**.
- Dates `YYYYMMDD`; booleans "X" or "Y"/"N" depending on field.
- First record **HDR**: `HDR`, `FEC`, format version (e.g. `8.3`, the composer reads `FEC_FORMAT_VERSION`), software
  name, software version, report id, report number, comment
  ([HDR.json](https://raw.githubusercontent.com/fecgov/fecfile-validate/main/schema/HDR.json)).
- Then the form record (Form 3: form type `F3N` new / `F3A` amendment / `F3T` termination; committee id; address;
  election state/district; `report_code` e.g. `12P`, `Q1`, `30G`, `YE`; election code; coverage dates; treasurer name;
  date signed; then the summary lines 6-33 in columns A and B)
  ([F3.json](https://raw.githubusercontent.com/fecgov/fecfile-validate/main/schema/F3.json)), followed by schedule
  records.
- Schedules for Form 3: **A** itemized receipts (form type = line, e.g. `SA11AI`, `SA11C`, `SA13A`; entity type
  IND/ORG/COM...; contributor name/address; election code; date; amount; aggregate; employer and occupation, which
  are a "conditional error" if the donor aggregate is over $200; conduit fields; memo code and text; back-reference
  ids for memos); **B** itemized disbursements (`SB17`, `SB20A`...; payee; purpose; category code; beneficiary);
  **C** loans (+ C1 bank loan terms, C2 guarantors); **D** debts and obligations; plus `TEXT` memo records
  ([SchA](https://raw.githubusercontent.com/fecgov/fecfile-validate/main/schema/SchA.json),
  [SchB](https://raw.githubusercontent.com/fecgov/fecfile-validate/main/schema/SchB.json),
  [SchC](https://raw.githubusercontent.com/fecgov/fecfile-validate/main/schema/SchC.json),
  [SchD](https://raw.githubusercontent.com/fecgov/fecfile-validate/main/schema/SchD.json)).
- The JSON Schemas carry each field's column order (`COL_SEQ`), type and length (e.g. employer A/N-38), and whether
  missing is an error or a warning. They are labelled 8.3.0.1, generated from "the FEC Format MS Excel spreadsheet
  found in the FEC Vendor Pack" (README). **The authoritative 8.5 spreadsheet was not reachable**; differences
  between 8.3 and 8.5 for Form 3 are [UNSURE].
- Form 6 (48-hour notice) has its own record layout; there is no `F6.json` at the guessed path [UNSURE where it lives].

### 2.3 What it would take for Campaign HQ to produce a valid .fec for treasurer review

1. **Data completeness** (most of the work): FEC committee id, treasurer name, election codes per gift
   (P2028/G2028...), election designation per gift, entity types, conduit details for ActBlue gifts, payee addresses,
   adequate purposes and category codes, loans and debts as structured records, memo/back-reference links for
   redesignations, reattributions, conduit memos, partnership attributions and reimbursements.
2. **A writer** for HDR + F3N/F3A + SA/SB/SC/SC1/SC2/SD/TEXT records in FS-delimited CRLF form, with stable
   transaction ids (needed for amendments, which refer back to earlier ids).
3. **Validation in our build**: run the published JSON Schemas (`fecfile-validate`, which the FEC distributes as a
   Python package) against every record, plus our own summary-page arithmetic and beginning-cash tie-out.
4. **The FEC's own validator** before submission: the vendor pack's validator ("FECCheck" inside FECFile) or the
   treasurer importing the file into FECFile/FECfile Online and validating there. The FEC is the only party whose
   validation counts.
5. **Submission stays with the treasurer**: they upload with their own password through FECFile/FECfile Online or a
   registered vendor's upload. Building a direct upload would require vendor registration and holding the treasurer's
   credentials; **not recommended** for Campaign HQ (liability, and the password rule is personal to the treasurer).
6. **Tests**: round-trip against FEC sample files from the vendor pack, and against real filed reports from the FEC
   bulk data (docquery.fec.gov and api.open.fec.gov were blocked here).

Realistic first step: a **"Report preview + .fec draft"** for Form 3 and Form 6, clearly marked DRAFT, which the
treasurer imports/validates in FECFile. Many commercial compliance tools work this way [UNSURE].

---

## Part 3. State campaigns

**General shape** [our summary; individual facts REPORTED]: each state has its own agency, limits (often per office
and per election, sometimes per cycle), its own itemization line ($50 to $200 is common), its own definitions of
prohibited sources (many states allow corporate money; many bar state contractors and lobbyists during sessions; pay
to play), its own public financing programs (with their own qualifying-gift rules), and its own filing system, usually
a web portal; few publish a documented bulk-import format. Federal rules on foreign nationals still apply to state
races (FEC page above). **Treat every state as a separate, dated preset with the source and an "unsure" flag**, as
Campaign HQ already does.

### 3.1 New Jersey (ELEC) [REPORTED, elec.nj.gov blocked]

- Agency: Election Law Enforcement Commission (ELEC). Law: P.L. 2023, c.30 (the Elections Transparency Act), which
  raised limits and requires inflation adjustments ([P.L. 2023 c.30 text](https://pub.njleg.gov/bills/2022/PL23/30_.HTM)).
- Limits 2025-2026: **$5,500 per election** from an individual, corporation, union, association or group to a
  non-gubernatorial candidate; **$17,300** from candidate and political committees to non-gubernatorial candidate
  committees ([ELEC press release Jan 2, 2025](https://www.elec.nj.gov/pdffiles/press_releases/pr_2025/pr_01022025B.pdf)).
  Gubernatorial: $5,800 for 2025 ([ELEC, June 2024](https://www.elec.nj.gov/pdffiles/press_releases/pr_2024/pr_06182024.pdf)).
- 2027 adjustment: ELEC's July 1, 2026 Cost Index Report proposed about **$5,800** per election (multiplier 1.054),
  effective Jan 1, 2027 ([NJ Globe](https://newjerseyglobe.com/campaigns/elec-proposes-higher-campaign-contribution-limits-for-2027/),
  [NJ Monitor](https://newjerseymonitor.com/briefs/campaign-finance-watchdog-approves-higher-contribution-limits/)) [REPORTED; confirm adoption].
- Reporting threshold: **$200**, fixed by statute, not indexed ([ELEC Cost Index 2025](https://www.elec.nj.gov/pdffiles/publicfinancedocs/Costindex_2025.pdf)).
- NJ allows corporate and union contributions within limits (as the press release lists them) [REPORTED]; pay-to-play
  rules restrict government contractors [UNSURE].
- Filing: ELEC's electronic filing (R-1 reports and the candidate compliance manuals
  [man_cf.pdf](https://www.elec.nj.gov/pdffiles/forms/compliance/man_cf.pdf)); whether it accepts a documented
  upload format is [UNSURE].
- **To check**: elec.nj.gov/forcandidates/elect_limits.htm (current chart), the 2027 adoption notice, the e-filing
  system's import options, 48-hour (late contribution) notice rules and thresholds, and the report calendar.

### 3.2 New York State (Board of Elections; Public Campaign Finance Board) [REPORTED]

- 2026 limits for state offices (from county boards' copies of the NYSBOE chart): non-family **State Senate $5,000**,
  **Assembly $3,000** per election (primary; general varies by district per the chart); statewide offices higher
  ([Hamilton County chart](https://www.hamiltoncountyny.gov/sites/default/files/2026-contribution-limits.pdf),
  [Westchester primary chart](https://citizenparticipation.westchestercountyny.gov/images/stories/pdfs/2026/2026-official-primary-contr-limits.pdf),
  [NYSBOE campaign finance](https://www.elections.ny.gov/campaign-finance)). Limits are per election (special, primary,
  general) ([PCFB special elections primer](https://pcfb.ny.gov/system/files/documents/2026/02/special-elections-primer-final-accessible-02-25-26.pdf)).
  The companion file also reported $9,000 statewide [REPORTED].
- Itemization: contributors whose aggregate exceeds **$99** must be itemized ([NYSBOE FAQ](https://elections.ny.gov/campaign-financial-disclosure-reporting-faqs)).
- Public financing: the state program (PCFB) matches small in-district gifts (the companion file reports matching on
  the first $250 from district residents) ([PCFB handbook](https://pcfb.ny.gov/system/files/documents/2026/03/pcfb-handbook-version-2-final-draft-accessible-03182026.pdf)) [REPORTED].
- Filing: the **Electronic Filing System (EFS)**, a web application whose user guide has sections "Import Monetary
  Contributions" and "Import Disclosure Reports" ([EFS user guide](https://elections.ny.gov/electronic-filing-system-web-application-user-guide));
  a [file format reference](https://uatefspublicreporting.elections.ny.gov/Content/Help/FileFormatReference.pdf)
  exists but may describe the public data download rather than the import [REPORTED]. So New York appears to accept
  **uploads in a documented format**: worth reading first.
- NYC races: the **Campaign Finance Board** sets lower limits (e.g. 2029 City Council figures of $1,250 / $1,900,
  participant vs non-participant, column labels unconfirmed; lower "doing business" limits), matches small NYC-resident
  gifts **8 to 1** on the first $250 [REPORTED, unconfirmed], and uses its own filing system **C-SMART**, which has a
  contribution upload process described in CFB guidance ([2029 limits](https://nyccfb.info/candidate-services/limits-thresholds/2029/),
  [CFB guidance](https://www.nyccfb.info/candidate-services/guidance/), [rules adopted Jan 15, 2026](https://rules.cityofnewyork.us/wp-content/uploads/2026/01/Notice-of-Final-Rules-adopted-1.15.2026.pdf)).
- **To check**: the official NYSBOE 2026/2027 limits chart, the EFS import layout (fields, required columns), NY's
  corporate/LLC rules and aggregate limits, 24-hour pre-election reporting rules, PCFB matchable-contribution rules
  (in-district, documentation), CFB C-SMART import spec and current NYC limits.

### 3.3 Connecticut (SEEC) [REPORTED]

- Traditional (non-CEP) individual limits per election: **State Senate $1,000**, **State Representative $250**
  ([Ballotpedia, as of July 2025](https://ballotpedia.org/Campaign_finance_in_Connecticut); SEEC's
  [2026 guide for candidates not in CEP](https://seec.ct.gov/Portal/data/Publications/Guidebooks/2026GuideforStatewideOfficeandGeneralAssemblyCandidatesNOTparticipatingintheCEP.pdf)).
  Campaign HQ's current `CT_OFFICES` preset uses $1,000 for State Senate and $250 for State Representative,
  consistent with this.
- **Citizens' Election Program** (public grants): qualifying contributions capped at **$340** for 2026; qualifying
  thresholds **$20,100** (Senate) and **$6,700** (House), with in-district resident requirements
  ([2026 CEP Guidebook](https://seec.ct.gov/Portal/data/Publications/Guidebooks/2026CEPGuidebook.pdf),
  [CEP numbers factsheet](https://seec.ct.gov/Portal/data/CEP/news/CEPNumbersFactsheetGA.pdf)). Campaign HQ needs a
  separate CEP preset; the traditional limits don't apply to participating candidates.
- State contractor and lobbyist restrictions: SEEC guides require **state contractor certifications** for gifts over
  $50 [REPORTED]; lobbyists can't give during the legislative session
  ([2026 reminder](https://seec.ct.gov/Portal/data/SCCB/2026ReminderRegardingLobbyistProhibitionDuringLegislativeSession.pdf)).
- Itemization threshold: [UNSURE] (search hinted $50 as a documentation trigger, not confirmed as itemization).
- Filing: **eCRIS** (electronic Campaign Reporting Information System); upload/import format [UNSURE].
- Federal note: for *federal* races in Connecticut, a nominating convention can be a separate election with its own
  limit (FEC limits page, [VERIFIED]).
- **To check**: the 2026 traditional limits chart, itemization line, contractor certification wording, eCRIS import
  capabilities, CEP qualifying-contribution documentation rules.

### 3.4 Colorado (Secretary of State, TRACER) [REPORTED]

Its own file: [compliance-colorado.md](compliance-colorado.md). It covers Article XXVIII limits ($725 statewide /
$225 legislative per election, 2023-2026, re-set in Q1 2027), the corporate ban and LLC attribution, small donor
committees, $20 itemization and $100 employer/occupation, 24-hour major contributor reports, TRACER imports,
"Paid for by" with a registered agent, the $50 SOS voter list and Denver's Fair Elections Fund.

---

## Part 4. Disclaimers and texting

### 4.1 Federal "Paid for by" [VERIFIED]

From [Advertising and disclaimers](https://www.fec.gov/help-candidates-and-committees/advertising-and-disclaimers/) and
[Fundraising notices for campaigns](https://www.fec.gov/help-candidates-and-committees/making-disbursements/fundraising-notices-campaigns/):
- Needed on **public communications** (broadcast/cable/satellite, print, outdoor, mass mailings over 500 in 30 days,
  phone banks over 500 calls in 30 days, and communications "placed or promoted for a fee on another person's website,
  digital device, application, or advertising platform"), and also on **committee websites** available to the public
  and **email** when over 500 substantially similar messages.
- Campaign-paid: "Paid for by [committee name]." Authorized but paid by someone else: "Paid for by X and authorized
  by Y."
- Must be "clear and conspicuous". Internet ads with text/graphics: readable without any action, at least as large as
  most other text, good contrast (black on white or as much contrast as the largest text). Video: visible at least
  4 seconds. Audio only: spoken. **Adapted disclaimer** when the full one would take over 25% of the ad: "paid for by"
  + payer name + an indicator + a one-action mechanism (hover, pop-up, link).
- Not required on items where it can't be conveniently printed (pens, buttons) or isn't practicable.
- Solicitations also need the **best-efforts statement**; committees whose gross receipts normally exceed $100,000 must
  say contributions are **not tax deductible** (IRC section 6113); online fundraising may use an online confirmation
  that the gift complies with limits and prohibitions.
- Federal-only communications need not follow state disclaimer law (preemption), except sign placement rules.
- **Text messages**: not addressed on these pages. The FEC has treated SMS as a "small item" in AO 2002-09 (Target
  Wireless) [UNSURE, from memory]; peer-to-peer texts a campaign sends itself are generally not "public
  communications" unless placed for a fee [UNSURE]. **Default: include "Paid for by" in every campaign text and email
  anyway**; it is cheap and many states require it.

### 4.2 TCPA basics for texting [REPORTED, fcc.gov blocked]

- The TCPA bars calls and texts to cell phones using an automatic telephone dialing system (ATDS) or prerecorded/
  artificial voice without the recipient's **prior express consent** ([Jenner summary](https://jenner.com/library/posts/20871)).
  Political messages are not exempt from that consent rule [UNSURE, from memory].
- *Facebook v. Duguid* (2021): an ATDS must have the capacity to store or produce numbers using a **random or
  sequential number generator**, which narrowed the definition ([Wikipedia](https://www.Wikipedia.org/wiki/Facebook_v._Duguid),
  [Perkins Coie](https://perkinscoie.com/print/pdf/node/4407)).
- The FCC (2020) said P2P platforms where a person "actively and affirmatively manually" sends each message one at a
  time are outside the TCPA's autodialer rule ([Wiley](https://wiley.law/newsletter-Major-TCPA-Updates-with-Implications-for-Political-Callers-FCC-Weighs-In-on-P2P-Texting-Platforms-Supreme-Court-Invalidates-Narrow-TCPA-Exception-and-Agrees-to-Consider-Autodialer-Definition)).
- Not covered here: state "mini-TCPA" laws (e.g. Florida, Oklahoma) [UNSURE], carrier rules (10DLC registration,
  campaign registry) [UNSURE], and FCC rules after 2021, including AI-voice robocall rulings [UNSURE; the CLAUDE.md
  notes the FCC counts AI voices as artificial].

What this means for a CRM [our recommendation]:
- Store **consent per phone number** with source, date and wording (web form checkbox, keyword opt-in, donation form).
- Mass sends to people without consent go **one human click per message** (P2P), never a blast.
- Honor **STOP** instantly across all channels; keep a suppression list that imports can't override.
- Quiet hours and the recipient's time zone; "Paid for by" and opt-out text in every message.
- Never place AI-voice or prerecorded calls (Euclidean's house rule already forbids automated robocalls).

---

## Part 5. Recommended scope for Campaign HQ

### 5.1 Safe to automate (checks, warnings, drafts, previews)

| Feature | Rule it serves | Notes |
|---|---|---|
| Limit check per donor per election (primary/general/runoff/special), incl. in-kind, loans, joint and partnership attribution | 1.1, 1.5 | Already partly built (`rules.rs`). Add non-multicandidate PAC and party rows (now verified), designation tracking, undesignated -> next election by date made. |
| "Over-limit" timer: 60 days from receipt; presumptive redesignation suggestion with notice letter draft | 1.5 | Draft only; the treasurer picks refund vs redesignation. |
| Primary-loss sweep: list general-election money to refund within 60 days | 1.1 | Cash-on-hand reserve warning before the primary. |
| Prohibited-source flags: org donors with corporate/PC/LLC words, employer = federal contractor lists, foreign address, cash > $100, anonymous > $50, possible straw donors (same employer, same day, maxed donors) | 1.4 | Flags, never automatic rejection. 10-day / 30-day timers for questionable gifts. |
| Best-efforts: solicitation statement check on forms and emails; follow-up draft within 30 days with no ask; memo for phone follow-ups; auto-fill from earlier records | 1.3 | Sending is a person's click. |
| Deposit timer (10 days) | 1.5 | Built. |
| 48-hour notice watch: $1,000+ from day 20 to 48 hours before each election, incl. loans/in-kind/candidate money, with a Form 6 draft | 1.10 | Fix the window (see 1.10). |
| Report calendar per election, with pre-election and post-general | 1.10 | Treasurer confirms dates against fec.gov each cycle. |
| Disbursement purpose linter against the FEC inadequate list; category code mapping | 1.9 | |
| Report preview (Form 3 summary lines, Schedules A/B/C/D) and cash-on-hand tie-out | 1.11 | Built partly (`reports.rs` lines 11a(i)/(ii)). |
| **.fec draft export** (Form 3, Form 6) validated against the FEC's JSON Schemas | 2.3 | Marked DRAFT; treasurer imports and validates in FEC software. |
| "Paid for by" / best-efforts / not-tax-deductible presence check on every public page, donation link, email and text | 4.1 | Block publishing until filled in. |
| Texting consent ledger, STOP handling, P2P-only sends | 4.2 | |
| Records retention: no hard deletes within 3 years of the related filing; full export | 1.12 | |

### 5.2 Must stay with the treasurer / filing software

- Deciding whether a gift is legal, refunding, redesignating, disgorging.
- Signing and **submitting** any report; holding the FEC e-filing password; amendments.
- The FEC's official validation and the filing receipt.
- Answering FEC Requests for Additional Information (RFAIs).
- Bank reconciliation sign-off.
- State filings in ELEC / EFS / C-SMART / eCRIS (Campaign HQ can produce CSV/import files where a format is published).
- Any public-financing claim (CEP, PCFB, CFB matching).

### 5.3 Liability notes

- Every compliance screen should say plainly: **"This is a tool to help your treasurer. It is not legal advice and it
  does not file anything. Your treasurer is responsible for the campaign's reports."**
- Under federal law the **treasurer** is personally responsible for examining contributions and filing on time (FEC
  pages above: "The committee treasurer is the person ultimately responsible"; "Committee treasurers are responsible
  for filing committee reports on time").
- Limits and dates are **dated presets with sources**, editable by the treasurer, with an "unsure" flag until checked.
- Log who overrode a warning and why (the audit log already exists).
- A compliance professional should review: the limit presets each odd year, the .fec writer against the vendor pack,
  the best-efforts and redesignation letter templates, and each state profile before a campaign in that state uses it.
- The FEC currently lacks a quorum; guidance pages may lag court decisions (e.g. the June 30, 2026 coordinated
  expenditure ruling banner). Re-check after it regains one.

---

## Open questions (check on a machine that can reach these sites)

1. **2027-2028 federal limits**: watch [FEC limits page](https://www.fec.gov/help-candidates-and-committees/candidate-taking-receipts/contribution-limits/) and the Federal Register (usually announced early in odd years).
2. **eCFR text** of 11 CFR 100.26, 102.8, 103.3, 104.7, 104.8, 110.1, 110.4, 110.6, 110.11, 110.20 (ecfr.gov blocked).
3. **FEC vendor pack** (format spreadsheet v8.5, validator, sample files, Form 6 layout, category code names) at
   efilingapps.fec.gov; whether FECfile Online supports Form 3 and imports .fec/CSV.
4. **Text-message disclaimer** position (AO 2002-09 and any later AO) on fec.gov/data/legal.
5. **New Jersey**: current limits chart, 2027 adoption, e-filing import format, late-contribution notices.
6. **New York**: official 2026/2027 chart, EFS import layout, PCFB matchable rules; NYC CFB limits and C-SMART upload spec.
7. **Connecticut**: traditional limits chart for 2026+, itemization threshold, contractor certification text, eCRIS import.
8. **Colorado**: see the open questions at the end of [compliance-colorado.md](compliance-colorado.md).
9. **TCPA**: current FCC consent rules for political texts, state mini-TCPAs, carrier 10DLC rules (fcc.gov blocked).
