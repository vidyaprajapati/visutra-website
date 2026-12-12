// GSTR-9 data preparation: tables from your data, applicability, and every reconciliation check (R1–R7).
// Uses the sample year in fixtures/gstr9-sample.js, which plants one mistake for each check.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
require('../billing/assets/gst-returns.js');
const VTGst = globalThis.VTGst;
const G = require('../billing/assets/gstr9-engine.js');
const CFG = require('../billing/assets/gstr9-config.json');
const S = require('./fixtures/gstr9-sample.js');
const YEAR = CFG.years['2025-26'], FORMAT = CFG.formats[YEAR.format];
const months = G.fyMonths(YEAR);

function booksByMonth(invoices, imports) {
  const gstr1 = {}, eco = {};
  months.forEach(m => {
    const b = G.booksMonth(VTGst, { invoices: invoices.filter(i => i.date.slice(0, 7) === m), imports, month: m, gstin: S.SELLER.gstin, stateCode: '09' });
    gstr1[m] = b.json;
    Object.keys(b.eco).forEach(e => { (eco[e] = eco[e] || {})[m] = b.eco[e]; });
  });
  return { gstr1, eco };
}
function sampleCtx(over) {
  const books = booksByMonth(S.invoices, S.imports);
  const filedOf = (m, fix) => { const j = JSON.parse(JSON.stringify(books.gstr1[m])); if (fix) fix(j); return { months: [m], json: j, file: 'GSTR1_' + m + '.json' }; };
  const filed = { gstr1: [
    filedOf('2025-04'), filedOf('2025-05'),
    filedOf('2025-06', j => { delete j.hsn; }),                                                    // R6
    filedOf('2025-08', j => { j.b2b = (j.b2b || []).map(s => Object.assign({}, s, { inv: s.inv.filter(i => i.inum !== 'VT/25-26/0004') })).filter(s => s.inv.length); })  // R1
  ] };
  return Object.assign({ year: YEAR, format: FORMAT, months, gstin: S.SELLER.gstin, stateCode: '09', today: '2026-12-11',
    books: { gstr1: books.gstr1, purchases: S.purchases, eco: books.eco }, filed, gstr3b: S.gstr3b, twoB: S.twoB, tcs: S.tcs, manual: S.manual, settings: {} }, over || {});
}
const row = (res, code) => { for (const t of res.tables) for (const r of t.rows) if (r.code === code) return r.vals; throw new Error('no row ' + code); };
const issuesOf = (res, check) => res.mismatches.filter(i => i.check === check);

test('config: every year points at a layout, every formula uses real rows, limits are not in the code', () => {
  Object.entries(CFG.years).forEach(([fy, y]) => {
    assert.ok(CFG.formats[y.format], fy);
    ['start', 'end', 'dueDate', 'itcCutoff', 'optionalUpTo', 'gstr9cAbove', 'tcsRatePct', 'tolerance'].forEach(k => assert.ok(y[k] != null, fy + ' ' + k));
  });
  assert.deepEqual([YEAR.optionalUpTo, YEAR.gstr9cAbove, YEAR.dueDate, YEAR.tcsRatePct], [20000000, 50000000, '2026-12-31', 0.5]);
  const codes = new Set(); FORMAT.parts.forEach(p => p.tables.forEach(t => (t.rows || []).forEach(r => codes.add(r.code))));
  FORMAT.parts.forEach(p => p.tables.forEach(t => (t.rows || []).forEach(r => {
    (r.formula || '').match(/[0-9A-Z_]+/g)?.forEach(c => assert.ok(codes.has(c), r.code + ' uses ' + c));
    (r.of || []).forEach(c => assert.ok(codes.has(c), r.code + ' sums ' + c));
  })));
  ['6A1', '6A2', '7A1', '7A2', '8H1', '4G1', '5C1', '6M'].forEach(c => assert.ok(codes.has(c), 'FY 2024-25 revision row ' + c));
  const src = require('fs').readFileSync(path.join(__dirname, '../billing/assets/gstr9-engine.js'), 'utf8');
  assert.doesNotMatch(src, /20000000|50000000|2,00,00,000/, 'thresholds only in the config');
});

test('a new year needs only a config entry', () => {
  const next = Object.assign({}, YEAR, { label: 'FY 2026-27', start: '2026-04-01', end: '2027-03-31', dueDate: '2027-12-31' });
  const ms = G.fyMonths(next);
  assert.deepEqual([ms[0], ms[11], ms.length], ['2026-04', '2027-03', 12]);
  const r = G.build({ year: next, format: FORMAT, gstin: S.SELLER.gstin, stateCode: '09', books: { gstr1: {}, purchases: [] } });
  assert.equal(r.applicability.level, 'optional');
});

test('Part II: own invoices + marketplaces in the right rows; returns netted in 4A, not 4I; TCS is not tax', () => {
  const res = G.build(sampleCtx());
  // 4A B2C = Amazon 50,000 + Meesho 35,000 (40,000 − 5,000 returns) + Flipkart 15,000 + walk-in 5,000
  assert.equal(row(res, '4A').T, 105000);
  assert.equal(row(res, '4I').T, 0, 'marketplace B2C returns are netted in 4A');
  // 4B B2B = INV-1 10,000 + INV-2 20,000 (INV-4 August was NOT filed, and filed GSTR-1 wins for August)
  assert.equal(row(res, '4B').T, 30000);
  assert.equal(row(res, '4B').I, 2400);
  assert.deepEqual([row(res, '4B').C, row(res, '4B').S], [250, 250]);
  // tax in 4N = the GST on those sales only (TCS at 0.5% is never added)
  const n = row(res, '4N');
  assert.equal(n.T, 135000);
  const expectedTax = 105000 * 0.05 + 10000 * 0.05 + 20000 * 0.12;
  assert.equal(Math.round(n.I + n.C + n.S), Math.round(expectedTax));
  assert.equal(row(res, '5N').T, 135000, 'total turnover');
  assert.equal(res.sources['2025-08'], 'filed'); assert.equal(res.sources['2025-07'], 'books');
});

test('Part III: ITC from GSTR-3B, 6B from books, 8A from GSTR-2B, 6J and 8D differences', () => {
  const res = G.build(sampleCtx());
  assert.deepEqual([row(res, '6A').C, row(res, '6A').S], [950, 950], 'sum of 3B Table 4A');
  assert.deepEqual([row(res, '6B_IN').I, row(res, '6B_IN').C, row(res, '6B_IN').S], [1200, 500, 500], 'eligible purchase ITC (tailor bill has no GSTIN)');
  assert.deepEqual([row(res, '8A').I, row(res, '8A').C], [540, 500]);
  assert.deepEqual([row(res, '8B').I, row(res, '8B').C], [1200, 500]);
  assert.deepEqual([row(res, '8D').I, row(res, '8D').C], [-660, 0]);
  assert.equal(row(res, '6J').I, 1200, '6I − 6A2: IGST 1,200 in books, none claimed in 3B');
  // moving ITC to capital goods / input services keeps the total the same
  const res2 = G.build(sampleCtx({ manual: { '6B_IS': { C: 100, S: 100 } } }));
  assert.equal(row(res2, '6B_IN').C, 400); assert.equal(row(res2, '6I').C, 500);
});

test('applicability banner follows PAN-level turnover and the limits in the config', () => {
  assert.equal(G.build(sampleCtx()).applicability.level, 'optional');
  assert.match(G.build(sampleCtx()).applicability.text, /optional.*15\/2025-CT/);
  assert.equal(G.build(sampleCtx({ settings: { otherPanTurnover: 2.5e7 } })).applicability.level, 'mandatory', 'other GSTINs under the PAN count');
  const big = G.build(sampleCtx({ settings: { otherPanTurnover: 6e7 } }));
  assert.equal(big.applicability.level, 'gstr9c'); assert.match(big.applicability.text, /GSTR-9C/);
  const strict = G.build(sampleCtx({ year: Object.assign({}, YEAR, { optionalUpTo: 1000 }) }));
  assert.equal(strict.applicability.level, 'mandatory', 'limit read from config');
});

test('R1 books vs filed GSTR-1: catches the B2B invoice missing in GSTR-1, with the right action', () => {
  const res = G.build(sampleCtx()), c = res.recon.checks.R1;
  assert.equal(c.rows.find(r => r.period === 'Aug 2025').status, 'bad');
  assert.equal(c.rows.find(r => r.period === 'Apr 2025').status, 'ok');
  assert.equal(c.rows.find(r => r.period === 'Jul 2025').status, 'na', 'no filed file → no badge');
  const i = issuesOf(res, 'R1').find(x => /0004/.test(x.ref));
  assert.ok(i); assert.match(i.action, /Table 4B.*DRC-03/, 'after the amendment cut-off');
  const before = G.build(sampleCtx({ today: '2026-10-01' }));
  assert.match(issuesOf(before, 'R1').find(x => /0004/.test(x.ref)).action, /GSTR-1 filed by 30 Nov 2026.*Table 10/);
});

test('R2 GSTR-1 vs GSTR-3B 3.1 and R3 books ITC vs GSTR-3B Table 4', () => {
  const res = G.build(sampleCtx());
  assert.equal(res.recon.checks.R2.rows.find(r => r.period === 'May 2025').status, 'bad');
  assert.equal(res.recon.checks.R2.rows.find(r => r.period === 'Apr 2025').status, 'ok');
  assert.match(issuesOf(res, 'R2')[0].action, /DRC-03/);
  assert.equal(res.recon.checks.R3.rows.find(r => r.period === 'Apr 2025').status, 'bad');
  assert.equal(res.recon.checks.R3.rows.find(r => r.period === 'May 2025').status, 'ok');
  assert.match(issuesOf(res, 'R3').find(i => i.period === 'Apr 2025').action, /Table 7H/);
});

test('R4 GSTR-3B vs GSTR-2B: missing in 2B, missing in books, and the 30 Nov 2026 warning', () => {
  const res = G.build(sampleCtx()), inv = res.recon.checks.R4.invoices;
  assert.equal(inv.summary.matched, 1);
  assert.equal(inv.summary['missing-in-2b'], 1);
  assert.equal(inv.summary['missing-in-books'], 1);
  const miss2b = issuesOf(res, 'R4').find(i => /SS-55/.test(i.detail));
  assert.match(miss2b.action, /not eligible.*Table 7H/);
  const missBooks = issuesOf(res, 'R4').find(i => /XY-9/.test(i.detail));
  assert.match(missBooks.action, /30 Nov 2026.*lapsed.*8E/);
  assert.equal(res.recon.checks.R4.status, 'bad');
});

test('R5 marketplace sales vs TCS: implied value uses the 0.5% rate from the config', () => {
  const res = G.build(sampleCtx()), rows = res.recon.checks.R5.rows;
  const amz = rows.find(r => r.op === 'AMAZON'), mee = rows.find(r => r.op === 'MEESHO'), fk = rows.find(r => r.op === 'FLIPKART');
  assert.deepEqual([amz.a, amz.b, amz.status], [50000, 50000, 'ok']);
  assert.deepEqual([mee.a, mee.b, mee.status], [35000, 50000, 'bad']);
  assert.match(mee.note, /0.5%/);
  assert.equal(fk.status, 'na', 'no TCS figure entered');
  assert.match(issuesOf(res, 'R5')[0].action, /not a tax liability/);
});

test('R6 HSN summary vs Tables 4 + 5, and blank HSN codes', () => {
  const res = G.build(sampleCtx());
  assert.equal(res.recon.checks.R6.status, 'bad', 'June GSTR-1 was filed without HSN');
  assert.ok(issuesOf(res, 'R6').some(i => /no HSN code/.test(i.detail)));
  // fully consistent data → HSN matches
  const clean = G.build(sampleCtx({ filed: { gstr1: [] } }));
  assert.equal(clean.recon.checks.R6.rows[0].a, clean.recon.checks.R6.rows[0].b);
});

test('R7 tax payable vs paid: shortfall warning per head', () => {
  const res = G.build(sampleCtx()), c = res.recon.checks.R7;
  const ig = c.rows.find(r => r.period === 'IGST');
  assert.equal(ig.status, 'bad');
  assert.match(issuesOf(res, 'R7').find(i => i.ref === 'IGST').detail, /short/);
  // an override in Table 9 is respected
  const ok = G.build(sampleCtx({ manual: { t9: { igst: { payable: 600 }, cgst: { payable: 950 }, sgst: { payable: 950 } } } }));
  assert.equal(ok.recon.checks.R7.rows.find(r => r.period === 'IGST').status, 'ok');
});

test('statuses: within tolerance = matched, small = minor, else mismatch; tolerance from settings', () => {
  const s = { tolerance: 10, minorPct: 1 };
  assert.equal(G.status(1000, 1008, s), 'ok');
  assert.equal(G.status(100000, 100500, s), 'minor');
  assert.equal(G.status(1000, 1500, s), 'bad');
  assert.equal(G.status(null, 5, s), 'na');
  assert.equal(G.status(1000, 1008, { tolerance: 1, minorPct: 0 }), 'bad');
});

test('quarterly (QRMP) filers are compared per quarter', () => {
  const res = G.build(sampleCtx({ settings: { quarterly: true } }));
  assert.deepEqual(res.recon.checks.R2.rows.map(r => r.period), ['Apr 2025 – Jun 2025', 'Jul 2025 – Sep 2025', 'Oct 2025 – Dec 2025', 'Jan 2026 – Mar 2026']);
});

test('a filed quarterly GSTR-1 covers its three months', () => {
  assert.deepEqual(G.monthsOfFp('062025', true), ['2025-04', '2025-05', '2025-06']);
  assert.deepEqual(G.monthsOfFp('082025', false), ['2025-08']);
});

test('GSTR-3B pre-fill from books: 3.1 from the month\'s GSTR-1, Table 4 from purchases', () => {
  const books = booksByMonth(S.invoices, S.imports);
  const g = G.gstr3bFromBooks(books.gstr1['2025-05'], S.purchases.filter(p => p.date.startsWith('2025-05')), '09');
  assert.deepEqual([g.t31a.T, g.t31a.C, g.t4a.C, g.pay.cgst.payable], [10000, 250, 500, 250]);
});
