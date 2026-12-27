// Talk to HAL out loud (Dec 21, Ryan: "click record, a red box around the whole screen like the iPhone voice memo,
// I say it, he responds out loud, brings me to that page, and we talk back and forth").
//
// Press the red record button by HAL's eye (or Ctrl+Shift+Space): a red ring glows around the whole screen and a
// voice-memo card shows the time and your voice as moving bars. Stop talking and it stops by itself (about a second of
// quiet), the free speech-to-text on this PC writes it down, HAL does it (pages open at once; his instant commands
// need no AI), answers out loud, then listens again so you can go back and forth. Esc or × ends it; click the card
// while he talks to cut in. With Claude switched on, what you say goes to Claude instead and Claude's answer is read
// out the same way; "talk it over with Claude" has HAL and Claude discuss it out loud.
import { html, useState, useEffect, useRef, navigate, toast } from '../lib/ui.js';
import { api } from '../lib/api.js';
import { play } from '../lib/sound.js';

const PREF = (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } };
const SAVE = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private window */ } };

/** Pick HAL's voice once: a low English voice from the PC's own voices. */
function voice() {
  const vs = window.speechSynthesis?.getVoices?.() || [];
  return vs.find((v) => /david|guy|mark|daniel|george|ryan|male/i.test(v.name) && /^en/i.test(v.lang)) || vs.find((v) => /^en/i.test(v.lang)) || null;
}
/** Say it out loud, sentence by sentence (long single utterances get cut off in Chromium). Resolves when he's done. */
// Only the newest reply ever speaks: Chrome reports a cancelled sentence as finished, so without this an older reply
// went on to its next sentence over the new one (HAL talking over himself).
let sayTurn = 0;
/** Stop talking now, for good (no leftover sentence starts after this). */
export function shush() { sayTurn++; try { window.speechSynthesis?.cancel(); } catch { /* no voices */ } }
export function sayAloud(text, { who = 'hal' } = {}) {
  const mine = ++sayTurn;
  const s = window.speechSynthesis; if (!s || !text) return Promise.resolve();
  let t = String(text).replace(/https?:\/\/\S+/g, '').replace(/[*_#`>|]/g, '').replace(/\s+/g, ' ').trim();
  if (t.length > 520) t = `${t.slice(0, 500).replace(/[^.!?]*$/, '')} The rest is on screen.`;
  const parts = t.match(/[^.!?]+[.!?]+|[^.!?]+$/g) || [t];
  s.cancel();
  return new Promise((done) => {
    // Some PCs have no voices or never fire "end": carry on after about as long as the words take to say.
    let over = false; const resolve = () => { if (!over) { over = true; clearTimeout(guard); done(); } };
    const guard = setTimeout(() => { if (mine === sayTurn) s.cancel(); resolve(); }, 4000 + t.length * 90);
    let i = 0; const v = voice();
    const next = () => {
      if (mine !== sayTurn || i >= parts.length) return resolve();
      const u = new SpeechSynthesisUtterance(parts[i++].trim());
      u.voice = who === 'claude' ? ((s.getVoices() || []).find((x) => /zira|aria|jenny|samantha|female/i.test(x.name) && /^en/i.test(x.lang)) || v) : v;
      u.rate = who === 'claude' ? 1.12 : 1.1; u.pitch = who === 'claude' ? 1 : 0.82;
      u.onend = () => (mine === sayTurn ? next() : resolve()); u.onerror = () => resolve();
      s.speak(u);
    };
    next();
  });
}

const fmt = (ms) => { const s = Math.floor(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

/**
 * The voice session. phase: listen → think → (wait for Claude) → speak → listen again (Keep talking) or done.
 * `context` is what HAL sees of the page (route, open clip).
 */
export function VoiceMode({ context, onClose, onSent }) {
  const [phase, setPhase] = useState('listen');
  const [heard, setHeard] = useState(''); const [reply, setReply] = useState(''); const [who, setWho] = useState('hal');
  const [elapsed, setElapsed] = useState(0);
  const [keep, setKeep] = useState(() => PREF('eu.halKeepTalking', true));
  const [toClaude, setToClaude] = useState(() => PREF('eu.halToClaude', false));
  useEffect(() => { const f = (e) => setToClaude(!!e.detail); window.addEventListener('eu:hal-claude', f); return () => window.removeEventListener('eu:hal-claude', f); }, []);
  const canvas = useRef(null); const rt = useRef({}); const alive = useRef(true);
  // The card can be dragged anywhere by its top bar; it remembers the spot (null = bottom centre).
  const [pos, setPos] = useState(() => PREF('eu.halVoicePos', null));
  const grab = (e) => {
    if (e.button !== 0 || e.target.closest('button,input,label')) return; e.preventDefault();
    const card = e.currentTarget.closest('.hv-card').getBoundingClientRect(); const ox = e.clientX - card.left, oy = e.clientY - card.top; let last = null;
    const mv = (ev) => { last = { x: Math.max(4, Math.min(window.innerWidth - card.width - 4, ev.clientX - ox)), y: Math.max(4, Math.min(window.innerHeight - 60, ev.clientY - oy)) }; setPos(last); };
    const up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); if (last) SAVE('eu.halVoicePos', last); };
    window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up);
  };
  const keepRef = useRef(keep); keepRef.current = keep; const claudeRef = useRef(toClaude); claudeRef.current = toClaude;

  const cleanupMic = () => {
    const r = rt.current; cancelAnimationFrame(r.raf); clearInterval(r.tick); r.bargeStop?.();
    try { if (r.rec && r.rec.state !== 'inactive') r.rec.stop(); } catch { /* stopped */ }
    r.stream?.getTracks().forEach((t) => t.stop()); try { r.src?.disconnect(); } catch { /* gone */ }
    rt.current = { ...r, stream: null, rec: null, src: null };
  };
  const end = () => { alive.current = false; cleanupMic(); try { rt.current.ac?.close(); } catch { /* closed */ } shush(); rt.current.off?.(); onClose(); };

  // Cut in: while HAL (or Claude) talks, the mic keeps an ear open. Talk over him for about 2 seconds and he stops
  // and listens. Background noise and his own voice coming back through the speakers never count.
  const barge = async () => {
    rt.current.bargeStop?.();
    let stream; try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }); } catch { return; }
    const ac = rt.current.ac;
    if (!alive.current || phaseRef.current !== 'speak' || !ac) { stream.getTracks().forEach((t) => t.stop()); return; }
    const src = ac.createMediaStreamSource(stream); const an = ac.createAnalyser(); an.fftSize = 1024; src.connect(an);
    // Only steady talking counts (Dec 21, Ryan: "way too sensitive ... a little background noise and he stopped"):
    // the sound has to be in the voice range (250 Hz-3.5 kHz, where a fan's hum or a bump isn't), well above both the
    // room you were in before he spoke and his own voice coming back (its loud end, measured over his first second),
    // and it has to keep going: 2 seconds with no break longer than a quarter second.
    const buf = new Float32Array(an.fftSize); const fq = new Uint8Array(an.frequencyBinCount); const hz = ac.sampleRate / an.fftSize;
    const lo = Math.floor(250 / hz), hi = Math.ceil(3500 / hz);
    const t0 = performance.now(); let prev = t0, loud = 0, quiet = 0, raf = 0; const echo = [];
    const room = Math.max(0.004, rt.current.room || 0.006);
    const stop = () => { cancelAnimationFrame(raf); stream.getTracks().forEach((t) => t.stop()); try { src.disconnect(); } catch { /* gone */ } if (rt.current.bargeStop === stop) rt.current.bargeStop = null; };
    rt.current.bargeStop = stop;
    const tick = () => {
      if (!alive.current || phaseRef.current !== 'speak') return stop();
      an.getFloatTimeDomainData(buf); let q = 0; for (let i = 0; i < buf.length; i++) q += buf[i] * buf[i];
      const rms = Math.sqrt(q / buf.length); const now = performance.now(); const dt = Math.min(100, now - prev); prev = now;
      an.getByteFrequencyData(fq); let band = 0, all = 0; for (let i = 1; i < fq.length; i++) { const e = fq[i] * fq[i]; all += e; if (i >= lo && i <= hi) band += e; }
      const voiceLike = all > 0 && band / all > 0.6;
      if (now - t0 < 1000) echo.push(rms); else {
        const e = echo.slice().sort((a, b) => a - b); const echoHi = e.length ? e[Math.floor(e.length * 0.9)] : 0.01;
        const thr = Math.max(0.05, room * 6, echoHi * 1.8);
        if (rms > thr && voiceLike) { loud += dt; quiet = 0; } else { quiet += dt; if (quiet > 250) loud = 0; }
        if (loud >= 2000) { stop(); rt.current.sg = (rt.current.sg || 0) + 1; try { shush(); rt.current.off?.(); play('tap'); } catch (e) { console.warn('cut-in', e); } listen(); return; }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
  };
  const startSpeak = (w, text) => { setWho(w); setReply(text); setPhase('speak'); phaseRef.current = 'speak'; barge(); };

  // Speak a list of replies in order, then listen again when Keep talking is on.
  const speakAll = async (items) => {
    const g = rt.current.sg = (rt.current.sg || 0) + 1;
    for (const it of items) {
      if (!alive.current) return;
      startSpeak(it.who, it.text);
      await sayAloud(it.text, { who: it.who });
      if (rt.current.sg !== g) return;
    }
    rt.current.bargeStop?.();
    if (!alive.current) return;
    if (keepRef.current) listen(); else { setPhase('done'); setTimeout(() => alive.current && end(), 2500); }
  };

  // After a message to Claude (or a HAL + Claude talk), read out what arrives in HAL's chat, in order. Once Claude
  // has spoken and nothing new comes for ~6 s (HAL's closing line or his answer to Claude's "@hal" come within that),
  // it listens again. Gives up after 4 minutes (the answer stays in HAL's chat).
  const awaitReplies = (since) => {
    setPhase('wait'); setWho('claude'); setReply('');
    const seen = new Set(); const queue = []; let running = false, gotClaude = false, lastAt = Date.now(), done = false;
    const finish = () => { if (done) return; done = true; stopAll(); if (!alive.current) return; if (keepRef.current) listen(); else { setPhase('done'); setTimeout(() => alive.current && end(), 2500); } };
    const run = async () => {
      running = true; const g = rt.current.sg = (rt.current.sg || 0) + 1;
      while (queue.length && alive.current) {
        const m = queue.shift(); if (m.who === 'claude') gotClaude = true; if (m.navigate) navigate(m.navigate);
        startSpeak(m.who === 'claude' ? 'claude' : 'hal', m.text);
        await sayAloud(m.text, { who: m.who === 'claude' ? 'claude' : 'hal' });
        if (rt.current.sg !== g) { running = false; done = true; return; }
      }
      rt.current.bargeStop?.();
      running = false;
      if (!alive.current || done) return;
      if (gotClaude) setTimeout(() => { if (!running && !queue.length && Date.now() - lastAt > 3200) finish(); }, 3500);
      else setPhase('wait');
    };
    const check = async () => {
      if (!alive.current || done) return;
      let list = []; try { list = await api.get('/api/hal/history'); } catch { return; }
      const fresh = list.filter((m) => !seen.has(m.id) && (m.who === 'claude' || (m.who === 'hal' && !claudeRef.current)) && new Date(m.createdAt).getTime() >= since - 500 && m.text && !m.toHal);
      if (!fresh.length) return;
      for (const m of fresh) { seen.add(m.id); queue.push(m); }
      lastAt = Date.now(); if (!running) run();
    };
    const off = api.on('hal', () => { check(); });
    const poll = setInterval(check, 1000);
    const stopAt = setTimeout(() => { if (!alive.current || done) return; done = true; stopAll(); setReply("Claude is taking a while. The answer will be in HAL's chat."); setPhase('done'); }, 240000);
    const stopAll = () => { off(); clearInterval(poll); clearTimeout(stopAt); };
    rt.current.off = stopAll;
  };
  const phaseRef = useRef(phase); phaseRef.current = phase;

  const send = async (text) => {
    setPhase('think'); setHeard(text);
    const since = Date.now();
    try {
      const r = await api.post('/api/hal/chat', { text, context: { ...context, voice: true, toClaude: claudeRef.current } });
      onSent?.();
      if (!alive.current) return;
      if (r.navigate) navigate(r.navigate);
      if (r.claude && !r.text) return awaitReplies(since);
      play('receive');
      await speakAll([{ who: 'hal', text: r.text || 'Done.' }]);
    } catch (e) { setReply(e.message); setWho('hal'); setPhase('done'); }
  };

  const listen = async () => {
    cleanupMic(); setHeard(''); setPhase('listen'); phaseRef.current = 'listen'; setElapsed(0);
    let stream;
    // A page opened from another computer or a phone over plain http has no microphone at all (browsers only allow it
    // in the desktop app, on this PC, or over https): say that instead of the Windows settings tip.
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') { toast("Talking to HAL needs a microphone, and this window can't use one. Use the Euclidean app on this PC (or type to HAL instead).", { kind: 'warn' }); return end(); }
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }); }
    catch (e) { toast(/NotFound|DevicesNotFound|Overconstrained/i.test(e?.name || '') ? 'No microphone found. Plug one in (or turn it on), then press record again. You can always type to HAL instead.' : 'Euclidean needs your microphone to hear you. Allow it in Windows Settings → Privacy → Microphone, then press record again.', { kind: 'warn' }); return end(); }
    if (!alive.current) { stream.getTracks().forEach((t) => t.stop()); return; }
    // One audio context for the whole session, made on the first press (a context made later, without a click, can
    // start "suspended" and hear nothing).
    let ac, src, an, rec;
    try {
      ac = rt.current.ac || new (window.AudioContext || window.webkitAudioContext)(); if (ac.state === 'suspended') ac.resume().catch(() => {});
      src = ac.createMediaStreamSource(stream);
      an = ac.createAnalyser(); an.fftSize = 1024; src.connect(an);
      rec = new MediaRecorder(stream);
    } catch (e) { stream.getTracks().forEach((t) => t.stop()); toast(`The microphone couldn't start (${e?.message || 'unknown problem'}). Type to HAL instead, or try again.`, { kind: 'warn' }); return end(); }
    const chunks = [];
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    const started = Date.now(); let floor = 0, samples = 0, spoke = false, lastLoud = 0, bars = [];
    rec.onstop = async () => {
      const got = spoke; cleanupMic();
      if (!alive.current) return;
      if (!got) { setReply(phaseRef.current === 'listen' && keepRef.current ? "I didn't hear anything. Press record when you want me." : ''); setPhase('done'); setTimeout(() => alive.current && end(), 1800); return; }
      setPhase('think'); setHeard('…');
      try {
        const file = new File(chunks, 'hal.webm', { type: rec.mimeType || 'audio/webm' });
        const res = await api.upload('/api/hal/listen', [file], {});
        const text = String(res.text || '').trim();
        if (!text || text.length < 2) { setReply("I didn't catch that. Say it again."); setWho('hal'); return keepRef.current ? speakAll([{ who: 'hal', text: "I didn't catch that." }]) : setPhase('done'); }
        if (/^(?:stop|that'?s all|that is all|thanks hal|thank you hal|goodbye|bye|never mind|nevermind|we'?re done|done)\.?$/i.test(text)) { await sayAloud('Standing by.'); return end(); }
        send(text);
      } catch (e) { setReply(e.message); setPhase('done'); }
    };
    rt.current = { ...rt.current, stream, ac, src, rec, stop: () => rec.state !== 'inactive' && rec.stop() };
    rec.start(200); play('tap');
    const buf = new Float32Array(an.fftSize);
    const loop = () => {
      an.getFloatTimeDomainData(buf); let sum = 0; for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
      const rms = Math.sqrt(sum / buf.length); const now = Date.now();
      // The room's own level from the first 0.3 s (the quietest moment, in case you start talking straight away);
      // speech is anything well above it, capped so a noisy room or an instant start still counts.
      if (now - started < 300) { floor = samples ? Math.min(floor, rms) : rms; samples++; rt.current.room = floor; } else {
        const base = samples ? floor : 0.005; const thr = Math.min(0.045, Math.max(0.015, base * 2.6));
        if (rms > thr) { spoke = true; lastLoud = now; }
        // stop on ~0.7 s of quiet after speaking; give up after 8 s of nothing; never longer than 45 s
        if ((spoke && now - lastLoud > 700) || (!spoke && now - started > 8000) || now - started > 45000) { rec.state !== 'inactive' && rec.stop(); return; }
      }
      bars.push(Math.min(1, rms * 9)); if (bars.length > 70) bars = bars.slice(-70);
      const cv = canvas.current; if (cv) {
        const g = cv.getContext('2d'); const W = cv.width, H = cv.height; g.clearRect(0, 0, W, H);
        const red = getComputedStyle(document.documentElement).getPropertyValue('--hv-red').trim() || '#ff3b30';
        bars.forEach((v, i) => { const h = Math.max(3, v * H * 0.92); const x = W - (bars.length - i) * (W / 70); g.fillStyle = red; g.globalAlpha = 0.35 + 0.65 * (i / bars.length); g.fillRect(x, (H - h) / 2, W / 70 - 2, h); });
        g.globalAlpha = 1;
      }
      rt.current.raf = requestAnimationFrame(loop);
    };
    rt.current.raf = requestAnimationFrame(loop);
    rt.current.tick = setInterval(() => setElapsed(Date.now() - started), 250);
  };

  useEffect(() => { alive.current = true; listen(); const k = (e) => { if (e.key === 'Escape') { e.preventDefault(); end(); } }; window.addEventListener('keydown', k, true); return () => { window.removeEventListener('keydown', k, true); alive.current = false; cleanupMic(); shush(); rt.current.off?.(); }; }, []);

  const tap = () => { if (phase === 'listen') rt.current.stop?.(); else if (phase === 'speak' || phase === 'done') { rt.current.sg = (rt.current.sg || 0) + 1; rt.current.off?.(); shush(); listen(); } };
  const label = { listen: 'Listening', think: 'Thinking', wait: 'Claude is working on it', speak: who === 'claude' ? 'Claude' : 'HAL', done: toClaude ? 'Claude' : 'HAL' }[phase];
  return html`<div class=${'hv-ring ' + phase + (who === 'claude' && (phase === 'speak' || phase === 'wait') ? ' claude' : '')} aria-hidden="true" />
    <div class=${'hv-card ' + phase + (pos ? ' moved' : '') + (toClaude ? ' to-claude' : '')} role="dialog" aria-label=${toClaude ? 'Talking to Claude' : 'Talking to HAL'} style=${pos ? { left: `${pos.x}px`, top: `${pos.y}px`, bottom: 'auto', transform: 'none' } : null}>
      <div class="hv-top" title="Drag to move (double-click to put it back)" onPointerDown=${grab} onDblClick=${() => { setPos(null); SAVE('eu.halVoicePos', null); }}><span class="hv-dot" /><b class="grow">${label}</b>
        <span class="hv-seg" role="group" aria-label="Who you're talking to"><button type="button" class=${toClaude ? '' : 'on'} onClick=${() => { setToClaude(false); SAVE('eu.halToClaude', false); window.dispatchEvent(new CustomEvent('eu:hal-claude', { detail: false })); }}>HAL</button><button type="button" class=${toClaude ? 'on' : ''} onClick=${() => { setToClaude(true); SAVE('eu.halToClaude', true); window.dispatchEvent(new CustomEvent('eu:hal-claude', { detail: true })); }}>Claude</button></span>${phase === 'listen' ? html`<span class="hv-time tnum">${fmt(elapsed)}</span>` : null}<button type="button" class="hv-x" title="Stop talking (Esc)" onClick=${end}>×</button></div>
      ${phase === 'listen' ? html`<canvas ref=${canvas} class="hv-wave" width="560" height="84" />` : html`<div class=${'hv-eye ' + phase + (who === 'claude' || toClaude ? ' claude' : '')}>${toClaude ? html`<span class="hv-claude">✳</span>` : html`<span class="hal-eye" />`}</div>`}
      ${heard && heard !== '…' ? html`<div class="hv-heard">“${heard}”</div>` : phase === 'listen' ? html`<div class="hv-hint">${toClaude ? "Talk to Claude: it can read and run Euclidean for you. Stop talking and it goes." : 'Say it: "go to Finance", "Stringer paid 1000", "remind me at 3 to call Ben", "talk it over with Claude: …". Stop talking and I\'ll go.'}</div>` : null}
      ${reply && phase !== 'listen' ? html`<div class=${'hv-reply' + (who === 'claude' ? ' claude' : '')}>${reply}</div>` : null}
      ${phase === 'speak' ? html`<div class="hv-hint">Talk over ${who === 'claude' ? 'Claude' : 'me'} for 2 seconds to cut in.</div>` : null}
      <div class="hv-actions">
        <label class="hv-opt"><input type="checkbox" checked=${keep} onChange=${(e) => { setKeep(e.target.checked); SAVE('eu.halKeepTalking', e.target.checked); }} /> Keep talking</label>
        <button type="button" class=${'hv-big ' + phase} title=${phase === 'listen' ? 'Done talking' : 'Talk again'} onClick=${tap}><span /></button>
        <span class="hv-opt">${toClaude ? 'Just you and Claude' : 'HAL answers'}</span>
      </div>
    </div>`;
}
