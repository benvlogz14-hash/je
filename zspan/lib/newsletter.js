// The sign-up form, used in the footer of every page and on /newsletter/.
// Netlify Forms picks it up at deploy time (data-netlify, the hidden form-name field and the honeypot).
const { esc } = require('./h');

function signupForm(site, { id = 'nl', big = false } = {}) {
  const nl = site.newsletter || {};
  return `<form class="nl-form${big ? ' nl-form-big' : ''}" name="newsletter" method="POST" action="/newsletter/thanks/" data-netlify="true" netlify-honeypot="bot-field" data-newsletter>
<input type="hidden" name="form-name" value="newsletter">
<p class="nl-hp" aria-hidden="true"><label>Leave this empty <input name="bot-field" tabindex="-1" autocomplete="off"></label></p>
<label class="nl-label" for="${id}-email">${esc(nl.label || 'Your email')}</label>
<div class="nl-row"><input class="nl-input" id="${id}-email" name="email" type="email" required autocomplete="email" inputmode="email" placeholder="you@example.com"><button class="btn nl-btn" type="submit">Sign up</button></div>
<p class="nl-note" data-newsletter-note role="status">Free. One email each weekday morning. Unsubscribe any time.</p>
</form>`;
}

module.exports = { signupForm };
