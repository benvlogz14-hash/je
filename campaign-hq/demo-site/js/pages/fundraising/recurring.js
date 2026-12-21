// Fundraising, Recurring (/fundraising/recurring): monthly donors. Monthly income over time, who started and who stopped
// each month, how many stop (churn), the typical monthly gift, and the list of active and recently stopped donors.
// Data from /api/fundraising/recurring (crates/fundraising). Needs view_donors.

import { html } from '../../lib/html.js';
import { Page, Section, Grid, Card, Stat, Badge, EmptyState, Skeleton, Table, List, ListRow, usePhone } from '../../ui/index.js';
import { LineChart, BarChart } from '../../lib/charts.js';
import { useApi } from '../../lib/api.js';
import { useCss } from '../../lib/css.js';
import { navigate } from '../../lib/router.js';
import { money, num, pct, date, plural } from '../../lib/format.js';
import { LIVE, Ago, LoadError, axisMoney } from './shared.js';

const monthName = (k) => new Date(k + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', year: '2-digit' });

export default function RecurringPage() {
  useCss('/css/pages/fundraising.css');
  const phone = usePhone();
  const q = useApi('/api/fundraising/recurring', { live: LIVE });
  const d = q.data;
  if (q.error && !d) return html`<${Page} title="Monthly donors"><${LoadError} error=${q.error} reload=${q.reload} what="monthly donors" /><//>`;
  // Leave out the empty months before the first monthly gift.
  const firstUsed = d ? d.months.findIndex((m) => m.active_end > 0 || m.new > 0) : -1;
  const months = d && firstUsed >= 0 ? d.months.slice(firstUsed) : [];
  return html`<${Page} title="Monthly donors" subtitle="People who give every month, and the income they bring" wide>
    <div class="fr-page">
      <${Grid} cols=${4} min=${190}>
        <${Stat} filled size="lg" tone="mint" label="Monthly donor income" value=${d ? money(d.monthly_cents) : null} loading=${!d} sub="Each month, from active gifts" />
        <${Stat} label="Monthly donors" value=${d ? num(d.active_count) : null} loading=${!d} icon="users" tone="lavender" />
        <${Stat} label="Typical monthly gift" value=${d ? money(d.avg_cents) : null} loading=${!d} icon="coins" tone="butter" />
        <${Stat} label="Stopped last month" value=${d ? (d.churn_last_month === null ? '\u2013' : pct(d.churn_last_month, 1)) : null} loading=${!d}
          icon="user-minus" tone="rose" sub="Share of monthly donors who stopped" />
      <//>
      <${Grid} cols=${2} min=${320}>
        <${Card} title="Monthly income over time" subtitle="What active monthly gifts add up to at the end of each month">
          ${!d ? html`<${Skeleton} h=${240} />` : months.length === 0 ? html`<${EmptyState} icon="repeat" title="No monthly donors yet">They show up after someone ticks the monthly box on ActBlue.<//>`
            : html`<${LineChart} yFormat=${axisMoney} label="Monthly income over time" height=${240}
                series=${[{ name: 'Monthly income', points: months.map((m) => ({ x: monthName(m.month), y: m.monthly_cents })) }]} />`}
        <//>
        <${Card} title="Started and stopped" subtitle="New monthly donors and those who stopped, each month">
          ${!d ? html`<${Skeleton} h=${240} />` : months.length === 0 ? html`<${EmptyState} icon="repeat" title="Nothing to show yet" />`
            : html`<${BarChart} categories=${months.map((m) => monthName(m.month))} height=${240} yFormat=${(v) => num(v)} label="Monthly donors started and stopped"
                series=${[{ name: 'Started', tone: 'mint', values: months.map((m) => m.new) }, { name: 'Stopped', tone: 'rose', values: months.map((m) => m.cancelled) }]} />`}
        <//>
      <//>
      <${Section} title="Active monthly donors" subtitle=${d ? plural(d.active_count, 'person', 'people') : ''}>
        <${Card} flush>
          ${!d ? html`<div class="fr-pad"><${Skeleton} lines=${6} /></div>` : d.items.length === 0 ? html`<${EmptyState} icon="repeat" title="No active monthly donors" />`
            : phone ? html`<${List} inset=${false}>${d.items.map((r) => html`<${ListRow} key=${r.id} title=${r.name} subtitle=${`Since ${date(r.started_at)} · ${plural(r.charges, 'gift')}`}
                value=${money(r.monthly_cents)} chevron href=${r.donor_id ? `/fundraising/donors/${r.donor_id}` : undefined} />`)}<//>`
            : html`<${Table} caption="Active monthly donors" rows=${d.items} onRowClick=${(r) => r.donor_id && navigate(`/fundraising/donors/${r.donor_id}`)} columns=${[
                { key: 'name', label: 'Name', render: (r) => html`<strong>${r.name}</strong>` },
                { key: 'monthly_cents', label: 'Each month', num: true, render: (r) => money(r.monthly_cents) },
                { key: 'started_at', label: 'Since', render: (r) => date(r.started_at) },
                { key: 'charges', label: 'Gifts so far', num: true, render: (r) => num(r.charges) },
                { key: 'last_charge_at', label: 'Last gift', render: (r) => html`<${Ago} at=${r.last_charge_at} />` },
                { key: 'refcode', label: 'Came through', render: (r) => r.refcode || html`<span class="fr-muted">No link tag</span>` },
              ]} />`}
        <//>
      <//>
      ${d && d.cancelled_recent.length > 0 && html`<${Section} title="Stopped lately" subtitle="Worth a thank-you call, or an ask to start again">
        <${Card} flush><${List} inset=${false}>${d.cancelled_recent.map((r) => html`<${ListRow} key=${r.id} title=${r.name}
          subtitle=${`Gave ${money(r.amount_cents)} a month for ${plural(r.charges, 'month')}. Stopped ${date(r.cancelled_at)}.`}
          trailing=${html`<${Badge} tone="rose">Stopped<//>`} chevron href=${r.donor_id ? `/fundraising/donors/${r.donor_id}` : undefined} />`)}<//><//>
      <//>`}
    </div>
  <//>`;
}
