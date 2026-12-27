// Finance, Overview (/finance): five plain numbers for the candidate (money in the bank, raised and spent this month,
// weeks of money left, days to the election), how the bank number is worked out, money in and out by week, spending by
// category, the budget for this month and the cash forecast to election day. Data from /api/finance/* (crates/finance).

import { html, useState } from '/js/lib/html.js';
import {
  Page, Grid, Card, Stat, Button, Badge, EmptyState, Skeleton, Segmented, Progress, KeyValue, Banner, Callout, List, ListRow, Menu, toast,
} from '/js/ui/index.js';
import { LineChart, BarChart, Donut } from '/js/lib/charts.js';
import { api, useApi } from '/js/lib/api.js';
import { useSession } from '/js/lib/store.js';
import { useCss } from '/js/lib/css.js';
import { money, moneyExact, num, plural } from '/js/lib/format.js';
import { LIVE, axisMoney, LoadError, monthName, shortDay, daysWords } from './shared.js';

export default function FinanceOverview() {
  useCss('/css/pages/finance.css');
  const s = useSession();
  const canEdit = s.can('edit_finance');
  const ov = useApi('/api/finance/overview', { live: LIVE });
  const fc = useApi('/api/finance/forecast', { live: LIVE });
  const al = useApi('/api/finance/alerts', { live: LIVE });
  const d = ov.data;
  const sum = d && d.summary;
  const urgent = al.data ? al.data.urgent : 0;

  return html`<${Page} title="Finance" wide
    subtitle=${s.campaign && s.campaign.name ? `The full money picture for ${s.campaign.name}` : 'The full money picture'}
    actions=${canEdit && html`<${Menu} label="Record money" align="end" items=${[
      { label: 'A payment', icon: 'receipt', href: '/finance/ledger?add=out' }, { label: 'Money in (a check, cash or a loan)', icon: 'hand-coins', href: '/finance/ledger?add=in' },
    ]} trigger=${html`<${Button} variant="primary" icon="plus">Record<//>`} />`}>
    <div class="fin-page">
      ${ov.error && !d ? html`<${LoadError} error=${ov.error} reload=${ov.reload} what="the money picture" />` : html`
      ${urgent > 0 && html`<${Banner} tone="warn" title=${`${plural(urgent, 'deadline')} due within 3 days or overdue`}
        action=${html`<${Button} size="sm" href="/finance/limits">See what to do<//>`}>
        Legal timers for deposits, donor details or notices. Each one says what to do.
      <//>`}
      ${d && d.empty && html`<${Callout} tone="info" title="No money recorded yet">
        Start with what is in the bank today, then add checks, cash and payments. Money from ActBlue shows up by itself once ActBlue is connected.
        ${canEdit && html`<div class="fin-row fin-start"><${Button} size="sm" variant="primary" href="/finance/ledger?tool=accounts">Set the bank balance<//><${Button} size="sm" href="/finance/ledger?tool=import">Bring in a bank file<//></div>`}
      <//>`}
      <div class="fin-stats fin-stats--5">
        <${Stat} filled size="lg" tone="sage" class="fin-stats__key fin-fit" label="Money in the bank" loading=${!d}
          value=${d ? money(d.cash.total_cents) : null}
          sub=${d ? freeWords(d) : ''} />
        <${Stat} label="Money in this month" icon="hand-coins" tone="mint" loading=${!d} value=${sum ? money(sum.raised_cents + sum.other_income_cents) : null}
          sub=${d ? inWords(d) : ''} />
        <${Stat} label="Spent this month" icon="receipt" tone="peach" loading=${!d} value=${sum ? money(sum.spent_cents) : null}
          sub=${sum ? (sum.budget_cents ? `${Math.round((sum.budget_used_cents / sum.budget_cents) * 100)}% of this month's budget` : 'No budget set for this month') : ''}
          href="/finance/ledger" />
        <${Stat} label="Weeks of money left" icon="hourglass" tone="butter" loading=${!d}
          value=${d ? weeksText(d) : null}
          sub=${d ? (d.weekly_burn_cents ? `Spending about ${money(d.weekly_burn_cents)} a week` : 'Not enough spending yet to tell') : ''}
          href="/finance/forecast" />
        <${Stat} label="Days to the election" icon="vote" tone="sky" loading=${!d}
          value=${d ? (sum.days_to_election === null ? 'Not set' : num(Math.max(0, sum.days_to_election))) : null}
          sub=${d ? (d.election_date ? `Election day is ${longDate(d.election_date)}` : 'Add the date in Settings, Campaign') : ''} />
      </div>`}

      ${d && html`<${Grid} cols=${2} min=${320}>
        <${CashCard} d=${d} canEdit=${canEdit} reload=${ov.reload} />
        <${Card} title="Money in and out by week" subtitle="The last 12 weeks, ActBlue after fees">
          <${WeeksChart} weeks=${d.weeks} />
        <//>
      <//>`}

      <${Card} title=${d && !d.election_date ? 'Cash forecast for the next six months' : 'Cash forecast to election day'} subtitle="If raising and spending keep their recent pace and the budget holds"
        action=${html`<${Button} size="sm" variant="ghost" href="/finance/forecast" iconRight="chevron-right">Try what-ifs<//>`}>
        ${fc.loading && !fc.data ? html`<${Skeleton} h=${260} />` : fc.data ? html`<${ForecastChart} f=${fc.data} />` : html`<${LoadError} error=${fc.error} reload=${fc.reload} what="the forecast" />`}
      <//>

      ${d ? html`<${Grid} cols=${3} min=${300}>
        <${Card} title="Spending by category" subtitle=${monthName(d.month)}>
          ${d.by_category.length === 0 ? html`<${EmptyState} icon="chart-pie" title="Nothing spent yet this month" />`
            : html`<${Donut} data=${d.by_category.map((c) => ({ label: c.name, value: c.cents }))} format=${money}
                centerLabel="Spent" centerValue=${money(d.by_category.reduce((a, c) => a + c.cents, 0))} label="Spending by category this month" />`}
        <//>
        <${Card} title="Budget this month" subtitle="Spent against what you planned"
          action=${html`<${Button} size="sm" variant="ghost" href="/finance/budget" iconRight="chevron-right">Budget<//>`}>
          ${d.budget.length === 0 ? html`<${EmptyState} icon="calculator" title="No budget for this month"
              action=${canEdit && html`<${Button} size="sm" href="/finance/budget">Make a budget<//>`}>A budget shows what is left in each category.<//>`
            : html`<div class="fin-bars">${d.budget.slice(0, 7).map((b) => html`<div class="fin-bar" key=${b.id}>
                <div class="fin-bar__head"><span>${b.name}</span><span class="fin-num">${money(b.spent_cents)} of ${money(b.budget_cents)}</span></div>
                <${Progress} value=${b.spent_cents} max=${b.budget_cents} tone=${b.spent_cents > b.budget_cents ? 'rose' : 'sage'} showValue=${false} />
              </div>`)}</div>`}
        <//>
        <${Card} title="Coming up" subtitle="Reports and debts">
          <${List} inset=${false}>
            ${d.next_deadline ? html`<${ListRow} tone="sage" leading="calendar-clock" title=${d.next_deadline.name}
                subtitle=${`Due ${shortDay(d.next_deadline.due_date)}, ${daysWords(dayDiff(d.today, d.next_deadline.due_date))}`} href="/finance/reports"
                value=${dayDiff(d.today, d.next_deadline.due_date) <= 7 ? html`<${Badge} tone="rose">Soon<//>` : null} />`
              : html`<${ListRow} tone="sage" leading="calendar-clock" title="No report due" subtitle="Add reporting periods under Reports" href="/finance/reports" />`}
            ${d.debts.map((x) => html`<${ListRow} key=${x.id} tone="sage" leading=${x.kind === 'candidate_loan' ? 'hand-coins' : 'file-text'} title=${x.name}
                subtitle=${x.due_date ? `Due ${shortDay(x.due_date)}` : debtKind(x.kind)} href="/finance/forecast#fin-debts"
                value=${html`<span class="fin-num">${money(x.balance_cents)}</span>`} />`)}
            ${d.debts.length === 0 && html`<${ListRow} tone="sage" leading="circle-check" title="No open debts" subtitle="Loans and unpaid bills show here" />`}
          <//>
        <//>
      <//>` : html`<${Skeleton} h=${240} />`}
    </div>
  <//>`;
}

function freeWords(d) {
  const parts = [];
  if ((d.reserve_cents || d.summary.debts_cents) && d.free_to_spend_cents < 0) parts.push(`${money(-d.free_to_spend_cents)} short of the cushion and debts`);
  else if (d.reserve_cents || d.summary.debts_cents) parts.push(`${money(d.free_to_spend_cents)} free to spend after the cushion and debts`);
  else parts.push('Counting ActBlue gifts ' + (d.basis === 'paid_out' ? 'when paid out' : 'when given'));
  if (d.basis === 'paid_out' && d.on_the_way_cents) parts.push(`${money(d.on_the_way_cents)} more on the way from ActBlue`);
  return parts.join('. ');
}

/** Where this month's money came from, so checks and ActBlue both show. */
function inWords(d) {
  const { raised_cents: online, other_income_cents: other } = d.summary;
  if (!online && !other) return 'Nothing yet this month';
  const parts = [];
  if (online) parts.push(`${money(online)} from ${plural(d.gifts_month, 'ActBlue gift')}`);
  if (other) parts.push(`${money(other)} in checks, cash and other`);
  const less = d.fees_month_cents + d.refunds_month_cents;
  return `${parts.join(', ')}${less ? `, before ${money(less)} in fees and refunds` : ''}`;
}

function weeksText(d) {
  const w = d.weeks_left;
  if (w === null || w === undefined) return 'Not known yet';
  if (w <= 0) return 'None';
  return `${w >= 10 ? Math.round(w) : w.toFixed(1).replace(/\.0$/, '')}`;
}

function longDate(iso) {
  const [y, m, dd] = iso.split('-').map(Number);
  return new Date(y, m - 1, dd).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
}

const dayDiff = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);
const debtKind = (k) => (k === 'candidate_loan' ? 'Loan from the candidate' : k === 'loan' ? 'Loan' : 'Unpaid bill');

function CashCard({ d, canEdit, reload }) {
  const [busy, setBusy] = useState(false);
  const c = d.cash;
  const setBasis = async (basis) => {
    if (basis === d.basis) return;
    setBusy(true);
    try {
      await api.patch('/api/finance/settings', { actblue_basis: basis });
      toast(basis === 'paid_out' ? 'Now counting ActBlue money when it reaches the bank.' : 'Now counting ActBlue money the day it is given.', { tone: 'success' });
      reload();
    } finally { setBusy(false); }
  };
  return html`<${Card} class="fin-wrap-card" title="How we work out money in the bank" id="fin-cash"
    action=${canEdit && html`<${Segmented} size="sm" label="Count ActBlue money" value=${d.basis} onChange=${setBasis} disabled=${busy}
      options=${[{ value: 'given', label: 'When given' }, { value: 'paid_out', label: 'When paid out' }]} />`}>
    <${KeyValue} cols=${1} items=${[
      { label: 'Starting balances', value: html`<span class="fin-num">${moneyExact(c.opening_cents)}</span>` },
      { label: d.basis === 'paid_out' ? 'ActBlue money paid out to the bank' : 'ActBlue money given, after fees and refunds', value: html`<span class="fin-num">+ ${moneyExact(c.actblue_cents)}</span>` },
      { label: 'Other money in: checks, cash, loans, transfers', value: html`<span class="fin-num">+ ${moneyExact(c.other_in_cents)}</span>` },
      { label: 'Money out', value: html`<span class="fin-num">\u2212 ${moneyExact(c.out_cents)}</span>` },
      { label: html`<strong>Money in the bank</strong>`, value: html`<strong class="fin-num">${moneyExact(c.total_cents)}</strong>` },
    ]} />
    ${c.opening_cents !== 0 && html`<p class="fin-note">A starting balance already has everything from before its date in it, so older money in and out is not added again.</p>`}
    ${c.opening_cents === 0 && canEdit && (d.starting_set
      // $0 with a date was typed in by someone: a new campaign account. Only offer to change it.
      ? html`<p class="fin-note">The starting balance is $0. If the bank already had money in it, <a href="/finance/ledger?tool=accounts">change it on the account</a>.</p>`
      : html`<p class="fin-note">No starting balance yet. If the bank already had money in it, <a href="/finance/ledger?tool=accounts">add it to the account</a> so this number is right.</p>`)}
    <p class="fin-note">${d.basis === 'paid_out'
      ? `Counting ActBlue gifts once ActBlue sends them to your bank, so this matches the bank statement.${d.on_the_way_cents ? ` ${money(d.on_the_way_cents)} has been given but not paid out yet.` : ''}`
      : 'Counting ActBlue gifts the day the donor gives, so new money shows at once. The bank sees it a few days later.'}
      ${!canEdit && ' Someone who can edit finance can change this.'}</p>
  <//>`;
}

function WeeksChart({ weeks }) {
  if (!weeks.some((w) => w.in_cents || w.out_cents)) return html`<${EmptyState} icon="chart-column" title="No money in or out in the last 12 weeks" />`;
  return html`<${BarChart} categories=${weeks.map((w) => shortDay(w.week))} label="Money in and out by week" yFormat=${axisMoney} height=${240}
    series=${[{ name: 'Money in', tone: 'mint', values: weeks.map((w) => Math.max(0, w.in_cents)) }, { name: 'Money out', tone: 'peach', values: weeks.map((w) => w.out_cents) }]} />`;
}

export function ForecastChart({ f, weeks, height = 280 }) {
  const ws = weeks || f.weeks;
  if (ws && ws.length && ws.every((w) => !w.balance_cents && !w.in_cents && !w.out_cents)) {
    return html`<${EmptyState} icon="chart-line" title="Nothing to forecast yet">Add your bank balance, some money in or a budget and the weeks ahead show here.<//>`;
  }
  if (!ws || !ws.length) return html`<${EmptyState} icon="chart-line" title="Nothing to forecast yet" />`;
  const pts = ws.map((w) => ({ x: shortDay(w.week), y: w.balance_cents }));
  const el = ws.find((w) => w.election);
  const annotations = el ? [{ x: shortDay(el.week), label: 'Election day' }] : [];
  const goal = f.reserve_cents ? { value: f.reserve_cents, label: `Safety cushion ${money(f.reserve_cents)}` } : null;
  return html`<${LineChart} series=${[{ name: 'Money in the bank', tone: 'sage', points: pts }]} yFormat=${axisMoney} annotations=${annotations}
    goal=${goal} height=${height} label="Cash forecast by week" />`;
}
