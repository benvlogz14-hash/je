// Schedule, Automations (/schedule/automations): "When this happens, put this on the schedule." Each rule is one
// sentence built from plain choices: what sets it off and what it does. Try it now shows what it would make without
// making anything. Rules work inside Campaign HQ only: they never send anything outside.

import { html, useState, useLayoutEffect } from '../../lib/html.js';
import { api, useApi } from '../../lib/api.js';
import { useCss } from '../../lib/css.js';
import { relTime } from '../../lib/format.js';
import {
  Page, Button, Sheet, Field, Input, Select, TimeInput, MoneyInput, Toggle, Callout, EmptyState, Skeleton, Stack, Icon, Badge, toast, confirm, cx,
} from '../../ui/index.js';
import { LIVE, usePeople, useTypes } from './shared.js';

export default function AutomationsPage() {
  useCss('/css/pages/schedule.css');
  const r = useApi('/api/schedule/automations', { live: LIVE });
  const [editing, setEditing] = useState(null);
  const items = r.data?.items || [];
  return html`<${Page} title="Schedule automations" subtitle="When something happens in Campaign HQ, put it on the schedule, add a to-do or tell someone. Nothing is sent outside the app."
      actions=${html`<${Button} variant="primary" icon="plus" onClick=${() => setEditing({})}>New automation<//>`}>
    <div class="sch-rules">
      ${!r.data ? html`<div class="sch-stack"><${Skeleton} h=${100} /><${Skeleton} h=${100} /></div>`
      : !items.length ? html`<${EmptyState} icon="workflow" title="No automations yet" action=${html`<${Button} variant="primary" icon="plus" onClick=${() => setEditing({})}>New automation<//>`}>
          For example: when a pledge is due, put a 15-minute call on the candidate's schedule the next weekday at 10.<//>`
      : html`<ul class="sch-rlist">${items.map((x) => html`<li><${RuleCard} x=${x} onEdit=${() => setEditing(x)} /></li>`)}</ul>`}
    </div>
    <${RuleForm} open=${!!editing} rule=${editing && editing.id ? editing : null} meta=${r.data} onClose=${() => setEditing(null)} />
  <//>`;
}

function RuleCard({ x, onEdit }) {
  const [tried, setTried] = useState(null);
  const [busy, setBusy] = useState(false);
  async function flip(on) {
    await api.patch(`/api/schedule/automations/${x.id}`, { enabled: on });
    toast(on ? 'Switched on. It acts on what happens from now on.' : 'Switched off', { tone: 'good' });
  }
  async function tryIt() {
    setBusy(true);
    try { setTried(await api.post(`/api/schedule/automations/${x.id}/try`, {})); } finally { setBusy(false); }
  }
  async function del() {
    if (!(await confirm({ title: `Delete “${x.name}”?`, body: 'What it already made stays on the schedule.', confirmLabel: 'Delete', danger: true }))) return;
    await api.del(`/api/schedule/automations/${x.id}`);
    toast('Automation deleted');
  }
  return html`<article class=${cx('sch-rcard sch-rule', !x.enabled && 'is-paused')}>
    <div class="sch-rcard__main">
      <h3 class="sch-rcard__title"><${Icon} name="workflow" size=${16} /> ${x.name} ${x.enabled ? html`<${Badge} tone="good">On<//>` : html`<${Badge}>Off<//>`}</h3>
      <p class="sch-rule__sentence">${x.sentence}</p>
      <p class="sch-muted">${x.last_run_at ? html`Last made something <time>${relTime(x.last_run_at)}</time>: ${x.last_result}. ${x.made_count} so far.` : 'It has not made anything yet.'} At most ${x.daily_cap} a day.</p>
      ${tried ? html`<div class="sch-try" role="status">
          <b>${tried.message}</b>
          ${tried.would?.length ? html`<ul>${tried.would.map((w) => html`<li>${w}</li>`)}</ul>` : null}
          ${tried.capped ? html`<p class="sch-muted">${tried.capped} more would wait for tomorrow (the daily limit).</p>` : null}
          <p class="sch-muted">Nothing was made. This only shows what it would do.</p>
        </div>` : null}
    </div>
    <div class="sch-rcard__actions">
      <${Toggle} checked=${x.enabled} onChange=${flip} label=${x.enabled ? 'On' : 'Off'} aria-label=${`Switch ${x.name} ${x.enabled ? 'off' : 'on'}`} />
      <${Button} size="sm" icon="flask-conical" onClick=${tryIt} disabled=${busy}>Try it now<//>
      <${Button} size="sm" variant="ghost" icon="pencil" onClick=${onEdit}>Change<//>
      <${Button} size="sm" variant="ghost" icon="trash-2" onClick=${del} aria-label=${`Delete ${x.name}`}>Delete<//>
    </div>
  </article>`;
}

function blank() {
  return { name: '', trigger_kind: 'pledge_due', amount_cents: 100000, at: '16:00', weekdays: true, tag: 'Follow up', action_kind: 'event',
    title: 'Call {name} about {what}', text: '', day: 'next_weekday', time: '10:00', minutes: 15, for: 'candidate', type_key: 'call_time', daily_cap: 10, enabled: false };
}
function fromRule(x) {
  return { ...blank(), name: x.name, trigger_kind: x.trigger_kind, action_kind: x.action_kind, daily_cap: x.daily_cap, enabled: x.enabled,
    amount_cents: x.trigger.amount_cents ?? 100000, at: x.trigger.at || '16:00', weekdays: x.trigger.weekdays ?? true, tag: x.trigger.tag || 'Follow up',
    title: x.action.title || '', text: x.action.text || '', day: x.action.day || 'same_day', time: x.action.time || '10:00', minutes: x.action.minutes || 30,
    for: x.action.for || 'candidate', type_key: x.action.type_key || 'other' };
}

const WORDS = {
  pledge_due: 'Use {name} for the donor and {what} for “their $500 pledge”.',
  donation_over: 'Use {name} for the donor and {amount} for the gift.',
  event_request: 'Use {name} for what was asked for.',
  task_due: 'Use {name} for the to-do.',
  daily: 'Use {what} for the day, like “Monday, January 4”.',
  conversation_followup: 'Use {name} for the person in the conversation.',
};

function RuleForm({ open, rule, meta, onClose }) {
  const people = usePeople();
  const types = useTypes();
  const [f, setF] = useState(blank);
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);
  useLayoutEffect(() => { if (open) { setF(rule ? fromRule(rule) : blank()); setErr(null); } }, [open, rule?.id]);
  const set = (k) => (v) => setF((s) => ({ ...s, [k]: v }));
  const whoOpts = [
    { value: 'candidate', label: 'The candidate' },
    ...(f.action_kind === 'event' ? [] : [{ value: 'everyone', label: 'Everyone' }]),
    ...(f.action_kind === 'notify' ? [{ value: 'admins', label: 'The admins' }] : []),
    ...people.map((p) => ({ value: p.id, label: p.name })),
  ];
  async function save() {
    setBusy(true); setErr(null);
    const trigger = f.trigger_kind === 'donation_over' ? { amount_cents: f.amount_cents || 0 } : f.trigger_kind === 'daily' ? { at: f.at, weekdays: f.weekdays }
      : f.trigger_kind === 'conversation_followup' ? { tag: f.tag } : {};
    const action = f.action_kind === 'event' ? { title: f.title, day: f.day, time: f.time, minutes: Number(f.minutes) || 30, for: f.for, type_key: f.type_key }
      : f.action_kind === 'todo' ? { title: f.title, day: f.day, for: f.for } : { text: f.text, for: f.for };
    const body = { name: f.name, trigger_kind: f.trigger_kind, trigger, action_kind: f.action_kind, action, daily_cap: Number(f.daily_cap) || 10 };
    if (!rule) body.enabled = f.enabled;
    try {
      if (rule) await api.patch(`/api/schedule/automations/${rule.id}`, body, { quiet: true });
      else await api.post('/api/schedule/automations', body, { quiet: true });
      toast(rule ? 'Automation saved' : 'Automation added', { tone: 'good' });
      onClose();
    } catch (e) { setErr(e.message || 'That could not be saved.'); } finally { setBusy(false); }
  }
  const footer = html`<${Stack} row gap=${2}><${Button} variant="primary" onClick=${save} disabled=${busy || !f.name.trim()}>${rule ? 'Save' : 'Add automation'}<//><${Button} variant="ghost" onClick=${onClose}>Cancel<//><//>`;
  const triggers = meta?.triggers || [];
  const actions = meta?.actions || [];
  const days = meta?.days || [];
  return html`<${Sheet} open=${open} onClose=${onClose} size="lg" title=${rule ? 'Change automation' : 'New automation'} footer=${footer}>
    <div class="sch-form sch-builder">
      ${err ? html`<${Callout} tone="bad" icon="circle-alert">${err}<//>` : null}
      <${Field} label="Name"><${Input} value=${f.name} onInput=${set('name')} placeholder="Call back when a pledge is due" maxLength=${120} autofocus /><//>
      <section class="sch-step">
        <h3 class="sch-step__h"><span class="sch-step__n">1</span> When</h3>
        <${Select} aria-label="What sets it off" value=${f.trigger_kind} onChange=${set('trigger_kind')} options=${triggers} />
        ${f.trigger_kind === 'donation_over' ? html`<${Field} label="Gifts of at least"><${MoneyInput} cents=${f.amount_cents} onChange=${set('amount_cents')} /><//>` : null}
        ${f.trigger_kind === 'daily' ? html`<div class="sch-grid2">
            <${Field} label="At"><${TimeInput} value=${f.at} step=${900} onChange=${set('at')} /><//>
            <${Toggle} checked=${f.weekdays} onChange=${set('weekdays')} label="Weekdays only" />
          </div>` : null}
        ${f.trigger_kind === 'conversation_followup' ? html`<${Field} label="The tag" hint="Tag a conversation with this in the Inbox."><${Input} value=${f.tag} onInput=${set('tag')} maxLength=${60} /><//>` : null}
      </section>
      <section class="sch-step">
        <h3 class="sch-step__h"><span class="sch-step__n">2</span> Then</h3>
        <${Select} aria-label="What it does" value=${f.action_kind} onChange=${(v) => setF((s) => ({ ...s, action_kind: v, for: v === 'notify' ? 'everyone' : 'candidate' }))} options=${actions} />
        ${f.action_kind === 'notify' ? html`<${Field} label="What the bell says" hint=${WORDS[f.trigger_kind]}><${Input} value=${f.text} onInput=${set('text')} placeholder="Take a minute to look at tomorrow's schedule." maxLength=${300} /><//>`
        : html`<${Field} label=${f.action_kind === 'event' ? 'Name of the block' : 'The to-do'} hint=${WORDS[f.trigger_kind]}><${Input} value=${f.title} onInput=${set('title')} maxLength=${200} /><//>`}
        <div class="sch-grid2">
          <${Field} label=${f.action_kind === 'notify' ? 'Who is told' : 'Who it is for'}><${Select} value=${f.for} onChange=${set('for')} options=${whoOpts} /><//>
          ${f.action_kind !== 'notify' ? html`<${Field} label="Which day"><${Select} value=${f.day} onChange=${set('day')} options=${days} /><//>` : html`<span></span>`}
        </div>
        ${f.action_kind === 'event' ? html`<div class="sch-grid3">
            <${Field} label="At"><${TimeInput} value=${f.time} step=${900} onChange=${set('time')} /><//>
            <${Field} label="How long (minutes)"><${Input} type="number" min="5" max="480" value=${String(f.minutes)} onInput=${set('minutes')} /><//>
            <${Field} label="Type"><${Select} value=${f.type_key} onChange=${set('type_key')} options=${types.items.map((t) => ({ value: t.key, label: t.label }))} /><//>
          </div>` : null}
      </section>
      <section class="sch-step">
        <h3 class="sch-step__h"><span class="sch-step__n">3</span> Limits</h3>
        <${Field} label="At most this many a day" hint="It never acts twice on the same thing, and what it makes never sets off another automation."><${Input} type="number" min="1" max="50" value=${String(f.daily_cap)} onInput=${set('daily_cap')} /><//>
        ${!rule ? html`<${Toggle} checked=${f.enabled} onChange=${set('enabled')} label="Switch it on now" hint="You can try it first: leave it off and press Try it now." />` : null}
      </section>
    </div>
  <//>`;
}
