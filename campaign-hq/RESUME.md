# Picking Campaign HQ back up

Paused on Sunday 20 December 2026 to save usage (the founders needed it for Stringer clips). Everything built so far is saved on the branch `claude/exciting-goldberg-qihxrm`.

## The command

On Monday after 5 p.m., when the usage limit resets, paste this into Claude Code on this repository (this session or a new one):

```
Resume Campaign HQ: follow campaign-hq/RESUME.md
```

## Where it stands (Monday 21 December, early morning)

All 13 parts are built, tested and joined into one program (see docs/INTEGRATION.md): ActBlue mirror, Fundraising, Finance, Instagram and Facebook channels with the phone simulator, Inbox, Automations with the visual flow builder, Broadcasts and growth tools, Schedule with Google Calendar, AI, Team, Home and the sample data. `HQ_PORT=4300 HQ_DEMO=1 cargo run -p hq-server` starts it with the sample campaign and prints one-time sign-in links.

The link demo: `demo-site/` (the real screens answering from recorded sample data), uploaded to the founders' private claude.ai page "Campaign HQ demo" (republished from a copy with the data in one file and .js vendor names, made in `.build/demo-publish`).

Still to do, in order: the security audit and the product audit of the whole app and their fixes, the Meta app review kit (docs/meta-app-review/, legal pages, screencast script), deployment (deploy/, Start Campaign HQ.bat, the Windows build in GitHub Actions, README for the founders), the final check with docs/STATUS.md. Then real-account testing with the founders: ActBlue API keys, the Meta app, Google Calendar, the Anthropic key.

## Update, Monday 21 December, morning

The audits, their fixes, the Meta app review kit, deployment and the final check are done. `docs/STATUS.md` says what
works, how it was tested, what needs the founders' accounts, and the next steps in order. `tests/e2e/all.mjs` runs
every check.

## Update, Monday 21 December, late morning: the build is finished

Every part is done and saved: the audits and their fixes (setup code for the first owner, sign-in limits, link-click
limits, viewers kept out of donor details in alerts), the polish passes (light mode only, no decorative gradients),
the Meta kit, deployment and the final check (333 cargo tests, `node tests/e2e/all.mjs` 16 of 16). The demo was
rebuilt from the finished app (`demo-site/`, `_build/publish.py` makes the upload copy) and the founders' private
"Campaign HQ demo" page was updated with it.

## What Claude does with the command

Nothing is left to build without the founders. When the command is used:
1. Read docs/STATUS.md and tell the founders what's next: hosting, ActBlue, the Meta app and review, Google Calendar,
   the Anthropic key, inviting the staffer and the candidate.
2. Help them through those steps on their own accounts (they sign in themselves; Claude never submits, sends or pays).
3. Only build more when they ask. The next features listed are a Treasurer role, a simpler candidate view, pictures in
   broadcasts, repeating events, a bank connection and chat reactions. One helper at a time, on Opus.
