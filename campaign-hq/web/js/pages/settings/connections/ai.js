// Settings, Connections, Claude (/settings/connections/ai): the Anthropic API key with a Test button, the Fast and
// Smart models, the monthly budget, and what Claude cost by day and feature. Owners and admins only
// (manage_connections). Data from /api/ai/settings and /api/ai/usage; the key itself is never sent back.
//
// The default export is the whole page; the Connections page can render it inside its own page with `embedded`.

import { html, useState, useEffect } from '/js/lib/html.js';
import {
  Page, Section, Stack, Card, Button, Badge, Callout, Skeleton, Field, Input, Toggle, MoneyInput, KeyValue, Progress,
  Segmented, EmptyState, Select, toast, confirm,
} from '/js/ui/index.js';
import { BarChart } from '/js/lib/charts.js';
import { api, useApi } from '/js/lib/api.js';
import { useSession } from '/js/lib/store.js';
import { useCss } from '/js/lib/css.js';
import { Link } from '/js/lib/router.js';
import { money, moneyExact, num, pct, relTime, dateTime, date } from '/js/lib/format.js';

// Micro-dollars (millionths of a dollar) as money: "$0.0042" for tiny amounts, cents otherwise.
function micro(m) {
  if (!m) return '$0';
  if (m < 100) return 'under $0.0001';
  if (m < 10_000) return `$${(m / 1_000_000).toFixed(4)}`;
  return moneyExact(Math.round(m / 10_000));
}
const perMillion = (micros) => `$${(micros / 1_000_000).toFixed(2)}`;
const cost = (cents) => (cents < 1000 ? moneyExact(cents) : money(cents));
// A budget typed as $25.50 is shown as $25.50, not rounded to $26.
const budget = (cents) => (cents % 100 ? moneyExact(cents) : money(cents));

function Ago({ at, empty = 'Never' }) {
  if (!at) return html`<span class="ai-muted">${empty}</span>`;
  return html`<time datetime=${at} title=${dateTime(at)}>${relTime(at)}</time>`;
}

export function ClaudeConnection({ embedded }) {
  useCss('/css/pages/ai.css');
  const session = useSession();
  const allowed = session.can('manage_connections');
  const st = useApi(allowed ? '/api/ai/settings' : null, { live: ['ai.settings.*', 'ai.usage.*'], skip: !allowed });
  const s = st.data;
  const body = !allowed
    ? html`<${EmptyState} icon="lock" title="Only an owner or admin can change this">Ask one of them to connect Claude.<//>`
    : !s ? html`<div class="ai-page"><${Skeleton} h=${160} /><${Skeleton} h=${220} /><${Skeleton} h=${300} /></div>`
    : html`<div class="ai-page">
        <${Intro} s=${s} />
        <${KeyCard} s=${s} reload=${st.reload} />
        <${ModelsCard} s=${s} reload=${st.reload} />
        <${BudgetCard} s=${s} reload=${st.reload} />
        <${UsageCard} />
        <p class="ai-muted ai-center">Approved answers and the DM replies switch are on <${Link} class="ai-link" href="/automations/answers">Automations, AI and answers<//>.</p>
      </div>`;
  if (embedded) return body;
  return html`<${Page} title="Claude" subtitle="The AI that drafts messages and answers supporters from your approved answers."
    back=${{ label: 'Connections', href: '/settings/connections' }}>${body}<//>`;
}

export default function ClaudeConnectionPage({ route, embedded }) {
  return html`<${ClaudeConnection} route=${route} embedded=${embedded} />`;
}

function Intro({ s }) {
  const used = s.budget_cents > 0 ? Math.min(1, s.spent_cents / s.budget_cents) : 0;
  const title = !s.has_key ? 'Connect Claude' : s.ready ? 'Claude is connected' : 'Claude is paused for this month';
  return html`<${Card} tone="lavender" icon="bot" title=${title}>
    <p class="ai-lead">${!s.has_key
      ? 'Claude writes drafts your team checks, answers supporters from your approved answers, and writes the candidate a weekly summary. You pay Anthropic directly for what it uses, and Campaign HQ stops it at your monthly budget.'
      : s.ready ? `This month Claude has used ${cost(s.spent_cents)} of your ${budget(s.budget_cents)} budget.`
      : 'This month\'s budget is used up, so nothing calls Claude until next month. Raise the budget below to turn it back on.'}</p>
    <${Stack} row gap=${2} wrap>
      <${Badge} tone=${s.has_key ? 'good' : 'warn'} dot>${s.has_key ? 'Key saved' : 'No key yet'}<//>
      <${Badge} tone=${s.dm_replies ? 'good' : undefined} dot>${s.dm_replies ? 'Answering DMs' : 'Not answering DMs'}<//>
      ${s.has_key && html`<${Badge} tone=${used >= 1 ? 'bad' : used >= 0.8 ? 'warn' : undefined}>${pct(used)} of the budget used<//>`}
    <//>
  <//>`;
}

function KeyCard({ s, reload }) {
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const [replace, setReplace] = useState(false);
  const save = async () => {
    setBusy('save'); setErr('');
    try {
      await api.put('/api/ai/key', { key }, { quiet: true });
      setKey(''); setReplace(false);
      toast('Claude is connected. The test call worked.', { tone: 'good' });
      reload();
    } catch (e) { setErr(e.message); }
    setBusy('');
  };
  const test = async () => {
    setBusy('test');
    try { const r = await api.post('/api/ai/test', {}, { quiet: true }); toast(r.message, { tone: 'good' }); } catch (e) { toast(e.message, { tone: 'bad' }); }
    reload();
    setBusy('');
  };
  const remove = async () => {
    const ok = await confirm({ title: 'Remove the key?', body: 'Claude stops at once: no drafts, no DM replies, no weekly summary in its words. Your approved answers stay.', confirmLabel: 'Remove', danger: true });
    if (!ok) return;
    setBusy('del');
    try { await api.del('/api/ai/key'); toast('Key removed'); reload(); } catch { /* toast */ }
    setBusy('');
  };
  const t = s.last_test;
  const form = html`<div class="ai-stack">
    <ol class="ai-steps">
      <li>Sign in at <a class="ai-link" href="https://console.anthropic.com/settings/keys" target="_blank" rel="noopener noreferrer">console.anthropic.com</a> with the campaign's account and add a payment method.</li>
      <li>Under API keys, choose Create key, name it Campaign HQ and copy it.</li>
      <li>Paste it here. We make one tiny test call (well under a cent) before saving.</li>
    </ol>
    <${Field} label="Anthropic API key" hint="It starts with sk-ant-. It is stored encrypted and never shown again.">
      <${Input} type="password" value=${key} onInput=${setKey} placeholder="sk-ant-..." autocomplete="off" onEnter=${save} />
    <//>
    ${err && html`<${Callout} tone="bad" icon="circle-alert">${err}<//>`}
    <${Stack} row gap=${2} wrap>
      <${Button} variant="primary" icon="shield-check" loading=${busy === 'save'} disabled=${!key.trim()} onClick=${save}>Save and test<//>
      ${replace && html`<${Button} variant="ghost" onClick=${() => { setReplace(false); setErr(''); setKey(''); }}>Cancel<//>`}
    <//>
  </div>`;
  return html`<${Section} title="1. Your Anthropic key" subtitle="Claude is billed to the campaign's own Anthropic account.">
    <${Card} icon="lock" title="API key" action=${html`<${Badge} tone=${s.has_key ? (t && t.ok === false ? 'warn' : 'good') : undefined} dot>${s.has_key ? (t && t.ok === false ? 'Needs a look' : 'Connected') : 'Not connected'}<//>`}>
      ${s.has_key && !replace ? html`<div class="ai-stack">
          <${KeyValue} cols=${2} items=${[
            { label: 'Key', value: s.key_hint || 'Saved' },
            { label: 'Last check', value: t ? html`${t.ok ? 'Worked' : 'Did not work'}, <${Ago} at=${t.at} />` : 'Not yet' },
          ]} />
          ${t && t.ok === false && html`<${Callout} tone="warn" icon="circle-alert">${t.message}<//>`}
          <${Stack} row gap=${2} wrap>
            <${Button} icon="shield-check" loading=${busy === 'test'} onClick=${test}>Test the connection<//>
            <${Button} variant="ghost" onClick=${() => setReplace(true)}>Use a different key<//>
            <${Button} variant="danger" loading=${busy === 'del'} onClick=${remove}>Remove the key<//>
          <//>
        </div>` : form}
    <//>
  <//>`;
}

/** "claude-haiku-5-5" as "Claude Haiku 5.5"; anything else as it was typed. */
export function modelName(m) {
  const x = /^claude-([a-z]+)-(\d+)-(\d+)/.exec(String(m || '').trim().toLowerCase());
  return x ? `Claude ${x[1].charAt(0).toUpperCase()}${x[1].slice(1)} ${x[2]}.${x[3]}` : String(m || '');
}

const MODEL_NOTE = { haiku: 'quickest and cheapest', sonnet: 'careful writing', opus: 'most careful, costs the most' };

/** The models Campaign HQ knows the price of, by name, plus "Another model" to type a new name if Anthropic renames one. */
function ModelPicker({ value, onChange, known, fallback, label }) {
  const names = (known || []).map((p) => p.model);
  const [typing, setTyping] = useState(() => !!value && !names.includes(value));
  useEffect(() => { if (names.includes(value)) setTyping(false); else if (value) setTyping(true); }, [value, names.join()]);
  const opts = names.map((m) => {
    const fam = (/^claude-([a-z]+)/.exec(m) || [])[1];
    return { value: m, label: MODEL_NOTE[fam] ? `${modelName(m)} (${MODEL_NOTE[fam]})` : modelName(m) };
  });
  opts.push({ value: '__other', label: 'Another model (type its name)' });
  return html`<div class="ai-stack">
    <${Select} aria-label=${label} value=${typing ? '__other' : value} options=${opts}
      onChange=${(v) => { if (v === '__other') { setTyping(true); } else { setTyping(false); onChange(v); } }} />
    ${typing && html`<${Input} aria-label=${`${label} name`} value=${value} onInput=${onChange} placeholder=${fallback} />`}
  </div>`;
}

function ModelsCard({ s, reload }) {
  const [fast, setFast] = useState(s.fast_model);
  const [smart, setSmart] = useState(s.smart_model);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  useEffect(() => { setFast(s.fast_model); setSmart(s.smart_model); }, [s.fast_model, s.smart_model]);
  const dirty = fast !== s.fast_model || smart !== s.smart_model;
  const price = (m) => (s.prices || []).find((p) => p.model === m.trim());
  const priceLine = (m) => {
    const p = price(m);
    return p ? `Anthropic's list price: ${perMillion(p.input_per_million_micros)} per million tokens read and ${perMillion(p.output_per_million_micros)} per million written (a token is about three quarters of a word).`
      : 'Not in our price table: it is counted at the most expensive rate to be safe.';
  };
  const save = async () => {
    setBusy(true); setErr('');
    try { await api.patch('/api/ai/settings', { fast_model: fast, smart_model: smart }, { quiet: true }); toast('Models saved'); reload(); } catch (e) { setErr(e.message); }
    setBusy(false);
  };
  return html`<${Section} title="2. Models" subtitle="Two choices: a quick, cheap one for short jobs and a careful one for writing.">
    <${Card} icon="zap" title="Which Claude does what">
      <div class="ai-stack">
        <${Field} label="Fast" hint=${html`Replies to supporters, reply suggestions, key tests. ${priceLine(fast)}`}>
          <${ModelPicker} value=${fast} onChange=${setFast} known=${s.prices} fallback=${s.default_fast} label="Fast model" />
        <//>
        <${Field} label="Smart" hint=${html`Broadcast drafts, flows from a description, the weekly summary. ${priceLine(smart)}`}>
          <${ModelPicker} value=${smart} onChange=${setSmart} known=${s.prices} fallback=${s.default_smart} label="Smart model" />
        <//>
        ${err && html`<${Callout} tone="bad" icon="circle-alert">${err}<//>`}
        <${Stack} row gap=${2} wrap>
          <${Button} variant="primary" loading=${busy} disabled=${!dirty} onClick=${save}>Save models<//>
          ${(fast !== s.default_fast || smart !== s.default_smart) && html`<${Button} variant="ghost" onClick=${() => { setFast(s.default_fast); setSmart(s.default_smart); }}>Use the defaults<//>`}
        <//>
      </div>
    <//>
  <//>`;
}

function BudgetCard({ s, reload }) {
  const [cents, setCents] = useState(s.budget_cents);
  const [limit, setLimit] = useState(String(s.dm_daily_limit));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  useEffect(() => { setCents(s.budget_cents); setLimit(String(s.dm_daily_limit)); }, [s.budget_cents, s.dm_daily_limit]);
  const save = async () => {
    if (cents === null || cents === undefined) { setErr('Type a monthly budget. Use 0 to pause Claude.'); return; }
    setBusy(true); setErr('');
    try {
      await api.patch('/api/ai/settings', { budget_cents: cents, dm_daily_limit: parseInt(limit, 10) || 0 }, { quiet: true });
      toast('Budget saved'); reload();
    } catch (e) { setErr(e.message); }
    setBusy(false);
  };
  const setWeekly = async (on) => {
    try { await api.patch('/api/ai/settings', { weekly_summary: on }); toast(on ? 'The weekly summary is on' : 'The weekly summary is off'); reload(); } catch { /* toast */ }
  };
  const dirty = cents !== s.budget_cents || limit !== String(s.dm_daily_limit);
  return html`<${Section} title="3. Monthly budget" subtitle="Checked before every call. The bell rings at 80%, and at 100% Claude stops until next month.">
    <${Card} icon="piggy-bank" title=${`This month: ${cost(s.spent_cents)} of ${budget(s.budget_cents)}`}>
      <div class="ai-stack">
        <${Progress} value=${Math.min(s.spent_cents, s.budget_cents)} max=${Math.max(1, s.budget_cents)} label="Budget used this month"
          tone=${s.budget_cents && s.spent_cents >= s.budget_cents ? 'bad' : s.budget_cents && s.spent_cents >= s.budget_cents * 0.8 ? 'warn' : undefined} />
        <div class="ai-two">
          <${Field} label="Monthly budget" hint="Most campaigns spend a few dollars a month.">
            <${MoneyInput} cents=${cents} onChange=${setCents} />
          <//>
          <${Field} label="Replies a day to one person" hint="A guard against someone chatting with the assistant all day.">
            <${Input} type="number" value=${limit} onInput=${setLimit} suffix="replies" />
          <//>
        </div>
        ${err && html`<${Callout} tone="bad" icon="circle-alert">${err}<//>`}
        <div><${Button} variant="primary" loading=${busy} disabled=${!dirty} onClick=${save}>Save budget<//></div>
        <${Toggle} checked=${s.weekly_summary} onChange=${setWeekly} label="Weekly summary for the candidate"
          hint="Monday mornings, from numbers the app counts itself. Claude only does the wording, and it is checked against the numbers." />
      </div>
    <//>
  <//>`;
}

function UsageCard() {
  const [days, setDays] = useState('30');
  const { data } = useApi('/api/ai/usage', { params: { days }, live: ['ai.usage.*'] });
  return html`<${Section} title="4. What it cost" subtitle="From the token counts Anthropic sends back with every call, priced with Anthropic's list prices.">
    <${Card} icon="chart-column" title="Spending by day">
      <div class="ai-range"><${Segmented} size="sm" value=${days} onChange=${setDays}
        options=${[{ value: '7', label: '7 days' }, { value: '30', label: '30 days' }, { value: '90', label: '90 days' }]} /></div>
      ${!data ? html`<${Skeleton} h=${240} />` : html`<${UsageBody} u=${data} />`}
    <//>
  <//>`;
}

function UsageBody({ u }) {
  const features = Object.keys(u.series || {});
  if (!u.totals || u.totals.calls === 0) {
    return html`<${EmptyState} icon="chart-column" title="No calls in these days">Once Claude drafts or answers something, its cost shows here by day.<//>`;
  }
  const rows = Object.entries(u.by_feature || {}).map(([feature, t]) => ({ feature, ...t })).sort((a, b) => b.cost_micros - a.cost_micros);
  return html`<div class="ai-stack">
    <div class="ai-tiles">
      <div><span class="ai-tile__label">Spent</span><span class="ai-tile__value">${micro(u.totals.cost_micros)}</span></div>
      <div><span class="ai-tile__label">Calls</span><span class="ai-tile__value">${num(u.totals.calls)}</span></div>
      <div><span class="ai-tile__label">Read from cache</span><span class="ai-tile__value">${num(u.totals.cache_read_tokens)} tokens</span></div>
      <div><span class="ai-tile__label">Did not work</span><span class="ai-tile__value">${num(u.totals.failed)}</span></div>
    </div>
    <${BarChart} label="What Claude cost per day, by feature" stacked height=${220}
      categories=${u.days.map((d) => date(d))}
      series=${features.map((f) => ({ name: f, values: u.series[f].map((m) => m / 10_000) }))}
      yFormat=${(c) => (c < 100 ? `${Math.round(c * 10) / 10}¢` : money(Math.round(c)))} />
    <ul class="ai-feats" aria-label="Cost by feature">
      ${rows.map((r) => html`<li key=${r.feature}>
        <span class="ai-feats__name">${r.feature}
          <span class="ai-muted ai-feats__sub">${num(r.calls)} ${r.calls === 1 ? 'call' : 'calls'}, ${num(r.input_tokens + r.cache_read_tokens + r.cache_write_tokens)} tokens read, ${num(r.output_tokens)} written</span></span>
        <span class="ai-num ai-feats__cost">${micro(r.cost_micros)}</span>
      </li>`)}
    </ul>
    <div>
      <h3 class="ai-h3">Latest calls</h3>
      <ul class="ai-recent">
        ${(u.recent || []).map((r) => html`<li key=${r.id}>
          <span class="ai-recent__what">${r.label}<span class="ai-muted"> on ${modelName(r.model)}</span></span>
          <span class="ai-muted"><${Ago} at=${r.at} /></span>
          <span class="ai-num">${r.ok ? micro(r.cost_micros) : html`<span class="ai-err" title=${r.error || ''}>Did not work</span>`}</span>
        </li>`)}
      </ul>
    </div>
  </div>`;
}
