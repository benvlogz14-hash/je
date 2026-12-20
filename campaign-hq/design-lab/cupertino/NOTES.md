# Cupertino: design plan and decisions

The take: Campaign HQ should feel like it shipped with the phone. The reference is Apple's own iOS 26 and
iPadOS 26 apps (Health, Wallet, Settings, Calendar, Stocks, Fitness). The memorable thing is not a
decoration: it is how calm and exact the screen is, and the way content slides under the glass navigation
as you scroll.

## Palette (light)

| Name | Hex | Role |
| --- | --- | --- |
| Mist | `#F2F4F8` | the grouped page behind every card (a cool, barely tinted grey, like Settings) |
| Paper | `#FFFFFF` | cards and lists, always solid, so numbers stay readable |
| Graphite | `#1D1D1F` | primary text (Apple's own text colour on the web) |
| Slate text | `#5B5E66` / `#6B6E76` | secondary and tertiary text (6.5:1 and 5.1:1 on white, both pass AA) |
| Harbor blue | `#0A66D8` | the one accent: primary buttons, links, the selected tab, focus rings (white text on it is 5.4:1) |
| Pastel tones | sky, mint, peach, lavender, butter, rose, sage, sand, slate | icon tiles, chart fills and one key card per screen; each has softer / soft / solid / ink, and the ink passes AA on the soft fill (5.3 to 6.9:1) |

Glass is a pale, translucent white with a strong blur and saturation, a one pixel rim light on top and a
hairline outline. It is only used on the floating sidebar, the top bar, the phone tab bar, sheets, menus,
toasts and alerts. Everything you read sits on solid Paper.

## Type

One family, used the way iOS uses San Francisco: the system stack first (SF on Apple devices), the bundled
Inter variable font everywhere else. The scale is Apple's Dynamic Type "Large" scale (large title 34/41
bold, title 1 28/34, title 2 22/28, title 3 20/25, headline 17/22 semibold, body 17/22, callout 16/21,
subhead 15/20, footnote 13/18, caption 12/16), with Apple-style tracking that tightens as text grows.
Numbers use tabular figures. Sentence case everywhere, no all-caps labels, no monospace.

## Layout

```
 wide (1100 px and up)                          tablet (640 to 1099 px)      phone (under 640 px)
 +-----------+ +----------------------------+  +--+ +------------------+  +--------------------+
 | glass     | | glass top bar  (title fades | |gl| | glass top bar    |  | top bar (on scroll)|
 | sidebar   | | in once the large title     | |as| +------------------+  | Good morning, Jane |
 | inset     | | slides under it)            | |s | | Large title      |  | [key card]         |
 | 12 px     | +----------------------------+  |  | | [key][goal]      |  | [goal]             |
 | from the  | | Good morning, Jane          | |ra| | [stat][stat]     |  | [stat][stat]       |
 | window    | | [key card, sky ][goal ring ] | |il| | [chart        ]  |  | ...                |
 | edge      | | [stat][stat][stat][stat]    | |  | | ...              |  | ( glass tab bar )  |
 |           | | [chart       ][needs you  ] | +--+ +------------------+  +--------------------+
 | person    | | [money from  ][today      ] |
 +-----------+ +----------------------------+
```

- Content is left aligned on a 12 column grid, capped at 1180 px, with 32 px page padding (20 on phones).
- The sidebar floats 12 px in from the window edge like iPadOS 26; between 640 and 1099 px it becomes an
  icon rail; under 640 px it becomes the floating glass tab bar (Home, Money, Inbox, Schedule, More).
- The large title scrolls away under the top bar; the bar's glass and its small title fade in with the
  scroll position (not on a timer), so content visibly passes beneath the glass.
- One tinted key card per screen, in that area's tone (Home is sky: "Raised this month").

## Principles

1. If Apple would not draw it, it is not drawn. No gradients, glows, badges for decoration or eyebrows.
2. Solid content, glass navigation. Glass is never stacked on glass.
3. Concentric corners: an inner radius is the outer radius minus the padding (sidebar 28 px, its rows 20 px).
4. Colour carries meaning: each area owns one pastel tone; good is green, needs care is amber, bad is red,
   and the accent blue means "you can press this".
5. Motion answers the person (press, open, close, send) or follows the scroll. Springs are gentle (about 2
   percent overshoot). Reduced motion turns them into short fades; reduced transparency makes glass solid.

## Review against the brief

- First draft used iOS system blue `#007AFF` for buttons. White text on it is only 4.0:1, so the accent was
  deepened to `#0A66D8` (5.4:1) and text links use `#0066CC`.
- First draft put a glass top bar over the page from the start. iOS 26 shows no bar until content is under
  it, so the bar is clear at rest and becomes glass as the title slides under it. This is the one moment
  the take spends its boldness on.
- First draft tinted icon tiles with saturated Settings colours and white glyphs. The brief asks for pastel,
  so tiles are the soft tone with the tone's ink glyph, which also passes contrast.
- The generic dashboard move (a row of identical stat cards with gradient accents) is replaced by one
  tinted key card plus a Fitness-style goal ring, then quiet white stat cards.

## Decisions while building

- The icon file shipped in the folder had joined Lucide paths whose second sub-path started with a
  relative move (`m`), so many icons drew wrong (x, arrows, sun, trends). It was regenerated from Lucide
  with each sub-path starting on an absolute move.
- Sheets, menus, toasts and alerts render into `document.body` through a portal, so their glass blurs the
  page and not the top bar they were opened from (Chromium treats a blurred parent as the backdrop root).
- Switches are green, as in iOS, using `--good` (3.3:1 against white for the track, plus the knob position).
- Charts live in `/js/lib/charts.js` with the contract's names (`LineChart`, `BarChart`, `Donut`,
  `Sparkline`), drawn by hand in SVG from the chart tokens.
