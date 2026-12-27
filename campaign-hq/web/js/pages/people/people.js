// People (/people): every contact in one place, donors, social media, imports and anyone typed in. Filters live in the
// address, so a view can be shared or kept as a list. A click opens the contact beside the table.

import { html, useState, useEffect } from '/js/lib/html.js';
import { Page, Card, Button, IconButton, Table, List, ListRow, Avatar, SearchInput, Select, Tag, Drawer, Sheet, Menu, EmptyState, Skeleton, LoadMore, Input, Field, FileDrop, Checkbox, Segmented, Callout, usePhone, confirm, prompt, toast } from '/js/ui/index.js';
import { api, useApi, queryString } from '/js/lib/api.js';
import { useSession } from '/js/lib/store.js';
import { useCss } from '/js/lib/css.js';
import { useRoute, setQuery, navigate } from '/js/lib/router.js';
import { money, moneyExact, num, plural, relTime } from '/js/lib/format.js';
import { LIVE, Reach, Tile, Filters, AddPerson, contactLine, tidy, mergePeople } from './shared.js';
import { PersonCard } from './card.js';

const KEYS = ['q', 'list', 'tag', 'gave', 'min_cents', 'city', 'noted', 'can', 'kind', 'line'];
const SORTS = [{ value: 'name', label: 'Name, A to Z' }, { value: 'noted', label: 'Newest note' }, { value: 'newest', label: 'Newest contact' }, { value: 'gave', label: 'Most given' }, { value: 'last_gift', label: 'Latest gift' }, { value: 'city', label: 'City' }];

export default function PeoplePage() {
  useCss('/css/pages/people.css');
  const s = useSession();
  const small = usePhone();
  const { query: q = {} } = useRoute();
  const f = tidy(Object.fromEntries(KEYS.map((k) => [k, q[k]])));
  const key = JSON.stringify([f, q.sort]);
  const [text, setText] = useState(q.q || '');
  useEffect(() => { const t = setTimeout(() => { if ((q.q || '') !== text) setQuery({ q: text || null }); }, 250); return () => clearTimeout(t); }, [text]);
  const [limit, setLimit] = useState(60);
  const [sel, setSel] = useState([]);
  const [every, setEvery] = useState(false);
  useEffect(() => { setLimit(60); setSel([]); setEvery(false); }, [key]);
  const r = useApi('/api/people', { params: { ...f, sort: q.sort || 'name', limit }, live: LIVE });
  const facets = useApi('/api/people/facets', { live: LIVE });
  const lists = useApi('/api/people/lists', { live: LIVE });
  const paths = useApi('/api/people/paths', { live: LIVE });
  const [add, setAdd] = useState(false);
  const [imp, setImp] = useState(false);
  const [lines, setLines] = useState(false);
  const rows = (r.data && r.data.items) || [];
  const total = r.data && r.data.total;
  const active = Object.keys(f).length > 0;
  const fc = facets.data || {};
  const list = f.list && ((lists.data && lists.data.items) || []).find((l) => l.id === f.list);
  const flip = (patch) => { const [k, v] = Object.entries(patch)[0]; setQuery({ [k]: f[k] === v ? null : v }); };
  const open = (p) => setQuery({ person: p.id });

  const bulk = async (action, value, said) => {
    const body = every ? { filter: { ...f, min_cents: f.min_cents ? Number(f.min_cents) : undefined } } : { ids: sel };
    try { const x = await api.post('/api/people/bulk', { ...body, action, value }); toast(`${plural(x.count, 'person', 'people')} ${said}`); setSel([]); setEvery(false); } catch { /* shown */ }
  };
  const tagThem = async () => { const t = await prompt({ title: 'Tag them', placeholder: 'Volunteer', confirmLabel: 'Tag' }); if (t && t.trim()) bulk('tag', t.trim(), `tagged ${t.trim()}`); };
  const newList = async (ids) => {
    const name = await prompt({ title: ids ? 'New list from the ones you picked' : 'Save this as a list', body: ids ? undefined : 'It keeps itself up to date: anyone who matches later joins by themselves.', placeholder: 'Saturday team', confirmLabel: 'Save list' });
    if (!name || !name.trim()) return;
    try { await api.post('/api/people/lists', ids ? { name, kind: 'picked', ids } : { name, kind: 'smart', filter: { ...f, min_cents: f.min_cents ? Number(f.min_cents) : undefined } }); toast(`${name} is saved`, { action: { label: 'Lists', onClick: () => navigate('/lists') } }); setSel([]); } catch { /* shown */ }
  };
  const mergeTwo = async () => {
    const two = sel.map((id) => rows.find((x) => x.id === id)).filter(Boolean);
    if (two.length !== 2) return;
    // The one with giving history stays; otherwise the one that has been here longer.
    const [keep, gone] = two[1].donor_id && !two[0].donor_id ? [two[1], two[0]] : !two[0].donor_id && two[1].created_at < two[0].created_at ? [two[1], two[0]] : two;
    if (await mergePeople(keep, gone)) setSel([]);
  };
  const chosen = every ? total : sel.length;
  const stages = ((paths.data && paths.data.items) || []).flatMap((a) => a.stages.map((st) => ({ label: `${a.name}: ${st.name}`, onClick: () => bulk('stage', st.id, `added to ${st.name}`) })));
  const picked = ((lists.data && lists.data.items) || []).filter((l) => l.kind === 'picked');

  const columns = [
    { key: 'name', label: 'Name', render: (p) => html`<span class="pp-name"><${Avatar} name=${p.name} size=${32} /><span><strong>${p.name}</strong><small>${p.org || p.main_contact || contactLine(p) || (p.username ? `@${p.username}` : '')}</small></span></span>` },
    { key: 'reach', label: 'Reach', render: (p) => html`<${Reach} p=${p} />` },
    { key: 'tags', label: 'Tags', render: (p) => html`<span class="pp-tags">${p.tags.slice(0, 2).map((t) => html`<${Tag} key=${t}>${t}<//>`)}${p.tags.length > 2 && html`<small>+${p.tags.length - 2}</small>`}</span>` },
    { key: 'last_note', label: 'Latest note', render: (p) => p.last_note && html`<span class="pp-noted"><span>${p.last_note}</span><small>${relTime(p.last_note_at)}</small></span>` },
    { key: 'city', label: 'City', render: (p) => p.city || '' },
    { key: 'total', label: 'Given', num: true, render: (p) => (p.total_cents ? html`<strong>${money(p.total_cents)}</strong>` : '') },
  ];

  return html`<${Page} title=${list ? list.name : 'People'} subtitle=${list ? (list.kind === 'smart' ? 'A list that keeps itself up to date' : 'A list you picked by hand') : 'All of your contacts in one place'} wide class="pp" back=${list ? '/lists' : undefined}
    actions=${html`<${Menu} align="end" label="More" trigger=${small ? html`<${IconButton} icon="arrow-up-down" label="Import or download" />` : html`<${Button} icon="arrow-up-down">Import or download<//>`} items=${[
        ...(s.can('edit_fundraising') ? [{ label: 'Import a spreadsheet', icon: 'file-up', onClick: () => setImp(true) }] : []),
        ...(s.can('export_data') ? [{ label: 'Download this view', icon: 'download', onClick: () => { const a = document.createElement('a'); a.href = `/api/people/export.csv?${queryString(f)}`; a.download = 'people.csv'; a.click(); } }] : []),
      ]} /><${Button} variant="primary" icon="user-plus" onClick=${() => setAdd(true)}>Add<//>`}>
    <div class="pp-tiles">
      <${Tile} tone="sky" icon="users" label="Everyone" value=${fc.total} on=${!active} onClick=${() => { setText(''); navigate('/people', { replace: true }); }} />
      <${Tile} tone="peach" icon="message-square" label="Can get texts" value=${fc.can_text} on=${f.can === 'text'} onClick=${() => flip({ can: 'text' })} />
      <${Tile} tone="lavender" icon="mail" label="Can get emails" value=${fc.can_email} on=${f.can === 'email'} onClick=${() => flip({ can: 'email' })} />
      <${Tile} tone="mint" icon="hand-coins" label="Donors" value=${fc.donors} on=${f.gave === 'any'} onClick=${() => flip({ gave: 'any' })} />
      <${Tile} tone="butter" icon="building" label="Organizations" value=${fc.orgs} on=${f.kind === 'org'} onClick=${() => flip({ kind: 'org' })} />
      <${Tile} tone="rose" icon="phone-off" label="Landlines" value=${fc.landlines} on=${f.line === 'landline'} onClick=${() => flip({ line: 'landline' })} />
    </div>
    <div class="pp-bar" role="search">
      <${SearchInput} value=${text} onInput=${setText} placeholder="Search names, phones, emails, tags and notes" />
      <${Filters} value=${f} set=${(x) => setQuery(x)} facets=${facets.data} lists=${lists.data} />
      <${Select} aria-label="Sort" value=${q.sort || 'name'} onChange=${(v) => setQuery({ sort: v === 'name' ? null : v })} options=${SORTS} />
    </div>
    <div class="pp-count"><span>${total === undefined || total === null ? '' : plural(total, 'contact')}</span>
      ${active && !list && html`<${Button} size="sm" variant="ghost" icon="list-checks" onClick=${() => newList(null)}>Save as a list<//>`}
      ${list && html`<${Button} size="sm" variant="ghost" icon="megaphone" href=${`/outreach?new=sms&list=${list.id}`}>Message this list<//>`}
      ${fc.unchecked > 0 && s.can('send_broadcasts') && html`<${Button} size="sm" variant="ghost" icon="smartphone" onClick=${() => setLines(true)}>Mobile or landline? ${num(fc.unchecked)} to check<//>`}</div>
    ${chosen > 0 && html`<div class="pp-bulk" role="region" aria-label="With the ones you picked"><strong>${num(chosen)} picked</strong>
      ${!every && sel.length === rows.length && total > rows.length && html`<${Button} size="sm" variant="ghost" onClick=${() => setEvery(true)}>Pick all ${num(total)}<//>`}
      <${Button} size="sm" icon="tag" onClick=${tagThem}>Tag<//>
      ${!every && sel.length === 2 && s.can('edit_fundraising') && html`<${Button} size="sm" icon="users-round" onClick=${mergeTwo}>Merge<//>`}
      <${Menu} label="Add to a list" trigger=${html`<${Button} size="sm" icon="list-checks">Add to list<//>`} items=${[...picked.map((l) => ({ label: l.name, onClick: () => bulk('list', l.id, `added to ${l.name}`) })), ...(every ? [] : ['divider', { label: 'New list', icon: 'plus', onClick: () => newList(sel) }])]} />
      ${stages.length > 0 && html`<${Menu} label="Add to a pathway" trigger=${html`<${Button} size="sm" icon="kanban">Add to pathway<//>`} items=${stages} />`}
      ${list && list.kind === 'picked' && html`<${Button} size="sm" onClick=${() => bulk('unlist', list.id, 'taken off the list')}>Take off list<//>`}
      <${Button} size="sm" variant="ghost" onClick=${() => { setSel([]); setEvery(false); }}>Clear<//></div>`}
    <${Card} flush>
      ${r.error && !r.data ? html`<${EmptyState} icon="cloud-off" title="People did not load" action=${html`<${Button} onClick=${r.reload}>Try again<//>`}>${r.error.message}<//>`
        : !r.data ? html`<div class="pp-pad"><${Skeleton} lines=${8} /></div>`
        : !rows.length && list && Object.keys(f).length === 1 ? html`<${EmptyState} icon="list-checks" title="Nobody on this list yet">${list.kind === 'picked' ? 'Press Add to put someone on it, or tick people on the People page and choose Add to list.' : 'People join by themselves as soon as they match it.'}<//>`
        : !rows.length ? html`<${EmptyState} icon="users" title=${active ? 'Nobody matches' : 'No contacts yet'}>${active ? 'Try fewer filters.' : 'Donors and people who message you join by themselves. You can also add or import them.'}<//>`
        : small ? html`<${List} inset=${false}>${rows.map((p) => html`<${ListRow} key=${p.id} leading=${html`<${Avatar} name=${p.name} size=${36} />`} title=${p.name} subtitle=${p.last_note || p.org || contactLine(p)} value=${p.total_cents ? money(p.total_cents) : ''} onClick=${() => open(p)} />`)}<//>`
        : html`<${Table} dense caption="People" columns=${columns} rows=${rows} selectable selected=${sel} onSelect=${(v) => { setSel(v); setEvery(false); }} onRowClick=${open} />`}
    <//>
    ${rows.length > 0 && total > rows.length && html`<${LoadMore} loading=${r.loading} onClick=${() => setLimit((n) => Math.min(500, n + 100))} done=${limit >= 500} doneText="Use search or filters to narrow it down." />`}
    <${Drawer} open=${!!q.person} onClose=${() => setQuery({ person: null })} title="Contact" width=${460}>${q.person && html`<${PersonCard} key=${q.person} id=${q.person} onGone=${() => setQuery({ person: null })} />`}<//>
    <${AddPerson} open=${add} onClose=${() => setAdd(false)} listId=${list && list.kind === 'picked' ? list.id : ''} onDone=${(id) => setQuery({ person: id })} />
    <${ImportSheet} open=${imp} onClose=${() => setImp(false)} />
    <${LinesSheet} open=${lines} onClose=${() => setLines(false)} filter=${f} />
  <//>`;
}

const base64 = (file) => new Promise((done, fail) => {
  const r = new FileReader();
  r.onload = () => done(String(r.result).split(',')[1] || '');
  r.onerror = () => fail(r.error);
  r.readAsDataURL(file);
});

function ImportSheet({ open, onClose }) {
  const [data, setData] = useState('');
  const [file, setFile] = useState('');
  const [see, setSee] = useState(null);
  const [f, setF] = useState({ tag: '', list_name: '', agreed: false, agreed_how: '' });
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (open) { setData(''); setSee(null); setFile(''); setF({ tag: '', list_name: '', agreed: false, agreed_how: '' }); } }, [open]);
  const read = async (files) => {
    const x = files[0]; if (!x) return;
    setBusy(true);
    setSee(null); setData('');
    try { const d = await base64(x); setSee(await api.post('/api/people/import', { data: d, file_name: x.name, preview: true })); setData(d); setFile(x.name); } catch { /* shown */ } finally { setBusy(false); }
  };
  const go = async () => {
    setBusy(true);
    try { const r = await api.post('/api/people/import', { data, file_name: file, ...f }); toast(`${num(r.new)} added, ${num(r.updated)} filled in`); onClose(); } catch { /* shown */ } finally { setBusy(false); }
  };
  return html`<${Sheet} open=${open} onClose=${onClose} title="Import a spreadsheet" subtitle="An Excel or CSV file with column names at the top, such as Name, Phone, Email, City or Tags"
    footer=${html`<${Button} onClick=${onClose}>Cancel<//><${Button} variant="primary" loading=${busy} disabled=${!see} onClick=${go}>Import<//>`}>
    <div class="pp-form">
      <${FileDrop} accept=".csv,.tsv,.txt,.xlsx,.xls,text/csv" onFiles=${read} busy=${busy} title=${file || 'Drop the file here'} hint="Nothing is saved until you press Import." />
      ${see && html`<${Callout} tone="info" icon="file-check" title=${`${num(see.new)} new, ${num(see.updated)} already here, ${num(see.skipped)} skipped`}>People already here only get their empty boxes filled in.${see.columns.length > 0 && ` Columns read: ${see.columns.join(', ')}.`}<//>
        <div class="pp-two"><${Field} label="Tag them all" optional><${Input} value=${f.tag} onInput=${(v) => setF({ ...f, tag: v })} /><//><${Field} label="Put them in a new list" optional><${Input} value=${f.list_name} onInput=${(v) => setF({ ...f, list_name: v })} /><//></div>
        <${Checkbox} checked=${f.agreed} onChange=${(v) => setF({ ...f, agreed: v })} label="Everyone in this file agreed to campaign texts" hint="Leave this off if you are not sure. They can still be called and emailed." />
        ${f.agreed && html`<${Field} label="Where did they agree?"><${Input} value=${f.agreed_how} onInput=${(v) => setF({ ...f, agreed_how: v })} placeholder="Sign-up sheet at the county fair" /><//>`}`}
    </div><//>`;
}

function LinesSheet({ open, onClose, filter }) {
  const [who, setWho] = useState('view');
  const r = useApi(open ? '/api/people/lines' : null, { params: who === 'view' ? filter : {}, skip: !open, live: LIVE });
  const v = r.data;
  const go = async () => {
    const f = who === 'view' ? { ...filter, min_cents: filter.min_cents ? Number(filter.min_cents) : undefined } : {};
    if (!v.practice && !(await confirm({ title: `Check ${num(v.unchecked)} numbers?`, body: `Twilio charges the campaign about ${moneyExact(v.cost_cents)} for this.`, confirmLabel: 'Check them' }))) return;
    try { await api.post('/api/people/lines', { filter: f, max: v.unchecked }); toast('Checking. This takes a few minutes.'); onClose(); } catch { /* shown */ }
  };
  return html`<${Sheet} open=${open} onClose=${onClose} size="sm" title="Mobile or landline?" subtitle="Landlines can't get texts, so they are left out once we know"
    footer=${html`<${Button} onClick=${onClose}>Close<//><${Button} variant="primary" disabled=${!v || !v.unchecked || !v.ready || v.running > 0} onClick=${go}>${v && v.running ? 'Checking now' : 'Check them'}<//>`}>
    ${!v ? html`<${Skeleton} lines=${4} />` : html`<div class="pp-form">
      ${Object.keys(filter).length > 0 && html`<${Segmented} full label="Whose numbers" value=${who} onChange=${setWho} options=${[{ value: 'view', label: 'This view' }, { value: 'all', label: 'Everyone' }]} />`}
      <div class="pp-split" aria-label="Phone types">${[['mint', 'Mobile', v.mobile], ['rose', 'Landline', v.landline], ['lavender', 'Other', v.other], ['slate', 'To check', v.unchecked]].map(([t, l, n]) => html`<div key=${l} data-tone=${t} style=${{ flexGrow: Math.max(1, n) }}><strong>${num(n)}</strong><span>${l}</span></div>`)}</div>
      <p>${v.practice ? 'Practice mode: the answers are made up and nothing is charged.' : `About ${moneyExact(v.cost_cents)} for ${plural(v.unchecked, 'number')}, paid to Twilio.`}</p>
      ${!v.ready && html`<${Callout} tone="warn" title="Connect Twilio first">An admin can do that in Settings, Connections.<//>`}
      <p class="pp-empty">Free first: import a file with a "Phone type" column and those numbers never need checking.</p></div>`}<//>`;
}
