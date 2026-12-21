// Automations, Insights: how messaging is doing. Messages in and out per day, how much the automations answer,
// how fast people hear back, where new people come from, how each flow does (with a funnel for one), growth tools,
// broadcasts, money raised through messages, and opt-outs.

import { html, useState } from '../../lib/html.js';
import { useApi } from '../../lib/api.js';
import { useCss } from '../../lib/css.js';
import { useSession } from '../../lib/store.js';
import { navigate } from '../../lib/router.js';
import { num, pct, money, plural, relTime } from '../../lib/format.js';
import { LineChart, Donut, Funnel, BarList } from '../../lib/charts.js';
import { Page, Grid, Stat, Card, DateRange, Select, Table, EmptyState, Skeleton, Badge, rangeFor } from '../../ui/index.js';
import { KINDS } from './growth.js';

const series = (days, values) => days.map((x, i) => ({ x, y: values[i] || 0 }));
const minutes = (m) => (m == null ? 'None' : m < 1 ? 'Under a minute' : m < 60 ? `${Math.round(m)} min` : m < 1440 ? `${(m / 60).toFixed(1)} hours` : `${(m / 1440).toFixed(1)} days`);

/** A number with its word, so the small tables still read when they drop their header row on narrow screens. */
const nw = (n, word) => html`<span class="bc-numword">${n}<small>${word}</small></span>`;

export default function InsightsPage() {
  useCss('/css/pages/broadcasts.css');
  const session = useSession();
  const showMoney = session.can('view_money');
  const [range, setRange] = useState({ preset: '30d', ...rangeFor('30d') });
  const [flow, setFlow] = useState('');
  const r = useApi('/api/broadcasts/insights', { params: { from: range.from, to: range.to, flow: flow || null }, live: ['inbox.*', 'flows.*', 'broadcasts.*', 'growth.*'] });
  const d = r.data;
  const loading = r.loading && !d;
  const toolbar = html`<div class="bc-bar"><${DateRange} value=${range} presets=${['7d', '30d', 'mtd', 'qtd', 'ytd', 'custom']}
    onChange=${(v) => setRange(v.from ? v : { ...v, ...rangeFor('30d') })} /></div>`;

  if (r.error && !d) {
    return html`<${Page} title="Insights" toolbar=${toolbar}><${EmptyState} icon="chart-line" title="These numbers could not be loaded">${r.error.message}<//><//>`;
  }
  const m = (d && d.messages) || {};
  const days = (d && d.days) || [];
  const totalOut = (m.total_auto || 0) + (m.total_team || 0);
  const flows = (d && d.flows) || [];
  const flowOptions = flows.map((f) => ({ value: f.id, label: f.name }));

  return html`<${Page} title="Insights" subtitle="How the messaging is doing, and what it raises." toolbar=${toolbar}>
    <${Grid} min=${190} cols=${4}>
      <${Stat} filled size="lg" tone="lavender" icon="messages-square" label="Messages from supporters" loading=${loading} value=${d && num(m.total_in || 0)}
        trend=${d && m.in} sub=${d && `${num(totalOut)} sent back, ${pct(d.automation_share || 0)} of them by automations`} style=${{ gridColumn: '1 / -1' }} />
      <${Stat} icon="clock" label="Typical first reply" loading=${loading} value=${d && minutes(d.median_first_reply_minutes)} sub=${d && `Middle of ${plural(d.replies_measured || 0, 'conversation')}`} goodWhen="down" />
      <${Stat} icon="user-plus" label="New people" loading=${loading} value=${d && num(d.new_contacts || 0)} trend=${d && d.new_per_day} sub=${d && `${num(d.people_total || 0)} in all`} />
      ${showMoney ? html`<${Stat} icon="hand-coins" label="Raised through messages" loading=${loading} value=${d && money((d.money && d.money.raised_cents) || 0)} sub=${d && plural((d.money && d.money.gifts) || 0, 'gift')} />`
        : html`<${Stat} icon="workflow" label="Flows run" loading=${loading} value=${d && num(flows.reduce((t, f) => t + (f.runs || 0), 0))} />`}
      <${Stat} icon="ban" label="Opted out" loading=${loading} value=${d && num(d.optouts_total || 0)} trend=${d && d.optouts} goodWhen="down" />
    <//>

    <div class="bc-two">
      <${Card} title="Messages per day" subtitle="From supporters, and what we sent back">
        ${loading ? html`<${Skeleton} h=${240} />` : html`<${LineChart} label="Messages per day" height=${240}
          series=${[{ name: 'From supporters', points: series(days, m.in) }, { name: 'By automations', points: series(days, m.out_auto) }, { name: 'By the team', points: series(days, m.out_team) }]} />`}
      <//>
      <${Card} title="Where new people came from">
        ${loading ? html`<${Skeleton} h=${240} />` : d.new_by_source.length ? html`<${Donut} label="Where new people came from" data=${d.new_by_source} centerValue=${num(d.new_contacts)} centerLabel="new" />`
          : html`<${EmptyState} icon="user-plus" title="Nobody new in these dates">Try a longer range.<//>`}
      <//>
    </div>

    <${Card} title="Flows" subtitle="Started in these dates" flush>
      <${Table} rows=${flows} loading=${loading} onRowClick=${(f) => navigate(`/automations/flows/${f.id}`)}
        columns=${[
          { key: 'name', label: 'Flow', render: (f) => html`<strong>${f.name}</strong>` },
          { key: 'status', label: '', render: (f) => (f.status === 'live' ? html`<${Badge} tone="mint" dot>On<//>` : html`<${Badge} tone="slate">${f.status === 'draft' ? 'Draft' : 'Paused'}<//>`) },
          { key: 'runs', label: 'Started', num: true, render: (f) => num(f.runs) },
          { key: 'people', label: 'People', num: true, render: (f) => num(f.people) },
          { key: 'completion_rate', label: 'Finished', num: true, render: (f) => (f.completion_rate == null ? 'None' : pct(f.completion_rate)) },
          ...(showMoney ? [{ key: 'raised_cents', label: 'Raised', num: true, render: (f) => (f.raised_cents ? money(f.raised_cents) : 'None') }] : []),
        ]}
        empty=${html`<${EmptyState} icon="workflow" title="No flows yet">Flows you build show here with how far people get.<//>`} />
    <//>

    <${Card} title=${d && d.funnel ? `How far people get in ${d.funnel.name}` : 'How far people get in a flow'}
      action=${flowOptions.length > 0 && html`<${Select} value=${flow || (d && d.funnel_flow) || ''} onChange=${setFlow} options=${flowOptions} aria-label="Pick a flow" />`}>
      ${loading ? html`<${Skeleton} h=${200} />` : d.funnel && d.funnel.steps.length ? html`<${Funnel} label="Flow funnel" steps=${d.funnel.steps} />`
        : html`<${EmptyState} icon="filter" title="No one has gone through a flow in these dates">Pick another flow or a longer range.<//>`}
    <//>

    <div class="bc-two">
      <${Card} title="Growth tools" flush>
        <${Table} rows=${(d && d.growth) || []} loading=${loading} dense onRowClick=${() => navigate('/automations/growth')}
          columns=${[
            { key: 'name', label: 'Tool', render: (g) => html`<span class="bc-cell"><strong>${g.name}</strong><span class="bc-muted">${(KINDS[g.kind] || {}).title || g.kind}</span></span>` },
            { key: 'trigger_hits', label: 'Started', num: true, render: (g) => nw(num(g.trigger_hits), 'started') },
            { key: 'clicks', label: 'Taps', num: true, render: (g) => nw(num(g.clicks), 'taps') },
            ...(showMoney ? [{ key: 'raised_cents', label: 'Raised', num: true, render: (g) => nw(money(g.raised_cents || 0), 'raised') }] : []),
          ]}
          empty=${html`<${EmptyState} icon="message-circle" title="No growth tools yet">Make one on Growth tools.<//>`} />
      <//>
      <${Card} title="Broadcasts" flush>
        <${Table} rows=${(d && d.broadcasts) || []} loading=${loading} dense onRowClick=${(b) => navigate(`/automations/broadcasts/${b.id}`)}
          columns=${[
            { key: 'name', label: 'Broadcast', render: (b) => html`<span class="bc-cell"><strong>${b.name}</strong><span class="bc-muted">${b.started_at ? relTime(b.started_at) : ''}</span></span>` },
            { key: 'sent', label: 'Sent', num: true, render: (b) => nw(num((b.stats && b.stats.sent) || 0), 'sent') },
            { key: 'read', label: 'Read', num: true, render: (b) => (b.stats && b.stats.sent ? nw(pct((b.stats.read || 0) / b.stats.sent), 'read') : '') },
            ...(showMoney ? [{ key: 'raised', label: 'Raised', num: true, render: (b) => nw(money((b.stats && b.stats.raised_cents) || 0), 'raised') }] : []),
          ]}
          empty=${html`<${EmptyState} icon="megaphone" title="No broadcasts sent in these dates" />`} />
      <//>
    </div>

    ${showMoney && d && d.money && html`<div class="bc-two">
      <${Card} title="Money by what caused it">
        ${loading ? html`<${Skeleton} h=${200} />` : d.money.by_source.length ? html`<${BarList} data=${d.money.by_source.map((x) => ({ label: x.label || x.source_type, value: x.raised_cents }))} format=${money} />`
          : html`<${EmptyState} icon="hand-coins" title="No gifts through messages yet">Donate buttons in flows and broadcasts are tracked per person.<//>`}
      <//>
      <${Card} title="Money by link tag">
        ${loading ? html`<${Skeleton} h=${200} />` : d.money.by_refcode.length ? html`<${BarList} data=${d.money.by_refcode.map((x) => ({ label: x.refcode || 'No link tag', value: x.raised_cents }))} format=${money} />`
          : html`<${EmptyState} icon="tag" title="No link tags yet" />`}
      <//>
    </div>`}

    <${Card} title="Opt-outs per day" subtitle="People who asked not to get messages. They are never messaged again.">
      ${loading ? html`<${Skeleton} h=${180} />` : html`<${LineChart} label="Opt-outs per day" height=${180} series=${[{ name: 'Opted out', tone: 'rose', points: series(days, d.optouts) }]} />`}
    <//>
  <//>`;
}
