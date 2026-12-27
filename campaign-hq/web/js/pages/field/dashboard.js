// Field dashboard (/field): doors knocked, contact rate, support, doors by day, progress per walk list and per
// volunteer. Everyone signed in sees the totals; viewers get no list or volunteer names (the server leaves them out).

import { html } from '/js/lib/html.js';
import { Page, Grid, Card, Stat, Section, Button, usePhone, Skeleton, EmptyState, Progress, Table, Badge, Callout } from '/js/ui/index.js';
import { useApi } from '/js/lib/api.js';
import { useSession } from '/js/lib/store.js';
import { navigate } from '/js/lib/router.js';
import { useCss } from '/js/lib/css.js';
import { BarChart, Donut } from '/js/lib/charts.js';
import { num, pct, date, relTime, plural } from '/js/lib/format.js';
import { RESULT_TONE } from './shared.js';

const SUPPORT_TONES = ['mint', 'sage', 'butter', 'peach', 'rose'];
const SUPPORT_LABELS = ['Strong yes', 'Leaning yes', 'Undecided', 'Leaning no', 'Strong no'];

export default function FieldDashboard() {
  useCss('/css/pages/field.css');
  const s = useSession();
  const r = useApi('/api/field/dashboard', { live: ['field.*'] });
  const manage = s.can('edit_fundraising');
  const small = usePhone();
  const d = r.data;
  // On a phone the two buttons would not fit side by side, and a spreadsheet is a computer job.
  const actions = html`${manage && html`<${Button} href="/field/universe" icon="funnel">Make walk lists<//>`}
    ${!small && s.can('export_data') && d && d.knocked > 0 && html`<${Button} variant="ghost" icon="download" href="/api/field/export.csv" download>Download results<//>`}`;
  if (r.error) return html`<${Page} title="Field"><${EmptyState} icon="triangle-alert" title="The field numbers could not load">${r.error.message}<//><//>`;
  if (!d) return html`<${Page} title="Field"><${Skeleton} lines=${8} /><//>`;
  if (d.voters === 0 && d.knocked === 0) {
    return html`<${Page} title="Field" subtitle="Door knocking from your own voter file, on your volunteers' phones.">
      <${EmptyState} icon="door-open" title="Start with the voter file"
        action=${manage && html`<${Button} href="/field/voters" icon="upload">Import the voter file<//>`}>
        In Colorado the Secretary of State sells the statewide voter list and vote history for about $50 each. Import them here, pick who to talk to and cut walk lists.
      <//>
    <//>`;
  }
  const days = d.by_day || [];
  const supportData = d.support.map((n, i) => ({ label: SUPPORT_LABELS[i], value: n, tone: SUPPORT_TONES[i] }));
  const supportTotal = d.support.reduce((a, b) => a + b, 0);
  return html`<${Page} title="Field" subtitle="Door knocking results, as they come in from the phones." actions=${actions}>
    <div class="fld-page">
      <${Grid} min=${200}>
        <${Stat} label="Doors knocked" value=${num(d.knocked)} sub=${`Of ${num(d.doors_on_lists)} doors on open walk lists`} icon="door-open" tone="sand" />
        <${Stat} label="Contact rate" value=${pct(d.contact_rate)} sub=${`${plural(d.talked, 'door')} where someone talked`} icon="users" tone="mint" />
        <${Stat} label="People talked to" value=${num(d.people_talked)} sub="Voters with a Talked result" icon="user-round" tone="sky" />
        <${Stat} label="Voters on file" value=${num(d.voters)} sub="From the imported voter file" icon="vote" tone="lavender" />
      <//>
      <${Grid} cols=${2} min=${320}>
        <${Card} title="Doors by day" subtitle="Last 60 days with knocks">
          <${BarChart} label="Doors by day" categories=${days.map((x) => date(x.date))} height=${220}
            series=${[{ name: 'Doors', values: days.map((x) => x.doors), tone: 'sand' }, { name: 'Talked', values: days.map((x) => x.talked), tone: 'mint' }]} />
        <//>
        <${Card} title="Support" subtitle=${supportTotal ? `Latest score for ${plural(supportTotal, 'voter')}` : 'No support scores yet'}>
          ${supportTotal ? html`<${Donut} data=${supportData} centerLabel="Scored" label="Support from 1 (strong yes) to 5 (strong no)" />` : html`<p class="fld-muted">Scores show here once volunteers mark them at the door.</p>`}
        <//>
      <//>
      <${Card} title="What happened at the door">
        <div class="fld-bars">${(d.by_result || []).map((x) => {
          const max = Math.max(1, ...d.by_result.map((y) => y.n));
          return html`<div class="fld-bar" key=${x.result}>
            <span class="fld-bar__label">${x.label}</span>
            <span class="fld-bar__track" role="img" aria-label=${`${x.label}: ${x.n}`}><span class="fld-bar__fill" data-tone=${RESULT_TONE[x.result]} style=${{ width: `${Math.max(2, Math.round((x.n / max) * 100))}%` }}></span></span>
            <span class="fld-bar__n">${num(x.n)}</span>
          </div>`;
        })}</div>
      <//>
      ${d.lists.length > 0 && html`<${Section} title="Walk lists">
        <${Card} flush>
          <${Table} rowKey=${(l, i) => l.id || i} onRowClick=${manage ? (l) => l.id && navigate(`/field/lists/${l.id}`) : undefined}
            columns=${[
              { key: 'name', label: 'List', render: (l) => l.name || 'A walk list' },
              { key: 'assignee_name', label: 'Walked by', render: (l) => l.assignee_name || (l.id ? 'Nobody yet' : '') },
              { key: 'progress', label: 'Doors done', render: (l) => html`<${Progress} value=${l.knocked} max=${l.doors} label=${`${l.knocked} of ${l.doors}`} />` },
              { key: 'talked', label: 'Talked', num: true, render: (l) => num(l.talked) },
              { key: 'due_date', label: 'Due', render: (l) => (l.due_date ? date(l.due_date) : '') },
            ]} rows=${d.lists} />
        <//>
      <//>`}
      ${d.volunteers.length > 0 && html`<${Section} title="Volunteers">
        <${Card} flush>
          <${Table} rowKey="name" columns=${[
            { key: 'name', label: 'Volunteer' },
            { key: 'doors', label: 'Doors', num: true, render: (v) => num(v.doors) },
            { key: 'talked', label: 'Talked', num: true, render: (v) => num(v.talked) },
            { key: 'rate', label: 'Contact rate', num: true, render: (v) => pct(v.doors ? v.talked / v.doors : 0) },
            { key: 'last_at', label: 'Last door', render: (v) => relTime(v.last_at) },
          ]} rows=${d.volunteers} />
        <//>
      <//>`}
      ${s.user && s.user.role === 'viewer' && html`<${Callout} icon="lock">Names of voters, lists and volunteers stay with the campaign team.<//>`}
      ${s.can('use_team') && html`<p class="fld-small"><${Badge} tone="sand">Tip<//> Your own lists are under My lists, ready for your phone.</p>`}
    </div>
  <//>`;
}
