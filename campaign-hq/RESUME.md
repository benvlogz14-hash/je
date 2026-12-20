# Picking Campaign HQ back up

Paused on Sunday 20 December 2026 to save usage (the founders needed it for Stringer clips). Everything built so far is saved on the branch `claude/exciting-goldberg-qihxrm`.

## The command

On Monday after 5 p.m., when the usage limit resets, paste this into Claude Code on this repository (this session or a new one):

```
Resume Campaign HQ: follow campaign-hq/RESUME.md
```

## Where it stands

Done and saved:
- The plan: `ARCHITECTURE.md` (every module, table, endpoint and rule), `docs/UI-KIT.md`, `BUILD-PLAN.md`, and the research notes in `docs/research/`.
- The look: the founders picked Pastel rooms (`design-lab/DECISION.md`).
- The engine kernel (`crates/core`, `crates/devkit`, `crates/server` and the module stubs), commit 0caf194.
- The real UI kit built from Pastel rooms, every component and chart (`web/`), commit fd48ccc.
- A clickable demo for Juvin: `design-lab/rooms-demo`, a copy of `design-lab/rooms` that works from any folder (relative paths, Inter from Google Fonts; sample data only, nothing connected), published as the private claude.ai page "Campaign HQ demo".

Half-built when paused (saved as they were, may not compile yet):
- The ActBlue mirror (`crates/actblue`) and Team (`crates/team` and its pages).

Not started:
- Fundraising, Finance, the Instagram and Facebook channels, Inbox, Automations (flows and the flow builder), Broadcasts and growth tools, Schedule with Google Calendar, AI, Home, the sample data, joining it all up, the security and product checks, the Meta app review kit, setup and the installer, and the final check.

## What Claude does with the command

1. Read this file, `BUILD-PLAN.md`, `ARCHITECTURE.md`, `docs/UI-KIT.md` and `design-lab/DECISION.md`.
2. Keep usage low: one Workflow with at most two helpers at a time, on Opus, and no research fan-outs. If the founders say usage is getting low, stop the run and save.
3. Put the build scripts back where the saved run expects them, unchanged (byte for byte, so the finished steps come back from the cache), making the folders first:
   - `docs/build-scripts/conductor.js` to the session's scratchpad as `hq-conductor.js` (any path works).
   - `docs/build-scripts/foundation-briefs.js` to `/root/.claude/projects/-home-user-je/c63facb3-0eb4-5dd3-bbee-2fa2b8d09544/workflows/scripts/hq-foundation-wf_ce7d4fd3-bea.js`.
   - `docs/build-scripts/read-page.js` to `/tmp/claude-0/s/259802279181/scratchpad/probe/read-page.js`.
4. Recreate the markers the conductor waits on (`.build/` is not in git): `campaign-hq/.build/foundation-ready` and `campaign-hq/.build/kit-ready`.
5. Start it: `Workflow({ scriptPath: "<the restored conductor>", resumeFromRunId: "wf_1ffc67e8-756" })`, with no args. The kernel and UI kit come back from the cache; ActBlue and Team start again and carry on from the files already in `crates/actblue` and `crates/team`. If the resume is refused (a new session), first take the finished kernel and kit steps out of the overnight order in the conductor, then start it fresh: every step checks what is already in the repository and carries on from there.
6. Tell the founders it is running, what comes next, and that each finished part is saved to GitHub.
