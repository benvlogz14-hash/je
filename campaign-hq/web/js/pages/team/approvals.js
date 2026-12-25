// Team, Approvals: the candidate's main screen. Big cards with what is asked, a preview, and Approve or Decline
// (with an optional note). Nothing technical. Teammates can also ask for a yes here.

import { html, useState, useEffect, useRef } from '/js/lib/html.js';
import { api, useApi } from '/js/lib/api.js';
import { useCss } from '/js/lib/css.js';
import { useRoute, setQuery } from '/js/lib/router.js';
import { useSession } from '/js/lib/store.js';
import { relTime, dateTime, money } from '/js/lib/format.js';
import {
  Page, Segmented, Button, Badge, Tile, Icon, Sheet, Field, Input, Textarea, Radio, KeyValue, EmptyState, Skeleton,
  List, ListRow, toast, cx, inSimple,
} from '/js/ui/index.js';
import { refHref, refLabel } from './shared.js';
import { answerSoon, useHeld } from './answer.js';

const KINDS = {
  broadcast: { label: 'A message to supporters', icon: 'megaphone' },
  flow_publish: { label: 'An automation to switch on', icon: 'workflow' },
  schedule_request: { label: 'A request for your time', icon: 'calendar-days' },
  expense: { label: 'A payment', icon: 'receipt' },
  answer: { label: 'An answer for the assistant', icon: 'bot' },
  custom: { label: 'A request from the team', icon: 'message-circle' },
};
const kindOf = (k) => KINDS[k] || { label: 'Something to decide', icon: 'shield-check' };

const LABELS = { text: 'The words', when: 'When', audience: 'Who gets it', where: 'Where', amount: 'Amount', link: 'Link', note: 'Note' };
/** Ids, app addresses and other plumbing the person deciding never needs to read (the card links to the thing). */
function isTechnical(k, v) {
  if (/(^|_)(id|ids|route|href|path|url|key|kind|job|token|version)$/.test(k)) return true;
  const t = String(v);
  if (/^\/[a-z0-9/_-]*$/i.test(t)) return true; // an app address like /finance/ledger
  if (/^[a-z]{2,6}_[0-9a-z]{16,}$/.test(t)) return true; // an id like evt_01mbp5...
  return false;
}
const humanKey = (k) => LABELS[k] || (k.charAt(0).toUpperCase() + k.slice(1)).replace(/_/g, ' ');

const TAG_WORDS = { first_name: 'their first name', name: 'their name', username: 'their username', candidate: 'candidate name', campaign: 'campaign name' };
/** Merge tags like {{first_name}} shown as a small label ("their first name") instead of code. */
function withTags(text) {
  const out = [];
  let last = 0;
  for (const m of text.matchAll(/\{\{\s*([a-z_.]+)\s*\}\}/g)) {
    out.push(text.slice(last, m.index));
    const k = m[1];
    const label = TAG_WORDS[k] || (k.startsWith('field.') || k.startsWith('var.') ? k.split('.').slice(1).join(' ').replace(/_/g, ' ') : k.replace(/_/g, ' '));
    out.push(html`<span class="team-tag" title="Filled in for each person">${label}</span>`);
    last = m.index + m[0].length;
  }
  out.push(text.slice(last));
  return out;
}

/**
 * What to show the person deciding. Known keys: text (words to approve), image_url, amount_cents, fields:
 * [{ label, value }]. Other plain values are listed with readable labels; nested things are left out.
 */
function Preview({ preview, said: saidText }) {
  if (!preview || typeof preview !== 'object') return null;
  const p = preview;
  const said = String(saidText || '').toLowerCase();
  const fields = Array.isArray(p.fields) ? p.fields.filter((f) => f && f.label).map((f) => ({ label: String(f.label), value: String(f.value ?? '') })) : [];
  for (const [k, v] of Object.entries(p)) {
    if (['text', 'image_url', 'amount_cents', 'fields', 'title'].includes(k)) continue;
    if (v === null || v === undefined || v === '' || typeof v === 'object') continue;
    if (isTechnical(k, v)) continue;
    // Already said in the title or the summary ("Send the broadcast: Year-end match" and name "Year-end match").
    if (typeof v === 'string' && v.length > 3 && said.includes(v.toLowerCase())) continue;
    fields.push({ label: humanKey(k), value: String(v) });
  }
  const img = typeof p.image_url === 'string' && /^(https:\/\/|\/files\/)/.test(p.image_url) ? p.image_url : null;
  if (!p.text && !img && p.amount_cents == null && !fields.length) return null;
  return html`<div class="team-ap__preview">
    ${p.amount_cents != null && Number.isFinite(Number(p.amount_cents)) && html`<div class="team-ap__amount">${money(Number(p.amount_cents))}</div>`}
    ${p.text && html`<p class="team-ap__words">${withTags(String(p.text))}</p>`}
    ${img && html`<img class="team-ap__image" src=${img} alt="The picture to approve" loading="lazy" />`}
    ${fields.length > 0 && html`<${KeyValue} items=${fields} cols=${2} />`}
  </div>`;
}

function ApprovalCard({ a, me, onDecide, onTakeBack, leaving, simple }) {
  const k = kindOf(a.kind);
  const link = refHref(a.ref_type, a.ref_id);
  const href = link && (!simple || inSimple(link)) ? link : null;
  const mine = a.requested_by && me && a.requested_by === me.id;
  return html`<article class=${cx('team-ap', leaving && 'is-leaving')} aria-label=${a.title}>
    <div class="team-ap__kind">
      <${Tile} icon=${k.icon} size=${44} />
      <div class="team-ap__kind-text">
        <span class="team-ap__kind-label">${simple && a.kind === 'answer' ? 'Words the team can send for you' : k.label}</span>
        <span class="team-ap__who" title=${dateTime(a.requested_at)}>
          ${a.requested_by_name ? `${a.requested_by_name} asked ${relTime(a.requested_at)}` : `Asked ${relTime(a.requested_at)}`}
        </span>
      </div>
    </div>
    <h2 class="team-ap__title">${a.title}</h2>
    ${a.summary && html`<p class="team-ap__summary">${a.summary}</p>`}
    <${Preview} preview=${a.preview} said=${`${a.title} ${a.summary || ''}`} />
    <div class="team-ap__actions">
      ${a.can_decide ? html`
        <${Button} variant="primary" size="lg" icon="check" disabled=${leaving} onClick=${() => onDecide(a, 'approve')}>Approve<//>
        <${Button} size="lg" icon="x" disabled=${leaving} onClick=${() => onDecide(a, 'decline', !simple)}>Decline<//>
        ${!simple && html`<${Button} variant="ghost" onClick=${() => onDecide(a, 'approve', true)}>Approve with a note<//>`}
        ${simple && html`<${Button} variant="ghost" size="lg" disabled=${leaving} onClick=${() => onDecide(a, 'decline', true)}>No, and say why<//>`}`
        : html`<span class="team-ap__wait"><${Icon} name="clock" size=${18} />Waiting for ${a.waiting_for ? a.waiting_for.toLowerCase() : 'a decision'}</span>
          ${mine && html`<${Button} variant="ghost" icon="undo-2" onClick=${() => onTakeBack(a)}>Take it back<//>`}`}
      ${href && html`<${Button} variant="ghost" href=${href} icon="external-link">Open the ${refLabel(a.ref_type).toLowerCase()}<//>`}
    </div>
  </article>`;
}

export default function ApprovalsPage() {
  useCss('/css/pages/team.css');
  const route = useRoute();
  const session = useSession();
  const tab = route.query.show === 'decided' ? 'decided' : 'waiting';
  const pending = useApi('/api/team/approvals', { params: { status: 'pending' }, live: ['team.approval.*'] });
  const decided = useApi(tab === 'decided' ? '/api/team/approvals' : null, { params: { status: 'decided', limit: 60 }, live: ['team.approval.*'] });
  const [deciding, setDeciding] = useState(null); // { a, decision }
  const [leaving, setLeaving] = useState({});
  const [asking, setAsking] = useState(false);
  const held = useHeld();
  const items = ((pending.data && pending.data.items) || []).filter((a) => !held[a.id]);
  const forMe = items.filter((a) => a.can_decide);
  const simple = !!session.simple;
  // The simple view only lists what this person can answer.
  const others = simple ? [] : items.filter((a) => !a.can_decide);
  const canDecideAny = session.can('approve');

  const sending = useRef(new Set()); // a double click must not answer twice
  const decide = async (a, decision, note) => {
    if (sending.current.has(a.id)) return;
    sending.current.add(a.id);
    try { await api.post(`/api/team/approvals/${encodeURIComponent(a.id)}/decide`, { decision, note: note || undefined }); }
    catch (e) { sending.current.delete(a.id); throw e; }
    setLeaving((l) => ({ ...l, [a.id]: true }));
    toast(decision === 'approve' ? `Approved: ${a.title}` : `Declined: ${a.title}`, { tone: decision === 'approve' ? 'good' : undefined });
    setTimeout(() => pending.reload(), 380);
  };
  const onDecide = (a, decision, withNote) => {
    if (withNote) setDeciding({ a, decision });
    else if (simple) answerSoon(a, decision, () => pending.reload());
    else decide(a, decision).catch(() => {});
  };
  const takeBack = async (a) => {
    await api.post(`/api/team/approvals/${encodeURIComponent(a.id)}/cancel`, {});
    toast('Taken back');
    pending.reload();
  };

  const tabs = html`<${Segmented} value=${tab} onChange=${(v) => setQuery({ show: v === 'decided' ? 'decided' : null })}
    options=${[{ value: 'waiting', label: 'Waiting', count: (simple ? forMe.length : items.length) || undefined }, { value: 'decided', label: 'Decided' }]} />`;
  const actions = session.can('use_team') && !session.simple
    ? html`<${Button} icon="plus" onClick=${() => setAsking(true)}>Ask for a yes<//>` : null;

  let body;
  if (tab === 'decided') {
    const rows = (decided.data && decided.data.items) || [];
    body = decided.loading && !decided.data ? html`<${Skeleton} lines=${6} />`
      : !rows.length ? html`<${EmptyState} icon="history" title="Nothing decided yet">Approvals and declines show up here with any note.<//>`
        : html`<${List}>${rows.map((a) => html`<${ListRow} key=${a.id}
            leading=${html`<${Tile} icon=${kindOf(a.kind).icon} size=${36} tone=${a.status === 'approved' ? 'good' : 'slate'} />`}
            title=${a.title}
            subtitle=${`${a.status === 'approved' ? 'Approved' : 'Declined'} by ${a.decided_by_name || 'someone'} ${relTime(a.decided_at)}${a.note ? `. Note: ${a.note}` : ''}`}
            trailing=${html`<${Badge} tone=${a.status === 'approved' ? 'good' : 'bad'}>${a.status === 'approved' ? 'Approved' : 'Declined'}<//>`} />`)}<//>`;
  } else if (pending.loading && !pending.data) {
    body = html`<div class="team-approvals">${[0, 1].map((i) => html`<div key=${i} class="team-ap"><${Skeleton} h=${44} w="40%" /><${Skeleton} h=${28} w="80%" /><${Skeleton} lines=${3} /></div>`)}</div>`;
  } else if (!forMe.length && !others.length) {
    body = html`<${EmptyState} icon="shield-check" title=${canDecideAny ? 'Nothing is waiting for you' : 'Nothing is waiting'}
      action=${actions && html`<${Button} icon="plus" onClick=${() => setAsking(true)}>Ask for a yes<//>`}>
      ${simple ? 'When the team needs a yes from you, it shows up here.' : 'When the team needs a yes before something goes out, it shows up here. You will also get a notice under the bell.'}<//>`;
  } else {
    body = html`<div class="team-approvals">
      ${forMe.map((a) => html`<${ApprovalCard} key=${a.id} simple=${simple} a=${a} me=${session.user} onDecide=${onDecide} onTakeBack=${takeBack} leaving=${leaving[a.id]} />`)}
      ${others.length > 0 && html`<h2 class="team-group__title" style=${{ marginTop: forMe.length ? 16 : 0 }}>
        ${canDecideAny ? 'Waiting for someone else' : 'Waiting for a decision'}<span class="team-group__count">${others.length}</span></h2>`}
      ${others.map((a) => html`<${ApprovalCard} key=${a.id} a=${a} me=${session.user} onDecide=${onDecide} onTakeBack=${takeBack} leaving=${leaving[a.id]} />`)}
    </div>`;
  }

  const subtitle = canDecideAny
    ? (forMe.length ? `${forMe.length} ${forMe.length === 1 ? 'thing needs' : 'things need'} your yes` : 'Nothing needs your yes right now')
    : 'What is waiting for the candidate or an admin';
  return html`<${Page} title="Approvals" subtitle=${subtitle} actions=${actions} toolbar=${tabs}>
    ${body}
    <${NoteSheet} state=${deciding} onClose=${() => setDeciding(null)} onDone=${decide} />
    <${AskSheet} open=${asking} onClose=${() => setAsking(false)} onDone=${() => pending.reload()} />
  <//>`;
}

function NoteSheet({ state, onClose, onDone }) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (!state) setNote(''); }, [state]);
  const approve = state && state.decision === 'approve';
  const go = async () => {
    setBusy(true);
    try { await onDone(state.a, state.decision, note.trim()); onClose(); } catch { /* toast shown */ } finally { setBusy(false); }
  };
  return html`<${Sheet} open=${!!state} onClose=${onClose} size="sm" title=${approve ? 'Approve with a note' : 'Decline'}
      subtitle=${state ? state.a.title : ''}
      footer=${html`<${Button} onClick=${onClose}>Cancel<//><${Button} variant=${approve ? 'primary' : 'danger'} loading=${busy} onClick=${go}>${approve ? 'Approve' : 'Decline'}<//>`}>
    <${Field} label=${approve ? 'A note for the team' : 'Tell the team why'} optional hint="They see this with your answer.">
      <${Textarea} value=${note} onInput=${setNote} rows=${4} maxLength=${1000} autofocus placeholder=${approve ? 'Looks good. Please fix the typo first.' : 'Let us talk about this on Monday.'} />
    <//>
  <//>`;
}

function AskSheet({ open, onClose, onDone }) {
  const [f, setF] = useState({ title: '', text: '', for_role: 'candidate' });
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (!open) setF({ title: '', text: '', for_role: 'candidate' }); }, [open]);
  const set = (k) => (v) => setF((x) => ({ ...x, [k]: v }));
  const go = async () => {
    if (!f.title.trim()) { toast('Please say what needs a yes.', { tone: 'bad' }); return; }
    setBusy(true);
    try {
      await api.post('/api/team/approvals', { title: f.title, text: f.text || undefined, for_role: f.for_role });
      toast('Asked. They will get a notice.', { tone: 'good' });
      onDone(); onClose();
    } catch { /* toast shown */ } finally { setBusy(false); }
  };
  return html`<${Sheet} open=${open} onClose=${onClose} title="Ask for a yes" subtitle="Nothing happens by itself when they decide. You get a notice with their answer."
      footer=${html`<${Button} onClick=${onClose}>Cancel<//><${Button} variant="primary" loading=${busy} onClick=${go}>Ask<//>`}>
    <div style=${{ display: 'grid', gap: 16 }}>
      <${Field} label="What needs a yes"><${Input} value=${f.title} onInput=${set('title')} autofocus maxLength="140" placeholder="Statement on the school budget" /><//>
      <${Field} label="The words to approve" optional><${Textarea} value=${f.text} onInput=${set('text')} rows=${5} maxLength=${4000} placeholder="Paste the post, statement or reply here" /><//>
      <${Field} label="Who should decide">
        <${Radio} value=${f.for_role} onChange=${set('for_role')} options=${[
          { value: 'candidate', label: 'The candidate' },
          { value: 'admin', label: 'An owner or admin' },
          { value: 'anyone', label: 'Whoever sees it first', hint: 'The candidate, an owner or an admin' },
        ]} />
      <//>
    </div>
  <//>`;
}

