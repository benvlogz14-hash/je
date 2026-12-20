// Small pages for the areas this design take does not design in full, so every dock icon opens something real.
import { html, useState } from '/js/lib/html.js';
import {
  Page, Grid, Card, Stat, Section, List, ListRow, Table, Toggle, Button, Avatar, Tag, Badge, GoalBar, confirm, toast, Icon,
} from '/js/ui/index.js';
import { money, num } from '/js/lib/format.js';
import { Donut, BarList } from './charts.js';
import { STATS, REFCODES, DONATIONS, TODAY_EVENTS, ONLINE, GOAL } from './data.js';

export function Fundraising() {
  const [tab, setTab] = useState('donations');
  const [sort, setSort] = useState({ key: 'amount', dir: 'desc' });
  const rows = [...DONATIONS].sort((a, b) => (sort.dir === 'asc' ? 1 : -1) * (sort.key === 'name' ? a.name.localeCompare(b.name) : a.amount - b.amount));
  return html`<${Page} title="Fundraising" subtitle="A live mirror of ActBlue." tabs=${[{ id: 'donations', label: 'Donations' }, { id: 'codes', label: 'Ref codes' }]}
    tab=${tab} onTab=${setTab} actions=${html`<${Button} variant="secondary" icon="download" onClick=${() => toast('Donations saved as a spreadsheet')}>Download</${Button}>`}>
    <${Grid} widgets>
      <${Stat} size="s" label="Raised this month" icon="hand-coins" tone="mint" value=${money(STATS.raised.value)} delta=${0.18} deltaLabel="on last month" />
      <${Stat} size="s" label="Donors" icon="users" tone="sky" value=${num(STATS.donors.value)} delta=${0.09} />
      <${Card} size="m" title=${GOAL.name} icon="target" tone="mint">
        <${GoalBar} value=${GOAL.raised} goal=${GOAL.goal} tone="mint" format=${money}
          markers=${[{ value: 2500000, label: 'Oct' }, { value: 5000000, label: 'Nov' }, { value: 7500000, label: 'Dec 31' }]} />
      </${Card}>
      <${Card} size="wide" title=${tab === 'donations' ? 'Latest donations' : 'Ref codes this month'}>
        ${tab === 'donations'
          ? html`<${Table} sort=${sort} onSort=${setSort} onRowClick=${(r) => toast(`${r.name} gave ${money(r.amount)}`, { tone: 'info' })} rows=${rows} columns=${[
              { key: 'name', label: 'Donor', sortable: true, render: (r) => html`<span class="demo-cell-person"><${Avatar} name=${r.name} size=${28} />${r.name}</span>` },
              { key: 'type', label: 'Type', render: (r) => r.monthly ? html`<${Tag} tone="lavender">Monthly</${Tag}>` : 'One-time' },
              { key: 'ref', label: 'Ref code', render: (r) => r.ref ? html`<span class="demo-ref">${r.ref}</span>` : html`<span class="demo-muted">None</span>` },
              { key: 'ago', label: 'When' },
              { key: 'amount', label: 'Amount', num: true, sortable: true, render: (r) => html`<strong>${money(r.amount)}</strong>` },
            ]} />`
          : html`<${BarList} data=${REFCODES} format=${money} />`}
      </${Card}>
    </${Grid}>
  </${Page}>`;
}

export function Finance() {
  const spend = [
    { label: 'Digital ads', value: 1840000, tone: 'sky' },
    { label: 'Printing and mail', value: 960000, tone: 'peach' },
    { label: 'Staff', value: 1500000, tone: 'sage' },
    { label: 'Events', value: 420000, tone: 'rose' },
  ];
  return html`<${Page} title="Finance" subtitle="Money in, money out and what is left.">
    <${Grid} widgets>
      <${Stat} size="s" label="Money in the bank" icon="landmark" tone="sage" value=${money(STATS.bank.value)} sub="Updated today at 8:00 AM" />
      <${Stat} size="s" label="Spent this month" icon="receipt" tone="peach" value=${money(4720000)} delta=${0.04} goodWhen="down" deltaLabel="on last month" />
      <${Card} size="m" title="Where it went" icon="chart-pie" tone="sage"><${Donut} data=${spend} format=${money} centerValue="$47.2K" centerLabel="this month" /></${Card}>
      <${Card} size="wide" title="Bills coming up">
        <${List} inset=${false}>
          <${ListRow} icon="printer" tone="peach" title="Door hangers, 20,000" subtitle="Due Dec 23" value="$2,480" onClick=${() => toast('Bill marked as paid')} chevron />
          <${ListRow} icon="megaphone" tone="sky" title="Instagram ads, week 51" subtitle="Charged Dec 27" value="$1,200" onClick=${() => toast('Opening the ad receipt', { tone: 'info' })} chevron />
        </${List}>
      </${Card}>
    </${Grid}>
  </${Page}>`;
}

export function Automations() {
  const [on, setOn] = useState({ volunteer: true, donate: true, parking: false, thanks: true });
  const flip = (k, label) => (v) => { setOn({ ...on, [k]: v }); toast(v ? `${label} is on` : `${label} is off`, { tone: v ? 'good' : 'info' }); };
  return html`<${Page} title="Automations" subtitle="Replies that go out on their own, around the clock.">
    <${Section} title="Comment and keyword replies">
      <${List}>
        <${ListRow} icon="hand-heart" tone="lavender" title="VOLUNTEER comment" subtitle="Sends the canvass sign-up. 312 people this month." trailing=${html`<${Toggle} checked=${on.volunteer} onChange=${flip('volunteer', 'VOLUNTEER reply')} />`} />
        <${ListRow} icon="hand-coins" tone="mint" title="DONATE keyword" subtitle="Sends the ActBlue link with dm_donate." trailing=${html`<${Toggle} checked=${on.donate} onChange=${flip('donate', 'DONATE reply')} />`} />
        <${ListRow} icon="car" tone="peach" title="Parking question" subtitle="New, waiting for your review." trailing=${html`<${Toggle} checked=${on.parking} onChange=${flip('parking', 'Parking reply')} />`} />
        <${ListRow} icon="heart" tone="rose" title="Thank new donors" subtitle="A thank-you DM within the hour." trailing=${html`<${Toggle} checked=${on.thanks} onChange=${flip('thanks', 'Donor thank-you')} />`} />
      </${List}>
    </${Section}>
  </${Page}>`;
}

export function Schedule() {
  return html`<${Page} title="Schedule" subtitle="Synced with Jane's Google Calendar."
    actions=${html`<${Button} variant="secondary" icon="plus" onClick=${() => toast('New event added to Google Calendar')}>New event</${Button}>`}>
    <${Section} title="Today">
      <${List}>
        ${TODAY_EVENTS.map((e) => html`<${ListRow} icon="calendar-days" tone=${e.tone} title=${e.title} subtitle=${e.where} value=${e.time}
          chevron onClick=${() => toast(`${e.title} at ${e.time}`, { tone: 'info' })} />`)}
      </${List}>
    </${Section}>
    <${Section} title="Tomorrow">
      <${List}>
        <${ListRow} icon="phone" tone="mint" title="Call time" subtitle="60 minutes" value="10:00 AM" chevron onClick=${() => toast('Call time at 10:00 AM', { tone: 'info' })} />
        <${ListRow} icon="school" tone="butter" title="Visit Lincoln High civics class" subtitle="Room 204" value="1:15 PM" chevron onClick=${() => toast('Lincoln High at 1:15 PM', { tone: 'info' })} />
      </${List}>
    </${Section}>
  </${Page}>`;
}

export function Team() {
  return html`<${Page} title="Team" subtitle="Who is working today.">
    <${Section} title="Online now">
      <${List}>
        ${ONLINE.map((p) => html`<${ListRow} leading=${html`<${Avatar} name=${p.name} tone=${p.tone} presence=${p.presence} size=${40} />`}
          title=${p.name} subtitle=${p.presence === 'online' ? 'Online' : 'Away'}
          trailing=${html`<${Button} size="sm" variant="secondary" icon="message-circle" onClick=${() => toast(`Chat with ${p.name.split(' ')[0]} opened`, { tone: 'info' })}>Message</${Button}>`} />`)}
      </${List}>
    </${Section}>
  </${Page}>`;
}

export function Settings({ theme, setTheme, simple, setSimple }) {
  return html`<${Page} title="Settings">
    <${Section} title="How it looks">
      <${List}>
        <${ListRow} icon="moon" tone="slate" title="Dark mode" trailing=${html`<${Toggle} checked=${theme === 'dark'} onChange=${(v) => setTheme(v ? 'dark' : 'light')} />`} />
        <${ListRow} icon="a-large-small" tone="sky" title="Simple view" subtitle="Larger text and only the essentials" trailing=${html`<${Toggle} checked=${simple} onChange=${(v) => { setSimple(v); toast(v ? 'Simple view is on' : 'Simple view is off'); }} />`} />
      </${List}>
    </${Section}>
    <${Section} title="Account">
      <${List}>
        <${ListRow} icon="log-out" tone="rose" title="Sign out" chevron onClick=${async () => {
          if (await confirm({ title: 'Sign out?', body: 'You will need your email link to sign back in.', confirmLabel: 'Sign out', danger: true })) toast('Signed out (demo)', { tone: 'info' });
        }} />
      </${List}>
    </${Section}>
  </${Page}>`;
}
