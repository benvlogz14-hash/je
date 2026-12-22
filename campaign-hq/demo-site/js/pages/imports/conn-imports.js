// Settings, Connections, Import files (/settings/connections/imports): bring in exports from NGP, VAN and texting
// tools; the daily VAN export recipe; picking up exports from a folder by themselves (desktop and home-PC installs);
// a weekday reminder; recent imports and people not matched yet. Data from /api/imports/*.

import { html, useState, useEffect } from '../../lib/html.js';
import { Page, Section, Card, Button, Badge, Callout, Toggle, Field, Input, TimeInput, Stack, Skeleton, KeyValue, toast } from '../../ui/index.js';
import { api, useApi } from '../../lib/api.js';
import { useSession } from '../../lib/store.js';
import { useCss } from '../../lib/css.js';
import { useRoute } from '../../lib/router.js';
import { relTime, dateTime } from '../../lib/format.js';
import { ImportDrop, RecentImports, Unmatched, MappingSheet } from './importer.js';

export default function ImportFilesPage() {
  useCss('/css/pages/imports.css');
  const s = useSession();
  const route = useRoute();
  const [open, setOpen] = useState(null);
  useEffect(() => {
    const b = route && route.query && route.query.batch;
    if (b) setOpen(b);
  }, [route && route.query && route.query.batch]);
  const back = { label: 'Connections', href: '/settings/connections' };
  return html`<${Page} title="Import files" back=${back}
    subtitle="Exports from NGP, VAN, Switchboard, Scale to Win or any list, matched to your donors and inbox contacts.">
    <div class="imp-page">
      <${Callout} tone="info" icon="info" title="Read only">
        Campaign HQ reads these files and shows what is in them on each person's timeline. It never changes anything in VAN or
        NGP. NGP stays where compliance reports are filed and mass email is sent.
      <//>
      <${Section} title="Bring in a file">
        <${ImportDrop} />
      <//>
      <${Recipe} />
      ${s.can('manage_connections') && html`<${FolderCard} onOpen=${setOpen} />`}
      <${ReminderCard} />
      <${Section} title="Recent imports"><${Card}><${RecentImports} limit=${12} /><//><//>
      ${s.can('view_donors') && html`<${Section} title="Not matched yet"><${Card}><${Unmatched} /><//><//>`}
    </div>
    <${MappingSheet} id=${open} onClose=${() => setOpen(null)} />
  <//>`;
}

function Recipe() {
  return html`<${Section} title="A daily export from VAN" subtitle="Set this up once; after that it is a few clicks a day.">
    <${Card} icon="list-checks" iconTone="butter" title="The export recipe" action=${html`<${Badge} tone="warn">A guess: check it on your VAN<//>`}>
      <ol class="imp-steps">
        <li>In VAN, open your saved list (for example, everyone the team contacted).</li>
        <li>Press <strong>Export</strong> and pick the saved export format <strong>Campaign HQ daily</strong>. The first time, make that format with VAN ID, name, ZIP, phone, email, contact type, result, date canvassed and canvassed by.</li>
        <li>The file downloads to your Downloads folder.</li>
        <li>Campaign HQ picks it up from there by itself (switch on <em>Pick up exports automatically</em> below), or drop it on this page.</li>
      </ol>
      <p class="imp-muted imp-small">We wrote these steps without a real VAN account, so the menu names may differ on yours. VAN's own official connection is under <a class="imp-link" href="/settings/connections/van">VAN (official connection)</a> if your VAN administrator gives you an API key with export access.</p>
    <//>
  <//>`;
}

function FolderCard({ onOpen }) {
  const r = useApi('/api/imports/folder', { live: ['imports.folder.*', 'imports.batch.*'] });
  const [path, setPath] = useState('');
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const f = r.data;
  useEffect(() => { if (f) setPath(f.path); }, [f && f.path]);
  if (!f) return html`<${Section} title="Pick up exports automatically"><${Skeleton} h=${160} /><//>`;
  const save = async (on) => {
    setBusy('save'); setErr('');
    try {
      await api.put('/api/imports/folder', { on, path: path === f.default_path ? '' : path }, { quiet: true });
      toast(on ? 'Exports are picked up from that folder' : 'Picking up exports is off', { tone: on ? 'good' : undefined });
      r.reload();
    } catch (e) { setErr(e.message); }
    setBusy('');
  };
  const scan = async () => {
    setBusy('scan');
    try { const x = await api.post('/api/imports/folder/scan'); toast(x.report.imported.length ? `Imported ${x.report.imported.length}` : 'Nothing new to import yet'); r.reload(); } catch { /* toast */ }
    setBusy('');
  };
  const mapIt = async (file) => {
    try { const x = await api.post('/api/imports/folder/open', { path: file.path }); onOpen(x.id); } catch { /* toast */ }
  };
  const found = (f.files || []).filter((x) => x.status === 'no_layout');
  const recent = (f.files || []).filter((x) => x.status === 'imported').slice(0, 5);
  return html`<${Section} title="Pick up exports automatically" subtitle="For the desktop or home-PC version, where Campaign HQ runs on the same computer as your Downloads folder.">
    <${Card} icon="folder-open" iconTone="sky" title="Watch a folder"
      action=${html`<${Badge} tone=${f.on ? 'good' : 'slate'} dot>${f.on ? 'On' : 'Off'}<//>`}>
      <div class="imp-stack">
        <p>About once a minute, new CSV, TSV and Excel files in this folder are imported, but only when their columns match a file you already imported here once (so they are read the same way). Each file is imported once. Your files are never moved, changed or deleted.</p>
        ${!f.exists && html`<${Callout} tone="warn" icon="monitor">This copy of Campaign HQ cannot see that folder. If it runs on a server, picking up exports does not work: use the desktop or home-PC version, or drop files on this page.<//>`}
        <${Field} label="Folder" hint=${`Your Downloads folder is ${f.default_path}`} error=${err}>
          <${Input} value=${path} onInput=${setPath} spellcheck=${false} />
        <//>
        <${Stack} row gap=${2} wrap>
          ${f.on
            ? html`<${Button} loading=${busy === 'save'} onClick=${() => save(true)} disabled=${path === f.path}>Save folder<//>
                <${Button} icon="refresh-cw" loading=${busy === 'scan'} onClick=${scan}>Look now<//>
                <${Button} variant="ghost" loading=${busy === 'save'} onClick=${() => save(false)}>Switch off<//>`
            : html`<${Button} variant="primary" icon="folder-open" loading=${busy === 'save'} onClick=${() => save(true)}>Switch on<//>`}
        <//>
        ${f.on && html`<${KeyValue} cols=${2} items=${[
          { label: 'Last pick-up', value: f.last ? html`<span title=${dateTime(f.last.at)}>${relTime(f.last.at)}: ${f.last.note}</span>` : 'Nothing yet' },
          { label: 'Layouts it knows', value: f.layouts ? `${f.layouts}` : 'None yet: import one file by hand first' },
        ]} />`}
        ${recent.length > 0 && html`<div><h3 class="imp-h4">Came in</h3><ul class="imp-files">${recent.map((x) => html`<li key=${x.path}><span class="imp-ellipsis">${x.name}</span><span class="imp-muted">${relTime(x.done_at)}</span></li>`)}</ul></div>`}
        ${found.length > 0 && html`<div><h3 class="imp-h4">Found, not imported: pick a layout</h3>
          <ul class="imp-files">${found.map((x) => html`<li key=${x.path}><span class="imp-ellipsis">${x.name}</span><${Button} size="sm" onClick=${() => mapIt(x)}>Check and import<//></li>`)}</ul></div>`}
      </div>
    <//>
  <//>`;
}

function ReminderCard() {
  const r = useApi('/api/imports/reminder');
  const [time, setTime] = useState('09:00');
  const [busy, setBusy] = useState(false);
  const s = useSession();
  const [routine, setRoutine] = useState(null);
  const d = r.data;
  useEffect(() => { if (d) setTime(d.time); }, [d && d.time]);
  if (!d) return null;
  // The Schedule area's routines (when this build has them): a weekday block on the calendar whose checklist
  // becomes that day's to-do. The bell reminder below works either way.
  const addRoutine = async () => {
    setBusy(true);
    try {
      const x = await api.post('/api/schedule/routines', {
        title: 'Daily VAN export', repeat: { every: 'weekday' }, start_time: time, minutes: 15, tone: 'sky', for_kind: 'everyone',
        checklist: ['Export the saved list from VAN with the Campaign HQ daily format', 'Check it came in on Import files'],
        link_route: '/settings/connections/imports', link_label: 'Open Import files',
      }, { quiet: true });
      setRoutine(x);
      toast('Added to the schedule as a weekday routine', { tone: 'good' });
    } catch (e) {
      toast(e.status === 404 ? 'Routines are not in this version yet. The reminder under the bell still works.' : e.message, { tone: 'bad' });
    }
    setBusy(false);
  };
  const set = async (on) => {
    setBusy(true);
    try {
      await api.put('/api/imports/reminder', { on, time });
      toast(on ? `You will be reminded every weekday at ${time}` : 'Reminder off', { tone: on ? 'good' : undefined });
      r.reload();
    } catch { /* toast */ }
    setBusy(false);
  };
  return html`<${Section} title="A daily reminder">
    <${Card} icon="alarm-clock" iconTone="peach" title="Remind me to export from VAN"
      action=${html`<${Badge} tone=${d.on ? 'good' : 'slate'} dot>${d.on ? 'On' : 'Off'}<//>`}>
      <div class="imp-stack">
        <p>A line under your bell every weekday, Monday to Friday, saying it is time for the export.</p>
        ${d.on && html`<p class="imp-muted">Next: ${d.next_at ? dateTime(d.next_at) : 'soon'}${d.for_name ? `, for ${d.for_name}` : ''}.</p>`}
        <${Stack} row gap=${2} wrap align="end">
          <${Field} label="Time"><${TimeInput} value=${time} onChange=${setTime} /><//>
          ${d.on
            ? html`<${Button} loading=${busy} onClick=${() => set(true)} disabled=${time === d.time}>Save time<//><${Button} variant="ghost" loading=${busy} onClick=${() => set(false)}>Turn off<//>`
            : html`<${Button} variant="primary" icon="bell-ring" loading=${busy} onClick=${() => set(true)}>Remind me every weekday at ${time.replace(/^0/, '').replace(':00', '')}<//>`}
          ${s.can('edit_schedule') && !routine && html`<${Button} variant="ghost" icon="calendar-clock" loading=${busy} onClick=${addRoutine}>Also put it on the schedule<//>`}
          ${routine && html`<${Button} variant="ghost" href="/schedule/routines">See the routine<//>`}
        <//>
      </div>
    <//>
  <//>`;
}
