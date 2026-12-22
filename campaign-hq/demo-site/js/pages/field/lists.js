// Field, Walk lists (/field/lists): every walk list with how far along it is, who has it and when it is due, plus the
// door script every list shows at the top.

import { html, useState, useEffect } from '../../lib/html.js';
import { Page, Card, Section, Segmented, Table, Progress, Button, EmptyState, Skeleton, Textarea, Field, toast } from '../../ui/index.js';
import { api, useApi } from '../../lib/api.js';
import { navigate } from '../../lib/router.js';
import { useCss } from '../../lib/css.js';
import { date, num, relTime } from '../../lib/format.js';

export function ScriptCard() {
  const r = useApi('/api/field/script');
  const [text, setText] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (r.data && text === null) setText(r.data.script); }, [r.data]);
  if (!r.data || text === null) return html`<${Card} title="What to say at the door"><${Skeleton} lines=${3} /><//>`;
  const save = async () => {
    setBusy(true);
    try { await api.put('/api/field/script', { script: text }); toast('Saved. Every walk list shows it at the top.', { tone: 'good' }); } catch { /* toast */ } finally { setBusy(false); }
  };
  return html`<${Card} title="What to say at the door" subtitle="A short script volunteers see at the top of every list.">
    <${Field} label="Script"><${Textarea} rows=${5} value=${text} onInput=${setText} maxLength=${2000} autosize /><//>
    <div class="fld-row">
      <${Button} variant="primary" loading=${busy} onClick=${save} disabled=${text === r.data.script}>Save the script<//>
      <${Button} variant="ghost" onClick=${() => setText(r.data.default)}>Use the starter script<//>
    </div>
  <//>`;
}

export default function WalkLists() {
  useCss('/css/pages/field.css');
  const [status, setStatus] = useState('open');
  const r = useApi('/api/field/lists', { params: { status }, live: ['field.*'] });
  const lists = (r.data && r.data.lists) || [];
  return html`<${Page} title="Walk lists" subtitle="Give each list to someone with a due date. They open it on their phone."
    actions=${html`<${Button} variant="primary" icon="scissors" href="/field/universe">Cut new lists<//>`}>
    <div class="fld-page">
      <${Segmented} label="Which lists" value=${status} onChange=${setStatus} options=${[
        { value: 'open', label: 'Open' }, { value: 'done', label: 'Done' }, { value: 'archived', label: 'Put away' },
      ]} />
      ${!r.data ? html`<${Skeleton} lines=${5} />` : lists.length === 0
        ? html`<${EmptyState} icon="door-open" title=${status === 'open' ? 'No open walk lists' : 'Nothing here'}
            action=${status === 'open' && html`<${Button} href="/field/universe" icon="funnel">Pick who to knock on<//>`}>
            Walk lists are cut from a target list: who to talk to, grouped into about 50 doors each.<//>`
        : html`<${Card} flush><${Table} rowKey="id" onRowClick=${(l) => navigate(`/field/lists/${l.id}`)} rows=${lists} columns=${[
            { key: 'name', label: 'List', render: (l) => html`<span class="fld-strong">${l.name}</span><br /><span class="fld-muted fld-small">${l.described}</span>` },
            { key: 'assignee_name', label: 'Walked by', render: (l) => l.assignee_name || html`<span class="fld-muted">Nobody yet</span>` },
            { key: 'due_date', label: 'Due', render: (l) => (l.due_date ? date(l.due_date) : '') },
            { key: 'progress', label: 'Doors done', render: (l) => html`<${Progress} value=${l.knocked} max=${l.doors} label=${`${l.knocked} of ${l.doors}`} />` },
            { key: 'talked', label: 'Talked', num: true, render: (l) => num(l.talked) },
            { key: 'last_at', label: 'Last door', render: (l) => (l.last_at ? relTime(l.last_at) : '') },
          ]} /><//>`}
      <${Section} title="The door script"><${ScriptCard} /><//>
    </div>
  <//>`;
}
