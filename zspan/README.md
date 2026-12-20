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
| Name, tagline, sections, the trending line | `content/site.json` |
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
  "tags": ["transit", "local government"],
  "image": "/assets/photos/name.webp", "imageAlt": "What the photo shows", "imageCredit": "Photographer / Source",
  "keyPoints": ["Three", "short", "points"],
  "body": ["A paragraph.", { "h": "A subhead" }, { "quote": "A quote.", "by": "Who said it" }, { "list": ["One", "Two"] }, { "video": "video-id" }]
}
```

- `featured: 1` is the front page lead; 2 to 5 follow it. Without it, stories run newest first.
- `tags` become topic pages (`/topic/transit/`) and fill each section's menu.
- The trending line under the tabs is the `trending` list in `content/site.json`. Live coverage shows there first by itself.

## Live updates and live coverage

- A quick update for the ticker: add one entry to `content/briefs.json` (`id`, `time`, `section`, `text`, optional `link`, `breaking`).
- Live coverage of an event: one file in `content/events/` with `status: "live"`, a `short` name for the trending line,
  the "what we know" points and the entries, newest first. Set `status: "ended"` when it is over.

## Going live on video

In `content/live.json` set `"on": true` and put the YouTube live video id in `"youtubeId"` (or a stream address in `"hlsUrl"`).
The Live TV page, the pill in the header and the home page switch over.

## Share a click-around preview

```bash
node preview.js
```

writes `dist-preview/`, a copy of the whole site that works from one page (for a preview link, or a folder on any web server).

## Hosting

`netlify.toml` is ready: Netlify runs `node build.js` and publishes `dist/`.

## Fonts

Archivo (SIL Open Font License, `assets/fonts/OFL-Archivo.txt`), the closest free match to the logo's heavy italic.
