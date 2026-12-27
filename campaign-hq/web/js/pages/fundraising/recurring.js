// Fundraising, Recurring (/fundraising/recurring): monthly donors. Monthly income over time, who started and who stopped
// each month, how many stop (churn), the typical monthly gift, and the list of active and recently stopped donors.
// Data from /api/fundraising/recurring (crates/fundraising). Needs view_donors.

import { html, useState } from '/js/lib/html.js';
import { Page, Section, Grid, Card, Stat, Badge, Button, EmptyState, Skeleton, Table, List, ListRow, usePhone } from '/js/ui/index.js';
import { useSession } from '/js/lib/store.js';
import { LineChart, BarChart } from '/js/lib/charts.js';
import { useApi } from '/js/lib/api.js';
import { useCss } from '/js/lib/css.js';
import { navigate } from '/js/lib/router.js';
import { money, num, pct, date, plural } from '/js/lib/format.js';
import { LIVE, Ago, LoadError, axisMoney } from './shared.js';

// "Nov", with the year on the first month and on each January: "Jun 2026", "Jul", ..., "Jan 2027".
const monthName = (k, i) => {
  const dt = new Date(k + 'T12:00:00');
  const m = dt.toLocaleDateString('en-US', { month: 'short' });
  return i === 0 || dt.getMonth() === 0 ? `${m} ${dt.getFullYear()}` : m;
};
const PAGE = 25;

export default function RecurringPage() {
  useCss('/css/pages/fundraising.css');
  const phone = usePhone();
  const s = useSession();
  const q = useApi('/api/fundraising/recurring', { live: LIVE });
  const [shown, setShown] = useState(PAGE);
  const [stoppedShown, setStoppedShown] = useState(8);
  const d = q.data;
  if (q.error && !d) return html`<${Page} title="Monthly donors"><${LoadError} error=${q.error} reload=${q.reload} what="monthly donors" /><//>`;
  // Leave out the empty months before the first monthly gift.
  const firstUsed = d ? d.months.findIndex((m) => m.active_end > 0 || m.new > 0) : -1;
  const months = d && firstUsed >= 0 ? d.months.slice(firstUsed) : [];
  return html`<${Page} title="Monthly donors" subtitle="People who give every month, and the income they bring" wide>
    <div class="fr-page">
      <div class="fr-stats4">
        <${Stat} filled size="lg" tone="mint" class="fr-fit" label="Monthly donor income" value=${d ? money(d.monthly_cents) : null} loading=${!d} sub="Each month, from active gifts" />
        <${Stat} label="Monthly donors" value=${d ? num(d.donor_count) : null} loading=${!d} icon="users" tone="lavender" sub="Giving every month right now" />
        <${Stat} label="Average monthly gift" value=${d ? money(d.avg_cents) : null} loading=${!d} icon="coins" tone="butter" sub="Across the active monthly gifts" />
        <${Stat} label="Stopped last month" value=${d ? (d.churn_last_month === null ? 'Not enough yet' : pct(d.churn_last_month, 1)) : null} loading=${!d}
          icon="user-minus" tone="rose" sub="Share of monthly donors who stopped" />
      </div>
      <${Grid} cols=${2} min=${320}>
        <${Card} title="Monthly income over time" subtitle="What active monthly gifts add up to at the end of each month">
          ${!d ? html`<${Skeleton} h=${240} />` : months.length === 0 ? html`<${EmptyState} icon="repeat" title="No monthly donors yet">They show up after someone ticks the monthly box on ActBlue.<//>`
            : html`<${LineChart} yFormat=${axisMoney} label="Monthly income over time" height=${240}
                series=${[{ name: 'Monthly income', points: months.map((m, i) => ({ x: monthName(m.month, i), y: m.monthly_cents })) }]} />`}
        <//>
        <${Card} title="Started and stopped" subtitle="New monthly donors and those who stopped, each month">
          ${!d ? html`<${Skeleton} h=${240} />` : months.length === 0 ? html`<${EmptyState} icon="repeat" title="Nothing to show yet" />`
            : html`<${BarChart} categories=${months.map((m, i) => monthName(m.month, i))} height=${240} yFormat=${(v) => num(v)} label="Monthly donors started and stopped"
                series=${[{ name: 'Started', tone: 'mint', values: months.map((m) => m.new) }, { name: 'Stopped', tone: 'rose', values: months.map((m) => m.cancelled) }]} />`}
        <//>
      <//>
      <${Section} title="Active monthly donors" subtitle=${d ? `${plural(d.donor_count, 'person', 'people')}, ${plural(d.active_count, 'monthly gift', 'monthly gifts')}` : ''}>
        <${Card} flush>
          ${!d ? html`<div class="fr-pad"><${Skeleton} lines=${6} /></div>` : d.items.length === 0 ? html`<${EmptyState} icon="repeat" title="No active monthly donors" />`
            : phone ? html`<${List} inset=${false}>${d.items.slice(0, shown).map((r) => html`<${ListRow} key=${r.id} title=${r.name} subtitle=${`Since ${date(r.started_at)}, ${plural(r.charges, 'gift')}`}
                value=${money(r.monthly_cents)} chevron href=${r.donor_id ? `/fundraising/donors/${r.donor_id}` : undefined} />`)}<//>`
            : html`<${Table} caption="Active monthly donors" rows=${d.items.slice(0, shown)} onRowClick=${(r) => r.donor_id && navigate(`/fundraising/donors/${r.donor_id}`)} columns=${[
                { key: 'name', label: 'Name', render: (r) => html`<strong>${r.name}</strong>` },
                { key: 'monthly_cents', label: 'Each month', num: true, render: (r) => money(r.monthly_cents) },
                { key: 'started_at', label: 'Since', render: (r) => date(r.started_at) },
                { key: 'charges', label: 'Gifts so far', num: true, render: (r) => num(r.charges) },
                { key: 'last_charge_at', label: 'Last gift', render: (r) => html`<${Ago} at=${r.last_charge_at} />` },
                { key: 'refcode', label: 'Came through', render: (r) => r.refcode || html`<span class="fr-muted">No link tag</span>` },
              ]} />`}
          ${d && d.items.length > shown && html`<div class="fr-more"><${Button} size="sm" icon="chevron-down" onClick=${() => setShown(shown + PAGE)}>
            Show ${Math.min(PAGE, d.items.length - shown)} more of ${num(d.items.length - shown)} left<//></div>`}
        <//>
      <//>
      ${d && d.cancelled_recent.length > 0 && html`<${Section} class="fr-wrap-head" title="Stopped lately" subtitle="Worth a thank-you call, or an ask to start again"
        action=${s.can('use_call_time') && html`<${Button} size="sm" icon="phone" href="/fundraising/calltime?new=lapsed_monthly">Make a call list<//>`}>
        <${Card} flush><${List} inset=${false}>${d.cancelled_recent.slice(0, stoppedShown).map((r) => html`<${ListRow} key=${r.id} title=${r.name}
          subtitle=${`Gave ${money(r.amount_cents)} a month for ${plural(r.charges, 'month')}. Stopped ${date(r.cancelled_at)}.`}
          trailing=${html`<${Badge} tone="rose">Stopped<//>`} chevron href=${r.donor_id ? `/fundraising/donors/${r.donor_id}` : undefined} />`)}<//>
          ${d.cancelled_recent.length > stoppedShown && html`<div class="fr-more"><${Button} size="sm" icon="chevron-down" onClick=${() => setStoppedShown(d.cancelled_recent.length)}>
            Show all ${num(d.cancelled_recent.length)}<//></div>`}<//>
      <//>`}
    </div>
  <//>`;
}
