# Campaign scheduling: how a candidate's day is really run, and what our Schedule area should do

Research note for Campaign HQ. Written 2026-12-20.

Tags used throughout: **[VERIFIED]** = read on a primary source in this session (an official file from Google, the FEC, Mobilize or a published standard, fetched from its own GitHub repository). **[REPORTED]** = from a search-result summary of the linked page, or from another secondary source; the page itself was not opened. **[UNSURE]** = practitioner convention or background knowledge not confirmed on any source this session. Section 4 and every "Suggested default" column are proposals for our product, not findings.

## Bottom line

1. **One calendar, one inbox, one gatekeeper.** Every source found says the same thing: all requests for the candidate's time go through the scheduler, and the candidate's stock answer is to check with the scheduler [REPORTED] ([Masterclass](https://www.masterclass.com/articles/what-is-a-campaign-manager), [Libertarian campaign manual](http://marketliberal.org/LP/Docs/2001%20Libertarian%20Political%20Action.pdf), [American Majority](https://www.americanmajority.org/?p=4939)). A four-person team has no scheduler, so the app has to play that role: a Requests inbox, conflict warnings and briefing nags are P0, not extras.
2. **The candidate needs a "Today" screen, not a calendar grid.** The working artefact on real campaigns is the daily schedule with accurate travel times, time to eat and rest, and a staff contact for each stop [REPORTED] ([NFIB guide](https://assets.nfib.com/nfibcom/Small-Business-Guide-to-Running-for-Office-2020-web.pdf)). Build that as her home view: what is next, when to leave, who to call, what to wear, what to ask for.
3. **Call time is the biggest standing block and must be protected.** Guidance found ranges from 4 to 5 hours a week (local race, no staff) to 2 to 4 hours a day [REPORTED] ([ActBlue](https://www.actblue.com/?p=8741), [Numero](https://www.numero.ai/blog/best-practices-for-call-time), [Campaign Deputy](https://www.campaigndeputy.com/how-to-plan-a-call-time-schedule-for-a-state-legislature-race/)). Make the weekly call-time target a setting and show progress against it.
4. **ActBlue now ships its own free Call Time product** that builds donor lists from the campaign's ActBlue history [REPORTED] ([ActBlue help](https://help.actblue.com/hc/en-us/getting-started-with-call-time), [product page](https://www.actblue.com/products/call-time/)). Our call-time block should open a call list either in our app or in ActBlue. Decide which before building a dialer screen.
5. **Call lists may only use the campaign's own donors.** The FEC's own API documentation says contributor lists from FEC data cannot be used "to solicit donations" [VERIFIED] ([openFEC docs.py](https://github.com/fecgov/openFEC/blob/develop/webservices/docs.py)). Never fill a call list from FEC downloads of other committees' donors. The rule itself is covered in the sibling note `compliance.md` (section 3.5).
6. **Two-way Google Calendar sync is fully supported by the official API**, with incremental sync tokens, webhooks, edit-conflict detection and narrow permission scopes [VERIFIED] ([Calendar v3 discovery document](https://github.com/googleapis/google-api-go-client/blob/main/calendar/v3/calendar-api.json), [Google sync samples](https://github.com/googleworkspace/java-samples/tree/main/calendar/sync)). The recommended design is in section 4.11.
7. **Do not leave the Google connection in "Testing".** Google's own client README says a refresh token from an app in Testing status with an external user type expires in 7 days [VERIFIED] ([google-api-nodejs-client README](https://github.com/googleapis/google-api-nodejs-client/blob/main/README.md)). A candidate who has to reconnect every week will stop using it. Plan Google's app review alongside Meta's. Which Calendar scopes trigger the heavier review is [UNSURE] and needs one check on Google's site.
8. **The request names two calendars.** "Jackie's Google Calendar" and "a candidate's Google Calendar" may be one person or two. Build the connection as "any number of linked Google accounts, each calendar set to Two-way or Busy only", and ask the founders which it is.
9. **Election and finance deadlines differ by state and by office, so do not hardcode them.** For federal races the FEC publishes reporting and election dates through an API with an iCalendar export [VERIFIED] ([openFEC dates.py](https://github.com/fecgov/openFEC/blob/develop/webservices/resources/dates.py)). For state and local races a person enters each date once from the official state calendar, with a source link. Election Day itself can be computed.
10. **Nothing found ties the schedule to the briefing, the call list and the money raised in one place.** Mobilize and NGP VAN handle volunteer sign-ups, Google Calendar holds time blocks, ActBlue holds donations. That join is where our Schedule area earns its place.

## How this was researched, and its limits

Read this before relying on anything below.

- **Page reading was blocked.** The page reader could not reach campaign-training sites in this session. traindems.org and cn4partners.com both failed as hosts outside the session's network allowlist, so I stopped trying further sites. Those hosts would need to be allowed for a second pass.
- **Search ran out.** 16 web searches ran, then the search budget shared by the whole workflow was used up. Searches that did not run: the Campaign Workshop scheduler episode, the Congressional Management Foundation scheduling guide, American Majority, the runforoffice.org calendar page, Google's OAuth scope tiers, and all follow-ups.
- **GitHub worked.** Official machine-readable API descriptions and source files were fetched directly: Google's Calendar v3 discovery document (revision 20261207), Google's Calendar sync samples, Google's Node.js, Python and Java client libraries, Google's Civic Information discovery document, the FEC's openFEC source, Mobilize's API documentation and the OSDI event standard.
- **Statutes were not re-read by me.** The legal database tool had reached its daily limit. The sibling note `campaign-finance-dashboard.md` did read the federal regulation this session, and section 5.4 points to it.

The result: **API facts are solid; campaign-practice facts are mostly [REPORTED] from search summaries.** I could not read anything from Wellstone / re:power, the text of Campaign Workshop's material, Arena's toolbox, or the NGP VAN and Mobilize help centers, and I could not collect first-hand staff commentary about tools. Those gaps are listed again under Open questions.

## 1. The scheduler's job and the standard artefacts

### 1.1 The job

| What the scheduler does | Evidence |
| --- | --- |
| Owns the candidate's itinerary every day; keeps the daily, weekly and advance (long-range) schedule; sends the schedule to staff; reviews invitations; arranges a surrogate or another form of contact when the candidate cannot attend | [REPORTED] scheduler job posting on [Jobs That Are Left](https://groups.google.com/g/jobsthatareleft/c/ToZPV49WL3Q/m/GazHxJ-zBgAJ) |
| Compiles and organizes all scheduling requests, and runs the cross-team process that produces briefing materials for the candidate | [REPORTED] 2026 gubernatorial campaign [scheduler posting](https://careersingovernment.com/job/2305229/jocelyn-benson-for-governor-scheduler/) |
| Balances fundraising, media, field events, political engagements and personal time | [REPORTED] [scheduling director posting](https://jobs.arena.run/jobs/scheduling-director-recs-rrj-mi39h31-bs-s/) on Arena's job board |
| Is the single door: all requests for the candidate's time go through the scheduler, who sets priorities with the campaign manager and the candidate | [REPORTED] [Masterclass](https://www.masterclass.com/articles/what-is-a-campaign-manager) |
| Makes sure the candidate's time serves the goals in the campaign plan, and schedules by strategic value instead of filling the calendar for photos | [REPORTED] [NDI campaign planning manual](https://www.ndi.org/sites/default/files/Afgh-campaign-planning-manual-ENG.pdf), [Political Marketer](https://politicalmarketer.com/guidance-on-political-campaign-strategies/) |
| Turns invitations down tactfully. The candidate's automatic answer to any ask is "Please check with my scheduler" (wording as reported) | [REPORTED] [Libertarian campaign manual, 2001](http://marketliberal.org/LP/Docs/2001%20Libertarian%20Political%20Action.pdf). The candidate should not handle scheduling requests herself: [American Majority](https://www.americanmajority.org/?p=4939) |
| Seeks out the right events instead of only reacting to invitations | [REPORTED] [Congressional Management Foundation](https://www.congressfoundation.org/resources-by-topic/314) (written for congressional offices) |
| Plans with the candidate about a week at a time, including the personal schedule. Collects birthdays, weddings, graduations and similar dates early and schedules around them | [REPORTED] [Green Party campaign manual](https://www.gp.org/campaign_manual), [Libertarian manual](http://marketliberal.org/LP/Docs/2001%20Libertarian%20Political%20Action.pdf) |
| Starts with a conversation with the candidate before building any schedule | [REPORTED] [CN4 Partners scheduling one-pager](https://cn4partners.com/wp-content/uploads/2019/01/THRIVE-Scheduling-One-Pager-final.pdf) |
| For someone already in office: decides early whether the official office and the campaign keep one schedule or two, and keeps political requests apart from official ones | [REPORTED] [National Governors Association guide](https://www.nga.org/wp-content/uploads/2018/09/Schedule-During-Campaign.pdf) |

On a small campaign there is usually no dedicated scheduler; the manager, one staffer or the candidate does it [UNSURE]. That matches this team (two founders, one staffer, the candidate).

### 1.2 The daily schedule ("day sheet", "tick-tock")

What the sources say:

- The scheduler prepares a daily schedule for the candidate and staff and works with the driver and advance staff. Travel times from event to event have to be on it and be accurate, and the day has to leave time to rest and eat [REPORTED] ([NFIB guide](https://assets.nfib.com/nfibcom/Small-Business-Guide-to-Running-for-Office-2020-web.pdf)).
- A "tick tock" is a detailed schedule showing where every member of the team, including the candidate, will be through the day. The one source found uses it for Election Day, with the candidate's stops timed for visibility and media, and says it exposes gaps and conflicts early [REPORTED] ([runforoffice.org](https://www.runforoffice.org/how-to-run-for-office/get-out-the-vote)).
- Advance staff exist to hand the candidate the critical information briefly and to anticipate what she needs during an appearance [REPORTED] ([Campaigns & Elections, "The Art of Advance"](https://campaignsandelections.com/industry-news/the-art-of-advance)).

What a day sheet line normally carries [UNSURE, convention]: start and end time; what it is; address; who is staffing and their mobile number; who to find on arrival; drive time to the next stop and the time to leave; what to wear; one line on her role (remarks, questions, the ask); whether press is expected. The header carries the date, who is driving, and key phone numbers. Paper copies go stale, so the sheet needs a visible "printed at" time.

### 1.3 The event briefing memo

- The National Democratic Training Committee (NDTC) publishes an "Event Briefing Memo Example": a document that prepares the candidate for an upcoming event and lays out the event schedule, location, attendees and the candidate's role, so she knows the key people to engage and the logistics [REPORTED] ([NDTC](https://traindems.org/resources/event-briefing-memo-example)). Its glossary says the event briefing memo orients the candidate, staff, key volunteer leaders and finance committee members [REPORTED] ([NDTC glossary](https://traindems.org/glossary)).
- NDTC has a separate briefing for one-on-one or small-group meetings covering logistics, attendees and objectives [REPORTED] ([meeting briefing template](https://traindemocrats.org/resources/meeting-briefing-memo-template), [example](https://traindems.org/resources/political-meeting-briefing-example)), and an "Event Memo Rubric" for fundraising staff built around key guests and issues [REPORTED] ([NDTC](https://traindems.org/resources/event-memo-rubric)).
- A non-campaign comparison, a university president's briefing memo, has explicit fields for event location, attendees and audience, advised attire, the speaker's role and an agenda with arrival times [REPORTED] ([Gonzaga University](https://www.gonzaga.edu/about/president-leadership/presidential-requests/briefing-memo)).
- I could not read the NDTC documents themselves, so their exact field labels are unknown. The fields named in the brief for this research (purpose, run of show, attendees, talking points, the ask, staff lead, attire, press, logistics) are the usual set [UNSURE, convention]. Section 4.4 turns them into plain-English fields.

### 1.4 The scheduling request form, and saying yes or no

- Elected officials' offices publish scheduling request forms. A typical one asks for name, title, organization, phone, email, requested date, event details and number of attendees [REPORTED] ([example](https://dondavis.house.gov/contact/scheduling-request)). One office asks requesters to allow 5 to 7 business days for processing [REPORTED] ([example](https://mannion.house.gov/services/event-request)). Some send media requests to a separate address instead of the form [REPORTED] ([example](https://vanduyne.house.gov/scheduling-requests)). Offices commonly state that not every request can be filled [REPORTED] (same search).
- The decision belongs to the scheduler with the manager and the candidate (section 1.1). Outcomes named in the sources: accept, decline tactfully, or send a surrogate or another form of contact [REPORTED] ([Jobs That Are Left posting](https://groups.google.com/g/jobsthatareleft/c/ToZPV49WL3Q/m/GazHxJ-zBgAJ), [Libertarian manual](http://marketliberal.org/LP/Docs/2001%20Libertarian%20Political%20Action.pdf)).
- Usual practice [UNSURE, convention]: log every request the day it arrives, acknowledge it, review all open requests at one weekly scheduling meeting against the plan (votes, money, press, volunteers), answer every requester, and for a yes immediately collect what the briefing needs and name a staff lead.

### 1.5 The long-range calendar

- Keep one shared calendar that holds every date that matters to the campaign, and plan within the limits of the candidate's and the staff's time [REPORTED] ([IAFF campaign calendar guide](https://www.iaff.org/wp-content/uploads/Campaign_Calendar_2023.pdf)).
- The scheduler keeps an advance (long-range) schedule beside the daily and weekly ones [REPORTED] ([Jobs That Are Left posting](https://groups.google.com/g/jobsthatareleft/c/ToZPV49WL3Q/m/GazHxJ-zBgAJ)).
- Usual contents [UNSURE, convention]: Election Day and early voting; filing and finance-report deadlines; fundraising quarter ends; debates and forums; fixed community dates (parades, fairs, party dinners); the candidate's personal blackout dates.

### 1.6 Drive time and buffers

Accurate travel time on the schedule, and room to eat and rest, are stated requirements [REPORTED] ([NFIB guide](https://assets.nfib.com/nfibcom/Small-Business-Guide-to-Running-for-Office-2020-web.pdf)). One call-time software vendor suggests a five-minute buffer between call blocks for notes [REPORTED] (Campaign Deputy, one of [these](https://www.campaigndeputy.com/call-time-software-for-mayoral-candidates/) [two guides](https://www.campaigndeputy.com/how-to-plan-a-call-time-schedule-for-a-state-legislature-race/)). I found no campaign source giving standard buffer lengths, so the defaults in section 4.6 are ours.

### 1.7 Call time, and how many hours a week

Call time is the candidate's dedicated hours for one-to-one fundraising calls. NDTC calls it the "engine" of a campaign and says it typically produces 60 to 70 percent of a campaign's total revenue [REPORTED] ([NDTC](https://traindems.org/articles/what-is-call-time-candidate-guide)).

| Source | Who it is written for | What it says | Tag |
| --- | --- | --- | --- |
| [ActBlue](https://www.actblue.com/?p=8741) | Local or state legislative race without full-time staff | Four to five hours a week of fundraising outreach is enough to build momentum | [REPORTED] |
| [Numero](https://www.numero.ai/blog/best-practices-for-call-time) (call-time software vendor) | Campaigns in general | Plan 2 to 4 hours a day, 10 to 30 hours a week | [REPORTED] |
| [Campaign Deputy](https://www.campaigndeputy.com/how-to-plan-a-call-time-schedule-for-a-state-legislature-race/) (vendor) | State legislature race | Block 3 to 4 hours of call time daily | [REPORTED] |
| ["Call Time" blog](https://medium.com/call-time/how-do-i-create-a-political-fundraising-strategy-part-ii-ee93f2f054ef) | Planning math | Assume about $250 raised per hour of call time; $75,000 over 30 weeks works out to about 10 hours a week | [REPORTED] |
| [NOTUS reporting](https://min.house.gov/media/in-the-news/struggle-being-no-corporate-pac-money-democrat) | Sitting members of Congress | Members or their teams report about 10 to 20 hours a week | [REPORTED] |
| [HuffPost, 2013](https://www.huffingtonpost.ca/2013/01/08/call-time-congressional-fundraising_n_2427291.html) | New House members (party committee model schedule) | Four hours of call time plus one hour of "strategic outreach" in a nine to ten hour day. The same article also reports a version with three hours | [REPORTED], old |

When to schedule it: an analysis of more than 50,000 calls found weekday evenings and Sunday evenings work well and that 8 to 9 pm is often too late [REPORTED] ("Call Time" blog, [first analysis](https://medium.com/call-time/data-driven-the-best-time-to-schedule-call-time-e7fa2c5ecd59), [2020 edition](https://medium.com/call-time/the-best-time-for-call-time-2020-edition-cc249254e009)).

NDTC's own hours-per-week figure, if it gives one, was not visible in search results. Its guide points to a fundraising plan template for deciding how much call time to schedule per quarter [REPORTED] ([NDTC](https://traindems.org/articles/what-is-call-time-candidate-guide)).

## 2. What is on a candidate's calendar

Typical lengths below are **suggested defaults for our product**. Only the call-time range is sourced; every other length is [UNSURE]. The event names in Mobilize's own list are a useful check on vocabulary: `CANVASS`, `PHONE_BANK`, `TEXT_BANK`, `MEETING`, `COMMUNITY`, `FUNDRAISER`, `MEET_GREET`, `HOUSE_PARTY`, `VOTER_REG`, `TRAINING`, `DEBATE_WATCH_PARTY`, `RALLY`, `TOWN_HALL`, `OFFICE_OPENING`, `SIGNATURE_GATHERING`, `VISIBILITY_EVENT` and more [VERIFIED] ([Mobilize API](https://github.com/mobilizeamerica/api)).

| Kind | Suggested default length | What the record needs beyond time and place |
| --- | --- | --- |
| Call time | 2 hours, repeating (sources say 2 to 4 hours a day for full-time candidates, section 1.7) | Weekly target, which call list, who is staffing the calls, goal in calls and dollars, results afterward, follow-ups owed |
| Fundraiser or house party | 2 hours; candidate present 60 to 90 minutes | Hosts, money goal, suggested giving levels, the ActBlue page or ref code, guest list with giving history, who makes the ask, length of remarks, who collects checks, whether the home address stays hidden |
| Donor meeting (one-on-one) | 45 minutes | Who, giving history, the ask amount, relationship notes |
| Meet and greet | 1.5 hours | Host, expected crowd, who runs the sign-in sheet, length of remarks, materials to bring |
| Canvass launch and door knocking | Launch 30 minutes; a door-knocking shift 2.5 to 3 hours | Staging location, who launches, the volunteer sign-up link, expected volunteers, weather plan |
| Phone bank or text bank | 2 hours | Place or video link, script, host |
| Forum or debate | 2 hours, plus arrive 30 minutes early, plus a separate prep block | Sponsor, format and rules, moderator, who else is on stage, topics, time limits, livestream |
| Endorsement interview | 45 minutes | Organization, who is on the panel, questionnaire due date, what they care about |
| Press and media | Interview 30 minutes; editorial board 60 minutes; press conference 45 minutes | Outlet, reporter, topic, live or recorded, talking points, staff on hand |
| Community event (parade, fair, service, town committee) | 1.5 hours | Organizer, her role (attend, speak, march), who to greet, what to wear |
| Staff meeting or prep time | 45 minutes | Agenda, who attends |
| Recording (video or photo shoot) | 2 hours | Script, location, what to wear, crew contact |
| Personal and family | Any | Hidden details, "do not book" |
| Travel | Worked out from drive time | From, to, driver, minutes |
| Deadlines (filing, finance report, election dates) | All day | What is due, who files, official source link, reminders |

## 3. What existing tools offer, and what breaks

### 3.1 Tools

| Tool | What it gives a candidate's schedule | Gap for us | Evidence |
| --- | --- | --- | --- |
| **Google Calendar** (the default everywhere) | Shared calendars with roles: see free/busy only, read, write, write without seeing private details, owner. Per-event visibility, per-user reminders (up to 5 per event), free-text location and description, named colour labels | No request intake, no structured briefing, no travel logic, no "what changed" view, no link to money or call lists | [VERIFIED] role and field definitions in the [Calendar v3 discovery document](https://github.com/googleapis/google-api-go-client/blob/main/calendar/v3/calendar-api.json) |
| **NGP VAN / EveryAction events** | Events with a type, shifts, roles, locations and sign-ups; each sign-up has a status; valid statuses depend on the event type | Built for volunteer and attendee management, not the candidate's day | [REPORTED] endpoint and field names read in the open-source Parsons client ([events.py](https://github.com/move-coop/parsons/blob/main/parsons/ngpvan/events.py), [signups.py](https://github.com/move-coop/parsons/blob/main/parsons/ngpvan/signups.py)), not in NGP VAN's own documentation |
| **MiniVAN** | NGP VAN's door-knocking app. Not a scheduling tool | Not relevant to the candidate's calendar | [UNSURE] |
| **Mobilize** | Public event pages with sign-ups: 28 listed event types, several timeslots per event with a capacity each, public or private visibility, a separately hidden address, accessibility notes, virtual events. Each sign-up is `REGISTERED`, `CANCELLED` or `CONFIRMED` and can be marked attended. An organization's public events can be read through the API without a key, at up to 15 reads a second per IP. Creating or changing events through the API is restricted and needs approval from Mobilize | A volunteer RSVP tool. It has no private candidate calendar, briefing or travel | [VERIFIED] [Mobilize API documentation](https://github.com/mobilizeamerica/api), last changelog entry 2024-03-27 |
| **OSDI event standard** (the data format Mobilize says it aligns its field names with) | Shows what the sector's tools agree an event is: an internal `name` and a public `title`; `status` of confirmed, tentative or cancelled; an IANA `timezone_identifier`; `capacity`; ticket levels with totals raised; a location that can be shown only to people who RSVP; reminders by email or SMS | A format, not a tool. Useful as a checklist for our event record | [VERIFIED] [OSDI events](https://github.com/opensupporter/osdi-docs/blob/gh-pages/events.md), [Mobilize API, "OSDI compliance"](https://github.com/mobilizeamerica/api) |
| **ActBlue Call Time** | Built into ActBlue, free for eligible campaigns. Donor lists come from the campaign's ActBlue contribution history with each donor's giving record shown before the call; each contact has a call-time status. Not available to campaigns on Raise by ActBlue or with more than 1 million past contributions | Not a calendar. Does not know when call time is scheduled | [REPORTED] [ActBlue help](https://help.actblue.com/hc/en-us/getting-started-with-call-time), [product page](https://www.actblue.com/products/call-time/) |
| **NGP VAN Call Time Mobile**, **Numero**, **Campaign Deputy** | Call-time apps for working a donor list | Same gap | [REPORTED] ([NGP VAN](https://www.ngpvan.com/blog/political-call-time-fundraising/), [Numero](https://www.numero.ai/blog/best-practices-for-call-time), [Campaign Deputy](https://www.campaigndeputy.com/call-time-software-for-mayoral-candidates/)) |
| **Scheduling request forms** | Web forms on officials' sites that collect requests (section 1.4) | The form is only the front door; tracking the answer happens elsewhere | [REPORTED] |
| **Calendly-style booking, Google appointment schedules** | A link where someone picks a free slot for a one-on-one | Fits donor coffees and volunteer one-on-ones, not the master schedule. Features, limits and prices not checked | [UNSURE] |
| **Cal.diy** (open-source edition of Cal.com) | MIT-licensed, self-hosted booking pages. Its own README says it is "strictly recommended for personal, non-production use", with teams, workflows and single sign-on removed | Not something to embed in a product a campaign depends on. A simple booking link is easier to build ourselves | [VERIFIED] [Cal.com repository README](https://github.com/calcom/cal.com) |
| **Airtable, Notion, spreadsheets** | Request logs and long-range trackers | No time grid, no phone alerts, no sync with the candidate's calendar | [UNSURE] |

### 3.2 What breaks in practice

I could not gather staff accounts this session. The list below combines verified product behaviour with common failure patterns, each tagged.

1. **Double bookings.** Requests arrive by email, text, direct message and in person; two people each say yes [UNSURE]. Every training source's answer is a single gatekeeper (section 1.1).
2. **The candidate does not see changes.** In Google Calendar reminders belong to each person separately ("reminders for the authenticated user") [VERIFIED] ([discovery document](https://github.com/googleapis/google-api-go-client/blob/main/calendar/v3/calendar-api.json)). A staffer moving an event on a shared calendar does not produce an alert on her phone unless she is a guest and updates are sent [UNSURE]. Nothing in Google Calendar shows "what changed today" [UNSURE].
3. **No briefing in the invite.** A Google event has one free-text `description` (HTML allowed) and up to 25 file attachments [VERIFIED] (same source). Briefings pasted there go stale, and attached files need sharing permission to open on a phone [UNSURE].
4. **Time zones.** Each Google event stores its own start and end, with an optional IANA time zone; all-day events are stored as dates [VERIFIED] (same source). Events created by staff in another zone, or viewed on a travelling phone, show at surprising times [UNSURE].
5. **Private and personal time.** With read access, "private events will appear ... but event details will be hidden" [VERIFIED] (same source). Staff see a block with no explanation, or see nothing because her personal life is on a calendar they cannot open, and book over it.
6. **Deleted events vanish.** When an event is deleted, Google only guarantees to return its id [VERIFIED] (same source). Unless we keep our own copy, nobody can tell what was removed.
7. **The link quietly dies.** Google refresh tokens stop working when access is revoked, after 6 months unused, when the account holds too many tokens, or after 7 days if the app is in Testing [VERIFIED] ([google-api-nodejs-client README](https://github.com/googleapis/google-api-nodejs-client/blob/main/README.md)). Sync stops and nobody notices until a missed event.
8. **Volunteer tools drift from the schedule.** An update to a Mobilize event's time or place through its API emails the attendees by default [VERIFIED] ([Mobilize API](https://github.com/mobilizeamerica/api)). If the candidate's schedule moves but the public sign-up page does not, volunteers arrive at the old time [UNSURE, inference].
9. **Last-minute changes.** The printed sheet is wrong by mid-morning and the real system becomes a group text [UNSURE].

## 4. Spec for our Schedule area

### 4.1 Principles

1. One schedule is the truth. Google Calendar is a mirror of it that the candidate can also edit.
2. The candidate sees a day, not a grid. Staff see the grid.
3. Every event answers five questions: where, when to leave, who is with me, what am I doing, what am I asking for.
4. Nothing reaches the schedule without a yes from a named person, and nothing leaves it silently.
5. The app never emails or invites anyone through Google Calendar.

### 4.2 Plain-English labels

| Thing | Label to use | Avoid |
| --- | --- | --- |
| Tabs under Schedule | Today, Week, Month, List, Requests, Key dates | Agenda, Intake, Compliance calendar |
| Main button | Add to schedule | New event, Create |
| Tentative event | Hold | Tentative, Pencilled |
| Firm event | Confirmed | Booked, Locked |
| Briefing memo | Briefing ("What you need to know") | Memo, Advance packet |
| Run of show | Step by step | Run of show, Tick-tock |
| Staff lead | Who is with you | Staff lead, Body person |
| On-site contact | Who to find when you arrive | POC |
| Departure time | Leave by | Wheels up |
| Attire | What to wear | Attire |
| The ask | What you are asking for | The ask |
| Travel buffer | Drive time | Buffer, Transit |
| Request decisions | Yes, add it / No, send regrets / Send someone else / Not yet | Approve, Reject, Surrogate, Defer |
| Privacy | Whole team can see / Senior staff only / Just me (shows as Busy) | Visibility, ACL |
| Sync state | "In step with Google Calendar. Last checked 2 minutes ago." / "Google Calendar is disconnected. Reconnect" | Sync error 410 |
| Candidate buttons | Directions, Call [name], Open briefing, Start calls, Running late, I can't make this, Got it | |

### 4.3 Default event types

Tones are the UI kit's names (`campaign-hq/docs/UI-KIT.md`). One tone per family keeps the week readable; the icon tells types apart inside a family.

| Type (label) | Family tone | Default length | Extra fields shown |
| --- | --- | --- | --- |
| Call time | mint | 2 h, weekly repeat | Call list, goals, results |
| Fundraiser | mint | 2 h | Money goal, ActBlue page or ref code, hosts |
| Donor meeting | mint | 45 min | Ask amount, giving history |
| Door knocking | sky | 30 min launch or 3 h shift | Sign-up link, staging place |
| Meet and greet | sky | 1 h 30 | Host, crowd size |
| Community event | sky | 1 h 30 | Organizer, her role |
| Phone bank | sky | 2 h | Sign-up link or video link |
| Forum or debate | lavender | 2 h | Format, who else is on stage |
| Endorsement interview | lavender | 45 min | Organization, questionnaire due date |
| Press | peach | 30 min | Outlet, reporter, topic |
| Recording | peach | 2 h | Script, crew contact |
| Staff meeting | butter | 45 min | Agenda |
| Prep time | butter | 1 h | What it is prep for |
| Personal | slate | Any | Details hidden from the team |
| Drive | sand | Worked out | From, to, driver |
| Deadline | rose | All day | What is due, who files, source link |

### 4.4 The event record and the briefing

Core fields: title, type, status (Hold, Confirmed, Cancelled), start, end, the event's own time zone, all-day flag, repeat rule, place name, street address, room or entrance, parking note, video link, "hide the address on shared links" (private homes), privacy, who is with you (person and mobile), who to find on arrival (name and mobile), drive time before and after in minutes, created by, last changed by, and a change history.

Who can change what: staff add and edit; the candidate can add Personal time, press "I can't make this" (which alerts staff and does not delete anything) and answer "Ask the candidate" cards; everyone else reads.

Briefing fields, in the order the candidate reads them:

1. **What this is** (one sentence) and **why it matters** (votes, money, press, volunteers, courtesy).
2. **When**: arrive by, starts, you speak at, ends, leave by.
3. **Who will be there**: crowd size; people to greet or thank, each with one line; other candidates and officials; for fundraisers, donors with their giving history (senior staff and candidate only).
4. **Your part**: mingle only, remarks (minutes), questions, panel.
5. **Step by step**: timed lines, each with an owner.
6. **What to say**: three points, a local hook, things to avoid.
7. **What you are asking for**: an amount, an endorsement, volunteers, votes; and who makes the ask.
8. **Press**: none, expected (who), likely questions.
9. **What to wear.** **Bring** (literature, envelopes, signs). **Food** (is a meal provided).
10. **Afterward**: thank-you notes, pledges to collect, promises made.
11. Links: guest list, flyer, sign-up page, ActBlue page.

Two states matter: **Briefing ready** (set by staff) and **Seen** (stamped when the candidate opens it). Warn staff when a confirmed event within 24 hours has no ready briefing.

### 4.5 Views

| View | For | What it shows |
| --- | --- | --- |
| **Today** (opens first in Simple view) | The candidate | A "Next" card (title, place, Leave by, who is with you, what to wear, what you are doing in two lines, buttons for Directions, Call and Open briefing), then the rest of the day as a large-type timeline with drive rows between stops. A banner lists changes since she last looked, cleared with "Got it". A "Tomorrow" card appears after 6 pm |
| **Day** | Staff | The same day on a time grid with drive blocks, conflicts marked, drag to move |
| **Week** | Staff | Time grid, colour by type, call-time hours scheduled against the weekly target |
| **Month** | Everyone | Chips per day, deadlines pinned at the top of each day |
| **List** | Everyone, phones, print | Searchable list grouped by day, filter by type and status |
| **Requests** | Staff | Inbox of asks with a decision on each |
| **Key dates** | Staff, treasurer | Deadlines and election dates with their sources |

### 4.6 Drive time and conflict warnings

- P0: a "Drive time" field in minutes before each event (default 15), typed by staff, with a Directions link. P1: an estimate from the two addresses. I did not check routing prices; whichever service is used must fit the $100 a month budget.
- Leave by = start, minus drive time, minus an arrive-early allowance (default 10 minutes, 30 for debates).
- Warn, never block:
  - overlaps another Confirmed event (red);
  - overlaps a Hold, call time or personal time (amber, names what it displaces: "This takes 1 hour out of call time");
  - the gap to the previous or next event is shorter than the drive time;
  - more than 5 hours without a break, a day longer than 12 hours, or less than 9 hours between the last event and the next morning's first;
  - call time scheduled this week is below the target.
- All defaults above are ours [UNSURE]; make them settings.

### 4.7 Requests

- A public form link the team can post or send, plus "Add a request" for asks that arrive by phone or text. Suggested fields (the first eight mirror official request forms, section 1.4): your name, organization, email, phone, what is the event, date and time (and whether it can move), where, how many people, what you would like her to do (attend, speak, take questions, join a panel), who else is invited, will press be there, when you need an answer.
- Each request shows that day's schedule, the drive from the event before it and any conflicts, so the decision is made with the calendar in view.
- Decisions: **Yes, add it** (creates a Hold or Confirmed event, pre-filled, and opens the briefing), **No, send regrets** (drafts a polite note for a person to send), **Send someone else** (names the stand-in), **Not yet** (asks for a review date). "Ask the candidate" puts a yes or no card in her Approvals.
- Nothing is sent to the requester automatically except a receipt.
- Nag when a request has waited more than 3 days or its answer-by date is near.

### 4.8 Call time linked to the call list

- A Call time event has a list (a saved segment of the campaign's own donors and prospects), a goal in calls and dollars, and who is staffing.
- "Start calls" opens the call list. Make the target configurable so it can open our Call time area or ActBlue's Call Time, depending on what the founders choose (Bottom line 4).
- After the block: calls made, reached, pledged, and later "came in" (gifts matched from ActBlue data), plus thank-you notes owed.
- A weekly target in hours (setting; suggested presets 5, 10, 15, 20) with a progress ring on Week and Home.
- Suggest evening and Sunday-evening slots first, since that is when calls connect (section 1.7).
- Lists come only from the campaign's own data (Bottom line 5).

### 4.9 Fundraising events linked to money raised

- A Fundraiser has a money goal and one or more ActBlue pages or ref codes. "Raised so far" adds ActBlue gifts carrying those codes to checks entered by hand, and draws a goal bar on the event and in the briefing. How ref codes work is in the sibling note `actblue-data.md` (section 5).
- The sector's own event standard already pairs events with money: OSDI events carry ticket levels and a computed `total_amount` [VERIFIED] ([OSDI events](https://github.com/opensupporter/osdi-docs/blob/gh-pages/events.md)).
- After the event: pledges outstanding, thank-you list, event cost (to Finance) and net raised.

### 4.10 Reminders, the day sheet and sharing

- **Reminders.** P0: write reminders into the synced Google event so her phone's own calendar app alerts her (Google allows up to 5 per event, by pop-up or email, from 0 to 40,320 minutes ahead) [VERIFIED] ([discovery document](https://github.com/googleapis/google-api-go-client/blob/main/calendar/v3/calendar-api.json)). Also P0: an evening "Tomorrow" email to the candidate and staff. P1: push alerts from the installed app and a "time to leave" alert. P2: texts. For staff: briefing due, request waiting, deadline in 14, 7, 3 and 1 days.
- **Printable day sheet.** One page per day, large type: time, what, where, who is with you, notes (what to wear, the ask, press), drive rows with Leave by, tomorrow's first event, and a "Printed Tuesday 5:42 pm" line so stale copies are obvious.
- **Sharing by link.** P1: a read-only day-sheet page behind an unguessable link that can be switched off, with three levels (everything, no private details, public events only). Hidden addresses stay hidden at every level but the first. P1: calendar-subscription links (iCalendar) for staff on Apple or Outlook calendars; Rust has a maintained builder and parser for the format [VERIFIED] ([icalendar crate](https://github.com/hoodie/icalendar-rs)). Subscribed calendars refresh on the other app's timetable, often hours [UNSURE], so they do not replace the Google link for the candidate.

### 4.11 Two-way sync with Google Calendar

The engineering reference for the sync is the sibling note `google-calendar.md`. This section says what the Schedule area needs from it and records the facts I checked independently; they agree with that note. Everything tagged [VERIFIED] here comes from Google's [Calendar v3 discovery document](https://github.com/googleapis/google-api-go-client/blob/main/calendar/v3/calendar-api.json) (revision 20261207) unless another source is named.

**What to connect.** Any number of Google accounts, each calendar set to one of:

- **Two-way**: our events appear in her Google Calendar, and changes she makes there come back.
- **Busy only**: we read when she is busy and show "Busy (personal)" with no details. Right for a private, family, day-job or official-office calendar (the one-schedule-or-two question in section 1.1).

**Which permission to ask for.** Google now has narrow Calendar scopes [VERIFIED]:

| Scope | Google's own wording | Use |
| --- | --- | --- |
| `calendar.app.created` | "Make secondary Google calendars, and see, create, change, and delete events on them" | Two-way on a "Campaign schedule" calendar that we create inside her account. We cannot see anything else of hers |
| `calendar.events.freebusy` | "See the availability on Google calendars you have access to" | Busy only. Accepted by `events.list` and `events.watch`, so busy times can use the same sync and webhooks |
| `calendar.freebusy` | "View your availability in your calendars" | Busy only through `freeBusy.query` (polling, up to 50 calendars a call) |
| `calendar.events.owned` | "See, create, change, and delete events on Google calendars you own" | Two-way on her existing main calendar, with full details of her own events |
| `calendar.events` | "View and edit events on all your calendars" | Broader than needed |

A decision for the founders, because the two notes lean differently:

- `google-calendar.md` recommends `calendar.events.owned` plus `calendar.calendarlist.readonly` (its option A): true two-way sync on any calendar she owns, with a picker. That is the closest reading of "links directly with her Google Calendar".
- From the scheduling side I lean to `calendar.app.created` plus `calendar.events.freebusy` (its option N): a "Campaign schedule" calendar we create in her account, two-way, with everything else of hers shown as busy blocks. It is the least access that delivers the schedule and personal-conflict warnings, it cannot damage her personal calendar, and her private appointments never reach the team.

The Schedule area works with either. What it requires is the same: per-calendar Two-way or Busy only, more than one linked account, a visible health state, and a change log. Unknowns: which of these scopes Google classes as sensitive for app review, and exactly what `calendar.events.freebusy` returns for each event [UNSURE].

**How sync works** [VERIFIED unless tagged]:

1. First sync: `events.list` page by page (default 250 a page, at most 2,500) until the last page returns `nextSyncToken`. Google's own sample limits the first sync with `timeMin` (events up to a year old) ([SyncTokenSample.java](https://github.com/googleworkspace/java-samples/tree/main/calendar/sync)).
2. Later syncs: `events.list` with `syncToken` returns only what changed. Deleted events come back with `status: "cancelled"`. A sync token cannot be combined with `timeMin`, `timeMax`, `q`, `orderBy`, `updatedMin`, `iCalUID` or the extended-property filters.
3. If Google answers `410 GONE`, the token has expired: clear the stored copy of that calendar's Google data and do a full sync.
4. Webhooks: `events.watch` opens a channel (`type: "web_hook"`, our public `address`, a secret `token` we choose, an `expiration` in milliseconds). Notifications carry the headers `X-Goog-Channel-ID`, `X-Goog-Channel-Token` (our secret, echoed back, so we can reject fakes), `X-Goog-Channel-Expiration`, `X-Goog-Resource-State` (`sync`, `exists` or `not_exists`), `X-Goog-Resource-ID` and `X-Goog-Message-Number` ([Google Java client, WebhookHeaders.java](https://github.com/googleapis/google-api-java-client/blob/main/google-api-client-servlet/src/main/java/com/google/api/client/googleapis/extensions/servlet/notifications/WebhookHeaders.java), [Google Python client, channel.py](https://github.com/googleapis/google-api-python-client/blob/main/googleapiclient/channel.py)). A notification says that something changed, not what; on each one, run step 2. Close channels with `channels.stop`. Renew before `expiration`; the longest allowed lifetime is [UNSURE], so read the value Google returns. Whether the address must be HTTPS with a valid certificate is [UNSURE] but assume so. Also poll every few minutes as a safety net.
5. Writing: create events with our own `id` (letters a to v and digits, 5 to 1,024 characters) so a retried insert cannot create a duplicate. Keep our event id and type in `extendedProperties.private`. Send the event's `etag` in an `If-Match` header when updating; `412` means it changed in Google first, so pull, merge and retry ([ConditionalModificationSample.java](https://github.com/googleworkspace/java-samples/tree/main/calendar/sync)).
6. Never add guests. With no attendees there is nobody for Google to notify. The stated default for `sendUpdates` is `externalOnly`, so pass the parameter explicitly on every write, as `google-calendar.md` specifies. If guests are ever added later, note Google's own warning that `none` "can have significant adverse effects" for events with guests.
7. Tokens: request offline access to get a refresh token, store it encrypted, and treat a failed refresh as "disconnected": show a banner and email the scheduler ([nodejs client README](https://github.com/googleapis/google-api-nodejs-client/blob/main/README.md)).

Keep per linked calendar: calendar id, mode, sync token, channel id, resource id, channel expiry, time of the last good sync and the last error. Keep per event: Google's event id and `etag`.

**Field mapping** [VERIFIED field names]:

| Ours | Google | Note |
| --- | --- | --- |
| Title | `summary` | Prefix "Hold:" when status is Hold |
| Status | `status` | `tentative`, `confirmed`, `cancelled` |
| Start, end, zone | `start.dateTime`, `end.dateTime`, `timeZone` | `end` is exclusive. A zone is required on repeating events |
| All-day deadline | `start.date`, `end.date` | End date is the day after |
| Place | `location` | Free text only; keep the structured address on our side |
| Short briefing and link | `description`, `source.url` | Plain summary plus "Open briefing" link. No donor history or private notes |
| Type colour | `eventLabelId` (named labels, at most 200 per calendar, names up to 50 characters, needs `eventLabelVersion=1`) or the older `colorId` | Whether labels are available on personal Google accounts is [UNSURE]; fall back to `colorId` |
| Privacy | `visibility` | `private` for personal items |
| Blocks time | `transparency` | `transparent` for deadlines |
| Reminders | `reminders.overrides` | At most 5. Changing reminders does not change `updated` |
| Repeat | `recurrence` | RRULE lines; single occurrences carry `recurringEventId` and `originalStartTime` |
| Our id and type | `extendedProperties.private` | |

**What comes back from Google.** An event she edits: apply time, title and place, log "Changed in Google Calendar", and show it in the change banner for staff. An event she creates on the campaign calendar: add it as type Personal marked "Added in Google Calendar" for staff to sort. An event she deletes: mark ours "Removed in Google Calendar" with Restore; do not erase it. Ignore Google's special event types (`workingLocation`, `focusTime`, `birthday`, `fromGmail`); treat `outOfOffice` as busy.

**Going live.** The Testing-status 7-day expiry [VERIFIED] makes Testing unusable beyond development. Production use needs Google's app review for whichever scopes count as sensitive; the steps and waiting time are [UNSURE]. If her calendar lives in a Google Workspace domain the campaign controls, an internal app may avoid review [UNSURE]. Rust building blocks exist: a generated `google-calendar3` client, `yup-oauth2`, `rrule` and `chrono-tz` [VERIFIED] ([google-apis-rs](https://github.com/Byron/google-apis-rs/tree/main/gen/calendar3), [yup-oauth2](https://github.com/dermesser/yup-oauth2), [rust-rrule](https://github.com/fmeringdal/rust-rrule), [chrono-tz](https://github.com/chronotope/chrono-tz)).

### 4.12 Priorities

| Priority | Feature |
| --- | --- |
| **P0** | Event types, colours, Hold / Confirmed / Cancelled, privacy levels |
| **P0** | Today (candidate), Week, Month, List; repeating events |
| **P0** | Briefing fields, Briefing ready and Seen, missing-briefing warning |
| **P0** | Drive time typed by hand, Leave by, the conflict warnings in 4.6 |
| **P0** | Requests inbox with public form, the four decisions, Ask the candidate |
| **P0** | Call time blocks with weekly target and "Start calls" link |
| **P0** | Fundraiser goal with "Raised so far" from ActBlue data |
| **P0** | Key dates with source link and 14 / 7 / 3 / 1 day reminders |
| **P0** | Change history and the candidate's "what changed" banner with Got it |
| **P0** | Google Calendar: connect, Two-way and Busy only, health indicator, reconnect |
| **P0** | Printable day sheet and the evening "Tomorrow" email |
| **P1** | Share links (day sheet, calendar subscription); drive-time estimates; push alerts and "time to leave" |
| **P1** | Time report: hours by family against weekly targets (money, voters, press, personal) |
| **P1** | Briefing templates per type; after-event notes and follow-up tasks; stand-in assignment; draft regrets |
| **P1** | Booking link for one-on-ones; "Running late" alert to the staff lead; travel across time zones |
| **P1** | Federal dates pulled from the FEC (section 5) |
| **P2** | Read public events from Mobilize into the schedule; step-by-step builder for big days (launch, debate, Election Day) |
| **P2** | AI help: draft a briefing from the request and donor data, read a forwarded invitation into a request, suggest a better order for the day |
| **P2** | Text reminders; Outlook and Apple calendar two-way; schedules for a spouse or stand-ins; public events page |

## 5. Election-calendar items to pre-load

### 5.1 The items

| Group | Items | Reminder default |
| --- | --- | --- |
| Getting on the ballot | Petition period opens and closes, candidate filing deadline, party convention or endorsement meeting, withdrawal deadline | 30, 14, 7, 3, 1 days |
| Campaign finance | End of each reporting period ("books close", which drives the fundraising push), report due date, pre-election and post-election reports, the window when large late gifts need fast notice, public-financing deadlines where they exist | 14, 7, 3, 1 days to the treasurer and manager |
| Voters | Registration deadline, mail ballot request deadline, mail ballots go out, early voting first and last day, Election Day, primary, runoff | 14, 7, 1 days |
| Campaign milestones tied to them | Quarter-end fundraising deadlines (March 31, June 30, September 30, December 31), debates, final get-out-the-vote weekends | 7, 3, 1 days |

One-click adds on the Key dates tab: "Add a report deadline", "Add a filing deadline", "Add early voting", "Add Election Day". Each asks for the date, who is responsible and the official source link.

### 5.2 Where authoritative dates come from

Dates differ by state, by office (federal, state, county, city, school board) and by election (primary, general, special, runoff). No single feed covers all of it.

| Source | What it gives | Machine-readable | Tag |
| --- | --- | --- | --- |
| **FEC** (federal candidates only) | Report due dates by report type and year; federal election dates by state, district and office; a combined calendar | Yes, in the FEC's openFEC API: `/v1/reporting-dates/` (filters `report_year`, `report_type`, `min_due_date`, `max_due_date`; returns `due_date`, `report_type`, `report_type_full`), `/v1/election-dates/` (filters `election_state`, `election_district`, `office_sought`, `election_year`; returns `election_date`, `election_type_id`), `/v1/calendar-dates/` and `/v1/calendar-dates/export/` (CSV or iCalendar, one year either side of today; category 21 is reporting deadlines, 36 election dates). Free key from api.data.gov, 1,000 calls an hour | [VERIFIED] [dates.py](https://github.com/fecgov/openFEC/blob/develop/webservices/resources/dates.py), [models](https://github.com/fecgov/openFEC/blob/develop/webservices/common/models/dates.py), [docs.py](https://github.com/fecgov/openFEC/blob/develop/webservices/docs.py) |
| **The state's election authority** (Secretary of State, State Board of Elections, or a campaign finance or ethics commission) | The official filing calendar for state and local candidates: report due dates, candidate filing deadlines, registration and early-voting dates | Usually a web page or PDF. No common format | [UNSURE] |
| **County or city clerk** | Filing place and dates for some local offices | No | [UNSURE] |
| **Google Civic Information API** | A list of upcoming elections with `electionDay`; for an address, polling places, early-vote sites with first and last dates, drop-off locations and the election office's own links | Yes, but it has no registration, filing or finance-report deadlines | [VERIFIED] [Civic Information v2 discovery document](https://github.com/googleapis/google-api-go-client/blob/main/civicinfo/v2/civicinfo-api.json), revision 20250708 |
| National roll-ups (vote.gov, the Election Assistance Commission, the National Conference of State Legislatures, U.S. Vote Foundation, Democracy Works, Ballotpedia) | State-by-state deadline tables or data services | Varies; some paid. Not checked this session | [UNSURE] |

### 5.3 How to pre-load safely

1. Setup asks three things: state, level of office (federal, state, local), and which elections she is in.
2. Federal race: pull that year's report and election dates from the FEC and mark them "From the FEC". Refresh weekly; dates are added and corrected through the cycle [UNSURE].
3. Everything else: staff enter each date once from the official calendar. Require a source link and record who checked it and when. Show "Not confirmed" until a person ticks it.
4. Election Day can be computed: the first Tuesday after the first Monday in November. That gives November 2, 2027 and November 7, 2028 (computed). The rule itself is federal law for federal elections [UNSURE, statute not re-read]; many local elections fall on other dates, so still ask.
5. Never show a deadline without its source next to it.

### 5.4 Federal reporting pattern, for orientation only

I did not read the regulation myself this session. The sibling note `campaign-finance-dashboard.md` (section 2.5) did, and reports the following from 11 CFR 104.5 and FEC pages; treat it as [REPORTED] here and use the FEC feed for real dates.

- House and Senate campaign committees file quarterly in election and non-election years: due April 15, July 15 and October 15, with the fourth-quarter report due January 31.
- A candidate in an election files a pre-election report due 12 days before it, with books closing on the 20th day before. A post-general report is due 30 days after the general election.
- A gift of $1,000 or more received after the 20th day before an election, and more than 48 hours before it, must be reported within 48 hours.
- The 2026 year-end report is due January 31, 2027. That is a Sunday (weekday computed here), and the FEC says deadlines do not move for weekends.

## Sources

Primary files read this session:

- Google Calendar API v3 discovery document, revision 20261207: https://github.com/googleapis/google-api-go-client/blob/main/calendar/v3/calendar-api.json
- Google Calendar sync samples (sync tokens, ETags): https://github.com/googleworkspace/java-samples/tree/main/calendar/sync
- Google API Java client, webhook headers: https://github.com/googleapis/google-api-java-client/blob/main/google-api-client-servlet/src/main/java/com/google/api/client/googleapis/extensions/servlet/notifications/WebhookHeaders.java
- Google API Python client, notification channels: https://github.com/googleapis/google-api-python-client/blob/main/googleapiclient/channel.py
- Google API Node.js client README (refresh token expiry): https://github.com/googleapis/google-api-nodejs-client/blob/main/README.md
- Google Civic Information API v2 discovery document, revision 20250708: https://github.com/googleapis/google-api-go-client/blob/main/civicinfo/v2/civicinfo-api.json
- FEC openFEC source: https://github.com/fecgov/openFEC/blob/develop/webservices/resources/dates.py , https://github.com/fecgov/openFEC/blob/develop/webservices/common/models/dates.py , https://github.com/fecgov/openFEC/blob/develop/webservices/docs.py
- Mobilize API documentation: https://github.com/mobilizeamerica/api
- OSDI event and attendance definitions: https://github.com/opensupporter/osdi-docs/blob/gh-pages/events.md , https://github.com/opensupporter/osdi-docs/blob/gh-pages/attendances.md
- Cal.com repository README (Cal.diy): https://github.com/calcom/cal.com
- Rust crates: https://github.com/hoodie/icalendar-rs , https://github.com/fmeringdal/rust-rrule , https://github.com/Byron/google-apis-rs/tree/main/gen/calendar3 , https://github.com/dermesser/yup-oauth2 , https://github.com/chronotope/chrono-tz

Open-source client code (secondary): Parsons NGP VAN connector, https://github.com/move-coop/parsons/blob/main/parsons/ngpvan/events.py and https://github.com/move-coop/parsons/blob/main/parsons/ngpvan/signups.py

Sibling research note relied on for section 5.4: `campaign-hq/docs/research/campaign-finance-dashboard.md`.

Pages known only through search-result summaries are linked inline where they are cited.

## Open questions

1. **Who is Jackie?** Is "Jackie's Google Calendar" the candidate's calendar, or a second person's (a scheduler or staffer)? The design in 4.11 handles both; the setup screen should match the real answer.
2. **Which office, state and election?** That decides whether the FEC feed applies and which state calendar staff must copy from.
3. **Personal Gmail or Google Workspace?** It decides the review path for the Google connection.
4. **Main calendar or a separate "Campaign schedule" calendar?** Recommended: separate plus Busy only. The founders should ask her.
5. **Who says yes to requests?** One named person, with the candidate consulted by "Ask the candidate".
6. **Does the campaign already use ActBlue Call Time, Mobilize or NGP VAN?** It decides where "Start calls" and sign-up links point.
7. **Google review.** Which Calendar scopes are sensitive, what the review requires and how long it takes: not verified. Also unverified: the longest webhook channel lifetime, what `calendar.events.freebusy` returns, and whether event labels work on personal accounts.
8. **Drive-time estimates and text reminders.** Providers and prices not checked against the $100 a month budget.
9. **Unread training material.** The exact fields of NDTC's briefing and call-time templates, Campaign Workshop's scheduler episode (["The Role of a Scheduler in a Political Campaign"](https://hubhopper.com/episode/the-role-of-a-scheduler-in-a-political-campaign-cw-63-1581069306)), the [NGP VAN local election guide](https://learn.ngpvan.com/rs/488-ILM-190/images/NGPVAN-Win-Local-Election-Guide.pdf?version=0), the [NWPC campaign manual](https://cawp.rutgers.edu/sites/default/files/library/nwpc_women_winning_campaigns_manual.pdf), a [practitioner interview on advance work](https://campaigner.substack.com/p/the-changing-world-of-campaign-advance), and anything from Wellstone / re:power or Arena's toolbox. Search results listed these; none could be opened.
10. **Staff experience.** No first-hand accounts of what breaks with these tools were collected. A 20-minute conversation with two working schedulers would test section 3.2 better than more reading.
11. **State calendars.** Each state's filing calendar needs a human check against the official page; none was read here.
