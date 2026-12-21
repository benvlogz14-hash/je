# The Flows screens and the visual flow builder

Automations → Flows (`/automations`) lists every flow, and opening one shows the builder full screen
(`/automations/flows/:id`). Both run on the Flows module's API (`crates/flows`, see its README).

## The flows list (`web/js/pages/automations/flows.js`)

* **The live summary** across the top: how many flows are live, how many people started one in the last 7 days, and
  the money raised through flows.
* **Search** by name, description or trigger words. Use the **status filter** (All, Live, Drafts, Paused, Archived)
  and the **folder chips** to narrow the list.
* **A card per flow** shows:
  * its status and folder, and when it was changed;
  * its triggers, with switched-off ones marked "(off)";
  * three numbers: people who started it in the last 7 days, the share who finished, and the money raised.
  The ⋯ menu has Open, Rename, Move to a folder, Duplicate, Pause or Turn back on, Archive or Restore, and Delete for
  good (drafts and archived flows only). Deleting or archiving asks first.
* **New flow** offers three ways to start:
  * Start from a template opens the gallery.
  * Start blank asks for a name and an optional folder.
  * Import a flow file (a `.json` made by Download a copy). Imported triggers start switched off.
* **Ready-made flows**: the template gallery as cards. Each card has a small phone that shows the comment word and the
  first message with its buttons and quick replies. It also shows the number of steps, the trigger, what the team has to
  fill in, and **Use this**. **See all** opens every template, grouped by category.
* People who can't edit automations (Candidate) see everything, with no buttons that change anything. Viewers don't
  get the page at all (the route needs `view_inbox`).

## The builder (`flow-builder.js`, with `fb-model.js`, `fb-inspector.js`, `fb-play.js`)

**The canvas** (screens 700 px and wider):

* **Steps are cards that show their content.** Message bubbles, a picture or card, the question with what it expects
  and where it is saved, conditions in plain English ("Has the tag Volunteer and lives in Ohio"), split shares,
  waits, actions, the assistant's instructions, follow-check text, comment reply variants and the handoff note.
* **Each outlet** (a button, a quick reply, "If they type instead", Answered / Could not answer, Yes / No, a split
  branch, Then) has a dot. Its connection is a smooth curve, coloured by kind: Yes is green, No is dashed red,
  "something else" is dotted, branches are lavender.
* **Building:**
  * Drag from a dot onto a step to connect them. Drop on empty space (or click an empty dot) to open **What happens
    next?** and make the step.
  * Click a connection to pick it; × or Delete removes it.
  * Drag steps around (they snap to an 8 px grid). Shift-click or Shift-drag a box to pick several; they move and
    delete together.
  * **Add a step** is at the top left, and **Find a step** searches titles and words.
* **Moving around:**
  * Pan: drag empty space, scroll with a trackpad or wheel, or hold Space and drag.
  * Zoom: pinch, Ctrl/⌘ and scroll, the − / + buttons or the − / + keys.
  * The percentage button fits everything on screen. When a flow opens it never shrinks below 70%, so the words stay
    readable.
* **The trigger card** comes first: "When this starts", with each trigger. Its dot sets the first step.

**The side panel.** Click a step to open it:

* the inspector for that kind of step;
* a live phone preview beside it at 1280 px and wider, or as an Edit / Phone preview switch below that.

**The inspector, by kind of step:**

* **Message:** parts (text, picture, card) you can reorder. Text has a merge-tag picker that inserts at the cursor and
  a character count: 1,000 characters, or 640 with buttons.
* **Buttons** (up to 3, titles of 20 characters): each goes to a step, opens a page, or opens the donate page with an
  amount and a monthly switch.
* **Quick replies** (up to 13). For both buttons and quick replies, "goes to" is a step, nothing, or "New step: …".
* **Picture:** upload (`/api/files`, `purpose: flow_image`) or paste an address.
* **Card:** a picture, title (80 characters), subtitle and buttons.
* **Ask:** the question, what to expect (text, email, phone, ZIP, number, date, yes or no), a retry message and
  attempts, the field to save it in (or **New field…**), suggestions and a timeout.
* **Condition:** a rule editor (all or any rules; tags, fields, channel, subscribed, time of day and more) with the
  rules read back in plain words.
* **Split:** weight sliders with "Share evenly".
* **Wait:** for a while, or until a time of day on chosen days.
* **Action list:** add or remove a tag, save a field, subscribe to a sequence, tell the team, create a task, and so on.
* **AI:** instructions and the knowledge to use.
* **Follow check:** the texts.
* **Comment reply:** variants.
* **Handoff:** the note and who it's assigned to (teammates come from `/api/flows/lookups`).
* **Start another flow.**

Every kind can be renamed, duplicated, deleted, or made the first step.

**Saving:**

* **Autosave:** about 1 second after a change, the draft is saved with the version it was based on. The top bar says
  Saved, Saving, Not saved yet, or Could not save (Try again).
* **When a teammate saves at the same moment** (a 409), a banner offers **Load their version** or **Keep mine**.
  If nothing of yours is waiting, their change simply loads (with a note, and Undo brings yours back).
* **Leaving with unsaved changes** asks first.
* **An archived flow** opens read-only with a Restore button.

**Checking it:**

* **Problems** show on the steps (a red or amber ring and a count) and in the Problems list. Click one to jump to the
  step.
* **Publish** lists what goes live (version, steps, switched-on triggers, what each trigger listens for), blocks while
  there are errors, takes an optional note, and says that publishing sends nothing by itself.
* **Numbers** shows, per step, how many entered, were sent, tapped, replied and raised money, with tap counts on each
  outlet. You can switch between 7, 30 and 90 days or All, and the bar sums the whole flow.
* **Play** walks the flow like a supporter would, right in the page:
  * tap buttons and quick replies, and type answers (they're checked like the server does);
  * pick the way at checks, the assistant and the follow check;
  * splits pick by weight, and waits are skipped and shown.
  The step being played is highlighted on the canvas. Nothing is sent.
* **Version history** (in ⋯): every published version, with who published it, its note, and **Use as draft**.
* **Also in ⋯:** Rename, Download a copy, Pause or Turn back on, Duplicate, Archive.

**Keys:** Delete or Backspace, Ctrl/⌘+Z, Ctrl/⌘+Shift+Z (or Y), Ctrl/⌘+C and V (between flows, through local storage
and the clipboard), Ctrl/⌘+D, Ctrl/⌘+A, Ctrl/⌘+S, Escape, − / + / 0, and Space with a drag. Pressing on the canvas
leaves any text box, so these keys work at once.

**Phones (under 700 px):** a simple list editor instead of the canvas.

* A trigger row, then the steps in the order a supporter meets them, then any steps "Not joined up yet". Each step
  shows its summary, its problems and (with numbers on) its counts.
* Tapping a step opens the same inspector and phone preview in a full sheet, and new steps come from **Add a step**.
* Triggers, Play, Problems, Versions and Publish all work as sheets.

## Who can do what

| | Owner, Admin, Staff | Candidate | Viewer |
|---|---|---|---|
| See the list and open a flow | yes | yes, read-only | no (403 on the APIs, no page) |
| Edit, publish, triggers, versions | yes | no | no |

The server checks every request itself (`view_inbox` to read, `edit_automations` to change). `/api/flows/lookups`
holds teammate names, so it needs `view_inbox`. It has no emails, phone numbers or supporter details.

## Sample data

The flows dev server (`HQ_DEMO=1`) shows the made-up "Jane Doe for State Senate" campaign:

* live flows for donate keywords, event RSVPs, yard signs, volunteers, story mentions, questions and answers, and new
  people;
* a draft Election day reminders flow;
* 7-day numbers and money raised (Donate keyword, $4,618).

The templates are the module's 18 built-in templates. The e2e test makes its own flows and labels them "(sample)".
Nothing here uses a real person's name.

## Tests

`node tests/e2e/flow-builder.mjs` against the flows dev server on port 4323 (`HQ_E2E_URL` to change it):

* **The list:** search, status and folder filters, and a template from the gallery.
* **Editing:**
  * edit a message and see it autosave;
  * undo and redo;
  * drag from an open outlet to empty space to make a step;
  * copy, paste and delete;
  * pick two steps, move them together, and undo.
* **Checking:**
  * switch a trigger off and open the comment trigger editor;
  * the numbers overlay;
  * Play;
  * an empty message flagged on the step and in the list;
  * publish blocked while there are errors, then live;
  * restore a version;
  * a real save clash, then Keep mine;
  * Space-drag panning and Ctrl+S;
  * a blank flow.
* **150 steps:** frame times measured while panning, zooming and dragging.
* **Sizes:** 834 px, and the 390 px list editor with its sheets.
* **Roles:** Candidate read-only, Viewer refused, signed out 401.

It fails on any console error, page error, failed request or unexpected HTTP error, and saves screenshots to
`tests/e2e/shots/flow-builder/`.

**Measured with 150 steps** (headless Chromium on the shared cloud machine):

* the page and every connection drawn in about 0.4 s;
* wheel panning, Ctrl+wheel zoom and dragging a step all ran at 60 frames a second in the middle (median 16.7 ms a
  frame), with a 95th percentile of 33-50 ms.

Zooming and panning move one CSS transform. Cards re-draw only when their own step changes, and the zoom number has
its own listener, so zooming never re-draws the editor.

## Not done yet

* **Creating a new field** from the inspector calls the Inbox module's `POST /api/inbox/fields`. Where that isn't
  mounted, it says so and the field can be typed by hand.
* **The post picker** for comment triggers reads `GET /api/channels/:id/posts` (Channels module). Without a connected
  account it says to connect one.
* **Dates for numbers:** the API takes a number of days, so the date range is 7, 30 or 90 days or All, not any two dates.
* **Cards and screen readers:** cards on the canvas are drawn with pointer input; screen-reader users get the phone
  list layout's order through Find a step and the Problems list, but no full keyboard path for drawing connections.
