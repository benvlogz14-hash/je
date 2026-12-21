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

## What Claude does with the command

1. Read this file, docs/INTEGRATION.md, ARCHITECTURE.md and design-lab/DECISION.md.
2. Keep usage sensible: one Workflow, at most two helpers at a time, on Opus.
3. Run the remaining steps above. The prompts for them are in `finishSteps()` in `docs/build-scripts/conductor.js` (audit:security, the product audit, fix:audits, meta-review-kit, deploy-docs, final); write a small workflow that runs those prompts (skip home, demo and integrate, which are done).
4. Tell the founders what is running and save to GitHub after each part.
