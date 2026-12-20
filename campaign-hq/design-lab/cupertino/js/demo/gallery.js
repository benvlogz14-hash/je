// Kit gallery: every component with its states, the tones, the type scale and the radii.
import { html, useState } from '/js/lib/html.js';
import {
  Page, Section, Card, Stat, Banner, Callout, Button, IconButton, Segmented, Toggle, Checkbox, Field, Input, SearchInput,
  Textarea, Chip, Menu, List, ListRow, Table, Badge, Tag, Avatar, AvatarStack, Progress, ProgressRing, GoalBar, Sheet,
  toast, confirm, prompt, PhoneFrame, ChatBubble, Icon, IconTile, EmptyState, Skeleton, Spinner, Kbd, TONES, Grid,
} from '/js/ui/index.js';
import { LineChart, BarChart, Donut, Sparkline } from '/js/lib/charts.js';
import { ICON_NAMES } from '/js/lib/icons.js';
import { DAILY, PACE, REF_CODES } from './data.js';
import { money } from '/js/lib/format.js';

const TYPE = [
  ['Large title', 'large-title', 700, 'Good morning, Jane'],
  ['Title 1', 'title1', 700, 'Raised this month'],
  ['Title 2', 'title2', 700, 'Where the money came from'],
  ['Title 3', 'title3', 650, 'Needs you'],
  ['Headline', 'headline', 600, 'Approve Thursday\u2019s broadcast'],
  ['Body', 'body', 400, 'Here is where the campaign stands today.'],
  ['Callout', 'callout', 400, 'Automation handled 86% of messages this week.'],
  ['Subhead', 'subhead', 400, 'Instagram and Messenger, 2,140 people'],
  ['Footnote', 'footnote', 400, 'Updated a moment ago from ActBlue'],
  ['Caption', 'caption', 400, 'Sent automatically'],
];
const RADII = [['xs', 6], ['sm', 10], ['md', 14], ['lg', 22], ['xl', 28], ['pill', 999]];
const MEANINGS = ['good', 'warn', 'bad', 'info'];

function Row({ label, children }) {
  return html`<div class="hq-gal-row"><div class="hq-gal-label">${label}</div><div class="hq-gal-items">${children}</div></div>`;
}

function Swatch({ name, varName, dark }) {
  return html`<div class="hq-swatch"><span style=${{ background: `var(${varName})` }} class=${dark ? 'is-dark' : ''}></span><small>${name}</small></div>`;
}

export function Gallery() {
  const [seg, setSeg] = useState('week');
  const [seg2, setSeg2] = useState('open');
  const [t1, setT1] = useState(true);
  const [t2, setT2] = useState(false);
  const [chk, setChk] = useState(true);
  const [txt, setTxt] = useState('');
  const [amt, setAmt] = useState('250');
  const [srch, setSrch] = useState('volunteer');
  const [note, setNote] = useState('');
  const [chips, setChips] = useState({ ig: true, fb: false, sms: false });
  const [tags, setTags] = useState(['Volunteer', 'Donor', 'Host']);
  const [sheet, setSheet] = useState(false);
  const [sort, setSort] = useState({ key: 'amount', dir: 'desc' });
  const [row, setRow] = useState('a');
  const [busy, setBusy] = useState(false);
  const rows = [
    { id: 1, name: 'Maria G.', amount: 5000, type: 'Monthly' },
    { id: 2, name: 'Priya S.', amount: 10000, type: 'One-time' },
    { id: 3, name: 'Sam K.', amount: 3500, type: 'One-time' },
  ].sort((a, b) => (sort.dir === 'asc' ? 1 : -1) * (sort.key === 'name' ? a.name.localeCompare(b.name) : a.amount - b.amount));
  const press = () => { setBusy(true); setTimeout(() => { setBusy(false); toast('Saved'); }, 1200); };

  return html`<${Page} title="Kit gallery" subtitle="Every piece of the Cupertino kit, with its states. Hover, press and tab through them.">
    <${Section} title="Type" subtitle="Apple's Dynamic Type scale. Numbers use tabular figures.">
      <${Card} flush>
        <div class="hq-gal-type">
          ${TYPE.map(([n, k, w, s]) => html`<div key=${k} class="hq-gal-typerow">
            <span class="hq-gal-typemeta">${n}<small>${`${getComputedStyle(document.documentElement).getPropertyValue('--fs-' + k).trim()} / ${getComputedStyle(document.documentElement).getPropertyValue('--lh-' + k).trim()}`}</small></span>
            <span style=${{ fontSize: `var(--fs-${k})`, lineHeight: `var(--lh-${k})`, fontWeight: w, letterSpacing: k === 'large-title' ? '-0.032em' : k.startsWith('title') ? '-0.026em' : undefined }}>${s}</span>
          </div>`)}
          <div class="hq-gal-typerow"><span class="hq-gal-typemeta">Numbers<small>tabular</small></span><span class="hq-gal-nums">$48,210 <span>$12,400</span> <span>1,284</span></span></div>
        </div>
      </${Card}>
    </${Section}>

    <${Section} title="Colour" subtitle="One calm accent. Each area owns a pastel tone: softer, soft, solid and ink (text on soft passes AA).">
      <${Card}>
        <div class="hq-gal-tones">
          ${TONES.map((t) => html`<div key=${t} class="hq-gal-tone">
            <div class="hq-gal-tone-sw">
              <span style=${{ background: `var(--${t}-softer)` }}></span><span style=${{ background: `var(--${t}-soft)` }}></span>
              <span style=${{ background: `var(--${t}-solid)` }}></span><span style=${{ background: `var(--${t}-ink)` }}></span>
            </div>
            <div class="hq-gal-tone-name"><${IconTile} icon="heart" tone=${t} size=${26} /><span>${t[0].toUpperCase() + t.slice(1)}</span></div>
          </div>`)}
        </div>
        <div class="hq-gal-swatches">
          <${Swatch} name="Accent" varName="--accent" /><${Swatch} name="Accent ink" varName="--accent-ink" /><${Swatch} name="Accent soft" varName="--accent-soft" /><${Swatch} name="Accent softer" varName="--accent-softer" />
          <${Swatch} name="Ink" varName="--ink" /><${Swatch} name="Ink 2" varName="--ink-2" /><${Swatch} name="Ink 3" varName="--ink-3" />
          <${Swatch} name="Page" varName="--bg-grouped" /><${Swatch} name="Surface 2" varName="--surface-2" /><${Swatch} name="Surface 3" varName="--surface-3" />
          ${MEANINGS.map((m) => html`<${Swatch} key=${m} name=${m[0].toUpperCase() + m.slice(1)} varName=${'--' + m} />`)}
          ${[1, 2, 3, 4, 5, 6, 7, 8].map((i) => html`<${Swatch} key=${i} name=${'Series ' + i} varName=${'--series-' + i} />`)}
        </div>
      </${Card}>
    </${Section}>

    <${Section} title="Radii and depth" subtitle="Concentric: an inner corner is the outer radius minus the padding.">
      <${Card}>
        <div class="hq-gal-radii">
          ${RADII.map(([n, r]) => html`<div key=${n} class="hq-gal-radius"><span style=${{ borderRadius: `var(--r-${n})` }}></span><small>${n}, ${r === 999 ? 'pill' : r + ' px'}</small></div>`)}
          <div class="hq-gal-radius"><span class="hq-gal-concentric"><i></i></span><small>28 outer, 8 padding, 20 inner</small></div>
        </div>
        <div class="hq-gal-depth">
          <div style=${{ boxShadow: 'var(--shadow-1)' }}>Shadow 1, cards</div>
          <div style=${{ boxShadow: 'var(--shadow-2)' }}>Shadow 2, hover and tips</div>
          <div style=${{ boxShadow: 'var(--shadow-pop)' }}>Pop, sheets</div>
        </div>
      </${Card}>
    </${Section}>

    <${Section} title="Buttons">
      <${Card}>
        ${['primary', 'secondary', 'ghost', 'danger', 'glass'].map((v) => html`<${Row} key=${v} label=${v[0].toUpperCase() + v.slice(1)}>
          <${Button} variant=${v} onClick=${() => toast(`${v[0].toUpperCase() + v.slice(1)} button pressed`)}>Rest</${Button}>
          <${Button} variant=${v} class="is-hover">Hover</${Button}>
          <${Button} variant=${v} class="is-hover is-active">Pressed</${Button}>
          <${Button} variant=${v} class="is-focus">Focus</${Button}>
          <${Button} variant=${v} disabled>Disabled</${Button}>
          <${Button} variant=${v} loading>Saving</${Button}>
        </${Row}>`)}
        <${Row} label="Sizes and icons">
          <${Button} size="sm" icon="plus" variant="primary" onClick=${() => toast('Small')}>Small</${Button}>
          <${Button} size="md" icon="send" variant="primary" onClick=${() => toast('Medium')}>Medium</${Button}>
          <${Button} size="lg" icon="hand-coins" variant="primary" onClick=${() => toast('Large')}>Large</${Button}>
          <${Button} iconRight="external-link" variant="secondary" onClick=${() => toast('Opens ActBlue in a new tab', { tone: 'info' })}>Open ActBlue</${Button}>
          <${Button} tone="mint" icon="check" onClick=${() => toast('Toned button')}>Toned</${Button}>
          <${Button} variant="primary" loading=${busy} onClick=${press}>${busy ? 'Saving' : 'Press to load'}</${Button}>
        </${Row}>
        <${Row} label="Icon buttons">
          <${IconButton} icon="bell" label="Notifications" badge=${3} onClick=${() => toast('Bell')} />
          <${IconButton} icon="search" label="Search" variant="surface" onClick=${() => toast('Search')} />
          <${IconButton} icon="pencil" label="Edit" variant="ghost" onClick=${() => toast('Edit')} />
          <${IconButton} icon="sparkles" label="Glass" variant="glass" onClick=${() => toast('Glass')} />
          <${IconButton} icon="send" label="Active" active onClick=${() => toast('Active')} />
          <${IconButton} icon="trash-2" label="Disabled" disabled />
          <${IconButton} icon="plus" label="Small" size="sm" onClick=${() => toast('Small')} />
          <${IconButton} icon="plus" label="Large" size="lg" variant="surface" onClick=${() => toast('Large')} />
        </${Row}>
      </${Card}>
    </${Section}>

    <div class="hq-gal-two">
      <${Section} title="Segmented, toggles, choices">
        <${Card}>
          <div class="hq-gal-stack">
            <${Segmented} label="Range" value=${seg} onChange=${setSeg} options=${[{ value: 'day', label: 'Day' }, { value: 'week', label: 'Week' }, { value: 'month', label: 'Month' }, { value: 'year', label: 'Year' }]} />
            <${Segmented} full size="lg" label="Inbox" value=${seg2} onChange=${setSeg2} options=${[{ value: 'open', label: 'Open', count: 7 }, { value: 'mine', label: 'Mine', count: 3 }, { value: 'all', label: 'All', count: 8 }]} />
            <${Segmented} size="sm" label="Small" value=${seg} onChange=${setSeg} options=${[{ value: 'day', label: 'Day', icon: 'sun' }, { value: 'week', label: 'Week', icon: 'calendar-days' }]} />
            <div class="hq-gal-list">
              <${Toggle} checked=${t1} onChange=${setT1} label="Send me a text for big gifts" hint="Over $250" />
              <${Toggle} checked=${t2} onChange=${setT2} label="Pause all automation" />
              <${Toggle} checked=${true} disabled label="Opt-out replies (always on)" hint="Required by Meta" />
              <${Checkbox} checked=${chk} onChange=${setChk} label="Include monthly donors" hint="Shown in the totals" />
            </div>
            <div class="hq-gal-items">
              <${Chip} selected=${chips.ig} onClick=${() => setChips({ ...chips, ig: !chips.ig })} icon="instagram" count=${42}>Instagram</${Chip}>
              <${Chip} selected=${chips.fb} onClick=${() => setChips({ ...chips, fb: !chips.fb })} icon="facebook" count=${18}>Facebook</${Chip}>
              <${Chip} selected=${chips.sms} onClick=${() => setChips({ ...chips, sms: !chips.sms })}>Text</${Chip}>
              <${Chip} tone="mint" selected onClick=${() => toast('Toned chip')}>Volunteers</${Chip}>
              <${Chip} tone="peach" onClick=${() => toast('Toned chip')}>Donors</${Chip}>
              <${Chip} onRemove=${() => toast('Removed', { tone: 'info' })} onClick=${() => toast('Chip')}>ZIP 06511</${Chip}>
              <${Chip} disabled>Disabled</${Chip}>
            </div>
          </div>
        </${Card}>
      </${Section}>

      <${Section} title="Fields">
        <${Card}>
          <div class="hq-gal-stack">
            <${Field} label="Goal name" hint="Everyone on the team sees this."><${Input} value=${txt} onInput=${setTxt} placeholder="Spring kickoff" clearable /></${Field}>
            <${Field} label="Amount"><${Input} value=${amt} onInput=${setAmt} prefix="$" suffix="a month" /></${Field}>
            <${Field} label="Email" error="This email is missing an @."><${Input} value="jane.example.com" onInput=${() => {}} icon="mail" /></${Field}>
            <${Field} label="Focused"><${Input} class="is-focus" value="How the focus ring looks" onInput=${() => {}} /></${Field}>
            <${Field} label="Disabled" optional><${Input} value="Read only" disabled /></${Field}>
            <${SearchInput} value=${srch} onInput=${setSrch} placeholder="Search people" />
            <${Field} label="Note" hint=${`${note.length} of 200 characters`}><${Textarea} value=${note} onInput=${setNote} rows=${2} autosize maxLength=${200} placeholder="Write a note for the team" /></${Field}>
          </div>
        </${Card}>
      </${Section}>
    </div>

    <div class="hq-gal-two">
      <${Section} title="Lists">
        <${List} header="Inset grouped list" footer="Rows can lead with a tile or an avatar, and end with a value, a control or a chevron.">
          <${ListRow} icon="bell" tone="rose" title="Notifications" value="On" chevron selected=${row === 'a'} onClick=${() => setRow('a')} />
          <${ListRow} icon="messages-square" tone="peach" title="Auto-replies" subtitle="12 running" chevron selected=${row === 'b'} onClick=${() => setRow('b')} />
          <${ListRow} leading=${html`<${Avatar} name="Maya Chen" size=${36} presence="online" />`} title="Maya Chen" subtitle="Digital director" unread trailing=${html`<${Badge} tone="sky">New</${Badge}>`} onClick=${() => toast('Opened Maya')} />
          <${ListRow} icon="lock" tone="slate" title="Two-step sign in" trailing=${html`<${Toggle} checked=${t1} onChange=${setT1} />`} />
        </${List}>
      </${Section}>
      <${Section} title="Menu, table">
        <${Card}>
          <div class="hq-gal-items">
            <${Menu} label="Sort" items=${[
              { label: 'Newest first', checked: true, onClick: () => toast('Newest first') },
              { label: 'Largest gift', checked: false, onClick: () => toast('Largest gift') },
              'divider',
              { label: 'Export as a spreadsheet', icon: 'download', onClick: () => toast('Export started') },
              { label: 'Print', icon: 'printer', disabled: true },
              { label: 'Delete list', icon: 'trash-2', danger: true, onClick: () => toast('Deleted', { tone: 'bad' }) },
            ]} trigger=${html`<${Button} iconRight="chevron-down">Open a menu</${Button}>`} />
            <${Menu} label="More" items=${[{ label: 'Copy link', icon: 'link', onClick: () => toast('Link copied') }, { label: 'Share', icon: 'share-2', onClick: () => toast('Shared') }]}
              trigger=${html`<${IconButton} icon="ellipsis" label="More" />`} />
          </div>
        </${Card}>
        <${Card} title="Table" subtitle="Tap a header to sort">
          <${Table} rows=${rows} sort=${sort} onSort=${setSort} onRowClick=${(r) => toast(`Opened ${r.name}`)} columns=${[
            { key: 'name', label: 'Donor', sortable: true, render: (r) => html`<span class="hq-cell-strong">${r.name}</span>` },
            { key: 'type', label: 'Type', render: (r) => html`<${Badge} tone=${r.type === 'Monthly' ? 'mint' : 'slate'}>${r.type}</${Badge}>` },
            { key: 'amount', label: 'Amount', num: true, sortable: true, render: (r) => money(r.amount) },
          ]} />
        </${Card}>
      </${Section}>
    </div>

    <${Section} title="Badges, tags, avatars">
      <${Card}>
        <${Row} label="Badges">${TONES.map((t) => html`<${Badge} key=${t} tone=${t}>${t[0].toUpperCase() + t.slice(1)}</${Badge}>`)}<${Badge} tone="mint" dot>Live</${Badge}></${Row}>
        <${Row} label="Tags">${tags.map((t, i) => html`<${Tag} key=${t} tone=${TONES[i]} onRemove=${() => setTags(tags.filter((x) => x !== t))}>${t}</${Tag}>`)}
          ${tags.length < 3 && html`<${Button} size="sm" variant="ghost" onClick=${() => setTags(['Volunteer', 'Donor', 'Host'])}>Put them back</${Button}>`}</${Row}>
        <${Row} label="Avatars">
          <${Avatar} name="Jane Doe" size=${56} presence="online" /><${Avatar} name="Ryan Brooks" size=${44} presence="away" /><${Avatar} name="Maya Chen" size=${36} /><${Avatar} name="Luis Ortiz" size=${28} />
          <${AvatarStack} people=${[{ name: 'Ryan Brooks' }, { name: 'Maya Chen' }, { name: 'Luis Ortiz' }, { name: 'Ana Silva' }, { name: 'Sam Lee' }, { name: 'Kim Park' }]} max=${4} size=${34} />
        </${Row}>
        <${Row} label="Small things"><${Kbd}>Esc</${Kbd}> <${Kbd}>Tab</${Kbd}> <${Spinner} /> <span class="hq-gal-dim">Spinner</span></${Row}>
      </${Card}>
    </${Section}>

    <${Section} title="Numbers and progress">
      <div class="hq-gal-stats">
        <${Stat} label="Raised this month" value="$48,210" delta=${0.18} deltaLabel="on last month" icon="hand-coins" tone="mint" trend=${DAILY.slice(-14).map((d) => d.y)} />
        <${Stat} label="Average gift" value="$37.54" delta=${-0.03} deltaLabel="on last month" icon="receipt" tone="peach" />
        <${Stat} label="Cost per donor" value="$4.10" delta=${-0.06} goodWhen="down" deltaLabel="lower is better" icon="trending-down" tone="sage" onClick=${() => toast('Opens Finance')} />
        <${Stat} label="Loading" loading icon="clock" />
      </div>
      <${Card}>
        <div class="hq-gal-progress">
          <div class="hq-gal-stack">
            <${Progress} value=${64} label="Volunteer shifts filled" tone="mint" />
            <${Progress} value=${32} label="Doors knocked" tone="peach" />
            <${GoalBar} label="End of quarter goal" value=${4821000} goal=${7500000} tone="mint" markers=${[{ value: 5200000, label: 'Where you should be today' }]} />
          </div>
          <div class="hq-gal-rings">
            <${ProgressRing} value=${64} size=${110} tone="mint"><strong class="hq-gal-ringnum">64%</strong></${ProgressRing}>
            <${ProgressRing} value=${86} size=${80} tone="lavender"><strong class="hq-gal-ringnum is-sm">86%</strong></${ProgressRing}>
            <${ProgressRing} value=${30} size=${56} tone="peach"><span class="hq-gal-dim">30</span></${ProgressRing}>
          </div>
        </div>
      </${Card}>
    </${Section}>

    <${Section} title="Cards, banners, empty states">
      <div class="hq-gal-cards">
        <${Card} title="Plain card" subtitle="Solid white on the grouped page" action=${html`<${Button} size="sm" variant="ghost" onClick=${() => toast('Card action')}>Edit</${Button}>`}
          footer=${html`<${Button} size="sm" variant="primary" onClick=${() => toast('Done')}>Done</${Button}>`}>Content sits on a calm, solid surface so numbers stay readable.</${Card}>
        <${Card} tone="sky" title="Key card" subtitle="One per screen, in the area's tone">The tinted card carries the number that matters most.</${Card}>
        <${Card} title="Pressable card" subtitle="The whole card is a button" onClick=${() => toast('Card pressed')}>Hover lifts it a little; pressing scales it down.</${Card}>
        <div class="hq-gal-glassdemo">
          <div class="hq-gal-glassbg" aria-hidden="true"><span></span><span></span><span></span></div>
          <${Card} glass title="Glass card" subtitle="Only for floating controls">Liquid Glass is kept for the navigation layer.</${Card}>
        </div>
      </div>
      <div class="hq-gal-stack">
        <${Banner} tone="info" title="Test mode is on" action=${html`<${Button} size="sm" variant="secondary" onClick=${() => toast('Test mode is off')}>Turn off</${Button}>`}>Messages go to the team, not to supporters.</${Banner}>
        <${Banner} tone="good" title="ActBlue is connected">New gifts show up within a minute.</${Banner}>
        <${Banner} tone="warn" title="Meta needs you to sign in again" onClose=${() => toast('Dismissed', { tone: 'info' })}>Auto-replies stop in 3 days if no one does.</${Banner}>
        <${Banner} tone="bad" title="A broadcast could not be sent">Instagram limited the account. Try again in an hour.</${Banner}>
        <${Callout} tone="lavender" icon="sparkles" title="Tip">Tap any ref code on Home to see the gifts it brought in.</${Callout}>
      </div>
      <div class="hq-gal-two">
        <${Card}><${EmptyState} icon="inbox" tone="peach" title="No messages yet" action=${html`<${Button} variant="primary" onClick=${() => toast('Connected Instagram')}>Connect Instagram</${Button}>`}>When people message the campaign, their conversations show up here.</${EmptyState}></${Card}>
        <${Card} title="Skeleton" subtitle="While data loads">
          <div class="hq-gal-stack"><div class="hq-gal-items"><${Skeleton} round h=${44} w=${44} /><div style=${{ flex: 1 }}><${Skeleton} lines=${2} /></div></div><${Skeleton} h=${120} /></div>
        </${Card}>
      </div>
    </${Section}>

    <${Section} title="Overlays">
      <${Card}>
        <div class="hq-gal-items">
          <${Button} variant="primary" onClick=${() => setSheet(true)}>Open a sheet</${Button}>
          <${Button} onClick=${async () => { const ok = await confirm({ title: 'Send the broadcast now?', body: 'It goes to 2,140 people on Instagram and Messenger.', confirmLabel: 'Send now' }); toast(ok ? 'Broadcast sent' : 'Nothing was sent', { tone: ok ? 'good' : 'info' }); }}>Confirm</${Button}>
          <${Button} variant="danger" onClick=${async () => { const ok = await confirm({ title: 'Delete this flow?', body: 'People in the middle of it stop getting messages.', confirmLabel: 'Delete', danger: true }); if (ok) toast('Flow deleted', { tone: 'bad' }); }}>Confirm, danger</${Button}>
          <${Button} onClick=${async () => { const v = await prompt({ title: 'Rename the list', value: 'December donors', confirmLabel: 'Rename' }); if (v) toast(`Renamed to ${v}`); }}>Prompt</${Button}>
          ${['good', 'info', 'warn', 'bad'].map((t) => html`<${Button} key=${t} variant="ghost" onClick=${() => toast({ good: 'Goal saved', info: 'Showing gifts from ig_bio', warn: 'Automation paused for Alex', bad: 'Could not reach ActBlue' }[t], { tone: t, action: t === 'good' ? { label: 'Undo', onClick: () => toast('Undone', { tone: 'info' }) } : undefined })}>Toast, ${t}</${Button}>`)}
        </div>
      </${Card}>
      <${Sheet} open=${sheet} onClose=${() => setSheet(false)} title="A sheet" subtitle="Centred on wide screens, a bottom sheet on phones."
        footer=${html`<${Button} onClick=${() => setSheet(false)}>Cancel</${Button}><${Button} variant="primary" onClick=${() => { setSheet(false); toast('Saved'); }}>Save</${Button}>`}>
        <${Field} label="Name"><${Input} value=${txt} onInput=${setTxt} placeholder="Spring kickoff" /></${Field}>
        <${List}><${ListRow} icon="bell" tone="rose" title="Notify the team" trailing=${html`<${Toggle} checked=${t1} onChange=${setT1} />`} /></${List}>
      </${Sheet}>
    </${Section}>

    <${Section} title="Messaging" subtitle="A flow preview in a phone, and the bubbles the inbox uses.">
      <div class="hq-gal-phone">
        <${PhoneFrame} app="instagram" title="Jane Doe for State Senate" subtitle="Active now" avatar="Jane Doe">
          <div class="hq-phone-note">Alex commented VOLUNTEER on your post</div>
          <${ChatBubble} side="out" text="Hi Alex! Thanks for raising your hand. Can you join us this weekend?" quickReplies=${['Yes, sign me up', 'Tell me more']} onQuickReply=${(q) => toast(`Quick reply: ${q}`, { tone: 'info' })} />
          <${ChatBubble} side="in" text="Yes, sign me up" />
          <${ChatBubble} side="out" text="Great! What is your ZIP code?" />
          <${ChatBubble} side="in" text="06510" time="Seen" />
        </${PhoneFrame}>
        <div class="hq-gal-bubbles">
          <${ChatBubble} side="in" text="Where can I park for the forum tonight?" time="9:24 AM" />
          <${ChatBubble} side="out" by="flow" text="Free parking is in the library lot on Elm Street." time="9:24 AM" />
          <${ChatBubble} side="out" by="ai" text="Jane is voting yes on the school budget. Here is why." time="9:30 AM" />
          <${ChatBubble} side="out" by="broadcast" text="Saturday is our biggest canvass yet!" time="Thursday" />
          <${ChatBubble} side="out" by="flow" card=${{ image: true, icon: 'heart', tone: 'mint', title: 'Help Jane reach every door', subtitle: 'A secure gift through ActBlue', button: 'Chip in $10' }} onButton=${(b) => toast(b)} />
          <${ChatBubble} side="out" by="flow" text="What would you like to do?" buttons=${['Volunteer', 'Donate', 'Ask a question']} onButton=${(b) => toast(b)} />
          <${ChatBubble} side="out" by="agent" author="Ryan" text="Hi Alex, Ryan here from the team. See you Saturday!" time="9:31 AM" status="Seen" />
        </div>
      </div>
    </${Section}>

    <${Section} title="Charts" subtitle="Drawn by hand in SVG from the chart tokens. Hover or use the arrow keys.">
      <div class="hq-gal-two">
        <${Card} title="Area with a goal line"><${LineChart} height=${200} series=${[{ name: 'Raised', tone: 'sky', points: DAILY.slice(-21) }]} goal=${{ value: PACE }}
          yFormat=${(v) => (v >= 1000 ? '$' + (v / 1000).toFixed(1).replace(/\.0$/, '') + 'K' : '$' + Math.round(v))} tipFormat=${(v) => '$' + Math.round(v).toLocaleString('en-US')} xFormat=${(x) => new Date(x + 'T12:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} /></${Card}>
        <${Card} title="Donut"><${Donut} data=${REF_CODES} centerLabel="Total" centerValue="$48.2K" format=${money} /></${Card}>
      </div>
      <${Card} title="Bar list"><${BarChart} data=${REF_CODES} yFormat=${money} onBar=${(d) => toast(d.label, { tone: 'info' })} /></${Card}>
      <${Card} title="Sparklines">
        <div class="hq-gal-items">${TONES.slice(0, 6).map((t, i) => html`<${Sparkline} key=${t} tone=${t} area values=${DAILY.slice(-20 - i * 3, -i * 3 || undefined).map((d) => d.y)} width=${120} height=${40} />`)}</div>
      </${Card}>
    </${Section}>

    <${Section} title="Icons" subtitle="Lucide line icons, ISC licence. Shown in tone tiles the way Settings does it.">
      <${Card}>
        <div class="hq-gal-icons">${ICON_NAMES.map((n, i) => html`<div key=${n} class="hq-gal-icon" title=${n}><${Icon} name=${n} size=${22} /><small>${n}</small></div>`)}</div>
      </${Card}>
    </${Section}>
  </${Page}>`;
}
