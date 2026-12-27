// Automations: everything Euclidean does by itself, in one place (sidebar → Automations).
// Switches here turn on or off work that stays inside the app. Anything that sends, posts or writes to an outside
// account is shown with its state and opens its own page, where its safety checks are.
import { html, useState, useEffect, useApi, navigate, Button, Toggle, act, toast, Modal, Field, Seg, confirmDialog } from '../lib/ui.js';
import { api } from '../lib/api.js';
import { Icon } from '../lib/icons.js';

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** What a Run now / Check now button did, in plain words (each one answers differently). */
function ranText(x, r = {}) {
  if (r.message) return r.message;
  if (x.id === 'watch') return r.busy ? 'HAL is already reading the news. It shows up in his chat when he is done.' : (r.stories || r.leads) ? `HAL found ${r.stories} new stor${r.stories === 1 ? 'y' : 'ies'} and ${r.leads} possible lead${r.leads === 1 ? '' : 's'}. They're in his chat.` : 'HAL found nothing new since his last look.';
  if (x.id === 'inbox') { const n = (r.imported || []).length; return n ? `Brought in ${n} video${n === 1 ? '' : 's'} from the Drive folder.` : 'No new videos in the Drive folder.'; }
  if (x.id === 'analytics') return 'Data Bot is reading the numbers now. Analytics updates when it finishes.';
  if (x.id === 'calendar') return r.error ? `Google Calendar: ${r.error}` : 'Calendar synced with Google.';
  return `${x.name}: done`;
}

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
  // act() shows the error itself; the catch only keeps a failed call from leaving the button stuck or an unhandled error.
  const flip = (x, v) => act(() => api.post(`/api/automations/${x.id}`, { on: v }), { ok: `${x.name} ${v ? 'on' : 'off'}` }).catch(() => {}).finally(reload);
  const run = (x) => { setBusy(x.id); act(() => api.post(x.run.post, x.run.body || {}), { ok: (r) => ranText(x, r) }).catch(() => {}).finally(() => { setBusy(''); reload(); }); };
  const setWhen = (x, patch) => { const w = { day: x.when.day, at: x.when.at, ...patch }; const [a, b] = x.when.key.split('.'); act(() => api.patch('/api/settings', { [a]: { [b]: w } }), { ok: `${x.name}: ${DAYS[w.day]}s at ${w.at}${x.on ? '' : '. Switch it on to start.'}` }).catch(() => {}).finally(reload); };
  const pause = (v) => act(() => api.post('/api/automations/pause', { paused: v }), { ok: v ? 'Every automation is paused. Jobs already running carry on.' : 'Automations back on.' }).catch(() => {}).finally(reload);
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
          ${x.when ? html`<div class="row wrap auto-when" style="gap:6px;align-items:center"><span class="faint">Every</span><select class="select sm" aria-label="Day" value=${x.when.day} onChange=${(e) => setWhen(x, { day: Number(e.target.value) })}>${DAYS.map((d, i) => html`<option value=${i}>${d}</option>`)}</select><span class="faint">at</span><input class="input sm" type="time" aria-label="Time" value=${x.when.at} onChange=${(e) => e.target.value && setWhen(x, { at: e.target.value })} /></div>` : null}
        </div>
        <div class="auto-acts">
          ${x.run ? html`<${Button} size="sm" kind="ghost" icon="refresh" disabled=${busy === x.id} title=${data.paused ? `${x.run.label}: runs once now, even while everything is paused` : ''} onClick=${() => run(x)}>${busy === x.id ? 'Working…' : x.run.label}</${Button}>` : null}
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
  // On a phone the list is one sideways row: keep the picked one in view.
  useEffect(() => { document.querySelector('.cm-item.on')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' }); }, [sel, !!data]);
  if (!data) return null;
  const t = data.templates.find((x) => x.id === sel) || data.templates[0];
  const d = draft && draft.id === t.id ? draft : { id: t.id, subject: t.subject, body: t.body, days: t.days, weeks: t.weeks };
  const active = (clients || []).filter((c) => c.status === 'active');
  const patch = (body, ok) => act(() => api.patch(`/api/comms/templates/${t.id}`, body), ok ? { ok } : { sound: 'tap' }).then(reload);
  // Saves what's typed, then shows it filled in for the picked client (or the first active one).
  const preview = async () => { const c = who || active[0]?.id; if (!c) return toast('Add an active client first (Clients → New client), then preview it for them.', { kind: 'warn' }); try { await patch({ subject: d.subject, body: d.body, days: d.days, weeks: d.weeks }); const r = await act(() => api.post(`/api/clients/${c}/comms/${t.id}`, { preview: true })); if (r) setPrev({ ...r, client: active.find((x) => x.id === c)?.name || '' }); } catch { /* act showed it */ } };
  // Puts {{name}} into the message where the cursor is (the subject when that box has the cursor), then saves.
  const insertFill = (x) => {
    const el = document.activeElement?.id === 'cm-s' ? document.getElementById('cm-s') : document.getElementById('cm-b'); if (!el) return;
    const key = el.id === 'cm-s' ? 'subject' : 'body'; const cur = d[key] || ''; const a = el.selectionStart ?? cur.length; const b = el.selectionEnd ?? a;
    const next = cur.slice(0, a) + `{{${x}}}` + cur.slice(b); setDraft({ ...d, [key]: next }); patch({ [key]: next }).catch(() => {});
    requestAnimationFrame(() => { el.focus(); const p = a + x.length + 4; try { el.setSelectionRange(p, p); } catch { /* ignore */ } });
  };
  // Only sends when this template is set to send by itself and Drafts only is off; otherwise it's a draft in Approvals.
  const sends = !!t.auto && !data.draftsOnly;
  const sendNow = async () => {
    const c = who; if (!c) return toast('Pick the client first', { kind: 'warn' });
    const name = active.find((x) => x.id === c)?.name || 'this client';
    if (sends && !(await confirmDialog({ title: `Send to ${name} now?`, text: `"${t.name}" is set to send by itself and Drafts only is off, so this goes out right away (after the usual checks: opt-outs, quiet hours, the hourly limit and Test mode).`, confirm: 'Send it' }))) return;
    try { await patch({ subject: d.subject, body: d.body }); await act(() => api.post(`/api/clients/${c}/comms/${t.id}`, {}), { ok: (r) => r.message }); } catch { /* act showed it */ }
  };
  return html`<${Modal} title="Client messages" icon="messages" wide onClose=${onClose} footer=${html`<span class="faint grow" style="font-size:var(--fs-xs)">${data.draftsOnly ? 'Drafts only is on: every one of these waits in Approvals, whatever the switch says.' : 'Drafts only is off: templates set to send by themselves go out after the usual checks.'}</span><${Button} kind="primary" onClick=${onClose}>Done</${Button}>`}>
    <div class="cm-grid">
      <div class="cm-list">${data.templates.map((x) => html`<button key=${x.id} class=${'cm-item' + (x.id === t.id ? ' on' : '')} onClick=${() => { setSel(x.id); setDraft(null); setPrev(null); }}><span class=${'auto-dot' + (x.on ? '' : ' off')} style=${{ background: x.on ? 'var(--moss)' : 'var(--line-strong)' }} /><span class="grow" style="min-width:0"><b>${x.name}</b><span class="cm-when">${x.when.replace('{{days}}', x.days || '').replace('{{weeks}}', x.weeks || '')}</span></span>${x.on && x.auto ? html`<span class="badge coral">sends</span>` : null}</button>`)}</div>
      <div class="col" style="gap:10px;min-width:0">
        <div class="row wrap" style="gap:14px;align-items:center"><label class="row" style="gap:6px"><${Toggle} on=${t.on} label="On" onChange=${(v) => patch({ on: v }, `${t.name} ${v ? 'on' : 'off'}`).catch(() => {})} /> On</label>
          <label class="row" style="gap:6px"><${Toggle} on=${t.auto} label="Send by itself" onChange=${(v) => patch({ auto: v }, v ? (data.draftsOnly ? `${t.name} will send by itself once Drafts only is off. For now it still waits in Approvals.` : `${t.name} sends by itself after the usual checks`) : `${t.name} waits in Approvals`).catch(() => {})} /> Send by itself</label>
          <${Seg} value=${t.channel} onChange=${(v) => { setPrev(null); patch({ channel: v }).catch(() => {}); }} options=${[{ value: 'sms', label: 'Text' }, { value: 'email', label: 'Email' }]} />
          ${t.days != null ? html`<label class="row" style="gap:6px">after <input class="input sm tnum" style="width:64px" type="number" min="1" value=${d.days} onInput=${(e) => setDraft({ ...d, days: Number(e.target.value) })} onBlur=${() => patch({ days: d.days }).catch(() => {})} /> days</label>` : null}
          ${t.weeks != null ? html`<label class="row" style="gap:6px">every <input class="input sm tnum" style="width:64px" type="number" min="1" value=${d.weeks} onInput=${(e) => setDraft({ ...d, weeks: Number(e.target.value) })} onBlur=${() => patch({ weeks: d.weeks }).catch(() => {})} /> weeks</label>` : null}</div>
        ${t.channel === 'email' ? html`<${Field} label="Subject" id="cm-s"><input id="cm-s" class="input" value=${d.subject} onInput=${(e) => setDraft({ ...d, subject: e.target.value })} onBlur=${() => d.subject !== t.subject && patch({ subject: d.subject }).catch(() => {})} /></${Field}>` : null}
        <${Field} label="Message" id="cm-b"><textarea id="cm-b" class="textarea" rows="9" value=${d.body} onInput=${(e) => setDraft({ ...d, body: e.target.value })} onBlur=${() => d.body !== t.body && patch({ body: d.body }).catch(() => {})} /></${Field}>
        <div class="row wrap" style="gap:8px;align-items:center"><div class="faint cm-fills" style="font-size:var(--fs-xs)">Fill-ins (click one to add it where the cursor is): ${data.placeholders.map((x) => html`<button type="button" class="cm-fill" title=${`Add {{${x}}} to the message`} onMouseDown=${(e) => e.preventDefault()} onClick=${() => insertFill(x)}>{{${x}}}</button>`)}</div>
          ${t.custom ? html`<${Button} size="sm" kind="ghost" icon="undo" onClick=${async () => { if (!(await confirmDialog({ title: 'Put back the original words?', text: `Your own subject and message for "${t.name}" are replaced with the built-in ones. The switches stay as they are.`, confirm: 'Put them back', kind: 'primary' }))) return; setDraft(null); setPrev(null); patch({ reset: true }, 'Original words back').catch(() => {}); }}>Put back the original words</${Button}>` : null}</div>
        <div class="row wrap" style="gap:8px;align-items:center"><select class="select sm" style="width:auto;max-width:100%" value=${who} onChange=${(e) => { setWho(e.target.value); setPrev(null); }}><option value="">${active.length ? 'Pick a client' : 'No active clients yet'}</option>${active.map((c) => html`<option value=${c.id}>${c.name}</option>`)}</select><${Button} size="sm" kind="soft" onClick=${preview}>Preview</${Button}><${Button} size="sm" kind="ghost" icon="send" disabled=${!who} title=${who ? '' : 'Pick a client first'} onClick=${sendNow}>${sends ? 'Send it to them now' : 'Draft it for them now'}</${Button}></div>
        ${prev ? html`<div class="cm-prev"><div class="faint" style="font-size:var(--fs-xs)">${prev.client ? `For ${prev.client} · ` : ''}${prev.to ? `To ${prev.to}${prev.address ? ` (${prev.channel === 'sms' ? 'text to' : 'email to'} ${prev.address})` : ''}` : 'No contact yet'}</div>${prev.note ? html`<div class="notice gold" style="font-size:var(--fs-xs)">${prev.note}</div>` : null}${(prev.channel || t.channel) === 'email' ? html`<b>${prev.subject}</b>` : null}<div style="white-space:pre-wrap;overflow-wrap:anywhere">${prev.body}</div></div>` : null}
      </div>
    </div>
  </${Modal}>`;
}
