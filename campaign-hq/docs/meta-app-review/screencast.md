# Screencasts for Meta App Review

Meta's reviewer watches a screen recording for each permission and feature you ask for. It has to show, step by step, a real person using that permission in your app, and the result on Facebook or Instagram. A recording can cover several permissions if each one is clearly shown and named in a caption.

There are two parts:

1. **The in-app part** (Campaign HQ in a browser). A script records it for you, with captions. About 3 minutes.
2. **The phone part** (the Instagram and Messenger apps, and Facebook Login). You film it on a phone or with the phone's screen recorder.

You can upload the same in-app video for several permissions and add the matching phone clip to each, or join them into one video per permission with any video editor.

## Meta's rules for the videos

- At least 1080p. Keep the real screen no wider than 1440 pixels if you can: the script records a 1440 by 810 browser and saves it as 1920 by 1080, so text stays large.
- English captions or narration that say what is happening. Audio is not needed. The script adds captions on screen.
- Show the whole flow from the start: signing in to your app, the button pressed, the Facebook dialog, and the result on Facebook or Instagram.
- Use a test Page or the real Page, with made-up supporters (your teammates' test accounts). Never show real supporters' messages.
- The **Human Agent** recording must be one continuous take, with no cuts.

## Part 1: record the in-app part

You need Campaign HQ running and a sign-in link for an owner or admin.

**Easiest (sample data, phone simulator):**

1. In the `campaign-hq` folder, start a demo copy: `HQ_PORT=4300 HQ_DEMO=1 cargo run -p hq-server`. It prints one-time sign-in links.
2. Run: `HQ_E2E_URL=http://localhost:4300 HQ_E2E_LINK=<the owner link> node tests/e2e/meta-screencast.mjs`
3. The video is saved as `tests/e2e/shots/meta-screencast/meta-app-review.mp4` (and `.webm`). The script prints "ok" for each step it checked.

**With your real Page connected:** add `--live` to use your connected Page instead of the phone simulator for the automation scenes. Add `--login` as well to open a visible browser and record Facebook Login: when the script presses Connect, sign in to Facebook in that window and tick the Page; the script carries on when you are back in Campaign HQ.

Options: `HQ_SCREENCAST_WORD=VOLUNTEER` changes the trigger word (default SIGN). `HQ_SCREENCAST_OUT=<folder>` saves somewhere else. The script needs Playwright and Chromium (`npx playwright install chromium`) and FFmpeg for the mp4.

### What the in-app recording shows

Each line is one caption on screen, in order. The permission each scene proves is in brackets.

| # | Screen | Caption |
| --- | --- | --- |
| 1 | Title card | "<your app name>: How this app uses Instagram and Facebook messaging. Every step below is in our app; the phone part is filmed separately." |
| 2 | Settings, Connections, Instagram and Facebook | "Settings, Connections: an admin connects the campaign's Facebook Page and Instagram account." |
| 3 | The "Connect a Facebook Page and its Instagram" button | "Pressing this opens Facebook Login, where the admin picks the Page and its Instagram account (pages_show_list, instagram_basic)." (with `--login`: the real Facebook Login, then "Back in our app, the Page and Instagram account show as connected.") |
| 4 | Connected accounts | "Each connected account is subscribed to webhooks so new messages and comments arrive in seconds (pages_manage_metadata)." |
| 5 | Automations, Growth tools, New growth tool, Comment to message | "Automations: staff build an automatic reply for people who comment a word on a post." |
| 6 | Account and One post: the post list | "Our app shows the account's recent posts so staff can choose one (pages_read_engagement, instagram_basic)." |
| 7 | Words step | "Only comments with the word SIGN get a reply, once per person." |
| 8 | Public replies step | "A short public reply under the comment, so others can see it was answered (pages_manage_engagement)." |
| 9 | The message step | "And one private message with what they asked for. Meta allows one per comment." |
| 10 | Turn it on | "Automatic messages only go out within 24 hours of the person's last message to us." |
| 11 | Phone simulator | "To show it working here we use our built-in phone simulator. The same steps on a real phone are in the phone recording." |
| 12 | A supporter comments the word | "A supporter comments SIGN. Our reply appears under the comment and the private message arrives (instagram_manage_comments, instagram_manage_messages)." |
| 13 | Inbox, his conversation | "The team inbox: the comment, our automatic replies and his question, in one conversation." |
| 14 | A teammate types a reply and presses Send | "A teammate answers by hand. The reply goes to his Instagram inbox." |
| 15 | He writes HUMAN | "Anyone can write HUMAN: the automatic replies pause and a person takes over." |
| 16 | He writes STOP | "Anyone can write STOP: they get one confirmation and nothing after that, until they write START." / "Done: the confirmation is the last message he gets." |
| 17 | Automations, Broadcasts | "Broadcasts only reach people Meta lets us message: those who wrote in the last 24 hours and did not write STOP. Everyone else is skipped, with the reason shown." |
| 18 | Getting approved, Data requests: search, Delete their data, confirm | "If someone asks us to delete their data, staff find them here." / "Their messages, comments, contact details and notes are deleted for good." / "They get a confirmation code to check it was done." |
| 19 | The deletion status page with the code | "The page where they check the code. Meta's data deletion callback gives the same kind of code." |
| 20 | /legal/privacy, then /legal/data-deletion | "Our privacy policy says what we keep, why, who sees it, how long and how to delete it." / "And how to ask for deletion: by message, by email, or from Facebook's settings." |
| 21 | End card | "Thank you. The phone recording shows the same messages arriving in the Instagram and Messenger apps." |

Before uploading, watch it once. The sample campaign is made up ("Jane Doe for State Senate"); if you recorded on your real copy, check no real supporter's message is on screen.

## Part 2: film the phone part

Use two phones (or one phone and a computer): the **campaign side** is Campaign HQ in a browser, the **supporter side** is a teammate's test account (with a role on the Meta app) in the Instagram and Messenger apps. Turn on the phone's screen recorder. Add captions afterwards in any editor (or narrate in English).

### Shot A: Facebook Login (pages_show_list, business_management, instagram_basic, pages_manage_metadata)

1. Campaign HQ: Settings, Connections, Instagram and Facebook. Press "Connect a Facebook Page and its Instagram".
   Caption: "An admin connects the campaign's Page and Instagram account."
2. Facebook's dialog: continue as yourself, tick the business portfolio, the Page and the Instagram account, and show the list of permissions before pressing Save / Continue.
   Caption: "Facebook asks for each permission. We list the admin's Pages and their business assets so they can pick the campaign's."
3. Back in Campaign HQ: the Page and Instagram account under Connect your accounts. Press **Test**; the checks turn green.
   Caption: "Connected. Test confirms Meta will send us this Page's messages and comments (pages_manage_metadata)."

### Shot B: comment to message on Instagram (instagram_manage_comments, instagram_manage_messages)

1. Supporter side, Instagram app: open the campaign's newest post and comment the trigger word (VOLUNTEER).
   Caption: "A supporter comments VOLUNTEER on the campaign's post."
2. Pull to refresh: the campaign's public reply appears under the comment.
   Caption: "Our short public reply appears under the comment."
3. Open Instagram messages: the private message from the campaign with the sign-up link.
   Caption: "And one private message arrives in their inbox."
4. Campaign side: Inbox, the same conversation with the comment and both replies.
   Caption: "The team sees the whole conversation in Campaign HQ."

### Shot C: the same on Facebook (pages_read_engagement, pages_read_user_content, pages_manage_engagement, pages_messaging)

Repeat Shot B on the campaign's Facebook Page post and in Messenger. Captions as above, naming Facebook and Messenger.

### Shot D: Human Agent (one continuous take, no cuts)

Meta wants to see a person replying after the 24-hour window. Prepare a supporter conversation whose last message is more than 24 hours old (and less than 7 days), then record without stopping:

1. Campaign side: Inbox, open that conversation. Point at the note under the reply box ("You can reply for ... days").
   Caption: "This supporter last wrote more than 24 hours ago. Automatic messages are off; a teammate can still reply by hand for up to 7 days."
2. Type a reply as a person would and press Send.
   Caption: "A staff member answers their question personally."
3. Supporter side: the reply arrives in Messenger (or Instagram).
   Caption: "It arrives in Messenger. Our app marks it as a human agent reply."

### Shot E: STOP and HUMAN on a real phone

1. Supporter side: send HUMAN. Campaign side: the conversation shows "Automation is paused for this person".
   Caption: "Writing HUMAN pauses automatic replies and asks a teammate to answer."
2. Supporter side: send STOP. One confirmation arrives. Comment the trigger word again: no private message comes.
   Caption: "Writing STOP stops every message after one confirmation."

### Shot F: Business Asset User Profile Access

Campaign side: Inbox, a conversation showing the supporter's name and profile picture, then the contact panel.
Caption: "We show the name and picture of people who message the Page, so the team knows who they are talking to. We do not show anything else from their profile."

## Which video goes with which permission

| Permission or feature | In-app scenes | Phone shots |
| --- | --- | --- |
| pages_show_list | 2-3 | A |
| business_management | 2-3 | A |
| pages_manage_metadata | 4 | A (Test) |
| pages_read_engagement | 5-6 | C |
| pages_read_user_content | 12-13 | C |
| pages_manage_engagement | 8, 12 | C |
| pages_messaging | 13-16 | C, E |
| instagram_basic | 3, 6 | A |
| instagram_manage_comments | 8, 12 | B |
| instagram_manage_messages | 12-16 | B, E |
| Human Agent | 14 | D (its own video) |
| Business Asset User Profile Access | 13 | F |

The texts for the "Screencast notes" boxes are in Getting approved (and `submission.md`), one per permission.
