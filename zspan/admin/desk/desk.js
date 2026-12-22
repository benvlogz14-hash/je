// The desk: what is waiting for approval, what is scheduled, the drafts, and everything on the site. Each one opens on the page.
(function () {
  var IO = window.zsIO, box = document.getElementById('desk'), esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var when = function (t) { var d = new Date(t); return isNaN(d) ? '' : d.toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }); };
  var stand = function (a) { var r = a.review || {}; return r.state === 'waiting' || r.state === 'changes' ? r.state : a.draft ? 'draft' : new Date(a.published) > new Date() ? 'scheduled' : 'live'; };
  var row = function (a) {
    var r = a.review || {}, s = stand(a), me = IO.id() || 'this-computer';
    var side = s === 'waiting' ? (r.byId === me ? 'You sent it ' : 'From ' + r.by + ', ') + when(r.at) + (new Date(a.published) > new Date() ? ' · for ' + when(a.published) : '') : s === 'changes' ? (r.okBy || '') + ' asked for changes' : s === 'scheduled' ? 'Goes out ' + when(a.published) : s === 'draft' ? a.author || '' : (a.author || '') + ' · ' + when(a.updated || a.published);
    return '<li><a href="/admin/write/?story=' + encodeURIComponent(a.id) + '"><b>' + esc(a.title || 'No headline yet') + '</b><span>' + esc(side) + '</span></a></li>';
  };
  function stop(m, link, label) { box.innerHTML = '<div class="w-note" role="alert">' + esc(m) + '<br><a class="b solid" href="' + link + '">' + label + '</a></div>'; }
  async function load() {
    await IO.start();
    var got = await Promise.all([fetch('/admin/desk/stories.json', { cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : []; }, function () { return []; }), IO.names('content/articles'), IO.names('content/templates')]);
    var known = {}; got[0].forEach(function (a) { known[a.id] = a; });
    // The list is made when the site is built (a minute after each save). Anything new, or not out yet, is read again now.
    var again = got[1].filter(function (n) { return !known[n] || stand(known[n]) !== 'live'; }).slice(0, 80);
    await Promise.all(again.map(function (n) { return IO.readJson('content/articles/' + n + '.json').then(function (f) { if (f) known[n] = Object.assign({ id: n }, f.data); }, function () { /* the older copy will do */ }); }));
    var tpl = await Promise.all(got[2].map(function (n) { return IO.readJson('content/templates/' + n + '.json').then(function (f) { return f && Object.assign({ id: n }, f.data); }, function () { return null; }); }));
    return { stories: got[1].map(function (n) { return known[n]; }).filter(Boolean), tpl: tpl.filter(Boolean).sort(function (a, b) { return (a.order || 99) - (b.order || 99); }) };
  }
  function draw(d) {
    var g = { waiting: [], changes: [], scheduled: [], draft: [], live: [] }; d.stories.forEach(function (a) { g[stand(a)].push(a); });
    g.scheduled.sort(function (a, b) { return new Date(a.published) - new Date(b.published); }); g.live.sort(function (a, b) { return new Date(b.updated || b.published) - new Date(a.updated || a.published); });
    var part = function (t, l, none, hot) { return l.length || none ? '<h2' + (hot && l.length ? ' class="is-hot"' : '') + '>' + t + ' <span>' + l.length + '</span></h2>' + (l.length ? '<ul class="d-list">' + l.map(row).join('') + '</ul>' : '<p class="d-none">' + none + '</p>') : ''; };
    box.innerHTML = '<header class="w-top"><a class="w-mark" href="/" title="The site">zspan.</a><span class="w-gap"></span><a class="b" href="/admin/#/collections/updates">Everything else</a><a class="b" href="/admin/access/">Website access</a><a class="b" href="/vault/?lock=1">Lock</a></header><main class="d-in"><div class="d-row"><h1>The desk</h1><a class="b solid d-new" href="/admin/write/?new=1">Write a story</a></div>'
      + part('Waiting for approval', g.waiting, 'Nothing is waiting. When someone presses "Send for approval", it lands here.', true) + part('Changes asked for', g.changes, '') + part('Scheduled', g.scheduled, 'Nothing is scheduled. Set a time under Status when you write a story.') + part('Drafts', g.draft, '')
      + '<h2>On the site <span>' + g.live.length + '</span></h2><input class="d-find" type="search" placeholder="Find a story by headline or author" aria-label="Find a story"><ul class="d-list" data-live></ul>'
      + '<h2>Templates</h2><ul class="d-list">' + d.tpl.map(function (t) { return '<li><a href="/admin/write/?template=' + encodeURIComponent(t.id) + '"><b>' + esc(t.title) + '</b><span>' + esc(t.about || '') + '</span></a></li>'; }).join('') + '</ul><div class="d-links"><a class="b line" href="/admin/write/?template=&new=1">New template</a></div>'
      + '<h2>More to edit</h2><div class="d-links"><a class="b line" href="/admin/#/collections/updates">Live updates</a><a class="b line" href="/admin/#/collections/events">Live coverage</a><a class="b line" href="/admin/#/collections/videos">Videos</a><a class="b line" href="/admin/#/collections/people">People</a></div></main>';
    var f = box.querySelector('.d-find'), ul = box.querySelector('[data-live]');
    var fill = function () { var q = f.value.toLowerCase().trim(), l = g.live.filter(function (a) { return !q || (a.title + ' ' + a.author).toLowerCase().indexOf(q) > -1; }); ul.innerHTML = l.slice(0, q ? 100 : 25).map(row).join('') || '<li class="d-none">No story with those words.</li>'; }; f.oninput = fill; fill();
  }
  box.innerHTML = '<div class="w-note">Opening the desk…</div>';
  load().then(draw, function (e) { if (e.code === 'signin') { try { sessionStorage.setItem('zs-return', location.href); } catch (x) { /* fine */ } return stop('Sign in with GitHub first, then the desk opens by itself.', '/admin/', 'Sign in'); } stop(e.message, '/admin/', 'Go back'); });
})();
