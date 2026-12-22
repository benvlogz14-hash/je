# zspan

The zspan news site. A white site in the logo's lavender with bold white type on the purple: section tabs that open,
a trending line, a live ticker, stories, live coverage of single events, video with a shorts viewer, and a live TV page.

Plain HTML made by one small Node script. No frameworks and nothing to install.

## See it

```bash
node build.js --serve
```

Then open http://localhost:4173. It rebuilds when a file changes.

## Where things are

| What | Where |
| --- | --- |
| Stories | `content/articles/<url-name>.json`, one file per story |
| Live updates (the ticker and the Live updates page) | `content/briefs/`, one file per update |
| Live coverage of one event | `content/events/<url-name>.json`, one file per event |
| Videos | `content/videos/`, one file per video; video files in `assets/video/` |
| The live stream and its schedule | `content/live.json` |
| Name, tagline, sections, the trending line, the newsletter wording | `content/site.json` |
| Page designs | `templates/` (one file per kind of page) and `css/` |
| The browser editor | `admin/` (see "Writing and publishing" below) |
| Colours, fonts, page width | the top of `css/00-base.css` |
| The Spanish edition (zspañol) | `content/es/` (stories, updates, settings in Spanish), `lib/i18n.js` (buttons and labels); see "zspañol" below |
| Why it is built this way | `RESEARCH.md` |

Everything in `content/` right now is sample filler, marked "Sample", and the pictures are stand-ins
(credits in `assets/photos/CREDITS.md`). Replace both before launch.

## Reading time and word count

Nobody types these. Every story's word count and reading time are worked out from its own text when the site is built
(`lib/reading.js`), so they change by themselves when a story is edited. The story page shows both, side by
side ("4 min read", "950 words"). Cards show the minutes, and holding the mouse over them shows the words. Both also go to search engines.

- **What counts:** the summary, "What to know", the body (paragraphs, subheads, quotes, lists, captions) and "What we don't
  know yet". The headline, sources and corrections don't.
- **Speed:** 238 words a minute in English and 218 in zspañol (adults' average reading speed for non-fiction), plus 10
  seconds per picture. Videos show their own length.
- Rounded to the nearest minute, never under 1.

## A story

```json
{
  "title": "Headline",
  "dek": "One or two sentences under the headline.",
  "section": "politics",
  "author": "Name",
  "published": "2026-12-20T08:00:00Z",
  "featured": 1,
  "format": "explainer",
  "tags": ["transit", "local government"],
  "image": "/assets/photos/name.webp", "imageAlt": "What the photo shows", "imageCredit": "Photographer / Source", "imageCaption": "Optional",
  "keyPoints": ["Three", "short", "points"],
  "unknowns": ["What we do not know yet"],
  "sources": [{ "label": "The official notice", "url": "https://..." }],
  "method": "How we reported this, in plain words.",
  "correction": { "date": "2026-12-20T09:00:00Z", "text": "What was wrong and what we fixed." },
  "body": [
    "A paragraph.",
    { "h": "A subhead" },
    { "quote": "A quote.", "by": "Who said it" },
    { "list": ["One", "Two"] },
    { "image": "/assets/photos/x.webp", "alt": "What it shows", "credit": "Who took it", "caption": "Optional" },
    { "video": "a-video-id" },
    { "youtube": "YouTube video id or link", "caption": "Optional" },
    { "vimeo": "Vimeo video id or link", "caption": "Optional" },
    { "embed": "Link to a TikTok, Instagram or X post", "caption": "Optional" }
  ]
}
```

- `featured: 1` is the front page lead; 2 to 5 follow it. Without it, stories run newest first.
- `format` adds a clear label under the headline: `explainer`, `analysis`, `opinion` or `fact-check`. Leave it out for plain news.
- `tags` become topic pages (`/topic/transit/`) and fill each section's menu.
- `unknowns`, `sources`, `method` and `correction` show at the end of the story. Corrections are dated and linked from the top.
- YouTube, Vimeo and social posts load only when the reader presses them, so nothing from those sites slows the page or tracks readers first.
- `"event": "<live coverage name>"` links a story to its live coverage page.
- The trending line under the tabs is the `trending` list in `content/site.json`. Live coverage shows there first by itself.

## Live updates and live coverage

- A quick update for the ticker and the Live updates page: one short entry with a time, a section and one or two sentences
  (`content/briefs/`, or "New live update" in the browser editor). Mark it Breaking only when it is.
- Live coverage of one event (`content/events/<name>.json`, the page is `/live-updates/<name>/`): set `status` to `live`, a two or
  three word `short` name for the header, the "What we know" points (`summary`) and "What we don't know yet" (`unknowns`), then add
  each development at the top of `entries` (time, optional headline, the text; `kind` can be `key` for a key moment, `catchup`
  for a recap, or `correction`). Readers' pages pick up new entries by themselves.
- When it is over, set `status` to `ended` and add `"next": { "label": "Read the full story", "href": "/story/<name>/" }`.

## Writing and publishing: the editor at /admin/

zspan has its own editor at **yoursite/admin/**. Write a live update, a story or an update on a live coverage page, press
**Publish**, and it is on the site within a minute or two. There is nothing to install, and it works on a phone too.

**Switch it on (once, about 15 minutes)**

1. On GitHub, open `admin/config.yml`, press the pencil, replace `OWNER/REPO` near the top with the repository's name
   (like `zspan-news/zspan`), and press **Commit changes**. (This assumes the site has its own repository. If it stays in a
   folder of a bigger repository, every folder in that file needs the folder's name in front, and Netlify's base directory
   must be set to that folder.)
2. On GitHub, go to your picture > **Settings** > **Developer settings** > **OAuth Apps** > **New OAuth App** (for an
   organisation, use the organisation's Settings). Fill in: Application name `zspan editor`; Homepage URL the site's address,
   like `https://zspan.com`; Authorization callback URL `https://api.netlify.com/auth/done`. Press **Register application**,
   then **Generate a new client secret**.
3. In Netlify, open the site > **Site configuration** > **Access & security** > **OAuth** > **Install provider** > **GitHub**.
   Paste the Client ID and Client secret, and save.
4. In the repository's **Settings** > **Collaborators**, give each founder **Write** access, and nobody else. Only they can
   sign in.
5. Each founder turns on two-step sign-in on GitHub (**Settings** > **Password and authentication**). Then a stolen password
   alone can't publish on zspan.

**Using it**

1. Go to yoursite/admin/ and press **Sign in with GitHub**. The first time, press **Authorize**.
2. On the left, pick Live updates, Stories, Live coverage, Videos or Site settings.
3. Press **New live update** (or New story...). Each box says what goes in it, and the preview shows how it will look.
4. Press **Publish**, then **Publish now**. The change is live in about a minute (two or three when Netlify is busy).

Good to know: live updates start at the current time; on a live coverage page press **Add update**, and set **Live or ended**
to Ended when it is over; photos can come straight from your phone (they are made smaller and their location data is
removed); **Keep it off the site** saves without showing anything; every change is kept in the repository's history with who
made it, so anything can be put back.

For whoever looks after the code: Decap CMS 3.19.0 (MIT licence). The settings are in `admin/config.yml`, zspan's additions in
`admin/editor.js` and `admin/editor.css`. When a template starts reading a new field, add it to config.yml. To try the editor
without signing in, run `node build.js --serve`, then `npx decap-server` in the site folder, and open http://localhost:4173/admin/.

## Writing on the page: the live editor, the desk and approval

**The desk** (`/admin/desk/`) lists every story by where it stands: waiting for approval, changes asked for, scheduled,
drafts, on the site, plus the templates. Press a story and it opens looking like it does on the site; type on it.

- **Blocks** (the + button, or type `/` on an empty line): text, tables, galleries, slideshows, before and after pictures,
  audio, files, columns, tabs, accordions, buttons, page breaks and links from other sites. Click one or drag it onto the
  page. Click a part on the page to change it on the right. **Patterns** are ready-made groups, **Media** is every picture
  uploaded so far, **Outline** is the whole story in order (drag to move).
- Paste a YouTube, X, TikTok, Spotify... link on an empty line and it becomes the video, post or song. Copy cells from Excel
  or Google Sheets and paste them into a table's first box. YouTube, Vimeo, Spotify, SoundCloud and Dailymotion play on the
  page once a reader presses play; the others show as a card that links to the post.
- **Settings > Status:** publish now or at a set time, or **Send for approval**. The person who sent it can't approve it.
  Someone else approves it or sends it back with a note. If somebody changes a scheduled story after it was approved, it
  needs approval again. **Every story needs a second person** (Website access > site settings) makes approval compulsory;
  leave it off until two people can sign in. Notes are kept in the story's file, so keep the repository private.
- **Settings > Template:** the layout (Standard, Big picture, Focus) and what the story starts from. Edit a template, create a
  new one, or make one from a story.
- **Settings > Search engines and sharing:** the title and description Google shows, with previews.

**Switch on scheduled stories (once):** in Netlify open the site > **Build & deploy** > **Build hooks** > **Add build hook**
(name it `schedule`, branch `main`). Copy its address into an environment variable called `BUILD_HOOK`, then deploy. Every five
minutes `netlify/functions/publish-due.mjs` looks whether a story's time has come and builds the site again, so a story can be
up to about seven minutes late. Without it, a scheduled story goes out with the next save after its time.

**An honest word about approval:** the editor and the build both hold back a story that is waiting. Someone with write access
to the GitHub repository could still change a file on GitHub itself, so only give access to people you trust.

**Website access** (`/admin/access/`): the header, footer, menus, wording, pages and site settings are behind a second lock with
six passwords and two tries, then 24 hours shut for the connection that guessed wrong (not for everyone, or an intruder
could keep you out on purpose). Its codes, `SITE_SALT` and `SITE_HASH`, come from step 7 of
`tools/vault-setup.html` and go in Netlify like the first three. New codes end a 24-hour lock-out.
**If you think someone got into the vault:** make new codes for both locks and deploy. That signs out every computer at once.

For whoever looks after the code: `lib/parts.js` draws the bigger blocks for the site and the editor both, `css/25-parts.css`
and `js/parts.js` style and move them, `admin/write/blocks.js` lists what can be added and the fields of each. A new block needs
all four and a line in `admin/config.yml`. Templates are in `content/templates/`.

## For readers: saving, citing, people, colours, support

- **Save** on any story, sorted into groups on `/saved/`. It stays in that browser; there are no accounts.
- **Cite this story** at the end of every story: APA, MLA, Chicago, Harvard and BibTeX, each with Copy.
- **People** (`content/people/`, the People list in the editor): photo, bio, links and all their stories. A byline links to the
  person when the name is written the same way. The two sample people are made up: delete them before launch.
- **Colours:** Lavender, Sunny, Breeze, Coral and Fall, plus dark mode, under the moon in the header.
- **Support box** (Website access > site settings): off until it is switched on and the button has a link. Any line that still
  has `[names]` in square brackets stays hidden.

## The editor's lock (the vault)

Three things stand between the internet and publishing on zspan:

1. **The vault** at `/vault/`: three dials (each from 1 to 100), an 8-digit number and two passwords. The editor at
   `/admin/` does not even load until all six are right. It never says which part was wrong, and after 5 wrong tries from one connection it locks for
   15 minutes. Once opened it stays open on that computer for 8 hours, or until you press Lock.
2. **GitHub sign-in.** The editor then asks you to sign in with GitHub. Turn on two-step verification for your GitHub account
   (GitHub: Settings > Password and authentication).
3. **Access to the repository.** Only people added to the site's GitHub repository can publish.

**Set it up (once)**

1. Get `tools/vault-setup.html` onto your computer: on GitHub open the zspan folder, then `tools`, then `vault-setup.html`,
   and press "Download raw file". Open it in Chrome, Edge, Firefox or Safari. It sends nothing anywhere.
2. Pick the three dial numbers, press **Pick a random number** for the 8 digits, and type the two passwords, each twice. Use at least 12 characters each; six random words are
   best ("Suggest one for me" makes them).
3. Press **Make the codes**. You get `VAULT_SALT`, `VAULT_HASH` and `VAULT_KEY`.
4. In Netlify open the site, then **Site configuration** (newer screens: **Project configuration**) > **Environment
   variables**, and add each code under its name. Tick "Contains secret values" if offered, and keep the Functions scope.
5. **Deploys > Trigger deploy > Deploy site** (or **Deploy project**). When it says Published, open `/vault/` and try it.

Until those three variables are set, the vault refuses everyone (you included) and says it is not set up yet.

**Change the combination (or if you forget it):** open `tools/vault-setup.html` again, make new codes, replace all three
values in Netlify, and deploy again. This also closes the editor on every computer that opened it with the old combination.
A forgotten combination cannot be recovered; just make a new one.

**Lock:** the **Lock the editor** button (or `/vault/?lock=1`) closes the editor on that computer and makes it forget its
GitHub sign-in there. On a shared computer, also sign out of github.com.

**An honest word:** nothing online is literally unhackable. The vault is strong because a guesser has to get all six parts
right at once, with no hint about which part was wrong, at 5 tries every 15 minutes, and the combination is only ever stored
as a slow, salted scramble. The dials alone are weak (a computer can try a million settings quickly); the long passwords and
two-step verification on GitHub and on the Netlify account (whoever controls Netlify controls the site) are what make it
strong. Never share the combination in a chat, text or email, and never type it anywhere except the vault page. On your own
computer (`node build.js --serve`) the vault does nothing: the lock only exists once the site is on Netlify.

## Security and quantum computers

Quantum computers, once they are big enough, will break the kind of encryption that uses public keys (RSA and elliptic
curves). That matters in two places, and zspan is covered in both:

- **The connection between a reader and the site.** This is the host's job, not the site's code. Netlify's edge uses
  hybrid post-quantum key exchange (ML-KEM, added to the usual X25519) for every site by default, in browsers that support
  it (current Chrome, Edge, Firefox and Safari). So what readers and editors send today can't be recorded and read later.
  The certificate that proves the site is really zspan is still the classic kind everywhere on the web; Netlify plans to
  switch when post-quantum certificates come out, and nothing needs doing here. On Squarespace, check with Squarespace;
  the kit doesn't change it.
- **The vault.** It uses no public-key cryptography at all, only hashing and keyed signatures, which a quantum computer can
  only weaken by half. Since December 2026 they are the strongest standard kind: the combination is stored as a
  PBKDF2-SHA512 hash (300,000 rounds), and the "vault is open" cookie is signed with HMAC-SHA512 and a 512-bit key. That's
  256-bit strength even against a quantum computer, the level of NIST's top post-quantum category. Codes made
  before the 8-digit number was added no longer count (the vault then says it is not set up): make new ones with
  `tools/vault-setup.html` and replace all three in Netlify.

The weakest link is the combination you pick. Two suggested six-word passwords plus the number and the dials are about 155 bits, still out
of reach of a quantum computer, and online every guesser gets only 5 tries per 15 minutes whatever computer they use.

Every page also gets these headers from `netlify.toml`:
- HTTPS only, remembered for two years.
- No other site can show zspan inside a frame.
- Browsers can't guess file types.
- Links don't pass the full page address to other sites.
- No access to the camera, microphone or location.

## zspañol: the Spanish edition

Every page also exists in Spanish under `/es/` (`yoursite/es/`, `/es/story/<url-name>/` and so on), with the logo
**zspañol.** and every button, label and date in Spanish.

**Who sees it.** The front page sends visitors to `/es/` when their browser is set to Spanish or they are in a
Spanish-speaking country (Mexico, Spain, Puerto Rico, Colombia and the rest). Links people share open in the language they
were shared in. **ES** / **EN** in the header (on phones: at the end of the menu) opens the same page in the other language
and remembers the choice for a year, so the front page then opens in that language. This happens on Netlify; the local
preview shows English at `/` and Spanish at `/es/`.

To switch the automatic redirect off: in `netlify.toml`, delete the three `[[redirects]]` rules under "zspañol: the front
page sends Spanish speakers to /es/". The Spanish pages and the switch stay.

**A Spanish version of a story.** The browser editor writes English only for now, so a Spanish version is added by hand, or
by asking Claude to translate the story. It is a file with the same name in `content/es/articles/`, holding only the words:

```json
{
  "title": "Muestra: El titular en español",
  "dek": "Una o dos oraciones.",
  "keyPoints": ["Un punto", "Otro punto"],
  "body": ["Un párrafo.", { "h": "Un subtítulo" }, { "quote": "Una cita.", "by": "quién la dijo" }, { "video": "a-video-id" }],
  "unknowns": ["Lo que aún no sabemos"],
  "sources": [{ "label": "La fuente, en español" }],
  "method": "Cómo hicimos esta nota.",
  "correction": { "text": "Qué se corrigió." }
}
```

- The picture, the times, the section, the topics, the links and the videos come from the English story, so they stay in step
  as the story is updated. Pictures and videos inside the body follow the English story too (the same kind, in the same order);
  add a Spanish `caption` to them if you like.
- A picture's description for screen readers: add `"image"` (the English story's picture) and `"imageAlt"` in Spanish. It is
  used only while the English story keeps that picture.
- A story with no Spanish file shows on the Spanish pages in English, with a small **En inglés** label.
- The same works for live updates (`content/es/briefs/`, same file name, just `"text"`), live coverage
  (`content/es/events/<url-name>.json`: title, short, dek, summary, unknowns, and each update by its `id`), videos
  (`content/es/videos/`: title, dek, strand), the live stream (`content/es/live.json`: title, now, note, the schedule's show and
  about) and the settings (`content/es/site.json`: tagline, description, section names, trending, topic names, newsletter).
  Anything left out shows in English.
- Buttons and labels ("Leer más", "Al minuto", dates) are in `lib/i18n.js`. `node build.js` lists any new label or topic that
  has no Spanish yet.
- Spanish newsletter sign-ups arrive in Netlify as their own form, `newsletter-es`.

## Newsletter

The sign-up box in every footer and at `/newsletter/` works through Netlify Forms once the site is on Netlify: sign-ups appear
in the Netlify dashboard under Forms, where they can be exported or connected to an email service. The newsletter's name,
pitch and points are in `content/site.json` under `newsletter` (draft wording: change it to match what you will send).

## Going live on video

The Live TV page (`/live/`) plays what `content/live.json` points at (or Site settings > Live stream in the browser editor).
Today it plays a 16-second sample loop (`"src"` with `"sample": true`).

- **On YouTube:** paste the live stream's link or video id into `"youtubeId"` (or your channel id starting with UC; a link with
  your @handle will not work). It plays when the reader presses Watch live.
- **Your own stream:** paste the address from your streaming service (it ends in `.m3u8`) into `"hlsUrl"`. It starts by itself
  with the sound off and a Tap for sound button.
- Either one replaces the sample. Set `"now"` to what is on, or leave it empty to use the schedule.
- `"on": false` shows the off-air screen with `"note"`.
- Schedule times are New York time, 24-hour (`"18:00"`); readers see them in their own time zone, with what is on now and next.

## Share a click-around preview

```bash
node preview.js
```

writes `dist-preview/`, a copy of the whole site that works from one page (for a preview link, or a folder on any web server).
The Spanish edition opens from `es.html` beside it (ES / EN go back and forth).

## Hosting

`netlify.toml` is ready: Netlify runs `node build.js` and publishes `dist/`.

**Squarespace:** `node squarespace.js` writes `squarespace/`, the whole site as files to paste into a Squarespace 7.1 site
(Core plan or higher): uploads, the Code Injection header and footer, and one Code Block file per page. The step-by-step
guide and what works differently there (no /admin editor or vault, Squarespace's newsletter block, news updated by pasting) are in `squarespace/README.md`.

## Fonts

Archivo (SIL Open Font License, `assets/fonts/OFL-Archivo.txt`), the closest free match to the logo's heavy italic.
