// Call time, taken by the hand. When a call time block starts, CallTakeover covers the screen of the person it is for
// with one big button that opens ActBlue's own Call Time: in a floating window inside the desktop app (callwindow.js), in
// a separate window in a browser. When they come back it asks one thing: how many calls. TeamCalls (on the team's Home) shows what happened. Server: crates/schedule/src/calls.rs.

import { html, useState, useEffect, useRef } from '/js/lib/html.js';
import { api, useApi } from '/js/lib/api.js';
import { useLive } from '/js/lib/live.js';
import { useCss } from '/js/lib/css.js';
import { useSession } from '/js/lib/store.js';
import { plural } from '/js/lib/format.js';
import { Portal, Button, IconButton, Icon, Card, List, ListRow, Badge, Sheet, Field, Input, Textarea, Toggle, toast } from '/js/ui/index.js';
import { useFocusTrap, useScrollLock } from '/js/ui/base.js';
import { Outcomes } from '/js/pages/followups/outcomes.js';
import { openFollowups } from '/js/pages/followups/shared.js';
import { CallWindow, inApp } from '/js/pages/schedule/callwindow.js';

const NOW = '/api/schedule/calls/now';
const CHANGED = 'hq:calls'; // this page's own news: another part of it changed a session

const poke = (detail) => window.dispatchEvent(new CustomEvent(CHANGED, { detail }));

/** What to show right now. Asks again every half minute (a block starts by the clock), and when the window is looked at. */
function useCalls(on) {
  const r = useApi(on ? NOW : null, { skip: !on, quiet: true, live: ['schedule.event.changed'] });
  const [own, setOwn] = useState(null);
  useEffect(() => { setOwn(null); }, [r.data]);
  useEffect(() => {
    if (!on) return undefined;
    const again = () => { if (!document.hidden) r.reload(); };
    const t = setInterval(again, 30000);
    const mine = (e) => (e.detail ? setOwn(e.detail) : r.reload());
    window.addEventListener('focus', again);
    window.addEventListener(CHANGED, mine);
    return () => { clearInterval(t); window.removeEventListener('focus', again); window.removeEventListener(CHANGED, mine); };
  }, [on, r.reload]);
  return own || r.data;
}

let win = null;
/** ActBlue inside the desktop app; in a browser, a window over Campaign HQ (a tab on a phone). Must run straight from a press, or browsers block it. */
function openActBlue(url) {
  if (inApp()) { window.dispatchEvent(new CustomEvent('hq:calls-window', { detail: url })); return true; }
  if (win && !win.closed) { try { win.focus(); return true; } catch { /* open a new one */ } }
  const phone = matchMedia('(pointer: coarse)').matches || innerWidth < 900;
  const w = Math.min(1180, Math.round(screen.availWidth * 0.86));
  const h = Math.round(screen.availHeight * 0.88);
  const size = phone ? '' : `popup=yes,left=${(screen.availLeft || 0) + Math.round((screen.availWidth - w) / 2)},top=${(screen.availTop || 0) + Math.round((screen.availHeight - h) / 2)},width=${w},height=${h}`;
  win = window.open(url, '_blank', size);
  if (win) { try { win.opener = null; } catch { /* already another site */ } }
  return !!win;
}

async function send(path, body) {
  const v = await api.post(`/api/schedule/calls/${path}`, body);
  poke(v);
  return v;
}

const FRONT = 'https://secure.actblue.com/'; // before the server has answered
const SOON = 30 * 60000;

/**
 * Straight to ActBlue, from any Call time button. It counts for today's block only when that block is on or about to
 * start: calls made in the morning must not use up the evening's block.
 */
async function startCalls(d) {
  const b = d && d.block;
  const now = b && (!b.start_at || Date.parse(b.start_at) - Date.now() < SOON);
  if (!openActBlue((d && d.url) || FRONT)) toast('Your browser stopped the ActBlue window. Press "Open it here".', { tone: 'warn' });
  try { await send('start', { event_id: now ? b.event_id : null }); } catch { /* toast */ }
}

/** Covers the screen when it is time to call. Mounted once by the app, on every page. */
export function CallTakeover() {
  const session = useSession();
  const mine = session.can('use_call_time');
  const d = useCalls(mine);
  const [small, setSmall] = useState(null); // the session they put aside for now
  const [sample, setSample] = useState(null);
  useEffect(() => {
    const show = (e) => setSample(e.detail);
    window.addEventListener('hq:calls-sample', show);
    return () => window.removeEventListener('hq:calls-sample', show);
  }, []);
  const [float, setFloat] = useState(null); // ActBlue open inside the app: { url, small }
  useEffect(() => {
    const open = (e) => setFloat((f) => ({ url: f ? f.url : e.detail, small: false }));
    window.addEventListener('hq:calls-window', open);
    return () => window.removeEventListener('hq:calls-window', open);
  }, []);
  const latest = useRef(null);
  latest.current = d;
  useEffect(() => {
    if (!mine) return undefined;
    const go = () => { setSmall(null); startCalls(latest.current); };
    window.addEventListener('hq:calls-start', go);
    return () => window.removeEventListener('hq:calls-start', go);
  }, [mine]);
  if (sample) return html`<${Screen} d=${sample} sample onSample=${setSample} />`;
  // A number counted beside ActBlue finishes call time there and then. With none, the full screen asks, as before.
  const done = async (calls) => {
    setFloat(null);
    const s = latest.current && latest.current.session;
    if (calls && s) { try { await send('finish', { id: s.id, calls }); toast(`${plural(calls, 'call')}. Nice work.`, { tone: 'good' }); } catch { /* toast */ } }
    if (calls) await openFollowups();
  };
  if (float && mine) {
    return html`<${CallWindow} url=${float.url} small=${float.small} lock=${session.user?.role === 'candidate'}
      onSmall=${(v) => setFloat({ ...float, small: v !== false })} onDone=${done} />`;
  }
  if (!d || !d.show) return null;
  const sid = d.session && d.session.id;
  if (d.show === 'calling' && small === sid) {
    return html`<${Portal}><div class="calls-pill" data-tone="mint" role="status">
      <${Icon} name="phone" size=${18} /><span>Call time is on</span>
      <${Button} size="sm" variant="primary" onClick=${() => setSmall(null)}>I'm done<//>
    </div><//>`;
  }
  return html`<${Screen} key=${(d.block && d.block.event_id) || sid} d=${d} onHide=${() => setSmall(sid)} />`;
}

function Screen({ d, sample, onSample, onHide }) {
  useCss('/css/pages/schedule-calls.css');
  const session = useSession();
  const box = useRef(null);
  const [busy, setBusy] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [why, setWhy] = useState(null);
  // Hiding this screen, or coming back from ActBlue on a phone, loses neither the number nor the names.
  const kept = `hq.calls.${d.session && d.session.id}`;
  const [calls, setCalls] = useState(() => { try { return (!sample && Number(sessionStorage.getItem(kept))) || 0; } catch { return 0; } });
  useEffect(() => { if (!sample && d.session) { try { sessionStorage.setItem(kept, String(calls)); } catch { /* only for this visit */ } } }, [calls]);
  const [logged, setLogged] = useState(0);
  const [naming, setNaming] = useState(false);
  const calling = d.show === 'calling';
  const event_id = d.block && d.block.event_id;
  useEffect(() => {
    if (sample || !calling) return;
    api.get('/api/followups/today', null, { quiet: true }).then((r) => { const n = r.items.length; setLogged(n); setCalls((c) => Math.max(c, n)); }, () => {});
  }, [calling]);
  const run = async (path, body) => {
    setBusy(true);
    try { await send(path, body); } catch { /* toast */ }
    setBusy(false);
  };
  const later = () => { if (sample) onSample(null); else if (calling) onHide(); else run('later', { event_id }); };
  useFocusTrap(box, true, later);
  useScrollLock(true);
  const start = () => {
    if (sample) { onSample({ ...d, show: 'calling' }); return; }
    setBlocked(!openActBlue(d.url));
    if (!calling) run('start', { event_id });
  };
  const finish = async () => {
    if (sample) { onSample(null); return; }
    setBusy(true);
    try { await send('finish', { id: d.session.id, calls }); } catch { setBusy(false); return; }
    win = null;
    toast(calls ? `${plural(calls, 'call')}. Nice work.` : 'Saved', { tone: 'good' });
    if (logged) await openFollowups();
  };
  const first = session.user && !sample ? session.user.name.split(' ')[0] : d.who || '';
  const step = (n) => setCalls((c) => Math.max(logged, Math.min(500, c + n)));

  return html`<${Portal}><div class="calls-screen" data-tone="mint" role="dialog" aria-modal="true" aria-labelledby="calls-title" ref=${box}>
    ${sample && html`<div class="calls-screen__sample">This is what ${d.who} sees. Nothing is saved.
      <${Button} size="sm" onClick=${() => onSample(null)}>Close<//></div>`}
    <div class="calls-screen__in">
      <span class="calls-screen__icon"><${Icon} name="phone" size=${44} /></span>
      ${calling ? html`
        <h1 id="calls-title">How many calls did you make?</h1>
        <p>${!sample && !inApp() ? 'ActBlue opened in its own window. ' : ''}Answer this when you are finished. Your notes stay in ActBlue.</p>
        <div class="calls-count">
          <${IconButton} icon="minus" label="One less" size="lg" disabled=${calls <= logged} onClick=${() => step(-1)} />
          <input class="calls-count__n" type="text" inputmode="numeric" aria-label="How many calls" value=${calls}
            onFocus=${(e) => e.currentTarget.select()} onInput=${(e) => setCalls(Math.min(500, Number(e.currentTarget.value.replace(/\D/g, '')) || 0))} />
          <${IconButton} icon="plus" label="One more" size="lg" onClick=${() => step(1)} />
        </div>
        ${!sample && (naming || logged > 0
          ? html`<div class="fu-wrap" data-tone="peach"><${Outcomes} onLogged=${(n) => { setLogged((x) => Math.max(0, x + n)); setCalls((c) => Math.max(0, c + n)); }}
              onCount=${(n) => { setLogged(n); setCalls((c) => Math.max(c, n)); }} /></div>`
          : html`<${Button} size="lg" icon="pencil" onClick=${() => setNaming(true)}>Write down who you called<//>`)}
        <${Button} size="lg" variant="primary" icon="check" class="calls-big" loading=${busy} onClick=${finish}>I'm done<//>
        <div class="calls-more">
          <${Button} variant="ghost" icon="external-link" onClick=${start}>Go back to ActBlue<//>
          <${Button} variant="ghost" onClick=${later}>Hide this for now<//>
        </div>`
      : why !== null ? html`
        <h1 id="calls-title">Can't call today?</h1>
        <p>Your team will be told, so nobody has to ask.</p>
        <${Field} label="Why" optional class="calls-why"><${Textarea} value=${why} onInput=${setWhy} rows=${2} maxLength=${200} data-autofocus /><//>
        <${Button} size="lg" variant="primary" class="calls-big" loading=${busy} onClick=${() => (sample ? onSample(null) : run('skip', { event_id, reason: why }))}>Tell the team<//>
        <div class="calls-more"><${Button} variant="ghost" icon="arrow-left" onClick=${() => setWhy(null)}>Go back<//></div>`
      : html`
        <h1 id="calls-title">${first ? `${first}, it's` : "It's"} time to make your calls</h1>
        <p>${d.block ? `${d.block.start} to ${d.block.end}. ` : ''}Press the button to open ActBlue.</p>
        <${Button} size="lg" variant="primary" icon="phone" class="calls-big" loading=${busy} onClick=${start} data-autofocus>Start my calls<//>
        <p class="calls-screen__hint">If it asks you to sign in, use your ActBlue email and password.${d.url_set ? '' : ' Then press Call Time in the menu on the left.'}</p>
        <div class="calls-more">
          <${Button} variant="ghost" icon="clock" disabled=${busy} onClick=${later}>In 10 minutes<//>
          <${Button} variant="ghost" onClick=${() => setWhy('')}>I can't today<//>
        </div>`}
      ${(blocked || (calling && !sample && !inApp())) && html`<p class="calls-screen__hint">${blocked ? 'Your browser stopped the window. ' : 'Did ActBlue not open? '}
        <a href=${d.url} target="_blank" rel="noopener noreferrer">Open it here</a></p>`}
    </div>
  </div><//>`;
}

/** The candidate's own card: when call time is, and a button to start now. */
export function MyCalls() {
  useCss('/css/pages/schedule-calls.css');
  const session = useSession();
  const d = useCalls(session.can('use_call_time'));
  const [busy, setBusy] = useState(false);
  if (!d) return null;
  const b = d.block;
  const start = async () => {
    setBusy(true);
    await startCalls(d);
    setBusy(false);
  };
  return html`<${Card} title="Call time" icon="phone" iconTone="mint" class="calls-mine"
      subtitle=${b ? `Today, ${b.start} to ${b.end}` : 'Nothing more set for today'}>
    <${Button} size="lg" variant="primary" tone="mint" icon="phone" class="calls-big" loading=${busy} onClick=${start}>Start my calls<//>
    <p class="calls-note">Opens Call Time in ActBlue.</p>
  <//>`;
}

const STATE = {
  done: (x) => [plural(x.calls || 0, 'call'), 'good'],
  calling: () => ['Calling now', 'info'],
  waiting: () => ['Not started', 'warn'],
  missed: () => ['Missed', 'bad'],
  skipped: () => ["Couldn't", 'warn'],
  no_count: () => ['No number given', 'warn'],
  upcoming: () => ['Coming up', 'neutral'],
};
const dayName = (date, today) => (date === today ? 'Today' : new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' }));

/** For the people who run the campaign: did the calls happen? */
export function TeamCalls() {
  useCss('/css/pages/schedule-calls.css');
  const r = useApi('/api/schedule/calls/team', { quiet: true, live: ['schedule.event.changed'] });
  const [open, setOpen] = useState(false);
  useLive('notify.new', () => r.reload());
  useEffect(() => { const t = setInterval(() => { if (!document.hidden) r.reload(); }, 60000); return () => clearInterval(t); }, [r.reload]);
  const d = r.data;
  if (!d) return null;
  const last = d.items.slice(0, 5);
  return html`<${Card} title="Call time" icon="phone" iconTone="mint" class="calls-team"
      subtitle=${d.items.length ? `${plural(d.calls, 'call')} in the last 7 days` : `Did ${d.who} make the calls?`}
      action=${d.can_edit && html`<${IconButton} icon="settings" size="sm" label="Set up call time" onClick=${() => setOpen(true)} />`}>
    ${last.length ? html`<${List}>
      ${last.map((x, i) => {
        const [words, tone] = (STATE[x.state] || STATE.upcoming)(x);
        return html`<${ListRow} key=${x.event_id || i} title=${dayName(x.date, d.today)}
          subtitle=${x.reason ? `${x.who}: ${x.reason}` : `${x.who}, ${x.start} to ${x.end}`} trailing=${html`<${Badge} tone=${tone}>${words}<//>`} />`;
      })}
    <//>`
    : html`<p class="calls-note">Put a call time block on the schedule. When it starts, it fills ${d.who}'s screen with one button that opens ActBlue.</p>
      ${d.can_edit && html`<${Button} size="sm" href="/schedule/routines" icon="calendar-plus">Add call time<//>`}`}
    ${open && html`<${CallSetup} d=${d} onClose=${() => { setOpen(false); r.reload(); }} />`}
  <//>`;
}

function CallSetup({ d, onClose }) {
  const [on, setOn] = useState(d.settings.on);
  const [url, setUrl] = useState(d.settings.url || '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true); setError('');
    try {
      await api.patch('/api/schedule/calls/settings', { on, url }, { quiet: true });
      toast('Saved', { tone: 'good' });
      onClose();
    } catch (e) { setError(e.message || 'That did not save. Please try again.'); }
    setBusy(false);
  };
  const look = () => {
    onClose();
    window.dispatchEvent(new CustomEvent('hq:calls-sample', { detail: { show: 'ask', who: d.who, url_set: !!d.settings.url, url: d.settings.url || d.settings.default_url, block: { start: '10:00 AM', end: '12:00 PM' } } }));
  };
  return html`<${Sheet} open onClose=${onClose} title="Call time" subtitle=${`What ${d.who} sees when it is time to call`} size="sm"
      footer=${html`<${Button} onClick=${look} icon="eye">See the screen<//><${Button} variant="primary" loading=${busy} onClick=${save}>Save<//>`}>
    <div class="calls-setup">
      <${Toggle} checked=${on} onChange=${setOn} label="Fill the screen when call time starts" hint="Campaign HQ has to be open on that computer or phone." />
      <${Field} label="ActBlue Call Time address" optional error=${error}
        hint=${`In ActBlue, open Call Time, open the list ${d.who} should call, copy the address at the top of the browser and paste it here. The button then opens that list. Left empty, the ActBlue front page opens.`}>
        <${Input} type="url" value=${url} onInput=${setUrl} placeholder="https://secure.actblue.com/..." autocomplete="off" />
      <//>
    </div>
  <//>`;
}
