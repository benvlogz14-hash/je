// The kit gallery: every component and chart in every state, on the real tokens. Open /dev/kit.html.
// Sample content is made up ("Jane Doe for State Senate"); nothing here talks to the server.

import { html, render, useState } from '/js/lib/html.js';
import * as UI from '/js/ui/index.js';
import {
  LineChart, BarChart, BarList, Donut, Sparkline, Heatmap, Funnel, StateTiles, Legend,
} from '/js/lib/charts.js';
import { ICON_NAMES } from '/js/lib/icons.js';
import { money, moneyCompact, num, pct } from '/js/lib/format.js';

const {
  Section, Grid, Stack, Divider, Card, Stat, Banner, Callout, EmptyState, Skeleton, Spinner, Button, IconButton, Segmented, Tabs,
  Toggle, Checkbox, Radio, Field, Input, Textarea, Select, MoneyInput, DateInput, TimeInput, SearchInput, Slider, TonePicker, Chip,
  DateRange, Menu, FileDrop, CopyButton, List, ListRow, Table, LoadMore, Badge, Tag, Avatar, AvatarStack, Progress, ProgressRing,
  GoalBar, KeyValue, Timeline, Sheet, Drawer, Popover, Tooltip, toast, confirm, prompt, PhoneFrame, ChatBubble, Icon, Kbd, Stepper, Dot,
  Toaster, Tile, TONES,
} = UI;

const AREA_OF = { sky: 'Home', mint: 'Fundraising', sage: 'Finance', peach: 'Inbox', lavender: 'Automations', rose: 'Schedule', butter: 'Team', slate: 'Settings', sand: 'Spare' };

// ---- made-up sample data ----
const days = (n, f) => Array.from({ length: n }, (_, i) => {
  const d = new Date(Date.UTC(2026, 10, 21 + i));
  return { x: d.toISOString().slice(0, 10), y: f(i) };
});
const RAISED = days(30, (i) => Math.round(150000 + 90000 * Math.sin(i / 3) + i * 4000 + (i === 22 ? 220000 : 0)));
const LAST = days(30, (i) => Math.round(120000 + 60000 * Math.cos(i / 4) + i * 2500));
const REFS = [
  { label: 'ig_bio', value: 1240000 }, { label: 'email_dec12', value: 985000 }, { label: 'dm_donate', value: 731000 },
  { label: 'sms_launch', value: 512000 }, { label: 'door_qr', value: 296000 }, { label: 'No ref code', value: 1057000, other: true },
];
const CHANNELS = [{ label: 'Instagram', value: 1971000 }, { label: 'Email', value: 985000 }, { label: 'Facebook', value: 731000 }, { label: 'Text', value: 512000 }, { label: 'Other', value: 622000, tone: 'other' }];
const DONORS = [
  { id: 1, name: 'Priya N.', amount: 2500, kind: 'One-time', ref: 'dm_donate', city: 'New Haven' },
  { id: 2, name: 'Marcus T.', amount: 1000, kind: 'Monthly', ref: 'ig_bio', city: 'Hamden' },
  { id: 3, name: 'Elena R.', amount: 10000, kind: 'One-time', ref: 'email_dec12', city: 'West Haven' },
  { id: 4, name: 'Dev K.', amount: 5000, kind: 'Monthly', ref: 'sms_launch', city: 'Milford' },
  { id: 5, name: 'Rosa M.', amount: 2700, kind: 'One-time', ref: 'door_qr', city: 'Orange' },
];
const TEAM = [{ name: 'Sam Rivera', tone: 'sky', presence: 'online' }, { name: 'Alex Kim', tone: 'mint', presence: 'online' }, { name: 'Jane Doe', tone: 'peach', presence: 'away' }, { name: 'Lee Park', tone: 'lavender' }, { name: 'Noor Haddad', tone: 'butter' }];

function Gallery() {
  const [room, setRoom] = useState('sky');
  const [theme, setTheme] = useState('light');
  const [simple, setSimple] = useState(false);
  const setR = (t) => { setRoom(t); document.documentElement.dataset.room = t; };
  const setT = (t) => { setTheme(t); document.documentElement.dataset.theme = t; };
  const setS = (v) => { setSimple(v); if (v) document.documentElement.setAttribute('data-simple', ''); else document.documentElement.removeAttribute('data-simple'); };

  return html`<div class="kg-bar">
      <span class="kg-bar__title">Kit gallery</span>
      <${Segmented} size="sm" label="Theme" value=${theme} onChange=${setT} options=${[{ value: 'light', label: 'Pastel', icon: 'sun' }, { value: 'gray', label: 'Grayscale', icon: 'contrast' }]} />
      <${Toggle} label="Simple view" checked=${simple} onChange=${setS} />
    </div>
    <main class="kg">
      <header class="kg-head">
        <h1>Pastel rooms</h1>
        <p>Every piece of Campaign HQ's kit in every state. Pick a tone to walk into that room: walls, fills, marks and ink all change with it.</p>
      </header>
      <div class="kg-sections">
        <${Tones} room=${room} setRoom=${setR} />
        <${TypeAndShape} />
        <${Buttons} />
        <${Controls} />
        <${Fields} />
        <${SmallThings} />
        <${Surfaces} />
        <${Overlays} />
        <${Lists} />
        <${Progresses} />
        <${Messaging} />
        <${Charts} />
        <${Icons} />
      </div>
    </main>
    <${Toaster} />`;
}

function Tones({ room, setRoom }) {
  return html`<${Section} title="Tones" subtitle="One soft fill, one stronger mark, one ink. Each area of the app owns one.">
    <div class="kg-tones" role="radiogroup" aria-label="Room">
      ${TONES.map((t) => html`<button key=${t} type="button" role="radio" aria-checked=${room === t} class=${`kg-tone${room === t ? ' is-on' : ''}`} data-tone=${t} onClick=${() => setRoom(t)}>
        <span class="kg-tone__sw"><b>Aa</b><i></i></span>
        <span><strong>${t[0].toUpperCase() + t.slice(1)}</strong><br /><small>${AREA_OF[t]}</small></span>
      </button>`)}
    </div>
    <div class="kg-row">
      <${Badge} tone="good" dot>Good<//><${Badge} tone="warn" dot>Needs a look<//><${Badge} tone="bad" dot>Problem<//><${Badge} tone="info" dot>Information<//>
    </div>
    <${Legend} items=${Array.from({ length: 8 }, (_, i) => ({ label: `Series ${i + 1}`, tone: `series-${i + 1}` })).concat([{ label: 'Everything else', tone: 'other' }])} />
  <//>`;
}

function TypeAndShape() {
  const rows = [
    ['Large title', 'var(--fs-large-title)', 760, 'Good morning, Jane'], ['Title 1', 'var(--fs-title1)', 720, 'Raised per day'],
    ['Title 2', 'var(--fs-title2)', 720, 'Where the money came from'], ['Title 3', 'var(--fs-title3)', 700, 'Needs you'],
    ['Headline', 'var(--fs-headline)', 680, 'Approve Thursday\u2019s broadcast'], ['Body', 'var(--fs-body)', 400, 'Every $10 prints 200 door hangers for Saturday.'],
    ['Callout', 'var(--fs-callout)', 400, 'Instagram and Facebook messages, in one place.'], ['Subhead', 'var(--fs-subhead)', 400, 'Rosa Park Cafe, 2:00 to 3:30 PM'],
    ['Footnote', 'var(--fs-footnote)', 400, 'Updated 8:30 AM'], ['Caption', 'var(--fs-caption)', 400, 'Sent automatically'],
  ];
  return html`<${Section} title="Type, corners and depth" subtitle="San Francisco on Apple devices, Inter everywhere else. Numbers line up.">
    <${Card}>
      <div class="kg-type">
        ${rows.map(([n, s, w, t]) => html`<span key=${n}>${n}</span><div style=${{ fontSize: s, fontWeight: w, letterSpacing: w > 600 ? '-0.02em' : 0 }}>${t}</div>`)}
        <span>Big number</span><div class="hq-stat__value" style=${{ fontSize: '2.5rem' }}>${money(4821000)}</div>
      </div>
    <//>
    <div class="kg-radii">
      ${['xs', 'sm', 'md', 'lg', 'xl', 'pill'].map((r) => html`<div key=${r} style=${{ borderRadius: `var(--r-${r})` }}>${r}</div>`)}
      <div style=${{ borderRadius: 'var(--r-lg)', boxShadow: 'var(--shadow-2)' }}>Depth 2</div>
      <div style=${{ borderRadius: 'var(--r-lg)', boxShadow: 'var(--shadow-pop)' }}>Pop</div>
    </div>
  <//>`;
}

function Buttons() {
  const variants = ['primary', 'secondary', 'ghost', 'danger', 'glass'];
  const cols = ['Rest', 'Hover', 'Pressed', 'Focus', 'Disabled', 'Loading'];
  return html`<${Section} title="Buttons" subtitle="Rest, hover, pressed, keyboard focus, disabled and working. Try them: every one responds.">
    <${Card}>
      <div class="kg-states">
        <span></span>${cols.map((c) => html`<span key=${c}>${c}</span>`)}
        ${variants.map((v) => html`
          <span key=${`${v}l`}>${v[0].toUpperCase() + v.slice(1)}</span>
          <div><${Button} variant=${v} icon=${v === 'danger' ? 'trash-2' : 'check'} onClick=${() => toast(`${v} pressed`)}>${v === 'danger' ? 'Delete' : 'Approve'}<//></div>
          <div class="kg-hover"><${Button} variant=${v} icon=${v === 'danger' ? 'trash-2' : 'check'}>${v === 'danger' ? 'Delete' : 'Approve'}<//></div>
          <div class="kg-press"><${Button} variant=${v} icon=${v === 'danger' ? 'trash-2' : 'check'}>${v === 'danger' ? 'Delete' : 'Approve'}<//></div>
          <div class="kg-focus"><${Button} variant=${v} icon=${v === 'danger' ? 'trash-2' : 'check'}>${v === 'danger' ? 'Delete' : 'Approve'}<//></div>
          <div><${Button} variant=${v} disabled>${v === 'danger' ? 'Delete' : 'Approve'}<//></div>
          <div><${Button} variant=${v} loading>${v === 'danger' ? 'Delete' : 'Approve'}<//></div>`)}
      </div>
      <${Divider} />
      <div class="kg-row">
        <${Button} size="sm">Small<//><${Button} icon="plus">With an icon<//><${Button} size="lg" iconRight="chevron-right">Large<//>
        <${Button} variant="primary" tone="mint">Mint<//><${Button} variant="primary" tone="peach">Peach<//><${Button} variant="primary" tone="lavender">Lavender<//>
        <${Button} variant="primary" tone="rose">Rose<//><${Button} variant="primary" tone="butter">Butter<//>
        <${Button} href="https://secure.actblue.com" icon="external-link">A link that looks like a button<//>
      </div>
      <${Divider} />
      <div class="kg-row">
        <${IconButton} icon="bell" label="Alerts, 3 new" badge=${3} onClick=${() => toast('Alerts')} />
        <${IconButton} icon="bell" label="Alerts" badge=${true} />
        <${IconButton} icon="search" label="Search" />
        <${IconButton} icon="pencil" label="Edit" variant="secondary" />
        <${IconButton} icon="plus" label="Add" variant="primary" />
        <${IconButton} icon="star" label="Starred" active=${true} />
        <${IconButton} icon="trash-2" label="Delete" variant="danger" />
        <${IconButton} icon="eye" label="Show" disabled />
        <${IconButton} icon="x" label="Close" size="sm" variant="secondary" />
        <${IconButton} icon="maximize-2" label="Bigger" size="lg" variant="secondary" />
        <span class="kg-glassbed"><${IconButton} icon="share-2" label="Share" variant="glass" /></span>
        <${CopyButton} text="secure.actblue.com/donate/janedoe?refcode=ig_bio" label="Copy link" />
      </div>
    <//>
  <//>`;
}

function Controls() {
  const [seg, setSeg] = useState('30d');
  const [tab, setTab] = useState('open');
  const [on, setOn] = useState(true);
  const [off, setOff] = useState(false);
  const [c1, setC1] = useState(true);
  const [c2, setC2] = useState(false);
  const [r, setR] = useState('week');
  const [chips, setChips] = useState(['Volunteer']);
  const [range, setRange] = useState({ preset: '30d' });
  const [step, setStep] = useState(1);
  const tog = (c) => setChips((l) => (l.includes(c) ? l.filter((x) => x !== c) : [...l, c]));
  return html`<${Section} title="Choices" subtitle="Segmented controls, tabs, switches, boxes, chips and the date range.">
    <${Grid} min=${320} cols=${2}>
      <${Card} title="Segmented and tabs">
        <${Stack} gap=${4}>
          <${Segmented} label="Range" value=${seg} onChange=${setSeg} options=${[{ value: '7d', label: '7 days' }, { value: '30d', label: '30 days' }, { value: 'q', label: 'Quarter' }]} />
          <${Segmented} full size="sm" label="Filter" value=${tab} onChange=${setTab} options=${[{ value: 'open', label: 'Open', count: 7 }, { value: 'mine', label: 'Mine', count: 3 }, { value: 'all', label: 'All' }]} />
          <${Tabs} label="Donor sections" value=${tab} onChange=${setTab} tabs=${[{ id: 'open', label: 'Gifts', count: 12 }, { id: 'mine', label: 'Notes' }, { id: 'all', label: 'Messages', icon: 'message-circle' }]} />
          <${DateRange} value=${range} onChange=${(v) => { setRange(v); toast(`Showing ${v.from || 'the start'} to ${v.to}`); }} />
          <${Stepper} steps=${['Connect ActBlue', 'Import gifts', 'Check totals', 'Done']} current=${step} onStep=${setStep} />
          <div class="kg-row"><${Button} size="sm" onClick=${() => setStep((s) => Math.min(3, s + 1))}>Next step<//></div>
        <//>
      <//>
      <${Card} title="Switches and boxes">
        <${Stack} gap=${2}>
          <${Toggle} label="Pause automation" hint="People on the team answer by hand." checked=${on} onChange=${setOn} />
          <${Toggle} label="Email me a weekly summary" checked=${off} onChange=${setOff} />
          <${Toggle} label="Locked by an admin" checked=${true} disabled />
          <${Divider} />
          <${Checkbox} label="Email me when someone gives $250 or more" hint="Every morning at 8 AM" checked=${c1} onChange=${setC1} />
          <${Checkbox} label="Include recurring gifts" checked=${c2} onChange=${setC2} />
          <${Checkbox} label="Some of them" indeterminate checked=${false} onChange=${() => {}} />
          <${Checkbox} label="Not allowed" disabled checked=${false} onChange=${() => {}} />
          <${Divider} />
          <${Radio} label="How often" value=${r} onChange=${setR} options=${[{ value: 'day', label: 'Every day' }, { value: 'week', label: 'Every week', hint: 'On Monday mornings' }, { value: 'never', label: 'Never', disabled: true }]} />
        <//>
      <//>
      <${Card} title="Chips">
        <div class="kg-row">
          ${['Volunteer', 'Donor', 'Event'].map((c) => html`<${Chip} key=${c} selected=${chips.includes(c)} onClick=${() => tog(c)} count=${c === 'Donor' ? 42 : undefined}>${c}<//>`)}
          <${Chip} icon="filter" onClick=${() => toast('Filters')}>More filters<//>
          <${Chip} selected onRemove=${() => toast('Removed')} onClick=${() => {}}>Ref code: ig_bio<//>
          <${Chip} disabled onClick=${() => {}}>Disabled<//>
          <${Chip} tone="peach" selected onClick=${() => {}}>Peach<//>
        </div>
      <//>
    <//>
  <//>`;
}

function Fields() {
  const [name, setName] = useState('Jane Doe');
  const [amt, setAmt] = useState(2000000);
  const [note, setNote] = useState('Wants to knock doors with her sister.');
  const [who, setWho] = useState('sam');
  const [d, setD] = useState('2026-12-20');
  const [t, setT] = useState('09:30');
  const [q, setQ] = useState('');
  const [vol, setVol] = useState(40);
  const [tone, setTone] = useState('mint');
  return html`<${Section} title="Fields" subtitle="Labels above, hints under, errors in plain words.">
    <${Grid} min=${300} cols=${3}>
      <${Card} title="Text">
        <${Stack} gap=${4}>
          <${Field} label="Name" hint="As it shows on ActBlue"><${Input} value=${name} onInput=${setName} icon="user" clearable /><//>
          <${Field} label="Email" optional><${Input} type="email" value="" placeholder="name@example.com" onInput=${() => {}} /><//>
          <${Field} label="Amount to raise" error="Type how much you want to raise."><${Input} value="" placeholder="0" prefix="$" onInput=${() => {}} /><//>
          <${Field} label="Read only"><${Input} value="Synced from Google" disabled onInput=${() => {}} /><//>
          <${SearchInput} value=${q} onInput=${setQ} placeholder="Search donors" />
        <//>
      <//>
      <${Card} title="Numbers, dates and lists">
        <${Stack} gap=${4}>
          <${Field} label="Goal"><${MoneyInput} cents=${amt} onChange=${setAmt} /><//>
          <p class="kg-note">That is ${money(amt || 0)} in the app's own numbers.</p>
          <${Field} label="Assigned to"><${Select} value=${who} onChange=${setWho} options=${[{ value: 'sam', label: 'Sam Rivera' }, { value: 'alex', label: 'Alex Kim' }, { value: 'jane', label: 'Jane Doe' }]} /><//>
          <${Field} label="Pick one"><${Select} value=${null} onChange=${() => {}} placeholder="Choose a list" options=${[{ value: 1, label: 'Volunteers' }]} /><//>
          <div class="kg-row" style=${{ alignItems: 'flex-start' }}>
            <${Field} label="Date" style=${{ flex: 1 }}><${DateInput} value=${d} onChange=${setD} /><//>
            <${Field} label="Time" style=${{ flex: 1 }}><${TimeInput} value=${t} onChange=${setT} /><//>
          </div>
        <//>
      <//>
      <${Card} title="Longer things">
        <${Stack} gap=${4}>
          <${Field} label="Note"><${Textarea} value=${note} onInput=${setNote} rows=${3} maxLength=${200} autosize /><//>
          <${Field} label="Volume"><${Slider} value=${vol} min=${0} max=${100} onChange=${setVol} format=${(v) => `${v}%`} label="Volume" /><//>
          <${Field} label="Colour"><${TonePicker} value=${tone} onChange=${setTone} /><//>
          <${FileDrop} accept=".csv" title="Drop the ActBlue export here" onFiles=${(f) => toast(`Got ${f[0].name}`)} />
        <//>
      <//>
    <//>
  <//>`;
}

function SmallThings() {
  return html`<${Section} title="Badges, tags, people and small things">
    <${Card}>
      <${Stack} gap=${4}>
        <div class="kg-row">${TONES.map((t) => html`<${Badge} key=${t} tone=${t}>${t}<//>`)}<${Badge}>Room tone<//><${Badge} tone="bad">3 unread<//></div>
        <div class="kg-row">${TONES.map((t) => html`<${Tag} key=${t} tone=${t} onRemove=${() => toast(`Removed ${t}`)}>${t}<//>`)}</div>
        <div class="kg-row">
          <${Avatar} name="Sam Rivera" size=${28} /><${Avatar} name="Alex Kim" size=${36} presence="online" /><${Avatar} name="Jane Doe" size=${44} presence="away" tone="peach" />
          <${Avatar} name="Lee Park" size=${56} presence="busy" />
          <${AvatarStack} people=${TEAM} max=${3} />
          <${Kbd}>/<//><${Kbd}>Esc<//><${Dot} tone="good" label="Online" /><${Dot} tone="warn" /><${Dot} tone="bad" /><${Spinner} />
          ${TONES.slice(0, 5).map((t) => html`<${Tile} key=${t} icon="sparkles" tone=${t} />`)}
          <${Tooltip} text="Explains what this does"><${Button} size="sm" variant="ghost" icon="circle-help">Hover or focus me<//><//>
        </div>
      <//>
    <//>
  <//>`;
}

function Surfaces() {
  const [shown, setShown] = useState(true);
  return html`<${Section} title="Cards, numbers and messages to the person">
    <${Grid} min=${240} cols=${3}>
      <${Stat} filled size="lg" tone="mint" icon="hand-coins" label="Raised this cycle" value=${money(31248000)} delta=${0.22} deltaLabel="on the last cycle" trend=${RAISED.map((p) => p.y)} style=${{ gridColumn: '1 / -1' }} href="#raised" />
      <${Stat} icon="users" tone="mint" label="Donors this month" value=${num(1284)} delta=${0.09} trend=${[3, 4, 3, 5, 6, 5, 7, 8, 7, 9]} onClick=${() => toast('Donors')} />
      <${Stat} icon="receipt" tone="sage" label="Spent this month" value=${money(2140000)} delta=${0.06} goodWhen="down" />
      <${Stat} icon="repeat" tone="mint" label="Monthly recurring" value=${money(642000)} delta=${0} sub="214 people give monthly" />
      <${Stat} icon="landmark" tone="sage" label="Money in the bank" value="" loading />
      <${Stat} filled tone="lavender" icon="zap" label="Handled automatically" value="86%" delta=${0.04} />
      <${Stat} icon="hourglass" tone="sage" label="Weeks of money left" value="14" delta=${-0.12} sub="At this month's spending" />
    <//>
    <${Grid} min=${240} cols=${3}>
      <${Card} title="Plain card" subtitle="White on the room's wall">Content sits on solid surfaces so numbers stay easy to read.<//>
      <${Card} tone="rose" title="Key card" subtitle="The room's tone as a fill" icon="calendar-days">One per page, the thing that matters most.
        <div style=${{ marginTop: 12 }}><${Button} variant="primary" icon="phone">Open the call list<//></div><//>
      <${Card} title="Tappable card" subtitle="Lifts a little on hover" icon="workflow" iconTone="lavender" onClick=${() => toast('Opened')}
        footer=${html`<${Button} size="sm" variant="ghost" onClick=${() => toast('The inner button works on its own')}>Inner button<//>`}>Goes somewhere when pressed.<//>
      <${Card} flush title="Flush card"><${List}><${ListRow} title="Row inside" subtitle="Edge to edge" leading="house" chevron onClick=${() => {}} /><//><//>
      <div class="kg-glassbed" style=${{ display: 'block', padding: 16 }}><${Card} glass title="Glass card" subtitle="Only for floating controls">Used sparingly, never behind numbers.<//></div>
      <${Card} title="Card with an action" action=${html`<${IconButton} icon="plus" label="Add a goal" variant="secondary" size="sm" />`}>
        <${KeyValue} cols=${2} items=${[{ label: 'Raised', value: money(4821000) }, { label: 'Still to raise', value: money(2679000) }, { label: 'Needed each day', value: money(243500) }, { label: 'Days left', value: '11' }]} />
      <//>
    <//>
    ${shown && html`<${Banner} tone="info" title="ActBlue copies in every five minutes" onClose=${() => setShown(false)}>The last copy was at 8:35 AM.<//>`}
    <${Banner} tone="good" title="The broadcast went out to 2,140 people" action=${html`<${Button} size="sm">See replies<//>`}>312 opened it in the first hour.<//>
    <${Banner} tone="warn" title="You can reply to Maria for 2 more hours">After that, Meta only lets her start the chat.<//>
    <${Banner} tone="bad" title="The Facebook page is disconnected" action=${html`<${Button} size="sm" variant="primary">Connect again<//>`}>Messenger replies are paused until someone reconnects it.<//>
    <${Grid} min=${260} cols=${2}>
      <${Callout} tone="lavender" icon="sparkles" title="Tip">Flows answer the same question the same way every time, so the team can focus on real conversations.<//>
      <${Callout} tone="warn" title="Check the limit">Connecticut caps a single gift to a state senate campaign. The Limits page shows the rule.<//>
    <//>
    <${Grid} min=${260} cols=${2}>
      <${Card}><${EmptyState} icon="messages-square" title="No messages yet" action=${html`<${Button} variant="primary" icon="link">Connect Instagram<//>`}>When people message the campaign on Instagram or Facebook, they show up here.<//><//>
      <${Card} title="Loading"><${Stack} gap=${3}><${Skeleton} h=${28} w="45%" /><${Skeleton} lines=${4} /><div class="kg-row"><${Skeleton} round h=${40} /><${Skeleton} h=${40} w=${160} /></div><//><//>
    <//>
  <//>`;
}

function Overlays() {
  const [sheet, setSheet] = useState(false);
  const [big, setBig] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const [title, setTitle] = useState('Holiday party for volunteers');
  return html`<${Section} title="Menus, sheets and asking" subtitle="Sheets come up from the bottom on phones; drag one down to close it.">
    <${Card}>
      <div class="kg-row">
        <${Menu} label="Donor actions" trigger=${html`<${Button} iconRight="chevron-down">Open a menu<//>`} items=${[
          { label: 'Copy the donate link', icon: 'copy', onClick: () => toast('Link copied') },
          { label: 'Add to call time', icon: 'phone', hint: 'Jane calls them next', onClick: () => toast('Added') },
          { label: 'Show only monthly', icon: 'repeat', checked: true, onClick: () => toast('Filtered') },
          { label: 'Export (owners only)', icon: 'download', disabled: true },
          'divider',
          { label: 'Remove from the list', icon: 'trash-2', danger: true, onClick: () => toast('Removed', { tone: 'bad' }) },
        ]} />
        <${Popover} label="About this number" trigger=${html`<${Button} icon="info">A popover<//>`}>
          ${(close) => html`<div class="hq-pop-note"><p class="hq-pop-note__title">How this is worked out</p><p>Gifts that came in through ActBlue in the last 30 days, minus refunds.</p><${Button} size="sm" onClick=${close}>Got it<//></div>`}
        <//>
        <${Button} variant="primary" onClick=${() => setSheet(true)}>Open a sheet<//>
        <${Button} onClick=${() => setBig(true)}>A large sheet<//>
        <${Button} onClick=${() => setDrawer(true)}>A drawer<//>
        <${Button} variant="danger" onClick=${async () => { const ok = await confirm({ title: 'Delete this flow?', body: 'People already in it finish their step. Nobody new starts it.', confirmLabel: 'Delete', danger: true }); toast(ok ? 'Deleted' : 'Kept it', { tone: ok ? 'bad' : undefined }); }}>Confirm<//>
        <${Button} onClick=${async () => { const v = await prompt({ title: 'Rename the event', label: 'Name', value: title }); if (v) { setTitle(v); toast(`Renamed to ${v}`, { tone: 'good' }); } }}>Prompt<//>
        <${Button} onClick=${() => toast('Saved', { tone: 'good' })}>Toast<//>
        <${Button} onClick=${() => toast('Moved to the archive', { action: { label: 'Undo', onClick: () => toast('Put back') } })}>Toast with undo<//>
        <${Button} onClick=${() => toast('That did not save. Check your connection and try again.', { tone: 'bad' })}>Error toast<//>
      </div>
    <//>
    <${Sheet} open=${sheet} onClose=${() => setSheet(false)} title="New event" subtitle="It goes on Jane's Google Calendar too."
      footer=${html`<${Button} onClick=${() => setSheet(false)}>Cancel<//><${Button} variant="primary" onClick=${() => { setSheet(false); toast('Event added', { tone: 'good' }); }}>Add event<//>`}>
      <${Field} label="What"><${Input} value=${title} onInput=${setTitle} autofocus /><//>
      <div class="kg-row" style=${{ alignItems: 'flex-start' }}><${Field} label="Day" style=${{ flex: 1 }}><${DateInput} value="2026-12-23" onChange=${() => {}} /><//><${Field} label="Starts" style=${{ flex: 1 }}><${TimeInput} value="18:30" onChange=${() => {}} /><//></div>
      <${Toggle} label="Ask Jane first" hint="It waits in Approvals until she says yes." checked=${true} onChange=${() => {}} />
    <//>
    <${Sheet} open=${big} onClose=${() => setBig(false)} size="lg" title="Everyone who gave this week">
      <${Table} rowKey="id" rows=${DONORS} columns=${[{ key: 'name', label: 'Donor' }, { key: 'city', label: 'Town' }, { key: 'ref', label: 'Ref code' }, { key: 'amount', label: 'Amount', num: true, render: (r) => money(r.amount) }]} />
    <//>
    <${Drawer} open=${drawer} onClose=${() => setDrawer(false)} title="Priya N." footer=${html`<${Button} variant="primary" icon="message-circle">Message her<//>`}>
      <${KeyValue} items=${[{ label: 'Given this cycle', value: money(12500) }, { label: 'Gifts', value: '4' }, { label: 'First gift', value: 'Sep 12' }, { label: 'Town', value: 'New Haven' }]} />
      <${Timeline} items=${[{ at: '2026-12-19T15:00:00Z', icon: 'hand-coins', tone: 'mint', title: 'Gave $25', body: 'From dm_donate' }, { at: '2026-12-10T15:00:00Z', icon: 'message-circle', tone: 'peach', title: 'Asked about volunteering' }]} />
    <//>
  <//>`;
}

function Lists() {
  const [sel, setSel] = useState('b');
  const [sort, setSort] = useState({ key: 'amount', dir: 'desc' });
  const [picked, setPicked] = useState([2]);
  const [flows, setFlows] = useState({ v: true, d: false });
  const rows = [...DONORS].sort((a, b) => { const k = sort.key; const x = a[k]; const y = b[k]; return (x > y ? 1 : x < y ? -1 : 0) * (sort.dir === 'asc' ? 1 : -1); });
  return html`<${Section} title="Lists and tables">
    <${Grid} min=${320} cols=${2}>
      <${Card} title="Grouped list" flush>
        <${List}>
          <${ListRow} title="Resting row" subtitle="With a subtitle" leading="house" tone="sky" chevron />
          <${ListRow} title="Tappable row" subtitle="Soft fill under it on hover" leading="hand-coins" tone="mint" onClick=${() => setSel('a')} selected=${sel === 'a'} />
          <${ListRow} title="Selected row" subtitle="The room's soft fill" leading="messages-square" tone="peach" onClick=${() => setSel('b')} selected=${sel === 'b'} />
          <${ListRow} title="Unread row" subtitle="A dot and a bolder title" leading=${html`<${Avatar} name="Maria Lopez" size=${36} />`} unread value="2 min" onClick=${() => {}} />
          <${ListRow} title="Volunteer sign up" subtitle="With a switch" leading="workflow" tone="lavender" trailing=${html`<${Toggle} aria-label="Volunteer sign up" checked=${flows.v} onChange=${(v) => setFlows((f) => ({ ...f, v }))} />`} />
          <${ListRow} title="Donate link" subtitle="Off" leading="link" tone="lavender" trailing=${html`<${Toggle} aria-label="Donate link" checked=${flows.d} onChange=${(v) => setFlows((f) => ({ ...f, d: v }))} />`} />
        <//>
      <//>
      <${Card} title="Latest gifts" subtitle="Sortable, pick rows, press a row to open it">
        <${Table} rowKey="id" rows=${rows} sort=${sort} onSort=${setSort} selectable selected=${picked} onSelect=${setPicked} onRowClick=${(r) => toast(`${r.name} gave ${money(r.amount)}`)}
          columns=${[{ key: 'name', label: 'Donor', sortable: true }, { key: 'kind', label: 'Type' }, { key: 'ref', label: 'Ref code' }, { key: 'amount', label: 'Amount', num: true, sortable: true, render: (r) => money(r.amount) }]} />
        <${LoadMore} onClick=${() => toast('Loading more')} />
      <//>
      <${Card} title="A table while it loads"><${Table} loading rows=${[]} columns=${[{ key: 'a', label: 'Donor' }, { key: 'b', label: 'Amount', num: true }]} /><//>
      <${Card} title="An empty table"><${Table} rows=${[]} empty=${html`<${EmptyState} icon="hand-coins" title="No gifts in this range">Pick a longer range, or check that ActBlue is connected.<//>`} columns=${[{ key: 'a', label: 'Donor' }, { key: 'b', label: 'Amount', num: true }]} /><${LoadMore} done /><//>
    <//>
  <//>`;
}

function Progresses() {
  return html`<${Section} title="Progress and goals">
    <${Grid} min=${300} cols=${2}>
      <${Card} title="Bars">
        <${Stack} gap=${4}>
          <${Progress} label="Handled by automation" value=${0.86} />
          <${Progress} label="Volunteer shifts filled" value=${21} max=${50} tone="butter" />
          <${GoalBar} label="End of quarter goal" value=${4821000} goal=${7500000} markers=${[{ value: 5600000, label: 'Where we should be today' }]} />
          <${GoalBar} value=${8200000} goal=${7500000} tone="mint" />
        <//>
      <//>
      <${Card} tone="mint" title="On a key card" icon="target">
        <div class="kg-row" style=${{ gap: 20 }}>
          <${ProgressRing} value=${0.64} size=${120}><strong class="hq-ring__pct">64%</strong><span class="kg-note">of $75,000</span><//>
          <${ProgressRing} value=${0.86} size=${72} tone="lavender" />
          <${ProgressRing} value=${0.3} size=${72} tone="peach" />
        </div>
        <div style=${{ marginTop: 16 }}><${GoalBar} value=${4821000} goal=${7500000} markers=${[{ value: 5600000, label: 'Pace' }]} /></div>
      <//>
      <${Card} title="Key facts"><${KeyValue} cols=${3} items=${[{ label: 'Office', value: 'State Senate, District 11' }, { label: 'Election day', value: 'Nov 3, 2026' }, { label: 'Treasurer', value: 'Lee Park' }, { label: 'Bank', value: 'Two accounts' }, { label: 'Filing due', value: 'Jan 10' }, { label: 'Missing', value: null }]} /><//>
      <${Card} title="What happened"><${Timeline} items=${[
        { at: new Date(Date.now() - 5 * 60000).toISOString(), icon: 'hand-coins', tone: 'mint', title: 'Elena R. gave $100', body: 'From email_dec12' },
        { at: new Date(Date.now() - 3 * 3600000).toISOString(), icon: 'megaphone', tone: 'lavender', title: 'Sam asked Jane to approve a broadcast' },
        { at: new Date(Date.now() - 26 * 3600000).toISOString(), tone: 'rose', title: 'The forum moved to 6:30 PM' },
      ]} /><//>
    <//>
  <//>`;
}

function Messaging() {
  return html`<${Section} title="Messages" subtitle="What a person sees in Instagram when a flow answers them.">
    <div class="kg-row" style=${{ alignItems: 'flex-start', gap: 24 }}>
      <${PhoneFrame} app="instagram" title="Jane Doe" subtitle="janedoeforsenate">
        <${ChatBubble} side="in" text="VOLUNTEER" time="9:14 AM" />
        <${ChatBubble} side="out" by="flow" text="Hi Maria! Which of these sounds most like you?" quickReplies=${[{ title: 'Knock doors', onClick: () => toast('Knock doors') }, { title: 'Make calls', onClick: () => toast('Make calls') }]} />
        <${ChatBubble} side="in" text="Knock doors" />
        <${ChatBubble} side="out" by="flow" card=${{ title: 'Chip in $10', subtitle: 'Prints 200 door hangers' }} buttons=${[{ title: 'Chip in $10', url: 'https://secure.actblue.com' }]} />
      <//>
      <${PhoneFrame} app="messenger" title="Marcus T." subtitle="Active now">
        <${ChatBubble} side="in" text="Where do I park for the forum tonight?" time="5:02 PM" />
        <${ChatBubble} side="out" by="ai" text="There is free parking behind the library on Elm Street. Doors open at 5:30!" status="read" />
        <${ChatBubble} side="out" by="agent" text="See you there, Marcus." status="delivered" />
        <${ChatBubble} side="out" by="broadcast" text="Last call: the holiday party starts at 6:30." status="blocked" />
      <//>
    </div>
  <//>`;
}

function Charts() {
  const [ref, setRef] = useState(null);
  const [st, setSt] = useState(null);
  const hours = ['8a', '10a', '12p', '2p', '4p', '6p', '8p'];
  const dayNames = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  return html`<${Section} title="Charts" subtitle="Hover, tap or use the arrow keys on any chart to read it.">
    <${Grid} min=${420} cols=${2}>
      <${Card} title="Raised per day" subtitle="The dotted line is the daily pace for the goal">
        <${LineChart} label="Raised per day" series=${[{ name: 'Raised', points: RAISED }]} yFormat=${moneyCompact} goal=${{ value: 243500, label: 'Pace needed $2,435 a day' }}
          annotations=${[{ x: RAISED[22].x, label: 'Email blast' }]} onPoint=${(p) => toast(`${p.x}: ${money(p.values[0])}`)} />
      <//>
      <${Card} title="This month and last" subtitle="Two series">
        <${LineChart} label="This month and last" series=${[{ name: 'This month', tone: 'mint', points: RAISED }, { name: 'Last month', tone: 'slate', points: LAST }]} yFormat=${moneyCompact} area=${false} />
      <//>
      <${Card} title="Stacked by channel">
        <${LineChart} stacked label="By channel" series=${[{ name: 'Instagram', points: LAST.map((p) => ({ x: p.x, y: Math.round(p.y * 0.5) })) }, { name: 'Email', points: LAST.map((p) => ({ x: p.x, y: Math.round(p.y * 0.3) })) }, { name: 'Text', points: LAST.map((p) => ({ x: p.x, y: Math.round(p.y * 0.2) })) }]} yFormat=${moneyCompact} />
      <//>
      <${Card} title="Cash in and out" subtitle="Negative numbers go below the line">
        <${BarChart} label="Net cash by week" yFormat=${moneyCompact} data=${[{ label: 'Nov 2', value: 1240000 }, { label: 'Nov 9', value: -320000 }, { label: 'Nov 16', value: 890000 }, { label: 'Nov 23', value: -1450000 }, { label: 'Nov 30', value: 560000 }, { label: 'Dec 7', value: 2100000 }].map((d) => ({ ...d, tone: d.value < 0 ? 'rose' : 'sage' }))} />
      <//>
      <${Card} title="Budget against spending" subtitle="Grouped">
        <${BarChart} label="Budget and spent" yFormat=${moneyCompact} categories=${['Ads', 'Mail', 'Staff', 'Events', 'Field']}
          series=${[{ name: 'Budget', tone: 'slate', values: [4000000, 2500000, 6000000, 800000, 1500000] }, { name: 'Spent', tone: 'sage', values: [3100000, 2700000, 5200000, 300000, 900000] }]} onBar=${(b) => toast(b.label)} />
      <//>
      <${Card} title="Gifts by size" subtitle="Stacked">
        <${BarChart} stacked label="Gifts by size" categories=${['Sep', 'Oct', 'Nov', 'Dec']}
          series=${[{ name: 'Under $50', values: [320, 410, 520, 380] }, { name: '$50 to $249', values: [120, 160, 210, 140] }, { name: '$250 and up', values: [22, 31, 44, 27] }]} />
      <//>
      <${Card} title="Where the money came from" subtitle="Pick a ref code">
        <${BarList} label="Ref codes" data=${REFS} format=${money} selected=${ref} onSelect=${(r) => { setRef(r); if (r) toast(`${r} selected`); }} />
      <//>
      <${Card} title="By channel">
        <${Donut} label="By channel" data=${CHANNELS} format=${money} centerLabel="this month" />
      <//>
      <${Card} title="When people give" subtitle="Darker means more gifts">
        <${Heatmap} label="Gifts by day and hour" rows=${dayNames} cols=${hours} tone="mint" values=${dayNames.map((_, r) => hours.map((__, c) => (r === 6 && c === 0 ? null : Math.round(4 + 30 * Math.abs(Math.sin((r + 1) * (c + 2) / 5))))))} />
      <//>
      <${Card} title="From comment to gift">
        <${Funnel} tone="lavender" steps=${[{ label: 'Commented VOLUNTEER', value: 1840 }, { label: 'Opened the DM', value: 1320 }, { label: 'Tapped a choice', value: 702 }, { label: 'Signed up', value: 288 }, { label: 'Gave', value: 61 }]} />
      <//>
      <${Card} title="Donors by state" subtitle=${st ? `Picked ${st}` : 'Press a state'}>
        <${StateTiles} label="Donors by state" tone="mint" selected=${st} onState=${setSt} values=${{ CT: 1204, NY: 312, MA: 140, NJ: 96, CA: 61, FL: 44, RI: 38, PA: 27, TX: 19, VT: 9, IL: 14, WA: 8, DC: 11 }} />
      <//>
      <${Card} title="Edge cases" subtitle="Empty, one point, huge and flat">
        <${Stack} gap=${4}>
          <${LineChart} label="Nothing yet" series=${[]} height=${120} />
          <${LineChart} label="One day" series=${[{ name: 'Raised', points: [{ x: '2026-12-20', y: 4500 }] }]} height=${140} yFormat=${moneyCompact} />
          <${BarChart} label="Huge" height=${160} data=${[{ label: 'Federal', value: 48200000000 }, { label: 'State', value: 920000000 }, { label: 'Local', value: 3100000 }]} />
          <div class="kg-row"><${Sparkline} values=${[4, 4, 4, 4]} /><${Sparkline} values=${[9]} /><${Sparkline} values=${[-3, 2, -1, 5, -4, 6]} tone="rose" /><${Sparkline} values=${[]} /><${Donut} data=${[]} size=${96} legend=${false} /></div>
        <//>
      <//>
    <//>
  <//>`;
}

function Icons() {
  const [q, setQ] = useState('');
  const list = ICON_NAMES.filter((n) => n.includes(q.trim().toLowerCase()));
  return html`<${Section} title="Icons" subtitle=${`Lucide line icons (ISC licence). ${list.length} of ${ICON_NAMES.length} shown.`} action=${html`<${SearchInput} value=${q} onInput=${setQ} placeholder="Find an icon" />`}>
    <${Card}><div class="kg-icons">${list.map((n) => html`<div key=${n} class="kg-icon"><${Icon} name=${n} size=${22} />${n}</div>`)}</div><//>
  <//>`;
}

render(html`<${Gallery} />`, document.getElementById('app'));
