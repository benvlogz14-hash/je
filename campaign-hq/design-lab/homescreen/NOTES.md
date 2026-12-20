# Home screen take: design notes

The brief says "I want the app to look like an iPhone". This take reads that literally: the person who only
knows her iPhone should recognise the place in the first second. A dock of app icons to get around, a board of
widgets for the day, grouped lists and sheets for everything else.

## Plan

### Colour (light)

| Name | Hex | Use |
| --- | --- | --- |
| Wallpaper | `#EDF0F5` | `--bg-grouped`, the flat cool page behind the widgets (the home screen's wallpaper, one calm colour, no picture) |
| Widget white | `#FFFFFF` | `--surface`, every widget and list |
| Ink | `#1B1D22` | `--ink`, titles and numbers |
| Quiet ink | `#5B5F69` | `--ink-3`, captions (5.9:1 on white) |
| Campaign blue | `#2563D9` | `--accent`, primary buttons and links (white text 5.2:1) |
| Nine pastel tones | see tokens.css | one per app area, used as the icon tile fill (`-soft`) with the glyph in `-ink` |

Badges use a deeper red (`#D1343B`, white text 4.9:1) like iOS's unread badges.
Glass is only on the dock, the top strip, sheets and menus: white at about 60 % with a 24 px blur, a 1 px rim
and a top highlight. With reduced transparency it turns solid.

### Type

One family: the system font (San Francisco on Apple devices) with Inter as the bundled fallback.
Apple's text styles, unchanged: large title 34/41 bold (40/48 on wide screens), title 1 28, title 2 22,
title 3 20, headline 17 semibold, body 17, callout 16, subhead 15, footnote 13, caption 12.
Numbers use tabular figures. Widget numbers are set large (28 to 34) in semibold, labels small and quiet above them.

### Layout

No sidebar. One navigation pattern for every width: the dock.

```
 ┌───────────────── thin glass strip (52 px) ──────────────────┐
 │ [JD] Jane Doe for State Senate   Home (on scroll)   ●●● [bell]│
 └──────────────────────────────────────────────────────────────┘
   Good morning, Jane                                [Add a goal]
   Here is where the campaign stands today.

   ┌── medium ──────────┐ ┌ small ┐ ┌ small ┐        4 columns on wide screens,
   │ Raised this month  │ │Donors │ │Avg    │        2 on phones; rows are 164 px.
   └────────────────────┘ └───────┘ └───────┘        small 1x1, medium 2x1,
   ┌ small ┐ ┌ small ┐ ┌── medium ──────────┐        large 2x2, extra large 4x2
   │Monthly│ │Bank   │ │ Quarter goal ring  │
   └───────┘ └───────┘ └────────────────────┘
   ┌── large ───────────┐ ┌── large ───────────┐
   │ Raised per day     │ │ Needs you          │
   │ (area + goal line) │ │                    │
   └────────────────────┘ └────────────────────┘
          ...content scrolls under the dock...
        ┌─────────────────────────────────────────┐
        │ [□] [□] [□] [□] [□] [□] [□] [□] │ [□]   │  floating glass dock, centred
        │ Home Money ...                   Kit    │  labels under every icon
        └─────────────────────────────────────────┘
```

On phones the dock becomes the tab bar (Home, Money, Inbox, Schedule, More), same tiles and labels.
Text is left aligned everywhere; only the collapsed title in the strip is centred, as in iOS.

### Principles

1. The dock is the memorable thing. Icons are rounded squares (the iOS squircle radius, 23 % of the side) in
   flat pastel with one Lucide glyph; hover lifts the icon, a dot marks the open area, red badges count unread.
2. Widgets have one job and a clear title in the top left, like iOS widgets. Sizes come from one grid, so the
   board always lines up.
3. Glass only where iOS puts it. Numbers sit on solid white.
4. Concentric corners: widgets 24 px, inner wells 24 - 8 = 16 px, chips and buttons as pills.
5. Plain sentence-case words, no arrows on buttons, no all-caps, no gradients except the glass rim.

## Review against the brief

- First draft had a pastel-tinted wallpaper per area (sky on Home, peach on Inbox). It read as decoration and fought
  the tone tiles, so the wallpaper is one calm cool grey for every area and the tone lives only in the icon and
  each area's lead widget.
- First draft hid dock labels until hover (macOS). The candidate is not tech-savvy and the iPhone always shows names
  under icons, so labels are always visible.
- A gradient "hero" number was never on the table; the first widget is a plain medium widget with a sparkline.

## Decisions while building

- `Card` takes an extra `size` prop (`s`, `m`, `l`, `xl`) that places it on the widget grid when it sits inside a
  `Grid` with `widgets`. Both are optional additions; without them Card and Grid behave as the contract says.
- `AppShell` takes `areas: [{ id, label, icon, tone, badge, href }]`, `current`, `onNavigate`, `phoneTabs`
  (ids for the phone tab bar, the rest go under More), `extra` (areas after the dock divider), `campaign`,
  `user`, `online`, `notifications`.
- Areas that the demo does not design in full (Fundraising, Finance, Automations, Schedule, Team, Settings) still
  open: each shows a small page built from the same widgets, so no dock icon is dead.
- The three charts are drawn by hand in `js/demo/charts.js` for this take only.
