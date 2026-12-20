// Home: the sky room. Where the campaign stands today.
import { html, useState, useMemo } from '/js/lib/html.js';
import {
  Page, Card, Stat, Button, IconButton, Segmented, List, ListRow, Table, Badge, Tag, Chip, Progress, ProgressRing,
  GoalBar, Sheet, Field, Input, toast, Icon, KeyValue, Stack,
} from '/js/ui/index.js';
import { money, num, relTime } from '/js/lib/format.js';
import { AreaChart, BarList, Donut } from './charts.js';
import { RANGES, GOAL, PACE, STATS, REFCODES, CHANNELS, DONATIONS, NEEDS, TODAY } from './data.js';

export const go = (id) => { location.hash = '/' + id; };

export function Home() {
  const [range, setRange] = useState('30d');
  const [ref, setRef] = useState(null);
  const [needs, setNeeds] = useState(NEEDS);
  const [look, setLook] = useState(null);
  const [donor, setDonor] = useState(null);
  const [goalOpen, setGoalOpen] = useState(false);
  const [goals, setGoals] = useState([]);

  const points = RANGES[range];
  const total = points.reduce((s, p) => s + p.y, 0);
  const best = points.reduce((b, p) => (p.y > b.y ? p : b), points[0]);
  const above = points.filter((p) => p.y >= PACE).length;
  const rows = ref ? DONATIONS.filter((d) => d.ref === ref) : DONATIONS;

  const approve = (n) => {
    setNeeds((list) => list.filter((x) => x.id !== n.id));
    setLook(null);
    toast(`Approved: ${n.title.replace(/^Approve |^Confirm |^Review /, '')}`, {
      tone: 'good',
      action: { label: 'Undo', onClick: () => setNeeds((list) => NEEDS.filter((x) => list.some((y) => y.id === x.id) || x.id === n.id)) },
    });
  };

  return html`<${Page}
    title="Good morning, Jane"
    subtitle="Here is where the campaign stands today."
    actions=${html`<${Button} variant="primary" icon="plus" class="demo-act" aria-label="Add a goal" onClick=${() => setGoalOpen(true)}>Add a goal</${Button}>`}>

    <div class="home-top">
      <${Stat} filled size="lg" tone="sky" icon="hand-coins" label="Raised this month"
        value=${money(STATS.raised.value)} delta=${STATS.raised.delta} deltaLabel="on last month"
        trend=${STATS.raised.trend} onClick=${() => go('fundraising')} class="home-hero" />

      <${Card} title=${GOAL.name} subtitle=${`${GOAL.daysLeft} days left`} icon="target" iconTone="mint" class="home-goal"
        action=${html`<${IconButton} icon="plus" label="Add a goal" variant="secondary" size="sm" onClick=${() => setGoalOpen(true)} />`}>
        <div class="goal-wrap">
          <${ProgressRing} value=${GOAL.raised} max=${GOAL.goal} size=${128} tone="mint">
            <strong class="goal-pct hq-num">${Math.round((GOAL.raised / GOAL.goal) * 100)}%</strong>
            <span class="goal-of">of ${money(GOAL.goal)}</span>
          </${ProgressRing}>
          <dl class="goal-facts">
            <div><dt>Raised</dt><dd class="hq-num">${money(GOAL.raised)}</dd></div>
            <div><dt>Still to raise</dt><dd class="hq-num">${money(GOAL.goal - GOAL.raised)}</dd></div>
            <div><dt>Needed each day</dt><dd class="hq-num">${money(PACE)}</dd></div>
          </dl>
        </div>
        ${goals.map((g) => html`<${GoalBar} key=${g.name} class="goal-extra" tone="mint" label=${g.name} value=${0} goal=${g.amount * 100} format=${money} />`)}
      </${Card}>
    </div>

    <div class="home-stats">
      <${Stat} icon="users" tone="mint" label="Donors this month" value=${num(STATS.donors.value)} delta=${STATS.donors.delta} trend=${STATS.donors.trend} onClick=${() => go('fundraising')} />
      <${Stat} icon="gift" tone="mint" label="Average gift" value=${'$' + (STATS.avg.value / 100).toFixed(2)} delta=${STATS.avg.delta} trend=${STATS.avg.trend} onClick=${() => go('fundraising')} />
      <${Stat} icon="repeat" tone="mint" label="Monthly recurring" value=${money(STATS.recurring.value)} delta=${STATS.recurring.delta} trend=${STATS.recurring.trend} onClick=${() => go('fundraising')} />
      <${Stat} icon="landmark" tone="sage" label="Money in the bank" value=${money(STATS.bank.value)} sub="Updated 8:30 AM" onClick=${() => go('finance')} />
    </div>

    <div class="home-cols">
      <div class="home-main">
        <${Card} title="Raised per day" subtitle="The dotted line is how much a day reaches the goal." class="chart-card"
          action=${html`<${Segmented} size="sm" label="Time range" value=${range} onChange=${setRange}
            options=${[{ value: '7d', label: '7 days' }, { value: '30d', label: '30 days' }, { value: 'qtd', label: 'Quarter' }]} />`}>
          <div class="chart-facts">
            <div><span>Raised in this range</span><strong class="hq-num">${money(total)}</strong></div>
            <div><span>Best day</span><strong class="hq-num">${money(best.y)}</strong></div>
            <div><span>Days at or above the pace</span><strong class="hq-num">${above} of ${points.length}</strong></div>
          </div>
          <${AreaChart} points=${points} goal=${{ value: PACE, label: `Pace needed ${money(PACE)} a day` }} label="Raised per day" />
        </${Card}>

        <${Card} title="Where the money came from" subtitle="This month, by the ref code on each ActBlue link. Pick one to see its gifts." icon="link" iconTone="mint">
          <div class="money-split">
            <${BarList} data=${REFCODES} selected=${ref} onSelect=${setRef} />
            <div class="money-donut">
              <h4 class="mini-title">By channel</h4>
              <${Donut} data=${CHANNELS} centerLabel="this month" />
            </div>
          </div>
        </${Card}>

        <${Card} title="Latest donations" icon="receipt" iconTone="mint" flush
          action=${html`<${Button} variant="ghost" size="sm" iconRight="chevron-right" onClick=${() => go('fundraising')}>All donations</${Button}>`}>
          ${ref ? html`<div class="filter-row"><${Chip} selected onRemove=${() => setRef(null)}>Ref code: ${ref}</${Chip}></div>` : null}
          <div class="table-pad">
            <${Table} rowKey="id" onRowClick=${setDonor} empty=${`No gifts from ${ref} in the last few hours.`}
              columns=${[
                { key: 'name', label: 'Donor' },
                { key: 'amount', label: 'Amount', num: true, render: (r) => money(r.amount) },
                { key: 'kind', label: 'Type', render: (r) => html`<${Badge} tone=${r.kind === 'Monthly' ? 'lavender' : 'slate'}>${r.kind}</${Badge}>` },
                { key: 'ref', label: 'Ref code', render: (r) => html`<span class="refcode">${r.ref}</span>` },
                { key: 'at', label: 'When', align: 'right', render: (r) => html`<span class="muted">${relTime(r.at)}</span>` },
              ]}
              rows=${rows} />
          </div>
        </${Card}>
      </div>

      <div class="home-side">
        <${Card} title="Needs you" subtitle=${needs.length ? `${needs.length} things are waiting on a yes` : 'All caught up'} icon="list-checks" iconTone="butter">
          ${needs.length ? html`<div class="needs">
            ${needs.map((n) => html`<div class="need" key=${n.id}>
              <span class="hq-tile" data-tone="butter"><${Icon} name=${n.icon} size=${18} /></span>
              <div class="need__text"><strong>${n.title}</strong><span>${n.sub}</span>
                <div class="need__acts">
                  <${Button} variant="primary" tone="butter" size="sm" icon="check" onClick=${() => approve(n)}>Approve</${Button}>
                  <${Button} variant="secondary" tone="butter" size="sm" onClick=${() => setLook(n)}>Look closer</${Button}>
                </div>
              </div>
            </div>`)}
          </div>` : html`<p class="muted">Nothing needs a yes right now. New approvals show up here.</p>`}
        </${Card}>

        <${Card} title="Today" subtitle="Saturday, December 20" icon="calendar-days" iconTone="rose"
          action=${html`<${Button} variant="ghost" size="sm" tone="rose" onClick=${() => go('schedule')}>Schedule</${Button}>`}>
          <${List}>
            ${TODAY.map((t) => html`<${ListRow} key=${t.time} onClick=${() => go('schedule')}
              leading=${html`<span class="time-chip hq-num" data-tone="rose">${t.time}</span>`}
              title=${t.title} subtitle=${t.sub} chevron />`)}
          </${List}>
        </${Card}>

        <${Card} title="Inbox" subtitle="Instagram and Facebook messages" icon="messages-square" iconTone="peach" onClick=${() => go('inbox')}>
          <div class="inbox-sum">
            <div><strong class="inbox-sum__n hq-num">7</strong><span>open conversations</span></div>
            <${Badge} tone="peach" dot>3 unread</${Badge}>
          </div>
          <${Progress} tone="peach" value=${86} label="Handled by automation this week" />
        </${Card}>
      </div>
    </div>

    <${Sheet} open=${!!look} onClose=${() => setLook(null)} title=${look && look.title} subtitle=${look && look.sub}
      footer=${look && html`<${Button} variant="secondary" onClick=${() => { setLook(null); toast('Sent back to Ryan with a note', { icon: 'reply' }); }}>Send back</${Button}>
        <${Button} variant="primary" tone="butter" icon="check" onClick=${() => approve(look)}>Approve</${Button}>`}>
      ${look && html`<div class="look-quote" data-tone="butter">${look.detail}</div>
        <${KeyValue} cols=${2} items=${[{ label: 'Asked by', value: 'Ryan Rosario' }, { label: 'Asked', value: '40 min ago' }]} />`}
    </${Sheet}>

    <${Sheet} open=${!!donor} onClose=${() => setDonor(null)} size="sm" title=${donor && donor.name} subtitle=${donor && `${money(donor.amount)} ${donor.kind.toLowerCase()} gift`}
      footer=${html`<${Button} variant="primary" tone="mint" icon="mail" onClick=${() => { toast(`Thank-you note drafted for ${donor.name}`); setDonor(null); }}>Draft a thank-you</${Button}>`}>
      ${donor && html`<${KeyValue} cols=${2} items=${[
        { label: 'Ref code', value: donor.ref }, { label: 'When', value: relTime(donor.at) },
        { label: 'ZIP', value: donor.zip }, { label: 'Gifts so far', value: donor.gifts },
      ]} />`}
    </${Sheet}>

    <${GoalSheet} open=${goalOpen} onClose=${() => setGoalOpen(false)}
      onSave=${(g) => { setGoals((l) => [...l, g]); setGoalOpen(false); toast(`Goal saved: ${g.name}`, { tone: 'good' }); }} />
  </${Page}>`;
}

function GoalSheet({ open, onClose, onSave }) {
  const [name, setName] = useState('');
  const [amount, setAmount] = useState('');
  const [end, setEnd] = useState('2027-03-31');
  const [tried, setTried] = useState(false);
  const amt = Number(String(amount).replace(/[^0-9.]/g, ''));
  const errName = tried && !name.trim() ? 'Give the goal a name, like "Ad buy fund".' : null;
  const errAmt = tried && !(amt > 0) ? 'Type how much you want to raise.' : null;
  const save = () => {
    setTried(true);
    if (!name.trim() || !(amt > 0)) return;
    onSave({ name: name.trim(), amount: amt, end });
    setName(''); setAmount(''); setTried(false);
  };
  return html`<${Sheet} open=${open} onClose=${onClose} title="Add a goal" subtitle="Goals show on Home with how much is left and the pace you need."
    footer=${html`<${Button} variant="secondary" onClick=${onClose}>Cancel</${Button}><${Button} variant="primary" onClick=${save}>Save goal</${Button}>`}>
    <${Field} label="Name" error=${errName}><${Input} value=${name} onInput=${setName} placeholder="Ad buy fund" onEnter=${save} /></${Field}>
    <${Field} label="Amount" error=${errAmt} hint="In dollars."><${Input} value=${amount} onInput=${setAmount} prefix="$" inputmode="decimal" placeholder="20,000" onEnter=${save} /></${Field}>
    <${Field} label="End date"><${Input} type="date" value=${end} onInput=${setEnd} /></${Field}>
  </${Sheet}>`;
}
