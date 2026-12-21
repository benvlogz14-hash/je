// Helpers shared by the Team and Settings pages: role words, links to things, safe rich text for chat, people.

import { html } from '../../lib/html.js';
import { Link } from '../../lib/router.js';
import { useApi } from '../../lib/api.js';

export const ROLES = [
  { value: 'admin', label: 'Admin', hint: 'Can do everything, including inviting people and changing settings.' },
  { value: 'staff', label: 'Staff', hint: 'Day-to-day work: fundraising, finance, inbox, automations and the schedule.' },
  { value: 'candidate', label: 'Candidate', hint: 'Sees everything, approves what goes out, and starts in the simple view.' },
  { value: 'viewer', label: 'Viewer', hint: 'Sees the totals and charts only. No donor names, no messages.' },
];
export const OWNER_ROLE = { value: 'owner', label: 'Owner', hint: 'Can do everything, including changing other owners.' };

export function roleLabel(role) {
  return { owner: 'Owner', admin: 'Admin', staff: 'Staff', candidate: 'Candidate', viewer: 'Viewer' }[role] || 'Teammate';
}

/** Where a linked thing lives in the app. */
export function refHref(type, id) {
  if (!type || !id) return null;
  const e = encodeURIComponent(id);
  switch (type) {
    case 'flow': return `/automations/flows/${e}`;
    case 'broadcast': return `/automations/broadcasts/${e}`;
    case 'sequence': return '/automations/sequences';
    case 'contact': case 'person': return `/automations/people/${e}`;
    case 'donor': return `/fundraising/donors/${e}`;
    case 'event': return `/schedule?event=${e}`;
    case 'request': return '/schedule/requests';
    case 'transaction': return '/finance/ledger';
    case 'goal': return '/fundraising';
    case 'task': return `/team/tasks?task=${e}`;
    case 'approval': return '/team/approvals';
    default: return null;
  }
}

export function refLabel(type) {
  return {
    flow: 'Flow', broadcast: 'Broadcast', sequence: 'Sequence', contact: 'Person', person: 'Person', donor: 'Donor',
    event: 'Event', request: 'Schedule request', transaction: 'Transaction', goal: 'Goal', task: 'Task', approval: 'Approval',
  }[type] || 'Linked item';
}

export function refIcon(type) {
  return {
    flow: 'workflow', broadcast: 'megaphone', sequence: 'repeat', contact: 'user', person: 'user', donor: 'heart',
    event: 'calendar-days', request: 'calendar-days', transaction: 'receipt', goal: 'flag', task: 'list-checks', approval: 'shield-check',
  }[type] || 'link';
}

/** The team (active people), cached by useApi and refreshed when people change. */
export function usePeople() {
  return useApi('/api/team/people', { live: ['team.people.*', 'presence.changed'] });
}

const URL_RE = /\bhttps?:\/\/[^\s<>"']+/g;

/**
 * Chat text as nodes: links (http and https only) become links that open in a new tab, @names of teammates are
 * highlighted, app paths like /team/tasks become in-app links. Everything else stays plain text (htm escapes it).
 */
export function richText(text, people = []) {
  const s = String(text || '');
  if (!s) return '';
  const names = people.map((p) => p.name).filter(Boolean).sort((a, b) => b.length - a.length);
  const out = [];
  let i = 0;
  const pushText = (t) => {
    if (!t) return;
    // @mentions inside plain text.
    let j = 0;
    const lower = t.toLowerCase();
    for (let k = 0; k < t.length; k++) {
      if (t[k] !== '@') continue;
      const rest = lower.slice(k + 1);
      let hit = names.find((n) => rest.startsWith(n.toLowerCase()) && !/[a-z0-9]/i.test(rest.charAt(n.length)));
      if (!hit) {
        const firsts = people.filter((p) => {
          const f = String(p.name || '').split(/\s+/)[0].toLowerCase();
          return f && rest.startsWith(f) && !/[a-z0-9]/i.test(rest.charAt(f.length));
        });
        if (firsts.length === 1) hit = String(firsts[0].name).split(/\s+/)[0];
      }
      if (hit) {
        out.push(t.slice(j, k));
        out.push(html`<span class="team-mention">@${t.slice(k + 1, k + 1 + hit.length)}</span>`);
        k += hit.length;
        j = k + 1;
      }
    }
    out.push(t.slice(j));
  };
  for (const m of s.matchAll(URL_RE)) {
    let url = m[0].replace(/[.,!?;:)]+$/, '');
    pushText(s.slice(i, m.index));
    out.push(html`<a href=${url} target="_blank" rel="noopener noreferrer nofollow" class="team-link">${url}</a>`);
    i = m.index + url.length;
  }
  pushText(s.slice(i));
  return out;
}

/** An in-app link to a thing, or plain text when there is nowhere to go. */
export function RefLink({ type, id, children }) {
  const href = refHref(type, id);
  if (!href) return html`<span>${children}</span>`;
  return html`<${Link} href=${href} class="team-reflink">${children}<//>`;
}

/** "Today", "Yesterday" or "Monday, Dec 14" for day headers in chat and activity. */
export function dayHeading(iso, tz) {
  if (!iso) return '';
  const opts = tz ? { timeZone: tz } : {};
  const d = new Date(iso);
  const key = (x) => x.toLocaleDateString('en-CA', opts);
  const today = new Date();
  const yest = new Date(Date.now() - 86400000);
  if (key(d) === key(today)) return 'Today';
  if (key(d) === key(yest)) return 'Yesterday';
  const sameYear = d.toLocaleDateString('en-US', { ...opts, year: 'numeric' }) === today.toLocaleDateString('en-US', { ...opts, year: 'numeric' });
  return d.toLocaleDateString('en-US', { ...opts, weekday: 'long', month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) });
}

export function dayKeyIn(iso, tz) {
  return new Date(iso).toLocaleDateString('en-CA', tz ? { timeZone: tz } : {});
}
