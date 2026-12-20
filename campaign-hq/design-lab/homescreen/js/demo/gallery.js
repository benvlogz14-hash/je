// Kit gallery: every component with its states, the tones, the type scale and the radii.
import { html, useState } from '/js/lib/html.js';
import {
  Page, Section, Grid, Stack, Card, Stat, Banner, Callout, Button, IconButton, Segmented, Tabs, Toggle, Checkbox, Radio, Field,
  Input, SearchInput, Select, Textarea, MoneyInput, Chip, Menu, List, ListRow, Table, Badge, Tag, Avatar, AvatarStack, Dot,
  Progress, ProgressRing, GoalBar, Sheet, toast, confirm, prompt, PhoneFrame, ChatBubble, Icon, EmptyState, Skeleton, Kbd, TONES, cx,
} from '/js/ui/index.js';
import { ICONS } from '/js/lib/icons.js';
import { money } from '/js/lib/format.js';
import { AREAS, EXTRA } from './data.js';

const TYPE = [
  ['Large title', 'large-title', 700], ['Title 1', 'title1', 700], ['Title 2', 'title2', 650], ['Title 3', 'title3', 650],
  ['Headline', 'headline', 650], ['Body', 'body', 400], ['Callout', 'callout', 400], ['Subhead', 'subhead', 400],
  ['Footnote', 'footnote', 400], ['Caption', 'caption', 400],
];
const RADII = ['xs', 'sm', 'md', 'lg', 'xl', 'pill'];
const STATES = [['Rest', ''], ['Hover', 'demo-hover'], ['Pressed', 'demo-pressed'], ['Focus', 'demo-focus'], ['Disabled', 'disabled'], ['Loading', 'loading']];

function StateRow({ label, cls, children }) {
  return html`<div class="demo-state"><span class="demo-state__label">${label}</span><div class=${cx('demo-state__items', cls)}>${children}</div></div>`;
}

export function Gallery() {
  const [seg, setSeg] = useState('30');
  const [tab, setTab] = useState('a');
  const [tg, setTg] = useState(true);
  const [ck, setCk] = useState(true);
  const [rd, setRd] = useState('weekly');
  const [txt, setTxt] = useState('Jane Doe');
  const [q, setQ] = useState('');
  const [sel, setSel] = useState('ig');
  const [chips, setChips] = useState({ Volunteer: true, Donor: false, Event: false });
  const [sheet, setSheet] = useState(false);
  const [picked, setPicked] = useState(null);
  const [cents, setCents] = useState(2500);

  return html`<${Page} title="Kit gallery" subtitle="Every piece of the Home screen kit, with its states.">
    <${Section} title="App icons" subtitle="One pastel tile per area. Hover lifts it, a dot marks the open area, red badges count what is new.">
      <div class="demo-icons-row">
        ${[...AREAS, ...EXTRA].map((a) => html`<div class="hq-app is-static ${a.id === 'home' ? 'is-current' : ''}">
          <span class=${`hq-app__tile hq-tone-${a.tone}`}><${Icon} name=${a.icon} size=${26} stroke=${1.9} />${a.badge && html`<span class="hq-app__badge">${a.badge}</span>`}</span>
          <span class="hq-app__label">${a.short || a.label}</span><span class="hq-app__dot"></span></div>`)}
      </div>
    </${Section}>

    <${Section} title="Type scale" subtitle="Apple's text styles in the system font, with Inter where San Francisco is not available.">
      <${Card}>
        ${TYPE.map(([n, k, w]) => html`<div class="demo-type">
          <span class="demo-type__meta">${n}<br /><span class="demo-muted">var(--fs-${k})</span></span>
          <span style=${{ fontSize: `var(--fs-${k})`, lineHeight: `var(--lh-${k})`, fontWeight: w, letterSpacing: k === 'large-title' || k === 'title1' ? '-0.02em' : null }}>Raised $48,210 this month</span>
        </div>`)}
      </${Card}>
    </${Section}>

    <${Section} title="Radii" subtitle="Concentric: an inner corner is the outer radius minus the padding.">
      <div class="demo-radii">
        ${RADII.map((r) => html`<div class="demo-radius"><span style=${{ borderRadius: `var(--r-${r})` }}></span><span class="demo-muted">--r-${r}</span></div>`)}
        <div class="demo-radius"><span class="demo-nested"><span></span></span><span class="demo-muted">24 outer, 16 inner</span></div>
      </div>
    </${Section}>

    <${Section} title="Tones" subtitle="Softer wash, soft fill, solid mark and ink for text on the soft fill.">
      <div class="demo-tones">
        ${TONES.map((t) => html`<div class=${cx('demo-tone', `hq-tone-${t}`)}>
          <div class="demo-tone__sw"><span style="background: var(--t-softer)"></span><span style="background: var(--t-soft)"></span><span style="background: var(--t-solid)"></span><span style="background: var(--t-ink)"></span></div>
          <div class="demo-tone__name"><span class="demo-tone__chip">Aa</span>${t}</div>
        </div>`)}
      </div>
    </${Section}>

    <${Section} title="Buttons">
      <${Card}>
        ${STATES.map(([label, s]) => html`<${StateRow} label=${label} cls=${s.startsWith('demo') ? s : ''}>
          ${['primary', 'secondary', 'ghost', 'danger'].map((v) => html`<${Button} variant=${v} icon=${v === 'primary' ? 'send' : null}
            disabled=${s === 'disabled'} loading=${s === 'loading'} onClick=${() => toast(`${v} button pressed`, { tone: 'info' })}>${v === 'primary' ? 'Send' : v === 'danger' ? 'Delete' : v === 'ghost' ? 'Cancel' : 'Approve'}</${Button}>`)}
          <${Button} variant="secondary" tone="mint" disabled=${s === 'disabled'} loading=${s === 'loading'} onClick=${() => toast('Mint button pressed', { tone: 'info' })}>Mint</${Button}>
          <${Button} variant="secondary" tone="peach" disabled=${s === 'disabled'} onClick=${() => toast('Peach button pressed', { tone: 'info' })}>Peach</${Button}>
        </${StateRow}>`)}
        <${StateRow} label="Sizes">
          <${Button} size="sm" variant="primary" onClick=${() => toast('Small')}>Small</${Button}>
          <${Button} size="md" variant="primary" onClick=${() => toast('Medium')}>Medium</${Button}>
          <${Button} size="lg" variant="primary" onClick=${() => toast('Large')}>Large</${Button}>
          <${Button} size="lg" variant="secondary" icon="plus" onClick=${() => toast('Icon only')} aria-label="Add" />
        </${StateRow}>
        <${StateRow} label="Glass" cls="demo-glass-bg">
          <${Button} variant="glass" icon="sparkles" onClick=${() => toast('Glass button pressed', { tone: 'info' })}>On the navigation layer</${Button}>
          <${IconButton} variant="glass" icon="bell" label="Notifications" badge=${3} onClick=${() => toast('Bell pressed', { tone: 'info' })} />
        </${StateRow}>
      </${Card}>
    </${Section}>

    <${Section} title="Icon buttons">
      <${Card}>
        ${STATES.slice(0, 5).map(([label, s]) => html`<${StateRow} label=${label} cls=${s.startsWith('demo') ? s : ''}>
          ${['ghost', 'secondary', 'primary'].map((v) => html`<${IconButton} variant=${v} icon=${v === 'primary' ? 'plus' : 'pencil'} label=${v + ' icon button'} disabled=${s === 'disabled'} onClick=${() => toast('Icon button pressed', { tone: 'info' })} />`)}
          <${IconButton} icon="bell" label="Notifications" badge=${12} disabled=${s === 'disabled'} onClick=${() => toast('Bell pressed', { tone: 'info' })} />
          <${IconButton} icon="star" label="Starred" active disabled=${s === 'disabled'} onClick=${() => toast('Star pressed', { tone: 'info' })} />
        </${StateRow}>`)}
      </${Card}>
    </${Section}>

    <${Section} title="Choosing">
      <${Grid} min=${320}>
        <${Card} title="Segmented and tabs">
          <${Stack} gap=${16}>
            <${Segmented} value=${seg} onChange=${setSeg} options=${[{ value: '7', label: '7 days' }, { value: '30', label: '30 days' }, { value: 'q', label: 'Quarter' }]} />
            <${Segmented} size="sm" value=${seg} onChange=${setSeg} options=${[{ value: '7', label: 'Open', count: 7 }, { value: '30', label: 'Mine', count: 2 }, { value: 'q', label: 'All', count: 8 }]} />
            <${Tabs} value=${tab} onChange=${setTab} tabs=${[{ id: 'a', label: 'Overview' }, { id: 'b', label: 'Donors', count: 1284 }, { id: 'c', label: 'Ref codes' }]} />
          </${Stack}>
        </${Card}>
        <${Card} title="Switches and checks">
          <${Toggle} label="Pause automation" hint="Only the team replies" checked=${tg} onChange=${setTg} />
          <${Toggle} label="Off" checked=${false} onChange=${() => toast('Turned on', { tone: 'info' })} />
          <${Toggle} label="Disabled" checked=${true} disabled />
          <${Checkbox} label="Email me a daily summary" checked=${ck} onChange=${setCk} />
          <${Radio} value=${rd} onChange=${setRd} options=${[{ value: 'weekly', label: 'Weekly report' }, { value: 'monthly', label: 'Monthly report' }]} />
        </${Card}>
        <${Card} title="Chips">
          <${Stack} row wrap gap=${8}>
            ${Object.keys(chips).map((k) => html`<${Chip} selected=${chips[k]} onClick=${() => setChips({ ...chips, [k]: !chips[k] })} count=${k === 'Volunteer' ? 312 : k === 'Donor' ? 1284 : 18}>${k}</${Chip}>`)}
            <${Chip} icon="filter" onClick=${() => toast('Filters opened', { tone: 'info' })}>Filters</${Chip}>
            <${Chip} tone="mint" selected onRemove=${() => toast('Filter removed', { tone: 'info' })} onClick=${() => {}}>ig_bio</${Chip}>
            <${Chip} class="demo-hover-chip" onClick=${() => {}}>Hover</${Chip}>
          </${Stack}>
        </${Card}>
      </${Grid}>
    </${Section}>

    <${Section} title="Fields">
      <${Card}>
        <div class="demo-fields">
          <${Field} label="Name" hint="As it appears on the receipt."><${Input} value=${txt} onInput=${setTxt} clearable /></${Field}>
          <${Field} label="Focused"><${Input} class="demo-focus-input" value="Typing here" onInput=${() => {}} /></${Field}>
          <${Field} label="Email" error="Add an @ and a domain, like jane@example.com."><${Input} value="jane.example" onInput=${() => {}} icon="mail" /></${Field}>
          <${Field} label="Disabled"><${Input} value="Locked" disabled /></${Field}>
          <${Field} label="Search"><${SearchInput} value=${q} onInput=${setQ} placeholder="Search donors" /></${Field}>
          <${Field} label="Channel"><${Select} value=${sel} onChange=${setSel} options=${[{ value: 'ig', label: 'Instagram' }, { value: 'fb', label: 'Messenger' }]} /></${Field}>
          <${Field} label="Amount"><${MoneyInput} cents=${cents} onChange=${setCents} /></${Field}>
          <${Field} label="Note" optional><${Textarea} value="Prefers texts after 5 PM." rows=${2} onInput=${() => {}} /></${Field}>
        </div>
      </${Card}>
    </${Section}>

    <${Section} title="Badges, tags and people">
      <${Card}>
        <${StateRow} label="Badges"><${Badge}>3</${Badge}><${Badge}>99+</${Badge}>${['mint', 'sky', 'peach', 'lavender'].map((t) => html`<${Badge} tone=${t}>12</${Badge}>`)}<${Badge} dot /><${Badge} dot tone="good" /></${StateRow}>
        <${StateRow} label="Tags">${TONES.map((t) => html`<${Tag} tone=${t}>${t}</${Tag}>`)}<${Tag} tone="sky" onRemove=${() => toast('Tag removed', { tone: 'info' })}>Removable</${Tag}></${StateRow}>
        <${StateRow} label="Avatars">
          <${Avatar} name="Jane Doe" size=${48} presence="online" /><${Avatar} name="Ryan Rosario" size=${40} presence="away" /><${Avatar} name="Ben Gingold" size=${32} /><${Avatar} name="Maya Torres" size=${24} presence="offline" />
          <${AvatarStack} people=${[{ name: 'Ryan Rosario' }, { name: 'Ben Gingold' }, { name: 'Maya Torres' }, { name: 'Leo Chen' }, { name: 'Ana Ruiz' }]} max=${3} size=${32} />
          <${Dot} tone="mint" /><${Dot} tone="rose" /><${Kbd}>Esc</${Kbd}>
        </${StateRow}>
      </${Card}>
    </${Section}>

    <${Section} title="Widgets" subtitle="Small, medium and large, on one grid. Rows are 164 px.">
      <${Grid} widgets>
        <${Stat} size="s" label="Donors this month" icon="users" tone="sky" value="1,284" delta=${0.09} deltaLabel="on last month" onClick=${() => toast('Stat pressed', { tone: 'info' })} />
        <${Stat} size="s" label="Average gift" icon="gift" tone="peach" value="$37.54" delta=${-0.03} deltaLabel="on last month" />
        <${Stat} size="m" label="Monthly recurring" icon="repeat" tone="lavender" value="$6,420" delta=${0.12} trend=${[52, 53, 55, 56, 57, 59, 61, 62, 64]} />
        <${Stat} size="s" label="Loading" icon="landmark" tone="sage" loading />
        <${Card} size="s" title="Small card" icon="star" tone="butter"><p class="demo-muted">One job, a clear title.</p></${Card}>
        <${Card} size="m" title="Medium card" subtitle="With a footer" icon="flag" tone="rose"
          footer=${html`<${Button} size="sm" variant="secondary" onClick=${() => toast('Footer action', { tone: 'info' })}>Footer action</${Button}>`}>
          <p class="demo-muted">Cards are white and solid, so numbers stay readable.</p>
        </${Card}>
      </${Grid}>
    </${Section}>

    <${Section} title="Progress">
      <${Grid} min=${280}>
        <${Card} title="Progress bars">
          <${Stack} gap=${14}>
            <${Progress} value=${64} label="Quarter goal" tone="mint" />
            <${Progress} value=${30} label="Volunteer shifts filled" tone="sky" />
            <${Progress} value=${88} label="Budget used" tone="peach" />
          </${Stack}>
        </${Card}>
        <${Card} title="Rings">
          <${Stack} row gap=${16} align="center">
            <${ProgressRing} value=${64} size=${88} tone="mint"><strong>64%</strong></${ProgressRing}>
            <${ProgressRing} value=${86} size=${64} tone="lavender"><span class="demo-muted" style="font-size: 13px">86%</span></${ProgressRing}>
            <${ProgressRing} value=${20} size=${44} tone="rose" />
          </${Stack}>
        </${Card}>
        <${Card} title="Goal bar">
          <${GoalBar} value=${4821000} goal=${7500000} label="End of quarter goal" tone="mint" format=${money}
            markers=${[{ value: 2500000, label: 'Oct' }, { value: 5000000, label: 'Nov' }, { value: 7500000, label: 'Dec 31' }]} />
        </${Card}>
      </${Grid}>
    </${Section}>

    <${Section} title="Notices">
      <${Stack} gap=${10}>
        <${Banner} tone="info" icon="info" title="ActBlue is syncing" action=${html`<${Button} size="sm" variant="secondary" onClick=${() => toast('Synced', { tone: 'good' })}>Sync now</${Button}>`}>New donations show up within a minute.</${Banner}>
        <${Banner} tone="good" icon="circle-check" title="Thursday's broadcast is approved" onClose=${() => toast('Dismissed', { tone: 'info' })}>It goes out at 6:00 PM.</${Banner}>
        <${Banner} tone="warn" icon="triangle-alert" title="Two replies are close to the 24 hour limit">Answer them before 3:00 PM or Instagram will close the window.</${Banner}>
        <${Banner} tone="bad" icon="circle-alert" title="The Google Calendar link stopped working" action=${html`<${Button} size="sm" variant="danger" onClick=${() => toast('Reconnecting', { tone: 'info' })}>Reconnect</${Button}>`} />
        <${Callout} tone="lavender" icon="workflow" title="Sent automatically">Messages from flows are lavender and labelled, so the team can tell them apart.</${Callout}>
      </${Stack}>
    </${Section}>

    <${Section} title="Lists and tables">
      <${Grid} min=${340}>
        <${List}>
          <${ListRow} icon="bell" tone="rose" title="Notifications" value="On" chevron onClick=${() => toast('Notifications', { tone: 'info' })} />
          <${ListRow} icon="calendar-days" tone="sky" title="Google Calendar" subtitle="Connected as jane@example.com" chevron onClick=${() => toast('Calendar', { tone: 'info' })} />
          <${ListRow} leading=${html`<${Avatar} name="Marcus Bell" size=${40} />`} title="Marcus Bell" subtitle="Signed up! Can I bring my sister?" unread trailing=${html`<${Tag} tone="mint">Volunteer</${Tag}>`} onClick=${() => toast('Opened', { tone: 'info' })} />
          <${ListRow} icon="lock" tone="slate" title="Selected row" selected onClick=${() => {}} />
        </${List}>
        <${Card} title="Table">
          <${Table} rows=${[{ id: 1, code: 'ig_bio', gifts: 331, total: 1240000 }, { id: 2, code: 'email_dec12', gifts: 214, total: 985000 }, { id: 3, code: 'dm_donate', gifts: 260, total: 731000 }]}
            onRowClick=${(r) => toast(`${r.code} opened`, { tone: 'info' })}
            columns=${[{ key: 'code', label: 'Ref code', render: (r) => html`<span class="demo-ref">${r.code}</span>` }, { key: 'gifts', label: 'Gifts', num: true }, { key: 'total', label: 'Raised', num: true, render: (r) => money(r.total) }]} />
          <div style="margin-top: 12px"><${Table} loading columns=${[{ key: 'a', label: 'Loading' }, { key: 'b', label: '' }]} /></div>
        </${Card}>
      </${Grid}>
    </${Section}>

    <${Section} title="Overlays" subtitle="Sheets, menus and alerts are glass, like iOS.">
      <${Card}>
        <${Stack} row wrap gap=${10}>
          <${Button} variant="primary" onClick=${() => setSheet(true)}>Open a sheet</${Button}>
          <${Menu} label="More actions" items=${[{ label: 'Edit', icon: 'pencil', onClick: () => toast('Edit') }, { label: 'Duplicate', icon: 'copy', onClick: () => toast('Duplicated') }, { label: 'Show on Home', checked: true, onClick: () => toast('Hidden from Home', { tone: 'info' }) }, 'divider', { label: 'Delete', icon: 'trash-2', danger: true, onClick: () => toast('Deleted', { tone: 'bad' }) }]}
            trigger=${html`<${Button} variant="secondary" iconRight="chevron-down">Open a menu</${Button}>`} />
          <${Button} variant="secondary" onClick=${() => toast('Broadcast scheduled for 6:00 PM', { action: { label: 'Undo', onClick: () => toast('Broadcast cancelled', { tone: 'info' }) } })}>Toast with undo</${Button}>
          <${Button} variant="secondary" tone="peach" onClick=${() => toast('Two replies are close to the limit', { tone: 'warn' })}>Warning toast</${Button}>
          <${Button} variant="danger" onClick=${async () => { const ok = await confirm({ title: 'Delete this flow?', body: 'People who already got it keep their messages.', confirmLabel: 'Delete', danger: true }); toast(ok ? 'Flow deleted' : 'Kept the flow', { tone: ok ? 'bad' : 'info' }); }}>Confirm</${Button}>
          <${Button} variant="ghost" onClick=${async () => { const t = await prompt({ title: 'Rename the list', value: 'Ward 3 volunteers', confirmLabel: 'Rename' }); if (t) toast(`Renamed to ${t}`); }}>Prompt</${Button}>
        </${Stack}>
      </${Card}>
      <${Sheet} open=${sheet} onClose=${() => setSheet(false)} title="A sheet" subtitle="Centred on wide screens, from the bottom on phones." size="sm"
        footer=${html`<${Button} variant="secondary" onClick=${() => setSheet(false)}>Cancel</${Button}><${Button} variant="primary" onClick=${() => { setSheet(false); toast('Saved'); }}>Save</${Button}>`}>
        <${Field} label="Name"><${Input} value="Ward 3 canvass" onInput=${() => {}} /></${Field}>
      </${Sheet}>
    </${Section}>

    <${Section} title="Empty and loading">
      <${Grid} min=${300}>
        <${Card}><${EmptyState} icon="inbox" tone="peach" title="No messages yet" action=${html`<${Button} variant="primary" onClick=${() => toast('Instagram connect opened', { tone: 'info' })}>Connect Instagram</${Button}>`}>When people message the campaign, their conversations land here.</${EmptyState}></${Card}>
        <${Card} title="Loading"><${Skeleton} lines=${4} /><div style="height: 16px"></div><${Skeleton} h=${36} w=${36} round /></${Card}>
      </${Grid}>
    </${Section}>

    <${Section} title="Flow preview" subtitle="A PhoneFrame with chat bubbles. Messages sent by a flow are lavender and labelled.">
      <div class="demo-flow">
        <${PhoneFrame} app="instagram" title="Jane Doe for Senate" subtitle="Instagram">
          <${ChatBubble} side="in" text="VOLUNTEER" time="9:12 AM" />
          <${ChatBubble} side="out" by="flow" text="Thank you for raising your hand! Canvass Saturday or help from home?"
            quickReplies=${[{ label: 'Saturday', picked: picked === 'Saturday', onClick: () => setPicked('Saturday') }, { label: 'From home', picked: picked === 'From home', onClick: () => setPicked('From home') }]} />
          ${picked && html`<${ChatBubble} side="in" text=${picked} />`}
          ${picked && html`<${ChatBubble} side="out" by="flow" card=${{ title: 'Keep the doors open', text: 'Every $10 prints 40 door hangers.', tone: 'mint', icon: 'heart', button: { label: 'Chip in $10', onClick: () => toast('Opens ActBlue', { tone: 'info' }) } }} />`}
        </${PhoneFrame}>
        <div class="demo-flow__bubbles">
          <${ChatBubble} side="in" text="Hi! Is the forum tonight open to everyone?" time="9:20 AM" />
          <${ChatBubble} side="out" by="ai" text="Yes, everyone is welcome. Doors open at 5:30 PM at the Central Library." time="9:20 AM" />
          <${ChatBubble} side="out" by="broadcast" text="Tonight at 6: Jane takes your questions at the library." time="Thu 6:00 PM" />
          <${ChatBubble} side="out" by="agent" byName="Ryan" text="I will save you a seat up front, Sofia." time="9:24 AM" status="Seen" />
          <${ChatBubble} side="out" by="flow" text="Want a reminder an hour before?" buttons=${[{ label: 'Remind me', onClick: () => toast('Reminder set', { tone: 'info' }) }, { label: 'No thanks', onClick: () => toast('No reminder', { tone: 'info' }) }]} />
        </div>
      </div>
    </${Section}>

    <${Section} title="Icons" subtitle="Lucide line icons (ISC licence), stored as path data.">
      <div class="demo-iconbank">
        ${Object.keys(ICONS).map((n) => html`<span class="demo-iconbank__item" title=${n}><${Icon} name=${n} size=${22} /><span>${n}</span></span>`)}
      </div>
    </${Section}>
  </${Page}>`;
}
