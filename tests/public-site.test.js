// Public store pages (visutra.in root): no admin sign-in link for shoppers, and only two font families.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..');
const pages = fs.readdirSync(ROOT).filter(f => f.endsWith('.html'));

test('no "Admin Login" (or any link to the admin pages) on the public store pages', () => {
  for (const f of pages.filter(f => f !== 'admin.html')) {
    const html = fs.readFileSync(path.join(ROOT, f), 'utf8');
    assert.doesNotMatch(html, /Admin Login/i, f);
    assert.doesNotMatch(html, /href="[^"]*(admin-approvals|admin\.html)[^"]*"/i, f);
  }
});

test('store pages load only Bricolage Grotesque + IBM Plex Sans (no IBM Plex Mono)', () => {
  for (const f of pages) {
    const html = fs.readFileSync(path.join(ROOT, f), 'utf8');
    assert.doesNotMatch(html, /Plex\+Mono|Plex Mono/, f);
    const fams = [...html.matchAll(/family=([A-Za-z+]+):/g)].map(m => m[1]);
    assert.ok(fams.every(x => ['Bricolage+Grotesque', 'IBM+Plex+Sans'].includes(x)), f + ': ' + fams.join(', '));
  }
  const css = fs.readFileSync(path.join(ROOT, 'styles.css'), 'utf8');
  assert.doesNotMatch(css, /Plex Mono|monospace/);
});

// --- store look & speed (Dec 2026) ---
const css = () => fs.readFileSync(path.join(ROOT, 'styles.css'), 'utf8');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

test('"Why VISUTRA" icons are not squeezed to nothing by the card padding', () => {
  assert.match(css(), /\.why \.icon\{padding:0;flex:none;/);
});

test('home page is for shoppers: no free-tools block (the link stays in the menu and footer), no repeated address', () => {
  const h = read('index.html');
  assert.doesNotMatch(h, /Free tools for online sellers/);
  assert.equal((h.match(/href="free-services\.html"/g) || []).length >= 2, true, 'menu + footer link kept');
  const visible = h.replace(/<script[\s\S]*?<\/script>/g, '');   // Google's business data block keeps the address too
  assert.equal((visible.match(/House no\. 3960/g) || []).length, 1, 'address only in the footer');
});

test('no Google ads on the store pages', () => {
  for (const f of pages) assert.doesNotMatch(read(f), /googlesyndication|adsbygoogle/, f);
});

test('speed: small logo file everywhere, WebP product photos with a JPG fallback and fixed size', () => {
  const all = [];
  (function walk(d){ for (const e of fs.readdirSync(path.join(ROOT, d), { withFileTypes: true })) {
    if (['node_modules', '.git', 'tests', 'android'].includes(e.name)) continue;
    const r = path.join(d, e.name); if (e.isDirectory()) walk(r); else if (/\.html?$/.test(e.name)) all.push(r); } })('');
  for (const f of all) assert.doesNotMatch(read(f), /<img[^>]*src="[^"]*assets\/logo\.png"/, f);
  assert.ok(fs.statSync(path.join(ROOT, 'assets/logo-360.png')).size < 20000);
  for (const f of pages) {
    const h = read(f);
    for (const m of h.matchAll(/<img[^>]*src="assets\/([a-z-]+-cover)\.jpg"[^>]*>/g)) {
      assert.ok(h.includes(`<source srcset="assets/${m[1]}.webp" type="image/webp">${m[0]}`), f + ' ' + m[1] + ' has a WebP source');
      assert.match(m[0], / width="\d+" height="\d+"/, f);
      assert.ok(fs.existsSync(path.join(ROOT, 'assets', m[1] + '.webp')));
    }
  }
});

test('WhatsApp/social previews use a 1200×630 product image that exists', () => {
  for (const f of pages) {
    const m = read(f).match(/<meta property="og:image" content="https:\/\/visutra\.in\/([^"]+)">/);
    if (!m) continue;
    assert.match(m[1], /^assets\/og-[a-z-]+\.jpg$/, f);
    const buf = fs.readFileSync(path.join(ROOT, m[1]));
    let i = 2; while (i < buf.length) { const mk = buf[i + 1], len = buf.readUInt16BE(i + 2); if (mk >= 0xC0 && mk <= 0xC2) { assert.deepEqual([buf.readUInt16BE(i + 7), buf.readUInt16BE(i + 5)], [1200, 630], m[1]); break; } i += 2 + len; }
    assert.match(read(f), /og:image:width" content="1200"/);
  }
});

test('floating WhatsApp button: site.js on every page that has it', () => {
  for (const f of pages) { const h = read(f); if (h.includes('class="float"')) assert.match(h, /<script src="\/site\.js" defer><\/script>/, f); }
  assert.match(read('site.js'), /float-wait/);
});
