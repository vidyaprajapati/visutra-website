// Business Dashboard first + Business Profile on both sides.
//  Seller: app.html opens on the Dashboard (tiles, graphs, top lists, recent activity); Business Profile is under "Profile".
//  Buyer: buyer/dashboard.html starts with the business header + summary; buyer/profile.html edits the shared business details.
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const { seed, read, reset, pool } = require('./lib/fakesb');
const { loadPage, sleep, closeAll, A, B } = require('./lib/sbload');
const VBD = require('../billing/assets/biz-dashboard.js');
global.VBD = VBD;
global.VPT = require('../billing/assets/profit-tools.js');
global.EXP = require('../billing/assets/expenses-tools.js');
const { sellerDashNumbers, sdOverdueCustomers } = require('../billing/assets/seller-dashboard.js');
const { buyerDashNumbers } = require('../billing/assets/buyer-dashboard.js');
after(async () => { closeAll(); await pool.end(); });

const pad = n => String(n).padStart(2, '0');
const iso = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const now = new Date();
const TODAY = iso(now);
const LAST_MONTH = iso(new Date(now.getFullYear(), now.getMonth() - 1, 5));
const OLD = iso(new Date(now.getFullYear(), now.getMonth() - 3, 2));      // 3 months ago: outside "this month" / "last month"
const tile = (pg, key) => { const t = pg.w.document.querySelector(`[data-tile="${key}"]`); return t ? t.querySelector('b').textContent.trim() : null; };
const tileNote = (pg, key) => pg.w.document.querySelector(`[data-tile="${key}"] small`).textContent.trim();
const visible = (pg, id) => !pg.$(id).classList.contains('hidden');

test('unit: periods (incl. January and financial year), profit % on cost, totals by month, top lists', () => {
  assert.deepEqual(VBD.periodRange('month', new Date(2026, 1, 14)), { key: 'month', from: '2026-02-01', to: '2026-02-28', label: 'This month' });
  assert.deepEqual([VBD.periodRange('last-month', new Date(2026, 0, 10)).from, VBD.periodRange('last-month', new Date(2026, 0, 10)).to], ['2025-12-01', '2025-12-31']);
  assert.deepEqual([VBD.periodRange('3m', new Date(2026, 1, 3)).from, VBD.periodRange('3m', new Date(2026, 1, 3)).to], ['2025-12-01', '2026-02-28']);
  assert.deepEqual([VBD.periodRange('fy', new Date(2026, 1, 3)).from, VBD.periodRange('fy', new Date(2026, 1, 3)).to], ['2025-04-01', '2026-03-31'], 'Feb belongs to the FY that started last April');
  assert.deepEqual([VBD.periodRange('fy', new Date(2026, 3, 1)).from, VBD.periodRange('fy', new Date(2026, 3, 1)).to], ['2026-04-01', '2027-03-31']);
  assert.equal(VBD.periodRange('nonsense', new Date(2026, 4, 9)).key, 'month');
  assert.equal(VBD.profitPct(50, 100), 50, '₹100 cost + ₹50 profit = 50%');
  assert.equal(VBD.profitPct(50, 0), null, 'no cost → no % (never a made-up number)');
  assert.deepEqual(VBD.lastMonths(3, new Date(2026, 0, 20)), ['2025-11', '2025-12', '2026-01']);
  assert.deepEqual(VBD.byMonth([{ date: '2026-01-05', v: 10 }, { date: '2026-01-25', v: 5 }, { date: '2025-12-01', v: 7 }, { date: '2024-01-01', v: 99 }], x => x.v, ['2025-12', '2026-01']), [7, 15]);
  assert.deepEqual(VBD.top([{ k: 'A', v: 5 }, { k: 'B', v: 9 }, { k: 'A', v: 6 }, { k: '', v: 100 }], x => x.k, x => x.v, 5), [{ label: 'A', value: 11 }, { label: 'B', value: 9 }]);
  assert.equal(VBD.inr(123456.5), '₹1,23,456.5');
  assert.ok(!VBD.headerHtml({ businessName: '<b>x</b>' }, {}).includes('<b>x</b>'), 'business name is escaped');
});

test('unit: seller numbers — period totals, dues all time, profit on cost, stock alerts, overdue customers', () => {
  const d = {
    invoices: [
      { id: 'i1', date: '2026-05-10', grandTotal: 1050, customerId: 'c1', customer: { name: 'Raj' }, items: [{ productId: 'p1', name: 'Cover', qty: 10, taxable: 1000 }] },
      { id: 'i2', date: '2026-04-02', grandTotal: 500, customerId: 'c1', customer: { name: 'Raj' }, items: [] }],
    purchases: [{ id: 'u1', date: '2026-05-01', grandTotal: 840, supplierId: 's1', items: [{ linkedProductId: 'p1', qty: 10, taxable: 800 }] }],
    ecom: [], expenses: [{ date: '2026-05-03', amount: 100, side: 'seller' }, { date: '2026-05-03', amount: 999, side: 'buyer' }]
  };
  const ctx = { receipts: [{ date: '2026-05-11', amount: 300, customerId: 'c1' }], payments: [{ date: '2026-05-12', amount: 200, supplierId: 's1' }],
    products: [{ id: 'p1', name: 'Cover', stock: 0, active: true }, { id: 'p2', name: 'Top', stock: 3, reorderLevel: 5 }, { id: 'p3', name: 'Mat', stock: 30, reorderLevel: 5 }] };
  const N = sellerDashNumbers(d, ctx, 'month', new Date(2026, 4, 20));
  assert.deepEqual([N.sales, N.salesCount, N.purchased, N.received, N.paid, N.expenses], [1050, 1, 840, 300, 200, 100]);
  assert.deepEqual([N.profit, N.cost, N.profitPct], [200, 800, 25], 'sale 1000 ex-GST − cost 10 × 80 = 200 profit = 25% on cost');
  assert.deepEqual([N.toReceive, N.toPay], [1250, 640], 'dues are all time, not just this month');
  assert.deepEqual([N.out.map(p => p.name), N.low.map(p => p.name)], [['Cover'], ['Top']]);
  const owing = sdOverdueCustomers(d.invoices, ctx.receipts, [{ id: 'c1', name: 'Raj' }], 30, new Date(2026, 6, 1));
  assert.deepEqual(owing.map(c => [c.name, c.balance]), [['Raj', 1250]], 'no payment since 11 May → overdue on 1 July');
  assert.equal(sdOverdueCustomers(d.invoices, ctx.receipts, [{ id: 'c1', name: 'Raj' }], 30, new Date(2026, 4, 20)).length, 0);
});

test('unit: buyer numbers — payments waiting for the seller are not counted', () => {
  const N = buyerDashNumbers({
    purchases: [{ date: '2026-05-02', grandTotal: 1000 }, { date: '2026-03-02', grandTotal: 400 }],
    payments: [{ date: '2026-05-04', amount: 300 }], waitingPayments: [{ date: '2026-05-05', amount: 50 }],
    mappings: [{ productName: 'A', stock: 0 }, { productName: 'B', stock: 2, reorderLevel: 4 }],
    orders: [{ status: 'PENDING' }, { status: 'ACCEPTED' }], expenses: [{ date: '2026-05-09', amount: 70, side: 'buyer' }]
  }, 'month', new Date(2026, 4, 20));
  assert.deepEqual([N.purchased, N.purchaseCount, N.paid, N.waiting, N.toPay, N.expenses, N.pendingOrders, N.out.length, N.low.length], [1000, 1, 300, 50, 1100, 70, 1, 1, 1]);
});

const U = 'users/' + A.uid;
async function sellerWorld(){
  await reset();
  await seed(U, { businessName: 'VISUTRA', legalName: 'Visu Trader', gstin: '09BVHPP4321G1ZJ', address: 'Muradnagar', stateCode: '09', state: 'Uttar Pradesh', phone: '9999999999',
    fullName: 'Vidya', username: 'visu', mobileNumber: '8888888888', profileComplete: true, roles: { seller: true } });
  await seed(U + '/products/prod0001', { name: 'Washing Machine Cover', unit: 'PCS', price: 150, gstRate: 5, stock: 0, reorderLevel: 5, active: true });
  await seed(U + '/products/prod0002', { name: 'Fridge Top', unit: 'PCS', price: 100, gstRate: 12, stock: 40, reorderLevel: 5, active: true });
  await seed(U + '/customers/cust0001', { name: 'Raj Traders', stateCode: '09' });
  await seed(U + '/suppliers/supp0001', { name: 'Kapda Mill' });
  await seed(U + '/purchases/pur00001', { supplierId: 'supp0001', supplierName: 'Kapda Mill', date: TODAY, grandTotal: 1050, items: [{ linkedProductId: 'prod0001', name: 'Cloth', qty: 10, rate: 100, taxable: 1000 }] });
  await seed(U + '/invoices/inv00001', { invoiceNo: 'INV-1', date: TODAY, customerId: 'cust0001', customer: { name: 'Raj Traders', stateCode: '09' }, grandTotal: 1575,
    items: [{ productId: 'prod0001', name: 'Washing Machine Cover', qty: 10, taxable: 1500 }], createdAt: now.toISOString() });
  await seed(U + '/invoices/inv00002', { invoiceNo: 'INV-0', date: LAST_MONTH, customerId: 'cust0001', customer: { name: 'Raj Traders' }, grandTotal: 500, items: [] });
  await seed(U + '/invoices/inv00003', { invoiceNo: 'INV-X', date: TODAY, customerId: 'cust0001', customer: { name: 'Raj Traders' }, grandTotal: 99999, items: [], deleted: true });
  await seed(U + '/receipts/rec00001', { customerId: 'cust0001', date: TODAY, amount: 1000, mode: 'UPI' });
  await seed(U + '/payments/pay00001', { supplierId: 'supp0001', date: TODAY, amount: 400, mode: 'Cash' });
  await seed(U + '/businessExpenses/exp00001', { date: TODAY, month: TODAY.slice(0, 7), category: 'Packing material', amount: 120, gst: 0, claimGst: true, side: 'seller' });
}
const sellerOpts = { before: w => { w.confirm = () => true; w.emailjs = { init(){}, send: async () => ({}) }; w.pdfjsLib = { GlobalWorkerOptions: {}, getDocument: () => ({ promise: Promise.resolve({ numPages: 0 }) }) }; } };

test('Seller: app.html opens on the Business Dashboard with the right numbers', async () => {
  await sellerWorld();
  const pg = loadPage('billing/app.html', A, sellerOpts);
  await sleep(3200);
  assert.ok(visible(pg, 'view-dashboard'), 'Dashboard is the first page');
  assert.ok(!visible(pg, 'view-profile'), 'Business Profile is not the first page any more');
  assert.equal(pg.w.location.hash, '#dashboard');
  assert.equal(pg.$('topbarTitle').textContent, 'Dashboard');
  const first = pg.w.document.querySelector('.sidebar a.nav-link');
  assert.deepEqual([first.textContent, first.classList.contains('active')], ['Dashboard', true]);
  const head = pg.$('sdBody').querySelector('.vbd-head').textContent;
  assert.match(head, /VISUTRA/); assert.match(head, /09BVHPP4321G1ZJ/);
  assert.equal(tile(pg, 'sales'), '₹1,575', 'this month only, deleted invoice left out');
  assert.equal(tileNote(pg, 'sales'), '1 invoice');
  assert.equal(tile(pg, 'purchases'), '₹1,050');
  assert.equal(tile(pg, 'received'), '₹1,000');
  assert.equal(tile(pg, 'paid'), '₹400');
  assert.equal(tile(pg, 'profit'), '₹500', 'sale 1500 ex-GST − 10 × cost 100');
  assert.match(tileNote(pg, 'profit'), /^50% on cost/, '₹500 profit on ₹1,000 cost = 50%');
  assert.equal(tile(pg, 'expenses'), '₹120');
  assert.equal(tile(pg, 'receive'), '₹1,075', '1575 + 500 − 1000 (all time)');
  assert.equal(tile(pg, 'pay'), '₹650');
  assert.equal(tile(pg, 'stock'), '1'); assert.equal(tileNote(pg, 'stock'), '1 out · 0 low');
  assert.match(pg.$('sdAlerts').textContent, /Out of stock: Washing Machine Cover/);
  assert.ok(pg.$('sdChart1').querySelector('svg'), '12-month graph drawn');
  assert.match(pg.$('sdBody').textContent, /Top customers[\s\S]*Raj Traders/);
  assert.match(pg.$('sdBody').textContent, /Recent activity[\s\S]*INV-1/);

  // period switch → last month
  pg.w.sdSetPeriod('last-month');
  assert.equal(tile(pg, 'sales'), '₹500');
  assert.equal(tile(pg, 'receive'), '₹1,075', 'dues do not change with the period');
  pg.w.sdSetPeriod('month');

  // tiles open their section
  pg.w.eval(pg.w.document.querySelector('[data-tile="stock"]').getAttribute('onclick').replace('return false;', ''));   // the tile's own click action
  assert.ok(visible(pg, 'view-stock'));
  assert.equal(pg.w.location.hash, '#stock');
});

test('Seller: a deep link still opens its own section; Business Profile sits under "Profile" with login details', async () => {
  await sellerWorld();
  let pg = loadPage('billing/app.html', A, Object.assign({ query: '#stock' }, sellerOpts));
  await sleep(2600);
  assert.ok(visible(pg, 'view-stock')); assert.ok(!visible(pg, 'view-dashboard'));
  pg = loadPage('billing/app.html', A, Object.assign({ query: '?view=purchases' }, sellerOpts));
  await sleep(2600);
  assert.ok(visible(pg, 'view-purchases'));
  pg = loadPage('billing/app.html', A, Object.assign({ query: '#no-such-page' }, sellerOpts));
  await sleep(2600);
  assert.ok(visible(pg, 'view-dashboard'), 'an unknown section falls back to the Dashboard, never a blank page');

  const items = [...pg.w.document.querySelector('.sidebar').children].map(el => el.textContent.trim());
  const i = items.indexOf('Profile');
  assert.ok(i > items.indexOf('GSTR-1 Filing (Sales & Purchases)'), 'Profile group at the bottom');
  assert.deepEqual(items.slice(i, i + 3), ['Profile', 'Business Profile', 'Recycle Bin']);
  pg.w.activateView('profile');
  assert.ok(visible(pg, 'view-profile'));
  assert.equal(pg.$('bizName').value, 'VISUTRA');
  assert.deepEqual(['accViewName', 'accViewUsername', 'accViewEmail', 'accViewMobile'].map(id => pg.$(id).value), ['Vidya', 'visu', A.email, '8888888888']);
  assert.match(pg.$('profileSharedNote').textContent, /shared by your Seller and Buyer/);
  assert.doesNotMatch(pg.$('view-profile').textContent, /Go to GST Billing/, 'the old intro cards moved to the Dashboard buttons');
});

const BU = 'users/' + B.uid;
async function buyerWorld(){
  await reset();
  await seed(BU, { businessName: 'Shop', fullName: 'Buyer Person', username: 'shopper', mobileNumber: '7777777777', stateCode: '09', profileComplete: true, roles: { buyer: true }, someOtherSetting: 'keep me' });
  await seed(BU + '/buyerSuppliers/bsup0001', { name: 'VISUTRA', sellerUid: A.uid });
  await seed(BU + '/buyerPurchases/bpur0001', { supplierId: 'bsup0001', supplierName: 'VISUTRA', date: TODAY, grandTotal: 2000, items: [] });
  await seed(BU + '/buyerPurchases/bpur0002', { supplierId: 'bsup0001', supplierName: 'VISUTRA', date: OLD, grandTotal: 500, items: [] });
  await seed(BU + '/buyerPayments/bpay0001', { supplierId: 'bsup0001', date: TODAY, amount: 700 });
  await seed(BU + '/buyerPayments/bpay0002', { supplierId: 'bsup0001', date: TODAY, amount: 100, status: 'PENDING_SELLER_CONFIRMATION' });
  await seed(BU + '/buyerSkuMappings/map00001', { productName: 'Cover', stock: 2, reorderLevel: 5, status: 'ACTIVE' });
}

test('Buyer: the dashboard starts with the business header and summary; the old cards stay', async () => {
  await buyerWorld();
  const pg = loadPage('billing/buyer/dashboard.html', B);
  await sleep(2600);
  const top = pg.$('bdTop').textContent;
  assert.match(top, /Shop/); assert.match(top, /Buyer/); assert.match(top, /Complete your business profile/, 'no GSTIN / address yet → asked to complete');
  assert.equal(pg.$('bdTop').querySelector('.vbd-edit').getAttribute('href'), 'profile.html');
  assert.equal(tile(pg, 'purchases'), '₹2,000');
  assert.equal(tile(pg, 'paid'), '₹700'); assert.match(tileNote(pg, 'paid'), /₹100 waiting for seller OK/);
  assert.equal(tile(pg, 'pay'), '₹1,800', '2000 + 500 − 700');
  assert.equal(tile(pg, 'stock'), '1');
  assert.ok(pg.$('bdChart').querySelector('svg'));
  assert.match(pg.$('bdBody').textContent, /Top sellers[\s\S]*VISUTRA/);
  assert.equal(pg.$('sTotalDues').textContent, '₹1,800.00', 'the existing Overview still works');
  // order on the page: header → summary → Overview → Dues
  const html = pg.w.document.querySelector('.main').innerHTML;
  assert.ok(html.indexOf('id="bdTop"') < html.indexOf('id="bdBody"') && html.indexOf('id="bdBody"') < html.indexOf('Overview') && html.indexOf('Overview') < html.indexOf('id="duesCard"'));
  // no way into the Seller section from the new parts
  assert.ok(![...pg.$('bdTop').querySelectorAll('a'), ...pg.$('bdBody').querySelectorAll('a')].some(a => /app\.html|seller\//.test(a.getAttribute('href') || '')));
});

test('Buyer: Business Profile page saves the shared details without touching anything else', async () => {
  await buyerWorld();
  const pg = loadPage('billing/buyer/profile.html', B, { before: w => { w.confirm = () => true; } });
  await sleep(1800);
  assert.equal(pg.$('bpName').value, 'Shop');
  assert.deepEqual(['bpAccName', 'bpAccUsername', 'bpAccEmail', 'bpAccMobile'].map(id => pg.$(id).value), ['Buyer Person', 'shopper', B.email, '7777777777']);

  pg.$('bpGstin').value = '09ABC';
  await pg.w.saveBuyerProfile(); await sleep(300);
  assert.match(pg.$('bpMsg').textContent, /15 characters/);
  assert.equal((await read(BU)).gstin, undefined, 'a wrong GSTIN is not saved');

  pg.$('bpLegalName').value = 'Shop Pvt Ltd'; pg.$('bpName').value = 'Shop Mart';
  pg.$('bpGstin').value = '09AAACR5055K1Z5'; pg.$('bpState').value = ''; pg.w.bpGstinHint();
  assert.equal(pg.$('bpState').value, '09', 'state filled from the GSTIN');
  pg.$('bpAddress').value = 'Ghaziabad'; pg.$('bpPhone').value = '9000000000';
  await pg.w.saveBuyerProfile(); await sleep(500);
  assert.equal(pg.$('bpMsg').textContent, 'Saved.');
  const doc = await read(BU);
  assert.deepEqual([doc.legalName, doc.businessName, doc.gstin, doc.address, doc.stateCode, doc.state, doc.phone], ['Shop Pvt Ltd', 'Shop Mart', '09AAACR5055K1Z5', 'Ghaziabad', '09', 'Uttar Pradesh', '9000000000']);
  assert.deepEqual([doc.fullName, doc.username, doc.someOtherSetting, doc.roles.buyer, doc.profileComplete], ['Buyer Person', 'shopper', 'keep me', true, true], 'nothing else on the account changed');
  assert.match(pg.$('bpHeader').textContent, /Shop Mart/);
  assert.doesNotMatch(pg.$('bpHeader').textContent, /Complete your business profile/);
});

// menus: open a page with only the shared menu script running (the page tests above stub the menus out)
const fs = require('fs'), path = require('path');
const { JSDOM } = require('jsdom');
const ROOT = path.join(__dirname, '..') + path.sep;
function menuPage(rel, base, activeBuyer){
  const html = fs.readFileSync(ROOT + rel, 'utf8').replace(/<script[\s\S]*?<\/script>/g, '');
  const w = new JSDOM(html, { runScripts: 'outside-only', url: 'https://visutra.in/' + rel }).window;
  w.matchMedia = () => ({ matches: false, addListener(){}, removeListener(){} });
  w.eval(fs.readFileSync(ROOT + 'billing/assets/user-menu.js', 'utf8'));
  w.vtLoadApprovalBar = () => {};
  if (activeBuyer) w.renderBuyerSidebar(activeBuyer, base);
  w.mountUserMenu('userMenuMount', { uid: 'u1', email: 'u@x.in', displayName: 'U' }, { showBillingLink: true, basePath: base });
  return w;
}
test('menus: Buyer sidebar ends with a "Profile" group; account menu links each side to its own Business Profile', () => {
  const b = menuPage('billing/buyer/profile.html', '../', 'buyer-profile');
  const side = [...b.document.querySelectorAll('#buyerSidebarMount > *')].map(el => el.textContent.trim());
  assert.deepEqual(side.slice(-2), ['Profile', 'Business Profile']);
  assert.equal(b.document.querySelector('#buyerSidebarMount a.active').textContent, 'Business Profile');
  assert.equal(b.document.querySelector('#buyerSidebarMount .sidebar-section-label').textContent, 'Profile');
  const bLinks = [...b.document.querySelectorAll('#vtUserMenuDropdown a')].map(a => [a.textContent, a.getAttribute('href')]);
  assert.ok(bLinks.some(([t, h]) => t === 'Business Profile' && h === '../buyer/profile.html'));
  assert.ok(!bLinks.some(([, h]) => /app\.html/.test(h)), 'Buyer menu never links into the Seller section');
  const s = menuPage('billing/expenses.html', '');
  const sLinks = [...s.document.querySelectorAll('#vtUserMenuDropdown a')].map(a => [a.textContent, a.getAttribute('href')]);
  assert.ok(sLinks.some(([t, h]) => t === 'Business Profile' && h === 'app.html#profile'));
  // the drawer: no section headings turned into broken links
  assert.ok(![...b.document.querySelectorAll('a')].some(a => /undefined/.test(a.getAttribute('href') || '')));
});
