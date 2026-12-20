# Meta messaging APIs (Messenger and Instagram): developer reference

Research file for Campaign HQ, pillar 2 (the built-in alternative to ManyChat). The Rust channel adapter is meant to be coded from this file.
Written 2026-12-20.

## Read this first: what could and could not be checked

**I could not open Meta's documentation.** `developers.facebook.com` is outside this session's allowed network (the page reader answered `ENOTFOUND`), and the Wayback Machine is blocked too. So I could not copy request and response examples from the live docs, which is what the task asked for. Before anyone codes against an [UNSURE] item below, `developers.facebook.com` has to be allowed in the session's network settings and the item re-read. Section 15 lists what to re-read first.

What I could do instead:

1. **Read Meta's own machine-readable API spec and SDK on GitHub** (`facebook/facebook-business-sdk-codegen`, spec version `v27.0`, and `facebook/facebook-python-business-sdk`). Endpoint names, parameter names and enum values tagged [VERIFIED] come from there.
2. **Read Meta's own sample apps** (`fbsamples/original-coast-clothing`, `fbsamples/original-coast-clothing-ig`, `fbsamples/graph-api-webhooks-samples`). They are old (Graph API v11.0) but they are Meta's code.
3. **Run 18 web searches limited to developers.facebook.com** before the search budget shared by every research agent in this run was used up (it stayed used up for the rest of the session). The search tool returns extracts of the official pages. Those facts are tagged [REPORTED].
4. **Read open-source integrations that are maintained in 2026** (Chatwoot, Botpress, Postiz, and five self-hosted "ManyChat alternatives"). They show what the live API accepts and returns today. Also [REPORTED], with the project named.
5. Everything else comes from my own knowledge of the docs as they stood before 2026. It is tagged [UNSURE]. Every [UNSURE] JSON block is a draft to check, not a spec.

| Tag | Meaning in this file |
| --- | --- |
| [VERIFIED] | I read it myself this session in a Meta-authored source: the API spec files, the SDK, or Meta's sample code on GitHub. |
| [REPORTED] | Search-tool extract of a Meta docs page (I did not see the page itself), or code and docs of a named third-party project. |
| [UNSURE] | From my background knowledge, or sources disagree. Not confirmed this session. |

Short names used for sources:

| Short name | What it is |
| --- | --- |
| "v27 spec" | Meta's API spec files, one JSON per node, e.g. [Page.json](https://raw.githubusercontent.com/facebook/facebook-business-sdk-codegen/main/api_specs/specs/Page.json), [IGUser.json](https://raw.githubusercontent.com/facebook/facebook-business-sdk-codegen/main/api_specs/specs/IGUser.json), [IGUserForIGOnlyAPI.json](https://raw.githubusercontent.com/facebook/facebook-business-sdk-codegen/main/api_specs/specs/IGUserForIGOnlyAPI.json), [enum_types.json](https://raw.githubusercontent.com/facebook/facebook-business-sdk-codegen/main/api_specs/specs/enum_types.json). `IGUserForIGOnlyAPI` is the Instagram account node on `graph.instagram.com`; `IGUser` is the same account on `graph.facebook.com`. |
| "Meta Messenger sample" | [fbsamples/original-coast-clothing](https://github.com/fbsamples/original-coast-clothing): [app.js](https://raw.githubusercontent.com/fbsamples/original-coast-clothing/main/app.js), [graph-api.js](https://raw.githubusercontent.com/fbsamples/original-coast-clothing/main/services/graph-api.js), [receive.js](https://raw.githubusercontent.com/fbsamples/original-coast-clothing/main/services/receive.js), [response.js](https://raw.githubusercontent.com/fbsamples/original-coast-clothing/main/services/response.js), [profile.js](https://raw.githubusercontent.com/fbsamples/original-coast-clothing/main/services/profile.js) |
| "Meta Instagram sample" | [fbsamples/original-coast-clothing-ig](https://github.com/fbsamples/original-coast-clothing-ig): [app.js](https://raw.githubusercontent.com/fbsamples/original-coast-clothing-ig/main/app.js), [graph-api.js](https://raw.githubusercontent.com/fbsamples/original-coast-clothing-ig/main/services/graph-api.js), [receive.js](https://raw.githubusercontent.com/fbsamples/original-coast-clothing-ig/main/services/receive.js) |
| "Chatwoot" | [chatwoot/chatwoot](https://github.com/chatwoot/chatwoot), `develop` branch, files under `app/services/instagram/`, `app/controllers/instagram/`, `app/models/channel/` |
| "Botpress" | [botpress/botpress](https://github.com/botpress/botpress), `integrations/instagram/` |
| "ig-dm-bot" | [nikhilbhosale999/instagram-dm-automation](https://github.com/nikhilbhosale999/instagram-dm-automation), a 2026 self-hosted comment-to-DM bot that supports both Unified Login and Instagram Login |
| "OpenDM", "DropDM", "FewChat" | [charanjit-singh/opendm](https://github.com/charanjit-singh/opendm), [hasanyahsitr/dropdm](https://github.com/hasanyahsitr/dropdm), [jasonc00person/fewchat](https://github.com/jasonc00person/fewchat) |

## Bottom line

1. **Graph API v27.0 is the current version** (released 2026-11-04; v26.0 on 2026-07-29; v25.0 on 2026-02-18) [REPORTED] ([Meta blog](https://developers.facebook.com/blog/post/2026/11/04/introducing-graph-api-v27-and-marketing-api-v27/)). Meta's own SDK is pinned to `v27.0` [VERIFIED] ([apiconfig.py](https://raw.githubusercontent.com/facebook/facebook-python-business-sdk/main/facebook_business/apiconfig.py)). Pin the version in one config constant; a version lives about two years.
2. **There are now three ways to connect an Instagram account, not two.** Meta added the "Instagram API with Unified Login" in 2026 and calls it "the recommended setup for new integrations": Facebook Login for Business with a configuration ID, a system-user token, `graph.facebook.com`, no Facebook Page needed [REPORTED] ([Instagram Platform landing page](https://developers.facebook.com/documentation/instagram-platform), [webhooks setup](https://developers.facebook.com/documentation/instagram-platform/webhooks/setup)). Two 2026 open-source projects say new Meta apps must use it; I could not confirm that on a Meta page (section 2).
3. **Messenger has only one way in:** a Facebook Page access token on `graph.facebook.com`. Since the campaign needs Messenger and Page comments anyway, the least total work is to run everything on `graph.facebook.com` (section 14).
4. **One adapter can serve every setup.** The Send API body and the webhook `messaging[]` event shape are the same for Messenger, for Instagram on `graph.facebook.com` and for Instagram on `graph.instagram.com`. Meta's spec lists identical parameters for `POST /messages` on all three nodes [VERIFIED] (v27 spec). What differs is host, token, account ID in the path, which app secret signs webhooks, and a few field names (section 3.5).
5. **Outside the 24-hour window there is almost nothing left.** Three of the four classic message tags return error 100 since 2026-04-27; only `HUMAN_AGENT` remains (7 days, written by a person, needs approval). Recurring Notifications on Messenger were deprecated on 2026-02-10. The replacements are "Utility Templates" and a "Marketing Messages API for Messenger", and I could not confirm who may use them [REPORTED] ([Messenger changelog](https://developers.facebook.com/docs/messenger-platform/changelog/), [message tags](https://developers.facebook.com/docs/messenger-platform/send-messages/message-tags/), [marketing messages](https://developers.facebook.com/docs/messenger-platform/marketing-messages/)). Build "broadcast" as "people whose window is open" until that is settled.
6. **Comment to DM is a "private reply":** a normal send whose recipient is `{ "comment_id": "<id>" }` [VERIFIED] (Meta samples). One message per comment, within 7 days of the comment [REPORTED] ([Meta policy page](https://developers.facebook.com/documentation/business-messaging/messenger-platform/policy), via the sibling file `political-chat-automation.md`). The person's answer or button tap is what opens the 24-hour window.
7. **Things that changed and that older code gets wrong** (section 13): old Instagram scope names died 2025-01-27; Handover Protocol ended for Instagram on 2025-10-23 (Conversation Routing replaced it); the `share` attachment type left Instagram webhooks on 2026-04-27; phone-number and email quick replies were disabled for Instagram on 2026-10-05; docs moved to `/documentation/...` paths [REPORTED].
8. **Webhook parser traps seen in live integrations** (section 4.7): the signing secret differs by setup; Instagram comment events arrive in two layouts; the dashboard's "Test" button sends a different layout from real traffic; echoes can arrive before the Send API answers; under Unified Login the message ID returned by the Send API differs from the one in the echo webhook [REPORTED] (Chatwoot, Botpress, DropDM).
9. **Plan for App Review anyway.** Meta's overview says Standard Access is enough for accounts you own or manage, and two 2026 projects run that way once the app is Live; another project and my memory of Messenger's rules say people without a role on the app cannot be messaged until Advanced Access is granted [REPORTED, conflicting] (section 2.5). One test with a second, role-less account settles it for Instagram. For Messenger, assume App Review is needed.
10. **The numbers everyone quotes for rate limits (750 private replies an hour, 200 x engaged users a day) are from my memory and from community sources only** [UNSURE]. Our own volume is tiny next to them. Ship a queue with a low cap (for example 200 sends an hour per account) and back off on errors 4, 17, 32, 613, 80002 and 80006 (section 7).

## 1. Versions, hosts and versioning rules

| Fact | Value | Tag and source |
| --- | --- | --- |
| Current version | `v27.0`, released 2026-11-04 | [REPORTED] [Meta blog](https://developers.facebook.com/blog/post/2026/11/04/introducing-graph-api-v27-and-marketing-api-v27/); the Marketing API changelog header says "The latest Graph API version is: v27.0" ([page](https://developers.facebook.com/documentation/ads-commerce/marketing-api/marketing-api-changelog)) |
| Meta's SDK and spec | `API_VERSION: 'v27.0'`, `SDK_VERSION: 'v27.0.2'`; spec `version.txt` = `v27.0` | [VERIFIED] [apiconfig.py](https://raw.githubusercontent.com/facebook/facebook-python-business-sdk/main/facebook_business/apiconfig.py), [version.txt](https://raw.githubusercontent.com/facebook/facebook-business-sdk-codegen/main/api_specs/specs/version.txt) |
| v26.0 | released 2026-07-29 | [REPORTED] [v26.0 changelog](https://developers.facebook.com/docs/graph-api/changelog/version26.0), [blog](https://developers.facebook.com/blog/post/2026/07/29/introducing-graph-api-v26-and-marketing-api-v26/) |
| v25.0 | released 2026-02-18, available until 2028-07-29 | [REPORTED] [versions page](https://developers.facebook.com/docs/graph-api/changelog/versions/), [blog](https://developers.facebook.com/blog/post/2026/02/18/introducing-graph-api-v25-and-marketing-api-v25/) |
| v24.0, v23.0, v22.0 | available until 2028-02-18, 2027-10-08, 2027-05-20 | [REPORTED] [Graph API changelog](https://developers.facebook.com/docs/graph-api/changelog) (the search tool flagged its cached copy of this table as old; re-read) |
| Lifetime rule | A version stops working two years after the next version is released | [REPORTED] [versioning guide](https://developers.facebook.com/docs/graph-api/guides/versioning) |
| Calls with no version in the path | The current guide says they use the version chosen in the App Dashboard (Settings, Advanced, "Upgrade API version"). An older Meta page says "the oldest available version". Never rely on either: always put the version in the path | [REPORTED, two Meta pages disagree] [versioning guide](https://developers.facebook.com/docs/graph-api/guides/versioning) |
| Release rhythm in 2026 | February, July, November | [REPORTED] the three blog posts above |

Hosts:

| Host | Used for | Tag |
| --- | --- | --- |
| `graph.facebook.com` | Messenger Platform, Pages, comments on Page posts, Instagram through Facebook Login, Instagram through Unified Login, Facebook OAuth code exchange | [VERIFIED] for Messenger (Meta samples set `apiDomain: "https://graph.facebook.com"`); [REPORTED] for Unified Login ([webhooks setup](https://developers.facebook.com/documentation/instagram-platform/webhooks/setup)) |
| `graph.instagram.com` | Every call of the Instagram API with Instagram Login, including the long-lived token exchange and the refresh | [REPORTED] [Business Login page](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-instagram-login/business-login) |
| `api.instagram.com` | Only `POST /oauth/access_token` (code for short-lived token) in the Instagram Login flow | [REPORTED] same page |
| `www.instagram.com` | `/oauth/authorize`, the Instagram Login consent screen | [REPORTED] same page |
| `www.facebook.com` | `/dialog/oauth`, the Facebook Login and Unified Login consent screen | [REPORTED] Chatwoot `authorizations_controller.rb`, [lininglink/ig](https://github.com/lininglink/ig) |

Rules for the adapter:

- URL shape: `https://{host}/{version}/{path}`, for example `https://graph.facebook.com/v27.0/me/messages` [VERIFIED] (Meta samples build `apiDomain/apiVersion/...`).
- Three Instagram Login endpoints are called with **no version** in the docs' examples and in every integration I read: `https://api.instagram.com/oauth/access_token`, `https://graph.instagram.com/access_token`, `https://graph.instagram.com/refresh_access_token` [REPORTED] (Chatwoot, Botpress, ig-dm-bot: "This endpoint takes the token as a query parameter and has no API version in its path").
- Webhook payloads have their own version setting per app in the dashboard, separate from the version in our request URLs [UNSURE]. Check it when the dashboard is open.
- Where the docs live now: Meta moved the pages to `/documentation/...` paths, for example `/documentation/instagram-platform/...`, `/documentation/business-messaging/messenger-platform/...`, `/documentation/business-messaging/instagram-messaging/...`. Many pages have a plain-text twin ending in `.md` (for example [business-login.md](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-instagram-login/business-login.md)), which is the easiest form to re-verify this file against. Old `/docs/...` links still appear in search results and may be stale [REPORTED] (search results this session).

## 2. The ways to connect

### 2.1 Comparison

| | Instagram API with **Instagram Login** | Instagram API with **Unified Login** (new) | Instagram through **Facebook Login** (the Messenger Platform's "Instagram Messaging") | **Messenger** (Facebook Page) |
| --- | --- | --- | --- | --- |
| Login product | Business Login for Instagram | Facebook Login for Business with a configuration (`config_id`); the person can sign in with Instagram or Facebook | Facebook Login for Business | Facebook Login for Business |
| Facebook Page linked to the Instagram account | Not needed | Not needed | Required | It is the Page |
| API host | `graph.instagram.com` | `graph.facebook.com` | `graph.facebook.com` | `graph.facebook.com` |
| Token | Instagram User access token (1 hour, exchanged for 60 days, refreshable) | Business Integration System User access token (expiry set by the configuration; can be "never") | Facebook User token, then a Page access token | Page access token |
| App credentials used | Instagram app ID and Instagram app secret (shown in the Instagram product's "API setup with Instagram login" panel) | Meta app ID and app secret (App settings, Basic) | Meta app ID and app secret | Meta app ID and app secret |
| Permission names | `instagram_business_*` | `instagram_basic`, `instagram_manage_messages`, `instagram_manage_comments`, ... | the same `instagram_*` names plus `pages_*` | `pages_*` |
| Send endpoint | `POST /{ig-id}/messages` or `/me/messages` | `POST /{ig-id}/messages` | `POST /{page-id}/messages` or `/me/messages` with the Page token | `POST /{page-id}/messages` or `/me/messages` |
| Webhook `object` | `instagram` | `instagram` | `instagram` | `page` |
| Webhooks signed with | Instagram app secret | Meta app secret | Meta app secret | Meta app secret |
| Token prefix seen in the wild | `IGA...` | `EAA...` | `EAA...` | `EAA...` |

Sources and tags for the table:

- Host, token type and "no Page needed" for Unified Login; "Instagram User access tokens and graph.instagram.com don't work with the Instagram API with Unified Login"; "recommended setup for new integrations" [REPORTED] ([landing page](https://developers.facebook.com/documentation/instagram-platform), [webhooks setup](https://developers.facebook.com/documentation/instagram-platform/webhooks/setup), [overview](https://developers.facebook.com/documentation/instagram-platform/overview)).
- Instagram Login row [REPORTED] ([Business Login page](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-instagram-login/business-login), [overview](https://developers.facebook.com/documentation/instagram-platform/overview)).
- `POST /messages` exists on `Page`, on `IGUser` (graph.facebook.com) and on `IGUserForIGOnlyAPI` (graph.instagram.com) with the same parameters [VERIFIED] (v27 spec).
- Sending Instagram messages through `/me/messages` with a Page token [VERIFIED] (Meta Instagram sample, `graph-api.js`).
- Which secret signs webhooks, and the token prefixes [REPORTED] (Botpress: "Instagram App secret from API setup View used for webhook signature check"; ig-dm-bot: "with Unified login, webhooks are signed with the Meta app secret"; DropDM routes `IGA` tokens to `graph.instagram.com` and everything else, "including `EAA`", to `graph.facebook.com`).

### 2.2 Is Instagram Login still open to new apps?

- Meta's pages (as extracted) still document Instagram Login and describe Unified Login as the recommended setup for **new** integrations. I found no Meta statement that retires Instagram Login or gives a date [REPORTED].
- ig-dm-bot's README says it "uses Meta's Instagram API with Unified login, which new Meta apps must use; the older Instagram login is still supported". Its setup guide walks through a dashboard tab named "API setup with Unified login" with sections "Configure your app", "Generate access tokens", "Configure webhooks" [REPORTED] ([README](https://raw.githubusercontent.com/nikhilbhosale999/instagram-dm-automation/main/README.md), [setup guide](https://raw.githubusercontent.com/nikhilbhosale999/instagram-dm-automation/main/docs/setup-guide.md)).
- Chatwoot added a Unified Login mode next to Instagram Login in 2026 and keeps both (`INSTAGRAM_LOGIN_METHOD` = `instagram_login` or `unified_login`) [REPORTED] ([installation_config.yml](https://raw.githubusercontent.com/chatwoot/chatwoot/develop/config/installation_config.yml)).
- The changelog entry that introduced Unified Login was not in any extract, so the launch date is unknown [UNSURE].

What to do: when the Meta app is created, look at which "API setup" tabs the Instagram product offers. If only "API setup with Unified login" is there, section 3.3 is the Instagram path. The adapter below works with either.

### 2.3 Permissions by job

| Job | Instagram Login | Unified Login, or Instagram through Facebook Login | Messenger and Page |
| --- | --- | --- | --- |
| Read and send DMs, read receipts, reactions, story replies and story mentions (they arrive as messages) | `instagram_business_basic`, `instagram_business_manage_messages` | `instagram_basic`, `instagram_manage_messages` (through a Page also `pages_manage_metadata`, `pages_show_list`) | `pages_messaging` (plus `pages_manage_metadata` to subscribe webhooks, `pages_show_list` to list Pages) |
| Comments: receive, reply, hide, delete | `instagram_business_basic`, `instagram_business_manage_comments` | `instagram_basic`, `instagram_manage_comments` (through a Page also `pages_read_engagement`, `pages_show_list`) | `pages_read_engagement`, `pages_manage_engagement`, and `pages_read_user_content` to read what visitors wrote |
| Private reply to a comment | comments permission (to get the comment) plus messages permission (to send) | the same two | `pages_messaging` plus the `feed` webhook |
| List the account's posts and reels | `instagram_business_basic` | `instagram_basic` | `pages_read_engagement` |
| Reply after 24 hours as a person | the "Human Agent" feature, requested in App Review | the same | the same |
| Not needed for messaging | `instagram_business_content_publish`, `instagram_business_manage_insights` | `instagram_content_publish`, `instagram_manage_insights` | |

- Instagram Login column [REPORTED]: the webhook fields page maps `comments` and `live_comments` to `instagram_business_basic` + `instagram_business_manage_comments`, and `messages`, `message_reactions`, `messaging_postbacks`, `messaging_referral`, `messaging_optins`, `messaging_handover`, `messaging_seen`, `standby` to `instagram_business_basic` + `instagram_business_manage_messages` ([webhook fields](https://developers.facebook.com/documentation/instagram-platform/webhooks/fields)).
- Unified Login "uses the same permission checks as Facebook Login for Business"; the basic permission is `instagram_basic`; `messaging_seen` maps to `instagram_manage_messages` [REPORTED] (same page, [webhooks setup](https://developers.facebook.com/documentation/instagram-platform/webhooks/setup)).
- The Facebook Login and Page lists are [REPORTED] from OpenDM's onboarding doc, which requests exactly: `pages_show_list`, `pages_manage_metadata`, `pages_messaging`, `pages_read_engagement`, `pages_manage_engagement`, and for Instagram through a Page also `instagram_basic`, `instagram_manage_comments`, `instagram_manage_messages` ([onboarding.md](https://raw.githubusercontent.com/charanjit-singh/opendm/main/docs/onboarding.md)). `pages_read_user_content` is from my memory [UNSURE].
- The old Instagram Login scope names (`business_basic`, `business_content_publish`, `business_manage_comments`, `business_manage_messages`) were deprecated on 2025-01-27. Use the `instagram_business_*` names [REPORTED] ([Business Login page](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-instagram-login/business-login)).

### 2.4 App type and dashboard setup (as described by projects that did it in 2026)

All [REPORTED] from third-party setup guides, not from Meta pages:

- Create the app at developers.facebook.com/apps as a Business app, or pick the Instagram use case "Manage messaging and content on Instagram" (ig-dm-bot README); OpenDM says use case "Other", app type "Business", then add the products Instagram, Messenger and Facebook Login.
- Instagram Login: Instagram product, "API setup with Instagram login": copy the Instagram app ID and Instagram app secret, add the OAuth redirect URI under "Business login settings", add the Instagram account under "Add account" (the account accepts a tester invite in the Instagram app: Settings, Website permissions, Apps and websites, Tester invites), and "Generate token" if you want a token without building the login flow (OpenDM onboarding, Chatwoot docs).
- Unified Login: "API setup with Unified login" needs the app to be connected to a business portfolio. "Configure your app": create a configuration ("Create from template"; the template includes ads permissions). "Generate access tokens": Add account, Generate token, "Continue with Instagram", share only the Instagram account. The token is shown once and, with the default configuration, "never expires" (ig-dm-bot setup guide).
- The Instagram account must be a professional account (Business or Creator). For comment webhooks it must be public (OpenDM troubleshooting table).
- In the Instagram app: Settings, Messages and story replies, Message controls, Connected tools, "Allow access to messages" must be on, or messages do not reach the API (ig-dm-bot README, OpenDM).
- Before the app can go Live it needs a privacy policy URL, a data-deletion instructions URL, an icon and a category (ig-dm-bot README).

### 2.5 Access levels, Live mode and App Review

| Statement | Tag and source |
| --- | --- |
| Standard Access is the default. Advanced Access is "required if your app serves Instagram professional accounts that you don't own or manage" and "requires App Review and Business Verification" | [REPORTED] [Instagram Platform overview](https://developers.facebook.com/documentation/instagram-platform/overview) |
| Unified Login: business verification is required for production | [REPORTED] [webhooks setup](https://developers.facebook.com/documentation/instagram-platform/webhooks/setup) |
| The app has to be switched to Live before Meta sends real webhooks | [REPORTED] Chatwoot docs ("To receive web hooks, app mode should be set to Live"), ig-dm-bot, FewChat |
| "For an account you own, Meta's standard access is enough. You don't need App Review, but your Meta app has to be switched to Live" | [REPORTED] [FewChat README](https://raw.githubusercontent.com/jasonc00person/fewchat/main/README.md); ig-dm-bot says the same |
| "In development mode only people with a role on the app trigger the automation. To serve everyone: switch the app to Live and request Advanced Access for the permissions through App Review... Meta usually also asks for Business Verification" | [REPORTED] [OpenDM onboarding](https://raw.githubusercontent.com/charanjit-singh/opendm/main/docs/onboarding.md) |
| Messenger: sending to someone with no role on the app fails with error 200, subcode 2018028, until `pages_messaging` has Advanced Access and the app is Live | [UNSURE] my memory of Meta's error-code page ([error codes](https://developers.facebook.com/docs/messenger-platform/error-codes)) |
| Comment webhooks on Instagram need Advanced Access | [UNSURE] my memory of the pre-2026 Instagram webhooks page; the two projects above contradict it for an own account |
| The Human Agent feature is requested in App Review like a permission (`human_agent`) | [REPORTED] [Chatwoot App Review guide](https://raw.githubusercontent.com/chatwoot/docs/main/self-hosted/instagram-app-review.mdx) |

How to settle it: with the app Live and Standard Access, send a DM and a keyword comment from a second Instagram account that has no role on the app, and a Messenger message from a Facebook profile with no role. If webhooks arrive and replies go out, App Review is only needed for Human Agent. Submit App Review in parallel either way, because the founders already planned to and Messenger almost certainly needs it.

## 3. Login and tokens

### 3.1 Instagram API with Instagram Login (Business Login for Instagram)

All steps [REPORTED] from the [Business Login page](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-instagram-login/business-login), the [access_token reference](https://developers.facebook.com/documentation/instagram-platform/reference/access_token) and the [refresh_access_token reference](https://developers.facebook.com/docs/instagram-platform/reference/refresh_access_token/), cross-checked against Chatwoot, Botpress and Postiz. Example values are mine.

**Step 1. Send the person to the consent screen.**

```
https://www.instagram.com/oauth/authorize
  ?client_id={INSTAGRAM_APP_ID}
  &redirect_uri={REDIRECT_URI}
  &response_type=code
  &scope=instagram_business_basic,instagram_business_manage_messages,instagram_business_manage_comments
  &state={CSRF_TOKEN}
```

| Parameter | Notes | Tag |
| --- | --- | --- |
| `client_id` | The **Instagram** app ID from the App Dashboard, not the Meta app ID | [REPORTED] docs extract |
| `redirect_uri` | Must match a registered OAuth redirect URI exactly | [REPORTED] docs extract |
| `response_type` | `code` | [REPORTED] docs extract |
| `scope` | Comma-separated, or space-separated and URL-encoded | [REPORTED] docs extract |
| `state` | Optional, for CSRF protection | [REPORTED] docs extract |
| `force_reauth` | Optional `true` or `false`. `true` makes the person log in again even if already logged in | [REPORTED] docs extract; Chatwoot sends `force_reauth=true` |
| `enable_fb_login` | `0` or `1`. Not in the docs extract; Chatwoot and Postiz send `0`, Botpress sends `1` | [REPORTED] third-party code only |
| `force_authentication` | Seen only in Botpress's URL (`force_authentication=0`), probably an older name for `force_reauth` | [UNSURE] |

On success Instagram redirects to `{REDIRECT_URI}?code={CODE}&state={STATE}`. The code is valid for 1 hour and can be used once [REPORTED] (docs extract). My memory of the docs says `#_` is appended to the redirect URL and must be stripped from the code [UNSURE]. If the person cancels, the redirect carries `error` and `error_description` (Chatwoot reads both) and, from memory, `error_reason=user_denied` [UNSURE].

**Step 2. Exchange the code for a short-lived token (server side).**

```
curl -X POST https://api.instagram.com/oauth/access_token \
  -F 'client_id={INSTAGRAM_APP_ID}' \
  -F 'client_secret={INSTAGRAM_APP_SECRET}' \
  -F 'grant_type=authorization_code' \
  -F 'redirect_uri={REDIRECT_URI}' \
  -F 'code={CODE}'
```

Response, two shapes to accept:

```json
{ "data": [ { "access_token": "IGA...", "user_id": "1020...", "permissions": "instagram_business_basic,instagram_business_manage_messages" } ] }
```

```json
{ "access_token": "IGA...", "user_id": 1020, "permissions": ["instagram_business_basic", "instagram_business_manage_messages"] }
```

- The docs' sample wraps the fields in a `data` array, and `permissions` is a comma-separated string [REPORTED] (docs extract).
- Three live integrations read `access_token` at the top level, and Postiz handles `permissions` as either an array or a comma string [REPORTED] ([Botpress client.ts](https://raw.githubusercontent.com/botpress/botpress/master/integrations/instagram/src/misc/client.ts), [Postiz provider](https://raw.githubusercontent.com/gitroomhq/postiz-app/main/libraries/nestjs-libraries/src/integrations/social/instagram.standalone.provider.ts), Chatwoot). **Parse both shapes.**
- On failure the body is `{ "error_type": "OAuthException", "code": 400, "error_message": "..." }` [REPORTED] (Chatwoot's callback controller parses exactly these keys).
- The `user_id` in this response is not the ID to key the account on. Call `GET https://graph.instagram.com/v27.0/me?fields=user_id,username,name,account_type,profile_picture_url` and store `user_id`: it is the Instagram professional account ID that appears in webhooks (`entry[].id`, `recipient.id`) [REPORTED] (Botpress, Postiz and ig-dm-bot all do this). The fields `account_type`, `biography`, `followers_count`, `follows_count`, `id`, `media_count`, `name`, `profile_picture_url`, `user_id`, `username`, `website` exist on this node [VERIFIED] (v27 spec, `IGUserForIGOnlyAPI.json`).

**Step 3. Exchange for a long-lived token (60 days).**

```
GET https://graph.instagram.com/access_token
  ?grant_type=ig_exchange_token
  &client_secret={INSTAGRAM_APP_SECRET}
  &access_token={SHORT_LIVED_TOKEN}
```

```json
{ "access_token": "IGA...", "token_type": "bearer", "expires_in": 5183944 }
```

`expires_in` is in seconds; the docs' sample value is 5183944, just under 60 days [REPORTED] (docs extract). `token_type` is from my memory [UNSURE]. The short-lived token lasts 1 hour. The call needs the app secret, so it must be made from the server.

**Step 4. Refresh.**

```
GET https://graph.instagram.com/refresh_access_token
  ?grant_type=ig_refresh_token
  &access_token={LONG_LIVED_TOKEN}
```

Returns the same shape as step 3. Rules [REPORTED] (docs extract): the token must be at least 24 hours old, must not be expired, and the person must have granted `instagram_business_basic`. A refreshed token is valid for 60 days from the refresh. A token not refreshed for 60 days expires and cannot be refreshed; the person has to log in again.

Refresh schedule for our scheduler: check once a day; refresh when the token is older than 7 days (ig-dm-bot) or has fewer than 10 days left (Chatwoot); alert a person at 7 days left; treat error 190 on any call as "reconnect needed" [REPORTED] (their code).

### 3.2 Facebook Login for Business, then a Page token (Messenger, Page comments, Instagram through the Page)

This flow was not in any search extract. The steps are from my memory of the docs [UNSURE], with the parts I could cross-check marked.

1. Consent screen: `https://www.facebook.com/v27.0/dialog/oauth?client_id={META_APP_ID}&redirect_uri={REDIRECT_URI}&state={CSRF}&response_type=code&scope={comma-separated permissions}`. With a Facebook Login for Business configuration, replace `scope` by `config_id={CONFIG_ID}` and add `override_default_response_type=true` (see 3.3).
2. Code exchange: `GET https://graph.facebook.com/v27.0/oauth/access_token?client_id={META_APP_ID}&redirect_uri={REDIRECT_URI}&client_secret={APP_SECRET}&code={CODE}` returns `{ "access_token": "EAA...", "token_type": "bearer", "expires_in": 5183944 }`.
3. Long-lived user token (about 60 days): `GET https://graph.facebook.com/v27.0/oauth/access_token?grant_type=fb_exchange_token&client_id={META_APP_ID}&client_secret={APP_SECRET}&fb_exchange_token={SHORT_LIVED_USER_TOKEN}`. Chatwoot does this exchange through the Koala library before listing Pages [REPORTED] ([callbacks_controller.rb](https://raw.githubusercontent.com/chatwoot/chatwoot/develop/app/controllers/api/v1/accounts/callbacks_controller.rb)).
4. Page tokens: `GET https://graph.facebook.com/v27.0/me/accounts?fields=id,name,access_token,tasks,instagram_business_account` with the user token. `GET /me/accounts` returns `Page` objects, and `Page` has the fields `access_token`, `instagram_business_account` and `connected_instagram_account` [VERIFIED] (v27 spec, `User.json`, `Page.json`).
5. A Page token obtained from a long-lived user token has no expiry date. It still dies when the person changes their Facebook password, removes the app, or loses their role on the Page; the API then answers error 190 [UNSURE]. OpenDM states "the Page token does not expire" [REPORTED].
6. To check a token: `GET https://graph.facebook.com/v27.0/debug_token?input_token={TOKEN}&access_token={APP_ID}|{APP_SECRET}` returns `data.is_valid`, `data.expires_at`, `data.scopes` [UNSURE].
7. `appsecret_proof` (HMAC-SHA256 of the access token keyed with the app secret, hex) can be added to every call and becomes mandatory if "Require App Secret" is switched on in the app's advanced settings [UNSURE]. Chatwoot adds it to Instagram sends made with a Page token [REPORTED].

A token without a login screen, for a single campaign: a system user in the campaign's own business portfolio can be given the Page and the Instagram account and a token generated for it. The spec has `POST /{business-id}/system_user_access_tokens` with `scope`, `asset`, `system_user_id`, `set_token_expires_in_60_days` and `GET /{system-user-id}/assigned_pages`, `/assigned_instagram_accounts` [VERIFIED] (v27 spec, `Business.json`, `SystemUser.json`). Whether App Review accepts an app with no login screen was not checked [UNSURE].

### 3.3 Instagram API with Unified Login

No extract of Meta's authentication page for this setup came back, so the flow below is from three independent 2026 integrations [REPORTED]: Chatwoot ([unified_login_service.rb](https://raw.githubusercontent.com/chatwoot/chatwoot/develop/app/services/instagram/unified_login_service.rb), [authorizations_controller.rb](https://raw.githubusercontent.com/chatwoot/chatwoot/develop/app/controllers/api/v1/accounts/instagram/authorizations_controller.rb)), [lininglink/ig](https://raw.githubusercontent.com/lininglink/ig/master/lib/ig/oauth.rb) and ig-dm-bot ([instagram.ts](https://raw.githubusercontent.com/nikhilbhosale999/instagram-dm-automation/main/src/instagram.ts)). Meta's own pages for it are [the setup overview](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login) and [authentication](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login/authentication) (URLs taken from lininglink's source; I did not read them).

1. Consent screen:

```
https://www.facebook.com/dialog/oauth
  ?client_id={META_APP_ID}
  &config_id={CONFIGURATION_ID}
  &redirect_uri={REDIRECT_URI}
  &response_type=code
  &override_default_response_type=true
  &state={CSRF_TOKEN}
```

   `prompt=login` may be added to let the person switch accounts (lininglink). The configuration ID comes from "API setup with Unified login", "Configure your app". The redirect URI is registered under Facebook Login for Business, Settings, "Valid OAuth Redirect URIs" ([maheshatisfy/instagram_login README](https://raw.githubusercontent.com/maheshatisfy/instagram_login/main/README.md)).

2. Code exchange: `GET https://graph.facebook.com/v27.0/oauth/access_token?client_id={META_APP_ID}&client_secret={APP_SECRET}&redirect_uri={REDIRECT_URI}&code={CODE}`. The response has `access_token` and, unless the configuration's expiry is "Never", `expires_in`.
3. The token belongs to a system user, so `/me` is the system user, not the Instagram account. List the shared accounts with `GET /me/assigned_instagram_accounts?fields=id,username` (the edge exists on `SystemUser` and `User` [VERIFIED], v27 spec). `GET /me?fields=client_business_id` gives the business portfolio (lininglink).
4. Use the Instagram account ID in every path: `POST /{ig-id}/messages`, `GET /{ig-id}/media`, `POST /{ig-id}/subscribed_apps`. There is no `/me` shortcut for the account.
5. These tokens are not refreshed with `ig_refresh_token`. Expiry is decided by the configuration; when it ends, or the business removes the app, calls fail with error 190 and the person logs in again.

Meta-page facts about this setup [REPORTED]: token type and host as in 2.1; webhooks are configured under the "API setup with Unified login" tab; each shared account is subscribed by `POST /{ig-id}/subscribed_apps` on `graph.facebook.com` with the system-user token; business verification is required for production ([webhooks setup](https://developers.facebook.com/documentation/instagram-platform/webhooks/setup)). Private replies under Unified Login use the same system-user token ([private replies page](https://developers.facebook.com/documentation/instagram-platform/private-replies)).

Known quirk [REPORTED] (Chatwoot, [message_id.rb](https://raw.githubusercontent.com/chatwoot/chatwoot/develop/app/services/instagram/message_id.rb)): "Unified Login currently returns new_ig_dm_item from Send API and ig_dm_item in webhooks, with the same account, thread and message identity." The message ID is base64 of a string like `ig_dm_item:1:IGMessageID:<n>:<n>:<n>`, with `/`, `+`, `=`, `Z` escaped as `ZB`, `ZC`, `ZD`, `ZA`. So the ID we store from the Send API response will not equal the ID in the echo or read webhook unless we map the prefix. Store both forms.

### 3.4 Token lifetimes at a glance

| Token | Lifetime | Renewal | Tag |
| --- | --- | --- | --- |
| Instagram Login, short-lived | 1 hour | Exchange once (3.1 step 3) | [REPORTED] docs extract |
| Instagram Login, long-lived | 60 days | `refresh_access_token` after 24 hours and before expiry | [REPORTED] docs extract |
| Instagram Login authorization code | 1 hour, single use | | [REPORTED] docs extract |
| Facebook user token, long-lived | about 60 days | New login | [UNSURE] |
| Page token from a long-lived user token | No expiry date | New login if invalidated | [UNSURE]; OpenDM agrees |
| Unified Login system-user token | Set by the configuration; "never" is possible | New login | [REPORTED] third-party (lininglink, ig-dm-bot setup guide) |

### 3.5 One adapter, four connection profiles

Everything the adapter needs to vary per connection:

| Field | Instagram Login | Unified Login | Instagram through a Page | Messenger |
| --- | --- | --- | --- | --- |
| `base` | `https://graph.instagram.com/v27.0` | `https://graph.facebook.com/v27.0` | `https://graph.facebook.com/v27.0` | `https://graph.facebook.com/v27.0` |
| `account_path` for sends | `{ig-id}` or `me` | `{ig-id}` | `{page-id}` or `me` | `{page-id}` or `me` |
| `account_path` for media and comments | `{ig-id}` or `me` | `{ig-id}` | `{ig-id}` | `{page-id}` |
| token refresh job | yes | no | no | no |
| webhook secret | Instagram app secret | Meta app secret | Meta app secret | Meta app secret |
| webhook `object` | `instagram` | `instagram` | `instagram` | `page` |
| read-receipt field name | `messaging_seen` | `messaging_seen` | `messaging_seen` | `message_reads` |

Send the token as `Authorization: Bearer {token}` (Botpress, ig-dm-bot) or as the `access_token` query parameter (Meta samples, Chatwoot). Both work; the header keeps tokens out of logs.
