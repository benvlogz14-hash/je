// The morning brief card on Home: "Good morning, <name>. Here is your day." in five short parts (Schedule, People to
// get back to, Money, To-dos, Heads-up), written by Claude from facts the app counts itself, or by the plain template
// when Claude is not connected ("written without Claude"). Only the signed-in person's own brief is ever shown
// (/api/brief). "What this is based on" opens the facts; Refresh writes it again (at most every 10 minutes);
// Brief settings has the time, on/off and earlier briefs. Everything is drawn as text, never as HTML.

import { html, useState, useEffect } from '/js/lib/html.js';
import { api, useApi } from '/js/lib/api.js';
import { useCss } from '/js/lib/css.js';
import { relTime, time as fmtTime, date as fmtDate } from '/js/lib/format.js';
import { useSession } from '/js/lib/store.js';
import { Card, Button, Badge, Sheet, Toggle, Field, TimeInput, List, ListRow, Skeleton, Icon, toast } from '/js/ui/index.js';

const SECTIONS = ['Schedule', 'People to get back to', 'Money', 'To-dos', 'Heads-up'];
const ICON = { Schedule: 'calendar-days', 'People to get back to': 'mail', Money: 'hand-coins', 'To-dos': 'list-checks', 'Heads-up': 'megaphone' };
const hideKey = (id) => `hq.brief.hidden.${id}`;

/** The brief's text as headings and bullet lines (plain text only). */
export function BriefText({ text, big }) {
  const lines = String(text || '').split('\n');
  const out = [];
  let list = null;
  const flush = () => { if (list) { out.push(html`<ul class="brief-list">${list}</ul>`); list = null; } };
  lines.forEach((raw, i) => {
    const l = raw.trim();
    if (!l) { flush(); return; }
    if (i === 0 && l.startsWith('Good morning')) { out.push(html`<p class=${big ? 'brief-hello brief-hello--big' : 'brief-hello'}>${l}</p>`); return; }
    const h = l.replace(/:$/, '');
    if (SECTIONS.includes(h)) {
      flush();
      out.push(html`<h3 class="brief-h"><${Icon} name=${ICON[h]} size=${16} /> ${h}</h3>`);
      return;
    }
    if (l.startsWith('- ')) { (list = list || []).push(html`<li>${l.slice(2)}</li>`); return; }
    flush();
    out.push(html`<p class="brief-p">${l}</p>`);
  });
  flush();
  return html`<div class="brief-text">${out}</div>`;
}

function Facts({ facts }) {
  if (!facts || !facts.sections) return null;
  return html`<div class="brief-facts">
    <p class="brief-muted">Counted by Campaign HQ for ${facts.day_label}. Claude may only use these; if its wording adds anything else, the plain version is used instead.</p>
    ${facts.sections.map((s) => html`<div class="brief-facts__sec" key=${s.title}>
      <strong>${s.title}</strong>
      <ul>${s.lines.map((l, i) => html`<li key=${i}>${l}</li>`)}</ul>
    </div>`)}
  </div>`;
}

function Settings({ open, onClose, d, reload, openBrief }) {
  const [on, setOn] = useState(d.prefs.on);
  const [at, setAt] = useState(d.prefs.at);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      await api.patch('/api/brief/prefs', { on, at: at || '07:00' });
      toast(on ? `Your brief will be ready at ${at} each morning` : 'Morning brief turned off', { tone: 'good' });
      reload();
      onClose();
    } finally { setBusy(false); }
  };
  return html`<${Sheet} open=${open} onClose=${onClose} title="Morning brief" subtitle="A short note about your day, ready each morning."
    footer=${html`<${Button} variant="ghost" onClick=${onClose}>Cancel<//><${Button} variant="primary" loading=${busy} onClick=${save}>Save<//>`}>
    <div class="brief-settings">
      <${Toggle} checked=${on} onChange=${setOn} label="Write me a brief every morning" hint="Only you can read your brief." />
      <${Field} label="Ready by" hint="In the campaign's time zone."><${TimeInput} value=${at} onChange=${setAt} /><//>
      ${d.history && d.history.length > 1 && html`<div>
        <p class="brief-mini">Earlier briefs</p>
        <${List} inset>
          ${d.history.slice(0, 14).map((h) => html`<${ListRow} key=${h.id} title=${fmtDate(h.written_at)} subtitle=${`${fmtTime(h.written_at)} · ${h.by === 'claude' ? 'by Claude' : 'written without Claude'}`}
            chevron onClick=${() => { openBrief(h.id); onClose(); }} />`)}
        <//>
      </div>`}
    </div>
  <//>`;
}

/** The card. `big` is the candidate's simple view. Nothing shows for someone who has never turned the brief on. */
export function BriefCard({ big }) {
  useCss('/css/pages/brief.css');
  const ok = useSession().can('use_team');
  const r = useApi(ok ? '/api/brief' : null, { live: ['brief.changed'], quiet: true, skip: !ok });
  const [showFacts, setShowFacts] = useState(false);
  const [settings, setSettings] = useState(false);
  const [busy, setBusy] = useState(false);
  const [picked, setPicked] = useState(null);
  const [, force] = useState(0);
  const d = r.data;
  // The button comes back by itself once the ten minutes are up.
  const next = d && d.next_refresh_at;
  useEffect(() => {
    const left = next ? Date.parse(next) - Date.now() : 0;
    if (left <= 0) return undefined;
    const t = setTimeout(() => force((n) => n + 1), left + 500);
    return () => clearTimeout(t);
  }, [next]);
  if (!ok || r.error) return null;
  if (!d) return html`<${Card} class="brief-card"><${Skeleton} lines=${5} /><//>`;
  const b = picked || d.brief;
  if (!b && !d.prefs.on) return null;

  const refresh = async () => {
    setBusy(true);
    try {
      const v = await api.post('/api/brief/refresh', {});
      setPicked(null);
      r.set((x) => ({ ...x, brief: v.brief }));
      r.reload();
      toast('Your brief is up to date', { tone: 'good' });
    } catch { r.reload(); /* the reason is already on screen */ } finally { setBusy(false); }
  };
  const openBrief = async (id) => { setPicked(await api.get(`/api/brief/${id}`)); };
  const waitLeft = d.next_refresh_at && new Date(d.next_refresh_at) > new Date();
  const hidden = b && !picked && localStorage.getItem(hideKey(b.id)) === '1';
  const settingsBtn = html`<${Button} variant="ghost" size="sm" icon="settings" onClick=${() => setSettings(true)}>Brief settings<//>`;
  const sheet = settings && html`<${Settings} open=${settings} onClose=${() => setSettings(false)} d=${d} reload=${r.reload} openBrief=${openBrief} />`;

  if (!b) {
    return html`<${Card} class="brief-card" tone="sky" icon="sun" title="Your morning brief" subtitle=${`Ready each morning at ${d.prefs.at}`}>
      <p class="brief-p">A short note about your day: your schedule, people to get back to, money and to-dos.</p>
      <div class="brief-actions"><${Button} variant="primary" icon="sparkles" loading=${busy} onClick=${refresh}>Brief me now<//>${settingsBtn}</div>
      ${sheet}
    <//>`;
  }
  if (hidden) {
    return html`<div class="brief-slim">
      <${Icon} name="sun" size=${18} /><span>Your morning brief for ${fmtDate(b.written_at)}</span>
      <${Button} size="sm" onClick=${() => { localStorage.removeItem(hideKey(b.id)); force((n) => n + 1); }}>Read it again<//>
    </div>`;
  }
  const old = !picked && !d.is_today;
  const by = b.by === 'claude' ? html`<${Badge} tone="info">Written by Claude<//>` : html`<${Badge} tone="neutral">Written without Claude<//>`;
  return html`<${Card} class=${big ? 'brief-card brief-card--big' : 'brief-card'} tone="sky" icon="sun"
      title=${picked ? `Your brief from ${fmtDate(b.written_at)}` : old ? 'Your last brief' : 'Your morning brief'}
      subtitle=${html`<span class="brief-sub">${relTime(b.written_at)} ${by}</span>`}
      action=${html`<${Button} variant="ghost" size="sm" icon="check" onClick=${() => { if (picked) setPicked(null); else { localStorage.setItem(hideKey(b.id), '1'); force((n) => n + 1); } }}>${picked ? 'Back to today' : 'Done for now'}<//>`}>
    ${old && html`<p class="brief-muted">Today's brief is not written yet.</p>`}
    <${BriefText} text=${b.text} big=${big} />
    <div class="brief-actions">
      <${Button} icon="refresh-cw" loading=${busy} disabled=${waitLeft} onClick=${refresh}>${waitLeft ? 'Refreshed just now' : d.is_today ? 'Refresh' : 'Brief me now'}<//>
      <${Button} variant="ghost" icon=${showFacts ? 'chevron-down' : 'chevron-right'} aria-expanded=${showFacts} onClick=${() => setShowFacts(!showFacts)}>What this is based on<//>
      ${settingsBtn}
    </div>
    ${showFacts && html`<${Facts} facts=${b.facts} />`}
    ${sheet}
  <//>`;
}
