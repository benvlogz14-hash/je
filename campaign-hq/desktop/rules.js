// What may open where. Kept apart from main.js so it can be read and tested on its own.
'use strict';

const parse = (u) => { try { return new URL(u); } catch { return null; } };
const under = (host, name) => host === name || host.endsWith(`.${name}`);

/** ActBlue's own pages: the only thing the floating call window may start on. */
function isActBlue(u) {
  const x = parse(u);
  return !!x && x.protocol === 'https:' && under(x.hostname, 'actblue.com');
}
const isWeb = (u) => { const x = parse(u); return !!x && x.protocol === 'https:'; };
const isPhone = (u) => /^tel:[+\d\s().-]{3,24}$/i.test(decodeURIComponent(String(u)));

/** Sign-in pages Campaign HQ itself sends people to (Google Calendar, Instagram and Facebook); they come straight back. */
function isSignIn(u) {
  const x = parse(u);
  return !!x && x.protocol === 'https:' && ['accounts.google.com', 'www.facebook.com', 'm.facebook.com'].includes(x.hostname);
}

/** The address of an online Campaign HQ: https, or this computer. Returns its origin, or null. */
function homeOrigin(text) {
  let t = String(text || '').trim();
  if (t && !/^[a-z]+:\/\//i.test(t)) t = `https://${t}`;
  const x = parse(t);
  if (!x || !x.hostname) return null;
  const here = ['127.0.0.1', 'localhost'].includes(x.hostname);
  if (x.protocol !== 'https:' && !(here && x.protocol === 'http:')) return null;
  if (!here && !x.hostname.includes('.')) return null;
  return x.origin;
}

module.exports = { isActBlue, isWeb, isPhone, isSignIn, homeOrigin };
