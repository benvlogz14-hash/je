// The candidate's calendar and Google: one line at the top of the simple calendar with a large green Refresh, and a sheet
// that connects Google Calendar in plain steps. Two ways in: signing in with Google (both ways, needs the campaign's own
// Google sign-in, which the team makes once), or pasting the calendar's secret address (shows her events here).

import { html, useState, useEffect, useRef } from '/js/lib/html.js';
import { api, useApi } from '/js/lib/api.js';
import { relTime } from '/js/lib/format.js';
import { setQuery } from '/js/lib/router.js';
import { Button, Sheet, Field, Input, Icon, Callout, confirm, cx, toast, usePhone } from '/js/ui/index.js';

const LIVE = ['schedule.event.changed'];
const SETTINGS = 'https://calendar.google.com/calendar/u/0/r/settings';
let lastLook = 0;

/** The box at the top of the candidate's calendar: Add, the full calendar (or `back` to the list), Refresh, then how
 *  Google Calendar is doing. `onAdd` is missing for someone who may not add. */
export function CalendarLine({ onAdd, back }) {
  const phone = usePhone();
  const g = useApi('/api/schedule/google', { live: LIVE, quiet: true });
  const l = useApi('/api/schedule/calendars', { live: LIVE, quiet: true });
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState(null); // { ok, text }
  const c = g.data;
  const links = ((l.data && l.data.items) || []).filter((x) => x.provider === 'ical');
  const on = c && (c.connected || links.length > 0);

  const refresh = async (quiet) => {
    if (busy) return;
    if (!quiet) { setBusy(true); setSaid(null); }
    lastLook = Date.now();
    try {
      const r = await api.post('/api/schedule/refresh', {}, { quiet: true });
      if (quiet) return;
      if (r.needs_reconnect) setSaid({ ok: false, text: 'Google needs you to sign in again. Press Connect again.' });
      else if (r.problems.length) setSaid({ ok: false, text: r.problems.map((p) => `${p.name}: ${p.error}`).join(' ') });
      else setSaid({ ok: true, text: 'Your calendar is up to date.' });
      g.reload(); l.reload();
    } catch (e) { if (!quiet) setSaid({ ok: false, text: e.message }); } finally { if (!quiet) setBusy(false); }
  };
  // Opening the page looks for changes by itself, at most once a minute.
  useEffect(() => { if (on && Date.now() - lastLook > 60000) refresh(true); }, [!!on]);

  const acts = (green) => html`<div class="gcal-acts">
    ${onAdd && html`<${Button} size="lg" variant="primary" icon="plus" onClick=${onAdd}>${back && phone ? 'Add' : 'Add to calendar'}<//>`}
    ${back ? html`<${Button} size="lg" icon="list" onClick=${back}>${phone ? 'My list' : 'Back to my list'}<//>`
      : html`<${Button} size="lg" icon="calendar-days" onClick=${() => setQuery({ view: phone ? 'day' : 'week' }, { replace: false })}>Open full calendar<//>`}
    ${green}
  </div>`;
  if (!c || !l.data) return html`<div class="gcal">${acts(null)}</div>`;
  const last = [c.last_sync_at, ...links.map((x) => x.last_sync_at)].filter(Boolean).sort().pop();
  const again = c.status === 'needs_reconnect';
  const wrong = links.filter((x) => x.error);
  return html`<div class=${cx('gcal', back && 'gcal--row')}>
    ${acts((on || again) && html`<button type="button" class=${cx('gcal-refresh', busy && 'is-busy')} onClick=${() => refresh(false)} disabled=${busy}
        title="Something missing? Press Refresh"><${Icon} name="refresh-cw" size=${28} stroke=${2.5} /><span>${busy ? 'Checking...' : 'Refresh'}</span></button>`)}
    ${back && !again && !wrong.length && !said ? null : on || again ? html`
      <p class="gcal-line" role="status">
        <b>${again ? 'Google Calendar needs you to sign in again' : said ? said.text : wrong.length ? `${wrong[0].name}: ${wrong[0].error}` : c.connected ? 'Google Calendar is connected' : 'Your calendar link is connected'}</b>
        <span>${last ? `Last checked ${relTime(last)}. ` : ''}Something missing? Press Refresh.</span>
      </p>
      <${Button} size="lg" variant=${again ? 'primary' : 'ghost'} onClick=${() => setOpen(true)}>${again ? 'Connect again' : 'Change'}<//>`
    : html`<span class="gcal-icon"><${Icon} name="calendar-plus" size=${28} /></span>
      <p class="gcal-line"><b>See your Google Calendar here</b><span>It takes about two minutes, one time.</span></p>
      <${Button} size="lg" onClick=${() => setOpen(true)}>Connect<//>`}
    ${open && html`<${Connect} c=${c} links=${links} onClose=${() => setOpen(false)} reload=${() => { g.reload(); l.reload(); }} />`}
  </div>`;
}

function Connect({ c, links, onClose, reload }) {
  const ready = c.client_id_set && c.secret_set;
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState(null);
  const [waiting, setWaiting] = useState(false);
  const [byLink, setByLink] = useState(!ready);
  const was = useRef(c.connected);
  useEffect(() => {
    if (c.connected && !was.current) { toast('Google Calendar is connected', { tone: 'good' }); onClose(); }
    was.current = c.connected;
  }, [c.connected]);
  // While Google's page is open in the browser, look for the answer (the live connection may be asleep).
  useEffect(() => { if (!waiting) return undefined; const t = setInterval(reload, 2500); return () => clearInterval(t); }, [waiting]);

  const google = async () => {
    setBusy('google'); setErr(null);
    try {
      const r = await api.post('/api/schedule/google/connect', {}, { quiet: true });
      if (c.on_this_computer) { window.open(r.url, '_blank', 'noopener'); setWaiting(true); } else window.location.assign(r.url);
    } catch (e) { setErr(e.message); } finally { setBusy(''); }
  };
  const add = async () => {
    if (!url.trim() || busy) return;
    setBusy('link'); setErr(null);
    try {
      await api.post('/api/schedule/calendars/ical', { name: links.length ? `Google Calendar ${links.length + 1}` : 'Google Calendar', url: url.trim(), tone: ['sky', 'peach', 'lavender', 'mint'][links.length % 4] }, { quiet: true });
      toast('Connected. Your events are coming in now.', { tone: 'good' });
      reload(); onClose();
    } catch (e) { setErr(e.message); } finally { setBusy(''); }
  };
  const off = async (x) => {
    if (!await confirm({ title: `Stop showing ${x ? x.name : 'Google Calendar'} here?`, body: 'Nothing changes in Google.', confirmLabel: 'Stop showing it', cancelLabel: 'Keep it' })) return;
    try { if (x) await api.del(`/api/schedule/calendars/${x.id}`); else await api.post('/api/schedule/google/disconnect', {}); reload(); } catch { /* already said why */ }
  };
  const opener = html`<${Button} size="lg" icon="external-link" href=${SETTINGS} target="_blank" rel="noopener">Open Google Calendar settings<//>`;
  return html`<${Sheet} open=${true} onClose=${onClose} title="Google Calendar"
      footer=${html`<${Button} size="lg" variant="ghost" onClick=${onClose}>Close<//>`}>
    <div class="gcal-sheet">
      ${err && html`<${Callout} tone="bad" icon="circle-alert">${err}<//>`}
      ${(c.connected || links.length > 0) && html`<ul class="gcal-list">
        ${c.connected && html`<li><b>${c.account || 'Google Calendar'}</b><span>Both ways: what you add here goes to Google too.</span><${Button} variant="ghost" onClick=${() => off(null)}>Stop<//></li>`}
        ${links.map((x) => html`<li key=${x.id}><b>${x.name}</b><span>${x.error || 'Your Google events show here.'}</span><${Button} variant="ghost" onClick=${() => off(x)}>Stop<//></li>`)}
      </ul>`}
      ${ready && !c.connected && html`<section>
        <h3>Sign in with Google</h3>
        <p>Your Google events show here, and what you add here shows in Google.</p>
        <${Button} size="lg" variant="primary" icon="log-in" loading=${busy === 'google'} onClick=${google}>${waiting ? 'Open Google again' : 'Sign in with Google'}<//>
        ${waiting && html`<p role="status"><b>Finish in the window that just opened.</b> Pick your account, tick every box, then press Continue. This page changes by itself when it is done.</p>`}
      </section>`}
      ${!byLink ? html`<${Button} variant="ghost" onClick=${() => setByLink(true)}>${c.connected ? 'Add another calendar by its address' : 'That did not work? Use the calendar address instead'}<//>`
        : html`<section>
        <h3>${links.length || c.connected ? 'Add another calendar' : 'Connect with your calendar address'}</h3>
        <ol class="gcal-steps">
          <li><p>Press this. Google Calendar opens in your browser.</p>${opener}</li>
          <li><p>On the left, under <b>Settings for my calendars</b>, click your name.</p></li>
          <li><p>Scroll down to <b>Secret address in iCal format</b>. Press the copy button beside it.</p></li>
          <li><p>Come back here, paste it, and press Connect.</p>
            <${Field} label="Secret address"><${Input} value=${url} onInput=${setUrl} onEnter=${add} placeholder="https://calendar.google.com/calendar/ical/..." autocomplete="off" spellcheck="false" /><//>
            <${Button} size="lg" variant="primary" loading=${busy === 'link'} disabled=${!url.trim()} onClick=${add}>Connect<//></li>
        </ol>
        <p class="gcal-soft">This shows your Google events here. What you add here stays in Campaign HQ and does not go to Google. Keep the address private: anyone who has it can read your calendar.</p>
      </section>`}
    </div>
  <//>`;
}
