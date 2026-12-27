// Fundraising, ActBlue data (/fundraising/data): how gifts get into Campaign HQ (webhooks, the 15-minute sync, file
// uploads), the import history with every skipped row explained, Sync now, Load history, Upload, and a data check.
// Data comes from /api/actblue/* (crates/actblue). Staff and admins only (edit_fundraising).

import { html, useState, useEffect, useMemo } from '/js/lib/html.js';
import {
  Page, Section, Grid, Stack, Card, Stat, Button, Badge, Banner, Callout, EmptyState, Skeleton, Table, LoadMore,
  Sheet, Segmented, FileDrop, Progress, KeyValue, List, ListRow, Field, DateInput, Icon, Tile, toast, confirm, usePhone,
} from '/js/ui/index.js';
import { api, useApi } from '/js/lib/api.js';
import { useSession } from '/js/lib/store.js';
import { useCss } from '/js/lib/css.js';
import { navigate } from '/js/lib/router.js';
import { money, moneyExact, num, relTime, dateTime, date, plural } from '/js/lib/format.js';

const LIVE = ['actblue.*', 'jobs.progress'];

function Ago({ at, empty = 'Never' }) {
  if (!at) return html`<span class="ab-muted">${empty}</span>`;
  return html`<time datetime=${at} title=${dateTime(at)}>${relTime(at)}</time>`;
}

const STATUS = {
  queued: { tone: 'info', label: 'Waiting to start' },
  running: { tone: 'info', label: 'Working' },
  waiting: { tone: 'warn', label: 'Paused for ActBlue' },
  done: { tone: 'good', label: 'Done' },
  failed: { tone: 'bad', label: 'Stopped' },
};

function StatusBadge({ status }) {
  const s = STATUS[status] || { tone: 'info', label: status };
  return html`<${Badge} tone=${s.tone} dot>${s.label}<//>`;
}

function importTitle(i) {
  if (i.kind === 'csv_upload') return i.filename || 'A file';
  if (i.kind === 'backfill') return `History from ${date(i.date_from)}`;
  if (i.kind === 'csv_api') return i.detected === 'manual' ? 'Sync now' : 'Automatic sync';
  return i.kind_label || 'Import';
}

function Counts({ i }) {
  const parts = [];
  if (i.rows_new) parts.push(html`<${Badge} tone="good">${num(i.rows_new)} new<//>`);
  if (i.rows_updated) parts.push(html`<${Badge} tone="info">${num(i.rows_updated)} updated<//>`);
  if (i.rows_skipped) parts.push(html`<${Badge} tone="warn">${num(i.rows_skipped)} skipped<//>`);
  if (!parts.length) {
    const label = i.status !== 'done' ? '' : i.rows_unchanged ? `All ${num(i.rows_unchanged)} already here` : 'Nothing new';
    parts.push(html`<span class="ab-muted">${label}</span>`);
  }
  return html`<span class="ab-counts">${parts}</span>`;
}

// ---------------------------------------------------------------------------------------------------------------

export default function ActBlueData() {
  useCss('/css/pages/actblue.css');
  const session = useSession();
  const canEdit = session.can('edit_fundraising');
  const canConnect = session.can('manage_connections');
  const phone = usePhone();
  const status = useApi('/api/actblue/status', { live: LIVE });
  const s = status.data;
  const [pick, setPick] = useState(null); // a File to preview
  const [backfillOpen, setBackfillOpen] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [openImport, setOpenImport] = useState(null);

  const syncNow = async () => {
    setSyncing(true);
    try {
      await api.post('/api/actblue/sync');
      toast('Asking ActBlue for the newest gifts. This takes a minute or two.', { tone: 'good' });
      status.reload();
    } catch { /* the toast already said why */ }
    setSyncing(false);
  };

  const apiOn = s && s.api.connected;
  // One action in the top bar: Sync now when the sync is connected, else Upload (both are also in the cards below).
  const actions = !canEdit ? null : apiOn
    ? html`<${Button} variant="primary" icon="refresh-cw" loading=${syncing} onClick=${syncNow}>Sync now<//>`
    : html`<${Button} variant="primary" icon="upload" onClick=${() => document.getElementById('ab-upload')?.scrollIntoView({ behavior: 'smooth', block: 'center' })}>Upload a file<//>`;

  return html`<${Page} title="ActBlue data" subtitle="Every gift from ActBlue, copied here and kept up to date." actions=${actions}>
    <div class="ab-page">
      ${status.loading && !s ? html`<${Grid} min=${260}><${Skeleton} h=${150} /><${Skeleton} h=${150} /><${Skeleton} h=${150} /><//>`
        : s ? html`
          <${Overview} s=${s} />
          <${Running} items=${s.running} canEdit=${canEdit} onOpen=${setOpenImport} />
          <${Paths} s=${s} canEdit=${canEdit} canConnect=${canConnect} syncing=${syncing} onSync=${syncNow}
            onBackfill=${() => setBackfillOpen(true)} />
          ${canEdit && html`<${UploadBox} onFile=${setPick} />`}
          <${History} onOpen=${setOpenImport} phone=${phone} />
          <${DataCheck} />
          <${Deliveries} canEdit=${canEdit} configured=${s.webhook.configured} sampleData=${session.sampleData} />
        ` : html`<${EmptyState} icon="circle-alert" title="We could not load the ActBlue data">
            <p>Please check your connection, then try again.</p>
            <${Button} onClick=${() => status.reload()}>Try again<//>
          <//>`}
    </div>
    <${PreviewSheet} file=${pick} onClose=${() => setPick(null)} onStarted=${() => { setPick(null); status.reload(); }} />
    <${BackfillSheet} open=${backfillOpen} onClose=${() => setBackfillOpen(false)} onStarted=${() => { setBackfillOpen(false); status.reload(); }} />
    <${ImportSheet} id=${openImport} onClose=${() => setOpenImport(null)} />
  <//>`;
}

// ---------------------------------------------------------------------------------------------------------------

function Overview({ s }) {
  const t = s.totals;
  const gifts = t.gifts || 0;
  if (!gifts) {
    return html`<${Card} tone="mint" icon="hand-coins" title="No gifts here yet">
      <p class="ab-lead">Bring in your ActBlue history with a file from ActBlue's Downloads page, or connect ActBlue's API so new
        gifts arrive by themselves. Both are below.</p>
    <//>`;
  }
  // [name, count, how it reads in the sentence], biggest first.
  const sources = [
    ['Webhooks', t.from_webhook || 0, 'by webhook'],
    ['ActBlue sync', t.from_api || 0, 'by the sync'],
    ['Files', t.from_upload || 0, 'from files'],
    ['Sample data', t.from_sample || 0, 'made up for trying the app'],
  ].filter((x) => x[1] > 0).sort((x, y) => y[1] - x[1]);
  return html`<${Grid} min=${220} cols=${3}>
    <${Stat} filled size="lg" tone="mint" icon="hand-coins" label="Gifts copied from ActBlue" value=${num(gifts)}
      sub=${`From ${plural(t.donors, 'donor')}. The newest arrived ${relTime(t.last_gift_at)}.`} style=${{ gridColumn: '1 / -1' }} />
    <${Stat} icon="piggy-bank" label="Raised, after refunds" value=${money(t.net_cents)} sub=${t.first_gift_at ? `Since ${date(t.first_gift_at)}` : ''} />
    <${Stat} icon="users" label="Donors" value=${num(t.donors)} href="/fundraising/donors" sub="Open the donor list" />
    <${Stat} icon="git-branch" label="How they arrived" value=${sources.length ? sources[0][0] : 'Not yet'}
      sub=${sources.map((x) => `${num(x[1])} ${x[2]}`).join(', ') || ' '} />
  <//>`;
}

function Running({ items, canEdit, onOpen }) {
  if (!items || !items.length) return null;
  const stop = async (i) => {
    const ok = await confirm({ title: 'Stop this?', body: 'Gifts already brought in stay. You can start again later.', confirmLabel: 'Stop', danger: true });
    if (!ok) return;
    try { await api.post(`/api/actblue/imports/${encodeURIComponent(i.id)}/stop`); toast('Stopped'); } catch { /* toast shown */ }
  };
  return html`<${Card} title="Working on it now" icon="refresh-cw">
    <div class="ab-running">
      ${items.map((i) => html`<div class="ab-running__row" key=${i.id}>
        <div class="ab-running__text">
          <button type="button" class="ab-linkish" onClick=${() => onOpen(i.id)}>${importTitle({ ...i, kind_label: '' })}</button>
          <span class="ab-muted">${i.note || STATUS[i.status]?.label}</span>
        </div>
        <${Progress} value=${i.progress || 0} max=${1} label=${`${importTitle(i)} progress`} />
        ${canEdit && (i.kind === 'backfill' || i.status === 'queued') && html`<${Button} size="sm" variant="ghost" onClick=${() => stop(i)}>Stop<//>`}
      </div>`)}
    </div>
  <//>`;
}

// ---------------------------------------------------------------------------------------------------------------

function PathCard({ icon, title, on, onLabel, offLabel, offTone = 'warn', children, footer }) {
  return html`<${Card} class="ab-path" icon=${icon} title=${title}
    action=${html`<${Badge} tone=${on ? 'good' : offTone} dot>${on ? onLabel : offLabel}<//>`} footer=${footer}>
    <div class="ab-path__body">${children}</div>
  <//>`;
}

function Paths({ s, canEdit, canConnect, syncing, onSync, onBackfill }) {
  const w = s.webhook;
  const a = s.api;
  const u = s.upload.last;
  const setup = canConnect
    ? html`<${Button} size="sm" href="/settings/connections/actblue" iconRight="chevron-right">Set up<//>`
    : html`<span class="ab-muted">An owner or admin can set this up.</span>`;
  const paused = a.paused_until && new Date(a.paused_until) > new Date();
  const here = !w.https_ok && !w.configured; // no web address: ActBlue cannot call this computer
  return html`<${Section} title="How gifts get here" subtitle="Three ways in. Every gift is kept once, however it arrives.">
    <${Grid} min=${260} cols=${3}>
      <${PathCard} icon="zap" title="Webhooks" on=${w.configured} onLabel="On" offLabel=${here ? 'Not needed' : 'Off'} offTone=${here ? 'slate' : 'warn'}
        footer=${w.configured ? (canConnect ? html`<${Button} size="sm" variant="ghost" href="/settings/connections/actblue">Settings<//>` : null) : here ? null : setup}>
        <p>ActBlue tells us about each gift, refund and cancelled monthly gift within seconds.</p>
        ${w.configured ? html`<${KeyValue} cols=${1} items=${[
          { label: 'Last delivery', value: html`<${Ago} at=${w.last_received_at} empty="None yet" />` },
          { label: 'In the last day', value: `${num(w.received_24h || 0)} received${w.failed_24h ? `, ${num(w.failed_24h)} could not be read` : ''}` },
        ]} />` : html`<p class="ab-muted">${here ? 'They need a public web address, which this computer does not have. The sync and file upload bring in everything.' : 'Not switched on yet.'}</p>`}
      <//>
      <${PathCard} icon="refresh-cw" title="ActBlue sync" on=${a.connected && !a.last_error} onLabel=${a.auto_sync ? 'Every 15 minutes' : 'Paused'}
        offLabel=${a.connected ? 'Needs a look' : 'Not connected'}
        footer=${a.connected
          ? (canEdit ? html`<${Stack} row gap=${2} wrap>
              <${Button} size="sm" icon="refresh-cw" loading=${syncing} disabled=${paused} onClick=${onSync}>Sync now<//>
              <${Button} size="sm" variant="ghost" icon="clock" onClick=${onBackfill}>Load history<//>
            <//>` : null)
          : setup}>
        <p>Every 15 minutes we ask ActBlue for its own record of the newest gifts and refunds. It checks the webhooks too.</p>
        ${a.connected ? html`<${KeyValue} cols=${1} items=${[
          { label: 'Last sync', value: html`<${Ago} at=${a.last_ok_at} />${a.last_new ? html` <span class="ab-muted">(${plural(a.last_new, 'new gift')})</span>` : ''}` },
          { label: 'Next sync', value: paused ? `After ${dateTime(a.paused_until)}` : a.next_run_at ? html`<${Ago} at=${a.next_run_at} />` : 'Paused' },
        ]} />` : html`<p class="ab-muted">Not connected yet.</p>`}
        ${a.last_error && html`<${Callout} tone="warn" icon="circle-alert">${a.last_error}<//>`}
      <//>
      <${PathCard} icon="file-text" title="File upload" on=${!!u} onLabel="Used" offLabel="Not used yet"
        footer=${canEdit ? html`<${Button} size="sm" icon="upload" onClick=${() => document.getElementById('ab-upload')?.scrollIntoView({ behavior: 'smooth', block: 'center' })}>Upload a file<//>` : null}>
        <p>Download a contributions file from ActBlue's Downloads page and drop it here. Good for your history on day one.</p>
        ${u ? html`<${KeyValue} cols=${1} items=${[
          { label: 'Last file', value: u.filename || 'A file' },
          { label: 'Added', value: html`<${Ago} at=${u.finished_at || u.started_at} />` },
        ]} />` : html`<p class="ab-muted">No files yet.</p>`}
      <//>
    <//>
  <//>`;
}

// ---------------------------------------------------------------------------------------------------------------
// Upload and preview.

function UploadBox({ onFile }) {
  return html`<div id="ab-upload" class="ab-upload">
    <${FileDrop} accept=".csv,text/csv" title="Drop an ActBlue file here"
      hint="A contributions, refunds or cancelled monthly gifts file from ActBlue. Or click to choose one."
      onFiles=${(files) => files[0] && onFile(files[0])} />
    <p class="ab-muted ab-upload__help">In ActBlue: open Downloads, pick "Contributions over a specified time period", choose the dates and
      download it. Upload it here exactly as it came: we show you what we found before anything is added.</p>
  </div>`;
}

const COL_TONE = { used: 'good', kept: 'info', ignored: 'slate', never: 'warn' };
const COL_LABEL = { used: 'Used', kept: 'Kept', ignored: 'Not used', never: 'Not stored' };

function PreviewSheet({ file, onClose, onStarted }) {
  const [state, setState] = useState({ step: 'idle' });
  const [showAll, setShowAll] = useState(false);
  useEffect(() => {
    if (!file) { setState({ step: 'idle' }); setShowAll(false); return; }
    let live = true;
    if (file.size > 25 * 1024 * 1024) { setState({ step: 'error', message: 'That file is bigger than 25 MB. In ActBlue, download a shorter date range and upload each part.' }); return; }
    setState({ step: 'uploading', progress: 0 });
    (async () => {
      try {
        const f = await api.upload('/api/files', file, { fields: { purpose: 'import' }, quiet: true,
          onProgress: (p) => live && setState({ step: 'uploading', progress: p }) });
        if (!live) return;
        setState({ step: 'reading' });
        const p = await api.post('/api/actblue/uploads/preview', { file_id: f.id }, { quiet: true });
        if (live) setState({ step: 'preview', p });
      } catch (e) {
        if (live) setState({ step: 'error', message: e.message || 'That file could not be read.' });
      }
    })();
    return () => { live = false; };
  }, [file]);

  const start = async () => {
    setState((s) => ({ ...s, starting: true }));
    try {
      await api.post('/api/actblue/uploads/import', { file_id: state.p.file_id });
      toast('Adding the gifts now. You can watch it below.', { tone: 'good' });
      onStarted();
    } catch { setState((s) => ({ ...s, starting: false })); }
  };

  const p = state.p;
  const isCancel = p && p.kind === 'cancellations';
  const footer = state.step === 'preview' ? html`<${Stack} row gap=${2} justify="end" wrap>
      <${Button} variant="ghost" onClick=${onClose}>Cancel<//>
      <${Button} variant="primary" loading=${state.starting} disabled=${!p.ok_rows} onClick=${start}>
        ${p.ok_rows ? `Add ${plural(p.ok_rows, isCancel ? 'cancelled monthly gift' : 'row')}` : 'Nothing to add'}
      <//>
    <//>` : state.step === 'error' ? html`<${Button} onClick=${onClose}>Close<//>` : null;

  const columns = p ? (showAll ? p.columns : p.columns.filter((c) => c.status === 'used' || c.status === 'never')) : [];
  return html`<${Sheet} open=${!!file} onClose=${onClose} size="lg" title=${p ? p.kind_label : 'Reading your file'}
      subtitle=${file ? file.name : ''} footer=${footer}>
    ${state.step === 'uploading' && html`<div class="ab-pad"><p>Uploading the file.</p><${Progress} value=${state.progress || 0} max=${1} label="Upload progress" /></div>`}
    ${state.step === 'reading' && html`<div class="ab-pad"><p>Reading every row.</p><${Skeleton} lines=${4} /></div>`}
    ${state.step === 'error' && html`<${Callout} tone="bad" icon="circle-alert" title="We could not use this file">${state.message}<//>`}
    ${state.step === 'preview' && html`<div class="ab-preview">
      <${Grid} min=${150} cols=${4}>
        <${Stat} label="Rows in the file" value=${num(p.rows)} />
        <${Stat} label="Ready to add" value=${num(p.ok_rows)} />
        <${Stat} label="Already here" value=${num(p.already_here)} sub="Updated, never doubled" />
        <${Stat} label="Will be skipped" value=${num(p.skipped_rows)} />
      <//>
      ${!isCancel && p.ok_rows > 0 && html`<p class="ab-lead">${moneyExact(p.total_cents)} in gifts${p.first_at ? `, from ${date(p.first_at)} to ${date(p.last_at)}` : ''}.</p>`}
      ${p.skipped_rows > 0 && html`<${Callout} tone="warn" icon="circle-alert" title=${`${plural(p.skipped_rows, 'row')} will be skipped`}>
        <ul class="ab-reasons">${p.skipped_sample.map((r) => html`<li key=${r.line}>Row ${r.line}: ${r.reason}</li>`)}</ul>
        <p class="ab-muted">After it is added you can download the full list of skipped rows from the history.</p>
      <//>`}
      <h3 class="ab-h3">First rows</h3>
      <${SampleTable} rows=${p.sample} cancel=${isCancel} />
      <div class="ab-h3row">
        <h3 class="ab-h3">What each column became</h3>
        <${Button} size="sm" variant="ghost" onClick=${() => setShowAll(!showAll)}>${showAll ? 'Show only the ones we use' : `Show all ${p.columns.length} columns`}<//>
      </div>
      <${Table} dense rowKey=${(r, i) => `${r.header}-${i}`} rows=${columns} columns=${[
        { key: 'header', label: 'Column in the file', render: (r) => html`<span class="ab-colname">${r.header}</span>` },
        { key: 'became', label: 'What it became' },
        { key: 'status', label: '', align: 'right', render: (r) => html`<${Badge} tone=${COL_TONE[r.status]}>${COL_LABEL[r.status]}<//>` },
      ]} />
    </div>`}
  <//>`;
}

function SampleTable({ rows, cancel }) {
  const cols = cancel ? [
    { key: 'receipt_id', label: 'Receipt' },
    { key: 'name', label: 'Donor', render: (r) => r.name || html`<span class="ab-muted">Hidden</span>` },
    { key: 'amount_cents', label: 'Each time', num: true, render: (r) => (r.amount_cents ? moneyExact(r.amount_cents) : '') },
    { key: 'cancelled_at', label: 'Cancelled', render: (r) => (r.cancelled_at ? date(r.cancelled_at) : '') },
  ] : [
    { key: 'paid_at', label: 'Date', render: (r) => (r.ok ? dateTime(r.paid_at) : html`<span class="ab-muted">Row ${r.line}</span>`) },
    { key: 'name', label: 'Donor', render: (r) => (r.ok ? (r.name || html`<span class="ab-muted">Hidden</span>`) : html`<span class="ab-skip">${r.reason}</span>`) },
    { key: 'amount_cents', label: 'Amount', num: true, render: (r) => (r.ok ? moneyExact(r.amount_cents) : '') },
    { key: 'refcode', label: 'Link tag', render: (r) => (r.ok ? (r.refcode || html`<span class="ab-muted">None</span>`) : '') },
    { key: 'kind', label: '', align: 'right', render: (r) => (r.ok ? html`${r.recurring ? html`<${Badge}>Monthly<//>` : ''}${r.refunded ? html`<${Badge} tone="warn">Refunded<//>` : ''}` : '') },
  ];
  return html`<${Table} dense rowKey="line" rows=${rows} columns=${cols} />`;
}

// ---------------------------------------------------------------------------------------------------------------

function BackfillSheet({ open, onClose, onStarted }) {
  const [from, setFrom] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  useEffect(() => {
    if (open) {
      const d = new Date(); d.setFullYear(d.getFullYear() - 1); d.setDate(1);
      setFrom(d.toISOString().slice(0, 10)); setErr('');
    }
  }, [open]);
  const months = useMemo(() => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from)) return 0;
    const [y, m] = from.split('-').map(Number);
    const now = new Date();
    return Math.max(0, (now.getFullYear() - y) * 12 + (now.getMonth() + 1 - m) + 1);
  }, [from]);
  const go = async () => {
    setBusy(true); setErr('');
    try {
      await api.post('/api/actblue/backfill', { from }, { quiet: true });
      toast('Loading your ActBlue history. It runs month by month in the background.', { tone: 'good' });
      onStarted();
    } catch (e) { setErr(e.message); }
    setBusy(false);
  };
  return html`<${Sheet} open=${open} onClose=${onClose} size="sm" title="Load your ActBlue history"
      subtitle="We ask ActBlue for every gift, refund and cancelled monthly gift, one month at a time."
      footer=${html`<${Stack} row gap=${2} justify="end">
        <${Button} variant="ghost" onClick=${onClose}>Cancel<//>
        <${Button} variant="primary" loading=${busy} disabled=${!months} onClick=${go}>Start<//>
      <//>`}>
    <div class="ab-pad">
      <${Field} label="Start from" hint="The day the campaign started taking gifts is a good choice." error=${err}>
        <${DateInput} value=${from} onChange=${setFrom} max=${new Date().toISOString().slice(0, 10)} />
      <//>
      ${months > 0 && html`<p class="ab-muted">That is ${plural(months, 'month')}. Each month takes about half a minute, and gifts already here are only updated.</p>`}
    </div>
  <//>`;
}

// ---------------------------------------------------------------------------------------------------------------
// History.

const FILTERS = [
  { value: '', label: 'All' },
  { value: 'csv_upload', label: 'Files' },
  { value: 'csv_api', label: 'Syncs' },
  { value: 'backfill', label: 'History' },
];

function History({ onOpen, phone }) {
  const [kind, setKind] = useState('');
  const [extra, setExtra] = useState([]);
  const [next, setNext] = useState(null);
  const [more, setMore] = useState(false);
  const list = useApi('/api/actblue/imports', { params: { kind, limit: 15 }, live: ['actblue.import.*', 'actblue.status.*'] });
  useEffect(() => { setExtra([]); setNext(list.data ? list.data.next : null); }, [list.data, kind]);
  const loadMore = async () => {
    setMore(true);
    try {
      const d = await api.get('/api/actblue/imports', { kind, limit: 15, cursor: next });
      setExtra((x) => [...x, ...d.items]); setNext(d.next);
    } catch { /* toast */ }
    setMore(false);
  };
  const rows = list.data ? [...list.data.items, ...extra] : [];
  const columns = phone ? [
    { key: 'what', label: 'Import', render: (i) => html`<div class="ab-cell2"><strong>${importTitle(i)}</strong><span class="ab-muted"><${Ago} at=${i.started_at} /></span></div>` },
    { key: 'result', label: 'Result', align: 'right', render: (i) => (i.status === 'done' ? html`<${Counts} i=${i} />` : html`<${StatusBadge} status=${i.status} />`) },
  ] : [
    { key: 'started_at', label: 'When', render: (i) => html`<${Ago} at=${i.started_at} />` },
    { key: 'what', label: 'What', render: (i) => html`<div class="ab-cell2"><strong>${importTitle(i)}</strong><span class="ab-muted">${i.kind_label}${i.by_name ? `, by ${i.by_name}` : ''}</span></div>` },
    { key: 'result', label: 'Result', render: (i) => html`<${Counts} i=${i} />` },
    { key: 'status', label: 'Status', align: 'right', render: (i) => html`<${StatusBadge} status=${i.status} />` },
  ];
  return html`<${Section} title="Import history" subtitle="Every file, sync and history load, with what it added. Open one to see skipped rows."
      action=${html`<${Segmented} size="sm" options=${FILTERS} value=${kind} onChange=${setKind} label="Show" />`}>
    <${Card} flush>
      <${Table} rows=${rows} loading=${list.loading && !list.data} columns=${columns} onRowClick=${(i) => onOpen(i.id)}
        empty=${html`<${EmptyState} icon="file-text" title=${kind ? 'Nothing of this kind yet' : 'No imports yet'}>
          Upload a file from ActBlue or connect the sync, and each one shows up here.<//>`} />
      ${rows.length > 0 && html`<${LoadMore} onClick=${loadMore} loading=${more} done=${!next} />`}
    <//>
  <//>`;
}

function ImportSheet({ id, onClose }) {
  const d = useApi(id ? `/api/actblue/imports/${encodeURIComponent(id)}` : null, { live: ['actblue.import.*'], skip: !id });
  const i = d.data && d.data.import;
  const reasons = (d.data && d.data.skip_reasons) || [];
  return html`<${Sheet} open=${!!id} onClose=${onClose} size="md" title=${i ? importTitle(i) : 'Import'} subtitle=${i ? i.kind_label : ''}
      footer=${html`<${Stack} row gap=${2} justify="end" wrap>
        ${i && i.rows_skipped > 0 && html`<${Button} icon="download" href=${`/api/actblue/imports/${encodeURIComponent(i.id)}/skipped.csv`} download>Download skipped rows<//>`}
        <${Button} variant="primary" onClick=${onClose}>Done<//>
      <//>`}>
    ${!i ? html`<${Skeleton} lines=${5} />` : html`<div class="ab-pad">
      <${Stack} row gap=${2} align="center" wrap><${StatusBadge} status=${i.status} />${i.note && html`<span>${i.note}</span>`}<//>
      ${(i.status === 'running' || i.status === 'queued' || i.status === 'waiting') && html`<${Progress} value=${i.progress || 0} max=${1} label="Progress" />`}
      <${KeyValue} cols=${2} items=${[
        { label: 'Started', value: dateTime(i.started_at) },
        { label: 'Finished', value: i.finished_at ? dateTime(i.finished_at) : 'Not yet' },
        { label: 'Rows read', value: num(i.rows_total) },
        { label: 'New', value: num(i.rows_new) },
        { label: 'Updated', value: num(i.rows_updated) },
        { label: 'Already here, unchanged', value: num(i.rows_unchanged) },
        { label: 'Skipped', value: num(i.rows_skipped) },
        { label: 'By', value: i.by_name || 'Campaign HQ' },
        ...(i.date_from ? [{ label: 'Dates asked for', value: `${date(i.date_from)} to ${date(i.date_to)}` }] : []),
      ]} />
      ${reasons.length > 0 && html`<h3 class="ab-h3">Why rows were skipped</h3>
        <${List}>${reasons.map((r) => html`<${ListRow} key=${r.reason} title=${r.reason}
          subtitle=${r.first_row ? `First seen on row ${r.first_row}` : ''} value=${plural(r.rows, 'row')} />`)}<//>`}
      ${i.status === 'failed' && i.error && html`<${Callout} tone="bad" icon="circle-alert">${i.error}<//>`}
    </div>`}
  <//>`;
}

// ---------------------------------------------------------------------------------------------------------------
// Data check.

function DataCheck() {
  const c = useApi('/api/actblue/check', { live: ['actblue.contribution.*', 'actblue.import.changed'] });
  const d = c.data;
  return html`<${Section} title="Data check" subtitle="Things worth a look. Nothing here changes on its own.">
    ${!d ? html`<${Grid} min=${260}><${Skeleton} h=${140} /><${Skeleton} h=${140} /><${Skeleton} h=${140} /><//>` : html`
      <${Grid} min=${260} cols=${3}>
        <${Card} icon="tag" title="Gifts without a link tag" subtitle="Without one, nobody can tell which post, email or text brought them in.">
          <div class="ab-big">${num(d.no_refcode.count)}</div>
          <p class="ab-muted">${money(d.no_refcode.cents)} in all, ${plural(d.no_refcode.month_count, 'gift')} this month.</p>
          ${d.no_refcode_forms.length > 0 && d.no_refcode.count > 0 && html`<p class="ab-small">Most came through ${d.no_refcode_forms[0].form_name
            ? html`the form <strong>${d.no_refcode_forms[0].form_name}</strong>` : 'forms with no name'}. Share links from Link tags so new gifts carry one.</p>`}
          <${Button} size="sm" variant="ghost" href="/fundraising/refcodes" iconRight="chevron-right">Link tags<//>
        <//>
        <${Card} icon="repeat" title="Refunds this month" subtitle=${`Since ${date(d.month_start)}`}>
          <div class="ab-big">${num(d.refunds_month.count)}</div>
          <p class="ab-muted">${moneyExact(d.refunds_month.cents)} given back.</p>
          ${d.refunds.length > 0 && html`<ul class="ab-mini">${d.refunds.slice(0, 4).map((r) => html`<li key=${r.lineitem_id}>
            <span>${r.first_name ? `${r.first_name} ${r.last_name || ''}` : 'A donor'}</span><span class="ab-num">${moneyExact(r.cents)}</span></li>`)}</ul>`}
        <//>
        <${Card} icon="users" title="Possible duplicate donors" subtitle="The same name with different details. Often one person with two emails.">
          <div class="ab-big">${num(d.duplicate_groups)}</div>
          ${d.duplicates.length > 0 ? html`<ul class="ab-dups">${d.duplicates.slice(0, 3).map((g, k) => html`<li key=${k}>
            <strong>${g[0].first_name} ${g[0].last_name}</strong>
            ${g.slice(0, 3).map((p) => html`<a key=${p.id} class="ab-dup" href=${`/fundraising/donors/${encodeURIComponent(p.id)}`}
              onClick=${(e) => { e.preventDefault(); navigate(`/fundraising/donors/${encodeURIComponent(p.id)}`); }}>
              <span>${p.email || [p.city, p.zip].filter(Boolean).join(' ') || 'No email'}</span><span class="ab-num">${money(p.total_cents)}</span></a>`)}
          </li>`)}</ul>` : html`<p class="ab-muted">None found.</p>`}
        <//>
      <//>
      ${(d.unconfirmed > 0 || d.failed_webhooks > 0) && html`<${Banner} tone="info" icon="info" title="Waiting on ActBlue's own record">
        ${d.unconfirmed > 0 ? `${plural(d.unconfirmed, 'gift')} came in by webhook more than two days ago and have not been in a sync or a file yet. ` : ''}
        ${d.failed_webhooks > 0 ? `${plural(d.failed_webhooks, 'webhook delivery', 'webhook deliveries')} could not be read; see the list below. ` : ''}
        A sync or a fresh file from ActBlue confirms them.
      <//>`}
    `}
  <//>`;
}

// ---------------------------------------------------------------------------------------------------------------
// Webhook deliveries.

const RESULT = { new: ['good', 'New gift'], updated: ['info', 'Updated'], unchanged: ['slate', 'Already here'], skipped: ['warn', 'Skipped'] };
const KIND = { contribution: 'Gift', refund: 'Refund', cancellation: 'Cancelled monthly gift', unknown: 'Unknown' };

function Deliveries({ canEdit, configured, sampleData }) {
  const d = useApi('/api/actblue/webhooks', { params: { limit: 10 }, live: ['actblue.webhook.*'] });
  const items = (d.data && d.data.items) || [];
  const [busy, setBusy] = useState(null);
  if (!configured && !items.length) return null;
  const retry = async (w) => {
    setBusy(w.id);
    try {
      const r = await api.post(`/api/actblue/webhooks/${encodeURIComponent(w.id)}/retry`);
      toast(r.status === 'done' ? 'Done' : 'It still could not be read', { tone: r.status === 'done' ? 'good' : 'warn' });
      d.reload();
    } catch { /* toast */ }
    setBusy(null);
  };
  const sub = configured ? 'The newest notifications ActBlue sent us.'
    : sampleData ? 'Made-up deliveries from the sample data. Real ones show here once webhooks are switched on.'
    : 'Webhooks are off now. These are the last ones ActBlue sent before that.';
  return html`<${Section} title="Latest webhook deliveries" subtitle=${sub}>
    <${Card} flush>
      ${d.loading && !d.data ? html`<div class="ab-pad"><${Skeleton} lines=${4} /></div>`
        : !items.length ? html`<${EmptyState} icon="zap" title="No deliveries yet">Once ActBlue switches the webhook on, each gift shows up here within seconds.<//>`
        : html`<${List} inset=${false}>${items.map((w) => {
          const [tone, label] = w.status === 'failed' ? ['bad', 'Could not be read'] : RESULT[w.result] || ['info', 'Waiting'];
          return html`<${ListRow} key=${w.id}
            leading=${html`<${Tile} icon=${w.kind === 'refund' ? 'repeat' : w.kind === 'cancellation' ? 'circle-alert' : 'zap'} size=${32} />`}
            title=${`${KIND[w.kind] || 'Delivery'}${w.amount_cents ? `, ${moneyExact(w.amount_cents)}` : ''}`}
            subtitle=${html`<${Ago} at=${w.received_at} />${w.error ? html`<span class="ab-err"> ${w.error}</span>` : ''}`}
            trailing=${html`<${Stack} row gap=${2} align="center"><${Badge} tone=${tone}>${label}<//>
              ${canEdit && w.status === 'failed' && html`<${Button} size="sm" variant="ghost" loading=${busy === w.id} onClick=${() => retry(w)}>Try again<//>`}<//>`} />`;
        })}<//>`}
    <//>
  <//>`;
}
