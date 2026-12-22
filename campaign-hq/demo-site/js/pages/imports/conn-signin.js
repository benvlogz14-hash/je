// Settings, Connections, Sign-in and sync (/settings/connections/signin): for tools with no export or API. A browser
// window with its own saved profile opens the tool; the person signs in and goes to the page with the data; "Use this
// page" copies the tables on it; they pick one and check its columns; then it can be read again every day. Read only.
// VAN and NGP are refused (party data rules). Needs Chrome or Edge on the computer Campaign HQ runs on.

import { html, useState } from '../../lib/html.js';
import {
  Page, Section, Card, Button, Badge, Callout, Field, Input, Toggle, TimeInput, Stack, Skeleton, Sheet, EmptyState, KeyValue, toast, confirm,
} from '../../ui/index.js';
import { api, useApi } from '../../lib/api.js';
import { useSession } from '../../lib/store.js';
import { useCss } from '../../lib/css.js';
import { relTime, num } from '../../lib/format.js';
import { MappingSheet } from './importer.js';

const STATUS = {
  needs_signin: ['warn', 'Needs sign-in'],
  ready: ['good', 'Ready'],
  signed_out: ['warn', 'Signed out'],
  layout_changed: ['warn', 'Page changed'],
  error: ['bad', 'Needs a look'],
};

export default function SigninPage() {
  useCss('/css/pages/imports.css');
  const s = useSession();
  const r = useApi('/api/imports/signin', { live: ['imports.signin.*'] });
  const [adding, setAdding] = useState(false);
  const [mapping, setMapping] = useState(null);
  const back = { label: 'Connections', href: '/settings/connections' };
  const can = s.can('manage_connections');
  return html`<${Page} title="Sign-in and sync" back=${back}
    subtitle="For a tool with no export or API: sign in once, pick the table, and Campaign HQ reads it every day."
    actions=${can && html`<${Button} variant="primary" icon="plus" onClick=${() => setAdding(true)}>Add a source<//>`}>
    <div class="imp-page">
      <${Callout} tone="info" icon="info" title="Read only, and not for VAN or NGP">
        Campaign HQ only goes to the page you saved and reads the text in its tables. It never clicks, types or submits
        anything. VAN and NGP pages are refused: party data rules say voter-file data comes from an export or VAN's official
        connection. Some sites' terms do not allow automated reading; check before you add one.
      <//>
      ${r.data && !r.data.browser_found && html`<${Callout} tone="warn" icon="monitor" title="This needs the desktop or home-PC version">
        Campaign HQ could not find Chrome or Edge on the computer it runs on (a server has none). Install the desktop or
        home-PC version on a computer with Chrome or Edge to use sign-in and sync.
      <//>`}
      ${!r.data ? html`<${Skeleton} h=${200} />` : r.data.items.length === 0
        ? html`<${EmptyState} icon="log-in" title="No sources yet" action=${can && html`<${Button} onClick=${() => setAdding(true)}>Add a source<//>`}>
            Add a tool you sign in to, like a texting dashboard or a call-time tool.<//>`
        : r.data.items.map((x) => html`<${Source} key=${x.id} x=${x} can=${can} reload=${r.reload} onMap=${setMapping} />`)}
    </div>
    <${AddSheet} open=${adding} onClose=${() => { setAdding(false); r.reload(); }} />
    <${MappingSheet} id=${mapping} onClose=${() => { setMapping(null); r.reload(); }} />
  <//>`;
}

function AddSheet({ open, onClose }) {
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const add = async () => {
    setBusy(true); setErr('');
    try { await api.post('/api/imports/signin', { name, start_url: url }, { quiet: true }); setName(''); setUrl(''); onClose(); } catch (e) { setErr(e.message); }
    setBusy(false);
  };
  return html`<${Sheet} open=${open} onClose=${onClose} size="sm" title="Add a source"
    footer=${html`<${Button} variant="primary" loading=${busy} disabled=${!name.trim() || !url.trim()} onClick=${add}>Add<//>`}>
    <div class="imp-stack">
      <${Field} label="Name" hint="What the team calls it, like Texting replies."><${Input} value=${name} onInput=${setName} /><//>
      <${Field} label="Address to start at" hint="The tool's sign-in page or home page, starting with https://." error=${err}>
        <${Input} value=${url} onInput=${setUrl} placeholder="https://" spellcheck=${false} onEnter=${add} />
      <//>
    </div>
  <//>`;
}

function Source({ x, can, reload, onMap }) {
  const [busy, setBusy] = useState('');
  const [cap, setCap] = useState(null);
  const [time, setTime] = useState(x.sync_time);
  const st = STATUS[x.status] || ['slate', x.status];
  const call = async (what, fn) => {
    setBusy(what);
    try { await fn(); } catch { /* toast */ }
    setBusy('');
  };
  const open = () => call('open', async () => { await api.post(`/api/imports/signin/${x.id}/open`); toast('A browser window opened. Sign in, go to the page with the data, then press Use this page.'); reload(); });
  const capture = () => call('capture', async () => { setCap(await api.post(`/api/imports/signin/${x.id}/capture`)); });
  const close = () => call('close', async () => { await api.post(`/api/imports/signin/${x.id}/close`); reload(); });
  const use = (i) => call('use', async () => {
    const r = await api.post(`/api/imports/signin/${x.id}/use`, { capture_id: cap.capture_id, index: i });
    setCap(null);
    await api.post(`/api/imports/signin/${x.id}/close`);
    onMap(r.batch_id);
  });
  const sync = () => call('sync', async () => { const r = await api.post(`/api/imports/signin/${x.id}/sync`); toast(r.message, { tone: r.ok ? 'good' : 'bad' }); reload(); });
  const save = (body) => call('save', async () => { await api.patch(`/api/imports/signin/${x.id}`, body); reload(); });
  const remove = () => call('remove', async () => {
    if (!(await confirm({ title: `Remove ${x.name}?`, body: 'Its saved sign-in is deleted from this computer. Lines already imported stay.', confirmLabel: 'Remove', danger: true }))) return;
    await api.del(`/api/imports/signin/${x.id}`); reload();
  });
  let host = '';
  try { host = new URL(x.page_url || x.start_url).host; } catch { host = ''; }
  return html`<${Section} title=${x.name} action=${html`<${Badge} tone=${st[0]} dot>${st[1]}<//>`}>
    <${Card} icon="log-in" iconTone="lavender" title=${host} subtitle=${x.page_url ? 'Reads the page you picked' : 'Starts at the address you gave'}>
      <div class="imp-stack">
        ${x.last_error && html`<${Callout} tone="warn" icon="circle-alert">${x.last_error}<//>`}
        <${KeyValue} cols=${3} items=${[
          { label: 'Last sync', value: x.last_sync_at ? relTime(x.last_sync_at) : 'Not yet' },
          { label: 'Rows found', value: x.last_rows != null ? num(x.last_rows) : 'None yet' },
          { label: 'New last time', value: x.last_new != null ? num(x.last_new) : 'None yet' },
        ]} />
        ${can && html`<${Stack} row gap=${2} wrap>
          ${x.window_open
            ? html`<${Button} variant="primary" icon="table" loading=${busy === 'capture'} onClick=${capture}>Use this page<//>
                <${Button} variant="ghost" loading=${busy === 'close'} onClick=${close}>Close the window<//>`
            : html`<${Button} variant=${x.status === 'ready' ? 'secondary' : 'primary'} icon="log-in" loading=${busy === 'open'} onClick=${open}>${x.status === 'ready' ? 'Open it' : 'Open and sign in'}<//>`}
          ${x.status !== 'needs_signin' && x.page_url && html`<${Button} icon="refresh-cw" loading=${busy === 'sync'} onClick=${sync}>Sync now<//>`}
          <${Button} variant="ghost" icon="trash-2" onClick=${remove}>Remove<//>
        <//>`}
        ${can && x.page_url && html`<${Stack} row gap=${3} wrap align="end">
          <${Toggle} checked=${!!x.sync_on} onChange=${(on) => save({ sync_on: on, sync_time: time })} label=${`Sync every day at ${time}`} hint="It opens hidden with the same sign-in. If the site signed out or the table changed, it stops and tells you." />
          <${Field} label="Time"><${TimeInput} value=${time} onChange=${(t) => { setTime(t); if (x.sync_on) save({ sync_time: t }); }} /><//>
        <//>`}
      </div>
    <//>
    <${Sheet} open=${!!cap} onClose=${() => setCap(null)} size="lg" title="Pick the table to bring in" subtitle=${cap ? cap.title || cap.url : ''}>
      ${cap && (cap.tables.length === 0
        ? html`<${EmptyState} icon="table" title=${cap.signed_out ? 'This looks like a sign-in page' : 'No tables on this page'}>
            ${cap.signed_out ? 'Sign in first, then go to the page with the data.' : 'Go to the page that lists the data as a table, then press Use this page again.'}<//>`
        : html`<div class="imp-stack">${cap.tables.map((t) => html`<${Card} key=${t.index} title=${t.label || `Table ${t.index + 1}`} subtitle=${`${num(t.rows)} rows`}
            action=${html`<${Button} size="sm" variant="primary" loading=${busy === 'use'} onClick=${() => use(t.index)}>Use this table<//>`}>
            <div class="imp-capture"><table class="imp-capture__table"><thead><tr>${t.headers.map((h, i) => html`<th key=${i}>${h}</th>`)}</tr></thead>
              <tbody>${t.sample.map((row, i) => html`<tr key=${i}>${row.map((c, j) => html`<td key=${j}>${c}</td>`)}</tr>`)}</tbody></table></div>
          <//>`)}</div>`)}
    <//>
  <//>`;
}
