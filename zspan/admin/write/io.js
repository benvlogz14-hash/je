// Reading and saving the site's files, for the live editor (/admin/write/) and the website editor (/admin/site/).
// It uses the same sign-in and the same repository as the boxes editor (/admin/config.yml and Decap's own sign-in), and
// each save is one commit. On your own computer, with `npx decap-server` running, it saves straight to the files.
window.zsIO = (function () {
  var cfg = null;
  var API = 'https://api.github.com';
  var b64 = function (text) { var b = new TextEncoder().encode(text), s = ''; for (var i = 0; i < b.length; i += 8192) s += String.fromCharCode.apply(null, b.subarray(i, i + 8192)); return btoa(s); };
  var unb64 = function (s) { return new TextDecoder().decode(Uint8Array.from(atob(String(s).replace(/\s/g, '')), function (c) { return c.charCodeAt(0); })); };
  function user() { try { return JSON.parse(localStorage.getItem('decap-cms-user') || 'null') || {}; } catch (e) { return {}; } }
  function fail(message, code) { var e = new Error(message); e.code = code; return e; }

  async function start() {
    if (cfg) return cfg;
    var text = await fetch('/admin/config.yml', { cache: 'no-store' }).then(function (r) { return r.text(); });
    var get = function (k) { var m = new RegExp('^  ' + k + ':\\s*([^\\s#]+)', 'm').exec(text); return m ? m[1].replace(/['"]/g, '') : ''; };
    var c = { repo: get('repo'), branch: get('branch') || 'main', local: '' };
    if (/^(localhost|127\.0\.0\.1)$/.test(location.hostname) && /^local_backend:/m.test(text)) {
      var m = /^local_backend:\s*\n\s+url:\s*(\S+)/m.exec(text), url = m ? m[1] : 'http://localhost:8081/api/v1';
      try {
        var r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'info' }) });
        if (r.ok && (await r.json()).repo) c.local = url;
      } catch (e) { /* not running: GitHub it is */ }
    }
    if (!c.local && !user().token) throw fail('Sign in first.', 'signin');
    if (!c.local && !/^[\w.-]+\/[\w.-]+$/.test(c.repo) || c.repo === 'OWNER/REPO' && !c.local) throw fail('The editor does not know which GitHub repository the site is in yet. It is set in admin/config.yml (see the README).', 'setup');
    return (cfg = c);
  }
  async function local(action, params) {
    var r = await fetch(cfg.local, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ branch: cfg.branch, action: action, params: Object.assign({ branch: cfg.branch }, params) }) });
    var j = await r.json().catch(function () { return {}; });
    if (!r.ok) throw fail(j.error || 'The files could not be reached.', r.status === 404 ? 'missing' : 'error');
    return j;
  }
  async function gh(path, options) {
    var o = options || {}, r;
    try {
      r = await fetch(API + '/repos/' + cfg.repo + path, { method: o.method || 'GET', cache: 'no-store', headers: Object.assign({ Authorization: 'token ' + user().token, Accept: 'application/vnd.github+json' }, o.body ? { 'content-type': 'application/json' } : {}), body: o.body ? JSON.stringify(o.body) : undefined });
    } catch (e) { throw fail('No connection to GitHub. Check your internet, then try again.', 'offline'); }
    if (r.status === 401) throw fail('Your sign-in has run out. Sign in again in the editor.', 'signin');
    if (r.status === 404) throw fail('Not found.', 'missing');
    if (r.status === 403) throw fail('GitHub did not allow this. Your account may not have access to publish on this site.', 'denied');
    if (!r.ok) throw fail('GitHub answered with an error (' + r.status + '). Try again in a minute.', r.status === 409 || r.status === 422 ? 'race' : 'error');
    return r.status === 204 ? null : r.json();
  }
  var enc = function (p) { return p.split('/').map(encodeURIComponent).join('/'); };

  // { text, sha } of one file, or null when there is none.
  async function read(path) {
    await start();
    if (cfg.local) {
      var j = await local('getEntry', { path: path }).catch(function (e) { if (e.code === 'missing' || /ENOENT|no such file/i.test(e.message)) return null; throw e; });
      return j && typeof j.data === 'string' && j.data ? { text: j.data, sha: 'local:' + j.data } : null;
    }
    try { var f = await gh('/contents/' + enc(path) + '?ref=' + encodeURIComponent(cfg.branch)); return { text: unb64(f.content), sha: f.sha }; } catch (e) { if (e.code === 'missing') return null; throw e; }
  }
  async function readJson(path) { var f = await read(path); if (!f) return null; try { return { data: JSON.parse(f.text), sha: f.sha }; } catch (e) { throw fail('The file ' + path + ' is damaged and could not be opened.', 'error'); } }
  // The names (without .json) in a folder.
  async function names(folder) {
    await start();
    if (cfg.local) return (await local('entriesByFolder', { folder: folder, extension: 'json', depth: 1 }).catch(function () { return []; })).map(function (x) { return x.file.path.split('/').pop().replace(/\.json$/, ''); });
    try { return (await gh('/contents/' + enc(folder) + '?ref=' + encodeURIComponent(cfg.branch))).filter(function (x) { return /\.json$/.test(x.name); }).map(function (x) { return x.name.replace(/\.json$/, ''); }); } catch (e) { if (e.code === 'missing') return []; throw e; }
  }

  // files: [{ path, text, sha (as it was when opened; null: must be new; undefined: do not check) } or { path, base64 }].
  // One commit for all of them. Returns { path: new sha }. Throws code "changed" when someone else saved one meanwhile.
  async function save(files, message) {
    await start();
    var texts = files.filter(function (f) { return f.text != null; }), out = {};
    var check = async function () {
      for (var i = 0; i < texts.length; i++) if (texts[i].sha !== undefined) {
        var now = await read(texts[i].path);
        if ((now ? now.sha : null) !== texts[i].sha) throw fail('This was changed somewhere else since you opened it.', 'changed');
      }
    };
    await check();
    if (cfg.local) {
      var pics = files.filter(function (f) { return f.base64; }).map(function (f) { return { path: f.path, content: f.base64, encoding: 'base64' }; });
      for (var i = 0; i < texts.length; i++) {
        await local('persistEntry', { dataFiles: [{ slug: texts[i].path.split('/').pop().replace(/\.json$/, ''), path: texts[i].path, raw: texts[i].text }], assets: i ? [] : pics, options: { commitMessage: message, collectionName: 'site', useWorkflow: false, status: 'draft' } });
        out[texts[i].path] = 'local:' + texts[i].text;
      }
      return out;
    }
    var tree = await Promise.all(files.map(async function (f) {
      var blob = await gh('/git/blobs', { method: 'POST', body: { content: f.base64 || b64(f.text), encoding: 'base64' } });
      if (f.text != null) out[f.path] = blob.sha;
      return { path: f.path, mode: '100644', type: 'blob', sha: blob.sha };
    }));
    for (var go = 0; go < 3; go++) {
      var head = (await gh('/git/ref/heads/' + enc(cfg.branch))).object.sha;
      var base = (await gh('/git/commits/' + head)).tree.sha;
      var made = await gh('/git/trees', { method: 'POST', body: { base_tree: base, tree: tree } });
      var commit = await gh('/git/commits', { method: 'POST', body: { message: message, tree: made.sha, parents: [head] } });
      try { await gh('/git/refs/heads/' + enc(cfg.branch), { method: 'PATCH', body: { sha: commit.sha, force: false } }); return out; } catch (e) {
        if (e.code !== 'race' || go === 2) throw e; // someone else saved in the same second: look again, then go on top of theirs
        await check();
      }
    }
  }

  // A picture ready for the site: at most 1600 pixels wide, location data gone, with a name nothing else has.
  async function picture(file) {
    if (!/^image\/(jpeg|png|webp|gif|avif|heic|heif)$/i.test(file.type)) throw fail('That is not a picture the site can show. Use a JPG, PNG, WebP or GIF.', 'type');
    var blob = file, ext = 'gif';
    if (file.type !== 'image/gif') {
      var bmp;
      try { bmp = await createImageBitmap(file); } catch (e) { throw fail('This browser cannot open that picture. Save it as a JPG and try again.', 'type'); }
      var k = Math.min(1, 1600 / bmp.width), c = document.createElement('canvas');
      c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
      c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
      var to = function (type) { return new Promise(function (done) { c.toBlob(done, type, 0.84); }); };
      blob = await to('image/webp'); ext = 'webp';
      if (!blob || blob.type !== 'image/webp') { blob = await to('image/jpeg'); ext = 'jpg'; }
    } else if (file.size > 8e6) throw fail('That GIF is over 8 MB. Use a smaller one, or a video.', 'type');
    var base = slug(file.name.replace(/\.\w+$/, '')) || 'photo';
    var data = await new Promise(function (done) { var r = new FileReader(); r.onload = function () { done(String(r.result)); }; r.readAsDataURL(blob); });
    return { path: 'assets/uploads/' + base.slice(0, 50) + '-' + Date.now().toString(36) + '.' + ext, base64: data.split(',')[1], url: data };
  }
  // Any other file for the site: sounds and documents, as they are. Pages and programs are never taken.
  async function file(f, sound) {
    var ext = (/\.(\w+)$/.exec(f.name) || [])[1] || ''; ext = ext.toLowerCase();
    if (sound ? !/^(mp3|m4a|aac|wav|ogg|oga|opus)$/.test(ext) : !/^(pdf|docx?|xlsx?|pptx?|csv|txt|zip|epub|mp3|m4a|wav|jpe?g|png|webp)$/.test(ext)) throw fail(sound ? 'That is not a sound the site can play. Use an MP3 or M4A.' : 'The site does not take that kind of file. PDF, Word, Excel, PowerPoint, CSV, text and ZIP are fine.', 'type');
    if (f.size > 25e6) throw fail('That file is ' + Math.round(f.size / 1e6) + ' MB. The most is 25 MB.', 'type');
    var data = await new Promise(function (done) { var r = new FileReader(); r.onload = function () { done(String(r.result)); }; r.readAsDataURL(f); });
    return { path: 'assets/uploads/' + (slug(f.name.replace(/\.\w+$/, '')) || 'file').slice(0, 50) + '-' + Date.now().toString(36) + '.' + ext, base64: data.split(',')[1], url: data, size: f.size > 1e6 ? (f.size / 1e6).toFixed(1) + ' MB' : Math.max(1, Math.round(f.size / 1e3)) + ' KB' };
  }
  // Pictures uploaded before, newest first: [{ path: '/assets/uploads/…', url }]
  async function library() {
    await start(); var l;
    if (cfg.local) l = (await local('getMedia', { mediaFolder: 'assets/uploads' }).catch(function () { return []; })).map(function (x) { return { path: '/' + x.path, url: 'data:image/' + (/\.(\w+)$/.exec(x.path) || [0, 'webp'])[1].replace('jpg', 'jpeg') + ';base64,' + x.content }; });
    else l = (await gh('/contents/assets/uploads?ref=' + encodeURIComponent(cfg.branch)).catch(function (e) { if (e.code === 'missing') return []; throw e; })).map(function (x) { return { path: '/' + x.path, url: '/' + x.path, raw: x.download_url }; });
    var when = function (x) { var m = /-([a-z0-9]{8,9})\.\w+$/.exec(x.path) || [], d = /\/(\d{8})-(\d{6})-/.exec(x.path); return d ? Date.parse(d[1].replace(/(....)(..)(..)/, '$1-$2-$3')) : m[1] ? parseInt(m[1], 36) : 0; };
    return l.filter(function (x) { return /\.(jpe?g|png|webp|gif|avif)$/i.test(x.path); }).sort(function (a, b) { return when(b) - when(a); });
  }
  function slug(s) { return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/['’]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80).replace(/-+$/, ''); }

  return { start: start, read: read, readJson: readJson, names: names, save: save, picture: picture, file: file, library: library, slug: slug, isLocal: function () { return !!(cfg && cfg.local); }, who: function () { return user().name || user().login || ''; }, id: function () { return String(user().login || user().name || '').toLowerCase(); } };
})();
