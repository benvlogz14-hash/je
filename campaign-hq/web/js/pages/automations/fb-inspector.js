// The flow builder's inspector: one form per kind of step (text with merge tags and character counts, buttons and
// quick replies with their limits, pictures, cards, questions with a save-to field, rules, split weights, waits,
// actions, the assistant, the follow check, comment replies, handoff), plus "where it goes next" for every outlet
// (the phone list editor has no canvas, so this is how steps are joined there).

import { html, useEffect, useRef, useState } from '/js/lib/html.js';
import { api } from '/js/lib/api.js';
import {
  Button, IconButton, Field, Input, Select, Toggle, Segmented, Menu, Chip, MoneyInput, Slider, Callout, Icon, Tile, toast, prompt, cx,
} from '/js/ui/index.js';
import {
  typeInfo, outlets, nodeTitle, summary, VALIDATE, BUILTIN_FIELDS, ACTIONS, RULE_FIELDS, OPS, ruleKind, rulesWords, textLimit,
  MAX_BUTTONS, MAX_QUICK, BUTTON_TITLE_MAX, QUICK_TITLE_MAX, CARD_TITLE_MAX, shortId, DAY_SHORT, TYPES, secondsWords,
} from './fb-model.js';

// ---- small pieces ----

/** A textarea with a merge-tag picker that inserts at the cursor, and a character count against a limit. */
export function TagText({ value, onInput, limit, rows = 4, placeholder, tags, disabled, label }) {
  const ref = useRef(null);
  const len = String(value || '').length;
  const insert = (tag) => {
    const el = ref.current;
    const v = String(value || '');
    const s = el ? el.selectionStart : v.length;
    const e = el ? el.selectionEnd : v.length;
    const next = v.slice(0, s) + tag + v.slice(e);
    onInput(next);
    requestAnimationFrame(() => { if (el) { el.focus(); const p = s + tag.length; el.setSelectionRange(p, p); } });
  };
  const over = limit && len > limit;
  return html`<div class="fb-tagtext">
    <div class=${cx('hq-textarea', disabled && 'is-disabled', over && 'fb-over')}>
      <textarea ref=${ref} class="hq-textarea__el" rows=${rows} placeholder=${placeholder} disabled=${disabled} aria-label=${label}
        value=${value || ''} onInput=${(e) => onInput(e.currentTarget.value)}></textarea>
    </div>
    <div class="fb-tagtext__foot">
      ${!disabled && tags && tags.length > 0 && html`<${Menu} label="Add a personal touch" width=${240}
        trigger=${html`<${Button} size="sm" variant="ghost" icon="plus">Add a name or field<//>`}
        items=${tags.map((t) => ({ label: `${t.label} ${t.tag}`, onClick: () => insert(t.tag) }))} />`}
      ${limit ? html`<span class=${cx('fb-count', over && 'is-over', !over && len > limit * 0.9 && 'is-near')} aria-live="polite">${len} of ${limit}</span>` : null}
    </div>
  </div>`;
}

function Count({ value, max }) {
  const n = String(value || '').length;
  return html`<span class=${cx('fb-count', n > max && 'is-over')}>${n} of ${max}</span>`;
}

/** The "goes to" picker for one outlet: a step, nothing, or a new step of a chosen kind. */
function GoesTo({ outlet, nodes, selfId, onSet, onNew, disabled }) {
  const opts = [
    { value: '', label: 'Nothing yet (stops here)' },
    ...nodes.filter((n) => n.id !== selfId || true).map((n) => ({ value: n.id, label: `${nodeTitle(n)}: ${shorten(summary(n), 40)}` })),
    ...(disabled ? [] : TYPES.map((t) => ({ value: `new:${t.type}`, label: `New step: ${t.label}` }))),
  ];
  return html`<div class="fb-goes">
    <span class=${cx('fb-goes__label', `is-${outlet.kind}`)}>${outlet.label}</span>
    <${Select} value=${outlet.target || ''} options=${opts} disabled=${disabled} aria-label=${`Where "${outlet.label}" goes`}
      onChange=${(v) => (v.startsWith('new:') ? onNew(outlet.key, v.slice(4)) : onSet(outlet.key, v || null))} />
  </div>`;
}
const shorten = (s, n) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}...` : t; };

function Section({ title, children, aside }) {
  return html`<section class="fb-insp__sec">
    <div class="fb-insp__sechead"><h3>${title}</h3>${aside}</div>
    ${children}
  </section>`;
}

// ---- message ----

function MessageForm({ d, set, ctx }) {
  const parts = d.parts && d.parts.length ? d.parts : [{ kind: 'text', text: '' }];
  const limit = textLimit(d);
  const setPart = (i, p) => set({ ...d, parts: parts.map((x, j) => (j === i ? p : x)) });
  const removePart = (i) => set({ ...d, parts: parts.filter((_, j) => j !== i) });
  const movePart = (i, dir) => { const a = [...parts]; const j = i + dir; if (j < 0 || j >= a.length) return; [a[i], a[j]] = [a[j], a[i]]; set({ ...d, parts: a }); };
  const addPart = (kind) => set({ ...d, parts: [...parts, kind === 'text' ? { kind, text: '' } : kind === 'image' ? { kind, url: '' } : { kind, title: '', subtitle: '', image_url: '' }] });
  const buttons = d.buttons || [];
  const quick = d.quick_replies || [];
  const setBtn = (i, b) => set({ ...d, buttons: buttons.map((x, j) => (j === i ? b : x)) });
  const setQ = (i, q) => set({ ...d, quick_replies: quick.map((x, j) => (j === i ? q : x)) });
  const ro = ctx.readOnly;
  const waitOn = d.wait_minutes != null && d.wait_minutes !== '';

  return html`
    <${Section} title="What it says" aside=${!ro && html`<${Menu} label="Add to the message" align="end"
        trigger=${html`<${Button} size="sm" variant="ghost" icon="plus">Add<//>`}
        items=${[{ label: 'More text', icon: 'text-cursor-input', onClick: () => addPart('text') }, { label: 'A picture', icon: 'image', onClick: () => addPart('image') }, { label: 'A card', icon: 'file-text', onClick: () => addPart('card') }]} />`}>
      ${parts.map((p, i) => html`<div class="fb-part" key=${i}>
        <div class="fb-part__head">
          <span class="fb-part__kind"><${Icon} name=${p.kind === 'text' ? 'message-circle' : p.kind === 'image' ? 'image' : 'file-text'} size=${14} />${p.kind === 'text' ? 'Text' : p.kind === 'image' ? 'Picture' : 'Card'}</span>
          ${!ro && parts.length > 1 && html`<span class="fb-part__tools">
            <${IconButton} size="sm" icon="chevron-up" label="Move up" disabled=${i === 0} onClick=${() => movePart(i, -1)} />
            <${IconButton} size="sm" icon="chevron-down" label="Move down" disabled=${i === parts.length - 1} onClick=${() => movePart(i, 1)} />
            <${IconButton} size="sm" icon="trash-2" label="Remove this part" onClick=${() => removePart(i)} />
          </span>`}
        </div>
        ${p.kind === 'text' && html`<${TagText} label="Message text" value=${p.text} limit=${limit} tags=${ctx.tags} disabled=${ro}
          placeholder="Hi {{first_name}}! Thanks for reaching out." onInput=${(t) => setPart(i, { ...p, text: t })} />`}
        ${p.kind === 'image' && html`<${ImagePick} url=${p.url} disabled=${ro} offline=${ctx.lookups.online === false} onChange=${(u) => setPart(i, { ...p, url: u })} />`}
        ${p.kind === 'card' && html`<div class="fb-stack">
          <${Field} label="Title"><${Input} value=${p.title} disabled=${ro} onInput=${(t) => setPart(i, { ...p, title: t })} suffix=${html`<${Count} value=${p.title} max=${CARD_TITLE_MAX} />`} /><//>
          <${Field} label="Second line" optional><${Input} value=${p.subtitle || ''} disabled=${ro} onInput=${(t) => setPart(i, { ...p, subtitle: t })} /><//>
          <${Field} label="Picture" optional><${ImagePick} url=${p.image_url} disabled=${ro} offline=${ctx.lookups.online === false} onChange=${(u) => setPart(i, { ...p, image_url: u })} /><//>
        </div>`}
      </div>`)}
      ${limit === 640 && html`<p class="fb-hint">Messages with buttons can be up to 640 characters (Meta's limit).</p>`}
    <//>

    <${Section} title=${`Buttons (${buttons.length} of ${MAX_BUTTONS})`} aside=${!ro && buttons.length < MAX_BUTTONS && html`<${Button} size="sm" variant="ghost" icon="plus"
        onClick=${() => set({ ...d, buttons: [...buttons, { id: shortId('b'), title: 'Tell me more', action: 'next', next: null }] })}>Add a button<//>`}>
      ${buttons.length === 0 && html`<p class="fb-hint">Buttons sit under the message. Each can go to a step, open a page or open your donate page.</p>`}
      ${buttons.map((b, i) => html`<div class="fb-row-edit" key=${b.id}>
        <div class="fb-row-edit__top">
          <${Input} value=${b.title} disabled=${ro} aria-label="Button text" placeholder="Button text"
            onInput=${(t) => setBtn(i, { ...b, title: t })} suffix=${html`<${Count} value=${b.title} max=${BUTTON_TITLE_MAX} />`} />
          ${!ro && html`<${IconButton} icon="trash-2" label="Remove this button" onClick=${() => set({ ...d, buttons: buttons.filter((_, j) => j !== i) })} />`}
        </div>
        <${Segmented} size="sm" full value=${b.action || 'next'} label="What the button does"
          options=${[{ value: 'next', label: 'Go to a step' }, { value: 'url', label: 'Open a page' }, { value: 'donate', label: 'Donate' }]}
          onChange=${(v) => (ro ? null : setBtn(i, { ...b, action: v }))} />
        ${b.action === 'url' && html`<${Input} value=${b.url || ''} disabled=${ro} icon="link" placeholder="https://..." aria-label="Page address" onInput=${(t) => setBtn(i, { ...b, url: t })} />`}
        ${b.action === 'donate' && html`<div class="fb-donate">
          ${!ctx.lookups.donate_ready && html`<${Callout} tone="warn" icon="circle-alert" title="No donate page yet">Add your ActBlue donate page on Settings, Campaign so this button has somewhere to go.<//>`}
          <${Field} label="Amount" optional hint="Leave empty to let them pick."><${MoneyInput} cents=${b.amount_cents ?? null} disabled=${ro} onChange=${(c) => setBtn(i, { ...b, amount_cents: c })} /><//>
          <${Toggle} checked=${!!b.recurring} disabled=${ro} label="Ask for a monthly gift" onChange=${(v) => setBtn(i, { ...b, recurring: v })} />
          <p class="fb-hint">Each person gets their own tracked link, so any gift shows up on this step.</p>
        </div>`}
      </div>`)}
    <//>

    <${Section} title=${`Quick replies (${quick.length} of ${MAX_QUICK})`} aside=${!ro && quick.length < MAX_QUICK && html`<${Button} size="sm" variant="ghost" icon="plus"
        onClick=${() => set({ ...d, quick_replies: [...quick, { id: shortId('q'), title: quick.length ? 'No thanks' : 'Yes!', next: null }] })}>Add a quick reply<//>`}>
      ${quick.length === 0 && html`<p class="fb-hint">Quick replies are bubbles they can tap. They disappear once tapped.</p>`}
      <div class="fb-chips">
        ${quick.map((q, i) => html`<div class="fb-row-edit fb-row-edit--inline" key=${q.id}>
          <${Input} value=${q.title} disabled=${ro} aria-label="Quick reply text" onInput=${(t) => setQ(i, { ...q, title: t })} suffix=${html`<${Count} value=${q.title} max=${QUICK_TITLE_MAX} />`} />
          ${!ro && html`<${IconButton} icon="x" label="Remove this quick reply" onClick=${() => set({ ...d, quick_replies: quick.filter((_, j) => j !== i) })} />`}
        </div>`)}
      </div>
    <//>

    <${Section} title="Timing">
      <${Field} label="Show typing for" hint="A short pause with the typing dots feels more human."><${Select} disabled=${ro} value=${String(d.typing_seconds || 0)}
        options=${[0, 1, 2, 3, 5].map((s) => ({ value: String(s), label: s ? `${s} second${s > 1 ? 's' : ''}` : 'No pause' }))}
        onChange=${(v) => set({ ...d, typing_seconds: Number(v) || null })} /><//>
      ${(buttons.some((b) => (b.action || 'next') === 'next') || quick.length > 0) && html`
        <${Toggle} checked=${waitOn} disabled=${ro} label="If nothing is tapped, move on after a while"
          onChange=${(v) => set({ ...d, wait_minutes: v ? 60 : null })} />
        ${waitOn && html`<${Field} label="Move on after"><${Select} disabled=${ro} value=${String(d.wait_minutes)}
          options=${[15, 30, 60, 180, 720, 1440, 2880].map((m) => ({ value: String(m), label: m < 60 ? `${m} minutes` : m < 1440 ? `${m / 60} hour${m > 60 ? 's' : ''}` : `${m / 1440} day${m > 1440 ? 's' : ''}` }))}
          onChange=${(v) => set({ ...d, wait_minutes: Number(v) })} /><//>`}`}
    <//>`;
}

/** Upload a picture (it gets an address Meta can fetch) or paste an address. */
function ImagePick({ url, onChange, disabled, offline }) {
  const [busy, setBusy] = useState(0);
  const input = useRef(null);
  const pick = async (file) => {
    if (!file) return;
    if (!/^image\//.test(file.type)) { toast('Pick a picture (JPG, PNG or GIF).', { tone: 'warn' }); return; }
    if (file.size > 8 * 1024 * 1024) { toast('That picture is too big. Pictures can be up to 8 MB.', { tone: 'warn' }); return; }
    setBusy(0.01);
    try {
      const r = await api.upload('/api/files', file, { fields: { purpose: 'flow_image' }, onProgress: (f) => setBusy(Math.max(0.01, f)) });
      onChange((r && (r.public_url || r.url)) || '');
      toast('Picture added');
    } catch (_) { /* toast shown */ } finally { setBusy(0); }
  };
  return html`<div class="fb-image">
    ${url ? html`<div class="fb-image__show"><img src=${url} alt="The picture in this message" />
      ${!disabled && html`<${Button} size="sm" variant="secondary" icon="trash-2" onClick=${() => onChange('')}>Remove<//>`}</div>`
      : html`<div class="fb-image__empty"><${Icon} name="image" size=${22} /><span>No picture yet</span></div>`}
    ${!disabled && html`<div class="fb-image__tools">
      <input ref=${input} type="file" accept="image/*" hidden onChange=${(e) => { pick(e.currentTarget.files[0]); e.currentTarget.value = ''; }} />
      <${Button} size="sm" icon="upload" loading=${busy > 0} onClick=${() => input.current && input.current.click()}>${busy ? `Uploading ${Math.round(busy * 100)}%` : 'Upload a picture'}<//>
      <${Input} value=${url && !url.includes('/files/') ? url : ''} placeholder="or paste a picture address" icon="link" aria-label="Picture address" onInput=${onChange} />
    </div>`}
    ${!disabled && offline && html`<p class="fb-image__note">Real Instagram and Facebook can only show an uploaded picture once Campaign HQ is online with its own web address. The phone simulator shows it now.</p>`}
  </div>`;
}

// ---- ask ----

function SaveTo({ value, onChange, ctx }) {
  const custom = (ctx.lookups.fields || []).map((f) => ({ value: f.key, label: f.label }));
  const opts = [...BUILTIN_FIELDS, ...custom];
  if (value && !opts.some((o) => o.value === value)) opts.push({ value, label: `${value} (not in your fields yet)` });
  if (!ctx.readOnly) opts.push({ value: '__new', label: 'New field...' });
  opts.unshift({ value: '', label: 'Do not save it' });
  return html`<${Select} value=${value || ''} options=${opts} disabled=${ctx.readOnly} aria-label="Save the answer to"
    onChange=${async (v) => {
      if (v !== '__new') { onChange(v || null); return; }
      const label = await prompt({ title: 'New field', label: 'What should we call it?', placeholder: 'Shirt size', confirmLabel: 'Add field' });
      if (!label || !label.trim()) return;
      const key = await ctx.createField(label.trim());
      if (key) onChange(key);
    }} />`;
}

function AskForm({ d, set, ctx }) {
  const ro = ctx.readOnly;
  const sugg = (d.suggestions || []).map((s) => (typeof s === 'string' ? s : (s && s.title) || ''));
  const [draft, setDraft] = useState('');
  const addS = () => { const t = draft.trim(); if (!t || sugg.length >= MAX_QUICK) return; set({ ...d, suggestions: [...sugg, t] }); setDraft(''); };
  const timeoutOn = d.wait_minutes != null && d.wait_minutes !== '';
  return html`
    <${Section} title="The question">
      <${TagText} label="The question" value=${d.prompt} limit=${1000} rows=${3} tags=${ctx.tags} disabled=${ro} onInput=${(t) => set({ ...d, prompt: t })} />
    <//>
    <${Section} title="The answer">
      <${Field} label="The answer should be"><${Select} disabled=${ro} value=${d.validate || 'text'} options=${VALIDATE} onChange=${(v) => set({ ...d, validate: v })} /><//>
      <${Field} label="Save the answer to"><${SaveTo} value=${d.save_to} ctx=${ctx} onChange=${(v) => set({ ...d, save_to: v })} /><//>
      <${Field} label="If the answer does not fit, say"><${TagText} label="Try again text" value=${d.retry_text || ''} rows=${2} tags=${ctx.tags} disabled=${ro} onInput=${(t) => set({ ...d, retry_text: t })} /><//>
      <${Field} label="Tries before giving up"><${Segmented} size="sm" value=${String(d.max_tries || 2)} options=${['1', '2', '3', '5'].map((v) => ({ value: v, label: v }))} onChange=${(v) => !ro && set({ ...d, max_tries: Number(v) })} /><//>
    <//>
    <${Section} title="Suggested answers" aside=${html`<span class="fb-count">${sugg.length} of ${MAX_QUICK}</span>`}>
      <div class="fb-chips">${sugg.map((s, i) => html`<${Chip} key=${i} onRemove=${ro ? undefined : () => set({ ...d, suggestions: sugg.filter((_, j) => j !== i) })}>${s}<//>`)}</div>
      ${!ro && sugg.length < MAX_QUICK && html`<div class="fb-inline"><${Input} value=${draft} placeholder="Add a suggestion" aria-label="New suggestion" onInput=${setDraft} onEnter=${addS} /><${Button} size="sm" onClick=${addS} disabled=${!draft.trim()}>Add<//></div>`}
      <${Field} label="Skip button" optional hint="A quick reply that lets them skip the question."><${Input} value=${d.skip_label || ''} disabled=${ro} placeholder="Skip" onInput=${(t) => set({ ...d, skip_label: t || null })} /><//>
    <//>
    <${Section} title="If they do not answer">
      <${Toggle} checked=${timeoutOn} disabled=${ro} label="Move on if they do not answer" onChange=${(v) => set({ ...d, wait_minutes: v ? 1440 : null })} />
      ${timeoutOn && html`<${Field} label="Move on after"><${Select} disabled=${ro} value=${String(d.wait_minutes)}
        options=${[60, 180, 720, 1440, 2880].map((m) => ({ value: String(m), label: m < 1440 ? `${m / 60} hour${m > 60 ? 's' : ''}` : `${m / 1440} day${m > 1440 ? 's' : ''}` }))}
        onChange=${(v) => set({ ...d, wait_minutes: Number(v) })} /><//>`}
    <//>`;
}

// ---- condition ----

export function RuleSetEditor({ value, onChange, ctx }) {
  const rs = value && value.rules ? value : { mode: 'all', rules: [] };
  const ro = ctx.readOnly;
  const fields = [
    ...RULE_FIELDS,
    ...(ctx.lookups.fields || []).map((f) => ({ value: `field.${f.key}`, label: `Field: ${f.label}`, kind: 'text' })),
  ];
  const setRule = (i, r) => onChange({ ...rs, rules: rs.rules.map((x, j) => (j === i ? r : x)) });
  const blankFor = (field) => {
    const k = ruleKind(field);
    return { field, op: OPS[k][0].value, value: k === 'bool' ? true : k === 'money' || k === 'number' ? 0 : '' };
  };
  return html`<div class="fb-rules">
    <p class="fb-rules__words">${rulesWords(rs, ctx.lookups)}</p>
    ${rs.rules.length > 1 && html`<${Segmented} size="sm" value=${rs.mode || 'all'} label="How the rules combine"
      options=${[{ value: 'all', label: 'All of these' }, { value: 'any', label: 'Any of these' }]} onChange=${(m) => !ro && onChange({ ...rs, mode: m })} />`}
    ${rs.rules.map((r, i) => {
      const k = ruleKind(r.field);
      const known = fields.some((f) => f.value === r.field);
      const fopts = known ? fields : [...fields, { value: r.field, label: r.field }];
      return html`<div class="fb-rule" key=${i}>
        <${Select} value=${r.field} options=${fopts} disabled=${ro} aria-label="What to check" onChange=${(f) => setRule(i, blankFor(f))} />
        ${k !== 'bool' && html`<${Select} value=${r.op} options=${OPS[k]} disabled=${ro} aria-label="How to compare" onChange=${(op) => setRule(i, { ...r, op })} />`}
        ${k === 'bool' && html`<${Segmented} size="sm" value=${String(r.value === true || r.value === 'true')} label="Yes or no"
          options=${[{ value: 'true', label: 'Yes' }, { value: 'false', label: 'No' }]} onChange=${(v) => !ro && setRule(i, { ...r, op: 'is', value: v === 'true' })} />`}
        ${k === 'tag' && html`<${TagPick} value=${r.value} ctx=${ctx} onChange=${(v) => setRule(i, { ...r, value: v })} />`}
        ${k === 'money' && html`<${MoneyInput} cents=${Number(r.value) || 0} disabled=${ro} onChange=${(c) => setRule(i, { ...r, value: c || 0 })} />`}
        ${k === 'number' && html`<${Input} type="number" value=${String(r.value ?? '')} disabled=${ro} aria-label="Number" onInput=${(v) => setRule(i, { ...r, value: Number(v) || 0 })} />`}
        ${k === 'channel' && html`<${Select} value=${r.value || ''} disabled=${ro} placeholder="Pick a channel" aria-label="Channel"
          options=${[{ value: 'instagram', label: 'Instagram' }, { value: 'messenger', label: 'Messenger' }, { value: 'simulator', label: 'Phone simulator' }]} onChange=${(v) => setRule(i, { ...r, value: v })} />`}
        ${k === 'text' && r.op !== 'is_set' && r.op !== 'is_not_set' && html`<${Input} value=${String(r.value ?? '')} disabled=${ro} aria-label="Value" onInput=${(v) => setRule(i, { ...r, value: v })} />`}
        ${!ro && html`<${IconButton} icon="trash-2" label="Remove this rule" onClick=${() => onChange({ ...rs, rules: rs.rules.filter((_, j) => j !== i) })} />`}
      </div>`;
    })}
    ${!ro && html`<${Button} size="sm" variant="ghost" icon="plus" onClick=${() => onChange({ ...rs, rules: [...rs.rules, blankFor('tag')] })}>Add a rule<//>`}
  </div>`;
}

function TagPick({ value, onChange, ctx }) {
  const tags = (ctx.lookups.tags || []).map((t) => t.name);
  const id = `fb-tags-${Math.random().toString(36).slice(2, 6)}`;
  return html`<div class="fb-tagpick">
    <${Input} value=${value || ''} disabled=${ctx.readOnly} icon="tag" placeholder="Tag name" aria-label="Tag" list=${id} onInput=${onChange} />
    <datalist id=${id}>${tags.map((t) => html`<option key=${t} value=${t} />`)}</datalist>
  </div>`;
}

// ---- split ----

function SplitForm({ d, set, ctx }) {
  const ro = ctx.readOnly;
  const br = d.branches || [];
  const total = br.reduce((s, b) => s + (Number(b.weight) || 0), 0);
  const setB = (i, b) => set({ ...d, branches: br.map((x, j) => (j === i ? b : x)) });
  const even = () => { const w = Math.floor(100 / br.length); set({ ...d, branches: br.map((b, i) => ({ ...b, weight: i === 0 ? 100 - w * (br.length - 1) : w })) }); };
  return html`<${Section} title="Paths" aside=${!ro && br.length < 6 && html`<${Button} size="sm" variant="ghost" icon="plus"
      onClick=${() => set({ ...d, branches: [...br, { id: shortId('b'), label: String.fromCharCode(65 + br.length), weight: 0, next: null }] })}>Add a path<//>`}>
    ${br.map((b, i) => html`<div class="fb-split" key=${b.id}>
      <${Input} value=${b.label} disabled=${ro} aria-label="Path name" onInput=${(t) => setB(i, { ...b, label: t })} />
      <${Slider} value=${Number(b.weight) || 0} min=${0} max=${100} step=${5} disabled=${ro} label=${`Share for ${b.label || 'this path'}`} format=${(v) => `${v}%`}
        onChange=${(v) => setB(i, { ...b, weight: v })} />
      ${!ro && br.length > 2 && html`<${IconButton} icon="trash-2" label="Remove this path" onClick=${() => set({ ...d, branches: br.filter((_, j) => j !== i) })} />`}
    </div>`)}
    <div class="fb-inline">
      <span class=${cx('fb-count', Math.round(total) !== 100 && 'is-over')}>${Math.round(total) === 100 ? 'Adds up to 100%' : `Adds up to ${Math.round(total)}%. Make it 100%.`}</span>
      ${!ro && html`<${Button} size="sm" variant="ghost" onClick=${even}>Share evenly<//>`}
    </div>
  <//>`;
}

// ---- delay ----

const DELAY_UNITS = [{ value: '60', label: 'minutes' }, { value: '3600', label: 'hours' }, { value: '86400', label: 'days' }];
function DelayForm({ d, set, ctx }) {
  const ro = ctx.readOnly;
  const mode = d.until ? 'until' : 'for';
  const secs = Number(d.seconds) || 0;
  const unit = secs && secs % 86400 === 0 ? 86400 : secs && secs % 3600 === 0 ? 3600 : 60;
  const amount = secs ? secs / unit : 1;
  const until = d.until || { time: '09:00', days: [1, 2, 3, 4, 5] };
  const days = new Set((until.days || []).map(Number));
  return html`<${Section} title="How long">
    <${Segmented} full value=${mode} label="Kind of wait" options=${[{ value: 'for', label: 'For a while' }, { value: 'until', label: 'Until a time of day' }]}
      onChange=${(v) => !ro && set(v === 'until' ? { ...d, seconds: null, until } : { ...d, until: null, seconds: secs || 3600 })} />
    ${mode === 'for' ? html`<div class="fb-inline">
      <${Input} type="number" min="1" value=${String(amount)} disabled=${ro} aria-label="How many" onInput=${(v) => set({ ...d, seconds: Math.max(1, Number(v) || 1) * unit })} />
      <${Select} value=${String(unit)} options=${DELAY_UNITS} disabled=${ro} aria-label="Unit" onChange=${(u) => set({ ...d, seconds: amount * Number(u) })} />
    </div>
    <p class="fb-hint">Waits ${secondsWords(secs || 0)}, then carries on.</p>`
    : html`<div class="fb-stack">
      <${Field} label="At"><input class="fb-time" type="time" value=${until.time} disabled=${ro} aria-label="Time of day" onInput=${(e) => set({ ...d, until: { ...until, time: e.currentTarget.value } })} /><//>
      <${Field} label="On these days" hint="In the campaign's time zone.">
        <div class="fb-days">${DAY_SHORT.map((name, i) => html`<${Chip} key=${i} selected=${days.has(i)}
          onClick=${() => { if (ro) return; const n = new Set(days); if (n.has(i)) n.delete(i); else n.add(i); set({ ...d, until: { ...until, days: [...n].sort() } }); }}>${name}<//>`)}</div>
      <//>
    </div>`}
  <//>`;
}

// ---- action ----

function ActionForm({ d, set, ctx }) {
  const ro = ctx.readOnly;
  const list = d.actions || [];
  const setA = (i, a) => set({ ...d, actions: list.map((x, j) => (j === i ? a : x)) });
  const people = (ctx.lookups.teammates || []).map((u) => ({ value: u.id, label: u.name }));
  const seqs = (ctx.lookups.sequences || []).map((s) => ({ value: s.id, label: s.name }));
  const fields = [...BUILTIN_FIELDS, ...(ctx.lookups.fields || []).map((f) => ({ value: f.key, label: f.label }))];
  return html`<${Section} title="What happens, in order" aside=${!ro && html`<${Menu} label="Add an action" align="end" width=${240}
      trigger=${html`<${Button} size="sm" variant="ghost" icon="plus">Add<//>`}
      items=${ACTIONS.map((a) => ({ label: a.label, onClick: () => set({ ...d, actions: [...list, { kind: a.kind }] }) }))} />`}>
    ${list.length === 0 && html`<p class="fb-hint">Nothing happens yet. Add an action.</p>`}
    ${list.map((a, i) => html`<div class="fb-action" key=${i}>
      <div class="fb-row-edit__top">
        <${Select} value=${a.kind} options=${ACTIONS.map((x) => ({ value: x.kind, label: x.label }))} disabled=${ro} aria-label="Action" onChange=${(k) => setA(i, { kind: k })} />
        ${!ro && html`<${IconButton} icon="trash-2" label="Remove this action" onClick=${() => set({ ...d, actions: list.filter((_, j) => j !== i) })} />`}
      </div>
      ${(a.kind === 'add_tag' || a.kind === 'remove_tag') && html`<${TagPick} value=${a.tag} ctx=${ctx} onChange=${(v) => setA(i, { ...a, tag: v })} />`}
      ${a.kind === 'set_field' && html`<div class="fb-inline">
        <${Select} value=${a.key || ''} options=${fields} placeholder="Field" disabled=${ro} aria-label="Field" onChange=${(k) => setA(i, { ...a, key: k })} />
        <${Input} value=${a.value == null ? '' : String(a.value)} disabled=${ro} placeholder="Value" aria-label="Value" onInput=${(v) => setA(i, { ...a, value: v })} />
      </div>`}
      ${a.kind === 'notify_team' && html`<${TagText} label="What to tell the team" value=${a.text || ''} rows=${2} tags=${ctx.tags} disabled=${ro} placeholder="{{name}} wants to volunteer" onInput=${(t) => setA(i, { ...a, text: t })} />`}
      ${a.kind === 'assign' && html`<${Select} value=${a.user_id || ''} options=${people} placeholder="Pick a teammate" disabled=${ro} aria-label="Teammate" onChange=${(v) => setA(i, { ...a, user_id: v })} />`}
      ${(a.kind === 'subscribe' || a.kind === 'unsubscribe') && (seqs.length
        ? html`<${Select} value=${a.sequence_id || ''} options=${seqs} placeholder="Pick a sequence" disabled=${ro} aria-label="Sequence" onChange=${(v) => setA(i, { ...a, sequence_id: v })} />`
        : html`<p class="fb-hint">No sequences yet. Make one on Automations, Sequences first.</p>`)}
      ${a.kind === 'create_task' && html`<${Input} value=${a.title || ''} disabled=${ro} placeholder="Call {{name}} back" aria-label="Task" onInput=${(v) => setA(i, { ...a, title: v })} />`}
      ${a.kind === 'webhook' && html`<${Input} value=${a.url || ''} disabled=${ro} icon="link" placeholder="https://..." aria-label="Webhook address" onInput=${(v) => setA(i, { ...a, url: v })} />
        <p class="fb-hint">We send only ids (no names or messages) to this address.</p>`}
      ${a.kind === 'goal' && html`<${Input} value=${a.name || ''} disabled=${ro} placeholder="Volunteer sign-up" aria-label="Goal name" onInput=${(v) => setA(i, { ...a, name: v })} />`}
      ${a.kind === 'opt_out' && html`<p class="fb-hint">They will get no more automated messages until they write START.</p>`}
    </div>`)}
  <//>`;
}

// ---- the rest ----

function AiForm({ d, set, ctx }) {
  const ro = ctx.readOnly;
  return html`<${Section} title="How the assistant should help">
    <${TagText} label="Instructions" value=${d.instructions} rows=${5} limit=${2000} disabled=${ro} onInput=${(t) => set({ ...d, instructions: t })} />
    <${Toggle} checked=${d.use_answers !== false} disabled=${ro} label="Only use our approved answers" hint="When it is unsure, it hands the chat to a person." onChange=${(v) => set({ ...d, use_answers: v })} />
    <${Field} label="Replies before moving on"><${Segmented} size="sm" value=${String(d.max_turns || 3)} options=${['1', '2', '3', '5', '8'].map((v) => ({ value: v, label: v }))} onChange=${(v) => !ro && set({ ...d, max_turns: Number(v) })} /><//>
  <//>`;
}

function FollowForm({ d, set, ctx }) {
  const ro = ctx.readOnly;
  return html`<${Section} title="The follow check">
    <${Callout} tone="info" icon="instagram">Instagram only. Meta lets us check whether someone follows, but it is not always exact.<//>
    <${Field} label="Ask them"><${TagText} label="Ask them to follow" value=${d.prompt} rows=${3} tags=${ctx.tags} disabled=${ro} limit=${640} onInput=${(t) => set({ ...d, prompt: t })} /><//>
    <${Field} label="Button"><${Input} value=${d.button_title || ''} disabled=${ro} onInput=${(t) => set({ ...d, button_title: t })} suffix=${html`<${Count} value=${d.button_title} max=${BUTTON_TITLE_MAX} />`} /><//>
    <${Field} label="If they have not followed yet, say"><${TagText} label="Not yet text" value=${d.not_yet_text || ''} rows=${2} tags=${ctx.tags} disabled=${ro} onInput=${(t) => set({ ...d, not_yet_text: t })} /><//>
  <//>`;
}

function CommentForm({ d, set, ctx }) {
  const ro = ctx.readOnly;
  const v = d.variants || [];
  return html`<${Section} title="Public replies" aside=${!ro && v.length < 10 && html`<${Button} size="sm" variant="ghost" icon="plus" onClick=${() => set({ ...d, variants: [...v, ''] })}>Add one<//>`}>
    <p class="fb-hint">One of these is posted under their comment. We rotate them so the same words never show twice in a row.</p>
    ${v.map((t, i) => html`<div class="fb-row-edit__top" key=${i}>
      <${Input} value=${t} disabled=${ro} aria-label=${`Reply ${i + 1}`} onInput=${(x) => set({ ...d, variants: v.map((y, j) => (j === i ? x : y)) })} />
      ${!ro && v.length > 1 && html`<${IconButton} icon="trash-2" label="Remove this reply" onClick=${() => set({ ...d, variants: v.filter((_, j) => j !== i) })} />`}
    </div>`)}
  <//>`;
}

function HandoffForm({ d, set, ctx }) {
  const ro = ctx.readOnly;
  const people = [{ value: '', label: 'Nobody in particular' }, ...(ctx.lookups.teammates || []).map((u) => ({ value: u.id, label: u.name }))];
  return html`<${Section} title="Handing over">
    <${Field} label="Tell the person"><${TagText} label="Message to the person" value=${d.message || ''} rows=${3} tags=${ctx.tags} disabled=${ro} limit=${1000} onInput=${(t) => set({ ...d, message: t })} /><//>
    <${Field} label="Note for the team" optional><${TagText} label="Note for the team" value=${d.note || ''} rows=${2} tags=${ctx.tags} disabled=${ro} onInput=${(t) => set({ ...d, note: t })} /><//>
    <${Field} label="Assign to"><${Select} value=${d.assign_to || ''} options=${people} disabled=${ro} onChange=${(v) => set({ ...d, assign_to: v || null })} /><//>
    <p class="fb-hint">The automation pauses for this person for 7 days so a teammate can reply.</p>
  <//>`;
}

function StartFlowForm({ d, set, ctx }) {
  const flows = (ctx.lookups.flows || []).filter((f) => f.id !== ctx.flowId).map((f) => ({ value: f.id, label: `${f.name}${f.status === 'live' ? '' : ` (${f.status})`}` }));
  return html`<${Section} title="Which flow">
    ${flows.length ? html`<${Select} value=${d.flow_id || ''} options=${flows} placeholder="Pick a flow" disabled=${ctx.readOnly} onChange=${(v) => set({ ...d, flow_id: v })} />`
      : html`<p class="fb-hint">There are no other flows yet.</p>`}
  <//>`;
}

const FORMS = { message: MessageForm, ask: AskForm, split: SplitForm, delay: DelayForm, action: ActionForm, ai: AiForm, follow_gate: FollowForm, comment_reply: CommentForm, handoff: HandoffForm, start_flow: StartFlowForm };

/**
 * The inspector for one step. `onChange(node, coalesceKey)` gives the edited node; `onConnect(key, target)`,
 * `onNew(key, type)`, `onDelete()`, `onDuplicate()`, `onMakeStart()`.
 */
export function Inspector({ node, graph, ctx, problems, isStart, onChange, onConnect, onNew, onDelete, onDuplicate, onMakeStart }) {
  const t = typeInfo(node.type);
  const set = (data) => onChange({ ...node, data }, `data:${node.id}`);
  const Form = FORMS[node.type];
  const outs = outlets(node);
  return html`<div class="fb-insp" data-node=${node.id}>
    <div class="fb-insp__head">
      <${Tile} icon=${t.icon} tone=${t.tone} size=${36} />
      <div class="fb-insp__titles">
        <input class="fb-insp__name" value=${node.title || ''} placeholder=${t.short} disabled=${ctx.readOnly} aria-label="Step name"
          onInput=${(e) => onChange({ ...node, title: e.currentTarget.value }, `title:${node.id}`)} />
        <span class="fb-insp__kind">${t.label}${isStart ? ', the first step' : ''}</span>
      </div>
      ${!ctx.readOnly && html`<${Menu} label="Step options" align="end" trigger=${html`<${IconButton} icon="ellipsis" label="Step options" />`}
        items=${[
          ...(!isStart ? [{ label: 'Make this the first step', icon: 'flag', onClick: onMakeStart }] : []),
          { label: 'Duplicate', icon: 'copy', onClick: onDuplicate },
          'divider',
          { label: 'Delete this step', icon: 'trash-2', danger: true, onClick: onDelete },
        ]} />`}
    </div>
    ${problems && problems.length > 0 && html`<div class="fb-insp__problems">
      ${problems.map((p, i) => html`<p key=${i} class=${cx('fb-problem', `is-${p.level}`)}><${Icon} name=${p.level === 'error' ? 'circle-alert' : 'info'} size=${16} />${p.message}</p>`)}
    </div>`}
    ${node.type === 'condition' && html`<${Section} title="The check"><${RuleSetEditor} value=${node.data.rules} ctx=${ctx} onChange=${(rules) => set({ ...node.data, rules })} /><//>`}
    ${Form && html`<${Form} d=${node.data || {}} set=${set} ctx=${ctx} />`}
    ${node.type === 'end' && html`<p class="fb-hint fb-insp__pad">The flow ends here. The person can still write to you and the team sees it in the inbox.</p>`}
    ${outs.length > 0 && html`<${Section} title="Where it goes next">
      ${outs.map((o) => html`<${GoesTo} key=${o.key} outlet=${o} nodes=${graph.nodes} selfId=${node.id} disabled=${ctx.readOnly}
        onSet=${onConnect} onNew=${onNew} />`)}
    <//>`}
  </div>`;
}
