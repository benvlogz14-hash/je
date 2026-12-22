// The small amount of formatting a text can carry, stored as plain characters in the content files:
//   **bold**   *italic*   [words](https://address or /page/)   \* \[ \\ for the characters themselves
// Written by the live editor (admin/write/) or typed by hand. Everything else is shown exactly as typed.
// build.js also hands this file to the editors as /admin/write/rich.js (window.zsRich), so there is only one copy.
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const SAFE = /^(?:https?:\/\/[^\s"<>]+|mailto:[^\s"<>]+|tel:[+\d() -]+|\/(?!\/)[^\s"<>]*|#[\w-]+)$/i;

// The text as a list: { text, b, i, href }
function tokens(value) {
  const s = String(value == null ? '' : value), out = [];
  const add = (text, st) => { if (!text) return; const l = out[out.length - 1]; if (l && l.b === !!st.b && l.i === !!st.i && l.href === (st.href || '')) l.text += text; else out.push({ text, b: !!st.b, i: !!st.i, href: st.href || '' }); };
  // The end of a mark: a closing `mark` that follows a letter, not a space, and is not escaped.
  const close = (str, from, mark) => { for (let j = from; j < str.length; j++) { if (str[j] === '\\') { j++; continue; } if (mark === '*' && str.startsWith('**', j)) { j++; continue; } if (str.startsWith(mark, j) && j > from && !/\s/.test(str[j - 1])) return mark === '**' && str[j + 2] === '*' && str[j + 3] !== '*' ? j + 1 : j; } return -1; };
  (function walk(str, st) {
    let plain = '';
    const flush = () => { add(plain, st); plain = ''; };
    for (let i = 0; i < str.length; i++) {
      const c = str[i];
      if (c === '\\' && /[\\*[\]]/.test(str[i + 1] || '')) { plain += str[++i]; continue; }
      if (c === '*') {
        const mark = str[i + 1] === '*' ? '**' : '*', from = i + mark.length;
        const end = /\S/.test(str[from] || '') && !st[mark === '**' ? 'b' : 'i'] ? close(str, from, mark) : -1;
        if (end > -1) { flush(); walk(str.slice(from, end), { ...st, [mark === '**' ? 'b' : 'i']: true }); i = end + mark.length - 1; continue; }
        plain += mark; i = from - 1; continue;
      }
      if (c === '[' && !st.href) {
        const m = /^\[((?:\\.|[^\]\\])+)\]\(([^\s()]+)\)/.exec(str.slice(i));
        if (m && SAFE.test(m[2])) { flush(); walk(m[1], { ...st, href: m[2] }); i += m[0].length - 1; continue; }
      }
      plain += c;
    }
    flush();
  })(s, {});
  return out;
}

// As HTML. link(address) can change a link (the Spanish edition sends our own pages to /es/).
const rich = (value, link = (x) => x) => tokens(value).map((k) => {
  let x = esc(k.text);
  if (k.i) x = `<em>${x}</em>`;
  if (k.b) x = `<strong>${x}</strong>`;
  if (k.href) x = `<a href="${esc(link(k.href))}"${/^https?:/i.test(k.href) ? ' target="_blank" rel="noopener noreferrer"' : ''}>${x}</a>`;
  return x;
}).join('');
// The words alone (word counts, search, search engines).
const plain = (value) => tokens(value).map((k) => k.text).join('');

// Text sizes: s, l, xl, xxl (nothing = the normal size). The size goes on a span inside, so it scales whatever it is in.
const SIZES = ['s', 'l', 'xl', 'xxl'];
const sized = (html, size) => (SIZES.includes(size) ? `<span class="tx tx-${size}">${html}</span>` : html);

module.exports = { rich, plain, tokens, sized, SIZES };
