# Colorado campaign finance: research for Campaign HQ's compliance module

Research notes dated 2026-12-21. This is product research, not legal advice. The campaign's treasurer / registered
agent and a Colorado election lawyer must review anything here before the campaign relies on it. Colorado's limits
are re-set for inflation **in the first quarter of 2027**, so every dollar figure below for state offices is the
2023-2026 figure and is about to change.

Parent file: [compliance-finance.md](compliance-finance.md) (federal rules, the .fec format, NJ/NY/CT, disclaimers
and texting in general). Companion: [compliance.md](compliance.md) (DM automation, bot disclosure, privacy; its
Colorado AI Act row and the note that Colorado's privacy act covers nonprofits also apply here).

## How to read this file

Same tags as the parent file:

| Tag | Meaning |
|---|---|
| **[VERIFIED]** | Read in full this session at the publisher's own site. |
| **[REPORTED]** | Seen only in a search-result summary, even when the result was an official page. Not read in full. |
| **[UNSURE]** | From the researcher's memory or our own inference. Check before building on it. |

**Verification pass, 2026-12-22.** A second session could reach coloradosos.gov and sos.state.co.us and read the
SOS's own documents in full: the *Campaign and Political Finance Manual* (Rev. January 2026, "the manual"), the CPF
Rules 8 CCR 1505-6, the limit tables, the election-cycle page, the 2026 and 2025 filing calendars and the disclaimer
guidance. The table below is the result and **overrides the [REPORTED] tags further down** where they disagree. The
SOS copies of Art. XXVIII and C.R.S. Title 1 Art. 45 (HTML) returned 404, so the constitution and statute were read
through the manual and rules that quote them. Campaign HQ's Colorado rule set (`crates/finance/src/compliance/rulesets.rs`)
uses exactly these figures and links.

| Figure | Verdict | Source |
|---|---|---|
| Limits from a person or political committee to a candidate: **$725** Governor/Lt. Gov, Secretary of State, Treasurer, Attorney General; **$225** State Senate, State House, State Board of Education, CU Regent, District Attorney; **$1,425** county offices; **$2,500** school director | **[VERIFIED]** | [manual p.17](https://www.coloradosos.gov/pubs/elections/CampaignFinance/files/CPFManual.pdf), [limits table](https://www.coloradosos.gov/pubs/elections/CampaignFinance/limits/contributions.html), [CPF Rule 10.17.1(b)](https://www.coloradosos.gov/pubs/rule_making/CurrentRules/8CCR1505-6CPF.pdf) |
| These limits are **per election**: "Limits apply separately to both the primary and general election" ($725 primary *and* $725 general); "All candidates may accept contributions for the primary and general election" | **[VERIFIED]** (settles the per-election vs per-cycle question in section 2.1: per election) | [manual p.17](https://www.coloradosos.gov/pubs/elections/CampaignFinance/files/CPFManual.pdf), [limits table footnote](https://www.coloradosos.gov/pubs/elections/CampaignFinance/limits/contributions.html), Rule 10.17.1(b) "for a primary or a general election" |
| Current figures "remain current through 2027" / "effective until the next adjustment is made in 2027" | **[VERIFIED]** | [limits table](https://www.coloradosos.gov/pubs/elections/CampaignFinance/limits/contributions.html), [Rule 10.17.1(b)](https://www.coloradosos.gov/pubs/rule_making/CurrentRules/8CCR1505-6CPF.pdf) |
| The 2027 adjusted figures | **[UNSURE]**, not yet published | |
| Business entities that are not corporations: same limits as a person. Corporations and labor unions: **prohibited** to candidate committees. A candidate committee may not give to another candidate committee | **[VERIFIED]** | [manual p.15-17](https://www.coloradosos.gov/pubs/elections/CampaignFinance/files/CPFManual.pdf), [limits table](https://www.coloradosos.gov/pubs/elections/CampaignFinance/limits/contributions.html) |
| Small donor committee to a candidate: **$7,825** statewide, **$3,100** Senate/House/SBOE/Regent/DA, **$14,400** county, **$25,000** school director; a natural person may give an SDC **$50 a year** | **[VERIFIED]** | [limits table](https://www.coloradosos.gov/pubs/elections/CampaignFinance/limits/contributions.html), [manual p.18](https://www.coloradosos.gov/pubs/elections/CampaignFinance/files/CPFManual.pdf) |
| Party to candidate (per cycle): Governor **$789,060**, other statewide **$157,805**, State House/SBOE/Regent/DA **$20,500**; State Senate **$28,395** in the manual but **$20,500** in the SOS table; county **$25,500** (manual) vs **$25,475** (table) | **[VERIFIED]** that the two SOS sources differ; which is right is **[UNSURE]**, ask the SOS | [manual](https://www.coloradosos.gov/pubs/elections/CampaignFinance/files/CPFManual.pdf), [limits table](https://www.coloradosos.gov/pubs/elections/CampaignFinance/limits/contributions.html) |
| Election cycle: starts **31 days after** a general election and ends **30 days after** the next general for that office; **4 years** for Governor, statewide offices, State Senate and DA; **2 years** for State House; **6 years** for SBOE and CU Regent | **[VERIFIED]** | [electionCycle.html](https://www.coloradosos.gov/pubs/elections/CampaignFinance/limits/electionCycle.html) |
| Itemize every contribution of **$20 or more** (one-time, or aggregating over $20 in a reporting period); under $20 reported as a total | **[VERIFIED]** | [manual p.14, p.26](https://www.coloradosos.gov/pubs/elections/CampaignFinance/files/CPFManual.pdf) |
| **Occupation and employer** for contributions of **$100 or more** from a natural person (in-kind included) | **[VERIFIED]** | [manual p.14](https://www.coloradosos.gov/pubs/elections/CampaignFinance/files/CPFManual.pdf) |
| Expenditures of **$20 or more** are itemized | **[VERIFIED]** | [manual p.26](https://www.coloradosos.gov/pubs/elections/CampaignFinance/files/CPFManual.pdf) |
| Cash (coin, currency, cryptocurrency): a committee may not **accept** more than **$100** in cash from a person, and may not **spend** over $100 in cash on one expenditure (Art. XXVIII §3(10)) | **[VERIFIED]** (corrects section 3: there *is* an acceptance cap) | [manual p.15, p.28](https://www.coloradosos.gov/pubs/elections/CampaignFinance/files/CPFManual.pdf) |
| **Anonymous** contributions of **$20 or more** are prohibited | **[VERIFIED]** | [manual p.15](https://www.coloradosos.gov/pubs/elections/CampaignFinance/files/CPFManual.pdf) |
| Also prohibited: foreign nationals, foreign corporations and governments; corporations (profit and nonprofit); **lobbyists** during the legislative session; contributions through a conduit or in another's name; reimbursed contributions; LLCs with a corporate, union, non-citizen, foreign-government or lobbyist member; LLCs taxed as corporations or publicly traded | **[VERIFIED]** (corrects section 3: there is a lobbyist session rule) | [manual p.15-16](https://www.coloradosos.gov/pubs/elections/CampaignFinance/files/CPFManual.pdf) |
| **LLC attribution**: attributed to the members by the share of capital each invested; the LLC gives a **written affirmation** listing the names and addresses of all members; occupation and employer for members attributed $100+; itemize LLC gifts **at any amount**, listing the member and the LLC; keep affirmations one year after the cycle ends | **[VERIFIED]** | [manual p.17](https://www.coloradosos.gov/pubs/elections/CampaignFinance/files/CPFManual.pdf) |
| Whether the affirmation must arrive **before** depositing the gift | **[UNSURE]** | |
| **24-hour major contribution report**: **$1,000 or more** received within **30 days before** the primary or general, candidate loans included, reported within 24 hours; not needed in an off year when the office is not on the ballot | **[VERIFIED]** | [manual p.21](https://www.coloradosos.gov/pubs/elections/CampaignFinance/files/CPFManual.pdf) |
| 2026 windows: from **May 31, 2026** (primary June 30) and **Oct 4, 2026** (general Nov 3) | **[VERIFIED]** | [2026 frequent calendar](https://www.sos.state.co.us/pubs/elections/CampaignFinance/calendars/2026/stateFrequent.html) |
| 2026 frequent filing calendar (state candidates on the ballot): due May 4 (through Apr 29), May 18, Jun 1, Jun 15, Jun 29, Aug 3, Sep 8, Sep 21, Oct 6, Oct 19, Nov 2, Dec 8 (through Dec 3) | **[VERIFIED]** | [2026 frequent calendar](https://www.sos.state.co.us/pubs/elections/CampaignFinance/calendars/2026/stateFrequent.html) |
| Off years: quarterly reports due **Jan 15, Apr 15, Jul 15, Oct 15** (2025 calendar; the pattern for 2027) | **[VERIFIED]** for 2025; the 2027 calendar itself is **[UNSURE]** (not posted) | [2025 infrequent calendar](https://www.coloradosos.gov/pubs/elections/CampaignFinance/calendars/2025/2025StateInfrequentQtrly.pdf), [manual p.26](https://www.coloradosos.gov/pubs/elections/CampaignFinance/files/CPFManual.pdf) |
| 2028 primary date | **[UNSURE]** | |
| Loans: the candidate may lend unlimited personal funds and forgive them; bank loans at usual terms are allowed and outside the limits; **no loans from other people or entities** | **[VERIFIED]** | [manual p.21](https://www.coloradosos.gov/pubs/elections/CampaignFinance/files/CPFManual.pdf) |
| Disclaimer: "Paid for by" + the payer's name, plus the **registered agent's** name when the payer is not a natural person; required when spending over **$1,000** a year on the communication; the SOS recommends one on every communication regardless of cost; example "Paid for by Citizens to Elect John Doe. Registered Agent: Jane Doe" | **[VERIFIED]** | [disclaimer guidance](https://www.coloradosos.gov/pubs/elections/CampaignFinance/files/DisclaimerStatementsGuidance.pdf), [manual p.64-66](https://www.coloradosos.gov/pubs/elections/CampaignFinance/files/CPFManual.pdf) |
| Text-message disclaimer rule | **[UNSURE]**, nothing SMS-specific found | |
| TRACER electronic import: Excel or XML templates; ask **cpfhelp@coloradosos.gov** for them; only the registered agent or a designated filing agent may file | **[VERIFIED]** | [manual p.27](https://www.coloradosos.gov/pubs/elections/CampaignFinance/files/CPFManual.pdf) |
| Earmarked gifts: disclose the original source and the intermediary (Rules 10.20.2, 10.20.3); a gift through a payment intermediary is accepted on the day the contributor authorizes it (Rule 10.4.3) | **[VERIFIED]** | [CPF Rules](https://www.coloradosos.gov/pubs/rule_making/CurrentRules/8CCR1505-6CPF.pdf) |
| Voluntary spending limits: Governor $3,945,300, statewide $789,025, State Senate $141,975, State House/SBOE/Regent/DA $102,500 | **[VERIFIED]** | [manual p.20](https://www.coloradosos.gov/pubs/elections/CampaignFinance/files/CPFManual.pdf) |
| Records kept 180 days after the general election (longer if a complaint is open) | **[VERIFIED]** | [manual](https://www.coloradosos.gov/pubs/elections/CampaignFinance/files/CPFManual.pdf) |
| **Over-limit gifts**: the excess goes back to the contributor **within 10 days of receipt** (or 3 days after the filing office says so, whichever is sooner); no federal-style redesignation or 60-day window | **[VERIFIED]** | [CPF Rule 10.6](https://www.coloradosos.gov/pubs/rule_making/CurrentRules/8CCR1505-6CPF.pdf) |
| Occupation and employer apply to a **one-time** contribution of $100 or more, not to the aggregate; if not gathered **within 30 days**, the contribution is returned **no later than the 31st day** | **[VERIFIED]** | [CPF Rule 10.2.3](https://www.coloradosos.gov/pubs/rule_making/CurrentRules/8CCR1505-6CPF.pdf), manual p.62 |
| An LLC gift without a proper affirmation is returned **within 30 days**; LLC gifts are itemized at any amount | **[VERIFIED]** | [CPF Rules 10.16.3, 10.16.4](https://www.coloradosos.gov/pubs/rule_making/CurrentRules/8CCR1505-6CPF.pdf) |
| A check received at least five business days before a period ends is deposited or returned before the period closes | **[VERIFIED]** | [CPF Rule 10.4.1](https://www.coloradosos.gov/pubs/rule_making/CurrentRules/8CCR1505-6CPF.pdf) |
| Denver figures, the court appeal, HB24-1147 deepfake details, the voter-file use statute | **[UNSURE]**, not re-read | |

## Summary

1. **Limits are in the Colorado Constitution** (Article XXVIII, "Amendment 27", Section 3) and are adjusted every
   four years by the Secretary of State (CPF Rule 10.17). The current figures took effect **Feb 15, 2023** and
   "remain current until the next adjustment in 2027" [REPORTED]. Plan for new figures in Q1 2027.
2. **2023-2026 individual limits** [REPORTED]: **$725 per election** to Governor and other statewide candidates;
   **$225 per election** to State Senate, State House, State Board of Education, CU Regent and District Attorney.
   Over a primary + general cycle that is **$1,450 / $450** (the Denver Gazette, March 2026, calls these "Tier 1" and
   "Tier 2"). One SOS table labels the $725 "per election cycle", so per-election vs per-cycle must be confirmed [UNSURE].
3. A federal judge **upheld Colorado's limits** in March 2026 ([Gazette](https://gazette.com/2026/03/27/federal-judge-upholds-constitutionality-of-colorado-campaign-contribution-limits/)) [REPORTED].
4. **Small donor committees** (natural persons only, small annual dues) may give a candidate far more: **$3,100** to
   a legislative candidate (2023 figure) [REPORTED].
5. **Corporations and labor unions may not give to candidate committees** (Art. XXVIII §3(4)); **LLCs may**, but
   only with a signed affirmation listing every member, and the gift is **attributed to the members** in proportion
   to the capital they invested, counting against each member's own limit (C.R.S. 1-45-103.7(5)) [REPORTED].
6. **Foreign nationals** are barred [REPORTED]. **Anonymous gifts of $20 or more** are barred; committees may not
   spend more than **$100 in cash** [REPORTED].
7. **Itemize every contribution of $20 or more** (name and address); **$100 or more** from a person also needs
   **occupation and employer** [REPORTED]. Much lower than the federal $200 line.
8. **Candidates may give or lend their own committee unlimited amounts** [REPORTED], but a candidate's own
   contribution or loan of **$1,000+ inside the 30-day windows** triggers a 24-hour report.
9. **24-hour major contributor reports**: any gift of **$1,000 or more** (money, in-kind, candidate loans) received
   in the **30 days before the primary and the 30 days before the general** must be filed within 24 hours [REPORTED].
10. **Filing is in TRACER** (tracer.sos.colorado.gov). Election years: frequent schedule (monthly, then biweekly);
    off years (2027): quarterly for state candidates not on a ballot [REPORTED/UNSURE]. **TRACER accepts Excel and
    XML imports**, but the specs are **not public**: request them from the SOS help desk [REPORTED].
11. **Disclaimers**: "Paid for by" + payer name, plus **a registered agent's name when the payer is not a natural
    person** (C.R.S. 1-45-107.5(5), 1-45-108.3); the SOS advises a disclaimer on **all** campaign communications
    regardless of cost [REPORTED]. Online ads that can't fit it may link to a page showing it. AI deepfakes of
    candidates need a disclosure since July 1, 2024 (HB24-1147) [REPORTED].
12. **The statewide voter list costs $50** from the SOS [REPORTED]; use is limited to election-related, political,
    scholarly, journalistic or governmental purposes, **never commercial** [REPORTED]. That is the cheap route the
    team needs instead of a $30,000 VAN voter-file purchase (see 9).
13. **US House / Senate races in Colorado follow the FEC rules** already in the parent file, not anything here.

---

## 1. Sources and who's in charge

| Thing | Where | Status |
|---|---|---|
| Colorado Constitution Art. XXVIII (limits, definitions, enforcement) | [SOS copy of Art. XXVIII](https://coloradosos.gov/pubs/info_center/laws/COConstitution/ArticleXXVIII.html); §3 at [FindLaw](https://codes.findlaw.com/co/colorado-constitution-of-1876/co-const-art-xxviii-sect-3/) | [REPORTED] |
| Fair Campaign Practices Act, C.R.S. 1-45-101 et seq. | [SOS copy of Title 1 Art. 45](https://coloradosos.gov/pubs/info_center/laws/Title1/Title1Article45.html) | [REPORTED] |
| SOS Rules Concerning Campaign and Political Finance, **8 CCR 1505-6** (as adopted 09/19/2024) | [8CCR1505-6CPF.pdf](https://www.coloradosos.gov/pubs/rule_making/CurrentRules/8CCR1505-6CPF.pdf) | [REPORTED] |
| Colorado Campaign and Political Finance Manual (the SOS's plain-language guide) | [CPFManual.pdf](https://www.coloradosos.gov/pubs/elections/CampaignFinance/files/CPFManual.pdf) | [REPORTED] |
| Limit tables | [contributions.html](https://coloradosos.gov/pubs/elections/CampaignFinance/limits/contributions.html), [acceptance.html](https://coloradosos.gov/pubs/elections/CampaignFinance/limits/acceptance.html), [electionCycle.html](https://coloradosos.gov/pubs/elections/CampaignFinance/limits/electionCycle.html), [voluntary.html](https://coloradosos.gov/pubs/elections/CampaignFinance/limits/voluntary.html) | [REPORTED] |
| Filing system | [TRACER](https://tracer.sos.colorado.gov/) | [REPORTED] |
| Help desk | cpfhelp@coloradosos.gov (per the CPF manual) | [REPORTED] |

The SOS administers and receives complaints; enforcement of Art. XXVIII is by complaint to the SOS, heard by an
administrative law judge [UNSURE, from memory; complaint process is in Art. XXVIII §9 and C.R.S. 1-45-111.7].

## 2. Contribution limits (state offices)

### 2.1 Individuals and "persons", 2023-2026 [REPORTED]

Adjusted by CPF Rule 10.17, effective Feb 15, 2023, under Art. XXVIII §3(13) (four-year Denver-Boulder-Greeley CPI
change). Sources: [SOS limits table](https://coloradosos.gov/pubs/elections/CampaignFinance/limits/contributions.html),
[SOS press release Mar 31, 2023](https://www.coloradosos.gov/pubs/newsRoom/pressReleases/2023/PR20230331Rulemaking.html),
[2023 notice of adoption](https://coloradosos.gov/pubs/rule_making/files/2023/20230331CPFNoticeAdoptionSB.pdf),
[Gazette, Mar 27, 2026](https://gazette.com/2026/03/27/federal-judge-upholds-constitutionality-of-colorado-campaign-contribution-limits/).

| Office | Per election (primary, general) | Per cycle (primary + general) |
|---|---|---|
| Governor / Lt. Governor (joint ticket) | $725 | $1,450 |
| Secretary of State, State Treasurer, Attorney General | $725 [UNSURE that they share the governor's figure; the base constitution groups them] | $1,450 |
| State Senate | $225 | $450 |
| State House | $225 | $450 |
| State Board of Education, CU Regent, District Attorney | $225 | $450 |
| County, municipal, special district offices | Not set by Art. XXVIII for local offices; home-rule cities set their own (Denver below) [UNSURE] | |

Notes:
- **Pre-2023 figures** you'll see in older guides: $625 statewide / $200 legislative per election (Ballotpedia
  snapshot) [REPORTED]. Don't use them.
- **Per election vs per cycle.** The constitution's base text is per election (primary and general separately).
  The SOS has an "Election Cycle Contribution Limits" page and one table labels the governor figure "per election
  cycle*" [REPORTED]. How a candidate with no primary, or one who loses the primary, may use the cycle amount is
  explained on [electionCycle.html](https://coloradosos.gov/pubs/elections/CampaignFinance/limits/electionCycle.html),
  which we could not read [UNSURE]. Campaign HQ should model both elections separately and let the treasurer
  confirm the cycle rule.
- **2027 adjustment**: the SOS will run rulemaking in Q1 2027. A campaign for the 2028 cycle must load the new
  figures. Store limits as dated presets with a source link and an "unsure" flag (the parent file's design).
- **Political committees (PACs)** to candidates: the same limits as individuals [UNSURE, from memory of
  Art. XXVIII §3(5)].
- **Businesses that aren't corporations** (sole proprietorships, partnerships) appear on the SOS acceptance chart
  with a per-cycle cap like a person's [REPORTED, [acceptance.html](https://coloradosos.gov/pubs/elections/CampaignFinance/limits/acceptance.html)].
- **Political parties** to candidates: aggregate per-cycle limits that are much higher; figures not found
  [UNSURE]. Limits **to** parties: $4,675 a year from a person, no more than $3,875 to the state party [REPORTED].
- **Voluntary spending limits** (Art. XXVIII §4): a candidate may accept a spending limit; if an opponent who
  didn't accept raises more than a set share of it, the accepting candidate may take double contributions
  [UNSURE, from memory]. 2023 proposed figures: $141,975 State Senate, $102,500 State House [REPORTED, proposal,
  [voluntary.html](https://coloradosos.gov/pubs/elections/CampaignFinance/limits/voluntary.html)].
- **Court status**: limits upheld by a federal district judge, March 2026 [REPORTED, Gazette above]; watch for an appeal.

### 2.2 Small donor committees [REPORTED / UNSURE]

- A small donor committee (SDC) takes money only from natural persons, each giving **no more than $50 a year**
  [UNSURE, from memory of Art. XXVIII §2(14); search could not confirm the $50].
- It may give candidates about ten times the individual limit: **$3,100** to a State Senate, State House, SBOE,
  Regent or DA candidate (2023) [REPORTED, [SOS release](https://www.coloradosos.gov/pubs/newsRoom/pressReleases/2023/PR20230331Rulemaking.html)];
  statewide figure not found [UNSURE]. To parties: $23,600 a year, no more than $19,650 to the state party [REPORTED].
- Unions and member organizations commonly run SDCs; a Democratic campaign in Colorado will often get its largest
  single checks from them. Campaign HQ needs an "SDC" donor type with its own limit row.

## 3. Who can't give, and how gifts are attributed

| Source | Rule | Status |
|---|---|---|
| Corporations (incl. nonprofit corporations) and labor unions | **Prohibited** from contributing to candidate committees (Art. XXVIII §3(4); "corporation" in C.R.S. 1-45-103(7) and CPF Rule 1.4) | [REPORTED, SOS chart] |
| LLCs | **Allowed**, but must give the committee a **written affirmation** that it is eligible, listing the **names and addresses of all individual members**; the gift is **attributed to the members** "reflect[ing] the capital each member ... has invested ... relative to the total" on the date of the gift, and counts against each member's limit (C.R.S. 1-45-103.7(5)). The SOS sample form CPF-9 says "percentage of ownership" instead; the two can differ | [REPORTED, [statute](https://law.justia.com/codes/colorado/2022/title-1/article-45/section-1-45-103-7/), [SOS sample affirmation](https://www.coloradosos.gov/pubs/elections/CampaignFinance/forms/LLC_sample_aff_stmt.pdf)] |
| LLC with a member who couldn't give directly (a corporation, a foreign national) | The LLC can't give [UNSURE, from memory of 1-45-103.7(5)] | [UNSURE] |
| Foreign nationals | Prohibited (SOS training slides; federal 52 U.S.C. 30121 also covers state races, see parent file 1.4) | [REPORTED, [SOS 2022 slides](https://coloradosos.gov/pubs/elections/CampaignFinance/files/lawnChairChats/20220622CPF101NonCandComm.pdf)] |
| Anonymous | Prohibited at **$20 or more** | [REPORTED, [CPF manual](https://www.coloradosos.gov/pubs/elections/CampaignFinance/files/CPFManual.pdf)] |
| Cash | Committees may not **spend** over $100 in cash; a cap on **accepting** cash was not found | [REPORTED / UNSURE] |
| Contributions in another's name; earmarking to evade limits | Prohibited [UNSURE, from memory] | [UNSURE] |
| State contractors (Amendment 54) | Struck down in 2010 (*Dallman v. Ritter*), no state pay-to-play bar on candidate gifts | [UNSURE, from memory] |
| Lobbyists | No session ban found (unlike Connecticut) | [UNSURE] |

**ActBlue**: Colorado Democrats raise mostly through ActBlue. How TRACER wants conduit gifts shown (original donor
itemized with ActBlue as the intermediary, vs ActBlue as the contributor) was not found [UNSURE]; check the CPF manual's
"earmarked / intermediary" section before building the import.

## 4. Reporting

### 4.1 Itemization [REPORTED]

From the [CPF manual](https://www.coloradosos.gov/pubs/elections/CampaignFinance/files/CPFManual.pdf) and the
[Legislative Council's disclosure memo](https://content.leg.colorado.gov/sites/default/files/overview_of_candidate_disclosure_requirements_memo_2016.pdf):

- Contributions **under $20**: reported as a total, not itemized.
- **$20 or more**: itemized with the contributor's **name and address** (the manual's wording says "$20 or more";
  whether this is per gift or aggregate is [UNSURE]; build per-gift and aggregate both and flag).
- **$100 or more** from a natural person (money or in-kind): also **occupation and employer**.
- Expenditures: itemized at $20 or more [UNSURE].
- There is no federal-style "best efforts" safe harbor text in what we found [UNSURE]; Campaign HQ should still ask
  for employer/occupation on every form and follow up on gifts of $100+ that lack it.

### 4.2 Filing schedules [REPORTED unless marked]

**2026 (state candidates on the ballot)**, "frequent" schedule (CPF Rule 1.11 / C.R.S. 1-45-108(2)), from the
[2026 state frequent calendar](https://www.sos.state.co.us/pubs/elections/CampaignFinance/calendars/2026/stateFrequent.html):
reports due May 4 (covering to Apr 29), Jun 1, Jun 15, Jun 29 (primary Jun 30, 2026), Aug 3, Sep 8, Sep 21,
Oct 19, Nov 2 (general Nov 3, 2026), Dec 8. Two October rows (an Oct 6 report, Oct 4 start of the 30-day window)
appear in one version and not another: check the PDF.

**2027 (off year)**: state candidate committees not on a ballot file on the **infrequent / quarterly** schedule
(by analogy with the [2025 state infrequent quarterly calendar](https://coloradosos.gov/pubs/elections/CampaignFinance/calendars/2025/2025StateInfrequentQtrly.pdf),
whose first report was Jan 15, 2026 for Oct 1 to Dec 31, 2025). Expect **Jan 15, 2027** for Q4 2026, then
Apr 15, Jul 15, Oct 15, 2027 and Jan 15, 2028 [UNSURE until the 2027 calendar is posted].

**2028 cycle**: the frequent schedule should resume about six months before the primary; Colorado's primary is the
last Tuesday in June (**June 27, 2028** [UNSURE]); general **Nov 7, 2028**. Load dates from the SOS's 2028 calendar
when published; never compute them ourselves without the treasurer confirming.

**Local candidates** (county, municipal, special district) have their own calendars (e.g. the
[2026 county frequent calendar](https://www.sos.state.co.us/pubs/elections/CampaignFinance/calendars/2026/countyFrequent.html))
and municipal candidates usually file with the **city clerk**, not TRACER [UNSURE]. Denver has its own system (section 8).

### 4.3 24-hour major contributor reports [REPORTED]

From the SOS's [24 and 48 hour reports training (Oct 2023)](https://www.coloradosos.gov/pubs/elections/CampaignFinance/files/lawnChairChats/20231004-24And48HourReports.pdf)
and [supplemental reports page](https://coloradosos.gov/pubs/elections/CampaignFinance/calendars/2024/supplementalReports.html):
- A **major contribution** is any monetary or in-kind contribution of **$1,000 or more**, **including a candidate's
  loan to their own committee**.
- Window: the **30 days before the primary** (ending the day before) and again the **30 days before the general**.
- Report it **within 24 hours** of receipt, separately from regular reports.
- (Independent expenditures of $1,000+ have their own 48-hour reports; that's for outside groups.)

### 4.4 Candidate loans and self-funding [REPORTED / UNSURE]

- No limit on what a candidate gives or lends their own committee
  ([SOS 2023 school board slides](https://coloradosos.gov/pubs/elections/CampaignFinance/files/lawnChairChats/2023SchoolBoardPresentation.pdf)) [REPORTED].
- Loans are reported with source, amount, date and balance (TRACER's loan records carry those fields,
  [loan search](https://tracer.sos.colorado.gov/PublicSite/SearchPages/LoanSearch.aspx)) [REPORTED].
- Loans from others (e.g. a bank) count as contributions unless made in the ordinary course of business [UNSURE].
- Repayment limits and how unpaid loans are treated after the election: not found [UNSURE].

## 5. TRACER (filing system)

- **Who files**: the candidate committee files in TRACER through its own login; a committee registers a
  **registered agent** who is responsible for filings [UNSURE on the exact split between candidate and agent;
  the candidate affidavit is also filed electronically in TRACER, per the [CPF manual](https://www.coloradosos.gov/pubs/elections/CampaignFinance/files/CPFManual.pdf)].
  Campaign HQ never holds the TRACER login.
- **Upload vs typing**: an SOS 2022 training deck lists **Excel spreadsheet and XML import** as options, says to
  **contact the support team for the specification documents and templates**, and recommends manual entry
  ([SOS 2022 presentation](https://coloradosos.gov/pubs/elections/CampaignFinance/files/lawnChairChats/20220713IssuesCommPresentation.pdf)) [REPORTED].
  TRACER's help also has a [Contribution Validation](https://tracer.sos.colorado.gov/CampaignFinance/WebHelp/CanCom/Committee/Contribution_Validation.htm) page [REPORTED, unread].
- **Public data**: TRACER offers CSV downloads of contributions, expenditures and loans per year
  ([data download](https://tracer.sos.colorado.gov/PublicSite/DataDownload.aspx), [file key, rev. 07/2011](https://tracer.sos.colorado.gov/PublicSite/Resources/DownloadDataFileKey.pdf))
  [REPORTED]. That's the **export** layout, useful for field names and for researching donors' giving history, not
  a confirmed import spec.
- **What this means**: Campaign HQ can produce a **"TRACER-ready" spreadsheet** (one row per itemized gift with the
  fields above) right away, and an exact Excel/XML import file once the SOS sends the spec. Ask
  cpfhelp@coloradosos.gov for: the contribution, expenditure and loan import specs (Excel and XML), templates, and
  how conduit (ActBlue) gifts and LLC attributions are entered.

## 6. Disclaimers

- **"Paid for by"**: C.R.S. 1-45-108.3 (rewritten by HB19-1318, effective Aug 2, 2019) requires a disclaimer that
  meets the content, size, duration and placement rules in **1-45-107.5(5)**: the name of the person who paid, and,
  if that payer is **not a natural person**, the name of a **registered agent** (sample: "Paid for by [committee].
  Registered Agent: [name]") [REPORTED, [SOS disclaimer guidance](https://www.coloradosos.gov/pubs/elections/CampaignFinance/files/DisclaimerStatementsGuidance.pdf),
  [statute history](https://law.justia.com/codes/colorado/2020/title-1/article-45/section-1-45-108-3/)].
- **Thresholds**: required on electioneering communications at any cost; on independent expenditures over $1,000.
  For candidate committees, the SOS "has previously issued guidance that **all campaign communications should
  include a disclaimer statement, regardless of cost**" [REPORTED, same guidance].
- **Digital**: online communications that can't fit the disclaimer must link to a page that shows it prominently
  (1-45-107.5(5)(c)); covered channels include "otherwise distributed" and "streamed online for a fee"
  [REPORTED, [SOS 2023 disclaimer slides](https://coloradosos.gov/pubs/elections/CampaignFinance/files/lawnChairChats/20230810DisclaimerStmts2023.pdf)].
- **Texts**: no Colorado rule specific to SMS found [UNSURE]. Default: "Paid for by [committee]" in every campaign
  text (it fits: ~40 characters) plus STOP language; TCPA and 10DLC rules from the parent file still apply.
- Print size, video duration and audio rules: in 1-45-107.5(5), not read [UNSURE]; use the federal standard
  (readable, 4 seconds on video, spoken on audio) as the floor until checked.
- **AI deepfakes** (HB24-1147, effective Jul 1, 2024): a communication about a candidate that includes a deceptive
  AI-made or AI-altered image, audio or video must carry a clear disclosure (and metadata identifying the tool and
  creation time); harmed candidates can sue; complaints go to the SOS [REPORTED, [bill page](https://leg.colorado.gov/bills/hb24-1147),
  [SOS release](https://coloradosos.gov/pubs/newsRoom/pressReleases/2024/PR20240528Deepfakes.html),
  [AG advisory](https://coag.gov/app/uploads/2024/09/Public-Advisory-Deep-Fakes-9-9-2024.pdf)]. Euclidean's ad
  machine already never fakes a face or voice; any AI-generated imagery in a Colorado ad needs this label.

## 7. Voter file

- The SOS sells the **Statewide Registered Voter List (EX-003) for $50** and a Master Voter History export
  (EX-002) for $50; a recurring-update subscription exists [REPORTED, [SOS fee schedule](https://coloradosos.gov/pubs/info_center/fees/elections.html),
  [data request form](https://www.coloradosos.gov/pubs/elections/forms/dataRequests.pdf)].
- Contents: full name, residential address, party and date of affiliation, phone number if the voter gave one,
  year of birth, vote history [REPORTED, [SOS voter data FAQ](https://www.coloradosos.gov/pubs/elections/FAQs/VoterRegistrationData.html), [NCSL table](https://www.ncsl.org/research/elections-and-campaigns/access-to-and-use-of-voter-registration-lists.aspx)].
- **Use**: "May only be used for election-related, scholarly, journalistic, political or governmental purposes and
  may not be used for personal, private or commercial purposes" (NCSL's summary, citing C.R.S. 1-2-302, 1-2-227,
  24-30-2108 and 24-72-204) [REPORTED]. The exact statutory wording and penalty were not found; 1-2-227 itself
  appears to be about the county clerk's custody of records [REPORTED], so the use limit is probably elsewhere
  (1-2-302 or the public-records act) [UNSURE]. The requester signs an affirmation on the request form [UNSURE].
- **Confidential voters** (Address Confidentiality Program, C.R.S. 24-30-2108) are withheld [UNSURE].
- **For this campaign**: this list is the cheap alternative to a VAN voter-file license. Campaign HQ can import the
  CSV, dedupe against contacts, and use it for canvassing, mail and calls. Phones are sparse; there are no
  modeled scores. Keep it inside the campaign (no resale, no commercial use, no handing to a vendor for other
  clients); log who exported it.

## 8. Denver (only if the race is a Denver municipal one)

Denver's municipal elections are in odd years (next: **April 2027** [UNSURE on the date]) and use the **Fair
Elections Fund** [REPORTED, [Denver Clerk FEF page](https://www.denvergov.org/Government/Agencies-Departments-Offices/Agencies-Departments-Offices-Directory/Denver-Clerk-and-Recorder/Fair-Elections-Fund),
[Denver campaign finance](https://denvergov.org/Government/Agencies-Departments-Offices/Agencies-Departments-Offices-Directory/Denver-Clerk-and-Recorder/Recording-Division/Campaign-Finance),
[Denverite Aug 2026](https://denverite.com/2026/08/17/denver-fair-elections-fund-2027/), [Axios](https://www.axios.com/local/denver/2025/01/29/denver-public-financing-laws-revamp)]:

| 2027 office | Participating limit | Non-participating limit |
|---|---|---|
| Mayor | $595 | $1,190 |
| City Council at-large | $415 | $835 |
| City Council district | $235 | $475 |

- Match: the first **$50** from each Denver resident, **9 to 1**. Qualify with **100** Denver-resident gifts of at
  least $5 (**250** for mayor) and take part in a Clerk debate. Participants can't take PAC money.
- Denver SDCs may give 10x the individual limit.
- 2025 ordinance changes (CB24-1676) **banned anonymous gifts and LLC/business money** [REPORTED, [Gazette, Feb 2025](https://gazette.com/2025/02/19/denver-amends-campaign-finance-ordinance-to-ban-anonymous-donations/)]: stricter than the state's LLC rule.
- Denver filings go to the Clerk's own system, not TRACER [UNSURE].

## 9. If the race is federal

A Colorado candidate for **US House or US Senate** follows **FEC** rules only: $3,500 per election (2025-2026),
$200 itemization, quarterly reports, 48-hour notices, .fec filing; see Part 1 and Part 2 of
[compliance-finance.md](compliance-finance.md). Colorado's limits, TRACER and the $20 itemization line don't apply to
the federal committee. State disclaimer law is preempted for federal communications. The voter-file use rules in
section 7 still apply to the list itself.

---

## 10. What Campaign HQ should do for a Colorado state campaign

### 10.1 Check, warn, prepare (safe to automate)

| Feature | Rule |
|---|---|
| Colorado limit preset: per office tier ($725 / $225 per election, 2023-2026), primary and general tracked separately, a "cycle" view, source link, dated, **"expires Q1 2027"** banner until the treasurer loads the new figures | 2.1 |
| Donor types: individual, SDC (own limit), PAC, party, non-corporate business, LLC (attributed), candidate | 2.1, 2.2, 3 |
| **Block-style warnings** (never auto-reject): corporation / union / nonprofit-corporation names ("Inc", "Corp", "Co.", "Local ###"); foreign address or non-US passport flag; anonymous $20+; cash in/out over $100 | 3 |
| **LLC workflow**: no deposit sign-off until an affirmation with all members is attached; split the gift across members by capital share; check each member's own limit | 3 |
| Itemization at **$20**, employer/occupation required at **$100** from people; follow-up drafts for missing fields | 4.1 |
| **24-hour major contributor watch**: $1,000+ (including candidate loans and in-kind) in the 30 days before primary and general, with a countdown and a report draft | 4.3 |
| Report calendar loaded from the SOS calendar (2027 quarterly, 2028 frequent), with the treasurer confirming each date | 4.2 |
| **TRACER-ready export** (spreadsheet now; Excel/XML once the SOS sends the spec), plus a report preview that ties to cash on hand | 5 |
| ActBlue import that keeps the original donor and the conduit, so either TRACER convention can be produced | 3 |
| Disclaimer checker on ads, mailers, web pages, emails and texts: "Paid for by" + **Registered Agent** line; link fallback for small digital ads; deepfake label check on AI imagery | 6 |
| Voter-file import of the $50 SOS list with a use-restriction notice, export log, no sharing outside the campaign | 7 |
| Denver preset (participating / not, 9:1 match tracker, LLC ban) only if the campaign is a Denver race | 8 |

### 10.2 Stays with the treasurer / registered agent

- Deciding whether a gift is legal; refunding; LLC attribution sign-off.
- Holding the TRACER login; filing every report, 24-hour report and amendment; the candidate affidavit.
- Confirming the per-election vs per-cycle rule and the 2027 limits.
- Accepting or declining voluntary spending limits; Fair Elections Fund certification (Denver).
- Signing the voter-list request and its use affirmation.
- Answering SOS complaints or notices.

Every Colorado screen should carry the parent file's notice: "This is a tool to help your treasurer. It is not
legal advice and it does not file anything."

### 10.3 Open questions (read once coloradosos.gov is allowed)

1. The current [limits table](https://coloradosos.gov/pubs/elections/CampaignFinance/limits/contributions.html) and
   [election-cycle page](https://coloradosos.gov/pubs/elections/CampaignFinance/limits/electionCycle.html): per election
   or per cycle; statewide offices other than governor; PAC and party limits; no-primary and primary-loser rules.
2. The **Q1 2027 adjustment** (CPF Rule 10.17 rulemaking notice) for the 2028 cycle.
3. SDC definition ($50/yr?) and statewide SDC limit (Art. XXVIII §2(14), §3(2)).
4. 8 CCR 1505-6 and the CPF manual: itemization per gift vs aggregate; expenditure itemization; cash acceptance cap;
   conduit/ActBlue reporting; loans from others; LLCs with corporate or foreign members.
5. The **2027 and 2028 filing calendars**.
6. **TRACER import specs** (email cpfhelp@coloradosos.gov): Excel and XML layouts, templates, who may file.
7. C.R.S. 1-45-107.5(5) text: print size, video/audio rules, text messages.
8. The voter-list statute and the request form's affirmation and penalty wording.
9. Denver: 2027 election date, the Clerk's current handbook, filing system, and the LLC/business ban text.
10. Whether the March 2026 ruling on Colorado's limits was appealed.
