# Compliance guardrails for Campaign HQ: DM automation and donor-data dashboards

Research notes dated 2026-12-20. This is product research, not legal advice. Anything marked "counsel" must be confirmed by the campaign's lawyer, and anything about money by its treasurer, before the campaign relies on it.

## How to read this file

Every load-bearing fact carries one of three tags.

| Tag | Meaning in this file |
|---|---|
| **[VERIFIED]** | The primary text was read in full this session. |
| **[REPORTED]** | Seen only as a search-result summary this session (even when the result was an official page), or in a secondary source. Not read in full. |
| **[UNSURE]** | From the researcher's memory (training data to about mid-2026) or our own inference. Not confirmed this session. The link next to it is the official page where it should be confirmed; those links were written from memory and were not opened. |

**Why so much is [UNSURE]. Read this before trusting any number.** Three things limited the session:

1. Direct page reads were blocked. The session's network allowlist does not include `leginfo.legislature.ca.gov`, `www.fec.gov`, `developers.facebook.com` or any other government or Meta host, so no official page could be opened in a browser-like way.
2. A legal database connector (Legal Data Hunter, which mirrors official statute and regulation text) worked for seven documents and then hit its free daily quota (resets 2026-12-21 08:45 UTC). Those seven are the only [VERIFIED] items: California Business and Professions Code 17940 to 17943, and 11 CFR 104.15, 110.4 and 110.20.
3. Web search shares one budget across every research agent in this run. About 8 of roughly 45 search attempts from this agent ran. Each one that ran is cited below.

The guardrail **design** in sections 1.4 and 6 is deliberately the cautious choice wherever the law could not be confirmed, so it is safe to build from now. The **numbers** in section 4 and the Meta details in section 2 must be checked against the linked official pages before they are loaded into the product. "Open questions" at the end is the checklist for that pass; with network access to the named sites it is about an hour of work.

## Bottom line

1. **Bot disclosure ships ON and cannot be switched off.** California makes it unlawful to use an undisclosed bot to talk with a person in California "to influence a vote in an election", and says a person "shall not be liable under this section if the person discloses that it is a bot". [VERIFIED, Cal. Bus. & Prof. Code 17941] Meta's own policy asks for the same disclosure at the start of a chat, after a long gap, and when a chat goes from a person back to automation. [REPORTED] One sentence at those three moments, plus a fixed truthful answer to "are you a bot?", covers every state law found. Default line: `Hi! This is {campaign_name}'s automated assistant. I'm a bot, not a person. Reply HUMAN to reach our team or STOP to opt out.`
2. **The foreign national ban binds every campaign, federal, state or local, and it covers asking, not only accepting.** "No person shall knowingly solicit, accept, or receive" such a contribution, "knowingly" includes ignoring red flags such as a foreign address, and helping is also barred. [VERIFIED, 11 CFR 110.20] The chat never opens with an ask, attaches an eligibility line to every donation link, and stops and hands to a person when someone signals they are not a citizen or green card holder.
3. **The campaign's own ActBlue records are fine to use. Contributor data copied from FEC reports is not**, for soliciting or for any commercial purpose. [VERIFIED, 11 CFR 104.15] Only the campaign's own data enters the contacts table, every row records its source, and the FEC connector pulls committee totals only.
4. **Limits and thresholds are dated presets, never constants.** Federal: $3,500 per election for 2025 to 2026; the 2027 to 2028 figure is not published yet. [REPORTED, fec.gov] Connecticut 2026 Citizens' Election Program: qualifying gifts of $5 to $340; State Senate $20,100 from at least 300 residents of district towns; State House $6,700 from at least 150; full general grants up to $131,155 and $38,575. [REPORTED, SEEC] New York 2026 state match: 12 to 1, 9 to 1, 8 to 1 tiers on the first $250 for legislative races, 6 to 1 statewide; thresholds $12,000 from 150 (Senate) and $6,000 from 75 (Assembly). [REPORTED, PCFB] Contribution limits by office for both states, and several New York City figures, are from memory only. [UNSURE]
5. **Meta's 24-hour window is the engine's clock.** Automation runs only inside it; a person may reply for up to 7 days using the Human Agent tag; three older message tags stopped working on April 27, 2026. [REPORTED, 2026 industry guides, not Meta's own page] Never ask for card or bank numbers in chat. [UNSURE] Honour STOP at once, everywhere. [UNSURE on Meta's wording, but it is the only safe design]
6. **Do not build on WhatsApp.** Its business policy is believed to exclude political parties, candidates and campaigns from the API product. [UNSURE, from memory; could not be searched]
7. **"Paid for by" travels with every donation link and every broadcast**, and the wording switches by preset (federal, Connecticut, New York). Whether an unpaid DM legally needs one is not settled anywhere we could find, so the default is the cautious one, and a flow with a donation link cannot be published until the line is filled in. [UNSURE on the underlying rules]
8. **Federal cash and anonymous limits are $100 and $50.** [VERIFIED, 11 CFR 110.4(c)] State rules differ and are in the presets. [UNSURE]
9. **Privacy: design out the risky data.** Campaigns are mostly outside CCPA-style privacy acts but inside breach-notification laws (Connecticut 60 days, New York 30 days). [UNSURE] Store no passwords (passkeys or Google sign-in), no card data, and no immigration-status field, and a donor-list incident stays mostly outside the legal notification triggers.
10. **No federal rule requires an "AI" label on campaign messages as far as known, but states regulate deepfakes.** [UNSURE] Default: no AI-generated images, audio or video of real people in anything the product sends.

## 1. Bot-disclosure laws that reach automated political chat

Short version: only California has a bot law that names elections. Every other state law found here is written around "consumer transactions", "trade and commerce" or "companion" chatbots, so its reach over a campaign's DM assistant is arguable rather than clear. One plain disclosure at the start of every automated conversation, plus a truthful answer whenever someone asks, satisfies all of them. That is why the guardrail ships ON and cannot be switched off.

### 1.1 California: Business and Professions Code sections 17940 to 17943 (SB 1001 of 2018, the "B.O.T. Act")

Text below was read in full this session (official leginfo text, snapshot dated 2026-04-04, through the Legal Data Hunter copy; source: [leginfo, BPC 17941](https://leginfo.legislature.ca.gov/faces/codes_displaySection.xhtml?lawCode=BPC&sectionNum=17941.)).

| Section | What it says | Tag |
|---|---|---|
| 17940(a) | "Bot" means "an automated online account where all or substantially all of the actions or posts of that account are not the result of a person." | [VERIFIED] |
| 17940(b) | "Online" means "appearing on any public-facing Internet Web site, Web application, or digital application, including a social network or publication." | [VERIFIED] |
| 17940(c) | "Online platform" means a public-facing site or app "that has 10,000,000 or more unique monthly United States visitors or users for a majority of months during the preceding 12 months." | [VERIFIED] |
| 17940(d) | "Person" covers natural persons, companies, associations, governments "or other legal entity or any combination thereof." | [VERIFIED] |
| 17941(a) | "It shall be unlawful for any person to use a bot to communicate or interact with another person in California online, with the intent to mislead the other person about its artificial identity for the purpose of knowingly deceiving the person about the content of the communication in order to incentivize a purchase or sale of goods or services in a commercial transaction or to influence a vote in an election. A person using a bot shall not be liable under this section if the person discloses that it is a bot." | [VERIFIED] |
| 17941(b) | "The disclosure required by this section shall be clear, conspicuous, and reasonably designed to inform persons with whom the bot communicates or interacts that it is a bot." | [VERIFIED] |
| 17942 | Duties are cumulative with other law; provisions are severable; "This chapter does not impose a duty on service providers of online platforms, including, but not limited to, Web hosting and Internet service providers." | [VERIFIED] |
| 17943 | "This chapter shall become operative on July 1, 2019." | [VERIFIED] |

What that means for Campaign HQ:

- **Who is covered.** Any "person" (a committee is one) who uses a bot to talk with "another person in California". There is no requirement that the sender be in California. A Connecticut or New York campaign is covered the moment a Californian messages its Instagram or Facebook account. [VERIFIED, reading of the text above]
- **Trigger.** All of: a bot; intent to mislead about its artificial identity; purpose of knowingly deceiving about the content; and the aim of influencing a vote in an election (or a commercial sale). A campaign assistant that answers questions about the candidate and asks for support is squarely in the "influence a vote" lane. [VERIFIED, reading of the text]
- **What disclosure is enough.** Saying it is a bot, in a way that is "clear, conspicuous, and reasonably designed to inform". Disclosure is a complete defence ("shall not be liable under this section if the person discloses that it is a bot"). The statute sets no wording, no timing and no frequency. [VERIFIED]
- **Gap not to rely on.** "Bot" is defined at the account level ("all or substantially all of the actions or posts of that account"). A campaign account where people post and only DMs are automated may sit outside the literal definition. That is an argument for a lawyer after the fact, not a reason to skip the disclosure. [UNSURE, our reading; no case law checked]
- **Enforcement.** The chapter itself has no penalty clause and no private right of action. [VERIFIED, nothing in sections 17940 to 17943] Commentary at the time of passage said enforcement runs through California's Unfair Competition Law (Attorney General and local prosecutors, civil penalties per violation). [UNSURE, from memory of law-firm commentary such as [Perkins Coie](https://perkinscoie.com/insights/blog/i-am-robot-californias-new-law-requires-disclosure-use-bots) and [DWT](https://dwt.com/blogs/artificial-intelligence-law-advisor/2019/07/is-there-anybody-behind-that-bot); not re-read this session]

**Pending change to watch: AB 410 (2025 to 2026 session, "Bots: disclosure").** It would amend sections 17940 to 17942 and replace 17943. [REPORTED, [LegiScan](https://legiscan.com/CA/bill/AB410/2025)] The last official status a search could see was "held under submission" in the Senate Appropriations Committee on August 29, 2025. [REPORTED, [leginfo bill status](https://leginfo.legislature.ca.gov/faces/billStatusClient.xhtml?bill_id=202520260AB410)] Search results for 2026 conflict: one court-legislation tracker shows the word "CHAPTERED" near AB 410 but mixes several bills on the same page, and one private site claims it is "in force". [REPORTED, conflicting] The official code text snapshot of April 4, 2026 still shows the original 2018 wording. [VERIFIED] From memory, the 2025 drafts would have required a bot to say it is a bot at first contact, to answer truthfully when asked whether it is a bot or a human, and never to deny being a bot, without the "intent to mislead" and "influence a vote" limits. [UNSURE] Our defaults in section 1.4 already meet that stricter standard, so the product does not depend on how AB 410 ended. **Counsel: confirm AB 410's final status on leginfo and, if chaptered, its operative date.**

Related California laws that do **not** change the default: SB 243 of 2025 (companion chatbots, in force January 1, 2026) targets chatbots built to act as companions and excludes customer-service style bots [UNSURE, from memory; confirm at [leginfo](https://leginfo.legislature.ca.gov/)]. Keep the campaign assistant scoped to campaign questions so it never looks like a "companion".

### 1.2 Other states (status as best known on 2026-12-20)

| State | Law | Who is covered | Trigger | What disclosure is enough | Tag |
|---|---|---|---|---|---|
| Utah | Artificial Intelligence Policy Act, Utah Code 13-75-101 and following (SB 149 of 2024, narrowed by SB 226 of 2025) | A "supplier" using generative AI to interact with a person in a "consumer transaction" (Utah consumer sales law); stricter duty for licensed occupations | Ordinary suppliers: only when the person clearly asks whether they are talking to AI. Licensed occupations: at the start of a "high-risk" interaction | Clear and conspicuous statement that it is generative AI and not a human. A safe harbour applies if the AI itself clearly says so at the outset and throughout | [UNSURE, from memory; confirm at [le.utah.gov, 13-75-103](https://le.utah.gov/xcode/Title13/Chapter75/13-75-S103.html)] |
| Colorado | Colorado AI Act, SB 24-205 (2024), **replaced in 2026 by SB 26-189** | The 2024 act (C.R.S. 6-1-1704, from memory) required anyone offering an AI system "intended to interact with consumers" to tell Colorado consumers so. The 2026 replacement is described as a lighter framework built around automated decision-making, with obligations from January 1, 2027 | 2024 act: any interaction unless obvious to a reasonable person. Whether SB 26-189 keeps a chatbot-disclosure duty was **not confirmed** | 2024 act: tell the consumer they are interacting with an AI system | [REPORTED for the history: start delayed to June 30, 2026 by SB 25B-004; SB 26-189 signed May 14, 2026, repealing and replacing; enforcement also paused by an April 27, 2026 court order in X.AI LLC v. Weiser. Sources: [Arnold & Porter, July 2026](https://www.arnoldporter.com/en/perspectives/advisories/2026/07/colorado-narrows-its-ai-law-but-the-ftc-says-thats-not-enough), [aicomplianceatlas](https://aicomplianceatlas.com/law/colorado-ai-act). Secondary sources disagree on whether the 2024 act was ever technically in force. Confirm at [leg.colorado.gov](https://leg.colorado.gov/)] |
| Maine | LD 1727 of 2025, "An Act to Ensure Transparency in Consumer Transactions Involving Artificial Intelligence" | A person using an AI chatbot "in trade and commerce" with a consumer | When a reasonable consumer could be misled into thinking they are dealing with a human | Clear and conspicuous notice that the consumer is not engaging with a human. Enforced by the Attorney General under the Unfair Trade Practices Act | [UNSURE, from memory; confirm at [legislature.maine.gov, LD 1727](https://legislature.maine.gov/legis/bills/display_ps.asp?LD=1727&snum=132)] |
| New York | General Business Law article 47 ("AI companion models"), in force November 5, 2025 | Operators of "AI companions" (systems that simulate an ongoing human-like relationship) | Every interaction with an AI companion | Notice at the start and at least every three hours that the user is not talking to a human, plus self-harm safeguards | [UNSURE, from memory; confirm at [nysenate.gov, GBS article 47](https://www.nysenate.gov/legislation/laws/GBS/A47)] |
| New York | Election Law 14-106(5), "materially deceptive media" (2024) | Anyone distributing deepfake-style political media | Manipulated image, audio or video of a candidate in a political communication | A printed or spoken notice that the media has been manipulated | [UNSURE, from memory; confirm at [nysenate.gov, ELN 14-106](https://www.nysenate.gov/legislation/laws/ELN/14-106)]. About media, not chat |
| New Jersey | No enacted general bot-disclosure statute was found | n/a | n/a | n/a | [UNSURE. One search attempt was blocked by the session's search budget. Bills modelled on California's law have been introduced in past sessions (from memory). Confirm at [njleg.gov](https://www.njleg.gov/)] |
| Illinois | No enacted general chatbot-disclosure statute was found. A 2025 law bars AI therapy services (not relevant here) | n/a | n/a | n/a | [UNSURE, from memory; a House bill adding chatbot disclosure to the Consumer Fraud Act was pending in 2025. Confirm at [ilga.gov](https://www.ilga.gov/)] |
| Texas | Texas Responsible AI Governance Act (HB 149), in force January 1, 2026 | State agencies and certain health-care uses | Government or health-care AI interaction with a consumer | Disclosure of AI | [UNSURE, from memory]. Does not reach a private campaign |
| Several states | "Companion chatbot" and minor-safety laws passed in 2025 and 2026 | Operators of companion chatbots | Companion-style interaction | Periodic "this is AI" notices | [UNSURE, from memory]. Out of scope if the assistant stays a campaign help desk |

Federal backdrop: there is no federal bot-disclosure statute. [UNSURE, from memory] Deceptive bot use by a business can be pursued under section 5 of the FTC Act, which does not normally reach a campaign committee itself but does reach vendors. [UNSURE] A December 2025 executive order told federal agencies to challenge some state AI laws; it does not by itself cancel any of the laws above, and its status at the end of 2026 was not checked. [UNSURE]

### 1.3 Why one default covers all of them

| Requirement | Strictest version found | How the default meets it |
|---|---|---|
| Say it is a bot | California: clear, conspicuous, reasonably designed to inform | First automated message of every conversation names itself as automated and "a bot, not a person" |
| Say it early | Colorado: on interaction. Meta's own policy (section 2): at the start, after a long gap, and when a chat goes from a person back to automation | Disclosure is injected by the engine, not by the flow author, at those three moments |
| Tell the truth when asked | Utah: on a clear request. AB 410 drafts: always answer truthfully | A fixed, non-AI reply fires on "are you a bot / a real person / human / AI" in any flow. The language model is never allowed to answer that question itself |
| Keep saying it | New York companion rule: every three hours (not applicable, used as a ceiling) | Re-disclose when 24 hours have passed since the last disclosure in that thread |
| Do not pretend to be a named human | All | Automated messages are never signed with a person's name. Human replies from the inbox are tagged internally and may be signed |

### 1.4 Proposed default strings (bot disclosure)

No em dashes, plain words, under 160 characters where possible so the same strings work for SMS later.

| Key | Default text | When it is sent |
|---|---|---|
| `bot.disclosure.first` | `Hi! This is {campaign_name}'s automated assistant. I'm a bot, not a person. Reply HUMAN to reach our team or STOP to opt out.` | First automated message in a thread; again if 24 hours have passed since the last disclosure |
| `bot.disclosure.identity` | `I'm an automated assistant for {campaign_name}, not a person. Reply HUMAN and someone from our team will get back to you.` | Any time the person asks whether they are talking to a bot, AI or a real person. Fixed reply, never generated |
| `bot.disclosure.handback` | `You're back with our automated assistant. Reply HUMAN anytime to reach a person.` | When a conversation returns from a human agent to automation |
| `bot.disclosure.comment_reply` | `Thanks for your comment! This is an automated message from {campaign_name}. Reply here and we can help.` | Private reply sent because of a comment trigger |
| `bot.human.ack` | `Got it. A person from {campaign_name} will reply here as soon as they can. Automated replies are paused for now.` | After HUMAN |

Rules the engine enforces: `{campaign_name}` is required before any flow can go live; the words "automated" and "bot" cannot be edited out of `bot.disclosure.first`; a flow author can add text after the disclosure but cannot reorder it behind a question or a donation ask.

## 2. Meta's own rules for automated messaging (Messenger, Instagram, WhatsApp)

Honesty note: Meta's developer site could not be opened from this session, and searches limited to it did not get through the search budget. The points below rest on one search that returned third-party 2026 guides (tagged [REPORTED]) and on memory of Meta's Developer Policies (tagged [UNSURE]). Before launch, someone must open the three Meta pages listed at the end of this section and tick each row.

### 2.1 Disclosure of automation

- Meta's messaging policy says, as quoted by a 2026 guide: "When required by applicable law, automated chat experiences must disclose that a person is interacting with an automated service". [REPORTED, [fansnetwork guide](https://fridai.fansnetwork.ai/en/blog/messenger-instagram-24-hour-rule); matches memory of [Meta Developer Policies](https://developers.facebook.com/devpolicy/)]
- The disclosure belongs at three moments: at the start of a conversation, after a long gap, and when a chat goes from a person back to automation. [REPORTED, same search; matches memory of the [Messenger Platform policy overview](https://developers.facebook.com/docs/messenger-platform/policy/policy-overview/)]
- Meta recommends disclosing everywhere, not only where the law requires it, and its examples include wording such as "You are talking to a bot". One guide says Meta names California and Germany as places where it is required. [REPORTED for the recommendation; UNSURE for the named places and the example wording]

Default: section 1.4. The engine sends the disclosure at exactly those three moments.

### 2.2 The 24-hour standard messaging window

| Rule | Detail | Tag |
|---|---|---|
| Standard window | A Page or Instagram professional account may reply, including with automation, for 24 hours after the person's last message. Each new message from the person restarts the clock | [REPORTED, 2026 guides: [zoye](https://www.zoye.io/blog/facebook-messenger-automation), [pilotdm](https://www.pilotdm.com/blog/what-facebook-messenger-automation-does-meta-allow-(2026))] |
| Human Agent tag | Lets a **person** (not automation) answer up to **7 days** after the last user message. Needs the Human Agent permission from Meta App Review. "Never for automated messages" | [REPORTED, [replyninja](https://replyninja.net/blog/messenger-message-tags-2026/)] |
| Retired tags | Since April 27, 2026 Meta rejects the tags `CONFIRMED_EVENT_UPDATE`, `ACCOUNT_UPDATE` and `POST_PURCHASE_UPDATE` (error 100). Do not build on them | [REPORTED, [replyninja](https://replyninja.net/blog/messenger-message-tags-2026/); confirm in Meta's [message tags reference](https://developers.facebook.com/docs/messenger-platform/send-messages/message-tags/)] |
| Outside the window | No promotional or fundraising content unless the person has opted in to Meta's own subscription product for that (Marketing Messages, formerly Recurring Notifications) or the message is a paid sponsored message | [UNSURE, from memory] |
| Comment to DM | A private reply may be sent once to a person who commented, within 7 days of the comment. The window only opens fully when the person answers | [UNSURE, from memory of the Instagram and Messenger private replies docs] |

Defaults: the engine tracks `window_expires_at` per thread; any automated step scheduled after expiry is dropped, not queued; broadcasts go only to people inside the window or with a live Meta marketing-message opt-in; the inbox shows a clear "window closed, a person can still reply for N days" state and applies the Human Agent tag only to messages typed by a signed-in human.

### 2.3 Opt-out handling

- Developers must respect every request, made in Messenger or anywhere else, to block, stop or opt out of being messaged. [UNSURE, from memory of the Messenger section of the [Developer Policies](https://developers.facebook.com/devpolicy/); the one search that ran found no source on this]
- People can also stop a Marketing Messages subscription from Meta's own interface, and the business is told by webhook. [UNSURE, from memory]

Defaults: STOP, UNSUBSCRIBE, CANCEL, END, QUIT and "opt out" in any case stop all automation and broadcasts for that person at once, on every channel; the confirmation in section 6 is the last automated message; Meta's own opt-out webhook writes to the same table; an email or verbal request can be entered by staff ("opted out off-platform"); nobody can re-subscribe a person except the person (START).

### 2.4 Human escalation

- No Messenger or Instagram rule that *requires* a human path was confirmed this session. [UNSURE] WhatsApp's business policy does require clear escalation paths when automation is used (from memory). [UNSURE]
- The tools exist either way: the Handover Protocol passes a thread between an automation app and an inbox, and the 7-day Human Agent tag exists for the human reply. [UNSURE on mechanics; REPORTED on the tag]

Default: HUMAN (or "agent", "person", "real person", "talk to someone") pauses automation on that thread, notifies the team, and shows the 7-day countdown in the inbox. Automation stays paused until a team member hands the thread back, which triggers `bot.disclosure.handback`.

### 2.5 Content restrictions that matter for a campaign

| Restriction | Tag |
|---|---|
| Never ask for or accept payment card numbers, bank account numbers or similar identifiers inside a chat. Money moves only through the ActBlue link | [UNSURE, from memory of the Developer Policies] |
| Messages sent with a tag or outside the window must not contain promotions | [UNSURE, from memory] |
| Everything sent must follow Meta's Community Standards; spam-like volume or repeated identical messages can get the Page or account restricted | [UNSURE, from memory] |
| Data received through the messaging APIs falls under Meta's Platform Terms: no selling it, delete on request, keep it secure, use it only for the purpose the person would expect | [UNSURE, from memory of [Meta Platform Terms](https://developers.facebook.com/terms/)] |

### 2.6 Anything specific to political actors

- **Organic messaging.** No Meta rule was found that bars a candidate from using the Messenger or Instagram messaging APIs or a ManyChat-style tool on the campaign's own accounts. [UNSURE; absence of a rule was not confirmed against the policy text]
- **Paid reach.** Any ad about "social issues, elections or politics", including click-to-Messenger and click-to-Instagram-Direct ads and paid message products, needs Meta's advertiser authorization (identity and U.S. location check) and a "Paid for by" disclaimer, and is stored in the public Ad Library. [UNSURE, from memory; confirm in [Meta Business Help Center](https://www.facebook.com/business/help)]
- **AI in political ads.** Advertisers must disclose realistic digitally created or altered content. [UNSURE, from memory]
- **App Review.** The app that holds the campaign's messaging permissions must describe its use honestly ("automated replies and inbox for a political campaign's own Page and Instagram account"). Hiding the political use is a faster way to lose access than disclosing it. [UNSURE, our judgement]

### 2.7 WhatsApp

- From memory, the WhatsApp Business Messaging Policy does not allow political parties, politicians, political candidates or political campaigns to use the WhatsApp Business Platform (the API product). [UNSURE; three search attempts for the policy text were blocked by the search budget. Confirm at [WhatsApp Business policy](https://business.whatsapp.com/policy)]
- From memory, that policy also requires opt-in before messaging, honouring opt-outs, and a clear path to a human when automation is used. [UNSURE]

Default: **no WhatsApp integration.** It is not needed for the ManyChat-replacement pillar and the policy risk is specific to political users. If the campaign asks for it later, counsel and Meta's current policy text come first.

### 2.8 The three pages to open before launch

1. [Meta Developer Policies](https://developers.facebook.com/devpolicy/), "Messenger Platform" section: automation disclosure, opt-out, payment data, window.
2. [Messenger Platform policy overview](https://developers.facebook.com/docs/messenger-platform/policy/policy-overview/) and the [message tags reference](https://developers.facebook.com/docs/messenger-platform/send-messages/message-tags/): window, tags still accepted, Human Agent.
3. [WhatsApp Business policy](https://business.whatsapp.com/policy): the political exclusion.

## 3. FEC rules that touch the dashboards and the chat

**Scope first.** FEC rules bind candidates for federal office (U.S. House, Senate, President). A state or local candidate follows state law (section 4). Two federal rules still reach every campaign in the country: the foreign national ban, which by its own words covers "any Federal, State, or local election" [VERIFIED, 11 CFR 110.20(b) and (f), [eCFR part 110](https://www.ecfr.gov/current/title-11/part-110)], and federal telecom law for texting (section 5.4). The product must therefore ask "federal, Connecticut or New York?" during setup and load the matching preset. Nothing below should be hard-coded.

### 3.1 Individual contribution limits

**2025 to 2026 cycle** (source: [FEC contribution limits page](https://www.fec.gov/help-candidates-and-committees/candidate-taking-receipts/contribution-limits/), [FEC chart PDF](https://www.fec.gov/resources/cms-content/documents/contribution-limits-chart-2025-2026.pdf), [FEC Record article](https://www.fec.gov/updates/contribution-limits-for-2025-2026/)):

| From an individual to | Limit | Period | Tag |
|---|---|---|---|
| A candidate committee | **$3,500 per election** | Per-election limits ran from November 6, 2024 to November 3, 2026 | [REPORTED, fec.gov search snippet] |
| A PAC (separate segregated fund or nonconnected) | $5,000 per year | Calendar years 2025 and 2026 | [UNSURE, from memory; same FEC chart] |
| State, district and local party committees (combined) | $10,000 per year | Calendar years 2025 and 2026 | [UNSURE, from memory; same chart] |
| A national party committee | $44,300 per year | Calendar years 2025 and 2026 | [UNSURE, from memory; same chart] |
| Each additional national party account (convention, building, legal) | $132,900 per account per year | Calendar years 2025 and 2026 | [UNSURE, from memory; same chart] |

- "A primary, general, runoff and special election are each considered a separate election with a separate limit." So a donor can give $3,500 for the primary and $3,500 for the general. [REPORTED, fec.gov snippet]
- The per-election candidate limit is indexed for inflation "only in odd-numbered years". [REPORTED, fec.gov snippet]
- A contribution with no written designation counts toward the next election; anything over the limit must be refunded, redesignated or reattributed within 60 days. [UNSURE, from memory of 11 CFR 110.1(b) and 103.3(b); confirm at [eCFR part 110](https://www.ecfr.gov/current/title-11/part-110)]

**2027 to 2028 cycle: not published as of 2026-12-20.** A search of fec.gov found only the 2025 to 2026 figures. [REPORTED] The FEC normally announces the new indexed figures in late January or early February of the odd year. [UNSURE, from memory of 2023 and 2025] Because the per-election period ended on November 3, 2026, contributions arriving now for a 2028 race fall in a cycle whose final limit is not yet known. **Default:** keep $3,500 as a provisional cap, show a banner "2027 to 2028 federal limits not yet published", and store limits as dated rows (`jurisdiction, office, donor_type, amount, per, valid_from, valid_to, source_url, checked_on`) that a founder can update from a settings screen without a code release.

What the dashboard does by default: a per-donor, per-election progress meter; a warning at 90% of the limit; a hard flag on any contribution that would exceed it; a 60-day countdown on each flagged item for refund, redesignation or reattribution.

### 3.2 The $200 itemization threshold and how aggregation works

- A federal candidate committee must itemize (name, mailing address, occupation, employer, date, amount) each person whose contributions aggregate **over $200 in the election cycle**. Everything at or below that is reported as one unitemized total. [UNSURE, from memory of 52 U.S.C. 30104(b)(3)(A) and 11 CFR 104.3(a)(4); confirm at [eCFR part 104](https://www.ecfr.gov/current/title-11/part-104)]
- For a candidate committee the aggregation window is the **election cycle** (the day after the last general election for that seat through the next general election day), not the calendar year. PACs and parties aggregate by calendar year. [UNSURE, from memory of 11 CFR 100.3(b) and 104.3]
- Aggregation is by person across every contribution to that committee in the window (primary plus general, money plus in-kind). Once the running total passes $200, that contribution and every later one from the same person is itemized with the cycle-to-date total. [UNSURE, from memory; confirm on the FEC's [individual contributions reporting guidance](https://www.fec.gov/help-candidates-and-committees/filing-reports/individual-contributions/)]
- Record keeping is stricter than reporting: for any contribution over $50 the committee keeps the date, amount, name and address; over $200 aggregate it also keeps occupation and employer. Records are kept three years after the report is filed. [UNSURE, from memory of 11 CFR 102.9; confirm at [eCFR part 102](https://www.ecfr.gov/current/title-11/part-102)]
- ActBlue is a conduit. Money given through ActBlue is a contribution from the original donor to the campaign, counts toward that donor's limit and $200 total, and is reported by the campaign with ActBlue shown as the conduit. ActBlue itself reports every earmarked contribution on its own FEC reports regardless of size, which is why small ActBlue donors appear in public FEC data even though the campaign did not itemize them. [UNSURE, from memory of 11 CFR 110.6; confirm with the treasurer]

Dashboard defaults: donor identity resolution (same person, different email or spelling) is the hard part, so show "possible duplicates" for a human to merge rather than merging silently; show itemized versus unitemized totals; list donors between $150 and $200 ("next gift triggers itemization"); list itemized donors with missing occupation or employer and the day the 30-day follow-up window closes.

### 3.3 Best efforts for occupation and employer (11 CFR 104.7)

From memory of the regulation [UNSURE on every point; confirm at [eCFR part 104](https://www.ecfr.gov/current/title-11/part-104), section 104.7]:

- A treasurer who shows "best efforts" to obtain and report the required donor information is treated as in compliance even when a donor never answers.
- Every written solicitation must contain a clear request for the contributor's full name, mailing address, occupation and employer, plus an accurate statement of the law. The standard wording for a candidate committee is: `Federal law requires us to use our best efforts to collect and report the name, mailing address, occupation and name of employer of individuals whose contributions exceed $200 in an election cycle.`
- For each contribution that pushes a donor over $200 without complete information, the treasurer must make at least one follow-up request (written, or oral and documented) **within 30 days of receipt**. The follow-up may not include another solicitation; it may only thank the donor and ask for the missing information.
- Information that arrives later must be reported, including by amending earlier reports.

Defaults: the ActBlue form already carries the request and collects the fields, so the chat never needs to ask for employer or occupation itself. The dashboard keeps a "best efforts" queue with a ready follow-up message that contains no ask for money: `Thank you for your contribution to {committee_name}. Federal law requires us to ask for your occupation and employer. Could you reply with both? Thank you.` The treasurer sends it; it is never sent by automation without a person pressing the button.

### 3.4 Foreign national prohibition

Read in full this session [VERIFIED, 11 CFR 110.20, eCFR snapshot dated 2026-03-23, [eCFR part 110](https://www.ecfr.gov/current/title-11/part-110)]:

- A "foreign national" is a foreign principal, or "an individual who is not a citizen of the United States and who is not lawfully admitted for permanent residence". U.S. citizens, U.S. nationals and green card holders are **not** foreign nationals. (110.20(a)(3))
- "A foreign national shall not, directly or indirectly, make a contribution or a donation of money or other thing of value ... in connection with any Federal, State, or local election." (110.20(b))
- "No person shall knowingly solicit, accept, or receive from a foreign national any contribution or donation" (110.20(g)), and no person shall "knowingly provide substantial assistance" in soliciting or receiving one (110.20(h)). A software vendor and an agency are "persons".
- "Knowingly" is wider than actual knowledge. It includes being "aware of facts that would lead a reasonable person to conclude that there is a substantial probability" or "to inquire" whether the source is a foreign national and then failing to make a reasonable inquiry. (110.20(a)(4))
- The listed red flags are: a foreign passport used for identification, "a foreign address", a check or wire from "a foreign bank", or the donor "resides abroad". (110.20(a)(5))
- Safe harbour: a reasonable inquiry is deemed made if the committee "seeks and obtains copies of current and valid U.S. passport papers" for a donor who shows one of those red flags. (110.20(a)(7))
- Foreign nationals also may not "direct, dictate, control, or directly or indirectly participate in the decision-making process" of a committee's election spending. (110.20(i))

How campaigns handle it in practice [UNSURE, from memory; confirm on the FEC's [foreign nationals page](https://www.fec.gov/help-candidates-and-committees/foreign-nationals/)]: the donation form makes the donor tick a statement that they are a U.S. citizen or lawful permanent resident; U.S. citizens living abroad may give, so campaigns ask those donors for a passport copy rather than rejecting them; contributions that turn out to be from a foreign national are refunded promptly.

What the chat must do by default:

1. **Never ask for money in the same message that greets an unknown person.** A donation link is sent only after a user action (a tap on "Donate" or a keyword), and the eligibility line travels with it (string in section 6).
2. **Hard stop on a stated red flag.** If a person writes that they are not a U.S. citizen, are abroad on a visa, or lives outside the U.S., the flow sets `donation_blocked = true` on the contact, stops sending donation links and donation broadcasts to them, and replies with the fixed text in section 6. A person can lift the block only by hand in the inbox, with a note.
3. **No blanket geographic block.** U.S. citizens abroad may contribute. Blocking by country would turn away lawful donors; the rule is "pause and send to a human", not "reject".
4. **No guessing from names, language or profile.** The red flags are the four listed in the rule. Screening on anything else invites discrimination complaints and is not what the rule asks for.
5. The dashboard flags ActBlue contributions with a non-U.S. address for treasurer review and records the outcome.

### 3.5 The "sale and use" restriction on data copied from FEC reports, and why the committee's own ActBlue records are different

- Regulation, read in full this session: "Any information copied, or otherwise obtained, from any report or statement, or any copy, reproduction, or publication thereof, filed under the Act, shall not be sold or used by any person for the purpose of soliciting contributions or for any commercial purpose, except that the name and address of any political committee may be used to solicit contributions from such committee." "Soliciting contributions includes soliciting any type of contribution or donation, such as political or charitable contributions." [VERIFIED, 11 CFR 104.15(a) and (b), eCFR snapshot dated 2026-03-23, [eCFR part 104](https://www.ecfr.gov/current/title-11/part-104)]
- Use in "newspapers, magazines, books or other similar communications is permissible as long as the principal purpose" is not to pass on contributor information for soliciting or other commercial purposes. [VERIFIED, 11 CFR 104.15(c)]
- The statute behind it is 52 U.S.C. 30111(a)(4). It also lets a committee plant up to ten made-up names ("pseudonyms") in each report so that misuse of its list can be detected. [UNSURE, from memory; confirm at [Cornell LII, 52 U.S.C. 30111](https://www.law.cornell.edu/uscode/text/52/30111)]
- The FEC's own code repository carries the same warning: "A few restrictions limit the way you can use FEC data. For example, you can't use contributor lists for commercial purposes or to solicit donations." [VERIFIED, read this session in the [fec-cms README on GitHub](https://raw.githubusercontent.com/fecgov/fec-cms/develop/README.md)]

**Why the campaign's own ActBlue data is different.** The restriction attaches to information "copied, or otherwise obtained, from any report or statement ... filed under the Act". A committee's own donor records come from its donors, through ActBlue's reporting to that committee, not from a filed report. A committee may use its own contributor list to thank, report on and re-solicit its own donors. [VERIFIED as a reading of the text; the FEC's plain-language confirmation was not re-read this session, see [FEC, sale or use of contributor information](https://www.fec.gov/updates/sale-or-use-contributor-information/), link from memory]

Guardrails that keep the product on the right side of that line:

| Do | Do not |
|---|---|
| Mirror the campaign's **own** ActBlue contributions (API, webhook or CSV export for its own entity) | Import FEC "individual contributions" bulk files, or any other committee's Schedule A, into the contacts table |
| Use FEC data for committee-level totals and benchmarks (cash on hand, total raised by peer committees) | Enrich a donor's missing address, employer or giving history from FEC filings and then use it to ask for money |
| Let the campaign export its own list | Build "people who gave to similar candidates" prospect lists from FEC data |
| Keep a `source` column on every contact and contribution (`actblue`, `manual`, `meta_dm`, `import:{file}`) | Accept an import whose source is unknown without a person confirming where it came from |

Because Campaign HQ is commercial software run by an agency, any use of FEC contributor-level data as a product feature also raises the separate "commercial purpose" limb. Default: the FEC connector fetches committee summaries only and never individual contributor rows. **Counsel: confirm before adding any feature that shows named contributors from FEC data.**

### 3.6 Disclaimers ("Paid for by") for internet communications, DMs and donation links

The regulation (11 CFR 110.11) could not be re-read this session (the legal database quota ran out one call short), so every point here is from memory and tagged [UNSURE]. Confirm at [eCFR part 110](https://www.ecfr.gov/current/title-11/part-110), section 110.11, and on the FEC's [advertising and disclaimers page](https://www.fec.gov/help-candidates-and-committees/advertising-and-disclaimers/).

- A federal political committee needs a disclaimer on: its "public communications"; "electronic mail of more than 500 substantially similar communications"; and "all Internet websites of political committees available to the general public". Anyone's public communication that solicits a contribution or expressly advocates also needs one. [UNSURE]
- "Public communication" excludes internet communications **except** those "placed for a fee on another person's website, digital device, application, or advertising platform" (the 2022 internet disclaimer rule, in force March 1, 2023). [UNSURE]
- For a communication paid for and authorized by the candidate's committee the wording is `Paid for by {committee name}`. It must be clear and conspicuous. Small paid internet ads may use an "adapted disclaimer" (the words "Paid for by" plus the payer's name or a clear abbreviation, with a one-step link to the full disclaimer). [UNSURE]

Applying that to Campaign HQ (our analysis, not settled law):

| Communication | Federal disclaimer needed? | Default |
|---|---|---|
| One-to-one automated DM reply, not paid | Not a "public communication" (not placed for a fee) and not "electronic mail" in the ordinary sense. No FEC rule or advisory opinion was found that treats social DMs as email. | Disclaimer ON for the first message of any fundraising flow. Cheap, and it removes the argument |
| Broadcast DM to more than 500 people with substantially the same text | Closest analogy is the 500-email rule. Unsettled. | Disclaimer ON, cannot be removed above 500 recipients |
| Anything paid to Meta to deliver (sponsored or marketing messages, click-to-message ads) | Yes: placed for a fee on another person's platform. Meta's own political ad authorization and "Paid for by" label also apply (section 2.6). | Disclaimer required; block send without it |
| A bare donation link | A link is not itself a communication that needs its own label, but the page it opens is a committee web page and must carry the disclaimer, and the message that carries the link is a solicitation. | Link always travels with the disclaimer line and the eligibility line |
| The ActBlue form | ActBlue pages carry ActBlue's own disclaimer and the committee's. | Setup checklist item: "Open your ActBlue form and confirm your Paid for by line shows" |

State candidates do not use the federal wording. Connecticut and New York each have their own attribution rule (section 4), and the placeholder in section 6 switches by preset.

### 3.7 Cash and anonymous contributions (federal)

Read in full this session [VERIFIED, 11 CFR 110.4, eCFR snapshot dated 2026-03-23, [eCFR part 110](https://www.ecfr.gov/current/title-11/part-110)]:

- Cash: no person may give a federal candidate or committee currency "which in the aggregate exceed $100" per campaign for nomination or election. A committee that receives more "shall promptly return the amount over $100". (110.4(c)(1) and (2))
- Anonymous cash: a committee "receiving an anonymous cash contribution in excess of $50 shall promptly dispose of the amount over $50", and may use that excess only "for any lawful purpose unrelated to any Federal election, campaign, or candidate". (110.4(c)(3))
- Contributions in the name of another are banned outright, including knowingly accepting one. (110.4(b))

Defaults: the manual-entry screen for offline money has a "cash" method that warns above $100 per donor per election and an "anonymous" tick box that warns above $50. The chat never offers to "donate for" someone else or to split a gift across names. State limits differ (section 4).

### 3.8 AI-generated campaign content: FEC and FCC status

All from memory [UNSURE]; no search for this topic got through the session's search budget. Confirm before relying on it.

| Body | Status as last known | What it means for the product |
|---|---|---|
| FEC | In September 2024 the Commission declined to write a new rule on AI in campaign ads and instead issued an interpretive rule saying the existing ban on fraudulent misrepresentation of campaign authority (52 U.S.C. 30124) applies whatever technology is used, AI included. There is no FEC "made with AI" label. The Commission lost its voting quorum in spring 2025; whether it has been restored was not checked. Confirm at [fec.gov](https://www.fec.gov/). | Never impersonate another candidate, party or their staff, in chat or media. No federal AI label to implement |
| FCC, political ads | A July 2024 proposal would require on-air and political-file disclosure of AI-generated content in **broadcast, cable and satellite** political ads. It was never finalized as far as known. It would not cover social media or DMs. Confirm at [fcc.gov](https://www.fcc.gov/). | Nothing to implement |
| FCC, calls and texts | A February 2024 ruling treats AI-generated voices as "artificial" under the TCPA, so AI-voice robocalls need prior consent. A follow-up proposal on AI-generated calls and texts was pending. | No AI voice calling in the product |
| States | Many states have election "deepfake" laws. New York requires a disclosure on materially deceptive media in political communications (Election Law 14-106). Connecticut's position at the end of 2026 was not confirmed. | Default: no AI-generated images, audio or video of any real person in outbound messages. If a team uploads altered media, require a tick box and add `This image has been altered.` |
| Meta | Advertisers must disclose digitally created or altered realistic content in political and social issue ads (since January 2024). Confirm at [Meta Business Help Center](https://www.facebook.com/business/help). | Checklist item when a broadcast is tied to a paid ad |

## 4. State and local candidates: Connecticut and New York presets

A state or local candidate follows state law for limits, public financing, reporting and "Paid for by" wording. Every figure below carries its cycle. **Load them as dated settings a founder can edit, never as constants**, and show the source link and "last checked" date next to each figure in the app.

### 4.1 Connecticut preset

Regulator: State Elections Enforcement Commission (SEEC), [seec.ct.gov](https://seec.ct.gov/). Statutes: [chapter 155, campaign financing](https://www.cga.ct.gov/current/pub/chap_155.htm) and [chapter 157, Citizens' Election Program](https://www.cga.ct.gov/current/pub/chap_157.htm).

**(a) What an individual may give a candidate committee, by office.** These amounts are set in the statute (CGS 9-611) and are not indexed. They apply separately to a primary and to the election. All from memory [UNSURE]; one search for the SEEC chart was blocked by the search budget. Confirm on SEEC's contribution limits chart at [seec.ct.gov](https://seec.ct.gov/).

| Office | Individual limit, per primary and per election |
|---|---|
| Governor | $3,500 |
| Lieutenant Governor, Secretary of the State, Treasurer, Comptroller, Attorney General | $2,000 |
| State Senator | $1,000 |
| Probate Judge | $1,000 |
| State Representative | $250 |
| Chief executive officer of a town, city or borough (mayor, first selectman) | $1,000 |
| Any other municipal office | $250 |

A candidate who joins the Citizens' Election Program gives up those limits and may accept only small "qualifying contributions" from individuals, $5 to $340 per person for 2026 (next table).

**(b) Citizens' Election Program (CEP), 2026 cycle.** Sources: SEEC [2026 CEP Overview, revised January 28, 2026](https://seec.ct.gov/Portal/data/CEP/news/2026CEPOverview.pdf), SEEC [qualifying requirements page](https://seec.ct.gov/portal/CEP/Requirements), SEEC [grants page](https://seec.ct.gov/portal/CEP/Grants), SEEC [press release of June 10, 2026](https://seec.ct.gov/Portal/data/Publications/PressRealeses/2026/06102026PressReleaseCEPGrantsAwarded.pdf), SEEC [2026 CEP guidebook](https://seec.ct.gov/Portal/data/Publications/Guidebooks/2026CEPGuidebook.pdf), Office of Legislative Research [report 2026-R-0116](https://www.cga.ct.gov/2026/rpt/pdf/2026-R-0116.pdf). All read as search snippets, not in full.

| Item | 2026 figure | Tag |
|---|---|---|
| Size of one qualifying contribution | Between $5 and $340 from an individual | [REPORTED, SEEC requirements page] |
| State Senator: money to raise | $20,100 | [REPORTED, SEEC overview and June 2026 press release] |
| State Senator: people | At least 300 residents of municipalities in the district | [REPORTED, same] |
| State Representative: money to raise | $6,700 | [REPORTED, same] |
| State Representative: people | At least 150 residents of municipalities in the district | [REPORTED, same] |
| State Senator: full general election grant | Up to $131,155 | [REPORTED, June 2026 press release] |
| State Representative: full general election grant | Up to $38,575 | [REPORTED, June 2026 press release] |
| Statewide offices other than Governor: grants | Up to $562,875 (primary) and up to $1,125,750 (general) | [REPORTED, June 2026 press release; the search extract did not label every figure cleanly] |
| Governor | $3,750,355 appears in the OLR report; the extract did not say whether that is the primary or the general grant | [REPORTED, unclear label] |
| Reduced grants | 60% of the full grant with only limited opposition, 30% if unopposed | [REPORTED, SEEC overview] |
| Primary grants for General Assembly | Not captured cleanly. "$115,725" appears in the SEEC overview next to an unlabeled amount | [REPORTED, garbled extract] |
| Statewide qualifying thresholds (dollars, contributor counts, in-state share) | Not confirmed this session | [UNSURE] |

Arithmetic cross-check, ours and **not from SEEC**: the two confirmed general grants equal the statutory base amounts as we remember them ($85,000 Senate, $25,000 House) times about 1.543. The same factor times the remembered base for a Senate primary in a party-dominant district ($75,000) gives exactly $115,725, which suggests that is what the stray figure is. If the pattern holds, the ordinary primary grants would be $54,005 (Senate) and $15,430 (House), and $38,575 for a House primary in a party-dominant district. [UNSURE, computed; do not load these four into the preset until someone reads them off the SEEC overview]

How "in-district" works, as far as confirmed: the people count is by **residence in a municipality that lies in the district**, not by the district line itself. [REPORTED, SEEC overview wording "residents of municipalities in the district"] For the software that means a per-campaign list of towns, matched against the donor's address.

Other program rules the tracker should respect, from memory [UNSURE; confirm in the [2026 CEP guidebook](https://seec.ct.gov/Portal/data/Publications/Guidebooks/2026CEPGuidebook.pdf)]: only individuals count (no businesses, PACs or unions); gifts from principals of state contractors are barred and lobbyists face tight limits; each qualifying contribution needs the donor's signed or online certification; SEEC reviews every contribution and regularly disallows some, so campaigns raise a buffer above the minimum; the candidate's own money is capped and reduces the grant; special elections use reduced thresholds and grants.

**Which cycle is "current"?** The 2026 state election was held November 3, 2026, so the figures above describe a cycle that has just ended. SEEC republishes General Assembly figures for each even-year election; the 2028 figures were not published as of this writing as far as could be found. [UNSURE on timing, from memory that the adjustment is made in January of the election year] Municipal elections in November 2027 are outside the CEP and use the limits in table (a).

**(c) Other Connecticut rules the preset needs.** All from memory [UNSURE]; confirm in [chapter 155](https://www.cga.ct.gov/current/pub/chap_155.htm) and SEEC's candidate guides.

| Topic | Rule as remembered | Section to check |
|---|---|---|
| "Paid for by" wording | Candidate committee communications that promote the candidate or solicit funds, including web-based written ones, must carry "Paid for by" with the committee's name and its treasurer, and "Approved by" with the candidate's name | CGS 9-621(a) |
| Cash | Anything over $100 from one person must come by personal check or card | CGS 9-622 |
| Anonymous money | May not be kept; it is forwarded to the State Treasurer | CGS 9-606 |
| Who may not give | Businesses and unions (to candidates), principals of state contractors; lobbyists are limited; foreign nationals under federal law | CGS 9-612, 9-613, 9-614, 9-610 |
| Donor details | Name and address for itemized gifts; occupation and employer once a person passes $100 in total; a contractor and lobbyist certification above $50 | CGS 9-608(c) |
| Minors | Under 18: small fixed cap | CGS 9-611 |

### 4.2 New York preset

Regulators: State Board of Elections, [elections.ny.gov](https://elections.ny.gov/); Public Campaign Finance Board (PCFB), [pcfb.ny.gov](https://pcfb.ny.gov/); for city offices the NYC Campaign Finance Board (CFB), [nyccfb.info](https://www.nyccfb.info/).

**(a) State contribution limits by office.** From memory of the limits that took effect after the 2022 general election under the 2020 reform (Election Law 14-114) [UNSURE]; two searches for the Board of Elections chart were blocked by the search budget. Confirm at [elections.ny.gov, contribution limits](https://elections.ny.gov/contribution-limits) before loading.

| Office | Primary | General | Total for the cycle |
|---|---|---|---|
| Statewide (Governor, Lieutenant Governor, Attorney General, Comptroller) | $9,000 | $9,000 | $18,000 |
| State Senate | $5,000 | $5,000 | $10,000 |
| State Assembly | $3,000 | $3,000 | $6,000 |
| Local offices | By a per-voter formula with a floor and a ceiling; the Board publishes the figure for each office | | |

These limits apply whether or not the candidate takes public matching funds. [UNSURE]

**(b) State Public Campaign Finance Program (matching funds).** Sources: [PCFB handbook, version 2, March 2026](https://pcfb.ny.gov/system/files/documents/2026/03/pcfb-handbook-version-2-final-draft-accessible-03182026.pdf), [PCFB program regulation](https://pcfb.ny.gov/system/files/documents/2026/01/updated-program-regs-for-website.pdf), [PCFB special election guidance, February 2026](https://pcfb.ny.gov/system/files/documents/2026/02/special-elections-primer-final-accessible-02-25-26.pdf). Read as search snippets, not in full. Cycle: 2026 (first cycle that included statewide offices; legislative offices began in 2024).

| Item | Rule | Tag |
|---|---|---|
| What can be matched | Small gifts from individuals that total "between $5 and $250 per each covered election, provided that the aggregate contributions from that individual do not exceed $1,050 for the election cycle" | [REPORTED, PCFB handbook] |
| Legislative match (Senate, Assembly) | Tiered: first $50 at 12 to 1, next $100 at 9 to 1, next $100 at 8 to 1. A $10 gift earns $120; a full $250 earns $2,300 | [REPORTED for the tiers and the $10 example; the $2,300 total is our arithmetic] |
| Legislative match: who counts | Residents of the candidate's district only | [REPORTED, "district residents" in PCFB special election guidance] |
| Statewide match | 6 to 1 on up to $250 from New York residents | [REPORTED, PCFB handbook] |
| Threshold, State Senate | At least $12,000 in matchable contributions from at least 150 district residents | [REPORTED, PCFB special election guidance; believed identical for regular elections, confirm] |
| Threshold, State Assembly | At least $6,000 in matchable contributions from at least 75 district residents | [REPORTED, same caveat] |
| Threshold, Governor | Not less than $500,000 from New York residents, including at least 5,000 matchable contributions | [REPORTED, PCFB handbook] |
| Threshold, Attorney General and Comptroller | Not less than $100,000, including at least 1,000 matchable contributions | [REPORTED, PCFB handbook and regulation] |
| Lower thresholds in lower-income districts | A PCFB resolution refers to a "1/3 threshold reduction based upon average median income" | [REPORTED, not confirmed further] |
| Cap on public funds, statewide | $3.5 million for the primary and $3.5 million for the general | [REPORTED, one secondary source] |
| Cap on public funds, legislative | From memory: $375,000 per election for Senate and $175,000 per election for Assembly | [UNSURE] |
| Outlook | A December 13, 2026 article describes a "fight over New York's public campaign finance program" expected in the 2027 legislative session, so the rules may change | [REPORTED, [political.org](https://political.org/2026/12/13/fight-over-new-yorks-public-campaign-finance-program-looms-as-a-major-albany-issue-in-2027/)] |

Tracker defaults: a contribution is "likely matchable" only if it is from an individual, has a New York address (in-district for legislative races), the donor's total for that election is $5 to $250 and their cycle total is $1,050 or less; the estimated match uses the tier formula; every estimate is labelled "estimate, the PCFB decides after audit".

**(c) New York City matching funds program.** Sources: [CFB limits and thresholds, 2029](https://nyccfb.info/candidate-services/limits-thresholds/2029), [CFB "How it works"](https://www.nyccfb.info/program/how-it-works), [CFB "Join the program"](https://www.nyccfb.info/program/how-to-enroll/). Read as search snippets. The CFB's 2029 page exists, but its tables did not load for the search tool, and a note there said CPI-based updates for 2029 "will not be reflected until March 2026". The figures below therefore could not be pinned to a cycle and most likely describe 2025. [REPORTED]

| Item | Figure | Tag |
|---|---|---|
| Match rate | $8 of public money for each $1, on the first $250 per contributor for citywide offices (up to $2,000 per contributor) | [REPORTED, CFB pages] |
| Match for Borough President and City Council | From memory: 8 to 1 on the first $175 (up to $1,400) | [UNSURE; the search could not confirm $175] |
| Contribution limit, Mayor (participant) | $2,100 | [REPORTED, CFB enrollment page; cycle not stated, probably 2025] |
| Threshold, Mayor | $250,000 raised from 1,000 contributors | [REPORTED] |
| Threshold, Public Advocate and Comptroller | $125,000 from 500 contributors | [REPORTED] |
| Threshold, City Council | From memory: $5,000 from 75 district residents | [UNSURE] |
| What counts toward the threshold | "Only the matchable portion of contributions" | [REPORTED] |
| People doing business with the city | Lower limits; their gifts "are not eligible for matching funds and do not count toward the threshold" | [REPORTED] |
| Candidate's own money | Participants may give their own campaign three times the individual limit | [REPORTED] |
| Who is matched | New York City residents only | [UNSURE, from memory] |

**(d) Other New York rules the preset needs.** All from memory [UNSURE]; confirm in [Election Law article 14](https://www.nysenate.gov/legislation/laws/ELN/A14) and the Board of Elections campaign finance handbook.

| Topic | Rule as remembered | Section to check |
|---|---|---|
| "Paid for by" wording | Political committees must identify themselves on political communications they pay for, including paid internet or digital advertisements: "Paid for by" and the committee's name | Election Law 14-106 |
| Manipulated media | Deceptive altered media in a political communication needs a disclosure | Election Law 14-106(5) |
| Cash | No more than $100 in cash from one person | Election Law 14-118 |
| Anonymous money | May not be kept; it is paid over to the state | Election Law 14-120 |
| Corporations and LLCs | $5,000 a year in total political contributions each | Election Law 14-116 |
| Itemization | Gifts of $99 or less in total from one person may be reported without the name; matching-program candidates must document every matched gift | Board of Elections handbook, PCFB handbook |

## 5. Privacy and security duties for donor data, plus a note on texting

Honesty note: no search for this section got through the session's shared search budget, and the legal database quota ran out before these statutes could be opened. Everything here is from memory and tagged [UNSURE] unless marked otherwise. It is safe to design from, not safe to quote. Each row names the place to confirm it.

### 5.1 Do state privacy acts (CCPA and similar) reach a campaign?

| Question | Best current answer | Confirm at |
|---|---|---|
| Does the CCPA apply to a campaign committee? | Almost certainly not. The CCPA applies to a "business", defined as an entity "organized or operated for the profit or financial benefit of its shareholders or other owners" that also meets size thresholds. A candidate committee is not run for profit. [UNSURE, from memory of Cal. Civ. Code 1798.140(d)] | [leginfo, Civ. Code 1798.140](https://leginfo.legislature.ca.gov/faces/codes_displaySection.xhtml?lawCode=CIV&sectionNum=1798.140.) |
| Does it apply to the agency that runs Campaign HQ? | Only if the agency itself crosses a CCPA threshold (about $26.6 million revenue, or 100,000 or more California consumers, or half its revenue from selling data). A two-founder agency does not. [UNSURE] | Same section |
| Connecticut Data Privacy Act (CGS 42-515 and following) | Exempts "nonprofit organizations", but the statute defines those by tax status (501(c)(3), (4), (6), (12)). A candidate committee is normally a section 527 political organization, which is **not on that list**. Amendments that took effect July 1, 2026 lowered the entry threshold to 35,000 consumers **or any processing of "sensitive data"**, and "citizenship or immigration status" is sensitive data. Whether a candidate committee "conducts business" in Connecticut for this law is an open question. [UNSURE on every point; this is the single privacy question most worth an hour of counsel's time] | [cga.ct.gov, chapter 743jj](https://www.cga.ct.gov/current/pub/chap_743jj.htm) and the Attorney General's [CTDPA page](https://portal.ct.gov/ag/sections/privacy/the-connecticut-data-privacy-act) |
| New York | No comprehensive consumer privacy act in force. The SHIELD Act (section 5.2) applies instead. [UNSURE] | [nysenate.gov, GBS 899-BB](https://www.nysenate.gov/legislation/laws/GBS/899-BB) |
| Other states | Most state privacy acts exempt nonprofits or apply only above 35,000 to 100,000 residents of that state. A handful cover nonprofits (Colorado, Oregon, Delaware, New Jersey, Minnesota, Maryland). Some name political organizations as exempt (Virginia does). A single-candidate campaign rarely holds that many residents of another state. [UNSURE] | Each state's Attorney General site |

Design consequences that hold whatever counsel says:

1. **Do not record why a donation link was blocked.** If a person says they are not a citizen, store `donation_blocked = true, reason = "eligibility_review"`, not their immigration status. That keeps "citizenship or immigration status" out of the database as a field.
2. **Campaign is the owner, agency is the processor.** Put that in a one-page data agreement: the agency touches donor data only to run the service, never for other clients, and returns or deletes it on request.
3. **Honour delete and export requests anyway.** One screen: find a person, export what we hold, delete or anonymize it (keeping what campaign finance law says must be retained: federal records three years after the report, state periods in section 4).
4. Message history shows a person's political support. Treat the inbox as the most sensitive table, not the least.

### 5.2 Breach-notification laws

Every state has one, and each protects its own residents wherever the campaign sits. The two presets:

| | Connecticut (CGS 36a-701b) | New York (GBL 899-aa, "SHIELD Act") |
|---|---|---|
| Who | "Any person who owns, licenses or maintains computerized data that includes personal information". Not limited to businesses run for profit | "Any person or business which owns or licenses computerized data which includes private information" of a New York resident |
| What data triggers it | Name plus one of: Social Security or taxpayer number, driver's licence, passport or other government ID number, card number, financial account number with access code, medical or health-insurance information, biometrics. **Or** a username or email address together with a password or security answer | Name or other identifier plus one of: Social Security number, driver's licence, account or card number, biometrics, and (since 2025) medical or health-insurance information. **Or** a username or email together with a password or security answer |
| Deadline | Without unreasonable delay and **no later than 60 days** after discovery | Without unreasonable delay and **within 30 days** after discovery (30-day cap added December 2024) |
| Regulators | Attorney General, no later than the notice to residents | Attorney General, Department of State, State Police (and the financial regulator for its licensees) |
| Extra | 24 months of free identity-theft protection if Social Security or taxpayer numbers were exposed | Reasonable-safeguards duty in 899-bb, scaled for small organizations |
| Tag | [UNSURE, from memory] | [UNSURE, from memory] |
| Confirm at | [cga.ct.gov, chapter 669](https://www.cga.ct.gov/current/pub/chap_669.htm#sec_36a-701b) and the Attorney General's [data breach page](https://portal.ct.gov/ag/sections/privacy/reporting-a-data-breach) | [nysenate.gov, GBS 899-AA](https://www.nysenate.gov/legislation/laws/GBS/899-AA) and [ag.ny.gov](https://ag.ny.gov/resources/organizations/data-breach-reporting) |

What that means for the build: a donor list as ActBlue delivers it (name, address, email, phone, employer, occupation, amounts, no card numbers, no Social Security numbers) is mostly **outside** the statutory trigger. The trigger the product itself can create is the **login table**: email plus password. Default: no passwords at all (passkeys or "Sign in with Google"), so the product never holds the one data pair that turns an incident into a legal notification in both states. A leaked donor list is still a serious event for the campaign whatever the statute says, so the incident plan treats it the same.

### 5.3 "Reasonable security" defaults

New York's 899-bb lists administrative, technical and physical safeguards and scales them for small organizations [UNSURE]. The FTC's "reasonable security" expectation applies to the agency as a business [UNSURE]. The list below is what a regulator or opposing lawyer would expect to see, and it fits a $100 per month budget:

| Area | Default in Campaign HQ |
|---|---|
| Access | Passkey or Google sign-in only; roles (founder, staffer, candidate, treasurer, viewer); donor export limited to founder and treasurer; invite links expire |
| Encryption | TLS everywhere; SQLite database file encrypted at rest (SQLCipher or an encrypted volume); encrypted nightly backups stored off the server |
| Secrets | Meta, Google and ActBlue tokens encrypted with a key kept outside the database; never logged |
| Audit | Append-only log of sign-ins, exports, role changes, opt-out edits, manual lifting of a donation block |
| Minimize | Never store card numbers (ActBlue holds them). No Social Security numbers, no dates of birth, no ID scans in the app. Passport copies for the foreign-national safe harbour go to the treasurer by another channel, not into Campaign HQ |
| Retention | Message bodies older than a set period can be purged while keeping the contact and opt-out record; contribution records kept for the legal retention period |
| Incident plan | One page: who decides, counsel's phone number, the 30-day and 60-day clocks, the regulator links above |
| Vendors | List of every service that touches donor data (host, backup, AI provider) with its data terms; AI prompts never include full donor lists |
| Platform terms | Data received through Meta's messaging APIs is also governed by Meta's Platform Terms (deletion on request, no selling, security duty). [UNSURE; another research file covers Meta's API terms] |

### 5.4 If SMS is added later (TCPA, 10DLC, Campaign Verify)

| Rule | What it says | Tag and where to confirm |
|---|---|---|
| TCPA, autodialed texts | A text is a "call". Autodialed or prerecorded calls and texts to mobile numbers need the person's **prior express consent**, political or not. Political texts do not need *written* consent and are outside the National Do Not Call list, but the consent requirement itself has no political exemption. Texts sent one at a time by a person without an autodialer do not need consent under the TCPA | [UNSURE, from memory of the FCC's consumer guide; confirm at [fcc.gov, rules for political campaign calls and texts](https://www.fcc.gov/rules-political-campaign-calls-and-texts)] |
| Opting out | Since April 11, 2025 a person can revoke consent "in any reasonable manner"; STOP, QUIT, END, REVOKE, OPT OUT, CANCEL or UNSUBSCRIBE must be honoured, within 10 business days at most; one confirmation text is allowed. A further "revoke all" requirement was postponed more than once | [UNSURE, from memory of 47 CFR 64.1200(a)(10); confirm the current dates at [eCFR, 47 CFR 64.1200](https://www.ecfr.gov/current/title-47/section-64.1200)] |
| Damages | Private lawsuits, $500 per message, up to $1,500 if willful. Campaigns are sued under it | [UNSURE, from memory of 47 U.S.C. 227(b)(3)] |
| AI voice | AI-generated voices count as "artificial" voices (FCC, February 2024) | [UNSURE] |
| 10DLC | U.S. carriers require every application-to-person sender on ordinary 10-digit numbers to register a brand and a campaign with The Campaign Registry. Unregistered traffic is blocked or surcharged. Carriers and the CTIA guidelines require opt-in, a named sender and STOP and HELP handling even where the TCPA would not | [UNSURE; confirm with the SMS provider chosen and [campaignregistry.com](https://www.campaignregistry.com/)] |
| Campaign Verify | For the "political" 10DLC use case, a campaign must first be verified by Campaign Verify (a non-partisan service set up for the carriers), which checks the committee against its FEC or state filing and issues a token used in the 10DLC registration. There is a fee per election cycle and the token expires | [UNSURE on fee and expiry; confirm at [campaignverify.org](https://www.campaignverify.org/)] |
| Consent does not transfer | Carrier rules treat consent as given to one sender. Bought, rented or swapped phone lists are not allowed. A phone number typed into an ActBlue form is not, by itself, consent to campaign texts unless the form said so | [UNSURE] |
| Disclaimers on texts | The FEC has not settled whether texts need "Paid for by". Some states do require it. Default ON | [UNSURE] |

Defaults to build in from day one so SMS can be added without a rewrite: a per-channel consent record (`channel, consent_text_shown, source, timestamp`), one opt-out table shared by every channel, quiet hours (no automated outbound between 9 p.m. and 8 a.m. in the recipient's time zone), and the short strings in section 6, which already fit a 160-character text.

## 6. Guardrail table and the exact default strings

### 6.1 Rule by rule

"Counsel" below means the campaign's lawyer or, for money questions, its treasurer. Tags are the tags of the underlying rule in sections 1 to 5.

| # | Rule | Who it applies to | What the software does by default | What the user must confirm with counsel |
|---|---|---|---|---|
| 1 | California bot law, BPC 17940 to 17943 [VERIFIED] | Anyone whose bot talks with a person in California to influence a vote | Bot disclosure in the first automated message, after a 24-hour gap, and on handback from a person. Cannot be switched off. Fixed truthful reply to "are you a bot?" | Final status of AB 410 and whether any 2027 change needs different wording |
| 2 | Utah, Colorado, Maine AI-disclosure laws [UNSURE] | Businesses in "consumer transactions" or "trade and commerce"; reach over campaigns is arguable | Same default as row 1 covers all three | Whether any applies to the campaign at all; Colorado's current start date |
| 3 | Meta automation disclosure [REPORTED] | Any app or Page running automated chat on Messenger or Instagram | Same default as row 1, at the three moments Meta names | Read the current Developer Policies text |
| 4 | Meta 24-hour window and tags [REPORTED] | Every Page and Instagram professional account | Per-thread window timer; automated steps after expiry are dropped; Human Agent tag only on human-typed replies within 7 days; no use of the three tags retired April 27, 2026 | Nothing legal. Founders confirm against Meta's current tag list |
| 5 | Meta opt-out rule [UNSURE] | Same | STOP and similar words stop all automation and broadcasts at once on every channel; staff can record an off-platform request; only the person can opt back in | Nothing legal |
| 6 | Human escalation [UNSURE] | Good practice on Meta; required on WhatsApp | HUMAN pauses automation, alerts the team, shows the 7-day clock | None |
| 7 | No payment data in chat [UNSURE] | Meta messaging products | The flow builder rejects any step that asks for card or bank details; inbound messages that look like a card number are masked in the inbox | None |
| 8 | WhatsApp political exclusion [UNSURE] | Political parties, candidates, campaigns | No WhatsApp integration | Confirm current policy text before ever adding it |
| 9 | Meta political ad authorization [UNSURE] | Anyone paying Meta to deliver political content | Any paid message product is off until the team ticks "our Page is authorized for political ads and has a Paid for by label" | Authorization status of the Page |
| 10 | Federal contribution limit, $3,500 per election for 2025 to 2026 [REPORTED]; 2027 to 2028 not published [REPORTED] | Federal candidates | Limits stored as dated rows, per donor per election meter, warning at 90%, flag over 100%, 60-day cure countdown, banner until 2027 to 2028 figures are entered | Treasurer confirms the limit table each January of an odd year |
| 11 | $200 itemization and aggregation [UNSURE] | Federal committees | Cycle-to-date total per donor; itemized and unitemized split; "next gift triggers itemization" list; duplicate-donor review queue | Treasurer confirms aggregation window for this race |
| 12 | Best efforts, 11 CFR 104.7 [UNSURE] | Federal treasurers | Missing occupation or employer queue with 30-day clock and a no-ask follow-up message that a person sends | Treasurer confirms wording and that ActBlue form carries the request |
| 13 | Foreign national ban, 11 CFR 110.20 [VERIFIED] | Every federal, state and local campaign, and anyone who helps solicit | Eligibility line with every donation link; hard stop and human review when a person states a red flag; non-U.S. address flag on contributions; no blanket country block | Wording of the eligibility line; passport-copy procedure for citizens abroad |
| 14 | Sale and use restriction, 11 CFR 104.15 [VERIFIED] | "Any person" using data copied from FEC reports | Only the campaign's own ActBlue data enters the contacts table; FEC connector pulls committee totals only; `source` column on every record; unknown-source imports need a named person to confirm | Any feature that would show named contributors from public filings |
| 15 | Federal disclaimer, 11 CFR 110.11 [UNSURE] | Federal committees | "Paid for by" line on the first message of fundraising flows, on every broadcast, mandatory above 500 recipients and on anything paid | Whether DMs need it at all; exact wording |
| 16 | Connecticut attribution, CGS 9-621 [UNSURE] | Connecticut candidate committees | Connecticut preset uses the longer "Paid for by ... Treasurer. Approved by ..." line | SEEC guidance for DMs and texts |
| 17 | New York "Paid for by", Election Law 14-106 [UNSURE] | New York political committees | New York preset uses "Paid for by {committee_name}." | Board of Elections guidance for digital messages |
| 18 | Federal cash and anonymous limits, 11 CFR 110.4(c) [VERIFIED] | Federal committees | Manual entry warns over $100 cash per donor and over $50 anonymous | State equivalents for a state race |
| 19 | No contributions in the name of another, 11 CFR 110.4(b) [VERIFIED] | Everyone | Chat never offers to give "for" someone else or split a gift across names | None |
| 20 | AI-generated campaign content [UNSURE] | Campaigns, advertisers | No AI-made images, audio or video of real people in outbound messages; altered media needs a tick box and a label | State deepfake law for the race's state |
| 21 | Connecticut limits and Citizens' Election Program [REPORTED for 2026 figures] | Connecticut state candidates | Preset loads 2026 figures marked "2026 cycle, check for 2028"; program tracker counts only $5 to $340 gifts from individuals, shows in-district count by town list, labels totals "estimate, SEEC decides" | Treasurer confirms every figure with SEEC before relying on the tracker |
| 22 | New York limits, state matching program, NYC program [REPORTED in part] | New York state and city candidates | Preset loads figures with cycle labels; match calculator uses the tiered formula; in-district flag from address | Treasurer confirms with the Public Campaign Finance Board or the NYC Campaign Finance Board |
| 23 | Breach notification, Connecticut 60 days, New York 30 days [UNSURE] | Anyone holding residents' data | No passwords stored; encryption at rest; audit log; one-page incident plan with both clocks | Counsel reviews the incident plan once |
| 24 | State privacy acts [UNSURE] | Mostly for-profit businesses; Connecticut's reach over a candidate committee is unclear | Export and delete tools; no immigration-status field; data agreement between campaign and agency | The Connecticut question in section 5.1 |
| 25 | TCPA, 10DLC, Campaign Verify [UNSURE] | Anyone texting | SMS not built. Consent and opt-out tables are channel-aware so it can be added | Everything in section 5.4 before SMS is switched on |

### 6.2 Exact default strings to ship

Rules for all strings: plain words, no em dashes, no emoji by default, every placeholder must be filled before a flow can be published, and none of them is generated by a language model.

**Bot disclosure**

| Key | Text |
|---|---|
| `bot.disclosure.first` | `Hi! This is {campaign_name}'s automated assistant. I'm a bot, not a person. Reply HUMAN to reach our team or STOP to opt out.` |
| `bot.disclosure.identity` | `I'm an automated assistant for {campaign_name}, not a person. Reply HUMAN and someone from our team will get back to you.` |
| `bot.disclosure.handback` | `You're back with our automated assistant. Reply HUMAN anytime to reach a person.` |
| `bot.disclosure.comment_reply` | `Thanks for your comment! This is an automated message from {campaign_name}. Reply here and we can help.` |
| `bot.human.ack` | `Got it. A person from {campaign_name} will reply here as soon as they can. Automated replies are paused for now.` |
| `bot.help` | `This is the automated assistant for {campaign_name}. Reply HUMAN for a person or STOP to opt out.` |

**Opt-out**

| Key | Text |
|---|---|
| `optout.confirm` | `You're opted out. {campaign_name} won't send you automated messages here anymore. Reply START if you change your mind.` |
| `optin.confirm` | `You're back in. Reply STOP anytime to opt out.` |

Opt-out words matched (whole message, any case, ignoring punctuation): STOP, STOP ALL, UNSUBSCRIBE, CANCEL, END, QUIT, REVOKE, OPT OUT, OPTOUT. Opt-in words: START, UNSTOP, SUBSCRIBE. Human words: HUMAN, AGENT, PERSON, REAL PERSON, REPRESENTATIVE. The classifier for longer sentences ("please stop messaging me") errs toward opting the person out.

**Donation link and disclaimer placeholder**

| Key | Text |
|---|---|
| `donate.link` | `Thank you! You can give securely here: {actblue_url}` followed on new lines by `donate.eligibility` and `disclaimer.line` |
| `donate.eligibility` | `Only U.S. citizens and green card holders may contribute.` |
| `disclaimer.line` (federal preset) | `Paid for by {committee_name}.` |
| `disclaimer.line` (Connecticut preset) | `Paid for by {committee_name}, {treasurer_name}, Treasurer. Approved by {candidate_name}.` |
| `disclaimer.line` (New York preset) | `Paid for by {committee_name}.` |
| `disclaimer.line` (not set up yet) | `[Paid for by line not set. Add it in Settings, Compliance.]` This text is never sent. A flow or broadcast that contains a donation link cannot be published while it shows |
| `donate.blocked` | `Thank you for your support. By law, U.S. campaigns can only accept contributions from U.S. citizens and green card holders, so we can't send a donation link here. Reply HUMAN if you'd like to talk with our team.` |

**Treasurer follow-up (federal best efforts, sent by a person, never automated)**

| Key | Text |
|---|---|
| `besteffort.followup` | `Thank you for your contribution to {committee_name}. Federal law requires us to ask for your occupation and employer. Could you reply with both? Thank you.` |

**Later, if SMS is added**

| Key | Text |
|---|---|
| `sms.first` | `{campaign_name}: Thanks for signing up for updates. Msg and data rates may apply. Reply STOP to opt out, HELP for help.` |
| `sms.optout.confirm` | `{campaign_name}: You're opted out and won't get more texts from us. Reply START to rejoin.` |

## Open questions

**A. Questions only the founders can answer**

1. Which office is the candidate running for, in which state, and in which election year? That picks the preset (federal, Connecticut, New York State, New York City) and decides which half of section 4 matters.
2. Is she taking public financing (Connecticut's Citizens' Election Program or a New York matching program)? If yes, the donation form, the documentation kept for each gift and the tracker all change.
3. Who is the legal sender of automated messages: the committee, with the agency as its vendor? Put that in a one-page agreement. The foreign-national rule's "substantial assistance" clause reaches vendors. [VERIFIED, 11 CFR 110.20(h)]

**B. For counsel or the treasurer**

4. Does an unpaid Instagram or Messenger DM, or a broadcast to more than 500 people, need a "Paid for by" line under federal law, Connecticut's CGS 9-621 or New York's Election Law 14-106? The default assumes yes.
5. Does Connecticut's data privacy act reach a candidate committee (a 527 organization that is not on the statute's nonprofit list) now that processing any "sensitive data" brings an entity in scope? See section 5.1.
6. Exact wording of the donation eligibility line and the procedure for U.S. citizens who live abroad (passport copy safe harbour).
7. For a Connecticut program candidate: does the ActBlue form in use collect the certification SEEC requires for a qualifying contribution, and which fields must Campaign HQ keep?
8. Is the candidate's own Page authorized for political ads on Meta, in case any paid message product is ever used?

**C. Facts this session could not confirm (the one-hour checklist)**

| # | What to check | Where |
|---|---|---|
| 9 | Final status of California AB 410 (bots: disclosure), and its operative date if it was chaptered | [leginfo bill status](https://leginfo.legislature.ca.gov/faces/billStatusClient.xhtml?bill_id=202520260AB410) |
| 10 | Whether Colorado SB 26-189 keeps any "you are talking to an AI" duty from January 1, 2027 | [leg.colorado.gov](https://leg.colorado.gov/) |
| 11 | Current text of Utah's and Maine's AI-disclosure laws, and whether New Jersey, Illinois, New York or any other state enacted a general chatbot-disclosure law during 2026 | State legislature sites named in section 1.2 |
| 12 | Meta: exact current wording on automation disclosure, opt-out, payment data, the window, which tags are still accepted, and whether Meta's opt-in marketing-message product may carry political or fundraising content | The three pages in section 2.8 |
| 13 | WhatsApp: the political exclusion, word for word | [WhatsApp Business policy](https://business.whatsapp.com/policy) |
| 14 | FEC: the other 2025 to 2026 limits, the date the 2027 to 2028 limits appear, and whether the Commission has a quorum (if it does not, check whether the limits announcement is delayed) | [FEC contribution limits](https://www.fec.gov/help-candidates-and-committees/candidate-taking-receipts/contribution-limits/) |
| 15 | FEC: sections 104.3, 104.7, 102.9 and 110.11 word for word; any advisory opinion on disclaimers in text or direct messages | [eCFR title 11](https://www.ecfr.gov/current/title-11) and [FEC advisory opinions](https://www.fec.gov/data/legal/advisory-opinions/) |
| 16 | FEC and FCC: any movement in 2025 or 2026 on AI-generated campaign content | [fec.gov](https://www.fec.gov/), [fcc.gov](https://www.fcc.gov/) |
| 17 | Connecticut: contribution limits chart by office; primary grant amounts; statewide thresholds; when 2028 figures are published; whether the state passed an election deepfake or chatbot law in 2026 | [SEEC 2026 CEP Overview](https://seec.ct.gov/Portal/data/CEP/news/2026CEPOverview.pdf), [seec.ct.gov](https://seec.ct.gov/) |
| 18 | New York State: contribution limits chart; regular-election thresholds and public-fund caps for Senate and Assembly; anything the 2027 session changes | [elections.ny.gov](https://elections.ny.gov/contribution-limits), [PCFB handbook](https://pcfb.ny.gov/system/files/documents/2026/03/pcfb-handbook-version-2-final-draft-accessible-03182026.pdf) |
| 19 | New York City: the 2029 limits, thresholds and match figures | [CFB limits and thresholds, 2029](https://nyccfb.info/candidate-services/limits-thresholds/2029) |
| 20 | Breach-notification details for Connecticut and New York, and the privacy-act exemptions | Links in sections 5.1 and 5.2 |
| 21 | TCPA revocation-rule dates now in force, and Campaign Verify's current fee and token rules | [FCC political calls and texts guide](https://www.fcc.gov/rules-political-campaign-calls-and-texts), [campaignverify.org](https://www.campaignverify.org/) |

**D. To make that pass possible in a later session**

The session's network settings need to allow at least: `leginfo.legislature.ca.gov`, `www.fec.gov`, `www.ecfr.gov`, `developers.facebook.com`, `business.whatsapp.com`, `seec.ct.gov`, `www.cga.ct.gov`, `elections.ny.gov`, `pcfb.ny.gov`, `www.nyccfb.info`, `www.nysenate.gov`, `le.utah.gov`, `leg.colorado.gov`, `legislature.maine.gov`, `www.fcc.gov`. The shared web-search budget also needs room: this file used about 8 searches and wanted about 45.
