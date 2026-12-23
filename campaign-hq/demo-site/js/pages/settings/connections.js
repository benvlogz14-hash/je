// Settings, Connections (/settings/connections): every outside service on one page, grouped, from
// GET /api/connections (each module registers its own connector in the core registry). Each card says what it
// unlocks, where it stands (a status light), when it last synced and what went wrong in plain words, and has
// Connect / Change / Test / Disconnect plus the steps to get a key. Services with their own screen (ActBlue,
// Instagram and Facebook, Google Calendar, Claude, VAN, imports, email, the voter file) open it; key-only services
// (OpenFEC, Mobilize, Action Network, Slack, Twilio) are connected in a sheet here. Keys never come back from the
// server: only "saved, ends in 4f2a". Owners and admins only (manage_connections).

import { html, useState, useEffect } from '../../lib/html.js';
import { appLoc } from '../../lib/demo.js';
import {
  Page, Section, Grid, Card, Badge, Button, EmptyState, Skeleton, Sheet, Field, Input, Toggle, Callout, toast, confirm,
} from '../../ui/index.js';
import { api, useApi } from '../../lib/api.js';
import { useSession } from '../../lib/store.js';
import { useCss } from '../../lib/css.js';
import { relTime, dateTime, dayKey, getTimeZone, money } from '../../lib/format.js';

const LIGHT = {
  connected: { tone: 'good', label: 'Connected' },
  attention: { tone: 'warn', label: 'Needs attention' },
  off: { tone: 'neutral', label: 'Not connected' },
  soon: { tone: 'info', label: 'Coming soon' },
};

export default function ConnectionsPage() {
  useCss('/css/pages/connections.css');
  const session = useSession();
  const allowed = session.can('manage_connections');
  const r = useApi(allowed ? '/api/connections' : null, { skip: !allowed, live: ['connections.changed'] });
  const [busy, setBusy] = useState(false);

  // Open the card named in the address (#conn-openfec), once the cards are there.
  useEffect(() => {
    if (!r.data || !appLoc().hash.startsWith('#conn-')) return;
    const el = document.getElementById(appLoc().hash.slice(1));
    if (el) { el.scrollIntoView({ block: 'center' }); el.classList.add('is-focus'); setTimeout(() => el.classList.remove('is-focus'), 2400); }
  }, [!!r.data]);

  if (!allowed) {
    return html`<${Page} title="Connections">
      <${EmptyState} icon="lock" title="Only an owner or admin can change connections">Ask one of them if something needs connecting. Your own email is connected on Inbox, Email.<//>
    <//>`;
  }
  if (!r.data) {
    if (r.error) {
      return html`<${Page} title="Connections"><${EmptyState} icon="circle-alert" title="Connections could not load"
        action=${html`<${Button} onClick=${r.reload}>Try again<//>`}>${r.error.message}<//><//>`;
    }
    return html`<${Page} title="Connections"><${Grid} min=${300}>${[1, 2, 3, 4, 5, 6].map((i) => html`<${Skeleton} key=${i} h=${220} round />`)}<//><//>`;
  }
  const d = r.data;
  const checkAll = async () => {
    setBusy(true);
    try {
      const res = await api.post('/api/connections/check', {}, { quiet: true });
      toast(res.checked ? `Checked ${res.checked} connection${res.checked === 1 ? '' : 's'}. Nothing was sent.` : 'Nothing to check yet.', { tone: 'good' });
      r.reload();
    } catch (e) { toast(e.message, { tone: 'bad' }); } finally { setBusy(false); }
  };
  const c = d.counts || {};
  return html`<${Page} title="Connections"
      subtitle="Link the campaign's outside services and keys here. Keys are kept locked on this computer and never shown again."
      actions=${html`<${Button} icon="refresh-cw" loading=${busy} onClick=${checkAll}>Check all now<//>`}>
    <div class="conn-page">
      <p class="conn-counts" aria-label="How the connections stand">
        <${Badge} tone="good" dot>${c.connected || 0} connected<//>
        ${c.attention ? html`<${Badge} tone="warn" dot>${c.attention} need${c.attention === 1 ? 's' : ''} attention<//>` : null}
        <${Badge} tone="neutral" dot>${c.off || 0} not connected<//>
        <span class="conn-counts__note">Campaign HQ checks each connected service once a day. The check only reads; it never sends anything.</span>
      </p>
      <${StartHere} d=${d} />
      ${d.groups.map((g) => html`<${Section} key=${g.id} title=${g.label}>
        <${Grid} min=${300} gap=${4}>
          ${g.items.map((it) => html`<${ConnCard} key=${it.id} it=${it} alerts=${d.alerts} reload=${r.reload} />`)}
          ${g.soon.map((it) => html`<${SoonCard} key=${it.id} it=${it} />`)}
        <//>
      <//>`)}
    </div>
  <//>`;
}

// What to connect, in the order that matters, with a live tick. `key` says what to have ready.
const FIRST = [
  { id: 'online', title: 'Put Campaign HQ online', why: 'So phones can open it, and ActBlue and Meta can reach it.', key: 'A Render account, about $7.25 a month' },
  { id: 'actblue', title: 'ActBlue', why: 'Every gift and donor comes in by itself.', key: 'Client ID and secret, free' },
  { id: 'calls', title: 'The call list link', why: 'The Call time button opens straight on the list.', key: 'A link from ActBlue, free' },
  { id: 'google', title: 'Google Calendar', why: 'The schedule on both sides stays the same.', key: 'Client ID and secret, free' },
  { id: 'ai', title: 'Claude', why: 'Drafts replies and writes the morning brief.', key: 'API key, pay for what is used' },
  { id: 'meta', title: 'Instagram and Facebook', why: 'Answer messages and comments. Start early: Meta has to approve it.', key: 'App ID and secret, free' },
];

function StartHere({ d }) {
  const session = useSession();
  const calls = useApi('/api/schedule/calls/team', { quiet: true });
  const all = Object.fromEntries(d.groups.flatMap((g) => g.items).map((i) => [i.id, i]));
  const done = (id) => {
    if (id === 'online') return location.protocol === 'https:' && !session.sampleData;
    if (id === 'calls') return !!(calls.data && calls.data.settings && calls.data.settings.url);
    return !!all[id] && all[id].level === 'connected' && !all[id].sample;
  };
  const href = (id) => (id === 'online' ? null : id === 'calls' ? '/' : (all[id] || {}).page);
  const n = FIRST.filter((s) => done(s.id)).length;
  return html`<${Card} title="Start here" icon="flag" tone="mint" class="conn-first"
      subtitle=${n === FIRST.length ? 'All six are set up.' : `${n} of ${FIRST.length} set up. Do them in this order; the rest of this page is optional.`}>
    <ol>${FIRST.map((s, i) => {
      const ok = done(s.id);
      const to = href(s.id);
      return html`<li key=${s.id} class=${ok ? 'is-done' : ''}>
        <span class="conn-first__n" aria-hidden="true">${ok ? '✓' : i + 1}</span>
        <div><b>${s.title}</b><span>${s.why}</span><span class="conn-meta">You need: ${s.key}</span></div>
        ${ok ? html`<${Badge} tone="good">Done<//>` : to ? html`<${Button} size="sm" href=${to}>${s.id === 'calls' ? 'Open Home' : 'Set up'}<//>` : html`<${Badge} tone="neutral">See the guide<//>`}
      </li>`;
    })}</ol>
    ${!done('calls') && html`<p class="conn-note">The call list link goes on Home: the gear on the Call time card.</p>`}
  <//>`;
}

/** What any federal candidate raised, spent and has left: public filings. */
function FecLookup() {
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState(null);
  const [err, setErr] = useState('');
  const go = async (e) => {
    if (e && e.preventDefault) e.preventDefault();
    setBusy(true); setErr('');
    try { setRes((await api.get(`/api/connections/openfec/lookup?q=${encodeURIComponent(q.trim())}`, { quiet: true })).items); } catch (x) { setErr(x.message); setRes(null); }
    setBusy(false);
  };
  return html`<form class="conn-events" onSubmit=${go}>
    <${Field} label="Look up a federal candidate"><${Input} value=${q} onInput=${setQ} placeholder="Last name" /><//>
    <${Button} type="submit" size="sm" icon="search" loading=${busy}>Look up<//>
    ${err && html`<p class="conn-note" role="alert">${err}</p>`}
    ${res && (res.length ? html`<ul>${res.map((c, i) => html`<li key=${i}>
      <b>${c.name}</b>
      <span class="conn-meta">${[c.office, c.state, c.district && c.district !== '00' ? `district ${Number(c.district) || c.district}` : null, c.party, c.cycle].filter(Boolean).join(', ')}</span>
      <span class="conn-meta">Raised ${money(c.raised_cents)}, spent ${money(c.spent_cents)}, has ${money(c.cash_cents)} left</span>
    </li>`)}</ul>` : html`<p class="conn-note">No federal candidate by that name. State races are not in the FEC's records.</p>`)}
  </form>`;
}

const clock = (iso) => new Intl.DateTimeFormat('en-GB', { timeZone: getTimeZone() || undefined, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso));

/** Copies one Mobilize event onto the Schedule, when a person presses it. */
function AddToSchedule({ e }) {
  const session = useSession();
  const [state, setState] = useState('');
  if (!e.start_at || !session.can('edit_schedule')) return null;
  const add = async () => {
    setState('busy');
    const end = e.end_at && dayKey(e.end_at) === dayKey(e.start_at) ? e.end_at : null;
    try {
      await api.post('/api/schedule/events', { title: e.title, date: dayKey(e.start_at), start_time: clock(e.start_at), ...(end ? { end_time: clock(end) } : {}), ...(e.place ? { location: e.place } : {}) }, { quiet: true });
      setState('done');
      toast(`${e.title} is on the Schedule.`, { tone: 'good' });
    } catch (x) { setState(''); toast(x.message, { tone: 'bad' }); }
  };
  return html`<${Button} size="sm" icon=${state === 'done' ? 'check' : 'calendar-plus'} disabled=${state === 'done'} loading=${state === 'busy'} onClick=${add}>${state === 'done' ? 'On the Schedule' : 'Add to Schedule'}<//>`;
}

function ConnCard({ it, alerts, reload }) {
  const [sheet, setSheet] = useState(false);
  const [testing, setTesting] = useState(false);
  const light = LIGHT[it.level] || LIGHT.off;
  const on = it.level !== 'off';
  const real = on && !it.sample;

  const test = async () => {
    if (it.test_sends) {
      const ok = await confirm({
        title: 'Post a test message in Slack?',
        body: 'Campaign HQ will post "Campaign HQ is connected" in the channel this webhook belongs to. Everyone in that channel will see it.',
        confirmLabel: 'Post it',
      });
      if (!ok) return;
    }
    setTesting(true);
    try {
      const res = await api.post(`/api/connections/${it.id}/test`, { confirm: !!it.test_sends }, { quiet: true });
      toast(res.message, { tone: res.ok ? 'good' : 'bad' });
    } catch (e) { toast(e.message, { tone: 'bad' }); } finally { setTesting(false); reload(); }
  };
  const disconnect = async () => {
    const ok = await confirm({
      title: `Disconnect ${it.name}?`,
      body: 'Campaign HQ forgets the saved key. Nothing changes in the outside service. You can connect again any time.',
      confirmLabel: 'Disconnect', danger: true,
    });
    if (!ok) return;
    try {
      await api.del(`/api/connections/${it.id}`, null, { quiet: true });
      toast(`${it.name} is disconnected.`, { tone: 'good' });
    } catch (e) { toast(e.message, { tone: 'bad' }); }
    reload();
  };

  let buttons;
  if (it.keyed) {
    buttons = html`
      <${Button} variant=${on ? 'secondary' : 'primary'} icon=${on ? 'key-round' : 'plug'} onClick=${() => setSheet(true)}>${on ? 'Change' : 'Connect'}<//>
      ${on && html`<${Button} variant="secondary" icon="refresh-cw" loading=${testing} onClick=${test}>Test<//>`}
      ${on && html`<${Button} variant="ghost" onClick=${disconnect}>Disconnect<//>`}`;
  } else {
    buttons = html`
      <${Button} variant=${real ? 'secondary' : 'primary'} icon=${real ? 'arrow-right' : 'plug'} href=${it.page}>${real ? (it.per_person ? 'Open yours' : 'Open') : it.per_person ? 'Connect yours' : 'Connect'}<//>
      ${it.can_test && real && html`<${Button} variant="secondary" icon="refresh-cw" loading=${testing} onClick=${test}>Test<//>`}`;
  }

  return html`<div id=${`conn-${it.id}`} class="conn-slot">
    <${Card} tone=${it.tone} icon=${it.icon} title=${it.name} class="conn-card"
      action=${html`<${Badge} tone=${light.tone} dot>${light.label}<//>`}
      footer=${html`<div class="conn-actions">${buttons}</div>`}>
      <p class="conn-about">${it.about}</p>
      <div class="conn-state">
        ${(it.sample || it.summary !== light.label) && html`<p class="conn-summary">
          ${it.sample && html`<${Badge} tone="info">Sample<//> `}
          ${it.summary}
        </p>`}
        ${it.last_sync_at && html`<p class="conn-meta" title=${dateTime(it.last_sync_at)}>Last synced ${relTime(it.last_sync_at)}</p>`}
        ${it.last_checked_at && html`<p class="conn-meta" title=${dateTime(it.last_checked_at)}>Last checked ${relTime(it.last_checked_at)}</p>`}
        ${(it.masks || []).map((m) => html`<p key=${m.label} class="conn-meta"><span class="conn-meta__k">${m.label}:</span> ${m.mask}</p>`)}
      </div>
      ${it.last_error && html`<${Callout} tone="warn" title="What went wrong">${it.last_error}<//>`}
      ${it.keyed && html`<p class="conn-note">${it.use_today} Not tested with a real account yet.</p>`}
      ${it.id === 'slack' && it.level !== 'off' && html`<${SlackAlerts} alerts=${alerts} reload=${reload} />`}
      ${it.id === 'openfec' && it.level !== 'off' && html`<${FecLookup} />`}
      ${it.id === 'mobilize' && it.level !== 'off' && html`<${MobilizeEvents} />`}
      <${Steps} it=${it} />
    <//>
    ${it.keyed && html`<${KeySheet} it=${it} open=${sheet} onClose=${() => setSheet(false)} reload=${reload} />`}
  </div>`;
}

function Steps({ it }) {
  if (!it.steps || !it.steps.length) return null;
  return html`<details class="conn-steps">
    <summary>${it.keyed ? 'How to get this key' : 'How to connect'}</summary>
    <ol>${it.steps.map((s, i) => html`<li key=${i}>${s}</li>`)}</ol>
    ${it.link && html`<a class="conn-link" href=${it.link} target="_blank" rel="noopener noreferrer">${it.link_label || 'Official page'}</a>`}
  </details>`;
}

function SoonCard({ it }) {
  return html`<div id=${`conn-${it.id}`} class="conn-slot">
    <${Card} icon=${it.icon} title=${it.name} class="conn-card conn-card--soon"
      action=${html`<${Badge} tone="info" dot>Coming soon<//>`}
      footer=${html`<div class="conn-actions"><${Button} variant="secondary" icon="file-up" href=${it.page}>Import files<//></div>`}>
      <p class="conn-about">${it.about}</p>
      <p class="conn-note">Today: ${it.today}</p>
    <//>
  </div>`;
}

function KeySheet({ it, open, onClose, reload }) {
  const saved = it.level !== 'off' && !it.sample;
  const [vals, setVals] = useState({});
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (open) { setVals({}); setErr(''); } }, [open]);
  const plainSaved = Object.fromEntries((it.masks || []).map((m) => [m.label, m.mask]));

  const submit = async (e) => {
    if (e) e.preventDefault();
    setBusy(true);
    setErr('');
    try {
      const res = await api.put(`/api/connections/${it.id}`, { values: vals }, { quiet: true });
      toast(res.message || `${it.name} is connected.`, { tone: 'good' });
      onClose();
      reload();
    } catch (x) { setErr(x.message); } finally { setBusy(false); }
  };

  return html`<${Sheet} open=${open} onClose=${onClose} title=${saved ? `Change ${it.name}` : `Connect ${it.name}`}
      subtitle=${it.test_sends ? 'Saving does not post anything. Use Test afterwards to post a hello message.' : 'Campaign HQ tries the key first and only saves it if it works. Nothing is sent.'}
      footer=${html`<${Button} variant="ghost" onClick=${onClose}>Cancel<//><${Button} loading=${busy} onClick=${submit}>${it.test_sends ? 'Save' : 'Test and save'}<//>`}>
    <form class="conn-form" onSubmit=${submit}>
      ${(it.fields || []).map((f, i) => html`<${Field} key=${f.id} label=${f.label}
          hint=${saved && f.secret ? `${plainSaved[f.label] || 'Saved'}. Leave empty to keep it.` : f.hint}>
        <${Input} type=${f.secret ? 'password' : 'text'} value=${vals[f.id] ?? (saved && !f.secret ? plainSaved[f.label] || '' : '')}
          placeholder=${saved && f.secret ? 'Leave empty to keep the saved one' : f.placeholder} autofocus=${i === 0}
          autocomplete="off" spellcheck=${false} onInput=${(v) => setVals((o) => ({ ...o, [f.id]: v }))} onEnter=${() => submit()} />
      <//>`)}
      ${err && html`<${Callout} tone="bad" title="That did not work">${err}<//>`}
    </form>
    <${Steps} it=${it} />
  <//>`;
}

function SlackAlerts({ alerts, reload }) {
  const [a, setA] = useState(alerts || {});
  useEffect(() => setA(alerts || {}), [JSON.stringify(alerts || {})]);
  const set = async (k, v) => {
    const next = { ...a, [k]: v };
    setA(next);
    try { await api.put('/api/connections/slack/alerts', next, { quiet: true }); toast(v ? 'Alert switched on.' : 'Alert switched off.', { tone: 'good' }); } catch (e) { toast(e.message, { tone: 'bad' }); setA(a); }
    reload();
  };
  return html`<div class="conn-alerts">
    <p class="conn-alerts__title">Post in Slack when</p>
    <${Toggle} label="A big gift comes in" hint="The amount only, never the donor's name." checked=${!!a.big_gifts} onChange=${(v) => set('big_gifts', v)} />
    <${Toggle} label="Something waits in Approvals" hint="A link to Approvals, not what it says." checked=${!!a.approvals} onChange=${(v) => set('approvals', v)} />
    <${Toggle} label="A connection needs attention" hint="From the daily check." checked=${!!a.problems} onChange=${(v) => set('problems', v)} />
  </div>`;
}

function MobilizeEvents() {
  const r = useApi('/api/connections/mobilize/events', { quiet: true, live: ['connections.changed'] });
  if (r.error) return html`<p class="conn-note">Upcoming events could not be read: ${r.error.message}</p>`;
  if (!r.data) return html`<${Skeleton} h=${48} />`;
  const items = r.data.items || [];
  return html`<div class="conn-events">
    <p class="conn-alerts__title">Upcoming on Mobilize (read only)</p>
    ${items.length ? html`<ul>${items.map((e) => html`<li key=${e.id}>
      <span class="conn-events__when">${e.start_at ? dateTime(e.start_at) : 'No date'}</span>
      ${e.url ? html`<a href=${e.url} target="_blank" rel="noopener noreferrer">${e.title}</a>` : html`<span>${e.title}</span>`}
      ${e.place && html`<span class="conn-meta">${e.place}</span>`}
      <${AddToSchedule} e=${e} />
    </li>`)}</ul>` : html`<p class="conn-note">No upcoming events.</p>`}
  </div>`;
}
