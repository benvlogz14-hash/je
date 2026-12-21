# Campaign HQ clickable demo

A copy of `campaign-hq/web/` that runs with no server, for opening from a link on a phone or a laptop.

- Every screen is the real app. Its requests are answered from `demo-data/`: replies recorded from the real
  Campaign HQ running the made-up sample campaign (Jane Doe for State Senate). `demo-data/index.json` maps each
  request (path and query) to its file. A request that was not recorded gets the closest recorded one.
- Anything that would change data answers with a plain success and the note "Demo: changes aren't saved".
  Nothing is connected and nothing is ever sent.
- Pages are addressed after a `#` (for example `index.html#/fundraising`), so the folder can be served from anywhere.
- Inter comes from Google Fonts. There is no service worker and no live updates.
- `js/lib/demo.js` is the only new code; the other changes to the copy are marked "demo" in comments.

## Rebuilding it

The scripts are in `_build/` (not used by the demo itself):
1. Start the real server with sample data on port 4300 (`HQ_PORT=4300 HQ_DEMO=1 cargo run -p hq-server`).
2. `node _build/record.mjs http://localhost:4300 <owner sign-in link> rec.json web` walks every page as the owner and
   records the replies (writes are blocked so the sample data stays as it was); `node _build/record2.mjs` adds the
   detail replies that sheets open (event details, flow numbers, transactions and so on) with another sign-in link.
3. `python3 _build/build.py web demo-site rec.json _build/demo.js` makes this folder.
4. Serve the folder's parent with `python3 -m http.server` and run `node _build/test.mjs` and `node _build/interact.mjs`.
   (`node _build/test.mjs <url of demo-site/> <shots dir> demo-site`, `node _build/interact.mjs <url of demo-site/> <shots dir>`.)
5. `python3 _build/publish.py demo-site .build/demo-publish` makes the upload copy: one `demo-data/all.json` instead of a file
   per reply, the vendor `.mjs` files renamed `.js`, no manifest or app icons, under 200 files. Test it the same way.
