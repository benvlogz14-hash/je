// Finance, Money in and out (/finance/ledger): every check, cash gift, loan and payment outside ActBlue. Add, edit,
// delete with undo, receipts, vendor suggestions, repeating bills, bank file import with a column step and duplicate
// check, CSV download, plus the accounts and categories behind it all. Data from /api/finance/* (crates/finance).
// People without view_donors see "A donor" instead of a giver's name and details (the server blanks them).

import { html, useState, useEffect, useMemo, useRef } from '/js/lib/html.js';
import {
  Page, Card, Button, IconButton, Badge, Table, LoadMore, EmptyState, Sheet, Field, Input, Select, MoneyInput, DateInput, Toggle,
  Segmented, SearchInput, Menu, FileDrop, Callout, Stack, List, ListRow, toast, confirm, usePhone,
} from '/js/ui/index.js';
import { api, useApi, upload } from '/js/lib/api.js';
import { useSession } from '/js/lib/store.js';
import { useRoute, setQuery } from '/js/lib/router.js';
import { useCss } from '/js/lib/css.js';
import { moneyExact, plural, todayKey as today } from '/js/lib/format.js';
import {
  LIVE, LoadError, useLists, METHODS, methodLabel, CONTRIBUTOR_TYPES, CADENCES, TONE_OPTIONS, CatName, Signed, shortDay,
  cleanParams, csvHref, ThankYouSheet } from './shared.js';

const PAGE = 50;
const SORT_KEYS = { date: 'date', who: 'payee', category: 'category', amount: 'amount' };

export default function Ledger() {
  useCss('/css/pages/finance.css');
  const s = useSession();
  const route = useRoute();
  const phone = usePhone();
  const canEdit = s.can('edit_finance');
  const canExport = s.can('export_data');
  const lists = useLists();
  const [dir, setDir] = useState('');
  const [q, setQ] = useState('');
  const [cat, setCat] = useState('');
  const [acct, setAcct] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [sort, setSort] = useState({ key: 'date', dir: 'desc' });
  const [pages, setPages] = useState(1);
  const [sheet, setSheet] = useState(null); // { id } | { direction } | null
  const [tool, setTool] = useState(null); // 'import' | 'recurring' | 'accounts' | 'categories'
  const [qDebounced, setQDebounced] = useState('');
  useEffect(() => { const t = setTimeout(() => setQDebounced(q), 250); return () => clearTimeout(t); }, [q]);
  useEffect(() => { setPages(1); }, [dir, qDebounced, cat, acct, from, to, sort.key, sort.dir]);

  // ?add=in|out opens a new entry, ?open=<id> opens one, ?tool=import opens a tool.
  useEffect(() => {
    const qs = route.query || {};
    if (qs.add && canEdit) { setSheet({ direction: qs.add === 'in' ? 'in' : 'out' }); setQuery({ add: null }); }
    if (qs.open) { setSheet({ id: qs.open }); setQuery({ open: null }); }
    if (qs.tool) { setTool(qs.tool); setQuery({ tool: null }); }
  }, [route.query && route.query.add, route.query && route.query.open, route.query && route.query.tool]);

  const filters = cleanParams({ direction: dir, q: qDebounced.trim(), category_id: cat, account_id: acct, from, to });
  const params = { ...filters, sort: SORT_KEYS[sort.key] || 'date', dir: sort.dir, limit: PAGE * pages };
  const list = useApi('/api/finance/transactions', { params, live: ['finance.transaction.*', 'finance.category.*', 'finance.account.*'] });
  const items = (list.data && list.data.items) || [];
  const totals = list.data && list.data.totals;
  const filtered = Object.keys(filters).length > 0;

  const catOptions = [{ value: '', label: 'Every category' }, { value: 'none', label: 'No category yet' },
    ...lists.categories.filter((c) => !dir || c.direction === dir).map((c) => ({ value: c.id, label: c.name }))];
  const acctOptions = [{ value: '', label: 'Every account' }, ...lists.accounts.map((a) => ({ value: a.id, label: a.name }))];

  const remove = async (t) => {
    await api.del(`/api/finance/transactions/${t.id}`);
    setSheet(null);
    toast(`Deleted ${t.direction === 'in' ? 'money in' : 'the payment'} of ${moneyExact(t.amount_cents)}.`, {
      action: { label: 'Undo', onClick: async () => { await api.post(`/api/finance/transactions/${t.id}/restore`); toast('Put back.', { tone: 'success' }); } },
    });
  };

  const columns = [
    { key: 'date', label: 'Date', sortable: true, width: '110px', render: (r) => html`<span class="fin-num">${shortDay(r.date)}</span>` },
    { key: 'who', label: 'Who', sortable: true, render: (r) => html`<div class="fin-cell2">
        <strong>${r.hidden ? 'A donor' : r.payee || r.vendor_name || (r.direction === 'in' ? 'Money in' : 'Payment')}</strong>
        <span>${r.memo || methodLabel(r.method)}${r.recurring_id ? ' (repeating bill)' : ''}</span></div>` },
    { key: 'category', label: 'Category', sortable: true, render: (r) => html`<${CatName} name=${r.category_name} tone=${r.category_tone} />` },
    ...(phone ? [] : [{ key: 'account', label: 'Account', render: (r) => html`<span class="fin-muted">${r.account_name || 'Not set'}</span>` }]),
    { key: 'flags', label: html`<span class="hq-sr">Notes</span>`, width: '64px', render: (r) => html`<span class="fin-flags">
        ${r.receipt_file_id && html`<span title="Has a receipt" aria-label="Has a receipt" class="fin-flag"><${IconButton} size="sm" variant="ghost" icon="paperclip" label="Open the receipt" href=${`/files/${r.receipt_file_id}`} /></span>`}
        ${r.in_kind ? html`<${Badge} tone="lavender">Goods<//>` : null}</span>` },
    { key: 'amount', label: 'Amount', num: true, sortable: true, render: (r) => html`<${Signed} cents=${r.amount_cents} dir=${r.direction} fmt=${moneyExact} />` },
  ];

  const more = [
    canEdit && { label: 'Bring in a bank file', icon: 'file-up', onClick: () => setTool('import') },
    { label: 'Repeating bills', icon: 'repeat', onClick: () => setTool('recurring') },
    { label: 'Accounts', icon: 'landmark', onClick: () => setTool('accounts') },
    { label: 'Categories', icon: 'tags', onClick: () => setTool('categories') },
    canExport && { label: 'Download as a spreadsheet', icon: 'download', href: csvHref('/api/finance/transactions/export', filters) },
  ].filter(Boolean);

  return html`<${Page} title="Money in and out" wide subtitle="Checks, cash, loans and payments. ActBlue gifts count on their own and are not listed here."
    actions=${html`${canEdit && html`<${Menu} label="Add" align="end" items=${[
        { label: 'A payment', icon: 'receipt', onClick: () => setSheet({ direction: 'out' }) },
        { label: 'Money in (a check, cash or a loan)', icon: 'hand-coins', onClick: () => setSheet({ direction: 'in' }) },
      ]} trigger=${html`<${Button} variant="primary" icon="plus">Add<//>`} />`}
      <${Menu} label="More ledger tools" align="end" trigger=${html`<${IconButton} icon="ellipsis" label="More ledger tools" />`} items=${more} />`}>
    <div class="fin-page">
      <div class="fin-toolbar">
        <${Segmented} label="Show" value=${dir} onChange=${(v) => { setDir(v); setCat(''); }}
          options=${[{ value: '', label: 'All' }, { value: 'in', label: 'Money in' }, { value: 'out', label: 'Money out' }]} />
        <${SearchInput} value=${q} onInput=${setQ} placeholder="Search who, what for or check number" />
        <${Select} value=${cat} onChange=${setCat} options=${catOptions} aria-label="Category" />
        <${Select} value=${acct} onChange=${setAcct} options=${acctOptions} aria-label="Account" />
        <div class="fin-dates">
          <${DateInput} value=${from} onChange=${(v) => setFrom(v || '')} aria-label="From" />
          <span class="fin-muted">to</span>
          <${DateInput} value=${to} onChange=${(v) => setTo(v || '')} aria-label="To" />
        </div>
        ${filtered && html`<${Button} variant="ghost" size="sm" icon="filter-x" onClick=${() => { setDir(''); setQ(''); setCat(''); setAcct(''); setFrom(''); setTo(''); }}>Clear<//>`}
      </div>
      ${totals && html`<p class="fin-totals" aria-live="polite">${`${plural(totals.count, 'entry', 'entries')}: `}<span class="fin-amt fin-amt--in">${moneyExact(totals.in_cents)} in</span>${' and '}<span class="fin-amt fin-amt--out">${moneyExact(totals.out_cents)} out</span>${totals.in_kind_cents ? `, plus ${moneyExact(totals.in_kind_cents)} in goods or services (no cash)` : ''}.</p>`}
      ${list.error && !list.data ? html`<${LoadError} error=${list.error} reload=${list.reload} what="the ledger" />` : html`
      <${Card} flush>
        <${Table} columns=${columns} rows=${items} loading=${list.loading && !list.data} sort=${sort} onSort=${setSort}
          onRowClick=${(r) => setSheet({ id: r.id })} caption="Money in and out" class="fin-ledger"
          empty=${html`<${EmptyState} icon="receipt" title=${filtered ? 'Nothing matches these filters' : 'Nothing recorded yet'}
            action=${!filtered && canEdit && html`<${Button} icon="plus" onClick=${() => setSheet({ direction: 'out' })}>Record a payment<//>`}>
            ${filtered ? 'Try fewer filters.' : 'Add a payment, a check or cash here, or bring in a file from the bank.'}<//>`} />
        ${list.data && items.length > 0 && html`<${LoadMore} loading=${list.loading} done=${!list.data.next} onClick=${() => setPages((p) => p + 1)} />`}
      <//>`}
    </div>
    ${sheet && html`<${TxnSheet} key=${sheet.id || sheet.direction} init=${sheet} lists=${lists} canEdit=${canEdit} canDonors=${s.can('view_donors')}
      onClose=${() => setSheet(null)} onDelete=${remove} />`}
    <${ImportSheet} open=${tool === 'import'} onClose=${() => setTool(null)} lists=${lists} />
    <${RecurringSheet} open=${tool === 'recurring'} onClose=${() => setTool(null)} lists=${lists} canEdit=${canEdit} />
    <${AccountsSheet} open=${tool === 'accounts'} onClose=${() => setTool(null)} lists=${lists} canEdit=${canEdit} />
    <${CategoriesSheet} open=${tool === 'categories'} onClose=${() => setTool(null)} lists=${lists} canEdit=${canEdit} />
  <//>`;
}

// ---- one entry ----

const TXN_FIELDS = ['date', 'direction', 'amount_cents', 'category_id', 'account_id', 'vendor_id', 'payee', 'memo', 'method', 'reference',
  'contributor_type', 'in_kind', 'event_id', 'refcode', 'receipt_file_id', 'deposited_on', 'reconciled', 'contributor_addr',
  'contributor_city', 'contributor_state', 'contributor_zip', 'contributor_employer', 'contributor_occupation'];

const blank = (direction) => ({
  direction, date: today(), amount_cents: null, category_id: '', account_id: '', payee: '', memo: '', method: direction === 'in' ? 'check' : 'card',
  reference: '', contributor_type: direction === 'in' ? 'individual' : '', in_kind: false, deposited_on: '', receipt_file_id: null,
  contributor_addr: '', contributor_city: '', contributor_state: '', contributor_zip: '', contributor_employer: '', contributor_occupation: '',
});

function TxnSheet({ init, lists, canEdit, canDonors, onClose, onDelete }) {
  const editing = !!init.id;
  const one = useApi(editing ? `/api/finance/transactions/${init.id}` : null);
  const [t, setT] = useState(editing ? null : blank(init.direction));
  const [receiptName, setReceiptName] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState({});
  useEffect(() => {
    if (one.data && !t) {
      const d = one.data;
      setT({ ...blank(d.direction), ...Object.fromEntries(Object.entries(d).map(([k, v]) => [k, v === null ? (k === 'amount_cents' ? null : '') : v])), in_kind: !!d.in_kind, reconciled: !!d.reconciled });
      setReceiptName(d.receipt_name || '');
    }
  }, [one.data]);
  const [thank, setThank] = useState(false);
  const set = (k) => (v) => setT((x) => ({ ...x, [k]: v }));
  const ro = !canEdit;
  const hidden = one.data && one.data.hidden;

  const save = async () => {
    const e = {};
    if (!t.amount_cents) e.amount = 'Please enter the amount.';
    if (!t.date) e.date = 'Please pick the date.';
    setErr(e);
    if (Object.keys(e).length) return;
    const body = {};
    for (const k of TXN_FIELDS) if (k in t) body[k] = t[k] === '' ? null : t[k];
    // What the server hid from us must not be saved back as empty.
    if (hidden) for (const k of ['payee', 'vendor_id', 'memo', 'receipt_file_id', 'contributor_addr', 'contributor_city', 'contributor_state', 'contributor_zip', 'contributor_employer', 'contributor_occupation', 'reference']) if (!body[k]) delete body[k];
    setBusy(true);
    try {
      const r = editing ? await api.patch(`/api/finance/transactions/${init.id}`, body) : await api.post('/api/finance/transactions', body);
      toast(editing ? 'Saved.' : t.direction === 'in' ? 'Money in recorded.' : 'Payment recorded.', { tone: 'success' });
      for (const w of r.warnings || []) toast(w, { tone: 'warning' });
      onClose();
    } catch (ex) { if (ex && ex.message) setErr({ form: ex.message }); } finally { setBusy(false); }
  };

  const attach = async (files) => {
    const f = files[0];
    if (!f) return;
    setBusy(true);
    try {
      const r = await upload('/api/files', f, { fields: { purpose: 'receipt' } });
      setT((x) => ({ ...x, receipt_file_id: r.id }));
      setReceiptName(r.name || f.name);
      toast('Receipt attached. Save to keep it.');
    } finally { setBusy(false); }
  };

  const title = editing ? (t && t.direction === 'in' ? 'Money in' : 'Payment') : init.direction === 'in' ? 'Record money in' : 'Record a payment';
  const cats = t && (t.direction === 'in' ? lists.catIn : lists.catOut);
  const footer = t && html`<div class="fin-sheet-foot">
    ${editing && canEdit && html`<${Button} variant="ghost" tone="rose" icon="trash" onClick=${async () => {
      if (await confirm({ title: 'Delete this entry?', body: 'You can undo this right after.', confirmLabel: 'Delete', danger: true })) onDelete({ ...t, id: init.id });
    }}>Delete<//>`}
    ${editing && !hidden && canDonors && t.direction === 'in' && t.payee && (t.contributor_type || 'individual') === 'individual' && html`<${Button} variant="ghost" icon="heart" onClick=${() => setThank(true)}>Thank-you note<//>`}
    <span class="fin-grow"></span>
    <${Button} onClick=${onClose}>${canEdit ? 'Cancel' : 'Close'}<//>
    ${canEdit && html`<${Button} variant="primary" loading=${busy} onClick=${save}>${editing ? 'Save' : 'Add'}<//>`}
  </div>`;

  if (thank) return html`<${ThankYouSheet} name=${t.payee} cents=${t.amount_cents} date=${t.date} onClose=${() => setThank(false)} />`;

  return html`<${Sheet} open onClose=${onClose} title=${title} size="md" footer=${footer}>
    ${!t ? (one.error ? html`<${LoadError} error=${one.error} reload=${one.reload} what="this entry" />` : html`<p class="fin-muted">Loading</p>`) : html`
    <div class="fin-form">
      ${err.form && html`<${Callout} tone="bad">${err.form}<//>`}
      ${!editing && html`<${Segmented} full label="Kind" value=${t.direction} onChange=${(v) => setT({ ...blank(v), date: t.date, amount_cents: t.amount_cents, memo: t.memo })}
        options=${[{ value: 'out', label: 'Money out' }, { value: 'in', label: 'Money in' }]} />`}
      <div class="fin-form__row">
        <${Field} label="Amount" error=${err.amount}><${MoneyInput} cents=${t.amount_cents} onChange=${set('amount_cents')} disabled=${ro} /><//>
        <${Field} label=${t.direction === 'in' ? 'Date given' : 'Date paid'} error=${err.date}><${DateInput} value=${t.date} onChange=${set('date')} disabled=${ro} /><//>
      </div>
      ${t.direction === 'out'
        ? html`<${Field} label="Paid to" hint="Pick a past vendor or type a new one."><${VendorInput} value=${t.payee} disabled=${ro}
            onPick=${(v) => setT((x) => ({ ...x, payee: v.name, vendor_id: v.id || '', category_id: x.category_id || v.default_category_id || '' }))}
            onInput=${(v) => setT((x) => ({ ...x, payee: v, vendor_id: '' }))} /><//>`
        : hidden ? html`<${Callout} tone="info" icon="eye-off">Who gave is hidden for your role.<//>`
        : html`<${Field} label="From" optional><${Input} value=${t.payee} onInput=${set('payee')} disabled=${ro} placeholder="Name of the person or group" maxLength=${120} /><//>`}
      <${Field} label=${t.direction === 'in' ? 'What it is' : 'What it was for'} hint=${t.direction === 'out' ? 'Reports need a clear purpose, such as "Printing yard signs".' : undefined}>
        <${Input} value=${t.memo} onInput=${set('memo')} disabled=${ro} maxLength=${200} placeholder=${t.direction === 'in' ? 'House party check' : 'Printing yard signs'} />
      <//>
      <div class="fin-form__row">
        <${Field} label="Category"><${Select} value=${t.category_id || ''} onChange=${set('category_id')} disabled=${ro}
          options=${[{ value: '', label: 'Pick later' }, ...(cats || []).map((c) => ({ value: c.id, label: c.name }))]} /><//>
        <${Field} label="Account"><${Select} value=${t.account_id || ''} onChange=${set('account_id')} disabled=${ro}
          options=${[{ value: '', label: 'Not set' }, ...lists.openAccounts.map((a) => ({ value: a.id, label: a.name }))]} /><//>
      </div>
      <div class="fin-form__row">
        <${Field} label="How"><${Select} value=${t.method || ''} onChange=${set('method')} disabled=${ro} options=${METHODS} /><//>
        ${!hidden && html`<${Field} label=${t.method === 'check' ? 'Check number' : 'Reference'} optional><${Input} value=${t.reference} onInput=${set('reference')} disabled=${ro} maxLength=${60} /><//>`}
      </div>
      ${t.direction === 'in' && html`
        <div class="fin-form__row">
          <${Field} label="Given by"><${Select} value=${t.contributor_type || 'individual'} onChange=${set('contributor_type')} disabled=${ro} options=${CONTRIBUTOR_TYPES} /><//>
          <${Field} label="Deposited on" optional hint="Leave empty until it reaches the bank."><${DateInput} value=${t.deposited_on} onChange=${set('deposited_on')} disabled=${ro} /><//>
        </div>
        <${Toggle} checked=${t.in_kind} onChange=${set('in_kind')} disabled=${ro} label="A gift of goods or services"
          hint="Counted as a gift and as spending, so cash does not change." />
        ${!hidden && canDonors && (t.contributor_type === 'individual' || !t.contributor_type) && html`<fieldset class="fin-fieldset">
          <legend>Donor details for reports</legend>
          <${Field} label="Street address" optional><${Input} value=${t.contributor_addr} onInput=${set('contributor_addr')} disabled=${ro} maxLength=${120} /><//>
          <div class="fin-form__row fin-form__row--3">
            <${Field} label="Town" optional><${Input} value=${t.contributor_city} onInput=${set('contributor_city')} disabled=${ro} maxLength=${60} /><//>
            <${Field} label="State" optional><${Input} value=${t.contributor_state} onInput=${(v) => set('contributor_state')(v.toUpperCase().slice(0, 2))} disabled=${ro} /><//>
            <${Field} label="ZIP" optional><${Input} value=${t.contributor_zip} onInput=${set('contributor_zip')} disabled=${ro} inputMode="numeric" maxLength=${10} /><//>
          </div>
          <div class="fin-form__row">
            <${Field} label="Employer" optional><${Input} value=${t.contributor_employer} onInput=${set('contributor_employer')} disabled=${ro} maxLength=${80} /><//>
            <${Field} label="Job" optional><${Input} value=${t.contributor_occupation} onInput=${set('contributor_occupation')} disabled=${ro} maxLength=${80} /><//>
          </div>
        </fieldset>`}`}
      <${Field} label="Receipt" optional>
        ${t.receipt_file_id ? html`<div class="fin-receipt">
            <${Button} size="sm" icon="paperclip" href=${`/files/${t.receipt_file_id}`} target="_blank">${receiptName || 'Open the receipt'}<//>
            ${canEdit && html`<${Button} size="sm" variant="ghost" onClick=${() => { setT((x) => ({ ...x, receipt_file_id: null })); setReceiptName(''); }}>Remove<//>`}
          </div>`
          : canEdit ? html`<${FileDrop} accept="image/*,application/pdf" onFiles=${attach} busy=${busy} title="Drop a receipt here" hint="A photo or a PDF" />`
          : html`<p class="fin-muted">No receipt attached.</p>`}
      <//>
    </div>`}
  <//>`;
}

/** Payee box with suggestions from past vendors. */
function VendorInput({ value, onInput, onPick, disabled }) {
  const [open, setOpen] = useState(false);
  const [term, setTerm] = useState('');
  useEffect(() => { const h = setTimeout(() => setTerm(value || ''), 200); return () => clearTimeout(h); }, [value]);
  const sug = useApi(open && term.trim().length >= 1 ? '/api/finance/vendors' : null, { params: { q: term.trim() }, quiet: true });
  const items = ((sug.data && sug.data.items) || []).filter((v) => v.name.toLowerCase() !== String(value || '').toLowerCase()).slice(0, 6);
  return html`<div class="fin-suggest">
    <${Input} value=${value} disabled=${disabled} maxLength=${120} placeholder="Who you paid" autocomplete="off"
      role="combobox" aria-expanded=${open && items.length > 0} aria-autocomplete="list"
      onInput=${(v) => { onInput(v); setOpen(true); }} onFocus=${() => setOpen(true)} onBlur=${() => setTimeout(() => setOpen(false), 150)} />
    ${open && items.length > 0 && html`<ul class="fin-suggest__list" role="listbox">
      ${items.map((v) => html`<li key=${v.id} role="option"><button type="button" onMouseDown=${(e) => e.preventDefault()}
        onClick=${() => { onPick(v); setOpen(false); }}>${v.name}${v.city ? html`<span class="fin-muted">${v.city}</span>` : null}</button></li>`)}
    </ul>`}
  </div>`;
}

// ---- bank file import ----

const FIELDS = [
  { key: 'date', label: 'Date', need: true }, { key: 'description', label: 'Description' }, { key: 'amount', label: 'Amount (one column)' },
  { key: 'kind', label: 'Says debit or credit' }, { key: 'debit', label: 'Money out column' }, { key: 'credit', label: 'Money in column' }, { key: 'reference', label: 'Reference or check number' },
];

function ImportSheet({ open, onClose, lists }) {
  const [step, setStep] = useState('file');
  const [file, setFile] = useState(null); // preview from the server
  const [map, setMap] = useState({});
  const [check, setCheck] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  useEffect(() => { if (!open) { setStep('file'); setFile(null); setCheck(null); setErr(''); } }, [open]);

  const read = async (files) => {
    const f = files[0];
    if (!f) return;
    if (f.size > 5 * 1024 * 1024) { setErr('That file is over 5 MB. Download a shorter date range from the bank.'); return; }
    setBusy(true); setErr('');
    try {
      const text = await f.text();
      const r = await api.post('/api/finance/import', { filename: f.name, csv: text });
      setFile(r);
      setMap({ ...r.mapping, account_id: (lists.openAccounts[0] || {}).id || '', category_in: '', category_out: '', include_duplicates: false });
      setStep('map');
    } catch (ex) { setErr((ex && ex.message) || 'We could not read that file.'); } finally { setBusy(false); }
  };
  const body = () => {
    const b = {};
    for (const k of ['date', 'description', 'amount', 'kind', 'debit', 'credit', 'reference']) b[k] = map[k] === '' || map[k] === null || map[k] === undefined ? null : Number(map[k]);
    return { ...b, negative_is_out: !!map.negative_is_out, account_id: map.account_id || null, category_in: map.category_in || null,
      category_out: map.category_out || null, include_duplicates: !!map.include_duplicates };
  };
  const runCheck = async () => {
    setBusy(true); setErr('');
    try { setCheck(await api.post(`/api/finance/import/${file.id}/check`, body())); setStep('check'); } catch (ex) { setErr(ex.message); } finally { setBusy(false); }
  };
  const commit = async () => {
    setBusy(true); setErr('');
    try {
      const r = await api.post(`/api/finance/import/${file.id}/commit`, body());
      toast(`Brought in ${plural(r.added, 'line')}${r.duplicates ? `, skipped ${plural(r.duplicates, 'duplicate')}` : ''}.`, { tone: 'success' });
      onClose();
    } catch (ex) { setErr(ex.message); } finally { setBusy(false); }
  };
  const colOpts = file ? [{ value: '', label: 'Not in this file' }, ...file.headers.map((h, i) => ({ value: String(i), label: h || `Column ${i + 1}` }))] : [];
  const setM = (k) => (v) => setMap((m) => ({ ...m, [k]: v }));
  const footer = html`<div class="fin-sheet-foot">
    ${step !== 'file' && html`<${Button} variant="ghost" onClick=${() => setStep(step === 'check' ? 'map' : 'file')}>Back<//>`}
    <span class="fin-grow"></span><${Button} onClick=${onClose}>Cancel<//>
    ${step === 'map' && html`<${Button} variant="primary" loading=${busy} onClick=${runCheck} disabled=${map.date === null || map.date === undefined || map.date === ''}>Check the lines<//>`}
    ${step === 'check' && html`<${Button} variant="primary" loading=${busy} onClick=${commit} disabled=${!check || (check.new === 0 && !(map.include_duplicates && check.duplicates))}>
      Bring in ${plural(check ? check.new + (map.include_duplicates ? check.duplicates : 0) : 0, 'line')}<//>`}
  </div>`;
  return html`<${Sheet} open=${open} onClose=${onClose} title="Bring in a bank file" size="lg" footer=${footer}
    subtitle=${step === 'file' ? 'Step 1 of 3: pick the file' : step === 'map' ? 'Step 2 of 3: match the columns' : 'Step 3 of 3: check before bringing in'}>
    <div class="fin-form">
      ${err && html`<${Callout} tone="bad">${err}<//>`}
      ${step === 'file' && html`<${FileDrop} accept=".csv,text/csv" onFiles=${read} busy=${busy} title="Drop the bank's CSV file here"
        hint="Most banks have Download or Export on the activity page. Pick CSV." />
        <p class="fin-note">Lines already in the ledger are spotted and skipped. Nothing is added until the last step.</p>`}
      ${step === 'map' && file && html`
        <p class="fin-note">${file.rows} lines in ${file.filename || 'the file'}. We guessed the columns; fix any that are wrong.</p>
        <div class="fin-form__row">${FIELDS.map((f) => html`<${Field} key=${f.key} label=${f.label} optional=${!f.need}>
          <${Select} value=${map[f.key] === null || map[f.key] === undefined ? '' : String(map[f.key])} onChange=${setM(f.key)} options=${colOpts} /><//>`)}</div>
        <${Toggle} checked=${!!map.negative_is_out} onChange=${setM('negative_is_out')} label="Amounts below zero are money out" />
        <div class="fin-form__row">
          <${Field} label="Account"><${Select} value=${map.account_id || ''} onChange=${setM('account_id')} options=${[{ value: '', label: 'Not set' }, ...lists.openAccounts.map((a) => ({ value: a.id, label: a.name }))]} /><//>
          <${Field} label="Category for money in" optional><${Select} value=${map.category_in || ''} onChange=${setM('category_in')} options=${[{ value: '', label: 'Pick later' }, ...lists.catIn.map((c) => ({ value: c.id, label: c.name }))]} /><//>
          <${Field} label="Category for money out" optional><${Select} value=${map.category_out || ''} onChange=${setM('category_out')} options=${[{ value: '', label: 'Pick later' }, ...lists.catOut.map((c) => ({ value: c.id, label: c.name }))]} /><//>
        </div>
        <div class="fin-scroll"><table class="fin-mini"><thead><tr>${file.headers.map((h, i) => html`<th key=${i}>${h || `Column ${i + 1}`}</th>`)}</tr></thead>
          <tbody>${file.sample.slice(0, 5).map((row, i) => html`<tr key=${i}>${row.map((c, j) => html`<td key=${j}>${c}</td>`)}</tr>`)}</tbody></table></div>`}
      ${step === 'check' && check && html`
        <div class="fin-chips">
          <${Badge} tone="mint">${plural(check.new, 'new line')}<//>
          <${Badge} tone="butter">${plural(check.duplicates, 'already in the ledger', 'already in the ledger')}<//>
          ${check.problems > 0 && html`<${Badge} tone="rose">${plural(check.problems, 'line left out', 'lines left out')}<//>`}
        </div>
        <p class="fin-note">The new lines add ${moneyExact(check.in_cents)} in and ${moneyExact(check.out_cents)} out.</p>
        ${check.one_way && html`<${Callout} tone="warn" title=${`Every line in this file is money ${check.one_way}`}>
          If that is not right, go back and change "Amounts below zero are money out", or pick the column that says debit or credit.<//>`}
        ${check.duplicates > 0 && html`<${Toggle} checked=${!!map.include_duplicates} onChange=${setM('include_duplicates')} label="Bring in the lines that look like duplicates too" />`}
        <div class="fin-scroll"><table class="fin-mini fin-check"><thead><tr><th>Line</th><th>Date</th><th>Description</th><th class="is-num">Amount</th><th>Note</th></tr></thead>
          <tbody>${check.preview.slice(0, 60).map((p) => html`<tr key=${p.row} class=${p.problem ? 'is-bad' : p.duplicate ? 'is-dup' : ''}>
            <td>${p.row}</td><td>${p.date ? shortDay(p.date) : ''}</td><td>${p.description || ''}<span class="fin-check__note">${p.problem || (p.duplicate ? p.why || 'Already in the ledger' : 'New')}</span></td>
            <td class="is-num">${p.amount_cents !== null && p.amount_cents !== undefined ? html`<${Signed} cents=${p.amount_cents} dir=${p.direction} fmt=${moneyExact} />` : ''}</td>
            <td>${p.problem || (p.duplicate ? p.why || 'Already in the ledger' : 'New')}</td></tr>`)}</tbody></table></div>`}
    </div>
  <//>`;
}

// ---- repeating bills ----

function RecurringSheet({ open, onClose, lists, canEdit }) {
  const q = useApi(open ? '/api/finance/recurring' : null, { live: ['finance.recurring.*'] });
  const [edit, setEdit] = useState(null);
  const [busy, setBusy] = useState(false);
  const items = (q.data && q.data.items) || [];
  const runNow = async () => {
    setBusy(true);
    try { const r = await api.post('/api/finance/recurring/run'); toast(r.posted ? `Posted ${plural(r.posted, 'bill')} that came due.` : 'No bills are due today.'); q.reload(); } finally { setBusy(false); }
  };
  return html`<${Sheet} open=${open} onClose=${onClose} title="Repeating bills" size="md"
    subtitle="Rent, phones and retainers. Each one is added to the ledger on its date, once."
    footer=${canEdit && html`<div class="fin-sheet-foot"><${Button} variant="ghost" icon="refresh-cw" loading=${busy} onClick=${runNow}>Post due bills now<//>
      <span class="fin-grow"></span><${Button} variant="primary" icon="plus" onClick=${() => setEdit({})}>Add a repeating bill<//></div>`}>
    ${q.loading && !q.data ? html`<p class="fin-muted">Loading</p>` : items.length === 0 ? html`<${EmptyState} icon="repeat" title="No repeating bills yet">Add rent or a phone plan so it posts itself.<//>`
      : html`<${List} inset=${false}>${items.map((r) => html`<${ListRow} key=${r.id} title=${r.name} leading="repeat" tone=${r.active ? 'sage' : 'slate'}
          subtitle=${`${(CADENCES.find((c) => c.value === r.cadence) || {}).label || r.cadence}. Next on ${shortDay(r.next_date)}${r.active ? '' : '. Paused'}`}
          value=${html`<span class="fin-num">${moneyExact(r.amount_cents)}</span>`} onClick=${canEdit ? () => setEdit(r) : undefined} />`)}<//>`}
    ${edit && html`<${RecurringForm} r=${edit} lists=${lists} onDone=${() => { setEdit(null); q.reload(); }} />`}
  <//>`;
}

function RecurringForm({ r, lists, onDone }) {
  const [f, setF] = useState({ name: r.name || '', direction: r.direction || 'out', amount_cents: r.amount_cents || null, category_id: r.category_id || '',
    vendor: r.vendor_name || '', account_id: r.account_id || '', cadence: r.cadence || 'monthly', next_date: r.next_date || today(), end_date: r.end_date || '', active: r.id ? !!r.active : true });
  const [busy, setBusy] = useState(false);
  const set = (k) => (v) => setF((x) => ({ ...x, [k]: v }));
  const save = async () => {
    if (!f.name.trim() || !f.amount_cents) { toast('Please give it a name and an amount.', { tone: 'warning' }); return; }
    setBusy(true);
    const body = { ...f, end_date: f.end_date || null, category_id: f.category_id || null, account_id: f.account_id || null, vendor: f.vendor || null };
    try { if (r.id) await api.patch(`/api/finance/recurring/${r.id}`, body); else await api.post('/api/finance/recurring', body); toast('Saved.', { tone: 'success' }); onDone(); } finally { setBusy(false); }
  };
  const del = async () => {
    if (!(await confirm({ title: `Stop "${r.name}"?`, body: 'Past entries stay in the ledger.', confirmLabel: 'Delete', danger: true }))) return;
    await api.del(`/api/finance/recurring/${r.id}`); toast('Deleted.'); onDone();
  };
  const cats = f.direction === 'in' ? lists.catIn : lists.catOut;
  return html`<div class="fin-inline-form" role="group" aria-label=${r.id ? 'Edit the repeating bill' : 'New repeating bill'}>
    <h3>${r.id ? 'Edit the repeating bill' : 'New repeating bill'}</h3>
    <div class="fin-form">
      <${Field} label="Name"><${Input} value=${f.name} onInput=${set('name')} placeholder="Office rent" maxLength=${80} /><//>
      <div class="fin-form__row">
        <${Field} label="Amount"><${MoneyInput} cents=${f.amount_cents} onChange=${set('amount_cents')} /><//>
        <${Field} label="How often"><${Select} value=${f.cadence} onChange=${set('cadence')} options=${CADENCES} /><//>
      </div>
      <div class="fin-form__row">
        <${Field} label="Next date"><${DateInput} value=${f.next_date} onChange=${set('next_date')} /><//>
        <${Field} label="Last date" optional><${DateInput} value=${f.end_date} onChange=${(v) => set('end_date')(v || '')} /><//>
      </div>
      <div class="fin-form__row">
        <${Field} label="Paid to" optional><${Input} value=${f.vendor} onInput=${set('vendor')} maxLength=${120} /><//>
        <${Field} label="Category"><${Select} value=${f.category_id} onChange=${set('category_id')} options=${[{ value: '', label: 'Pick later' }, ...cats.map((c) => ({ value: c.id, label: c.name }))]} /><//>
        <${Field} label="Account"><${Select} value=${f.account_id} onChange=${set('account_id')} options=${[{ value: '', label: 'Not set' }, ...lists.openAccounts.map((a) => ({ value: a.id, label: a.name }))]} /><//>
      </div>
      <${Toggle} checked=${f.active} onChange=${set('active')} label="On" hint="Turn off to pause it without losing it." />
      <div class="fin-sheet-foot">${r.id && html`<${Button} variant="ghost" tone="rose" onClick=${del}>Delete<//>`}<span class="fin-grow"></span>
        <${Button} onClick=${onDone}>Cancel<//><${Button} variant="primary" loading=${busy} onClick=${save}>Save<//></div>
    </div>
  </div>`;
}

// ---- accounts ----

const KINDS = [{ value: 'bank', label: 'Bank account' }, { value: 'card', label: 'Card' }, { value: 'cash', label: 'Cash' }, { value: 'other', label: 'Other' }];

function AccountsSheet({ open, onClose, lists, canEdit }) {
  const [edit, setEdit] = useState(null);
  return html`<${Sheet} open=${open} onClose=${onClose} title="Accounts" size="md" subtitle="Where the money sits. The starting balance is what the bank showed that morning; older entries are already in it."
    footer=${canEdit && html`<div class="fin-sheet-foot"><span class="fin-grow"></span><${Button} variant="primary" icon="plus" onClick=${() => setEdit({})}>Add an account<//></div>`}>
    <${List} inset=${false}>${lists.accounts.map((a) => html`<${ListRow} key=${a.id} leading=${a.kind === 'card' ? 'credit-card' : a.kind === 'cash' ? 'banknote' : 'landmark'} tone=${a.archived ? 'slate' : 'sage'}
      title=${a.name} subtitle=${`${(KINDS.find((k) => k.value === a.kind) || {}).label || a.kind}. Started with ${moneyExact(a.opening_cents)}${a.opening_date ? ` on ${shortDay(a.opening_date)}` : ''}${a.archived ? '. Closed' : ''}`}
      value=${html`<span class="fin-num">${moneyExact(a.balance_cents)}</span>`} onClick=${canEdit ? () => setEdit(a) : undefined} />`)}<//>
    <p class="fin-note">The number on the right is what is in the account now: the starting balance plus everything since. ActBlue money counts in your main bank account. Together they add up to Money in the bank on the Overview.</p>
    ${edit && html`<${AccountForm} a=${edit} onDone=${() => { setEdit(null); lists.reloadAccounts(); }} />`}
  <//>`;
}

function AccountForm({ a, onDone }) {
  const [f, setF] = useState({ name: a.name || '', kind: a.kind || 'bank', opening_cents: a.opening_cents || 0, opening_date: a.opening_date || today() });
  const [busy, setBusy] = useState(false);
  const set = (k) => (v) => setF((x) => ({ ...x, [k]: v }));
  const save = async () => {
    if (!f.name.trim()) { toast('Please name the account.', { tone: 'warning' }); return; }
    setBusy(true);
    const body = { ...f, opening_cents: f.opening_cents || 0, opening_date: f.opening_date || null };
    try { if (a.id) await api.patch(`/api/finance/accounts/${a.id}`, body); else await api.post('/api/finance/accounts', body); toast('Saved.', { tone: 'success' }); onDone(); } finally { setBusy(false); }
  };
  const del = async () => {
    if (!(await confirm({ title: `Remove "${a.name}"?`, body: 'If it has entries it is closed instead, so nothing is lost.', confirmLabel: 'Remove', danger: true }))) return;
    const r = await api.del(`/api/finance/accounts/${a.id}`); toast(r.archived ? 'Closed. Its entries stay.' : 'Removed.'); onDone();
  };
  return html`<div class="fin-inline-form"><h3>${a.id ? 'Edit the account' : 'New account'}</h3><div class="fin-form">
    <${Field} label="Name"><${Input} value=${f.name} onInput=${set('name')} maxLength=${80} placeholder="Campaign checking" /><//>
    <div class="fin-form__row">
      <${Field} label="Kind"><${Select} value=${f.kind} onChange=${set('kind')} options=${KINDS} /><//>
      <${Field} label="Starting balance"><${MoneyInput} cents=${f.opening_cents} onChange=${set('opening_cents')} /><//>
      <${Field} label="Balance on"><${DateInput} value=${f.opening_date} onChange=${(v) => set('opening_date')(v || '')} /><//>
    </div>
    ${a.id && a.archived ? html`<${Button} size="sm" onClick=${async () => { await api.patch(`/api/finance/accounts/${a.id}`, { archived: false }); toast('Opened again.'); onDone(); }}>Open it again<//>` : null}
    <div class="fin-sheet-foot">${a.id && !a.archived && html`<${Button} variant="ghost" tone="rose" onClick=${del}>Remove<//>`}<span class="fin-grow"></span>
      <${Button} onClick=${onDone}>Cancel<//><${Button} variant="primary" loading=${busy} onClick=${save}>Save<//></div>
  </div></div>`;
}

// ---- categories ----

function CategoriesSheet({ open, onClose, lists, canEdit }) {
  const [edit, setEdit] = useState(null);
  const [show, setShow] = useState('out');
  const rows = lists.categories.filter((c) => c.direction === show);
  return html`<${Sheet} open=${open} onClose=${onClose} title="Categories" size="md" subtitle="What money is for. Each one maps to a line on the report."
    footer=${canEdit && html`<div class="fin-sheet-foot"><span class="fin-grow"></span><${Button} variant="primary" icon="plus" onClick=${() => setEdit({ direction: show })}>Add a category<//></div>`}>
    <${Segmented} full label="Show" value=${show} onChange=${setShow} options=${[{ value: 'out', label: 'Money out' }, { value: 'in', label: 'Money in' }]} />
    <${List} inset=${false}>${rows.map((c) => html`<${ListRow} key=${c.id} leading=${html`<span class="fin-dot fin-dot--lg" data-tone=${c.tone}></span>`}
      title=${c.name} subtitle=${[c.group_name, c.report_line ? `Report line ${c.report_line}` : 'No report line yet', c.archived ? 'Hidden' : '', c.used ? plural(c.used, 'entry', 'entries') : ''].filter(Boolean).join('. ')}
      onClick=${canEdit ? () => setEdit(c) : undefined} />`)}<//>
    ${edit && html`<${CategoryForm} c=${edit} onDone=${() => { setEdit(null); lists.reloadCats(); }} />`}
  <//>`;
}

function CategoryForm({ c, onDone }) {
  const [f, setF] = useState({ name: c.name || '', direction: c.direction || 'out', group_name: c.group_name || '', tone: c.tone || 'sage', report_line: c.report_line || '', help: c.help || '' });
  const [busy, setBusy] = useState(false);
  const set = (k) => (v) => setF((x) => ({ ...x, [k]: v }));
  const save = async () => {
    if (!f.name.trim()) { toast('Please name the category.', { tone: 'warning' }); return; }
    setBusy(true);
    const body = { ...f, report_line: f.report_line || null, group_name: f.group_name || null, help: f.help || null };
    if (c.id) delete body.direction;
    try { if (c.id) await api.patch(`/api/finance/categories/${c.id}`, body); else await api.post('/api/finance/categories', body); toast('Saved.', { tone: 'success' }); onDone(); } finally { setBusy(false); }
  };
  const del = async () => {
    if (!(await confirm({ title: `Remove "${c.name}"?`, body: 'If it is used it is hidden from pickers instead, so past entries keep it.', confirmLabel: 'Remove', danger: true }))) return;
    const r = await api.del(`/api/finance/categories/${c.id}`); toast(r.archived ? 'Hidden. Past entries keep it.' : 'Removed.'); onDone();
  };
  return html`<div class="fin-inline-form"><h3>${c.id ? 'Edit the category' : 'New category'}</h3><div class="fin-form">
    <${Field} label="Name"><${Input} value=${f.name} onInput=${set('name')} maxLength=${60} /><//>
    <div class="fin-form__row">
      <${Field} label="Group" optional><${Input} value=${f.group_name} onInput=${set('group_name')} maxLength=${60} placeholder="Reaching voters" /><//>
      <${Field} label="Report line" optional hint="Such as 17 for spending, 11a for gifts"><${Input} value=${f.report_line} onInput=${set('report_line')} maxLength=${12} /><//>
    </div>
    <${Field} label="Colour"><div class="fin-tones" role="radiogroup" aria-label="Colour">${TONE_OPTIONS.map((t) => html`<button type="button" key=${t} role="radio"
      aria-checked=${f.tone === t} aria-label=${t} class=${`fin-tone${f.tone === t ? ' is-on' : ''}`} data-tone=${t} onClick=${() => set('tone')(t)}></button>`)}</div><//>
    <${Field} label="Note for the team" optional><${Input} value=${f.help} onInput=${set('help')} maxLength=${200} /><//>
    ${c.id && c.archived ? html`<${Button} size="sm" onClick=${async () => { await api.patch(`/api/finance/categories/${c.id}`, { archived: false }); toast('Shown again.'); onDone(); }}>Show it again<//>` : null}
    <div class="fin-sheet-foot">${c.id && !c.archived && html`<${Button} variant="ghost" tone="rose" onClick=${del}>Remove<//>`}<span class="fin-grow"></span>
      <${Button} onClick=${onDone}>Cancel<//><${Button} variant="primary" loading=${busy} onClick=${save}>Save<//></div>
  </div></div>`;
}
