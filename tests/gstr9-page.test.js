// The GSTR-9 page end to end on a real database: pulls Billing + marketplace imports + purchases, takes the
// portal files, the GSTR-3B grid, runs the checks, exports Excel, and "Mark as Final" is enforced by the database.
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const { seed, read, reset, pool, makeClient } = require('./lib/fakesb');
const { loadPage, sleep, closeAll, A } = require('./lib/sbload');
require('../billing/assets/gst-returns.js');
const VTGst = globalThis.VTGst;
const G = require('../billing/assets/gstr9-engine.js');
const CFG = require('../billing/assets/gstr9-config.json');
const S = require('./fixtures/gstr9-sample.js');
after(async () => { closeAll(); await pool.end(); });

const U = 'users/' + A.uid, GSTIN = S.SELLER.gstin;
async function world() {
  await reset();
  await seed(U, { profileComplete: true, gstin: GSTIN, stateCode: '09', state: 'Uttar Pradesh', legalName: 'Visu Trader', businessName: 'VISUTRA', roles: { seller: true } });
  for (const [i, inv] of S.invoices.entries()) await seed(U + '/invoices/inv' + i, inv);
  await seed(U + '/invoices/invDeleted', Object.assign({}, S.invoices[0], { invoiceNo: 'VT/25-26/0099', deleted: true }));
  for (const [i, imp] of S.imports.entries()) await seed(U + '/gstImports/imp' + i, imp);
  await seed(U + '/gstReturns/' + GSTIN + '_062025', { gstin: GSTIN, fp: '062025', portal: { AMAZON: { '2025-04': 50000 } } });
  await seed(U + '/suppliers/supKM', { name: 'Kapda Mill', gstin: '09AABCK1234L1Z9' });
  await seed(U + '/suppliers/supSS', { name: 'Shree Synthetics', gstin: '07AAACS9999F1Z4' });
  await seed(U + '/purchaseProducts/ppCloth', { name: 'Printed cloth', hsn: '5208', unit: 'MTR' });
  await seed(U + '/purchases/p1', { supplierId: 'supKM', supplierName: 'Kapda Mill', invoiceNo: 'KM/101', date: '2025-05-05', items: [{ productId: 'ppCloth', qty: 400, rate: 50, gstRate: 5, taxable: 20000 }] });
  await seed(U + '/purchases/p2', { supplierId: 'supSS', supplierName: 'Shree Synthetics', invoiceNo: 'SS-55', date: '2025-06-09', items: [{ name: 'PVC sheet', hsn: '3920', unit: 'KGS', qty: 200, rate: 50, gstRate: 12, taxable: 10000 }] });
}
const opts = { before: w => { w.VTG9_CONFIG = CFG; w.__wb = null; w.XLSX.writeFile = (wb, name) => { w.__wb = wb; w.__wbName = name; }; } };
const fileOf = (w, name, text) => new w.File([text], name, { type: 'application/json' });
function filedAug() {
  const invs = S.invoices.filter(i => i.date.startsWith('2025-08'));
  const j = G.booksMonth(VTGst, { invoices: invs, imports: [], month: '2025-08', gstin: GSTIN, stateCode: '09' }).json;
  j.b2b = (j.b2b || []).map(s => Object.assign({}, s, { inv: s.inv.filter(i => i.inum !== 'VT/25-26/0004') })).filter(s => s.inv.length);
  return j;
}
const twoBJson = { data: { rtnprd: '052025', docdata: { b2b: [
  { ctin: '09AABCK1234L1Z9', trdnm: 'Kapda Mill', inv: [{ inum: 'KM/101', dt: '05-05-2025', val: 21000, txval: 20000, igst: 0, cgst: 500, sgst: 500, cess: 0, rev: 'N', itcavl: 'Y' }] },
  { ctin: '06AAACX1111B1Z2', trdnm: 'Xylo Packaging', inv: [{ inum: 'XY-9', dt: '21-05-2025', val: 3540, txval: 3000, igst: 540, cgst: 0, sgst: 0, cess: 0, rev: 'N', itcavl: 'Y' }] }] } } };

test('opens on "Your data": Billing (not deleted invoices) + marketplace imports + purchases, applicability banner, disclaimer', async () => {
  await world();
  const pg = loadPage('billing/gstr9.html', A, opts);
  await sleep(2200);
  assert.match(pg.$('g9Disclaimer').textContent, /This tool prepares data only\. File GSTR-9 on gst\.gov\.in\./);
  assert.match(pg.$('g9Banner').textContent, /GSTR-9 is optional for you \(Notification 15\/2025-CT\)/);
  assert.match(pg.$('g9Banner').textContent, /31 Dec 2026/); assert.match(pg.$('g9Banner').textContent, /30 Nov 2026.*16\(4\)/);
  const body = pg.$('g9Body').textContent;
  assert.match(body, /2 · Your data for FY 2025-26/);
  const kpi = label => [...pg.w.document.querySelectorAll('.g9-kpi')].find(k => k.querySelector('span').textContent === label).querySelector('b').textContent;
  assert.equal(kpi('Billing invoices'), '4', 'deleted invoice left out');
  assert.equal(kpi('Marketplace months imported'), '3 of 12');
  assert.equal(kpi('Purchase entries'), '2');
  assert.equal(kpi('Outward taxable (Table 4N)'), '₹1,43,000.00', 'all books: 105,000 B2C + 38,000 B2B (no filed GSTR-1 yet)');
  assert.equal(pg.w.G9.res.values['6B_IN'].I, 1200, 'Delhi supplier → IGST, from the supplier GSTIN');
  assert.equal(pg.w.G9.res.hsnIn.find(h => h.hsn === '5208').qty, 400, 'HSN from the purchase product');
});

test('portal files: filed GSTR-1 and GSTR-2B are parsed, saved, and drive Part II / Table 8A and the checks', async () => {
  await world();
  const pg = loadPage('billing/gstr9.html', A, opts);
  await sleep(2000);
  pg.w.goStep(3);
  await pg.w.uploadGstr1({ files: [fileOf(pg.w, 'GSTR1_082025.json', JSON.stringify(filedAug()))], value: '' });
  await pg.w.upload2b({ files: [fileOf(pg.w, 'GSTR2B_052025.json', JSON.stringify(twoBJson))], value: '' });
  await sleep(300);
  const up = await read(U + '/gstr9Uploads/' + GSTIN + '_2025-26_gstr1_2025-08');
  assert.deepEqual([up.type, up.months, up.file], ['gstr1', ['2025-08'], 'GSTR1_082025.json']);
  const up2 = await read(U + '/gstr9Uploads/' + GSTIN + '_2025-26_gstr2b_2025-05');
  assert.equal(up2.rows.length, 2);
  assert.equal(pg.w.G9.res.values['4B'].T, 30000, 'August now follows the FILED GSTR-1 (INV-4 missing)');
  assert.deepEqual([pg.w.G9.res.values['8A'].I, pg.w.G9.res.values['8A'].C], [540, 500]);
  // a file for another GSTIN is refused
  const other = Object.assign(filedAug(), { gstin: '27AAAAA0000A1Z5' });
  await pg.w.uploadGstr1({ files: [fileOf(pg.w, 'x.json', JSON.stringify(other))], value: '' });
  assert.match(pg.$('g9Msg').textContent, /is for GSTIN 27AAAAA0000A1Z5/);
  // reconciliation step shows R1 mismatch with the action, and R4 invoice items
  pg.w.goStep(5);
  const t = pg.$('g9Body').textContent;
  assert.match(t, /R1 Books sales vs GSTR-1 filed\s*✖ mismatch/);
  assert.match(t, /VT\/25-26\/0004.*not in the filed GSTR-1/);
  assert.match(t, /What to do:.*Table 4B.*DRC-03/);
  assert.match(t, /SS-55.*missing in GSTR-2B/);
  assert.match(t, /XY-9.*not in your purchase entries/);
  assert.match(t, /TCS|R5/);
});

test('GSTR-3B grid: typed figures autosave, "Fill from books" pre-fills, and Table 6A / 9 follow it', async () => {
  await world();
  const pg = loadPage('billing/gstr9.html', A, opts);
  await sleep(2000);
  pg.w.goStep(3);
  pg.w.fill3b('2025-05', false);
  pg.w.set3b('2025-05', 't31a.T', '8,000'); pg.w.set3b('2025-05', 't31a.C', '200'); pg.w.set3b('2025-05', 't31a.S', '200');
  pg.w.set3b('2025-05', 'pay.cgst.payable', '200'); pg.w.set3b('2025-05', 'pay.cgst.itcC', '200');
  await sleep(1100);
  const ret = await read(U + '/gstr9/' + GSTIN + '_2025-26');
  assert.equal(ret.status, 'DRAFT');
  assert.deepEqual([ret.gstr3b['2025-05'].t31a.T, ret.gstr3b['2025-05'].t4a.C, ret.gstr3b['2025-05'].pay.cgst.itcC], [8000, 500, 200]);
  assert.equal(pg.w.G9.res.values['6A'].C, 500, '6A from 3B 4A');
  assert.equal(pg.w.G9.res.recon.checks.R2.rows.find(r => r.period === 'May 2025').status, 'bad');
  assert.equal(pg.w.G9.res.t9.cgst.itcC, 200);
  // manual entry + other GSTINs of the PAN change the banner
  pg.w.goStep(4);
  pg.w.setManual('7E', 'C', '1,000');
  pg.w.G9.ret.settings.otherPanTurnover = 25000000; pg.w.recompute();
  assert.equal(pg.w.G9.res.values['7I'].C, 1000);
  assert.match(pg.$('g9Banner').textContent, /GSTR-9 is mandatory for you/);
  // reload: everything is back
  await sleep(1000);
  const pg2 = loadPage('billing/gstr9.html', A, opts);
  await sleep(2000);
  assert.equal(pg2.w.G9.res.values['7I'].C, 1000);
  assert.equal(pg2.w.G9.ret.gstr3b['2025-05'].t31a.T, 8000);
});

test('preview: typing over an automatic figure keeps your figure; "use automatic" brings it back', async () => {
  await world();
  const pg = loadPage('billing/gstr9.html', A, opts);
  await sleep(2000);
  pg.w.goStep(6);
  assert.match(pg.$('g9Body').textContent, /Part II — Details of outward and inward supplies/);
  assert.ok(pg.$('g9Body').querySelector('.g9-help'), 'help buttons on rows');
  pg.w.overrideAuto('4A', 'T', '1,00,000');
  assert.equal(pg.w.G9.res.values['4A'].T, 100000);
  assert.ok(pg.w.G9.res.tables.find(t => t.no === '4').rows.find(r => r.code === '4A').overridden);
  pg.w.undoOverride('4A');
  assert.equal(pg.w.G9.res.values['4A'].T, 105000);
});

test('Excel export: one sheet per Part + Reconciliation + Mismatch List', async () => {
  await world();
  const pg = loadPage('billing/gstr9.html', A, opts);
  await sleep(2000);
  pg.w.exportExcel();
  const wb = pg.w.__wb;
  assert.deepEqual(wb.SheetNames, ['Summary', 'Part II', 'Part III', 'Part IV', 'Part V', 'Part VI', 'Reconciliation', 'Mismatch List']);
  assert.equal(pg.w.__wbName, `GSTR9_${GSTIN}_2025-26.xlsx`);
  const XLSX = pg.w.XLSX;
  const p2 = XLSX.utils.sheet_to_json(wb.Sheets['Part II'], { header: 1 });
  const r4a = p2.find(r => r[0] === '4A'); assert.equal(r4a[2], 105000);
  const p6 = XLSX.utils.sheet_to_json(wb.Sheets['Part VI'], { header: 1 });
  assert.ok(p6.some(r => r[0] === '63079090'), 'HSN summary in Part VI');
  const mm = XLSX.utils.sheet_to_json(wb.Sheets['Mismatch List'], { header: 1 });
  assert.deepEqual(mm[0], ['Check', 'Period', 'Reference', 'Detail', 'Likely cause', 'What to do', 'Severity']);
  assert.match(XLSX.utils.sheet_to_csv(wb.Sheets['Summary']), /This tool prepares data only/);
});

test('Mark as Final: snapshot saved; the database refuses any change to the return, its files or the snapshot', async () => {
  await world();
  const pg = loadPage('billing/gstr9.html', A, opts);
  await sleep(2000);
  pg.w.goStep(3);
  await pg.w.upload2b({ files: [fileOf(pg.w, 'GSTR2B_052025.json', JSON.stringify(twoBJson))], value: '' });
  pg.w.setManual('7E', 'C', '1000');
  await sleep(900);
  await pg.w.markFinal();
  await sleep(400);
  const ret = await read(U + '/gstr9/' + GSTIN + '_2025-26');
  assert.equal(ret.status, 'FINAL');
  const snap = await read(U + '/gstr9Snapshots/' + ret.finalSnapshot);
  assert.equal(snap.tables.find(t => t.no === '4').rows.find(r => r.code === '4A').vals.T, 105000);
  assert.match(pg.$('g9Banner').textContent, /Marked as final/);
  pg.w.goStep(4);
  assert.ok([...pg.$('g9Body').querySelectorAll('input')].every(i => i.disabled), 'inputs locked on the page');
  // the database, not just the page
  const c = makeClient(() => A);
  const tryCommit = ops => c.rpc('vt_commit', { ops, pre: [] });
  let r = await tryCommit([{ op: 'set', path: U + '/gstr9/' + GSTIN + '_2025-26', data: { status: 'DRAFT' }, merge: true }]);
  assert.match(String(r.error && r.error.message), /VT_LOCKED: this GSTR-9 is marked as final/);
  r = await tryCommit([{ op: 'set', path: U + '/gstr9Snapshots/' + ret.finalSnapshot, data: { tables: [] }, merge: true }]);
  assert.match(String(r.error && r.error.message), /VT_LOCKED: a final GSTR-9 snapshot/);
  r = await tryCommit([{ op: 'set', path: U + '/gstr9Uploads/' + GSTIN + '_2025-26_gstr2b_2025-06', data: { gstin: GSTIN, fy: '2025-26', type: 'gstr2b', period: '2025-06', rows: [] } }]);
  assert.match(String(r.error && r.error.message), /its files can't be changed/);
  // a different year is still open
  r = await tryCommit([{ op: 'set', path: U + '/gstr9/' + GSTIN + '_2026-27', data: { gstin: GSTIN, fy: '2026-27', status: 'DRAFT' } }]);
  assert.equal(r.error, null);
  // the Excel of the snapshot still works
  pg.w.goStep(7);
  pg.w.exportExcel(ret.finalSnapshot);
  assert.equal(pg.w.__wbName, `GSTR9_${GSTIN}_2025-26_final.xlsx`);
});

test('another user cannot read your GSTR-9', async () => {
  await world();
  await seed(U + '/gstr9/' + GSTIN + '_2025-26', { gstin: GSTIN, fy: '2025-26', status: 'DRAFT', manual: {} });
  const { B } = require('./lib/sbload');
  const c = makeClient(() => B);
  const { data } = await c.from('docs').select('path').eq('path', U + '/gstr9/' + GSTIN + '_2025-26');
  assert.equal((data || []).length, 0);
});

test('PDF summary: VISUTRA header, every table, the checks and the mismatch list', async () => {
  await world();
  const { jsPDF } = require('jspdf'); require('jspdf-autotable');
  const texts = [];
  const pg = loadPage('billing/gstr9.html', A, { before: w => { opts.before(w);
    // jsPDF puts text()/save() on each document, so wrap them per document
    w.jspdf = { jsPDF: class extends jsPDF { constructor(...a) { super(...a);
      const text = this.text.bind(this);
      this.text = (t, ...r) => { texts.push([].concat(t).join(' ')); return text(t, ...r); };
      this.save = name => { w.__pdfName = name; w.__pdf = this.output('arraybuffer'); };
    } } }; } });
  await sleep(2000);
  pg.w.exportPdf();
  assert.equal(pg.w.__pdfName, `GSTR9_${GSTIN}_2025-26.pdf`);
  const PDFLib = require('pdf-lib');
  const doc = await PDFLib.PDFDocument.load(pg.w.__pdf);
  assert.ok(doc.getPageCount() >= 3, 'several pages');
  const all = texts.join('\n');
  assert.match(all, /VISUTRA/); assert.match(all, new RegExp('GSTIN ' + GSTIN));
  assert.match(all, /This tool prepares data only\. File GSTR-9 on gst\.gov\.in\./);
  ['Table 4 ', 'Table 6 ', 'Table 9 ', 'Table 17 ', 'Reconciliation', 'Mismatch list'].forEach(t => assert.ok(all.includes(t), 'PDF has ' + t));
  assert.ok(all.includes('1,05,000.00'), '4A amount in Indian format');
  assert.doesNotMatch(all, /₹/, 'no ₹ glyph (the PDF font cannot draw it) — "Rs." instead');
});
