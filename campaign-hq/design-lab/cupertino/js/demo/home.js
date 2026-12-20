// Home: where the campaign stands today.
import { html, useState, useMemo } from '/js/lib/html.js';
import {
  Page, Card, Stat, Button, Segmented, ProgressRing, GoalBar, Table, Avatar, AvatarStack, Badge, Icon, IconTile,
  Sheet, Field, Input, Chip, KeyValue, EmptyState, toast, usePhone, List, ListRow, Banner,
} from '/js/ui/index.js';
import { LineChart, BarChart, Donut, Sparkline } from '/js/lib/charts.js';
import { money, moneyExact, relTime, date as fmtDate, dateLong } from '/js/lib/format.js';
import { DAILY, GOAL, PACE, REF_CODES, GIVE_TYPES, DONATIONS, NEEDS, EVENTS, NOW, CONVERSATIONS } from './data.js';

const usd = (v) => (v >= 1000 ? '$' + (v / 1000).toFixed(v % 1000 === 0 ? 0 : 1).replace(/\.0$/, '') + 'K' : '$' + Math.round(v));
const usdFull = (v) => '$' + Math.round(v).toLocaleString('en-US');

function RaisedChart() {
  const [range, setRange] = useState('30');
  const points = useMemo(() => (range === '7' ? DAILY.slice(-7) : range === '30' ? DAILY.slice(-30) : DAILY), [range]);
  const total = points.reduce((a, p) => a + p.y, 0);
  const above = points.filter((p) => p.y >= PACE).length;
  const label = range === '7' ? 'the last 7 days' : range === '30' ? 'the last 30 days' : 'this quarter';
  return html`<${Card} class="hq-home-chart" title="Raised per day"
    subtitle=${`${usdFull(total)} in ${label}. ${above} of ${points.length} days beat the pace you need.`}
    action=${html`<${Segmented} size="sm" label="Time range" value=${range} onChange=${setRange}
      options=${[{ value: '7', label: '7 days' }, { value: '30', label: '30 days' }, { value: 'q', label: 'Quarter' }]} />`}>
    <${LineChart} label=${`Raised per day for ${label}`} height=${250}
      series=${[{ name: 'Raised', tone: 'sky', points }]} goal=${{ value: PACE, label: 'Daily pace needed' }}
      yFormat=${usd} tipFormat=${usdFull} xFormat=${(x) => fmtDate(x)} />
    <div class="hq-home-chart-key">
      <span><i class="hq-key-area"></i>Raised each day</span>
      <span><i class="hq-key-goal"></i>Pace needed to reach the goal: ${usdFull(PACE)} a day</span>
    </div>
  </${Card}>`;
}

function NeedsYou() {
  const [items, setItems] = useState(NEEDS);
  const [leaving, setLeaving] = useState(null);
  const [look, setLook] = useState(null);
  const approve = (n) => {
    setLook(null);
    setLeaving(n.id);
    setTimeout(() => { setItems((xs) => xs.filter((x) => x.id !== n.id)); setLeaving(null); }, 240);
    toast(n.done, { tone: 'good', action: { label: 'Undo', onClick: () => setItems((xs) => NEEDS.filter((x) => x.id === n.id || xs.some((y) => y.id === x.id))) } });
  };
  return html`<${Card} class="hq-home-needs" title="Needs you" subtitle=${items.length ? `${items.length} ${items.length === 1 ? 'thing' : 'things'} waiting for your OK` : 'Nothing is waiting'} flush>
    ${items.length === 0 ? html`<${EmptyState} icon="circle-check" tone="mint" title="You are all caught up">New requests from the team show up here.</${EmptyState}>`
      : html`<div class="hq-needs">
        ${items.map((n) => html`<div key=${n.id} class=${'hq-need' + (leaving === n.id ? ' is-leaving' : '')}>
          <${IconTile} icon=${n.icon} tone=${n.tone} size=${36} />
          <div class="hq-need-main">
            <div class="hq-need-title">${n.title}</div>
            <div class="hq-need-sub">${n.sub}</div>
            <div class="hq-need-actions">
              <${Button} size="sm" variant="primary" onClick=${() => approve(n)}>Approve</${Button}>
              <${Button} size="sm" variant="ghost" onClick=${() => setLook(n)}>Look closer</${Button}>
            </div>
          </div>
        </div>`)}
      </div>`}
    <${Sheet} open=${!!look} onClose=${() => setLook(null)} title=${look ? look.title : ''} subtitle=${look ? look.sub : ''} size="md"
      footer=${look && html`<${Button} onClick=${() => { setLook(null); toast('Saved for later. It stays in Needs you.', { tone: 'info' }); }}>Not now</${Button}>
        <${Button} variant="primary" onClick=${() => approve(look)}>Approve</${Button}>`}>
      ${look && html`<p class="hq-sheet-text">${look.detail}</p>
        ${look.preview && html`<div class="hq-preview"><div class="hq-preview-label">What people will see</div><div class="hq-preview-bubble">${look.preview}</div></div>`}`}
    </${Sheet}>
  </${Card}>`;
}

function Today() {
  const [open, setOpen] = useState(null);
  return html`<${Card} class="hq-home-today" title="Today" subtitle=${dateLong('2026-12-20')} flush
    action=${html`<${Button} size="sm" variant="ghost" href="/schedule">Schedule</${Button}>`}>
    <div class="hq-events">
      ${EVENTS.map((e) => html`<button key=${e.id} type="button" class="hq-event" onClick=${() => setOpen(e)}>
        <span class="hq-event-time"><strong>${e.time}</strong><span>${e.length}</span></span>
        <span class="hq-event-bar" aria-hidden="true"></span>
        <span class="hq-event-main"><strong>${e.title}</strong><span>${e.place}</span></span>
        <${Icon} name="chevron-right" size=${17} class="hq-row-chev" />
      </button>`)}
    </div>
    <${Sheet} open=${!!open} onClose=${() => setOpen(null)} title=${open ? open.title : ''} subtitle=${open ? `Today at ${open.time}, ${open.length}` : ''} size="sm"
      footer=${open && html`<${Button} variant="primary" icon="map-pin" onClick=${() => { toast(`Directions to ${open.place} sent to your phone.`); setOpen(null); }}>Send directions to my phone</${Button}>`}>
      ${open && html`<${List}>
        <${ListRow} icon="map-pin" tone="rose" title=${open.place} subtitle="Where" />
        <${ListRow} icon="clock" tone="rose" title=${`${open.time}, ${open.length}`} subtitle="When" />
        <${ListRow} icon="file-text" tone="slate" title=${open.note} subtitle="Notes from the team" class="hq-row-wrap" />
      </${List}>`}
    </${Sheet}>
  </${Card}>`;
}

function Donations({ filter, setFilter }) {
  const phone = usePhone();
  const [open, setOpen] = useState(null);
  const rows = filter ? DONATIONS.filter((d) => (d.ref || 'No ref code') === filter) : DONATIONS;
  const typeBadge = (d) => html`<${Badge} tone=${d.type === 'Monthly' ? 'mint' : 'slate'}>${d.type}</${Badge}>`;
  const refText = (d) => (d.ref ? html`<span class="hq-ref">${d.ref}</span>` : html`<span class="hq-cell-dim">No ref code</span>`);
  return html`<${Card} class="hq-home-donations" title="Latest donations" subtitle=${filter ? `Showing gifts from ${filter}` : 'Updated a moment ago from ActBlue'}
    action=${filter ? html`<${Chip} selected onClick=${() => setFilter(null)} onRemove=${() => setFilter(null)}>${filter}</${Chip}>`
      : html`<${Button} size="sm" variant="ghost" href="/fundraising">See all</${Button}>`}>
    ${rows.length === 0 ? html`<${EmptyState} icon="receipt" title="No gifts from this link today">Gifts from ${filter} will show up here as they come in.</${EmptyState}>`
      : phone ? html`<${List}>${rows.map((d) => html`<${ListRow} key=${d.id}
          leading=${html`<${Avatar} name=${d.name} size=${36} />`} title=${d.name}
          subtitle=${`${d.type}, ${d.ref || 'no ref code'}, ${relTime(d.at, NOW)}`} value=${html`<strong class="hq-amount">${money(d.amount)}</strong>`}
          onClick=${() => setOpen(d)} />`)}</${List}>`
      : html`<${Table} rows=${rows} onRowClick=${setOpen} columns=${[
          { key: 'name', label: 'Donor', render: (d) => html`<span class="hq-donor"><${Avatar} name=${d.name} size=${30} /><span class="hq-cell-strong">${d.name}</span></span>` },
          { key: 'amount', label: 'Amount', num: true, render: (d) => html`<span class="hq-cell-strong">${money(d.amount)}</span>` },
          { key: 'type', label: 'Type', render: typeBadge },
          { key: 'ref', label: 'Ref code', render: refText },
          { key: 'at', label: 'When', num: true, render: (d) => html`<span class="hq-cell-dim">${relTime(d.at, NOW)}</span>` },
        ]} />`}
    <${Sheet} open=${!!open} onClose=${() => setOpen(null)} size="sm" title=${open ? `${moneyExact(open.amount)} from ${open.name}` : ''}
      subtitle=${open ? `${open.type} gift, ${relTime(open.at, NOW)}` : ''}
      footer=${open && html`<${Button} icon="mail" onClick=${() => { toast(`A thank-you note to ${open.name} is waiting in Approvals.`); setOpen(null); }}>Draft a thank-you</${Button}>`}>
      ${open && html`<${KeyValue} cols=${2} items=${[
        { label: 'Amount', value: moneyExact(open.amount) }, { label: 'Type', value: open.type },
        { label: 'Ref code', value: open.ref || 'None' }, { label: 'ZIP code', value: open.zip },
        { label: 'Email', value: open.email }, { label: 'Received', value: relTime(open.at, NOW) },
      ]} />`}
    </${Sheet}>
  </${Card}>`;
}

function GoalCard({ goals }) {
  const f = GOAL.raised / GOAL.goal;
  return html`<${Card} class="hq-home-goal" title=${GOAL.name} subtitle=${`${GOAL.daysLeft} days left, ends December 31`}>
    <div class="hq-goal">
      <${ProgressRing} value=${GOAL.raised} max=${GOAL.goal} size=${132} tone="mint" label=${`${Math.round(f * 100)} percent of the goal`}>
        <span class="hq-goal-ring"><strong>${Math.round(f * 100)}%</strong><span>of goal</span></span>
      </${ProgressRing}>
      <dl class="hq-goal-facts">
        <div><dt>Raised</dt><dd>${money(GOAL.raised)}</dd></div>
        <div><dt>Goal</dt><dd>${money(GOAL.goal)}</dd></div>
        <div><dt>To stay on pace</dt><dd>${usdFull(PACE)} a day</dd></div>
      </dl>
    </div>
    ${goals.length > 0 && html`<div class="hq-goal-more">${goals.map((g) => html`<${GoalBar} key=${g.name} label=${g.name} value=${0} goal=${g.amount} tone="mint"
      markers=${[]} />`)}<p class="hq-goal-note">${goals.length === 1 ? 'Your new goal starts counting today.' : 'Your new goals start counting today.'}</p></div>`}
  </${Card}>`;
}

function InboxSummary() {
  const open = CONVERSATIONS.filter((c) => c.open);
  return html`<${Card} class="hq-home-inbox" title="Inbox" subtitle="Instagram and Facebook messages"
    action=${html`<${Button} size="sm" variant="ghost" href="/inbox">Open</${Button}>`}>
    <div class="hq-inboxsum">
      <div class="hq-inboxsum-row">
        <${AvatarStack} people=${open.map((c) => ({ name: c.name }))} max=${4} size=${32} />
        <div><strong class="hq-big">${open.length}</strong><span>open conversations</span></div>
      </div>
      <div class="hq-inboxsum-row">
        <${ProgressRing} value=${86} max=${100} size=${52} tone="lavender" label="86 percent handled by automation"><span class="hq-mini-pct">86%</span></${ProgressRing}>
        <div><span>Automation handled</span><strong>86% of messages this week</strong></div>
      </div>
    </div>
  </${Card}>`;
}

function GoalSheet({ open, onClose, onSave }) {
  const [name, setName] = useState('');
  const [amount, setAmount] = useState('');
  const [end, setEnd] = useState('2027-03-31');
  const [err, setErr] = useState({});
  const [saving, setSaving] = useState(false);
  const save = () => {
    const e = {};
    if (!name.trim()) e.name = 'Give the goal a name, like "Spring kickoff".';
    const n = Number(String(amount).replace(/[^0-9.]/g, ''));
    if (!n) e.amount = 'Enter how much you want to raise.';
    if (!end) e.end = 'Pick the day the goal ends.';
    setErr(e);
    if (Object.keys(e).length) return;
    setSaving(true);
    setTimeout(() => {
      setSaving(false);
      onSave({ name: name.trim(), amount: Math.round(n * 100), end });
      toast(`Goal saved: ${name.trim()}`, { tone: 'good' });
      setName(''); setAmount(''); setErr({});
    }, 500);
  };
  return html`<${Sheet} open=${open} onClose=${onClose} title="Add a goal" subtitle="Everyone on the team sees goals on Home." size="sm"
    footer=${html`<${Button} onClick=${onClose}>Cancel</${Button}><${Button} variant="primary" loading=${saving} onClick=${save}>Save goal</${Button}>`}>
    <${Field} label="Name" error=${err.name}><${Input} value=${name} onInput=${setName} placeholder="Spring kickoff" autofocus onEnter=${save} /></${Field}>
    <${Field} label="Amount" error=${err.amount} hint="The total you want to raise."><${Input} value=${amount} onInput=${setAmount} prefix="$" placeholder="25,000" inputmode="decimal" onEnter=${save} /></${Field}>
    <${Field} label="End date" error=${err.end}><${Input} type="date" value=${end} onInput=${setEnd} /></${Field}>
  </${Sheet}>`;
}

export function Home() {
  const [sheet, setSheet] = useState(false);
  const [goals, setGoals] = useState([]);
  const [filter, setFilter] = useState(null);
  const dec = DAILY.filter((d) => d.x >= '2026-12-01').map((d) => d.y);
  const cumulative = dec.reduce((a, v) => (a.push((a[a.length - 1] || 0) + v), a), []);
  const pickRef = (d) => {
    setFilter(d.label);
    toast(`Showing gifts from ${d.label} in Latest donations`, { tone: 'info', icon: 'filter' });
    requestAnimationFrame(() => document.querySelector('.hq-home-donations')?.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'center' }));
  };
  return html`<${Page} title="Good morning, Jane" subtitle="Here is where the campaign stands today."
    actions=${html`<${Button} variant="primary" size="sm" icon="plus" onClick=${() => setSheet(true)}>Add a goal</${Button}>`}>
    <div class="hq-home">
      <div class="hq-home-hero">
        <${Card} tone="sky" class="hq-key">
          <div class="hq-key-top">
            <span class="hq-key-label"><${Icon} name="hand-coins" size=${18} />Raised this month</span>
            <span class="hq-key-delta"><${Icon} name="arrow-up-right" size=${15} stroke=${2.6} />18% on last month</span>
          </div>
          <div class="hq-key-value">$48,210</div>
          <div class="hq-key-trend"><${Sparkline} values=${cumulative} fluid area height=${72} strokeTone="sky-ink" fillTone="sky-softer" /></div>
          <div class="hq-key-foot"><span>December 1</span><span>Today</span></div>
        </${Card}>
        <${GoalCard} goals=${goals} />
      </div>

      <div class="hq-home-stats">
        <${Stat} label="Donors this month" value="1,284" delta=${0.09} deltaLabel="on last month" icon="users" tone="sky" />
        <${Stat} label="Average gift" value="$37.54" delta=${-0.03} deltaLabel="on last month" icon="receipt" tone="peach" />
        <${Stat} label="Monthly recurring" value="$6,420" delta=${0.12} deltaLabel="on last month" icon="repeat" tone="mint" />
        <${Stat} label="Money in the bank" value="$112,300" sub="Across 2 accounts" icon="landmark" tone="sage" />
      </div>

      <div class="hq-home-row">
        <${RaisedChart} />
        <${NeedsYou} />
      </div>

      <div class="hq-home-row">
        <${Card} class="hq-home-refs" title="Where the money came from" subtitle="This month, by ref code. Tap one to see its gifts.">
          <${BarChart} data=${REF_CODES} yFormat=${money} onBar=${pickRef} />
        </${Card}>
        <${Today} />
      </div>

      <div class="hq-home-row">
        <${Donations} filter=${filter} setFilter=${setFilter} />
        <div class="hq-home-side">
          <${Card} title="How people give" subtitle="This month">
            <${Donut} data=${GIVE_TYPES} size=${132} thickness=${18} centerLabel="Total" centerValue="$48.2K" format=${money} />
          </${Card}>
          <${InboxSummary} />
        </div>
      </div>
    </div>
    <${GoalSheet} open=${sheet} onClose=${() => setSheet(false)} onSave=${(g) => { setGoals((x) => [...x, g]); setSheet(false); }} />
  </${Page}>`;
}
