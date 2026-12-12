/* VISUTRA — GSTR-9 (annual return) data preparation engine.
   Pure functions, no page and no database: the GSTR-9 page (billing/gstr9.html) loads the data and calls these;
   the tests call them directly. Uses the shared GST engine (VTGst, billing/assets/gst-returns.js) only through
   the GSTR-1 JSON it builds - one month = one GSTR-1 JSON in the portal format.

   Input ("ctx") — everything already in plain objects:
     fy        '2025-26'           year       the year entry of gstr9-config.json
     format    the layout          gstin, stateCode ('09')
     months    ['2025-04', … '2026-03']
     books     { gstr1: { 'YYYY-MM': <GSTR-1 JSON built from Billing + marketplace imports> },
                 purchases: [{ id, date, gstin, name, no, rchrg, itcEligible, items:[{ rate, taxable, cess, hsn, qty, unit }] }],
                 eco: { AMAZON: { 'YYYY-MM': taxable }, … } }                      marketplace sales per operator
     filed     { gstr1: [{ months:['2025-04'], json:<portal GSTR-1 JSON>, file }] } uploaded filed GSTR-1
     gstr3b    { 'YYYY-MM': { t31a, t31b, t31c, t31d, t31e, t4a, t4b, pay:{ igst:{ itcI, itcC, itcS, itcCe, cash }, …, interest, latefee } } }
     twoB      [{ period:'YYYY-MM', rows:[ VTGst.parse2bJson rows ] }]           uploaded GSTR-2B
     tcs       { AMAZON: { 'YYYY-MM': { net, tax } }, … }                         net value / TCS from the portal
     manual    { '4F': { T, I, C, S, Ce }, …, t9: { igst:{ …overrides } }, t14:{…}, other: { panTurnover } }
     settings  { tolerance, minorPct, otherPanTurnover }
   Output of build(ctx): { tables, t9, t14, hsnOut, hsnIn, turnover, applicability, recon, mismatches, sources } */
(function (root) {
  'use strict';
  const r2 = n => Math.round((Number(n) || 0) * 100) / 100;
  const num = v => { const n = Number(v); return isFinite(n) ? n : 0; };
  const Z = () => ({ T: 0, I: 0, C: 0, S: 0, Ce: 0 });
  const add = (a, b, sign) => { sign = sign == null ? 1 : sign; ['T', 'I', 'C', 'S', 'Ce'].forEach(k => { a[k] = (a[k] || 0) + sign * num(b && b[k]); }); return a; };
  const round = o => { const x = {}; Object.keys(o).forEach(k => { x[k] = typeof o[k] === 'number' ? r2(o[k]) : o[k]; }); return x; };
  const taxOf = o => r2(num(o.I) + num(o.C) + num(o.S) + num(o.Ce));
  const rs = n => (num(n) < 0 ? '−' : '') + '₹' + Math.abs(r2(n)).toLocaleString('en-IN', { maximumFractionDigits: 2 });   // ₹1,23,456.5 in messages
  const HEADS = ['igst', 'cgst', 'sgst', 'cess'];
  const H2K = { igst: 'I', cgst: 'C', sgst: 'S', cess: 'Ce' };

  /* ---------------- financial-year helpers ---------------- */
  function fyMonths(year) {
    // start → end (FY 2017-18 starts 1 Jul 2017, so it has 9 months); 12 at most
    const [y, m] = year.start.split('-').map(Number), last = String(year.end || '').slice(0, 7), out = [];
    for (let i = 0; i < 12; i++) {
      const d = new Date(y, m - 1 + i, 1), k = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
      if (last && k > last) break; out.push(k);
    }
    return out;
  }
  // TCS rate(s) in force during a month: [] before TCS began (Oct 2018); two rates in the month it changed (Jul 2024)
  function tcsPcts(year, m) {
    const list = (year.tcsRates || []).slice().sort((a, b) => a.from.localeCompare(b.from));
    if (!list.length) return num(year.tcsRatePct) ? [num(year.tcsRatePct)] : [];
    const first = m + '-01', endM = m + '-31', out = [];
    list.forEach((r, i) => {
      const to = list[i + 1] ? list[i + 1].from : '9999-12-31';      // rate r runs [from, to)
      if (r.from <= endM && to > first) out.push(num(r.pct));
    });
    return out;
  }
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const monthLabel = m => { const [y, mm] = String(m).split('-'); return MON[+mm - 1] + ' ' + y; };
  const periodLabel = ms => ms.length === 1 ? monthLabel(ms[0]) : monthLabel(ms[0]) + ' – ' + monthLabel(ms[ms.length - 1]);
  // GSTR-1 'fp' (MMYYYY) → the months it covers; a quarterly return carries the quarter's last month
  function monthsOfFp(fp, quarterly) {
    const m = String(fp || '').match(/^(\d{2})(\d{4})$/); if (!m) return [];
    const last = m[2] + '-' + m[1];
    if (!quarterly) return [last];
    const [y, mm] = [+m[2], +m[1]];
    return [2, 1, 0].map(k => { const d = new Date(y, mm - 1 - k, 1); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'); });
  }
  function ddmmyyyyToIso(s) { const m = String(s || '').match(/^(\d{2})-(\d{2})-(\d{4})$/); return m ? `${m[3]}-${m[2]}-${m[1]}` : String(s || '').slice(0, 10); }

  /* ---------------- one GSTR-1 JSON → GSTR-9 buckets ----------------
     Works for the JSON our tool builds AND for a GSTR-1 JSON downloaded from the portal (same schema). */
  function gstr1Summary(J) {
    J = J || {};
    const B = { b2c: Z(), b2b: Z(), sezWp: Z(), deemed: Z(), expWp: Z(), b2bRcm: Z(), sezWop: Z(), expWop: Z(), nil: Z(), exempt: Z(), nongst: Z(),
      cnTax: Z(), dnTax: Z(), cnNoTax: Z(), dnNoTax: Z(), invoices: [], hsn: [], amendments: 0 };
    const det = it => { const d = it.itm_det || it; return { T: num(d.txval), I: num(d.iamt), C: num(d.camt), S: num(d.samt), Ce: num(d.csamt), rt: num(d.rt) }; };
    if (J.__vt_totals) {          // a filed GSTR-1 known only by its totals: no invoice list to compare
      const T = J.__vt_totals; B.noDetail = true;
      Object.keys(T).forEach(k => { if (B[k] && !Array.isArray(B[k])) add(B[k], T[k]); });
    }
    (J.b2b || []).forEach(s => (s.inv || []).forEach(inv => {
      const typ = String(inv.inv_typ || 'R').toUpperCase(), rcm = String(inv.rchrg || 'N').toUpperCase() === 'Y';
      const tot = Z();
      (inv.itms || []).forEach(it => {
        const d = det(it);
        const bucket = rcm ? B.b2bRcm : typ === 'SEWP' ? B.sezWp : typ === 'SEWOP' ? B.sezWop : typ === 'DE' ? B.deemed : B.b2b;
        if (rcm || typ === 'SEWOP') add(bucket, { T: d.T }); else add(bucket, d);
        add(tot, d);
      });
      B.invoices.push({ ctin: String(s.ctin || '').toUpperCase(), no: String(inv.inum || ''), date: ddmmyyyyToIso(inv.idt), T: r2(tot.T), tax: taxOf(tot), rcm, typ });
    }));
    (J.b2cl || []).forEach(s => (s.inv || []).forEach(inv => (inv.itms || []).forEach(it => add(B.b2c, det(it)))));
    (J.b2cs || []).forEach(x => add(B.b2c, det(x)));
    (J.exp || []).forEach(e => (e.inv || []).forEach(inv => (inv.itms || []).forEach(it => {
      const d = det(it); if (String(e.exp_typ).toUpperCase() === 'WOPAY') add(B.expWop, { T: d.T }); else add(B.expWp, d);
    })));
    ((J.nil && J.nil.inv) || []).forEach(x => { B.nil.T += num(x.nil_amt); B.exempt.T += num(x.expt_amt); B.nongst.T += num(x.ngsup_amt); });
    const note = (nt, typHint) => {
      const typ = String(nt.ntty || nt.typ || '').toUpperCase().slice(0, 1), noTax = /WOPAY|SEWOP/.test(String(typHint || nt.inv_typ || nt.typ || '').toUpperCase());
      (nt.itms || []).forEach(it => {
        const d = det(it), zero = noTax || !d.rt;
        const target = typ === 'D' ? (zero ? B.dnNoTax : B.dnTax) : (zero ? B.cnNoTax : B.cnTax);
        add(target, zero ? { T: d.T } : d);
      });
    };
    (J.cdnr || []).forEach(s => (s.nt || []).forEach(nt => note(nt, nt.inv_typ)));
    (J.cdnur || []).forEach(nt => note(nt, nt.typ));
    ['b2ba', 'b2cla', 'b2csa', 'cdnra', 'cdnura', 'expa'].forEach(k => { if ((J[k] || []).length) B.amendments += J[k].length; });
    // Table 14 (from Oct 2022): supplies through e-commerce operators who collect TCS — net value per operator GSTIN
    B.eco14 = {};
    (((J.supeco || {}).clttx) || []).forEach(x => { const e = String(x.etin || '').toUpperCase(); if (e) B.eco14[e] = r2((B.eco14[e] || 0) + num(x.suppval)); });
    const hsnLists = J.hsn ? [].concat(J.hsn.data || [], J.hsn.hsn_b2b || [], J.hsn.hsn_b2c || []) : [];
    B.hsn = hsnLists.map(h => ({ hsn: String(h.hsn_sc || '').trim(), desc: h.desc || '', uqc: h.uqc || 'OTH', rt: num(h.rt), qty: num(h.qty),
      T: num(h.txval), I: num(h.iamt), C: num(h.camt), S: num(h.samt), Ce: num(h.csamt) }));
    // totals used by the checks
    B.taxed = round(add(add(add(add(add(Z(), B.b2c), B.b2b), B.sezWp), B.deemed), B.expWp));
    B.taxedNet = round(add(add(Object.assign({}, B.taxed), B.cnTax, -1), B.dnTax));
    B.zero = round(add(add(Z(), B.expWop), B.sezWop));
    Object.keys(B).forEach(k => { if (B[k] && typeof B[k] === 'object' && !Array.isArray(B[k])) B[k] = round(B[k]); });
    return B;
  }
  function sumSummaries(list) {
    const S = gstr1Summary({});
    list.forEach(b => {
      Object.keys(S).forEach(k => { if (k !== 'eco14' && S[k] && typeof S[k] === 'object' && !Array.isArray(S[k])) add(S[k], b[k]); });
      S.invoices = S.invoices.concat(b.invoices); S.hsn = S.hsn.concat(b.hsn); S.amendments += b.amendments; if (b.noDetail) S.noDetail = true;
      Object.keys(b.eco14 || {}).forEach(e => { S.eco14[e] = r2((S.eco14[e] || 0) + b.eco14[e]); });
    });
    Object.keys(S).forEach(k => { if (S[k] && typeof S[k] === 'object' && !Array.isArray(S[k])) S[k] = round(S[k]); });
    return S;
  }

  /* ---------------- purchases (books) → ITC buckets per month ---------------- */
  function purchaseItc(p, stateCode) {
    const inter = p.inter != null ? !!p.inter : (p.gstin ? String(p.gstin).slice(0, 2) !== stateCode : false);
    const o = { T: 0, I: 0, C: 0, S: 0, Ce: 0 };
    (p.items || []).forEach(it => {
      const rt = num(it.rate), tx = num(it.taxable), tax = r2(tx * rt / 100);
      o.T += tx; o.Ce += num(it.cess);
      if (inter) o.I += tax; else { const h = r2(tax / 2); o.C += h; o.S += r2(tax - h); }
    });
    return round(o);
  }
  function booksItc(purchases, months, stateCode) {
    const byMonth = {}; months.forEach(m => { byMonth[m] = { elig: Z(), rcmReg: Z(), rcmUnreg: Z(), inelig: Z(), all: Z() }; });
    const inFy = [];
    (purchases || []).forEach(p => {
      if (p.deleted) return;
      const m = String(p.date || '').slice(0, 7); if (!byMonth[m]) return;
      const v = purchaseItc(p, stateCode), b = byMonth[m];
      inFy.push(Object.assign({ itc: v, month: m }, p));
      add(b.all, v);
      if (p.itcEligible === false) add(b.inelig, v);
      else if (p.rchrg) add(p.gstin ? b.rcmReg : b.rcmUnreg, v);
      else if (p.gstin) add(b.elig, v);
      else add(b.inelig, v);     // no supplier GSTIN → no ITC
    });
    return { byMonth, list: inFy };
  }

  /* ---------------- status of one comparison ---------------- */
  function status(a, b, settings) {
    if (a == null || b == null) return 'na';
    const d = Math.abs(r2(a - b)), tol = num(settings.tolerance), minor = Math.max(Math.abs(a), Math.abs(b)) * num(settings.minorPct) / 100;
    return d <= tol ? 'ok' : d <= Math.max(minor, tol) ? 'minor' : 'bad';
  }
  const worst = list => list.includes('bad') ? 'bad' : list.includes('minor') ? 'minor' : list.every(s => s === 'na') ? 'na' : 'ok';

  /* ---------------- main ---------------- */
  function build(ctx) {
    const year = ctx.year, months = ctx.months || fyMonths(year), st = String(ctx.stateCode || '').padStart(2, '0');
    const settings = Object.assign({ tolerance: year.tolerance, minorPct: year.minorPct, otherPanTurnover: 0 }, ctx.settings || {});
    const manual = ctx.manual || {}, g3 = ctx.gstr3b || {};
    const today = ctx.today || new Date().toISOString().slice(0, 10);

    // --- outward: books per month, filed per filing period ---
    const bookSum = {}; months.forEach(m => { bookSum[m] = gstr1Summary((ctx.books && ctx.books.gstr1 || {})[m]); });
    const filedList = ((ctx.filed && ctx.filed.gstr1) || []).map(f => ({ months: f.months.filter(m => months.includes(m)), file: f.file || '', sum: gstr1Summary(f.json) })).filter(f => f.months.length);
    const filedMonth = {}; filedList.forEach(f => f.months.forEach(m => { filedMonth[m] = f; }));
    // GSTR-9 Part II follows what was FILED (the portal fills it from GSTR-1); months without an upload use your books
    const sources = {};
    const used = [];
    const seen = new Set();
    months.forEach(m => {
      const f = filedMonth[m];
      if (f) { if (!seen.has(f)) { seen.add(f); used.push(f.sum); } sources[m] = 'filed'; }
      else { used.push(bookSum[m]); sources[m] = 'books'; }
    });
    const O = sumSummaries(used);

    // --- inward (books) ---
    const BI = booksItc(ctx.books && ctx.books.purchases, months, st);
    const itcBooks = { elig: Z(), rcmReg: Z(), rcmUnreg: Z(), inelig: Z() };
    months.forEach(m => ['elig', 'rcmReg', 'rcmUnreg', 'inelig'].forEach(k => add(itcBooks[k], BI.byMonth[m][k])));
    Object.keys(itcBooks).forEach(k => { itcBooks[k] = round(itcBooks[k]); });

    // --- GSTR-3B grid totals ---
    const g3tot = { t31a: Z(), t31b: Z(), t31c: Z(), t31d: Z(), t31e: Z(), t4a: Z(), t4b: Z() }, g3months = [];
    months.forEach(m => { const x = g3[m]; if (!x) return; g3months.push(m); Object.keys(g3tot).forEach(k => add(g3tot[k], x[k])); });
    Object.keys(g3tot).forEach(k => { g3tot[k] = round(g3tot[k]); });
    const has3b = g3months.length > 0;

    // --- GSTR-2B ---
    const twoBRows = [];
    (ctx.twoB || []).forEach(u => (u.rows || []).forEach(r => twoBRows.push(Object.assign({ period: u.period }, r))));
    const fyStart = year.start, fyEnd = year.end;
    const twoBIn = twoBRows.filter(r => r.date >= fyStart && r.date <= fyEnd);
    const twoBItc = round(twoBIn.filter(r => r.itcAvailable !== false && !r.rchrg).reduce((a, r) => add(a, { I: r.igst, C: r.cgst, S: r.sgst, Ce: r.cess }), Z()));

    // --- auto values per row code ---
    const auto = {
      '4A': O.b2c, '4B': O.b2b, '4C': O.expWp, '4D': O.sezWp, '4E': O.deemed,
      '4G': has3b && taxOf(g3tot.t31d) + g3tot.t31d.T ? g3tot.t31d : round(add(add(Z(), itcBooks.rcmReg), itcBooks.rcmUnreg)),
      '4I': O.cnTax, '4J': O.dnTax,
      '5A': { T: O.expWop.T }, '5B': { T: O.sezWop.T }, '5C': { T: O.b2bRcm.T }, '5D': { T: O.exempt.T }, '5E': { T: O.nil.T }, '5F': { T: O.nongst.T },
      '5H': { T: O.cnNoTax.T }, '5I': { T: O.dnNoTax.T },
      '6A': has3b ? g3tot.t4a : round(add(add(add(Z(), itcBooks.elig), itcBooks.rcmReg), itcBooks.rcmUnreg)),
      '6C_IN': itcBooks.rcmUnreg, '6D_IN': itcBooks.rcmReg,
      '8A': twoBItc
    };
    // 6B inputs = eligible B2B ITC in books minus what you moved to capital goods / input services
    auto['6B_IN'] = round(add(add(Object.assign({}, itcBooks.elig), manual['6B_CG'], -1), manual['6B_IS'], -1));
    ['4C', '4D', '4E', '4I', '4J'].forEach(k => { auto[k] = auto[k] || Z(); });

    // --- evaluate the layout ---
    const tables = [], val = {};
    const rowVal = r => {
      if (r.src === 'manual') return round(add(Z(), manual[r.code] || {}));
      if (r.src === 'auto') { const ov = manual[r.code]; return round(ov && ov.override ? add(Z(), ov) : add(Z(), auto[r.code] || {})); }
      if (r.src === 'sum') return round(r.of.reduce((a, c) => add(a, val[c] || {}), Z()));
      if (r.src === 'calc') {
        const out = Z();
        (r.formula.match(/[+-]?[0-9A-Z_]+/g) || []).forEach(tok => { const sign = tok[0] === '-' ? -1 : 1, code = tok.replace(/^[+-]/, ''); add(out, val[code] || {}, sign); });
        return round(out);
      }
      return Z();
    };
    (ctx.format.parts || []).forEach(p => (p.tables || []).forEach(t => {
      if (!t.rows) return;
      const rows = t.rows.map(r => {
        const v = rowVal(r); val[r.code] = v;
        const cols = r.colsFrom ? [r.colsFrom] : t.cols;
        const v2 = {}; cols.forEach(c => { v2[c] = c in v ? v[c] : num((manual[r.code] || {})[c]); });
        return { code: r.code, label: r.label, help: r.help || '', src: r.src, overridden: !!(manual[r.code] && manual[r.code].override), vals: v2 };
      });
      tables.push({ part: p.part, no: t.no, title: t.title, cols: t.cols, rows });
    }));
    // Table 15 / 19 columns beyond T-I-C-S-Ce come straight from manual
    tables.forEach(t => t.rows.forEach(r => t.cols.forEach(c => { if (!(c in r.vals) || r.vals[c] === undefined) r.vals[c] = num((manual[r.code] || {})[c]); })));

    // --- Table 9: tax payable vs paid ---
    const t9 = {}, pay = {};
    HEADS.concat(['interest', 'latefee', 'penalty', 'other']).forEach(h => { t9[h] = { payable: 0, cash: 0, itcI: 0, itcC: 0, itcS: 0, itcCe: 0 }; pay[h] = 0; });
    months.forEach(m => {
      const x = g3[m]; if (!x || !x.pay) return;
      Object.keys(t9).forEach(h => { const p = x.pay[h]; if (!p) return; ['payable', 'cash', 'itcI', 'itcC', 'itcS', 'itcCe'].forEach(k => { t9[h][k] += num(p[k]); }); });
    });
    // payable not typed in the grid → take it from Table 4N (+ reverse charge is inside 4N via 4G)
    HEADS.forEach(h => { if (!t9[h].payable) t9[h].payable = num(val['4N'] && val['4N'][H2K[h]]); });
    Object.keys(t9).forEach(h => {
      const ov = (manual.t9 || {})[h] || {};
      Object.keys(t9[h]).forEach(k => { if (ov[k] != null && ov[k] !== '') t9[h][k] = num(ov[k]); t9[h][k] = r2(t9[h][k]); });
      t9[h].paid = r2(t9[h].cash + t9[h].itcI + t9[h].itcC + t9[h].itcS + t9[h].itcCe);
    });
    const t14 = {}; ['igst', 'cgst', 'sgst', 'cess', 'interest'].forEach(h => { const o = (manual.t14 || {})[h] || {}; t14[h] = { payable: r2(o.payable), paid: r2(o.paid) }; });

    // --- Table 17 / 18 ---
    const hsnMap = {};
    O.hsn.forEach(h => { const k = [h.hsn, h.uqc, h.rt].join('|'); const e = hsnMap[k] = hsnMap[k] || { hsn: h.hsn, desc: h.desc, uqc: h.uqc, rt: h.rt, qty: 0, T: 0, I: 0, C: 0, S: 0, Ce: 0 };
      e.qty += h.qty; add(e, h); if (!e.desc && h.desc) e.desc = h.desc; });
    const hsnOut = Object.values(hsnMap).map(round).sort((a, b) => String(a.hsn).localeCompare(String(b.hsn)) || a.rt - b.rt);
    const inMap = {};
    BI.list.forEach(p => {
      const inter = p.gstin ? String(p.gstin).slice(0, 2) !== st : false;
      (p.items || []).forEach(it => {
        const rt = num(it.rate), k = [String(it.hsn || '').trim(), String(it.unit || 'OTH').toUpperCase(), rt].join('|');
        const e = inMap[k] = inMap[k] || { hsn: String(it.hsn || '').trim(), desc: it.name || '', uqc: String(it.unit || 'OTH').toUpperCase(), rt, qty: 0, T: 0, I: 0, C: 0, S: 0, Ce: 0 };
        const tx = num(it.taxable), tax = r2(tx * rt / 100);
        e.qty += num(it.qty); e.T += tx; e.Ce += num(it.cess);
        if (inter) e.I += tax; else { e.C += r2(tax / 2); e.S += r2(tax - r2(tax / 2)); }
      });
    });
    const hsnIn = Object.values(inMap).map(round).sort((a, b) => String(a.hsn).localeCompare(String(b.hsn)) || a.rt - b.rt);

    // --- turnover & applicability ---
    const gstinTurnover = r2(val['5N'] ? val['5N'].T : 0);
    const panTurnover = r2(gstinTurnover + num(settings.otherPanTurnover));
    const applicability = panTurnover > num(year.gstr9cAbove) ? { level: 'gstr9c', text: 'GSTR-9 is mandatory, and GSTR-9C (self-certified reconciliation statement) is also required.' }
      : panTurnover > num(year.optionalUpTo) ? { level: 'mandatory', text: 'GSTR-9 is mandatory for you.' }
      : { level: 'optional', text: 'GSTR-9 is optional for you (' + (year.optionalNote || '') + ').' };

    // --- reconciliation ---
    const recon = reconcile({ months, year, settings, today, bookSum, filedList, filedMonth, g3, has3b, BI, twoBRows, twoBIn, t9, val, hsnOut, ecoPan: ctx.ecoPan || {},
      eco: (ctx.books && ctx.books.eco) || {}, tcs: ctx.tcs || {}, O, manual });

    return { tables, values: val, t9, t14, hsnOut, hsnIn, turnover: { gstin: gstinTurnover, pan: panTurnover }, applicability, recon,
      mismatches: recon.issues, sources, filedPeriods: filedList.map(f => ({ months: f.months, file: f.file })), has3b, itcBooks, summary: O };
  }

  /* ---------------- the seven checks ---------------- */
  // monthly filers compare month by month; quarterly (QRMP) filers file GSTR-3B per quarter, so compare per quarter
  const quarters = months => [0, 3, 6, 9].map(i => months.slice(i, i + 3)).filter(q => q.length);
  function sumG3(g3, ms) {
    const got = ms.map(m => g3[m]).filter(Boolean);
    if (!got.length) return null;
    const out = { t31a: Z(), t31b: Z(), t4a: Z() };
    got.forEach(g => Object.keys(out).forEach(k => add(out[k], g[k])));
    return out;
  }
  function reconcile(x) {
    const { months, year, settings, today, bookSum, filedList, filedMonth, g3, BI, twoBRows, twoBIn, t9, val, hsnOut } = x;
    const P = settings.quarterly ? quarters(months) : months.map(m => [m]);
    const issues = [], checks = {};
    const late = today > (year.gstr1AmendCutoff || '9999');
    const issue = (check, period, ref, detail, cause, action, sev) => issues.push({ check, period, ref, detail, cause, action, severity: sev || 'bad' });
    const tol = num(settings.tolerance);

    // R1 Books sales vs GSTR-1 filed (per filing period)
    const r1 = [];
    const periods = [];
    const covered = new Set();
    filedList.forEach(f => { periods.push({ months: f.months, filed: f }); f.months.forEach(m => covered.add(m)); });
    months.filter(m => !covered.has(m)).forEach(m => periods.push({ months: [m], filed: null }));
    periods.sort((a, b) => a.months[0].localeCompare(b.months[0]));
    periods.forEach(p => {
      const bk = sumSummaries(p.months.map(m => bookSum[m]));
      const bT = r2(bk.taxedNet.T + bk.zero.T + bk.nil.T + bk.exempt.T), bX = taxOf(bk.taxedNet);
      if (!p.filed) { r1.push({ period: periodLabel(p.months), a: bT, aTax: bX, b: null, bTax: null, status: 'na', note: 'No filed GSTR-1 uploaded' }); return; }
      const fs = p.filed.sum, fT = r2(fs.taxedNet.T + fs.zero.T + fs.nil.T + fs.exempt.T), fX = taxOf(fs.taxedNet);
      if (!bT && !bX && !bk.invoices.length) {   // e.g. a year before you used VISUTRA: nothing to compare, GSTR-9 uses the filed figures
        r1.push({ period: periodLabel(p.months), a: null, aTax: null, b: fT, bTax: fX, status: 'na', note: 'No books for this period — the filed GSTR-1 is used as it is' }); return;
      }
      const s = worst([status(bT, fT, settings), status(bX, fX, settings)]);
      r1.push({ period: periodLabel(p.months), a: bT, aTax: bX, b: fT, bTax: fX, status: s, note: fs.noDetail ? 'Filed GSTR-1 entered as totals — compared in total only' : '' });
      if (fs.noDetail) {
        if (s !== 'ok') issue('R1', periodLabel(p.months), 'Total', `Total sales differ: books ${rs(bT)} (tax ${rs(bX)}), GSTR-1 filed ${rs(fT)} (tax ${rs(fX)}).`,
          'Invoices missed or added while filing, returns counted in another month, or a typing error in the totals you entered.',
          'Upload the portal ZIP/JSON or Excel for this period to see which invoices differ. GSTR-9 uses the FILED figure.', s);
        return;
      }
      // invoice-wise for B2B
      const key = i => i.ctin + '|' + String(i.no).replace(/\s/g, '').toUpperCase();
      const fMap = {}; fs.invoices.forEach(i => { fMap[key(i)] = i; });
      const bMap = {}; bk.invoices.forEach(i => { bMap[key(i)] = i; });
      bk.invoices.forEach(i => {
        const f = fMap[key(i)];
        if (!f) issue('R1', periodLabel(p.months), 'Invoice ' + i.no, `B2B invoice ${i.no} (${i.ctin}, ${rs(i.T)}) is in your books but not in the filed GSTR-1.`,
          'Missed while filing GSTR-1, or filed under another number.',
          late ? `Report it in GSTR-9 Table 4B and pay any unpaid tax through DRC-03 (the ${fmtDate(year.gstr1AmendCutoff)} window to add it to a GSTR-1 has passed).`
               : `Add it in a GSTR-1 filed by ${fmtDate(year.gstr1AmendCutoff)} and show it in GSTR-9 Table 10.`);
        else if (Math.abs(f.T - i.T) > tol || Math.abs(f.tax - i.tax) > tol) issue('R1', periodLabel(p.months), 'Invoice ' + i.no,
          `Invoice ${i.no}: books ${rs(i.T)} (tax ${rs(i.tax)}) but GSTR-1 ${rs(f.T)} (tax ${rs(f.tax)}).`, 'Invoice edited after filing, or a typing error in GSTR-1.',
          'Correct the difference through an amendment (Table 10/11) or a credit/debit note; GSTR-9 shows what was filed.', 'minor');
      });
      fs.invoices.forEach(i => { if (!bMap[key(i)]) issue('R1', periodLabel(p.months), 'Invoice ' + i.no, `Invoice ${i.no} (${i.ctin}) is in the filed GSTR-1 but not in your books.`,
        'The invoice was deleted in Billing after filing, or made outside VISUTRA.', 'Check it. If it was a real sale keep it; if wrong, reduce it through a credit note / Table 11.', 'minor'); });
      if (s !== 'ok' && !bk.invoices.length && !fs.invoices.length) issue('R1', periodLabel(p.months), 'B2C total', `B2C/total sales differ: books ${rs(bT)}, GSTR-1 ${rs(fT)}.`,
        'Marketplace reports imported after filing, returns counted differently, or edits made in the GSTR-1 report.', 'Re-check that month\'s imports in GST Online Seller. GSTR-9 uses the FILED figure.', s);
    });
    checks.R1 = { title: 'Books sales vs GSTR-1 filed', aLabel: 'Books', bLabel: 'GSTR-1 filed', rows: r1, status: worst(r1.map(r => r.status)) };

    // R2 GSTR-1 (filed, else books) vs GSTR-3B 3.1
    const r2rows = P.map(ms => {
      const label = periodLabel(ms);
      // GSTR-1: the filed file(s) when they cover exactly these months, else your books
      const fl = Array.from(new Set(ms.map(m => filedMonth[m]).filter(Boolean)));
      const exact = fl.length && ms.every(m => filedMonth[m]) && fl.every(f => f.months.every(m => ms.includes(m)));
      const s1 = exact ? sumSummaries(fl.map(f => f.sum)) : sumSummaries(ms.map(m => bookSum[m]));
      const g = sumG3(g3, ms);
      const aT = r2(s1.taxedNet.T), aX = taxOf(s1.taxedNet);
      if (!g) return { period: label, a: aT, aTax: aX, b: null, bTax: null, status: 'na', note: 'GSTR-3B not entered' };
      const g31 = add(add(Z(), g.t31a), g.t31b);
      const bT = r2(g31.T), bX = taxOf(g31);
      const s = worst([status(aT, bT, settings), status(aX, bX, settings)]);
      if (s === 'bad') issue('R2', label, 'GSTR-3B 3.1', `Outward taxable ${rs(aT)} / tax ${rs(aX)} in GSTR-1, but ${rs(bT)} / ${rs(bX)} in GSTR-3B.`,
        aX > bX ? 'Less tax paid in GSTR-3B than declared in GSTR-1.' : 'More tax paid in GSTR-3B than declared in GSTR-1.',
        aX > bX ? 'Pay the short tax with interest through DRC-03 and show it in GSTR-9 Table 9 (and 14 if paid in the next year).'
                : 'Excess paid is generally adjusted in a later return or claimed as refund; GSTR-9 cannot adjust it.');
      return { period: label, a: aT, aTax: aX, b: bT, bTax: bX, status: s };
    });
    checks.R2 = { title: 'GSTR-1 vs GSTR-3B Table 3.1', aLabel: 'GSTR-1', bLabel: 'GSTR-3B 3.1', rows: r2rows, status: worst(r2rows.map(r => r.status)) };

    // R3 ITC in books vs GSTR-3B Table 4
    const r3rows = P.map(ms => {
      const label = periodLabel(ms);
      const aX = r2(ms.reduce((a, m) => { const b = BI.byMonth[m]; return a + taxOf(add(add(add(Z(), b.elig), b.rcmReg), b.rcmUnreg)); }, 0));
      const g = sumG3(g3, ms);
      if (!g) return { period: label, a: null, aTax: aX, b: null, bTax: null, status: 'na', note: 'GSTR-3B not entered' };
      const bX = taxOf(g.t4a || {});
      const s = status(aX, bX, settings);
      if (s === 'bad') issue('R3', label, 'GSTR-3B 4A', `ITC in your purchase entries ${rs(aX)}, claimed in GSTR-3B ${rs(bX)}.`,
        bX > aX ? 'More ITC claimed than your purchases support (missing purchase entries, or excess claim).' : 'Less ITC claimed than your purchases show.',
        bX > aX ? 'Add the missing purchase entries, or reverse the excess in GSTR-9 Table 7H and pay with DRC-03.'
                : `ITC not claimed by ${fmtDate(year.itcCutoff)} has lapsed (section 16(4)) — show it in Table 8E; it cannot be claimed through GSTR-9.`);
      return { period: label, a: null, aTax: aX, b: null, bTax: bX, status: s };
    });
    checks.R3 = { title: 'ITC in books vs GSTR-3B Table 4', aLabel: 'Books ITC', bLabel: 'GSTR-3B 4A', taxOnly: true, rows: r3rows, status: worst(r3rows.map(r => r.status)) };

    // R4 ITC claimed in 3B vs GSTR-2B (month totals) + invoice-wise
    const r4rows = P.map(ms => {
      const up = twoBRows.filter(r => ms.includes(r.period));
      const g = sumG3(g3, ms);
      const bX = up.length ? r2(up.filter(r => r.itcAvailable !== false && !r.rchrg).reduce((a, r) => a + num(r.igst) + num(r.cgst) + num(r.sgst) + num(r.cess), 0)) : null;
      const aX = g ? taxOf(g.t4a || {}) : null;
      return { period: periodLabel(ms), a: null, aTax: aX, b: null, bTax: bX, status: status(aX, bX, settings), note: !up.length ? 'GSTR-2B not uploaded' : !g ? 'GSTR-3B not entered' : '' };
    });
    const books = BI.list.filter(p => p.gstin && p.itcEligible !== false && !p.rchrg).map(p => ({ id: p.id, ctin: String(p.gstin).toUpperCase(), name: p.name, no: p.no || '', date: p.date, taxable: p.itc.T, tax: taxOf(p.itc) }));
    const inv = twoBRows.length ? matchInvoices(books, twoBRows, tol) : { rows: [], summary: {} };
    inv.rows.forEach(r => {
      if (r.status === 'missing-in-2b') issue('R4', monthLabel(String(r.book.date).slice(0, 7)), (r.book.name || r.book.ctin) + ' ' + (r.book.no || ''),
        `Supplier ${r.book.name || r.book.ctin} invoice ${r.book.no || '(no number)'} (ITC ${rs(r.book.tax)}) is in your books but missing in GSTR-2B.`,
        'The supplier did not report it in GSTR-1, reported it late, or under a different GSTIN/number.',
        'ITC is not eligible without it in GSTR-2B. If you claimed it, reverse it in Table 7H and pay through DRC-03; ask the supplier to report it.');
      else if (r.status === 'missing-in-books') issue('R4', monthLabel(String(r.twoB.date).slice(0, 7)), (r.twoB.name || r.twoB.ctin) + ' ' + r.twoB.no,
        `GSTR-2B shows ${r.twoB.name || r.twoB.ctin} invoice ${r.twoB.no} (ITC ${rs(r2(num(r.twoB.igst) + num(r.twoB.cgst) + num(r.twoB.sgst) + num(r.twoB.cess)))}) that is not in your purchase entries.`,
        'Purchase not entered, or not your purchase.', `If it is yours and was not claimed by ${fmtDate(year.itcCutoff)}, the credit has lapsed — show it in Table 8E. Add the purchase entry for your books.`, 'minor');
      else if (r.status === 'mismatch') issue('R4', monthLabel(String(r.book.date).slice(0, 7)), (r.book.name || r.book.ctin) + ' ' + r.book.no,
        `Invoice ${r.book.no}: books ITC ${rs(r.book.tax)}, GSTR-2B ${rs(r2(num(r.twoB.igst) + num(r.twoB.cgst) + num(r.twoB.sgst) + num(r.twoB.cess)))}.`,
        'Value typed differently by you or the supplier.', 'Only the lower amount is safe to claim; reverse any excess in Table 7H.', 'minor');
    });
    checks.R4 = { title: 'ITC claimed in GSTR-3B vs GSTR-2B', aLabel: 'GSTR-3B 4A', bLabel: 'GSTR-2B ITC', taxOnly: true, rows: r4rows, invoices: inv,
      status: worst(r4rows.map(r => r.status).concat(inv.rows.some(r => r.status === 'missing-in-2b') ? ['bad'] : inv.rows.some(r => r.status !== 'matched') ? ['minor'] : [])) };

    // R5 marketplace sales vs TCS reported by the operator
    const r5rows = [];
    const ecoNames = Array.from(new Set(Object.keys(x.eco).concat(Object.keys(x.tcs))));
    ecoNames.forEach(eco => months.forEach(m => {
      const a = (x.eco[eco] || {})[m], t = (x.tcs[eco] || {})[m];
      if (a == null && !t) return;
      const pcts = tcsPcts(year, m);
      if (!pcts.length) { r5rows.push({ period: monthLabel(m), op: eco, a: r2(a || 0), b: null, status: 'na', note: 'No TCS before 1 Oct 2018' }); return; }
      const hasNet = t && t.net != null && t.net !== '', hasTax = t && t.tax != null && t.tax !== '';
      // TCS ÷ rate; in the month the rate changed (Jul 2024: 1% → 0.5% from the 10th) take the rate that fits best
      const cands = hasNet ? [num(t.net)] : hasTax ? pcts.map(p => r2(num(t.tax) / (p / 100))) : [null];
      const b = cands.reduce((best, c) => best == null || (c != null && Math.abs(c - num(a)) < Math.abs(best - num(a))) ? c : best, null);
      const used = hasNet ? null : pcts[cands.indexOf(b)];
      const s = status(a == null ? 0 : a, b, settings);
      // what you declared for this operator in the filed GSTR-1 Table 14 (one month's return only)
      const f = filedMonth[m], pan = (x.ecoPan || {})[eco];
      let t14 = null;
      if (f && f.months.length === 1 && pan) Object.keys(f.sum.eco14 || {}).forEach(e => { if (e.slice(2, 12) === pan) t14 = r2((t14 || 0) + f.sum.eco14[e]); });
      let note = b == null ? 'TCS figure not entered' : !hasNet ? 'implied from TCS ÷ ' + used + '%' + (pcts.length > 1 ? ' (rate changed this month)' : '') : '';
      if (t14 != null) note = (note ? note + ' · ' : '') + 'GSTR-1 Table 14: ' + rs(t14);
      r5rows.push({ period: monthLabel(m), op: eco, a: r2(a || 0), b, t14, status: s, note });
      if (t14 != null && b != null && status(t14, b, settings) === 'bad') issue('R5', monthLabel(m), eco + ' · Table 14', `${eco}: you declared ${rs(t14)} in GSTR-1 Table 14, the operator reported ${rs(b)}.`,
        'Table 14 typed from a different report, or the operator counted returns/cancellations differently.',
        'Correct Table 14 in a later GSTR-1 (Table 14A) if yours was wrong; if the operator\'s figure is wrong, ask them to amend their GSTR-8.', 'minor');
      if (s === 'bad') issue('R5', monthLabel(m), eco, `${eco}: your imported sales ${rs(r2(a || 0))}, operator reported ${rs(b)} for TCS.`,
        'A report not imported (or imported twice), returns/cancellations counted in a different month, or the operator reported late.',
        'Check that month\'s imports in GST Online Seller. TCS is not a tax liability — only claim the TCS credit the operator actually deposited.');
    }));
    checks.R5 = { title: 'Marketplace sales vs TCS reported by the operator', aLabel: 'Your sales', bLabel: 'Operator (TCS)', rows: r5rows, perOperator: true, status: worst(r5rows.map(r => r.status)) };

    // R6 Table 17 (HSN) vs Tables 4 + 5
    const v = code => (val[code] || {});
    const t45 = r2(['4A', '4B', '4C', '4D', '4E'].reduce((a, c) => a + num(v(c).T), 0) - num(v('4I').T) + num(v('4J').T)
      + ['5A', '5B', '5C', '5D', '5E', '5F'].reduce((a, c) => a + num(v(c).T), 0) - num(v('5H').T) + num(v('5I').T));
    const hT = r2(hsnOut.reduce((a, h) => a + num(h.T), 0)), hX = r2(hsnOut.reduce((a, h) => a + num(h.I) + num(h.C) + num(h.S) + num(h.Ce), 0));
    const t4X = r2(['4A', '4B', '4C', '4D', '4E'].reduce((a, c) => a + taxOf(v(c)), 0) - taxOf(v('4I')) + taxOf(v('4J')));
    const s6 = worst([status(hT, t45, settings), status(hX, t4X, settings)]);
    const blank = hsnOut.filter(h => !h.hsn).length;
    if (s6 !== 'ok') issue('R6', 'Year', 'Table 17', `HSN summary: taxable ${rs(hT)} / tax ${rs(hX)}; Tables 4 + 5: ${rs(t45)} / ${rs(t4X)}.`,
      'HSN summaries missing or edited in some GSTR-1s, or credit notes not reflected in HSN.', 'Fix the HSN totals in Table 17 so they add up to Tables 4 and 5.', s6);
    if (blank) issue('R6', 'Year', 'Table 17', `${blank} HSN line(s) have no HSN code.`, 'Products without HSN in Billing or marketplace reports.', 'Add the HSN in Products / the marketplace listing; the portal rejects blank HSN.', 'minor');
    checks.R6 = { title: 'HSN summary (Table 17) vs Tables 4 + 5', aLabel: 'Table 17', bLabel: 'Tables 4+5', rows: [{ period: 'Year', a: hT, aTax: hX, b: t45, bTax: t4X, status: s6 }], status: s6 };

    // R7 tax payable vs paid
    const r7rows = HEADS.map(h => {
      const t = t9[h], s = t.payable - t.paid > tol ? 'bad' : t.paid - t.payable > tol ? 'minor' : 'ok';
      if (s === 'bad') issue('R7', 'Year', h.toUpperCase(), `${h.toUpperCase()}: payable ${rs(t.payable)}, paid ${rs(t.paid)} — short by ${rs(r2(t.payable - t.paid))}.`,
        'Tax declared but not fully paid in GSTR-3B (or the 3B grid is incomplete).', 'Pay the shortfall with interest through DRC-03 before filing GSTR-9.');
      return { period: h.toUpperCase(), a: t.payable, b: t.paid, status: s };
    });
    checks.R7 = { title: 'Tax payable vs tax paid (Table 9)', aLabel: 'Payable', bLabel: 'Paid (cash + ITC)', rows: r7rows, status: worst(r7rows.map(r => r.status)) };

    return { checks, issues };
  }

  /* invoice-wise match (same rules as the monthly GSTR-2B screen in Billing) */
  const normInv = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^0+/, '');
  function matchInvoices(books, twoB, tol) {
    const res = [], used = new Set(), tax2b = x => r2(num(x.igst) + num(x.cgst) + num(x.sgst) + num(x.cess));
    books.forEach(b => {
      let i = twoB.findIndex((x, k) => !used.has(k) && x.ctin === b.ctin && b.no && normInv(x.no) === normInv(b.no));
      if (i < 0) i = twoB.findIndex((x, k) => !used.has(k) && x.ctin === b.ctin && Math.abs(num(x.taxable) - b.taxable) <= tol && Math.abs(new Date(x.date) - new Date(b.date)) <= 7 * 864e5);
      if (i < 0) { res.push({ status: 'missing-in-2b', book: b, twoB: null }); return; }
      used.add(i); const x = twoB[i];
      res.push({ status: Math.abs(num(x.taxable) - b.taxable) > tol || Math.abs(tax2b(x) - b.tax) > tol ? 'mismatch' : 'matched', book: b, twoB: x });
    });
    twoB.forEach((x, k) => { if (!used.has(k) && !x.rchrg) res.push({ status: 'missing-in-books', book: null, twoB: x }); });
    const summary = {}; res.forEach(r => { summary[r.status] = (summary[r.status] || 0) + 1; });
    return { rows: res, summary };
  }

  /* ---------------- helpers for the page ---------------- */
  function fmtDate(iso) { const [y, m, d] = String(iso || '').split('-'); return d ? `${+d} ${MON[+m - 1]} ${y}` : String(iso || ''); }
  // set-off estimate when the 3B grid only says "paid through ITC" without the head (own head first, then IGST)
  function emptyGrid() {
    const z = () => ({ T: 0, I: 0, C: 0, S: 0, Ce: 0 });
    const pay = {}; HEADS.concat(['interest', 'latefee']).forEach(h => { pay[h] = { payable: 0, cash: 0, itcI: 0, itcC: 0, itcS: 0, itcCe: 0 }; });
    return { t31a: z(), t31b: z(), t31c: z(), t31d: z(), t31e: z(), t4a: z(), t4b: z(), pay };
  }
  /* GSTR-3B month from your own data (to pre-fill the grid): 3.1 from the month's GSTR-1, 4A from purchases */
  function gstr3bFromBooks(J, purchasesOfMonth, stateCode) {
    const s = gstr1Summary(J), g = emptyGrid();
    g.t31a = round(add(add(add(add(Z(), s.b2c), s.b2b), s.deemed), s.cnTax, -1)); add(g.t31a, s.dnTax); g.t31a = round(g.t31a);
    g.t31b = round(add(add(add(Z(), s.expWp), s.sezWp), { T: s.zero.T }));
    g.t31c = { T: r2(s.nil.T + s.exempt.T), I: 0, C: 0, S: 0, Ce: 0 };
    g.t31e = { T: s.nongst.T, I: 0, C: 0, S: 0, Ce: 0 };
    const BI = booksItc(purchasesOfMonth, [String((purchasesOfMonth[0] || {}).date || '').slice(0, 7)], stateCode);
    const b = Object.values(BI.byMonth)[0] || { elig: Z(), rcmReg: Z(), rcmUnreg: Z() };
    g.t31d = round(add(add(Z(), b.rcmReg), b.rcmUnreg));
    g.t4a = round(add(add(add(Z(), b.elig), b.rcmReg), b.rcmUnreg));
    const liab = { igst: g.t31a.I + g.t31b.I + g.t31d.I, cgst: g.t31a.C + g.t31d.C, sgst: g.t31a.S + g.t31d.S, cess: g.t31a.Ce + g.t31d.Ce };
    HEADS.forEach(h => { g.pay[h].payable = r2(liab[h]); });
    return g;
  }

  /* ---------------- books: one month's GSTR-1 from Billing + marketplace imports ----------------
     The same steps as the GST Online Seller tool (gst-seller.js): Billing invoices → VTGst.buildGstr1, then the
     imported Amazon / Flipkart / Meesho files of that month → VTGst.mergePlatformData. Returns are netted there. */
  // imports: users/<uid>/gstImports docs ({ gstin, card, month, slot, entry:{ lines, b2b, cdnr, docSeries, info } })
  const CARD_ECO = { MEESHO: 'MEESHO', AMAZON: 'AMAZON', AMAZON_B2B: 'AMAZON', FLIPKART: 'FLIPKART' };
  function platformEntries(VTGst, imports, month, ecoGstinOf) {
    const by = {};
    (imports || []).filter(p => p.month === month && CARD_ECO[p.card]).forEach(p => {
      const eco = CARD_ECO[p.card], etin = ecoGstinOf(eco), e = p.entry || {};
      const g = by[eco] = by[eco] || { platform: eco, month, etin, lines: [], docSeries: { inv: [], cn: [], dn: [] }, b2b: [], cdnr: [], info: { unknownStates: [], exemptCode: 0, months: [] }, _s: { inv: [], cn: [], dn: [] }, stock: false };
      (e.lines || []).forEach(l => g.lines.push(Object.assign({}, l, { etin: l.etin || etin })));
      ['inv', 'cn', 'dn'].forEach(k => g._s[k].push((e.docSeries || {})[k] || []));
      g.b2b = g.b2b.concat(e.b2b || []); g.cdnr = g.cdnr.concat(e.cdnr || []);
      const inf = e.info || {}; g.info.unknownStates = g.info.unknownStates.concat(inf.unknownStates || []); g.info.exemptCode += inf.exemptCode || 0;
      if (p.slot === 'stock') g.stock = true;
    });
    return Object.values(by).map(g => { ['inv', 'cn', 'dn'].forEach(k => { g.docSeries[k] = VTGst.joinSeries(g._s[k]); }); delete g._s; return g; });
  }
  function booksMonth(VTGst, o) {
    // o: { invoices (Billing, already for this month), hsnOf, imports, month, gstin, stateCode, ecoGstinOf }
    const docs = VTGst.docsFromBillingInvoices(o.invoices || [], o.hsnOf);
    const res = VTGst.buildGstr1(docs, { gstin: o.gstin, stateCode: o.stateCode, period: o.month });
    const entries = platformEntries(VTGst, o.imports, o.month, o.ecoGstinOf || (eco => VTGst.ecoGstin(eco, o.stateCode)));
    if (entries.length) VTGst.mergePlatformData(res, entries, { stateCode: o.stateCode, uqc: 'PCS' });
    const eco = {};
    entries.forEach(e => { eco[e.platform] = r2(e.lines.reduce((a, l) => a + (l.rt ? num(l.txval) : 0), 0)); });   // same figure the TCS screen compares
    return { json: res.json, eco, issues: res.issues };
  }

  const api = { tcsPcts, platformEntries, booksMonth, quarters, fyMonths, monthLabel, periodLabel, monthsOfFp, gstr1Summary, sumSummaries, booksItc, purchaseItc, build, reconcile, matchInvoices,
    status, fmtDate, emptyGrid, gstr3bFromBooks, taxOf, r2, HEADS };
  root.VTG9 = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
