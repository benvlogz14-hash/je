// The other rooms, kept small: enough to walk through every colour and see the key card change.
import { html, useState } from '/js/lib/html.js';
import {
  Page, Card, Stat, Button, Grid, List, ListRow, Toggle, Table, Badge, GoalBar, Icon, Avatar, AvatarStack, Banner, toast, confirm,
} from '/js/ui/index.js';
import { money, num, relTime } from '/js/lib/format.js';
import { BarList } from './charts.js';
import { REFCODES, DONATIONS, NEEDS, TODAY, TEAM, STATS } from './data.js';
import { go } from './home.js';

export function Fundraising() {
  const [tab, setTab] = useState('overview');
  const [ref, setRef] = useState(null);
  return html`<${Page} title="Fundraising" subtitle="Your ActBlue money, copied here every few minutes."
    tabs=${[{ id: 'overview', label: 'Overview' }, { id: 'donations', label: 'Donations', count: DONATIONS.length }, { id: 'refs', label: 'Ref codes' }]}
    tab=${tab} onTab=${setTab}
    actions=${html`<${Button} variant="primary" icon="link" class="demo-act" aria-label="New ref code link" onClick=${() => toast('Link copied: secure.actblue.com/donate/janedoe?refcode=new_link', { icon: 'copy' })}>New link</${Button}>`}>
    ${tab === 'overview' ? html`
      <${Grid} min=${260} cols=${3}>
        <${Stat} filled size="lg" tone="mint" icon="hand-coins" label="Raised this cycle" value=${money(31248000)} delta=${0.22} deltaLabel="on the last cycle" trend=${STATS.raised.trend} style=${{ gridColumn: '1 / -1' }} />
        <${Stat} icon="users" tone="mint" label="Donors this month" value=${num(STATS.donors.value)} delta=${STATS.donors.delta} />
        <${Stat} icon="repeat" tone="mint" label="Monthly recurring" value=${money(STATS.recurring.value)} delta=${STATS.recurring.delta} />
        <${Stat} icon="gift" tone="mint" label="Average gift" value="$37.54" delta=${STATS.avg.delta} />
      </${Grid}>
      <${Card} title="End of quarter goal" subtitle="11 days left"><${GoalBar} value=${4821000} goal=${7500000} format=${money} markers=${[{ value: 5600000, label: 'Where we should be today' }]} /></${Card}>` : null}
    ${tab === 'donations' ? html`<${Card} title="Latest donations"><${Table} rowKey="id" onRowClick=${(r) => toast(`${r.name} gave ${money(r.amount)}`)} rows=${DONATIONS}
      columns=${[{ key: 'name', label: 'Donor' }, { key: 'amount', label: 'Amount', num: true, render: (r) => money(r.amount) }, { key: 'kind', label: 'Type' }, { key: 'ref', label: 'Ref code' }, { key: 'at', label: 'When', align: 'right', render: (r) => relTime(r.at) }]} /></${Card}>` : null}
    ${tab === 'refs' ? html`<${Card} title="Ref codes this month" subtitle="Pick one to see its gifts on Home."><${BarList} data=${REFCODES} selected=${ref} onSelect=${(r) => { setRef(r); r && toast(`${r} raised ${money(REFCODES.find((x) => x.label === r).value)} this month`); }} /></${Card}>` : null}
  </${Page}>`;
}

export function Finance() {
  const spend = [
    { id: 1, what: 'Door hangers, 10,000', who: 'Elm City Print', amount: 186000, when: 'Dec 18' },
    { id: 2, what: 'Instagram ads, week 2', who: 'Meta', amount: 120000, when: 'Dec 16' },
    { id: 3, what: 'Field organizer pay', who: 'Payroll', amount: 240000, when: 'Dec 15' },
    { id: 4, what: 'Library forum room', who: 'New Haven Free Public Library', amount: 15000, when: 'Dec 12' },
  ];
  return html`<${Page} title="Finance" subtitle="What came in, what went out, and what is left.">
    <${Grid} min=${240} cols=${3}>
      <${Stat} filled size="lg" tone="sage" icon="landmark" label="Money in the bank" value=${money(STATS.bank.value)} sub="Across both campaign accounts" style=${{ gridColumn: '1 / -1' }} />
      <${Stat} icon="receipt" tone="sage" label="Spent this month" value=${money(2140000)} delta=${0.06} goodWhen="down" />
      <${Stat} icon="hourglass" tone="sage" label="Weeks of money left" value="14" sub="At this month's spending" />
      <${Stat} icon="piggy-bank" tone="sage" label="Saved for ads" value=${money(4000000)} />
    </${Grid}>
    <${Card} title="Recent spending"><${Table} rowKey="id" rows=${spend} onRowClick=${(r) => toast(`${r.what}: ${money(r.amount)} to ${r.who}`)}
      columns=${[{ key: 'what', label: 'What' }, { key: 'who', label: 'Paid to' }, { key: 'when', label: 'Date' }, { key: 'amount', label: 'Amount', num: true, render: (r) => money(r.amount) }]} /></${Card}>
  </${Page}>`;
}

export function Automations() {
  const [flows, setFlows] = useState([
    { id: 'v', name: 'Volunteer sign up', sub: 'Someone comments VOLUNTEER on a post', on: true, runs: 214 },
    { id: 'd', name: 'Donate link', sub: 'Someone sends DONATE or asks how to give', on: true, runs: 388 },
    { id: 'p', name: 'Parking question', sub: 'Someone asks where to park for an event', on: false, runs: 0 },
    { id: 'r', name: 'Event RSVP', sub: 'Someone replies YES to a broadcast', on: true, runs: 96 },
  ]);
  return html`<${Page} title="Automations" subtitle="Replies that go out for you, day and night.">
    <${Stat} filled size="lg" tone="lavender" icon="zap" label="Handled automatically this week" value="86%" delta=${0.04} deltaLabel="on last week" sub="1,912 of 2,223 messages" />
    <${Card} title="Your flows" subtitle="Switch one off and the team answers those messages by hand.">
      <${List}>${flows.map((f) => html`<${ListRow} key=${f.id} title=${f.name} subtitle=${`${f.sub}. Ran ${num(f.runs)} times.`}
        leading=${html`<span class="hq-tile" data-tone="lavender"><${Icon} name="workflow" size=${18} /></span>`}
        trailing=${html`<${Toggle} checked=${f.on} aria-label=${'Turn on ' + f.name} onChange=${(v) => { setFlows((l) => l.map((x) => (x.id === f.id ? { ...x, on: v } : x))); toast(`${f.name} is ${v ? 'on' : 'off'}`); }} />`} />`)}
      </${List}>
    </${Card}>
  </${Page}>`;
}

export function Schedule() {
  const week = [
    { day: 'Sun, Dec 21', title: 'Church visits, Dixwell', sub: '9:30 AM to noon' },
    { day: 'Mon, Dec 22', title: 'Editorial board, New Haven Register', sub: '11:00 AM' },
    { day: 'Tue, Dec 23', title: 'Holiday party for volunteers', sub: '6:30 PM, campaign office' },
  ];
  return html`<${Page} title="Schedule" subtitle="Synced with Jane's Google Calendar."
    actions=${html`<${Button} variant="primary" icon="plus" class="demo-act" aria-label="Add an event" onClick=${() => toast('Event added to Google Calendar', { icon: 'calendar-check' })}>Add event</${Button}>`}>
    <${Card} tone="rose" title="Next up at 9:00 AM" subtitle="Call time, 90 minutes. 24 people on the list.">
      <${Button} variant="primary" icon="phone-call" onClick=${() => toast('Call list opened')}>Open the call list</${Button}>
    </${Card}>
    <${Card} title="Today"><${List}>${TODAY.map((t) => html`<${ListRow} key=${t.time} title=${t.title} subtitle=${t.sub} onClick=${() => toast(t.title)}
      leading=${html`<span class="time-chip hq-num" data-tone="rose">${t.time}</span>`} chevron />`)}</${List}></${Card}>
    <${Card} title="Later this week"><${List}>${week.map((t) => html`<${ListRow} key=${t.day} title=${t.title} subtitle=${t.sub} value=${t.day} onClick=${() => toast(t.title)} />`)}</${List}></${Card}>
  </${Page}>`;
}

export function Team() {
  const [needs, setNeeds] = useState(NEEDS);
  return html`<${Page} title="Team" subtitle="Approvals and the people doing the work.">
    <${Card} tone="butter" title=${needs.length ? `${needs.length} things need a yes` : 'Nothing needs a yes'} subtitle="Nothing goes out to voters until someone approves it.">
      <${AvatarStack} people=${TEAM} size=${36} />
    </${Card}>
    <${Card} title="Approvals"><${List}>${needs.map((n) => html`<${ListRow} key=${n.id} title=${n.title} subtitle=${n.sub}
      leading=${html`<span class="hq-tile" data-tone="butter"><${Icon} name=${n.icon} size=${18} /></span>`}
      trailing=${html`<${Button} size="sm" variant="primary" tone="butter" onClick=${() => { setNeeds((l) => l.filter((x) => x.id !== n.id)); toast('Approved', { tone: 'good' }); }}>Approve</${Button}>`} />`)}
      ${needs.length === 0 ? html`<p class="muted" style=${{ padding: '12px 8px' }}>All caught up.</p>` : null}
    </${List}></${Card}>
    <${Card} title="Who is on"><${List}>${TEAM.map((p) => html`<${ListRow} key=${p.name} title=${p.name} subtitle=${p.presence === 'online' ? 'Online now' : 'Away'}
      leading=${html`<${Avatar} name=${p.name} presence=${p.presence} />`} onClick=${() => toast(`Message to ${p.name.split(' ')[0]} started in Team chat`)} chevron />`)}</${List}></${Card}>
  </${Page}>`;
}

export function Settings({ theme, setTheme, simple, setSimple }) {
  return html`<${Page} title="Settings" subtitle="How Campaign HQ looks and who can use it.">
    <${Card} tone="slate" title="Jane Doe for State Senate" subtitle="Connected to ActBlue, Instagram, Facebook and Google Calendar." />
    <${Card} title="Look and feel"><${List}>
      <div class="set-row"><${Toggle} label="Dark mode" hint="Easier on the eyes at night." checked=${theme === 'dark'} onChange=${(v) => setTheme(v ? 'dark' : 'light')} /></div>
      <div class="set-row"><${Toggle} label="Simple view" hint="Bigger text and only the pages Jane uses." checked=${simple} onChange=${(v) => { setSimple(v); toast(v ? 'Simple view is on' : 'Simple view is off'); }} /></div>
    </${List}></${Card}>
    <${Card} title="Account"><${Button} variant="danger" icon="log-out" onClick=${async () => { if (await confirm({ title: 'Sign out?', body: 'You will need your email link to sign back in.', confirmLabel: 'Sign out', danger: true })) toast('Signed out (demo)'); }}>Sign out</${Button}></${Card}>
  </${Page}>`;
}
