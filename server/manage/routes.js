'use strict';
/**
 * The management side of Euclidean, mounted from api.js: each module here exports routes(r) and adds its own
 * /api/... paths. A module that isn't there yet is skipped, so the app always starts.
 *   home.js      Home page: today, counts for the sidebar badges
 *   team.js      The founders' Team chat (Ryan and Ben), ideas and hand-offs
 *   notes.js     Notebooks and notes
 *   reminders.js Reminders on calendar events that ring
 *   clientlog.js The per-client log (everything that happened with a client)
 *   comms.js     Client communication templates and automatic messages (drafts first)
 *   tax.js       Taxes per founder: self-employment tax, QBI and the other breaks, state, quarterly payments
 */
const fs = require('fs');
const path = require('path');
module.exports = (r) => {
  for (const m of ['home', 'team', 'notes', 'reminders', 'clientlog', 'money', 'plans', 'comms', 'posting', 'review', 'tax']) {
    if (!fs.existsSync(path.join(__dirname, `${m}.js`))) continue;
    const mod = require(`./${m}`);
    if (typeof mod.routes === 'function') mod.routes(r);
  }
};
