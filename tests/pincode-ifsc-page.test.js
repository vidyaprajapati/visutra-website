// Pincode & IFSC on real pages and a real database (network faked from fixtures/pincode-ifsc-data.js):
// the Finder tool (single, bulk, Excel, usage log), and autofill in Customers, Suppliers, Business Profile,
// Bank Details and the sign-up profile page.
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const { seed, read, reset, pool, asUser } = require('./lib/fakesb');
const { loadPage, sleep, closeAll, A } = require('./lib/sbload');
const XLSX = require('xlsx');
const F = require('./fixtures/pincode-ifsc-data.js');
after(async () => { closeAll(); await pool.end(); });

const U = 'users/' + A.uid;
async function world(profile) {
  await reset();
  await pool.query('truncate public.tool_usage');
  await pool.query('insert into auth.users(id, email) values ($1, $2) on conflict (id) do nothing', [A.uid, A.email]);
  await pool.query('delete from public.account_approvals');   // the sign-up trigger queued this test user for approval
  await seed(U, Object.assign({ fullName: 'Vidya', username: 'visu', mobileNumber: '8888888888', profileComplete: true, gstin: '09BVHPP4321G1ZJ', stateCode: '09', state: 'Uttar Pradesh', businessName: 'VISUTRA', legalName: 'Visu Trader', roles: { seller: true } }, profile || {}));
}
const net = { calls: [] };
const withNet = extra => ({ before: w => { w.fetch = url => { net.calls.push(url); return F.fakeFetch(url); }; w.confirm = () => true; w.emailjs = { init(){}, send: async () => ({}) };
  w.pdfjsLib = { GlobalWorkerOptions: {}, getDocument: () => ({ promise: Promise.resolve({ numPages: 0 }) }) };
  w.__saved = []; w.XLSX.writeFile = (wb, name) => w.__saved.push({ wb, name }); if (extra) extra(w); } });
const type = (w, el, v) => { el.value = v; el.dispatchEvent(new w.Event('input', { bubbles: true })); };

test('Finder: one pincode → a card per post office with GST code and tax type; one IFSC → bank card with badges', async () => {
  await world();
  let copied = '';
  const pg = loadPage('tools/pincode-ifsc.html', A, withNet(w => { Object.defineProperty(w, 'isSecureContext', { value: true }); Object.defineProperty(w.navigator, 'clipboard', { value: { writeText: async t => { copied = t; } } }); }));
  await sleep(900);
  const w = pg.w;
  pg.$('pinInput').value = '201206'; await w.piPinSearch();
  const cards = [...pg.$('pinCards').children];
  assert.equal(cards.length, 3);
  assert.match(cards[0].textContent, /Muradnagar.*Sub Post Office.*Delivery.*Ghaziabad.*Uttar Pradesh.*GST state code09/s);
  assert.match(cards[0].textContent, /From Uttar Pradesh: CGST\+SGST/);
  cards[0].querySelector('button').click(); await sleep(20);
  assert.equal(copied, 'Muradnagar, Ghaziabad, Uttar Pradesh - 201206');
  pg.$('pinInput').value = '012345'; await w.piPinSearch();
  assert.match(pg.$('pinMsg').textContent, /6-digit pincode that does not start with 0/); assert.equal(pg.$('pinMsg').className, 'pi-msg err');
  w.piTab('Ifsc'); assert.equal(pg.$('panelIfsc').hidden, false); assert.equal(pg.$('tabIfsc').getAttribute('aria-selected'), 'true');
  pg.$('ifscInput').value = 'hdfc0000001'; await w.piIfscSearch();
  const c = pg.$('ifscCards').textContent;
  assert.match(c, /HDFC Bank.*SANDOZ HOUSE.*400240002/s); assert.match(c, /✓ NEFT✓ RTGS✓ IMPS✗ UPI/);
  pg.$('ifscCards').querySelector('button').click(); await sleep(20);
  assert.match(copied, /^Bank: HDFC Bank\nBranch: SANDOZ HOUSE\nIFSC: HDFC0000001\nMICR: 400240002\nAddress: /);
  assert.ok(pg.$('stateTable').textContent.includes('38Ladakh'), 'full GST state code table');
  await sleep(200);
  const log = await pool.query("select mode, count, user_id::text from public.tool_usage order by id");
  assert.deepEqual(log.rows.map(r => [r.mode, r.count, r.user_id]), [['pincode_single', 1, A.uid], ['ifsc_single', 1, A.uid]]);
});

test('Finder bulk: pasted or uploaded codes, 3 at a time, results table, Excel with formula-safe cells, usage logged', async () => {
  await world({ stateCode: '27', gstin: '27AAAAA0000A1Z5', state: 'Maharashtra' });   // a seller in Maharashtra
  const pg = loadPage('tools/pincode-ifsc.html', A, withNet());
  await sleep(1200);
  const w = pg.w;
  w.piMode('pin', 'bulk'); assert.equal(pg.$('pinBulk').hidden, false);
  pg.$('pinBulkText').value = '201206\n110001, 400001\n201206\n999999\n012345\nabc\n490001';
  net.calls.length = 0;
  await w.piBulk('pin');
  const rows = w.PI.pinRows;
  assert.deepEqual(Array.from(rows, r => r[0]), ['201206', '110001', '400001', '999999', '490001'], 'unique, valid-looking codes only');
  assert.deepEqual(Array.from(rows[0]), ['201206', 3, 'Muradnagar', 'Ghaziabad', 'Uttar Pradesh', '09', 'IGST', 'Found'], 'IGST from Maharashtra');
  assert.equal(rows[2][6], 'CGST+SGST');
  assert.equal(rows[3][7], 'Not found');
  assert.match(pg.$('pinBulkMsg').textContent, /4 of 5 found/);
  assert.equal(pg.$('pinBulkOut').querySelectorAll('tbody tr').length, 5);
  w.piExcel('pin');
  const ws = w.__saved[0].wb.Sheets.Pincodes, aoa = XLSX.utils.sheet_to_json(ws, { header: 1 });
  assert.deepEqual(aoa[0], ['Pincode', 'Post offices', 'Post office (first)', 'District', 'State', 'GST code', 'Tax type', 'Status']);
  assert.equal(aoa.length, 6);
  assert.equal(w.PI.safeCell('=HYPERLINK("x")'), '\'=HYPERLINK("x")'); assert.equal(w.PI.safeCell('Ghaziabad'), 'Ghaziabad');
  // an uploaded Excel: codes taken out of any cell, nothing else used
  const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Name', 'IFSC'], ['Raj', 'hdfc0000001'], ['=cmd|calc', 'SBIN0001234'], ['x', 'SBIN0000000']]), 'S');
  const file = new w.File([XLSX.write(wb, { type: 'array', bookType: 'xlsx' })], 'banks.xlsx');
  await w.piReadFile('ifsc', { files: [file], value: '' });
  assert.equal(pg.$('ifscBulkText').value, 'HDFC0000001\nSBIN0001234\nSBIN0000000');
  await w.piBulk('ifsc');
  assert.deepEqual(Array.from(w.PI.ifscRows, r => [r[0], r[1], r[7], r[10], r[12]]), [['HDFC0000001', 'HDFC Bank', 'Yes', 'No', 'Found'], ['SBIN0001234', 'State Bank of India', 'Yes', 'Yes', 'Found'], ['SBIN0000000', '', '', '', 'Not found']]);
  await sleep(200);
  const log = await pool.query("select mode, count from public.tool_usage order by id");
  assert.deepEqual(log.rows.map(r => [r.mode, r.count]), [['pincode_bulk', 5], ['ifsc_bulk', 3]]);
});

test('usage log: users add only their own rows and read only their own; admins read all; nobody edits', async () => {
  await world();
  const { makeClient } = require('./lib/fakesb');
  const me = makeClient(() => A), other = { uid: 'bbbbbbbb-0000-0000-0000-000000000009', email: 'other@x.in' };
  await pool.query('insert into auth.users(id, email) values ($1, $2) on conflict (id) do nothing', [other.uid, other.email]);
  await pool.query('delete from public.account_approvals');
  assert.equal((await me.from('tool_usage').insert({ tool: 'pincode_ifsc', mode: 'x', count: 1 })).error, null);
  const forged = await me.from('tool_usage').insert({ tool: 'pincode_ifsc', mode: 'x', count: 1, user_id: other.uid });
  assert.match(forged.error.message, /row-level security/);
  await makeClient(() => other).from('tool_usage').insert({ tool: 'pincode_ifsc', mode: 'y', count: 2 });
  const mine = await asUser(A, c => c.query('select count(*)::int n from public.tool_usage'));
  assert.equal(mine.rows[0].n, 1, 'only my row');
  await assert.rejects(asUser(A, c => c.query("update public.tool_usage set count = 99")), /permission denied/);
  await pool.query("insert into public.store_admins(email) values ($1) on conflict do nothing", [A.email]);
  const all = await me.rpc('vt_tool_usage_summary', { p_days: 30 });
  assert.equal(all.data.reduce((a, r) => a + Number(r.items), 0), 3);
  await pool.query("delete from public.store_admins where email = $1", [A.email]);
  assert.match((await me.rpc('vt_tool_usage_summary', { p_days: 30 })).error.message, /admins only/);
});

test('Customers: pincode fills city + state (place of supply) and shows the tax type; saved with the customer', async () => {
  await world();
  const pg = loadPage('billing/app.html', A, withNet());
  await sleep(3200);
  const w = pg.w;
  pg.$('cName').value = 'Mumbai Mart'; pg.$('cAddress').value = 'Shop 4, Fort';
  type(w, pg.$('cPincode'), '400001'); await sleep(300);
  assert.deepEqual([pg.$('cCity').value, pg.$('cState').value, pg.$('cTaxType').textContent], ['Mumbai', '27', 'IGST (place of supply 27)']);
  assert.ok(pg.$('cState').disabled && pg.$('cCity').readOnly);
  await w.saveCustomer(); await sleep(400);
  const r = await pool.query("select data from public.docs where path like $1", [U + '/customers/%']);
  const c = r.rows[0].data;
  assert.deepEqual([c.pincode, c.city, c.stateCode, c.gstStateCode, c.state, c.country], ['400001', 'Mumbai', '27', '27', 'Maharashtra', 'India']);
  assert.equal(pg.$('cState').disabled, false, 'form reset unlocks the fields');
  assert.equal(w.addressWithPin(c), 'Shop 4, Fort\nMumbai - 400001', 'invoice address gets city - pincode');
  assert.equal(w.addressWithPin({ address: 'Fort, Mumbai 400001', city: 'Mumbai', pincode: '400001' }), 'Fort, Mumbai 400001', 'not repeated');
  // an Uttar Pradesh customer
  type(w, pg.$('cPincode'), '201206'); await sleep(300);
  assert.equal(pg.$('cTaxType').textContent, 'CGST+SGST (place of supply 09)');
});

test('Suppliers: pincode + bank IFSC autofill; account number must be typed twice; masked in the list', async () => {
  await world();
  const pg = loadPage('billing/app.html', A, withNet());
  await sleep(3200);
  const w = pg.w;
  pg.$('sName').value = 'Kapda Mill';
  type(w, pg.$('sPincode'), '110001'); await sleep(300);
  type(w, pg.$('sIfsc'), 'SBIN0001234'); await sleep(300);
  assert.deepEqual([pg.$('sCity').value, pg.$('sState').value, pg.$('sBankName').value, pg.$('sBankBranch').value], ['Central Delhi', '07', 'State Bank of India', 'GHAZIABAD']);
  pg.$('sAccount').value = '50100123456789'; pg.$('sAccountConfirm').value = '50100123456780';
  await w.saveSupplier();
  assert.match(pg.$('supplierMsg').textContent, /two account numbers do not match/);
  pg.$('sAccountConfirm').value = '50100123456789';
  await w.saveSupplier(); await sleep(500);
  const s = (await pool.query("select data from public.docs where path like $1", [U + '/suppliers/%'])).rows[0].data;
  assert.deepEqual([s.pincode, s.stateCode, s.bankDetails.ifsc, s.bankDetails.bankName, s.bankDetails.accountNumber], ['110001', '07', 'SBIN0001234', 'State Bank of India', '50100123456789']);
  assert.match(pg.$('suppliersTable').textContent, /State Bank of India · XXXXXXXX6789/);
  assert.doesNotMatch(pg.$('suppliersTable').textContent, /50100123456789/);
  w.editSupplier((await pool.query('select path from public.docs where path like $1', [U + '/suppliers/%'])).rows[0].path.split('/').pop());
  assert.deepEqual([pg.$('sAccount').value, pg.$('sIfsc').value, pg.$('sPincode').value], ['50100123456789', 'SBIN0001234', '110001']);
});

test('Business Profile + Bank Details: pincode and IFSC fill in; branch printed with the IFSC on invoices', async () => {
  await world();
  const pg = loadPage('billing/app.html', A, withNet());
  await sleep(3200);
  const w = pg.w;
  type(w, pg.$('bizPincode'), '201206'); await sleep(300);
  assert.deepEqual([pg.$('bizCity').value, pg.$('bizState').value], ['Ghaziabad', '09']);
  await w.saveProfile(); await sleep(300);
  let d = await read(U); assert.deepEqual([d.pincode, d.city, d.stateCode], ['201206', 'Ghaziabad', '09']);
  type(w, pg.$('bankIfsc'), 'HDFC0000001'); await sleep(300);
  assert.deepEqual([pg.$('bankName').value, pg.$('bankBranch').value], ['HDFC Bank', 'SANDOZ HOUSE']);
  assert.match(pg.$('bankIfscBadges').textContent, /✓ NEFT/);
  pg.$('bankAccountNumber').value = '1234567890'; pg.$('bankAccountConfirm').value = '123456789';
  await w.saveBankDetails(); assert.match(pg.$('bankMsg').textContent, /do not match/);
  pg.$('bankAccountConfirm').value = '1234567890';
  await w.saveBankDetails(); await sleep(300);
  d = await read(U); assert.deepEqual([d.bankDetails.ifsc, d.bankDetails.branch, d.bankDetails.micr], ['HDFC0000001', 'SANDOZ HOUSE', '400240002']);
});

test('Sign-up profile: optional pincode fills city and state; saved without touching an existing state', async () => {
  await reset();
  await seed(U, { fullName: 'Vidya' });
  const pg = loadPage('billing/complete-profile.html', A, withNet());
  await sleep(900);
  const w = pg.w;
  type(w, pg.$('cpPincode'), '201206'); await sleep(300);
  assert.deepEqual([pg.$('cpCity').value, pg.$('cpState').value, pg.$('cpStateCode').value], ['Ghaziabad', 'Uttar Pradesh', '09']);
  pg.$('cpBusinessType').value = 'E-commerce Seller'; pg.$('cpMobile').value = '9999999999'; pg.$('cpUsername').value = 'visutra_t';
  w.captureLocation = async () => null;
  await w.saveProfile(); await sleep(400);
  const d = await read(U);
  assert.deepEqual([d.pincode, d.city, d.state, d.stateCode, d.profileComplete], ['201206', 'Ghaziabad', 'Uttar Pradesh', '09', true]);
});
