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
| Live updates (the ticker and the Live updates page) | `content/briefs.json` |
| Live coverage of one event | `content/events/<url-name>.json`, one file per event |
| Videos | `content/videos.json`, files in `assets/video/` |
| The live stream and its schedule | `content/live.json` |
| Name, tagline, sections, the trending line, the newsletter wording | `content/site.json` |
| Page designs | `templates/` (one file per kind of page) and `css/` |
| Colours, fonts, page width | the top of `css/00-base.css` |
| Why it is built this way | `RESEARCH.md` |

Everything in `content/` right now is sample filler, marked "Sample", and the pictures are stand-ins
(credits in `assets/photos/CREDITS.md`). Replace both before launch.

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

## Hosting

`netlify.toml` is ready: Netlify runs `node build.js` and publishes `dist/`.

## Fonts

Archivo (SIL Open Font License, `assets/fonts/OFL-Archivo.txt`), the closest free match to the logo's heavy italic.
