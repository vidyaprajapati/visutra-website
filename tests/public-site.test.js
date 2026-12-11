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
