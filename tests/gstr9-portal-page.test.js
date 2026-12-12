// The GSTR-9 page with the GST portal's files, on a real database: GSTR-3B read from a file, the portal's
// auto-filled GSTR-9 compared (R8), and the GSTR-9 JSON to upload made — or refused while an HSN is not valid.
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const { seed, read, reset, pool } = require('./lib/fakesb');
const { loadPage, sleep, closeAll, A } = require('./lib/sbload');
const JSZip = require('jszip');
const CFG = require('../billing/assets/gstr9-config.json');
const MASTER = require('../billing/assets/gst-master.json');
const S = require('./fixtures/gstr9-sample.js');
after(async () => { closeAll(); await pool.end(); });

const U = 'users/' + A.uid, GSTIN = S.SELLER.gstin;
async function world(hsn) {
  await reset();
  await seed(U, { profileComplete: true, gstin: GSTIN, stateCode: '09', state: 'Uttar Pradesh', legalName: 'Visu Trader', businessName: 'VISUTRA', roles: { seller: true } });
  await seed(U + '/products/pc', { name: 'Washing Machine Cover', hsn: hsn || '63079090', unit: 'NOS' });
  await seed(U + '/invoices/i1', { invoiceNo: 'VT/25-26/0001', date: '2025-05-10', customerId: 'walkin', customer: { name: 'Cash sale', stateCode: '09', state: 'Uttar Pradesh' },
    items: [{ productId: 'pc', name: 'Washing Machine Cover', hsn: hsn || '63079090', unit: 'NOS', qty: 10, rate: 1000, gstRate: 5, taxable: 10000 }], sameState: true, subtotal: 10000, cgst: 250, sgst: 250, igst: 0, grandTotal: 10500 });
}
const saved = [];
const opts = { before: w => { w.VTG9_CONFIG = CFG; w.VTG9_MASTER = MASTER; w.JSZip = JSZip;
  w.URL.createObjectURL = b => { saved.push(b); return 'blob:x'; }; w.URL.revokeObjectURL = () => {}; } };
const file = (w, name, text, type) => new w.File([text], name, { type: type || 'application/json' });
async function open() { const pg = loadPage('billing/gstr9.html', A, opts); await sleep(1800); return pg; }

test('GSTR-3B from a file fills the month (payment typed earlier is kept)', async () => {
  await world();
  const pg = await open(), w = pg.w;
  w.G9.ret.gstr3b['2025-05'] = Object.assign(w.VTG9.emptyGrid(), { pay: Object.assign(w.VTG9.emptyGrid().pay, { cgst: { payable: 1, cash: 250, itcI: 0, itcC: 0, itcS: 0, itcCe: 0 } }) });
  w.goStep(3);
  const j = { gstin: GSTIN, ret_period: '052025', sup_details: { osup_det: { txval: 10000, iamt: 0, camt: 250, samt: 250, csamt: 0 } },
    itc_elg: { itc_avl: [{ ty: 'OTH', iamt: 0, camt: 100, samt: 100, csamt: 0 }], itc_rev: [] } };
  await w.upload3b({ files: [file(w, 'May-GSTR3B.json', JSON.stringify(j))], value: '' });
  await sleep(1200);
  const g = w.G9.ret.gstr3b['2025-05'];
  assert.deepEqual([g.t31a.T, g.t4a.C, g.pay.cgst.payable, g.pay.cgst.cash, g.source], [10000, 100, 250, 250, 'May-GSTR3B.json']);
  assert.match(pg.$('g9Msg').textContent, /Read 1 GSTR-3B file/);
  const db = await read(U + '/gstr9/' + GSTIN + '_2025-26');
  assert.equal(db.gstr3b['2025-05'].t31a.T, 10000, 'autosaved');
  await w.upload3b({ files: [file(w, 'x.json', JSON.stringify(Object.assign({}, j, { gstin: '27AAAAA0000A1Z5' })))], value: '' });
  assert.match(pg.$('g9Msg').textContent, /is for GSTIN 27AAAAA0000A1Z5/);
});

test('the portal\'s auto-filled GSTR-9 (ZIP) → check R8 in step 5', async () => {
  await world();
  const pg = await open(), w = pg.w;
  w.goStep(3);
  const sys = { gstin: GSTIN, fp: '032026', table4: { b2c: { txval: 12000, iamt: 0, camt: 300, samt: 300, csamt: 0 } }, table6: { itc_3b: { iamt: 0, camt: 0, samt: 0, csamt: 0 } } };
  const z = new JSZip(); z.file('GSTR9_09_2025-26.json', JSON.stringify(sys));
  await w.uploadSys9({ files: [file(w, 'GSTR9.zip', await z.generateAsync({ type: 'uint8array' }), 'application/zip')], value: '' });
  const up = await read(U + '/gstr9Uploads/' + GSTIN + '_2025-26_gstr9sys_2025-26');
  assert.equal(up.type, 'gstr9sys');
  w.goStep(5);
  const body = pg.$('g9Body').textContent;
  assert.match(body, /Eight checks/);
  assert.match(body, /R8\s*This page vs the portal's auto-filled GSTR-9/);
  const r = w.G9.res.recon.checks.R8.rows.find(x => x.period === 'Table 4A');
  assert.deepEqual([r.a, r.b, r.status], [10000, 12000, 'bad']);
  // wrong year refused
  w.goStep(3);
  await w.uploadSys9({ files: [file(w, 'old.json', JSON.stringify(Object.assign({}, sys, { fp: '032025' })))], value: '' });
  assert.match(pg.$('g9Msg').textContent, /for FY 2024-25, not 2025-26/);
});

test('step 7: the GSTR-9 JSON for the portal is made — and refused while an HSN is not in GSTN\'s list', async () => {
  await world();
  let pg = await open(), w = pg.w;
  w.goStep(7);
  assert.match(pg.$('g9Body').textContent, /GSTR-9 file for the portal.*PREPARE OFFLINE → Upload/s);
  saved.length = 0;
  await w.exportPortalJson();
  const J = w.G9.lastPortalJson;
  assert.deepEqual([J.gstin, J.fp, J.table4.b2c.txval, J.table17.items[0].hsn_sc], [GSTIN, '032026', 10000, '63079090']);
  assert.equal(saved.length, 1);
  assert.match(pg.$('g9PortalChecks').textContent, /Saved 09BVHPP4321G1ZJ_032026_R9_Output\.json/);
  await world('63079999');
  pg = await open(); w = pg.w; w.goStep(7); saved.length = 0;
  await w.exportPortalJson();
  assert.equal(saved.length, 0, 'not made');
  assert.match(pg.$('g9PortalChecks').textContent, /Not made — fix these first.*63079999.*not in GSTN's HSN list/s);
});
