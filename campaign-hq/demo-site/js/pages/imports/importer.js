// The file importer, shared by Settings, Connections, Import files and Fundraising, Field and imports.
//
// `ImportDrop` takes CSV, TSV or Excel exports from NGP, VAN, Switchboard, Scale to Win or any list, uploads each
// one and opens the mapping sheet. `MappingSheet` shows how each column is read (a guess from its name, or the way
// the person fixed it last time for the same file layout), a few rows, and what importing would do, then imports.
// Everything from the file is shown as text, never as HTML. People's details are hidden for those who may not see
// donors (the server sends "Hidden").

import { html, useState, useEffect } from '../../lib/html.js';
import {
  Sheet, Button, Badge, Callout, Select, Field, FileDrop, Stack, KeyValue, Skeleton, toast, confirm,
} from '../../ui/index.js';
import { api, useApi } from '../../lib/api.js';
import { useCss } from '../../lib/css.js';
import { num, plural, relTime } from '../../lib/format.js';

export const ACCEPT = '.csv,.tsv,.txt,.xlsx,text/csv,text/tab-separated-values,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

const COUNT_WORDS = {
  door: ['door knock', 'door knocks'], call: ['call', 'calls'], text: ['text', 'texts'], email: ['email', 'emails'],
  donation: ['gift', 'gifts'], pledge: ['pledge', 'pledges'], list: ['person on a list', 'people on a list'], other: ['contact', 'contacts'],
};

export function countsText(counts) {
  const parts = Object.entries(counts || {}).filter(([, n]) => n > 0).map(([k, n]) => {
    const w = COUNT_WORDS[k] || COUNT_WORDS.other;
    return `${num(n)} ${n === 1 ? w[0] : w[1]}`;
  });
  return parts.length ? parts.join(', ') : 'nothing new';
}

/** A drop zone that uploads exports and opens the mapping sheet. `onDone()` runs after an import. */
export function ImportDrop({ title = 'Drop an export here', hint, onDone, compact }) {
  useCss('/css/pages/imports.css');
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [open, setOpen] = useState(null);
  const [queue, setQueue] = useState([]);

  const take = async (files) => {
    setBusy(true);
    const made = [];
    for (const file of files) {
      try {
        setProgress(0);
        const f = await api.upload('/api/files', file, { fields: { purpose: 'import' }, onProgress: (p) => setProgress(p) });
        const b = await api.post('/api/imports/batches', { file_id: f.id });
        made.push(b.id);
      } catch { /* toast shown */ }
    }
    setBusy(false);
    if (made.length) {
      setOpen(made[0]);
      setQueue(made.slice(1));
    }
  };
  const closed = (didImport) => {
    if (didImport && onDone) onDone();
    if (queue.length) {
      setOpen(queue[0]);
      setQueue(queue.slice(1));
    } else setOpen(null);
  };

  return html`<div class=${compact ? 'imp-drop imp-drop--compact' : 'imp-drop'}>
    <${FileDrop} accept=${ACCEPT} multiple busy=${busy} onFiles=${take} title=${busy ? `Uploading ${Math.round(progress * 100)}%` : title}
      hint=${hint || 'CSV, TSV or Excel files from NGP, VAN, Switchboard, Scale to Win or any list. You check how it is read before anything is saved.'} />
    <${MappingSheet} id=${open} onClose=${closed} />
  </div>`;
}

/** The mapping and preview sheet for one import (open while `id` is set). */
export function MappingSheet({ id, onClose }) {
  useCss('/css/pages/imports.css');
  const meta = useApi(id ? '/api/imports/meta' : null, { skip: !id });
  const [b, setB] = useState(null);
  const [busy, setBusy] = useState('');
  const [done, setDone] = useState(null);

  useEffect(() => {
    setB(null); setDone(null);
    if (!id) return;
    api.get(`/api/imports/batches/${id}`).then(setB, () => onClose(false));
  }, [id]);

  const patch = async (body) => {
    setBusy('patch');
    try { setB(await api.patch(`/api/imports/batches/${id}`, body)); } catch { /* toast */ }
    setBusy('');
  };
  const run = async () => {
    setBusy('import');
    try {
      const r = await api.post(`/api/imports/batches/${id}/import`, { remember: true });
      setDone(r.outcome);
      setB(r.batch);
      toast(`Imported: ${countsText(r.outcome.counts)}`, { tone: 'good' });
    } catch { /* toast */ }
    setBusy('');
  };
  const cancel = async () => {
    if (b && b.status === 'preview') {
      try { await api.del(`/api/imports/batches/${id}`, undefined, { quiet: true }); } catch { /* fine */ }
    }
    onClose(!!done);
  };

  const m = meta.data;
  const fieldOptions = m ? [{ value: '', label: 'Not used' }, ...m.fields.map((f) => ({ value: f.value, label: f.label }))] : [];
  const footer = !b ? null : done || b.status === 'done'
    ? html`<${Button} variant="primary" onClick=${() => onClose(true)}>Done<//>`
    : html`<${Stack} row gap=${2} justify="end" wrap>
        <${Button} variant="ghost" onClick=${cancel}>Cancel<//>
        <${Button} variant="primary" icon="upload" loading=${busy === 'import'} disabled=${!!busy || (b.problems || []).length > 0 || !b.preview || b.preview.rows_new + b.preview.rows_dupe === 0}
          onClick=${run}>${b.preview && b.preview.rows_new ? `Import ${plural(b.preview.rows_new, 'line')}` : 'Import'}<//>
      <//>`;

  return html`<${Sheet} open=${!!id} onClose=${cancel} size="lg" title=${b ? `Check how ${b.filename} is read` : 'Reading the file'}
    subtitle=${b ? `${num(b.rows_total)} rows. Nothing is saved until you press Import.` : ''} footer=${footer}>
    ${!b || !m ? html`<${Skeleton} h=${260} />` : html`<div class="imp-map">
      ${done ? html`<${Result} out=${done} />` : b.status === 'done' && b.result ? html`<${Result} out=${b.result} />` : null}
      ${!done && b.status === 'preview' && html`
        <div class="imp-map__top">
          <${Field} label="What the file holds">
            <${Select} value=${b.kind} options=${m.kinds} onChange=${(v) => patch({ kind: v })} />
          <//>
          <${Field} label="Which tool made it">
            <${Select} value=${b.tool} options=${m.tools} onChange=${(v) => patch({ tool: v })} />
          <//>
        </div>
        ${b.layout_remembered
          ? html`<${Callout} tone="good" icon="check">Read the way you set it up ${b.layout_saved_at ? relTime(b.layout_saved_at) : 'before'} for files with these columns.<//>`
          : html`<${Callout} tone="info" icon="info">The columns below are our guess from their names. Fix any that are wrong; we remember your choices for the next file with the same columns.<//>`}
        ${(b.problems || []).map((p) => html`<${Callout} key=${p} tone="warn" icon="circle-alert">${p}<//>`)}
        <div class="imp-cols" role="table" aria-label="Columns in the file">
          <div class="imp-cols__head" role="row"><span role="columnheader">Column in the file</span><span role="columnheader">Examples</span><span role="columnheader">Read as</span></div>
          ${b.columns.map((c) => html`<div class="imp-cols__row" role="row" key=${c.name}>
            <span role="cell" class="imp-cols__name">${c.name}</span>
            <span role="cell" class="imp-cols__ex">${c.samples.length ? c.samples.join(' · ') : b.people_hidden ? 'Hidden' : 'Empty'}</span>
            <span role="cell"><${Select} value=${c.field || ''} options=${fieldOptions} disabled=${busy === 'patch'} aria-label=${`Read ${c.name} as`}
              onChange=${(v) => patch({ mapping: v ? { [v]: c.name } : (c.field ? { [c.field]: null } : {}) })} /></span>
          </div>`)}
        </div>
        ${b.preview && html`<${Preview} p=${b.preview} />`}
        <p class="imp-muted">Gifts from NGP show on each person's timeline. They are not added to the ActBlue totals, so nothing is counted twice.</p>`}
    </div>`}
  <//>`;
}

function Preview({ p }) {
  return html`<div class="imp-preview">
    <h3 class="imp-h3">If you import now</h3>
    <${KeyValue} cols=${2} items=${[
      { label: 'New lines', value: html`<strong>${num(p.rows_new)}</strong> ${p.rows_new ? `(${countsText(p.counts)})` : ''}` },
      { label: 'Already here', value: p.rows_dupe ? `${num(p.rows_dupe)}, left alone` : 'None' },
      { label: 'People matched', value: num(p.people_matched) },
      { label: 'People not matched yet', value: p.people_unmatched ? html`${num(p.people_unmatched)} <span class="imp-muted">(listed after import)</span>` : 'None' },
    ]} />
    ${p.rows_skipped > 0 && html`<${Callout} tone="warn" icon="circle-alert" title=${`${plural(p.rows_skipped, 'row')} will be left out`}>
      <ul class="imp-reasons">${p.skips.slice(0, 6).map(([n, why]) => html`<li key=${n}>Line ${n}: ${why}</li>`)}</ul>
    <//>`}
  </div>`;
}

function Result({ out }) {
  return html`<${Callout} tone="good" icon="check" title="Imported">
    ${num(out.rows_new)} new (${countsText(out.counts)}). ${out.rows_dupe ? `${num(out.rows_dupe)} were already here and were left alone. ` : ''}
    ${out.people_unmatched ? `${plural(out.people_unmatched, 'person', 'people')} did not match anyone yet.` : 'Everyone matched someone already here.'}
  <//>`;
}

/** The list of recent imports with a way to take one back. */
export function RecentImports({ limit = 8 }) {
  useCss('/css/pages/imports.css');
  const r = useApi('/api/imports/batches', { params: { limit }, live: ['imports.batch.*'] });
  const [open, setOpen] = useState(null);
  const undo = async (b) => {
    const ok = await confirm({ title: `Take back ${b.filename}?`, body: 'The lines it added come off every timeline. The file you imported is not touched.', confirmLabel: 'Take it back', danger: true });
    if (!ok) return;
    try { await api.del(`/api/imports/batches/${b.id}`); toast('Taken back'); r.reload(); } catch { /* toast */ }
  };
  if (!r.data) return html`<${Skeleton} h=${120} />`;
  const items = r.data.items || [];
  if (!items.length) return html`<p class="imp-muted">Nothing imported yet.</p>`;
  return html`<div><ul class="imp-recent">
    ${items.map((b) => html`<li key=${b.id} class="imp-recent__row">
      <div class="imp-recent__text">
        <strong class="imp-ellipsis">${b.filename}</strong>
        <span class="imp-muted">${b.source_label}, ${relTime(b.imported_at || b.created_at)}${b.by_name ? `, by ${b.by_name.split(' ')[0]}` : ''}${b.sample ? ' (sample)' : ''}</span>
      </div>
      ${b.status === 'done'
        ? html`<${Badge} tone="good">${countsText(b.counts)}<//>`
        : html`<${Button} size="sm" onClick=${() => setOpen(b.id)}>Check and import<//>`}
      <${Button} size="sm" variant="ghost" icon="trash-2" onClick=${() => undo(b)} aria-label=${`Take back ${b.filename}`}>${b.status === 'done' ? 'Take back' : 'Remove'}<//>
    </li>`)}
  </ul>
  <${MappingSheet} id=${open} onClose=${() => { setOpen(null); r.reload(); }} /></div>`;
}

/** People in imported files who match no donor or inbox contact yet. */
export function Unmatched() {
  const r = useApi('/api/imports/unmatched', { live: ['imports.events.*'] });
  if (!r.data) return html`<${Skeleton} h=${100} />`;
  const items = r.data.items || [];
  if (!items.length) return html`<p class="imp-muted">Everyone in your imports matched someone already here.</p>`;
  return html`<div class="imp-unmatched">
    <p class="imp-muted">${plural(r.data.total, 'person', 'people')} in your imports did not match a donor or inbox contact by VAN ID, email, phone, or name and ZIP. They keep their lines here and join a donor as soon as one matches.</p>
    <ul class="imp-recent">${items.slice(0, 12).map((p) => html`<li key=${p.id} class="imp-recent__row">
      <div class="imp-recent__text">
        <strong>${[p.first_name, p.last_name].filter(Boolean).join(' ') || p.email || p.phone || `VAN ID ${p.van_id}`}</strong>
        <span class="imp-muted">${[p.van_id && `VAN ID ${p.van_id}`, p.zip].filter(Boolean).join(', ')}${p.last_at ? `, last contact ${relTime(p.last_at)}` : ''}</span>
      </div>
      <${Badge} tone="slate">${plural(p.lines, 'line')}<//>
    </li>`)}</ul>
  </div>`;
}
