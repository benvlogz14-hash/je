# hq-growth: growth tools

Ways people start a conversation with the campaign, each with its own automatic answer and numbers. Page:
`/automations/growth` (`web/js/pages/automations/growth.js`, styles `web/css/pages/growth.css`).

Files: `src/tools.rs` (the kinds, checks, and the plan of flows, triggers and links each tool needs), `src/lib.rs`
(routes, saving flows and triggers), `src/qr.rs` (QR codes as SVG and PNG, written in code), `src/page.rs` (the
public bio page).

## Kinds

| Kind | What it makes |
|---|---|
| `comment_to_dm` | a comment trigger on chosen posts (or any), words to match, once per person, rotating public replies, the private message with a donate or link button (a 5-step wizard on the page) |
| `story_reply`, `keyword`, `welcome` | the trigger and a one-message flow |
| `ref_link` | a `ref_link` trigger and a tracked link to `https://ig.me/m/<username>?ref=<word>` or `https://m.me/<page>?ref=<word>` |
| `qr_code` | the same, plus a QR code (SVG, PNG, a printable sheet of 6) |
| `bio_page` | a public page at `/p/<slug>` with the campaign's name, a photo and up to 8 tracked buttons (donate, volunteer, events, message us, any link) and the paid for by line |
| `ice_breakers` | up to 4 starter questions (80 characters) with answers; saved on the account through `POST /api/channels/{id}/ice-breakers` |
| `menu` | up to 20 items (30 characters) that open a link or send an answer; saved through `POST /api/channels/{id}/menu` |

Each tool owns its flows (folder "Growth tools") and triggers, kept in step when it is edited, paused with it and
removed (or archived when people ran them) when it is deleted. Gifts are counted under its refcode (`dm_comment`,
`dm_story`, `dm_keyword`, `dm_welcome`, `dm_<word>`, `dm_starter`, `dm_menu`). Starter questions and menu items
send the payloads `ice_breaker:N` / `menu:N`, which match the triggers the tool makes.

## Endpoints

| | |
|---|---|
| `GET/POST /api/growth/tools` | list with numbers (hits, taps, runs, raised) / make one (automations access) |
| `GET/PATCH/DELETE /api/growth/tools/{id}` | detail with its flows, links and `channel_items` / edit / remove |
| `GET /api/growth/tools/{id}/qr.svg`, `qr.png` `?size=&download=1` | the QR code |
| `GET /api/growth/channels` | accounts that can make chat links |
| `GET /api/growth/slug-free?slug=&except=` | is a bio page address free |
| `GET /p/{slug}` | the public bio page (no sign-in; its own strict security policy, everything escaped) |

Reading needs inbox access; changing needs automations access. Events: `growth.tool.changed` (id only).

## Running it

    export CARGO_TARGET_DIR=$PWD/target/overnight
    cargo test -p hq-growth
    HQ_PORT=4318 HQ_DEMO=1 cargo run -p hq-growth --example growth-dev

## Not done yet

- The Flows engine must answer `ice_breaker:N` and `menu:N` payloads with the tool's triggers (they carry
  `config.payload`).
- Photo upload for the bio page (a picture's https address, or a public file, for now).
