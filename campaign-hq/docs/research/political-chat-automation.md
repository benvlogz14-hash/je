# Political chat automation: what campaigns, advocacy groups and nonprofits do in DMs and comments (2020 to 2026)

Research file for Campaign HQ, pillar 2 (the built-in alternative to ManyChat).
Written 2026-12-20. Scope: Instagram DMs and comments, Facebook Messenger, and the texting tools campaigns use next to them.

## How to read this file

Every load-bearing fact carries one of three tags.

| Tag | Meaning in this file |
| --- | --- |
| [VERIFIED] | I read the text myself this session on the primary source. |
| [REPORTED] | I only saw it through the web search tool's extract of a page. Where the page is the organisation's own (Meta developer docs, ActBlue help center, Anthropic), the fact is marked "primary page, via search extract". Otherwise it is a secondary source. |
| [UNSURE] | From background knowledge or from sources that disagree. Not confirmed this session. Check before code, legal text or a product decision depends on it. |

### Research limits this session (read this before trusting anything below)

- **Pages could not be opened in full.** The page reader failed for every site tried (campaignsandelections.com, www.milkkarten.net, manychat.com) because those hosts are outside this session's allowed network. They need to be allowed in the session's network settings before anyone can re-read them. So nothing from a news site, Meta, ActBlue or a vendor could be read in full. Those facts are [REPORTED], not [VERIFIED].
- **Only GitHub-hosted sources were read directly.** That is why the [VERIFIED] items are the Mobilize API docs, the HelloVote and Spoke READMEs, Meta's sample Messenger app README, Resistbot's form repo and Google's Civic Information API discovery document.
- **Web search was rationed.** The search budget is shared by every research agent in this run and was used up for most of the session. Many planned searches never ran. Each gap is listed under "Open questions".
- **The legal database connector hit its daily limit** (Legal Data Hunter, free plan, resets 2026-12-21 08:45 UTC, upgrade link https://legaldatahunter.com/pricing). No statute text was read through it.

## Bottom line

1. **Copy the one well documented pattern first.** The best documented U.S. political case is the 2025 Mamdani campaign for New York City mayor, which ran ManyChat on Instagram for about two months: more than 77,000 automated messages, more than 20,000 link clicks from DMs, comment keywords triggered more than 21,000 times with a 76% click-through rate, on a reported $318 tool budget [REPORTED] ([Campaigns & Elections](https://campaignsandelections.com/industry-news/how-mamdani-campaign-used-instagram-chatbot/), [Link in Bio](https://www.linkinbio.news/p/how-zohran-mamdani-drove-over-20k), [Manychat blog](https://manychat.com/blog/instagram-machine-zohran-mamdani-elected/)). Version 1 of our flow builder should make these five things effortless: comment keyword to DM link, auto-replies to inbound DMs, a reply to story mentions, email capture inside the DM, and a branch on follower count.
2. **Meta's messaging rules decide what a flow may do.** A business has 24 hours to respond after a person's message or tap, a comment may get one private reply within 7 days, and the three non-human message tags stopped working in 2026 [REPORTED, primary page via search extract] ([Meta policy page](https://developers.facebook.com/documentation/business-messaging/messenger-platform/policy), [Send API docs](https://developers.facebook.com/documentation/business-messaging/messenger-platform/send-messages)). So every flow starts with the supporter acting, every ask has to fit inside 24 hours, and day-before event reminders cannot go by DM. The builder should show a "window closes in..." clock and refuse steps scheduled after it.
3. **Always say it is automated.** Meta's policy requires disclosure where the law requires it and names California and Germany, California law covers bots used "to influence a vote in an election" and makes disclosure the defence, and Anthropic's 2026 usage policy lists automated messages to voters "that conceal their artificial origin" as prohibited (sources in section 4.3). Ship a disclosure line in the first automated message that the campaign cannot switch off, and always answer "are you a bot?" with yes.
4. **A person must be able to take over, and the bot must go quiet when they do.** Meta's own sample app pauses the bot for about fifteen minutes after each human reply [VERIFIED] ([fbsamples/original-coast-clothing README](https://github.com/fbsamples/original-coast-clothing)). After 24 hours only a human may answer, for up to 7 days, and only to resolve the person's question [REPORTED, primary page via search extract] ([Human Agent reference](https://developers.facebook.com/documentation/development/features-reference/human-agent)).
5. **Fundraising in DMs is an ActBlue link with a refcode, nothing more.** Use `refcode` for the flow and `refcode2` for the post or variant. Names may contain letters, numbers and underscores only. `amount=` presets an amount. Preset recurring links and Express Lane (`express_lane=true`) only work after ActBlue staff enable them [REPORTED, primary page via search extract] ([ActBlue refcodes](https://help.actblue.com/hc/en-us/articles/16870087678615-refcodes), [ActBlue custom URL builder](https://help.actblue.com/hc/en-us/articles/16870060622359-Using-the-Custom-URL-Builder)). Never take card details in chat.
6. **Voting information must come from official sources, never from a language model's memory.** Google's Civic Information API still has an election lookup (`elections.voterInfoQuery`) but nothing else a chatbot could lean on [VERIFIED] ([discovery document, revision 20250708](https://github.com/googleapis/google-api-go-client/blob/main/civicinfo/v2/civicinfo-api.json)). Our templates link to official pages and hand off to a person.
7. **Public benchmarks are thin.** Beyond the Mamdani numbers I found no trustworthy public figure for DM-to-donation or DM-to-volunteer conversion. Treat our own analytics as the benchmark: log sent, clicked and converted per flow from day one, with ActBlue's per-refcode conversion rate as the money number.
8. **Rules on "Paid for by" lines and text-message consent depend on the race.** The federal disclaimer rule names public communications, mass email and a committee's public "websites and internet applications". It does not name DMs, and it treats internet messages as advertising only when they are "placed or promoted for a fee". So paid click-to-DM ads and any public page we host for the campaign need the disclaimer, and organic DMs are a judgment call for counsel. Collecting a mobile number for texts needs recorded consent (section 4.7). State and local races follow state law, which was not researched.
9. **Keep artificial intelligence on a short leash for voter-facing replies.** Answer issue questions from a library of approved answers, show that the helper is automated, and hand off when there is no approved answer (sections 4.3 and 4.4).

## 1. Documented examples and case studies

### 1.1 Confirmed this session

| # | Who | Kind | When | Channel and tool | What they automated | Results reported | Source and tag |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Zohran Mamdani for NYC mayor | Political | About two months of the 2025 primary | Instagram, ManyChat, built by consultant Gabriella Zutrau | Comment keyword to DM link (keywords such as "CanvassNow" and "Bronx"), auto-replies to people who DM the campaign, replies when someone mentions the account in a story, email capture inside the DM, and a branch that sends accounts with 20,000 or more followers to a Google form for the creator team | 77,000+ messages sent, 20,000+ clicks (Manychat says 21,000), keyword comments 21,000+ times with a 76% click-through rate and 16,000+ clicks. Emails: "over 3,000 in the few weeks that it ran" (Campaigns & Elections) versus about 10,000 (the consultant's estimate, repeated by Manychat). $318 budget (Manychat) | [REPORTED] [Campaigns & Elections](https://campaignsandelections.com/industry-news/how-mamdani-campaign-used-instagram-chatbot/), [C&E on creators](https://campaignsandelections.com/industry-news/how-a-chatbot-helped-mamdani-court-influencers/), [Link in Bio, 2025-07-10](https://www.linkinbio.news/p/how-zohran-mamdani-drove-over-20k), [Manychat blog](https://manychat.com/blog/instagram-machine-zohran-mamdani-elected/) |
| 2 | HelloVote, by Fight for the Future | Advocacy (civic) | Built for 2016. The config template's default election date is 2018-11-06, so it was kept for the next cycle | Text messages through Twilio, Facebook Messenger marked "beta". The config also has Slack and LINE sections | A chat that walks a person through registering to vote, submits to the state where online registration exists, otherwise makes a pre-filled National Mail Voter Registration form. Uses address checking, a voter file lookup and Google Civic data for deadlines. Its dependencies include a calendar-file library and a weather library, which points to calendar invites and election day weather notes | None found | [VERIFIED] for what it does: [votebot-api README, `config.tpl.js`, `package.json`](https://github.com/fightforthefuture/votebot-api). The repo is archived and marked "No License": ideas only, no code |
| 3 | Resistbot | Advocacy | 2017 to today (repo updated 2026-12-16) | Chat bot that delivers constituent messages | Turns a chat message into a submission to an official's own web contact form: governors, state legislators, members of Congress, the White House, mayors | None verified | [VERIFIED] for what it does: [resistbot/contact-officials README](https://github.com/resistbot/contact-officials) |
| 4 | Spoke, built at MoveOn, now run by State Voices | Advocacy and political | Transferred from MoveOn to State Voices on 2023-11-19 | Peer-to-peer texting | Not a bot: "upload phone numbers, customize scripts and assign volunteers to communicate with supporters" | None verified | [VERIFIED] [Spoke README](https://github.com/StateVoicesNational/Spoke) |
| 5 | Mobilize (events and volunteer sign-ups) | Political and advocacy vendor | Current | Web sign-up plus email and text follow-up | Public API lists an organisation's events by ZIP code with no key, and (restricted) creates sign-ups with separate marketing and transactional text opt-ins and UTM source tracking | None verified | [VERIFIED] [Mobilize API docs](https://github.com/mobilizeamerica/api) |
| 6 | Hustle (peer-to-peer texting), Bernie Sanders 2016 primary | Political | 2016 | Text messages sent one by one by volunteers | Volunteer recruitment and shift scheduling by text conversation. Not automated: a person sends and answers | About 15 million messages to 6 million people, about 28% responded. 37 volunteer shifts scheduled in 2 hours, 53% filled by first-time volunteers. About 1,200 volunteer texters | [REPORTED] vendor figures: [Twilio blog](https://twilio.com/en-us/blog/voting-in-the-inbox-how-text-messaging-is-changing-modern-electioneering-html), [Wikipedia on Hustle](https://en.wikipedia.org/wiki/Hustle_(company)) |
| 7 | Hustle, later Democratic campaigns | Political | 2020 and after | Same | Voter contact, ballot chase and get out the vote by text conversation | Response rates Hustle reports: Sarah McBride state senate campaign 13% (14,000 messages to 9,000 contacts), Jon Ossoff congressional campaign over 12% (74,637 texts to 52,478 people), Mark Kelly senate primary 22%, Pennsylvania Democratic Party 29% | [REPORTED] vendor figures: [Hustle](https://hustle.com/resource/accelerate-voter-engagement-through-relational-organizing-with-peer-to-peer-communication/) |

| 8 | Likud campaign chatbot on Benjamin Netanyahu's Facebook page (Israel) | Political | September 2019 | Facebook Messenger bot | Scripted campaign messages to people who chatted with the page | No performance numbers. Facebook suspended the bot for 24 hours on 2019-09-12 for breaking its hate speech policy after a message about Arab politicians, and briefly disabled it again on election day, 2019-09-17, for publishing polling data, which Israeli law bars that day. It was restored about two hours later. The page itself was not affected | [REPORTED] [Times of Israel](https://www.timesofisrael.com/facebook-suspends-netanyahus-chatbot-for-hate-speech-against-arabs/), [Bloomberg](https://www.bloomberg.com/news/articles/2019-09-12/facebook-suspends-netanyahu-s-likud-party-bot-for-hate-speech), [Times of Israel on election day](https://www.timesofisrael.com/facebook-again-briefly-bans-netanyahu-chatbot-for-illegally-publishing-polls/) |

What the Mamdani case teaches, in the consultant's and reporters' words [REPORTED]:

- It "lessens the burden on campaign staffers to respond to Instagram DMs, while allowing them to turn their online engagement into more concrete action" ([Campaigns & Elections](https://campaignsandelections.com/industry-news/how-mamdani-campaign-used-instagram-chatbot/)).
- The set-up was a few "universal" comment-to-DM flows pointing at the campaign's most common calls to action, plus auto-replies for people who wrote in directly, with conditional logic to tell kinds of users apart ([Campaigns & Elections](https://campaignsandelections.com/industry-news/how-mamdani-campaign-used-instagram-chatbot/)).
- The consultant's reasoning for staying in the DM: Instagram ranks an account lower when it sends people off the app, and with the chatbot "users never leave the app" ([Campaigns & Elections](https://campaignsandelections.com/industry-news/how-mamdani-campaign-used-instagram-chatbot/)). This is her claim, not a Meta statement.
- The two email figures disagree (3,000+ versus about 10,000). Do not quote either as a benchmark without reading the three articles in full.

### 1.2 Known from background knowledge, not re-checked this session

These are widely reported, but I could not run the searches to confirm them or collect links. All are [UNSURE]. They are listed so a follow-up pass knows what to check, not as facts to build on.

| Who | Kind | What I recall | Why it matters to us |
| --- | --- | --- | --- |
| Likud in 2026 (Israel) | Political | A third-party research file cites a Haaretz report of 2026-09-12 that for nearly three years Likud "barely used Meta ads and campaigned through WhatsApp groups and a Telegram chatbot that leave no public record" ([research file](https://github.com/idoherling/2026_Election_Model/blob/main/data/processed/targeting/research/content_final_sources.json)). Seen only at second hand | Parties are moving from public ads to private chat channels. Expect scrutiny of exactly the kind of tool we are building |
| PTI and Imran Khan (Pakistan, February 2024) | Political | After the party lost its ballot symbol, it used a Messenger chatbot on the leader's page so voters could look up the party-backed candidate and symbol for their constituency | A lookup-by-location chatbot can carry real voter information at national scale |
| GetThru, Scale to Win and other peer-to-peer texting tools (Hustle is confirmed in 1.1) | Political and advocacy vendors | Peer-to-peer texting: a volunteer presses send on every message and answers replies from a script | The campaign world's default "conversation" tool is human-sent, not automated. Our inbox should feel familiar to people who have text-banked |
| Community (community.com) | Vendor used by politicians | One phone number that fans text, with segmented replies | Shows the appetite for a "direct line" to a candidate |
| Tatango | Political fundraising vendor | Broadcast text fundraising with donation links | The conversion numbers campaigns quote for texting come from vendors like this and are not comparable to DMs |
| Daisychain | Organizing automation vendor | Automations that fire on sign-ups and donations (for example a follow-up text after a form) | Closest existing product to "flows for campaigns", but centred on text and email |
| ActionKit | Advocacy CRM | Email, petitions and donation pages for large advocacy groups. GitHub shows MoveOn and the ACLU's People Power publishing ActionKit page templates, and a wrapper library calls it "the ActionKit CRM" [VERIFIED as repository descriptions: [MoveOnOrg/actionkit-templates](https://github.com/MoveOnOrg/actionkit-templates), [aclu-people-power/peoplepower](https://github.com/aclu-people-power/peoplepower), [neworganizing/python-actionkit](https://github.com/neworganizing/python-actionkit)]. I know of no chat automation in it | Probably not relevant to DMs. It is where a large group's petition signers end up, so "petition by comment" should export cleanly to a CRM |
| UNICEF U-Report | Nonprofit | Polls and information by Messenger, WhatsApp and text in many countries | Proof that survey flows over chat work at scale |
| Planned Parenthood "Roo" | Nonprofit | A question-answering chatbot with a hand-off to live educators | A model for approved-answer question flows |
| AI campaign bots in 2024 ("Dean.Bot", Civox "Ashley") | Political | One was shut down by its AI provider for breaking campaign-use rules. The other disclosed itself as artificial on every call | AI provider rules can end a feature overnight. Disclosure is the norm that survived |

## 2. The flows that work for a campaign

Shared mechanics for every flow, from Meta's own pages [REPORTED, primary page via search extract]:

- A comment can be answered with a **private reply**: "a single message", sent "within 7 days" of the comment ([Meta policy page](https://developers.facebook.com/documentation/business-messaging/messenger-platform/policy), [Private replies](https://developers.facebook.com/documentation/business-messaging/messenger-platform/discovery/private-replies)). More messages are only possible once the person answers or taps, which opens the normal 24-hour window.
- Inside the 24-hour window messages "may contain promotional content" ([Meta policy page](https://developers.facebook.com/documentation/business-messaging/messenger-platform/policy)). That is where donation and volunteer asks live.

What Meta's own sample apps show about comment replies [VERIFIED, read in the code]:

| Fact | Where |
| --- | --- |
| Instagram: the app subscribes to the `messages`, `messaging_postbacks` and `comments` webhooks. A comment arrives as a change with `field` equal to `comments`, and the private reply is a normal send request whose `recipient` is `{ "comment_id": <id> }` | [fbsamples/original-coast-clothing-ig](https://github.com/fbsamples/original-coast-clothing-ig), `README.md`, `app.js`, `services/receive.js` |
| Facebook Page: the app subscribes to the Page `feed` webhook. The private reply `recipient` is `{ "post_id": <id> }` or `{ "comment_id": <id> }`, and the sample's reply carries three quick replies | [fbsamples/original-coast-clothing](https://github.com/fbsamples/original-coast-clothing), `app.js`, `services/receive.js` |
| Instagram starter questions ("ice breakers", each a `question` with a `payload`) and a persistent menu are set through the `messenger_profile` endpoint with `platform: "instagram"` | [fbsamples/original-coast-clothing-ig](https://github.com/fbsamples/original-coast-clothing-ig), `app.js`, `services/graph-api.js` |
| **Warning to resolve before launch.** The Instagram sample sends its private reply with `tag: "HUMAN_AGENT"` under the comment "NOTE: For production, private replies must be sent by a human agent. This code is for illustrative purposes only." | [fbsamples/original-coast-clothing-ig](https://github.com/fbsamples/original-coast-clothing-ig), `services/receive.js` |

My reading of that warning: it is about the `HUMAN_AGENT` tag, which only people may use, not about private replies as such. Automated comment-to-DM replies are what ManyChat sells and what the Mamdani campaign ran, and Meta's policy extract describes private replies with no human-only condition. But I could not open Meta's private replies page to confirm it, so the rule for our own app is: send automated private replies with no tag, never attach `HUMAN_AGENT` to an automated message, and have the Meta API research confirm this before App Review.

| Flow | Trigger | Steps | Goal | Benchmarks found | Evidence |
| --- | --- | --- | --- | --- | --- |
| Comment to DM for sign-ups and petitions | A chosen word in a comment on a post or reel | One private reply with the link. If they tap or answer: ask for email, then one share ask | Clicks, emails | 76% click-through on 21,000+ keyword comments. 3,000+ emails in a few weeks | Mamdani 2025 [REPORTED] ([Link in Bio](https://www.linkinbio.news/p/how-zohran-mamdani-drove-over-20k), [C&E](https://campaignsandelections.com/industry-news/how-mamdani-campaign-used-instagram-chatbot/)) |
| Volunteer recruitment | Keyword in a comment or DM, or a menu button | Ask what they want to do, ask ZIP, show the nearest shifts with sign-up links | Shift sign-ups | None found | Keyword "CanvassNow" in the Mamdani flows [REPORTED]. Event data by ZIP from Mobilize's public API [VERIFIED] ([Mobilize API docs](https://github.com/mobilizeamerica/api)) |
| Event RSVP and reminders | Comment or story reply on an event post | Confirm the event, record yes, give a calendar link, collect email or phone for the reminder | RSVPs, show rate | None found | Reminders the day before cannot be sent by DM now that the event-update tag is retired [REPORTED] ([Send API docs](https://developers.facebook.com/documentation/business-messaging/messenger-platform/send-messages)). Mobilize tracks `REGISTERED`, `CONFIRMED`, `CANCELLED` and an `attended` flag [VERIFIED] |
| Yard sign requests | Keyword | Confirm they live in the district by ZIP, send a secure form for the address, optional small donation ask | Requests filled | None found | No documented automated case found. Proposed |
| Issue questions and answers | Issue keyword or menu | Send the approved short answer with a link, ask if it helped, hand off if not | Questions answered without staff | None found | No documented political case found this session. Proposed, with the guardrails in 4.3 and 4.4 |
| Voter registration and polling place help | Keyword, menu, or a deadline post | Offer register, check, deadlines. Each answer is a link to the official page | Clicks to official pages | None found | HelloVote did full registration by chat in 2016 [VERIFIED] ([votebot-api](https://github.com/fightforthefuture/votebot-api)). We link out instead |
| Donation ask with ActBlue link and refcode | Keyword, menu, or the last step of another flow | Short reason, two or three amount buttons, one soft follow-up inside the window | Donations per refcode | None found for DMs | ActBlue link rules [REPORTED, primary page via search extract] ([ActBlue](https://help.actblue.com/hc/en-us/articles/16870060622359-Using-the-Custom-URL-Builder)) |
| Rapid response | Keyword on a response post | One fact with its source, a share ask, a donate link | Shares, clicks | None found | Proposed |
| Surveys | Keyword, menu, story reply | One tap question, one open question, email ask | Completions, emails | None found | Proposed. U-Report is the nonprofit model [UNSURE] |
| Get out the vote | Keyword on voting posts in the last weeks | Ask how they will vote, ask when, link the official polling place lookup, ask them to remind three friends | Plans made | None found for DMs | Plan-making and "remind three friends" come from turnout research I could not re-check this session [UNSURE] |

**Reply rates for human-sent campaign texts**, for scale [REPORTED, vendor figures]: 12% to 29% across the Hustle examples in section 1.1, and about 28% for the Sanders 2016 program ([Hustle](https://hustle.com/resource/accelerate-voter-engagement-through-relational-organizing-with-peer-to-peer-communication/), [Twilio blog](https://twilio.com/en-us/blog/voting-in-the-inbox-how-text-messaging-is-changing-modern-electioneering-html)). These are replies to a text a campaign sent first. A comment keyword is the reverse: the supporter starts, which is why its click rate is so much higher. Do not compare the two.

**Turnout research behind the get out the vote flow.** I did not read the papers this session. The figures below come from two third-party research files on GitHub that list each study with its reference, and they match what I remember [REPORTED, secondary]. Confirm against the papers before printing any number in the product.

| Finding | Study | Where I saw it |
| --- | --- | --- |
| Text reminders raised turnout among newly registered voters by about 3 points | Dale and Strauss, 2009, American Journal of Political Science 53(4), https://doi.org/10.1111/j.1540-5907.2009.00401.x | [research file](https://github.com/idoherling/2026_Election_Model/blob/main/data/processed/targeting/research/content_final_sources.json) |
| Texts from a friend lifted turnout by about 8 points among people who got one. The same paper's benchmark for automated texts is about 0.4 points | Schein and others, 2021, Web Conference, https://doi.org/10.1145/3442381.3449800 | same file |
| How well a text works depends on voting habit and on how prominent the election is | Malhotra, Michelson, Rogers and Valenzuela, 2011, American Politics Research 39(4), https://doi.org/10.1177/1532673X11398438 | same file |
| Helping people make a voting plan (when, from where, what they will be doing before) raised turnout by 4.1 points, and by 9.1 points in households with one eligible voter. Later phone experiments found no effect | Nickerson and Rogers, 2010, Psychological Science 21(2) | [fact base](https://github.com/keerthimodalavalasa/campusfest-growth-center/blob/main/research/fact-base.md), caveat from the first file |

What this says for our design: a mass automated reminder is worth little, a reminder someone asked for is worth more, and a nudge from a friend is worth most. That is why the plan-to-vote template ends by asking the supporter to remind three friends, and why the product should not oversell automated get out the vote messages.

## 3. Conversational fundraising

### 3.1 The link

Everything below is ActBlue's own guidance [REPORTED, primary page via search extract].

| Item | Rule | Source |
| --- | --- | --- |
| What a refcode is | A short word or phrase added to the end of a contribution form link so you can see where donations come from | [Refcodes](https://help.actblue.com/hc/en-us/articles/16870087678615-refcodes) |
| Name rules | Letters, numbers or underscores. No spaces or punctuation. Do not reuse a refcode on the same form | [Reference codes](http://support.actblue.com/reference-codes/) |
| How to add it | Put a `?` after the form link, then `refcode=...`. Join more parameters with `&`. Order does not matter | [Custom URL builder](https://help.actblue.com/hc/en-us/articles/16870060622359-Using-the-Custom-URL-Builder) |
| Second code | `refcode2=...`. It "won't display on your Statistics page" but is in the form's spreadsheet export | [Refcodes](https://help.actblue.com/hc/en-us/articles/16870087678615-refcodes) |
| Preset amount | `amount=...` | [Custom URL builder](https://help.actblue.com/hc/en-us/articles/16870060622359-Using-the-Custom-URL-Builder) |
| Preset recurring | Only with a disclaimer and only after ActBlue staff enable it for the account. If it is not enabled "the URL parameter will not work". Preset amounts in recurring links must match the ask | [Custom URL builder](https://help.actblue.com/hc/en-us/articles/16870060622359-Using-the-Custom-URL-Builder), [Sending and evaluating forms](https://help.actblue.com/hc/en-us/articles/16870066833687-Sending-Evaluating-Contribution-Forms) |
| Express Lane | `express_lane=true`. Must be enabled by ActBlue staff | [Custom URL builder](https://help.actblue.com/hc/en-us/articles/16870060622359-Using-the-Custom-URL-Builder) |
| What you get back | The form's Stats page breaks down money raised, conversion rate and recurring numbers by refcode | [Reference codes](http://support.actblue.com/reference-codes/), [Guide to community forms](https://support.actblue.com/donors/raising-money-for-campaigns-and-organizations/guide-to-community-forms/) |

The name of the recurring URL parameter was not in any page extract I saw. Do not guess it. Get it from the campaign's own ActBlue custom URL builder once preset recurring is enabled.

### 3.2 Refcode conventions

ActBlue's own examples are one code per placement, such as "email" for a fundraising email and "website" for a site link, and separate codes for a tweet, a Facebook post and a website so you can compare them [REPORTED, primary page via search extract] ([Sending and evaluating forms](https://help.actblue.com/hc/en-us/articles/16870066833687-Sending-Evaluating-Contribution-Forms), [Guide to community forms](https://support.actblue.com/donors/raising-money-for-campaigns-and-organizations/guide-to-community-forms/)).

Proposed convention for Campaign HQ (ours, not a documented industry standard):

| Part | Goes in | Pattern | Example |
| --- | --- | --- | --- |
| Channel and flow | `refcode` | `<channel>_<entry>_<flow>` | `ig_cmt_donate`, `ig_dm_frontdesk`, `fb_cmt_rapid` |
| Post, date or variant | `refcode2` | `<yymmdd>_<post or variant>` | `261220_reel7`, `261220_amt25` |

Why split it this way: `refcode` is what the campaign sees on the ActBlue Stats page, so it should answer "which flow raised money". `refcode2` only appears in the export, so it can carry the finer detail our own dashboard reads. The link builder should lowercase, replace anything that is not a letter, number or underscore, and warn when a `refcode` is reused on the same form.

### 3.3 Amount buttons, recurring asks and thank-yous

- **Amount buttons.** Two or three link buttons, each the same form link with a different `amount=`, plus "Other amount" with no amount. Proposed.
- **Recurring.** Ask in words ("Could you make it $10 a month?") and send the normal form link unless the account has preset recurring enabled and the ask matches the preset amount, which is ActBlue's rule above.
- **Express Lane.** Do not use it in DMs in version 1. It needs ActBlue's approval and the point of it is that a click gives at once, which is a poor fit for a chat where people tap links to see what they are [UNSURE on ActBlue's exact wording rules for Express Lane links, not read this session].
- **Thank-you.** Proposed: put a short random token for the conversation in `refcode2`. When the donation arrives from ActBlue, match the token and, if the 24-hour window is still open, send a one-line thank-you in the DM. If the window has closed, do nothing in the DM. Whether ActBlue's webhook carries `refcode2` was not confirmed this session [UNSURE].
- **Never** collect card numbers, bank details or pledges in chat. The form does the legally required donor questions.

### 3.4 What is known about conversion

| Number | What it measures | Source and tag |
| --- | --- | --- |
| 76% | Clicks on the DM link divided by keyword comments, Mamdani campaign | [REPORTED] [Link in Bio](https://www.linkinbio.news/p/how-zohran-mamdani-drove-over-20k) |
| 20,000+ clicks from 77,000+ messages in two months | Whole bot, all flows. Not a rate, because many conversations have several messages | [REPORTED] [Campaigns & Elections](https://campaignsandelections.com/industry-news/how-mamdani-campaign-used-instagram-chatbot/) |
| No number found | Share of DM link clicks that become ActBlue donations | Not found this session |

The first two are click numbers for volunteer and event links from a campaign with unusual enthusiasm. Nothing public says what a donation ask in a DM converts at. ActBlue reports a conversion rate per refcode, so Campaign HQ can show the campaign its own number within days.

## 4. Pitfalls

### 4.1 Meta's messaging rules

All rows are [REPORTED, primary page via search extract] unless marked.

| Rule | Detail | Source |
| --- | --- | --- |
| 24-hour window | "Businesses have up to 24 hours to respond to a user." A message to the Page opens it. Promotional content is allowed inside it | [Policy page](https://developers.facebook.com/documentation/business-messaging/messenger-platform/policy) |
| Ad clicks | When the first message follows a click-to-Messenger or click-to-Direct ad, the window "may last up to 7 days from that message" | [Policy page](https://developers.facebook.com/documentation/business-messaging/messenger-platform/policy) |
| Private replies | One message per comment or post, within 7 days | [Policy page](https://developers.facebook.com/documentation/business-messaging/messenger-platform/policy) |
| Human agent | Lets a person answer for up to 7 days after the user's last message, for issues that could not be solved inside the window. It is for human agents | [Human Agent reference](https://developers.facebook.com/documentation/development/features-reference/human-agent) |
| Other message tags | `CONFIRMED_EVENT_UPDATE`, `ACCOUNT_UPDATE` and `POST_PURCHASE_UPDATE` are gone. One Meta page says requests fail with error code 100 from 2026-04-27, another gave 2026-02-10. Both dates have passed | [Send API docs](https://developers.facebook.com/documentation/business-messaging/messenger-platform/send-messages) |
| Promotions outside the window | Meta points to Sponsored Messages or One-Time Notifications, and says neither is available on the Instagram messaging API | [Policy page](https://developers.facebook.com/documentation/business-messaging/messenger-platform/policy), [Instagram messaging docs](https://developers.facebook.com/docs/instagram-platform/instagram-api-with-instagram-login/messaging-api/) |
| Bot disclosure | See 4.3 | [Policy page](https://developers.facebook.com/documentation/business-messaging/messenger-platform/policy) |

What this means for the product:

- "Broadcasts" on Instagram can only reach people whose 24-hour window is open. Anything else is email or text. Be honest about this in the screen copy so the candidate's team does not expect a ManyChat-style blast to all contacts.
- Reminders and "we are live now" nudges need the supporter's email or mobile number. Every flow that leads to an event should try to collect one.
- Messenger (not Instagram) has an opt-in route for messages outside the window. Meta's Messenger sample sends an opt-in card (`template_type: "notification_messages"` with a `notification_messages_frequency`), receives an `optin` webhook carrying a `notification_messages_token`, and later sends to that token. The sample's own text calls it a "Recurring Notification ... usually sent outside the 24 hour window to notify users on topics that they have opted in" [VERIFIED in the sample code] ([fbsamples/original-coast-clothing](https://github.com/fbsamples/original-coast-clothing), `services/receive.js`, `services/response.js`). Whether this is still offered in December 2026, at what frequencies, and whether political pages may use it was not confirmed [UNSURE]. The Meta API research file should own that answer.
- Telling a human reply from a bot reply: the same sample treats a message echo whose `app_id` is not its own as a person answering from the Page inbox, and pauses automation for that conversation [VERIFIED in the sample code] ([fbsamples/original-coast-clothing](https://github.com/fbsamples/original-coast-clothing), `services/receive.js`).

### 4.2 Political pages, political ads and the EU

Meta's ad policy for "ads about social issues, elections or politics" [REPORTED, primary page via search extract] ([Meta policy](https://transparency.meta.com/policies/ad-standards/SIEP-advertising/SIEP/)):

| Rule | Detail |
| --- | --- |
| Scope | Ads made by or about candidates, political figures, parties or political action committees, ads about any election or ballot measure, and ads about social issues. The rule is about who and what, not the ad format, so an ad that opens a DM with a candidate's page is covered. The extract did not mention click-to-message ads by name |
| Authorization | The advertiser must complete Meta's authorization process and include a "paid for by" disclaimer. The ads are kept in the public Ad Library for seven years |
| Blackout week | Meta did not allow new ads of this type in the U.S. from 2026-10-27 through 2026-11-03 ([Meta developer blog, 2026-10-06](https://developers.facebook.com/blog/post/2026/10/06/upcoming-2026-restriction-period-for-us-ads/)). Expect the same before future general elections: ad entry points to a flow must be live before the final week |
| AI in ads | From 2026-06-01 Meta also uses automated detection to spot ad media made or edited with outside generative AI tools, on top of the advertiser's own duty to disclose ([Meta, 2026 midterms post](https://about.fb.com/news/2026/02/meta-prepares-for-2026-us-midterms/)) |
| Washington state | These ads may not run in or be targeted at Washington when they concern that state's state or local officials, candidates, elections or ballot initiatives |
| European Union | "Ads about social issues, elections or politics are not allowed to run in the European Union", with a narrow exception for election authority notices |

Other points:

- The EU ban follows the EU's political advertising regulation. A U.S. campaign is not affected, but the product should not offer political ad entry points to EU pages. The regulation itself is Regulation (EU) 2024/900 "on the transparency and targeting of political advertising", and its Article 30 says "It shall apply from 10 October 2025" [REPORTED, read in a GitHub copy of the regulation text, not on EUR-Lex] ([32024R0900.txt](https://github.com/LukaBekavac/techno-legal-rights/blob/main/laws/text/32024R0900.txt)).
- The EU's AI Act has its own chatbot rule (Article 50: people must be told they are interacting with an AI system unless it is obvious), reported to apply from 2 August 2026 [UNSURE, seen only in secondary notes]. It matters only if the product is ever offered to EU campaigns.
- Instagram limited recommendations of political content from accounts a person does not follow in 2024 and loosened that in 2025 [UNSURE, not re-checked]. This affects reach of posts, not DMs. Comment-to-DM flows only work on people who already see the post.
- WhatsApp's business messaging rules have restricted political parties and candidates [UNSURE, not re-checked]. Do not promise a WhatsApp channel without reading the current policy.

I found nothing in Meta's messaging policy extract that singles out political pages for different messaging rules [REPORTED] ([Policy page](https://developers.facebook.com/documentation/business-messaging/messenger-platform/policy)). The search extract did not cover that question fully, so treat it as open.

### 4.3 Bot disclosure

| Who says it | What it says | Source and tag |
| --- | --- | --- |
| Meta | Where the law requires it, an automated chat must tell people they are talking to an automated service: at the start of a conversation, after a long gap, and when the chat moves from a person to automation. California and Germany are named. Meta recommends disclosing everywhere | [REPORTED, primary page via search extract] [Policy page](https://developers.facebook.com/documentation/business-messaging/messenger-platform/policy) |
| California, Business and Professions Code section 17941(a) | "It shall be unlawful for any person to use a bot to communicate or interact with another person in California online, with the intent to mislead the other person about its artificial identity for the purpose of knowingly deceiving the person about the content of the communication in order to incentivize a purchase or sale of goods or services in a commercial transaction or to influence a vote in an election. A person using a bot shall not be liable under this section if the person discloses that it is a bot." | [REPORTED] Full text read on a GitHub mirror of the California codes that says it is current to 2026-10-25, not on the official site: [bpc/17941](https://github.com/lexifina/united-states-california-law/blob/main/code/bpc/17941.md) |
| California, section 17941(b) | The disclosure "shall be clear, conspicuous, and reasonably designed to inform persons with whom the bot communicates or interacts that it is a bot" | [REPORTED] Same mirror |
| California, section 17940(a) | "Bot" means "an automated online account where all or substantially all of the actions or posts of that account are not the result of a person". Operative since 2019-07-01 (section 17943) | [REPORTED] Same mirror: [bpc/17940](https://github.com/lexifina/united-states-california-law/blob/main/code/bpc/17940.md) |
| California, Assembly Bill 410 of 2025 to 2026, "Bots: disclosure" | Introduced 2025-02-04. Its digest says it would make it unlawful to use any bot to communicate with a person in the state unless it discloses that it is a bot, require disclosure "if asked or prompted", and widen "bot" to cover generative AI. The mirror above shows section 17941 unchanged as of 2026-10-25. The bill's final outcome was not confirmed | [REPORTED] Digest read in a GitHub dataset of California AI bills: [ktalexan/CalPA](https://github.com/ktalexan/CalPA/blob/master/scripts/R/aiBills_2025-2026.R). Status [UNSURE] |
| Anthropic (if Claude writes any reply) | The 2026 usage policy section "Do Not Undermine Democratic Processes" lists "generating automated calls or messages to voters or public officials at scale that conceal their artificial origin". Campaign work such as fundraising emails and voter outreach materials is allowed. Fake profiles posing as real people are not | [REPORTED, primary page via search extract] [2026 Usage Policy update](https://www.anthropic.com/news/2026-usage-policy-update), [Preparing for the 2026 US midterms](https://www.anthropic.com/news/2026-us-midterms) |

Two things to notice in the California text. It only bites when someone means to mislead, and disclosure is a complete defence. And the proposed 2025 change would drop the intent test and require disclosure from every bot, plus an honest answer when asked. Building to the stricter version costs nothing.

Product rules that follow:

1. The first automated message in a thread always contains a plain disclosure, for example "This is the campaign's automated helper."
2. Repeat it after a gap of 7 days or more, and when a thread goes from a teammate back to automation.
3. Never sign automated messages with the candidate's first name as if she typed them.
4. If a language model writes any reply, it only rephrases approved text, and the thread shows it is automated.
5. If anyone asks "is this a bot?", "are you real?" or similar, the answer is always yes, it is automated, with the offer of a person.

### 4.4 Disinformation, impersonation and wrong answers

- **Wrong voting information is the worst failure.** Polling places, deadlines and ID rules change and differ by county. Do not let a model answer them. Google's Civic Information API can look up voter information by address around an election (`elections.voterInfoQuery`) and has no other voter-help method [VERIFIED] ([discovery document](https://github.com/googleapis/google-api-go-client/blob/main/civicinfo/v2/civicinfo-api.json)). Default to links to the state's official page.
- **Scripted messages are content.** A flow message that breaks Meta's content rules can get the bot or page restricted (the 2019 Likud case, [UNSURE], see 1.2). Give every template a review step before it goes live.
- **Impersonation.** Fake look-alike accounts DM supporters asking for money. Put one sentence in the welcome flow and the donate flow: "We only ever ask for donations through ActBlue links." Proposed.
- **Identical public comment replies look like spam.** Rotate several versions of the public "check your DMs" reply, and allow turning it off. Common vendor practice [UNSURE].
- **Data the bot should not hold.** Home addresses, immigration or health details and anything about minors do not belong in a DM thread. Use a form for addresses.

### 4.5 Volunteers versus automated replies

- Campaign texting grew up human: in peer-to-peer tools a volunteer sends each message from a script ([Spoke README](https://github.com/StateVoicesNational/Spoke) [VERIFIED]). People who have text-banked expect an assignment queue, canned replies and tags.
- On Instagram and Messenger the split is set by Meta: automation inside 24 hours, a human for up to 7 days after ([Human Agent reference](https://developers.facebook.com/documentation/development/features-reference/human-agent) [REPORTED]). The inbox must record whether a person or a flow sent each message, and must only use the human route when a person typed it.
- Volunteers should answer from the campaign's own inbox with canned replies, not from personal accounts sending copies of one script to strangers. Mass identical DMs from many accounts is the pattern platforms treat as spam or coordinated behaviour [UNSURE, Meta's exact rule not read this session].

### 4.6 When a person must take over

Hand off, pause the bot and notify a teammate when any of these happens. Proposed list.

| Signal | Why |
| --- | --- |
| The person types HUMAN, "agent", "real person" | They asked |
| Two replies in a row the bot cannot match | Stop looping |
| Press, reporter, interview, statement | Press needs the press contact |
| Refund, charged twice, cancel my donation | Money problems need a person and ActBlue support |
| Threats, abuse, self-harm | Safety. Do not auto-reply beyond a neutral acknowledgement |
| Questions about voting rules the templates do not cover | Wrong answers can cost a vote |
| An elected official, endorser, large account or donor with a question | Relationship |
| Anything about the candidate's family, health or legal matters | Judgment call |

Pause rule to copy from Meta's sample: when a person replies from the inbox, automation pauses for that conversation for about fifteen minutes, and each further human reply restarts the pause [VERIFIED] ([fbsamples/original-coast-clothing README](https://github.com/fbsamples/original-coast-clothing)). Add a manual "keep bot off" switch per conversation.

### 4.7 Disclaimers, consent and data

The federal texts below were read in full on a GitHub mirror of the Code of Federal Regulations that says it follows today's eCFR ([lexifina/united-states-cfr-law](https://github.com/lexifina/united-states-cfr-law)), not on the official sites. They are [REPORTED]. They only govern federal candidates. A state or local race follows its own state's rules, which were not researched. None of this is legal advice.

**"Paid for by" (federal, 11 CFR 110.11 and 100.26)**

| Rule text | What it means for us |
| --- | --- |
| Disclaimers are required on "All public communications ... made by a political committee; electronic mail of more than 500 substantially similar communications when sent by a political committee; and all websites and internet applications of political committees available to the general public" ([110.11(a)(1)](https://github.com/lexifina/united-states-cfr-law/blob/main/title-11/part-0110/sec-0011.md)) | Any public page Campaign HQ serves for the campaign (sign-up form, petition page, link page) should carry the campaign's disclaimer. DMs are not named. Email is |
| "The term general public political advertising shall not include communications over the internet, except for communications placed or promoted for a fee on another person's website, digital device, application, or advertising platform" ([100.26](https://github.com/lexifina/united-states-cfr-law/blob/main/title-11/part-0100/sec-0026.md)) | An unpaid DM from the campaign's own account does not look like a "public communication" under this wording. A paid click-to-DM ad does |
| An internet public communication's disclaimer must be viewable "without taking any action". Where space is tight an "adapted disclaimer" with a one-step link is allowed ([110.11(c)(5) and (g)](https://github.com/lexifina/united-states-cfr-law/blob/main/title-11/part-0110/sec-0011.md)) | Applies to paid placements, which Meta's ad tools handle. Not to the DM that follows |

My reading, for counsel to confirm: federal rules do not clearly require a "Paid for by" line inside an organic DM, but nothing confirms they do not, and a DM that asks for money is exactly where a cautious campaign adds one. Keep the campaign-level disclaimer setting, on by default for donation flows.

**Phone numbers and texts (47 CFR 64.1200)**

| Rule text | What it means for us |
| --- | --- |
| No call "using an automatic telephone dialing system or an artificial or prerecorded voice" to a cellular number without "the prior express consent of the called party" ([64.1200(a)(1)](https://github.com/lexifina/united-states-cfr-law/blob/main/title-47/part-0064/sec-1200.md)) | If a DM flow collects a mobile number for texts, show the consent wording, store the wording, the time and the conversation, and send nothing until the texting provider's own opt-in rules are met. That texts count as calls here is long-standing agency practice that I did not re-read [UNSURE] |
| The words "stop," "quit," "end," "revoke," "opt out," "cancel," or "unsubscribe" in a reply are "a reasonable means per se to revoke consent", other wording counts if a reasonable person would read it that way, and requests must be honored "within a reasonable time not to exceed ten business days" ([64.1200(a)(10)](https://github.com/lexifina/united-states-cfr-law/blob/main/title-47/part-0064/sec-1200.md)) | This rule is about texts, not DMs. Use the same seven words as the opt-out list in DMs anyway (rule R3), and act on them at once |
| One confirmation text after an opt-out is allowed if it "merely confirms" and carries no promotion ([64.1200(a)(12)](https://github.com/lexifina/united-states-cfr-law/blob/main/title-47/part-0064/sec-1200.md)) | Send one "You will not hear from us again" message, then nothing |

**Minimum data.** The Mamdani flows collected an email and nothing else inside the DM. That is a good default.

## 5. Template gallery: 18 ready-to-build flows

### Rules shared by every template

| # | Rule |
| --- | --- |
| R1 | The first automated message says it is automated. Cannot be removed |
| R2 | HUMAN works at any step and hands off to the inbox |
| R3 | STOP works at any step: tag `do_not_message`, one confirmation, then no more automation for that person. Treat stop, quit, end, revoke, opt out, cancel and unsubscribe the same way, the word list the federal texting rule uses (section 4.7) |
| R4 | Every automated step must happen within 24 hours of the person's last message or tap. A comment gets one private reply |
| R5 | Voting facts are links to official pages, never generated text |
| R6 | No payment details in chat. Donations only through ActBlue links with a refcode |
| R7 | Optional campaign disclaimer line is added to the first message when counsel requires it |

Placeholders: `{first_name}`, `{candidate}`, `{campaign}`, `{link}`. Public comment replies should rotate between a few versions, for example "Sent! Check your DMs.", "On its way to your inbox.", "Just messaged you."

Status key: **GROUNDED** means a documented practice, cited. **PROPOSED** means my own design.

### T1. Comment keyword to link

- **For:** anyone who sees a post or reel.
- **Trigger:** comment word chosen per post, for example CANVASS.
- **Steps:**
  1. Private reply: "Hi {first_name}! This is {campaign}'s automated helper. Here is the link you asked for: {link}. Type HUMAN anytime to reach a person."
  2. If they tap or answer: "Thanks! Want campaign updates by email? Reply with your email address."
  3. On email: "Got it. You are on the list. Thank you!"
- **Data collected:** comment word, post, email (optional).
- **Tags:** `src_comment`, `kw_<word>`, `clicked_link`, `email_captured`.
- **Goal metric:** clicks divided by keyword comments. Reference point: 76%.
- **Ends with:** sign-up.
- **Status:** GROUNDED. Mamdani 2025 keyword comments such as "CanvassNow" ([Link in Bio](https://www.linkinbio.news/p/how-zohran-mamdani-drove-over-20k)).

### T2. Neighborhood keyword to local events

- **For:** supporters in one area.
- **Trigger:** comment word that names the area, for example BRONX.
- **Steps:**
  1. Private reply: "Hi {first_name}! This is {campaign}'s automated helper. Here is what is coming up in {area}: {event_title}, {day} at {time}. Sign up: {link}"
  2. If they answer: "Want events closer to you? Reply with your ZIP code."
  3. On ZIP: up to three events, each "{event_title}, {day}. {link}"
- **Data collected:** area word, ZIP (optional).
- **Tags:** `area_<name>`, `zip_<zip>`.
- **Goal metric:** event sign-ups from the links.
- **Ends with:** sign-up.
- **Status:** GROUNDED. "Bronx" was one of the Mamdani keywords ([Link in Bio](https://www.linkinbio.news/p/how-zohran-mamdani-drove-over-20k)). Events by ZIP come from Mobilize's public event list ([Mobilize API docs](https://github.com/mobilizeamerica/api)).

### T3. Story mention thank-you

- **For:** people who mention the campaign in their own story.
- **Trigger:** story mention of the campaign account.
- **Steps:**
  1. "Thank you for the shoutout, {first_name}! This is {campaign}'s automated helper. Sharing like this is how we win. Want to do one more thing?" Buttons: Volunteer, Events near me, Chip in.
  2. Each button continues into T8, T9 or T14.
- **Data collected:** none.
- **Tags:** `story_mention`, `sharer`.
- **Goal metric:** share of mentioners who tap a next step.
- **Ends with:** sign-up or donate link, by choice.
- **Status:** GROUNDED. The Mamdani bot replied when people mentioned the account in stories ([Link in Bio](https://www.linkinbio.news/p/how-zohran-mamdani-drove-over-20k)). Build note: Meta's Instagram sample says a full app is expected to "store message media and remove it when a message is deleted" ([fbsamples/original-coast-clothing-ig README](https://github.com/fbsamples/original-coast-clothing-ig)) [VERIFIED as the sample's wording]. If we keep a copy of the story someone tagged us in, delete it when they delete it.

### T4. Front desk for inbound DMs

- **For:** anyone who writes to the campaign.
- **Trigger:** a new DM that matches no keyword.
- **Steps:**
  1. "Hi {first_name}, thanks for writing to {campaign}! I'm an automated helper, and real people read this inbox too. What can I help with?" Quick replies: Volunteer, Events, Where {candidate} stands, Donate, Talk to a person.
  2. No match: "I did not catch that. Tap one of the options, or type HUMAN and a teammate will reply as soon as they can."
  3. Second miss: hand off (T18).
- **Data collected:** topic chosen.
- **Tags:** `dm_inbound`, `topic_<name>`.
- **Goal metric:** share of inbound DMs resolved without staff, time to first reply.
- **Ends with:** routes to another template or human handoff.
- **Status:** GROUNDED. Auto-replies for people who message the campaign directly were half of the Mamdani set-up and were credited with cutting staff DM workload ([Campaigns & Elections](https://campaignsandelections.com/industry-news/how-mamdani-campaign-used-instagram-chatbot/)). On Instagram the same options can also be offered as starter questions before the person types anything, the way Meta's sample sets four "ice breakers" ([fbsamples/original-coast-clothing-ig](https://github.com/fbsamples/original-coast-clothing-ig)).

### T5. Join the list (email inside the DM)

- **For:** supporters who want updates.
- **Trigger:** keyword UPDATES in a comment or DM, or the second step of any flow.
- **Steps:**
  1. "This is {campaign}'s automated helper. Want campaign updates by email? Reply with your email address."
  2. Valid email: "Got it. You are on the list. Thank you!"
  3. Not an email: "That does not look like an email address. Want to try again?"
- **Data collected:** email, time, source flow.
- **Tags:** `email_captured`.
- **Goal metric:** emails per 100 conversations.
- **Ends with:** sign-up.
- **Status:** GROUNDED. Email capture ran "natively" inside Instagram DMs in the Mamdani flows and collected over 3,000 emails in a few weeks ([Campaigns & Elections](https://campaignsandelections.com/industry-news/how-mamdani-campaign-used-instagram-chatbot/)).

### T6. Creator and influencer intake

- **For:** accounts with a large following who contact or mention the campaign.
- **Trigger:** inbound DM or story mention where the sender's follower count is at or above a threshold. The documented threshold was 20,000.
- **Steps:**
  1. "Hi {first_name}! Thanks for reaching out to {campaign}. This is an automated helper. We love working with creators. Could you fill out this short form so our team can follow up with you personally? {link}"
  2. Notify the teammate who handles creators.
- **Data collected:** follower count band, form link clicked.
- **Tags:** `creator`, `needs_human`.
- **Goal metric:** forms completed, creators contacted within a day.
- **Ends with:** human handoff.
- **Status:** GROUNDED. The Mamdani flows separated accounts under 20,000 followers from larger creators, who were sent a Google form ([C&E on creators](https://campaignsandelections.com/industry-news/how-a-chatbot-helped-mamdani-court-influencers/)). Whether Meta's API gives our own app the follower count is an open question.

### T7. Petition by comment

- **For:** people who agree with a post about one issue.
- **Trigger:** comment word ADD ME on a petition post.
- **Steps:**
  1. Private reply: "Hi {first_name}! This is {campaign}'s automated helper. Want to add your name to the petition to {petition_goal}? Tap YES." Quick reply: YES.
  2. "Great. What email should we use to count your signature?"
  3. "And your ZIP code?"
  4. "Signed! Thank you. Share the post so more neighbors add their names."
  5. Optional: "Petitions like this run on small donations. Could you chip in $5? {link}"
- **Data collected:** email, ZIP, petition name.
- **Tags:** `petition_<slug>`, `signed`.
- **Goal metric:** signatures per 100 keyword comments, donations after signing.
- **Ends with:** sign-up, then an optional donate link.
- **Status:** PROPOSED. Built from the documented comment keyword and email capture pattern.

### T8. Volunteer sign-up

- **For:** people who offer to help.
- **Trigger:** keyword VOLUNTEER or HELP in a comment or DM, or the front desk button.
- **Steps:**
  1. "Hi {first_name}! This is {campaign}'s automated helper. Thank you for wanting to help! What sounds good?" Quick replies: Knock doors, Make calls, Host an event, Something else.
  2. "What is your ZIP code? I will find shifts near you."
  3. Up to three shifts: "{event_title}, {day} at {time}. Sign up here: {link}"
  4. "Want a teammate to reach out personally? Reply with your email."
- **Data collected:** interest, ZIP, email (optional).
- **Tags:** `vol_<interest>`, `zip_<zip>`, `vol_lead`.
- **Goal metric:** shift sign-ups that carry our source tag.
- **Ends with:** sign-up. "Something else" ends with human handoff.
- **Status:** PROPOSED flow. The plumbing is GROUNDED: Mobilize lists an organisation's public events by `zipcode`, `max_dist` and `event_types` without a key, each with a `browser_url`, and sign-ups carry `utm_source` and related fields ([Mobilize API docs](https://github.com/mobilizeamerica/api)).

### T9. Event RSVP with calendar save

- **For:** people who see an event post.
- **Trigger:** comment word RSVP on the event post, or a reply to the event story.
- **Steps:**
  1. Private reply: "Hi {first_name}! This is {campaign}'s automated helper. {event_title} is {day} at {time}, {place}. Coming? Tap YES." Quick reply: YES.
  2. "You are on the list! Save it to your calendar: {calendar_link}"
  3. "Want a reminder the day before? Reply with your email and we will send one."
  4. "Done. See you there! Bringing a friend? Send them this: {link}"
- **Data collected:** RSVP, email (optional).
- **Tags:** `rsvp_<event>`, `reminder_email`.
- **Goal metric:** RSVPs, then show rate.
- **Ends with:** sign-up.
- **Status:** PROPOSED. The reminder goes by email because Meta retired the event-update message tag in 2026 ([Send API docs](https://developers.facebook.com/documentation/business-messaging/messenger-platform/send-messages)).

### T10. Yard sign request

- **For:** residents of the district.
- **Trigger:** keyword YARD SIGN in a comment or DM.
- **Steps:**
  1. "Hi {first_name}! This is {campaign}'s automated helper. Want a yard sign? Reply with your ZIP code so I can check we deliver to you."
  2. In the district: "We do! Please put your delivery address in this secure form: {link}"
  3. "Thank you! Signs go out {delivery_window}. Want to cover the cost of yours? {link}"
  4. Outside the district: "Thanks for the support! We can only deliver inside the district, but you can still help: {link}"
- **Data collected:** ZIP in the DM. Address only in the form.
- **Tags:** `yard_sign`, `in_district` or `out_of_district`.
- **Goal metric:** completed requests.
- **Ends with:** sign-up, then an optional donate link.
- **Status:** PROPOSED.

### T11. Issue answers from the approved library

- **For:** voters with a question about a position.
- **Trigger:** issue keyword in a DM (for example HOUSING, SCHOOLS, TAXES) or the front desk button.
- **Steps:**
  1. "Here is where {candidate} stands on {issue}: {approved_answer} Read more: {link} (I'm an automated helper sharing her published positions.)"
  2. "Did that answer your question?" Quick replies: Yes, No.
  3. Yes: "Glad to help. Want updates on {issue}? Reply with your email."
  4. No: "Type your question and a person on our team will reply." Then hand off.
- **Data collected:** issue asked about, helpful or not.
- **Tags:** `issue_<name>`, `needs_human` when No.
- **Goal metric:** share answered without staff, share marked helpful.
- **Ends with:** human handoff when there is no approved answer.
- **Status:** PROPOSED. The approved-answers-only rule follows 4.3 and 4.4.

### T12. Register to vote helper

- **For:** anyone unsure about registration.
- **Trigger:** keyword REGISTER, the front desk, or posts before the registration deadline.
- **Steps:**
  1. "Hi {first_name}! This is {campaign}'s automated helper. I can point you to the official page. What do you need?" Quick replies: Register, Check my registration, Deadlines.
  2. "Here is the official {state} page: {official_link}"
  3. "I can't see whether you finished. If anything looks wrong, type HUMAN and a person will help."
- **Data collected:** which option they chose.
- **Tags:** `reg_help`.
- **Goal metric:** clicks to the official page.
- **Ends with:** sign-up on the official site, or human handoff.
- **Status:** GROUNDED. HelloVote registered voters by text and Messenger chat in 2016 ([votebot-api README](https://github.com/fightforthefuture/votebot-api)). We deliberately do less: link out, collect nothing.
- **Which link:** let the campaign paste its state election office's own registration and lookup pages. Do not hardcode vote.gov without checking it first: the federal repositories that ran it are archived, marked deprecated, and one is described as "the vote.gov website (now rehomed)" [VERIFIED] ([usagov/vote-gov-drupal](https://github.com/usagov/vote-gov-drupal), [usagov/vote-gov-tf](https://github.com/usagov/vote-gov-tf)). Who runs the site now was not confirmed.

### T13. Make a plan to vote

- **For:** supporters in the last weeks before an election.
- **Trigger:** comment word PLAN or VOTE on voting posts, or the front desk.
- **Steps:**
  1. "Hi {first_name}! This is {campaign}'s automated helper. Election Day is {date}. How will you vote?" Quick replies: Early, By mail, On Election Day, Not sure.
  2. "What day and time will you go?"
  3. "Love it. Check your official polling place and hours here: {official_link}"
  4. "Last thing. Which 3 friends will you remind to vote? First names are fine."
  5. "Perfect. Send them a text today. Thank you, {first_name}!"
- **Data collected:** voting method, planned day, pledge made.
- **Tags:** `plan_made`, `vote_<method>`, `friends_pledged`.
- **Goal metric:** plans completed.
- **Ends with:** link to the official lookup. "Not sure" ends with human handoff.
- **Status:** PROPOSED. Based on turnout research I could not re-check this session (see section 2).

### T14. Donate with amount buttons

- **For:** supporters ready to give.
- **Trigger:** keyword DONATE or CHIP IN in a comment or DM, the front desk, or the last step of another flow.
- **Steps:**
  1. "Hi {first_name}! This is {campaign}'s automated helper. Thank you for chipping in. Every dollar goes to {use}. Pick an amount:" Link buttons: $10, $25, $50, Other amount.
  2. If no tap after an hour, once: "No pressure at all. If now is not a good time, sharing our latest post helps too."
- **Data collected:** nothing in chat. The donation is matched by refcode.
- **Tags:** `donate_intent`, `clicked_donate`, `donor`.
- **Goal metric:** ActBlue conversion rate and average gift for this flow's refcode.
- **Ends with:** donate link. Each button is the form link with `refcode`, `refcode2` and `amount`.
- **Status:** GROUNDED in ActBlue's link rules ([Custom URL builder](https://help.actblue.com/hc/en-us/articles/16870060622359-Using-the-Custom-URL-Builder)). The message wording is ours.

### T15. Donor thank-you and monthly ask

- **For:** someone who just gave through a DM link.
- **Trigger:** a donation arrives that matches the conversation's token while the 24-hour window is open.
- **Steps:**
  1. "{first_name}, your donation just came through. Thank you! This is {campaign}'s automated helper, and the whole team says thanks."
  2. "One question. Would you make it monthly? Even $5 a month helps us plan ahead. {link}"
  3. "Either way, thank you. Want to bring a friend along? Share this: {link}"
- **Data collected:** none new.
- **Tags:** `donor`, `monthly_asked`.
- **Goal metric:** share of donors who start a monthly gift.
- **Ends with:** donate link.
- **Status:** PROPOSED. Depends on two open questions: whether the donation event carries `refcode2`, and whether the account has preset recurring enabled.

### T16. Rapid response

- **For:** supporters who see an attack or a false claim.
- **Trigger:** comment word FACTS on the response post, or a story reply.
- **Steps:**
  1. Private reply: "Hi {first_name}! This is {campaign}'s automated helper. Here are the facts on {topic}: {one_line_fact} Source: {source_link}"
  2. If they answer: "Want to help set the record straight?" Buttons: Share the post, Chip in.
- **Data collected:** topic.
- **Tags:** `rr_<slug>`.
- **Goal metric:** shares and clicks within 24 hours of the post.
- **Ends with:** donate link or share.
- **Status:** PROPOSED. Every fact needs a source link and a teammate's approval before the flow goes live.

### T17. Quick survey

- **For:** anyone, good for stories.
- **Trigger:** keyword SURVEY, a story reply, or the front desk.
- **Steps:**
  1. "Hi {first_name}! This is {campaign}'s automated helper. {candidate} wants to hear from you. What matters most to you right now?" Quick replies: Cost of living, Housing, Schools, Safety, Something else.
  2. "Thanks. In a few words, what should {candidate} do about it?"
  3. "Got it, thank you. Her team reads every answer. Want updates on this? Reply with your email."
- **Data collected:** top issue, free-text answer, email (optional).
- **Tags:** `survey_done`, `issue_<name>`.
- **Goal metric:** completion rate, emails captured.
- **Ends with:** sign-up.
- **Status:** PROPOSED.

### T18. Human handoff and safety net

- **For:** anyone the bot should not handle (see 4.6).
- **Trigger:** HUMAN, two misses in a row, or a word from the watch list (press, refund, threat and so on).
- **Steps:**
  1. General: "Thanks, {first_name}. I'm passing this to a person on our team. They usually reply within {reply_time}."
  2. Press: "Thanks! Press questions go to {press_contact}. I have also flagged this for the team."
  3. Donation problem: "Sorry about that. I have flagged this for a teammate who can help with donations."
  4. Threat or abuse: no automated reply. Alert the campaign manager at once.
  5. Automation pauses for the conversation until a teammate closes it.
- **Data collected:** reason for handoff.
- **Tags:** `needs_human`, `press`, `donation_issue`, `safety_flag`.
- **Goal metric:** time to first human reply, share resolved inside 7 days.
- **Ends with:** human handoff.
- **Status:** PROPOSED. The pause copies Meta's sample app ([fbsamples/original-coast-clothing README](https://github.com/fbsamples/original-coast-clothing)) and the 7 days is the human agent limit ([Human Agent reference](https://developers.facebook.com/documentation/development/features-reference/human-agent)).

### What the templates need from the builder

Triggers: comment keyword (per post or all posts), DM keyword, story mention, story reply, button tap, inbound donation event. Steps: text, quick replies, link buttons, wait (capped by the window), condition (tag, follower count band, window open), input capture with checks (email, ZIP), handoff. Integrations: ActBlue link builder, Mobilize public event list. Reports per flow: triggered, first message delivered, clicked, input captured, handed off, converted.

## Open questions

1. **Read the three Mamdani articles in full** (hosts blocked this session) to settle the email figure (3,000+ or about 10,000), get the exact flow list, and learn what "a new Instagram feature" was in [this Campaigns & Elections piece](https://campaignsandelections.com/industry-news/how-mamdanis-campaign-used-a-new-instagram-feature-to-grow-its-followers/).
2. **Does Meta's messaging API give our own app a sender's follower count** (needed for T6)? Meta's Instagram sample only asks for `name` and `profile_pic`. Can an Instagram private reply carry buttons or only text? The Instagram sample sends text, the Messenger sample sends quick replies. And confirm that an automated Instagram private reply needs no tag (see the warning in section 2).
3. **What can Messenger send outside 24 hours in December 2026** with opt-in? The recurring notification opt-in is in Meta's sample code, but its current status, frequencies and any limit on political pages were not confirmed. Is anything like it open to Instagram?
4. **Does Meta treat political pages differently for messaging**, and what do the current rules for political ads say about click-to-DM ads?
5. **California bot law, exact text**, and any newer state chatbot disclosure laws from 2025 and 2026.
6. **"Paid for by" on DMs**: federal rule and the rule in the candidate's state. Needs counsel.
7. **ActBlue**: the name of the preset recurring parameter, the wording rules for Express Lane links, and whether the donation webhook carries `refcode2`.
8. **Vendor case studies with numbers** for Hustle, Community, Mobilize reminders, Daisychain, Tatango and ActionKit. None were confirmed this session.
9. **The background cases in 1.2** (Likud 2019, PTI 2024, the 2024 AI campaign bots) need links and dates.
10. **Turnout research numbers** for text reminders, plan-making and "remind three friends" need to be confirmed against the papers before they appear in the product.
11. **Any public DM-to-donation conversion figure.** None found.

## Sources

Read directly this session (GitHub):

- Mobilize API docs: https://github.com/mobilizeamerica/api
- HelloVote chatbot README: https://github.com/fightforthefuture/votebot-api
- Spoke README: https://github.com/StateVoicesNational/Spoke
- Meta sample Messenger app, README and code: https://github.com/fbsamples/original-coast-clothing
- Meta sample Instagram app, README and code: https://github.com/fbsamples/original-coast-clothing-ig
- Resistbot contact-officials README: https://github.com/resistbot/contact-officials
- Google Civic Information API discovery document: https://github.com/googleapis/google-api-go-client/blob/main/civicinfo/v2/civicinfo-api.json

Seen only through search extracts:

- Campaigns & Elections, "How an Instagram Chatbot Helped Mamdani's Mayoral Campaign": https://campaignsandelections.com/industry-news/how-mamdani-campaign-used-instagram-chatbot/
- Campaigns & Elections, "How a Chatbot Helped Mamdani's Campaign Court Influencers": https://campaignsandelections.com/industry-news/how-a-chatbot-helped-mamdani-court-influencers/
- Link in Bio (Rachel Karten), "How Zohran Mamdani drove over 20K clicks from Instagram DMs", 2025-07-10: https://www.linkinbio.news/p/how-zohran-mamdani-drove-over-20k
- Manychat blog, "Inside the Instagram Machine That Got Zohran Mamdani Elected": https://manychat.com/blog/instagram-machine-zohran-mamdani-elected/
- Meta, Messenger Platform and IG Messaging API policy: https://developers.facebook.com/documentation/business-messaging/messenger-platform/policy
- Meta, Send a message: https://developers.facebook.com/documentation/business-messaging/messenger-platform/send-messages
- Meta, Human Agent feature reference: https://developers.facebook.com/documentation/development/features-reference/human-agent
- Meta, Private replies: https://developers.facebook.com/documentation/business-messaging/messenger-platform/discovery/private-replies
- Meta, Instagram messaging API: https://developers.facebook.com/docs/instagram-platform/instagram-api-with-instagram-login/messaging-api/
- ActBlue, Refcodes: https://help.actblue.com/hc/en-us/articles/16870087678615-refcodes
- ActBlue, Using the Custom URL Builder: https://help.actblue.com/hc/en-us/articles/16870060622359-Using-the-Custom-URL-Builder
- ActBlue, Sending and Evaluating Contribution Forms: https://help.actblue.com/hc/en-us/articles/16870066833687-Sending-Evaluating-Contribution-Forms
- ActBlue, Reference codes (older support site): http://support.actblue.com/reference-codes/
- ActBlue, Guide to community forms: https://support.actblue.com/donors/raising-money-for-campaigns-and-organizations/guide-to-community-forms/
- Anthropic, 2026 Usage Policy update: https://www.anthropic.com/news/2026-usage-policy-update
- Anthropic, Preparing for the 2026 US midterms: https://www.anthropic.com/news/2026-us-midterms
