// GSTR-9 ⇄ GST portal files, against GSTN's own tools: the GSTR-9 Offline Tool v2.2 (its Export_JSON / Import_JSON
// macros) and the GSTR-3B Excel Utility V5.8. The key lists below were read out of those macros.
const test = require('node:test');
const assert = require('node:assert/strict');
const XLSX = require('xlsx');
require('../billing/assets/gst-returns.js');
const VTGst = globalThis.VTGst;
const G = require('../billing/assets/gstr9-engine.js');
const P = require('../billing/assets/gstr9-portal.js');
const I = require('../billing/assets/gstr1-import.js');
const CFG = require('../billing/assets/gstr9-config.json');
const MASTER = require('../billing/assets/gst-master.json');
const S = require('./fixtures/gstr9-sample.js');

// every key the offline tool's Export_JSON writes, per table (the JSON the portal accepts)
const TOOL_KEYS = {
  table4: ['b2c', 'b2b', 'exp', 'sez', 'deemed', 'at', 'rchrg', 'ecom', 'cr_nt', 'dr_nt', 'amd_pos', 'amd_neg'],
  table5: ['zero_rtd', 'sez', 'rchrg', 'ecom_14', 'exmt', 'nil', 'non_gst', 'cr_nt', 'dr_nt', 'amd_pos', 'amd_neg'],
  table6: ['itc_otr', 'supp_non_rchrg', 'supp_rchrg_unreg', 'supp_rchrg_reg', 'iog', 'ios', 'isd', 'itc_clmd', 'tran1', 'tran2', 'other'],
  table7: ['rule37', 'rule37A', 'rule38', 'rule39', 'rule42', 'rule43', 'sec17', 'revsl_tran1', 'revsl_tran2', 'other'],
  table8: ['itc_inwd_supp', 'itc_nt_availd', 'itc_nt_eleg', 'iog_taxpaid', 'iog_nxt_yr'],
  table9: ['iamt', 'camt', 'samt', 'csamt', 'intr', 'fee', 'pen', 'other'],
  table10: ['dbn_amd', 'cdn_amd', 'itc_rvsl', 'itc_availd'],
  table14: ['iamt', 'camt', 'samt', 'csamt', 'intr'],
  table15: ['rfd_clmd', 'rfd_sanc', 'rfd_rejt', 'rfd_pend', 'tax_dmnd', 'tax_paid', 'dmnd_pend'],
  table16: ['comp_supp', 'deemed_supp', 'not_returned'],
  table17: ['items'], table18: ['items']
};
const LEAF = new Set(['txval', 'iamt', 'camt', 'samt', 'csamt', 'itc_typ', 'txpyble', 'txpaid', 'intr', 'fee', 'pen', 'desc', 'hsn_sc', 'uqc', 'qty', 'rt', 'isconcesstional']);

const YEAR = CFG.years['2025-26'], FORMAT = CFG.formats[YEAR.format], months = G.fyMonths(YEAR);
function sampleRes(year, format, over) {
  const gstr1 = {}, eco = {};
  G.fyMonths(year).forEach(m => {
    const b = G.booksMonth(VTGst, { invoices: S.invoices.filter(i => i.date.slice(0, 7) === m), imports: S.imports, month: m, gstin: S.SELLER.gstin, stateCode: '09' });
    gstr1[m] = b.json; Object.keys(b.eco).forEach(e => { (eco[e] = eco[e] || {})[m] = b.eco[e]; });
  });
  return G.build(Object.assign({ year, format, gstin: S.SELLER.gstin, stateCode: '09', today: '2026-12-12', settings: {},
    books: { gstr1, purchases: S.purchases, eco }, gstr3b: S.gstr3b, twoB: S.twoB, tcs: S.tcs, manual: Object.assign({}, S.manual, { '7E': { C: 40, S: 40 }, '15E': { C: 100, S: 100, INT: 12 }, '16A': { T: 900 }, '5J': { T: 300 } }) }, over || {}));
}

test('config from the tool: 8B is 6(B) only from FY 2024-25; FY 2023-24 has 4G1/5C1 but not 6A1', () => {
  const rows = f => Object.fromEntries(CFG.formats[f].parts.flatMap(p => p.tables.flatMap(t => t.rows || [])).map(r => [r.code, r]));
  assert.equal(rows('v2024')['8B'].formula, '6B_IN+6B_CG+6B_IS');
  assert.equal(rows('v2017')['8B'].formula, '6B_IN+6B_CG+6B_IS+6H');
  assert.equal(CFG.years['2023-24'].format, 'v2023');
  const v23 = rows('v2023');
  assert.ok(v23['4G1'] && v23['5C1'] && !v23['6A1'] && !v23['8H1']);
  assert.deepEqual([v23['4H'].of.slice(-1)[0], v23['5N'].formula], ['4G1', '4N+5M-4G-4G1']);
  assert.ok(MASTER.hsn.length > 20000 && MASTER.hsn.includes('63079090') && MASTER.uqc.includes('NOS') && MASTER.rates.includes(40));
});

test('GSTR-9 JSON: only the keys GSTN\'s offline tool writes, with the values of this page', () => {
  const res = sampleRes(YEAR, FORMAT), J = P.toPortalJson(res, { year: YEAR, format: FORMAT, gstin: S.SELLER.gstin, manual: {} });
  assert.deepEqual([J.gstin, J.fp], [S.SELLER.gstin, '032026']);
  const walk = (o, path) => Object.entries(o).forEach(([k, v]) => {
    if (Array.isArray(v)) v.forEach(x => walk(x, path + '.' + k + '[]'));
    else if (v && typeof v === 'object') walk(v, path + '.' + k);
    else assert.ok(LEAF.has(k), 'unknown field ' + path + '.' + k);
  });
  Object.entries(J).forEach(([t, v]) => {
    if (t === 'gstin' || t === 'fp') return;
    assert.ok(TOOL_KEYS[t], 'unknown table ' + t);
    Object.keys(v).forEach(k => assert.ok(TOOL_KEYS[t].includes(k), t + '.' + k + ' is not written by the tool'));
    walk(v, t);
  });
  const v = res.values;
  assert.deepEqual(J.table4.b2c, { txval: v['4A'].T, iamt: v['4A'].I, camt: v['4A'].C, samt: v['4A'].S, csamt: v['4A'].Ce });
  assert.deepEqual(J.table5.amd_pos, { txval: 300 }, 'table 5 is value only');
  assert.equal(J.table6.supp_non_rchrg[0].itc_typ, 'ip');
  assert.ok(!('itc_3b' in J.table6) && !J.table8 || !('itc_2b' in (J.table8 || {})), '6A and 8A are the portal\'s, not uploaded');
  assert.deepEqual(J.table7.sec17, { iamt: 0, camt: 40, samt: 40, csamt: 0 });
  assert.deepEqual(J.table15.tax_dmnd, { iamt: 0, camt: 100, samt: 100, csamt: 0, intr: 12, fee: 0, pen: 0 });
  assert.deepEqual(J.table16.comp_supp, { txval: 900 });
  assert.deepEqual(Object.keys(J.table9.iamt), ['txpyble'], '9: tax payable only');
  const it = J.table17.items[0];
  assert.deepEqual(Object.keys(it), ['hsn_sc', 'uqc', 'qty', 'txval', 'rt', 'iamt', 'camt', 'samt', 'csamt'], 'no concessional flag from FY 2024-25');
  // round trip through the importer the portal's downloads use
  const back = P.fromPortalJson(J, FORMAT);
  ['4A', '4B', '5A', '6B_IN', '7E', '15E'].forEach(c => (/^[67]|^15/.test(c) ? ['I', 'C', 'S', 'Ce'] : c === '5A' ? ['T'] : ['T', 'I', 'C', 'S', 'Ce']).forEach(k => assert.equal(back.values[c] ? back.values[c][k] || 0 : 0, (v[c] || {})[k] || 0, c + '.' + k)));
});

test('old years: no 4G1 before FY 2023-24, "concessional rate" flag on Table 17 before FY 2024-25', () => {
  const y22 = CFG.years['2022-23'], y23 = CFG.years['2023-24'];
  const r23 = sampleRes(y23, CFG.formats.v2023, { manual: { '4G1': { T: 500, C: 10, S: 10 } } });
  const J23 = P.toPortalJson(r23, { year: y23, format: CFG.formats.v2023, gstin: S.SELLER.gstin });
  assert.equal(J23.fp, '032024');
  assert.deepEqual(J23.table4.ecom, { txval: 500, iamt: 0, camt: 10, samt: 10, csamt: 0 });
  const r22 = sampleRes(y22, CFG.formats.v2017, { manual: { '4G1': { T: 500 }, '6A1': { I: 5 } } });
  const J22 = P.toPortalJson(r22, { year: y22, format: CFG.formats.v2017, gstin: S.SELLER.gstin });
  assert.ok(!J22.table4 || !J22.table4.ecom); assert.ok(!J22.table6 || !J22.table6.itc_otr);
  const hsnRes = { values: {}, t9: {}, t14: {}, hsnOut: [{ hsn: '63079090', uqc: 'NOS', qty: 3, rt: 5, T: 100, C: 2.5, S: 2.5 }, { hsn: '998599', uqc: 'OTH', qty: 0, rt: 18, T: 50, I: 9 }] };
  const J = P.toPortalJson(hsnRes, { year: y22, format: CFG.formats.v2017, gstin: S.SELLER.gstin });
  assert.equal(J.table17.items[0].isconcesstional, 'N');
  assert.ok(!('uqc' in J.table17.items[1]) && !('qty' in J.table17.items[1]), 'services (99…) have no UQC or quantity');
});

test('the tool\'s checks: HSN list (blocking from FY 2025-26), UQC, rate, tax = rate × value', () => {
  const res = { hsnOut: [
    { hsn: '63079090', uqc: 'NOS', rt: 5, T: 1000, C: 25, S: 25 },          // fine
    { hsn: '63079999', uqc: 'NOS', rt: 5, T: 100, C: 2.5, S: 2.5 },          // not in GSTN's list
    { hsn: '6307', uqc: 'PIECE', rt: 13, T: 100, C: 9, S: 9 },              // bad unit, bad rate, tax ≠ 13%
    { hsn: '', uqc: 'NOS', rt: 5, T: 10 }], hsnIn: [] };
  const c25 = P.checkPortal(res, { year: YEAR, master: MASTER, gstin: S.SELLER.gstin, panTurnover: 1e6 });
  assert.ok(c25.errors.some(e => /63079999.*not in GSTN's HSN list.*refuses/.test(e)));
  assert.ok(c25.errors.some(e => /unit "PIECE"/.test(e)) && c25.errors.some(e => /13% is not a GST rate/.test(e)) && c25.errors.some(e => /no HSN code/.test(e)));
  assert.ok(c25.warnings.some(e => /tax ₹18 is not 13%/.test(e)));
  const c24 = P.checkPortal(res, { year: CFG.years['2024-25'], master: MASTER, gstin: S.SELLER.gstin });
  assert.ok(c24.warnings.some(e => /63079999/.test(e)) && !c24.errors.some(e => /63079999/.test(e)), 'only a warning before FY 2025-26');
  const big = P.checkPortal({ hsnOut: [{ hsn: '6307', uqc: 'NOS', rt: 5, T: 100, C: 2.5, S: 2.5 }] }, { year: YEAR, master: MASTER, gstin: S.SELLER.gstin, panTurnover: 6e7 });
  assert.ok(big.warnings.some(e => /at least 6 are needed/.test(e)));
  assert.match(P.checkPortal({ hsnOut: [] }, { year: YEAR, master: MASTER, gstin: 'X' }).errors[0], /GSTIN/);
});

test('R8: the portal\'s auto-filled GSTR-9 vs this page', () => {
  const res = sampleRes(YEAR, FORMAT);
  const portal = P.toPortalJson(res, { year: YEAR, format: FORMAT, gstin: S.SELLER.gstin });
  portal.table4.b2c.txval += 5000;                                          // filed GSTR-1 had more B2C
  portal.table6.itc_3b = { iamt: 1200, camt: 900, samt: 900, csamt: 0 };    // what the filed GSTR-3B claimed
  portal.table8 = Object.assign({}, portal.table8, { itc_2b: { iamt: 540, camt: 500, samt: 500, csamt: 0 } });
  portal.table9 = { iamt: { txpyble: 100, txpaid_cash: 60, tax_paid_itc_iamt: 40 } };
  const Pj = P.fromPortalJson(portal, FORMAT);
  assert.deepEqual([Pj.fy, Pj.values['6A'].C, Pj.values['8A'].I, Pj.t9.igst.cash, Pj.t9.igst.itcI], ['2025-26', 900, 540, 60, 40]);
  const r = P.compare(res, Pj, { format: FORMAT, tolerance: 10, minorPct: 1 });
  assert.equal(r.check.status, 'bad');
  const b2c = r.check.rows.find(x => x.period === 'Table 4A');
  assert.deepEqual([b2c.b - b2c.a, b2c.status], [5000, 'bad']);
  assert.ok(r.issues.some(i => i.period === 'Table 4A' && /GSTR-1 you FILED/.test(i.cause)));
  const a6 = r.issues.find(i => i.period === 'Table 6A');
  assert.ok(a6 && /GSTR-3B you filed/.test(a6.cause) && /can't be edited there/.test(a6.action));
  assert.equal(r.check.rows.find(x => x.period === 'Table 4B').status, 'ok');
  assert.throws(() => P.fromPortalJson({ hello: 1 }), /not a GSTR-9 JSON/);
});

test('GSTR-3B: the utility\'s JSON and its workbook fill a month', () => {
  const j = { gstin: S.SELLER.gstin, ret_period: '052025', sup_details: {
      osup_det: { txval: 8000, iamt: 0, camt: 200, samt: 200, csamt: 0 }, osup_zero: { txval: 1000, iamt: 50, camt: 0, samt: 0, csamt: 0 },
      osup_nil_exmp: { txval: 300, iamt: 0, camt: 0, samt: 0, csamt: 0 }, isup_rev: { txval: 500, iamt: 0, camt: 12.5, samt: 12.5, csamt: 0 }, osup_nongst: { txval: 0, iamt: 0, camt: 0, samt: 0, csamt: 0 } },
    itc_elg: { itc_avl: [{ ty: 'IMPG', iamt: 0, camt: 0, samt: 0, csamt: 0 }, { ty: 'ISRC', iamt: 0, camt: 12.5, samt: 12.5, csamt: 0 }, { ty: 'OTH', iamt: 540, camt: 500, samt: 500, csamt: 0 }],
      itc_rev: [{ ty: 'RUL', iamt: 0, camt: 10, samt: 10, csamt: 0 }, { ty: 'OTH', iamt: 0, camt: 0, samt: 0, csamt: 0 }] },
    intr_ltfee: { intr_details: { iamt: 0, camt: 5, samt: 5, csamt: 0 }, ltfee_details: { camt: 50, samt: 50 } } };
  const r = P.gstr3bFromJson(j);
  assert.deepEqual([r.period, r.gstin], ['2025-05', S.SELLER.gstin]);
  assert.deepEqual([r.grid.t31a.C, r.grid.t31b.I, r.grid.t31c.T, r.grid.t31d.C, r.grid.t4a.I, r.grid.t4a.C, r.grid.t4b.C], [200, 50, 300, 12.5, 540, 512.5, 10]);
  assert.deepEqual([r.grid.pay.igst.payable, r.grid.pay.cgst.payable, r.grid.pay.interest.payable, r.grid.pay.latefee.payable], [50, 212.5, 10, 100]);
  assert.deepEqual(Object.keys(r.grid).sort(), Object.keys(G.emptyGrid()).sort(), 'same shape as the grid');
  // the GSTR-3B Excel Utility: same cells as GSTN's sheet (GSTIN C5, year G5, month G6, 3.1 rows 11-15, 4A rows 31-35, 4B 37-38, 5.1 rows 65-66)
  const ws = {}; const put = (a, v) => { ws[a] = { t: typeof v === 'number' ? 'n' : 's', v }; };
  put('C5', S.SELLER.gstin); put('G5', '2025-26'); put('G6', 'January');
  [['C', 8000], ['E', 200], ['F', 200]].forEach(([c, v]) => put(c + '11', v)); put('C13', 300); put('D35', 100); put('E35', 100); put('D37', 5); put('E37', 5); put('D65', 3); put('E65', 3);
  ws['!ref'] = 'A1:K90';
  const wb = { SheetNames: ['Help Instructions ', 'GSTR-3B'], Sheets: { 'Help Instructions ': {}, 'GSTR-3B': ws } };
  const w = P.gstr3bFromWorkbook(XLSX, wb);
  assert.deepEqual([w.period, w.grid.t31a.T, w.grid.t31a.C, w.grid.t31c.T, w.grid.t4a.C, w.grid.t4b.S, w.grid.pay.interest.payable, w.grid.pay.cgst.payable], ['2026-01', 8000, 200, 300, 100, 5, 6, 200]);
  assert.throws(() => P.gstr3bFromJson({ x: 1 }), /not a GSTR-3B JSON/);
});
