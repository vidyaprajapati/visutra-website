// The left menu is on every Seller / Buyer page — also the ones that open outside the Billing app —
// so any other section is one click away. Static check: no database needed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), path = require('path');
const { JSDOM } = require('jsdom');
const R = path.join(__dirname, '..') + path.sep;
const read = rel => fs.readFileSync(R + rel, 'utf8');

// open a page's HTML with only the shared menu script running (no login / database)
function open(rel, query = ''){
  const html = read(rel).replace(/<script[\s\S]*?<\/script>/g, '');
  const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'https://visutra.in/' + rel + query });
  const w = dom.window;
  w.matchMedia = () => ({ matches: false, addListener(){}, removeListener(){} });
  w.eval(read('billing/assets/user-menu.js'));
  w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
  return w;
}
const links = w => [...w.document.querySelectorAll('.sidebar a.nav-link')].map(a => ({ text: a.textContent.trim(), href: a.getAttribute('href'), active: a.classList.contains('active') }));

test('the shared Seller menu is the same as the menu inside the Billing app (items, order, headings)', () => {
  const app = new JSDOM(read('billing/app.html')).window.document;
  const appItems = [...app.querySelector('.sidebar').children].map(el =>
    el.classList.contains('sidebar-divider') ? '—' : el.classList.contains('sidebar-section-label') ? '# ' + el.textContent.trim()
      : el.textContent.trim() + ' → ' + (el.getAttribute('href').startsWith('#') ? 'app.html' + el.getAttribute('href') : el.getAttribute('href')));
  const w = open('billing/seller/order-receive.html');
  const ours = [...w.document.querySelector('.sidebar').children].map(el =>
    el.classList.contains('sidebar-divider') ? '—' : el.classList.contains('sidebar-section-label') ? '# ' + el.textContent.trim()
      : el.textContent.trim() + ' → ' + el.getAttribute('href').replace(/^\.\.\//, ''));
  assert.deepEqual(ours, appItems);
});

for (const [rel, query, side, active] of [
  ['billing/seller/order-receive.html', '', 'seller', 'Order Receive'],
  ['billing/order-sheet.html', '?side=seller', 'seller', 'Order Sheet (PDF with photos)'],
  ['billing/order-sheet.html', '?side=buyer', 'buyer', 'Order Sheet (PDF with photos)'],
  ['billing/expenses.html', '?side=seller', 'seller', 'Business Expenses'],
  ['billing/expenses.html', '?side=buyer', 'buyer', 'Business Expenses']
]) {
  test(`${rel}${query}: the ${side} menu is shown, with this page highlighted`, () => {
    const w = open(rel, query);
    const L = links(w);
    assert.ok(L.length > 8, 'menu has its links');
    assert.deepEqual(L.filter(l => l.active).map(l => l.text), [active]);
    const shell = w.document.querySelector('.shell');
    assert.notEqual(shell.style.display, 'block', 'two-column layout (menu + page)');
    assert.equal(shell.firstElementChild.classList.contains('sidebar'), true);
    if (side === 'seller') assert.ok(L.some(l => /app\.html#invoices$/.test(l.href)), 'Billing sections reachable');
    else assert.ok(L.some(l => /buyer\/dashboard\.html$/.test(l.href)), 'Buyer pages reachable');
    // links resolve to real files
    const dir = path.dirname(R + rel);
    for (const l of L) assert.ok(fs.existsSync(path.resolve(dir, l.href.split(/[?#]/)[0])), 'link works: ' + l.href);
  });
}

test('Price Setup keeps the Seller menu on the Seller side (it used to remove it)', () => {
  const src = read('billing/price-setup.html');
  assert.match(src, /renderSellerSidebar\('price-setup', '', \$\('buyerSidebarMount'\)\)/);
  assert.doesNotMatch(src, /\$\('buyerSidebarMount'\)\.remove\(\)/);
});

test('every page linked from either menu shows a menu itself', () => {
  const um = read('billing/assets/user-menu.js');
  const hrefs = [...um.matchAll(/href: '([^']+)'/g)].map(m => m[1]).filter(h => !/^(tools|billing)\//.test(h));   // the Free tools strip links from the site root
  const pages = [...new Set(hrefs.map(h => h.split(/[?#]/)[0]))];
  for (const p of pages) {
    const src = read('billing/' + p);
    assert.ok(/class="sidebar"|data-side-menu=|buyerSidebarMount|sellerSidebarMount/.test(src), p + ' has a menu');
  }
});
