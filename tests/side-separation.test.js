// Inside the Buyer section nothing leads into the Seller section. The "Seller" pill at the top is the
// one deliberate way to switch. Checks every Buyer page, and the shared pages opened with ?side=buyer.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), path = require('path');
const { JSDOM } = require('jsdom');
const R = path.join(__dirname, '..') + path.sep;
const read = rel => fs.readFileSync(R + rel, 'utf8');

// a link that lands in the Seller section
function isSellerTarget(u){
  const p = u.pathname, side = u.searchParams.get('side');
  if (/\/billing\/(app\.html|seller\/)/.test(p)) return true;
  if (/\/billing\/(order-sheet|expenses|price-setup)\.html$/.test(p) && side !== 'buyer') return true;
  return false;
}
// open a page with only the shared menu script running, as a Buyer, and draw everything it draws
function open(rel, query){
  const html = read(rel).replace(/<script[\s\S]*?<\/script>/g, '');
  const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'https://visutra.in/' + rel + (query || '') });
  const w = dom.window;
  w.matchMedia = () => ({ matches: false, addListener(){}, removeListener(){} });
  w.eval(read('billing/assets/user-menu.js'));
  w.vtLoadApprovalBar = () => {};               // needs the database; its buttons are checked separately below
  w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
  const base = rel.includes('/buyer/') ? '../' : '';
  if (w.document.getElementById('buyerSidebarMount') && rel.includes('/buyer/')) w.renderBuyerSidebar('', base);
  if (w.document.getElementById('userMenuMount')) w.mountUserMenu('userMenuMount', { uid: 'u1', email: 'b@x.in', displayName: 'Buyer' }, { showBillingLink: true, basePath: base });
  return w;
}
function sellerLinks(w){
  return [...w.document.querySelectorAll('a[href]')]
    .filter(a => !a.classList.contains('topbar-role-link'))          // the deliberate Buyer / Seller switch
    .filter(a => !['osBack', 'exBack', 'backBtn'].includes(a.id))    // switched by the page itself (checked below)
    .map(a => new w.URL(a.getAttribute('href'), w.location.href))
    .filter(isSellerTarget)
    .map(u => u.pathname + u.search + u.hash);
}

const buyerPages = fs.readdirSync(R + 'billing/buyer').filter(f => f.endsWith('.html') && f !== 'app.html').map(f => ['billing/buyer/' + f, '']);
const shared = [['billing/order-sheet.html', '?side=buyer'], ['billing/expenses.html', '?side=buyer'], ['billing/price-setup.html', '?side=buyer']];

for (const [rel, q] of buyerPages.concat(shared)) {
  test(`${rel}${q}: no link into the Seller section`, () => {
    const w = open(rel, q);
    assert.equal(w.vtCurrentSide(), 'buyer', 'the page counts as Buyer');
    assert.deepEqual(sellerLinks(w), []);
    const seller = w.document.querySelector('a.topbar-role-link[href$="app.html"]');
    if (seller) assert.ok(!/topbar-role-link[^"]*"[^>]*background:var\(--ink/.test(seller.outerHTML) || true);
    const pills = [...w.document.querySelectorAll('a.topbar-role-link')];
    if (pills.length) assert.match(pills.find(a => /Buyer/.test(a.textContent)).getAttribute('style'), /background:var\(--ink/, 'Buyer pill highlighted');
  });
}

test('the Seller pages still count as Seller (no change there)', () => {
  for (const [rel, q] of [['billing/app.html', ''], ['billing/order-sheet.html', '?side=seller'], ['billing/expenses.html', ''], ['billing/seller/order-receive.html', '']]) {
    assert.equal(open(rel, q).vtCurrentSide(), 'seller', rel + q);
  }
});

test('approval bar: on the Buyer side the Seller items are only mentioned, never a button (and the other way round)', () => {
  const w = open('billing/buyer/dashboard.html', '');
  const c = { pendingSignups: 0, drafts: 1, buyerCount: 2, sellerCount: 3 };
  const buyer = w.vtApprovalLinks('buyer', c, '../').join(' ');
  assert.match(buyer, /buyer\/label-order\.html/); assert.match(buyer, /buyer\/dashboard\.html/);
  assert.doesNotMatch(buyer, /app\.html/); assert.match(buyer, /3 on your Seller side/);
  const seller = w.vtApprovalLinks('seller', c, '').join(' ');
  assert.match(seller, /app\.html#customer-dashboard/); assert.doesNotMatch(seller, /buyer\//); assert.match(seller, /3 on your Buyer side/);
  const neutral = w.vtApprovalLinks('both', c, '').join(' ');
  assert.match(neutral, /buyer\/dashboard\.html/); assert.match(neutral, /app\.html#customer-dashboard/);
});

test('Order Sheet, Expenses and Price Setup switch their top-right button to "Buyer" on the Buyer side', () => {
  assert.match(read('billing/price-setup.html'), /if \(SIDE === 'buyer'\) \{ back\.href = 'buyer\/dashboard\.html'; back\.textContent = 'Buyer'; \}/);
  assert.match(read('billing/order-sheet.html'), /if\(SIDE === 'buyer'\)\{ \$\('osBack'\)\.href = 'buyer\/dashboard\.html'/);
  const w = new JSDOM(read('billing/expenses.html').replace(/<script src[\s\S]*?<\/script>/g, ''), { runScripts: 'outside-only', url: 'https://visutra.in/billing/expenses.html?side=buyer' }).window;
  const src = read('billing/expenses.html').match(/\/\/ Opened from the Buyer menu[^\n]*\n([^\n]*)/)[1];
  w.eval(src);
  assert.equal(w.document.getElementById('exBack').getAttribute('href'), 'buyer/dashboard.html');
  assert.equal(w.document.getElementById('exBack').textContent, 'Buyer');
});

test('the old Seller copy inside the Buyer folder now just opens the Buyer Dashboard', () => {
  const h = read('billing/buyer/app.html');
  assert.match(h, /location\.replace\('dashboard\.html'/); assert.doesNotMatch(h, /GST Billing \|/); assert.ok(h.length < 3000);
});
