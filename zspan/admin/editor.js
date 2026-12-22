// The zspan editor's own additions to Decap CMS (loaded by admin/index.html after decap-cms.js).
//  1. Plain-English wording for the editor's buttons and messages.
//  2. A tidy-up just before each save: times in one format, pasted text split into paragraphs,
//     YouTube and Vimeo links turned into the ids the site needs, and a fixed id for each live coverage update.
//  3. After publishing, the entry is opened again from the saved file (so a change can always be undone).
//  4. Uploads get unique names, so a new photo never replaces an older one with the same name.
//  5. Previews that use the site's own stylesheet (/site.css) and the same markup as the real pages.
// Plain browser JavaScript, no build step. Decap provides window.CMS and window.h (React's createElement).
(function () {
  'use strict';
  var CMS = window.CMS;
  var h = window.h;
  if (!CMS || !h) return; // index.html shows a message when the editor itself could not load

  // ------------------------------------------------------------------ 1. Wording
  var WORDS = {
    auth: {
      login: 'Sign in',
      loggingIn: 'Signing in...',
      loginWithGitHub: 'Sign in with GitHub',
    },
    app: {
      header: { content: 'Write', media: 'Photos and files', quickAdd: 'New' },
      app: {
        errorHeader: 'The editor could not start',
        configErrors: 'Problems found',
        checkConfigYml: 'Something in admin/config.yml needs fixing. Send this page to whoever looks after the site.',
        loadingConfig: 'Opening the editor...',
        waitingBackend: 'Connecting...',
      },
    },
    collection: {
      sidebar: { collections: 'What to edit', searchAll: 'Search everything', searchIn: 'Search in' },
      collectionTop: { newButton: 'New %{collectionLabel}', newButtonAriaLabel: 'Write a new %{collectionLabel}' },
      entries: { loadingEntries: 'Loading...', cachingEntries: 'Loading...', noEntries: 'Nothing here yet.' },
    },
    editor: {
      editorControlPane: {
        widget: {
          required: '%{fieldLabel} needs filling in.',
          regexPattern: '%{fieldLabel}: %{pattern}',
          processing: '%{fieldLabel} is still being prepared. Wait a moment, then publish.',
        },
      },
      editor: {
        onLeavePage: 'Leave without publishing? Your changes are not on the site yet.',
        onDeletePublishedEntry: 'Delete this for good? It comes off the site in about a minute.',
        onDeleteWithUnsavedChanges: 'Delete this for good, with the changes you just made? It comes off the site in about a minute.',
        loadingEntry: 'Opening...',
        confirmLoadBackup: 'This browser kept changes you had not published yet. Do you want them back?',
      },
      editorInterface: { togglePreview: 'Show or hide the preview' },
      editorToolbar: {
        publishing: 'Publishing...',
        publish: 'Publish',
        published: 'Published',
        publishNow: 'Publish now',
        publishAndCreateNew: 'Publish and write another',
        publishAndDuplicate: 'Publish and start a copy',
        duplicate: 'Start a copy',
        deleteEntry: 'Delete',
        deletePublishedEntry: 'Delete',
        deleting: 'Deleting...',
        backCollection: ' All %{collectionLabel}',
        unsavedChanges: 'Not published yet',
        changesSaved: 'Published',
        deployButtonLabel: 'See it on the site',
      },
      editorWidgets: {
        image: { choose: 'Choose a picture', chooseDifferent: 'Choose a different picture', remove: 'Remove picture', chooseUrl: 'Use a link instead', replaceUrl: 'Use a link instead', promptUrl: 'Paste the address of the picture' },
        file: { choose: 'Choose a file', chooseUrl: 'Use a link instead', replaceUrl: 'Use a link instead', promptUrl: 'Paste the address of the file, or its path on the site', chooseDifferent: 'Choose a different file', remove: 'Remove file' },
        datetime: { now: 'Now', clear: 'Clear' },
      },
    },
    mediaLibrary: {
      mediaLibrary: { onDelete: 'Delete the selected file for good? Any page that uses it will show a gap.' },
      mediaLibraryModal: {
        images: 'Photos',
        mediaAssets: 'Photos and files',
        noAssetsFound: 'Nothing uploaded yet. Press Upload to add one.',
        noImagesFound: 'No photos yet. Press Upload to add one.',
        chooseSelected: 'Use this one',
        deleteSelected: 'Delete',
        search: 'Search...',
      },
    },
    ui: {
      settingsDropdown: { logOut: 'Sign out' },
      toast: {
        entrySaved: 'Published. It will be on the site in about a minute.',
        missingRequiredField: 'Something that is needed is still empty. Look for the box marked in red, fill it in, then publish again.',
        onFailToPersist: 'Could not publish: %{details}. Nothing on the site changed. Check your connection and try again.',
        onFailToDelete: 'Could not delete: %{details}',
        onFailToProcessMedia: 'Could not make %{name} smaller, so the original file was uploaded.',
        onLoggedOut: 'You were signed out. Copy anything you have not published yet, then sign in again.',
      },
    },
  };
  var isObj = function (x) { return x && typeof x === 'object' && !Array.isArray(x); };
  function merge(base, extra) {
    var out = {}, k;
    for (k in base) out[k] = base[k];
    for (k in extra) out[k] = isObj(extra[k]) && isObj(base[k]) ? merge(base[k], extra[k]) : extra[k];
    return out;
  }
  try {
    var en = CMS.getLocale && CMS.getLocale('en');
    if (en) CMS.registerLocale('en', merge(en, WORDS));
  } catch (e) { console.warn('zspan editor: could not change the wording', e); }

  // ------------------------------------------------------------------ 2. Tidy-up before saving
  // Decap hands over the file's data as an Immutable Map; every change below uses that Map's own
  // methods (set, update, map, flatMap), so what comes back is the same kind of data.
  var isMap = function (x) { return !!x && typeof x.get === 'function' && typeof x.set === 'function' && typeof x.push !== 'function'; };
  var isList = function (x) { return !!x && typeof x.map === 'function' && typeof x.push === 'function' && typeof x.get === 'function'; };

  // Every time in one format, in UTC, like the files that were written by hand: 2026-12-20T08:11:00Z
  function utc(v) {
    if (v === '{{now}}') v = new Date().toISOString();
    if (typeof v !== 'string' || !v.trim()) return v;
    var d = new Date(v);
    return isNaN(d) ? v : d.toISOString().replace(/\.\d{3}Z$/, 'Z');
  }
  function fixTime(map, key) {
    return isMap(map) && map.has(key) ? map.set(key, utc(map.get(key))) : map;
  }
  // The site shows each Paragraph part as one paragraph and ignores line breaks inside it, so text
  // pasted with several paragraphs in one part becomes one part per paragraph.
  function splitParagraphs(body) {
    if (!isList(body)) return body;
    return body.flatMap(function (b) {
      if (!isMap(b) || b.get('type') !== 'paragraph' || typeof b.get('text') !== 'string') return [b];
      var parts = b.get('text').split(/\s*\n\s*/).map(function (t) { return t.trim(); }).filter(Boolean);
      if (parts.length < 2) return [b];
      return parts.map(function (t) { return b.set('text', t); });
    });
  }
  // A YouTube or Vimeo id, from the id itself or from a pasted link (the same rules as templates/story.js).
  function youtubeId(v, allowChannel) {
    var s = String(v == null ? '' : v).trim();
    if (!s || /^[\w-]{6,40}$/.test(s)) return s;
    try {
      var u = new URL(s), host = u.hostname.replace(/^(www|m|music)\./, '');
      var ok = function (x) { return /^[\w-]{6,40}$/.test(x || '') ? x : ''; };
      if (host === 'youtu.be') return ok(u.pathname.split('/')[1]) || s;
      if (/^youtube(-nocookie)?\.com$/.test(host)) {
        if (allowChannel) { var ch = (u.pathname.match(/^\/channel\/(UC[\w-]{22})/) || [])[1]; if (ch) return ch; }
        return ok(u.searchParams.get('v')) || ok((u.pathname.match(/^\/(?:embed|shorts|live|v)\/([\w-]+)/) || [])[1]) || s;
      }
    } catch (e) { /* not a link: leave it as it was typed */ }
    return s;
  }
  function vimeoId(v) {
    var s = String(v == null ? '' : v).trim();
    if (!s || /^\d{4,14}$/.test(s)) return s;
    try {
      var u = new URL(s);
      if (/(^|\.)vimeo\.com$/.test(u.hostname)) return (u.pathname.match(/\/(\d{4,14})(?:\/|$)/) || [])[1] || s;
    } catch (e) { /* not a link */ }
    return s;
  }
  // Each live coverage update keeps an id for its link (#e-...). New ones get one made from their
  // time, like "t200811" (day 20, 08:11), with -2, -3 when two share a minute. The same update always
  // gets the same id, so saving twice changes nothing.
  function giveIds(entries) {
    if (!isList(entries)) return entries;
    var used = {};
    entries.forEach(function (x) { if (isMap(x) && x.get('id')) used[String(x.get('id'))] = true; });
    var order = [];
    entries.forEach(function (x, i) { order.push(i); });
    order.sort(function (a, b) {
      var ta = Date.parse(entries.get(a).get && entries.get(a).get('time')) || 0;
      var tb = Date.parse(entries.get(b).get && entries.get(b).get('time')) || 0;
      return ta - tb || b - a; // oldest first; in the same minute the one lower in the list (added first) first
    });
    var out = entries;
    order.forEach(function (i) {
      var x = out.get(i);
      if (!isMap(x) || x.get('id')) return;
      var d = new Date(x.get('time'));
      var base = isNaN(d) ? 'u' + (i + 1) : 't' + d.toISOString().slice(8, 16).replace(/\D/g, '');
      var id = base;
      for (var n = 2; used[id]; n++) id = base + '-' + n;
      used[id] = true;
      out = out.set(i, x.set('id', id));
    });
    return out;
  }
  var TIDY = {
    stories: function (d) {
      d = fixTime(fixTime(d, 'published'), 'updated');
      if (isMap(d.get('correction'))) d = d.update('correction', function (c) { return fixTime(c, 'date'); });
      return d.has('body') ? d.update('body', splitParagraphs) : d;
    },
    updates: function (d) {
      d = fixTime(d, 'time');
      return typeof d.get('text') === 'string' ? d.set('text', d.get('text').replace(/\s+/g, ' ').trim()) : d;
    },
    events: function (d) {
      d = fixTime(d, 'started');
      if (!isList(d.get('entries'))) return d;
      d = d.update('entries', function (list) {
        return list.map(function (x) {
          if (!isMap(x)) return x;
          x = fixTime(x, 'time');
          return x.has('body') ? x.update('body', splitParagraphs) : x;
        });
      });
      return d.update('entries', giveIds);
    },
    videos: function (d) {
      d = fixTime(d, 'published');
      if (d.has('youtubeId')) d = d.set('youtubeId', youtubeId(d.get('youtubeId')));
      if (d.has('vimeoId')) d = d.set('vimeoId', vimeoId(d.get('vimeoId')));
      return d;
    },
    settings: function (d, entry) {
      if (entry.get('slug') !== 'live' || !d.has('youtubeId')) return d;
      return d.set('youtubeId', youtubeId(d.get('youtubeId'), true));
    },
  };
  var saveStarted = 0; // when the last save began (used by the re-open step below)
  CMS.registerEventListener({
    name: 'preSave',
    handler: function (args) {
      saveStarted = Date.now();
      try {
        var entry = args && args.entry;
        var tidy = entry && TIDY[entry.get('collection')];
        var data = entry && entry.get('data');
        if (!tidy || !isMap(data)) return undefined;
        return tidy(data, entry);
      } catch (e) {
        console.warn('zspan editor: the tidy-up before saving failed, so the file is saved as it is', e);
        return undefined; // never stop a save over the tidy-up
      }
    },
  });

  // ------------------------------------------------------------------ 3. Re-open after publishing
  // After publishing something that was already on the site, open it again from the saved file.
  // Decap otherwise keeps comparing with the version first opened, so putting a field back the way it
  // was (switching Breaking or We are live now off again, say) looks like "no change" and cannot be
  // published until the page is reloaded. Re-opening also shows exactly what was saved (split
  // paragraphs, update ids). Nothing happens if they moved on (Publish and write another), or touched
  // the form while it was saving: what they typed then is kept.
  var touched = 0;
  ['input', 'keydown', 'pointerdown'].forEach(function (type) {
    document.addEventListener(type, function (e) {
      if (e.target && e.target.closest && e.target.closest('[class*="ControlPaneContainer"]')) touched = Date.now();
    }, true);
  });
  CMS.registerEventListener({
    name: 'postSave',
    handler: function (args) {
      var entry = args && args.entry;
      if (!entry || entry.get('newRecord')) return; // new ones are opened again by the editor itself
      var here = '/collections/' + entry.get('collection') + '/entries/' + entry.get('slug');
      var tries = 0;
      (function reopen() {
        if (location.hash.slice(1).split('?')[0] !== here) return; // they moved on
        if (touched >= saveStarted) return; // they typed while it was saving: keep it
        // Wait for the editor to show the save as done ("Published"). While someone keeps typing it never
        // does, and after five seconds this gives up, so nothing they type is ever thrown away.
        if (!document.querySelector('[class*="BackStatusUnchanged"]')) { if (++tries < 50) setTimeout(reopen, 100); return; }
        var back = location.hash;
        location.replace('#/collections/' + entry.get('collection'));
        setTimeout(function () { location.replace(back); }, 60);
      })();
    },
  });

  // ------------------------------------------------------------------ 4. Unique upload names
  // Every upload gets a unique name that starts with the date and time, like
  // 20261220-095012-img-4021.jpg. Phones name photos IMG_4021.jpg over and over, and an upload with a
  // name already in use would replace that file, so an older story would quietly show the new photo.
  // This runs before the editor reads the file (capture phase, on the whole page).
  document.addEventListener('change', function (e) {
    var input = e.target;
    if (!input || input.tagName !== 'INPUT' || input.type !== 'file' || !input.files || !input.files.length) return;
    try {
      var stamp = new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
      var dt = new DataTransfer();
      [].forEach.call(input.files, function (f) {
        if (/^\d{8}-\d{6}-/.test(f.name)) { dt.items.add(f); return; } // already renamed
        var name = f.name.toLowerCase().replace(/[^a-z0-9.]+/g, '-').replace(/^-+|-+$/g, '') || 'file';
        dt.items.add(new File([f], stamp + '-' + name, { type: f.type, lastModified: f.lastModified }));
      });
      input.files = dt.files;
    } catch (err) { /* an old browser: the original names are kept */ }
  }, true);

  // ------------------------------------------------------------------ 5. Previews
  CMS.registerPreviewStyle('/site.css');
  CMS.registerPreviewStyle('/admin/preview.css');

  var TZ = 'America/New_York';
  var str = function (x) { return typeof x === 'string' ? x.trim() : x == null ? '' : String(x).trim(); };
  var list = function (x) { return Array.isArray(x) ? x : []; };
  var texts = function (x) { return list(x).map(function (t) { return str(typeof t === 'string' ? t : t && t.text); }).filter(Boolean); };
  var okDate = function (v) { return !!str(v) && v !== '{{now}}' && !isNaN(new Date(v)); };
  var dateOf = function (v) { return v === '{{now}}' || !str(v) ? new Date() : new Date(v); };
  function clock(v) { return dateOf(v).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: TZ }) + ' ET'; }
  function day(v) { return dateOf(v).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: TZ }); }
  function stamp(v, cls) { return h('time', { className: cls || '', dateTime: dateOf(v).toISOString() }, clock(v) + ' \u00b7 ' + day(v)); }
  function data(props) { var d = props.entry.get('data'); return d && d.toJS ? d.toJS() : {}; }
  function pic(props, src) {
    if (!str(src)) return '';
    try { var a = props.getAsset(src); return a ? String(a.url || a) : src; } catch (e) { return src; }
  }
  // Section names live in Site settings; the section picker remembers the ones it has loaded.
  function sectionName(props, id, field) {
    id = str(id);
    if (!id) return '';
    try {
      var meta = props.fieldsMetaData && props.fieldsMetaData.getIn([field || 'section', 'settings']);
      var found = '';
      if (meta && meta.forEach) meta.forEach(function (v) {
        var secs = v && v.getIn ? v.getIn(['sections']) : null;
        if (secs && secs.forEach) secs.forEach(function (s) { if (s && s.get && s.get('id') === id) found = s.get('name'); });
      });
      if (found) return found;
    } catch (e) { /* fall back to the short name */ }
    return id.charAt(0).toUpperCase() + id.slice(1);
  }
  var kicker = function (name) { return name ? h('span', { className: 'kicker' }, name) : null; };
  // A line saying what a preview is, above the page.
  var note = function (text) { return h('p', { className: 'zp-note' }, text); };

  // Bold, italics, links and text sizes in stories (the same rules as the site: lib/rich.js).
  function rich(s, size) {
    var out = window.zsRich ? window.zsRich.tokens(str(s)).map(function (k, i) {
      var x = k.text; if (k.i) x = h('em', null, x); if (k.b) x = h('strong', null, x);
      return k.href ? h('a', { key: i, href: k.href }, x) : h('span', { key: i }, x);
    }) : str(s);
    return str(size) ? h('span', { className: 'tx tx-' + str(size) }, out) : out;
  }

  // One part of a story or update body, drawn like the page draws it.
  function part(props, b, i, inEvent) {
    if (!b || typeof b !== 'object') return null;
    var key = 'b' + i;
    switch (b.type) {
      case 'paragraph':
        return str(b.text).split(/\s*\n\s*/).filter(Boolean).map(function (t, j) { return h('p', { key: key + '-' + j }, inEvent ? t : rich(t, b.size)); });
      case 'subhead':
        return str(b.text) ? h(inEvent ? 'h5' : 'h2', { key: key, className: inEvent ? 'lv-ev-sub' : '' }, inEvent ? str(b.text) : rich(b.text, b.size)) : null;
      case 'quote':
        if (!str(b.text)) return null;
        return h('figure', { key: key, className: inEvent ? 'lv-ev-quote' : 'st-quote' },
          h('blockquote', null, h('p', null, inEvent ? str(b.text) : rich(b.text, b.size))), str(b.by) ? h('figcaption', null, str(b.by)) : null);
      case 'list': {
        var items = texts(b.items);
        return items.length ? h('ul', { key: key }, items.map(function (t, j) { return h('li', { key: j }, inEvent ? t : rich(t, b.size)); })) : null;
      }
      case 'image': {
        var src = pic(props, b.src);
        if (!src) return null;
        var cap = [str(b.caption) ? h('span', { key: 'c' }, str(b.caption)) : null, str(b.credit) ? h('span', { key: 'r', className: inEvent ? 'lv-ev-credit' : 'st-credit' }, ' ' + str(b.credit)) : null];
        return h('figure', { key: key, className: inEvent ? 'lv-ev-fig' : 'st-fig' }, h('img', { src: src, alt: str(b.alt) }), cap[0] || cap[1] ? h('figcaption', null, cap) : null);
      }
      case 'video':
        return str(b.id) ? placeholder(key, 'zspan video', str(b.id), 'Plays here on the real page.') : null;
      case 'youtube':
      case 'vimeo': {
        var name = b.type === 'youtube' ? 'YouTube' : 'Vimeo';
        return str(b.id) ? placeholder(key, name + ' video', str(b.caption) || str(b.id), 'Readers press play to load it from ' + name + '.') : null;
      }
      case 'embed':
        return str(b.url) ? placeholder(key, 'Social media post', str(b.caption) || str(b.url), 'Shows as a card that opens the post.') : null;
      default:
        return null;
    }
  }
  // Videos and posts show as a plain block in the preview; nothing is loaded from other sites here.
  function placeholder(key, label, title, hint) {
    return h('div', { key: key, className: 'zp-media' },
      h('span', { className: 'zp-media-label' }, label), h('strong', null, title), h('span', { className: 'zp-media-hint' }, hint));
  }
  var parts = function (props, body, inEvent) { return list(body).map(function (b, i) { return part(props, b, i, inEvent); }); };

  // Stories: the top of templates/story.js, then the story and what comes after it.
  var FORMATS = {
    explainer: ['Explainer', 'The background you need to follow this story.'],
    analysis: ['Analysis', "A reporter's reading of the facts."],
    opinion: ['Opinion', "The writer's own view, not our news reporting."],
    'fact-check': ['Fact check', 'A claim, tested against the evidence.'],
  };
  function StoryPreview(props) {
    var a = data(props);
    var fmt = FORMATS[str(a.format)];
    var image = pic(props, a.image);
    var points = texts(a.keyPoints);
    var unknowns = texts(a.unknowns);
    var sources = list(a.sources).filter(function (s) { return s && str(s.label); });
    var fix = a.correction && str(a.correction.text) ? a.correction : null;
    var tags = list(a.tags).map(str).filter(Boolean);
    var updated = okDate(a.updated) && okDate(a.published) && new Date(a.updated) - new Date(a.published) > 60000;
    var picNote = [str(a.imageCaption) ? h('span', { key: 'c' }, str(a.imageCaption)) : null, str(a.imageCredit) ? h('span', { key: 'r', className: 'st-credit' }, ' ' + str(a.imageCredit)) : null];
    return h('div', { className: 'zp-page' },
      a.draft ? note('Not on the site: switch off "Keep it off the site" and publish when it is ready.') : null,
      h('div', { className: 'wrap st' }, h('div', { className: 'st-grid st-solo' }, h('article', { className: 'st-main' },
        h('header', { className: 'st-head' },
          h('p', { className: 'st-kick' }, kicker(sectionName(props, a.section))),
          h('h1', { className: 'st-title' }, str(a.titleSize) ? h('span', { className: 'tx tx-' + str(a.titleSize) }, str(a.title)) : str(a.title) || 'Your headline'),
          fmt ? h('p', { className: 'st-format' }, h('b', null, fmt[0]), ' ', h('span', null, fmt[1])) : null,
          str(a.dek) ? h('p', { className: 'st-dek' }, str(a.dek)) : null,
          h('div', { className: 'st-meta' }, h('p', { className: 'st-by' },
            str(a.author) ? h('span', { className: 'st-author' }, 'By ' + str(a.author)) : null,
            h('span', { className: 'st-times' },
              h('span', null, 'Published ', stamp(a.published)),
              updated ? h('span', null, 'Updated ', stamp(a.updated)) : null,
              fix ? h('a', { className: 'st-fixed', href: '#correction' }, 'Corrected') : null)))),
        image
          ? h('figure', { className: 'st-lead' }, h('span', { className: 'art r-16x9' }, h('img', { src: image, alt: str(a.imageAlt) })), picNote[0] || picNote[1] ? h('figcaption', null, picNote) : null)
          : h('div', { className: 'st-lead st-lead-ph' }, h('span', { className: 'art r-16x9' }, h('span', { className: 'art-ph' }, sectionName(props, a.section) || 'zspan'))),
        points.length ? h('section', { className: 'st-key' }, h('h2', null, 'What to know'), h('ul', null, points.map(function (p, i) { return h('li', { key: i }, rich(p)); }))) : null,
        h('div', { className: 'st-body' }, parts(props, a.body, false)),
        unknowns.length ? h('section', { className: 'st-after st-unknowns' }, h('h2', null, "What we don't know yet"), h('ul', null, unknowns.map(function (p, i) { return h('li', { key: i }, rich(p)); }))) : null,
        sources.length ? h('section', { className: 'st-after st-sources' }, h('h2', null, 'Sources'), h('ul', null, sources.map(function (s, i) {
          return h('li', { key: i }, str(s.url) ? h('a', { href: str(s.url) }, str(s.label)) : str(s.label));
        }))) : null,
        str(a.method) ? h('section', { className: 'st-after st-method' }, h('h2', null, 'How we reported this'), h('p', null, str(a.method))) : null,
        fix ? h('aside', { className: 'st-fix', id: 'correction' }, h('h2', null, 'Correction'), h('p', null, okDate(fix.date) ? day(fix.date) + ' ' : '', str(fix.text))) : null,
        tags.length ? h('nav', { className: 'st-tags' }, h('span', { className: 'st-tags-label' }, 'Topics'), tags.map(function (t, i) { return h('a', { key: i, href: '#' }, t); })) : null))));
  }

  // Live updates: how one looks in the ticker and on the Live updates page (lib/h.js briefItem).
  function UpdatePreview(props) {
    var b = data(props);
    var text = str(b.text) ? str(b.text).replace(/\s+/g, ' ') : 'What happened, in one or two sentences.';
    var sec = sectionName(props, b.section);
    return h('div', { className: 'zp-page zp-update' },
      note('In the ticker at the top of every page'),
      h('div', { className: 'ticker' }, h('div', { className: 'wrap ticker-in' },
        h('span', { className: 'ticker-label' }, h('i', { 'aria-hidden': 'true' }), 'Live updates'),
        h('div', { className: 'ticker-view' }, h('div', { className: 'ticker-track' },
          h('span', { className: 'tick' }, h('time', { className: 'tick-time', dateTime: dateOf(b.time).toISOString() }, clock(b.time)), h('span', null, text)))))),
      note('On the Live updates page'),
      h('div', { className: 'wrap' }, h('ol', { className: 'briefs' }, h('li', { className: 'brief' + (b.breaking ? ' is-breaking' : '') },
        h('p', { className: 'brief-top' }, stamp(b.time, 'brief-time'), sec ? h('span', { className: 'brief-sec' }, sec) : null),
        h('p', { className: 'brief-text' }, b.breaking ? h('b', { className: 'tag-breaking' }, 'Breaking') : null, b.breaking ? ' ' : null,
          str(b.link) ? h('a', { href: str(b.link) }, text) : text)))),
      str(b.link) ? note('Tapping it opens ' + str(b.link)) : null);
  }

  // Live coverage: the top of the page and its updates, newest first (templates/event.js).
  var KIND = { key: 'Key moment', catchup: 'Catch up', correction: 'Correction' };
  var KIND_CLASS = { key: 'key', catchup: 'catchup', correction: 'fix' };
  function EventPreview(props) {
    var e = data(props);
    var live = e.status !== 'ended';
    var summary = texts(e.summary);
    var unknowns = texts(e.unknowns);
    var entries = list(e.entries).filter(function (x) { return x && typeof x === 'object'; })
      .map(function (x, i) { return { x: x, i: i, t: dateOf(x.time).getTime() }; })
      .sort(function (a, b) { return b.t - a.t || a.i - b.i; }).map(function (o) { return o.x; });
    return h('div', { className: 'zp-page' },
      e.draft ? note('Not on the site: switch off "Keep it off the site" and publish when it is ready.') : null,
      h('article', { className: 'wrap lv-ev' }, h('div', { className: 'lv-ev-grid' },
        h('header', { className: 'lv-ev-head' },
          h('p', { className: 'lv-ev-top' }, h('span', { className: 'lv-ev-badge-box' },
            live ? h('span', { className: 'lv-ev-badge is-live' }, h('i', { 'aria-hidden': 'true' }), 'Live') : h('span', { className: 'lv-ev-badge is-ended' }, 'Coverage ended')),
          kicker(sectionName(props, e.section))),
          h('h1', { className: 'lv-ev-title' }, str(e.title) || 'Your headline'),
          str(e.dek) ? h('p', { className: 'lv-ev-dek' }, str(e.dek)) : null,
          h('div', { className: 'lv-ev-meta' }, h('p', { className: 'lv-ev-facts' },
            entries.length ? h('span', { className: 'lv-ev-upd' }, live ? 'Updated ' : 'Last update ', stamp(entries[0].time, 'lv-ev-upd-time')) : null,
            h('span', null, entries.length + (entries.length === 1 ? ' update' : ' updates')))),
          live ? null : h('p', { className: 'lv-ev-ended' }, h('strong', null, 'This live coverage has ended.'))),
        summary.length || unknowns.length ? h('section', { className: 'lv-ev-know' + (unknowns.length ? ' has-unknown' : '') },
          summary.length ? h('div', { className: 'lv-ev-know-col' }, h('h2', null, live ? 'What we know' : 'What happened'), h('ul', null, summary.map(function (p, i) { return h('li', { key: i }, p); }))) : null,
          unknowns.length ? h('div', { className: 'lv-ev-know-col lv-ev-unknown' }, h('h2', null, "What we don't know yet"), h('ul', null, unknowns.map(function (p, i) { return h('li', { key: i }, p); }))) : null) : null,
        h('section', { className: 'lv-ev-feed' },
          h('div', { className: 'lv-ev-bar' }, h('h2', null, 'All updates')),
          entries.length ? h('ol', { className: 'lv-ev-stream' }, entries.map(function (x, i) {
            var kind = KIND_CLASS[x.kind] || '';
            return h('li', { key: i, className: 'lv-ev-item' + (kind ? ' is-' + kind : '') }, h('article', { className: 'lv-ev-entry' },
              h('p', { className: 'lv-ev-when' }, h('span', { className: 'lv-ev-clock' }, clock(x.time))),
              h('div', { className: 'lv-ev-card' },
                kind ? h('p', { className: 'lv-ev-tags' }, h('span', { className: 'lv-ev-tag is-' + kind }, KIND[x.kind])) : null,
                str(x.title) ? h('h4', { className: 'lv-ev-h' }, str(x.title)) : null,
                h('div', { className: 'lv-ev-body' }, parts(props, x.body, true)),
                str(x.by) ? h('p', { className: 'lv-ev-foot' }, h('span', { className: 'lv-ev-by' }, 'By ' + str(x.by))) : null)));
          })) : h('p', { className: 'lv-ev-none' }, 'No updates yet. Press Add update to write the first one.')))));
  }

  // ------------------------------------------------------------------ 6. The live editor and website access
  // Clicking a story (or New story) opens it on the page (/admin/write/). These boxes are its Settings: they open from
  // there with ?boxes=1. Site settings are part of website access (/admin/site/), behind its own six passwords.
  var SITE = location.pathname.indexOf('/admin/site/') === 0; // the same editor, opened from website access
  var boxes = /[?&]boxes=1/.test(location.search);
  var STORY = /^#\/collections\/stories\/(?:entries\/([\w%-]+)|(new))(?:\?.*)?$/;
  var SETTINGS = /^#\/collections\/settings\/entries\/site\b/;
  function goWrite(hash) { var m = STORY.exec(hash); if (!m) return false; location.assign('/admin/write/?' + (m[2] ? 'new=1' : 'story=' + m[1])); return true; }
  document.addEventListener('click', function (e) {
    if (e.ctrlKey || e.metaKey || e.shiftKey || e.button) return;
    var a = e.target.closest && e.target.closest('a[href*="#/collections/"]');
    var hash = a ? a.getAttribute('href').replace(/^[^#]*/, '') : '';
    if (!hash) return;
    if (!SITE && (STORY.test(hash) || SETTINGS.test(hash))) { e.preventDefault(); e.stopPropagation(); if (!goWrite(hash)) location.assign('/admin/access/'); }
  }, true);
  var bar = document.createElement('div');
  bar.className = 'zs-links';
  document.body.appendChild(bar);
  function links() {
    var hash = location.hash, m = STORY.exec(hash), signedIn = !!document.querySelector('header[class*="-AppHeader"], [class*="ToolbarContainer"]');
    if (SITE) { // only the site settings here; anything else is one level up
      if (signedIn && hash && hash !== '#/' && !SETTINGS.test(hash)) { location.assign('/admin/site/'); return; }
      bar.innerHTML = signedIn ? '<a href="/admin/site/">\u2039 Back to the website</a>' : '';
      return;
    }
    if (m && !boxes) { goWrite(hash); return; }
    if (!m && boxes && /^#\/collections\//.test(hash)) { boxes = false; history.replaceState(null, '', '/admin/' + hash); }
    if (SETTINGS.test(hash)) { location.replace('/admin/access/'); return; }
    bar.innerHTML = !signedIn ? '' : m ? (m[1] ? '<a href="/admin/write/?story=' + m[1] + '">\u2039 Write on the page</a>' : '')
      : /\/(entries\/|new)/.test(hash) ? '' : '<a href="/admin/desk/">The desk</a><a href="/admin/access/">Website access</a><a href="/vault/?lock=1">Lock</a>';
    if (signedIn) try { var back = sessionStorage.getItem('zs-return'); if (back) { sessionStorage.removeItem('zs-return'); if (back.indexOf(location.origin + '/admin/') === 0) location.assign(back); } } catch (e) { /* fine */ }
  }
  window.addEventListener('hashchange', links);
  setInterval(function () { var k = location.hash + !!document.querySelector('header[class*="-AppHeader"], [class*="ToolbarContainer"]'); if (k !== links.k) { links.k = k; links(); } }, 400);

  CMS.registerPreviewTemplate('stories', StoryPreview);
  CMS.registerPreviewTemplate('updates', UpdatePreview);
  CMS.registerPreviewTemplate('events', EventPreview);
})();
