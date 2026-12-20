# Compliance guardrails for Campaign HQ: DM automation and donor-data dashboards

Research notes dated 2026-12-20 (second pass, same day). This is product research, not legal advice. Anything marked "counsel" must be confirmed by the campaign's lawyer, and anything about money by its treasurer, before the campaign relies on it.

## How to read this file

Every load-bearing fact carries one of these tags.

| Tag | Meaning in this file |
|---|---|
| **[VERIFIED]** | The primary page was read in full this session on the publisher's own site (fec.gov, developers.facebook.com). |
| **[VERIFIED, mirror]** | The official text was read in full this session, but from a faithful copy rather than the publisher's site: the eCFR text of Title 11 in the GitHub repository [lexifina/united-states-cfr-law](https://github.com/lexifina/united-states-cfr-law/tree/main/title-11) (the FEC's own page for the same rule is linked next to it where one exists). |
| **[VERIFIED, earlier pass]** | California Business and Professions Code 17940 to 17943 were read in full on 2026-12-20 in the first pass of this file through the Legal Data Hunter copy of the official leginfo text (snapshot 2026-04-04). That service's daily quota was spent and could not be re-opened in this pass; a search this pass matched the wording. |
| **[REPORTED]** | Seen only as a search-result summary (even when the result was an official page), or in a secondary source. Not read in full. |
| **[UNSURE]** | From the researcher's memory (training data to about mid-2026) or our own inference. Links next to these were not opened. |

**What changed in this pass.** A page reader for fec.gov and developers.facebook.com worked, so the FEC limits, itemization, best-efforts, foreign-national, sale-or-use, disclaimer and AI pages, and Meta's messaging policy, Developer Policies and Human Agent pages, were read in full. Meta's own text replaced the third-party guides in section 2 and turned up two rules the first pass missed: message tags may never be used to "request donations", and political Pages are not eligible for News Messaging. The FEC's own site shows it has **no quorum** (two commissioners, four vacant seats). State sites (seec.ct.gov, elections.ny.gov, pcfb.ny.gov, nyccfb.info, leginfo, le.utah.gov, legislature.maine.gov) still could not be opened, so every Connecticut and New York number is [REPORTED] from search extracts of the official PDFs. "Open questions" at the end lists exactly what is left to check.

## Bottom line

1. **Bot disclosure ships ON and cannot be switched off.** California makes it unlawful to use an undisclosed bot to talk with a person in California "to influence a vote in an election", and a person "shall not be liable under this section if the person discloses that it is a bot" [VERIFIED, earlier pass, Cal. Bus. & Prof. Code 17941]. Meta's own policy says that "when required by applicable law" automated chats must disclose "at the beginning of any conversation or message thread, after a significant lapse of time, or when a chat moves from human interaction to automated experience", names California users, and recommends disclosure everywhere [VERIFIED, [Meta messaging policy](https://developers.facebook.com/documentation/business-messaging/messenger-platform/policy)]. Maine has a similar consumer-chatbot law in force [REPORTED]. Default line: `Hi! This is {campaign_name}'s automated assistant. I'm a bot, not a person. Reply HUMAN to reach our team or STOP to opt out.`
2. **Never put a donation ask in anything sent outside Meta's standard window.** Meta's Developer Policies say: "Do not use Message Tags or utility messages to send promotional content ... request donations ... send polls". The standard window is 24 hours, up to 7 days after a click-to-Messenger or click-to-Direct ad; the Human Agent tag lets a person (not automation) reply for 7 days [VERIFIED, [Developer Policies](https://developers.facebook.com/devpolicy/), [Human Agent](https://developers.facebook.com/documentation/development/features-reference/human-agent)]. Fundraising automation runs only inside an open window.
3. **Opt-out is immediate and channel-wide.** Meta: "Immediately respect all requests (on or off Messenger and Instagram Messaging) by people to block, discontinue, or otherwise opt out" [VERIFIED, Developer Policies]. Never ask for card or bank numbers in chat: "Don't share or ask people to share individual payment card, financial account numbers or other cardholder data" [VERIFIED, same].
4. **The foreign national ban binds every campaign, federal, state or local, and covers asking, not only accepting.** "No person shall knowingly solicit, accept, or receive" such a contribution; "knowingly" includes ignoring a foreign address or a donor who "resides abroad"; "substantial assistance" is also barred [VERIFIED, mirror, 11 CFR 110.20; [FEC foreign nationals page](https://www.fec.gov/help-candidates-and-committees/foreign-nationals/), VERIFIED]. The chat attaches an eligibility line to every donation link and stops and hands to a person when someone signals they are not a citizen or green card holder.
5. **The campaign's own ActBlue records are fine to use. Contributor data copied from FEC reports is not**, for soliciting or any commercial purpose, "even with the committee's permission" (AO 1979-03) [VERIFIED, [FEC sale or use page](https://www.fec.gov/updates/sale-or-use-contributor-information/); 11 CFR 104.15, VERIFIED, mirror]. The FEC says the restriction "does not prevent a committee from compiling and distributing its own list of contributors" [VERIFIED, same page].
6. **Limits are dated presets, never constants.** Federal 2025 to 2026: $3,500 per election from an individual to a candidate, "indexed for inflation in odd-numbered years" [VERIFIED, [FEC limits](https://www.fec.gov/help-candidates-and-committees/candidate-taking-receipts/contribution-limits/)]. The 2027 to 2028 figures are not on the FEC site as of today, and the FEC currently has no quorum [VERIFIED, [FEC leadership page](https://www.fec.gov/about/leadership-and-structure/)]. Connecticut 2026 Citizens' Election Program: qualifying gifts $5 to $340; Senate $20,100 from 300 district-town residents, House $6,700 from 150; full general grants $131,155 and $38,575 [REPORTED, SEEC]. New York 2026: $5,000 per election to a Senate candidate, $3,000 Assembly, $9,000 statewide; legislative match on the first $250 from district residents [REPORTED, Board of Elections 2026 chart and PCFB].
7. **Itemize over $200 per election cycle, and run best efforts.** A candidate committee itemizes a person whose gifts exceed or aggregate over $200 in the election cycle; missing occupation or employer needs one follow-up "within 30 days of receipt", which "may not include an additional solicitation" [VERIFIED, [FEC itemization](https://www.fec.gov/help-candidates-and-committees/filing-reports/individual-contributions/), [FEC best efforts](https://www.fec.gov/help-candidates-and-committees/best-efforts-document-receipts/)]. A new cycle began November 4, 2026 [VERIFIED, [FEC updates](https://www.fec.gov/updates/)].
8. **"Paid for by" travels with every donation link and every broadcast.** Federal law requires it on committee websites and "internet applications ... available to the general public", on email over 500 substantially similar messages, and on anything "placed or promoted for a fee"; unpaid internet communications are otherwise not "public communications" [VERIFIED, mirror, 11 CFR 100.26 and 110.11(a); FEC disclaimers page, VERIFIED]. Whether an unpaid DM needs one is unsettled, so the default is ON, and a flow with a donation link cannot be published until the line is filled in.
9. **Federal cash and anonymous limits are $100 and $50** [VERIFIED, FEC limits page; 11 CFR 110.4(c), VERIFIED, mirror]. **Do not build on WhatsApp**: its policy text on political users was not confirmed this pass [UNSURE], and the pillar does not need it.
10. **Privacy: design out the risky data.** Campaigns are mostly outside CCPA-style privacy acts (the CCPA's "business" is a for-profit entity) but inside breach-notification laws (Connecticut 60 days [REPORTED], New York 30 days [UNSURE]). Store no passwords, no card data and no immigration-status field. **AI content:** the FEC's only move is a 2024 interpretive rule that its fraudulent-misrepresentation ban is "technology neutral" [VERIFIED, [FEC Record](https://www.fec.gov/updates/commission-approves-notification-of-disposition-interpretive-rule-on-artificial-intelligence-in-campaign-ads/)]; the FCC's 2024 broadcast-only AI ad proposal was never confirmed as adopted [REPORTED].

## 1. Bot-disclosure laws that reach automated political chat

Short version: only California has a bot law that names elections. Every other state law found here is written around "consumer transactions", "trade and commerce" or "companion" chatbots, so its reach over a campaign's DM assistant is arguable rather than clear. One plain disclosure at the start of every automated conversation, plus a truthful answer whenever someone asks, satisfies all of them. That is why the guardrail ships ON and cannot be switched off.

### 1.1 California: Business and Professions Code sections 17940 to 17943 (SB 1001 of 2018, the "B.O.T. Act")

Text below was read in full in the first pass on 2026-12-20 (official leginfo text, snapshot dated 2026-04-04, through the Legal Data Hunter copy; source: [leginfo, BPC 17941](https://leginfo.legislature.ca.gov/faces/codes_displaySection.xhtml?lawCode=BPC&sectionNum=17941.)). The service's quota was spent in this pass; a search this pass returned the same 17941 wording on [california.public.law](https://california.public.law/codes/business_and_professions_code_section_17941) [REPORTED].

| Section | What it says | Tag |
|---|---|---|
| 17940(a) | "Bot" means "an automated online account where all or substantially all of the actions or posts of that account are not the result of a person." | [VERIFIED, earlier pass] |
| 17940(b) | "Online" means "appearing on any public-facing Internet Web site, Web application, or digital application, including a social network or publication." | [VERIFIED, earlier pass] |
| 17940(c) | "Online platform" means a public-facing site or app "that has 10,000,000 or more unique monthly United States visitors or users for a majority of months during the preceding 12 months." | [VERIFIED, earlier pass] |
| 17940(d) | "Person" covers natural persons, companies, associations, governments "or other legal entity or any combination thereof." | [VERIFIED, earlier pass] |
| 17941(a) | "It shall be unlawful for any person to use a bot to communicate or interact with another person in California online, with the intent to mislead the other person about its artificial identity for the purpose of knowingly deceiving the person about the content of the communication in order to incentivize a purchase or sale of goods or services in a commercial transaction or to influence a vote in an election. A person using a bot shall not be liable under this section if the person discloses that it is a bot." | [VERIFIED, earlier pass] |
| 17941(b) | "The disclosure required by this section shall be clear, conspicuous, and reasonably designed to inform persons with whom the bot communicates or interacts that it is a bot." | [VERIFIED, earlier pass] |
| 17942 | Duties are cumulative with other law; provisions are severable; "This chapter does not impose a duty on service providers of online platforms, including, but not limited to, Web hosting and Internet service providers." | [VERIFIED, earlier pass] |
| 17943 | "This chapter shall become operative on July 1, 2019." | [VERIFIED, earlier pass] |

What that means for Campaign HQ:

- **Who is covered.** Any "person" (a committee is one) who uses a bot to talk with "another person in California". There is no requirement that the sender be in California. A Connecticut or New York campaign is covered the moment a Californian messages its Instagram or Facebook account. [VERIFIED, earlier pass; our reading of the text]
- **Trigger.** All of: a bot; intent to mislead about its artificial identity; purpose of knowingly deceiving about the content; and the aim of influencing a vote in an election (or a commercial sale). A campaign assistant that answers questions about the candidate and asks for support is squarely in the "influence a vote" lane. [VERIFIED, earlier pass; our reading]
- **What disclosure is enough.** Saying it is a bot, in a way that is "clear, conspicuous, and reasonably designed to inform". Disclosure is a complete defence ("shall not be liable under this section if the person discloses that it is a bot"). The statute sets no wording, no timing and no frequency. [VERIFIED, earlier pass]
- **Gap not to rely on.** "Bot" is defined at the account level ("all or substantially all of the actions or posts of that account"). A campaign account where people post and only DMs are automated may sit outside the literal definition. That is an argument for a lawyer after the fact, not a reason to skip the disclosure. [UNSURE, our reading; no case law checked]
- **Enforcement.** The chapter itself has no penalty clause and no private right of action. [VERIFIED, earlier pass: nothing in sections 17940 to 17943] Commentary at the time of passage said enforcement runs through California's Unfair Competition Law (Attorney General and local prosecutors, civil penalties per violation). [UNSURE, from memory of law-firm commentary such as [Perkins Coie](https://perkinscoie.com/insights/blog/i-am-robot-californias-new-law-requires-disclosure-use-bots) and [DWT](https://dwt.com/blogs/artificial-intelligence-law-advisor/2019/07/is-there-anybody-behind-that-bot); not re-read this session]

**Pending change to watch: AB 410 (2025 to 2026 session, "Bots: disclosure").** It would amend sections 17940 to 17942 and replace 17943. [REPORTED, [LegiScan](https://legiscan.com/CA/bill/AB410/2025)] The last official status a search could see was "held under submission" in the Senate Appropriations Committee on August 29, 2025. [REPORTED, [leginfo bill status](https://leginfo.legislature.ca.gov/faces/billStatusClient.xhtml?bill_id=202520260AB410)] Search results for 2026 conflict: one court-legislation tracker shows the word "CHAPTERED" near AB 410 but mixes several bills on the same page, and one private site claims it is "in force". [REPORTED, conflicting] The official code text snapshot of April 4, 2026 still showed the original 2018 wording. [VERIFIED, earlier pass] A search this pass again found only the August 29, 2025 "held under submission" status [REPORTED, [LegiScan AB 410](https://legiscan.com/CA/bill/AB410/2172)]. From memory, the 2025 drafts would have required a bot to say it is a bot at first contact, to answer truthfully when asked whether it is a bot or a human, and never to deny being a bot, without the "intent to mislead" and "influence a vote" limits. [UNSURE] Our defaults in section 1.4 already meet that stricter standard, so the product does not depend on how AB 410 ended. **Counsel: confirm AB 410's final status on leginfo and, if chaptered, its operative date.**

Related California laws that do **not** change the default: SB 243 of 2025 (companion chatbots, in force January 1, 2026) targets chatbots built to act as companions and excludes customer-service style bots [UNSURE, from memory; confirm at [leginfo](https://leginfo.legislature.ca.gov/)]. Keep the campaign assistant scoped to campaign questions so it never looks like a "companion".

### 1.2 Other states (status as best known on 2026-12-20)

| State | Law | Who is covered | Trigger | What disclosure is enough | Tag |
|---|---|---|---|---|---|
| Utah | Artificial Intelligence Policy Act (SB 149 of 2024), narrowed by SB 226 of 2025. The disclosure duty, enacted as 13-75-103 effective May 7, 2025, now appears in the code as **Title 13, Chapter 77, section 13-77-103 "Required disclosures"**, with an amendment from the 2026 General Session (Chapter 95) whose text was not seen | A "supplier" using generative AI in a "consumer transaction"; a stricter duty for regulated occupations | Ordinary suppliers: when a person makes a clear and unambiguous request to know whether they are talking to AI. Regulated occupations: a prominent disclosure at the start of a "high-risk" interaction | Disclose that it is generative AI, not a human. Safe harbour (13-75-104 in the enrolled bill) when the AI itself clearly and conspicuously discloses at the outset | [REPORTED, [enrolled SB 226](https://le.utah.gov/Session/2025/bills/enrolled/SB0226.pdf), [current 13-77-103](https://le.utah.gov/xcode/Title13/Chapter77/C13-77-S103_2025050720250507.html), [FPF overview](https://fpf.org/wp-content/uploads/2025/04/Overview-of-Utahs-2025-Enacted-AI-Legislation.pdf); the 2026 amendment's content is UNSURE] |
| Colorado | Colorado AI Act, SB 24-205 (2024), **repealed and replaced by SB 26-189, signed May 14, 2026** | The 2024 act required anyone offering an AI system "intended to interact with consumers" to say so (from memory). SB 26-189 replaces the "high-risk AI" framework with transparency duties for "automated decision making technology" used in "consequential decisions"; Attorney General enforcement, 60-day cure, no private right of action | Law-firm summaries describe no general chatbot-disclosure duty in SB 26-189; a campaign help desk makes no "consequential decisions" | n/a for a campaign assistant, as far as the summaries show | [REPORTED, effective January 1, 2027 per [Goodwin](https://www.goodwinlaw.com/en/insights/publications/2026/06/alerts-technology-fs-colorado-enacts-law-repealing-replacing-landmark-ai-act), [DWT](https://www.dwt.com/blogs/privacy--security-law-blog/2026/05/colorado-ai-act-repeal-new-transparency-law), [MoFo](https://www.mofo.com/resources/insights/260515-colorado-hits-reset-ai-regulation); a pending xAI motion for a preliminary injunction could move the date. Confirm the bill text at [leg.colorado.gov](https://leg.colorado.gov/)] |
| Maine | LD 1727 of 2025, "An Act to Ensure Transparency in Consumer Transactions Involving Artificial Intelligence", enacted as Public Law 2025, chapter 294, signed June 12, 2025; codified at **10 M.R.S. section 1500-DD** (Title 10, chapter 241, "Communications with Consumers via Artificial Intelligence", reallocated from 1500-Y) | A person using an "artificial intelligence chatbot" (software that "simulates human conversation and interaction through textual or aural communications") in trade and commerce with a consumer | Use that could mislead a reasonable consumer into thinking they are dealing with a human | A clear and conspicuous notice that the consumer is not engaging with a human. Violations are Unfair Trade Practices Act violations enforced by the Attorney General | [REPORTED, [Maine bill page](https://legislature.maine.gov/legis/bills/display_ps.asp?LD=1727&snum=132), [10 M.R.S. 1500-DD](https://legislature.maine.gov/statutes/10/title10sec1500-DD.html), [law summary](https://lldc.mainelegislature.org/Open/Sums/132/sum132-LD-1727.pdf). Whether a campaign's messages are "trade and commerce" is a counsel question] |
| New York | General Business Law article 47 ("AI companion models"), in force November 5, 2025 | Operators of "AI companions" (systems that simulate an ongoing human-like relationship) | Every interaction with an AI companion | Notice at the start and at least every three hours that the user is not talking to a human, plus self-harm safeguards | [UNSURE, from memory; confirm at [nysenate.gov, GBS article 47](https://www.nysenate.gov/legislation/laws/GBS/A47)] |
| New York | Election Law 14-106(5), "materially deceptive media" (2024) | Anyone distributing deepfake-style political media | Manipulated image, audio or video of a candidate in a political communication | A printed or spoken notice that the media has been manipulated | [UNSURE, from memory; confirm at [nysenate.gov, ELN 14-106](https://www.nysenate.gov/legislation/laws/ELN/14-106)]. About media, not chat |
| New Jersey | No enacted general bot-disclosure statute was confirmed. One 2026 tracker claims a New Jersey bot law "in force since July 19, 2020" without naming it | n/a | n/a | n/a | [UNSURE; the tracker claim is unsupported and conflicts with memory. Confirm at [njleg.gov](https://www.njleg.gov/)] |
| Illinois | No enacted general chatbot-disclosure statute was found. A 2025 law bars AI therapy services (not relevant here) | n/a | n/a | n/a | [UNSURE, from memory; a House bill adding chatbot disclosure to the Consumer Fraud Act was pending in 2025. Confirm at [ilga.gov](https://www.ilga.gov/)] |
| Texas | Texas Responsible AI Governance Act (HB 149), in force January 1, 2026 | State agencies and certain health-care uses | Government or health-care AI interaction with a consumer | Disclosure of AI | [UNSURE, from memory]. Does not reach a private campaign |
| Several states | "Companion chatbot" and minor-safety laws: California SB 243 (in force January 1, 2026), New York GBL article 47, and 2026 enactments in Oregon, Washington and Nebraska reported with 2027 start dates | Operators of companion chatbots | Companion-style interaction | Periodic "this is AI" notices | [REPORTED, [Orrick, 2026 state chatbot laws](https://www.orrick.com/en/Insights/2026/04/2026-State-Chatbot-Laws-Key-Provisions-and-Regulatory-Trends) and trackers; not read in full]. Out of scope if the assistant stays a campaign help desk |

Federal backdrop: there is no federal bot-disclosure statute. [UNSURE, from memory] Deceptive bot use by a business can be pursued under section 5 of the FTC Act, which does not normally reach a campaign committee itself but does reach vendors. [UNSURE] A December 2025 executive order told federal agencies to challenge some state AI laws; it does not by itself cancel any of the laws above, and its status at the end of 2026 was not checked. [UNSURE]

### 1.3 Why one default covers all of them

| Requirement | Strictest version found | How the default meets it |
|---|---|---|
| Say it is a bot | California: clear, conspicuous, reasonably designed to inform | First automated message of every conversation names itself as automated and "a bot, not a person" |
| Say it early | Meta's own policy (section 2): "at the beginning of any conversation or message thread, after a significant lapse of time, or when a chat moves from human interaction to automated experience" [VERIFIED]. Maine: before a reasonable consumer could be misled [REPORTED] | Disclosure is injected by the engine, not by the flow author, at those three moments |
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

Read in full this session: Meta's [Messenger Platform and IG Messaging API policy](https://developers.facebook.com/documentation/business-messaging/messenger-platform/policy) (page dated "Updated: Sep 28, 2026"), the Messenger and Instagram section of the [Meta Developer Policies](https://developers.facebook.com/devpolicy/), and the [Human Agent](https://developers.facebook.com/documentation/development/features-reference/human-agent) feature page (dated "Updated: Jul 1, 2026"). The Send API reference and the message tags list did not render in the page reader, so the list of tags still accepted is from a sibling research file [REPORTED].

### 2.1 Disclosure of automation

Meta's policy page, quoted in full [VERIFIED, [policy](https://developers.facebook.com/documentation/business-messaging/messenger-platform/policy)]:

> "When required by applicable law, automated chat experiences must disclose that a person is interacting with an automated service: at the beginning of any conversation or message thread, after a significant lapse of time, or when a chat moves from human interaction to automated experience. Automated chat experiences that serve the following groups should pay special attention to this requirement: California market or California users; German market or German users. Disclosures may include but are not limited to: 'I'm the [Page Name] bot,' 'You are interacting with an automated experience,' 'You are talking to a bot,' or 'I am an automated chatbot.' Even where not legally required, we recommend informing users when they're interacting with an automated chat as best practice"

Default: section 1.4. The engine sends the disclosure at exactly those three moments. "Significant lapse of time" is not defined; our default is 24 hours since the last disclosure in the thread.

### 2.2 The standard messaging window, tags and other ways to send

| Rule | Meta's words or detail | Tag |
|---|---|---|
| Standard window | "For most user actions, it lasts 24 hours. When the user action is a person sending their first message after clicking a Click-to-Messenger or Click-to-Direct ad, the window may last up to 7 days from that message. Messages sent within the standard messaging window may contain promotional content." | [VERIFIED, policy page] |
| What opens the window | A message to the Page; a call-to-action button such as Get Started; the first message after a click-to-message ad; a plugin (Send to Messenger, Checkbox); "an m.me or ig.me link with a ref parameter on an existing thread"; a reaction to a message | [VERIFIED, policy page] |
| Tags: no fundraising | "Do not use Message Tags or utility messages to send promotional content or other advertising, marketing, or solicitations including but not limited to the promotion of goods or services; to upsell; communicate new product announcements; request donations; send daily deals, coupons, discounts or sale announcements; to send polls or user questionnaires. Use the Marketing Messages API for Messenger if you want to send marketing or promotional content." | [VERIFIED, [Developer Policies](https://developers.facebook.com/devpolicy/)] |
| Tags: intended purpose only | "You may only use a Message Tag, template, utility message, quick reply or other structured message or feature for its intended purpose as described within our Developer Docs." Misuse "may result in restrictions on your ability to send messages" | [VERIFIED, Developer Policies and policy page] |
| Human Agent | The `human_agent` tag lets businesses "respond to user messages on Instagram/Messenger manually outside the 24-hour standard messaging window. This tag extends the 24-hour response window to 7 days (since the last message or in-thread action from the user)." Allowed usage: "human agent support in cases where a user's issue cannot be resolved in the standard messaging window." Needs App Review and business verification | [VERIFIED, [Human Agent page](https://developers.facebook.com/documentation/development/features-reference/human-agent)] |
| Retired tags | Since April 27, 2026 the tags `CONFIRMED_EVENT_UPDATE`, `ACCOUNT_UPDATE` and `POST_PURCHASE_UPDATE` return error 100; Recurring Notifications were deprecated February 10, 2026 | [REPORTED, sibling file [meta-messaging-api.md](meta-messaging-api.md), citing Meta's changelog; the tag reference did not render here] |
| One-time Notification | Messenger only (not Instagram): one follow-up message after the person explicitly asks to be notified; token valid up to 1 year | [VERIFIED, policy page] |
| Private replies | One message in reply to a Page post comment or visitor post, "within 7 days of the referenced user action" (Messenger; Instagram has its own Private Replies page) | [VERIFIED, policy page] |
| Sponsored messages | Paid messages outside the window to people with an open conversation, labelled "Sponsored", must follow advertising policies; Messenger only | [VERIFIED, policy page] |
| News messaging | Only for registered news publishers. "Other Pages including those that provide general updates from businesses, groups, interests, politicians or other entities with commercial, promotional, or political purposes are not eligible" | [VERIFIED, Developer Policies] |
| Responsiveness | Bots marked "automated" must respond to all input "within 30 seconds"; Pages can set the bot type to automated, manual or hybrid | [VERIFIED, policy page] |

Defaults: the engine tracks `window_expires_at` per thread (24 hours, or 7 days after a click-to-message ad's first message); any automated step scheduled after expiry is dropped, not queued; **no message containing a donation link, a donation ask or a poll may be sent with any tag**; broadcasts go only to people inside their window (the Marketing Messages API is a separate opt-in product whose availability to political Pages was not confirmed [UNSURE]); the inbox shows "window closed, a person can still reply for N days" and applies `HUMAN_AGENT` only to messages typed by a signed-in person, and only to answer the person's own question, never to fundraise; the Page's bot type is set to "hybrid".

### 2.3 Opt-in and opt-out

- Opt-in: "Don't contact people in Messenger or Instagram Messaging unless you ... have obtained legally sufficient consent, permission, and/or opt-in ... under all applicable laws." [VERIFIED, Developer Policies]
- Opt-out: "Provide an appropriate legally sufficient means for people to request an opt-out of this messaging functionality, on an ongoing basis. Immediately respect all requests (on or off Messenger and Instagram Messaging) by people to block, discontinue, or otherwise opt out of the messaging functionality." [VERIFIED, Developer Policies]
- Negative feedback: experiences with "excessive negative feedback" may be "feature limited, paused, rate-limited or removed", and developers should monitor block rate. [VERIFIED, Developer Policies]
- Support contact: "Maintain a Facebook Page that provides accurate customer support contact information, including your mailing address and one or more of the following: email address, web address, or telephone number." [VERIFIED, Developer Policies]

Defaults: STOP, UNSUBSCRIBE, CANCEL, END, QUIT and "opt out" in any case stop all automation and broadcasts for that person at once, on every channel; the confirmation in section 6 is the last automated message; an email or verbal request can be entered by staff ("opted out off-platform", which Meta's "on or off Messenger" wording requires us to honour); nobody can re-subscribe a person except the person (START). Setup checklist: the campaign's Facebook Page shows a mailing address and an email or website.

### 2.4 Human escalation

- Meta does not require a human path, but it defines "hybrid" bots and gives the Human Agent tag for issues "that cannot be resolved in the standard messaging window". [VERIFIED, policy page and Human Agent page] Instagram-linked Pages: everyone with a Page role of moderator or above can read and answer Instagram messages, and the Instagram account owner must be told so before linking. [VERIFIED, Developer Policies]

Default: HUMAN (or "agent", "person", "real person", "talk to someone") pauses automation on that thread, notifies the team, and shows the 7-day countdown in the inbox. Automation stays paused until a team member hands the thread back, which triggers `bot.disclosure.handback`. Setup checklist: the founders confirm they have told the Instagram account owner who can read DMs.

### 2.5 Content and data restrictions that matter for a campaign

| Restriction (Meta's words) | Tag |
|---|---|
| "Don't share or ask people to share individual payment card, financial account numbers or other cardholder data within messages or calls." Money moves only through the ActBlue link | [VERIFIED, Developer Policies] |
| Spam "as defined in the Community Standards is not allowed", including bots run "at very high frequencies", "inauthentic behavior", "failing to deliver promised experiences" and "deceptive or malicious URLs" | [VERIFIED, Developer Policies] |
| "Don't return confusing or nonsensical messages to users or send generic error messages." | [VERIFIED, Developer Policies] |
| Data: "Don't use any data obtained from us about the people you reach in Messenger and/or Instagram Messaging, other than the content of message threads or calls, for any purpose other than as reasonably necessary to support the message or calling types you elect to use." | [VERIFIED, Developer Policies] |
| Tech providers (the agency): must have "the authority to act as an agent for the entity", use the platform "strictly for the benefit of that entity", and not offer approved-only features to unapproved entities | [VERIFIED, Developer Policies] |

The data rule matters for the dashboards: profile data Meta returns about a person (name, profile picture, follower count) should be used to run that conversation, not merged into the donor table or used to build voter or donor profiles. Message content the person typed (for example an email address they chose to share) is outside that limit. Default: Meta-sourced profile fields live in the messaging tables only; a contact is linked to an ActBlue donor only when the person types an email or phone number that matches.

### 2.6 Anything specific to political actors

- **Organic messaging.** Nothing in the three Meta pages read this session bars a candidate from using the Messenger or Instagram messaging APIs on the campaign's own accounts. The only political wording found is the News Messaging exclusion above. [VERIFIED, as a reading of those pages; other Meta terms were not read]
- **Paid reach.** Ads about "social issues, elections or politics", including click-to-message ads and sponsored messages, need Meta's advertiser authorization and a "Paid for by" disclaimer and go in the Ad Library. [REPORTED, sibling file [political-chat-automation.md](political-chat-automation.md), citing [Meta's policy](https://transparency.meta.com/policies/ad-standards/SIEP-advertising/SIEP/)] Sponsored messages "must comply with advertising policies" [VERIFIED, policy page].
- **AI in political ads.** Advertisers must disclose realistic digitally created or altered content. [UNSURE, from memory]
- **App Review.** Describe the use honestly ("automated replies and inbox for a political campaign's own Page and Instagram account"). [UNSURE, our judgement]

### 2.7 WhatsApp

- The Developer Policies point WhatsApp users to the separate "WhatsApp Business Messaging Policy". [VERIFIED, Developer Policies] A search this pass found that policy's general rules (opt-in, no deceptive or spammy messages, prohibited organizations) but **no political wording** in the extracts, and most results were from unofficial mirror domains. [REPORTED, [business.whatsapp.com/policy](https://business.whatsapp.com/policy)] The first pass's memory that it excludes political parties and candidates remains [UNSURE].

Default: **no WhatsApp integration.** It is not needed for the ManyChat-replacement pillar. If the campaign asks for it later, someone reads the current policy text first.

### 2.8 Pages to re-open before launch

1. [Messenger Platform and IG Messaging API policy](https://developers.facebook.com/documentation/business-messaging/messenger-platform/policy) and [Developer Policies](https://developers.facebook.com/devpolicy/), section 5: re-read for changes (both read this session).
2. The message tags list in the [Send API reference](https://developers.facebook.com/documentation/business-messaging/messenger-platform/reference/send-api): confirm which tags still work (did not render here).
3. [WhatsApp Business Messaging Policy](https://business.whatsapp.com/policy): the political question.
4. Meta's Marketing Messages for Messenger terms: whether a political Page may use them.

## 3. FEC rules that touch the dashboards and the chat

**Scope first.** FEC rules bind candidates for federal office (U.S. House, Senate, President). A state or local candidate follows state law (section 4). Two federal rules still reach every campaign in the country: the foreign national ban, which covers contributions "in connection with any Federal, State, or local election" [VERIFIED, mirror, [11 CFR 110.20(b)](https://github.com/lexifina/united-states-cfr-law/blob/main/title-11/part-0110/sec-0020.md); same wording on the [FEC foreign nationals page](https://www.fec.gov/help-candidates-and-committees/foreign-nationals/), VERIFIED], and federal telecom law for texting (section 5.4). The product must ask "federal, Connecticut or New York?" during setup and load the matching preset. Nothing below should be hard-coded.

**The FEC has no quorum.** Its leadership page lists two commissioners (Shana M. Broussard, "Commissioner Acting as Chair", and Dara Lindenbaum) and four vacant seats; "at least four votes are required for any official Commission action" [VERIFIED, [FEC leadership and structure](https://www.fec.gov/about/leadership-and-structure/)]. Its disclaimers page says guidance will be revised after the June 30, 2026 Supreme Court ruling on party coordinated spending "once the Commission regains a quorum" [VERIFIED, [FEC advertising and disclaimers](https://www.fec.gov/help-candidates-and-committees/advertising-and-disclaimers/)]. A Congressional Research Service update of November 24, 2026 reports a Senate hearing on two nominees on November 17, 2026 [REPORTED, [CRS R45160 via EveryCRSReport](https://www.everycrsreport.com/files/2026-11-24_R45160_c19126dcf254af911441eb3ccf36c85b60b73b36.html)]. Practical effect: no new advisory opinions or rules for now, and possibly a late announcement of the 2027 to 2028 limits [UNSURE whether the inflation adjustment needs a Commission vote].

### 3.1 Individual contribution limits

**2025 to 2026 cycle**, read in full on the [FEC contribution limits page](https://www.fec.gov/help-candidates-and-committees/candidate-taking-receipts/contribution-limits/) [VERIFIED]:

| From an individual to | Limit |
|---|---|
| A candidate committee | **$3,500 per election** (indexed) |
| A PAC (separate segregated fund or nonconnected) | $5,000 per year |
| State, district and local party committees (combined) | $10,000 per year |
| A national party committee | $44,300 per year (indexed) |
| Each additional national party account (convention, recounts and legal, headquarters building) | $132,900 per account, per year (indexed) |

Other rules from the same page [VERIFIED]:

- "*Indexed for inflation in odd-numbered years."
- "A primary, general, runoff and special election are each considered a separate election with a separate limit." A party convention counts as an election only where state law lets it choose the nominee; the page names Connecticut as an example.
- A candidate who loses the primary has no general limit; general-election money taken before the primary "must refund, redesignate or reattribute ... within 60 days of the primary".
- "Designated contributions count against the donor's contribution limits for the election that is named. Undesignated contributions count against the donor's contribution limits for the candidate's next election." Designations must be in writing and kept for three years.
- "A campaign is prohibited from retaining contributions that exceed the limits."
- Candidate committee to candidate committee: $2,000 per election. Multicandidate PAC: $5,000 per election.

**2027 to 2028 cycle: not published as of 2026-12-20.** The FEC page still shows only the 2025 to 2026 chart [VERIFIED], and a new election cycle for aggregation purposes began November 4, 2026 [VERIFIED, [FEC updates list, "New election cycle begins"](https://www.fec.gov/updates/)]. The FEC normally announces the indexed figures early in the odd year [UNSURE, from memory]. **Default:** keep $3,500 as a provisional cap, show a banner "2027 to 2028 federal limits not yet published", and store limits as dated rows (`jurisdiction, office, donor_type, amount, per, valid_from, valid_to, source_url, checked_on`) that a founder can update from a settings screen without a code release.

Dashboard defaults: a per-donor, per-election progress meter split primary and general; a warning at 90%; a hard flag on any contribution that would exceed the limit; a 60-day countdown on each flagged item for refund, redesignation or reattribution; undesignated gifts counted toward the next election.

### 3.2 The $200 itemization threshold and how aggregation works

- FEC: House and Senate committees itemize an individual's contribution on Schedule A "when it: Exceeds $200 or Aggregates over $200 when added to other contributions received from the same source during the election cycle." Itemized fields: name, mailing address, employer, occupation, election designation (primary, general, other), date of receipt, amount, and "Aggregate election-cycle-to-date total of all receipts from the source". [VERIFIED, [FEC individual contributions](https://www.fec.gov/help-candidates-and-committees/filing-reports/individual-contributions/)]
- Regulation: each person "whose contribution or contributions aggregate in excess of $200 per calendar year (or per election cycle in the case of an authorized committee)". [VERIFIED, mirror, [11 CFR 104.3(a)(4)](https://github.com/lexifina/united-states-cfr-law/blob/main/title-11/part-0104/sec-0003.md)] So candidate committees aggregate by election cycle, PACs and parties by calendar year. The 2027 to 2028 cycle began November 4, 2026 [VERIFIED, FEC updates].
- Aggregation is by person across every contribution to that committee in the cycle (primary plus general). Once the running total passes $200, that contribution and every later one is itemized with the cycle-to-date total. [VERIFIED for the rule; our reading for "every later one"]
- Recordkeeping for gifts over $50 (name, address, date, amount) and the three-year retention period are from memory of 11 CFR 102.9 [UNSURE; confirm at [eCFR part 102](https://www.ecfr.gov/current/title-11/part-102)].
- ActBlue is a conduit; money given through it counts toward the original donor's limit and $200 total, and ActBlue reports earmarked contributions on its own FEC reports. [UNSURE, from memory of 11 CFR 110.6; the sibling file [actblue-data.md](actblue-data.md) covers ActBlue's side]

Dashboard defaults: identity resolution (same person, different email or spelling) shows "possible duplicates" for a person to merge, never merges silently; itemized versus unitemized totals; donors between $150 and $200 ("next gift triggers itemization"); itemized donors with missing occupation or employer and the day their 30-day follow-up window closes.

### 3.3 Best efforts for occupation and employer (11 CFR 104.7)

Read in full on the [FEC best efforts page](https://www.fec.gov/help-candidates-and-committees/best-efforts-document-receipts/) [VERIFIED; regulation text at [11 CFR 104.7](https://github.com/lexifina/united-states-cfr-law/blob/main/title-11/part-0104/sec-0007.md), VERIFIED, mirror]:

- A candidate committee must be able to show it requested name, mailing address, occupation and employer "first, in the solicitation materials that prompted the contribution and, second, if the information is not obtained, in a follow-up request."
- Accepted wording for a candidate committee: "Federal law requires us to use our best efforts to collect and report the name, mailing address, occupation and name of employer of individuals whose contributions exceed $200 in an election cycle". The notice must be "clear and conspicuous" (not smaller type than the solicitation, not hard to read, not easily overlooked).
- Follow-up: "The request must be made within 30 days of receipt of the contribution; it may not include an additional solicitation or material on any other subject, but it may thank the contributor. The follow-up request may be made orally or in writing, including by email." Mailed requests need a pre-addressed envelope; phone requests need a memo; records of follow-ups must be kept. The follow-up must itself carry the best-efforts statement.
- If the donor does not answer but the committee already has the information in its records from the same cycle, it must use it. Late information is reported by amendment or a memo Schedule A.

Defaults: the ActBlue form carries the request and collects the fields, so the chat never asks for employer or occupation. The dashboard keeps a best-efforts queue with a 30-day clock per contribution and a ready follow-up that contains no ask and includes the required statement: `Thank you for your contribution to {committee_name}. Federal law requires us to use our best efforts to collect and report the name, mailing address, occupation and name of employer of individuals whose contributions exceed $200 in an election cycle. Could you reply with your occupation and employer? Thank you.` A person sends it; automation never does; the send is logged as the record.

### 3.4 Foreign national prohibition

Read in full this session [VERIFIED, mirror, [11 CFR 110.20](https://github.com/lexifina/united-states-cfr-law/blob/main/title-11/part-0110/sec-0020.md); and VERIFIED, [FEC foreign nationals page](https://www.fec.gov/help-candidates-and-committees/foreign-nationals/)]:

- A "foreign national" is a foreign principal, or an individual who is "not a citizen of the United States and ... not lawfully admitted for permanent residence". Green card holders may give. (110.20(a)(3); FEC page "Green Card exception")
- No foreign national may contribute "in connection with any Federal, State, or local election." (110.20(b))
- "No person shall knowingly solicit, accept, or receive from a foreign national any contribution or donation" (110.20(g)), and "No person shall knowingly provide substantial assistance in the solicitation, making, acceptance, or receipt" of one (110.20(h)). A software vendor and an agency are "persons".
- "Knowingly" includes being aware of facts that would lead a reasonable person to conclude there is "a substantial probability", or "to inquire", and then failing to conduct "a reasonable inquiry". Red flags: a foreign passport, "a foreign address", a check or wire from "a foreign bank", or a donor who "resides abroad". (110.20(a)(4) and (5))
- Safe harbour: a reasonable inquiry is made if the committee "seeks and obtains copies of current and valid U.S. passport papers" for a U.S. citizen donor with a red flag. (110.20(a)(7))
- The FEC page adds the Commission's "minimally intrusive steps" from AO 1998-14: put "a summary of the foreign national prohibition" in public political ads and solicitations "directed to audiences outside the U.S."; inquire further when a contribution comes from outside U.S. territory or shows a foreign address; and a surname alone "would not, by itself, give any reason to inquire as to the person's nationality".
- Foreign nationals may not "direct, dictate, control, or directly or indirectly participate in the decision-making process" of election activity. (FEC page; 110.20(i)) This matters for who may be invited into Campaign HQ with edit rights.

What the chat must do by default:

1. **Never ask for money in the same message that greets an unknown person.** A donation link is sent only after a user action (a tap on "Donate" or a keyword), and the eligibility line travels with it (string in section 6). This also satisfies the AO 1998-14 summary, since an Instagram audience is not limited to the U.S.
2. **Hard stop on a stated red flag.** If a person writes that they are not a U.S. citizen, are abroad on a visa, or live outside the U.S., the flow sets `donation_blocked = true`, stops donation links and donation broadcasts to them, and replies with the fixed text in section 6. Only a person can lift the block, with a note.
3. **No blanket geographic block.** U.S. citizens abroad may contribute. The rule is "pause and send to a human", not "reject".
4. **No guessing from names, language or profile.** The FEC itself says a surname alone is no reason to inquire.
5. The dashboard flags ActBlue contributions with a non-U.S. address for treasurer review and records the outcome.
6. Team invitations ask the inviter to confirm the person is a U.S. citizen or green card holder before giving rights over fundraising or spending decisions.

### 3.5 The "sale and use" restriction on data copied from FEC reports, and why the committee's own ActBlue records are different

- Regulation: "Any information copied, or otherwise obtained, from any report or statement, or any copy, reproduction, or publication thereof, filed under the Act, shall not be sold or used by any person for the purpose of soliciting contributions or for any commercial purpose, except that the name and address of any political committee may be used to solicit contributions from such committee." Soliciting "includes soliciting any type of contribution or donation, such as political or charitable contributions." Use in "newspapers, magazines, books or other similar communications" is allowed when that is not the principal purpose. [VERIFIED, mirror, [11 CFR 104.15](https://github.com/lexifina/united-states-cfr-law/blob/main/title-11/part-0104/sec-0015.md)]
- The FEC's plain-language page, read in full [VERIFIED, [FEC, sale or use of contributor information](https://www.fec.gov/updates/sale-or-use-contributor-information/), November 2, 2018]:
  - The restriction "applies only to the use of individual contributor information."
  - Impermissible: a tax-exempt group using contributor information from FEC reports "to communicate with the reported contributors" (AO 2003-24); "using a list of individual contributors copied from a committee's FEC reports is not permissible even with the committee's permission" (AO 1979-03); using contributor names "to verify names included on a commercial list" (AO 1985-16).
  - Permissible: aggregated data on committees without individual contact information (AO 2014-07, AO 2012-22); bona fide academic research (AO 1986-25).
  - **The committee's own list:** "The sale or use restriction does not prevent a committee from compiling and distributing its own list of contributors. A committee may donate, sell, rent or trade its contributor list to other committees and organizations."
- The FEC's own code repository: "you can't use contributor lists for commercial purposes or to solicit donations." [VERIFIED in the first pass, [fec-cms README](https://raw.githubusercontent.com/fecgov/fec-cms/develop/README.md)]
- The statute is 52 U.S.C. 30111(a)(4); its provision letting a committee plant up to ten pseudonyms per report to detect misuse is from memory [UNSURE; confirm at [Cornell LII](https://www.law.cornell.edu/uscode/text/52/30111)].

**Why the campaign's own ActBlue data is different.** The restriction attaches to information obtained "from any report or statement ... filed under the Act". A committee's own donor records come from its donors through ActBlue, not from a filed report, and the FEC says in so many words that the restriction "does not prevent a committee from compiling and distributing its own list of contributors". AO 1979-03 also shows the trap: data copied from the committee's *own* FEC reports by someone else stays restricted even with permission, so the product must take the list from ActBlue or the committee's records, never from fec.gov. [VERIFIED for the quotes; the application is our reading]

| Do | Do not |
|---|---|
| Mirror the campaign's **own** ActBlue contributions (API, webhook or CSV export for its own entity) | Import FEC "individual contributions" bulk files, or any committee's Schedule A, into the contacts table, including the campaign's own Schedule A |
| Use FEC data for committee-level totals and benchmarks (cash on hand, totals raised by peer committees) | Enrich a donor's missing address, employer or giving history from FEC filings |
| Let the campaign export its own list | Build "people who gave to similar candidates" prospect lists from FEC data, or match any list against FEC names (AO 1985-16) |
| Keep a `source` column on every contact and contribution (`actblue`, `manual`, `meta_dm`, `import:{file}`) | Accept an import whose source is unknown without a person confirming where it came from |

Because Campaign HQ is commercial software run by an agency, contributor-level FEC data in any product feature also touches the "commercial purpose" limb. Default: the FEC connector fetches committee summaries only, never individual contributor rows. **Counsel: confirm before adding any feature that shows named contributors from FEC data.**

### 3.6 Disclaimers ("Paid for by") for internet communications, DMs and donation links

Read in full this session: [11 CFR 110.11](https://github.com/lexifina/united-states-cfr-law/blob/main/title-11/part-0110/sec-0011.md) and [11 CFR 100.26](https://github.com/lexifina/united-states-cfr-law/blob/main/title-11/part-0100/sec-0026.md) [VERIFIED, mirror], and the [FEC advertising and disclaimers page](https://www.fec.gov/help-candidates-and-committees/advertising-and-disclaimers/) [VERIFIED].

- Scope (110.11(a)(1)): "All public communications ... made by a political committee; electronic mail of more than 500 substantially similar communications when sent by a political committee; and all websites and internet applications of political committees available to the general public." Also any person's public communication that expressly advocates or "solicit[s] any contribution" (110.11(a)(2) and (3)).
- Public communication (100.26): "The term general public political advertising shall not include communications over the internet, except for communications placed or promoted for a fee on another person's website, digital device, application, or advertising platform." Promoted for a fee means a payment "to increase the circulation, prominence, or availability of the communication" on that platform.
- Wording for a communication paid for and authorized by the candidate's committee: it must "clearly state that the communication has been paid for by the authorized political committee" (110.11(b)(1)); the FEC's example is "Paid for by the Sam Jones for Congress Committee." It must be "clear and conspicuous" (110.11(c)(1)).
- Paid internet communications with text or graphics need a written disclaimer "that can be viewed without taking any action", at least as large as most other text and with reasonable contrast; an "adapted disclaimer" (who paid, plus an indicator and a one-action mechanism such as a link) is allowed when the full one would take more than 25% of the space or cannot fit. [VERIFIED, FEC page and 110.11(c)(5) and (g)]
- No disclaimer is needed on small items where it "cannot be conveniently printed", where display "is not practicable", or on administrative items "of minimal value" with no political message such as checks and receipts. [VERIFIED, FEC page]
- Solicitations need "additional information" (the best-efforts notice). [VERIFIED, FEC page]
- Federal disclaimer rules pre-empt state ones for communications only about federal candidates. [VERIFIED, FEC page]
- Pointers the FEC lists but which were not read: AO 2002-09 (disclaimers on express advocacy "printed as text messages on cell phone screens"), AO 2011-13 (internet solicitations on mobile devices), AO 2017-05 (committee Twitter accounts). [VERIFIED that they exist and their one-line summaries, [AO 2002-09](https://www.fec.gov/data/legal/advisory-opinions/2002-09/); contents UNSURE]

Applying that to Campaign HQ (our analysis, not settled law):

| Communication | Federal disclaimer needed? | Default |
|---|---|---|
| One-to-one automated DM reply, not paid | Not a "public communication" under 100.26 (not placed or promoted for a fee) and not "electronic mail". But a DM assistant run by the committee is arguably part of an "internet application" of the committee "available to the general public" (110.11(a)(1)), and no FEC opinion on social DMs was found | Disclaimer ON for the first message of any fundraising flow, and in the assistant's welcome |
| Broadcast DM to more than 500 people with substantially the same text | Closest analogy is the 500-email rule; unsettled | Disclaimer ON, cannot be removed above 500 recipients |
| Anything paid to Meta to deliver (sponsored messages, click-to-message ads, boosted posts) | Yes: "placed or promoted for a fee". Meta's political ad authorization also applies (2.6) | Disclaimer required; block send without it |
| A donation link | The message carrying it is a solicitation; the page it opens is a committee web page that needs its own disclaimer | Link always travels with the disclaimer line and the eligibility line |
| Campaign HQ pages the public can open (sign-up forms, link pages) | Yes: committee websites and internet applications available to the public | Footer disclaimer on every public page, from the preset |
| The ActBlue form | ActBlue pages carry the committee's disclaimer | Setup checklist: "Open your ActBlue form and confirm your Paid for by line shows" |

State candidates use their state's wording (section 4); the placeholder in section 6 switches by preset.

### 3.7 Cash and anonymous contributions (federal)

Read in full this session [VERIFIED, mirror, [11 CFR 110.4](https://github.com/lexifina/united-states-cfr-law/blob/main/title-11/part-0110/sec-0004.md); and VERIFIED, [FEC limits page](https://www.fec.gov/help-candidates-and-committees/candidate-taking-receipts/contribution-limits/)]:

- Cash: no person may give "currency of the United States, or of any foreign country, which in the aggregate exceed $100" per campaign for nomination or election; a committee "shall promptly return the amount over $100". (110.4(c)(1) and (2)) FEC page: "A campaign may not accept more than $100 in cash from a particular source".
- Anonymous cash: "An anonymous contribution of cash is limited to $50. Any amount in excess of $50 must be promptly disposed of and may be used for any lawful purpose unrelated to any federal election, campaign or candidate." (FEC page; 110.4(c)(3))
- Contributions in the name of another are banned, including knowingly accepting one. (110.4(b))
- In-kind contributions count against the limit at "the usual and normal charge". (FEC page)

Defaults: the manual-entry screen for offline money warns above $100 cash per donor per election and above $50 anonymous; in-kind entries need a value and count against the limit. The chat never offers to "donate for" someone else or split a gift across names. State limits differ (section 4).

### 3.8 AI-generated campaign content: FEC and FCC status

| Body | Status | Tag | What it means for the product |
|---|---|---|---|
| FEC | On September 19, 2024 the Commission "voted not to open a rulemaking on the use of artificial intelligence (AI) in campaign ads" and adopted an Interpretive Rule that 52 U.S.C. 30124 and 11 CFR 110.16 (fraudulent misrepresentation) apply "irrespective to the technology being used": fraud "may be accomplished using AI-assisted media ... The statute, and the Commission's implementing regulation, is technology neutral." The ban covers a candidate or agent speaking for another candidate or party "in a way that is damaging to them", and anyone falsely claiming to act for a candidate or party "to solicit contributions" | [VERIFIED, [FEC Record, September 27, 2024](https://www.fec.gov/updates/commission-approves-notification-of-disposition-interpretive-rule-on-artificial-intelligence-in-campaign-ads/)] | No federal "made with AI" label. Never let the assistant claim to be, or speak for, another candidate or party, and never let anyone run a fundraising flow under a name that is not the committee's. With no quorum, no new AI rule is possible for now |
| FCC, political ads | A 2024 proposal (FCC 24-74, MB Docket 24-211) would require on-air and political-file disclosure of AI content in **broadcast** political ads; it does not reach social media. No adoption was found; whether it was withdrawn under the current chair was not confirmed | [REPORTED, [Federal Register, August 5, 2024](https://govinfo.gov/content/pkg/FR-2024-08-05/pdf/2024-16977.pdf) and press coverage] | Nothing to implement |
| FCC, calls and texts | A February 2024 ruling treats AI-generated voices as "artificial" under the TCPA, so AI-voice robocalls need prior consent | [UNSURE, from memory] | No AI voice calling in the product |
| States | Many states have election deepfake laws. New York requires a disclosure on materially deceptive media (Election Law 14-106(5)). Connecticut's position was not confirmed | [UNSURE] | No AI-generated images, audio or video of any real person in outbound messages. Uploaded altered media needs a tick box and `This image has been altered.` |
| Meta | Disclosure of realistic digitally created or altered content in political and social issue ads | [UNSURE, from memory] | Checklist item when a broadcast is tied to a paid ad |

## 4. State and local candidates: Connecticut and New York presets

A state or local candidate follows state law for limits, public financing, reporting and "Paid for by" wording. Every figure below carries its cycle. **Load them as dated settings a founder can edit, never as constants**, and show the source link and "last checked" date next to each figure in the app.

### 4.1 Connecticut preset

Regulator: State Elections Enforcement Commission (SEEC), [seec.ct.gov](https://seec.ct.gov/). Statutes: [chapter 155, campaign financing](https://www.cga.ct.gov/current/pub/chap_155.htm) and [chapter 157, Citizens' Election Program](https://www.cga.ct.gov/current/pub/chap_157.htm).

**(a) What an individual may give a candidate committee, by office.** These amounts are set in the statute (CGS 9-611) and apply separately to a primary and to the election. Governor $3,500, State Senate $1,000 and State House $250 per election are [REPORTED] ([Ballotpedia's Connecticut table](https://ballotpedia.org/Campaign_finance_in_Connecticut), citing SEEC, dated July 2025; the $3,500 governor cap also appears in the 2019 text of [CGS 9-611](https://law.justia.com/codes/connecticut/title-9/chapter-155/section-9-611/)). The other rows are from memory [UNSURE]. SEEC's own guide for candidates not in the program is the place to confirm: [2026 guide for non-participating candidates](https://seec.ct.gov/Portal/data/Publications/Guidebooks/2026GuideforStatewideOfficeandGeneralAssemblyCandidatesNOTparticipatingintheCEP.pdf).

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
| State Senator: primary grant | $54,005; $115,725 in a party-dominant district | [REPORTED, SEEC 2026 overview and guidebook via search extract] |
| State Representative: primary grant | $15,430; $38,575 in a party-dominant district | [REPORTED, same] |
| Late applications | Full general grants require an application by August 24, 2026; later applications get 75%, 65%, 55%, then 40% (down to October 9, 2026) | [REPORTED, SEEC grants page] |
| Minor-party and petitioning candidates | Full grant at 20% prior vote or signatures, two-thirds at 15%, one-third at 10% | [REPORTED, SEEC grants page] |
| Statewide qualifying thresholds (dollars, contributor counts, in-state share) | Not confirmed this session | [UNSURE] |

Cross-check: the first pass predicted the primary grants by arithmetic ($85,000 and $25,000 statutory bases times about 1.543 give the general grants; the same factor on the primary bases gives $54,005, $15,430, $115,725 and $38,575). This pass's search extract of SEEC's overview and guidebook shows exactly those four figures [REPORTED]. Note that some SEEC press releases print "up to $131,155" and "up to $38,575" under a primary heading; those are the general figures, so read labels carefully.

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

**(a) State contribution limits by office, 2026.** [REPORTED, search extracts of the Board of Elections' [2026 contribution limits chart](https://elections.ny.gov/system/files/documents/2026/04/2026-contribution-limits.pdf) and PCFB guidance; the first pass's remembered figures matched.] Statute: Election Law 14-114. A pending bill, [A11638 of 2025](https://www.nysenate.gov/legislation/bills/2025/A11638), would add annual caps and inflation adjustment but takes effect only after an Attorney General certification [REPORTED]; it is not in force.

| Office | Primary | General | Total for the cycle |
|---|---|---|---|
| Statewide (Governor, Lieutenant Governor, Attorney General, Comptroller) | $9,000 | $9,000 | $18,000 |
| State Senate | $5,000 | $5,000 | $10,000 |
| State Assembly | $3,000 | $3,000 | $6,000 |
| Candidate's family members | Higher, by formula: $0.25 per enrolled party voter with floors of $20,000 (Senate) and $12,500 (Assembly) and a $100,000 cap; $315,416 statewide in 2026 | | |
| Local offices | By a per-voter formula with a floor and a ceiling; the Board publishes the figure for each office | | |

"Maximum contribution limits for participating candidates are the same as they are for non-participating candidates." [REPORTED, PCFB guidance]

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
| Spending cap for participating legislative candidates | $375,000 per primary and $375,000 per general (Senate); $175,000 each (Assembly) | [REPORTED, PCFB guidance via search extract] |
| Outlook | A December 13, 2026 article describes a "fight over New York's public campaign finance program" expected in the 2027 legislative session, so the rules may change | [REPORTED, [political.org](https://political.org/2026/12/13/fight-over-new-yorks-public-campaign-finance-program-looms-as-a-major-albany-issue-in-2027/)] |

Tracker defaults: a contribution is "likely matchable" only if it is from an individual, has a New York address (in-district for legislative races), the donor's total for that election is $5 to $250 and their cycle total is $1,050 or less; the estimated match uses the tier formula; every estimate is labelled "estimate, the PCFB decides after audit".

**(c) New York City matching funds program.** Sources: [CFB limits and thresholds, 2029](https://nyccfb.info/candidate-services/limits-thresholds/2029), [CFB "How it works"](https://www.nyccfb.info/program/how-it-works), [CFB "Join the program"](https://www.nyccfb.info/program/how-to-enroll/). Read as search snippets. The CFB's 2029 page exists, but its tables did not load for the search tool, and a note there said CPI-based updates for 2029 "will not be reflected until March 2026". The figures below therefore could not be pinned to a cycle and most likely describe 2025. [REPORTED]

| Item | Figure | Tag |
|---|---|---|
| Match rate | $8 of public money for each $1, on the first $250 per contributor for citywide offices (up to $2,000 per contributor) | [REPORTED, CFB pages] |
| Match for Borough President and City Council | From memory: 8 to 1 on the first $175 (up to $1,400) | [UNSURE; the search could not confirm $175] |
| Contribution limit, Mayor (participant) | $2,100 | [REPORTED, CFB enrollment page; cycle not stated, probably 2025] |
| Contribution limit, City Council, 2029 | The CFB's 2029 page shows $1,250 and $1,900 without labels in the extract (probably participant and non-participant); limits "apply to all campaigns, whether or not you join" the program | [REPORTED, [CFB 2029 page](https://nyccfb.info/candidate-services/limits-thresholds/2029/)] |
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
