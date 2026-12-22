#!/usr/bin/env python3
"""Builds campaign-hq/demo-site/ from campaign-hq/web/ and the recorded API replies.

  python3 build.py <web dir> <demo-site dir> <rec.json> <demo.js> <candidate rec.json>

rec.json is the owner's recording, the last file the candidate's. The campaign's and candidate's names come from them.
"""
import hashlib, json, os, posixpath, re, shutil, sys

WEB, OUT, REC, DEMOJS, REC_CAND = sys.argv[1:6]
CAMPAIGN = json.load(open(REC))['/api/bootstrap']['body']['campaign']
NAME = CAMPAIGN['name']
FIRST = CAMPAIGN['candidate_name'].split()[0]
FORM = re.sub(r'[^a-z0-9]+', '-', NAME.lower()).strip('-')
assert not re.search(r"[<>`$'\"\\\\]", NAME), NAME

SKIP_DIRS = {'fonts', 'dev'}
SKIP_FILES = {'sw.js'}

# Everything in the folder is made again, except the build scripts themselves (_build/).
if os.path.exists(OUT):
    for name in os.listdir(OUT):
        if name == '_build':
            continue
        fp = os.path.join(OUT, name)
        shutil.rmtree(fp) if os.path.isdir(fp) and not os.path.islink(fp) else os.remove(fp)

# ---- copy (text files and PNG icons only, no fonts, no source maps) ----
for root, dirs, files in os.walk(WEB):
    rel = os.path.relpath(root, WEB)
    top = rel.split(os.sep)[0]
    if top in SKIP_DIRS:
        dirs[:] = []
        continue
    for f in files:
        if f in SKIP_FILES and rel == '.':
            continue
        if f.endswith('.map'):
            continue
        ext = f.rsplit('.', 1)[-1].lower()
        if ext not in {'js', 'mjs', 'css', 'html', 'webmanifest', 'json', 'svg', 'png', 'txt'}:
            continue
        dst = os.path.join(OUT, rel, f)
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        shutil.copyfile(os.path.join(root, f), dst)

with open(DEMOJS, encoding='utf-8') as fh:
    demo_js = fh.read().replace('__FORM__', FORM)
with open(os.path.join(OUT, 'js/lib/demo.js'), 'w', encoding='utf-8') as fh:
    fh.write(demo_js)

# No source maps: drop the comments that point at them.
for root, _, files in os.walk(OUT):
    for f in files:
        if f.endswith(('.js', '.mjs', '.css')):
            fp = os.path.join(root, f)
            with open(fp, encoding='utf-8') as fh:
                src = fh.read()
            out = re.sub(r'\n?[ \t]*(//|/\*)# sourceMappingURL=[^\n]*', '', src)
            if out != src:
                with open(fp, 'w', encoding='utf-8') as fh:
                    fh.write(out)


def read(p):
    with open(os.path.join(OUT, p), encoding='utf-8') as fh:
        return fh.read()


def write(p, s):
    with open(os.path.join(OUT, p), 'w', encoding='utf-8') as fh:
        fh.write(s)


def sub(p, old, new, count=1):
    s = read(p)
    if old not in s:
        raise SystemExit(f'{p}: could not find {old!r}')
    write(p, s.replace(old, new, count))


def rel_spec(from_file, target):
    """'/js/lib/x.js' seen from 'js/ui/y.js' -> '../lib/x.js'."""
    r = posixpath.relpath(target.lstrip('/'), posixpath.dirname(from_file))
    return r if r.startswith('.') else './' + r


# ---- absolute module paths -> relative ----
IMPORT_RE = re.compile(r"""((?:\bfrom|\bimport)\s*\(?\s*)(['"])(/js/[^'"]+)\2""")
for root, _, files in os.walk(os.path.join(OUT, 'js')):
    for f in files:
        if not f.endswith(('.js', '.mjs')):
            continue
        p = os.path.relpath(os.path.join(root, f), OUT).replace(os.sep, '/')
        s = read(p)
        s2 = IMPORT_RE.sub(lambda m: m.group(1) + m.group(2) + rel_spec(p, m.group(3)) + m.group(2), s)
        if s2 != s:
            write(p, s2)

# ---- index.html ----
html = read('index.html')
html = html.replace('<link rel="preload" href="/fonts/InterVariable.woff2" as="font" type="font/woff2" crossorigin>\n',
                    '<link rel="preconnect" href="https://fonts.googleapis.com">\n'
                    '  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>\n'
                    '  <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@100..900&display=swap">\n')
html = re.sub(r'(href|src)="/', r'\1="./', html)
html = html.replace('<link rel="stylesheet" href="./css/kit.css">', '<link rel="stylesheet" href="./css/kit.css">\n  <link rel="stylesheet" href="./css/demo.css">')
html = html.replace('<title>Campaign HQ</title>', '<title>Campaign HQ demo</title>')
html = html.replace('content="The campaign\'s private command center."',
                    'content="A clickable demo of Campaign HQ with a made-up sample campaign."')
assert '="/' not in html, 'index.html still has absolute paths'
write('index.html', html)

man = json.loads(read('manifest.webmanifest'))
man['id'] = './'; man['start_url'] = './'; man['scope'] = './'
for icon in man.get('icons', []):
    icon['src'] = '.' + icon['src']
write('manifest.webmanifest', json.dumps(man, indent=2) + '\n')

with open(os.path.join(OUT, 'css/demo.css'), 'w') as fh:
    fh.write('''/* Demo only: room for the "Demo with sample data" pill next to a page's own top-bar buttons. */
.hq-topbar__actions { flex: none; }
.hq-topbar__actions > * { flex: none; }
@media (max-width: 639px) { .demo-pill-more, .demo-switch { display: none; } }
@media (min-width: 640px) { .demo-switch-phone { display: none; } }
@media (min-width: 1200px) { .demo-switch { flex: none; } }
/* The bank balance on Finance broke over two lines on laptops ("$112,50" then "3"): keep it on one line. */
@media (min-width: 640px) { .fin-stats__key .hq-stat__value { white-space: nowrap; font-size: min(67.84px, 3.7vw); } }
''')

# ---- fonts: Inter comes from Google Fonts ----
css = read('css/tokens.css')
css = re.sub(r'@font-face\s*\{[^}]*InterVariable\.woff2[^}]*\}\s*', '', css)
assert 'url("/' not in css
write('css/tokens.css', css)

# ---- registry: page files relative to the site root ----
sub('js/pages/registry.js', "const P = (area, name) => `/js/pages/${area}/${name}.js`;",
    "const ROOT = new URL('../../', import.meta.url).href; // demo: the site may live in any folder\n"
    "const P = (area, name) => `${ROOT}js/pages/${area}/${name}.js`;")
s = read('js/pages/registry.js')
s = re.sub(r"file: '/js/", "file: ROOT + 'js/", s)
write('js/pages/registry.js', s)

# ---- page stylesheets ----
sub('js/lib/css.js', "function abs(href) { return new URL(href, location.href).href; }",
    "// Demo: \"/css/...\" is read from the site's own folder.\n"
    "const SITE = new URL('../../', import.meta.url);\n"
    "function abs(href) { return new URL(String(href).replace(/^\\/(?!\\/)/, ''), SITE).href; }")
sub('js/lib/css.js', "link.href = href;", "link.href = key;")

# ---- api.js: answered by the demo shim ----
sub('js/lib/api.js', "import { onLive, onReconnect } from './live.js';",
    "import { onLive, onReconnect } from './live.js';\nimport { DEMO, demoRequest, appLoc } from './demo.js';")
sub('js/lib/api.js', "  const url = apiPath(path);\n  const headers = {",
    "  const url = apiPath(path);\n  if (DEMO) return demoRequest(method, url, body);\n  const headers = {")
sub('js/lib/api.js', "  const url = apiPath(path);\n  let form;",
    "  const url = apiPath(path);\n  if (DEMO) { if (opts.onProgress) opts.onProgress(1, 1, 1); return demoRequest('POST', url, null); }\n  let form;")
sub('js/lib/api.js', "  const here = location.pathname + location.search + location.hash;\n  if (location.pathname === '/login') return;\n  location.assign('/login?next=' + encodeURIComponent(here));",
    "  if (DEMO) return; // nobody signs in to the demo\n  const here = location.pathname + location.search + location.hash;\n  if (location.pathname === '/login') return;\n  location.assign('/login?next=' + encodeURIComponent(here));")

# ---- live.js: no live stream in the demo ----
sub('js/lib/live.js', "function ensureStarted() {\n  if (started) return;",
    "function ensureStarted() {\n  if (started) return;\n  if (DEMO) { started = true; return; } // the demo has no server to listen to")
sub('js/lib/live.js', "import { useEffect, useRef, useState } from './html.js';",
    "import { useEffect, useRef, useState } from './html.js';\nimport { DEMO } from './demo.js';")

# ---- router.js: hash addresses ----
R = 'js/lib/router.js'
sub(R, "import { html, useState, useEffect, useRef } from './html.js';",
    "import { html, useState, useEffect, useRef } from './html.js';\nimport { appLoc, hashHref } from './demo.js';\n"
    "const APP = 'http://app.local'; // demo: pages live after the # so any folder and any reload work")
sub(R, "  const path = trim(location.pathname) || '/';", "  const L = appLoc();\n  const path = trim(L.pathname) || '/';")
sub(R, "query: parseQuery(location.search), hash: location.hash ? safeDecode(location.hash.slice(1)) : '', search: location.search };",
    "query: parseQuery(L.search), hash: L.hash ? safeDecode(L.hash.slice(1)) : '', search: L.search };")
sub(R, "  const url = new URL(String(to), location.href);\n  if (url.origin !== location.origin) { location.assign(url.href); return Promise.resolve(true); }",
    "  const L0 = appLoc();\n  const raw = String(to);\n  const url = new URL(raw.startsWith('#/') ? raw.slice(1) : raw, APP + L0.pathname + L0.search);\n"
    "  if (url.origin !== APP) { window.open(url.href, '_blank', 'noopener'); return Promise.resolve(true); }")
sub(R, "  const here = location.pathname + location.search + location.hash;\n  const pathChanges = trim(url.pathname) !== trim(location.pathname);",
    "  const here = L0.pathname + L0.search + L0.hash;\n  const pathChanges = trim(url.pathname) !== trim(L0.pathname);")
sub(R, "history.replaceState({ ...(opts.state || {}), hq: { key: cur.key || newKey(), idx: cur.idx } }, '', next);",
    "history.replaceState({ ...(opts.state || {}), hq: { key: cur.key || newKey(), idx: cur.idx } }, '', '#' + next);")
sub(R, "history.pushState({ ...(opts.state || {}), hq: { key: newKey(), idx: cur.idx + 1 } }, '', next);",
    "history.pushState({ ...(opts.state || {}), hq: { key: newKey(), idx: cur.idx + 1 } }, '', '#' + next);")
sub(R, "  const q = new URLSearchParams(location.search);", "  const L = appLoc();\n  const q = new URLSearchParams(L.search);")
sub(R, "  return navigate(location.pathname + (s ? '?' + s : '') + location.hash, opts);",
    "  return navigate(L.pathname + (s ? '?' + s : '') + L.hash, opts);")
sub(R, "    const pathChanges = trim(location.pathname) !== prev.path;", "    const pathChanges = trim(appLoc().pathname) !== prev.path;")
sub(R, "    let url;\n    try { url = new URL(href, location.href); } catch { return; }\n    if (url.origin !== location.origin) return;",
    "    let url;\n    const L = appLoc();\n    try { url = new URL(String(href).replace(/^#(?=\\/)/, ''), APP + L.pathname + L.search); } catch { return; }\n    if (url.origin !== APP) return;")
sub(R, "  return html`<a href=${href} target=${target} onClick=${handle} ...${rest}>${children}</a>`;",
    "  return html`<a href=${hashHref(href)} target=${target} onClick=${handle} ...${rest}>${children}</a>`;")

# ---- store.js: no sign-in screens in the demo ----
S = 'js/lib/store.js'
s = read(S)
s = s.replace("import { setTimeZone } from './format.js';", "import { setTimeZone } from './format.js';\nimport { appLoc } from './demo.js';", 1)
s = s.replace("  const path = location.pathname;\n  const params = new URLSearchParams(location.search);",
              "  const L = appLoc();\n  const path = L.pathname;\n  const params = new URLSearchParams(L.search);", 1)
s = s.replace("encodeURIComponent(path + location.search + location.hash)", "encodeURIComponent(path + L.search + L.hash)", 1)
write(S, s)

# ---- main.js: hash addresses, no service worker, links ----
M = 'js/main.js'
sub(M, "import { installShellHooks } from './pages/home/shell-hooks.js';",
    "import { installShellHooks } from './pages/home/shell-hooks.js';\nimport { appLoc, installDemoLinks } from './lib/demo.js';")
sub(M, "  const here = location.pathname + location.search + location.hash;\n  if (location.pathname !== '/login')",
    "  const L = appLoc();\n  const here = L.pathname + L.search + L.hash;\n  if (L.pathname !== '/login')")
s = read(M)
i = s.index("// Installing as an app:")
s = s[:i] + ("// Demo: no service worker (the demo is a plain folder of files). In-app \"/...\" links go through the router.\n"
             "installDemoLinks(navigate);\n"
             "if ('serviceWorker' in navigator) navigator.serviceWorker.getRegistrations().then((list) => list.forEach((r) => r.unregister())).catch(() => {});\n")
write(M, s)

# Switching whose screen it is: back to Home, everything drawn again from that person's replies.
sub(M, "  useEffect(() => { loadSession().finally(() => setBooted(true)); }, []);",
    "  useEffect(() => { loadSession().finally(() => setBooted(true)); }, []);\n"
    "  useEffect(() => onDemoView(() => { setBooted(false); navigate('/'); loadSession().finally(() => { shellHooksOn = false; setBooted(true); }); }), []); // demo")
sub(M, "import { appLoc, installDemoLinks }", "import { appLoc, installDemoLinks, onDemoView }")

# ---- pages that read the address or leave the app ----
sub('js/pages/inbox/inbox.js', "navigate(`/inbox/${id}${location.search}`)", "navigate(`/inbox/${id}${appLoc().search}`)")
sub('js/pages/inbox/inbox.js', "navigate(`/inbox${location.search}`)", "navigate(`/inbox${appLoc().search}`)")
s = read('js/pages/inbox/inbox.js')
s = re.sub(r"(import \{ html[^;]*from '[./]+lib/html\.js';)", r"\1\nimport { appLoc } from '../../lib/demo.js';", s, count=1)
assert "lib/demo.js" in s
write('js/pages/inbox/inbox.js', s)

MT = 'js/pages/settings/connections/meta.js'
s = read(MT)
s = s.replace("new URLSearchParams(location.search)", "new URLSearchParams(appLoc().search)")
s = s.replace("const clean = location.pathname + location.hash;", "const clean = appLoc().pathname;")
s = s.replace("const start = (kind) => { location.href = `/oauth/meta/start?kind=${kind}`; };",
              "const start = () => { demoNote('Demo: connecting Instagram and Facebook works in the real app, not in this demo'); };")
s = re.sub(r"(import \{ html[^;]*from '[./]+lib/html\.js';)", r"\1\nimport { appLoc, demoNote } from '../../../lib/demo.js';", s, count=1)
assert "lib/demo.js" in s and "location.search" not in s
write(MT, s)

G = 'js/pages/settings/connections/google.js'
sub(G, "window.location.assign(r.url);", "if (r && r.url) window.open(r.url, '_blank', 'noopener');")

sub('js/pages/automations/growth.js', "link.href = '/css/pages/growth.css';",
    "link.href = new URL('../../../css/pages/growth.css', import.meta.url).href; /* demo */")

SH = 'js/ui/shell.js'
sub(SH, "  location.assign('/login');", "  // Demo: there is no account to sign out of.")
sub(SH, 'trigger=${html`<button type="button" class="hq-pill hq-pill--sample"><${Icon} name="flask-conical" size=${14} />Sample data</button>`}>',
    'trigger=${html`<button type="button" class="hq-pill hq-pill--sample"><${Icon} name="flask-conical" size=${14} />Demo<span class="demo-pill-more">with sample data</span></button>`}>')
sub(SH, "      <p class=\"hq-pop-note__title\">You are looking at sample data</p>\n"
        "      <p>The names, gifts and messages here are made up so you can try everything safely. Nothing is sent to anyone.</p>\n"
        "      <p>An owner can clear it on Settings, Data once the real accounts are connected.</p>\n"
        "      <${Button} size=\"sm\" href=\"/settings/data\">Open Settings, Data<//>",
    "      <p class=\"hq-pop-note__title\">This is a clickable demo</p>\n"
    "      <p>It shows the real Campaign HQ screens with a sample campaign, " + NAME + ". The names, gifts and messages are made up.</p>\n"
    "      <p>Nothing is connected and nothing is sent. You can click anything; changes aren't saved.</p>\n"
    "      <${Button} size=\"sm\" class=\"demo-switch-phone\" icon=\"arrow-left-right\" onClick=${switchDemo}>${switchLabel()}<//>")

# The button that switches between the team's screen and the candidate's own.
sub(SH, "/** The \"Sample data\" pill:", "// Demo: whose screen this is.\n"
    "const switchDemo = () => setDemoView(demoView() === 'candidate' ? 'team' : 'candidate');\n"
    "const switchLabel = () => (demoView() === 'candidate' ? \"See the team's screen\" : \"See " + FIRST + "'s screen\");\n\n"
    "/** The \"Sample data\" pill:")
sub(SH, "  return html`<${Popover} label=\"About sample data\"",
    "  return html`<${Button} size=\"sm\" class=\"demo-switch\" icon=\"arrow-left-right\" onClick=${switchDemo}>${switchLabel()}<//><${Popover} label=\"About sample data\"")
s = read(SH)
i = s.index('\nimport ') + 1
write(SH, s[:i] + "import { demoView, setDemoView } from '../lib/demo.js';\n" + s[i:])

# Links that would reload the page from the server's address go to the demo's own pages.
for root, _, fs in os.walk(os.path.join(OUT, 'js/pages')):
    for f in fs:
        p = os.path.relpath(os.path.join(root, f), OUT).replace(os.sep, '/')
        s = read(p)
        s2 = re.sub(r"location\.href = (['`])/(?!oauth)", r"location.hash = \1#/", s)
        if s2 != s:
            write(p, s2)
sub('js/pages/mail/connect.js', "      location.href = v.url;", "      if (v.url) window.open(v.url, '_blank', 'noopener'); // demo")
s = read('js/pages/settings/connections.js')
s = s.replace("location.hash", "appLoc().hash")
s = re.sub(r"(import \{ html[^;]*from '[./]+lib/html\.js';)", r"\1\nimport { appLoc } from '../../lib/demo.js';", s, count=1)
assert "lib/demo.js" in s
write('js/pages/settings/connections.js', s)

# ---- the recordings ----
recs = {'files': json.load(open(REC)), 'candidate': json.load(open(REC_CAND))}
os.makedirs(os.path.join(OUT, 'demo-data'), exist_ok=True)
index = {'files': {}, 'candidate': {}}
used = set()
for who, key in [(w, k) for w in recs for k in sorted(recs[w])]:
    entry = recs[who][key]
    if entry.get('status', 200) >= 400:
        continue
    safe = re.sub(r'[^A-Za-z0-9]+', '-', key.replace('/api/', '', 1)).strip('-')[:90] or 'root'
    text = json.dumps(entry['body'], separators=(',', ':'), ensure_ascii=False)
    # The recording ran on this computer: show a made-up web address, and no real-looking setup token.
    text = re.sub(r'http://localhost:\d+', 'https://hq.example.org', text)
    text = re.sub(r'"verify_token":"[^"]*"', '"verify_token":"hq-sample-verify-token"', text)
    assert 'localhost' not in text, key
    # Pictures the server serves from /icons/ are in the demo's own icons/ folder (next to index.html).
    text = text.replace('":"/icons/', '":"icons/')
    # The same reply for both people is kept once.
    name = f"{safe}-{hashlib.sha1((key + text).encode()).hexdigest()[:8]}.json"
    index[who][key] = name
    if name in used:
        continue
    used.add(name)
    with open(os.path.join(OUT, 'demo-data', name), 'w', encoding='utf-8') as fh:
        fh.write(text)
with open(os.path.join(OUT, 'demo-data', 'index.json'), 'w', encoding='utf-8') as fh:
    json.dump({'about': 'Replies recorded from the real Campaign HQ running the made-up sample campaign (' + NAME + ').',
               **index}, fh, indent=1)

# ---- a short note for whoever opens the folder ----
with open(os.path.join(OUT, 'README.md'), 'w', encoding='utf-8') as fh:
    fh.write(("""# Campaign HQ clickable demo

A copy of `campaign-hq/web/` that runs with no server, for opening from a link on a phone or a laptop.

- Every screen is the real app. Its requests are answered from `demo-data/`: replies recorded from the real
  Campaign HQ running the made-up sample campaign (__NAME__), once as the owner and once as the candidate.
  The button in the top bar switches between the two. `demo-data/index.json` maps each
  request (path and query) to its file. A request that was not recorded gets the closest recorded one.
- Anything that would change data answers with a plain success and the note "Demo: changes aren't saved".
  Nothing is connected and nothing is ever sent.
- Pages are addressed after a `#` (for example `index.html#/fundraising`), so the folder can be served from anywhere.
- Inter comes from Google Fonts. There is no service worker and no live updates.
- `js/lib/demo.js` is the only new code; the other changes to the copy are marked "demo" in comments.

## Rebuilding it

The scripts are in `_build/` (not used by the demo itself):
1. Start the real server with sample data on port 4300 (`HQ_PORT=4300 cargo run -p hq-server -- --dev --demo --demo-candidate "Name"`).
2. `node _build/record.mjs http://localhost:4300 http://localhost:4300/dev/login?as=owner rec.json` walks every page as the owner and
   records the replies (writes are blocked so the sample data stays as it was); `node _build/record2.mjs` adds the
   detail replies that sheets open (event details, flow numbers, transactions and so on). Do both again with
   `as=candidate` into another file.
3. `python3 _build/build.py web demo-site rec.json _build/demo.js rec-candidate.json` makes this folder.
4. Serve the folder's parent with `python3 -m http.server` and run `node _build/test.mjs` and `node _build/interact.mjs`.
   (`node _build/test.mjs <url of demo-site/> <shots dir> demo-site`, `node _build/interact.mjs <url of demo-site/> <shots dir>`.)
5. `python3 _build/publish.py demo-site .build/demo-publish` makes the upload copy: one `demo-data/all.json` instead of a file
   per reply, the vendor `.mjs` files renamed `.js`, no manifest or app icons, under 200 files. Test it the same way.
""").replace('__NAME__', NAME))
print('owner', len(index['files']), 'candidate', len(index['candidate']), 'files', len(used))
