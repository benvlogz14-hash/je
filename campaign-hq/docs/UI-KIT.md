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

CSS custom properties on `:root`. Names are fixed; values belong to the kit. Dark values live under `html[data-theme="dark"]`.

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

## Components (`/js/ui/index.js`)

Every component accepts `class` and `style` and passes unknown props to its root element. `tone` is one of the tone names. `icon` is an icon name (see Icons).

### Layout
- `Page({ title, subtitle, actions, tabs, tab, onTab, back, toolbar, wide, children })`: page scaffold. `tabs` is `[{ id, label, count }]`; `back` is `{ label, href }`; `actions` are buttons shown top right; `toolbar` is a row under the title (filters, date range).
- `Section({ title, subtitle, action, children })`
- `Grid({ cols, min, gap, children })`: responsive grid; `min` is the smallest column width in px before it wraps.
- `Stack({ gap, row, align, justify, wrap, children })`, `Divider()`, `Spacer()`

### Surfaces
- `Card({ title, subtitle, action, footer, tone, glass, flush, onClick, href, children })`
- `Stat({ label, value, delta, deltaLabel, goodWhen, sub, icon, tone, trend, href, onClick, loading })`: `delta` is a fraction (0.18 shows "+18%"); `goodWhen` is `'up'` (default) or `'down'`; `trend` is an array of numbers drawn as a sparkline.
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
- `Menu({ trigger, items, align })`: `items` is `[{ label, icon, onClick, href, danger, checked, disabled } | 'divider']`.
- `FileDrop({ accept, multiple, onFiles, title, hint, busy })`
- `CopyButton({ text, label })`

### Lists and data
- `List({ inset, children })`, `ListRow({ title, subtitle, leading, trailing, value, chevron, onClick, href, selected, tone, unread })`
- `Table({ columns, rows, rowKey, onRowClick, sort, onSort, empty, loading, dense, sticky, selectable, selected, onSelect })`: `columns` is `[{ key, label, align, width, num, sortable, render }]`; `sort` is `{ key, dir }`.
- `LoadMore({ onClick, loading, done })`
- `Badge({ tone, dot, children })`, `Tag({ tone, onRemove, children })`
- `Avatar({ name, src, tone, size, presence })`, `AvatarStack({ people, max })`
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
- `Icon({ name, size, stroke })`, `Kbd`, `Stepper({ steps, current, onStep })`, `Dot({ tone })`

## Icons

`Icon` draws line icons from the Lucide set (ISC licence), stored as path data in `/js/lib/icons.js`. Names are Lucide's (`house`, `hand-coins`, `wallet`, `messages-square`, `workflow`, `calendar-days`, `users`, `settings`, `bell`, `search`, `plus`, `chevron-right`, `chevron-left`, `chevron-down`, `x`, `check`, `ellipsis`, `arrow-up-right`, `arrow-down-right`, `trending-up`, `trending-down`, `download`, `upload`, `link`, `qr-code`, `copy`, `pencil`, `trash-2`, `filter`, `refresh-cw`, `send`, `bot`, `sparkles`, `zap`, `tag`, `clock`, `map-pin`, `phone`, `mail`, `instagram`, `facebook`, `heart`, `eye`, `eye-off`, `lock`, `shield-check`, `circle-alert`, `info`, `circle-help`, `star`, `flag`, `megaphone`, `repeat`, `receipt`, `landmark`, `piggy-bank`, `chart-line`, `chart-column`, `chart-pie`, `list-checks`, `message-circle`, `at-sign`, `image`, `paperclip`, `smile`, `play`, `pause`, `git-branch`, `shuffle`, `timer`, `text-cursor-input`, `globe`, `log-out`, `user-plus`, `sun`, `moon`, `grip-vertical`, `maximize-2`, `external-link`, `file-text`, `printer`, `share-2`, and more as pages need them). Apple's SF Symbols are not used: their licence does not allow it outside Apple's platforms.

## Charts (`/js/lib/charts.js`)

Drawn as SVG, coloured from the tokens, with a shared tooltip and keyboard focus on marks.

- `LineChart({ series, height, area, stacked, yFormat, xFormat, goal, annotations, onPoint })`: `series` is `[{ name, tone, points: [{ x, y }] }]`; `x` is a date string (`YYYY-MM-DD`) or a label; `goal` is `{ value, label }`.
- `BarChart({ data, series, categories, horizontal, stacked, yFormat, height, onBar })`: simple form `data = [{ label, value, tone }]`; grouped or stacked form `categories = [..]`, `series = [{ name, tone, values: [..] }]`.
- `Donut({ data, centerLabel, centerValue, size, legend })`: `data` is `[{ label, value, tone }]`.
- `Sparkline({ values, tone, width, height, area })`
- `Heatmap({ rows, cols, values, tone, format })`: `values[row][col]`.
- `Funnel({ steps, tone })`: `steps` is `[{ label, value }]`.
- `StateTiles({ values, format, tone, onState })`: the US as a grid of rounded tiles; `values` is `{ CT: 1200, NY: 800 }`.
- `Legend({ items })`

## Formatting (`/js/lib/format.js`)

Money is always integer cents in data. `money(cents)` gives "$1,234"; `moneyExact(cents)` "$1,234.56"; `moneyCompact(cents)` "$48.2K"; `num(n)`; `pct(fraction, digits)`; `delta(fraction)` "+18%"; `date(iso)` "Dec 20"; `dateLong(iso)`; `time(iso)` "2:30 PM"; `dateTime(iso)`; `relTime(iso)` "3 min ago"; `plural(n, 'donor')` "1 donor / 2 donors"; `initials(name)`.
