// Old filed GSTR-1 data: every year since FY 2017-18 in the config, and filed GSTR-1 brought in as a portal ZIP,
// an offline-tool Excel, the summary PDF, or totals typed by hand. Engine + readers, no database.
const test = require('node:test');
const assert = require('node:assert/strict');
const XLSX = require('xlsx');
const JSZip = require('jszip');
const { jsPDF } = require('jspdf');
const pdfjsLib = require('pdfjs-dist/legacy/build/pdf.js');
const G = require('../billing/assets/gstr9-engine.js');
const I = require('../billing/assets/gstr1-import.js');
const CFG = require('../billing/assets/gstr9-config.json');
const O = require('./fixtures/gstr1-old-samples.js');
const pick = (o, ...k) => k.map(x => o[x]);

test('config: FY 2017-18 to 2025-26, each with its own dates and the layout of its time', () => {
  assert.deepEqual(Object.keys(CFG.years).sort(), ['2017-18', '2018-19', '2019-20', '2020-21', '2021-22', '2022-23', '2023-24', '2024-25', '2025-26']);
  Object.entries(CFG.formats).forEach(([name, F]) => {
    const codes = new Set(); F.parts.forEach(p => p.tables.forEach(t => (t.rows || []).forEach(r => codes.add(r.code))));
    F.parts.forEach(p => p.tables.forEach(t => (t.rows || []).forEach(r => {
      (r.formula || '').match(/[0-9A-Z_]+/g)?.forEach(c => assert.ok(codes.has(c), name + ': ' + r.code + ' uses ' + c));
      (r.of || []).forEach(c => assert.ok(codes.has(c), name + ': ' + r.code + ' sums ' + c));
    })));
  });
  const old = new Set(); CFG.formats.v2017.parts.forEach(p => p.tables.forEach(t => (t.rows || []).forEach(r => old.add(r.code))));
  ['4G1', '5C1', '6A1', '6A2', '7A1', '7A2', '8H1'].forEach(c => assert.ok(!old.has(c), 'old layout has no ' + c));
  assert.ok(old.has('6M'), '6M was in the old form too');
  Object.entries(CFG.years).forEach(([fy, y]) => {
    assert.equal(y.format, fy >= '2024-25' ? 'v2024' : fy === '2023-24' ? 'v2023' : 'v2017', fy);
    assert.ok(y.timeBarredAfter > y.dueDate && y.itcCutoff && y.gstr1AmendCutoff && y.optionalNote, fy);
  });
  assert.deepEqual(pick(CFG.years['2020-21'], 'dueDate', 'timeBarredAfter', 'gstr9cNote'), ['2022-02-28', '2025-02-28', 'self-certified']);
  assert.equal(CFG.years['2018-19'].gstr9cNote, 'audited and certified by a Chartered Accountant');
});

test('FY 2017-18 has 9 months (GST began 1 July 2017); other years 12', () => {
  const ms = G.fyMonths(CFG.years['2017-18']);
  assert.deepEqual([ms[0], ms[ms.length - 1], ms.length], ['2017-07', '2018-03', 9]);
  assert.equal(G.fyMonths(CFG.years['2022-23']).length, 12);
});

test('TCS rate by month: none before Oct 2018, 1%, both in July 2024, then 0.5%', () => {
  const y18 = CFG.years['2018-19'], y24 = CFG.years['2024-25'], y25 = CFG.years['2025-26'];
  assert.deepEqual([G.tcsPcts(y18, '2018-09'), G.tcsPcts(y18, '2018-10'), G.tcsPcts(y24, '2024-06'), G.tcsPcts(y24, '2024-07'), G.tcsPcts(y24, '2024-08'), G.tcsPcts(y25, '2025-04')],
    [[], [1], [1], [1, 0.5], [0.5], [0.5]]);
  assert.deepEqual(G.tcsPcts(CFG.years['2017-18'], '2017-08'), []);
});

test('R5 uses the rate of the month', () => {
  const year = CFG.years['2024-25'], fmt = CFG.formats[year.format];
  const res = G.build({ year, format: fmt, gstin: O.GSTIN, stateCode: '09', today: '2026-12-12', settings: {},
    books: { gstr1: {}, purchases: [], eco: { AMAZON: { '2024-06': 10000, '2024-07': 10000, '2024-09': 10000 } } },
    tcs: { AMAZON: { '2024-06': { tax: 100 }, '2024-07': { tax: 50 }, '2024-09': { tax: 100 } } } });
  const r = res.recon.checks.R5.rows;
  assert.deepEqual(r.map(x => [x.period, x.b, x.status]), [['Jun 2024', 10000, 'ok'], ['Jul 2024', 10000, 'ok'], ['Sep 2024', 20000, 'bad']]);
  assert.match(r[0].note, /TCS ÷ 1%/); assert.match(r[1].note, /0.5% \(rate changed this month\)/);
  const r18 = G.build({ year: CFG.years['2018-19'], format: CFG.formats.v2017, gstin: O.GSTIN, stateCode: '09', settings: {},
    books: { gstr1: {}, purchases: [], eco: { FLIPKART: { '2018-07': 5000 } } }, tcs: {} }).recon.checks.R5.rows;
  assert.deepEqual([r18[0].status, r18[0].note], ['na', 'No TCS before 1 Oct 2018']);
});

test('ZIP from the portal: the JSON parts inside are joined', async () => {
  const z = await I.fromZip(JSZip, await O.zipApr(JSZip));
  assert.equal(z.files.length, 2);
  const s = G.gstr1Summary(z.json);
  assert.equal(z.json.fp, '042024');
  assert.deepEqual([s.b2b.T, s.b2b.I, s.b2b.C, s.b2c.T, s.b2c.C, s.invoices.length, s.hsn.length], [15000, 1800, 125, 40000, 1000, 2, 2]);
  // a ZIP wrapped in a ZIP
  const outer = new JSZip(); outer.file('inner.zip', await O.zipApr(JSZip));
  assert.equal(G.gstr1Summary((await I.fromZip(JSZip, await outer.generateAsync({ type: 'uint8array' }))).json).b2b.T, 15000);
  await assert.rejects(I.fromZip(JSZip, await new JSZip().file('a.txt', 'x').generateAsync({ type: 'uint8array' })), /no GSTR-1 JSON/);
});

test('offline-tool Excel: every sheet read, tax worked out from rate and place of supply', () => {
  const wb = XLSX.read(XLSX.write(O.workbookMay(XLSX), { type: 'buffer', bookType: 'xlsx' }), { type: 'buffer' });
  const J = I.fromWorkbook(XLSX, wb, { gstin: O.GSTIN, stateCode: '09', fp: '052024' }), s = G.gstr1Summary(J);
  assert.deepEqual(pick(s.b2b, 'T', 'I', 'C', 'S'), [20000, 0, 500, 500], 'UP buyer → CGST + SGST; the 12% line with no value adds nothing');
  assert.deepEqual([s.sezWop.T, s.sezWop.I], [8000, 0]);
  assert.deepEqual(pick(s.b2c, 'T', 'I', 'C', 'S'), [360000, 15500, 1250, 1250], 'B2CL Maharashtra + B2CS UP + B2CS Delhi');
  assert.equal(s.expWop.T, 6000);
  assert.deepEqual(pick(s.cnTax, 'T', 'I', 'C', 'S'), [11000, 500, 25, 25], 'CDNR + CDNUR');
  assert.equal(s.exempt.T, 700);
  assert.deepEqual([s.hsn[0].hsn, s.hsn[0].uqc, s.hsn[0].qty], ['6307', 'NOS', 900]);
  assert.deepEqual([s.invoices.length, s.invoices[0].no, s.invoices[0].date], [2, 'OLD/010', '2024-05-03']);
  assert.deepEqual(J.supeco.clttx[0], { etin: '09AAICA3918J1ZE', suppval: 50000, igst: 0, cgst: 1250, sgst: 1250, cess: 0 }, 'Table 14 (eco sheet)');
  assert.deepEqual(s.eco14, { '09AAICA3918J1ZE': 50000 });
  assert.equal(J.__vt_warnings.length, 1); assert.match(J.__vt_warnings[0], /"b2ba" has 1 amendment row.*Table 4K\/4L/);
  assert.throws(() => I.fromWorkbook(XLSX, { SheetNames: ['Sheet1'], Sheets: { Sheet1: XLSX.utils.aoa_to_sheet([['a']]) } }, {}), /no GSTR-1 sheets/);
});

test('summary PDF: totals per table, period and GSTIN found, checked against "Total Liability"', async () => {
  const lines = await I.pdfLines(pdfjsLib, O.pdfJun(jsPDF));
  assert.ok(lines.some(l => /^4A - Taxable/.test(l)), 'text read back from the PDF');
  const r = I.totalsFromPdfLines(lines), T = r.totals;
  assert.deepEqual([r.gstin, r.fp], [O.GSTIN, '062024']);
  assert.deepEqual(pick(T.b2b, 'T', 'I', 'C', 'S'), [30000, 1800, 600, 600]);
  assert.deepEqual([pick(T.expWp, 'T', 'I'), T.expWop.T], [[5000, 250], 2000]);
  assert.deepEqual(pick(T.b2c, 'T', 'I', 'C'), [60000, 500, 1250], 'the Net Total line of table 7');
  assert.deepEqual([T.nil.T, T.exempt.T], [1000, 400]);
  assert.deepEqual([pick(T.cnTax, 'T', 'C'), pick(T.dnTax, 'T', 'C')], [[2000, 50], [1000, 25]]);
  assert.deepEqual(r.check, { ours: 6200, theirs: 6200, ok: true });
  assert.equal(r.warnings.length, 1); assert.match(r.warnings[0], /amendments \(9A/);
  // a quarterly return; and a PDF whose tables don't add up to its Total Liability
  const q = I.totalsFromPdfLines(O.PDF_JUN.map(l => l.replace('Tax period June', 'Tax period Quarter 4 (Jan - Mar)').replace(/^Total Liability.*/, 'Total Liability  0.00  9.00  0.00  0.00  0.00')));
  assert.equal(q.fp, '032025');
  assert.equal(q.check.ok, false); assert.ok(q.warnings.some(w => /does not match the PDF's Total Liability/.test(w)));
  assert.match(I.totalsFromPdfLines(['some other document']).warnings[0], /No GSTR-1 tables were recognised/);
});

test('typed totals: saved without invoices, R1 compares totals only; a year with no books is not a mismatch', () => {
  const J = I.fromTotals(O.julTotals, { gstin: O.GSTIN, fp: '072024' }), s = G.gstr1Summary(J);
  assert.ok(s.noDetail);
  assert.deepEqual([s.b2b.T, s.b2b.C, s.b2c.T, s.cnTax.T, s.invoices.length, s.hsn[0].T], [12000, 300, 70000, 2000, 0, 80000]);
  assert.deepEqual(I.totalsOf(J).b2c, { T: 70000, I: 0, C: 1750, S: 1750, Ce: 0 }, 'back into the form for Edit');
  const year = CFG.years['2024-25'], format = CFG.formats.v2024;
  const ctx = books => ({ year, format, gstin: O.GSTIN, stateCode: '09', today: '2026-12-12', settings: {}, books: { gstr1: books, purchases: [] },
    filed: { gstr1: [{ months: ['2024-07'], json: J, file: 'typed totals' }] } });
  const res = G.build(ctx({}));
  const val = code => res.values[code];
  assert.deepEqual([val('4A').T, val('4B').T, val('4I').T, val('4A').C], [70000, 12000, 2000, 1750], 'Part II from the filed totals');
  const r1 = res.recon.checks.R1.rows.find(r => r.period === 'Jul 2024');
  assert.deepEqual([r1.status, r1.a, r1.b], ['na', null, 80000]); assert.match(r1.note, /No books for this period/);
  assert.equal(res.mismatches.filter(i => i.check === 'R1').length, 0);
  // with books that differ: one total-level issue, no invoice-level ones
  const books = { '2024-07': { b2b: [{ ctin: '09AABCK1234L1Z9', inv: [{ inum: 'X1', idt: '02-07-2024', val: 10500, pos: '09', rchrg: 'N', inv_typ: 'R', itms: [{ num: 1, itm_det: { rt: 5, txval: 10000, camt: 250, samt: 250 } }] }] }] } };
  const res2 = G.build(ctx(books)), iss = res2.mismatches.filter(i => i.check === 'R1');
  assert.equal(iss.length, 1); assert.match(iss[0].detail, /Total sales differ: books ₹10,000/); assert.match(iss[0].action, /Upload the portal ZIP\/JSON or Excel/);
  assert.match(res2.recon.checks.R1.rows.find(r => r.period === 'Jul 2024').note, /entered as totals/);
});

test('old layout: FY 2022-23 Part II/III use the old formulas', () => {
  const year = CFG.years['2022-23'], format = CFG.formats.v2017;
  const J = I.fromTotals({ b2c: { T: 100000, C: 2500, S: 2500 } }, { fp: '042022' });
  const res = G.build({ year, format, gstin: O.GSTIN, stateCode: '09', settings: {}, books: { gstr1: {}, purchases: [] }, filed: { gstr1: [{ months: ['2022-04'], json: J }] } });
  assert.equal(res.values['5N'].T, 100000, '5N = 4N + 5M - 4G');
  assert.ok(!res.values['6A1'] || !res.values['6A1'].T);
  const codes = res.tables.flatMap(t => t.rows.map(r => r.code));
  assert.ok(!codes.includes('6A2') && codes.includes('6J'));
});

test('B2C Large: inter-state invoice above ₹2.5 lakh up to Jul 2024, above ₹1 lakh from Aug 2024 (GSTR-1 template V2.2)', () => {
  require('../billing/assets/gst-returns.js'); const VTGst = globalThis.VTGst;
  const inv = date => ({ invoiceNo: 'X-' + date, date, customer: { name: 'Buyer', stateCode: '27', state: 'Maharashtra' }, sameState: false,
    items: [{ name: 'Cover', hsn: '63079090', unit: 'NOS', qty: 150, rate: 1000, gstRate: 5, taxable: 150000 }], subtotal: 150000, igst: 7500, cgst: 0, sgst: 0, grandTotal: 157500 });
  const jul = VTGst.buildGstr1(VTGst.docsFromBillingInvoices([inv('2024-07-20')]), { gstin: O.GSTIN, stateCode: '09', period: '2024-07' }).json;
  const aug = VTGst.buildGstr1(VTGst.docsFromBillingInvoices([inv('2024-08-05')]), { gstin: O.GSTIN, stateCode: '09', period: '2024-08' }).json;
  assert.ok(!jul.b2cl && jul.b2cs.length, '₹1.575 lakh in Jul 2024 → B2CS');
  assert.equal(aug.b2cl[0].inv[0].val, 157500, 'the same invoice in Aug 2024 → B2CL');
});

test('R5 shows what you declared in GSTR-1 Table 14 and flags it when the operator reported otherwise', () => {
  const year = CFG.years['2025-26'], fmt = CFG.formats.v2024;
  const filed = { gstin: O.GSTIN, fp: '052025', b2cs: [{ sply_ty: 'INTRA', pos: '09', typ: 'E', rt: 5, txval: 40000, camt: 1000, samt: 1000 }],
    supeco: { clttx: [{ etin: '09AAICA3918J1ZE', suppval: 40000, igst: 0, cgst: 1000, sgst: 1000, cess: 0 }] } };
  const res = G.build({ year, format: fmt, gstin: O.GSTIN, stateCode: '09', settings: {}, ecoPan: { AMAZON: 'AAICA3918J' },
    books: { gstr1: {}, purchases: [], eco: { AMAZON: { '2025-05': 40000 } } }, tcs: { AMAZON: { '2025-05': { net: 30000 } } },
    filed: { gstr1: [{ months: ['2025-05'], json: filed }] } });
  const r = res.recon.checks.R5.rows[0];
  assert.equal(r.t14, 40000); assert.match(r.note, /GSTR-1 Table 14: ₹40,000/);
  assert.ok(res.mismatches.some(i => i.check === 'R5' && /declared ₹40,000 in GSTR-1 Table 14, the operator reported ₹30,000/.test(i.detail)));
});
