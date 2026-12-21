# What to paste into Meta's App Review

Every box of text you need for the submission is below, one permission at a time. The same texts are on the Instagram and Facebook settings page in Campaign HQ (Settings, Connections, Instagram and Facebook, "Getting approved"), where each one has a Copy button and the campaign's own name and addresses are already filled in. Copy from there if you can.

Anything in [square brackets] is yours to fill in before you paste it. Read each text once before pasting: it has to describe what your copy of Campaign HQ really does, and Meta's reviewers check.

How to read this file:

* Each section is one screen or one permission in Meta's App Review.
* A line in bold says which box the text goes in.
* The grey block under it is the text to paste.

Meta asks that every permission has its own description, so none of them say the same thing. Please do not merge them.

Where Campaign HQ itself fills in a value, it is written like `{{campaign}}`. On the Instagram and Facebook settings page these are replaced with the real values:

| Placeholder | Filled with |
| --- | --- |
| `{{campaign}}` | The committee name from Settings, Campaign (or the campaign name) |
| `{{site}}` | This copy of Campaign HQ's public web address |
| `{{privacy_url}}`, `{{terms_url}}`, `{{deletion_url}}` | The three legal pages |
| `{{deletion_callback}}` | The data deletion callback address |
| `{{email}}` | The contact email under "Getting approved", Legal pages |
| `{{page}}`, `{{instagram}}` | The Facebook Page and Instagram account you connected |

## App settings

These go under App settings, Basic in the app dashboard.

**Display name**

```copy settings.display_name
{{campaign}} Messages
```

**Category**

```copy settings.category
Business and pages
```

**App purpose: which to pick**

```copy settings.purpose
Yourself or your own business
```

**Short description of the app (for App Review "Tell us about your app" and the app's description)**

```copy settings.about
{{campaign}} uses this app to run its own Instagram account and Facebook Page messages from one shared team inbox. When someone comments a word we asked for (for example VOLUNTEER) on one of our posts, or messages us that word, the app sends them one reply that answers what they asked for, such as a volunteer sign-up link. Everything else is answered by a person on our team (or, if we switch it on, by an assistant that only answers from replies our staff wrote and hands anything else to a person). People can reply STOP at any time and we never message them again unless they write START. Writing HUMAN pauses the automatic replies and hands the conversation to a teammate. Automatic messages only go out within 24 hours of the person's last message to us. The app never posts to anyone's timeline and never messages people who did not write to us first.
```

## Permission: pages_show_list

**Tell us how your app uses this permission**

```copy pages_show_list.use
When a campaign administrator clicks "Connect a Facebook Page and its Instagram" in our app (Settings, Connections, Instagram and Facebook), we use pages_show_list to list the Facebook Pages they manage, so they can see which Page and which linked Instagram professional account will be connected to the campaign's team inbox. We only show the list to the person who signed in, and we only keep the Page they connect: its name, ID and access token. The token is stored encrypted and is never shown back to anyone.
```

**Screencast notes**

```copy pages_show_list.screencast
Show the full Facebook Login: the Instagram and Facebook settings page, the "Connect a Facebook Page and its Instagram" button, the Facebook dialog asking for each permission, choosing the Page, and the Page appearing as connected on the Instagram and Facebook settings page.
```

## Permission: pages_manage_metadata

**Tell us how your app uses this permission**

```copy pages_manage_metadata.use
We use pages_manage_metadata for two things on the campaign's own Page. First, to subscribe our app to the Page's webhooks (messages, postbacks, comments on the Page's posts), so new messages and comments reach the team inbox the moment they arrive. Second, to set the Page's Messenger profile when an administrator asks us to: the conversation starters ("ice breakers") and the persistent menu they write on the Instagram and Facebook settings page. We do not change any other Page setting.
```

**Screencast notes**

```copy pages_manage_metadata.screencast
On the Instagram and Facebook settings page, press Test on the connected Page and show the check "Meta sends us its messages" passing (it reads the Page's webhook subscription). Then send a message from a test account and show it arriving in the team inbox a few seconds later.
```

## Permission: pages_messaging

**Tell us how your app uses this permission**

```copy pages_messaging.use
pages_messaging lets {{campaign}} answer people who message our Facebook Page. Staff read and answer these conversations in a shared team inbox inside our app. A small number of automatic replies are sent only when someone asks for them: when a person comments a word we named on one of our posts (we send one private reply to that comment) or messages us that word, they get one message with what they asked for, such as a volunteer sign-up link. Automatic messages only go out inside the 24-hour window after the person's last message. Anyone can reply STOP and we stop messaging them; HUMAN hands them to a teammate and pauses the automatic replies. We never send advertising to people who have not written to us.
```

**Screencast notes**

```copy pages_messaging.screencast
Record a teammate typing a reply in the team inbox and pressing Send, then the same reply arriving in the Messenger app on a phone signed in to a test account. Also run the cURL command from the API Integration Helper (Messenger, API setup) to send a test message, and show it arriving.
```

## Permission: business_management

**Tell us how your app uses this permission**

```copy business_management.use
We request business_management only because pages_messaging and pages_show_list need it: when the campaign's Facebook Page is owned by a business portfolio, Facebook Login needs business_management to list that Page and let us message from it. We do not read, create or change anything else in the business portfolio. Our use is limited to finding and connecting the campaign's own Page for pages_messaging.
```

**Screencast notes**

```copy business_management.screencast
This is shown in the pages_show_list recording: the Facebook Login dialog lists the business-owned Page and it connects.
```

## Permission: pages_read_engagement

**Tell us how your app uses this permission**

```copy pages_read_engagement.use
When a staff member builds an automatic reply to comments, our app shows the Page's recent posts (the text, picture and date) so they can choose which post the reply is for. We read these with pages_read_engagement. We also use it to read the name and profile picture of the people who message or comment, so the team inbox shows who each conversation is with. We do not store the posts; we read them when the staff member opens the post picker.
```

**Screencast notes**

```copy pages_read_engagement.screencast
In Automations, Make a growth tool, Comment to message: show the step "Which post" listing the Page's real recent posts with their text and pictures, and choosing one.
```

## Permission: pages_read_user_content

**Tell us how your app uses this permission**

```copy pages_read_user_content.use
People often comment on the campaign's Facebook posts to ask for something, such as "VOLUNTEER" or "how do I help?". We use pages_read_user_content to read these comments when Facebook sends them to us, so our app can match the word the staff member chose and send that person the one private reply they asked for, and so staff can see the comment next to the conversation in the team inbox. Comments that do not match are only shown to staff.
```

**Screencast notes**

```copy pages_read_user_content.screencast
From a test account, comment VOLUNTEER on a Page post. Then show that comment in our app: the conversation in the team inbox shows the comment and which post it was on.
```

## Permission: pages_manage_engagement

**Tell us how your app uses this permission**

```copy pages_manage_engagement.use
When someone comments the word a staff member chose (for example VOLUNTEER) on a campaign post, our app can answer under their comment with a short public reply, such as "Thanks! We just sent you a message.", so others can see they were answered. Staff write these replies (several versions, picked in turn) when they build the automation, and they can switch public replies off. We use pages_manage_engagement only to publish these replies under comments on the campaign's own Page posts. We do not edit or delete anyone's comments.
```

**Screencast notes**

```copy pages_manage_engagement.screencast
After the test account comments VOLUNTEER, show the public reply appearing under that comment on the Facebook post (open the post in a browser or the Facebook app).
```

## Permission: instagram_basic

**Tell us how your app uses this permission**

```copy instagram_basic.use
We use instagram_basic to read the campaign's own Instagram professional account: its name, username and picture to show which account is connected, and its recent posts and reels so a staff member can choose which post an automatic comment reply belongs to. We do not read any other account's media.
```

**Screencast notes**

```copy instagram_basic.screencast
Show Facebook Login choosing the Instagram account, then the Instagram and Facebook settings page listing it as connected, then the Instagram posts in the "Which post" step of the comment-to-message tool.
```

## Permission: instagram_manage_messages

**Tell us how your app uses this permission**

```copy instagram_manage_messages.use
instagram_manage_messages lets {{campaign}} read and answer direct messages sent to our Instagram account in our team inbox. Staff answer people one by one. When someone comments a word we named on one of our Instagram posts, or sends us that word in a message, the app sends them one private reply with what they asked for (for example a volunteer sign-up link). Automatic messages are only sent inside the 24-hour window after the person's last message. Anyone can reply STOP to stop all messages, or HUMAN to reach a person; we honour both at once.
```

**Screencast notes**

```copy instagram_manage_messages.screencast
Record a teammate replying to an Instagram conversation in the team inbox, then the reply arriving in the Instagram app on a phone signed in to a test account. Also run the cURL command from the API Integration Helper (Instagram, API setup with Facebook login) and show it arriving.
```

## Permission: instagram_manage_comments

**Tell us how your app uses this permission**

```copy instagram_manage_comments.use
We use instagram_manage_comments to receive comments on the campaign's own Instagram posts and reels. When a comment contains the word a staff member chose, our app sends that person one private reply by direct message and, if the staff member turned it on, a short public reply under the comment (for example "Sent you a message!"). Staff can also see the comment and which post it was on in the team inbox. We do not hide, edit or delete comments.
```

**Screencast notes**

```copy instagram_manage_comments.screencast
From a test Instagram account, comment VOLUNTEER on one of the campaign's posts. Show the public reply under the comment in the Instagram app, the private message arriving in that account's inbox, and the comment in our team inbox.
```

## Feature: Human Agent

**Tell us how your app uses this feature**

```copy human_agent.use
Our staff often cannot answer a question within 24 hours, for example a volunteer asking on Friday night about a Monday event. The Human Agent tag lets a teammate send their own, hand-written reply up to 7 days after the person's last message. Our app only adds the tag to replies a person types and sends from the team inbox. Automatic replies and broadcasts never use it: they stop at 24 hours. People who replied STOP get nothing, with or without the tag.
```

**Screencast notes**

```copy human_agent.screencast
In one continuous take: open a conversation in the team inbox whose last message from the person is more than 24 hours old (above the reply box the inbox says "You can reply for ..." and that automations have to wait until they write again), type a reply, press Send, then pick up the phone and show it arriving in the Messenger or Instagram app.
```

## Feature: Business Asset User Profile Access

**Tell us how your app uses this feature**

```copy profile_access.use
When someone messages or comments on the campaign's Page or Instagram account, our app reads their name and profile picture once, so staff can see who they are talking to in the team inbox instead of a number. We store the name and picture address with the conversation and nothing else from their profile. If the person asks us to delete their data, these go with it.
```

## Reviewer instructions

These go in App verification, "Provide instructions" (or "Reviewer instructions" in the newer flow). Make the reviewer's sign-in first: see "Give the reviewer a way in" in README.md.

**Step-by-step instructions for the reviewer**

```copy reviewer.steps
Our app is a web app. Open it in any browser: {{site}}

1. Sign in with the email and password below (Settings, People, this account is an Administrator).
2. The campaign's Facebook Page ({{page}}) and Instagram account ({{instagram}}) are already connected. You can see them at Settings, Connections, Instagram and Facebook. To test Facebook Login yourself, click "Connect a Facebook Page and its Instagram" there.
3. See the automatic comment reply: go to Automations. The automation "Comment VOLUNTEER" is on. From your own Facebook or Instagram test account, comment the word VOLUNTEER on any recent post of {{page}} or {{instagram}}. Within a few seconds you get a short public reply under the comment and a private message with a sign-up link.
4. See the team inbox: in our app, open Inbox. Your conversation is at the top. Type a reply and press Send; it arrives in your Messenger or Instagram inbox.
5. Opt-out: reply STOP in Messenger or Instagram. You get one confirmation and nothing after that. Reply START to undo it.
6. Talking to a person: reply HUMAN. The automatic replies pause and the conversation is marked for the team in our Inbox.
7. Data deletion: our privacy policy is at {{privacy_url}} and the deletion page at {{deletion_url}}. Staff can delete a person's data at Settings, Connections, Instagram and Facebook, "Data requests".

Sign-in email: [the reviewer's email]
Password: [the reviewer's password]
```

**Notes for the reviewer (if there is an extra notes box)**

```copy reviewer.notes
Automatic replies only answer people who wrote to us first, and only within 24 hours of their last message. The trigger word for testing is VOLUNTEER (comment it on a post or send it in a message). If you need anything else to test, write to {{email}} and we will answer within one working day.
```

## Data handling questions

These are the Data handling section of the submission. Answer them truthfully for your own campaign. The answers below are right for a standard copy of Campaign HQ run by the campaign itself.

**Do you share or transfer platform data with third parties?**

```copy data.sharing
Only with service providers that run the app for us: our hosting provider stores the app's data, and, only if we switch on the optional AI assistant, the text of a conversation is sent to Anthropic (the maker of Claude) so it can answer from answers our staff wrote and approved, or hand the conversation to a person. We do not sell platform data or share it with advertisers or data brokers.
```

**What is the data used for?**

```copy data.purpose
To answer people who write to {{campaign}} on Instagram and Facebook, to send them what they asked for (for example a volunteer sign-up link), and to remember who asked us to stop messaging them. Nothing else.
```

**How can people ask for their data to be deleted?**

```copy data.deletion
Three ways: (1) remove our app in their Facebook settings and click "Send request", which reaches our data deletion callback ({{deletion_callback}}) and deletes what we hold about that Facebook account; (2) send us a message saying they want their data deleted; (3) email {{email}}. Staff delete the person's messages, comments and contact details with the "Data requests" tool in our app and give them a confirmation code they can check at {{deletion_url}}. The steps are in our privacy policy: {{privacy_url}}.
```

**Data security (who can see the data and how it is protected)**

```copy data.security
Only signed-in campaign staff can see messages, and what each person sees depends on their role. Access tokens and the app secret are stored encrypted. Every incoming webhook is checked against the app secret's signature before it is read. All traffic uses HTTPS. Copies of raw webhook deliveries are deleted after 30 days.
```

## Addresses for the app dashboard

Getting approved (Settings, Connections, Instagram and Facebook) shows these with your real address filled in. They are listed here so you know where each goes.

**Privacy policy URL (App settings, Basic)**

```copy url.privacy
{{privacy_url}}
```

**Terms of service URL (App settings, Basic)**

```copy url.terms
{{terms_url}}
```

**User data deletion: callback URL (App settings, Basic, User data deletion, "Data deletion callback URL")**

```copy url.deletion_callback
{{deletion_callback}}
```

**Deauthorize callback URL (Facebook Login for Business, Settings)**

```copy url.deauthorize
{{deauthorize}}
```

**Webhook callback URL (Messenger settings, and Instagram webhooks)**

```copy url.webhook
{{webhook}}
```

**Valid OAuth redirect URI (Facebook Login for Business, Settings)**

```copy url.redirect
{{redirect}}
```
