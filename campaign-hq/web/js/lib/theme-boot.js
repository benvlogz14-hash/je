// Runs before the page draws (a classic script in <head>) so a grayscale or large-text person never sees a flash of
// the wrong look. It repeats the last appearance store.js saved; store.js applies the real one once the session loads.
(function () {
  try {
    var a = JSON.parse(localStorage.getItem('hq.appearance') || 'null');
    if (!a) return;
    var root = document.documentElement;
    var scale = { '-1': 0.92, '0': 1, '1': 1.08, '2': 1.18, '3': 1.3 }[String(a.textSize)] || 1;
    root.setAttribute('data-theme', /^(ocean|sunset|flag|gray)$/.test(a.theme) ? a.theme : 'light');
    root.setAttribute('data-text-size', String(a.textSize || 0));
    root.style.setProperty('--text-scale', String(scale));
    if (a.simple) root.setAttribute('data-simple', '');
  } catch (e) { /* private mode or bad data: the defaults are fine */ }
})();
