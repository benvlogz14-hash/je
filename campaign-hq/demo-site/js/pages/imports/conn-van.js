// Settings, Connections, VAN (official connection) (/settings/connections/van): the optional VAN API key form with a
// Test button, a person lookup by VAN ID and an export of a saved list. Read only. Not tested with a real VAN account.

import { html, useState, useEffect } from '../../lib/html.js';
import { Page, Section, Card, Button, Badge, Callout, Field, Input, Segmented, Stack, Skeleton, KeyValue, EmptyState, toast, confirm } from '../../ui/index.js';
import { api, useApi } from '../../lib/api.js';
import { useSession } from '../../lib/store.js';
import { useCss } from '../../lib/css.js';
import { relTime } from '../../lib/format.js';

export default function VanPage() {
  useCss('/css/pages/imports.css');
  const s = useSession();
  const r = useApi('/api/imports/van');
  const back = { label: 'Connections', href: '/settings/connections' };
  return html`<${Page} title="VAN (official connection)" back=${back} subtitle="Optional. Most campaigns use a daily export file instead.">
    <div class="imp-page">
      <${Callout} tone="warn" icon="circle-alert" title="Not tested with a real VAN account">
        This follows VAN's public instructions and was only tried against a stand-in. VAN gives keys through your VAN
        administrator, and new keys often can only send data in, not read it out, until VAN approves more. If that is
        your case, use <a class="imp-link" href="/settings/connections/imports">Import files</a> with a daily export.
      <//>
      ${!r.data ? html`<${Skeleton} h=${240} />` : html`
        <${KeyForm} v=${r.data} reload=${r.reload} can=${s.can('manage_connections')} />
        ${r.data.has_key && html`<${Lookup} canPeople=${s.can('view_donors')} />`}`}
      <p class="imp-muted imp-small">Read only: Campaign HQ never writes anything into VAN.</p>
    </div>
  <//>`;
}

function KeyForm({ v, reload, can }) {
  const [app, setApp] = useState(v.app_name || '');
  const [key, setKey] = useState('');
  const [mode, setMode] = useState(v.mode || 'campaign');
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  useEffect(() => { setApp(v.app_name || ''); setMode(v.mode || 'campaign'); }, [v.app_name, v.mode]);
  if (!can) return html`<${EmptyState} icon="lock" title="Only an owner or admin can change this" />`;
  const save = async () => {
    setBusy('save'); setErr('');
    try { await api.put('/api/imports/van', { app_name: app, mode, api_key: key }, { quiet: true }); setKey(''); toast('Saved', { tone: 'good' }); reload(); } catch (e) { setErr(e.message); }
    setBusy('');
  };
  const test = async () => {
    setBusy('test');
    try { await api.post('/api/imports/van/test'); reload(); } catch { /* toast */ }
    setBusy('');
  };
  const remove = async () => {
    if (!(await confirm({ title: 'Remove the VAN connection?', body: 'The key is deleted. Imports already here stay.', confirmLabel: 'Remove', danger: true }))) return;
    try { await api.del('/api/imports/van'); toast('Removed'); reload(); } catch { /* toast */ }
  };
  const t = v.last_test;
  return html`<${Section} title="Your VAN key">
    <${Card} icon="key-round" title="Application name and API key" action=${html`<${Badge} tone=${v.has_key ? (t && t.ok ? 'good' : 'warn') : 'slate'} dot>${v.has_key ? (t ? (t.ok ? 'Works' : 'Needs a look') : 'Not tested') : 'Not connected'}<//>`}>
      <div class="imp-stack">
        <${Field} label="Application name" hint="VAN's name for your connection, from the email your VAN administrator sent.">
          <${Input} value=${app} onInput=${setApp} autocomplete="off" spellcheck=${false} />
        <//>
        <${Field} label="API key" hint=${v.has_key ? 'Saved and hidden. Paste a new one only to replace it.' : 'Kept locked away; never shown again.'} error=${err}>
          <${Input} type="password" value=${key} onInput=${setKey} autocomplete="new-password" placeholder=${v.has_key ? 'Saved' : 'Paste the key'} />
        <//>
        <${Field} label="Which VAN">
          <${Segmented} value=${mode} onChange=${setMode} options=${[{ value: 'campaign', label: 'My Campaign' }, { value: 'voters', label: 'My Voters' }]} />
        <//>
        <${Stack} row gap=${2} wrap>
          <${Button} variant="primary" loading=${busy === 'save'} disabled=${!app.trim() || (!v.has_key && !key.trim())} onClick=${save}>Save<//>
          ${v.has_key && html`<${Button} icon="shield-check" loading=${busy === 'test'} onClick=${test}>Test connection<//>`}
          ${v.has_key && html`<${Button} variant="danger" onClick=${remove}>Remove<//>`}
        <//>
        ${t && html`<div class="imp-test">
          <p class="imp-muted">Tested ${relTime(t.at)}</p>
          ${(t.lines || []).map((l, i) => html`<${Callout} key=${i} tone=${l.ok ? 'good' : 'warn'} icon=${l.ok ? 'check' : 'circle-alert'}>${l.text}<//>`)}
        </div>`}
      </div>
    <//>
  <//>`;
}

function Lookup({ canPeople }) {
  const [vid, setVid] = useState('');
  const [p, setP] = useState(null);
  const [list, setList] = useState('');
  const [busy, setBusy] = useState('');
  const find = async () => {
    setBusy('find'); setP(null);
    try { setP(await api.post('/api/imports/van/person', { van_id: vid })); } catch { /* toast */ }
    setBusy('');
  };
  const exp = async () => {
    setBusy('export');
    try { await api.post('/api/imports/van/export', { saved_list_id: Number(list) }); toast('VAN is making the file. You get a notice when it is ready to check.', { tone: 'good' }); } catch { /* toast */ }
    setBusy('');
  };
  return html`<${Section} title="Read from VAN">
    <${Card} icon="search" title="Look someone up">
      ${!canPeople ? html`<p class="imp-muted">Looking people up needs access to donors.</p>` : html`<div class="imp-stack">
        <${Stack} row gap=${2} wrap align="end">
          <${Field} label="VAN ID"><${Input} value=${vid} onInput=${setVid} inputmode="numeric" onEnter=${find} /><//>
          <${Button} loading=${busy === 'find'} disabled=${!vid.trim()} onClick=${find}>Look up<//>
        <//>
        ${p && html`<${KeyValue} cols=${2} items=${[
          { label: 'Name', value: [p.first_name, p.last_name].filter(Boolean).join(' ') || 'Not given' },
          { label: 'ZIP', value: p.zip || 'Not given' },
          { label: 'Email', value: p.email || 'Not given' },
          { label: 'Phone', value: p.phone || 'Not given' },
        ]} />`}
      </div>`}
    <//>
    <${Card} icon="download" title="Export a saved list">
      <div class="imp-stack">
        <p>VAN makes the file; Campaign HQ downloads it and shows it to check, like any import. Needs a key with export access.</p>
        <${Stack} row gap=${2} wrap align="end">
          <${Field} label="Saved list number"><${Input} value=${list} onInput=${setList} inputmode="numeric" /><//>
          <${Button} loading=${busy === 'export'} disabled=${!/^\d+$/.test(list)} onClick=${exp}>Export<//>
        <//>
      </div>
    <//>
  <//>`;
}
