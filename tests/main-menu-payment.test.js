// "Payment Entry" is in the main top menu on both sides:
//  Seller (Billing app): GST Billing · Purchase Entry · Payment Entry · Stock
//  Buyer (every Buyer page + shared pages opened from the Buyer menu): Purchase Entry · Payment Entry · Stock
// plus the side drawer and the app's Home screen.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), path = require('path');
const { JSDOM } = require('jsdom');
const R = path.join(__dirname, '..') + path.sep;
const read = rel => fs.readFileSync(R + rel, 'utf8');

function open(rel, query){
  const html = read(rel).replace(/<script[\s\S]*?<\/script>/g, '');
  const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'https://visutra.in/' + rel + (query || '') });
  const w = dom.window;
  w.matchMedia = () => ({ matches: false, addListener(){}, removeListener(){} });
  w.eval(read('billing/assets/user-menu.js'));
  w.vtLoadApprovalBar = () => {};
  const base = rel.includes('/buyer/') ? '../' : '';
  if (w.document.getElementById('userMenuMount')) w.mountUserMenu('userMenuMount', { uid: 'u1', email: 'b@x.in', displayName: 'U' }, { showBillingLink: true, basePath: base });
  return w;
}
const abs = (w, a) => new w.URL(a.getAttribute('href'), w.location.href).pathname;

test('Seller Billing app: Payment Entry button in the top menu, opens the Payment Entry view', () => {
  const html = read('billing/app.html');
  const sw = html.match(/<div class="topbar-switch">([\s\S]*?)<\/div>/)[1];
  const labels = [...sw.matchAll(/>([^<]+)<\/(?:button|a)>/g)].map(m => m[1].trim());
  assert.deepEqual(labels, ['GST Billing', 'Purchase Entry', 'Payment Entry', 'Stock']);
  assert.match(sw, /id="topbarPaymentBtn"[^>]*activateView\('payment-entry'\)/);
  assert.match(html, /id="view-payment-entry"/);
  assert.match(read('billing/assets/billing-app.js'), /topbarPaymentBtn[\s\S]*viewName === 'payment-entry'/);
});

const buyerPages = fs.readdirSync(R + 'billing/buyer').filter(f => f.endsWith('.html') && f !== 'app.html').map(f => ['billing/buyer/' + f, '']);
const shared = [['billing/order-sheet.html', '?side=buyer'], ['billing/expenses.html', '?side=buyer'], ['billing/price-setup.html', '?side=buyer']];
for (const [rel, q] of buyerPages.concat(shared)) {
  if (!/id="userMenuMount"/.test(read(rel))) continue;
  test(`${rel}${q}: Buyer top menu has Purchase Entry · Payment Entry · Stock, no doubles`, () => {
    const w = open(rel, q);
    const box = w.document.querySelector('.vt-buyer-main');
    assert.ok(box, 'menu drawn');
    const items = [...box.querySelectorAll('a')];
    assert.deepEqual(items.map(a => a.textContent), ['Purchase Entry', 'Payment Entry', 'Stock']);
    assert.deepEqual(items.map(a => abs(w, a)), ['/billing/buyer/purchase-entry.html', '/billing/buyer/payment-entry.html', '/billing/buyer/stock.html']);
    const here = items.filter(a => a.classList.contains('primary')).map(a => abs(w, a));
    assert.ok(here.every(p => p === w.location.pathname), 'only the current page highlighted');
    const right = box.parentNode;
    const pay = [...right.querySelectorAll(':scope > a, :scope > .topbar-switch > a')].filter(a => abs(w, a) === '/billing/buyer/payment-entry.html');
    assert.equal(pay.length, 1, 'Payment Entry shown once');
  });
}

test('Seller pages do not get the Buyer menu', () => {
  for (const [rel, q] of [['billing/app.html', ''], ['billing/expenses.html', ''], ['billing/order-sheet.html', '?side=seller']]) {
    assert.equal(open(rel, q).document.querySelector('.vt-buyer-main'), null, rel + q);
  }
});

test('drawer: Seller list has Payment Entry, Buyer list has Payment Entry', () => {
  const js = read('billing/assets/user-menu.js');
  assert.match(js, /app\.html\?view=purchases[^\n]*\n[^\n]*app\.html\?view=payment-entry[^\n]*>Payment Entry</);
  assert.match(js, /view: 'payment-entry', href: 'buyer\/payment-entry\.html', label: 'Payment Entry'/);
});

test('app Home screen: Payment entry tiles for Sell and Buy', () => {
  const h = read('billing/app-home.html');
  assert.match(h, /href="app\.html#payment-entry"/);
  assert.match(h, /href="buyer\/payment-entry\.html"/);
});
