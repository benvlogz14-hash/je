# zspan

The zspan news site: a white site with the logo's lavender, a live updates ticker, stories, video and a 24/7 live page.
Plain HTML made by one small Node script. No frameworks and nothing to install.

## See it

```bash
node build.js --serve
```

Then open http://localhost:4173. It rebuilds when a file changes.

## Where things are

| What | Where |
| --- | --- |
| Stories | `content/articles/<url-name>.json` (one file per story) |
| Live updates (the ticker and the Live updates page) | `content/briefs.json` |
| Videos | `content/videos.json` |
| The live stream and its schedule | `content/live.json` |
| Site name, tagline, sections | `content/site.json` |
| Page designs | `templates/` (one file per kind of page) and `css/` |
| Colours and fonts | top of `css/00-base.css` |

Everything in `content/` right now is sample filler, marked "Sample". Replace it before launch.

## A story

```json
{
  "title": "Headline",
  "dek": "One or two sentences under the headline.",
  "section": "politics",
  "author": "Name",
  "published": "2026-12-20T08:00:00Z",
  "featured": 1,
  "image": "/assets/photos/name.jpg", "imageAlt": "What the photo shows", "imageCredit": "Photographer / Source",
  "keyPoints": ["Optional", "three", "points"],
  "body": ["A paragraph.", { "h": "A subhead" }, { "quote": "A quote.", "by": "Who said it" }, { "list": ["One", "Two"] }, { "video": "video-id" }]
}
```

`featured: 1` is the front page lead; 2 to 5 sit beside it. Without it, stories run newest first.

## Going live

In `content/live.json` set `"on": true` and put the YouTube live video id in `"youtubeId"`. The Live page, the red pill at the top and the home page band switch over.

## Fonts

Archivo (SIL Open Font License, `assets/fonts/OFL-Archivo.txt`), the closest free match to the logo's heavy italic.
