# zspan on Squarespace: the kit

Everything in this folder goes into a Squarespace website (version 7.1). Nothing gets typed by hand: you upload a few files, paste two blocks of code, then paste one file into each page. The site looks and works the same as the mock-up: light and dark mode, the live ticker, live updates, video, search and zspañol.

**Before you start:** you need the **Core** plan or higher (older names: Business or Commerce). The cheaper Personal plan can't run the code this needs.

## What's in the folder

| File or folder | What it's for |
|---|---|
| `upload/` | 13 files to upload: `zspan.css` (the whole look, fonts included), `zspan.js` (everything that moves), and the pictures and videos |
| `header-code.html` | Goes in Code Injection, **Header** box |
| `footer-code.html` | Goes in Code Injection, **Footer** box. It also carries the news the ticker shows. |
| `pages/` | One file per page (130 of them). Each one goes in a Code Block on its own page. |
| `pages.csv` | The list of pages, in order: each page's title, web address, description and which file to paste. It opens in Excel or Google Sheets. |
| `all-in-one/` | A backup in case Squarespace won't take a file in step 1 (see the end of this guide) |

## Step 1: upload the files

Squarespace doesn't have a normal file uploader, so this is the usual trick:

1. Open any page and click **Edit**.
2. Add a **Text** block and type a word.
3. Highlight the word and click the **link** button.
4. Choose **File**, then **Upload file**, and pick a file from the `upload/` folder.
5. Do the same for every file in `upload/`. The file picker remembers them all.
6. Delete the Text block and save. The files stay uploaded.

Each file is now online at `/s/` plus its name, for example `yoursite.com/s/zspan.css`. To check, open that address in your browser.

**Check:** if the address of an uploaded file looks different (not `/s/zspan.css`), stop and tell Claude. The kit can be remade for any address in a minute.

## Step 2: paste the header and footer code

1. Go to **Settings → Advanced → Code Injection**. On some sites it's **Pages → Custom code → Code Injection**.
2. Open `header-code.html` in Notepad (or TextEdit), select everything, copy it, and paste it into the **Header** box.
3. Do the same with `footer-code.html` and the **Footer** box.
4. Click **Save**.

Squarespace's own header, menu and footer disappear on any page that has a zspan page in it, and zspan's take their place. Inside the Squarespace editor you still see the normal Squarespace page, so you can keep editing it.

## Step 3: make the pages

Do this once for every row in `pages.csv`, starting at the top. The front pages and main pages come first; topic pages come last and can wait.

1. **Pages**, then **+**, then **Blank page**. Put it under **Not linked**. That keeps it out of Squarespace's menu, and zspan's own menu links to it.
2. Click the gear (page settings):
   - **Page title**: the "Page title" from the list.
   - **URL slug**: the "URL slug" from the list, for example `/story-sample-lead-story`.
   - **SEO** tab: the title and description from the list.
3. **Edit** the page, **Add block**, then **Code**. Open the file named in "Paste this file" (for example `pages/story-sample-lead-story.html`), copy all of it, and paste it into the Code block. Leave "Display source" off.
4. **Save.**

Then three extra settings:

- **The front page:** on the page with the address `/home`, open the gear and choose **Set as homepage**.
- **The "not found" page:** go to **Settings → Advanced → 404 page** and choose the page made from `pages/not-found.html`.
- **Newsletter sign-ups:** on the `/newsletter` page (and `/es-newsletter`), add a **Newsletter** block under the Code block. Connect it to Squarespace Email Campaigns or Mailchimp, and leave its title empty. It shows up in the zspan design, in place of the sample form. The sign-up boxes in the footer of every page bring people to this page.

## How the addresses change

Squarespace page addresses can't have slashes in them, so:

| Netlify version | Squarespace version |
|---|---|
| `/story/sample-lead-story/` | `/story-sample-lead-story` |
| `/section/world/` | `/section-world` |
| `/es/story/...` | `/es-story-...` |
| `/search/` | `/find` (Squarespace keeps `/search` for itself) |

Every link inside the pages has already been changed to match, including links the site creates while you browse (search results, the ticker). Visitors whose browser is set to Spanish land on `/es` the first time they open the front page, and the ES / EN switch remembers their choice.

## What works differently on Squarespace

| On the Netlify version | On Squarespace |
|---|---|
| The editor at `/admin` and its locked vault (the codes and sliders) | Not carried over. The Squarespace login protects the site instead. Turn on two-step login in your Squarespace account settings. |
| The newsletter form saves sign-ups by itself | The Squarespace Newsletter block takes them (step 3) |
| The ticker and live pages read fresh news every minute | They show the news from the last time the kit was made. To post new briefs or live updates: change them, ask Claude to remake the kit, then paste the new `footer-code.html` (and any changed page). |
| A new story is a file in the editor | A new story is a new page: Claude remakes the kit and you paste the new page file |
| RSS feed | Removed (Squarespace pages don't have one) |
| Spanish visitors sent to `/es/` by country | Sent to `/es` by their browser language instead |

That means day-to-day publishing is slower on Squarespace than on Netlify. If posting news fast matters, the other way is to keep the domain at Squarespace but point it to the Netlify version. Ask Claude about it when you want it.

## If Squarespace won't take a file in step 1

Use the `all-in-one/` folder instead. Its header and footer code have the look and the scripts written inside, so you only upload the pictures and videos. Paste `all-in-one/header-code.html` and `all-in-one/footer-code.html` into the Code Injection boxes in place of the normal ones. They're bigger, but they work the same.

## Making the kit again (for Claude, or anyone with the code)

`node squarespace.js` in the `zspan` folder rebuilds the site and rewrites this folder; this README is kept. Settings:

- `SQS_FILES=/s/`: where Squarespace serves uploaded files.
- `SQS_SITE=https://zspannetwork.com`: the site's address, used in share links and search engine data.

Tested on a stand-in Squarespace page whose own styles clash on purpose (other fonts, letter spacing, capitals, red underlined links):

- All 130 pages loaded with no errors and no missing files, in both the normal and the all-in-one version.
- On a computer screen, light and dark mode match the Netlify version pixel for pixel. The only differences are moving parts: the live clock and pictures still loading.
- On phones they match except that the RSS link is gone.
- Search results, footer sign-ups and the ES switch go to the right pages. A Spanish browser lands on `/es`. Inside the Squarespace editor, the normal page stays editable.

Not tested yet: a real Squarespace site.
