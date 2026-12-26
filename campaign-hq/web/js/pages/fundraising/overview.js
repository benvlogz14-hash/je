// Fundraising, Overview (/fundraising): the big numbers, money raised per day against the pace a goal needs, the best
// link tags, the latest gifts, goals, when people give, and the rules to watch. Data from /api/fundraising/* (crates/fundraising).
// Everyone signed in sees this page; people without view_donors see "A donor" instead of names (the server blanks them).

import { html, useState, useMemo } from '/js/lib/html.js';
import {
  Page, Section, Grid, Card, Stat, Button, Badge, EmptyState, Skeleton, List, ListRow, GoalBar, Segmented, DateRange,
  Sheet, Field, Input, Select, MoneyInput, DateInput, Toggle, Menu, IconButton, Callout, Progress, toast, confirm, usePhone,
} from '/js/ui/index.js';
import { LineChart, BarList, Heatmap, BarChart } from '/js/lib/charts.js';
import { api, useApi } from '/js/lib/api.js';
import { useSession } from '/js/lib/store.js';
import { useCss } from '/js/lib/css.js';
import { money, moneyExact, num, pct, date, plural, relTime, todayKey } from '/js/lib/format.js';
import { LIVE, useRange, change, axisMoney, LoadError, Ago, headBits, stateName } from './shared.js';
import { overWords } from '/js/pages/finance/shared.js';
import { FieldCard } from '/js/pages/imports/field.js';

const KIND_LABEL = { amount: 'Money raised', donors: 'People who gave', new_donors: 'First-time donors', recurring: 'Monthly donor income' };
const isMoneyGoal = (k) => k === 'amount' || k === 'recurring';
const goalFmt = (g) => (v) => (isMoneyGoal(g.kind) ? money(v) : num(v));

export default function FundraisingOverview() {
  const phone = usePhone();
  useCss('/css/pages/fundraising.css');
  const s = useSession();
  const { range, setRange, params, by, days } = useRange();
  // What the changes on the number cards are against: the same number of days just before the ones picked.
  const before = range.preset === 'all' ? '' : days === 1 ? 'the day before' : `the ${num(days)} days before`;
  const canEdit = s.can('edit_fundraising');
  const [split, setSplit] = useState('none');
  const sum = useApi('/api/fundraising/summary', { params, live: LIVE });
  const series = useApi('/api/fundraising/series', { params: { ...params, by, split }, live: LIVE });
  const spark = useApi('/api/fundraising/series', { params: { ...params, by } , live: LIVE, skip: split === 'none' });
  const goals = useApi('/api/fundraising/goals/active', { live: LIVE });
  const d = sum.data;
  const p = d && d.prev;
  const mainSeries = split === 'none' ? series.data : spark.data;
  const trend = mainSeries && mainSeries.series[0] ? mainSeries.series[0].cents : [];
  const pinned = goals.data && (goals.data.items.find((g) => g.pinned && g.kind === 'amount') || goals.data.items.find((g) => g.kind === 'amount'));
  const [goalOpen, setGoalOpen] = useState(null);

  return html`<${Page} title="Fundraising" subtitle=${s.campaign && s.campaign.name ? `How ${s.campaign.name} is doing` : 'How the fundraising is doing'} wide
    ...${headBits(phone, canEdit && html`<${Button} icon="link" href="/fundraising/refcodes?build=1">Make a donate link<//>`,
      html`<${DateRange} value=${range} onChange=${setRange} />`)}>
    <div class="fr-page">
      ${sum.error && !d ? html`<${LoadError} error=${sum.error} reload=${sum.reload} what="the numbers" />` : html`
      <div class="fr-stats">
        <${Stat} filled size="lg" tone="mint" label="Money raised" value=${d ? money(d.raised_cents) : null} loading=${!d}
          delta=${d ? change(d.raised_cents, p && p.raised_cents) : null} deltaLabel=${d && before && change(d.raised_cents, p && p.raised_cents) !== null ? `vs ${before}` : undefined} trend=${trend}
          sub=${d ? raisedSub(d) : ''} class="fr-stats__key fr-fit" />
        <${Stat} label="People who gave" value=${d ? num(d.donors) : null} loading=${!d} icon="users" tone="mint"
          delta=${d ? change(d.donors, p && p.donors) : null} href=${s.can('view_donors') ? '/fundraising/donors' : undefined} />
        <${Stat} label="First-time donors" value=${d ? num(d.new_donors) : null} loading=${!d} icon="user-plus" tone="sky"
          delta=${d ? change(d.new_donors, p && p.new_donors) : null} />
        <${Stat} label="Typical gift" value=${d ? money(d.median_cents) : null} loading=${!d} icon="coins" tone="butter"
          sub=${d ? `Average ${money(d.avg_cents)}` : ''} />
        <${Stat} label="Monthly donor income" value=${d ? money(d.recurring_monthly_cents) : null} loading=${!d} icon="repeat" tone="lavender"
          delta=${d ? change(d.recurring_monthly_cents, p && p.recurring_monthly_cents) : null}
          href=${s.can('view_donors') ? '/fundraising/recurring' : undefined} />
        <${Stat} label="You keep" value=${d ? money(d.net_cents) : null} loading=${!d} icon="piggy-bank" tone="sage"
          sub=${d ? `After ${moneyExact(d.fees_cents)} in ActBlue fees` : ''} />
        <${Stat} label="From gifts of $200 or less" value=${d ? pct(d.small_dollar_share) : null} loading=${!d} icon="hand-coins" tone="peach"
          sub=${d && before && p && p.gifts > 0 ? `${pct(p.small_dollar_share)} in ${before}` : 'Share of the money from small gifts'} />
      </div>
      ${d && html`<p class="fr-small">Money raised counts ${d.includes}${before ? ` The arrows compare these dates with ${before}.` : ''}${d.in_kind_cents ? ` Goods and services given: ${money(d.in_kind_cents)}.` : ''}</p>`}`}

      <${Card} class="fr-wrap-card" title="Money raised over time" subtitle=${pinned ? `The dashed line is what each ${by} needs to reach ${pinned.name}` : 'Each bar of time adds up the gifts in it'}
        action=${html`<${Segmented} size="sm" label="Split by" value=${split} onChange=${setSplit} options=${[
          { value: 'none', label: 'In all' }, { value: 'refcode', label: 'Link tag' }, { value: 'recurring', label: 'Monthly' }, { value: 'donor_type', label: 'New or not' },
        ]} />`}>
        ${series.loading && !series.data ? html`<${Skeleton} h=${260} />` : series.data ? html`<${RaisedChart} data=${series.data} goal=${pinned} by=${by} />` : null}
      <//>

      <${Grid} cols=${3} min=${300}>
        <${TopTags} params=${params} />
        <${LatestGifts} />
        <${Goals} data=${goals.data} loading=${goals.loading && !goals.data} canEdit=${canEdit} onNew=${() => setGoalOpen({})} onEdit=${setGoalOpen} reload=${goals.reload} />
      </${Grid}>

      <${Patterns} params=${params} />
      <${FieldCard} compact />
      ${s.can('view_money') && html`<${Rules} />`}
    </div>
    ${goalOpen && html`<${GoalSheet} goal=${goalOpen} onClose=${() => setGoalOpen(null)} onSaved=${() => { setGoalOpen(null); goals.reload(); }} />`}
  <//>`;
}

/** "12 gifts, $800 by check or cash, $50 in refunds taken off": only the parts there are. */
function raisedSub(d) {
  return [plural(d.gifts, 'gift'), d.offline_cents > 0 && `${money(d.offline_cents)} by check or cash`,
    d.refunds_cents > 0 && `${money(d.refunds_cents)} in refunds taken off`].filter(Boolean).join(', ');
}

function RaisedChart({ data, goal, by }) {
  const xs = data.buckets;
  const fmtX = (k) => (by === 'month' ? new Date(k + 'T12:00:00').toLocaleDateString('en-US', { month: 'short' }) : date(k));
  const series = data.series.map((s) => ({ name: s.label, points: s.cents.map((c, i) => ({ x: fmtX(xs[i]), y: c })) }));
  const perBucket = by === 'day' ? 1 : by === 'week' ? 7 : 30;
  const g = goal && goal.pace_needed_per_day > 0 ? { value: goal.pace_needed_per_day * perBucket, label: `Needed per ${by}: ${money(goal.pace_needed_per_day * perBucket)}` } : null;
  if (!series.length || series.every((s) => s.points.every((pt) => !pt.y))) {
    return html`<${EmptyState} icon="chart-line" title="No gifts in these dates">Pick a longer stretch of time, or check that ActBlue is connected. Checks and cash are added on Finance.<//>`;
  }
  return html`<${LineChart} series=${series} yFormat=${axisMoney} goal=${g} stacked=${series.length > 1} area label="Money raised over time" height=${280} />`;
}

function TopTags({ params }) {
  const q = useApi('/api/fundraising/refcodes', { params, live: LIVE });
  const items = q.data ? q.data.items.filter((r) => r.raised_cents > 0).slice(0, 10) : [];
  return html`<${Card} title="Best link tags" subtitle="Which ActBlue links people gave through" action=${html`<${Button} size="sm" variant="ghost" href="/fundraising/refcodes" iconRight="chevron-right">All<//>`}>
    ${q.loading && !q.data ? html`<${Skeleton} lines=${5} />`
      : items.length === 0 ? html`<${EmptyState} icon="tag" title="No link tags yet">Add a link tag to your donate links to see what works.<//>`
      : html`<${BarList} data=${items.map((r) => ({ label: r.code ? (r.has_label ? r.label : r.code) : 'No link tag', value: r.raised_cents }))} format=${money} label="Money raised by link tag" />`}
  <//>`;
}

function LatestGifts() {
  const q = useApi('/api/fundraising/latest', { params: { limit: 8 }, live: ['actblue.*'] });
  const items = q.data ? q.data.items : [];
  return html`<${Card} title="Latest gifts" subtitle="On ActBlue, the moment it tells us" flush>
    ${q.loading && !q.data ? html`<div class="fr-pad"><${Skeleton} lines=${6} /></div>`
      : items.length === 0 ? html`<${EmptyState} icon="gift" title="No gifts yet">Gifts show up here as they come in.<//>`
      : html`<${List} inset=${false}>${items.map((g) => html`<${ListRow} key=${g.lineitem_id}
          title=${g.name} subtitle=${html`${g.refcode_label || g.refcode || 'No link tag'}, <${Ago} at=${g.paid_at} />`}
          href=${g.donor_id ? `/fundraising/donors/${g.donor_id}` : undefined}
          value=${html`<span class="fr-amount">${money(g.amount_cents)}</span>${g.recurring && html`<${Badge} tone="lavender">Monthly<//>`}${g.status !== 'paid' && html`<${Badge} tone="rose">Refunded<//>`}`} />`)}<//>`}
  <//>`;
}

function Goals({ data, loading, canEdit, onNew, onEdit, reload }) {
  const items = data ? data.items : [];
  const remove = async (g) => {
    if (!(await confirm({ title: `Delete the goal "${g.name}"?`, body: 'This only removes the goal. No gifts change.', confirmLabel: 'Delete goal', danger: true }))) return;
    await api.del(`/api/fundraising/goals/${g.id}`);
    toast('Goal deleted.');
    reload();
  };
  return html`<${Card} title="Goals" subtitle="Progress and the pace you need"
    action=${canEdit && html`<${Button} size="sm" icon="plus" onClick=${onNew}>New goal<//>`}>
    ${loading ? html`<${Skeleton} lines=${4} />`
      : items.length === 0 ? html`<${EmptyState} icon="goal" title="No goals running"
          action=${canEdit && html`<${Button} variant="primary" icon="plus" onClick=${onNew}>Set a goal<//>`}>A goal shows the pace you need each day.<//>`
      : html`<div class="fr-goals">${items.map((g) => html`<div key=${g.id} class="fr-goal">
          <div class="fr-goal__head">
            <strong>${g.name}</strong>
            ${g.done ? html`<${Badge} tone="good">Reached<//>` : g.on_track ? html`<${Badge} tone="good" dot>On track<//>` : html`<${Badge} tone="warn" dot>Behind<//>`}
            ${canEdit && html`<${Menu} label=${`Goal options for ${g.name}`} align="end" trigger=${html`<${IconButton} icon="ellipsis" label="Goal options" size="sm" />`}
              items=${[{ label: 'Edit goal', icon: 'pencil', onClick: () => onEdit(g) }, { label: g.pinned ? 'Unpin from the chart' : 'Show on the chart', icon: 'pin', onClick: async () => { await api.patch(`/api/fundraising/goals/${g.id}`, { pinned: !g.pinned }); reload(); } }, { label: 'Delete goal', icon: 'trash-2', danger: true, onClick: () => remove(g) }]} />`}
          </div>
          ${isMoneyGoal(g.kind)
            ? html`<${GoalBar} value=${g.progress} goal=${g.target} tone="mint" format=${goalFmt(g)}
                markers=${g.planned_to_date > 0 && !g.done ? [{ value: g.planned_to_date, label: 'Planned by now' }] : []} />`
            : html`<${Progress} value=${g.progress} max=${g.target} tone="mint" label=${`${num(g.progress)} of ${num(g.target)} ${KIND_LABEL[g.kind].toLowerCase()}`} />`}
          <p class="fr-goal__pace">${goalPace(g)}</p>
        </div>`)}</div>`}
  <//>`;
}

function goalPace(g) {
  const f = goalFmt(g);
  if (g.done) return `Reached ${f(g.progress)}. Nice work.`;
  if (!g.active) return `Starts ${date(g.start_date)}.`;
  const days = g.days_left === 1 ? 'today is the last day' : `${g.days_left} days left`;
  const unit = { donors: ['person', 'people'], new_donors: ['first-time donor', 'first-time donors'] }[g.kind];
  const perDay = unit ? plural(Math.ceil(g.pace_needed_per_day), unit[0], unit[1]) : f(g.pace_needed_per_day);
  const per = g.pace_needed_per_day > 0 ? `${perDay} a day gets you there` : 'Keep going';
  const proj = g.projected ? ` At this pace you reach about ${money(g.projected)}.` : '';
  return `${per}, ${days}.${proj}`;
}

function GoalSheet({ goal, onClose, onSaved }) {
  const edit = !!goal.id;
  const today = todayKey(); // the campaign's own calendar day, as the server counts goals
  const ymd = (d) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
  // A new goal runs to the end of this month, or to the end of next month when this one is nearly over.
  const [ty, tm, td] = today.split('-').map(Number);
  const monthEnd = new Date(Date.UTC(ty, tm - 1 + (td > 23 ? 2 : 1), 0));
  const [f, setF] = useState({
    name: goal.name || '', kind: goal.kind || 'amount', target: goal.target ?? null, start_date: goal.start_date || today,
    end_date: goal.end_date || (edit ? '' : ymd(monthEnd)), refcode: goal.refcode || '', pinned: !!goal.pinned,
  });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const set = (k) => (v) => setF((o) => ({ ...o, [k]: v }));
  const save = async () => {
    setBusy(true); setErr(null);
    try {
      const body = { ...f, refcode: f.refcode || null, target: Number(f.target) || 0 };
      if (edit) await api.patch(`/api/fundraising/goals/${goal.id}`, body); else await api.post('/api/fundraising/goals', body);
      toast(edit ? 'Goal saved.' : 'Goal added.', { tone: 'good' });
      onSaved();
    } catch (e) { setErr(e.message); setBusy(false); }
  };
  return html`<${Sheet} open onClose=${onClose} title=${edit ? 'Edit goal' : 'New goal'}
    footer=${html`<${Button} onClick=${onClose}>Cancel<//><${Button} variant="primary" loading=${busy} onClick=${save}>${edit ? 'Save goal' : 'Add goal'}<//>`}>
    <div class="fr-form">
      <${Field} label="Name"><${Input} value=${f.name} onInput=${set('name')} placeholder="End of year push" autofocus /><//>
      <${Field} label="What to count"><${Select} value=${f.kind} onChange=${set('kind')} options=${Object.entries(KIND_LABEL).map(([value, label]) => ({ value, label }))} /><//>
      <${Field} label="Target">${isMoneyGoal(f.kind)
        ? html`<${MoneyInput} cents=${f.target} onChange=${set('target')} placeholder="25,000" />`
        : html`<${Input} type="number" min="1" value=${f.target ?? ''} onInput=${(v) => set('target')(v === '' ? null : Number(v))} placeholder="100" />`}<//>
      <div class="fr-form__row">
        <${Field} label="Starts"><${DateInput} value=${f.start_date} onChange=${set('start_date')} /><//>
        <${Field} label="Ends"><${DateInput} value=${f.end_date} min=${f.start_date} onChange=${set('end_date')} /><//>
      </div>
      <${Field} label="Only count one link tag" optional hint="Leave empty to count every gift, checks and cash too. With a link tag, only ActBlue gifts through that link count."><${Input} value=${f.refcode} onInput=${set('refcode')} placeholder="email_dec" /><//>
      <${Toggle} checked=${f.pinned} onChange=${set('pinned')} label="Show on the Money raised chart" />
      ${err && html`<${Callout} tone="bad">${err}<//>`}
    </div>
  <//>`;
}

function Patterns({ params }) {
  const q = useApi('/api/fundraising/patterns', { params, live: LIVE });
  const phone = usePhone();
  const d = q.data;
  return html`<${Section} title="When and how people give" subtitle="Patterns in the same dates">
    <${Grid} cols=${2} min=${320}>
      <${Card} title="Busiest times" subtitle="ActBlue gifts by weekday and hour">
        ${!d ? html`<${Skeleton} h=${200} />` : html`<div class=${phone ? 'fr-scroll-x fr-heat fr-heat--sparse' : 'fr-scroll-x fr-heat'}><${Heatmap} rows=${d.heatmap.rows} cols=${d.heatmap.cols}
          values=${d.heatmap.cents} format=${money} tone="mint" label="Money raised by weekday and hour" /></div>`}
      <//>
      <${Card} title="Gift sizes" subtitle="How many gifts of each size">
        ${!d ? html`<${Skeleton} h=${200} />` : html`<${BarChart} data=${d.brackets.map((b) => ({ label: b.label, value: b.gifts }))} yFormat=${(v) => num(v)} label="Gifts by size" height=${220} />`}
      <//>
      <${Card} title="First-time and returning donors" subtitle="People giving each month">
        ${!d ? html`<${Skeleton} h=${200} />` : d.new_vs_returning.length === 0 ? html`<${EmptyState} icon="users" title="No gifts in these dates" />`
          : html`<${BarChart} stacked categories=${d.new_vs_returning.map((m, i) => monthLabel(m.month, i === 0))}
              series=${[{ name: 'First-time donors', tone: 'mint', values: d.new_vs_returning.map((m) => m.new) }, { name: 'Gave before', tone: 'sky', values: d.new_vs_returning.map((m) => m.returning) }]}
              yFormat=${(v) => num(v)} label="First-time and returning donors by month" height=${220} />`}
      <//>
      <${Card} title="Where first-time donors came from" subtitle="The link tag on their first ActBlue gift">
        ${!d ? html`<${Skeleton} h=${200} />` : d.first_sources.length === 0 ? html`<${EmptyState} icon="user-plus" title="No first-time donors in these dates" />`
          : html`<${BarList} data=${d.first_sources.map((r) => ({ label: r.code ? r.label || r.code : 'No link tag', value: r.new_donors }))} format=${(v) => plural(v, 'person', 'people')} label="First-time donors by link tag" />`}
      <//>
    <//>
  <//>`;
}

// "Nov", with the year on the first bar and on each January: "Nov 2026", "Dec", "Jan 2027".
function monthLabel(key, first) {
  const dt = new Date(key + 'T12:00:00');
  const m = dt.toLocaleDateString('en-US', { month: 'short' });
  return first || dt.getMonth() === 0 ? `${m} ${dt.getFullYear()}` : m;
}

function Rules() {
  const s = useSession();
  const q = useApi('/api/fundraising/compliance', { live: LIVE });
  const d = q.data;
  if (!d) return null;
  const names = s.can('view_donors');
  const any = d.over_limit_count + d.near_limit_count + d.missing_job_count > 0;
  // A state or local race with no limits set: say plainly that the numbers below are federal stand-ins.
  const office = String((s.campaign && s.campaign.office) || '');
  const federalRace = /\b(congress|u\.?s\.? (senate|house)|united states|president|house of representatives)\b/i.test(office);
  const needLimits = d.limits.source === 'federal_default' && !federalRace;
  return html`<${Section} title="Rules to watch" subtitle=${needLimits ? 'Set your limits first' : d.limits.label}>
    ${needLimits && html`<${Callout} tone="warn" title=${`Set ${s.campaign && s.campaign.state ? `${stateName(s.campaign.state)}'s` : "your state's"} contribution limits`}>
      No limits are set for this race yet, so the counts below use the federal limits as a stand-in. State and local limits are often much lower, so a gift marked fine here may be over yours.${' '}
      <a href="/finance/limits">Set the limits in Finance</a>.
    <//>`}
    <${Grid} cols=${4} min=${200}>
      <${Stat} label="Over the limit: fix needed" value=${num(d.over_limit_count)} icon="octagon-alert" tone=${d.over_limit_count ? 'rose' : 'sage'}
        sub=${d.over_limit_count ? 'Finance, Compliance says how to fix it' : 'Nobody is over'} />
      <${Stat} label="Close to the limit" value=${num(d.near_limit_count)} icon="gauge" tone="butter" sub="Gave 80% or more" />
      <${Stat} label="Missing donor details" value=${num(d.missing_job_count)} icon="id-card" tone=${d.missing_job_count ? 'peach' : 'sage'}
        sub=${`${plural(d.gifts_missing_job, 'gift')} ${overWords(d.limits.itemize_cents)} with no employer or job`} />
      <${Stat} label="Reported by name" value=${num(d.itemized_count)} icon="file-text" tone="sky" sub=${`People ${overWords(d.limits.itemize_cents)} this cycle`} />
    <//>
    ${names && any && html`<${Card} flush>
      <${List} inset=${false}>
        ${d.over_limit.map((o) => html`<${ListRow} key=${'o' + o.donor_id + o.election} title=${o.name} href=${`/fundraising/donors/${o.donor_id}`}
          subtitle=${`${o.election}: gave ${money(o.given_cents)}, ${money(o.over_cents)} over. Fix by ${date(o.fix_by)} (${plural(o.days_left, 'day')} left).`}
          trailing=${html`<${Badge} tone="bad">Over the limit<//>`} chevron />`)}
        ${d.near_limit.map((o) => html`<${ListRow} key=${'n' + o.donor_id + o.election} title=${o.name} href=${`/fundraising/donors/${o.donor_id}`}
          subtitle=${`${o.election}: gave ${money(o.given_cents)}, can still give ${money(o.can_still_give_cents)}.`} trailing=${html`<${Badge} tone="warn">Close<//>`} chevron />`)}
        ${d.missing_job.slice(0, 6).map((o) => html`<${ListRow} key=${'m' + o.donor_id} title=${o.name} href=${`/fundraising/donors/${o.donor_id}`}
          subtitle=${`Gave ${money(o.cycle_cents)} this cycle. Ask for their employer and job.`} trailing=${html`<${Badge} tone="peach">Missing details<//>`} chevron />`)}
      <//>
    <//>`}
    ${!needLimits && html`<p class="fr-small">${d.limits.source === 'federal_default' ? 'These use the federal limits because no other limits are set for this race. ' : ''}<a href="/finance/limits">Change the limits in Finance</a></p>`}
  <//>`;
}
