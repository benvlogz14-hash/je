// ActBlue inside Campaign HQ: a floating window with a thick pastel frame that is dragged by its top bar, resized from
// any edge, hidden to a small button and brought back, all without leaving the app. The page inside is ActBlue's own
// (a real browser view, Electron's <webview>), so it needs the Campaign HQ desktop app (desktop/): ActBlue does not let
// other websites show its pages, so in a normal browser calls.js opens a separate window instead.
// Campaign HQ never reads what is on ActBlue's page.

import { html, useState, useEffect, useRef } from '/js/lib/html.js';
import { useCss } from '/js/lib/css.js';
import { Portal, Button, IconButton, Icon } from '/js/ui/index.js';

/** True when ActBlue can be shown inside the app: the desktop app, or the clickable demo (a stand-in page). */
export const inApp = () => !!((window.campaignHQ && window.campaignHQ.desktop) || window.hqCallPreview);

const KEY = 'hq.calls.window';
const EDGE = 12;
const MIN_W = 460;
const MIN_H = 380;
const SIDES = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'];

const full = () => ({ x: EDGE, y: EDGE, w: innerWidth - EDGE * 2, h: innerHeight - EDGE * 2 });
/** Keeps the whole frame on the screen, so it can never be lost off an edge. */
function fit(b) {
  const w = Math.min(Math.max(b.w, Math.min(MIN_W, innerWidth - EDGE * 2)), innerWidth - EDGE * 2);
  const h = Math.min(Math.max(b.h, Math.min(MIN_H, innerHeight - EDGE * 2)), innerHeight - EDGE * 2);
  return {
    w, h,
    x: Math.min(Math.max(b.x, EDGE), innerWidth - EDGE - w),
    y: Math.min(Math.max(b.y, EDGE), innerHeight - EDGE - h),
  };
}
function first() {
  try {
    const b = JSON.parse(localStorage.getItem(KEY));
    if (b && [b.x, b.y, b.w, b.h].every(Number.isFinite)) return fit(b);
  } catch { /* nothing saved */ }
  const w = Math.min(1180, innerWidth - 96);
  const h = innerHeight - 72;
  return fit({ w, h, x: (innerWidth - w) / 2, y: (innerHeight - h) / 2 });
}

/** `lock`: nothing behind it can be pressed while it is open (the candidate's screen, so a stray click changes nothing). */
export function CallWindow({ url, small, lock, onSmall, onDone }) {
  useCss('/css/pages/schedule-callwindow.css');
  const [box, setBox] = useState(first);
  const [big, setBig] = useState(false);
  const [moving, setMoving] = useState(false);
  const [state, setState] = useState({ loading: true, failed: false, back: false });
  const hold = useRef(null);
  const view = useRef(null);
  const drag = useRef(null);
  const real = !!(window.campaignHQ && window.campaignHQ.desktop);

  useEffect(() => {
    const again = () => setBox((b) => fit(b));
    window.addEventListener('resize', again);
    return () => window.removeEventListener('resize', again);
  }, []);

  // Locked: the app behind is out of reach of the mouse and the keyboard until it is hidden or done.
  useEffect(() => {
    const app = document.getElementById('app');
    if (!lock || small || !app) return undefined;
    app.inert = true;
    return () => { app.inert = false; };
  }, [lock, small]);

  // The browser view is made once by hand: moving or drawing it again would load ActBlue from the start.
  useEffect(() => {
    if (!real) { setState({ loading: false, failed: false, back: false }); return undefined; }
    const v = document.createElement('webview');
    v.setAttribute('partition', 'persist:actblue');
    v.setAttribute('allowpopups', '');
    v.setAttribute('src', url);
    v.className = 'callwin__view';
    const set = (x) => setState((s) => ({ ...s, ...x }));
    v.addEventListener('did-start-loading', () => set({ loading: true }));
    v.addEventListener('did-stop-loading', () => set({ loading: false, back: v.canGoBack() }));
    v.addEventListener('did-navigate', () => set({ failed: false }));
    v.addEventListener('did-fail-load', (e) => { if (e.isMainFrame && e.errorCode !== -3) set({ loading: false, failed: true }); });
    hold.current.appendChild(v);
    view.current = v;
    return () => { view.current = null; v.remove(); };
  }, []);

  const down = (side) => (e) => {
    if (e.button || (side === 'move' && e.target.closest('button'))) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { side, px: e.clientX, py: e.clientY, b: big ? full() : box };
    setMoving(true);
  };
  const move = (e) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.px;
    const dy = e.clientY - d.py;
    if (!dx && !dy) return;
    const b = { ...d.b };
    if (d.side === 'move') {
      if (big) return; // it fills the app: nothing to move until it is made smaller
      b.x += dx; b.y += dy;
    } else {
      const right = b.x + b.w;
      const bottom = b.y + b.h;
      if (d.side.includes('e')) b.w = Math.max(MIN_W, Math.min(b.w + dx, innerWidth - EDGE - b.x));
      if (d.side.includes('s')) b.h = Math.max(MIN_H, Math.min(b.h + dy, innerHeight - EDGE - b.y));
      if (d.side.includes('w')) { b.x = Math.min(Math.max(EDGE, b.x + dx), right - MIN_W); b.w = right - b.x; }
      if (d.side.includes('n')) { b.y = Math.min(Math.max(EDGE, b.y + dy), bottom - MIN_H); b.h = bottom - b.y; }
      if (big) setBig(false);
    }
    setBox(fit(b));
  };
  const up = () => {
    if (!drag.current) return;
    drag.current = null;
    setMoving(false);
    setBox((b) => { try { localStorage.setItem(KEY, JSON.stringify(b)); } catch { /* not remembered */ } return b; });
  };
  const grab = (side) => ({ onPointerDown: down(side), onPointerMove: move, onPointerUp: up, onPointerCancel: up });
  const again = () => { setState((s) => ({ ...s, failed: false, loading: true })); if (view.current) view.current.loadURL(url).catch(() => {}); };

  const b = big ? full() : box;
  return html`<${Portal}>
    ${lock && !small && html`<div class="callwin-lock" aria-hidden="true"></div>`}
    <section class=${`callwin${small ? ' is-small' : ''}${moving ? ' is-moving' : ''}`} data-tone="mint" role="dialog" aria-label="ActBlue call time" aria-hidden=${small ? 'true' : undefined}
        style=${{ left: `${b.x}px`, top: `${b.y}px`, width: `${b.w}px`, height: `${b.h}px` }}>
      <header class="callwin__bar" ...${grab('move')} onDblClick=${(e) => { if (!e.target.closest('button')) setBig(!big); }}>
        ${state.back
          ? html`<${Button} size="sm" icon="arrow-left" onClick=${() => view.current && view.current.goBack()}>Back<//>`
          : html`<span class="callwin__icon"><${Icon} name="phone" size=${20} /></span>`}
        <h2>Call time</h2>
        <span class="callwin__tools">
          <${IconButton} icon=${big ? 'minimize-2' : 'maximize-2'} label=${big ? 'Make it smaller' : 'Make it bigger'} onClick=${() => setBig(!big)} />
          <${Button} icon="minus" onClick=${onSmall}>Hide<//>
          <${Button} variant="primary" icon="check" onClick=${onDone}>I'm done<//>
        </span>
      </header>
      <div class="callwin__page" ref=${hold}>
        ${!real && html`<${StandIn} />`}
        ${state.loading && html`<div class="callwin__load" role="status"><span>Opening ActBlue</span></div>`}
        ${state.failed && html`<div class="callwin__fail" role="alert">
          <h3>ActBlue did not open</h3>
          <p>Check that this computer is on the internet, then try again.</p>
          <${Button} size="lg" variant="primary" icon="refresh-cw" onClick=${again}>Try again<//>
        </div>`}
      </div>
      ${SIDES.map((s) => html`<span key=${s} class=${`callwin__edge is-${s}`} ...${grab(s)} />`)}
    </section>
    ${small && html`<button type="button" class="callwin-open" data-tone="mint" onClick=${() => onSmall(false)}>
      <${Icon} name="phone" size=${24} /><span>Back to my calls</span></button>`}
  <//>`;
}

/** The demo has no ActBlue account to open, so it says what goes here. */
function StandIn() {
  return html`<div class="callwin__demo">
    <h3>ActBlue's own Call Time page opens here</h3>
    <p>In the Campaign HQ desktop app, this is the real ActBlue website. Sign in once and it remembers you.</p>
    <p>Drag the green bar to move this window. Pull an edge to change its size. Press Hide to put it away and keep working.</p>
  </div>`;
}
