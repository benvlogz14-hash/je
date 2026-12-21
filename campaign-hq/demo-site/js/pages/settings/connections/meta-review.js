// The two cards at the bottom of the Meta card (Settings, Connections, Instagram and Facebook):
//
// * GettingApproved: the steps to Meta's App Review, each marked done when Campaign HQ can tell (from
//   /api/channels/meta/review) or ticked by hand, the legal pages' contact details (/api/channels/legal), the exact
//   addresses to paste into Meta's dashboard, the app icon, and every text for the submission with a Copy button.
// * DataRequests: delete one person's messages and details when they ask (/api/channels/data-requests), with the
//   confirmation code to give them, and the list of past requests (including the ones Meta sent).
//
// Owners and admins only (manage_connections; the legal details and data requests need manage_settings).

import { html, useState, useEffect } from '../../../lib/html.js';
import {
  Card, Button, Badge, Callout, Field, Input, Textarea, CopyButton, Checkbox, Progress, SearchInput, EmptyState, Skeleton, Icon,
  toast, confirm,
} from '../../../ui/index.js';
import { api, useApi } from '../../../lib/api.js';
import { useSession } from '../../../lib/store.js';
import { useCss } from '../../../lib/css.js';
import { relTime, dateTime } from '../../../lib/format.js';

function Copyable({ label, value, hint }) {
  return html`<div class="chn-copy">
    <div class="chn-copy__text">
      <span class="chn-copy__label">${label}</span>
      <code class="chn-code">${value}</code>
      ${hint && html`<span class="chn-small">${hint}</span>`}
    </div>
    <${CopyButton} text=${value} />
  </div>`;
}

function Step({ step, onTick, busy }) {
  const icon = step.done ? 'circle-check' : 'circle';
  return html`<li class=${`mar-step${step.done ? ' is-done' : ''}`}>
    ${step.auto
      ? html`<span class="mar-step__mark" aria-hidden="true"><${Icon} name=${icon} size=${22} /></span>`
      : html`<span class="mar-step__mark"><${Checkbox} checked=${step.done} disabled=${busy} onChange=${(v) => onTick(step.key, v)}
          aria-label=${`${step.title}: ${step.done ? 'done' : 'not done'}`} /></span>`}
    <div class="mar-step__text">
      <strong>${step.title}</strong>
      <span>${step.detail}</span>
    </div>
    <span class="mar-step__state">
      ${step.auto
        ? html`<${Badge} tone=${step.done ? 'good' : undefined} dot>${step.done ? 'Done' : 'Not yet'}<//>`
        : html`<${Badge} tone=${step.done ? 'good' : undefined}>${step.done ? 'Ticked' : 'Tick when done'}<//>`}
    </span>
  </li>`;
}

function LegalForm({ canEdit }) {
  const legal = useApi(canEdit ? '/api/channels/legal' : null, { live: ['settings.changed'], skip: !canEdit });
  const [email, setEmail] = useState('');
  const [address, setAddress] = useState('');
  const [busy, setBusy] = useState(false);
  const d = legal.data;
  useEffect(() => {
    if (d) { setEmail(d.contact_email || ''); setAddress(d.mailing_address || ''); }
  }, [d && d.updated_at]);
  if (!canEdit) return html`<p class="chn-small">Only an owner or admin can change the legal pages.</p>`;
  if (!d) return html`<${Skeleton} h=${160} />`;
  const save = async () => {
    setBusy(true);
    try {
      await api.post('/api/channels/legal', { contact_email: email, mailing_address: address });
      toast('Saved. The legal pages show the new details now.', { tone: 'good' });
      legal.reload();
    } catch { /* the error was shown */ } finally { setBusy(false); }
  };
  const changed = email !== (d.contact_email || '') || address !== (d.mailing_address || '');
  return html`<div class="chn-stack">
    <${Callout} tone="warn" icon="scale" title="Have your lawyer review this">
      These pages are a plain-English starting point written from what Campaign HQ really stores. They are not legal advice. Ask the campaign's lawyer or compliance person to read all three before you send them to Meta.
    <//>
    <p class="chn-small">The pages use the committee name from Settings, Campaign (${d.committee}) and these two details.</p>
    <div class="mar-legal">
      <${Field} label="Contact email" hint="Where people can write to ask about or delete their data.">
        <${Input} type="email" value=${email} onInput=${setEmail} placeholder="info@janedoeforsenate.org" />
      <//>
      <${Field} label="Mailing address" hint="The committee's postal address, as on your filings.">
        <${Textarea} value=${address} onInput=${setAddress} rows=${3} maxLength=${300} />
      <//>
    </div>
    <div class="mar-row">
      <${Button} variant="primary" onClick=${save} loading=${busy} disabled=${!changed}>Save details<//>
      <a class="chn-link" href="/legal/privacy" target="_blank" rel="noopener">Privacy policy <${Icon} name="external-link" size=${14} /></a>
      <a class="chn-link" href="/legal/terms" target="_blank" rel="noopener">Terms <${Icon} name="external-link" size=${14} /></a>
      <a class="chn-link" href="/legal/data-deletion" target="_blank" rel="noopener">Deleting your data <${Icon} name="external-link" size=${14} /></a>
    </div>
  </div>`;
}

function TextSection({ section }) {
  return html`<details class="mar-texts">
    <summary><span>${section.title}</span><span class="chn-small">${section.items.length === 1 ? '1 text' : `${section.items.length} texts`}</span></summary>
    <div class="mar-texts__list">
      ${section.items.map((t) => html`<div class="mar-text" key=${t.id}>
        <div class="mar-text__top"><span class="chn-copy__label">${t.label}</span><${CopyButton} text=${t.text} /></div>
        <p class="mar-text__body">${t.text}</p>
      </div>`)}
    </div>
  </details>`;
}

export function GettingApproved() {
  useCss('/css/pages/meta-review.css');
  const session = useSession();
  const canSettings = session.can('manage_settings');
  const review = useApi('/api/channels/meta/review', { live: ['settings.changed'] });
  const [busy, setBusy] = useState(false);
  const r = review.data;
  const onTick = async (key, done) => {
    setBusy(true);
    try { review.set(await api.post('/api/channels/meta/review/tick', { key, done })); } catch { /* shown */ } finally { setBusy(false); }
  };
  return html`<${Card} title="Getting approved by Meta" subtitle="Everything for Meta's App Review, so you can copy and paste. You do the clicks in Meta; nothing is sent from here."
    icon="badge-check" iconTone="slate">
    ${!r ? html`<${Skeleton} h=${320} />` : html`<div class="chn-stack">
      <${Progress} value=${r.done} max=${r.total} label=${`${r.done} of ${r.total} steps done`} tone="good" />
      <p class="chn-small">Steps with a circle are checked by Campaign HQ itself. Tick the others when you have done them in Meta. The full guide, with Meta's screen names, is in the Campaign HQ folder at docs/meta-app-review/README.md.</p>
      <ol class="mar-steps" aria-label="Steps to approval">
        ${r.steps.map((s) => html`<${Step} key=${s.key} step=${s} onTick=${onTick} busy=${busy} />`)}
      </ol>

      <h3 class="mar-h">Your legal pages</h3>
      <${LegalForm} canEdit=${canSettings} />

      <h3 class="mar-h">Addresses to paste into Meta</h3>
      ${!r.https && html`<${Callout} tone="warn" icon="globe" title="These need a public https address">Until Campaign HQ has one, these start with your computer's own address and Meta cannot use them.<//>`}
      <div class="chn-stack mar-tight">
        ${r.addresses.map((a) => html`<${Copyable} key=${a.id} label=${a.label} value=${a.value} hint=${a.where} />`)}
      </div>

      <h3 class="mar-h">App icon</h3>
      <div class="mar-icon">
        <img src=${r.icon_url} width="96" height="96" alt="The Campaign HQ app icon: a white speech bubble on a soft blue square" />
        <div class="chn-stack mar-tight">
          <p class="chn-small">Meta needs a 1024 by 1024 picture with no Meta logos. Upload it at App settings, Basic, App icon.</p>
          <a class="chn-link mar-dl" href=${r.icon_url} download="campaign-hq-app-icon-1024.png"><${Icon} name="download" size=${16} /> Download the icon (PNG)</a>
        </div>
      </div>

      <h3 class="mar-h">Texts for the submission</h3>
      <p class="chn-small">One description per permission, as Meta asks. Anything in [square brackets] is yours to fill in before pasting. Read each one first: it must match what your campaign really does.</p>
      <div class="mar-sections">${r.texts.map((s) => html`<${TextSection} key=${s.title} section=${s} />`)}</div>
    </div>`}
  <//>`;
}

function sourceText(r) {
  if (r.source === 'team') return r.requested_by ? `By ${r.requested_by}` : 'By the team';
  return 'Sent by Meta';
}

export function DataRequests() {
  useCss('/css/pages/meta-review.css');
  const session = useSession();
  const allowed = session.can('manage_settings');
  const [q, setQ] = useState('');
  const [term, setTerm] = useState('');
  const [done, setDone] = useState(null);
  const [busy, setBusy] = useState(null);
  useEffect(() => { const t = setTimeout(() => setTerm(q.trim()), 250); return () => clearTimeout(t); }, [q]);
  const data = useApi(allowed ? '/api/channels/data-requests' : null, { params: { q: term }, skip: !allowed, live: ['inbox.conversation.changed'] });
  if (!allowed) return null;
  const d = data.data;
  const erase = async (p) => {
    const ok = await confirm({
      title: `Delete everything about ${p.name}?`,
      body: `Their messages, comments, contact details, notes, tags and link taps go for good. Gift records stay, as election law requires. This cannot be undone.`,
      confirmLabel: 'Delete their data',
      danger: true,
    });
    if (!ok) return;
    setBusy(p.id);
    try {
      const res = await api.post('/api/channels/data-requests', { contact_id: p.id });
      setDone({ ...res, name: p.name });
      toast('Deleted. Give them the confirmation code.', { tone: 'good' });
      data.reload();
    } catch { /* shown */ } finally { setBusy(null); }
  };
  return html`<${Card} title="Data requests" subtitle="When someone asks you to delete their data, find them here and delete it. They get a code to check it was done."
    icon="user-x" iconTone="slate">
    <div class="chn-stack">
      ${done && html`<${Callout} tone="good" icon="circle-check" title=${`${done.name}'s data is deleted`}>
        <p class="mar-p">${done.summary} Send them this confirmation code and page so they can check:</p>
        <div class="chn-stack mar-tight">
          <${Copyable} label="Confirmation code" value=${done.code} />
          <${Copyable} label="Where they can check it" value=${done.status_url} />
        </div>
      <//>`}
      <${SearchInput} value=${q} onInput=${setQ} placeholder="Name, username or Meta ID" aria-label="Find a person" />
      ${term && !d ? html`<${Skeleton} h=${60} />`
        : term && d && d.people.length === 0 ? html`<p class="chn-small">Nobody matches "${term}". Check the spelling, or search for their username.</p>`
        : term && d ? html`<ul class="mar-people" aria-label="People found">
            ${d.people.map((p) => html`<li key=${p.id} class="mar-person">
              <div class="mar-person__text">
                <strong>${p.name}</strong>
                <span class="chn-small">${[p.username && `@${p.username}`, p.channel_name, `${p.messages} message${p.messages === 1 ? '' : 's'}`].filter(Boolean).join(' · ')}</span>
              </div>
              <${Button} variant="danger" size="sm" icon="trash-2" loading=${busy === p.id} onClick=${() => erase(p)}>Delete their data<//>
            </li>`)}
          </ul>`
        : null}
      <h3 class="mar-h">Past requests</h3>
      ${!d ? html`<${Skeleton} h=${60} />`
        : d.recent.length === 0 ? html`<${EmptyState} icon="shield-check" title="No requests yet">Requests you handle here, and the ones Meta sends when someone removes your app, are listed here.<//>`
        : html`<ul class="mar-people" aria-label="Past requests">
            ${d.recent.map((r) => html`<li key=${r.code} class="mar-person">
              <div class="mar-person__text">
                <strong><code class="chn-code">${r.code}</code> <${Badge} tone=${r.status === 'done' ? 'good' : undefined}>${r.status === 'done' ? 'Deleted' : 'Nothing to delete'}<//></strong>
                <span class="chn-small">${sourceText(r)} · <time datetime=${r.requested_at} title=${dateTime(r.requested_at)}>${relTime(r.requested_at)}</time> · ${r.summary}</span>
              </div>
              <${CopyButton} text=${r.status_url} label="Copy link" />
            </li>`)}
          </ul>`}
    </div>
  <//>`;
}
