// Runs before the page draws (a classic script in <head>) so a dark-mode or large-text person never sees a flash of
// the wrong look. It repeats the last appearance store.js saved; store.js applies the real one once the session loads.
(function () {
  try {
    var a = JSON.parse(localStorage.getItem('hq.appearance') || 'null');
    if (!a) return;
    var root = document.documentElement;
    var pref = a.theme === 'dark' || a.theme === 'light' ? a.theme : 'auto';
    var dark = pref === 'dark' || (pref === 'auto' && window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches);
    var scale = { '-1': 0.92, '0': 1, '1': 1.08, '2': 1.18, '3': 1.3 }[String(a.textSize)] || 1;
    root.setAttribute('data-theme', dark ? 'dark' : 'light');
    root.setAttribute('data-theme-pref', pref);
    root.setAttribute('data-text-size', String(a.textSize || 0));
    root.style.setProperty('--text-scale', String(scale));
    if (a.simple) root.setAttribute('data-simple', '');
  } catch (e) { /* private mode or bad data: the defaults are fine */ }
})();
