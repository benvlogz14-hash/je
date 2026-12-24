// An answer with a few seconds to take it back. For the simple view, where yes and no are one press: nothing reaches
// the server until the time is up, so a wrong press can be undone for real. Closing the window before then sends it.
import { createStore, useStore } from '/js/lib/store.js';
import { api, apiPath } from '/js/lib/api.js';
import { toast } from '/js/ui/index.js';

const WAIT = 7000;
const held = createStore({}); // approval id -> { send, drop }

/** The ids answered a moment ago, to leave out of lists and counts. */
export const useHeld = () => useStore(held);

/** Answer `a` with 'approve' or 'decline'. `done` runs after the server has it (or refused it). */
export function answerSoon(a, decision, done) {
  if (held.get()[a.id]) return;
  const path = `/api/team/approvals/${encodeURIComponent(a.id)}/decide`;
  const forget = () => held.set((h) => { const n = { ...h }; delete n[a.id]; return n; });
  let over = false;
  const finish = () => { if (over) return false; over = true; clearTimeout(timer); close(); return true; };
  const send = async (leaving) => {
    if (!finish()) return;
    if (leaving) {
      fetch(apiPath(path), { method: 'POST', keepalive: true, credentials: 'same-origin', headers: { 'X-HQ-Request': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ decision }) }).catch(() => {});
      return;
    }
    try { await api.post(path, { decision }); } catch { /* the message is already shown; it goes back on the list */ }
    if (done) await done();
    forget();
  };
  const undo = () => { if (finish()) { forget(); toast('Taken back. It is still waiting for you.'); } };
  held.set((h) => ({ ...h, [a.id]: { send } }));
  const close = toast(decision === 'approve' ? `You said yes: ${a.title}` : `You said no: ${a.title}`, {
    tone: decision === 'approve' ? 'good' : undefined, duration: WAIT + 1000, action: { label: 'Undo', onClick: undo },
  });
  const timer = setTimeout(send, WAIT);
}

addEventListener('pagehide', () => Object.values(held.get()).forEach((x) => x.send(true)));
