// Field, Voter file (/field/voters): import the state's voter list and vote history (Colorado's EX-003 and EX-002,
// or any state's), check how each column is read, then search the voters. A newer copy of the list updates each voter
// by their voter ID and marks the ones no longer on it. Everything from the file is shown as text.

import { html, useState, useEffect } from '/js/lib/html.js';
import {
  Page, Card, Section, Grid, Stat, Sheet, Button, Badge, Callout, Select, Field, FileDrop, Checkbox, Segmented, Table, SearchInput,
  Skeleton, EmptyState, Progress, toast, confirm,
} from '/js/ui/index.js';
import { api, useApi } from '/js/lib/api.js';
import { useLive } from '/js/lib/live.js';
import { navigate } from '/js/lib/router.js';
import { useCss } from '/js/lib/css.js';
import { num, plural, relTime, bytes } from '/js/lib/format.js';
import { PARTY_TONE } from './shared.js';

const PARTY = { DEM: 'Democrat', UAF: 'Unaffiliated', REP: 'Republican', LIB: 'Libertarian', GRN: 'Green', OTH: 'Another party' };

/** Sends the file as it is (no form), so a statewide file streams straight to disk. */
function sendFile(file, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/field/files', true);
    xhr.setRequestHeader('X-HQ-Request', '1');
    xhr.setRequestHeader('Accept', 'application/json');
    xhr.setRequestHeader('X-File-Name', encodeURIComponent(file.name || 'voter-file.csv'));
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
    xhr.onerror = () => reject(new Error('We could not reach Campaign HQ. Check your connection and try again.'));
    xhr.onload = () => {
      let data = null;
      try { data = JSON.parse(xhr.responseText); } catch { /* not json */ }
      if (xhr.status >= 200 && xhr.status < 300) resolve(data);
      else reject(new Error((data && data.error && data.error.message) || 'The upload did not work. Please try again.'));
    };
    xhr.send(file);
  });
}

function countsLine(i) {
  const k = i.counts || {};
  if (i.kind === 'history') return `${num(k.votes || 0)} votes in ${plural(k.elections || 0, 'election')}`;
  const parts = [`${num(k.new || 0)} new`];
  if (k.changed) parts.push(`${num(k.changed)} changed`);
  if (k.same) parts.push(`${num(k.same)} the same`);
  if (k.back) parts.push(`${num(k.back)} back on the list`);
  if (k.removed) parts.push(`${num(k.removed)} no longer on the list`);
  if (k.linked) parts.push(`${num(k.linked)} matched to donors or contacts`);
  return parts.join(', ');
}

export function MappingSheet({ id, onClose, agreed, useNote }) {
  const r = useApi(id ? `/api/field/imports/${id}` : null);
  const st = useApi('/api/field/status');
  const [tick, setTick] = useState(false);
  const [busy, setBusy] = useState(false);
  const d = r.data;
  const save = async (body) => { await api.patch(`/api/field/imports/${id}`, body); r.reload(); };
  const start = async () => {
    setBusy(true);
    try {
      await api.post(`/api/field/imports/${id}/start`, { agree: tick });
      toast('Importing. You can leave this page; we will tell you when it is done.', { tone: 'good' });
      onClose(true);
    } catch { /* toast */ } finally { setBusy(false); }
  };
  const needTick = !(st.data && st.data.agreed) && !agreed;
  const imp = d && d.import;
  const headers = (imp && imp.headers) || [];
  const mapping = (imp && imp.mapping) || {};
  const sample = (d && d.sample) || [];
  const example = (h) => {
    const i = headers.indexOf(h);
    return i < 0 ? '' : sample.map((row) => row[i]).filter(Boolean).slice(0, 3).join(', ');
  };
  const presets = ((st.data && st.data.presets) || []).filter((p) => imp && p.kind === imp.kind).map((p) => ({ value: p.id, label: p.label }));
  const footer = d && html`<${Button} variant="ghost" onClick=${() => onClose(false)}>Not now<//>
    <${Button} variant="primary" icon="upload" loading=${busy} disabled=${d.problems.length > 0 || (needTick && !tick)} onClick=${start}>
      Import ${imp.kind === 'history' ? 'the vote history' : 'the voters'}
    <//>`;
  return html`<${Sheet} open=${!!id} onClose=${() => onClose(false)} size="lg" title="Check the columns" subtitle=${imp ? `${imp.filename}, ${bytes(imp.bytes)}` : ''} footer=${footer}>
    ${!d ? html`<${Skeleton} lines=${8} />` : html`<div class="fld-stack">
      <div class="fld-map-top">
        <${Field} label="This file is"><${Segmented} value=${imp.kind} onChange=${(v) => save({ kind: v })} options=${[
          { value: 'voters', label: 'The voter list' }, { value: 'history', label: 'Vote history' },
        ]} /><//>
        <${Field} label="Layout"><${Select} value=${imp.preset} options=${presets} onChange=${(v) => save({ preset: v })} /><//>
      </div>
      <${Callout} icon="info">${d.guess_note}<//>
      <div class="fld-cols" role="table" aria-label="How each column is read">
        <div class="fld-cols__head" role="row"><span role="columnheader">What we need</span><span role="columnheader">Column in your file</span><span role="columnheader">Examples</span></div>
        ${d.fields.map((f) => html`<div class="fld-cols__row" role="row" key=${f.id}>
          <span class="fld-strong" role="cell">${f.label}</span>
          <span role="cell"><${Select} aria-label=${f.label} value=${mapping[f.id] || ''} onChange=${(v) => {
            const m = { ...mapping }; if (v) m[f.id] = v; else delete m[f.id]; save({ mapping: m });
          }} options=${[{ value: '', label: 'Not in this file' }, ...headers.map((h) => ({ value: h, label: h }))]} /></span>
          <span class="fld-muted fld-small fld-wrap" role="cell">${mapping[f.id] ? example(mapping[f.id]) : ''}</span>
        </div>`)}
      </div>
      ${d.problems.length > 0 && html`<${Callout} tone="warn" title="Before you import">${d.problems.map((p) => html`<p key=${p}>${p}</p>`)}<//>`}
      ${imp.kind === 'voters' && html`<${Checkbox} checked=${imp.mark_removed !== 0} onChange=${(v) => save({ mark_removed: v })}
        label="Mark voters who are no longer on this list" hint="Only in the counties (or ZIP codes) this file covers. They are kept, marked removed, never deleted." />`}
      ${needTick && html`<${Callout} tone="warn" icon="lock" title="How the voter file may be used">
        <p>${(st.data && st.data.use_note) || useNote}</p>
        <${Checkbox} checked=${tick} onChange=${setTick} label="The campaign will use the voter file for election purposes only" />
      <//>`}
    </div>`}
  <//>`;
}

function Imports({ onCheck }) {
  const r = useApi('/api/field/imports', { live: ['field.voters.*'] });
  const [progress, setProgress] = useState({});
  useLive(['jobs.progress'], (ev) => {
    const p = ev && (ev.payload || ev.data || ev);
    if (p && p.kind === 'field.import') setProgress((x) => ({ ...x, [p.id]: p }));
  });
  const rows = (r.data && r.data.imports) || [];
  if (!rows.length) return null;
  const drop = async (i) => {
    if (!(await confirm({ title: `Remove ${i.filename}?`, body: 'The file is thrown away. Voters already imported stay.', confirmLabel: 'Remove', danger: true }))) return;
    try { await api.del(`/api/field/imports/${i.id}`); r.reload(); } catch { /* toast */ }
  };
  return html`<${Section} title="Imports">
    <${Card}><ul class="fld-imports">${rows.map((i) => {
      const p = progress[i.job_id];
      return html`<li key=${i.id}>
        <span class="fld-imports__text">
          <span class="fld-strong">${i.filename}</span>
          <span class="fld-muted fld-small">${i.kind === 'history' ? 'Vote history' : 'Voter list'}${i.by_name ? `, by ${i.by_name}` : ''}, ${relTime(i.created_at)}</span>
          ${i.status === 'done' && html`<span class="fld-small">${countsLine(i)}${i.millis ? `. Took ${Math.max(1, Math.round(i.millis / 1000))} s` : ''}</span>`}
          ${i.status === 'failed' && html`<span class="fld-small fld-bad">${i.error}</span>`}
          ${i.status === 'running' && html`<${Progress} value=${p ? p.progress : 0} max=${1} label=${p ? p.note : 'Starting'} />`}
          ${(i.status === 'preview' || i.status === 'failed') && html`<span class="fld-row">
            ${i.status === 'preview' && html`<${Button} size="sm" onClick=${() => onCheck(i.id)}>Check the columns<//>`}
            <${Button} size="sm" variant="ghost" onClick=${() => drop(i)}>Remove<//>
          </span>`}
        </span>
        <${Badge} tone=${i.status === 'done' ? 'mint' : i.status === 'failed' ? 'rose' : i.status === 'running' ? 'sky' : 'slate'}>
          ${{ done: 'Done', failed: 'Did not finish', running: 'Importing', preview: 'Waiting for you' }[i.status] || i.status}
        <//>
      </li>`;
    })}</ul><//>
  <//>`;
}

export default function VoterFile() {
  useCss('/css/pages/field.css');
  const st = useApi('/api/field/status', { live: ['field.voters.*'] });
  const [open, setOpen] = useState(null);
  const [busy, setBusy] = useState(false);
  const [up, setUp] = useState(0);
  const [q, setQ] = useState('');
  const [party, setParty] = useState('');
  const [removed, setRemoved] = useState(false);
  const [page, setPage] = useState(0);
  useEffect(() => setPage(0), [q, party, removed]);
  const voters = useApi('/api/field/voters', { params: { q: q || undefined, party: party || undefined, removed: removed || undefined, page }, live: ['field.voters.*'] });
  const take = async (files) => {
    setBusy(true); setUp(0);
    try {
      const r = await sendFile(files[0], setUp);
      setOpen(r.id);
    } catch (e) { toast(e.message, { tone: 'bad' }); } finally { setBusy(false); }
  };
  const c = st.data && st.data.counts;
  const v = voters.data;
  return html`<${Page} title="Voter file" subtitle="The state's list of registered voters and who voted, for your field program.">
    <div class="fld-page">
      ${c && html`<${Grid} min=${150}>
        <${Stat} label="Voters" value=${num(c.voters)} icon="vote" tone="sand" />
        <${Stat} label="Elections on file" value=${num(c.elections.length)} sub=${c.elections[0] ? c.elections[0].description || c.elections[0].date : 'Import the vote history'} icon="calendar-days" tone="lavender" />
        <${Stat} label="Matched to donors or contacts" value=${num(c.linked)} icon="users" tone="mint" />
        ${c.removed > 0 && html`<${Stat} label="No longer on the list" value=${num(c.removed)} icon="user-round" tone="slate" />`}
      <//>`}
      <${Card} title="Import the voter file" subtitle="Colorado: the statewide voter list (EX-003) and Master Voter History (EX-002) from the Secretary of State, about $50 each. Any other state's file works too.">
        <${FileDrop} accept=".csv,.txt,.tsv,text/csv,text/plain" onFiles=${take} busy=${busy}
          title=${busy ? `Uploading… ${Math.round(up * 100)}%` : 'Drop the voter file here'} hint="CSV or the state's text file. Big files are fine: hundreds of thousands of rows." />
        <p class="fld-muted fld-small fld-gap-top">Import the voter list first, then the vote history. Importing a newer copy later updates each voter and keeps what changed.</p>
      <//>
      <${Imports} onCheck=${setOpen} />
      ${c && c.voters > 0 && html`<${Section} title="Find a voter">
        <div class="fld-search">
          <${SearchInput} value=${q} onInput=${setQ} placeholder="Name, address, ZIP or voter ID" />
          <${Select} value=${party} onChange=${setParty} options=${[{ value: '', label: 'Every party' }, ...Object.entries(PARTY).map(([value, label]) => ({ value, label }))]} />
          <${Checkbox} checked=${removed} onChange=${setRemoved} label="No longer on the list" />
        </div>
        <${Card} flush>
          <${Table} rowKey="id" loading=${!v} onRowClick=${(x) => navigate(`/field/voters/${x.id}`)} rows=${(v && v.voters) || []}
            empty=${html`<p class="fld-muted">Nobody matches that.</p>`}
            columns=${[
              { key: 'name', label: 'Name', render: (x) => html`<span class="fld-strong">${[x.first_name, x.last_name].filter(Boolean).join(' ')}</span>` },
              { key: 'address', label: 'Address', render: (x) => `${x.address || ''}${x.city ? `, ${x.city}` : ''}` },
              { key: 'party', label: 'Party', render: (x) => html`<${Badge} tone=${PARTY_TONE[PARTY[x.party]]}>${PARTY[x.party] || x.party}<//>` },
              { key: 'votes', label: 'Votes on file', num: true },
              { key: 'donor', label: '', render: (x) => (x.donor_id ? html`<${Badge} tone="mint">Donor<//>` : '') },
            ]} />
        <//>
        ${v && html`<div class="fld-row fld-gap-top">
          <span class="fld-muted fld-small">${plural(v.total, 'voter')}${v.total > 50 ? `, page ${page + 1} of ${Math.ceil(v.total / 50)}` : ''}</span>
          ${page > 0 && html`<${Button} size="sm" onClick=${() => setPage(page - 1)}>Back<//>`}
          ${(page + 1) * 50 < v.total && html`<${Button} size="sm" onClick=${() => setPage(page + 1)}>More<//>`}
        </div>`}
      <//>`}
    </div>
    <${MappingSheet} id=${open} onClose=${() => { setOpen(null); st.reload(); }} />
  <//>`;
}
