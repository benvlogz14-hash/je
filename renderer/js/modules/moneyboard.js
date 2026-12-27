// The money board (Finance and Home): switch clients on and off and every number and chart follows. MRR and ARR with
// the planned expansions ahead, revenue by client month by month, how the money is split (by client, plan, kind),
// revenue against costs, and the top clients.
import { html, useState, useApi, useEvent, Button, Seg, act, navigate, promptDialog } from '../lib/ui.js';
import { api } from '../lib/api.js';
import { money } from '../lib/format.js';
import { Trend, Stacked, Donut, HBars, colorOf, short } from '../lib/charts.js';

export function MoneyBoard({ compact = false }) {
  const { data: b, reload } = useApi('/api/finance/board?back=12&ahead=12', ['finance', 'invoices', 'clients', 'settings']);
  const { data: tx } = useApi(compact ? null : '/api/finance/taxes', ['finance', 'settings']);
  const [metric, setMetric] = useState('arr'); const [split, setSplit] = useState('client'); const [range, setRange] = useState(compact ? 'mix' : 'mix');
  if (!b) return html`<div class="panel pad faint">Loading the money…</div>`;
  const hidden = new Set(b.hidden || []);
  const toggle = (id) => { const next = hidden.has(id) ? [...hidden].filter((x) => x !== id) : [...hidden, id]; api.post('/api/finance/hidden', { ids: next }).then(reload); };
  const only = (id) => api.post('/api/finance/hidden', { ids: b.clients.filter((c) => c.id !== id).map((c) => c.id) }).then(reload);
  const all = () => api.post('/api/finance/hidden', { ids: [] }).then(reload);
  const on = b.clients.filter((c) => !hidden.has(c.id));
  const color = Object.fromEntries(b.clients.map((c, i) => [c.id, colorOf(i)]));
  const months = range === 'past' ? b.months.filter((m) => m.month <= b.current) : range === 'ahead' ? b.months.filter((m) => m.month >= b.current) : b.months.filter((m, i) => i >= 6);
  const sum = (m, key) => on.reduce((t, c) => t + (m.clients[c.id]?.[key] || 0), 0);
  const cur = b.months.find((m) => m.current) || { clients: {} };
  const mrrNow = sum(cur, 'mrr'); const arrNow = mrrNow * 12;
  const last = b.months[b.months.length - 1]; const mrrEnd = sum(last, 'mrr');
  const past12 = b.months.filter((m) => m.month <= b.current).slice(-12);
  const rev12 = past12.reduce((t, m) => t + sum(m, 'rev'), 0); const cost12 = past12.reduce((t, m) => t + sum(m, 'cost') + (hidden.size ? 0 : m.overhead), 0);
  const owed = on.reduce((t, c) => t + c.owed, 0); const goal = b.goal;
  const setGoal = async () => { const v = await promptDialog({ title: 'Yearly recurring revenue goal (ARR)', label: 'US dollars a year. Empty to remove it.', value: goal ? String(goal) : '', confirm: 'Save' }); if (v != null) act(() => api.post('/api/finance/goal', { arr: v.trim() === '' ? null : v }), { ok: 'Goal saved' }).then(reload); };
  const trend = months.map((m) => ({ label: m.label, value: sum(m, 'mrr') * (metric === 'arr' ? 12 : 1), future: m.month > b.current, sub: `${on.filter((c) => m.clients[c.id]?.mrr).length} paying clients` }));
  const stackCols = months.map((m) => ({ label: m.label, future: m.month > b.current, parts: on.map((c) => ({ key: c.id, value: m.clients[c.id]?.[m.month > b.current ? 'mrr' : 'rev'] || 0 })) }));
  const costLine = months.map((m) => ({ value: sum(m, 'cost') + (hidden.size ? 0 : m.overhead) }));
  const groups = (key) => { const g = {}; for (const c of on) { const k = key === 'client' ? c.id : key === 'plan' ? c.package : c.type === 'political' ? 'Political' : 'Creators'; g[k] = (g[k] || 0) + c.mrr; } return Object.entries(g).map(([k, v], i) => ({ name: key === 'client' ? b.clients.find((c) => c.id === k)?.name : k, value: v, color: key === 'client' ? color[k] : colorOf(i + 2), id: key === 'client' ? k : null })); };
  const changes = on.flatMap((c) => (c.plan?.steps || []).filter((s) => !s.past).map((s) => ({ ...s, client: c }))).sort((x, y) => x.from.localeCompare(y.from));
  return html`<div class="col mb-board" style="gap:14px">
    <div class="panel pad col" style="gap:10px">
      <div class="row wrap" style="gap:10px;align-items:center"><b class="grow">Which clients count</b><span class="faint" style="font-size:var(--fs-xs)">Click to switch one off · double-click to see only that one</span>${hidden.size ? html`<${Button} size="sm" kind="ghost" onClick=${all}>Show all</${Button}>` : null}</div>
      <div class="mb-toggles">${b.clients.map((c) => html`<button class=${'mb-chip' + (hidden.has(c.id) ? ' off' : '')} key=${c.id} title=${`${c.name}: ${money(c.mrr)} a month`} onClick=${() => toggle(c.id)} onDblClick=${() => only(c.id)}><i style=${{ background: color[c.id] }} />${c.name}<span class="faint">${short(c.mrr)}</span></button>`)}${!b.clients.length ? html`<span class="faint">No clients yet.</span>` : null}</div>
      <div class="mb-kpis">
        <div class="mb-kpi"><div class="l">ARR now</div><div class="v">${money(arrNow)}</div><div class="d">${money(mrrNow)} a month · ${on.filter((c) => c.mrr).length} paying</div></div>
        <div class="mb-kpi"><div class="l">ARR in 12 months</div><div class="v">${money(mrrEnd * 12)}</div><div class="d">${mrrEnd > mrrNow ? `+${money((mrrEnd - mrrNow) * 12)} from planned growth` : 'no plan changes ahead'}</div></div>
        <div class="mb-kpi"><div class="l">Revenue, last 12 months</div><div class="v">${money(rev12)}</div><div class="d">${money(rev12 - cost12)} after costs${rev12 ? ` · ${Math.round(((rev12 - cost12) / rev12) * 100)}%` : ''}</div></div>
        ${!compact && tx ? html`<div class="mb-kpi" style="cursor:pointer" title="Open the taxes" onClick=${() => navigate('/finance?taxes=1')}><div class="l">After taxes, last 12 months</div><div class="v">${money((rev12 - cost12) * (1 - (tx.rate || 0)))}</div><div class="d">${money(((rev12 - cost12) * (1 - (tx.rate || 0))) / 12)} a month · after ${Math.round((tx.rate || 0) * 100)}% tax</div></div>` : null}
        <div class="mb-kpi"><div class="l">Owed to us</div><div class="v">${money(owed)}</div><div class="d">${(() => { const n = on.reduce((t, c) => t + c.overdue, 0); return n ? `${n} overdue invoice${n === 1 ? '' : 's'}` : 'nothing overdue'; })()}</div></div>
        <div class="mb-kpi row" style="gap:10px;align-items:center;cursor:pointer" title="Set the yearly goal" onClick=${setGoal}><div class="mb-ring" style=${{ '--p': goal ? Math.min(100, Math.round((arrNow / goal) * 100)) : 0 }}><b>${goal ? `${Math.round((arrNow / goal) * 100)}%` : '+'}</b></div><div class="col"><div class="l">ARR goal ✎</div><div class="d">${goal ? `${money(goal)} · ${money(Math.max(0, goal - arrNow))} to go` : 'Set a yearly goal'}</div></div></div>
      </div>
    </div>
    <div class="mb-grid">
      <div class="panel"><div class="panel-head"><h4 class="grow">${metric === 'arr' ? 'Annual recurring revenue (ARR)' : 'Monthly recurring revenue (MRR)'}</h4><${Seg} value=${metric} onChange=${setMetric} options=${[{ value: 'arr', label: 'ARR' }, { value: 'mrr', label: 'MRR' }]} /><${Seg} value=${range} onChange=${setRange} options=${[{ value: 'past', label: 'Past' }, { value: 'mix', label: 'Past + plan' }, { value: 'ahead', label: 'Ahead' }]} /></div><div class="pad"><${Trend} points=${trend} goal=${metric === 'arr' ? goal : goal ? goal / 12 : null} /></div><div class="list"><div class="list-row faint" style="font-size:var(--fs-xs)">Solid: what retainers were. Dashed: what the plans say it will be. Red line: your goal.</div></div></div>
      <div class="panel"><div class="panel-head"><h4 class="grow">Where it comes from</h4><${Seg} value=${split} onChange=${setSplit} options=${[{ value: 'client', label: 'Client' }, { value: 'plan', label: 'Plan' }, { value: 'type', label: 'Kind' }]} /></div><div class="pad"><${Donut} slices=${groups(split)} center=${{ value: short(mrrNow), label: 'a month' }} onPick=${(s) => s.id && navigate(`/clients/${s.id}`)} /></div></div>
    </div>
    ${compact ? null : html`<div class="mb-grid">
      <div class="panel"><div class="panel-head"><h4 class="grow">Revenue by client, month by month</h4><span class="faint" style="font-size:var(--fs-xs)">red dots: costs · faded: planned</span></div><div class="pad"><${Stacked} cols=${stackCols} series=${on.map((c) => ({ key: c.id, name: c.name, color: color[c.id] }))} line=${costLine} lineName="Costs" /></div></div>
      <div class="col" style="gap:14px">
        <div class="panel"><div class="panel-head"><h4 class="grow">Biggest clients</h4><span class="faint" style="font-size:var(--fs-xs)">by ARR</span></div><div class="pad"><${HBars} rows=${on.filter((c) => c.mrr > 0).sort((x, y) => y.mrr - x.mrr).slice(0, 8).map((c) => ({ name: c.name, value: c.mrr * 12, color: color[c.id], id: c.id, sub: `${money(c.lifetime)} paid so far${c.owed ? ` · owes ${money(c.owed)}` : ''}` }))} onPick=${(r) => navigate(`/clients/${r.id}`)} /></div></div>
        <div class="panel"><div class="panel-head"><h4 class="grow">What each client leaves us</h4><span class="faint" style="font-size:var(--fs-xs)">last 12 months, after their costs</span></div><div class="pad"><${HBars} rows=${on.map((c) => { const r = past12.reduce((t, m) => t + (m.clients[c.id]?.rev || 0), 0), k = past12.reduce((t, m) => t + (m.clients[c.id]?.cost || 0), 0); return { name: c.name, value: Math.max(0, r - k), color: color[c.id], id: c.id, sub: r ? `${money(r)} in · ${money(k)} costs · ${Math.round(((r - k) / r) * 100)}% kept` : 'nothing paid yet' }; }).filter((x) => x.sub !== 'nothing paid yet').sort((x, y) => y.value - x.value).slice(0, 8)} onPick=${(r) => navigate(`/clients/${r.id}`)} /></div></div>
        <div class="panel"><div class="panel-head"><h4 class="grow">Planned changes</h4></div><div class="list">${changes.slice(0, 8).map((s) => html`<div class="list-row click" onClick=${() => navigate(`/clients/${s.client.id}`)}><i class="ch-key" style=${{ background: color[s.client.id] }} /><span class="tnum muted" style="width:64px">${s.label}</span><span class="grow ellipsis"><b>${s.client.name}</b>${s.note ? ` · ${s.note}` : ''}</span><b class="tnum">${money(s.amount)}/mo</b></div>`)}${!changes.length ? html`<div class="list-row faint">No plan changes ahead. On a client's Money tab, "Plan an expansion" notes things like $2,500 → $4,500 over 3 months.</div>` : null}</div></div>
      </div>
    </div>
    ${tx && (tx.people || []).length ? html`<${TakeHome} tx=${tx} />` : null}
    <${MonthStats} months=${past12} sum=${sum} overhead=${!hidden.size} rate=${tx?.rate || 0} />`}
  </div>`;
}

/** The year's profit, founder by founder: their share, the tax on it, and what they actually take home. */
function TakeHome({ tx }) {
  const ppl = tx.people.filter((p) => p.share > 0 || p.total > 0);
  const top = Math.max(1, ...ppl.map((p) => p.share));
  return html`<div class="panel"><div class="panel-head"><h4 class="grow">What each of you takes home this year</h4><span class="faint" style="font-size:var(--fs-xs)">${money(tx.profit)} profit · ${Math.round((tx.rate || 0) * 100)}% real tax rate</span><${Button} size="sm" kind="ghost" onClick=${() => navigate('/finance?taxes=1')}>Taxes</${Button}></div>
    <div class="pad col" style="gap:14px">${ppl.map((p) => { const keep = Math.max(0, p.share - p.total); return html`<div class="mb-take">
      <div class="row" style="gap:10px;align-items:baseline"><b class="grow">${p.name} <span class="faint" style="font-weight:400">· ${Math.round(p.pct)}% of the profit</span></b><b class="tnum">${money(keep)}</b><span class="faint tnum" style="font-size:var(--fs-xs)">${money(keep / 12)}/mo</span></div>
      <div class="mb-take-bar" style=${{ width: `${(p.share / top) * 100}%` }}><i class="keep" style=${{ flex: keep || 0.0001 }} title=${`Takes home ${money(keep)}`} /><i class="tax" style=${{ flex: p.total || 0.0001 }} title=${`Taxes ${money(p.total)}`} /></div>
      <div class="faint" style="font-size:var(--fs-xs)">${money(p.share)} share · ${money(p.total)} tax (${Math.round((p.effective || 0) * 100)}%)${p.ways?.[0]?.saves ? ` · could save ${money(p.ways[0].saves)}: ${p.ways[0].title || p.ways[0].label || 'see Taxes'}` : ''}</div></div>`; })}
      <div class="row faint" style="gap:14px;font-size:var(--fs-xs)"><span><i class="mb-dot keep" /> takes home</span><span><i class="mb-dot tax" /> taxes</span></div></div></div>`;
}

/** A few plain facts about the last 12 months: best month, average, this month vs last, months in the black. */
function MonthStats({ months, sum, overhead, rate }) {
  // Only the months since money first moved: months before the first client or cost would drag the average down and
  // count as "at a loss".
  const all = months.map((m) => { const rev = sum(m, 'rev'); const cost = sum(m, 'cost') + (overhead ? m.overhead : 0); return { label: m.label, rev, prof: rev - cost, any: rev || cost }; });
  const first = all.findIndex((r) => r.any);
  if (first < 0) return null;
  const rows = all.slice(first);
  const best = rows.reduce((a, b) => (b.rev > a.rev ? b : a), rows[0]);
  const avg = rows.reduce((t, r) => t + r.rev, 0) / rows.length; const avgP = rows.reduce((t, r) => t + r.prof, 0) / rows.length;
  const now = rows[rows.length - 1], prev = rows[rows.length - 2];
  const change = prev && prev.rev ? Math.round(((now.rev - prev.rev) / prev.rev) * 100) : null;
  const black = rows.filter((r) => r.prof > 0).length;
  const tile = (l, v, d) => html`<div class="mb-kpi"><div class="l">${l}</div><div class="v">${v}</div><div class="d">${d}</div></div>`;
  return html`<div class="panel pad"><div class="mb-kpis">
    ${tile('Best month', money(best.rev), `${best.label} · ${money(best.prof)} profit`)}
    ${tile('Average month', money(avg), `${money(avgP)} profit · ${money(avgP * (1 - rate))} after tax`)}
    ${tile('This month vs last', change == null ? '·' : `${change > 0 ? '+' : ''}${change}%`, prev ? `${money(now.rev)} now · ${money(prev.rev)} in ${prev.label}` : 'first month')}
    ${tile('Months in the black', `${black} of ${rows.length}`, (rows.length < months.length ? `since ${rows[0].label} · ` : '') + (black === rows.length ? 'profit every month' : `${rows.length - black} month${rows.length - black === 1 ? '' : 's'} at a loss or zero`))}
  </div></div>`;
}
