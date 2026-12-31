// Settings, Connections (/settings/connections): every outside service as one short row, from GET /api/connections
// (each module registers its own connector in the core registry): what needs a look, what works, what to set up first,
// extras, and tools that only have file exports. A row has one button; pressing the row opens the rest (when it last
// synced, what went wrong, the steps to get a key, Test, Disconnect). Services with their own screen open it; key-only
// services are connected in a sheet here. Keys never come back from the server: only "saved, ends in 4f2a". Owners
// and admins only (manage_connections).

import { html, useState, useEffect } from '/js/lib/html.js';
import {
  Page, Section, Badge, Button, Icon, EmptyState, Skeleton, Sheet, Field, Input, Toggle, Callout, toast, confirm,
} from '/js/ui/index.js';
import { api, useApi } from '/js/lib/api.js';
import { useSession } from '/js/lib/store.js';
import { useCss } from '/js/lib/css.js';
import { relTime, dateTime, dayKey, getTimeZone, money } from '/js/lib/format.js';

const LIGHT = {
  connected: { tone: 'good', label: 'Connected' },
  attention: { tone: 'warn', label: 'Needs attention' },
  off: { tone: 'neutral', label: 'Not connected' },
};

export default function ConnectionsPage() {
  useCss('/css/pages/connections.css');
  const session = useSession();
  const allowed = session.can('manage_connections');
  const r = useApi(allowed ? '/api/connections' : null, { skip: !allowed, live: ['connections.changed'] });
  const out = useApi(allowed ? '/api/outreach/setup' : null, { skip: !allowed, quiet: true });
  const [busy, setBusy] = useState(false);

  // Open the card named in the address (#conn-openfec), once the cards are there.
  useEffect(() => {
    if (!r.data || !location.hash.startsWith('#conn-')) return;
    const el = document.getElementById(location.hash.slice(1));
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
    return html`<${Page} title="Connections"><div class="conn-list">${[1, 2, 3, 4, 5, 6].map((i) => html`<${Skeleton} key=${i} h=${64} round />`)}</div><//>`;
  }
  const d = r.data;
  // Asks every connected service for anything new, then checks the keys. It only reads; nothing is sent.
  const refresh = async () => {
    setBusy(true);
    const up = new Set(d.groups.flatMap((g) => g.items).filter((i) => i.level !== 'off' && !i.sample).map((i) => i.id));
    try {
      await Promise.allSettled(PULL_NOW.filter(([id]) => up.has(id)).map(([, path]) => api.post(path, {}, { quiet: true })));
      const res = await api.post('/api/connections/check', {}, { quiet: true });
      toast(up.size || res.checked ? 'Everything is up to date.' : 'Nothing is connected yet.', { tone: 'good' });
      r.reload();
      out.reload();
    } catch (e) { toast(e.message, { tone: 'bad' }); } finally { setBusy(false); }
  };
  // Texts and unsubscribes are fetched by Outreach: a failed fetch shows on their rows too.
  const fetched = { twilio: out.data && out.data.texts, sendgrid: out.data && out.data.email_stops };
  const items = d.groups.flatMap((g) => g.items).map((i) => {
    const f = i.level === 'connected' && !i.sample && fetched[i.id];
    if (!f) return i;
    return f.last_error ? { ...i, level: 'attention', summary: 'The last check did not work', last_error: f.last_error } : { ...i, last_sync_at: f.last_ok_at || i.last_sync_at };
  });
  const at = (i) => { const n = FIRST.indexOf(i.id); return n < 0 ? 99 : n; };
  const sorted = [...items].sort((a, b) => at(a) - at(b));
  const bad = sorted.filter((i) => i.level === 'attention');
  const on = sorted.filter((i) => i.level === 'connected');
  const off = sorted.filter((i) => i.level === 'off');
  const first = off.filter((i) => FIRST.includes(i.id));
  const rest = off.filter((i) => !FIRST.includes(i.id));
  const soon = d.groups.flatMap((g) => g.soon);
  const list = (title, note, xs) => xs.length > 0 && html`<${Section} title=${title} subtitle=${note}>
    <div class="conn-list">${xs.map((it) => html`<${ConnRow} key=${it.id} it=${it} alerts=${d.alerts} reload=${r.reload} />`)}</div>
  <//>`;
  return html`<${Page} title="Connections"
      subtitle="Press Connect, paste the key, done. Campaign HQ then gets new things by itself while it is open."
      actions=${html`<${Button} icon="refresh-cw" loading=${busy} onClick=${refresh}>Refresh<//>`}>
    <div class="conn-page">
      ${list('Needs a look', 'Press one to see what to do.', bad)}
      ${list('Working', '', on)}
      ${list('Set these up first', 'The ones that matter most, in order.', first)}
      <${CallsRow} />
      ${list('Extras', 'Only if the campaign uses them.', rest)}
      ${soon.length > 0 && html`<${Section} title="Bring in with a file" subtitle="These have no direct connection yet. Export from them and drop the file here.">
        <div class="conn-list">${soon.map((it) => html`<${SoonRow} key=${it.id} it=${it} />`)}</div>
      <//>`}
      <p class="conn-meta">Keys are kept locked and never shown again.</p>
    </div>
  <//>`;
}

// What to connect first, in the order that matters.
const FIRST = ['actblue', 'google', 'email', 'twilio', 'meta', 'ai'];

// How often each one brings things in by itself while Campaign HQ is open. No webhook is needed for any of these.
// Where to ask for new things right now.
const PULL_NOW = [
  ['actblue', '/api/actblue/sync'], ['google', '/api/schedule/refresh'], ['email', '/api/mail/account/sync'],
  ['twilio', '/api/outreach/texts/refresh'], ['meta', '/api/channels/refresh'], ['folder', '/api/imports/folder/scan'],
  ['mobilize', '/api/connections/mobilize/pull'], ['actionnetwork', '/api/connections/actionnetwork/pull'],
];
const PULLS = {
  actblue: 'New gifts every 15 minutes',
  google: 'The calendar every 5 minutes',
  email: 'New email every minute',
  twilio: 'New texts every minute',
  sendgrid: 'Unsubscribes every 10 minutes',
  meta: 'New messages every minute',
  folder: 'New files every minute',
  mobilize: 'New sign-ups every 30 minutes',
  actionnetwork: 'New people every hour',
};

/** The call list link lives on Home; it is shown here until it is set. */
function CallsRow() {
  const calls = useApi('/api/schedule/calls/team', { quiet: true });
  if (!calls.data || (calls.data.settings && calls.data.settings.url)) return null;
  return html`<div class="conn-list"><div class="conn-row" data-tone="mint">
    <span class="conn-row__icon"><${Icon} name="phone" /></span>
    <span class="conn-row__name"><b>Call list link</b><span>The Call time button opens straight on the list. Press the gear on Home's Call time card.</span></span>
    <${Button} size="sm" href="/">Open Home<//>
  </div></div>`;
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

function ConnRow({ it, alerts, reload }) {
  const [open, setOpen] = useState(location.hash === `#conn-${it.id}`);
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

  // Slack has its own screen; its alert switches live there once the app is connected.
  const app = it.id === 'slack' && (it.masks || []).some((m) => m.label === 'Bot token');
  const go = it.keyed && !it.page
    ? html`<${Button} size="sm" variant=${on ? 'secondary' : 'primary'} onClick=${() => setSheet(true)}>${on ? 'Change' : 'Connect'}<//>`
    : html`<${Button} size="sm" variant=${real ? 'secondary' : 'primary'} href=${it.page}>${real ? 'Open' : 'Connect'}<//>`;
  const pulls = on && !it.sample && it.level === 'connected' && PULLS[it.id];
  return html`<div id=${`conn-${it.id}`} class="conn-slot" data-tone=${it.tone}>
    <div class="conn-row">
      <button type="button" class="conn-row__open" aria-expanded=${open} onClick=${() => setOpen(!open)}>
        <span class="conn-row__icon"><${Icon} name=${it.icon} /></span>
        <span class="conn-row__name"><b>${it.name}</b><span>${on ? it.last_error && it.level === 'attention' ? it.last_error : pulls || it.summary : it.about}</span></span>
        <${Icon} name="chevron-down" class="conn-row__more" />
      </button>
      <${Badge} tone=${light.tone} dot>${it.sample ? `Sample: ${light.label}` : light.label}<//>
      ${go}
    </div>
    ${open && html`<div class="conn-more">
      <p class="conn-about">${it.about}</p>
      <div class="conn-state">
        ${on && html`<p class="conn-summary">${it.summary}</p>`}
        ${it.last_sync_at && html`<p class="conn-meta" title=${dateTime(it.last_sync_at)}>Last synced ${relTime(it.last_sync_at)}</p>`}
        ${it.last_checked_at && html`<p class="conn-meta" title=${dateTime(it.last_checked_at)}>Last checked ${relTime(it.last_checked_at)}</p>`}
        ${(it.masks || []).map((m) => html`<p key=${m.label} class="conn-meta"><span class="conn-meta__k">${m.label}:</span> ${m.mask}</p>`)}
      </div>
      ${it.last_error && html`<${Callout} tone="warn" title="What went wrong">${it.last_error}<//>`}
      ${it.keyed && html`<p class="conn-note">${it.use_today}</p>`}
      ${it.id === 'slack' && on && !app && html`<${SlackAlerts} alerts=${alerts} reload=${reload} />`}
      ${it.id === 'openfec' && on && html`<${FecLookup} />`}
      ${it.id === 'mobilize' && on && html`<${MobilizeEvents} />`}
      ${!(it.page && it.keyed) && html`<${Steps} it=${it} />`}
      ${on && !app && html`<div class="conn-actions">
        ${(it.keyed || (it.can_test && real)) && html`<${Button} size="sm" variant="secondary" icon="refresh-cw" loading=${testing} onClick=${test}>Test<//>`}
        ${it.keyed && html`<${Button} size="sm" variant="ghost" onClick=${disconnect}>Disconnect<//>`}
      </div>`}
    </div>`}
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

function SoonRow({ it }) {
  return html`<div id=${`conn-${it.id}`} class="conn-slot"><div class="conn-row">
    <span class="conn-row__icon"><${Icon} name=${it.icon} /></span>
    <span class="conn-row__name"><b>${it.name}</b><span>${it.today}</span></span>
    <${Button} size="sm" variant="secondary" href=${it.page}>Import files<//>
  </div></div>`;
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
