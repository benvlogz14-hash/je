// Draws the setup window's 90s clip art (our own, made here) and saves the pictures the installer uses, in the 16 colors
// Windows had then. Run: node build/art/draw.cjs   (needs playwright; the .bmp files are kept in git)
const { chromium } = require('playwright');
const { writeFileSync } = require('node:fs');
const { join } = require('node:path');
const VGA = ['000000', '800000', '008000', '808000', '000080', '800080', '008080', 'c0c0c0', '808080', 'ff0000', '00ff00', 'ffff00', '0000ff', 'ff00ff', '00ffff', 'ffffff', 'ffcc99', 'cc8855'];
const K = 'stroke="#000" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"';
// Each piece is drawn in a 100 x 100 box.
const art = {
  thumb: `<path d="M6 48 L27 46 L30 90 L8 92 Z" fill="#0000ff" ${K}/><circle cx="18" cy="82" r="3.5" fill="#ffff00" stroke="#000" stroke-width="2"/>
    <path d="M28 50 C38 45 44 34 45 24 C45 12 50 6 57 8 C66 11 64 27 59 40 L84 39 C95 40 94 52 86 53 C95 55 93 66 85 67 C91 70 89 79 81 80 C86 83 83 91 76 91 L48 92 C40 92 36 88 29 87 Z" fill="#ffcc99" ${K}/>
    <path d="M65 53 L86 53 M64 67 L85 67 M63 80 L80 80" fill="none" ${K}/><path d="M50 14 C48 24 47 34 39 44" fill="none" stroke="#fff" stroke-width="3"/>`,
  star: `<path d="M50 5 L62 37 L96 39 L69 60 L79 94 L50 74 L21 93 L31 60 L4 38 L39 36 Z" fill="#ffff00" ${K}/>`,
  box: `<path d="M12 44 L28 28 L88 28 L76 44 Z" fill="#fff" ${K}/><path d="M12 44 L76 44 L76 94 L12 94 Z" fill="#ff0000" ${K}/><path d="M76 44 L88 28 L88 78 L76 94 Z" fill="#800000" ${K}/>
    <path d="M36 36 L64 36" ${K}/><path d="M36 35 L40 6 L68 9 L63 35 Z" fill="#fff" ${K}/><path d="M45 19 L51 26 L61 13" fill="none" stroke="#008000" stroke-width="5"/><text x="44" y="78" font-family="Arial" font-weight="900" font-size="23" fill="#fff" text-anchor="middle">VOTE</text>`,
  phone: `<path d="M20 58 L80 58 L92 92 L8 92 Z" fill="#008000" ${K}/><path d="M6 46 C8 16 92 16 94 46 L92 56 L70 54 L68 42 L32 42 L30 54 L8 56 Z" fill="#00ff00" ${K}/><circle cx="50" cy="74" r="13" fill="#fff" ${K}/><circle cx="50" cy="74" r="4" fill="#000"/>
    <path d="M12 12 L4 4 M50 10 L50 1 M88 12 L96 4" ${K}/>`,
  horn: `<path d="M10 42 L34 40 L82 12 L86 82 L36 62 L12 62 Z" fill="#ff0000" ${K}/><path d="M34 40 L36 62" ${K}/><path d="M22 63 L28 88 L42 87 L36 63 Z" fill="#808080" ${K}/><ellipse cx="84" cy="47" rx="7" ry="36" fill="#ffff00" ${K}/>`,
  pc: `<path d="M14 8 L86 8 L86 64 L14 64 Z" fill="#c0c0c0" ${K}/><path d="M22 16 L78 16 L78 55 L22 55 Z" fill="#008080" ${K}/><path d="M36 64 L64 64 L68 74 L32 74 Z" fill="#808080" ${K}/><path d="M8 75 L92 75 L96 92 L4 92 Z" fill="#c0c0c0" ${K}/><path d="M14 83 L86 83" stroke="#000" stroke-width="3" stroke-dasharray="6 4"/>
    <circle cx="42" cy="30" r="3.5" fill="#ffff00"/><circle cx="58" cy="30" r="3.5" fill="#ffff00"/><path d="M36 40 C42 50 58 50 64 40" fill="none" stroke="#ffff00" stroke-width="4"/>`,
  cal: `<path d="M10 16 L90 16 L90 92 L10 92 Z" fill="#fff" ${K}/><path d="M10 16 L90 16 L90 36 L10 36 Z" fill="#ff0000" ${K}/><path d="M28 6 L28 24 M72 6 L72 24" ${K}/><path d="M10 55 L90 55 M10 74 L90 74 M37 36 L37 92 M63 36 L63 92" stroke="#000" stroke-width="2"/><path d="M42 58 L58 71 M58 58 L42 71" stroke="#0000ff" stroke-width="5"/>`,
  mail: `<path d="M6 24 L94 20 L92 80 L8 84 Z" fill="#fff" ${K}/><path d="M6 24 L51 58 L94 20" fill="none" ${K}/><path d="M50 62 C44 52 32 60 50 76 C68 58 56 50 50 62 Z" fill="#ff0000" ${K}/>`,
  chat: `<path d="M6 10 L66 8 L66 48 L36 50 L20 66 L21 50 L7 50 Z" fill="#ffff00" ${K}/><path d="M36 58 L94 56 L94 88 L82 88 L84 98 L68 89 L37 90 Z" fill="#00ffff" ${K}/><path d="M17 22 L54 21 M17 34 L46 34 M47 68 L82 67 M47 78 L72 78" stroke="#000" stroke-width="4"/>`,
  shake: `<path d="M2 34 L22 28 L30 66 L6 72 Z" fill="#0000ff" ${K}/><path d="M98 34 L78 28 L70 66 L94 72 Z" fill="#ff0000" ${K}/><path d="M24 34 L44 32 L58 34 L77 34 L72 62 L56 76 C48 82 42 74 30 62 Z" fill="#ffcc99" ${K}/><path d="M44 32 C36 46 44 52 54 44 L68 58 M58 74 L48 62 M66 66 L54 54" fill="none" ${K}/>`,
};
const put = (n, x, y, s, r = 0) => `<g transform="translate(${x} ${y}) rotate(${r} ${s / 2} ${s / 2}) scale(${s / 100})">${art[n]}</g>`;
// Lettering like the "word art" of the time: stacked shadows and a stretched, sloping face.
const word = (t, x, y, size, a, b, slope = -6, len = '') => `<g transform="translate(${x} ${y}) skewY(${slope})" font-family="Arial Black, Arial" font-weight="900" font-size="${size}" ${len && `textLength="${len}" lengthAdjust="spacingAndGlyphs"`}>
  ${[4, 3, 2, 1].map((d) => `<text x="${d}" y="${d}" fill="#000080" stroke="#000080" stroke-width="2" ${len && `textLength="${len}" lengthAdjust="spacingAndGlyphs"`}>${t}</text>`).join('')}
  <text fill="${b}" stroke="#000" stroke-width="2.5" paint-order="stroke" ${len && `textLength="${len}" lengthAdjust="spacingAndGlyphs"`}>${t}</text>
  <text fill="${a}" clip-path="inset(0 0 45% 0)" ${len && `textLength="${len}" lengthAdjust="spacingAndGlyphs"`}>${t}</text></g>`;
const fade = (id, a, b) => `<defs><linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs>`;
const slide = (pic, head, lines, tint) => `<rect width="420" height="150" fill="#fff"/><rect x="0" y="0" width="140" height="150" fill="${tint}"/><path d="M0 0H420V150H0Z" fill="none" stroke="#000" stroke-width="2"/>${pic}
  <text x="154" y="34" font-family="Arial Black, Arial" font-weight="900" font-size="17" fill="#000080">${head}</text>
  ${lines.map((l, i) => `<rect x="156" y="${53 + i * 24}" width="8" height="8" fill="#ff0000"/><text x="172" y="${62 + i * 24}" font-family="Arial" font-weight="700" font-size="13" fill="#000">${l}</text>`).join('')}`;
const out = {
  'side.bmp': [164, 314, `${fade('g', '#0000ff', '#008080')}<rect width="164" height="314" fill="url(#g)"/>${put('star', 8, 72, 24, -12)}${put('star', 128, 64, 20, 14)}
    ${word('Campaign', 11, 42, 25, '#ffff00', '#ff0000', -6, 138)}${word('HQ', 46, 68, 32, '#00ffff', '#ff00ff', -6, 72)}
    ${put('thumb', 28, 84, 108, -8)}${put('box', 4, 196, 68, -4)}${put('phone', 86, 196, 66, 7)}${put('star', 70, 262, 18, 20)}
    <rect x="0" y="284" width="164" height="30" fill="#000080"/><text x="82" y="303" text-anchor="middle" font-family="Arial" font-weight="700" font-size="12" fill="#fff">Euclidean Media LLC</text>`],
  'done.bmp': [164, 314, `${fade('g', '#ff00ff', '#000080')}<rect width="164" height="314" fill="url(#g)"/>
    <path d="M82 160 ${Array.from({ length: 24 }, (_, i) => { const a = i * Math.PI / 12, r = 230; return `M82 160 L${82 + r * Math.cos(a)} ${160 + r * Math.sin(a)} L${82 + r * Math.cos(a + 0.13)} ${160 + r * Math.sin(a + 0.13)} Z`; }).join(' ')}" fill="#ffff00"/>
    ${word('Way', 36, 40, 32, '#ffff00', '#ff0000', -6, 86)}${word('to go!', 20, 78, 32, '#00ffff', '#0000ff', -6, 122)}${put('thumb', 10, 92, 144, -6)}${put('star', 4, 232, 40, -14)}${put('star', 60, 244, 46, 6)}${put('star', 120, 230, 38, 18)}
    <rect x="0" y="292" width="164" height="22" fill="#000080"/><text x="82" y="307" text-anchor="middle" font-family="Arial" font-weight="700" font-size="11" fill="#fff">Euclidean Media LLC</text>`],
  'head.bmp': [150, 57, `<rect width="150" height="57" fill="#fff"/>${put('horn', 4, 5, 46, -6)}${put('pc', 52, 4, 48)}${put('thumb', 102, 3, 48, 6)}`],
  'slide1.bmp': [420, 150, slide(put('shake', 16, 20, 108), 'One team, one hub!', ['Made for busy candidates', 'No computer skills needed', 'Everyone sees the same plan'], '#00ffff')],
  'slide2.bmp': [420, 150, slide(put('cal', 8, 10, 74, -6) + put('phone', 62, 66, 74, 6), 'Never miss a thing!', ['Calendar and call time', 'Email and team chat', 'Big, friendly buttons'], '#ffff00')],
  'slide3.bmp': [420, 150, slide(put('mail', 6, 8, 72, -8) + put('chat', 62, 64, 74, 4), 'Reach your people!', ['Contacts, lists and pathways', 'Texts, email and social replies', 'Fundraising and door knocking'], '#00ff00')],
  'slide4.bmp': [420, 150, slide(put('pc', 10, 14, 86, -4) + put('thumb', 66, 68, 70, 8), 'Almost there!', ['Press Finish to open it', 'A new icon on your desktop', 'Nice work!'], '#ff00ff')],
};
(async () => {
  const b = await chromium.launch(); const p = await b.newPage();
  for (const [file, [w, h, body]] of Object.entries(out)) {
    await p.setViewportSize({ width: w, height: h });
    await p.setContent(`<body style="margin:0"><svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" shape-rendering="crispEdges">${body}</svg>`);
    const png = (await p.screenshot()).toString('base64');
    const px = await p.evaluate(async ([src, W, H, pal]) => {
      const i = new Image(); i.src = `data:image/png;base64,${src}`; await i.decode();
      const c = Object.assign(document.createElement('canvas'), { width: W, height: H }); const x = c.getContext('2d'); x.drawImage(i, 0, 0);
      const d = x.getImageData(0, 0, W, H).data; const P = pal.map((s) => [0, 2, 4].map((k) => parseInt(s.slice(k, k + 2), 16)));
      const M = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5]; const o = [];
      for (let y = 0; y < H; y++) for (let q = 0; q < W; q++) {
        const k = (y * W + q) * 4; const t = (M[(y % 4) * 4 + (q % 4)] / 16 - 0.47) * 88;
        const near = (v) => { let best = 0, bd = 1e9; P.forEach((c2, n) => { const e = (c2[0] - v[0]) ** 2 + (c2[1] - v[1]) ** 2 + (c2[2] - v[2]) ** 2; if (e < bd) { bd = e; best = n; } }); return [best, bd]; };
        const v = [d[k], d[k + 1], d[k + 2]]; let [n, e] = near(v); if (e > 40) [n] = near(v.map((z) => z + t)); o.push(...P[n]);
      }
      return o;
    }, [png, w, h, VGA]);
    const row = (w * 3 + 3) & ~3; const buf = Buffer.alloc(54 + row * h);
    buf.write('BM'); buf.writeUInt32LE(buf.length, 2); buf.writeUInt32LE(54, 10); buf.writeUInt32LE(40, 14); buf.writeInt32LE(w, 18); buf.writeInt32LE(h, 22); buf.writeUInt16LE(1, 26); buf.writeUInt16LE(24, 28); buf.writeUInt32LE(row * h, 34); buf.writeInt32LE(3780, 38); buf.writeInt32LE(3780, 42);
    for (let y = 0; y < h; y++) for (let q = 0; q < w; q++) { const f = (y * w + q) * 3; const t = 54 + (h - 1 - y) * row + q * 3; buf[t] = px[f + 2]; buf[t + 1] = px[f + 1]; buf[t + 2] = px[f]; }
    writeFileSync(join(__dirname, file), buf);
  }
  await b.close();
})();
