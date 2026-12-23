// Pathways (/pathways): boards that move people or organizations through stages. This page lists them.

import { html, useState } from '../../lib/html.js';
import { Page, Button, Icon, Sheet, Field, Input, EmptyState, Skeleton } from '../../ui/index.js';
import { api, useApi } from '../../lib/api.js';
import { useCss } from '../../lib/css.js';
import { Link, navigate } from '../../lib/router.js';
import { num, plural } from '../../lib/format.js';
import { LIVE } from './shared.js';

export default function PathwaysPage() {
  useCss('/css/pages/people.css');
  const r = useApi('/api/people/paths', { live: LIVE });
  const [make, setMake] = useState(false);
  return html`<${Page} title="Pathways" subtitle="Move people from interested to all in, one stage at a time" wide class="pp" actions=${html`<${Button} variant="primary" icon="plus" onClick=${() => setMake(true)}>New pathway<//>`}>
    ${!r.data ? html`<${Skeleton} lines=${6} />` : !r.data.items.length ? html`<${EmptyState} icon="kanban" title="No pathways yet" action=${html`<${Button} variant="primary" onClick=${() => setMake(true)}>Make one<//>`}>Start from a ready-made one for volunteers, donors, endorsements or partners.<//>`
      : html`<ul class="pw">${r.data.items.map((p) => { const max = Math.max(1, ...p.stages.map((s) => s.n));
        return html`<li key=${p.id} class="pw-card" data-tone=${p.tone}><h2><${Link} href=${`/pathways/${p.id}`}>${p.name}<//></h2><p>${plural(p.people, 'contact')}</p>
          <ol>${p.stages.map((s) => html`<li key=${s.id} data-tone=${s.tone}><span class="pw-bar" style=${{ width: `${Math.max(4, (100 * s.n) / max)}%` }}></span><span class="pw-name">${s.name}</span><strong>${num(s.n)}</strong></li>`)}</ol></li>`; })}</ul>`}
    <${Make} open=${make} onClose=${() => setMake(false)} templates=${(r.data && r.data.templates) || []} />
  <//>`;
}

function Make({ open, onClose, templates }) {
  const [name, setName] = useState('');
  const go = async (body) => { try { const r = await api.post('/api/people/paths', body); onClose(); navigate(`/pathways/${r.id}`); } catch { /* shown */ } };
  return html`<${Sheet} open=${open} onClose=${onClose} title="New pathway" subtitle="Start from a ready-made one. Every stage can be changed later.">
    <div class="pw-make">${templates.map((t) => html`<button key=${t.key} type="button" data-tone=${t.tone} onClick=${() => go({ template: t.key })}><strong>${t.name}</strong><span>${t.stages.join(', ')}</span><${Icon} name="chevron-right" size=${16} /></button>`)}</div>
    <form class="pp-two" onSubmit=${(e) => { e.preventDefault(); if (name.trim()) go({ name }); }}><${Field} label="Or start empty"><${Input} value=${name} onInput=${setName} placeholder="Name" /><//><${Button} type="submit" disabled=${!name.trim()}>Make it<//></form>
  <//>`;
}
