// Read a web page with a real (headless) browser through the session proxy and print its visible text.
// Usage: node read-page.js "<url>" [maxChars=60000] [--links]
// Works only for hosts this session is allowed to reach. One page per call; be gentle (no loops over many pages at once).
const { chromium } = require('playwright');
(async () => {
  const args = process.argv.slice(2);
  const url = args.find((a) => /^https?:/.test(a));
  const max = parseInt(args.find((a) => /^\d+$/.test(a)) || '60000', 10);
  const wantLinks = args.includes('--links');
  if (!url) { console.log('usage: node read-page.js "<url>" [maxChars] [--links]'); process.exit(2); }
  const browser = await chromium.launch({ proxy: { server: process.env.https_proxy || process.env.HTTPS_PROXY } });
  const ctx = await browser.newContext({
    userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    locale: 'en-US', viewport: { width: 1280, height: 2000 },
  });
  await ctx.route('**/*', (r) => (['image', 'media', 'font'].includes(r.request().resourceType()) ? r.abort() : r.continue()));
  const page = await ctx.newPage();
  try {
    const resp = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await page.waitForTimeout(3500);
    // open collapsed sections so their text is in the page
    await page.evaluate(() => document.querySelectorAll('details').forEach((d) => (d.open = true))).catch(() => {});
    const text = await page.evaluate(() => (document.querySelector('main, article, [role=main]') || document.body).innerText);
    console.log(`STATUS ${resp && resp.status()} | TITLE ${await page.title()} | FINAL ${page.url()} | LENGTH ${text.length}`);
    console.log(text.slice(0, max));
    if (text.length > max) console.log(`\n[cut at ${max} of ${text.length} characters: pass a larger number to read more]`);
    if (wantLinks) {
      const links = await page.evaluate(() => [...new Set([...document.querySelectorAll('a[href]')]
        .map((a) => a.href.split('#')[0] + ' | ' + (a.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 70))
        .filter((s) => s.startsWith(location.origin)))].slice(0, 400));
      console.log('\nLINKS ON THE SAME SITE:\n' + links.join('\n'));
    }
  } catch (e) { console.log('ERROR ' + String(e).slice(0, 400)); }
  await browser.close();
})();
