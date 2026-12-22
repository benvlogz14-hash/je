# Campaign HQ UI kit contract

This file is the contract between the UI kit (the look) and every page. Pages only use what is listed here.
If a page needs something that is missing, it builds it locally in its own folder and says so in its report; it never edits the kit.

The screen layer has no build step: plain ES modules, Preact + htm, plain CSS.

```js
import { html, useState, useEffect, useMemo, useRef, useCallback } from '/js/lib/html.js';
import { Page, Card, Stat, Button, toast } from '/js/ui/index.js';
import { api, useApi } from '/js/lib/api.js';
import { money, num, pct, relTime } from '/js/lib/format.js';
import { LineChart, BarChart, Donut } from '/js/lib/charts.js';
```

All imports are absolute from the web root (`/js/...`, `/css/...`), so a file works wherever it sits.

**The look is "Pastel rooms"** (picked by the founders on 2026-12-20, see `design-lab/DECISION.md`). Every area of the app is a
softly coloured room: the shell puts `data-room="<tone>"` on `<html>` for the area you are in, and the page wall, the key card,
selected rows, chips, primary buttons, switches and chart marks all take that tone (they cross-fade when you change area).
**Two looks:** Pastel (`data-theme="light"`, the default) and Grayscale (`data-theme="gray"`: the same rooms in off-black,
grays and off-white, at the end of `tokens.css`, screens only so prints stay light). `applyAppearance` treats any other
saved theme as Pastel. Text on a mark uses `--ink-on-accent`, `--ink-on-line` or `--ink-on-bad`, never plain white. The glass keeps a plain top line
instead of an inner glow, and chosen items in a `Segmented` or tab row glide to their new place.
Cards stay white so numbers read cleanly. `data-tone="<tone>"` on any element makes it a small room of its own (a card about
another area, a toned badge). The kit gallery at **`/dev/kit.html`** (served only with `--dev`) shows every component and chart in every state,
in any room; `node tests/e2e/kit.mjs` checks it. Its switch shows Pastel or Grayscale.

## How to build a page

```js
// web/js/pages/fundraising/overview.js
import { html, useState } from '/js/lib/html.js';
import { Page, Grid, Stat, Card, Button, EmptyState, Skeleton, toast } from '/js/ui/index.js';
import { LineChart } from '/js/lib/charts.js';
import { useApi } from '/js/lib/api.js';
import { money, moneyCompact } from '/js/lib/format.js';

export default function FundraisingOverview() {
  const [range, setRange] = useState('30d');
  const { data, loading } = useApi('/api/fundraising/summary', { params: { range }, live: ['actblue.*'] });
  return html`<${Page} title="Fundraising" subtitle="Your ActBlue money, copied here every few minutes."
      actions=${html`<${Button} variant="primary" icon="link" onClick=${() => toast('Link copied')}>New link<//>`}>
    <${Grid} min=${240} cols=${3}>
      <!-- The key card: one per page, the tone of the area, the number that matters most. -->
      <${Stat} filled size="lg" tone="mint" icon="hand-coins" label="Raised this cycle" loading=${loading}
        value=${data && money(data.raised)} delta=${data && data.delta} deltaLabel="on the last cycle"
        trend=${data && data.trend} style=${{ gridColumn: '1 / -1' }} />
      <${Stat} icon="users" tone="mint" label="Donors this month" value=${data && data.donors} loading=${loading} href="/fundraising/donors" />
    <//>
    <${Card} title="Raised per day" subtitle="The dotted line is the daily pace for the goal">
      ${loading ? html`<${Skeleton} h=${240} />`
        : data.days.length ? html`<${LineChart} label="Raised per day" yFormat=${moneyCompact}
            series=${[{ name: 'Raised', points: data.days }]} goal=${{ value: data.pace, label: 'Pace needed' }} />`
        : html`<${EmptyState} icon="hand-coins" title="No gifts yet">Connect ActBlue on Settings, Connections.<//>`}
    <//>
  <//>`;
}
```

- Inside the shell, `actions` move into the glass top bar, the area's tabs from the registry appear under the title by
  themselves (do not draw them again), and the title collapses into the bar as the page scrolls.
- Give the page a single `tone`d key card (a `Stat filled size="lg"` or a `Card tone`); everything else stays white.
- Leave `tone` off badges, tags, progress bars, list tiles and empty states unless they belong to another area: they take
  the room's tone.
- Numbers in `style` objects are pixels (`style=${{ marginTop: 12 }}`): the kit puts back Preact 10's rule, which Preact 11
  dropped. Prefer tokens (`var(--s-3)`) anyway.
- A page file that does not exist yet shows a calm "This part is being built" panel (with the area's tabs still working),
  not an error.

## What the founders asked for (the brief, in their words)

- "I want the app to look like an iPhone. I want the whole thing to look like an Apple app. I want it to actually look like a solid app."
- "A pastel color scheme." "Boxes rounded." "Replicate a liquid glass effect."
- "Not hallucinate and use weird gradients."
- "All the buttons to be clickable." "Intuitive and interactive."
- The candidate is "very non-tech savvy": big clear labels, plain words, nothing that needs explaining.
- Some scroll motion like Apple's site, where content slides under glass or under a device as you scroll.

What that means for every screen:

1. iOS 26 idiom: large titles that collapse on scroll, grouped inset lists, sheets, segmented controls, a floating glass bar for navigation. Liquid Glass belongs to the navigation layer (bars, sheets, menus, floating controls). Content sits on solid, calm surfaces so numbers stay readable.
2. Pastel, flat fills. No decorative gradients, no glow, no neon, no purple-to-blue washes. The only gradients allowed are the tiny optical ones that make glass read as glass (rim light, edge highlight).
3. Rounded everything, with concentric radii (an inner corner = outer radius minus the padding).
4. Every control does something. No dead buttons, no "coming soon" controls. If it cannot work yet, it is not drawn.
5. Plain words in sentence case. No all-caps labels, no middle-dot separated meta strings, no arrows glued to button text, no monospace for numbers (use tabular figures).
6. Motion answers the person (open, close, confirm, drag) or is tied to scroll. Nothing loops or floats on its own. `prefers-reduced-motion` and `prefers-reduced-transparency` are honoured.
7. Text passes WCAG AA on its surface. Focus rings are visible. Hit targets are at least 44 px on touch.

## Design tokens (`/css/tokens.css`)

CSS custom properties on `:root`. Names are fixed; values belong to the kit. There are no dark values any more (light only).

| Group | Tokens |
| --- | --- |
| Page | `--bg` (window), `--bg-grouped` (page behind cards), `--surface` (card), `--surface-2` (nested or inset), `--surface-3` (pressed, wells), `--hairline`, `--separator` |
| Text | `--ink`, `--ink-2`, `--ink-3`, `--ink-on-accent`, `--link` |
| Accent | `--accent`, `--accent-ink` (accent-coloured text that passes AA on `--surface`), `--accent-soft`, `--accent-softer` |
| Tones | for each tone `mint`, `sky`, `peach`, `lavender`, `butter`, `rose`, `sage`, `sand`, `slate`: `--<tone>-softer`, `--<tone>-soft`, `--<tone>-solid` (marks, chart fills), `--<tone>-ink` (text on `-soft`, AA) |
| Meaning | `--good`, `--good-soft`, `--good-ink`; `--warn`, `--warn-soft`, `--warn-ink`; `--bad`, `--bad-soft`, `--bad-ink`; `--info`, `--info-soft`, `--info-ink` |
| Charts | `--series-1` to `--series-8`, `--grid`, `--axis`, `--chart-ink` |
| Radius | `--r-xs`, `--r-sm`, `--r-md`, `--r-lg`, `--r-xl`, `--r-pill` |
| Space | `--s-1` (4 px) to `--s-10` (64 px) |
| Type | `--font`, `--fs-large-title`, `--fs-title1`, `--fs-title2`, `--fs-title3`, `--fs-headline`, `--fs-body`, `--fs-callout`, `--fs-subhead`, `--fs-footnote`, `--fs-caption`, with matching `--lh-*` |
| Depth | `--shadow-1`, `--shadow-2`, `--shadow-pop` |
| Glass | `--glass-bg`, `--glass-blur`, `--glass-sat`, `--glass-border`, `--glass-highlight`, `--glass-shadow` |
| Motion | `--spring`, `--spring-soft` (CSS `linear()` springs), `--ease-out`, `--dur-1`, `--dur-2`, `--dur-3` |
| Layout | `--nav-w`, `--topbar-h`, `--tabbar-h`, `--content-max`, `--page-pad` |
| Rooms (kit extras) | `--room-softer`, `--room-soft`, `--room-solid`, `--room-ink` (the four room colours; registered with `@property` so a change of room cross-fades), `--fill`, `--fill-hover`, `--fill-press` (quiet controls and tracks, tinted by the room), `--accent-line` (thin strokes one step deeper than `--accent`, 3:1 on white), `--ink-on-soft-2` (second line of text on a key card), `--ink-on-line` (checks and numbers on `--accent-line`), `--focus`, `--glass-bg-strong` (sheets, menus, toasts), `--scrim`, `--series-other`, `--font-rounded` (big numbers), `--rail-w`, `--edge` (how far floating glass sits from the window edge), `--text-scale` and `--simple-scale` (Appearance text size and the simple view scale the whole type ramp) |

The accent is the room: `--accent` is the current tone's solid, `--accent-ink` its ink, `--accent-soft` its fill. Primary
buttons are the tone's solid with its ink on top. Meanings `good`, `warn`, `bad` and `info` work as tones too (`data-tone="bad"`
is the rose room). Every pair the kit draws was checked for WCAG AA in all nine rooms (normal text 4.5:1,
strokes and icons 3:1). The only gradients in the kit are hard-stop fills that are not decoration: the slider's filled part,
the zero line of a bar with negative numbers, and the stripes on a heatmap cell with no data.

Font: `--font` is the system stack first (San Francisco on Apple devices) and the bundled Inter variable font (`/fonts/InterVariable.woff2`, open licence) everywhere else. Numbers that line up use `font-variant-numeric: tabular-nums`.

Tones are how colour carries meaning. Each area of the app owns one tone (its nav icon, its key card, its chart lead colour):

| Area | Tone |
| --- | --- |
| Home | sky |
| Fundraising | mint |
| Finance | sage |
| Inbox | peach |
| Automations | lavender |
| Schedule | rose |
| Team | butter |
| Settings | slate |

## Shell (`AppShell`, owned by the kit, driven by `/js/pages/registry.js`)

- Wide screens: a floating glass navigation (rounded, inset from the window edge) with the campaign name, the seven areas, and the signed-in person; content scrolls beneath a glass top bar that shows the collapsed title, page actions, the bell and who is online.
- Phone widths (under 640 px): a floating glass tab bar with Home, Money, Inbox, Schedule and More; iOS large title at the top.
- Sub-pages of an area are tabs under the title (a `Segmented`), never a second sidebar.
- "Simple view" (the candidate's default): Home, Schedule, Approvals, Team chat, Call time, with larger type.
- Phones: the signed-in person's avatar sits top left (their settings, simple view, appearance, sign out); "More" opens the
  remaining areas plus the same settings. Tablets (640 to 1099 px) get a slim rail of room tiles instead of the sidebar.
- Top bar: page actions, the "Sample data" pill (when `sampleData` is on; it explains itself when pressed), "Reconnecting"
  while live updates are down, who is online, Search (also `/` or Ctrl+K: finds pages, plus anything a page adds) and the bell.
- Hooks for the Home builder (or any page), from `/js/ui/index.js`. Each returns a function that puts the default back.
  - `setShellBell({ count, render({ close }) })`: the bell's count badge and what its panel shows (default: "Nothing new").
  - `setShellSearch({ placeholder, search(q) })`: `search` resolves to `[{ title, subtitle, href, icon, tone }]`, shown above
    the matching pages.
  - `setShellCounts({ inbox: 3 })`: small counts beside areas in the navigation.
- `BeingBuilt({ area, tab })` is the panel main.js shows for a page whose file does not exist yet (no page uses it today:
  every route in the registry has its page).
- `SampleDataPill()` is the "Sample data" pill the top bar draws; `Toaster()` hosts toasts and the confirm and prompt
  dialogs (main.js mounts one; the first toast mounts one if none is). Pages never draw either themselves.
- A route the signed-in person may not open shows "This page is not open to you" in the shell (main.js checks the route's
  `perm`); `tests/e2e/all.mjs` checks this for every route and role.

## Components (`/js/ui/index.js`)

Every component accepts `class` and `style` and passes unknown props to its root element. `tone` is one of the tone names. `icon` is an icon name (see Icons).

### Layout
- `Page({ title, subtitle, actions, tabs, tab, onTab, back, toolbar, wide, children })`: page scaffold. `tabs` is `[{ id, label, count }]`; `back` is `{ label, href }`; `actions` are buttons shown top right; `toolbar` is a row under the title (filters, date range).
- `Section({ title, subtitle, action, children })`
- `Grid({ cols, min, gap, children })`: responsive grid; `min` is the smallest column width in px before it wraps.
- `Stack({ gap, row, align, justify, wrap, children })`, `Divider()`, `Spacer()`

### Surfaces
- `Card({ title, subtitle, action, footer, tone, glass, flush, onClick, href, icon, iconTone, children })`: `tone` makes it the room's key card (soft fill, ink text); `icon` (with `iconTone`) puts a tile in the header. A clickable card keeps its inner buttons working on their own.
- `Stat({ label, value, delta, deltaLabel, goodWhen, sub, icon, tone, trend, href, onClick, loading, filled, size })`: `delta` is a fraction (0.18 shows "+18%"); `goodWhen` is `'up'` (default) or `'down'`; `trend` is an array of numbers drawn as a sparkline. `filled` makes it the key card in `tone`; `size="lg"` makes the number the hero of the page.
- `Tile({ icon, tone, size })`: the small rounded square of colour behind an icon (kit extra).
- `Banner({ tone, icon, title, action, onClose, children })`
- `Callout({ tone, icon, title, children })`
- `EmptyState({ icon, title, action, children })`
- `Skeleton({ h, w, lines, round })`, `Spinner({ size })`

### Controls
- `Button({ variant, tone, size, icon, iconRight, loading, disabled, full, href, onClick, type, children })`: `variant` is `primary`, `secondary` (default), `ghost`, `danger` or `glass`; `size` is `sm`, `md`, `lg`.
- `IconButton({ icon, label, variant, size, badge, active, onClick, href })`: `label` is required (screen readers and the tooltip).
- `Segmented({ options, value, onChange, size, full })`: `options` is `[{ value, label, icon, count }]`.
- `Tabs({ tabs, value, onChange })`: `tabs` is `[{ id, label, count, icon }]`.
- `Toggle({ checked, onChange, label, hint, disabled })`, `Checkbox({ checked, onChange, label, hint })`, `Radio({ options, value, onChange })`
- `Field({ label, hint, error, optional, children })`
- `Input({ value, onInput, type, placeholder, icon, prefix, suffix, clearable, disabled, autofocus, onEnter })`: `onInput` receives the string.
- `Textarea({ value, onInput, rows, autosize, maxLength })`
- `Select({ value, onChange, options, placeholder })`: `options` is `[{ value, label }]`.
- `MoneyInput({ cents, onChange })`, `DateInput({ value, onChange })` (`YYYY-MM-DD`), `TimeInput({ value, onChange })` (`HH:MM`), `SearchInput({ value, onInput, placeholder })`, `Slider({ value, min, max, step, onChange })`, `TonePicker({ value, onChange })`
- `Chip({ selected, onClick, icon, count, tone, onRemove, children })`
- `DateRange({ value, onChange, presets })`: `value` is `{ preset, from, to }`; presets `today`, `7d`, `30d`, `mtd`, `qtd`, `ytd`, `cycle`, `all`, `custom`.
  `rangeFor(preset, { today, cycleStart })` gives the `{ from, to }` for a preset in the campaign's zone (`cycle` starts on
  January 1 of the last odd-numbered year unless `cycleStart` is given; `all` gives `from: null`).
- `Menu({ trigger, items, align })`: `items` is `[{ label, icon, onClick, href, danger, checked, disabled } | 'divider']`.
- `FileDrop({ accept, multiple, onFiles, title, hint, busy })`
- `CopyButton({ text, label })`

### Lists and data
- `List({ inset, children })`, `ListRow({ title, subtitle, leading, trailing, value, chevron, onClick, href, selected, tone, unread })`
- `Table({ columns, rows, rowKey, onRowClick, sort, onSort, empty, loading, dense, sticky, selectable, selected, onSelect })`: `columns` is `[{ key, label, align, width, num, sortable, render }]`; `sort` is `{ key, dir }`.
- `LoadMore({ onClick, loading, done })`
- `Badge({ tone, dot, children })`, `Tag({ tone, onRemove, children })`
- `Avatar({ name, src, tone, size, presence })`, `AvatarStack({ people, max, size })`: `presence` is `online`, `away`, `busy` or `offline`; without `tone` a stable tone is picked from the name.
- `Progress({ value, max, tone, label })`, `ProgressRing({ value, max, size, tone, children })`, `GoalBar({ value, goal, label, tone, markers })`
- `KeyValue({ items, cols })`: `items` is `[{ label, value }]`.
- `Timeline({ items })`: `items` is `[{ at, icon, tone, title, body }]`.

### Overlays
- `Sheet({ open, onClose, title, subtitle, size, footer, children })`: centred on wide screens, a bottom sheet on phones; `size` is `sm`, `md`, `lg`, `full`.
- `Drawer({ open, onClose, title, side, width, footer, children })`
- `Popover({ trigger, align, children })`, `Tooltip({ text, children })`
- `toast(message, { tone, action, duration })`: `action` is `{ label, onClick }`.
- `confirm({ title, body, confirmLabel, cancelLabel, danger })` returns a promise of `true` or `false`.
- `prompt({ title, label, value, placeholder, confirmLabel })` returns a promise of the text or `null`.

### Messaging pieces
- `PhoneFrame({ app, title, subtitle, avatar, footer, children })`: an iPhone drawn in CSS; `app` is `instagram`, `messenger` or `plain`.
- `ChatBubble({ side, text, image, buttons, quickReplies, card, time, status, by })`: `side` is `in` or `out`; `by` is `flow`, `ai`, `agent`, `broadcast` (shown as a small label under automated messages).

### Small things
- `Icon({ name, size, stroke, label })`, `Kbd`, `Stepper({ steps, current, onStep })`, `Dot({ tone, label })`, `VisuallyHidden`, `Portal`, `usePhone()`, `useMedia(query)`, `cx(...)`, `TONES`, `toneColor(tone)`

## Icons

`Icon` draws line icons from the Lucide set (ISC licence), stored as path data in `/js/lib/icons.js`. Names are Lucide's (`house`, `hand-coins`, `wallet`, `messages-square`, `workflow`, `calendar-days`, `users`, `settings`, `bell`, `search`, `plus`, `chevron-right`, `chevron-left`, `chevron-down`, `x`, `check`, `ellipsis`, `arrow-up-right`, `arrow-down-right`, `trending-up`, `trending-down`, `download`, `upload`, `link`, `qr-code`, `copy`, `pencil`, `trash-2`, `filter`, `refresh-cw`, `send`, `bot`, `sparkles`, `zap`, `tag`, `clock`, `map-pin`, `phone`, `mail`, `instagram`, `facebook`, `heart`, `eye`, `eye-off`, `lock`, `shield-check`, `circle-alert`, `info`, `circle-help`, `star`, `flag`, `megaphone`, `repeat`, `receipt`, `landmark`, `piggy-bank`, `chart-line`, `chart-column`, `chart-pie`, `list-checks`, `message-circle`, `at-sign`, `image`, `paperclip`, `smile`, `play`, `pause`, `git-branch`, `shuffle`, `timer`, `text-cursor-input`, `globe`, `log-out`, `user-plus`, `sun`, `moon`, `grip-vertical`, `maximize-2`, `external-link`, `file-text`, `printer`, `share-2`, and more as pages need them). Apple's SF Symbols are not used: their licence does not allow it outside Apple's platforms. About 320 icons are in the
file (search them in the gallery); old names such as `trash-2`, `filter` and `circle-help` still work. To add one, fetch
`raw.githubusercontent.com/lucide-icons/lucide/main/icons/<name>.svg` and add its elements to `ICONS` in the same
`[tag, attributes]` form; never draw icons by hand in a page.

## Charts (`/js/lib/charts.js`)

Drawn as SVG, coloured from the tokens, with a shared tooltip and keyboard focus on marks.

- `LineChart({ series, height, area, stacked, yFormat, xFormat, goal, annotations, onPoint })`: `series` is `[{ name, tone, points: [{ x, y }] }]`; `x` is a date string (`YYYY-MM-DD`) or a label; `goal` is `{ value, label }`.
- `BarChart({ data, series, categories, horizontal, stacked, yFormat, height, onBar })`: simple form `data = [{ label, value, tone }]`; grouped or stacked form `categories = [..]`, `series = [{ name, tone, values: [..] }]`.
- `Donut({ data, centerLabel, centerValue, size, legend })`: `data` is `[{ label, value, tone }]`.
- `Sparkline({ values, tone, width, height, area })`
- `Heatmap({ rows, cols, values, tone, format })`: `values[row][col]`.
- `Funnel({ steps, tone })`: `steps` is `[{ label, value }]`.
- `StateTiles({ values, format, tone, onState })`: the US as a grid of rounded tiles; `values` is `{ CT: 1200, NY: 800 }`.
- `Legend({ items })`: `items` is `[{ label, tone, value }]`.
- `BarList({ data, selected, onSelect, format })` (kit extra): labelled bars you can pick, as on Home's "where the money came from"; `data` is `[{ label, value, tone, other }]`.

Every chart also takes `label` (what a screen reader hears) and a formatter (`yFormat` on line and bar charts, `format` on the
rest; the default writes 1.2K, 3.4M). Tones on charts: a tone name, a meaning, `series-3`, `other`, or nothing (the room's
colour for one series, `--series-1..8` in order for several). Empty data shows "No numbers to show yet"; one point draws a
dot; negative numbers go below a zero line; huge numbers get compact labels. Helpers: `compact(n)`, `niceTicks(lo, hi)`,
`fillOf(tone)`, `lineOf(tone)`, `STATE_NAMES`.

## Formatting (`/js/lib/format.js`)

Money is always integer cents in data. `money(cents)` gives "$1,234"; `moneyExact(cents)` "$1,234.56"; `moneyCompact(cents)` "$48.2K"; `num(n)`; `pct(fraction, digits)`; `delta(fraction)` "+18%"; `date(iso)` "Dec 20"; `dateLong(iso)`; `time(iso)` "2:30 PM"; `dateTime(iso)`; `relTime(iso)` "3 min ago"; `plural(n, 'donor')` "1 donor / 2 donors"; `initials(name)`; `timeRange(start, end)` "9:00 to
10:30 AM"; `bytes(n)` "1.5 KB"; `dayKey(iso)` and `todayKey()` give the calendar day ("2026-12-20") in the campaign's
zone, which the session sets with `setTimeZone(tz)` (`getTimeZone()` reads it). Dates and times are always shown in the
campaign's zone, not the computer's.
