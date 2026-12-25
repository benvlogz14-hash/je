// Settings, Data: what is stored, download everything (CSV files in a zip) or a backup copy of the database, the
// background jobs (with Try again for failed ones), and the sample data switch.

import { html, useState } from '/js/lib/html.js';
import { api, useApi } from '/js/lib/api.js';
import { useCss } from '/js/lib/css.js';
import { useSession, loadSession } from '/js/lib/store.js';
import { num, relTime, dateTime, bytes as fmtBytes, plural } from '/js/lib/format.js';
import {
  Page, Card, Button, Segmented, Tile, Badge, Skeleton, EmptyState, Callout, toast, confirm,
} from '/js/ui/index.js';

const JOB_TABS = [
  { value: 'failed', label: 'Failed' },
  { value: 'queued', label: 'Waiting' },
  { value: 'running', label: 'Running' },
  { value: 'done', label: 'Done' },
];

export default function DataSettings() {
  useCss('/css/pages/settings.css');
  const session = useSession();
  const summary = useApi('/api/team/data/summary', { live: ['jobs.progress', 'settings.changed'] });
  const [jobTab, setJobTab] = useState('failed');
  const jobs = useApi('/api/team/data/jobs', { params: { status: jobTab }, live: ['jobs.progress'] });
  const [sampleBusy, setSampleBusy] = useState(false);
  const s = summary.data;
  const counts = (jobs.data && jobs.data.counts) || {};
  const canExport = session.can('export_data');

  const isOwner = session.user && session.user.role === 'owner';
  const [restoreBusy, setRestoreBusy] = useState(false);
  const [restoreState, setRestoreState] = useState(null);
  const restore = async (e) => {
    const input = e.currentTarget;
    const file = input.files && input.files[0];
    input.value = '';
    if (!file) return;
    if (!(await confirm({ title: 'Restore this backup?', body: `Everything now in Campaign HQ will be replaced with what is in "${file.name}". A copy of what you have now is kept in the data folder. You will need to connect your accounts again, and scheduled messages go back to drafts.`, confirmLabel: 'Restore it', danger: true }))) return;
    setRestoreBusy(true);
    setRestoreState(null);
    try {
      const form = new FormData();
      form.append('file', file);
      await api.post('/api/settings/restore', form, { quiet: true });
      setRestoreState({ ok: true, text: 'The backup is ready. Now close Campaign HQ and open it again to finish. Nothing changes until you do.' });
    } catch (err) {
      setRestoreState({ ok: false, text: (err && err.message) || 'That file could not be restored.' });
    } finally { setRestoreBusy(false); }
  };
  const retry = async (j) => { await api.post(`/api/team/data/jobs/${encodeURIComponent(j.id)}/retry`, {}); toast('Trying it again'); jobs.reload(); summary.reload(); };
  const cancel = async (j) => {
    if (!(await confirm({ title: 'Cancel this job?', body: `"${j.label}" will not run.`, confirmLabel: 'Cancel job', cancelLabel: 'Keep it', danger: true }))) return;
    await api.post(`/api/team/data/jobs/${encodeURIComponent(j.id)}/cancel`, {}); toast('Cancelled'); jobs.reload();
  };
  const setSample = async (on) => {
    if (!on && !(await confirm({ title: 'Remove the sample data?', body: 'The made-up gifts, people, messages and events go away. Your own records stay.', confirmLabel: 'Remove it', danger: true }))) return;
    setSampleBusy(true);
    try {
      await api.post('/api/team/data/sample', { on });
      toast(on ? 'Sample data added' : 'Sample data removed', { tone: 'good' });
      summary.reload();
      loadSession({ redirect: false });
    } catch { /* toast shown */ } finally { setSampleBusy(false); }
  };

  return html`<${Page} title="Data" subtitle="Your records, downloads and the work Campaign HQ does in the background">
    <div class="set-page">
      <${Card} title="What is stored" icon="database" subtitle=${s ? `The database is ${fmtBytes(s.db_bytes)}.` : null}>
        ${!s ? html`<${Skeleton} lines=${3} />` : html`<div class="set-counts">
          ${s.groups.map((g) => html`<div key=${g.key} class="set-count">
            <${Tile} icon=${g.icon} size=${36} />
            <div class="set-count__text"><span class="set-count__num">${num(g.count)}</span><span class="set-count__label">${g.label}</span></div>
          </div>`)}
        </div>`}
      <//>
      <${Card} title="Download your data" icon="download">
        ${canExport ? html`<div class="set-downloads">
          <div class="set-download">
            <p class="set-download__title">Everything as spreadsheets</p>
            <p class="set-download__text">A zip file with one CSV file for each kind of record: gifts, donors, money in and out, messages, tasks and more. Opens in Excel, Numbers or Google Sheets.</p>
            <${Button} variant="primary" icon="download" href="/api/team/data/export" download>Download everything<//>
          </div>
          ${isOwner && html`<div class="set-download">
            <p class="set-download__title">A backup copy</p>
            <p class="set-download__text">Everything in one file, uploaded pictures and receipts too, to keep somewhere safe (a USB stick or your own cloud folder). Only the owner can download it, because it holds everything.</p>
            <${Button} icon="download" href="/api/settings/backup" download>Download a backup<//>
          </div>`}
        </div>
        <p class="set-help" style=${{ marginTop: 12 }}>The spreadsheets never include passwords, sign-in links or saved keys. The downloads hold donor names and addresses, so keep them private.</p>`
        : html`<p class="set-help">Only an owner or admin can download the campaign's data.</p>`}
      <//>
      ${isOwner && html`<${Card} title="Restore a backup" icon="upload">
        <p class="set-help">Moving to a new computer, or something went wrong? Choose the file that "Download a backup" made. What is here now is replaced, then you connect your accounts again.</p>
        <label class="set-help" style=${{ display: 'block', marginTop: 12 }}>Backup file
          <input type="file" accept=".sqlite" disabled=${restoreBusy} onChange=${restore} style=${{ display: 'block', marginTop: 6 }} />
        </label>
        ${restoreBusy && html`<p class="set-help" role="status">Checking the file…</p>`}
        ${restoreState && html`<${Callout} tone=${restoreState.ok ? 'good' : 'warn'} icon=${restoreState.ok ? 'circle-check' : 'triangle-alert'} style=${{ marginTop: 12 }}>${restoreState.text}<//>`}
      <//>`}
      <${Card} title="Background work" icon="refresh-cw" subtitle="Copying from ActBlue, syncing the calendar, sending scheduled things. Failed jobs were tried 5 times."
>
        <div class="set-jobtabs"><${Segmented} size="sm" value=${jobTab} onChange=${setJobTab} label="Which jobs"
          options=${JOB_TABS.map((t) => ({ ...t, count: counts[t.value] || undefined }))} /></div>
        ${jobs.loading && !jobs.data ? html`<${Skeleton} lines=${3} />`
          : !(jobs.data && jobs.data.items.length) ? html`<${EmptyState} icon=${jobTab === 'failed' ? 'circle-check' : 'clock'}
              title=${jobTab === 'failed' ? 'Nothing has failed' : jobTab === 'queued' ? 'Nothing is waiting' : jobTab === 'running' ? 'Nothing is running right now' : 'Nothing finished recently'}>
              ${jobTab === 'failed' ? 'When something cannot finish, it shows up here with the reason and a Try again button.' : 'This list updates by itself.'}<//>`
            : html`<ul class="set-jobs" role="list">
                ${jobs.data.items.map((j) => html`<li key=${j.id} class="set-job">
                  <div class="set-job__main">
                    <span class="set-job__name">${j.label}</span>
                    <span class="set-job__sub" title=${dateTime(j.finished_at || j.run_at)}>
                      ${j.status === 'failed' ? `Stopped ${relTime(j.finished_at || j.run_at)} after ${plural(j.attempts, 'try', 'tries')}`
                        : j.status === 'queued' ? `Runs ${relTime(j.run_at)}${j.attempts ? `, tried ${plural(j.attempts, 'time')} so far` : ''}`
                          : j.status === 'running' ? `Started ${relTime(j.started_at)}${j.note ? `. ${j.note}` : ''}`
                            : `Finished ${relTime(j.finished_at)}`}
                    </span>
                    ${j.last_error && html`<span class="set-job__err">${j.last_error}</span>`}
                  </div>
                  ${j.status === 'failed' && html`<${Button} size="sm" icon="refresh-cw" onClick=${() => retry(j).catch(() => {})}>Try again<//>`}
                  ${j.status === 'queued' && html`<${Button} size="sm" variant="ghost" onClick=${() => cancel(j).catch(() => {})}>Cancel<//>`}
                  ${j.status === 'running' && html`<${Badge} dot>Running<//>`}
                </li>`)}
              </ul>`}
      <//>
      <${Card} title="Sample data" icon="flask-conical">
        <div class="set-sample-row">
          <div class="set-sample-row__text">
            ${s && s.sample_data
              ? html`<strong>Sample data is on</strong><span class="set-help">The app is showing made-up sample data${session.campaign && session.campaign.name ? ` for ${session.campaign.name}` : ''}, so you can try things out. A Sample data label is at the top of every page.</span>`
              : html`<strong>Sample data is off</strong><span class="set-help">Add a made-up campaign to try things out. It is clearly labelled, and you can remove it any time without touching your own records.</span>`}
          </div>
          ${s && html`<${Button} variant=${s.sample_data ? 'danger' : 'secondary'} loading=${sampleBusy} onClick=${() => setSample(!s.sample_data)}>
            ${s.sample_data ? 'Remove the sample data' : 'Add sample data'}<//>`}
        </div>
        ${s && s.sample_data && html`<${Callout} tone="info" icon="info" style=${{ marginTop: 16 }}>Remove the sample data before you connect ActBlue and Instagram for real, so the numbers are only yours.<//>`}
      <//>
    </div>
  <//>`;
}
