# ManyChat feature inventory (parity spec for the Campaign HQ messaging pillar)

Researched on 2026-12-20. Scope: what ManyChat offers today, from ManyChat's own sources, so that Campaign HQ's built-in alternative (Instagram and Facebook DM and comment automation on Meta's official APIs) knows exactly what "parity" means.

Every fact carries a tag: [VERIFIED] (read in full on ManyChat's own source this session), [REPORTED] (seen through a search extract of the linked page, or in third-party code) or [UNSURE] (from memory, or sources conflict). ManyChat's own site could not be opened directly from this session, so most facts are [REPORTED]; the section after the bottom line explains why and what was not covered.

## Bottom line

1. **ManyChat's pricing changed on March 2, 2026.** New accounts get five plans (Free, Essential, Pro, Business, Advanced) billed on "Active Contacts" per billing month instead of list size. Free now means 25 active contacts a month and 4 live automations; Pro is $39 a month (2,500 active contacts), Business $99, Advanced $199. [REPORTED] ([plan guide](https://help.manychat.com/hc/en-us/articles/25800347122716-Manychat-subscription-How-to-choose-the-right-one-for-you), [Active Contacts](https://help.manychat.com/hc/en-us/articles/25800323349020-Active-Contacts)). Details in [section 11](#11-pricing).
2. **What each plan gates.** Seven channels: Instagram, Facebook Messenger, TikTok and Telegram on every plan; WhatsApp, SMS and Email from Pro, paid from a prepaid "Manychat Wallet". "AI-powered automation" is built into Pro. Lead assignment and advanced Inbox controls start at Business. "API access" is listed under Advanced ($199 a month), and the public API itself is small (page, subscriber and sending endpoints, Bearer token). [REPORTED] ([Pro](https://help.manychat.com/hc/en-us/articles/25800228332572-Pro-plan), [Business](https://help.manychat.com/hc/en-us/articles/25800254159900-Business-plan), [Advanced](https://help.manychat.com/hc/en-us/articles/25800308984988-Advanced-plan)); see [section 10](#10-templates-integrations-and-api). Campaign HQ only needs the two Meta channels.
3. **The Instagram trigger set to match is nine triggers plus four "basics".** DM keyword, Post or Reel comment, Story reply, Story mention, Live comment, referral link (`ig.me`), Instagram ad click, share-to-Story ("Share to DM"), and new follower ("Follow to DM", beta, Meta decides who gets it); plus Default Reply, Welcome Message, Conversation Starters (up to 4) and Main Menu (up to 20 items on paid plans). [REPORTED], sources in [section 2](#2-triggers).
4. **Keyword matching is a small fixed vocabulary:** "Message is", "Message contains", "Message contains a whole word", "Message begins with" (plus Messenger's "Thumbs Up"), not case-sensitive, up to 10 keywords per rule, and the first matching keyword in an ordered list wins. [REPORTED] ([Keywords trigger](https://help.manychat.com/hc/en-us/articles/14281211785884-How-to-use-Keywords-Trigger-in-Manychat)).
5. **Comment triggers have three scopes** (a specific post or reel, all posts and reels, the next post or reel), include or exclude words or "any comment", and optional public replies picked at random from several variations. Only a person's first comment under a post fires it, which ManyChat says is Instagram's API limit and so applies to our build too. [REPORTED] ([comments trigger](https://help.manychat.com/hc/en-us/articles/14281316989724-Instagram-Post-and-Reel-Comments-trigger)).
6. **Several rules that look like ManyChat quirks are Meta's, and we inherit them.** The first message after a comment, Live comment or Story share must be a single-block "Private Reply"; Share to DM fires once per person per automation; Follow to DM is one message per person per week; referral links work only in the Instagram mobile app; an automation tied to a running ad cannot be edited; sends outside the 24-hour window fail (ManyChat API error 3011), and ManyChat's API accepts a message tag to go outside it only on Messenger. [REPORTED], sources in sections 2, 3 and 6.
7. **A contact only becomes reachable after they respond.** ManyChat states that after an automated first message (such as the private reply to a comment), the person joins the contact list and the 24-hour window opens only when they tap a button or quick reply or write back. So every comment-triggered flow should open with one message that carries a button. Automation gets 24 hours after the person's last interaction; a human agent typing by hand gets 7 days. [REPORTED] ([messaging windows](https://help.manychat.com/hc/en-us/articles/23358636027932-Understanding-messaging-windows)); see [6.1](#61-messaging-windows-as-manychat-states-them).
8. **Message limits ManyChat enforces on Instagram:** up to 3 buttons on a text block, 640 characters with buttons, 1,000 without. [REPORTED] ([Buttons](https://help.manychat.com/hc/en-us/articles/14281157003292-Buttons), [Instagram troubleshooting](https://help.manychat.com/hc/en-us/articles/14281308423452-Instagram-automation-troubleshooting)). A dynamic (API-supplied) message may carry at most 10 messages, 11 quick replies and 5 actions. [VERIFIED] ([Dynamic Block docs](https://raw.githubusercontent.com/manychat/dynamic_block_docs/master/README.md)).
9. **The contact record to mirror:** status (active or unsubscribed), name, gender, locale, language, timezone, profile picture, last text input, per-channel identifiers and opt-ins (email, SMS, WhatsApp, Instagram username and id), last interaction and last seen (overall and Instagram), whether the person follows the Instagram account, tags, and typed custom fields (Text, Number, Date, Date Time, True/False). [VERIFIED] for the core fields and field types, [REPORTED] for the per-channel ones; see [section 4](#4-contact-model).
10. **Not confirmed this session:** analytics metric names, the template gallery, the integration catalogue, the fields of the Condition, Smart Delay, Randomizer and AI steps, button and quick-reply length limits, sequence and broadcast scheduling, and WhatsApp / SMS / Email unit prices. Those parts are from memory and tagged [UNSURE]. The [flow graph vocabulary](#12-proposed-flow-graph-vocabulary-for-campaign-hq) at the end is built on the confirmed parts and does not depend on them.

## How this was researched, and what the tags mean

Read this before relying on any section below: it limits how far each one can be trusted.

| Tag | Meaning in this file |
|---|---|
| **[VERIFIED]** | I read the full text this session on ManyChat's own source. Only one such source could be opened: ManyChat's Dynamic Block reference in its own GitHub repository ([Facebook](https://raw.githubusercontent.com/manychat/dynamic_block_docs/master/README.md), [Instagram / WhatsApp / Telegram](https://raw.githubusercontent.com/manychat/dynamic_block_docs/master/channels/README.md)). |
| **[REPORTED]** | Seen only through the search tool's extract of the linked page (the link is almost always ManyChat's own help center or pricing page, and many extracts carried direct quotes), or read in third-party code that calls ManyChat's API (the open-source [Activepieces piece](https://raw.githubusercontent.com/activepieces/activepieces/main/packages/pieces/community/manychat/src/index.ts) and [Pipedream app](https://raw.githubusercontent.com/PipedreamHQ/pipedream/master/components/manychat/manychat.app.mjs)). |
| **[UNSURE]** | From my memory of the product (training data, older than the March 2026 pricing change), or sources conflict. Treat these as a checklist to confirm, not as facts. |

Two limits applied to this session:

1. `manychat.com` and `help.manychat.com` are not in this session's allowed network domains, so no ManyChat page could be opened directly. That is why almost nothing from the help center is tagged [VERIFIED] even where the extract quoted the page.
2. The web-search budget, shared by every agent in this run, ran out early and then refilled only a search at a time. In all, 29 searches went through. They covered pricing, channels, triggers, the Actions list, AI features, messaging windows, System Fields and the Inbox, and touched templates and integrations. They did not reach analytics, the full integration catalogue, the fields of the Condition, Smart Delay and Randomizer steps, sequence and broadcast scheduling, or WhatsApp / SMS / Email unit prices. Those parts are from memory, tagged [UNSURE], and say so where they appear.

To finish the job: allow `manychat.com`, `help.manychat.com`, `api.manychat.com` and `community.manychat.com` in the session's network settings (or re-run with a fresh search budget) and read the articles listed under [Reading list](#reading-list-articles-found-but-not-read-in-full).

## 1. Channels

### 1.1 Which channels, on which plans

| Channel | Plans (new pricing) | What ManyChat offers on it | Notes |
|---|---|---|---|
| Instagram | All, including Free | DM automation, comment-to-DM, Story reply and mention, Live comments, referral links, ads, share-to-Story, new-follower DM, Inbox | The triggers in [2.1](#21-instagram). Some newer triggers need the account connected through Instagram's newer "enhanced" / "Unified Instagram Onboarding" connection. [REPORTED] ([Share to DM](https://help.manychat.com/hc/en-us/articles/23431135317916-Share-to-DM-trigger), [Follow to DM](https://help.manychat.com/hc/en-us/articles/23096654243740-Follow-to-DM-on-Instagram-Say-Hi-to-New-Followers-BETA)) |
| Facebook Messenger | All, including Free | DM automation, Facebook comment-to-DM, referral links and QR codes, ads, Get Started welcome message, Main Menu, Inbox | The triggers in [2.2](#22-facebook-messenger). [REPORTED] ([Messenger section](https://help.manychat.com/hc/en-us/sections/15275480358812-Facebook-Messenger)) |
| TikTok | All, including Free | DM-based automation only: keyword in a DM, special link or QR code, welcome message, suggested questions, default reply | ManyChat's blog says comment-to-DM is not supported on TikTok; a community post says TikTok limits it to a few regional markets in beta. Links in DM text are clickable but link buttons are not supported. Needs a TikTok Business account. [REPORTED] ([TikTok guide](https://manychat.com/blog/tiktok-automation-for-busy-creators/), [first TikTok automation](https://help.manychat.com/hc/en-us/articles/17508399106844-Set-up-your-first-TikTok-automation-in-Manychat-User-sends-a-message)) |
| Telegram | All, including Free | Bot automation; Welcome Message fires on "Start" | [REPORTED] ([Welcome Message](https://help.manychat.com/hc/en-us/articles/14281185974940-Welcome-Message-in-Manychat)). Trigger list not confirmed, see 2.4 |
| WhatsApp | Pro and above | Broadcasts and automations; "move leads from Instagram or TikTok into WhatsApp" | Needs the Manychat Wallet. Not available through mobile in-app subscriptions. [REPORTED] ([Pro plan](https://help.manychat.com/hc/en-us/articles/25800228332572-Pro-plan), [Mobile Subscriptions](https://help.manychat.com/hc/en-us/articles/26788419978780-Mobile-Subscriptions)) |
| SMS | Pro and above | Keyword automations and sends | Replies such as "YES" and "START" are handled by Twilio as opt-in signals, not by ManyChat automations. [REPORTED] ([Keywords trigger](https://help.manychat.com/hc/en-us/articles/14281211785884-How-to-use-Keywords-Trigger-in-Manychat)) |
| Email | Pro and above ("paid only") | Email sends from flows and broadcasts | [REPORTED] ([Sending emails](https://help.manychat.com/hc/en-us/articles/14281215436188-Sending-emails-through-Manychat)) |

How many channels one account may connect: up to 2 on Free and Essential, up to 3 on Pro, unlimited on Business and Advanced. [REPORTED] ([plan articles](https://help.manychat.com/hc/en-us/articles/25800347122716-Manychat-subscription-How-to-choose-the-right-one-for-you))

An automation can be copied to another channel ("convert automation to another channel"); triggers and message steps are channel-specific, so a Facebook trigger does not fire inside an Instagram automation. [REPORTED] ([convert automation](https://help.manychat.com/en/articles/17742078-how-to-convert-automation-to-another-channel), [build an automation](https://help.manychat.com/hc/en-us/articles/14281166306332-How-to-build-a-Manychat-automation))

### 1.2 What message content each channel accepts (from the Dynamic Block / API format)

This is what ManyChat's own message format documents per channel. It is the format used by the Dynamic Block and by the API's `sendContent`, so it is a floor for what the visual builder offers, not the full list. TikTok is not in these docs. [VERIFIED] ([Facebook](https://raw.githubusercontent.com/manychat/dynamic_block_docs/master/README.md), [other channels](https://raw.githubusercontent.com/manychat/dynamic_block_docs/master/channels/README.md))

| Content | Messenger | Instagram | WhatsApp | Telegram |
|---|---|---|---|---|
| Text (with optional buttons) | Yes | Yes | Yes | Yes |
| Image | Yes (JPG, PNG, GIF) | Yes | Not listed | Yes |
| Video, audio, file | Yes, up to 25 MB each | **No** | **No** | Yes (file up to 25 MB) |
| Gallery of cards (`cards`) | Yes | Yes | **No** | **No** |
| Quick replies | Yes | Yes | **No** | **No** |
| Button: open URL | Yes (webview size full 100%, medium 75%, compact 50%) | Yes | Unclear: the text example with a URL button names WhatsApp, the URL-button section does not | Yes |
| Button: go to a step in this flow (`node`) | Yes | Yes | Not listed | Yes |
| Button: start another flow (`flow`) | Yes | Yes | Yes | Yes |
| Button: call a phone number (`call`) | Yes | No | No | No |
| Button: buy (`buy`, needs Stripe or PayPal connected) | Yes | Yes | Not listed | Yes |
| Button: call your server again (`dynamic_block_callback`) | Yes | Not listed | Not listed | Not listed |
| Actions (add or remove tag, set or clear field) | Yes | Yes | Yes | Yes |

## 2. Triggers

ManyChat calls the entry point of an automation its "trigger" (the Starting Step). Everything in 2.1, 2.2, 2.5 and 2.6 is [REPORTED] from the linked help-center article unless a cell says otherwise.

### 2.1 Instagram

| Trigger (label in the builder) | Fires when | Settings | Limits and quirks | Source |
|---|---|---|---|---|
| **User sends a message** (keyword trigger; label confirmed for Messenger and TikTok, assumed the same on Instagram [UNSURE]) | A DM matches a keyword rule | Match rule (see [2.6](#26-keyword-match-rules)), up to 10 keywords per rule | Keywords are checked in list order; the first match wins. Legacy Free accounts: 3 custom keyword triggers | [Keywords trigger](https://help.manychat.com/hc/en-us/articles/14281211785884-How-to-use-Keywords-Trigger-in-Manychat) |
| **User comments on your Post or Reel** | Someone comments on a post or reel | Scope: "Specific post or reel", "All posts or reels", "Next post or reel". Words: must include these words, must not include these words, or any comment. Optional public reply to the comment, with several variations that ManyChat rotates at random | Fires only for a person's first comment under that post or reel (Instagram API limit, per ManyChat). If several "all posts, no keywords" triggers exist, the oldest one runs. The Quick Automation version allows only one "next post or reel" automation at a time. No delay setting on the trigger itself; a Smart Delay step can follow | [Comments trigger](https://help.manychat.com/hc/en-us/articles/14281316989724-Instagram-Post-and-Reel-Comments-trigger), [Auto-DM links from comments](https://help.manychat.com/hc/en-us/articles/16654065283100-Quick-Automation-Auto-DM-links-from-comments) |
| **Story reply** (exact label not confirmed) | Someone replies or reacts to your story | Scope: all stories, or one specific story chosen from those posted in the last 24 hours (one story per trigger). Any message or reaction, or only specific ones (words or reactions, comma-separated in the Quick Automation). Optional delay of up to 10 minutes. Optional automatic heart reaction to the reply | Story likes and story comments do not count. Highlights are covered only when "All stories" is chosen | [Story Reply trigger](https://help.manychat.com/hc/en-us/articles/13556930006428-Instagram-Story-Reply-Trigger), [Generate leads with stories](https://help.manychat.com/hc/en-us/articles/17988327505180-Quick-Automation-Generate-leads-with-stories) |
| **Story Mention Reply** (lives under "Basics") | Someone mentions your account in their story | Reply to every mention, or only once per person per 24 hours. Optional delay. Optional heart reaction. "Send within 24 hours" option | Only mentions from public profiles fire it | [Story Mention Reply](https://help.manychat.com/hc/en-us/articles/14281309502108-Instagram-Story-Mention-Reply-trigger) |
| **User comments on your Live** | Someone comments during your Instagram Live | "Any message or reaction", or "Message is", "Message contains", "Message contains full word", "Message begins with" | Once per comment; a repeat of the same keyword by the same person does not fire again. Works only while the Live is on air, not on replays. Co-hosted Lives: only comments on the primary host's account. The first private-reply step may hold a single content block and cannot use User Input, Instagram DM Lists, typing delays or Dynamic blocks | [Live Comments trigger](https://help.manychat.com/hc/en-us/articles/14281275933724-Instagram-Live-Comments-Trigger) |
| **User clicks a referral link** | Someone opens your `ig.me` link | The link is generated for you; optional payload after a double hyphen is saved to a custom field. ManyChat's example: `https://ig.me/m/accounthandle?ref=manychat_giveaway--data` | Works only in the Instagram mobile app. For someone who has never messaged you, it fires only if Conversation Starters are set up | [Instagram Ref URL trigger](https://help.manychat.com/hc/en-us/articles/14281276006684-Instagram-Ref-URL-Trigger) |
| **User clicks an Instagram Ad** | Someone taps a click-to-message ad | The automation is picked inside Meta Ads Manager once it is live | Ads Manager ads only, not boosted posts. Engagement objective, conversion location "Message destinations" / Instagram Direct, call to action "Send Instagram Message". No personalization fields (such as First Name) in the first message. While the ad runs, the automation cannot be edited: pause the ad, edit, reactivate | [Instagram Ads trigger](https://help.manychat.com/hc/en-us/articles/14281321942428-Instagram-Ads-Trigger) |
| **User shares your Post or Reel as a Story** ("Share to DM") | Someone shares your post or reel to their story | Scope: a specific post or reel, all, or the next one. Send immediately or after 30 seconds, 1, 5 or 10 minutes | Needs Instagram's newer "enhanced" connection. The first step must be an Instagram step set to "Private Reply" or publishing fails. Once per person per automation (Instagram API limit) | [Share to DM trigger](https://help.manychat.com/hc/en-us/articles/23431135317916-Share-to-DM-trigger) |
| **Follow to DM** ("Say hi to new followers", BETA; a Quick Automation under Automations > Basic) | Someone follows the account | Send immediately or after a 5 to 10 minute delay. An opening DM with a button; the DM with the link goes out after the tap; optional follow-up to people who did not tap (Free accounts: the opening DM and one follow-up with a link) | Meta decides which accounts are eligible. Needs the Unified Instagram Onboarding connection. Once per follower; Meta allows one such message per person per week, and a person who follows several accounts using it hears only from the first. Users reported missed sends through late 2025 and 2026, which ManyChat support attributed to Meta | [Follow to DM](https://help.manychat.com/hc/en-us/articles/23096654243740-Follow-to-DM-on-Instagram-Say-Hi-to-New-Followers-BETA), [launch post](https://manychat.com/blog/introducing-follow-to-dm/), [community reports](https://community.manychat.com/general-q-a-43/dm-new-followers-on-instagram-isn-t-triggering-8212) |

Instagram "Basics" (always-on behaviours rather than per-flow triggers):

| Basic | Behaviour | Source |
|---|---|---|
| Default Reply | Answers messages no other trigger matched. Frequency: every message, or once per 24 hours per person. Instagram option: only for direct messages, excluding story replies | [Default Reply](https://help.manychat.com/hc/en-us/articles/14281159586588-Default-Reply-in-Manychat) |
| Welcome Message | Listed as a default feature of each channel; fires once per conversation. Confirmed behaviour is for Messenger ("Get Started") and Telegram ("Start"); the Instagram behaviour was not confirmed [UNSURE] | [Welcome Message](https://help.manychat.com/hc/en-us/articles/14281185974940-Welcome-Message-in-Manychat) |
| Conversation Starters | Up to 4 tappable questions shown only when there is no active conversation with the person | [Conversation Starters for Instagram](https://help.manychat.com/hc/en-us/articles/14281274304924-Conversation-Starters-for-Instagram) |
| Main Menu | Persistent menu for Facebook and Instagram. Up to 20 items on paid plans, 3 on Free (article about a year old). Each item has a title and a linked automation | [Main Menu](https://help.manychat.com/hc/en-us/articles/14281211388444-Main-Menu-on-Facebook-and-Instagram) |

### 2.2 Facebook Messenger

| Trigger | Fires when | Settings | Limits and quirks | Source |
|---|---|---|---|---|
| **User sends a message** (keywords) | A Messenger message matches a keyword rule | Same rules as 2.6, plus "Message is Thumbs Up" | See 2.6 | [Keywords trigger](https://help.manychat.com/hc/en-us/articles/14281211785884-How-to-use-Keywords-Trigger-in-Manychat) |
| **Facebook Comments** | Someone comments on a Page post | Any post or a chosen post; include or exclude keywords | Several no-keyword triggers: the oldest runs. A trigger for a specific post beats one for all posts | [Facebook Comments trigger](https://help.manychat.com/hc/en-us/articles/14281386567836-Facebook-Comments-Trigger) |
| **User clicks a referral link** (Messenger Ref URL, an `m.me` link) | Someone opens the link | Custom text after `ref=`; extra data saved to a Custom User Field | New contacts must tap "Get Started" first. Conversation Starters take priority over it | [Messenger Ref URL trigger](https://help.manychat.com/hc/en-us/articles/14281358848924-Messenger-Ref-URL-Trigger) |
| **Messenger QR Code** | Someone scans the code | Downloadable image for print or screen | Fails if ManyChat does not "own" the conversation on Facebook | [QR Code trigger](https://help.manychat.com/hc/en-us/articles/14281384943644-Messenger-QR-Code-Trigger) |
| **User clicks a Facebook Ad** | Someone taps a click-to-Messenger ad | Picked in Ads Manager once live | Traffic, Engagement and Sales campaigns only. Cannot be edited while the ad runs | [Facebook Ads trigger](https://help.manychat.com/hc/en-us/articles/14281372007196-Facebook-Ads-Trigger) |
| **Facebook Shop Message** | An article by this name exists; no details seen | n/a | n/a | [Facebook Shop Message Trigger](https://help.manychat.com/en/articles/17742214-facebook-shop-message-trigger) |
| Welcome Message | Person taps "Get Started" | The message it sends | Fires once; sent again only if the person deletes the conversation and starts a new one. Meta requires the Get Started button on Messenger; with no Welcome Message set, tapping it shows nothing | [Welcome Message](https://help.manychat.com/hc/en-us/articles/14281185974940-Welcome-Message-in-Manychat) |
| Conversation Starters, Main Menu, Default Reply | As on Instagram | As on Instagram | As on Instagram | [Messenger Conversation Starters](https://help.manychat.com/hc/en-us/articles/14281160467228-Conversation-Starters-for-Facebook-Messenger) |

From memory, not confirmed this session [UNSURE]: ManyChat's older Messenger "Growth Tools" also included website widgets (bar, slide-in, modal, page takeover, button, box), a hosted landing page, the Customer Chat website plugin, and the checkbox plugin. Meta has retired some of the underlying plugins, so check before copying any of them.

### 2.3 TikTok

Triggers named by ManyChat: a DM that matches a keyword ("User sends a message", any number of keywords), a special link, a QR code, plus welcome message, suggested questions and default reply. Comment-to-DM: the official blog says not supported; a community post says limited regional beta; an older roadmap note lists it, link and QR triggers and clickable buttons as "planned", which conflicts with the blog on links. [REPORTED] ([TikTok guide](https://manychat.com/blog/tiktok-automation-for-busy-creators/), [community thread](https://community.manychat.com/general-q-a-43/tiktok-auto-dm-from-comments-6480)). Not needed for Campaign HQ.

### 2.4 Telegram, WhatsApp, SMS, Email

Not researched before the search budget ran out. Confirmed: Telegram's Welcome Message fires on "Start"; SMS opt-in words are handled by Twilio; the keyword rules in 2.6 apply across channels; a "WhatsApp Ads Trigger" article exists ([link](https://help.manychat.com/hc/en-us/articles/17154181720476-WhatsApp-Ads-Trigger)). [REPORTED] (other links in 1.1). From memory [UNSURE]: each has keyword triggers, a referral link and QR code (`t.me`, `wa.me`), and a default reply; Email has no inbound trigger. Not needed for Campaign HQ's first version.

### 2.5 Contact-event triggers ("Rules")

Set up under Automation > Rules > New Rule (trigger, optional conditions, actions). Paid plans only. The same rule fires for one contact at most once every 30 seconds. [REPORTED] ([Rules article](https://help.manychat.com/hc/en-us/articles/14281170185628-How-to-set-custom-rules-with-Triggers-Conditions-and-Actions))

| Rule trigger | Fires when | Notes |
|---|---|---|
| Date/Time based | A set date and time arrives, in the contact's time zone | "This event repeats every year" option, for birthdays |
| Tag applied | A chosen tag is added | Built to fire for manual or automation tagging, not bulk actions |
| Tag removed | A chosen tag is removed | Same |
| Subscribed to a sequence | The contact joins a chosen sequence | An "unsubscribed" counterpart is listed too |
| Custom field value changed | The chosen Custom User Field changes | A System Field version also exists |
| New contact | Someone subscribes to the account | Not for re-subscribed contacts |
| Log conversion event | The contact does something on your website | Through the Manychat Pixel |

### 2.6 Keyword match rules

[REPORTED] ([Keywords trigger](https://help.manychat.com/hc/en-us/articles/14281211785884-How-to-use-Keywords-Trigger-in-Manychat), [Live Comments trigger](https://help.manychat.com/hc/en-us/articles/14281275933724-Instagram-Live-Comments-Trigger))

| Rule | Behaviour |
|---|---|
| Message is | Exact match. Any extra word, letter or symbol blocks it. Not case-sensitive ("Hello", "HELLO", "hello" are the same) |
| Message contains | Keyword anywhere in the message. Short words ("hi", "no") can fire by accident |
| Message contains a whole word | Keyword as a full word only ("like" does not match "dislike") |
| Message begins with | Keyword must open the message |
| Message is Thumbs Up | Messenger only: the "Like" button reaction (not the thumbs-up emoji) |
| Message doesn't contain | Listed only in an older version of the article: excludes messages holding the keywords [UNSURE whether still offered] |
| Any message or reaction / any comment | Offered on comment, Live and Story triggers |

Other rules: up to 10 keywords per rule. When one message matches several keywords, only the first keyword in the list (Automation > Keywords, reorderable) runs. On legacy Free accounts, going over 3 custom keyword triggers blocked automations, Inbox and broadcasts; default words such as start and stop were not counted.

### 2.7 Other ways an automation starts

| Way | Detail | Tag and source |
|---|---|---|
| Public API | `POST /fb/sending/sendFlow` with `subscriber_id` and the flow's namespace `flow_ns`; the flow must be published; the person must be inside the 24-hour window; ManyChat caps this at 100 sends per person per hour | [REPORTED] ([Activepieces send-flow source](https://raw.githubusercontent.com/activepieces/activepieces/main/packages/pieces/community/manychat/src/lib/actions/send-flow.ts)) |
| A button or quick reply in another flow | Button and quick-reply type `flow` with the flow id as target | [VERIFIED] ([Dynamic Block docs](https://raw.githubusercontent.com/manychat/dynamic_block_docs/master/README.md)) |
| "Start another automation" step | A step that hands the contact to another automation | [REPORTED] ([article](https://help.manychat.com/en/articles/17742080-start-another-automation)) |
| Zapier, Make, a team member sending a flow from the Inbox, a broadcast | Exist in the product as I remember it | [UNSURE] |

## 3. Flow Builder blocks

Coverage note: the search budget ran out before most block-by-block articles could be read. Every subsection mixes confirmed facts with memory and each row says which, except 3.6 (Smart Delay and Randomizer), which is from memory only.

### 3.1 Step (node) types

| Step | What it does | Tag and source |
|---|---|---|
| Channel message step (Instagram, Messenger, WhatsApp, Telegram, SMS, Email, TikTok) | Sends one or more content blocks on that channel. Message steps are channel-specific | [REPORTED] ([build an automation](https://help.manychat.com/hc/en-us/articles/14281166306332-How-to-build-a-Manychat-automation)) |
| Actions | Holds one or more non-message actions (see 3.7) | [REPORTED] ([Actions](https://help.manychat.com/hc/en-us/articles/17636378650268-Actions)) |
| Condition | Branches on contact data | [REPORTED] that it exists ([Condition Block](https://help.manychat.com/en/articles/17741964-condition-block)); fields in 3.5 are [UNSURE] |
| Smart Delay | Waits before the next step. ManyChat suggests one before the first DM to feel natural | [REPORTED] ([Smart Delay](https://help.manychat.com/hc/en-us/articles/14281197046812-Smart-Delay)); fields in 3.6 are [UNSURE] |
| Randomizer | Splits contacts across paths by percentage | [UNSURE] (memory) |
| AI Step | A step where ManyChat's AI talks to the contact toward a goal | [REPORTED] that it exists ([AI Step](https://help.manychat.com/en/articles/17742168-manychat-ai-step)); fields [UNSURE] |
| Start another automation | Hands the contact to another automation | [REPORTED] ([article](https://help.manychat.com/en/articles/17742080-start-another-automation)) |
| Comment / note on the canvas | Free text for the team, no effect at run time | [UNSURE] (memory) |

Steps are added with the round button in the upper-right corner or by double-clicking empty canvas. [REPORTED] ([Actions](https://help.manychat.com/hc/en-us/articles/17636378650268-Actions))

### 3.2 Content blocks inside a message step

| Block | Fields | Tag and source |
|---|---|---|
| Text | Text with personalization fields; up to 3 buttons | Buttons and limits [REPORTED] ([Buttons](https://help.manychat.com/hc/en-us/articles/14281157003292-Buttons)) |
| Image | Image file or URL | [VERIFIED] as a message type ([Dynamic Block docs](https://raw.githubusercontent.com/manychat/dynamic_block_docs/master/channels/README.md)) |
| Card and Gallery | Per card: title, subtitle, image, optional link opened when the card is tapped (`action_url`), buttons. Gallery image shape: horizontal (default) or square | [VERIFIED] (same) |
| Video, Audio, File | Messenger and Telegram only in the documented format; up to 25 MB | [VERIFIED] (same) |
| Data Collection (older name: User Input) | Asks a question and saves the answer; details in 3.4 | [REPORTED] ([Data Collection Block](https://help.manychat.com/hc/en-us/articles/18362925739932-Data-Collection-Block)) |
| Typing delay | Shows "typing" for a few seconds | Exists [REPORTED] ([Live Comments trigger](https://help.manychat.com/hc/en-us/articles/14281275933724-Instagram-Live-Comments-Trigger)) |
| Dynamic block | Calls your server and sends what it returns (see 3.8) | [VERIFIED] |
| Instagram DM List request | Asks the person to opt in to a list so they can be messaged later (6.1) | Exists by name [REPORTED] (Live Comments trigger article); the opt-in wording and frequency choices are [UNSURE] |
| Quick replies | Tappable chips under the last message; they vanish after a tap | Exist [REPORTED] ([Quick Reply Buttons](https://help.manychat.com/en/articles/17742023-quick-reply-buttons)); not on WhatsApp or Telegram [VERIFIED] |

### 3.3 Buttons, quick replies and limits

Button types in ManyChat's documented message format [VERIFIED] ([Dynamic Block docs](https://raw.githubusercontent.com/manychat/dynamic_block_docs/master/README.md)):

| Button type | Fields | Notes |
|---|---|---|
| `url` | caption, url, webview_size (full, medium, compact; Messenger) | Extra actions may be attached to the click |
| `node` | caption, target (the step's name inside the same flow) | Not supported through the public API. Extra actions allowed |
| `flow` | caption, target (flow id, visible in the flow's URL) | Extra actions allowed |
| `call` | caption, phone | Messenger only |
| `buy` | caption, customer (shipping_address, contact_name, contact_phone, contact_email), product (label, cost in cents), success_target | Needs Stripe or PayPal connected in Settings |
| `dynamic_block_callback` | caption, url (HTTPS), method, headers, payload | Calls your server on click and sends its answer |

Quick reply types: the examples use `node` and `flow`, and on Messenger also `dynamic_block_callback` (the prose of the same page names the types `content` and `node`, so `flow` and `content` may be two names for the same thing). Quick replies cannot be used in a Dynamic Block if other blocks follow it. [VERIFIED] (same docs)

| Limit | Value | Tag and source |
|---|---|---|
| Buttons on an Instagram text block | Up to 3 | [REPORTED] (one search extract over the [Buttons](https://help.manychat.com/hc/en-us/articles/14281157003292-Buttons) and [Instagram troubleshooting](https://help.manychat.com/hc/en-us/articles/14281308423452-Instagram-automation-troubleshooting) articles; I could not tell which of the two carries each number) |
| Instagram text block with buttons | 640 characters | [REPORTED] (same) |
| Instagram text block without buttons | 1,000 characters | [REPORTED] (same) |
| Dynamic Block response | At most 10 messages, 11 quick replies, 5 actions | [VERIFIED] |
| Media file size (Messenger video, audio, file) | 25 MB | [VERIFIED] |
| Conversation Starters | 4 | [REPORTED] (2.1) |
| Main Menu items | 20 paid, 3 Free | [REPORTED] (2.1) |
| Keywords per rule | 10 | [REPORTED] (2.6) |
| First step after a comment, Live comment or Story share | Must be a "Private Reply"; on Live, a single content block with no User Input, DM List, typing delay or Dynamic block | [REPORTED] (2.1) |
| Cards per gallery | 10 | [REPORTED] ([Content Block types](https://help.manychat.com/hc/en-us/articles/14281196200604-Content-Block-types)) |
| Buttons per gallery card | Up to 3 | [REPORTED] (same) |
| Button title length, quick reply title length, card title and subtitle length, quick replies per message in the visual builder, Messenger text length | Not confirmed. From memory: 20 characters for button and quick-reply titles, 80 characters for card title and subtitle, 2,000 characters for Messenger text | [UNSURE] |

### 3.4 Data Collection (User Input)

ManyChat now calls it the Data Collection block (older name: User Input). [REPORTED] ([Data Collection Block](https://help.manychat.com/hc/en-us/articles/18362925739932-Data-Collection-Block), [Data Collection block and Custom User Fields](https://help.manychat.com/hc/en-us/articles/14281167138588-Data-Collection-block-and-Custom-User-Fields))

| Item | Detail | Tag |
|---|---|---|
| Reply types | Text, Number, Email, Phone, URL, File, Image, Location, Date | [REPORTED] |
| Where the answer is saved | A Custom User Field. Most reply types save into a Text field. A phone number belongs in a Text field, not Number, because of the "+" sign | [REPORTED] |
| Email and phone for sending | To be usable for email or SMS, the answer must be saved to the Email and Phone System Fields, not a custom field | [REPORTED] |
| Not allowed | In the first private reply to a Live comment | [REPORTED] (2.1) |
| Multiple choice, date and time, retry count and retry message, skip button, timeout path | As I remember the block; not in the extract | [UNSURE] |

### 3.5 Condition

Confirmed: System Fields, Custom User Fields and Custom Bot Fields can all be used as conditions in automations. [REPORTED] ([System Fields](https://help.manychat.com/hc/en-us/articles/14281292522652-System-Fields), [Condition Block](https://help.manychat.com/hc/en-us/articles/14281142518556-Condition-Block))

**Follower check.** "Follows your Instagram account" is a System Field (4.1), so a condition on it is how a "follow gate" is built, and ManyChat ships a Quick Automation called "Grow followers from comments" ([article](https://help.manychat.com/hc/en-us/articles/20310878273692-Quick-Automation-Grow-followers-from-comments)). [REPORTED] for the field and the automation's existence; I did not read how the automation words its "please follow" step or when the field is refreshed. [UNSURE]

From memory [UNSURE]: one or more rule groups, each "all of" or "any of", with one exit per group plus an "otherwise" exit; rules can also test tags, sequence membership and the current time; operators include is, is not, contains, greater than, less than, before, after, has any value.

### 3.6 Smart Delay and Randomizer

[UNSURE], from memory. Smart Delay: wait a set number of minutes, hours or days, or until a date; optionally continue only inside chosen days and hours. Randomizer: several paths with percentages that sum to 100, and a switch for whether the same person always takes the same path.

### 3.7 Actions

The Actions article groups them into categories. Two search extracts together gave the list below; neither showed the whole page, so treat it as a minimum. Some actions are not on the Free plan. One Actions step can hold several actions. [REPORTED] ([Actions](https://help.manychat.com/hc/en-us/articles/17636378650268-Actions))

| Category (ManyChat's own) | Action | Tag and source |
|---|---|---|
| Contact data | Add Tag, Remove Tag | [REPORTED] (Actions article); also [VERIFIED] as `add_tag`, `remove_tag` in the Dynamic Block format |
| Contact data | Set User Field, Clear User Field | [REPORTED]; also [VERIFIED] as `set_field_value`, `unset_field_value` |
| Inbox | Open conversation, close conversation | [REPORTED] |
| Inbox | Assign conversation | [REPORTED] |
| Inbox | Notify an admin | [REPORTED] as a capability ("notifying an admin", [build an automation](https://help.manychat.com/hc/en-us/articles/14281166306332-How-to-build-a-Manychat-automation)); not seen in the Actions extract, so its category and exact name are [UNSURE] |
| Automation | Subscribe to Sequence, Unsubscribe from Sequence | [REPORTED] |
| Automation | Make External Request (an HTTP request, "for scenarios beyond native integrations") | [REPORTED] |
| Automation | Change Menu in Messenger (switches the Main Menu) | [REPORTED] |
| Automation | Pause all automations for this contact, for a chosen time from 30 minutes up to forever (no step can follow it; also usable in Rules) | [REPORTED] ([Pause all automations](https://help.manychat.com/en/articles/17742075-how-to-pause-all-automations)) |
| Ads Optimization | Send event to Meta Conversions API (path: + Action > Ads Optimization > Send event to Meta Conversions API) | [REPORTED] ([CAPI integration](https://help.manychat.com/hc/en-us/articles/14580897414300-Conversions-API-CAPI-integration)) |
| Integrations | Each connected integration shows as an icon in the action picker; clicking it lists that integration's actions. Example, Kit (formerly ConvertKit): Add Contact to Sequence, Add Tag, Get the Contact's data | [REPORTED] ([Kit integration](https://help.manychat.com/hc/en-us/articles/14281282083100-Kit-integration)) |
| Integrations | Google Sheets actions ("Google Sheets sync" is named as an Essential-plan feature) | [REPORTED] that it exists ([Essential plan](https://help.manychat.com/hc/en-us/articles/25800276116508-Essential-plan)); action names [UNSURE] |
| Not confirmed | Subscribe to or unsubscribe from the bot; opt in or out of a channel; delete contact; log conversion event as an action; Trigger Zap, Make, HubSpot, Mailchimp, ActiveCampaign, OpenAI actions | [UNSURE] (memory) |

Value formats when a field is set from outside [VERIFIED] ([Dynamic Block docs](https://raw.githubusercontent.com/manychat/dynamic_block_docs/master/README.md)): Number unquoted (`2`, `3.14`); Text as a string; Date as `"YYYY-MM-DD"`; Date Time as ISO 8601 UTC (`"2018-03-25T13:25:00.000Z"`); True/False as `true` or `false`. The tag or field must already exist.

### 3.8 Developer blocks: Dynamic Block and External Message Callback

[VERIFIED] ([Dynamic Block docs](https://raw.githubusercontent.com/manychat/dynamic_block_docs/master/README.md))

- A Dynamic Block sends a request to your HTTPS server and sends the contact whatever the server returns in ManyChat's format: `{"version": "v2", "content": {"type": "instagram", "messages": [...], "actions": [...], "quick_replies": [...]}}`. `content.type` is `instagram`, `whatsapp` or `telegram`; leave it out for Messenger.
- Message types: `text`, `image`, `video`, `audio`, `file`, `cards` (per-channel support in 1.2).
- `external_message_callback` (`url`, `method`, `headers`, `payload`, `timeout` in seconds, default and maximum 1 day) asks ManyChat to send the contact's next text message to your server; `{{last_input_text}}` in the payload is replaced with what they wrote.
- The request body can include a "Full Contact Data" variable (fields in section 4).
- The same format is the body of the public API's `sendContent`.

## 4. Contact model

### 4.1 System fields

| Field (API name) | Meaning | Tag and source |
|---|---|---|
| `id`, `key`, `page_id` | Contact id, `user:<id>` key, the account's page id | [VERIFIED] ([Dynamic Block docs](https://raw.githubusercontent.com/manychat/dynamic_block_docs/master/README.md), "Full Contact Data") |
| `status` | `active` in the docs' example; `active` or `unsubscribed` per the Activepieces schema | [VERIFIED] / [REPORTED] |
| `first_name`, `last_name`, `name` | Names | [VERIFIED] |
| `gender`, `profile_pic`, `locale`, `language`, `timezone` | Profile data (timezone as `UTC-07`) | [VERIFIED] |
| `live_chat_url` | Link to this contact's conversation in ManyChat | [VERIFIED] |
| `last_input_text` | The last text the contact typed | [VERIFIED] |
| `last_growth_tool` | The last entry point that brought the contact in | [VERIFIED] |
| `subscribed`, `last_interaction`, `last_seen` | Timestamps | [VERIFIED] |
| `custom_fields` | The account's own fields and values | [VERIFIED] |
| `email`, `optin_email` | Email address and email opt-in | [REPORTED] ([Activepieces output schema](https://raw.githubusercontent.com/activepieces/activepieces/main/packages/pieces/community/manychat/src/lib/common/output-schemas.ts)) |
| `phone`, `optin_phone` | Phone number and SMS opt-in | [REPORTED] (same) |
| `whatsapp_phone`, `optin_whatsapp`, `whatsapp_username` | WhatsApp identity and opt-in | [REPORTED] (same) |
| `ig_username`, `ig_id` | Instagram identity | [REPORTED] (same) |
| `ig_last_interaction`, `ig_last_seen` | Instagram-specific timestamps | [REPORTED] (same) |
| `is_followup_enabled` | A follow-up flag; meaning not confirmed | [REPORTED] (same) |
| `tags` | List of `{id, name}` | [REPORTED] (same) |

System Fields as the builder names them [REPORTED] ([System Fields](https://help.manychat.com/hc/en-us/articles/14281292522652-System-Fields)). ManyChat splits them into general fields for all channels and channel-specific fields for Messenger, Instagram and WhatsApp; some hold system-level values that are not about one person.

| Group | Fields named in the extract |
|---|---|
| General | First name, Last name, Full name, Email, Phone, Last text input, Subscribed, Contact ID (the extract's list was introduced with "include", so there are more) |
| Instagram | Last interaction in Instagram, Last Seen in Instagram, Instagram username, Opted-in for Instagram, **Follows your Instagram account**, Verified on Instagram, Instagram page name, Follower count on Instagram |
| Messenger, WhatsApp | Exist as groups; field names not in the extract |

Two details that matter for our build:

- Instagram contacts have no time zone, so ManyChat defaults them to UTC+0. Anything scheduled "in the contact's time zone" therefore lands in UTC for Instagram-only contacts. [REPORTED] (same article)
- The extract describes "Follower count on Instagram" as the total followers "on the Instagram account connected to Manychat", which reads like the business's own count rather than the contact's. Which one it is was not confirmed. [UNSURE]

### 4.2 Custom fields, tags, segments

| Item | Detail | Tag and source |
|---|---|---|
| Custom User Field types | Text, Number, Date, Date Time, True/False | [VERIFIED] ([Dynamic Block docs](https://raw.githubusercontent.com/manychat/dynamic_block_docs/master/README.md)) |
| Types as the API names them | `text`, `number`, `date`, `datetime`, `boolean` can be created and set; an `array` type appears when reading fields | [REPORTED] ([Activepieces props](https://raw.githubusercontent.com/activepieces/activepieces/main/packages/pieces/community/manychat/src/lib/common/props.ts), [schema](https://raw.githubusercontent.com/activepieces/activepieces/main/packages/pieces/community/manychat/src/lib/common/output-schemas.ts)) |
| Field metadata | id, name (the API's `caption` on create), type, description | [REPORTED] ([create-custom-field source](https://raw.githubusercontent.com/activepieces/activepieces/main/packages/pieces/community/manychat/src/lib/actions/create-custom-field.ts)) |
| Tags | Named labels on a contact; add and remove from steps, the API and Dynamic Blocks; a tag must exist before it is applied from outside | [VERIFIED] |
| Custom Bot Fields (account-wide values) | Exist, and can be used in conditions | [REPORTED] ([System Fields](https://help.manychat.com/hc/en-us/articles/14281292522652-System-Fields)); types and API endpoints [UNSURE] |
| Variables | A "Variables" article exists: fields can be inserted into message text | [REPORTED] by title ([Variables](https://help.manychat.com/hc/en-us/articles/14281183702556-Variables)) |
| Segments and audience filters | Saved filters on the Contacts tab, built from the same conditions as the Condition block | [UNSURE]; the tab exists [REPORTED] ([Contacts tab](https://help.manychat.com/hc/en-us/articles/14281110746012-Contacts-tab-Overview)) |

### 4.3 Opt-in and identity rules

| Rule | Tag and source |
|---|---|
| A contact is `active` or `unsubscribed` for the account as a whole, with separate opt-in flags for email, SMS and WhatsApp | [REPORTED] ([Activepieces schema](https://raw.githubusercontent.com/activepieces/activepieces/main/packages/pieces/community/manychat/src/lib/common/output-schemas.ts)) |
| Creating a contact through the API needs at least one of phone, WhatsApp phone or email. Setting a phone needs `has_opt_in_sms`; SMS opt-in "yes" needs a `consent_phrase`; setting an email needs `has_opt_in_email`; a saved email cannot be removed | [REPORTED] ([create](https://raw.githubusercontent.com/activepieces/activepieces/main/packages/pieces/community/manychat/src/lib/actions/create-subscriber.ts), [update](https://raw.githubusercontent.com/activepieces/activepieces/main/packages/pieces/community/manychat/src/lib/actions/update-subscriber.ts)) |
| Typed "Start" and "Stop" style words drive opt-in and opt-out and are not counted as custom keywords | [REPORTED] ([Keywords trigger](https://help.manychat.com/hc/en-us/articles/14281211785884-How-to-use-Keywords-Trigger-in-Manychat)) |
| The same person on two channels may be merged into one contact when the phone or email matches | [REPORTED] ([Active Contacts](https://help.manychat.com/hc/en-us/articles/25800323349020-Active-Contacts)) |
| The "New contact" rule does not fire for someone who re-subscribes | [REPORTED] (2.5) |
| Legacy Free plan: 1,000 contacts in total, counting subscribed, unsubscribed and deleted ones | [REPORTED] ([Billing FAQ](https://help.manychat.com/hc/en-us/articles/14281409288604-Billing-FAQ)) |

## 5. Live chat and Inbox

All [REPORTED] from one search extract across [Manychat Inbox](https://help.manychat.com/hc/en-us/articles/14281070478748-Manychat-Inbox), [Conversations auto-assignment](https://help.manychat.com/hc/en-us/articles/14281072676764-Conversations-auto-assignment), [Team members groups](https://help.manychat.com/hc/en-us/articles/14281101610524-Team-members-groups) and [Manychat Mobile App](https://help.manychat.com/hc/en-us/articles/19858378137756-Manychat-Mobile-App), unless a row says otherwise.

| Feature | How it works |
|---|---|
| Conversation status | Open or Closed; a closed conversation can be reopened |
| Folders | All chats, Unassigned, Assigned to me, Reminders, and one folder per team |
| Assignment | By hand from the chat header, or by the Assign Conversation action in an automation. A conversation can go to one agent or to a group |
| Auto-assignment | Settings > Inbox > Auto-Assignment. Three modes: Off; Basic (spread evenly across available agents); Advanced (rule-based routing). Only team members with an Inbox seat can receive chats |
| Notes | A Note tab in the chat. An @-mention notifies that teammate. Notes also show in the contact's side panel |
| Pausing automation for a contact | The "Pause all automations" action (in a flow or a Rule) offers durations from 30 minutes up to forever. The contact still appears in the Inbox and agents can keep chatting. Source: [How to pause all automations](https://help.manychat.com/hc/en-us/articles/19957883687708-How-to-pause-all-automations) |
| Canned responses (saved replies) | Type `/` in the chat box to insert one |
| Reminders | A clock icon sets a reminder on a conversation. This is the nearest thing to "snooze"; no snooze feature was found |
| Mobile app | Chat, assign conversations, add notes, manage contact details, filter by Open or Closed. Team setup (seats, auto-assignment rules) is web only |

Plan-level facts:

| Item | Detail | Tag and source |
|---|---|---|
| Inbox seats | Free 1; Essential 1; Pro 2 (up to 3); Business 3 (up to 5, $25 per extra seat); Advanced 5 (up to 10) | [REPORTED] ([plan articles](https://help.manychat.com/hc/en-us/articles/25800347122716-Manychat-subscription-How-to-choose-the-right-one-for-you)) |
| Lead assignment and "advanced Inbox controls" | Start at the Business plan | [REPORTED] ([Business plan](https://help.manychat.com/hc/en-us/articles/25800254159900-Business-plan)) |
| Flow actions that touch the Inbox | Open conversation, close conversation, assign conversation, notify an admin | [REPORTED] (3.7) |
| Channels in the Inbox | ManyChat's Inbox page lists Instagram, Messenger, WhatsApp, Telegram and SMS | [REPORTED] ([Inbox page](https://inbox.manychat.com/)) |
| Mobile app subscriptions | Plans can be bought inside the phone app, with limits (no Wallet, so no WhatsApp or Email) | [REPORTED] ([Mobile Subscriptions](https://help.manychat.com/hc/en-us/articles/26788419978780-Mobile-Subscriptions)) |
| Team roles | A "User roles and team management" article exists; role names not read | [REPORTED] ([article](https://help.manychat.com/en/articles/17741890-user-roles-and-team-management)) |
| Human replies outside the 24-hour window | The Messenger `HUMAN_AGENT` message tag is accepted by the API | [REPORTED] ([send-content source](https://raw.githubusercontent.com/activepieces/activepieces/main/packages/pieces/community/manychat/src/lib/actions/send-content-to-user.ts)) |

Not confirmed [UNSURE]: whether automation pauses by itself when an agent replies (as I remember it) or only through the pause action; search and channel filters; the AI helper that rewrites a draft inside the Inbox; push notification settings.

## 6. Broadcasting and sequences

Coverage note: one search extract covered the messaging-window and broadcast rules below. Scheduling, throttling and sequence settings were not found.

### 6.1 Messaging windows as ManyChat states them

[REPORTED] ([Understanding messaging windows](https://help.manychat.com/hc/en-us/articles/23358636027932-Understanding-messaging-windows), [outside the 24-hour and 7-day windows](https://help.manychat.com/hc/en-us/articles/14281199732892-How-to-send-messages-outside-the-24-hour-and-7-day-windows-in-Messenger-and-Instagram))

| Window | Rule |
|---|---|
| 24-hour window | On Messenger, Instagram and WhatsApp it opens after a contact's last interaction with the bot or page. Inside it, manual and automated messages are both allowed. Automated messages outside it are "not allowed under Meta's messaging policy" |
| 7-day window | After the 24 hours, a message typed by a human agent is still allowed for up to 7 days. Automated messages are not |
| When someone becomes a reachable contact | After an automated first message (for example the private reply to a comment), the person is added as an opted-in contact, and the 24-hour window opens, only when they tap a button or quick reply or otherwise interact. If they do not, they are not added to the contact list and cannot be messaged again |
| Message tags | Messenger only: predefined non-promotional reasons that allow a send outside 24 hours. Never for promotional content. A broadcast that uses one must pick the tag when it is created |
| One-Time Notifications | A person opts in to one topic; one message may be sent later, once, about that topic |
| Messenger Lists and Instagram DM Lists | Opt-in lists that allow promotional sends outside 24 hours. Meta limit quoted by ManyChat: one message every 48 hours per notification token, so follow-up messages must be spaced by 48 hours |
| Utility Messages on Messenger | Pre-approved message templates for Messenger; can be sent through a broadcast to many contacts at once | 

The last row is from [Utility Messages on Messenger](https://help.manychat.com/hc/en-us/articles/25928347005596-Utility-Messages-on-Messenger), which I saw only as a one-line extract.

### 6.2 Broadcasts and sequences

| Confirmed item | Detail | Tag and source |
|---|---|---|
| Broadcasts | A message sent to many contacts at once. Audience is set in the broadcast's "Target Audience" section with conditions such as Tags and Custom User Fields | [REPORTED] ([Broadcasting](https://help.manychat.com/hc/en-us/articles/14281228205212-Broadcasting-in-Manychat-Connecting-with-your-audience-at-scale)) |
| Content type | The sender declares a broadcast non-promotional (order confirmations, appointment reminders, urgent notices) or promotional (marketing and sales). Promotional sends outside 24 hours need a Messenger or DM List or a One-Time Notification | [REPORTED] (same) |
| WhatsApp broadcasts | Available from Pro | [REPORTED] ([Pro plan](https://help.manychat.com/hc/en-us/articles/25800228332572-Pro-plan)) |
| Broadcasts count toward billing | A contact is "active" when messages are sent or received through automations, AI, Broadcasts or the Inbox | [REPORTED] ([pricing page](https://manychat.com/pricing)) |
| The 24-hour rule through the API | A send to someone outside the window is rejected with code 3011. Messenger alone accepts a message tag to go outside it: `ACCOUNT_UPDATE`, `CONFIRMED_EVENT_UPDATE`, `POST_PURCHASE_UPDATE`, `HUMAN_AGENT`, and legacy `BUSINESS_PRODUCTIVITY` | [REPORTED] ([send-content source](https://raw.githubusercontent.com/activepieces/activepieces/main/packages/pieces/community/manychat/src/lib/actions/send-content-to-user.ts), [client source](https://raw.githubusercontent.com/activepieces/activepieces/main/packages/pieces/community/manychat/src/lib/common/client.ts)) |
| Notification-style sends | The API has error codes for "no one-time notification token for this topic" (3021) and "a notification reason is required" (3031), so opt-in notification topics exist behind the API | [REPORTED] (client source above) |
| Opt-in lists on Instagram | An "Instagram DM Lists" block exists | [REPORTED] by name ([Live Comments trigger](https://help.manychat.com/hc/en-us/articles/14281275933724-Instagram-Live-Comments-Trigger)) |
| Sequences | Exist: contacts are subscribed by an action, and "subscribed to a sequence" is a Rules trigger | [REPORTED] (2.5, 3.7) |
| Throttle on API-started flows | 100 flow sends per person per hour | [REPORTED] (2.7) |

From memory, to confirm [UNSURE]: a broadcast can be sent now or scheduled, optionally in each contact's time zone; a sequence is an ordered list of messages each with its own delay and allowed sending hours; Meta also sells paid ways to reach people outside the window. Meta has changed its opt-in messaging products more than once (one-time notifications, recurring notifications, marketing messages, utility messages), so the rule that binds Campaign HQ has to come from Meta's own documentation, not from this file.

## 7. AI features

Coverage note: one search extract covered the feature list; the individual articles were not read, so settings and limits are missing.

| Feature | What it does | Tag and source |
|---|---|---|
| AI Replies | Answers people automatically from a "Knowledge library" the owner fills in; the owner can preview the AI's recommended responses. "Currently available only for the Instagram channel" | [REPORTED] ([AI Replies](https://help.manychat.com/hc/en-us/articles/23018283889180-Manychat-AI-Replies)) |
| AI Step | A step inserted into an automation where the AI holds the conversation, for example to qualify a lead or answer a complex question. Set up separately from AI Replies and does not use the Knowledge library | [REPORTED] ([AI Step](https://help.manychat.com/en/articles/17742168-manychat-ai-step), [community FAQ](https://community.manychat.com/general-q-a-43/manychat-faq-everything-you-need-to-get-started-in-2026-8982), [community thread](https://community.manychat.com/general-q-a-43/highly-confused-about-manychat-ai-8022)); fields [UNSURE] |
| AI Intention Recognition | A trigger that matches what the person means rather than exact keywords, "in all major languages (and all major typos)". Works on Instagram, Messenger, WhatsApp and Telegram | [REPORTED] ([Intention Recognition](https://help.manychat.com/en/articles/17742162-manychat-ai-intention-recognition)) |
| AI Text Improver | Rewrites a message draft for clarity and tone | [REPORTED] ([product update](https://community.manychat.com/product-updates/transform-your-marketing-strategy-with-manychat-ai-the-ultimate-pro-add-on-1554)) |
| AI Flow Builder assistant | Suggests a flow from a description of the business need | [REPORTED] ([Flow Builder assistant](https://help.manychat.com/hc/en-us/articles/14281200017948-Manychat-AI-Flow-Builder-assistant), same product update) |
| Umbrella pages | "Manychat AI" product page; "Power up your chat marketing with Manychat AI" | [REPORTED] ([product page](https://manychat.com/product/ai), [help article](https://help.manychat.com/en/articles/17742091-power-up-your-chat-marketing-with-manychat-ai)) |

Which plans include AI [REPORTED], and the sources conflict:

| Source | What it says |
|---|---|
| [Pro plan article](https://help.manychat.com/hc/en-us/articles/25800228332572-Pro-plan) and [pricing blog](https://manychat.com/blog/manychat-pricing-explained/) (new pricing) | "AI-powered automation isn't a separate add-on under our current pricing; it's built into the Pro plan." AI Replies are included at no extra cost. Free does not include AI |
| [AI product page](https://manychat.com/product/ai) and older community posts (legacy pricing) | "Manychat AI is available as an add-on to your Pro plan and costs $29/month" |

Reading the two together: AI was a $29 a month add-on on legacy Pro and is bundled into Pro and above for accounts on the March 2026 pricing. That reading is mine. [UNSURE] Messages sent by AI make a contact "active" for billing. [REPORTED] ([pricing page](https://manychat.com/pricing))

Not confirmed [UNSURE]: the AI Step's fields (as I remember it: a goal, instructions, the pieces of information to collect and save to fields, and exits for "done" and "could not finish"); whether AI Replies also answers comments or only DMs; any message or usage caps on AI.

## 8. Growth tools

| Tool | How it works | Tag and source |
|---|---|---|
| Quick Automation: Auto-DM links from comments | Guided setup of the comment trigger: pick a specific post, any post or the next post, set the words, write the DM with the link | [REPORTED] ([article](https://help.manychat.com/hc/en-us/articles/16654065283100-Quick-Automation-Auto-DM-links-from-comments)) |
| Quick Automation: Generate leads with stories | Guided setup of the Story reply trigger with words or reactions | [REPORTED] ([article](https://help.manychat.com/hc/en-us/articles/17988327505180-Quick-Automation-Generate-leads-with-stories)) |
| Quick Automation: Grow followers from comments | Exists; by its name, a comment-to-DM flow that asks for a follow | [REPORTED] by title ([article](https://help.manychat.com/hc/en-us/articles/20310878273692-Quick-Automation-Grow-followers-from-comments)); mechanics [UNSURE] |
| Follow to DM: Say hi to new followers (beta) | See 2.1 | [REPORTED] |
| Share to DM | Reward people who share a post to their story; see 2.1 | [REPORTED] ([product update](https://community.manychat.com/product-updates/reward-followers-for-sharing-your-posts-to-their-stories-7643)) |
| Instagram referral link | `ig.me` link with optional payload; see 2.1 | [REPORTED] |
| Instagram and Facebook ads | Click-to-message ads start a chosen automation; see 2.1 and 2.2 | [REPORTED] |
| Conversation Starters, Main Menu | See 2.1 | [REPORTED] |
| Messenger referral link and QR code | See 2.2 | [REPORTED] |
| Facebook comment-to-Messenger | See 2.2 | [REPORTED] |
| "Lead capture tools" | Named as an Essential-plan feature; contents not listed in what I saw | [REPORTED] ([Essential plan](https://help.manychat.com/hc/en-us/articles/25800276116508-Essential-plan)) |
| Manychat Pixel | Website script that logs conversion events back to a contact | [REPORTED] (2.5) |
| Website widgets, landing page, QR codes for other channels, link-in-bio page | As I remember the older product | [UNSURE] |

## 9. Analytics and Insights

Not researched before the search budget ran out. Confirmed only: an "Activity" tab exists where the owner can check whether an automation fired ([Follow to DM](https://help.manychat.com/hc/en-us/articles/23096654243740-Follow-to-DM-on-Instagram-Say-Hi-to-New-Followers-BETA)); conversion events can be logged from a website through the Manychat Pixel and sent to Meta through the Conversions API ([Rules](https://help.manychat.com/hc/en-us/articles/14281170185628-How-to-set-custom-rules-with-Triggers-Conditions-and-Actions), [CAPI](https://help.manychat.com/hc/en-us/articles/14580897414300-Conversions-API-CAPI-integration)); the billing meter is Active Contacts per month. [REPORTED]

From memory, to confirm [UNSURE]: each message step shows Sent, Delivered, Opened (read) and Clicked with percentages; each button shows its clicks; each automation shows runs and click-through rate; a dashboard charts new, unsubscribed and net contacts over time; an Insights area on paid plans reports on automations, conversion events and their value. The exact metric names must be read from the product before our dashboard copies them.

What Campaign HQ should record regardless (my recommendation, not a ManyChat fact): per step sent and clicked, plus delivered and seen wherever Meta's webhooks report them (to be confirmed in the Meta API research); per trigger runs and unique people; per flow completion and drop-off by step; contacts gained by entry point; opt-outs; and active contacts per calendar month, so the owner can compare against what ManyChat would have charged.

## 10. Templates, integrations and API

### 10.1 Templates

Only partly found; no official category list turned up.

| Item | Detail | Tag and source |
|---|---|---|
| Instagram template set | A 2024 product update describes 20 revamped Instagram templates covering DMs, comments, Lives and Stories, available in English, Spanish and Portuguese | [REPORTED] ([2024 in review](https://community.manychat.com/product-updates/2024-in-review-top-manychat-product-updates-4481)) |
| Templates named on ManyChat's blog | A giveaway template, a "send offers during a Live" template, a "grow your email list" template | [REPORTED] (one search extract over ManyChat blog posts, among them [Instagram Live automation](https://manychat.com/blog/using-dm-automation-with-instagram-live/)) |
| Sharing | A template is shared as a link of the form `app.manychat.com/template/<id>/review` | [REPORTED] (seen as a search result URL only) |
| Quick Automations | ManyChat's own shortlist of the most common uses (section 8): send a link to people who comment, collect leads from story replies, grow followers from comments, greet new followers | [REPORTED] |
| Gallery categories | From memory: filtered by channel and by goal (lead capture, giveaways, common questions, booking, selling). Read the gallery before designing ours | [UNSURE] |

### 10.2 Integrations

| Integration | What is confirmed | Tag and source |
|---|---|---|
| Google Sheets | "Google Sheets sync" from the Essential plan | [REPORTED] ([Essential plan](https://help.manychat.com/hc/en-us/articles/25800276116508-Essential-plan)) |
| Zapier | A Zapier Integration article exists; a Zapier action "Send Dynamic Message to User" is named in ManyChat's docs | [REPORTED] ([article](https://help.manychat.com/hc/en-us/articles/14281281340188-Zapier-Integration)), [VERIFIED] for the action name ([Dynamic Block docs](https://raw.githubusercontent.com/manychat/dynamic_block_docs/master/README.md)) |
| Meta Conversions API (CAPI) and Manychat Pixel | Article exists | [REPORTED] ([CAPI](https://help.manychat.com/hc/en-us/articles/14580897414300-Conversions-API-CAPI-integration)) |
| Stripe and PayPal | Needed for the `buy` button | [VERIFIED] ([Dynamic Block docs](https://raw.githubusercontent.com/manychat/dynamic_block_docs/master/README.md)) |
| Twilio | Carries SMS | [REPORTED] ([Keywords trigger](https://help.manychat.com/hc/en-us/articles/14281211785884-How-to-use-Keywords-Trigger-in-Manychat)) |
| "Email, SMS, CRM, or commerce tools" | Named as reasons to move from Essential to Pro | [REPORTED] ([Essential plan](https://help.manychat.com/hc/en-us/articles/25800276116508-Essential-plan)) |
| Integrations catalogue | ManyChat has an Integrations page; the one entry I saw described is Klaviyo (syncs customer data and conversations for email and SMS marketing) | [REPORTED] ([Integrations](https://manychat.com/integrations)) |
| Kit (formerly ConvertKit) | Actions: Add Contact to Sequence, Add Tag, Get the Contact's data | [REPORTED] ([Kit integration](https://help.manychat.com/hc/en-us/articles/14281282083100-Kit-integration)) |
| App marketplace | Third-party apps are listed at `apps.manychat.com`, for example Botsheets (manage bot content from Google Sheets) | [REPORTED] ([Botsheets listing](https://apps.manychat.com/botsheets)) |
| Dev Program | A "Dev Program - Quick Start" article exists | [REPORTED] ([article](https://help.manychat.com/en/articles/17742143-dev-program-quick-start)) |
| Third-party connectors | Activepieces and Pipedream both ship ManyChat connectors built on the public API | [VERIFIED] that they exist (sources linked above) |
| Make External Request | A built-in action that calls any HTTP endpoint (3.7) | [REPORTED] ([Actions](https://help.manychat.com/hc/en-us/articles/17636378650268-Actions)); its fields (method, headers, body, response mapping) [UNSURE] |
| Make, HubSpot, Mailchimp, ActiveCampaign, Shopify, OpenAI | As I remember the product; the current catalogue was not read | [UNSURE] |

### 10.3 Public API

Base URL `https://api.manychat.com/fb`, header `Authorization: Bearer <token>`. The token is generated under Settings > API ("Generate your token"), looks like `<page_id>:<hash>`, and generating a new one revokes the old. [REPORTED] ([Activepieces auth source](https://raw.githubusercontent.com/activepieces/activepieces/main/packages/pieces/community/manychat/src/lib/auth.ts), [Pipedream app source](https://raw.githubusercontent.com/PipedreamHQ/pipedream/master/components/manychat/manychat.app.mjs)). Plan gate: the Activepieces text says the API "needs a Pro plan" (legacy wording); ManyChat's new plan articles list "API access" under Advanced. [REPORTED] ([Advanced plan](https://help.manychat.com/hc/en-us/articles/25800308984988-Advanced-plan)). Which is true for which account is an open question.

Endpoints seen in working third-party code this session [REPORTED]:

| Method and path | Purpose | Body or query |
|---|---|---|
| `GET /page/getInfo` | Account info (`id`, `name`, `category`, `avatar_link`, `username`, `about`, `description`, `is_pro`, `timezone`) | none |
| `GET /page/getTags` | List tags | none |
| `POST /page/createTag` | Create a tag | `name` |
| `GET /page/getCustomFields` | List custom fields | none |
| `POST /page/createCustomField` | Create a custom field | `caption`, `type`, `description` |
| `GET /page/getFlows` | List flows (`ns`, `name`, `folder_id`) and folders (`id`, `name`, `parent_id`) | none |
| `GET /subscriber/getInfo` | One contact | `subscriber_id` |
| `GET /subscriber/findByName` | Search by full name, at most 100 matches, no paging | `name` |
| `GET /subscriber/findByCustomField` | Search by a text or number field value, at most 100 matches | `field_id`, `field_value` |
| `GET /subscriber/findBySystemField` | Find by email (not case-sensitive) or exact phone | `email` or `phone` |
| `POST /subscriber/createSubscriber` | Create a contact | `first_name`, `last_name`, `phone`, `whatsapp_phone`, `email`, `gender`, `has_opt_in_sms`, `has_opt_in_email`, `consent_phrase` |
| `POST /subscriber/updateSubscriber` | Update system fields | `subscriber_id` plus the same fields |
| `POST /subscriber/addTag`, `POST /subscriber/removeTag` | Tag or untag | `subscriber_id`, `tag_id` |
| `POST /subscriber/setCustomField` | Set one field | `subscriber_id`, `field_id`, `field_value` |
| `POST /sending/sendContent` | Send one message in the Dynamic Block format | `subscriber_id`, `data: {version: "v2", content: {...}}`, optional `message_tag` |
| `POST /sending/sendFlow` | Start a published flow for a contact | `subscriber_id`, `flow_ns` |

Error codes handled by that code [REPORTED] ([client source](https://raw.githubusercontent.com/activepieces/activepieces/main/packages/pieces/community/manychat/src/lib/common/client.ts)): 3011 outside the 24-hour window; 3021 no one-time notification token for the topic; 3031 a notification reason is required; 304x the channel cannot deliver (disconnected or opted out); 2011 and 2012 contact not found for a user reference; HTTP 401 bad or regenerated key; HTTP 429 rate limit (per account). Numeric rate limits were not confirmed.

From memory, to confirm against ManyChat's official API reference (as I remember it, a Swagger page on `api.manychat.com`; not opened this session) [UNSURE]: by-name variants (`addTagByName`, `removeTagByName`, `setCustomFieldByName`), a bulk `setCustomFields`, `removeTag` at page level, bot-field endpoints (`getBotFields`, `createBotField`, `setBotField`), `getGrowthTools`, `getOtnTopics`, `sendContentByUserRef`, `getInfoByUserRef` and `verifyBySignedRequest`.

## 11. Pricing

### 11.1 Current plans (accounts created on or after March 2, 2026)

All [REPORTED] from ManyChat's help center plan articles: [Free](https://help.manychat.com/hc/en-us/articles/25800197498652-Free-plan), [Essential](https://help.manychat.com/hc/en-us/articles/25800276116508-Essential-plan), [Pro](https://help.manychat.com/hc/en-us/articles/25800228332572-Pro-plan), [Business](https://help.manychat.com/hc/en-us/articles/25800254159900-Business-plan), [Advanced](https://help.manychat.com/hc/en-us/articles/25800308984988-Advanced-plan), the [plan guide](https://help.manychat.com/hc/en-us/articles/25800347122716-Manychat-subscription-How-to-choose-the-right-one-for-you) and the [pricing page](https://manychat.com/pricing). Prices are US dollars; ManyChat says plan availability may vary by region.

| | Free | Essential | Pro | Business | Advanced |
|---|---|---|---|---|---|
| Price, billed monthly | $0 | $17 / month | $39 / month | $99 / month | $199 / month |
| Price, billed annually | $0 | $14 / month | $29 / month | $69 / month | $139 / month |
| Active Contacts included per month | 25 | 250 | 2,500 | 7,500 | 25,000 |
| Each extra Active Contact (monthly billing) | none listed | $0.10 | $0.05 | $0.025 | $0.004, "decreasing with higher usage" (one article says "custom") |
| Each extra Active Contact (annual billing) | none listed | $0.08 (one table: $0.082) | $0.038 | $0.018 | $0.0028 |
| Users | 1 | 2 | 3 | 5 | 10 |
| Inbox seats included (maximum) | 1 | 1 | 2 (3) | 3 (5; $25 per extra seat) | 5 (10) |
| Channels | Up to 2 of Instagram, TikTok, Messenger, Telegram | Up to 2 of the same four | Up to 3 of all seven | Unlimited, all seven | Unlimited, all seven |
| Live automations | Up to 4 at once | Unlimited | Unlimited | Unlimited | Unlimited |
| Headline features | Basic automations (comment replies, story replies, DM replies) | Lead capture tools, tagging, Google Sheets sync | AI-powered automation, WhatsApp, SMS, Email, integrations | Lead assignment, advanced Inbox controls, priority ticket support | API access, largest limits, priority ticket support |
| Free trial | n/a | 14 days | 14 days | None | Not stated |

How billing works [REPORTED] ([Active Contacts](https://help.manychat.com/hc/en-us/articles/25800323349020-Active-Contacts)):

- An Active Contact is someone who interacted with the account through ManyChat during the current billing month: messages sent or received through automations, AI, broadcasts or the Inbox. One person counts once however many messages. The count resets each cycle. Inactive contacts stay in the list for free. Imported contacts count only once they engage.
- Active Contacts are calculated monthly even on annual plans, and extra contacts are billed monthly.
- Past the limit, the Active Contacts article says automations keep running and the extra contacts are billed. The Mobile Subscriptions article says automations stop for new contacts above the limit. These conflict; the second probably describes plans bought inside the phone app (my inference, not ManyChat's statement). [UNSURE]
- Older accounts are being moved to the new model country by country, with an email when an account becomes eligible.

### 11.2 Legacy plans (accounts created before March 2, 2026 and not yet moved)

| Item | Value | Tag and source |
|---|---|---|
| Free | Up to 1,000 contacts (counting subscribed, unsubscribed and deleted), 3 custom keyword triggers, 1 team member | [REPORTED] ([Billing FAQ](https://help.manychat.com/hc/en-us/articles/14281409288604-Billing-FAQ)) |
| Pro | Priced by contact count: from $15 a month for up to 500 contacts, $25 up to 2,500, $45 up to 5,000, $65 up to 10,000, and upward | [REPORTED] (search extract mixing ManyChat's blog and third-party pages: [ManyChat blog](https://manychat.com/blog/manychat-pricing-explained/), [third-party summary](https://chatarmin.com/en/blog/manychat-pricing.md)) |
| Premium / "Elite" | Custom price through sales, with a dedicated success manager | [REPORTED], third-party only |
| AI add-on, extra Inbox seats | Existed as paid extras on Pro as I remember it | [UNSURE] |

### 11.3 Add-ons and per-message costs

| Item | Value | Tag and source |
|---|---|---|
| Extra Inbox seat on Business | $25 each | [REPORTED] ([Business plan](https://help.manychat.com/hc/en-us/articles/25800254159900-Business-plan)) |
| WhatsApp, SMS and Email usage | Paid from a prepaid Manychat Wallet on top of the plan; unit prices not found this session | [REPORTED] that the Wallet is required ([Mobile Subscriptions](https://help.manychat.com/hc/en-us/articles/26788419978780-Mobile-Subscriptions)); prices [UNSURE] |
| AI | Included in Pro and above in the new model | [REPORTED] |

### 11.4 What this means for Campaign HQ's budget argument

A campaign that talks to 5,000 different people in a month would sit on Business at $99 a month billed monthly (7,500 included). A viral reel that brings 20,000 commenters in one month would cost Pro $39 plus 17,500 extra contacts at $0.05, about $914 for that month, or Advanced at $199. These are my arithmetic on the reported prices, not ManyChat quotes. As far as I know Meta charges no per-message fee for Instagram and Messenger replies inside the 24-hour window, so the same traffic through our own tool would cost hosting only; that point was not checked this session and belongs to the Meta API research. [UNSURE]

## 12. Proposed flow graph vocabulary for Campaign HQ

This is a design proposal, not a description of ManyChat's internal format (which is not public). It covers the two Meta channels and every confirmed ManyChat trigger and step that a campaign would use. Names are suggestions.

### 12.1 Flow envelope

```json
{
  "id": "flow_01",
  "name": "Reel comment: volunteer link",
  "channel": "instagram",
  "status": "draft",
  "triggers": [],
  "entry": "n1",
  "nodes": {},
  "version": 3
}
```

`channel` is `instagram` or `messenger`. `status` is `draft`, `live` or `paused`. Keep every published version so a flow tied to a running ad can be frozen the way ManyChat freezes it.

### 12.2 Trigger types

| `type` | Fields | Maps to (ManyChat) |
|---|---|---|
| `dm_keyword` | `match`: `is`, `contains`, `whole_word`, `begins_with`; `keywords[]` (up to 10); `priority` (integer, lower runs first) | User sends a message |
| `dm_intent` (optional, AI) | `description` of what the person wants, in plain words; `examples[]` | AI Intention Recognition |
| `comment` | `scope`: `specific`, `all`, `next`; `media_ids[]`; `match`: `any` or `include`; `keywords[]`; `exclude_keywords[]`; `public_replies[]` (one picked at random); `first_comment_only` (always true on Instagram) | User comments on your Post or Reel; Facebook Comments |
| `live_comment` | `match`: `any`, `is`, `contains`, `whole_word`, `begins_with`; `keywords[]` | User comments on your Live |
| `story_reply` | `scope`: `all` or `specific`; `story_id`; `match`: `any` or `include`; `keywords[]` (words or emoji); `delay_seconds` (0 to 600); `react_heart` | Story Reply |
| `story_mention` | `frequency`: `every` or `once_per_24h`; `delay_seconds`; `react_heart` | Story Mention Reply |
| `story_share` | `scope`: `specific`, `all`, `next`; `media_ids[]`; `delay_seconds`: 0, 30, 60, 300 or 600 | Share to DM |
| `ref_link` | `ref` (slug); `payload_field` (custom field that receives the text after `--`) | Referral link (`ig.me`, `m.me`), QR code |
| `ad_click` | `ad_ids[]` or `ref`; `locked_while_ad_live` | Instagram and Facebook Ads triggers |
| `new_follower` | `delay_seconds`; behind a feature flag, because Meta decides eligibility | Follow to DM (beta) |
| `get_started` | none (Messenger only) | Welcome Message |
| `conversation_starter` | `question` (up to 4 per account) | Conversation Starters |
| `menu_item` | `title`; `position` (up to 20) | Main Menu |
| `default_reply` | `frequency`: `every` or `once_per_24h`; `dm_only` (ignore story replies); `mode`: `flow` or `ai_answer` (answer from a knowledge library the team writes) | Default Reply; AI Replies |
| `contact_event` | `event`: `tag_added`, `tag_removed`, `field_changed`, `contact_created`, `sequence_subscribed`, `sequence_unsubscribed`; `tag_id` or `field_id`; `conditions[]`; minimum 30 seconds between runs per contact | Rules |
| `date_time` | `field_id` or fixed `at`; `repeat_yearly`; evaluated in the contact's time zone, falling back to the account's (ManyChat falls back to UTC+0 for Instagram contacts, who have no time zone) | Rules: Date/Time based |
| `conversion_event` | `event_name` | Rules: Log conversion event |
| `api` | none; started by our own API or by a team member from the inbox | sendFlow |
| `donation` | `ref_code` pattern, minimum amount (ours only, from the ActBlue mirror; not a ManyChat feature) | none |

Trigger resolution order, taken from ManyChat's documented behaviour: a trigger for a specific post beats one for all posts; among equal triggers the oldest wins; keyword triggers are checked in list order; Conversation Starters beat referral links; Default Reply runs only when nothing else matched.

### 12.3 Node types

| `type` | Fields | Exits |
|---|---|---|
| `message` | `blocks[]`; `quick_replies[]` (`title`, `next`); `send_as`: `reply`, `private_reply` (first message after a comment, Live comment or share; one block only), or `tagged` with `message_tag` (Messenger only) | `next`, plus one per button and quick reply |
| `input` | `prompt`; `reply_type`: `text`, `number`, `email`, `phone`, `url`, `date`, `image`, `file`, `location` (ManyChat's nine) plus our own `choice` with `choices[]`; `save_to_field` (email and phone save to the contact's own email and phone, with consent recorded); `retries`; `retry_text`; `skip_label`; `timeout_seconds` | `answered`, `skipped`, `timeout`, `invalid` |
| `condition` | `branches[]` of `{match: all or any, rules: [{subject, op, value}]}` | one per branch, plus `else` |
| `randomizer` | `variants[]` of `{weight, next}`; `sticky` (same person, same path) | one per variant |
| `delay` | `mode`: `duration`, `until`, `window`; `seconds`; `until`; `window` (`days[]`, `from`, `to`, `tz`) | `next` |
| `action` | `actions[]`: `add_tag`, `remove_tag`, `set_field` (`field_id`, `value`), `clear_field`, `subscribe_sequence`, `unsubscribe_sequence`, `open_conversation`, `close_conversation`, `assign_conversation` (`user_id` or `group_id`), `notify_team` (`text`, `users[]`), `pause_automations` (`minutes`, or forever), `log_event` (`name`, `value`), `opt_out`, `http_request` (`method`, `url`, `headers`, `body`, `map[]` of response path to field) | `next` |
| `follow_gate` | `prompt`; `confirm_label`; shorthand for "ask for a follow, wait for the tap, then branch on the `follows_account` field". ManyChat exposes that field; confirm with the Meta API research how and when it can be read | `following`, `not_following` |
| `ai` | `goal`; `instructions`; `collect[]` of `{field_id, description}`; `max_turns`; `handoff_on_fail` | `done`, `failed` |
| `start_flow` | `flow_id` | none |
| `note` | `text`; ignored at run time | none |

Message `blocks[]`:

| Block `type` | Fields | Limits to enforce (Instagram) |
|---|---|---|
| `text` | `text`; `buttons[]` | 1,000 characters without buttons, 640 with; up to 3 buttons |
| `image` | `asset_id` or `url` | none confirmed |
| `card` | `title`; `subtitle`; `image`; `default_url`; `buttons[]` | up to 3 buttons |
| `gallery` | `cards[]`; `image_shape`: `horizontal` or `square` | up to 10 cards (ManyChat's limit) |
| `typing` | `seconds` | not allowed in a private reply to a Live comment |
| `audio`, `video`, `file` | `asset_id` or `url` | Messenger only; up to 25 MB |

Button: `{title, kind: next | url | start_flow | call, target, on_click: actions[]}`. `call` is Messenger only.

Rule subjects for `condition`: `tag`, `field:<id>`, `system:<name>` (name, gender, locale, timezone, subscribed, last interaction, opt-ins), `sequence`, `follows_account`, `within_24h_window`, `time_now`. Operators: `is`, `is_not`, `contains`, `not_contains`, `begins_with`, `gt`, `lt`, `before`, `after`, `is_set`, `is_not_set`.

Text placeholders: `{{first_name}}`, `{{last_name}}`, `{{field:<id>}}`, `{{last_input_text}}`, each with a fallback (`{{first_name|there}}`). Block personalization in the first message of an ad-triggered flow, as Meta rejects it there.

### 12.4 Run-time rules the engine must enforce

1. Before every send, check the person's messaging window. Outside 24 hours: stop, or queue until they write again. ManyChat's own API refuses the send (code 3011).
2. A flow started by `comment`, `live_comment` or `story_share` must begin with one `message` node marked `private_reply` holding a single block. That first message should carry a button or quick reply: by ManyChat's account, the person becomes a reachable contact and the 24-hour window opens only when they tap it or write back (6.1). Until then the engine must not send a second message.
3. Per person per post, `comment` fires once. Per person per flow, `story_share` fires once. `new_follower` fires once per follower.
4. A flow referenced by a live ad is read-only until the ad is paused.
5. Each node records sent, delivered, seen and clicked counts, and each trigger records runs, so the analytics screens need no second pipeline.
6. A team member's reply in the inbox pauses automation for that contact for a set time.

## Reading list (articles found but not read in full)

Found by search; opening them directly needs `help.manychat.com` allowed in the session's network settings.

- Plans: [Free](https://help.manychat.com/hc/en-us/articles/25800197498652-Free-plan), [Essential](https://help.manychat.com/hc/en-us/articles/25800276116508-Essential-plan), [Pro](https://help.manychat.com/hc/en-us/articles/25800228332572-Pro-plan), [Business](https://help.manychat.com/hc/en-us/articles/25800254159900-Business-plan), [Advanced](https://help.manychat.com/hc/en-us/articles/25800308984988-Advanced-plan), [Active Contacts](https://help.manychat.com/hc/en-us/articles/25800323349020-Active-Contacts), [Billing FAQ](https://help.manychat.com/hc/en-us/articles/14281409288604-Billing-FAQ), [Mobile Subscriptions](https://help.manychat.com/hc/en-us/articles/26788419978780-Mobile-Subscriptions)
- Instagram: [section index](https://help.manychat.com/hc/en-us/sections/13556929073308-Instagram), [connect Instagram](https://help.manychat.com/hc/en-us/articles/14281290924444-How-to-connect-Instagram-to-Manychat), [troubleshooting](https://help.manychat.com/hc/en-us/articles/14281308423452-Instagram-automation-troubleshooting)
- Builder: [build an automation](https://help.manychat.com/hc/en-us/articles/14281166306332-How-to-build-a-Manychat-automation), [Automation tab](https://help.manychat.com/en/articles/17741978-automation-tab-overview), [Content Block types](https://help.manychat.com/hc/en-us/articles/14281196200604-Content-Block-types), [Actions](https://help.manychat.com/hc/en-us/articles/17636378650268-Actions), [pause all automations](https://help.manychat.com/hc/en-us/articles/19957883687708-How-to-pause-all-automations), [start another automation](https://help.manychat.com/en/articles/17742080-start-another-automation), [Buttons](https://help.manychat.com/hc/en-us/articles/14281157003292-Buttons), [Quick Reply Buttons](https://help.manychat.com/en/articles/17742023-quick-reply-buttons), [Condition Block](https://help.manychat.com/en/articles/17741964-condition-block), [Smart Delay](https://help.manychat.com/hc/en-us/articles/14281197046812-Smart-Delay), [replace an automation](https://help.manychat.com/hc/en-us/articles/14281169140124-How-to-replace-an-automation)
- Data: [System Fields](https://help.manychat.com/hc/en-us/articles/14281292522652-System-Fields), [Data Collection Block](https://help.manychat.com/hc/en-us/articles/18362925739932-Data-Collection-Block), [Data Collection block and Custom User Fields](https://help.manychat.com/hc/en-us/articles/14281167138588-Data-Collection-block-and-Custom-User-Fields), [Variables](https://help.manychat.com/hc/en-us/articles/14281183702556-Variables), [Contacts tab](https://help.manychat.com/hc/en-us/articles/14281110746012-Contacts-tab-Overview)
- AI: [overview](https://help.manychat.com/en/articles/17742091-power-up-your-chat-marketing-with-manychat-ai), [AI Replies](https://help.manychat.com/hc/en-us/articles/23018283889180-Manychat-AI-Replies), [AI Step](https://help.manychat.com/en/articles/17742168-manychat-ai-step), [Intention Recognition](https://help.manychat.com/en/articles/17742162-manychat-ai-intention-recognition), [Flow Builder assistant](https://help.manychat.com/hc/en-us/articles/14281200017948-Manychat-AI-Flow-Builder-assistant), [product page](https://manychat.com/product/ai)
- Inbox and team: [Manychat Inbox](https://help.manychat.com/hc/en-us/articles/14281070478748-Manychat-Inbox), [Conversations auto-assignment](https://help.manychat.com/hc/en-us/articles/14281072676764-Conversations-auto-assignment), [Team members groups](https://help.manychat.com/hc/en-us/articles/14281101610524-Team-members-groups), [User roles](https://help.manychat.com/en/articles/17741890-user-roles-and-team-management), [Mobile App](https://help.manychat.com/hc/en-us/articles/19858378137756-Manychat-Mobile-App)
- Messaging rules: [Understanding messaging windows](https://help.manychat.com/hc/en-us/articles/23358636027932-Understanding-messaging-windows), [outside the 24-hour and 7-day windows](https://help.manychat.com/hc/en-us/articles/14281199732892-How-to-send-messages-outside-the-24-hour-and-7-day-windows-in-Messenger-and-Instagram), [Utility Messages on Messenger](https://help.manychat.com/hc/en-us/articles/25928347005596-Utility-Messages-on-Messenger), [Broadcasting](https://help.manychat.com/hc/en-us/articles/14281228205212-Broadcasting-in-Manychat-Connecting-with-your-audience-at-scale), [Sending emails](https://help.manychat.com/hc/en-us/articles/14281215436188-Sending-emails-through-Manychat)
- Developers and integrations: [Dev Program Quick Start](https://help.manychat.com/en/articles/17742143-dev-program-quick-start), [Response Reference for Instagram, WhatsApp and Telegram](https://help.manychat.com/hc/en-us/articles/26673580447900-Response-Reference-for-Instagram-WhatsApp-and-Telegram-Automation) (the help-center copy of the Dynamic Block reference), [Zapier Integration](https://help.manychat.com/hc/en-us/articles/14281281340188-Zapier-Integration), [Kit integration](https://help.manychat.com/hc/en-us/articles/14281282083100-Kit-integration), [CAPI integration](https://help.manychat.com/hc/en-us/articles/14580897414300-Conversions-API-CAPI-integration)

## Open questions

1. **Flow Builder block fields.** The exact fields and limits of User Input, Condition, Randomizer, Smart Delay and AI Step, and the full Actions list (the Automation, Ads Optimization and Integrations categories). Read: [Actions](https://help.manychat.com/hc/en-us/articles/17636378650268-Actions), [Condition Block](https://help.manychat.com/en/articles/17741964-condition-block), [Smart Delay](https://help.manychat.com/hc/en-us/articles/14281197046812-Smart-Delay), [AI Step](https://help.manychat.com/en/articles/17742168-manychat-ai-step), [Buttons](https://help.manychat.com/hc/en-us/articles/14281157003292-Buttons), [Quick Reply Buttons](https://help.manychat.com/en/articles/17742023-quick-reply-buttons).
2. **Follower check.** Does ManyChat offer a "follows your account" condition or an "ask to follow" step, and which Meta API field does it read? Read: [Grow followers from comments](https://help.manychat.com/hc/en-us/articles/20310878273692-Quick-Automation-Grow-followers-from-comments).
3. **Broadcast details.** The window rules are in 6.1. Still missing: how a person joins an Instagram DM List and how often a list may be messaged, whether One-Time Notifications still exist on Meta's side, what Utility Messages allow, and how ManyChat schedules and throttles a broadcast. Read: [Broadcasting](https://help.manychat.com/hc/en-us/articles/14281228205212-Broadcasting-in-Manychat-Connecting-with-your-audience-at-scale), [outside the windows](https://help.manychat.com/hc/en-us/articles/14281199732892-How-to-send-messages-outside-the-24-hour-and-7-day-windows-in-Messenger-and-Instagram), [Utility Messages](https://help.manychat.com/hc/en-us/articles/25928347005596-Utility-Messages-on-Messenger). The governing rule is Meta's, so it must be checked against Meta's documentation as well.
4. **Inbox details.** The feature list is in section 5. Still missing: the conditions available in Advanced auto-assignment, the role names and what each role may do, and whether an agent's reply pauses automation by itself. Read: [Conversations auto-assignment](https://help.manychat.com/hc/en-us/articles/14281072676764-Conversations-auto-assignment), [User roles](https://help.manychat.com/en/articles/17741890-user-roles-and-team-management).
5. **AI settings and plans.** The feature list is in section 7. Still missing: the AI Step's fields and limits, whether AI Replies answers comments as well as DMs, usage caps, and a clean statement of which plan includes which AI feature (the AI product page still shows the legacy $29 add-on). Read: [Manychat AI overview](https://help.manychat.com/en/articles/17742091-power-up-your-chat-marketing-with-manychat-ai), [AI Replies](https://help.manychat.com/hc/en-us/articles/23018283889180-Manychat-AI-Replies), [AI Step](https://help.manychat.com/en/articles/17742168-manychat-ai-step).
6. **Analytics names.** Every dashboard and metric name in Insights and on flow steps. Not found.
7. **Templates and block limits.** The gallery's categories and most used templates were not found. The [Content Block types](https://help.manychat.com/hc/en-us/articles/14281196200604-Content-Block-types) article, found late, is the place to read the per-channel block list and the remaining limits (button and quick-reply title lengths, quick replies per message).
8. **API access by plan.** Is the public API really Advanced-only for new accounts, while legacy Pro accounts keep it? And what are the numeric rate limits? ManyChat's official API reference could not be opened from this session.
9. **Overage on Free.** What happens at contact 26 on the Free plan: do automations stop, or is there a charge?
10. **Per-message prices** for WhatsApp, SMS and Email through the Manychat Wallet. Not needed for our build, only for the cost comparison.
11. **Instagram Welcome Message and Story-reply labels.** The exact builder labels for the Instagram DM keyword trigger and the Story reply trigger, and whether a Welcome Message exists on Instagram.
12. **Meta's side of every limit in the bottom line.** Each "Instagram API limit" that ManyChat cites (first comment only, once per share, one follow message per week, mobile-only referral links) should be matched to Meta's own documentation by whoever owns the Meta API research.
