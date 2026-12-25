// Field, one walk list (/field/lists/:id): its doors in walking order, who has it and when it is due, share links for
// volunteers without an account, and putting it away.

import { html, useState, useEffect } from '/js/lib/html.js';
import { Page, Card, Grid, Section, Field, Select, DateInput, Input, Button, Badge, Table, Progress, Skeleton, EmptyState, Callout, CopyButton, KeyValue, toast, confirm } from '/js/ui/index.js';
import { api, useApi } from '/js/lib/api.js';
import { useRoute, navigate } from '/js/lib/router.js';
import { useCss } from '/js/lib/css.js';
import { date, dateTime, num, plural, relTime } from '/js/lib/format.js';
import { RESULT_TONE } from './shared.js';

const BACK = { href: '/field/lists', label: 'Walk lists' };
const LABEL = { not_home: 'Not home', talked: 'Talked', refused: 'Refused', moved: 'Moved', inaccessible: 'Inaccessible', come_back: 'Come back later' };

function Shares({ id }) {
  const r = useApi(`/api/field/lists/${id}/shares`, { live: ['field.*'] });
  const [name, setName] = useState('');
  const [days, setDays] = useState('7');
  const [made, setMade] = useState(null);
  const [busy, setBusy] = useState(false);
  const make = async () => {
    setBusy(true);
    try {
      const s = await api.post(`/api/field/lists/${id}/shares`, { name, days: Number(days) });
      setMade({ ...s, url: s.url || `${location.origin}${s.path}` });
      setName('');
      r.reload();
    } catch { /* toast */ } finally { setBusy(false); }
  };
  const off = async (s) => {
    if (!(await confirm({ title: `Turn off ${s.name}'s link?`, body: 'The link stops working at once. Results already sent stay.', confirmLabel: 'Turn it off', danger: true }))) return;
    await api.del(`/api/field/shares/${s.id}`);
    r.reload();
  };
  const live = ((r.data && r.data.shares) || []);
  // With no online address, a link that starts with "localhost" or 127.0.0.1 only works on this computer.
  const stuck = r.data && !r.data.online && /^(localhost|127\.|\[::1\])/.test(location.hostname);
  return html`<${Card} title="Share with a volunteer" subtitle="For someone without an account. The link opens only this list.">
    <${Callout} icon="lock">They see first names with a last initial, ages, parties and addresses, nothing else. Send the link to them only, in a text or email.<//>
    ${stuck && html`<${Callout} tone="warn" icon="triangle-alert" title="Volunteers' phones cannot open these links yet">Campaign HQ is only on this computer, so a link opens only here. To walk with phones, whoever set it up needs to give Campaign HQ an online address.<//>`}
    <div class="fld-share">
      <${Field} label="Volunteer's name"><${Input} value=${name} onInput=${setName} placeholder="Their name, so results say who knocked" /><//>
      <${Field} label="Link works for"><${Select} value=${days} onChange=${setDays} options=${[
        { value: '1', label: '1 day' }, { value: '3', label: '3 days' }, { value: '7', label: '1 week' }, { value: '14', label: '2 weeks' }, { value: '30', label: '30 days' },
      ]} /><//>
      <${Button} icon="link" loading=${busy} disabled=${!name.trim()} onClick=${make}>Make a link<//>
    </div>
    ${made && html`<div class="fld-made" role="status">
      <p class="fld-strong">The link, for ${made.expires_at ? `use until ${dateTime(made.expires_at)}` : 'a while'}:</p>
      <code class="fld-code">${made.url}</code>
      <${CopyButton} text=${made.url} label="Copy the link" />
      <p class="fld-muted fld-small">This is the only time the whole link shows. Make a new one if it gets lost.</p>
    </div>`}
    ${live.length > 0 && html`<ul class="fld-shares">${live.map((s) => {
      const on = !s.revoked_at && s.expires_at > new Date().toISOString();
      return html`<li key=${s.id}>
        <span><span class="fld-strong">${s.name}</span><br /><span class="fld-muted fld-small">
          ${on ? `Works until ${date(s.expires_at)}` : s.revoked_at ? 'Turned off' : 'Expired'}${s.doors ? `, ${plural(s.doors, 'door')} sent` : ''}${s.last_used_at ? `, opened ${relTime(s.last_used_at)}` : ''}
        </span></span>
        ${on ? html`<${Button} size="sm" variant="ghost" onClick=${() => off(s)}>Turn off<//>` : html`<${Badge} tone="slate">Off<//>`}
      </li>`;
    })}</ul>`}
  <//>`;
}

export default function WalkList() {
  useCss('/css/pages/field.css');
  const { params } = useRoute();
  const id = params.id;
  const r = useApi(`/api/field/lists/${id}`, { live: ['field.*'] });
  const team = useApi('/api/field/team');
  const [saving, setSaving] = useState(false);
  if (r.error) return html`<${Page} title="Walk list" back=${BACK}><${EmptyState} icon="door-open" title="We could not find that walk list">${r.error.message}<//><//>`;
  if (!r.data) return html`<${Page} title="Walk list" back=${BACK}><${Skeleton} lines=${8} /><//>`;
  const l = r.data.list;
  const patch = async (body, msg) => {
    setSaving(true);
    try { await api.patch(`/api/field/lists/${id}`, body); if (msg) toast(msg, { tone: 'good' }); r.reload(); } catch { /* toast */ } finally { setSaving(false); }
  };
  const remove = async () => {
    const ok = await confirm({
      title: 'Put this list away?',
      body: l.knocked ? 'Its results stay on each voter and in the dashboard. Share links stop working.' : 'Nobody has knocked yet, so the list is deleted.',
      confirmLabel: 'Put it away', danger: true,
    });
    if (!ok) return;
    await api.del(`/api/field/lists/${id}`);
    navigate('/field/lists');
  };
  const people = ((team.data && team.data.people) || []).map((p) => ({ value: p.id, label: p.name }));
  return html`<${Page} title=${l.name} subtitle=${l.described} back=${BACK}
    actions=${html`<${Button} variant="primary" icon="door-open" href=${`/field/canvass/${id}`}>Open on this phone<//>`}>
    <div class="fld-page">
      <${Grid} cols=${2} min=${300}>
        <${Card} title="Who walks it">
          <div class="fld-stack">
            <${Field} label="Walked by"><${Select} value=${l.assignee_id || ''}
              options=${[{ value: '', label: 'Nobody yet' }, ...people]} onChange=${(v) => patch({ assignee_id: v }, v ? 'Given to them. They get a note.' : null)} disabled=${saving} /><//>
            <${Field} label="Due" optional><${DateInput} value=${l.due_date} onChange=${(v) => patch({ due_date: v || '' })} /><//>
            <div class="fld-row">
              ${l.status === 'open'
                ? html`<${Button} variant="secondary" icon="check" onClick=${() => patch({ status: 'done' }, 'Marked done.')}>Mark done<//>`
                : html`<${Button} variant="secondary" onClick=${() => patch({ status: 'open' }, 'Open again.')}>Open it again<//>`}
              <${Button} variant="ghost" icon="trash-2" onClick=${remove}>Put away<//>
            </div>
          </div>
        <//>
        <${Card} title="Progress">
          <${Progress} value=${l.knocked} max=${l.doors} label="Doors done" />
          <${KeyValue} items=${[
            { label: 'Doors', value: num(l.doors) }, { label: 'Voters', value: num(l.voters) },
            { label: 'Doors done', value: num(l.knocked) }, { label: 'Talked to', value: num(l.talked) },
            { label: 'Last door', value: l.last_at ? relTime(l.last_at) : 'Not yet' }, { label: 'Status', value: l.status === 'archived' ? 'Put away' : l.status === 'done' ? 'Done' : 'Open' },
          ]} />
        <//>
      <//>
      ${l.status !== 'archived' && html`<${Shares} id=${id} />`}
      <${Section} title="Doors in walking order" subtitle="Odd numbers up one side of each street, even numbers back down the other.">
        <${Card} flush><${Table} rowKey="seq" dense rows=${r.data.doors} columns=${[
          { key: 'seq', label: '#', num: true, width: '3em' },
          { key: 'address', label: 'Address', render: (d) => html`<span class="fld-strong">${d.address}</span>` },
          { key: 'side', label: 'Side', render: (d) => (d.side === 'odd' ? 'Odd' : d.side === 'even' ? 'Even' : '') },
          { key: 'voters', label: 'Voters', num: true },
          { key: 'result', label: 'Result', render: (d) => (d.result ? html`<${Badge} tone=${RESULT_TONE[d.result]}>${LABEL[d.result] || d.result}<//>` : '') },
        ]} /><//>
      <//>
    </div>
  <//>`;
}
