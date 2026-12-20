// Automations: everything Euclidean does by itself, in one place (sidebar → Automations).
// Switches here turn on or off work that stays inside the app. Anything that sends, posts or writes to an outside
// account is shown with its state and opens its own page, where its safety checks are.
import { html, useState, useApi, navigate, Button, Toggle, act, toast, Modal, Field, Seg } from '../lib/ui.js';
import { api } from '../lib/api.js';
import { Icon } from '../lib/icons.js';

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const when = (t) => {
  if (!t) return 'Not yet';
  const s = (Date.now() - Date.parse(t)) / 1000;
  if (s < 90) return 'Just now'; if (s < 3600) return `${Math.round(s / 60)} min ago`; if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(t).toLocaleDateString([], { month: 'short', day: 'numeric' });
};

export function Automations() {
  const { data, reload } = useApi('/api/automations', ['settings', 'prospects', 'job']);
  const [busy, setBusy] = useState(''); const [editing, setEditing] = useState(null);
  if (!data) return html`<div class="screen-pad faint">Loading…</div>`;
  const groups = [...new Set(data.list.map((x) => x.group))];
  const on = data.list.filter((x) => x.on && !x.always && !x.safety).length;
  const flip = (x, v) => act(() => api.post(`/api/automations/${x.id}`, { on: v }), { ok: `${x.name} ${v ? 'on' : 'off'}` }).then(reload);
  const run = (x) => { setBusy(x.id); act(() => api.post(x.run.post, {}), { ok: `${x.name}: started` }).then(() => { setBusy(''); reload(); }); };
  const setWhen = (x, patch) => { const w = { day: x.when.day, at: x.when.at, ...patch }; const [a, b] = x.when.key.split('.'); act(() => api.patch('/api/settings', { [a]: { [b]: w } }), { ok: `${x.name}: ${DAYS[w.day]}s at ${w.at}` }).then(reload); };
  const pause = (v) => act(() => api.post('/api/automations/pause', { paused: v }), { ok: v ? 'Every automation is paused. Jobs already running carry on.' : 'Automations back on.' }).then(reload);
  return html`<div class="auto-page">
    <div class="auto-head">
      <div class="grow" style="min-width:260px"><h2>Automations</h2><p>Everything Euclidean does by itself, while it's open. ${on} running. Anything that would send, post or change an outside account is switched on its own page, where its safety checks are.</p></div>
      <div class=${`auto-master${data.paused ? ' held' : ''}`}><div class="col" style="gap:2px"><b>${data.paused ? 'All paused' : 'Running'}</b><span class="faint" style="font-size:var(--fs-xs)">${data.paused ? 'Nothing starts by itself. Backups and the digest still run.' : 'Pause stops every automation at once.'}</span></div>
        <${Button} kind=${data.paused ? 'primary' : 'ghost'} icon=${data.paused ? 'play' : 'pause'} onClick=${() => pause(!data.paused)}>${data.paused ? 'Resume all' : 'Pause all'}</${Button}></div>
    </div>
    ${groups.map((g) => html`<section class="auto-group"><h3>${g}</h3><div class="auto-list">
      ${data.list.filter((x) => x.group === g).map((x) => html`<div key=${x.id} class=${`auto-row${x.on ? ' on' : ''}${data.paused && !x.always && !x.safety ? ' dim' : ''}`}>
        <span class=${`auto-dot${x.safety ? ' safe' : ''}`} />
        <div class="col grow" style="gap:3px;min-width:0">
          <div class="row wrap" style="gap:8px;align-items:baseline"><b>${x.name}</b>${x.outward ? html`<span class="auto-tag">${x.safety ? 'safety switch' : 'sends or posts'}</span>` : null}</div>
          <span class="auto-what">${x.what}</span>
          <span class="auto-meta">${x.detail}${x.hasLast ? ` · Last: ${when(x.last)}` : ''}</span>
          ${x.when ? html`<div class="row wrap auto-when" style="gap:6px;align-items:center"><span class="faint">Every</span><select value=${x.when.day} onChange=${(e) => setWhen(x, { day: Number(e.target.value) })}>${DAYS.map((d, i) => html`<option value=${i}>${d}</option>`)}</select><span class="faint">at</span><input type="time" value=${x.when.at} onChange=${(e) => e.target.value && setWhen(x, { at: e.target.value })} /></div>` : null}
        </div>
        <div class="auto-acts">
          ${x.run ? html`<${Button} size="sm" kind="ghost" icon="refresh" disabled=${busy === x.id || data.paused} onClick=${() => run(x)}>${x.run.label}</${Button}>` : null}
          ${x.edit ? html`<${Button} size="sm" kind="soft" icon="edit" onClick=${() => setEditing(x.edit)}>Edit messages</${Button}>` : html`<${Button} size="sm" kind="ghost" onClick=${() => navigate(x.route)}>Open</${Button}>`}
          ${x.toggle ? html`<${Toggle} on=${x.on} label=${x.name} onChange=${(v) => flip(x, v)} />` : html`<span class="auto-state">${x.always ? 'Always' : x.on ? 'On' : 'Off'}</span>`}
        </div>
      </div>`)}
    </div></section>`)}
    ${editing === 'comms' ? html`<${CommsEditor} onClose=${() => { setEditing(null); reload(); }} />` : null}
  </div>`;
}

/** The client message templates: on/off, send by itself or wait in Approvals, text or email, the words, a preview. */
function CommsEditor({ onClose }) {
  const { data, reload } = useApi('/api/comms/templates', ['settings']);
  const { data: clients } = useApi('/api/clients', []);
  const [sel, setSel] = useState('welcome'); const [draft, setDraft] = useState(null); const [prev, setPrev] = useState(null); const [who, setWho] = useState('');
  if (!data) return null;
  const t = data.templates.find((x) => x.id === sel) || data.templates[0];
  const d = draft && draft.id === t.id ? draft : { id: t.id, subject: t.subject, body: t.body, days: t.days, weeks: t.weeks };
  const patch = (body, ok) => act(() => api.patch(`/api/comms/templates/${t.id}`, body), ok ? { ok } : { sound: 'tap' }).then(reload);
  const preview = async () => { const c = who || clients?.[0]?.id; if (!c) return toast('Add a client first', { kind: 'warn' }); await patch({ subject: d.subject, body: d.body, days: d.days, weeks: d.weeks }); const r = await act(() => api.post(`/api/clients/${c}/comms/${t.id}`, { preview: true })); if (r) setPrev(r); };
  const sendNow = async () => { const c = who; if (!c) return toast('Pick the client to send it to', { kind: 'warn' }); await patch({ subject: d.subject, body: d.body }); act(() => api.post(`/api/clients/${c}/comms/${t.id}`, {}), { ok: (r) => r.message }); };
  return html`<${Modal} title="Client messages" icon="messages" wide onClose=${onClose} footer=${html`<span class="faint grow" style="font-size:var(--fs-xs)">${data.draftsOnly ? 'Drafts only is on: every one of these waits in Approvals, whatever the switch says.' : 'Drafts only is off: templates set to send by themselves go out after the usual checks.'}</span><${Button} kind="primary" onClick=${onClose}>Done</${Button}>`}>
    <div class="cm-grid">
      <div class="cm-list">${data.templates.map((x) => html`<button key=${x.id} class=${'cm-item' + (x.id === t.id ? ' on' : '')} onClick=${() => { setSel(x.id); setDraft(null); setPrev(null); }}><span class=${'auto-dot' + (x.on ? '' : ' off')} style=${{ background: x.on ? 'var(--moss)' : 'var(--line-strong)' }} /><span class="grow" style="min-width:0"><b>${x.name}</b><span class="cm-when">${x.when.replace('{{days}}', x.days || '').replace('{{weeks}}', x.weeks || '')}</span></span>${x.on && x.auto ? html`<span class="badge coral">sends</span>` : null}</button>`)}</div>
      <div class="col" style="gap:10px;min-width:0">
        <div class="row wrap" style="gap:14px;align-items:center"><label class="row" style="gap:6px"><${Toggle} on=${t.on} label="On" onChange=${(v) => patch({ on: v }, `${t.name} ${v ? 'on' : 'off'}`)} /> On</label>
          <label class="row" style="gap:6px"><${Toggle} on=${t.auto} label="Send by itself" onChange=${(v) => patch({ auto: v }, v ? `${t.name} sends by itself (when Drafts only is off)` : `${t.name} waits in Approvals`)} /> Send by itself</label>
          <${Seg} value=${t.channel} onChange=${(v) => patch({ channel: v })} options=${[{ value: 'sms', label: 'Text' }, { value: 'email', label: 'Email' }]} />
          ${t.days != null ? html`<label class="row" style="gap:6px">after <input class="input sm tnum" style="width:64px" type="number" min="1" value=${d.days} onInput=${(e) => setDraft({ ...d, days: Number(e.target.value) })} onBlur=${() => patch({ days: d.days })} /> days</label>` : null}
          ${t.weeks != null ? html`<label class="row" style="gap:6px">every <input class="input sm tnum" style="width:64px" type="number" min="1" value=${d.weeks} onInput=${(e) => setDraft({ ...d, weeks: Number(e.target.value) })} onBlur=${() => patch({ weeks: d.weeks })} /> weeks</label>` : null}</div>
        ${t.channel === 'email' ? html`<${Field} label="Subject" id="cm-s"><input id="cm-s" class="input" value=${d.subject} onInput=${(e) => setDraft({ ...d, subject: e.target.value })} onBlur=${() => patch({ subject: d.subject })} /></${Field}>` : null}
        <${Field} label="Message" id="cm-b"><textarea id="cm-b" class="textarea" rows="9" value=${d.body} onInput=${(e) => setDraft({ ...d, body: e.target.value })} onBlur=${() => patch({ body: d.body })} /></${Field}>
        <div class="faint" style="font-size:var(--fs-xs)">Fill-ins: ${data.placeholders.map((x) => html`<code style="margin-right:6px">{{${x}}}</code>`)}</div>
        <div class="row wrap" style="gap:8px;align-items:center"><select class="select sm" style="width:auto" value=${who} onChange=${(e) => setWho(e.target.value)}><option value="">Pick a client</option>${(clients || []).filter((c) => c.status === 'active').map((c) => html`<option value=${c.id}>${c.name}</option>`)}</select><${Button} size="sm" kind="soft" onClick=${preview}>Preview</${Button}><${Button} size="sm" kind="ghost" icon="send" disabled=${!who} onClick=${sendNow}>Write it for them now</${Button}></div>
        ${prev ? html`<div class="cm-prev"><div class="faint" style="font-size:var(--fs-xs)">To ${prev.to || '(no contact yet)'}</div>${t.channel === 'email' ? html`<b>${prev.subject}</b>` : null}<div style="white-space:pre-wrap">${prev.body}</div></div>` : null}
      </div>
    </div>
  </${Modal}>`;
}
