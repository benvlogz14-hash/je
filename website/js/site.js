/* Euclidean Media Group — the few things on the site that move.
   Plain JavaScript, no build step. Every page reads fine without it; this adds the phone on the home page,
   the video player for uploaded clips, the filters on the Work page, the plans switch, the mobile menu
   and the forms. */
(function () {
  'use strict';

  /* Where the forms really send. Messages only go out when the site runs on one of these addresses
     (Netlify picks the forms up on its own). Anywhere else, such as a preview, the visitor gets
     a ready-to-copy message and the email address instead. Add the real domain here when it exists. */
  const LIVE_HOSTS = [/\.netlify\.app$/, /(^|\.)euclideanmedia\.com$/];
  const EMAIL = 'hello@euclideanmedia.com'; // PLACEHOLDER: the public inbox

  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const keep = {
    get(k) { try { return JSON.parse(sessionStorage.getItem('emg.' + k)); } catch (e) { return null; } },
    set(k, v) { try { sessionStorage.setItem('emg.' + k, JSON.stringify(v)); } catch (e) { /* storage off */ } },
  };

  let toastTimer;
  function toast(text) {
    let t = $('.toast');
    if (!t) { t = document.createElement('div'); t.className = 'toast'; t.setAttribute('role', 'status'); document.body.appendChild(t); }
    t.textContent = text; t.classList.add('on');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('on'), 2600);
  }
  function copy(text, done) {
    if (!navigator.clipboard) { toast('Copying is not available here'); return; }
    navigator.clipboard.writeText(text).then(() => toast(done || 'Copied'), () => toast('Could not copy'));
  }

  /* ---------- Header ---------- */
  function header() {
    const h = $('.header'), b = $('.menu');
    if (h && b) {
      b.addEventListener('click', () => { const open = h.classList.toggle('open'); b.setAttribute('aria-expanded', String(open)); });
      document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { h.classList.remove('open'); b.setAttribute('aria-expanded', 'false'); } });
    }
    const d = $('#today');
    if (d) d.textContent = new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
    $$('[data-year]').forEach((el) => { el.textContent = String(new Date().getFullYear()); });
    $$('[data-copy]').forEach((el) => el.addEventListener('click', () => copy(el.dataset.copy, el.dataset.done)));
  }

  /* ---------- Home: the phone shows one Short at a time ---------- */
  function phone() {
    const box = $('#phone-shorts'); if (!box) return;
    const items = $$('.short', box), name = $('#phone-name'), count = $('#phone-count');
    let i = 0, timer;
    function set(n) {
      items[i].hidden = true;
      i = (n + items.length) % items.length;
      items[i].hidden = false;
      // restart the caption and progress animations on the newly shown Short
      items[i].querySelectorAll('.caps span, .prog i').forEach((el) => { el.style.animation = 'none'; void el.offsetWidth; el.style.animation = ''; });
      name.textContent = items[i].dataset.name; count.textContent = (i + 1) + ' / ' + items.length;
      clearTimeout(timer); if (!calm) timer = setTimeout(() => set(i + 1), 8000);
    }
    items.forEach((el, k) => { el.hidden = k !== 0; });
    $('#phone-next').addEventListener('click', () => set(i + 1));
    set(0);
  }

  /* ---------- Real clips: preview on hover, open in the player on click ----------
     A tile becomes playable as soon as it holds <video data-src="media/your-clip.mp4">. */
  let dlg, list = [];
  function player(start) {
    if (!dlg) {
      dlg = document.createElement('dialog');
      dlg.className = 'player';
      dlg.setAttribute('aria-label', 'Video player');
      dlg.innerHTML =
        '<div class="in"><div class="screen"><video playsinline controls></video></div>' +
        '<div class="info"><span class="kicker"></span><h3></h3><p class="blurb"></p><span class="count num"></span>' +
        '<div class="acts"><button type="button" class="btn line small" data-step="-1">← Previous</button>' +
        '<button type="button" class="btn line small" data-step="1">Next →</button>' +
        '<a class="btn small" href="contact.html">I want videos like this</a></div></div>' +
        '<button type="button" class="close" aria-label="Close the player">×</button></div>';
      document.body.appendChild(dlg);
      $('.close', dlg).addEventListener('click', () => dlg.close());
      $$('[data-step]', dlg).forEach((b) => b.addEventListener('click', () => step(+b.dataset.step)));
      dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
      dlg.addEventListener('keydown', (e) => { if (e.target.tagName !== 'VIDEO') { if (e.key === 'ArrowRight') step(1); if (e.key === 'ArrowLeft') step(-1); } });
      dlg.addEventListener('close', () => { const v = $('video', dlg); v.pause(); v.removeAttribute('src'); v.load(); });
    }
    show(start);
    if (!dlg.open) dlg.showModal();
  }
  function show(tile) {
    dlg.current = tile;
    const v = $('video', dlg), src = $('video', tile);
    $('.kicker', dlg).textContent = tile.dataset.kind || 'Short';
    $('h3', dlg).textContent = tile.dataset.title || '';
    $('.blurb', dlg).textContent = tile.dataset.blurb || '';
    $('.count', dlg).textContent = (list.indexOf(tile) + 1) + ' of ' + list.length;
    v.poster = src.getAttribute('poster') || ''; v.src = src.dataset.src || src.src;
    v.play().catch(() => { /* the visitor presses play */ });
  }
  function step(n) { const i = list.indexOf(dlg.current); show(list[(i + n + list.length) % list.length]); }
  function clips() {
    $$('.tiles').forEach((grid) => {
      $$('.tile', grid).forEach((t) => {
        const v = $('video', t); if (!v) return;
        t.classList.add('playable'); t.tabIndex = 0; t.setAttribute('role', 'button');
        const on = () => { if (calm) return; if (!v.src && v.dataset.src) v.src = v.dataset.src; v.muted = true; v.play().catch(() => {}); };
        const off = () => v.pause();
        t.addEventListener('mouseenter', on); t.addEventListener('mouseleave', off);
        const open = () => { off(); list = $$('.tile.playable:not([hidden])', grid); player(t); };
        t.addEventListener('click', open);
        t.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });
      });
    });
  }

  /* ---------- Work: filter by kind ---------- */
  function filters() {
    $$('[data-filters]').forEach((bar) => {
      const grid = document.getElementById(bar.dataset.filters); if (!grid) return;
      const count = $('[data-count]', bar.parentNode);
      function pick(tag) {
        $$('.chip', bar).forEach((c) => c.setAttribute('aria-pressed', String(c.dataset.tag === tag)));
        let n = 0;
        $$('[data-tags]', grid).forEach((t) => { const show = tag === 'all' || t.dataset.tags.split(' ').includes(tag); t.hidden = !show; if (show) n++; });
        if (count) count.textContent = n + (n === 1 ? ' video' : ' videos');
      }
      $$('.chip', bar).forEach((c) => c.addEventListener('click', () => pick(c.dataset.tag)));
      pick('all');
    });
  }

  /* ---------- Plans: creators / campaigns switch, and remember the pick for the contact form ---------- */
  function plans() {
    const sw = $('#plan-switch'), box = $('#plan-cards');
    if (sw && box) {
      function pick(lane) {
        $$('button', sw).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.lane === lane)));
        $$('.product', box).forEach((p) => { p.hidden = !(lane === 'all' || p.dataset.lane === lane || p.dataset.lane === 'both'); });
        keep.set('lane', lane);
      }
      $$('button', sw).forEach((b) => b.addEventListener('click', () => pick(b.dataset.lane)));
      pick(keep.get('lane') || 'all');
    }
    $$('[data-plan]').forEach((a) => a.addEventListener('click', () => keep.set('plan', a.dataset.plan)));
    // open a question when a link points straight at it (plans.html#faq-send)
    const openAsked = () => { const d = location.hash && document.getElementById(location.hash.slice(1)); if (d && d.tagName === 'DETAILS') d.open = true; };
    window.addEventListener('hashchange', openAsked); openAsked();
  }

  /* ---------- Forms ---------- */
  const PLAN_NAMES = { shorts: 'Shorts package ($1,200 a month)', youtube: 'Full YouTube management ($2,200 a month)', campaign: 'Campaign social plan ($949 a month)', custom: 'Custom plan for an agency or team', free: 'Just the two free videos for now' };
  const live = () => LIVE_HOSTS.some((r) => r.test(location.hostname));
  async function send(form) {
    if (!live()) return false;
    try {
      const r = await fetch('/', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(new FormData(form)).toString() });
      return r.ok;
    } catch (e) { return false; }
  }
  function contact() {
    const f = $('#contact-form'); if (!f) return;
    const q = new URLSearchParams(location.search);
    const plan = q.get('plan') || keep.get('plan');
    if (plan && PLAN_NAMES[plan]) {
      $('#plan').value = plan;
      const who = { campaign: 'who-campaign', shorts: 'who-creator', youtube: 'who-creator', custom: 'who-agency' }[plan];
      if (who) $('#' + who).checked = true;
    }
    const need = [['name', (v) => v.trim().length > 1], ['email', (v) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v.trim())], ['message', (v) => v.trim().length > 4]];
    function check() {
      let first = null;
      need.forEach(([id, ok]) => { const el = $('#' + id), bad = !ok(el.value); el.closest('.field').classList.toggle('bad', bad); el.setAttribute('aria-invalid', String(bad)); if (bad && !first) first = el; });
      if (first) first.focus();
      return !first;
    }
    $$('input, textarea', f).forEach((el) => el.addEventListener('input', () => { const fl = el.closest('.field'); if (fl) fl.classList.remove('bad'); }));
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!check()) return;
      const btn = $('button[type="submit"]', f), out = $('#contact-result');
      btn.disabled = true; btn.textContent = 'Sending…';
      const data = new FormData(f);
      const text = 'Name: ' + data.get('name') + '\nEmail: ' + data.get('email') + '\nI am: ' + (data.get('who') || 'not said') + '\nChannel or campaign: ' + (data.get('link') || '-') + '\nInterested in: ' + (PLAN_NAMES[data.get('plan')] || 'Not sure yet') + '\n\n' + data.get('message');
      const ok = await send(f);
      out.hidden = false;
      if (ok) {
        out.innerHTML = '<div class="notice ok"><b>Got it. Thank you.</b> One of the founders reads every message and answers within a working day. Your two free videos start as soon as we have a link to your footage.</div>';
        f.reset(); f.hidden = true; keep.set('plan', null);
      } else {
        btn.disabled = false; btn.textContent = 'Send it';
        out.innerHTML = '<div class="notice"><b>This copy of the site can\'t send messages yet.</b> Email us at <b>' + esc(EMAIL) + '</b>. Your message is ready below: copy it and paste it into the email.</div>' +
          '<textarea readonly aria-label="Your message, ready to paste" style="margin-top:12px">' + esc(text) + '</textarea>' +
          '<div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:12px"><button type="button" class="btn small" id="copy-text">Copy my message</button><button type="button" class="btn line small" id="copy-mail">Copy the email address</button></div>';
        $('#copy-text').addEventListener('click', () => copy(text, 'Message copied'));
        $('#copy-mail').addEventListener('click', () => copy(EMAIL, 'Address copied'));
      }
      out.scrollIntoView({ block: 'nearest', behavior: calm ? 'auto' : 'smooth' });
    });
  }
  function signup() {
    const f = $('#reel-form'); if (!f) return;
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      const em = $('input[type="email"]', f);
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(em.value.trim())) { em.focus(); toast('That email doesn\'t look right'); return; }
      if (await send(f)) { f.outerHTML = '<p><b>You\'re on the list.</b> One email a month with the best of what we made.</p>'; }
      else { toast('Sign-ups open when the site goes live. Email ' + EMAIL + ' and say "reel".'); }
    });
  }

  function start() { header(); phone(); clips(); filters(); plans(); contact(); signup(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
