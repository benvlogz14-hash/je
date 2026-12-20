# Campaign HQ: how the build runs

Started 2026-12-20. Every agent runs on Opus. Work is saved to the branch `claude/exciting-goldberg-qihxrm` as each part finishes.

**Update, 2026-12-20, 09:40 UTC:** to save usage, the parallel run below was stopped and replaced by one overnight run (`wf_1ffc67e8-756`; the look is Pastel rooms, picked by the founders, see design-lab/DECISION.md) that does the same steps in order with **at most two helpers at a time**, and without separate reviewers per module (each builder reviews its own work; two whole-app audits run at the end). Order: engine kernel and UI kit; ActBlue data and Team; Fundraising and Channels; Finance and Inbox; Flows engine and Schedule; Flow builder and Broadcasts plus Growth tools; AI; Home and sample data; integration; security and product audits; fixes; the Meta app review kit and deployment guides; the final check with `docs/STATUS.md`. The research fact-checks were dropped; builders check facts on the documentation sites themselves.

## Order

| Step | What | Runs as | Done when |
| --- | --- | --- | --- |
| 1 | Research: 5 new topics (Meta app review, open-source alternatives, compliance, Liquid Glass design, stack and hosting), plus a fact-check of the 9 research files written earlier while web pages were blocked | 3 research workflows | files in `docs/research/` end with a "Fact-check" section |
| 2 | Foundation: the Rust kernel, dev kit, server and web plumbing, then a security review and a contract review, then fixes | foundation workflow | the kit conductor writes `.build/foundation-ready` and saves it to the branch |
| 3 | Three competing design takes (Cupertino, Pastel rooms, Home screen), each built, critiqued and fixed | 3 design workflows | each take's journal shows its fix step finished |
| 4 | UI kit: two judges pick a take, it becomes the real kit (every component, chart, icon, the app shell), reviewed and fixed | conductor `kit` | `.build/kit-ready` |
| 5 | Feature lanes, each module built, reviewed by someone else, fixed and saved: **A** ActBlue data and Fundraising, then Finance. **B** Channels (Meta and the phone simulator) and Inbox, then the Flows engine and Broadcasts plus Growth tools, then the visual Flow builder. **C** Team and Schedule (Google Calendar), then AI | conductors `lane` a, b, c (they start after step 2; screens wait for step 4) | `.build/lane-a-done`, `lane-b-done`, `lane-c-done` |
| 6 | Home and the welcome tour, the shared sample data, integration of every module, a security audit and a product audit of the whole app, fixes, the Meta app review kit with legal pages, deployment recipes and the founders' guide, a final check and `docs/STATUS.md` | conductor `finisher` | the final commit and `docs/STATUS.md` |

`.build/` holds the marker files the steps wait on. It is not saved to the branch.

## If something stops

- Each conductor is resumable: run the same workflow script again with its run id (`resumeFromRunId`). Finished steps come back from the cache and the rest runs again.
- A step that gave up waiting returns an error naming what it waited for. Check the marker files in `.build/`, fix the cause, then resume.
- Work already saved is on the branch. Work in progress is on the build machine until a step saves it.

## What the founders do

Nothing while it runs. Afterwards: read `README.md` (written in step 6) and `docs/meta-app-review/`. The Meta app review is submitted by the founder from the verified Meta business account; the kit makes it copy and paste. Real ActBlue, Meta, Google Calendar and Claude connections need the campaign's own accounts and keys, entered on the Settings, Connections cards.
