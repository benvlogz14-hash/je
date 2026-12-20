# Euclidean Media Group website

Plain HTML, one stylesheet and one small script. No build step: open `index.html` in a browser to see it.

## Pages
- `index.html`: home
- `work.html`: Shorts, thumbnails and titles
- `services.html`: what each plan includes
- `plans.html`: prices, comparison table, questions
- `about.html`: the company and the founders
- `contact.html`: the contact form

## Putting your own videos in
The video spots show drawn example Shorts until real clips are added.

1. Put the clip in a `media` folder next to the pages, for example `media/castle.mp4`. Short MP4s under about 10 MB load fastest.
2. Find the tile on the page. Each one starts with `<div class="tile"`.
3. Inside its `<div class="frame">`, replace the drawn `<div class="short ...">…</div>` with:

```html
<video data-src="media/castle.mp4" poster="media/castle.jpg" muted playsinline loop></video>
```

The tile then plays on hover and opens in the player on click. Add `data-title="..."` and `data-blurb="..."` to the tile to fill the player's text.

Founder photos go in `about.html`: replace the letters inside `<div class="face">` with `<img src="media/ryan.jpg" alt="Ryan Rosario">`.

## Placeholders to replace
Search the pages for `PLACEHOLDER` and `DRAFT`:
- The email, phone, town and hours (footer, contact page, and `EMAIL` at the top of `js/site.js`).
- The story, dates and bios on the company page.
- The founders' quote on the home page.

## Forms
The contact form and the newsletter sign-up send through Netlify Forms once the site is hosted on Netlify. Until then the contact form shows the visitor their message ready to copy, with the email address. When you have a domain, add it to `LIVE_HOSTS` at the top of `js/site.js`.

## Fonts
Anton and Schibsted Grotesk, both under the SIL Open Font License (`fonts/OFL-*.txt`).
