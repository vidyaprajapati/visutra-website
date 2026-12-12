/* VISUTRA — GSTR-9 ⇄ GST portal files, in the formats of GSTN's own offline tools.
   Source of every key below: the GSTR-9 Offline Tool v2.2 (GSTR-9_Offline_Tool_v2.2.xlsm, modules Export_JSON and
   Import_JSON) and the GSTR-3B Excel Utility V5.8 — both downloaded from gst.gov.in.

   toPortalJson(res, o)        GSTR-9 JSON to upload: portal → Annual Return → GSTR-9 → PREPARE OFFLINE → Upload
                               (exactly what the offline tool's "Generate JSON File to upload" writes; tables 6A, 8A
                               and the "paid" columns of 9 are not in it — the portal fills those itself)
   checkPortal(res, o)         the offline tool's own checks before that JSON is made (HSN list, UQC, rates …)
   fromPortalJson(j, format)   the GSTR-9 JSON the portal auto-fills from your filed returns (PREPARE OFFLINE →
                               Download) → { values: { '4A': {T,I,C,S,Ce} … }, t9, hsn17 }
   compare(res, P, o)          your GSTR-9 vs the portal's auto-filled one, row by row (check R8)
   gstr3bFromJson(j)           a GSTR-3B JSON (portal schema, e.g. from the GSTR-3B Excel Utility) → one month's grid
   gstr3bFromWorkbook(XLSX,wb) the GSTR-3B Excel Utility workbook itself → the same                                     */
(function (root) {
  'use strict';
  const num = v => { const n = Number(v); return isFinite(n) ? n : 0; };
  const r2 = n => Math.round(num(n) * 100) / 100;
  const Z = () => ({ T: 0, I: 0, C: 0, S: 0, Ce: 0 });
  const rs = n => '₹' + r2(n).toLocaleString('en-IN', { maximumFractionDigits: 2 });
  const KEY = { T: 'txval', I: 'iamt', C: 'camt', S: 'samt', Ce: 'csamt' };
  const ALL = ['T', 'I', 'C', 'S', 'Ce'], TAX = ['I', 'C', 'S', 'Ce'], IGST = ['T', 'I', 'Ce'], VAL = ['T'], CS = ['C', 'S'];

  // [json key, our row, which columns]  — order as the offline tool writes them
  const MAP = {
    table4: [['b2c', '4A', ALL], ['b2b', '4B', ALL], ['exp', '4C', IGST], ['sez', '4D', IGST], ['deemed', '4E', ALL], ['at', '4F', ALL],
      ['rchrg', '4G', ALL], ['ecom', '4G1', ALL], ['cr_nt', '4I', ALL], ['dr_nt', '4J', ALL], ['amd_pos', '4K', ALL], ['amd_neg', '4L', ALL]],
    table5: [['zero_rtd', '5A', VAL], ['sez', '5B', VAL], ['rchrg', '5C', VAL], ['ecom_14', '5C1', VAL], ['exmt', '5D', VAL], ['nil', '5E', VAL],
      ['non_gst', '5F', VAL], ['cr_nt', '5H', VAL], ['dr_nt', '5I', VAL], ['amd_pos', '5J', VAL], ['amd_neg', '5K', VAL]],
    table6: [['itc_otr', '6A1', TAX], ['ios', '6F', ['I', 'Ce']], ['isd', '6G', TAX], ['itc_clmd', '6H', TAX], ['tran1', '6K', CS], ['tran2', '6L', CS], ['other', '6M', TAX]],
    table6arr: [['supp_non_rchrg', [['ip', '6B_IN'], ['cg', '6B_CG'], ['is', '6B_IS']], TAX], ['supp_rchrg_unreg', [['ip', '6C_IN'], ['cg', '6C_CG'], ['is', '6C_IS']], TAX],
      ['supp_rchrg_reg', [['ip', '6D_IN'], ['cg', '6D_CG'], ['is', '6D_IS']], TAX], ['iog', [['ip', '6E_IN'], ['cg', '6E_CG']], ['I', 'Ce']]],
    table7: [['rule37', '7A', TAX], ['rule37A', '7A1', TAX], ['rule38', '7A2', TAX], ['rule39', '7B', TAX], ['rule42', '7C', TAX], ['rule43', '7D', TAX],
      ['sec17', '7E', TAX], ['revsl_tran1', '7F', CS], ['revsl_tran2', '7G', CS]],
    table8: [['itc_inwd_supp', '8C', TAX], ['itc_nt_availd', '8E', TAX], ['itc_nt_eleg', '8F', TAX], ['iog_taxpaid', '8G', TAX], ['iog_nxt_yr', '8H1', TAX]],
    table10: [['dbn_amd', '10', ALL], ['cdn_amd', '11', ALL], ['itc_rvsl', '12', TAX], ['itc_availd', '13', TAX]],
    table16: [['comp_supp', '16A', VAL], ['deemed_supp', '16B', ALL], ['not_returned', '16C', ALL]]
  };
  const T9 = [['iamt', 'igst'], ['camt', 'cgst'], ['samt', 'sgst'], ['csamt', 'cess'], ['intr', 'interest'], ['fee', 'latefee'], ['pen', 'penalty'], ['other', 'other']];
  const T15 = [['rfd_clmd', '15A'], ['rfd_sanc', '15B'], ['rfd_rejt', '15C'], ['rfd_pend', '15D'], ['tax_dmnd', '15E', 1], ['tax_paid', '15F', 1], ['dmnd_pend', '15G', 1]];

  const rowsOf = format => { const s = new Set(); (format.parts || []).forEach(p => (p.tables || []).forEach(t => (t.rows || []).forEach(r => s.add(r.code)))); return s; };
  const labelOf = (format, code) => { let l = ''; (format.parts || []).forEach(p => (p.tables || []).forEach(t => (t.rows || []).forEach(r => { if (r.code === code) l = r.label; }))); return l; };
  const obj = (v, cols) => { const o = {}; cols.forEach(c => { o[KEY[c]] = r2(v && v[c]); }); return o; };
  const empty = o => Object.values(o).every(x => !x);
  const fpOfYear = year => '03' + String(year.end).slice(0, 4);   // the offline tool: "03" + 20 + 26 for FY 2025-26
  const fyOfFp = fp => { const y = +String(fp).slice(-4); return (y - 1) + '-' + String(y).slice(2); };
  const isFy24 = year => String(year.start) >= '2024-04-01';
  const isFy25 = year => String(year.start) >= '2025-04-01';

  /* ---------------- GSTR-9 JSON to upload ---------------- */
  function toPortalJson(res, o) {
    const year = o.year, format = o.format, has = rowsOf(format), J = { gstin: o.gstin, fp: fpOfYear(year) };
    const shown = {}; (res.tables || []).forEach(t => (t.rows || []).forEach(r => { shown[r.code] = r.vals; }));   // table rows also carry Interest / Penalty / Late fee (Table 15)
    const V = code => Object.assign({}, (res.values || {})[code] || {}, shown[code] || {});
    const put = (table, key, v) => { (J[table] = J[table] || {})[key] = v; };
    ['table4', 'table5', 'table6', 'table7', 'table8', 'table10', 'table16'].forEach(t => MAP[t].forEach(([key, code, cols]) => {
      if (!has.has(code)) return;
      const v = obj(V(code), cols); if (!empty(v)) put(t, key, v);
    }));
    MAP.table6arr.forEach(([key, list, cols]) => {
      const arr = list.filter(([, code]) => has.has(code)).map(([ty, code]) => Object.assign({ itc_typ: ty }, obj(V(code), cols))).filter(x => !empty(Object.assign({}, x, { itc_typ: 0 })));
      if (arr.length) put('table6', key, arr);
    });
    // 7H "other reversals" is a list with a description
    if (has.has('7H')) { const v = obj(V('7H'), TAX); if (!empty(v)) put('table7', 'other', [Object.assign({ desc: String((o.manual && o.manual['7H'] && o.manual['7H'].desc) || 'Other reversals') }, v)]); }
    // 9: only "tax payable" — the portal fills what was paid from your GSTR-3B
    T9.forEach(([key, h]) => { const p = r2(res.t9 && res.t9[h] && res.t9[h].payable); if (p) put('table9', key, { txpyble: p }); });
    // 14: tax heads carry "paid"; interest carries both
    [['iamt', 'igst'], ['camt', 'cgst'], ['samt', 'sgst'], ['csamt', 'cess']].forEach(([key, h]) => { const p = r2(res.t14 && res.t14[h] && res.t14[h].paid); if (p) put('table14', key, { txpaid: p }); });
    { const i = (res.t14 && res.t14.interest) || {}; if (num(i.payable) || num(i.paid)) put('table14', 'intr', { txpyble: r2(i.payable), txpaid: r2(i.paid) }); }
    T15.forEach(([key, code, extra]) => {
      const v = V(code), x = { iamt: r2(v.I), camt: r2(v.C), samt: r2(v.S), csamt: r2(v.Ce) };
      if (extra) Object.assign(x, { intr: r2(v.INT), fee: r2(v.LF), pen: r2(v.PEN) });
      if (!empty(x)) put('table15', key, x);
    });
    const items = list => (list || []).filter(h => String(h.hsn || '').trim() && (num(h.T) || num(h.qty) || num(h.I) + num(h.C) + num(h.S))).map(h => {
      const it = { hsn_sc: String(h.hsn).trim() };
      if (!/^99/.test(it.hsn_sc)) { it.uqc = String(h.uqc || 'OTH').toUpperCase(); it.qty = r2(h.qty); }
      it.txval = r2(h.T);
      if (!isFy24(year)) it.isconcesstional = 'N';     // the old form asks "concessional rate?"; removed from FY 2024-25 (key name as GSTN spells it)
      Object.assign(it, { rt: num(h.rt), iamt: r2(h.I), camt: r2(h.C), samt: r2(h.S), csamt: r2(h.Ce) });
      return it;
    });
    const t17 = items(res.hsnOut), t18 = items(res.hsnIn);
    if (t17.length) J.table17 = { items: t17 };
    if (t18.length) J.table18 = { items: t18 };
    return J;
  }

  /* ---------------- the offline tool's checks ---------------- */
  // master: { hsn:[...], uqc:[...codes], rates:[...] } from the tool's Master sheet (gst-master.json)
  function checkPortal(res, o) {
    const year = o.year, master = o.master || {}, out = { errors: [], warnings: [] };
    const HSN = new Set(master.hsn || []), UQC = new Set(master.uqc || []), RATES = new Set((master.rates || []).map(Number));
    if (!/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(String(o.gstin || ''))) out.errors.push('GSTIN is not valid.');
    const digits = num(o.panTurnover) > 50000000 ? 6 : 4;
    [['17', res.hsnOut], ['18', res.hsnIn]].forEach(([t, list]) => (list || []).forEach(h => {
      const code = String(h.hsn || '').trim(), where = `Table ${t}, HSN ${code || '(blank)'} @ ${num(h.rt)}%`;
      if (!code) { out.errors.push(`Table ${t}: a row has no HSN code (taxable ${rs(h.T)}). Add the HSN in the product, or remove the row.`); return; }
      if (HSN.size && !HSN.has(code)) (isFy25(year) ? out.errors : out.warnings).push(`${where}: not in GSTN's HSN list${isFy25(year) ? ' — from FY 2025-26 the portal refuses it' : ''}. Check the code.`);
      if (t === '17' && !/^99/.test(code) && code.length < digits) out.warnings.push(`${where}: ${code.length} digits — at least ${digits} are needed at your turnover.`);
      if (!/^99/.test(code) && UQC.size && !UQC.has(String(h.uqc || '').toUpperCase())) out.errors.push(`${where}: unit "${h.uqc}" is not a GST unit (UQC). Use one of NOS, PCS, MTR, KGS … or OTH.`);
      if (RATES.size && !RATES.has(num(h.rt))) out.errors.push(`${where}: ${num(h.rt)}% is not a GST rate.`);
      const tax = r2(num(h.I) + num(h.C) + num(h.S)), want = r2(num(h.T) * num(h.rt) / 100);
      if (Math.abs(tax - want) > 1) out.warnings.push(`${where}: tax ${rs(tax)} is not ${num(h.rt)}% of ${rs(h.T)} (${rs(want)}).`);
    }));
    return out;
  }

  /* ---------------- the portal's auto-filled GSTR-9 ---------------- */
  function fromPortalJson(j, format) {
    if (j && j.data && j.data.table4 == null && (j.data.gstin || j.data.table6)) j = j.data;
    if (!j || (!j.table4 && !j.table6 && !j.table9)) throw new Error('not a GSTR-9 JSON (no table4 / table6 / table9)');
    const values = {}, set = (code, x, cols) => { const v = values[code] = values[code] || Z(); (cols || ALL).forEach(c => { v[c] = r2(v[c] + num(x && x[KEY[c]])); }); };
    ['table4', 'table5', 'table6', 'table7', 'table8', 'table10', 'table16'].forEach(t => MAP[t].forEach(([key, code, cols]) => { const x = (j[t] || {})[key]; if (x && !Array.isArray(x)) set(code, x, cols); }));
    MAP.table6arr.forEach(([key, list, cols]) => ((j.table6 || {})[key] || []).forEach(x => { const m = list.find(l => l[0] === x.itc_typ); if (m) set(m[1], x, cols); }));
    if (j.table6 && j.table6.itc_3b) set('6A', j.table6.itc_3b, TAX);
    if (j.table8 && j.table8.itc_2b) set('8A', j.table8.itc_2b, TAX);
    ((j.table7 || {}).other || []).forEach(x => set('7H', x, TAX));
    T15.forEach(([key, code]) => { const x = (j.table15 || {})[key]; if (x) { set(code, x, TAX); values[code].INT = r2(x.intr); values[code].LF = r2(x.fee); values[code].PEN = r2(x.pen); } });
    const t9 = {}; T9.forEach(([key, h]) => { const x = (j.table9 || {})[key] || {};
      t9[h] = { payable: r2(x.txpyble), cash: r2(x.txpaid_cash), itcI: r2(x.tax_paid_itc_iamt), itcC: r2(x.tax_paid_itc_camt), itcS: r2(x.tax_paid_itc_samt), itcCe: r2(x.tax_paid_itc_csamt) }; });
    const hsn17 = (((j.table17 || {}).items) || []).map(x => ({ hsn: String(x.hsn_sc || ''), uqc: x.uqc || '', qty: num(x.qty), rt: num(x.rt), T: r2(x.txval), I: r2(x.iamt), C: r2(x.camt), S: r2(x.samt), Ce: r2(x.csamt) }));
    return { gstin: String(j.gstin || '').toUpperCase(), fp: j.fp || '', fy: j.fp ? fyOfFp(j.fp) : '', values, t9, hsn17 };
  }

  // R8: your figures vs what the portal auto-filled from the returns you FILED
  const COMPARE = ['4A', '4B', '4C', '4D', '4E', '4F', '4G', '4G1', '4I', '4J', '4N', '5A', '5B', '5C', '5D', '5E', '5F', '5H', '5I', '6A', '6B_IN', '6C_IN', '6D_IN', '6E_IN', '8A'];
  function compare(res, P, o) {
    const format = o.format, has = rowsOf(format), tol = num(o.tolerance) || 10, minorPct = num(o.minorPct) || 1, rows = [], issues = [];
    const tax = v => r2(num(v.I) + num(v.C) + num(v.S) + num(v.Ce));
    const st = (a, b) => { const d = Math.abs(a - b); return d <= tol ? 'ok' : d <= Math.max(tol, Math.abs(b) * minorPct / 100) ? 'minor' : 'bad'; };
    const ord = { ok: 0, na: 0, minor: 1, bad: 2 }, worst = l => l.reduce((w, s) => ord[s] > ord[w] ? s : w, 'ok');
    COMPARE.filter(c => has.has(c) && (P.values[c] || (res.values || {})[c])).forEach(code => {
      const a = (res.values || {})[code] || Z(), b = P.values[code] || Z();
      const s = worst([st(num(a.T), num(b.T)), st(tax(a), tax(b))]);
      if (!num(a.T) && !num(b.T) && !tax(a) && !tax(b)) return;
      rows.push({ period: 'Table ' + code.replace('_IN', ''), a: r2(a.T), b: r2(b.T), aTax: tax(a), bTax: tax(b), status: s });
      if (s === 'ok') return;
      const label = labelOf(format, code).slice(0, 70);
      const itc = /^[68]/.test(code);
      issues.push({ check: 'R8', period: 'Table ' + code.replace('_IN', ''), ref: label,
        detail: `${label}: this page ${itc ? 'tax' : 'value'} ${rs(itc ? tax(a) : num(a.T))}, the portal's auto-filled GSTR-9 ${rs(itc ? tax(b) : num(b.T))}.`,
        cause: code === '6A' ? 'The ITC typed in your GSTR-3B grid differs from the GSTR-3B you filed.' : code === '8A' ? 'The portal takes 8A from GSTR-2B; your uploaded GSTR-2B months or purchases differ.'
          : 'The portal adds up the GSTR-1 you FILED; your books differ (invoices missed or added, returns in another month, amendments).',
        action: code === '6A' || code === '8A' ? 'The portal\'s figure is the one that will be filed (this row can\'t be edited there). Correct your GSTR-3B grid / GSTR-2B uploads if they are wrong.'
          : 'Find the month that differs in check R1. If the filed figure was wrong, correct it through Table 4/5 amendments or pay through DRC-03; GSTR-9 should show what is true.', severity: s });
    });
    return { check: { title: 'This page vs the portal\'s auto-filled GSTR-9', aLabel: 'This page', bLabel: 'Portal (auto-filled)', rows, status: rows.length ? worst(rows.map(r => r.status)) : 'na' }, issues };
  }

  /* ---------------- GSTR-3B ---------------- */
  const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
  const grid0 = () => { const pay = {}; ['igst', 'cgst', 'sgst', 'cess', 'interest', 'latefee'].forEach(h => { pay[h] = { payable: 0, cash: 0, itcI: 0, itcC: 0, itcS: 0, itcCe: 0 }; });
    return { t31a: Z(), t31b: Z(), t31c: Z(), t31d: Z(), t31e: Z(), t4a: Z(), t4b: Z(), pay }; };
  const fromKeys = x => ({ T: r2(x && x.txval), I: r2(x && x.iamt), C: r2(x && x.camt), S: r2(x && x.samt), Ce: r2(x && x.csamt) });
  const sumList = list => (list || []).reduce((a, x) => { const v = fromKeys(x); ALL.forEach(c => { a[c] = r2(a[c] + v[c]); }); return a; }, Z());
  function payable(g) {
    g.pay.igst.payable = r2(g.t31a.I + g.t31b.I + g.t31d.I); g.pay.cgst.payable = r2(g.t31a.C + g.t31d.C);
    g.pay.sgst.payable = r2(g.t31a.S + g.t31d.S); g.pay.cess.payable = r2(g.t31a.Ce + g.t31b.Ce + g.t31d.Ce);
    return g;
  }
  function gstr3bFromJson(j) {
    if (j && j.data && (j.data.sup_details || j.data.ret_period)) j = j.data;
    const rp = String((j && (j.ret_period || j.rtnprd || j.fp)) || '');
    if (!j || (!j.sup_details && !j.itc_elg)) throw new Error('not a GSTR-3B JSON (no sup_details / itc_elg)');
    const S = j.sup_details || j, g = grid0();
    g.t31a = fromKeys(S.osup_det); g.t31b = fromKeys(S.osup_zero); g.t31c = fromKeys(S.osup_nil_exmp); g.t31d = fromKeys(S.isup_rev); g.t31e = fromKeys(S.osup_nongst);
    g.t4a = sumList((j.itc_elg || {}).itc_avl); g.t4b = sumList((j.itc_elg || {}).itc_rev);
    const il = j.intr_ltfee || {}, t = x => r2(num(x && x.iamt) + num(x && x.camt) + num(x && x.samt) + num(x && x.csamt));
    if (t(il.intr_details)) g.pay.interest.payable = t(il.intr_details);
    if (t(il.ltfee_details)) g.pay.latefee.payable = t(il.ltfee_details);
    payable(g);
    const m = rp.match(/^(\d{2})(\d{4})$/);
    return { gstin: String(j.gstin || '').trim().toUpperCase(), period: m ? m[2] + '-' + m[1] : '', grid: g };
  }
  function gstr3bFromWorkbook(XLSX, wb) {
    const ws = wb.Sheets['GSTR-3B'] || wb.Sheets[wb.SheetNames.find(n => /3b/i.test(n))];
    if (!ws) throw new Error('no "GSTR-3B" sheet — is this the GSTR-3B Excel Utility?');
    const v = a => { const c = ws[a]; return c ? c.v : ''; }, row = (r, cols) => { const o = Z(); cols.forEach(([col, k]) => { o[k] = r2(v(col + r)); }); return o; };
    const g = grid0(), five = [['C', 'T'], ['D', 'I'], ['E', 'C'], ['F', 'S'], ['G', 'Ce']], four = [['C', 'I'], ['D', 'C'], ['E', 'S'], ['F', 'Ce']];
    g.t31a = row(11, five); g.t31b = row(12, five); g.t31c = row(13, five); g.t31d = row(14, five); g.t31e = row(15, five);
    [31, 32, 33, 34, 35].forEach(r => { const x = row(r, four); TAX.forEach(c => { g.t4a[c] = r2(g.t4a[c] + x[c]); }); });
    [37, 38].forEach(r => { const x = row(r, four); TAX.forEach(c => { g.t4b[c] = r2(g.t4b[c] + x[c]); }); });
    const it = row(65, four), lf = row(66, four);
    if (it.I + it.C + it.S + it.Ce) g.pay.interest.payable = r2(it.I + it.C + it.S + it.Ce);
    if (lf.C + lf.S) g.pay.latefee.payable = r2(lf.I + lf.C + lf.S + lf.Ce);
    payable(g);
    const yr = String(v('G5') || ''), mi = MONTHS.indexOf(String(v('G6') || '').trim().toLowerCase());
    let period = '';
    if (/^\d{4}-\d{2}$/.test(yr) && mi >= 0) { const y = mi + 1 >= 4 ? +yr.slice(0, 4) : +yr.slice(0, 4) + 1; period = y + '-' + String(mi + 1).padStart(2, '0'); }
    return { gstin: String(v('C5') || '').trim().toUpperCase(), period, grid: g };
  }

  const api = { toPortalJson, checkPortal, fromPortalJson, compare, gstr3bFromJson, gstr3bFromWorkbook, fpOfYear, MAP };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.VTG9Portal = api;
})(typeof window !== 'undefined' ? window : globalThis);
