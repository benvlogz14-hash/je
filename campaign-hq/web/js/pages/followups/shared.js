// Words and small pieces shared by the call panel (outcomes.js) and the Follow-ups page (followups.js).

import { money, date } from '/js/lib/format.js';
import { navigate } from '/js/lib/router.js';
import { api } from '/js/lib/api.js';

/** What can happen on a call. The order is the order of the buttons. */
export const OUTCOMES = [
  { id: 'promised', label: 'Promised money', icon: 'hand-coins', tone: 'mint' },
  { id: 'voicemail', label: 'Left a voicemail', icon: 'phone-missed', tone: 'sky' },
  { id: 'callback', label: 'Call them back', icon: 'clock', tone: 'butter' },
  { id: 'talked', label: 'We talked', icon: 'message-circle', tone: 'lavender' },
  { id: 'declined', label: 'Said no', icon: 'x', tone: 'rose' },
];
const MORE = { gave: { id: 'gave', label: 'They gave', icon: 'heart-handshake', tone: 'mint' } };
export const outcomeOf = (id) => OUTCOMES.find((o) => o.id === id) || MORE[id] || OUTCOMES[3];

/** "Promised $50", "Call back Thu, Jan 7". */
export function said(x) {
  if (x.outcome === 'promised' && x.amount_cents) return `Promised ${money(x.amount_cents)}`;
  if (x.outcome === 'callback' && x.callback_date) return `Call back ${date(`${x.callback_date}T12:00:00Z`)}`;
  return outcomeOf(x.outcome).label;
}

/** After "I'm done": writes the messages and opens them. Says nothing when no call was written down. */
export async function openFollowups(to = '/followups', always = false) {
  try {
    const r = await api.post('/api/followups/write', {});
    if (r.written || r.none || always) navigate(to);
    return r.written;
  } catch { return 0; } // the calls are kept; the app says what went wrong
}
