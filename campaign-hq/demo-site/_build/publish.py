#!/usr/bin/env python3
"""Makes the upload copy of the demo from demo-site/ (fewer files, no .mjs, one data file).

  python3 publish.py <demo-site dir> <out dir>

- every demo-data/*.json goes into one demo-data/all.json ({"files": <index>, "data": {file: reply}}),
  and js/lib/demo.js reads that bundle instead of one file per reply;
- vendor .mjs files are renamed .js, with every import and modulepreload updated;
- index.html drops the manifest and app-icon links and gets a short description for search;
- no build scripts, README or manifest; of the icons only the one a page shows (the Meta app icon).
"""
import json, os, re, shutil, sys

SRC, OUT = sys.argv[1:3]

SEARCH = ('<meta name="claude:search" content="A clickable demo of Campaign HQ, an app for running a campaign office, '
          'filled with sample data: home dashboard with to-dos and announcements, fundraising and donors, door knocking, finance and '
          'compliance checks, a shared message inbox, DM automations, a calendar with routines, notes and team chat. A button '
          'switches between the team\'s screen and the candidate\'s own screen. Pastel colour-coded areas, rounded cards and a frosted glass '
          'sidebar in an iPhone-like style. Changes are not saved.">')

if os.path.exists(OUT):
    shutil.rmtree(OUT)
os.makedirs(OUT)

for name in ('css', 'js'):
    shutil.copytree(os.path.join(SRC, name), os.path.join(OUT, name))
shutil.copyfile(os.path.join(SRC, 'index.html'), os.path.join(OUT, 'index.html'))
os.makedirs(os.path.join(OUT, 'icons'))
shutil.copyfile(os.path.join(SRC, 'icons/meta-app-icon-1024.png'), os.path.join(OUT, 'icons/meta-app-icon-1024.png'))

# ---- one data file ----
idx = json.load(open(os.path.join(SRC, 'demo-data/index.json'), encoding='utf-8'))
data = {}
for f in sorted(set(idx['files'].values()) | set(idx['candidate'].values())):
    with open(os.path.join(SRC, 'demo-data', f), encoding='utf-8') as fh:
        data[f] = json.load(fh)
os.makedirs(os.path.join(OUT, 'demo-data'))
with open(os.path.join(OUT, 'demo-data/all.json'), 'w', encoding='utf-8') as fh:
    json.dump({'about': idx.get('about', ''), 'files': idx['files'], 'candidate': idx['candidate'], 'data': data}, fh, separators=(',', ':'), ensure_ascii=False)


def edit(path, old, new):
    p = os.path.join(OUT, path)
    s = open(p, encoding='utf-8').read()
    if old not in s:
        raise SystemExit(f'{path}: could not find {old!r}')
    open(p, 'w', encoding='utf-8').write(s.replace(old, new, 1))


D = 'js/lib/demo.js'
edit(D, """let indexP = null;
function index() {
  if (!indexP) indexP = fetch(new URL('demo-data/index.json', ROOT)).then((r) => r.json()).then((all) => {""",
     """let bundleP = null;
const bundle = () => bundleP || (bundleP = fetch(new URL('demo-data/all.json', ROOT)).then((r) => r.json()));
let indexP = null;
function index() {
  if (!indexP) indexP = bundle().then((all) => {""")
edit(D, "if (!fileCache.has(file)) fileCache.set(file, fetch(new URL('demo-data/' + file, ROOT)).then((r) => r.json()));",
     "if (!fileCache.has(file)) fileCache.set(file, bundle().then((b) => b.data[file]));")

# ---- .mjs -> .js ----
renamed = []
for root, _, files in os.walk(OUT):
    for f in files:
        if f.endswith('.mjs'):
            os.rename(os.path.join(root, f), os.path.join(root, f[:-4] + '.js'))
            renamed.append(f)
for root, _, files in os.walk(OUT):
    for f in files:
        if f.endswith(('.js', '.html')):
            p = os.path.join(root, f)
            s = open(p, encoding='utf-8').read()
            s2 = re.sub(r"""(['"])([^'"\s]*?)\.mjs\1""", r'\1\2.js\1', s)
            if s2 != s:
                open(p, 'w', encoding='utf-8').write(s2)

# ---- index.html ----
html = open(os.path.join(OUT, 'index.html'), encoding='utf-8').read()
html, n = re.subn(r'  <link rel="manifest"[^\n]*\n  <link rel="icon"[^\n]*\n  <link rel="apple-touch-icon"[^\n]*\n', '  ' + SEARCH + '\n', html)
assert n == 1, 'index.html: manifest and icon links not found'
open(os.path.join(OUT, 'index.html'), 'w', encoding='utf-8').write(html)

# ---- checks ----
count = 0
for root, _, files in os.walk(OUT):
    for f in files:
        p = os.path.join(root, f)
        count += 1
        assert not f.endswith(('.mjs', '.woff', '.woff2', '.ttf', '.otf')), p
        assert os.path.getsize(p) < 30 * 1024 * 1024, p
        if f.endswith(('.js', '.html')):
            assert '.mjs' not in open(p, encoding='utf-8').read(), p
assert count < 200, count
print('renamed', renamed, 'files', count, 'all.json bytes', os.path.getsize(os.path.join(OUT, 'demo-data/all.json')))
