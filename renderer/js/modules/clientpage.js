// The client page's management tabs (Dec 20, Ryan: "click a client, go through their info, their financials, track
// everything, log everything"): Overview, Money, Messages (texts and emails from right here), Notes, Log.
import { html, useState, useEffect, useApi, useEvent, Button, Modal, Field, Seg, act, toast, navigate, promptDialog, confirmDialog, StatusBadge, Avatar } from '../lib/ui.js';
import { api } from '../lib/api.js';
import { Icon } from '../lib/icons.js';
import { money, ago, dateTime } from '../lib/format.js';
import { Thread } from './messages.js';
import { NotesPanel } from './notes.js';
import { PostVideo } from './postvideo.js';
import { AddContact } from './clientedit.js';

const monthName = (ym) => (/^\d{4}-\d{2}$/.test(String(ym || '')) ? new Date(`${ym}-01T12:00`).toLocaleDateString('en-US', { month: 'long', year: 'numeric' }) : ym || '');

const KIND_ICON = { money: 'finance', message: 'messages', post: 'send', clip: 'film', footage: 'upload', contract: 'edit', note: 'book', report: 'analytics', reminder: 'bell', system: 'info' };

// ------------------------------------------------------------ Overview
export function ClientOverview({ c, reload, go }) {
  const q = c.quota;
  const { data: m } = useApi(`/api/clients/${c.id}/money`, ['invoices', 'clients']);
  const { data: log, reload: reLog } = useApi(`/api/clients/${c.id}/log?limit=8`, ['clientlog']);
  const { data: posts } = useApi(`/api/posts?clientId=${c.id}&status=scheduled,held`, ['posts']);
  const { data: clips } = useApi(`/api/clips?clientId=${c.id}&limit=6`, ['clips']);
  const [posting, setPosting] = useState(false);
  const logLine = async () => { const v = await promptDialog({ title: `Log something about ${c.name}`, label: 'Called them, what they said, what you agreed...', confirm: 'Log it', multiline: true }); if (v) act(() => api.post(`/api/clients/${c.id}/log`, { text: v }), { ok: 'Logged' }).then(reLog).catch(() => {}); };
  const remind = async () => { const v = await promptDialog({ title: `Reminder about ${c.name}`, label: 'When and what ("Friday 10am send the invoice")', confirm: 'Remind me' }); if (v) act(() => api.post('/api/reminders', { text: `${v} (${c.name})`, clientId: c.id }), { ok: (r) => `Reminder set: ${r.date}${r.time ? ` ${r.time}` : ''}` }).catch(() => {}); };
  const flags = [];
  if (m?.overdue?.length) flags.push(['coral', `${m.overdue.length} overdue invoice${m.overdue.length > 1 ? 's' : ''}: ${money(m.overdue.reduce((t, i) => t + Number(i.amount || 0), 0))}`, () => go('money')]);
  if (c.status === 'active' && posts && !posts.length) flags.push(['gold', 'Nothing scheduled to post', () => navigate('/production')]);
  if (q?.inReview) flags.push(['sky', `${q.inReview} clip${q.inReview > 1 ? 's' : ''} waiting for review`, () => navigate('/approvals')]);
  // Only for clients we make videos for (posting a day, or footage before): a money-only client isn't "out of footage".
  if (q && q.unusedFootage === 0 && c.status === 'active' && ((c.schedule?.shortsPerDay || 0) > 0 || (c.assets || []).length)) flags.push(['gold', 'Out of footage', () => go('video')]);
  if (m?.renewalDate) { const days = Math.round((new Date(`${m.renewalDate}T12:00`) - Date.now()) / 864e5); if (days >= 0 && days <= 45) flags.push(['lav', `Renews in ${days} day${days === 1 ? '' : 's'} (${m.renewalDate})`, () => go('contract')]); }
  return html`<div class="col" style="gap:14px">
    <div class="row wrap" style="gap:8px">
      <${Button} size="sm" kind="soft" icon="edit" onClick=${logLine}>Log a call or note</${Button}>
      <${Button} size="sm" kind="soft" icon="messages" onClick=${() => go('messages')}>Text or email them</${Button}>
      <${Button} size="sm" kind="soft" icon="bell" onClick=${remind}>Remind me</${Button}>
      <${Button} size="sm" kind="soft" icon="send" onClick=${() => setPosting(true)}>Post a video</${Button}>
      <${Button} size="sm" kind="soft" icon="finance" onClick=${() => go('money')}>Money</${Button}>
      <${Button} size="sm" kind="ghost" icon="production" onClick=${() => { try { localStorage.setItem('eu.prodClient', c.id); } catch { /* ignore */ } navigate('/production'); }}>Make clips</${Button}>
    </div>
    ${flags.length ? html`<div class="row wrap" style="gap:6px">${flags.map(([tone, text, fn]) => html`<button class=${'badge ' + tone} style="cursor:pointer;border:0;height:24px" onClick=${fn}>${text}</button>`)}</div>` : null}
    <div class="grid c4 cp-tiles">
      <div class="panel kpi click" onClick=${() => go('money')}><div class="eyebrow">Pays</div><div class="v">${money(m?.monthly ?? c.monthly)}</div><div class="d">${c.retainer?.interval === 'monthly' || !c.retainer?.interval ? 'a month' : c.retainer.interval} · ${m?.nextInvoice ? `next invoice ${m.nextInvoice.date}` : 'no retainer'}</div></div>
      <div class="panel kpi click" onClick=${() => go('money')}><div class="eyebrow">Lifetime</div><div class="v">${money(m?.lifetime || 0)}</div><div class="d">${m ? `${m.paidCount} paid invoice${m.paidCount === 1 ? '' : 's'} · since ${m.since || '?'}` : ''}</div></div>
      <div class=${'panel kpi click' + (m?.overdue?.length ? ' hm-tile coral' : '')} onClick=${() => go('money')}><div class="eyebrow">Owes</div><div class="v">${money(m?.outstanding || 0)}</div><div class="d">${m?.overdue?.length ? `${m.overdue.length} overdue` : m?.open?.length ? `${m.open.length} sent, not due yet` : 'nothing outstanding'}</div></div>
      <div class="panel kpi click" onClick=${() => go('money')}><div class="eyebrow">12-month margin</div><div class="v">${m?.last12?.margin != null ? `${m.last12.margin}%` : '—'}</div><div class="d">${m ? `${money(m.last12.profit)} profit on ${money(m.last12.revenue)}` : ''}</div></div>
    </div>
    ${q ? html`<div class="grid c4">${[['Posted today', q.postedToday, `of ${c.schedule?.shortsPerDay || 0} planned`], ['Scheduled', q.scheduled, `of ${q.slotsAhead} slots in ${c.schedule?.bufferDays || 2} days`], ['Waiting on review', q.inReview, q.inReview ? 'Open Approvals' : 'Nothing waiting'], ['Unused footage', q.unusedFootage, q.unusedFootage ? 'files ready for clips' : 'Ask for more footage']].map(([l, v, d]) => html`<div class="panel kpi"><div class="eyebrow">${l}</div><div class="v">${v}</div><div class="d">${d}</div></div>`)}</div>` : null}
    <div class="cp-two">
      <div class="panel"><div class="panel-head"><h4 class="grow">What happened</h4><a href="#" onClick=${(e) => { e.preventDefault(); go('log'); }}>Whole log</a></div>
        <div class="cp-log">${(log || []).map((x) => html`<${LogRow} key=${x.id} x=${x} />`)}${log && !log.length ? html`<div class="list-row faint">Nothing logged yet. Invoices, messages, posts and approvals land here on their own; "Log a call" adds your own lines.</div>` : null}</div></div>
      <div class="col" style="gap:14px">
        <div class="panel"><div class="panel-head"><h4 class="grow">Up next</h4><a href="#/calendar">Calendar</a></div><div class="list">${(posts || []).slice().sort((a, b) => String(a.scheduledAt).localeCompare(String(b.scheduledAt))).slice(0, 6).map((p) => html`<div class="list-row"><span class="tnum muted" style="width:130px">${dateTime(p.scheduledAt)}</span><span class="grow ellipsis">${p.yt?.title || p.title}</span>${p.status === 'held' ? html`<span class="badge gold">On hold</span>` : html`<span class="faint" style="font-size:var(--fs-xs)">${(p.platforms || []).length} platforms</span>`}</div>`)}${posts && !posts.length ? html`<div class="list-row faint">Nothing scheduled.</div>` : null}</div></div>
        <div class="panel"><div class="panel-head"><h4 class="grow">Recent clips</h4><a href="#/production">Production</a></div><div class="list">${(clips || []).map((x) => html`<div class="list-row click" onClick=${() => navigate(`/production?clip=${x.id}`)}><span class="tnum faint" style="width:40px">#${x.ref}</span><span class="grow ellipsis">${x.title}</span><${StatusBadge} status=${x.status} /></div>`)}${clips && !clips.length ? html`<div class="list-row faint">No clips yet</div>` : null}</div></div>
      </div>
    </div>
    ${posting ? html`<${PostVideo} clientId=${c.id} onClose=${() => setPosting(false)} />` : null}
  </div>`;
}

function LogRow({ x, onRemove }) {
  return html`<div class="cp-log-row"><span class=${'cp-log-k ' + x.kind}><${Icon} name=${KIND_ICON[x.kind] || 'info'} size=${12} /></span><div class="grow" style="min-width:0"><div class="cp-log-t">${x.text}</div><div class="cp-log-m">${ago(x.at)} · ${x.byName || (x.by === 'system' || x.by === 'Euclidean' ? 'Euclidean' : x.by)}</div></div>${onRemove && x.kind === 'note' ? html`<${Button} size="sm" kind="ghost" icon="trash" title="Remove" onClick=${() => onRemove(x)} />` : null}</div>`;
}

// ------------------------------------------------------------ Log
export function ClientLog({ c }) {
  const [kind, setKind] = useState('');
  const { data: log, reload } = useApi(`/api/clients/${c.id}/log?limit=400${kind ? `&kind=${kind}` : ''}`, ['clientlog']);
  const [text, setText] = useState('');
  const add = () => { const t = text.trim(); if (!t) return; setText(''); act(() => api.post(`/api/clients/${c.id}/log`, { text: t }), { ok: 'Logged' }).then(reload).catch(() => setText(t)); };
  const remove = async (x) => { if (await confirmDialog({ title: 'Remove this line?', confirm: 'Remove' })) act(() => api.del(`/api/clients/${c.id}/log/${x.id}`), { sound: 'tap' }).then(reload).catch(() => {}); };
  const kinds = [['', 'Everything'], ['note', 'Your notes'], ['money', 'Money'], ['message', 'Messages'], ['post', 'Posts'], ['clip', 'Clips'], ['footage', 'Footage'], ['contract', 'Contract']];
  return html`<div class="col" style="gap:12px">
    <div class="row" style="gap:8px"><input class="input grow" placeholder=${`Log something about ${c.name}: a call, what they said, what you agreed`} value=${text} onInput=${(e) => setText(e.target.value)} onKeyDown=${(e) => e.key === 'Enter' && add()} /><${Button} kind="primary" disabled=${!text.trim()} onClick=${add}>Log it</${Button}></div>
    <div class="chips">${kinds.map(([v, l]) => html`<button class=${'chip' + (kind === v ? ' on' : '')} onClick=${() => setKind(v)}>${l}</button>`)}</div>
    <div class="panel"><div class="cp-log">${(log || []).map((x) => html`<${LogRow} key=${x.id} x=${x} onRemove=${remove} />`)}${log && !log.length ? html`<div class="list-row faint">${kind ? 'Nothing of this kind yet.' : `Nothing logged yet. Invoices, messages, posts and approvals land here on their own; type above to add your own line.`}</div>` : null}</div></div>
  </div>`;
}

// ------------------------------------------------------------ Money
export function ClientMoney({ c, reload }) {
  const { data: m, reload: reM } = useApi(`/api/clients/${c.id}/money`, ['invoices', 'clients', 'settings']);
  const [inv, setInv] = useState(null);
  if (!m) return html`<div class="faint">Loading…</div>`;
  const max = Math.max(1, ...m.months.map((x) => Math.max(x.revenue, x.costs)));
  const mark = (i, status) => act(() => api.patch(`/api/invoices/${i.id}`, { status }), { ok: status === 'paid' ? `${i.number} marked paid` : `${i.number} marked ${status}` }).then(() => { reM(); reload?.(); }).catch(() => {});
  const remindThem = (i) => act(() => api.post(`/api/invoices/${i.id}/remind`), { ok: (r) => r?.message || 'Reminder drafted, waiting in Approvals' }).catch(() => {});
  const draftNext = () => act(() => api.post('/api/invoices', { clientId: c.id, amount: m.nextInvoice?.amount || m.monthly, period: m.nextInvoice?.period, dueDate: m.nextInvoice ? addDays(m.nextInvoice.date, 14) : undefined }), { ok: `Invoice for ${monthName(m.nextInvoice?.period)} drafted. Nothing is sent by itself.` }).then(reM).catch(() => {});
  const retainer = async () => { const v = await promptDialog({ title: `What ${c.name} pays`, label: `US dollars per ${c.retainer?.interval || 'month'}`, value: String(c.retainer?.amount || ''), confirm: 'Save' }); if (v != null && v !== '') act(() => api.patch(`/api/clients/${c.id}`, { retainer: { ...(c.retainer || {}), amount: Number(String(v).replace(/[^\d.]/g, '')) || 0 } }), { ok: 'Saved' }).then(() => { reM(); reload?.(); }).catch(() => {}); };
  return html`<div class="col" style="gap:14px">
    <div class="grid c4 cp-tiles">
      <div class="panel kpi click" title="Change what they pay" onClick=${retainer}><div class="eyebrow">Retainer ✎</div><div class="v">${money(m.monthly)}</div><div class="d">${c.retainer?.interval || 'monthly'} · billed on the ${c.retainer?.billingDay || 1}${['st', 'nd', 'rd'][(c.retainer?.billingDay || 1) - 1] || 'th'}</div></div>
      <div class="panel kpi"><div class="eyebrow">Lifetime paid</div><div class="v">${money(m.lifetime)}</div><div class="d">${m.paidCount} invoices · ${m.monthsActive} month${m.monthsActive === 1 ? '' : 's'} with us</div></div>
      <div class=${'panel kpi' + (m.overdue.length ? ' hm-tile coral' : '')}><div class="eyebrow">Outstanding</div><div class="v">${money(m.outstanding)}</div><div class="d">${m.overdue.length ? `${m.overdue.length} overdue, up to ${Math.max(...m.overdue.map((i) => i.daysLate))} days late` : m.open.length ? 'sent, not due yet' : 'all paid up'}</div></div>
      <div class="panel kpi"><div class="eyebrow">Last 12 months</div><div class="v">${money(m.last12.profit)}</div><div class="d">profit${m.last12.margin != null ? ` · ${m.last12.margin}% margin` : ''} · ${m.last12.hours} h · ${m.costPerPost != null ? `${money(m.costPerPost, 2)} a post` : `${m.last12.posts} posts`}</div></div>
    </div>
    <${PlanPanel} c=${c} onChange=${() => { reM(); reload?.(); }} />
    <div class="panel"><div class="panel-head cp-wraphead"><h4 class="grow">Month by month</h4><span class="faint" style="font-size:var(--fs-xs)"><i class="hm-dot moss" style="display:inline-block;vertical-align:middle" /> revenue · <i class="hm-dot coral" style="display:inline-block;vertical-align:middle" /> costs (AI + expenses)</span></div>
      <div class="cp-bars">${m.months.map((x) => html`<div class="cp-bar" title=${`${x.label}: ${money(x.revenue)} in, ${money(x.costs, 2)} out, ${x.posts} posts, ${x.hours} h`}><div style="display:flex;gap:2px;align-items:flex-end;width:100%;justify-content:center;height:100%"><i style=${{ height: `${Math.round((x.revenue / max) * 100)}%`, width: '45%' }} /><i class="cost" style=${{ height: `${Math.round((x.costs / max) * 100)}%`, width: '25%' }} /></div><span>${x.label}</span></div>`)}</div>
      <div class="list"><div class="list-row"><span class="grow faint">Revenue is paid invoices for the month; a month with no invoices counts the retainer. Click an invoice below to change it.</span></div></div></div>
    <div class="cp-two">
      <div class="panel"><div class="panel-head cp-wraphead"><h4 class="grow">Invoices</h4>${m.nextInvoice ? html`<${Button} size="sm" kind="soft" icon="plus" title=${`Make a draft invoice for ${money(m.nextInvoice.amount)} (nothing is sent)`} onClick=${draftNext}>Draft ${monthName(m.nextInvoice.period)}</${Button}>` : null}<${Button} size="sm" kind="ghost" icon="plus" onClick=${() => setInv({ clientId: c.id })}>Invoice</${Button}></div>
        <div class="list">
          ${m.invoices.map((i) => { const overdue = i.status === 'sent' && (i.dueDate || '9999') < new Date().toISOString().slice(0, 10); return html`<div class="list-row click" key=${i.id} onClick=${(ev) => { if (!ev.target.closest('button')) setInv(i); }}><span class="mono" style="width:76px">${i.number}</span><span class="grow ellipsis">${monthName(i.period)}${i.dueDate ? ` · due ${i.dueDate}` : ''}${i.paidAt ? ` · paid ${String(i.paidAt).slice(0, 10)}` : ''}</span><b class="tnum" style="width:84px;text-align:right">${money(i.amount)}</b>${overdue ? html`<span class="badge coral">Overdue</span>` : html`<${StatusBadge} status=${i.status} />`}
            ${i.status === 'draft' ? html`<${Button} size="sm" kind="ghost" onClick=${() => mark(i, 'sent')}>Mark sent</${Button}>` : i.status === 'sent' ? html`${overdue ? html`<${Button} size="sm" kind="ghost" icon="mail" title="Draft a polite reminder (waits in Approvals)" onClick=${() => remindThem(i)}>Remind</${Button}>` : null}<${Button} size="sm" kind="moss" onClick=${() => mark(i, 'paid')}>Paid</${Button}>` : null}</div>`; })}
          ${!m.invoices.length ? html`<div class="list-row faint">No invoices yet. "Draft" makes one for the next period; nothing is sent by itself.</div>` : null}
        </div></div>
      <div class="col" style="gap:14px">
        <div class="panel"><div class="panel-head"><h4 class="grow">Costs charged to them</h4><a href="#/finance">Finance</a></div><div class="list">${m.expenses.map((e) => html`<div class="list-row" key=${e.id}><span class="grow">${e.label}${e.recurring ? html` <span class="badge outline">Monthly</span>` : ''}</span><span class="faint">${e.date}</span><span class="tnum">${money(e.amount, 2)}</span></div>`)}${!m.expenses.length ? html`<div class="list-row faint">No expenses charged to this client.</div>` : null}</div></div>
        <div class="panel"><div class="panel-head"><h4 class="grow">Hours logged</h4></div><div class="list">${m.hours.map((t) => html`<div class="list-row" key=${t.id}><span class="grow">${t.note || 'Work'}</span><span class="faint">${t.date}</span><span class="tnum">${Math.round((t.minutes / 60) * 100) / 100} h</span></div>`)}${!m.hours.length ? html`<div class="list-row faint">No hours logged for this client (Finance → Log hours).</div>` : null}</div></div>
      </div>
    </div>
    ${inv ? html`<${InvoiceEdit} inv=${inv} onClose=${() => { setInv(null); reM(); }} />` : null}
  </div>`;
}
const addDays = (s, n) => { const d = new Date(`${s}T12:00`); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };

function InvoiceEdit({ inv, onClose }) {
  const isEdit = !!inv.id;
  const [f, setF] = useState({ number: inv.number || '', period: inv.period || new Date().toISOString().slice(0, 7), amount: String(inv.amount ?? ''), status: inv.status || 'draft', dueDate: inv.dueDate || '', notes: inv.notes || '' });
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const save = () => act(() => (isEdit ? api.patch(`/api/invoices/${inv.id}`, { ...f, amount: Number(f.amount) || 0 }) : api.post('/api/invoices', { ...f, clientId: inv.clientId, amount: Number(f.amount) || 0 })), { ok: isEdit ? 'Saved' : 'Invoice added' }).then(onClose).catch(() => {});
  const del = async () => { if (await confirmDialog({ title: `Delete invoice ${inv.number}?`, confirm: 'Delete' })) act(() => api.del(`/api/invoices/${inv.id}`), { ok: 'Deleted' }).then(onClose).catch(() => {}); };
  return html`<${Modal} title=${isEdit ? `Invoice ${inv.number}` : 'New invoice'} icon="finance" onClose=${onClose} footer=${html`${isEdit ? html`<${Button} kind="ghost" icon="trash" onClick=${del}>Delete</${Button}><span class="grow" />` : null}<${Button} kind="ghost" onClick=${onClose}>Cancel</${Button}><${Button} kind="primary" onClick=${save}>${isEdit ? 'Save' : 'Add'}</${Button}>`}>
    <div class="form-grid">
      ${isEdit ? html`<${Field} label="Number" id="ci-n"><input id="ci-n" class="input mono" value=${f.number} onInput=${set('number')} /></${Field}>` : null}
      <${Field} label="Month" id="ci-p"><input id="ci-p" class="input" type="month" value=${f.period} onInput=${set('period')} /></${Field}>
      <${Field} label="Amount (USD)" id="ci-a"><input id="ci-a" class="input tnum" type="number" value=${f.amount} onInput=${set('amount')} /></${Field}>
      <${Field} label="Status" id="ci-s"><select id="ci-s" class="select" value=${f.status} onChange=${set('status')}>${[['draft', 'Draft'], ['sent', 'Sent'], ['paid', 'Paid'], ['void', 'Cancelled']].map(([v, l]) => html`<option value=${v}>${l}</option>`)}</select></${Field}>
      <${Field} label="Due" id="ci-d"><input id="ci-d" class="input" type="date" value=${f.dueDate} onInput=${set('dueDate')} /></${Field}>
    </div>
    <${Field} label="Notes" id="ci-no"><textarea id="ci-no" class="textarea" rows="2" value=${f.notes} onInput=${set('notes')} /></${Field}>
  </${Modal}>`;
}

// ------------------------------------------------------------ Messages (texts and emails from right here)
export function ClientMessages({ c, reload }) {
  const { data: convs, reload: reC } = useApi('/api/conversations', ['conversation', 'message', 'contacts']);
  const mine = (convs || []).filter((x) => x.kind === 'contact' && (x.clientId === c.id || x.contact?.clientId === c.id));
  const [sel, setSel] = useState(null);
  const conv = mine.find((x) => x.id === sel) || mine.find((x) => x.contactId === c.primaryContactId) || mine[0] || null;
  const start = async (p) => { try { const r = await act(() => api.post(`/api/contacts/${p.id}/conversation`, {})); if (r?.id) { setSel(r.id); reC(); } } catch { /* the toast says why */ } };
  const [adding, setAdding] = useState(false);
  const addContact = () => setAdding(true);
  return html`<div class="col" style="gap:10px">
    <div class="row wrap" style="gap:6px;align-items:center">
      ${(c.contacts || []).map((p) => { const cv = mine.find((x) => x.contactId === p.id); return html`<button class=${'chip' + (conv && cv && conv.id === cv.id ? ' on' : '')} key=${p.id} onClick=${() => (cv ? setSel(cv.id) : start(p))}>${p.name}${c.primaryContactId === p.id ? ' · primary' : ''}${cv?.unread ? html` <span class="dot" style="position:static;display:inline-grid">${cv.unread}</span>` : ''}</button>`; })}
      <${Button} size="sm" kind="ghost" icon="plus" onClick=${addContact}>Contact</${Button}>
      <span class="grow" /><span class="faint" style="font-size:var(--fs-xs)">Texts go by SMS, emails from the outreach mailbox. What you type here sends (after the usual checks); AI drafts wait in Approvals.</span>
    </div>
    ${adding ? html`<${AddContact} c=${c} onClose=${(x) => { setAdding(false); if (x) { reload?.(); reC(); } }} />` : null}
    ${conv ? html`<div class="panel cp-thread"><${Thread} key=${conv.id} conv=${conv} side=${false} toggleSide=${() => navigate(`/messages/${conv.id}`)} /></div>` : html`<div class="panel pad faint">${(c.contacts || []).length ? 'Pick a contact above to open their thread.' : 'Add a contact (a phone number or email) to text or email them from here.'}</div>`}
  </div>`;
}

// ------------------------------------------------------------ Notes
export function ClientNotes({ c }) {
  return html`<div class="cp-two"><div class="panel"><div class="panel-head"><h4 class="grow">Notes about ${c.name}</h4><a href=${`#/notes?clientId=${c.id}`}>Open in Notes</a></div><div class="pad"><${NotesPanel} clientId=${c.id} limit=${30} /></div></div>
    <div class="panel pad col" style="gap:8px"><h4>Profile</h4><div class="muted" style="font-size:var(--fs-sm)">The client's profile and what the AI remembers about them are under the Video tab → Profile & memory. Notes here are yours: calls, agreements, ideas, anything you'd put in a notebook.</div></div></div>`;
}

/** The client's plan over time: now, each step ahead, "Plan an expansion", add or remove a step. */
function PlanPanel({ c, onChange }) {
  const { data: p, reload } = useApi(`/api/clients/${c.id}/plan`, ['clients']);
  const [open, setOpen] = useState(false);
  const nextMonth = (() => { const d = new Date(); d.setMonth(d.getMonth() + 1, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; })();
  const [f, setF] = useState({ to: '', months: '3', start: nextMonth, mode: 'add', note: '', by: '500', times: '3', every: '1' });
  const done = () => { reload(); onChange?.(); };
  const expand = () => act(() => api.post(`/api/clients/${c.id}/plan/expand`, { ...f, to: Number(String(f.to).replace(/[^\d.]/g, '')), months: Number(f.months), by: Number(String(f.by).replace(/[^\d.-]/g, '')), times: Number(f.times), every: Number(f.every) }), { ok: 'Plan saved' }).then(() => { setOpen(false); done(); }).catch(() => {});
  const [stepping, setStepping] = useState(false);
  const addStep = () => setStepping(true);
  const del = async (st) => { if (await confirmDialog({ title: `Remove the ${st.label} step?`, text: `${money(st.amount)} a month from ${st.label} comes off their plan.`, confirm: 'Remove' })) act(() => api.del(`/api/clients/${c.id}/plan/${st.id}`), { ok: 'Step removed' }).then(done).catch(() => {}); };
  if (!p) return null;
  const ahead = p.steps.filter((x) => !x.past);
  return html`<div class="panel"><div class="panel-head cp-wraphead"><h4 class="grow">Their plan over time</h4>${ahead.length ? html`<span class="badge moss">→ ${money(p.endsAt.amount)} a month by ${p.endsAt.label} · ARR ${money(p.endsAt.arr)}</span>` : null}<${Button} size="sm" kind="soft" icon="growth" onClick=${() => setOpen(!open)}>Plan an expansion</${Button}><${Button} size="sm" kind="ghost" icon="plus" title="Change what they pay from a month you pick" onClick=${addStep}>Change from a month</${Button}></div>
    ${stepping ? html`<${StepModal} c=${c} now=${p.now} start=${nextMonth} onClose=${(ok) => { setStepping(false); if (ok) done(); }} />` : null}
    ${open ? html`<div class="pad col" style="gap:10px;border-bottom:1px solid var(--line)">
      <${Seg} value=${f.mode} onChange=${(v) => setF({ ...f, mode: v })} options=${[{ value: 'add', label: 'Add the same each time (+$500, +$500…)' }, { value: 'even', label: 'Grow to an amount' }, { value: 'jump', label: 'One jump' }]} />
      <div class="form-grid">
      ${f.mode === 'add' ? html`
        <${Field} label="Add each time ($)" id="pl-by"><input id="pl-by" class="input tnum" inputmode="decimal" value=${f.by} onInput=${(e) => setF({ ...f, by: e.target.value })} placeholder="500" /></${Field}>
        <${Field} label="How many times" id="pl-t"><input id="pl-t" class="input tnum" type="number" min="1" max="24" value=${f.times} onInput=${(e) => setF({ ...f, times: e.target.value })} /></${Field}>
        <${Field} label="Every (months)" id="pl-e"><input id="pl-e" class="input tnum" type="number" min="1" max="12" value=${f.every} onInput=${(e) => setF({ ...f, every: e.target.value })} /></${Field}>` : html`
        <${Field} label=${`From ${money(p.now)} a month to`} id="pl-to"><input id="pl-to" class="input tnum" inputmode="decimal" value=${f.to} onInput=${(e) => setF({ ...f, to: e.target.value })} placeholder="4500" /></${Field}>
        <${Field} label="Over (months)" id="pl-m"><input id="pl-m" class="input tnum" type="number" min="1" max="24" value=${f.months} onInput=${(e) => setF({ ...f, months: e.target.value })} /></${Field}>`}
      <${Field} label="Starting" id="pl-s"><input id="pl-s" class="input" type="month" value=${f.start} onInput=${(e) => setF({ ...f, start: e.target.value })} /></${Field}>
      <${Field} label="Note" id="pl-n"><input id="pl-n" class="input" value=${f.note} onInput=${(e) => setF({ ...f, note: e.target.value })} placeholder="Adding long-form editing" /></${Field}></div>
      ${(() => { const by = Number(String(f.by).replace(/[^\d.-]/g, '')); const n = Math.min(24, Number(f.times) || 0); return f.mode === 'add' && by && n ? html`<div class="faint" style="font-size:var(--fs-sm)">${[p.now, ...Array.from({ length: n }, (_, i) => p.now + by * (i + 1))].map((v) => money(v)).join(' → ')} a month · ARR ${money(p.now * 12)} → ${money((p.now + by * n) * 12)}</div>` : null; })()}
      <div class="row"><span class="grow" /><${Button} kind="primary" size="sm" disabled=${f.mode === 'add' ? !Number(String(f.by).replace(/[^\d.-]/g, '')) : !Number(String(f.to).replace(/[^\d.]/g, ''))} onClick=${expand}>Save the plan</${Button}></div></div>` : null}
    <div class="list">
      <div class="list-row"><span class="tnum muted" style="width:90px">Now</span><span class="grow">${money(p.now)} a month</span><span class="faint">ARR ${money(p.arr)}</span></div>
      ${ahead.map((st) => html`<div class="list-row" key=${st.id}><span class="tnum muted" style="width:90px">${st.label}</span><span class="grow"><b>${money(st.amount)} a month</b>${st.note ? html` <span class="faint">· ${st.note}</span>` : null}</span><span class="faint">ARR ${money(st.amount * 12)}</span><${Button} size="sm" kind="ghost" icon="trash" title="Remove this step" onClick=${() => del(st)} /></div>`)}
      ${!ahead.length ? html`<div class="list-row faint">No changes planned. "Plan an expansion" notes growth like $2,500 → $4,500 over 3 months; each step applies by itself on the 1st of its month and shows in the forecast on Home and Finance.</div>` : null}
    </div></div>`;
}

/** One change to what they pay, from a month picked on a calendar (not typed as YYYY-MM). */
function StepModal({ c, now, start, onClose }) {
  const [f, setF] = useState({ from: start, amount: '', note: '' }); const [busy, setBusy] = useState(false);
  const amt = Number(String(f.amount).replace(/[^\d.]/g, ''));
  const ok = /^\d{4}-\d{2}$/.test(f.from) && String(f.amount).replace(/[^\d.]/g, '') !== '';
  const save = async () => { if (!ok || busy) return; setBusy(true); try { await act(() => api.post(`/api/clients/${c.id}/plan`, { from: f.from, amount: amt, note: f.note.trim() }), { ok: `${c.name}: ${money(amt)} a month from ${monthName(f.from)}` }); onClose(true); } catch { setBusy(false); } };
  return html`<${Modal} title=${`Change what ${c.name} pays`} icon="finance" onClose=${() => onClose(false)} footer=${html`<${Button} kind="ghost" onClick=${() => onClose(false)}>Cancel</${Button}><${Button} kind="primary" busy=${busy} disabled=${!ok} onClick=${save}>Save</${Button}>`}>
    <div class="col" style="gap:12px" onKeyDown=${(e) => { if (e.key === 'Enter' && e.target.tagName === 'INPUT') { e.preventDefault(); save(); } }}>
      <div class="form-grid">
        <${Field} label="From the month of" id="ps-f"><input id="ps-f" class="input" type="month" value=${f.from} onInput=${(e) => setF({ ...f, from: e.target.value })} /></${Field}>
        <${Field} label="They pay a month (USD)" id="ps-a"><input id="ps-a" class="input tnum" inputmode="decimal" value=${f.amount} onInput=${(e) => setF({ ...f, amount: e.target.value })} placeholder=${String(Math.round(now || 0) || 3000)} autofocus /></${Field}>
      </div>
      <${Field} label="Note (optional)" id="ps-n"><input id="ps-n" class="input" value=${f.note} onInput=${(e) => setF({ ...f, note: e.target.value })} placeholder="Adding long-form editing" /></${Field}>
      <div class="faint" style="font-size:var(--fs-xs)">Now ${money(now || 0)} a month. ${ok ? `From ${monthName(f.from)} it becomes ${money(amt)} (ARR ${money(amt * 12)}). ` : ''}A month that has started already changes what they pay straight away; a later one applies by itself on the 1st.</div>
    </div></${Modal}>`;
}
