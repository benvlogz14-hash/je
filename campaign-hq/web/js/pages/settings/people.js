// Settings, People: who is on the team and what they can do. Invite someone (a link you copy and send yourself;
// Campaign HQ sends no email), change roles, make a new sign-in link, turn access off or on, remove.

import { html, useState, useEffect } from '/js/lib/html.js';
import { api, useApi } from '/js/lib/api.js';
import { useCss } from '/js/lib/css.js';
import { useSession } from '/js/lib/store.js';
import { relTime, date as fmtDate } from '/js/lib/format.js';
import {
  Page, Card, Button, IconButton, Avatar, Badge, Menu, Sheet, Field, Input, CopyButton, EmptyState, Skeleton, Icon, Callout,
  toast, confirm, prompt, cx,
} from '/js/ui/index.js';
import { ROLES, OWNER_ROLE, roleLabel } from '../team/shared.js';

const ROLE_TONE = { owner: 'butter', admin: 'lavender', staff: 'sky', candidate: 'rose', viewer: 'slate' };

function RolePicker({ value, onChange, allowOwner }) {
  const options = allowOwner ? [OWNER_ROLE, ...ROLES] : ROLES;
  return html`<div class="set-roles" role="radiogroup" aria-label="What they can do">
    ${options.map((r) => html`<button key=${r.value} type="button" role="radio" aria-checked=${value === r.value}
      class=${cx('set-role', value === r.value && 'is-on')} onClick=${() => onChange(r.value)}>
      <span class="set-role__dot">${value === r.value && html`<${Icon} name="check" size=${14} stroke=${3} />`}</span>
      <span class="set-role__text"><span class="set-role__label">${r.label}</span><span class="set-role__hint">${r.hint}</span></span>
    </button>`)}
  </div>`;
}

function LinkResult({ link, name, kind }) {
  // With no web address the link points at this computer only, so it cannot be opened anywhere else.
  const here = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(?=[:/]|$)/.test(link.url);
  const lasts = kind === 'invite' ? 'It works once and lasts 7 days.' : 'It signs them in once and lasts 24 hours.';
  return html`<div class="set-link">
    <${Callout} tone="info" icon="info" title=${here ? `This link for ${name} only works on this computer` : kind === 'invite' ? `Send this link to ${name} yourself` : `A sign-in link for ${name}`}>
      ${here
        ? `Have ${name} open it in a browser here while Campaign HQ is open. ${lasts} Using Campaign HQ from another computer or a phone needs a web address.`
        : kind === 'invite'
          ? `Text it or email it to them. ${lasts} Campaign HQ does not send emails.`
          : `Send it to them yourself. ${lasts} Anyone with the link can use it, so send it only to them.`}
    <//>
    <p class="set-link__box">${link.url}</p>
    <div><${CopyButton} text=${link.url} label="Copy the link" size="md" variant="primary" /></div>
  </div>`;
}

export default function PeopleSettings() {
  useCss('/css/pages/settings.css');
  const session = useSession();
  const me = session.user || {};
  const iAmOwner = me.role === 'owner';
  const data = useApi('/api/team/people/manage', { live: ['team.people.*', 'presence.changed'] });
  const [inviting, setInviting] = useState(false);
  const [roleFor, setRoleFor] = useState(null);
  const [link, setLink] = useState(null); // { url, name, kind }
  const people = (data.data && data.data.items) || [];
  const invites = (data.data && data.data.invites) || [];
  const active = people.filter((p) => !p.disabled_at);
  const off = people.filter((p) => p.disabled_at);

  const act = async (fn, done) => { try { await fn(); if (done) toast(done, { tone: 'good' }); data.reload(); } catch { /* toast shown */ } };
  const mayChange = (p) => !p.is_me && (p.role !== 'owner' || iAmOwner);

  const menuFor = (p) => {
    if (!mayChange(p)) return [];
    const id = encodeURIComponent(p.id);
    const items = [];
    if (!p.disabled_at) {
      items.push({ label: 'Change what they can do', icon: 'shield-check', onClick: () => setRoleFor(p) });
      items.push({ label: 'Change their title', icon: 'pencil', onClick: async () => {
        const t = await prompt({ title: `${p.name}'s title`, label: 'Title', value: p.title || '', placeholder: 'Field director', confirmLabel: 'Save' });
        if (t !== null) act(() => api.patch(`/api/team/people/${id}`, { title: t }), 'Saved');
      } });
      items.push({ label: 'Make a sign-in link', icon: 'link', onClick: () => act(async () => {
        const r = await api.post(`/api/team/people/${id}/link`, {});
        setLink({ url: r.url, name: p.name, kind: 'login' });
      }) });
      items.push('divider');
      items.push({ label: 'Turn off their access', icon: 'lock', danger: true, onClick: async () => {
        if (await confirm({ title: `Turn off ${p.name}'s access?`, body: 'They are signed out right away and cannot sign in. Everything they did stays. You can turn it back on later.', confirmLabel: 'Turn off', danger: true })) {
          act(() => api.post(`/api/team/people/${id}/disable`, {}), `${p.name} can no longer sign in`);
        }
      } });
    } else {
      items.push({ label: 'Turn their access back on', icon: 'refresh-cw', onClick: () => act(() => api.post(`/api/team/people/${id}/enable`, {}), `${p.name} can sign in again`) });
      items.push('divider');
    }
    items.push({ label: 'Remove from the team', icon: 'trash-2', danger: true, onClick: async () => {
      if (await confirm({ title: `Remove ${p.name}?`, body: 'Their account is deleted. Their messages and the activity feed keep their name, and their tasks become unassigned. This cannot be undone.', confirmLabel: 'Remove', danger: true })) {
        act(() => api.del(`/api/team/people/${id}`), `${p.name} was removed`);
      }
    } });
    return items;
  };

  const row = (p) => html`<li key=${p.id} class=${cx('set-person', p.disabled_at && 'is-off')}>
    <${Avatar} name=${p.name} tone=${p.tone} size=${44} presence=${p.online ? 'online' : undefined} />
    <div class="set-person__main">
      <span class="set-person__name">${p.name}${p.is_me && html`<${Badge}>You<//>`}</span>
      <span class="set-person__sub set-person__facts">${p.title && html`<span>${p.title}</span>`}${p.email && html`<span>${p.email}</span>`}</span>
      <span class="set-person__sub">${p.disabled_at ? `Access turned off ${relTime(p.disabled_at)}` : p.online ? 'Online now' : p.last_seen_at ? `Last here ${relTime(p.last_seen_at)}` : p.has_password ? 'Has not signed in yet' : 'Signs in with links'}</span>
    </div>
    <div class="set-person__end">
      <${Badge} tone=${ROLE_TONE[p.role]} class="set-person__role">${roleLabel(p.role)}<//>
      ${mayChange(p) ? html`<${Menu} align="end" label=${`Options for ${p.name}`} items=${menuFor(p)}
        trigger=${html`<${IconButton} icon="ellipsis" label=${`Options for ${p.name}`} />`} />` : html`<span class="set-person__nomenu"></span>`}
    </div>
  </li>`;

  return html`<${Page} title="Team members" subtitle="Who is on the team and what each person can do"
      actions=${html`<${Button} variant="primary" icon="user-plus" onClick=${() => setInviting(true)}>Invite someone<//>`}>
    <div class="set-page">
      ${data.loading && !data.data ? html`<${Card}><${Skeleton} lines=${5} /><//>`
        : html`<${Card} flush title=${`The team (${active.length})`}>
            <ul class="set-people" role="list">${active.map(row)}</ul>
          <//>`}
      ${invites.length > 0 && html`<${Card} flush title="Invited, not joined yet" subtitle="If they lost the link, invite them again. The old link stops working.">
        <ul class="set-people" role="list">
          ${invites.map((i) => html`<li key=${i.id} class="set-person">
            <${Avatar} name=${i.name || i.email} size=${44} />
            <div class="set-person__main">
              <span class="set-person__name">${i.name || i.email}</span>
              <span class="set-person__sub">${i.email}. Invited ${relTime(i.created_at)}${i.invited_by_name ? ` by ${i.invited_by_name}` : ''}. Link works until ${fmtDate(i.expires_at)}.</span>
            </div>
            <${Badge} tone=${ROLE_TONE[i.role]} class="set-person__role">${roleLabel(i.role)}<//>
            <${Menu} align="end" label=${`Options for the invite to ${i.name || i.email}`} trigger=${html`<${IconButton} icon="ellipsis" label=${`Options for the invite to ${i.name || i.email}`} />`}
              items=${[
                { label: 'Make a new invite link', icon: 'link', onClick: () => act(async () => {
                  const r = await api.post('/api/team/people/invite', { name: i.name || i.email, email: i.email, role: i.role });
                  setLink({ url: r.url, name: i.name || i.email, kind: 'invite' });
                }) },
                'divider',
                { label: 'Cancel the invite', icon: 'x', danger: true, onClick: async () => {
                  if (await confirm({ title: 'Cancel this invite?', body: 'The link stops working.', confirmLabel: 'Cancel invite', cancelLabel: 'Keep it', danger: true })) {
                    act(() => api.del(`/api/team/people/invites/${encodeURIComponent(i.id)}`), 'Invite cancelled');
                  }
                } },
              ]} />
          </li>`)}
        </ul>
      <//>`}
      ${off.length > 0 && html`<${Card} flush title="Access turned off">
        <ul class="set-people" role="list">${off.map(row)}</ul>
      <//>`}
      ${!data.loading && active.length <= 1 && invites.length === 0 && html`<${EmptyState} icon="users" title="It is just you so far"
        action=${html`<${Button} variant="primary" icon="user-plus" onClick=${() => setInviting(true)}>Invite someone<//>`}>
        Invite the candidate, your teammates and anyone who should see the numbers.<//>`}
      <${Card} title="What each role can do" icon="shield-check">
        <ul class="set-people" role="list">
          ${[OWNER_ROLE, ...ROLES].map((r) => html`<li key=${r.value} class="set-person">
            <${Badge} tone=${ROLE_TONE[r.value]}>${r.label}<//><div class="set-person__main"><span class="set-person__sub" style=${{ whiteSpace: 'normal' }}>${r.hint}</span></div>
          </li>`)}
        </ul>
      <//>
    </div>
    <${InviteSheet} open=${inviting} onClose=${() => setInviting(false)} onDone=${(r) => { data.reload(); setLink(r); setInviting(false); }} />
    <${RoleSheet} person=${roleFor} allowOwner=${iAmOwner} onClose=${() => setRoleFor(null)} onDone=${() => { setRoleFor(null); data.reload(); }} />
    <${Sheet} open=${!!link} onClose=${() => setLink(null)} size="sm" title=${link && link.kind === 'invite' ? 'Invite ready' : 'Sign-in link ready'}
      footer=${html`<${Button} variant="primary" onClick=${() => setLink(null)}>Done<//>`}>
      ${link && html`<${LinkResult} link=${link} name=${link.name} kind=${link.kind} />`}
    <//>
  <//>`;
}

function InviteSheet({ open, onClose, onDone }) {
  const [f, setF] = useState({ name: '', email: '', role: 'staff' });
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (!open) setF({ name: '', email: '', role: 'staff' }); }, [open]);
  const set = (k) => (v) => setF((x) => ({ ...x, [k]: v }));
  const go = async () => {
    setBusy(true);
    try {
      const r = await api.post('/api/team/people/invite', f);
      onDone({ url: r.url, name: f.name.trim(), kind: 'invite' });
    } catch { /* toast shown */ } finally { setBusy(false); }
  };
  return html`<${Sheet} open=${open} onClose=${onClose} title="Invite someone" subtitle="You will get a link to send them yourself."
      footer=${html`<${Button} onClick=${onClose}>Cancel<//><${Button} variant="primary" loading=${busy} onClick=${go}>Make the invite link<//>`}>
    <form style=${{ display: 'grid', gap: 16 }} onSubmit=${(e) => { e.preventDefault(); go(); }}>
      <${Field} label="Their name"><${Input} value=${f.name} onInput=${set('name')} autofocus maxLength="80" placeholder="Pat Rivera" /><//>
      <${Field} label="Their email" hint="They sign in with it."><${Input} type="email" value=${f.email} onInput=${set('email')} placeholder="pat@example.org" /><//>
      <${Field} label="What they can do"><${RolePicker} value=${f.role} onChange=${set('role')} allowOwner=${false} /><//>
      <button type="submit" class="team-sr" tabindex="-1" aria-hidden="true" style=${{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}>Make the invite link</button>
    </form>
  <//>`;
}

function RoleSheet({ person, allowOwner, onClose, onDone }) {
  const [role, setRole] = useState('staff');
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (person) setRole(person.role); }, [person && person.id]);
  const go = async () => {
    setBusy(true);
    try {
      await api.patch(`/api/team/people/${encodeURIComponent(person.id)}`, { role });
      toast(`${person.name} is now ${role === 'admin' || role === 'owner' ? 'an' : 'a'} ${roleLabel(role).toLowerCase()}`, { tone: 'good' });
      onDone();
    } catch { /* toast shown */ } finally { setBusy(false); }
  };
  return html`<${Sheet} open=${!!person} onClose=${onClose} title=${person ? `What ${person.name} can do` : ''} subtitle="It changes right away."
      footer=${html`<${Button} onClick=${onClose}>Cancel<//><${Button} variant="primary" loading=${busy} disabled=${person && role === person.role} onClick=${go}>Save<//>`}>
    ${person && html`<${RolePicker} value=${role} onChange=${setRole} allowOwner=${allowOwner} />`}
  <//>`;
}
