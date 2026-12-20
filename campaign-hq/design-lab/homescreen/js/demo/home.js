// Home: a board of widgets in small, medium and large sizes.
import { html, useState, useMemo } from '/js/lib/html.js';
import {
  Page, Grid, Card, Stat, Button, IconButton, Segmented, List, ListRow, Avatar, Tag, Badge, ProgressRing, Menu, Sheet,
  Field, Input, MoneyInput, DateInput, EmptyState, KeyValue, Icon, toast, cx,
} from '/js/ui/index.js';
import { money, num, date } from '/js/lib/format.js';
import { AreaChart, BarList, Donut } from './charts.js';
import { DAYS, GOAL, PACE, STATS, REFCODES, DONATIONS, NEEDS, TODAY_EVENTS } from './data.js';

const dollars = (n) => '$' + Math.round(n).toLocaleString('en-US');
const dollarsShort = (n) => (n >= 1000 ? '$' + (n / 1000).toFixed(n % 1000 ? 1 : 0) + 'K' : '$' + n);
const dayLabel = (x, long) => {
  const d = new Date(x + 'T12:00:00');
  return d.toLocaleDateString('en-US', long ? { weekday: 'long', month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric' });
};

function RaisedChart({ go }) {
  const [range, setRange] = useState('30');
  const pts = useMemo(() => {
    if (range === '7') return DAYS.slice(-7);
    if (range === '30') return DAYS.slice(-30);
    // a quarter, one point per week so the line stays readable
    const weeks = [];
    for (let i = DAYS.length; i > 0; i -= 7) {
      const wk = DAYS.slice(Math.max(0, i - 7), i);
      weeks.unshift({ x: wk[wk.length - 1].x, y: Math.round(wk.reduce((a, p) => a + p.y, 0) / wk.length) });
    }
    return weeks;
  }, [range]);
  const total = range === 'q' ? DAYS.reduce((a, p) => a + p.y, 0) : pts.reduce((a, p) => a + p.y, 0);
  const label = range === '7' ? 'in the last 7 days' : range === '30' ? 'in the last 30 days' : 'this quarter';
  return html`<${Card} size="l" title="Raised per day" icon="chart-area" tone="mint"
    action=${html`<${Segmented} size="sm" value=${range} onChange=${setRange}
      options=${[{ value: '7', label: '7 days' }, { value: '30', label: '30 days' }, { value: 'q', label: 'Quarter' }]} />`}>
    <div class="demo-chart-head">
      <span class="demo-big">${dollars(total)}</span>
      <span class="demo-muted">${label}${range === 'q' ? ', shown as a weekly daily average' : ''}</span>
    </div>
    <div class="demo-chart-fill">
      <${AreaChart} points=${pts} tone="mint" height=${208} label="Raised per day"
        goal=${{ value: PACE, label: `Pace for the goal ${dollars(PACE)} a day` }}
        yFormat=${dollarsShort} tipFormat=${dollars} xFormat=${dayLabel} />
    </div>
    <div class="demo-legend-row">
      <span class="demo-key"><span class="demo-key__line"></span>Raised</span>
      <span class="demo-key"><span class="demo-key__dash"></span>Needed each day to reach ${money(GOAL.goal)}</span>
      <${Button} variant="ghost" size="sm" class="demo-push" onClick=${() => go('fundraising')}>Open fundraising</${Button}>
    </div>
  </${Card}>`;
}

function GoalWidget({ onAdd }) {
  const p = GOAL.raised / GOAL.goal;
  return html`<${Card} size="m" title=${GOAL.name} icon="target" tone="mint"
    action=${html`<${Menu} align="end" label="Goal options" items=${[
      { label: 'Add a goal', icon: 'plus', onClick: onAdd },
      { label: 'Share progress with the team', icon: 'share-2', onClick: () => toast('Progress shared in team chat') },
      { label: 'Copy the donate link', icon: 'link', onClick: () => toast('Donate link copied') },
      'divider',
      { label: 'Hide this widget', icon: 'eye-off', onClick: () => toast('Widget hidden', { tone: 'info', action: { label: 'Undo', onClick: () => toast('Widget is back') } }) },
    ]} trigger=${html`<${IconButton} icon="ellipsis" label="Goal options" size="sm" />`} />`}>
    <div class="demo-goal">
      <${ProgressRing} value=${GOAL.raised} max=${GOAL.goal} size=${104} tone="mint">
        <span class="demo-ring-num">${Math.round(p * 100)}%</span>
      </${ProgressRing}>
      <div class="demo-goal__text">
        <div class="demo-big">${money(GOAL.raised)}</div>
        <div class="demo-muted">raised of ${money(GOAL.goal)}</div>
        <div class="demo-goal__chips">
          <${Tag} tone="mint">${GOAL.daysLeft} days left</${Tag}>
          <${Tag} tone="slate">${dollars(PACE)} a day to go</${Tag}>
        </div>
      </div>
    </div>
  </${Card}>`;
}

function NewGoalWidget({ g }) {
  return html`<${Card} size="s" title=${g.name} icon="flag" tone="butter">
    <div class="demo-mini-goal">
      <${ProgressRing} value=${0} max=${g.amount} size=${56} tone="butter"><span class="demo-muted" style="font-size: 12px">0%</span></${ProgressRing}>
      <div><div class="demo-mid">${money(g.amount)}</div><div class="demo-muted">by ${date(g.end)}</div></div>
    </div>
  </${Card}>`;
}

function NeedsYou() {
  const [items, setItems] = useState(NEEDS);
  const [open, setOpen] = useState(null);
  const approve = (it) => {
    setItems((list) => list.filter((x) => x.id !== it.id));
    setOpen(null);
    toast(`Approved: ${it.title.replace(/^(Approve|Confirm|Review) /, '')}`, {
      action: { label: 'Undo', onClick: () => setItems((list) => NEEDS.filter((n) => n.id === it.id || list.some((l) => l.id === n.id))) },
    });
  };
  return html`<${Card} size="l" title="Needs you" icon="list-checks" tone="butter"
    action=${items.length > 0 && html`<${Badge}>${items.length}</${Badge}>`}>
    ${items.length === 0 ? html`<${EmptyState} icon="check-check" tone="mint" title="You are all caught up">
        Anything the team needs you to approve will show up here.</${EmptyState}>`
      : html`<ul class="demo-needs" role="list" data-animate>
        ${items.map((it) => html`<li class="demo-need" key=${it.id}>
          <span class=${cx('demo-need__icon', `hq-tone-${it.tone}`)}><${Icon} name=${it.icon} size=${20} /></span>
          <div class="demo-need__text">
            <div class="demo-need__title">${it.title}</div>
            <div class="demo-muted">${it.body}</div>
            <div class="demo-need__actions">
              <${Button} variant="primary" size="sm" onClick=${() => approve(it)}>Approve</${Button}>
              <${Button} variant="secondary" size="sm" onClick=${() => setOpen(it)}>Look closer</${Button}>
            </div>
          </div>
        </li>`)}
      </ul>`}
    <${Sheet} open=${!!open} onClose=${() => setOpen(null)} title=${open ? open.title : ''} subtitle=${open && open.body} size="md"
      footer=${open && html`<${Button} variant="secondary" onClick=${() => { setOpen(null); toast('Saved for later', { tone: 'info' }); }}>Not now</${Button}>
        <${Button} variant="primary" onClick=${() => approve(open)}>Approve</${Button}>`}>
      ${open && html`<div class="demo-quote">${open.detail}</div>`}
    </${Sheet}>
  </${Card}>`;
}

function Donations() {
  const [open, setOpen] = useState(null);
  return html`<${Card} size="l" title="Latest donations" icon="hand-coins" tone="mint" subtitle="Mirrored from ActBlue">
    <${List} inset=${false}>
      ${DONATIONS.map((d) => html`<${ListRow} key=${d.id} onClick=${() => setOpen(d)}
        leading=${html`<${Avatar} name=${d.name} size=${36} />`}
        title=${d.name}
        subtitle=${html`${d.monthly ? 'Monthly' : 'One-time'}, ${d.ref ? html`<span class="demo-ref">${d.ref}</span>` : 'no ref code'}`}
        trailing=${html`<span class="demo-amount"><strong>${money(d.amount)}</strong><span>${d.ago}</span></span>`} />`)}
    </${List}>
    <${Sheet} open=${!!open} onClose=${() => setOpen(null)} title=${open ? `${open.name} gave ${money(open.amount)}` : ''} size="sm"
      footer=${html`<${Button} variant="primary" onClick=${() => { setOpen(null); toast(`Thank-you note drafted for ${open.name}`); }}>Write a thank-you</${Button}>`}>
      ${open && html`<${KeyValue} cols=${2} items=${[
        { label: 'Amount', value: money(open.amount) },
        { label: 'Type', value: open.monthly ? 'Monthly' : 'One-time' },
        { label: 'Ref code', value: open.ref || 'No ref code' },
        { label: 'When', value: open.ago },
      ]} />`}
    </${Sheet}>
  </${Card}>`;
}

function Today({ go }) {
  return html`<${Card} size="m" title="Today" icon="calendar-days" tone="rose" subtitle="Sunday, December 20"
    action=${html`<${Button} variant="ghost" size="sm" onClick=${() => go('schedule')}>Schedule</${Button}>`}>
    <ul class="demo-today" role="list">
      ${TODAY_EVENTS.map((e) => html`<li class=${cx('demo-today__row', `hq-tone-${e.tone}`)}>
        <span class="demo-today__time">${e.time}</span>
        <span class="demo-today__bar" aria-hidden="true"></span>
        <span class="demo-today__text"><strong>${e.title}</strong><span>${e.where}</span></span>
      </li>`)}
    </ul>
  </${Card}>`;
}

function InboxSummary({ go }) {
  return html`<${Card} size="m" title="Inbox" icon="messages-square" tone="peach" onClick=${() => go('inbox')}
    aria-label="Inbox: 7 open conversations. Automation handled 86% of messages this week. Open the inbox.">
    <div class="demo-inbox-sum">
      <div>
        <div class="demo-big">7</div>
        <div class="demo-muted">open conversations</div>
        <div class="demo-inbox-sum__who">
          <${Avatar} name="Sofia Ramirez" size=${26} /><${Avatar} name="Dana Whitfield" size=${26} /><${Avatar} name="Grace Okafor" size=${26} />
          <span class="demo-muted">3 waiting on a reply</span>
        </div>
      </div>
      <${Donut} size=${104} stroke=${14} legend=${false} centerValue="86%" centerLabel="automatic"
        data=${[{ label: 'Handled automatically', value: 86, tone: 'lavender' }, { label: 'Answered by the team', value: 14, tone: 'peach' }]} />
    </div>
    <p class="demo-muted demo-inbox-sum__foot">Automation handled 86% of messages this week.</p>
  </${Card}>`;
}

export function Home({ go }) {
  const [sheet, setSheet] = useState(false);
  const [form, setForm] = useState({ name: '', amount: null, end: '2027-03-31' });
  const [err, setErr] = useState({});
  const [saving, setSaving] = useState(false);
  const [goals, setGoals] = useState([]);
  const openAdd = () => { setErr({}); setForm({ name: '', amount: null, end: '2027-03-31' }); setSheet(true); };
  const save = () => {
    const e = {};
    if (!form.name.trim()) e.name = 'Give the goal a name, like "Spring kickoff".';
    if (!form.amount) e.amount = 'Enter how much you want to raise.';
    setErr(e);
    if (Object.keys(e).length) return;
    setSaving(true);
    setTimeout(() => {
      setSaving(false); setSheet(false);
      setGoals((g) => [...g, { ...form, id: Date.now() }]);
      toast(`Goal saved: ${form.name}, ${money(form.amount)} by ${date(form.end)}`);
    }, 650);
  };

  return html`<${Page} title="Good morning, Jane" subtitle="Here is where the campaign stands today."
    actions=${html`<${Button} variant="secondary" icon="plus" onClick=${openAdd}>Add a goal</${Button}>`}>
    <${Grid} widgets>
      <${Stat} size="m" label="Raised this month" icon="hand-coins" tone="mint" value=${money(STATS.raised.value)}
        delta=${STATS.raised.delta} deltaLabel="on last month" trend=${STATS.raised.trend} onClick=${() => go('fundraising')} />
      <${Stat} size="s" label="Donors this month" icon="users" tone="sky" value=${num(STATS.donors.value)}
        delta=${STATS.donors.delta} deltaLabel="on last month" onClick=${() => go('fundraising')} />
      <${Stat} size="s" label="Average gift" icon="gift" tone="peach" value=${'$' + (STATS.average.value / 100).toFixed(2)}
        delta=${STATS.average.delta} deltaLabel="on last month" onClick=${() => go('fundraising')} />
      <${Stat} size="s" label="Monthly recurring" icon="repeat" tone="lavender" value=${money(STATS.recurring.value)}
        delta=${STATS.recurring.delta} deltaLabel="on last month" onClick=${() => go('fundraising')} />
      <${Stat} size="s" label="Money in the bank" icon="landmark" tone="sage" value=${money(STATS.bank.value)}
        sub="Updated today at 8:00 AM" onClick=${() => go('finance')} />
      <${GoalWidget} onAdd=${openAdd} />
      ${goals.map((g) => html`<${NewGoalWidget} key=${g.id} g=${g} />`)}
      <${RaisedChart} go=${go} />
      <${NeedsYou} />
      <${Card} size="l" title="Where the money came from" icon="chart-column" tone="mint" subtitle="This month, by ref code"
        action=${html`<${Button} variant="ghost" size="sm" onClick=${() => go('fundraising')}>All codes</${Button}>`}>
        <${BarList} data=${REFCODES} format=${money} />
      </${Card}>
      <${Donations} />
      <${Today} go=${go} />
      <${InboxSummary} go=${go} />
    </${Grid}>

    <${Sheet} open=${sheet} onClose=${() => setSheet(false)} title="Add a goal" subtitle="Goals show up on Home so everyone can see the progress." size="sm"
      footer=${html`<${Button} variant="secondary" onClick=${() => setSheet(false)}>Cancel</${Button}>
        <${Button} variant="primary" loading=${saving} onClick=${save}>Save goal</${Button}>`}>
      <div class="demo-form">
        <${Field} label="Name" error=${err.name}>
          <${Input} value=${form.name} placeholder="Spring kickoff" autofocus onInput=${(v) => setForm({ ...form, name: v })} onEnter=${save} />
        </${Field}>
        <${Field} label="Amount" error=${err.amount} hint="How much you want to raise.">
          <${MoneyInput} cents=${form.amount} placeholder="20,000" onChange=${(c) => setForm({ ...form, amount: c })} />
        </${Field}>
        <${Field} label="End date">
          <${DateInput} value=${form.end} onChange=${(v) => setForm({ ...form, end: v })} />
        </${Field}>
      </div>
    </${Sheet}>
  </${Page}>`;
}
