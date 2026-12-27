// Settings, Connections, Google Calendar (/settings/connections/google): the admin pastes the campaign's own Google
// sign-in client (made once in Google Cloud), connects the candidate's Google account, picks which calendars show and
// which one new events go to, and can sync, reconnect or disconnect. Also here: other calendars read from their secret
// iCal address, and the campaign schedule's own feed address for phones. Owners and admins only (manage_connections).
// Nobody is ever invited or emailed through Google: no guests are added and every change is sent quietly.
//
// The default export is the whole page. The Settings page that lists connections can render it inside its own page
// with `embedded` (no Page wrapper).

import { html, useState, useEffect } from '/js/lib/html.js';
import {
  Page, Stack, Card, Button, Badge, Callout, Banner, Skeleton, Field, Input, Toggle, KeyValue, CopyButton, Stepper,
  EmptyState, Select, toast, confirm, Icon, cx,
} from '/js/ui/index.js';
import { api, useApi } from '/js/lib/api.js';
import { useSession } from '/js/lib/store.js';
import { useCss } from '/js/lib/css.js';
import { useRoute, setQuery, Link } from '/js/lib/router.js';
import { relTime, dateTime, plural } from '/js/lib/format.js';
import { Meta } from '/js/pages/schedule/shared.js';

const LIVE = ['schedule.event.changed'];
const TONES = ['mint', 'sky', 'peach', 'lavender', 'butter', 'rose', 'sage', 'sand', 'slate'];

function Ago({ at, empty = 'Not yet' }) {
  if (!at) return html`<span class="sch-muted">${empty}</span>`;
  return html`<time datetime=${at} title=${dateTime(at)}>${relTime(at)}</time>`;
}

export function GoogleConnection({ embedded }) {
  useCss('/css/pages/schedule.css');
  const session = useSession();
  const route = useRoute();
  const allowed = session.can('manage_connections');
  const g = useApi(allowed ? '/api/schedule/google' : null, { live: LIVE, skip: !allowed });
  const c = g.data;
  const q = route.query || {};

  const body = !allowed
    ? html`<${EmptyState} icon="lock" title="Only an owner or admin can change this">Ask one of them to connect Google Calendar.<//>`
    : !c ? html`<div class="sch-stack"><${Skeleton} h=${160} /><${Skeleton} h=${260} /></div>`
    : html`<div class="sch-conn">
        ${q.connected ? html`<${Banner} tone="good" icon="circle-check" title="Google Calendar is connected"
            action=${html`<${Button} size="sm" variant="ghost" onClick=${() => setQuery({ connected: undefined })}>Close<//>`}>
            The calendar is being read now. Pick which calendars show below.<//>` : null}
        ${q.error ? html`<${Banner} tone="bad" icon="circle-alert" title="Google did not connect"
            action=${html`<${Button} size="sm" variant="ghost" onClick=${() => setQuery({ error: undefined })}>Close<//>`}>${String(q.error).slice(0, 300)}<//>` : null}
        <${Intro} c=${c} reload=${g.reload} />
        ${c.connected || c.status === 'needs_reconnect' ? html`<${Calendars} c=${c} reload=${g.reload} />` : null}
        <${ClientCard} c=${c} reload=${g.reload} />
        <${IcalCard} />
        <${FeedCard} />
        <p class="sch-muted sch-center">See it all on the <${Link} href="/schedule" class="sch-link">Calendar<//>.</p>
      </div>`;
  if (embedded) return body;
  return html`<${Page} title="Google Calendar" subtitle="Keep the campaign schedule and the candidate's Google Calendar the same, both ways."
    back=${{ label: 'Connections', href: '/settings/connections' }}>${body}<//>`;
}

export default function GoogleConnectionPage({ route, embedded }) {
  return html`<${GoogleConnection} route=${route} embedded=${embedded} />`;
}

function Intro({ c, reload }) {
  const [busy, setBusy] = useState('');
  async function connect() {
    setBusy('connect');
    try {
      const r = await api.post('/api/schedule/google/connect', {});
      if (c.on_this_computer) { window.open(r.url, '_blank', 'noopener'); toast('Finish in the browser window that opened. This page updates by itself.'); setBusy(''); }
      else window.location.assign(r.url);
    } catch { setBusy(''); }
  }
  async function sync() {
    setBusy('sync');
    try { await api.post('/api/schedule/google/sync', {}); toast('Checking Google Calendar now', { tone: 'good' }); } finally { setBusy(''); }
  }
  async function disconnect() {
    const ok = await confirm({ title: 'Disconnect Google Calendar?', body: 'Events stay in Campaign HQ but stop syncing. Events that only came from Google are removed from the schedule. Nothing is deleted in Google.', confirmLabel: 'Disconnect', danger: true });
    if (!ok) return;
    setBusy('off');
    try { await api.post('/api/schedule/google/disconnect', {}); toast('Disconnected'); reload(); } finally { setBusy(''); }
  }
  const ready = c.client_id_set && c.secret_set;
  if (c.status === 'needs_reconnect') {
    return html`<${Card} tone="rose" icon="calendar-x" title="Google Calendar needs to be connected again">
      <p class="sch-lead">${c.error || 'Google stopped accepting our sign-in, so changes are not reaching Google Calendar.'} Changes made here are kept and will go over once it is connected.</p>
      <${Stack} row gap=${2} wrap>
        <${Button} variant="primary" icon="refresh-cw" loading=${busy === 'connect'} onClick=${connect}>Reconnect<//>
        <${Button} variant="ghost" loading=${busy === 'off'} onClick=${disconnect}>Disconnect<//>
      <//>
    <//>`;
  }
  if (c.connected) {
    return html`<${Card} tone="mint" icon="calendar-check" title="Connected to Google Calendar">
      <${KeyValue} items=${[
        { label: 'Account', value: c.account || 'Google account' },
        { label: 'Connected', value: html`<${Ago} at=${c.connected_at} />` },
        { label: 'Last checked', value: html`<${Ago} at=${c.last_sync_at} />` },
        { label: 'Updates', value: c.push ? 'Instant when Google allows, and every 5 minutes' : 'Every 5 minutes' },
        { label: 'Waiting to send', value: c.waiting ? plural(c.waiting, 'change') : 'Nothing' },
      ]} />
      ${c.problems?.length ? html`<div class="sch-problems">
          <h4>Not in Google Calendar yet</h4>
          <ul>${c.problems.map((p) => html`<li><${Link} class="sch-link" href=${`/schedule?event=${p.id}`}>${p.title}<//>: ${p.sync_error || 'it will try again'}</li>`)}</ul>
        </div>` : null}
      <${Stack} row gap=${2} wrap>
        <${Button} variant="primary" icon="refresh-cw" loading=${busy === 'sync'} onClick=${sync}>Sync now<//>
        <${Button} variant="ghost" loading=${busy === 'off'} onClick=${disconnect}>Disconnect<//>
      <//>
    <//>`;
  }
  return html`<${Card} tone="sky" icon="calendar" title="Connect the candidate's Google Calendar">
    <p class="sch-lead">Events added here appear in Google Calendar, and events added there appear here. Guests are never added and nobody gets an email from it.</p>
    ${ready ? html`<p class="sch-muted">Sign in with the Google account whose calendar the candidate uses. Google asks to allow two things: seeing the list of calendars, and changing events on calendars that account owns.</p>`
      : html`<${Callout} tone="info" icon="list-checks" title="One-time setup first">Follow the steps below to make the campaign's own Google sign-in, then come back here to connect.<//>`}
    <${Button} variant="primary" icon="log-in" disabled=${!ready} loading=${busy === 'connect'} onClick=${connect}>Connect Google Calendar<//>
  <//>`;
}

function Calendars({ c, reload }) {
  async function patch(id, body, msg) {
    await api.patch(`/api/schedule/calendars/${id}`, body);
    if (msg) toast(msg, { tone: 'good' });
    reload();
  }
  async function refresh() {
    await api.post('/api/schedule/google/calendars', {});
    toast('Calendar list refreshed', { tone: 'good' });
    reload();
  }
  const cals = c.calendars || [];
  const writable = cals.filter((x) => x.access === 'owner' || x.access === 'writer');
  const target = cals.find((x) => x.write_target);
  return html`<${Card} icon="layers" title="Which calendars" subtitle="Shown calendars appear on the Schedule. New events go to the one you pick."
      action=${html`<${Button} size="sm" variant="ghost" icon="rotate-cw" onClick=${refresh}>Refresh list<//>`}>
    ${writable.length ? html`<${Field} label="New events go to">
        <${Select} value=${target?.id || ''} onChange=${(v) => v && patch(v, { write_target: true }, 'New events will go there')}
          options=${[...(target ? [] : [{ value: '', label: 'Pick a calendar' }]), ...writable.map((x) => ({ value: x.id, label: x.name }))]} /><//>` : null}
    <ul class="sch-cals">${cals.map((x) => html`<li class="sch-calrow">
      <span class="sch-calrow__dot" style=${`background: var(--${x.tone || 'slate'}-solid)`}></span>
      <div class="sch-calrow__body">
        <b>${x.name}</b>
        <${Meta} class="sch-muted" parts=${[x.access === 'owner' || x.access === 'writer' ? 'Two way' : 'Read only (change it in Google)', x.event_count ? plural(x.event_count, 'event') : null, x.last_sync_at ? `Checked ${relTime(x.last_sync_at)}` : null]} />
        ${x.error ? html`<span class="sch-bad">${x.error}</span>` : null}
      </div>
      ${x.write_target ? html`<${Badge} tone="good">New events<//>` : null}
      <select class="sch-tone" aria-label=${`Colour for ${x.name}`} value=${x.tone || 'slate'} onChange=${(e) => patch(x.id, { tone: e.currentTarget.value })}>
        ${TONES.map((t) => html`<option value=${t}>${t[0].toUpperCase() + t.slice(1)}</option>`)}
      </select>
      <${Toggle} checked=${!!x.shown} onChange=${(v) => patch(x.id, { shown: v }, v ? `${x.name} is shown` : `${x.name} is hidden`)} label=${`Show ${x.name}`} />
    </li>`)}</ul>
  <//>`;
}

function ClientCard({ c, reload }) {
  const [id, setId] = useState('');
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const [open, setOpen] = useState(!(c.client_id_set && c.secret_set));
  useEffect(() => { setId(c.client_id || ''); }, [c.client_id]);
  async function save() {
    setBusy(true); setErr(null);
    try {
      await api.post('/api/schedule/google/client', { client_id: id.trim() || undefined, client_secret: secret.trim() || undefined }, { quiet: true });
      setSecret('');
      toast('Saved. Now press Connect Google Calendar above.', { tone: 'good' });
      reload();
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  }
  const steps = [
    { title: 'Open Google Cloud', body: html`Go to <a class="sch-link" href="https://console.cloud.google.com/projectcreate" target="_blank" rel="noopener">console.cloud.google.com</a> signed in with the campaign's Google account and make a project called "Campaign HQ".` },
    { title: 'Turn on the Calendar API', body: html`In the project, open <a class="sch-link" href="https://console.cloud.google.com/apis/library/calendar-json.googleapis.com" target="_blank" rel="noopener">Google Calendar API</a> and press Enable.` },
    { title: 'Set up the sign-in screen', body: 'Under Google Auth Platform, fill in the app name and a support email. Choose Internal if the campaign uses Google Workspace, otherwise External. With External, open Audience and press Publish app: left on Testing, Google signs the calendar out every 7 days. Google may then say the app is not verified; press Advanced and carry on, since it is your own app.' },
    { title: 'Add the two permissions', body: html`Under Data access, add these two scopes:<ul class="sch-scopes">${String(c.scopes_recommended || '').split(' ').filter(Boolean).map((s) => html`<li><code>${s}</code> <${CopyButton} text=${s} /></li>`)}</ul>` },
    c.on_this_computer ? { title: 'Make the client', body: html`Under Clients, press Create client. For Application type pick <b>Desktop app</b>, then Create. There is no address to paste.` }
    : { title: 'Make the client', body: html`Under Clients, create a client of type Web application. Under Authorized redirect URIs paste this address exactly:
      <div class="sch-copyrow"><code>${c.redirect_uri}</code><${CopyButton} text=${c.redirect_uri} /></div>` },
    { title: 'Paste the ID and secret here', body: 'Google shows a client ID and a client secret. Paste both below and press Save.' },
  ];
  return html`<${Card} icon="key-round" title="The campaign's Google sign-in"
      subtitle=${c.client_id_set && c.secret_set ? 'Saved. You only change this if you make a new client in Google Cloud.' : 'Done once, about 10 minutes.'}
      action=${c.client_id_set && c.secret_set ? html`<${Button} size="sm" variant="ghost" onClick=${() => setOpen(!open)}>${open ? 'Hide' : 'Change'}<//>` : null}>
    ${open ? html`<div class="sch-form">
      <ol class="sch-steps">${steps.map((s, i) => html`<li><span class="sch-steps__n">${i + 1}</span><div><b>${s.title}</b><div class="sch-muted">${s.body}</div></div></li>`)}</ol>
      ${!c.push ? html`<${Callout} tone="info" icon="info">Campaign HQ is not on an https address, so Google can't tell it about changes right away. It checks every 5 minutes instead.<//>` : null}
      ${err ? html`<${Callout} tone="bad" icon="circle-alert">${err}<//>` : null}
      <${Field} label="Client ID"><${Input} value=${id} onInput=${setId} placeholder="1234-abc.apps.googleusercontent.com" autocomplete="off" spellcheck="false" /><//>
      <${Field} label="Client secret" hint=${c.secret_set ? 'A secret is saved. Paste a new one only to replace it.' : 'Kept locked away; it is never shown again.'}>
        <${Input} type="password" value=${secret} onInput=${setSecret} placeholder=${c.secret_set ? 'Saved' : 'GOCSPX-...'} autocomplete="off" /><//>
      <div><${Button} variant="primary" onClick=${save} loading=${busy} disabled=${!id.trim() && !secret.trim()}>Save<//></div>
    </div>` : null}
  <//>`;
}

function IcalCard() {
  const r = useApi('/api/schedule/calendars', { live: LIVE });
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);
  const links = (r.data?.items || []).filter((x) => x.provider === 'ical');
  async function add() {
    setBusy(true); setErr(null);
    try {
      await api.post('/api/schedule/calendars/ical', { name: name.trim() || undefined, url: url.trim() }, { quiet: true });
      setName(''); setUrl('');
      toast('Added. Its events show up in a minute.', { tone: 'good' });
      r.reload();
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  }
  async function remove(x) {
    if (!(await confirm({ title: `Remove ${x.name}?`, body: 'Its events leave the Schedule. Nothing changes in that calendar.', confirmLabel: 'Remove', danger: true }))) return;
    await api.del(`/api/schedule/calendars/${x.id}`);
    toast('Removed');
    r.reload();
  }
  async function toggle(x, v) { await api.patch(`/api/schedule/calendars/${x.id}`, { shown: v }); r.reload(); }
  return html`<${Card} icon="link" title="Other calendars by link" subtitle="Read only. Paste a calendar's secret iCal address (in Google: Settings, the calendar, Secret address in iCal format). Checked every 5 minutes.">
    ${links.length ? html`<ul class="sch-cals">${links.map((x) => html`<li class="sch-calrow">
        <span class="sch-calrow__dot" style=${`background: var(--${x.tone || 'slate'}-solid)`}></span>
        <div class="sch-calrow__body"><b>${x.name}</b>
          <${Meta} class="sch-muted sch-calrow__meta" parts=${[x.address, x.event_count ? plural(x.event_count, 'event') : null, x.last_sync_at ? `Checked ${relTime(x.last_sync_at)}` : 'Not read yet']} />
          ${x.error ? html`<span class="sch-bad">${x.error}</span>` : null}</div>
        <${Toggle} checked=${!!x.shown} onChange=${(v) => toggle(x, v)} label=${`Show ${x.name}`} />
        <${Button} size="sm" variant="ghost" icon="trash-2" onClick=${() => remove(x)}>Remove<//>
      </li>`)}</ul>` : null}
    <div class="sch-form">
      ${err ? html`<${Callout} tone="bad" icon="circle-alert">${err}<//>` : null}
      <div class="sch-grid2">
        <${Field} label="Name" optional><${Input} value=${name} onInput=${setName} placeholder="Field team" maxLength=${80} /><//>
        <${Field} label="Secret address"><${Input} value=${url} onInput=${setUrl} placeholder="https://calendar.google.com/calendar/ical/.../basic.ics" inputMode="url" autocomplete="off" /><//>
      </div>
      <div><${Button} icon="plus" onClick=${add} loading=${busy} disabled=${!url.trim()}>Add calendar<//></div>
    </div>
  <//>`;
}

function FeedCard() {
  const session = useSession();
  const allowed = session.can('manage_settings');
  const r = useApi(allowed ? '/api/schedule/feed' : null, { skip: !allowed });
  const [url, setUrl] = useState(null);
  if (!allowed) return null;
  async function change(action) {
    if (action !== 'create') {
      const ok = await confirm({
        title: action === 'reset' ? 'Make a new address?' : 'Turn the feed off?',
        body: 'Phones and apps using the old address stop getting updates.',
        confirmLabel: action === 'reset' ? 'Make a new one' : 'Turn off', danger: true,
      });
      if (!ok) return;
    }
    const x = await api.post('/api/schedule/feed', { action });
    setUrl(x.url || null);
    r.reload();
  }
  const f = r.data;
  return html`<${Card} icon="rss" title="The schedule on any phone" subtitle="A private address any calendar app can subscribe to. Private events show only as Busy. Anyone with the address can read it, so share it carefully.">
    ${['localhost', '127.0.0.1'].includes(window.location.hostname) && html`<${Callout} tone="warn" icon="monitor">This address only works on this computer. A phone needs Campaign HQ on a web address; to see the calendar on a phone, connect Google Calendar above.<//>`}
    ${!f ? html`<${Skeleton} h=${60} />` : url ? html`<div class="sch-form">
        <${Callout} tone="warn" icon="eye" title="Copy it now">This address is shown only once. Make a new one any time.<//>
        <div class="sch-copyrow"><code>${url}</code><${CopyButton} text=${url} /></div>
      </div>` : f.on ? html`<p class="sch-muted">The feed is on, made <${Ago} at=${f.created_at} />. The address was shown when it was made.</p>` : html`<p class="sch-muted">The feed is off.</p>`}
    ${f ? html`<${Stack} row gap=${2} wrap>
      ${f.on ? html`<${Button} icon="refresh-cw" onClick=${() => change('reset')}>Make a new address<//><${Button} variant="ghost" onClick=${() => change('off')}>Turn off<//>`
        : html`<${Button} variant="primary" icon="rss" onClick=${() => change('create')}>Make the address<//>`}
    <//>` : null}
  <//>`;
}
