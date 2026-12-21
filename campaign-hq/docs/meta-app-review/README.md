# Getting Campaign HQ approved by Meta

This guide takes you from "no Meta app" to "approved and Live", so Campaign HQ can answer Instagram and Facebook messages and comments for people who are not on your team.

You do every click in Meta yourself. Campaign HQ never submits anything for you. What it does do:

- **Settings, Connections, Instagram and Facebook, Getting approved** shows a checklist. Steps the app can check (legal pages filled in, https address, app saved, webhook checked, account connected, first message received) tick themselves. You tick the rest.
- The same card has every address to paste into Meta and every text to paste into the review form, each with a Copy button, already filled in with your campaign's name, Page and addresses.
- `submission.md` (in this folder) is the same texts with placeholders, if you want to read them all at once.
- `screencast.md` is the shot list and captions for the screen recordings Meta asks for. `tests/e2e/meta-screencast.mjs` records the in-app part for you.
- `assets/app-icon-1024.png` is a 1024 by 1024 app icon you can use. You can also download it from the checklist.

Screen names below are the ones Meta's dashboard used in December 2026. Meta renames things often. If a name has changed, look for the closest match; the order of steps stays the same.

## Before you start

You need:

1. **A verified business portfolio** (Meta Business Suite, Settings, Business info). You have this already.
2. **The campaign's Facebook Page**, with you as a person who has full control of it.
3. **The campaign's Instagram account set to Professional** (Business or Creator) and linked to that Facebook Page (Instagram app, Settings, Account type and tools; then link the Page under Business tools and controls or in Meta Business Suite).
4. **Campaign HQ on a public https address**, for example `https://hq.yourcampaign.org`. Meta will not send messages to `http://` or to `localhost`. Set it when you start Campaign HQ (`HQ_PUBLIC_URL`, see the deployment guide) and the checklist's "public https address" step ticks itself.
5. **The legal pages filled in.** In Getting approved, type the contact email and mailing address and press Save. Your pages are then at:
   - `https://<your address>/legal/privacy`
   - `https://<your address>/legal/terms`
   - `https://<your address>/legal/data-deletion`

   They are written in plain English from what Campaign HQ actually does. **Have your lawyer review them** before you submit: they are a starting point, not legal advice.

## Step 1. Create the app

1. Go to **developers.facebook.com**, sign in, open **My Apps** and press **Create app**.
2. **App details**: app name (for example "Friends of Jane Doe Messages"; it must not contain "Facebook", "Instagram", "Meta" or "WhatsApp") and your contact email. Press **Next**.
3. **Use cases**: tick **Engage with customers on Messenger from Meta**. Then add **Manage messaging & content on Instagram** (you can add more use cases now or later from the app's **Use cases** page). Press **Next**.
4. **Business**: pick your verified business portfolio. Press **Next**, check the summary and press **Create app**. Meta may ask for your password.
5. In the app dashboard, open **App settings, Basic**. Copy the **App ID**, press **Show** next to **App secret** and copy it too.
6. In Campaign HQ, **Settings, Connections, Instagram and Facebook, 1. Your Meta app**: paste the App ID and App secret and press Save. The secret is stored encrypted and never shown again. The checklist's "Create the Meta app" step ticks itself.

## Step 2. App settings, Basic

Still in **App settings, Basic**, fill in each box. Copy each value from Getting approved, "Addresses for the app dashboard" and "App settings":

| Box in Meta | What to paste |
| --- | --- |
| Display name | the "Display name" text |
| App icon | `app-icon-1024.png` (1024 by 1024) |
| Privacy policy URL | your `/legal/privacy` address |
| Terms of Service URL | your `/legal/terms` address |
| User data deletion | choose **Data deletion callback URL** and paste the callback address (`/hooks/meta/data-deletion`) |
| Category | the "Category" text (Messaging) |
| Contact email | the same email as on your legal pages |

Press **Save changes**, then tick "Fill in App settings, Basic" in the checklist.

About the data deletion callback: when someone removes your app in their Facebook settings, Meta calls this address and Campaign HQ answers with a status page and a confirmation code, as Meta requires. The id Meta sends there belongs to the Facebook Login of the person who removed the app; it is not the id of people who message your Page, so it usually only matches your own team. That is why your data deletion page also tells people to message you or email you, and why staff can delete anyone's data from **Getting approved, Data requests**.

## Step 3. Point Meta's webhook at Campaign HQ

1. In Campaign HQ, card **2. Point Meta's webhook here**, copy the **Callback URL** (`/hooks/meta`) and the **Check word** (Meta calls it the Verify token).
2. In Meta, open **Use cases, Engage with customers on Messenger from Meta, Customize**, then **Messenger API Settings**. Under **Configure webhooks**, paste the callback URL and verify token and press **Verify and save**. The checklist's "Meta checked your webhook" step ticks itself as soon as Meta's check reaches Campaign HQ.
3. Do the same for Instagram: **Use cases, Manage messaging & content on Instagram, Customize, API setup with Facebook login, Configure webhooks**, with the same address and token.
4. You do not have to tick webhook fields by hand. When you connect a Page, Campaign HQ subscribes it to the fields it uses: `messages`, `messaging_postbacks`, `messaging_optins`, `messaging_referrals`, `message_reads`, `message_deliveries`, `message_echoes` and `feed` for the Page, and `messages`, `messaging_postbacks`, `messaging_seen`, `messaging_referral`, `comments` and `live_comments` for Instagram. If Meta's page shows field switches, turning on the same ones does no harm.

## Step 4. Facebook Login for Business settings

1. Open **Facebook Login for Business, Settings** (it appears in the left menu once a use case needs it; if it is missing, add the product from **Add product**).
2. **Valid OAuth Redirect URIs**: paste the redirect address (`/oauth/meta/callback`).
3. **Deauthorize callback URL**: paste the deauthorize address (`/hooks/meta/deauthorize`).
4. Press **Save changes**.

## Step 5. Add your team as testers

While the app is in **Development mode**, only people with a role on the app can use it, and they can use every permission at Standard Access without review. That is enough for your own team to try everything now.

1. **App roles, Roles**: press **Add People** and add each teammate as **Administrator**, **Developer** or **Tester**. Each person accepts at developers.facebook.com/requests.
2. For Instagram, the account must also belong to someone with a role, or be the linked account of a Page that person manages.

## Step 6. Connect the Page and send a first message

1. In Campaign HQ, card **3. Connect your accounts**, press **Connect a Facebook Page and its Instagram**. In Facebook Login, tick the campaign's Page and its Instagram account and allow every permission. The checklist's "Connect your Page" step ticks itself.
2. Press **Test** on the connected account. It checks that Meta will send Campaign HQ the account's messages.
3. From a teammate's own Facebook or Instagram account (one with a role on the app), send the Page a message. When it shows in the Inbox, "A message arrived from Meta" ticks itself.

Campaign HQ can also connect an Instagram account on its own with **Instagram Login** (no Facebook Page). If you use that, the permissions are named `instagram_business_basic`, `instagram_business_manage_messages` and `instagram_business_manage_comments` instead of the `instagram_*` ones below; use the matching Instagram texts for them. Most campaigns should connect through the Facebook Page, which covers Messenger too.

## Step 7. Use each permission once (then wait up to 2 days)

Meta keeps the **Request advanced access** button grey until each permission has at least one successful call, and the count can take up to 2 days to show. These actions in Campaign HQ make the calls:

| Permission | What to do in Campaign HQ |
| --- | --- |
| `pages_show_list`, `business_management`, `instagram_basic` | Connect the Page (Step 6) |
| `pages_manage_metadata` | Press **Test** on the connected Page |
| `pages_messaging` | Reply by hand in the Inbox to the Messenger message from Step 6 |
| `instagram_manage_messages` | Reply by hand in the Inbox to an Instagram message |
| `pages_read_engagement` | **Automations, Growth tools, New growth tool, Comment to message**, pick the Page and **One post**: the post list loads |
| `pages_read_user_content` | Have a teammate comment on a Page post; it shows in the Inbox |
| `pages_manage_engagement`, `instagram_manage_comments` | Save a comment automation with a public reply and have a teammate comment the word on Facebook and on Instagram |

If a permission still shows 0 calls after 2 days, make one call from **Tools, Graph API Explorer**: pick your app and Page, add that permission, and run a simple request such as `me/accounts` for `pages_show_list`.

Tick "Use each permission once" in the checklist once you have done them all.

## Step 8. Business verification

Advanced Access needs both App Review and Business Verification. Check **App settings, Basic, Verification** (or **Business Verification** in the left menu). If your business portfolio is already verified, it shows as verified here; if Meta asks, press **Start verification** and follow it. Tick "Business verification approved".

## Step 9. Give the reviewer a way in

Meta's reviewer has to sign in to Campaign HQ and see what you describe. Pick one:

- **Recommended:** run a second copy of Campaign HQ just for review, on its own address, with only made-up sample data and your Page connected. Nothing real is exposed.
- **Or** in your real Campaign HQ, **Settings, People, Invite someone**: invite an email address you control (for example `meta-review@yourcampaign.org`) as **Admin** (the reviewer instructions show Settings pages, which only admins can open), open the invite yourself, set a password, and give Meta that email and password. Remove the person after the decision.

Then turn on the automation the reviewer instructions use: **Automations, Growth tools, New growth tool, Comment to message**, on any post, with the word **VOLUNTEER**, a public reply and a private message. Tick "Turn on a comment automation for the reviewer" and "Make a sign-in for the reviewer".

The reviewer can only message your Page from their own accounts once the app is in review; tell them to comment VOLUNTEER on your newest post (the reviewer instructions already say this).

## Step 10. Record the screencasts

Meta wants one screen recording per permission or feature (one recording can cover several if it clearly shows each). Follow `screencast.md`. In short:

- The **in-app part** is recorded for you: start Campaign HQ, then run `tests/e2e/meta-screencast.mjs` (instructions in `screencast.md`). It makes a 1920 by 1080 video with captions.
- The **phone part** you film yourself: the same messages arriving in the Instagram and Messenger apps, the public reply under the post, and Facebook Login.
- The **Human Agent** recording must be one continuous take.

Meta's rules: at least 1080p, no wider than 1440 pixels of real screen if you can help it (the script records at 1440 wide and scales up), English captions or narration, audio not needed. Tick "Record the screencasts".

## Step 11. Submit

1. Open **App Review, Permissions and features**. For each permission and feature below, press **Request advanced access** (it adds them to a request):
   - `pages_show_list`, `pages_manage_metadata`, `pages_messaging`, `business_management`
   - `pages_read_engagement`, `pages_read_user_content`, `pages_manage_engagement`
   - `instagram_basic`, `instagram_manage_messages`, `instagram_manage_comments`
   - **Human Agent** (lets a teammate reply by hand up to 7 days after the person's last message)
   - **Business Asset User Profile Access** (shows the name and picture of people who message the Page)
2. Open **App Review, Requests** and continue the request. For each item:
   - **Tell us how your app uses this permission**: paste the matching ".use" text from Getting approved.
   - **Upload screencast**: attach the matching recording.
   - Tick the agreement that you will follow the permission's allowed usage.
3. **App verification details / Reviewer instructions**: paste "Step-by-step instructions for the reviewer" and the notes. Give the reviewer's sign-in from Step 9.
4. **Data handling questions**: paste the four texts from "Data handling questions" (who you share with, what the data is for, how deletion works, how it is protected). Answer the yes or no questions truthfully: the only outside companies that receive platform data are your hosting provider and, only if you turned on the optional AI reply assistant, Anthropic.
5. Press **Submit for review**. Tick "Submit for review".

## After you submit

- **How long:** usually about a week, sometimes several weeks. Meta emails you and shows the result under **App Review, Requests**.
- **Limits:** at most 3 requests in progress at once, and 15 submissions per 30 days for a developer (30 for a business portfolio). Do not resubmit in a hurry.
- **If something is rejected:** Meta says which permission and why. Fix exactly that (usually a screencast that does not show the permission's use, or reviewer instructions that did not work), then resubmit just that item. If you think the reviewer got it wrong, reply in the request with a short explanation; there is a **Dispute** or appeal option on the rejected item.
- **When approved:** switch the app from **Development** to **Live** with the switch at the top of the app dashboard (it asks for the privacy policy and category, which you filled in). Tick "Approved: switch the app to Live". Now anyone can message the campaign and get answers.
- **Every year:** Meta asks the app's admins to complete a **Data Use Checkup** confirming you still use each permission as described. Answer it promptly, or Meta can turn the permissions off.

## What Campaign HQ promises Meta (and does)

These are true of the app as built, and the review texts say only these things:

- Automatic messages (comment replies, keyword replies, broadcasts, the optional AI assistant) only go to people who wrote to the campaign in the last 24 hours. Everyone else is skipped, with the reason shown.
- A teammate's own reply can go out up to 7 days after the person's last message, marked as a human reply (Human Agent).
- One private message per comment, within 7 days of the comment.
- STOP blocks every message after one confirmation; START undoes it. HUMAN pauses automatic replies so a person takes over.
- Nothing is posted publicly except the short public reply under a comment that a staff member set up.
- Anyone can have their data deleted: by message, by email, or from Facebook's settings. Staff do it from Getting approved, Data requests, and the person gets a confirmation code. Gift records the law requires are kept.

## Note

The task that produced this kit pointed at a research note, `docs/research/meta-app-review.md`, which does not exist in this repository. This guide was written from Meta's own developer documentation (read in December 2026) and from what Campaign HQ's code does.
