// Automations, AI and answers (/automations/answers): the approved answers the assistant may use, the questions it
// could not answer (with "Write an answer"), an "Ask as a supporter" test box, the DM replies switch and the
// candidate's weekly summary. Data from /api/ai/*. Reading needs view_inbox; changing needs edit_automations.

import { html, useState, useRef } from '../../lib/html.js';
import {
  Page, Stack, Card, Button, Badge, Tag, Callout, EmptyState, Skeleton, Field, Input, Textarea, Toggle, Segmented,
  SearchInput, Chip, List, Sheet, ChatBubble, toast, confirm, usePhone,
} from '../../ui/index.js';
import { api, useApi } from '../../lib/api.js';
import { useSession } from '../../lib/store.js';
import { useCss } from '../../lib/css.js';
import { Link } from '../../lib/router.js';
import { money, moneyExact, relTime, dateTime, plural, dateLong } from '../../lib/format.js';

const tagsOf = (a) => (Array.isArray(a.tags) ? a.tags : []);
const cost = (cents) => (cents < 1000 ? moneyExact(cents) : money(cents));

export default function AnswersPage() {
  useCss('/css/pages/ai.css');
  const session = useSession();
  const canEdit = session.can('edit_automations');
  const canAsk = session.can('use_ai');
  const canKey = session.can('manage_connections');
  const [view, setView] = useState('answers');
  const [editing, setEditing] = useState(null); // null | { id?, title, body, tags, enabled, gap_id? }
  const phone = usePhone();

  const status = useApi('/api/ai/status', { live: ['ai.settings.*', 'ai.usage.*'] });
  const list = useApi('/api/ai/answers', { live: ['ai.answer.*', 'ai.gap.*', 'ai.settings.*', 'ai.answers.*'] });
  const counts = list.data && list.data.counts;

  const openNew = () => setEditing({ title: '', body: '', tags: [], enabled: true });
  return html`<${Page} title="AI and answers" subtitle="The assistant answers supporters only from answers your team approved. Anything else goes to a person."
      actions=${canEdit && !phone && html`<${Button} variant="primary" icon="plus" onClick=${openNew}>New answer<//>`}>
    <div class="ai-page">
      <${Switchboard} status=${status.data} list=${list.data} canEdit=${canEdit} canKey=${canKey} reload=${() => { status.reload(); list.reload(); }} />
      <div class="ai-cols">
        <div class="ai-main">
          ${canEdit && phone && html`<${Button} variant="primary" icon="plus" full onClick=${openNew}>New answer<//>`}
          <${Segmented} value=${view} onChange=${setView} options=${[
            { value: 'answers', label: 'Approved answers', count: counts ? counts.total : undefined },
            { value: 'gaps', label: 'Not answered yet', count: counts ? counts.open_gaps : undefined },
          ]} />
          ${view === 'answers'
            ? html`<${AnswerList} canEdit=${canEdit} onOpen=${setEditing} onNew=${openNew} />`
            : html`<${GapList} canEdit=${canEdit} onWrite=${(g) => setEditing({ title: g.question, body: '', tags: [], enabled: true, gap_id: g.id, contact: g.contact_name })} />`}
        </div>
        <aside class="ai-side">
          ${canAsk && html`<${TryIt} ready=${status.data && status.data.ready} onOpen=${async (id) => {
            try { const a = await api.get(`/api/ai/answers/${id}`); setEditing(a); } catch { /* toast */ }
          }} />`}
          ${canAsk && html`<${Summary} />`}
        </aside>
      </div>
    </div>
    <${Editor} value=${editing} canEdit=${canEdit} canAsk=${canAsk && status.data && status.data.ready}
      onClose=${() => setEditing(null)} onSaved=${() => { setEditing(null); list.reload(); }} />
  <//>`;
}

// ---------------------------------------------------------------------------------------------------------------
// The DM replies switch, with what it does in plain words.

function Switchboard({ status, list, canEdit, canKey, reload }) {
  const [busy, setBusy] = useState(false);
  if (!status || !list) return html`<${Skeleton} h=${150} />`;
  const on = !!list.dm_replies;
  const answersOn = list.counts ? list.counts.on_count : 0;
  const connected = !!status.connected;
  const over = connected && !!status.over_budget;
  const flip = async (next) => {
    if (next) {
      const ok = await confirm({
        title: 'Let the assistant reply to DMs?',
        body: `It will answer Instagram and Facebook messages using only your ${plural(answersOn, 'approved answer')}. When no answer fits, it says so, hands the conversation to your team and lists the question here. It never asks for money unless an answer does, and it stops if the monthly budget runs out.`,
        confirmLabel: 'Switch on',
      });
      if (!ok) return;
    }
    setBusy(true);
    try {
      await api.post('/api/ai/dm-replies', { on: next });
      toast(next ? 'The assistant now replies from approved answers' : 'The assistant no longer replies to DMs', { tone: next ? 'good' : undefined });
      reload();
    } catch { /* toast */ }
    setBusy(false);
  };
  return html`<${Card} tone="lavender" icon="bot" title=${on ? 'The assistant is answering DMs' : 'The assistant is not answering DMs'}>
    <div class="ai-switch">
      <div class="ai-switch__text">
        <p class="ai-lead">${on
          ? 'When a supporter asks something one of your approved answers covers, it replies straight away. Anything else goes to your team in the inbox.'
          : 'Switch this on and the assistant answers common questions from your approved answers. It never makes things up: when no answer fits, a person takes over.'}</p>
        <${Stack} row gap=${2} wrap>
          <${Badge} tone=${status.ready ? 'good' : 'warn'} dot>${status.ready ? 'Claude connected' : over ? 'Budget used up' : 'Claude not connected'}<//>
          <${Badge} dot>${plural(answersOn, 'answer')} switched on<//>
          ${status.budget_cents > 0 && html`<${Badge}>${cost(status.spent_cents)} of ${money(status.budget_cents)} used this month<//>`}
        <//>
        ${!connected && html`<p class="ai-small">${canKey
          ? html`Add your Anthropic key on <${Link} class="ai-link" href="/settings/connections/ai">Settings, Connections, Claude<//>.`
          : 'An owner or admin needs to connect Claude first.'}</p>`}
        ${over && html`<p class="ai-small">The assistant is paused until next month. ${canKey ? html`<${Link} class="ai-link" href="/settings/connections/ai">Raise the budget<//>` : 'An owner or admin can raise the budget.'}</p>`}
      </div>
      <div class="ai-switch__toggle">
        <${Toggle} checked=${on} disabled=${!canEdit || busy || (!on && (!status.ready || answersOn === 0))} onChange=${flip}
          label="Reply to DMs" hint=${!canEdit ? 'Only people who manage automations can change this.' : !on && answersOn === 0 ? 'Add an answer first.' : 'Approved answers only'} />
      </div>
    </div>
  <//>`;
}

// ---------------------------------------------------------------------------------------------------------------
// Approved answers.

function AnswerList({ canEdit, onOpen, onNew }) {
  const session = useSession();
  const [q, setQ] = useState('');
  const [tag, setTag] = useState('');
  const [state, setState] = useState('all');
  const params = { q: q || undefined, tag: tag || undefined, state: state === 'all' ? undefined : state };
  const { data, loading } = useApi('/api/ai/answers', { params, live: ['ai.answer.*', 'ai.answers.*'] });
  const toggle = async (a, on) => {
    try {
      await api.patch(`/api/ai/answers/${a.id}`, { enabled: on });
      toast(on ? 'Switched on' : 'Switched off');
    } catch { /* toast */ }
  };
  const filtered = q || tag || state !== 'all';
  return html`<div class="ai-stack">
    <div class="ai-filters">
      <${SearchInput} value=${q} onInput=${setQ} placeholder="Search answers" />
      <${Segmented} size="sm" value=${state} onChange=${setState} options=${[
        { value: 'all', label: 'All' }, { value: 'on', label: 'On' }, { value: 'off', label: 'Off' },
      ]} />
    </div>
    ${data && data.tags && data.tags.length > 0 && html`<div class="ai-chips">
      ${data.tags.slice(0, 16).map((t) => html`<${Chip} key=${t.tag} selected=${tag === t.tag} count=${t.n}
        onClick=${() => setTag(tag === t.tag ? '' : t.tag)}>${t.tag}<//>`)}
    </div>`}
    ${!data ? html`<${Skeleton} h=${72} /><${Skeleton} h=${72} /><${Skeleton} h=${72} />`
      : data.items.length === 0 ? (filtered
        ? html`<${EmptyState} icon="search" title="No answers match" action=${html`<${Button} onClick=${() => { setQ(''); setTag(''); setState('all'); }}>Clear filters<//>`}>Try other words or another tag.<//>`
        : html`<${EmptyState} icon="message-circle" title="No approved answers yet"
            action=${canEdit && html`<${Button} variant="primary" icon="plus" onClick=${onNew}>Write the first answer<//>`}>
            Start with what supporters ask most: where the office is, how to get a yard sign, how to volunteer, where ${(session.campaign && session.campaign.candidate_first_name) || 'the candidate'} stands on the big issues.<//>`)
      : html`<${List} inset>
        ${data.items.map((a) => html`<li key=${a.id} class="hq-list__item">
          <div class="hq-row ai-item">
            <div class="ai-item__main">
              <button type="button" class="ai-titlebtn" onClick=${() => onOpen(a)}>${a.title}</button>
              <span class="ai-clamp ai-muted">${a.body}</span>
              <span class="ai-meta">${tagsOf(a).map((t) => html`<${Tag} key=${t}>${t}<//>`)}
                <span>${a.uses ? `Used ${plural(a.uses, 'time')}` : 'Not used yet'}</span>
                <span title=${dateTime(a.updated_at)}>Changed ${relTime(a.updated_at)}</span></span>
            </div>
            <span class="ai-rowtoggle">
              ${canEdit ? html`<${Toggle} checked=${!!a.enabled} onChange=${(on) => toggle(a, on)} aria-label=${`Use this answer: ${a.title}`} />`
                : html`<${Badge} tone=${a.enabled ? 'good' : undefined}>${a.enabled ? 'On' : 'Off'}<//>`}
            </span>
          </div>
        </li>`)}
      <//>`}
    ${loading && data && html`<span class="ai-small" aria-live="polite">Updating</span>`}
  </div>`;
}

function Editor(props) {
  // A fresh form for each thing opened, so its fields start from that answer.
  const seen = useRef({ v: null, k: 0 });
  if (props.value !== seen.current.v) seen.current = { v: props.value, k: seen.current.k + 1 };
  if (!props.value) return null;
  return html`<${EditorForm} key=${seen.current.k} ...${props} />`;
}

function EditorForm({ value, canEdit, canAsk, onClose, onSaved }) {
  const [title, setTitle] = useState(value.title || '');
  const [body, setBody] = useState(value.body || '');
  const [tags, setTags] = useState(tagsOf(value).join(', '));
  const [enabled, setEnabled] = useState(value.enabled === undefined ? true : !!value.enabled);
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const isNew = !value.id;
  const readOnly = !canEdit;
  const save = async () => {
    setBusy('save'); setErr('');
    const payload = { title, body, tags: tags.split(',').map((t) => t.trim()).filter(Boolean), enabled };
    try {
      if (isNew) await api.post('/api/ai/answers', { ...payload, gap_id: value.gap_id }, { quiet: true });
      else await api.patch(`/api/ai/answers/${value.id}`, payload, { quiet: true });
      toast(isNew ? 'Answer added' : 'Answer saved', { tone: 'good' });
      onSaved();
    } catch (e) { setErr(e.message); setBusy(''); }
  };
  const remove = async () => {
    const ok = await confirm({ title: 'Delete this answer?', body: 'The assistant stops using it straight away. This cannot be undone.', confirmLabel: 'Delete', danger: true });
    if (!ok) return;
    setBusy('del');
    try { await api.del(`/api/ai/answers/${value.id}`); toast('Answer deleted'); onSaved(); } catch { setBusy(''); }
  };
  const draft = async () => {
    setBusy('draft'); setErr('');
    try {
      const r = await api.post('/api/ai/draft', { kind: 'answer', prompt: body, context: value.gap_id ? { gap_id: value.gap_id } : { question: title } }, { quiet: true });
      setBody(r.text);
      toast('Claude wrote a draft. Check every fact and fill anything in [brackets] before you save.');
    } catch (e) { setErr(e.message); }
    setBusy('');
  };
  return html`<${Sheet} open=${!!value} onClose=${onClose} size="md"
    title=${readOnly ? 'Approved answer' : isNew ? (value.gap_id ? 'Write an answer' : 'New answer') : 'Edit answer'}
    subtitle=${value.gap_id ? (value.contact ? `${value.contact} asked this and the assistant had no answer.` : 'A supporter asked this and the assistant had no answer.') : 'The assistant uses these words as they are.'}
    footer=${readOnly ? html`<${Button} onClick=${onClose}>Close<//>` : html`<div class="ai-sheetfoot">
      ${!isNew && html`<${Button} variant="danger" icon="trash-2" loading=${busy === 'del'} onClick=${remove}>Delete<//>`}
      <span class="ai-grow"></span>
      <${Button} variant="ghost" onClick=${onClose}>Cancel<//>
      <${Button} variant="primary" loading=${busy === 'save'} disabled=${!title.trim() || !body.trim()} onClick=${save}>${isNew ? 'Add answer' : 'Save'}<//>
    </div>`}>
    <div class="ai-stack">
      <${Field} label="The question" hint="How a supporter might ask it.">
        <${Input} value=${title} onInput=${setTitle} disabled=${readOnly} placeholder="Where is the campaign office?" />
      <//>
      <${Field} label="The approved answer" hint=${`${body.length} of 2,000 characters. Only facts written here can be used, so include addresses, times and links.`}>
        <${Textarea} value=${body} onInput=${setBody} rows=${6} autosize maxLength=${2000} disabled=${readOnly}
          placeholder="The office at 12 Main Street is open weekdays from 10 a.m. to 6 p.m." />
      <//>
      ${!readOnly && canAsk && html`<div><${Button} size="sm" icon="square-pen" loading=${busy === 'draft'} disabled=${!title.trim()} onClick=${draft}>
        ${body.trim() ? 'Have Claude tidy these notes' : 'Have Claude draft it'}<//></div>`}
      <${Field} label="Tags" optional hint="Separate with commas, for example office, volunteer.">
        <${Input} value=${tags} onInput=${setTags} disabled=${readOnly} placeholder="office, volunteer" />
      <//>
      <${Toggle} checked=${enabled} onChange=${setEnabled} disabled=${readOnly} label="Use this answer" hint="Off keeps it here without the assistant using it." />
      ${err && html`<${Callout} tone="bad" icon="circle-alert">${err}<//>`}
    </div>
  <//>`;
}

// ---------------------------------------------------------------------------------------------------------------
// Questions nobody had an answer for.

function GapList({ canEdit, onWrite }) {
  const [which, setWhich] = useState('open');
  const { data } = useApi('/api/ai/gaps', { params: { status: which }, live: ['ai.gap.*', 'ai.answer.*'] });
  const dismiss = async (g) => {
    try { await api.post(`/api/ai/gaps/${g.id}/dismiss`); toast('Set aside'); } catch { /* toast */ }
  };
  return html`<div class="ai-stack">
    <div class="ai-filters">
      <p class="ai-small ai-grow">When the assistant has no approved answer it tells the person a teammate will reply, and the question lands here.</p>
      <${Segmented} size="sm" value=${which} onChange=${setWhich} options=${[{ value: 'open', label: 'Waiting' }, { value: 'resolved', label: 'Done' }]} />
    </div>
    ${!data ? html`<${Skeleton} h=${64} /><${Skeleton} h=${64} />`
      : data.items.length === 0 ? html`<${EmptyState} icon="check" title=${which === 'open' ? 'Nothing waiting' : 'Nothing here yet'}>
          ${which === 'open' ? 'Every question supporters asked had an approved answer.' : 'Questions you answer or set aside show up here.'}<//>`
      : html`<${List} inset>
        ${data.items.map((g) => html`<li key=${g.id} class="hq-list__item">
          <div class="hq-row ai-item ai-gap">
            <div class="ai-item__main">
              <span class="ai-gap__q">${g.question}</span>
              <span class="ai-meta">
                ${g.contact_id ? html`<${Link} class="ai-link" href=${`/inbox/${g.contact_id}`}>${g.contact_name || 'Open the conversation'}<//>` : html`<span>Asked in a test</span>`}
                <span title=${dateTime(g.at)}>${relTime(g.at)}</span>
                ${g.resolved_at && html`<span>${g.article_title ? `Answered: ${g.article_title}` : 'Set aside'}</span>`}</span>
            </div>
            ${which === 'open' && canEdit && html`<span class="ai-rowbtns">
              <${Button} size="sm" variant="primary" icon="pencil" onClick=${() => onWrite(g)}>Write an answer<//>
              <${Button} size="sm" variant="ghost" onClick=${() => dismiss(g)}>Set aside<//></span>`}
          </div>
        </li>`)}
      <//>`}
  </div>`;
}

// ---------------------------------------------------------------------------------------------------------------
// Ask as a supporter.

const OUTCOME = {
  answered: { tone: 'good', label: 'Answered from approved answers' },
  handoff: { tone: 'warn', label: 'Handed to the team' },
  bot: { tone: 'info', label: 'Fixed reply' },
};

function TryIt({ ready, onOpen }) {
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState(null);
  const ask = async () => {
    if (!q.trim()) return;
    setBusy(true);
    try { const r = await api.post('/api/ai/ask', { question: q }); setRes({ ...r, question: q }); } catch { /* toast */ }
    setBusy(false);
  };
  const o = res && OUTCOME[res.outcome];
  return html`<${Card} icon="message-circle" title="Ask as a supporter" subtitle="See exactly what the assistant would reply. Nothing is sent.">
    <div class="ai-stack">
      <${Textarea} value=${q} onInput=${setQ} rows=${2} autosize maxLength=${1000} placeholder="When is the office open?" aria-label="A question a supporter might ask" />
      <div class="ai-row">
        <${Button} variant="primary" icon="send" loading=${busy} disabled=${!q.trim() || !ready} onClick=${ask}>Ask<//>
        ${!ready && html`<span class="ai-small"><${Link} class="ai-link" href="/settings/connections/ai">Connect Claude<//> to try it.</span>`}
      </div>
      ${res && html`<div class="ai-chat" aria-live="polite">
        <${ChatBubble} side="in" text=${res.question} />
        <${ChatBubble} side="out" text=${res.text} by="ai" />
        <${Badge} tone=${o.tone} dot>${o.label}<//>
        ${res.reason && html`<p class="ai-small">Why: ${res.reason}</p>`}
        ${res.used && res.used.length > 0 && html`<div class="ai-used"><span class="ai-small">Answers used</span>
          ${res.used.map((u) => html`<button key=${u.id} class="ai-usedlink" onClick=${() => onOpen(u.id)}>${u.title}</button>`)}</div>`}
      </div>`}
    </div>
  <//>`;
}

// ---------------------------------------------------------------------------------------------------------------
// The weekly summary.

function Summary() {
  const { data, reload } = useApi('/api/ai/summary', { live: ['ai.summary.*'] });
  const [busy, setBusy] = useState(false);
  const make = async () => {
    setBusy(true);
    try { await api.post('/api/ai/summary'); toast('Summary written'); reload(); } catch { /* toast */ }
    setBusy(false);
  };
  const s = data && data.summary;
  const btn = html`<div><${Button} size="sm" icon="refresh-cw" loading=${busy} onClick=${make}>${s ? 'Write it again' : 'Write it now'}<//></div>`;
  return html`<${Card} icon="file-text" title="Weekly summary" subtitle="For the candidate, every Monday.">
    ${!data ? html`<${Skeleton} lines=${4} />`
      : !s ? html`<div class="ai-stack"><p class="ai-small">No summary yet. The first one arrives on Monday, or write one now.</p>${btn}</div>`
      : html`<div class="ai-stack">
          <p class="ai-summary">${s.text}</p>
          <p class="ai-small">${dateLong(s.from)} to ${dateLong(s.to)}. Only numbers the app counted itself${s.written_by === 'claude' ? ', worded by Claude and checked against them.' : '. Claude was not used.'}</p>
          ${btn}
        </div>`}
  <//>`;
}
