// Kit gallery: every component, its states and every tone.
import { html, useState } from '/js/lib/html.js';
import {
  Page, Section, Grid, Stack, Card, Stat, Banner, Callout, Button, IconButton, Segmented, Toggle, Checkbox, Radio, Field, Input,
  Textarea, SearchInput, Select, Chip, Menu, List, ListRow, Table, Badge, Tag, Avatar, AvatarStack, Progress, ProgressRing, GoalBar,
  Sheet, toast, confirm, PhoneFrame, ChatBubble, Icon, EmptyState, Skeleton, Spinner, Dot, Kbd, KeyValue, TONES,
} from '/js/ui/index.js';
import { money } from '/js/lib/format.js';
import { iconNames } from '/js/lib/icons.js';

const ROOM = { sky: 'Home', mint: 'Fundraising', sage: 'Finance', peach: 'Inbox', lavender: 'Automations', rose: 'Schedule', butter: 'Team', slate: 'Settings', sand: 'Kit gallery' };
const STATES = ['rest', 'hover', 'pressed', 'focus', 'disabled', 'loading'];
const st = (s) => ({ hover: 'st-hover', pressed: 'st-press', focus: 'st-focus' }[s]);

const TYPE = [
  ['Large title', 'large-title', 'Good morning, Jane'],
  ['Title 1', 'title1', 'Raised per day'],
  ['Title 2', 'title2', 'Where the money came from'],
  ['Title 3', 'title3', 'Needs you'],
  ['Headline', 'headline', 'Approve Thursday\'s broadcast'],
  ['Body', 'body', 'Every $10 prints 200 door hangers for Saturday.'],
  ['Callout', 'callout', 'Instagram and Facebook messages, in one place.'],
  ['Subhead', 'subhead', 'Rosa Park Cafe, 2:00 to 3:30 PM'],
  ['Footnote', 'footnote', 'Updated 8:30 AM'],
  ['Caption', 'caption', 'Sent automatically'],
];

export function Gallery() {
  const [seg, setSeg] = useState('30d');
  const [tog, setTog] = useState(true);
  const [chk, setChk] = useState(true);
  const [rad, setRad] = useState('weekly');
  const [txt, setTxt] = useState('Jane Doe');
  const [search, setSearch] = useState('');
  const [sel, setSel] = useState('ryan');
  const [chips, setChips] = useState(['Volunteer']);
  const [sheet, setSheet] = useState(false);
  const [room, setRoom] = useState('sand');
  const [area, setArea] = useState('');

  const tryRoom = (t) => { setRoom(t); document.documentElement.dataset.room = t; };

  return html`<${Page} title="Kit gallery" subtitle="Every piece of the kit, in every state. Pick a tone to walk into its room."
    actions=${html`<${Button} variant="primary" icon="sparkles" class="demo-act" aria-label="Show a toast" onClick=${() => toast('This is a toast. It leaves on its own.', { action: { label: 'Undo', onClick: () => toast('Undone') } })}>Show a toast</${Button}>`}>

    <${Section} title="Tones" subtitle="One soft fill, one stronger mark, one ink. Each area owns one. Tap a tone to change the room.">
      <div class="tones">
        ${TONES.map((t) => html`<button type="button" key=${t} class=${'tone' + (room === t ? ' is-on' : '')} data-tone=${t} onClick=${() => tryRoom(t)} aria-pressed=${room === t ? 'true' : 'false'}>
          <span class="tone__wall"><span class="tone__fill"><span class="tone__mark"></span><span class="tone__ink">Aa</span></span></span>
          <span class="tone__name">${t[0].toUpperCase() + t.slice(1)}</span>
          <span class="tone__room">${ROOM[t]}</span>
        </button>`)}
      </div>
      <${Grid} min=${150} cols=${4}>
        ${[['good', 'Good'], ['warn', 'Needs a look'], ['bad', 'Problem'], ['info', 'Information']].map(([k, l]) => html`<div class="meaning" style=${{ background: `var(--${k}-soft)`, color: `var(--${k}-ink)` }}>
          <span class="meaning__dot" style=${{ background: `var(--${k})` }}></span>${l}</div>`)}
      </${Grid}>
      <div class="series">${[1, 2, 3, 4, 5, 6, 7, 8].map((i) => html`<span key=${i} style=${{ background: `var(--series-${i})` }} title=${'Series ' + i}></span>`)}<span style=${{ background: 'var(--series-other)' }} title="Everything else"></span></div>
    </${Section}>

    <${Section} title="Type" subtitle="San Francisco on Apple devices, Inter everywhere else. Numbers line up.">
      <${Card}>
        <div class="type-list">${TYPE.map(([n, k, s]) => html`<div class="type-row" key=${k}>
          <span class="type-row__name">${n}<span>${getComputedStyle(document.documentElement).getPropertyValue('--fs-' + k).trim().startsWith('clamp') ? '34 to 42 px' : Math.round(parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--fs-' + k)) * 16) + ' px'}</span></span>
          <span style=${{ fontSize: `var(--fs-${k})`, lineHeight: `var(--lh-${k})`, fontWeight: k === 'large-title' ? 760 : k.startsWith('title') ? 700 : k === 'headline' ? 680 : 450, letterSpacing: k === 'large-title' ? '-0.028em' : undefined }}>${s}</span>
        </div>`)}
          <div class="type-row"><span class="type-row__name">Big number<span>rounded, tabular</span></span><span class="hq-stat__value hq-num" style=${{ fontSize: '2.5rem', margin: 0 }}>$48,210</span></div>
        </div>
      </${Card}>
    </${Section}>

    <${Section} title="Radii and depth" subtitle="Concentric corners: an inner corner is the outer one minus the gap.">
      <div class="radii">${['xs', 'sm', 'md', 'lg', 'xl', 'pill'].map((r) => html`<div key=${r} class="radius" style=${{ borderRadius: `var(--r-${r})` }}><span>${r}</span></div>`)}</div>
      <div class="radii">${['shadow-1', 'shadow-2', 'shadow-pop'].map((s) => html`<div key=${s} class="radius depth" style=${{ boxShadow: `var(--${s})` }}><span>${s.replace('shadow-', 'Depth ')}</span></div>`)}
        <div class="radius depth glass-demo"><span>Glass</span></div></div>
    </${Section}>

    <${Section} title="Buttons" subtitle="Rest, hover, pressed, keyboard focus, disabled and loading.">
      <${Card}>
        <div class="state-grid">
          <span></span>${STATES.map((s) => html`<span class="state-grid__h" key=${s}>${s[0].toUpperCase() + s.slice(1)}</span>`)}
          ${['primary', 'secondary', 'ghost', 'danger', 'glass'].map((v) => html`
            <span class="state-grid__h is-row">${v[0].toUpperCase() + v.slice(1)}</span>
            ${STATES.map((s) => html`<div key=${v + s}><${Button} variant=${v} class=${st(s)} disabled=${s === 'disabled'} loading=${s === 'loading'}
              onClick=${() => toast(`${v} button`)}>${v === 'danger' ? 'Delete' : 'Approve'}</${Button}></div>`)}`)}
        </div>
        <${Stack} row wrap gap=${3} style=${{ marginTop: 'var(--s-5)' }} align="center">
          <${Button} size="sm" variant="primary" onClick=${() => toast('Small')}>Small</${Button}>
          <${Button} variant="primary" icon="send" onClick=${() => toast('Medium')}>With an icon</${Button}>
          <${Button} size="lg" variant="primary" iconRight="chevron-right" onClick=${() => toast('Large')}>Large</${Button}>
          ${['mint', 'peach', 'lavender', 'rose', 'butter'].map((t) => html`<${Button} key=${t} variant="primary" tone=${t} onClick=${() => toast(t + ' button')}>${t[0].toUpperCase() + t.slice(1)}</${Button}>`)}
        </${Stack}>
        <${Stack} row wrap gap=${2} style=${{ marginTop: 'var(--s-4)' }} align="center">
          ${['ghost', 'secondary', 'primary', 'glass'].map((v) => html`<${IconButton} key=${v} icon="bell" label=${v + ' icon button'} variant=${v} badge=${v === 'ghost' ? 3 : undefined} onClick=${() => toast(v + ' icon button')} />`)}
          <${IconButton} icon="heart" label="Hovered" class="st-hover" onClick=${() => toast('Hovered')} />
          <${IconButton} icon="star" label="Focused" class="st-focus" onClick=${() => toast('Focused')} />
          <${IconButton} icon="eye" label="Active" active onClick=${() => toast('Active')} />
          <${IconButton} icon="trash-2" label="Disabled" disabled />
          <${IconButton} icon="plus" label="Small" size="sm" variant="secondary" onClick=${() => toast('Small')} />
          <${IconButton} icon="plus" label="Large" size="lg" variant="primary" onClick=${() => toast('Large')} />
        </${Stack}>
      </${Card}>
    </${Section}>

    <${Grid} min=${320} cols=${2}>
      <${Card} title="Segmented and switches">
        <${Stack} gap=${4}>
          <${Segmented} label="Range" value=${seg} onChange=${setSeg} options=${[{ value: '7d', label: '7 days' }, { value: '30d', label: '30 days' }, { value: 'q', label: 'Quarter' }]} />
          <${Segmented} size="sm" full label="Inbox" value=${seg} onChange=${setSeg} options=${[{ value: '7d', label: 'Open', count: 7 }, { value: '30d', label: 'Mine', count: 3 }, { value: 'q', label: 'All' }]} />
          <${Toggle} checked=${tog} onChange=${setTog} label="Pause automation" hint="People on the team answer by hand." />
          <${Toggle} checked=${!tog} onChange=${(v) => setTog(!v)} label="Off until you switch it on" />
          <${Toggle} checked disabled label="Locked on by an admin" />
          <${Checkbox} checked=${chk} onChange=${setChk} label="Email me a weekly summary" hint="Every Monday at 8 AM." />
          <${Radio} value=${rad} onChange=${setRad} options=${[{ value: 'daily', label: 'Every day' }, { value: 'weekly', label: 'Every week' }]} />
        </${Stack}>
      </${Card}>
      <${Card} title="Fields">
        <${Stack} gap=${4}>
          <${Field} label="Name" hint="As it shows on ActBlue."><${Input} value=${txt} onInput=${setTxt} clearable icon="user" /></${Field}>
          <${Field} label="Focused"><${Input} class="st-focus-within" value="Typing here" onInput=${() => {}} /></${Field}>
          <${Field} label="Amount" error="Type how much you want to raise."><${Input} value="" prefix="$" onInput=${() => {}} placeholder="20,000" /></${Field}>
          <${Field} label="Disabled" optional><${Input} value="Read only" disabled /></${Field}>
          <${Field} label="Assigned to"><${Select} value=${sel} onChange=${setSel} options=${[{ value: 'ryan', label: 'Ryan Rosario' }, { value: 'ben', label: 'Ben Gingold' }]} /></${Field}>
          <${SearchInput} value=${search} onInput=${setSearch} placeholder="Search donors" />
          <${Field} label="Note"><${Textarea} value="Wants to knock doors with her sister." rows=${2} maxLength=${200} onInput=${() => {}} /></${Field}>
        </${Stack}>
      </${Card}>
    </${Grid}>

    <${Grid} min=${320} cols=${2}>
      <${Card} title="Chips, badges and tags">
        <${Stack} gap=${4}>
          <${Stack} row wrap gap=${2}>
            ${['Volunteer', 'Donor', 'Event'].map((c) => html`<${Chip} key=${c} selected=${chips.includes(c)} onClick=${() => setChips((l) => (l.includes(c) ? l.filter((x) => x !== c) : [...l, c]))} count=${c === 'Donor' ? 42 : undefined}>${c}</${Chip}>`)}
            <${Chip} icon="filter" class="st-hover" onClick=${() => toast('Hovered chip')}>Hovered</${Chip}>
            <${Chip} class="st-focus" onClick=${() => toast('Focused chip')}>Focused</${Chip}>
            <${Chip} disabled>Disabled</${Chip}>
            <${Chip} selected onRemove=${() => toast('Removed')}>Ref code: ig_bio</${Chip}>
          </${Stack}>
          <${Stack} row wrap gap=${2}>${TONES.map((t) => html`<${Badge} key=${t} tone=${t}>${t}</${Badge}>`)}<${Badge} tone="peach" dot>3 unread</${Badge}></${Stack}>
          <${Stack} row wrap gap=${2}>${TONES.map((t) => html`<${Tag} key=${t} tone=${t} onRemove=${t === 'mint' ? () => toast('Tag removed') : undefined}>${t}</${Tag}>`)}</${Stack}>
          <${Stack} row wrap gap=${3} align="center">
            ${['Ryan Rosario', 'Ben Gingold', 'Maya Chen', 'Jane Doe'].map((n, i) => html`<${Avatar} key=${n} name=${n} size=${[28, 36, 44, 56][i]} presence=${i === 1 ? 'online' : i === 2 ? 'away' : undefined} />`)}
            <${AvatarStack} people=${[{ name: 'Ryan Rosario' }, { name: 'Ben Gingold' }, { name: 'Maya Chen' }, { name: 'Jane Doe' }, { name: 'Priya Nair' }, { name: 'Tom Becker' }]} max=${4} />
            <${Dot} tone="mint" /><${Dot} tone="rose" /><${Kbd}>Esc</${Kbd}><${Spinner} />
          </${Stack}>
        </${Stack}>
      </${Card}>
      <${Card} title="Menu, sheet and confirm">
        <${Stack} row wrap gap=${3}>
          <${Menu} items=${[
            { label: 'Copy link', icon: 'copy', onClick: () => toast('Link copied') },
            { label: 'Download CSV', icon: 'download', onClick: () => toast('Download started') },
            { label: 'Show in Fundraising', icon: 'hand-coins', checked: true, onClick: () => toast('Shown') },
            'divider',
            { label: 'Archive', icon: 'trash-2', danger: true, onClick: () => toast('Archived') },
            { label: 'Disabled item', icon: 'lock', disabled: true },
          ]} trigger=${html`<${Button} variant="secondary" iconRight="chevron-down">Open a menu</${Button}>`} />
          <${Button} variant="primary" onClick=${() => setSheet(true)}>Open a sheet</${Button}>
          <${Button} variant="danger" onClick=${async () => toast((await confirm({ title: 'Delete this draft?', body: 'The broadcast draft goes away for everyone.', confirmLabel: 'Delete', danger: true })) ? 'Deleted' : 'Kept the draft')}>Confirm</${Button}>
          <${Button} variant="ghost" onClick=${() => toast('Saved', { tone: 'good' })}>Toast</${Button}>
          <${Button} variant="ghost" onClick=${() => toast('ActBlue did not answer. Trying again in a minute.', { tone: 'bad' })}>Error toast</${Button}>
        </${Stack}>
        <div style=${{ marginTop: 'var(--s-5)' }}>
          <${Banner} tone="warn" title="Instagram needs you to sign in again" action=${html`<${Button} size="sm" variant="primary" onClick=${() => toast('Opening Instagram sign in')}>Sign in</${Button}>`}>Messages stop syncing on Monday.</${Banner}>
        </div>
      </${Card}>
    </${Grid}>

    <${Section} title="Banners and callouts">
      <${Stack} gap=${3}>
        ${['info', 'good', 'warn', 'bad'].map((t) => html`<${Banner} key=${t} tone=${t} title=${{ info: 'ActBlue syncs every five minutes', good: 'The broadcast went out to 2,140 people', warn: 'You can reply to Maria for 2 more hours', bad: 'The Facebook page is disconnected' }[t]}
          onClose=${() => toast('Dismissed')}>${{ info: 'The last sync was at 8:35 AM.', good: '312 opened it in the first hour.', warn: 'After that, Meta only lets her start the chat.', bad: 'Messenger replies are paused until someone reconnects it.' }[t]}</${Banner}>`)}
        <${Callout} tone="lavender" icon="sparkles" title="Tip">Flows answer the same question the same way every time, so the team can focus on real conversations.</${Callout}>
      </${Stack}>
    </${Section}>

    <${Section} title="Cards and numbers">
      <${Grid} min=${220} cols=${4}>
        <${Stat} icon="users" tone="mint" label="Donors this month" value="1,284" delta=${0.09} trend=${[3, 4, 3, 5, 4, 6, 5, 7]} />
        <${Stat} icon="gift" tone="peach" label="Average gift" value="$37.54" delta=${-0.03} trend=${[5, 4, 5, 4, 4, 3, 4, 3]} />
        <${Stat} filled tone="lavender" icon="zap" label="Handled automatically" value="86%" delta=${0.04} onClick=${() => toast('Opens Automations')} />
        <${Stat} loading icon="landmark" tone="sage" label="Money in the bank" value="" />
      </${Grid}>
      <${Grid} min=${220} cols=${4}>
        <${Card} title="Plain card" subtitle="White on the room's wall.">Content sits on solid surfaces so numbers stay easy to read.</${Card}>
        <${Card} tone="rose" title="Key card" subtitle="The room's tone as a fill.">One per page, the thing that matters most.</${Card}>
        <${Card} glass title="Glass card" subtitle="Only for floating controls.">Used sparingly, never behind numbers.</${Card}>
        <${Card} title="Tappable card" subtitle="Lifts a little on hover." icon="calendar-days" iconTone="rose" onClick=${() => toast('Card tapped')}>Goes somewhere when tapped.</${Card}>
      </${Grid}>
    </${Section}>

    <${Grid} min=${320} cols=${2}>
      <${Card} title="List rows">
        <${List}>
          <${ListRow} title="Resting row" subtitle="With a subtitle" leading=${html`<span class="hq-tile" data-tone="sky"><${Icon} name="house" size=${18} /></span>`} chevron onClick=${() => toast('Row')} />
          <${ListRow} class="st-hover" title="Hovered row" subtitle="Soft fill under it" leading=${html`<span class="hq-tile" data-tone="mint"><${Icon} name="hand-coins" size=${18} /></span>`} chevron onClick=${() => toast('Row')} />
          <${ListRow} selected title="Selected row" subtitle="The room's soft fill" leading=${html`<span class="hq-tile" data-tone="peach"><${Icon} name="messages-square" size=${18} /></span>`} onClick=${() => toast('Row')} />
          <${ListRow} unread title="Unread row" subtitle="A dot and a heavier title" value="2 min" leading=${html`<${Avatar} name="Maria Lopez" />`} onClick=${() => toast('Row')} />
          <${ListRow} title="With a switch" leading=${html`<span class="hq-tile" data-tone="lavender"><${Icon} name="workflow" size=${18} /></span>`} trailing=${html`<${Toggle} checked=${tog} onChange=${setTog} aria-label="Flow on" />`} />
        </${List}>
      </${Card}>
      <${Card} title="Progress">
        <${Stack} gap=${5}>
          <${Progress} value=${86} tone="peach" label="Handled by automation" />
          <${Progress} value=${42} tone="lavender" label="Volunteer shifts filled" />
          <${GoalBar} value=${4821000} goal=${7500000} label="End of quarter goal" tone="mint" format=${money} markers=${[{ value: 5600000, label: 'Today\'s target' }]} />
          <${Stack} row gap=${5} wrap align="center">
            ${['sky', 'mint', 'rose'].map((t, i) => html`<${ProgressRing} key=${t} value=${[64, 86, 30][i]} size=${88} tone=${t}><strong class="hq-num">${[64, 86, 30][i]}%</strong></${ProgressRing}>`)}
          </${Stack}>
        </${Stack}>
      </${Card}>
    </${Grid}>

    <${Section} title="Table">
      <${Card}>
        <${Table} rowKey="id" onRowClick=${(r) => toast(r.name)} rows=${[
          { id: 1, name: 'Priya N.', amount: 2500, ref: 'dm_donate', kind: 'One-time' },
          { id: 2, name: 'Marcus T.', amount: 1000, ref: 'ig_bio', kind: 'Monthly' },
          { id: 3, name: 'Elena R.', amount: 10000, ref: 'email_dec12', kind: 'One-time' },
        ]} columns=${[{ key: 'name', label: 'Donor', sortable: true }, { key: 'kind', label: 'Type' }, { key: 'ref', label: 'Ref code' }, { key: 'amount', label: 'Amount', num: true, sortable: true, render: (r) => money(r.amount) }]}
          sort=${{ key: 'amount', dir: 'desc' }} onSort=${(s) => toast(`Sorted by ${s.key}, ${s.dir === 'asc' ? 'smallest first' : 'largest first'}`)} />
        <div style=${{ marginTop: 'var(--s-4)' }}><${Table} loading columns=${[{ key: 'a', label: 'Loading' }, { key: 'b', label: 'Amount', num: true }]} rows=${[]} /></div>
      </${Card}>
    </${Section}>

    <${Grid} min=${320} cols=${2}>
      <${Card} title="Empty state and skeleton">
        <${EmptyState} icon="inbox" title="No messages yet" action=${html`<${Button} variant="primary" onClick=${() => toast('Opening Instagram connection')}>Connect Instagram</${Button}>`}>
          When people message the campaign on Instagram or Facebook, they show up here.</${EmptyState}>
        <${Stack} gap=${3}><${Stack} row gap=${3} align="center"><${Skeleton} h=${44} w=${44} round /><div style=${{ flex: 1 }}><${Skeleton} lines=${2} /></div></${Stack}><${Skeleton} h=${120} /></${Stack}>
      </${Card}>
      <${Card} title="A flow preview" subtitle="What Maria sees when she comments VOLUNTEER.">
        <div class="phone-stage" data-tone="peach">
          <${PhoneFrame} app="instagram" title="Jane Doe" subtitle="janedoeforsenate" avatar="Jane Doe">
            <${ChatBubble} side="in" text="VOLUNTEER" time="8:14" />
            <${ChatBubble} side="out" by="flow" text="Hi Maria! Which of these sounds most like you?" quickReplies=${['Knock doors', 'Make calls']} onQuickReply=${(q) => toast(q)} />
            <${ChatBubble} side="in" text="Knock doors" />
            <${ChatBubble} side="out" by="flow" card=${{ icon: 'heart', title: 'Chip in $10', body: 'Prints 200 door hangers.', button: { label: 'Chip in $10', onClick: () => toast('Opens ActBlue') } }} />
            <${ChatBubble} side="out" by="agent" text="See you Saturday!" author="Ryan" />
          </${PhoneFrame}>
        </div>
      </${Card}>
    </${Grid}>

    <${Section} title="Icons" subtitle="Lucide line icons, ISC licence.">
      <${Card}><div class="icon-grid">${iconNames.map((n) => html`<span key=${n} class="icon-cell" title=${n}><${Icon} name=${n} size=${22} /><span>${n}</span></span>`)}</div></${Card}>
    </${Section}>

    <${Sheet} open=${sheet} onClose=${() => setSheet(false)} title="Name the new ref code" subtitle="It is added to the end of your ActBlue link."
      footer=${html`<${Button} variant="secondary" onClick=${() => setSheet(false)}>Cancel</${Button}><${Button} variant="primary" onClick=${() => { setSheet(false); toast(`Ref code ${area || 'new_link'} made`, { tone: 'good' }); }}>Make link</${Button}>`}>
      <${Field} label="Ref code" hint="Short, lowercase, no spaces."><${Input} value=${area} onInput=${setArea} placeholder="door_qr_west" /></${Field}>
      <${KeyValue} cols=${2} items=${[{ label: 'Link', value: 'secure.actblue.com/donate/janedoe' }, { label: 'Made by', value: 'Ryan Rosario' }]} />
    </${Sheet}>
  </${Page}>`;
}
