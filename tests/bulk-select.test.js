// Select rows + "Select all" + bulk buttons (billing/assets/bulk-select.js), on real pages and real data rules.
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const { seed, read, list, reset, pool } = require('./lib/fakesb');
const { loadPage, sleep, closeAll, A, B } = require('./lib/sbload');
after(async () => { closeAll(); await pool.end(); });
const SA = 'users/' + A.uid, SB = 'users/' + B.uid;

async function world(){
  await reset();
  await seed(SA, { businessName: 'VISUTRA', gstin: '09BVHPP4321G1ZJ', stateCode: '09', profileComplete: true, roles: { seller: true } });
  await seed(SB, { businessName: 'Shop', fullName: 'Buyer', profileComplete: true, roles: { buyer: true } });
  await seed(`sellerLinks/${A.uid}_${B.uid}`, { sellerUid: A.uid, buyerUid: B.uid, status: 'ACTIVE' });
  await seed(SA + '/customers/c1', { name: 'Shop', linkedBuyerUid: B.uid, linkStatus: 'ACTIVE' });
  await seed(SA + '/products/p1', { name: 'WM Cover', stock: 8 });
  await seed(SB + '/buyerSuppliers/s1', { name: 'VISUTRA', sellerUid: A.uid });
}
// tick a row's checkbox the way a click does
function tick(page, box, on = true){ box.checked = on; box.dispatchEvent(new page.w.Event('change', { bubbles: true })); }
const barOf = (page, tbodyId) => { const t = page.$(tbodyId); const tbl = t.closest('table'); let el = tbl; while(el && !(el.previousElementSibling && el.previousElementSibling.classList.contains('vtb-bar'))) el = el.parentElement; return el.previousElementSibling; };
const rowBoxes = (page, id) => [...page.$(id).querySelectorAll('input.vtb-box')];
// count the "Are you sure?" and "type a reason" dialogs the page shows
function countDialogs(page, promptAnswer = 'duplicate entry'){
  const c = { confirm: 0, prompt: 0, alert: [] };
  page.w.confirm = () => { c.confirm++; return true; };
  page.w.prompt = () => { c.prompt++; return promptAnswer; };
  page.w.alert = m => { c.alert.push(String(m)); };
  return c;
}

test('Payment Confirmations: Select all → "Approve selected" approves every one with ONE confirmation', async () => {
  await world();
  const pay = loadPage('billing/buyer/payment-entry.html', B); await sleep(1500);
  for(const amt of [30000, 25000, 40000, 11000]){
    pay.$('payEntrySupplier').value = 's1'; pay.$('payEntryAmount').value = String(amt); pay.$('payEntryDate').value = '2026-09-10';
    await pay.w.eval('savePaymentEntry()'); await sleep(250);
  }
  const seller = loadPage('billing/app.html', A); await sleep(1800);
  await seller.w.eval('loadPaymentConfirmations()'); await sleep(300);
  const bar = barOf(seller, 'paymentConfirmTable');
  assert.ok(bar && !bar.hidden, 'the select bar shows above the list');
  assert.equal(rowBoxes(seller, 'paymentConfirmTable').length, 4, 'a checkbox on every row');
  assert.ok(seller.$('paymentConfirmTable').closest('table').tHead.querySelector('input.vtb-allbox'), 'select-all box in the header too');
  const dlg = countDialogs(seller);
  tick(seller, bar.querySelector('.vtb-allbox'));
  assert.match(bar.textContent, /4 selected/);
  const approve = bar.querySelector('[data-vtb="approve"]');
  assert.match(approve.textContent, /Approve selected \(4\)/); assert.equal(approve.disabled, false);
  approve.click(); await sleep(2500);
  assert.equal(dlg.confirm, 1, 'asked once, not once per payment');
  const receipts = (await list(SA + '/receipts/')).map(r => r.data);
  assert.deepEqual(receipts.map(r => r.amount).sort((a, b) => a - b), [11000, 25000, 30000, 40000], 'all 4 became receipts');
  assert.ok((await list('paymentConfirmations/')).every(r => r.data.status !== 'PENDING'), 'none left waiting');
  assert.match(bar.querySelector('.vtb-msg').textContent, /4 of 4 approved/);
});

test('Reject only the ticked ones; the others stay waiting', async () => {
  await world();
  const pay = loadPage('billing/buyer/payment-entry.html', B); await sleep(1500);
  for(const amt of [500, 600, 700]){
    pay.$('payEntrySupplier').value = 's1'; pay.$('payEntryAmount').value = String(amt); pay.$('payEntryDate').value = '2026-09-11';
    await pay.w.eval('savePaymentEntry()'); await sleep(250);
  }
  const seller = loadPage('billing/app.html', A); await sleep(1800);
  await seller.w.eval('loadPaymentConfirmations()'); await sleep(300);
  countDialogs(seller);
  const boxes = rowBoxes(seller, 'paymentConfirmTable');
  const rowAmt = b => b.closest('tr').textContent;
  boxes.filter(b => /500|700/.test(rowAmt(b))).forEach(b => tick(seller, b));
  const bar = barOf(seller, 'paymentConfirmTable');
  assert.match(bar.textContent, /2 selected/);
  bar.querySelector('[data-vtb="reject"]').click(); await sleep(2000);
  const st = Object.fromEntries((await list('paymentConfirmations/')).map(r => [r.data.amount, r.data.status]));
  assert.equal(st[500], 'REJECTED'); assert.equal(st[700], 'REJECTED'); assert.equal(st[600], 'PENDING', 'not ticked → untouched');
  assert.equal((await list(SA + '/receipts/')).length, 0);
});

test('Invoice History: bulk delete asks the reason ONCE for linked invoices, and skips rows that cannot be deleted', async () => {
  await world();
  await seed(SA + '/invoices/i1', { createdAt: { __ts: '2026-09-02T10:00:00.000Z' }, invoiceNo: 'VT/001', date: '2026-09-02', customerId: 'c1', customer: { name: 'Shop' }, grandTotal: 630, items: [{ productId: 'p1', name: 'WM Cover', qty: 2 }] });
  await seed(SA + '/invoices/i2', { createdAt: { __ts: '2026-09-03T10:00:00.000Z' }, invoiceNo: 'VT/002', date: '2026-09-03', customerId: 'c1', customer: { name: 'Shop' }, grandTotal: 315, items: [{ productId: 'p1', name: 'WM Cover', qty: 1 }] });
  await seed(SA + '/invoices/i3', { createdAt: { __ts: '2026-09-04T10:00:00.000Z' }, invoiceNo: 'VT/003', date: '2026-09-04', customerId: 'c1', customer: { name: 'Shop' }, grandTotal: 315, gstFiled: true, gstFiledPeriod: '2026-09', items: [{ productId: 'p1', name: 'WM Cover', qty: 1 }] });
  const seller = loadPage('billing/app.html', A); await sleep(1800);
  await seller.w.eval("activateView('invoices')"); await seller.w.eval('loadInvoices()'); await sleep(400);
  assert.equal(rowBoxes(seller, 'invoicesTable').length, 2, 'the GST-filed invoice gets no checkbox (its Delete is disabled)');
  const dlg = countDialogs(seller, 'wrong buyer');
  const bar = barOf(seller, 'invoicesTable');
  tick(seller, bar.querySelector('.vtb-allbox'));
  bar.querySelector('[data-vtb="delete"]').click(); await sleep(2500);
  assert.equal(dlg.confirm, 1); assert.equal(dlg.prompt, 1, 'reason asked once, used for both');
  const reqs = (await list('invoiceDeleteRequests/')).map(r => r.data);
  assert.equal(reqs.length, 2); assert.ok(reqs.every(r => r.status === 'PENDING' && r.reason === 'wrong buyer'));
  assert.notEqual((await read(SA + '/invoices/i3')).deleted, true, 'filed invoice untouched');
});

test('Cancelling the reason stops the rest; the bar hides when a list has fewer than 2 rows', async () => {
  await world();
  await seed(SA + '/invoices/i1', { createdAt: { __ts: '2026-09-02T10:00:00.000Z' }, invoiceNo: 'VT/001', date: '2026-09-02', customerId: 'c1', customer: { name: 'Shop' }, grandTotal: 630, items: [{ productId: 'p1', qty: 2 }] });
  await seed(SA + '/invoices/i2', { createdAt: { __ts: '2026-09-03T10:00:00.000Z' }, invoiceNo: 'VT/002', date: '2026-09-03', customerId: 'c1', customer: { name: 'Shop' }, grandTotal: 315, items: [{ productId: 'p1', qty: 1 }] });
  const seller = loadPage('billing/app.html', A); await sleep(1800);
  await seller.w.eval("activateView('invoices')"); await seller.w.eval('loadInvoices()'); await sleep(400);
  const dlg = countDialogs(seller, null);            // user presses Cancel on the reason box
  const bar = barOf(seller, 'invoicesTable');
  tick(seller, bar.querySelector('.vtb-allbox'));
  bar.querySelector('[data-vtb="delete"]').click(); await sleep(1500);
  assert.equal(dlg.prompt, 1);
  assert.equal((await list('invoiceDeleteRequests/')).length, 0, 'nothing requested');
  assert.match(bar.querySelector('.vtb-msg').textContent, /Stopped/);
  // only one customer row → no bar
  assert.equal(barOf(seller, 'customersTable').hidden, true);
});

test('Buyer dashboard: Select all on order confirmations → "Reject selected"', async () => {
  await world();
  for(const n of [1, 2, 3]) await seed('marketplaceOrders/o' + n, { buyerUid: B.uid, sellerUid: A.uid, status: 'PENDING_BUYER_CONFIRMATION', orderNumber: 'ORD-' + n, sellerName: 'VISUTRA', items: [{ name: 'WM Cover', qty: n }], invoiceSummary: { grandTotal: 100 * n }, createdAt: { __ts: '2026-09-0' + n + 'T10:00:00.000Z' } });
  const dash = loadPage('billing/buyer/dashboard.html', B); await sleep(1800);
  const boxes = rowBoxes(dash, 'orderConfirmTable');
  assert.equal(boxes.length, 3, 'a checkbox on each order waiting for me');
  const dlg = countDialogs(dash, 'not needed');
  const bar = barOf(dash, 'orderConfirmTable');
  tick(dash, bar.querySelector('.vtb-allbox'));
  bar.querySelector('[data-vtb="reject"]').click(); await sleep(2500);
  assert.equal(dlg.confirm, 1);
  const st = (await list('marketplaceOrders/')).map(r => r.data.status);
  assert.ok(st.every(s => s !== 'PENDING_BUYER_CONFIRMATION'), 'all 3 answered: ' + st.join(','));
});
