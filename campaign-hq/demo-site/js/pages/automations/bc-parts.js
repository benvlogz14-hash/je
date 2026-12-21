// Pieces shared by the Broadcasts, Sequences and Growth tools pages: the message editor with its phone preview,
// the audience rules editor with the live "who gets it" preview, and plain names for statuses and reasons.

import { html, useEffect, useState } from '../../lib/html.js';
import { api, useApi } from '../../lib/api.js';
import { useSession } from '../../lib/store.js';
import { num, plural, money } from '../../lib/format.js';
import {
  Button, Chip, ChatBubble, Field, IconButton, Input, PhoneFrame, Segmented, Select, Skeleton, Textarea, Avatar, Callout,
} from '../../ui/index.js';

export const DONATE = '{{donate}}';

export const STATUS = {
  draft: { label: 'Draft', tone: 'slate' },
  needs_approval: { label: 'Waiting for a yes', tone: 'butter' },
  scheduled: { label: 'Scheduled', tone: 'sky' },
  sending: { label: 'Sending', tone: 'lavender' },
  sent: { label: 'Sent', tone: 'mint' },
  cancelled: { label: 'Stopped', tone: 'rose' },
  failed: { label: 'Did not send', tone: 'rose' },
  live: { label: 'On', tone: 'mint' },
  paused: { label: 'Paused', tone: 'butter' },
  archived: { label: 'Archived', tone: 'slate' },
};
export const statusOf = (s) => STATUS[s] || { label: s || 'Unknown', tone: 'slate' };

export const REASON_GROUPS = {
  opted_out: 'Opted out',
  outside_window: 'Outside the 24 hour window',
  blocked: 'Blocked us',
  paused: 'Automation paused for them',
};

/** The sample person used to fill {{first_name}} in previews. */
export function fillSample(text, campaign) {
  const cand = (campaign && (campaign.candidate_name || campaign.name)) || 'the candidate';
  return String(text || '')
    .replaceAll('{{first_name}}', 'Sam')
    .replaceAll('{{name}}', 'Sam Rivera')
    .replaceAll('{{username}}', 'sam.rivera')
    .replaceAll('{{candidate}}', cand)
    .replaceAll('{{campaign}}', (campaign && campaign.name) || cand);
}

// ---- the message editor ----

/** An empty text message. */
export const emptyContent = () => ({ type: 'text', text: '', buttons: [] });

/** Turns stored content into the editor's shape (text and up to 3 buttons). */
export function toEditor(c) {
  if (!c || c.type !== 'text') return { text: (c && (c.caption || (c.card && c.card.title))) || '', buttons: [] };
  return {
    text: c.text || '',
    buttons: (c.buttons || []).filter((b) => b.type === 'url').map((b) => ({ kind: b.url === DONATE ? 'donate' : 'link', title: b.title || '', url: b.url === DONATE ? '' : b.url || '' })),
  };
}

/** The editor's shape back to `Content` (`{{donate}}` makes a tracked donate link for each person). */
export function fromEditor(e) {
  return {
    type: 'text',
    text: e.text,
    quick_replies: [],
    buttons: e.buttons.filter((b) => b.title.trim()).map((b) => ({ type: 'url', title: b.title.trim(), url: b.kind === 'donate' ? DONATE : b.url.trim() })),
  };
}

export function contentProblem(e) {
  if (!e.text.trim()) return 'Write the message.';
  if (e.text.length > 1000) return 'Keep the message under 1,000 characters.';
  for (const b of e.buttons) {
    if (!b.title.trim()) return 'Give each button a label, or remove it.';
    if (b.title.trim().length > 20) return 'Keep button labels to 20 characters.';
    if (b.kind === 'link' && !/^https?:\/\//.test(b.url.trim())) return 'A link button needs a full web address, starting with https://.';
  }
  return null;
}

const MERGE = [
  { tag: '{{first_name}}', label: 'First name' },
  { tag: '{{candidate}}', label: 'Candidate' },
];

/** Text plus up to 3 buttons. `value` is the editor shape (see `toEditor`). */
export function MessageEditor({ value, onChange, maxButtons = 3, label = 'Message', hint }) {
  const set = (patch) => onChange({ ...value, ...patch });
  const setBtn = (i, patch) => set({ buttons: value.buttons.map((b, j) => (j === i ? { ...b, ...patch } : b)) });
  return html`<div class="bc-msg">
    <${Field} label=${label} hint=${hint || 'Write it the way you would text a supporter. {{first_name}} becomes their first name.'}>
      <${Textarea} value=${value.text} onInput=${(v) => set({ text: v })} rows=${5} autosize maxLength=${1000} placeholder="Hi {{first_name}}, ..." />
    <//>
    <div class="bc-merge" role="group" aria-label="Add a name to the message">
      ${MERGE.map((m) => html`<${Chip} key=${m.tag} icon="plus" onClick=${() => set({ text: `${value.text}${value.text && !value.text.endsWith(' ') ? ' ' : ''}${m.tag}` })}>${m.label}<//>`)}
    </div>
    <div class="bc-btns">
      ${value.buttons.map((b, i) => html`<div class="bc-btnrow" key=${i}>
        <${Select} value=${b.kind} onChange=${(v) => setBtn(i, { kind: v })} aria-label="Button kind"
          options=${[{ value: 'donate', label: 'Donate button' }, { value: 'link', label: 'Link button' }]} />
        <${Input} value=${b.title} onInput=${(v) => setBtn(i, { title: v })} placeholder=${b.kind === 'donate' ? 'Chip in' : 'Read more'} maxLength=${20} aria-label="Button label" />
        ${b.kind === 'link'
          ? html`<${Input} value=${b.url} onInput=${(v) => setBtn(i, { url: v })} placeholder="https://" aria-label="Web address" />`
          : html`<span class="bc-muted bc-btnhint">Opens your ActBlue page, tracked per person</span>`}
        <${IconButton} icon="x" label="Remove this button" onClick=${() => set({ buttons: value.buttons.filter((_, j) => j !== i) })} />
      </div>`)}
      ${value.buttons.length < maxButtons && html`<div class="bc-addbtns">
        <${Button} size="sm" variant="ghost" icon="plus" onClick=${() => set({ buttons: [...value.buttons, { kind: 'donate', title: 'Chip in', url: '' }] })}>Donate button<//>
        <${Button} size="sm" variant="ghost" icon="link" onClick=${() => set({ buttons: [...value.buttons, { kind: 'link', title: '', url: '' }] })}>Link button<//>
      </div>`}
    </div>
  </div>`;
}

/** The message as the person will see it, on a phone. */
export function MessagePreview({ value, app = 'instagram', title, incoming, by = 'broadcast' }) {
  const session = useSession();
  const camp = session.campaign || {};
  const text = fillSample(value && value.text, camp);
  return html`<${PhoneFrame} app=${app} title=${title || camp.name || 'Your campaign'} subtitle="Preview with a sample supporter">
    ${incoming && html`<${ChatBubble} side="in" text=${incoming} />`}
    ${text ? html`<${ChatBubble} side="out" by=${by} text=${text}
        buttons=${(value.buttons || []).filter((b) => b.title).map((b) => ({ title: b.title }))} />`
      : html`<p class="bc-muted bc-phone-empty">Your message shows here as you write it.</p>`}
  <//>`;
}

// ---- audience rules ----

const SOURCES = [
  ['dm', 'Messaged us first'], ['comment', 'Comment on a post'], ['keyword', 'Keyword'], ['ref', 'Link or QR code'],
  ['story', 'Story reply'], ['import', 'Imported'],
];

const RFIELDS = [
  { value: 'tag', label: 'Tag', ops: [['has', 'has'], ['has_not', 'does not have']], kind: 'tag' },
  { value: 'is_follower', label: 'Follows us', ops: [['is', 'is']], kind: 'bool' },
  { value: 'is_donor', label: 'Has given', ops: [['is', 'is']], kind: 'bool', donors: true },
  { value: 'has_email', label: 'Has an email', ops: [['is', 'is']], kind: 'bool' },
  { value: 'source', label: 'Came from', ops: [['is', 'is'], ['is_not', 'is not']], kind: 'source' },
  { value: 'zip', label: 'ZIP code', ops: [['is', 'is'], ['contains', 'starts with or contains']], kind: 'text' },
  { value: 'last_inbound_days', label: 'Days since they last wrote', ops: [['lt', 'is under'], ['gt', 'is over']], kind: 'num' },
  { value: 'first_seen_days', label: 'Days since we met them', ops: [['lt', 'is under'], ['gt', 'is over']], kind: 'num' },
  { value: 'donated_cents', label: 'Total given (dollars)', ops: [['gte', 'is at least'], ['lt', 'is under']], kind: 'money', donors: true },
];

function RuleRow({ rule, onChange, onRemove, tags, donors }) {
  const defs = RFIELDS.filter((f) => donors || !f.donors);
  const def = defs.find((f) => f.value === rule.field) || defs[0];
  const v = rule.value;
  let input;
  if (def.kind === 'bool') input = html`<${Select} value=${v === false ? 'no' : 'yes'} onChange=${(x) => onChange({ ...rule, value: x === 'yes' })} options=${[{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }]} aria-label="Yes or no" />`;
  else if (def.kind === 'tag') {
    input = tags.length
      ? html`<${Select} value=${v || ''} placeholder="Pick a tag" onChange=${(x) => onChange({ ...rule, value: x })} options=${tags.map((t) => ({ value: t.name, label: t.name }))} aria-label="Tag" />`
      : html`<${Input} value=${v || ''} onInput=${(x) => onChange({ ...rule, value: x })} placeholder="Tag name" aria-label="Tag" />`;
  } else if (def.kind === 'source') input = html`<${Select} value=${v || 'dm'} onChange=${(x) => onChange({ ...rule, value: x })} options=${SOURCES.map(([value, label]) => ({ value, label }))} aria-label="Where they came from" />`;
  else if (def.kind === 'money') input = html`<${Input} type="number" value=${v ? v / 100 : ''} onInput=${(x) => onChange({ ...rule, value: Math.round(Number(x || 0) * 100) })} prefix="$" aria-label="Dollars" />`;
  else input = html`<${Input} type=${def.kind === 'num' ? 'number' : 'text'} value=${v ?? ''} onInput=${(x) => onChange({ ...rule, value: def.kind === 'num' ? Number(x) : x })} aria-label="Value" />`;
  return html`<div class="bc-rule">
    <${Select} value=${def.value} aria-label="What to check" options=${defs.map((f) => ({ value: f.value, label: f.label }))}
      onChange=${(x) => { const d = defs.find((f) => f.value === x); onChange({ field: x, op: d.ops[0][0], value: d.kind === 'bool' ? true : d.kind === 'source' ? 'dm' : '' }); }} />
    <${Select} value=${rule.op} onChange=${(x) => onChange({ ...rule, op: x })} options=${def.ops.map(([value, label]) => ({ value, label }))} aria-label="How" />
    ${input}
    <${IconButton} icon="x" label="Remove this rule" onClick=${onRemove} />
  </div>`;
}

/** Rules that are filled in enough to send to the server. */
export const readyRules = (rs) => ({ mode: rs.mode || 'all', rules: (rs.rules || []).filter((r) => !((r.field === 'tag' || r.field === 'zip') && !r.value)) });

/** The audience editor: everyone, or people who match all / any of the rules. */
export function AudienceEditor({ value, onChange }) {
  const session = useSession();
  const tags = useApi('/api/inbox/tags', { quiet: true });
  const rules = value.rules || [];
  const everyone = rules.length === 0;
  const upd = (i, r) => onChange({ ...value, rules: rules.map((x, j) => (j === i ? r : x)) });
  return html`<div class="bc-aud">
    <${Segmented} value=${everyone ? 'all' : 'some'} label="Who gets it" onChange=${(x) => onChange(x === 'all' ? { mode: 'all', rules: [] } : { mode: 'all', rules: [{ field: 'tag', op: 'has', value: '' }] })}
      options=${[{ value: 'all', label: 'Everyone' }, { value: 'some', label: 'Only some people' }]} />
    ${!everyone && html`<div class="bc-rules">
      <div class="bc-rules__mode"><span>People who match</span>
        <${Segmented} size="sm" value=${value.mode || 'all'} onChange=${(x) => onChange({ ...value, mode: x })} label="Match"
          options=${[{ value: 'all', label: 'all of these' }, { value: 'any', label: 'any of these' }]} /></div>
      ${rules.map((r, i) => html`<${RuleRow} key=${i} rule=${r} onChange=${(x) => upd(i, x)} onRemove=${() => onChange({ ...value, rules: rules.filter((_, j) => j !== i) })}
        tags=${(tags.data && tags.data.items) || []} donors=${session.can('view_donors')} />`)}
      <${Button} size="sm" variant="ghost" icon="plus" disabled=${rules.length >= 30} onClick=${() => onChange({ ...value, rules: [...rules, { field: 'tag', op: 'has', value: '' }] })}>Add a rule<//>
    </div>`}
  </div>`;
}

/** Who gets it and who cannot (and why), counted live by the server. */
export function useAudiencePreview(rules, channelId, on = true) {
  const [st, setSt] = useState(null);
  const key = JSON.stringify([rules, channelId]);
  useEffect(() => {
    if (!on) return undefined;
    setSt((s) => (s ? { ...s, busy: true } : { busy: true }));
    const t = setTimeout(() => {
      api.post('/api/broadcasts/audience/preview', { audience: rules, channel_id: channelId || null, limit: 6 }, { quiet: true })
        .then((d) => setSt({ data: d }), (e) => setSt({ error: e.message || 'These rules could not be counted.' }));
    }, 300);
    return () => clearTimeout(t);
  }, [key, on]);
  return st;
}

export function AudiencePreview({ preview }) {
  if (!preview || (!preview.data && !preview.error)) return html`<div class="bc-prev"><${Skeleton} lines=${3} /></div>`;
  if (preview.error) return html`<${Callout} tone="warn" icon="circle-alert" title="These rules could not be counted">${preview.error}<//>`;
  const d = preview.data;
  const blocked = Object.entries(d.cannot || {}).filter(([, n]) => n > 0);
  return html`<div class=${`bc-prev${preview.busy ? ' is-busy' : ''}`} aria-live="polite">
    <div class="bc-prev__top">
      <div><strong class="bc-big">${num(d.can_message_now)}</strong><span>${d.can_message_now === 1 ? 'person gets it' : 'people get it'}</span></div>
      <div><strong class="bc-big bc-big--soft">${num(d.total - d.can_message_now)}</strong><span>cannot be messaged</span></div>
    </div>
    <p class="bc-muted">${d.description}. ${plural(d.total, 'person', 'people')} match in all.</p>
    ${blocked.length > 0 && html`<ul class="bc-why">${blocked.map(([k, n]) => html`<li key=${k}><span>${REASON_GROUPS[k] || k}</span><strong>${num(n)}</strong></li>`)}</ul>`}
    ${d.sample_can && d.sample_can.length > 0 && html`<div class="bc-people"><span class="bc-label">Some who get it</span>
      ${d.sample_can.map((p) => html`<span class="bc-person" key=${p.id}><${Avatar} name=${p.name} src=${p.avatar_url} size=${24} />${p.name}</span>`)}</div>`}
    ${d.sample_cannot && d.sample_cannot.length > 0 && html`<div class="bc-people"><span class="bc-label">Some who cannot, and why</span>
      ${d.sample_cannot.map((p) => html`<span class="bc-person bc-person--no" key=${p.id} title=${p.reason}><${Avatar} name=${p.name} src=${p.avatar_url} size=${24} /><span>${p.name}<small>${p.reason}</small></span></span>`)}</div>`}
    <p class="bc-note">Meta only lets you message people who wrote to you in the last 24 hours. Everyone else is skipped and counted, never sent.</p>
  </div>`;
}

/** The connected accounts, for pickers. */
export function useChannels() {
  const r = useApi('/api/growth/channels', { quiet: true });
  return (r.data && r.data.items) || [];
}

export const channelOptions = (list, any = 'Every account') => [
  ...(any ? [{ value: '', label: any }] : []),
  ...list.map((c) => ({ value: c.id, label: `${c.name} (${c.platform === 'messenger' ? 'Facebook' : 'Instagram'})` })),
];

/** Money, but only for people who may see it. */
export function moneyIf(session, cents) {
  return session.can('view_money') ? money(cents || 0) : null;
}

/** A local date and time string ("YYYY-MM-DDTHH:MM") to a UTC ISO time. */
export function localToIso(date, time) {
  if (!date || !time) return null;
  const d = new Date(`${date}T${time}:00`);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().replace(/\.\d{3}Z$/, 'Z');
}
