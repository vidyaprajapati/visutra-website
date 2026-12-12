/* VISUTRA — bring filed GSTR-1 data into the GSTR-9 page, in whatever form you have it.
   Every reader ends in the same thing: a GSTR-1 JSON in the GST portal's own schema (b2b, b2cl, b2cs, exp, cdnr,
   cdnur, nil, hsn …), so the rest of GSTR-9 treats all of them alike.

   fromJsonText(text)            a .json from the portal / offline tool / our GST Online Seller tool
   fromZip(JSZip, data)          the .zip the portal gives for a filed return (one or more JSON files inside)
   fromWorkbook(XLSX, wb, o)     the GST offline-tool Excel (sheets b2b / b2cl / b2cs / cdnr / cdnur / exp / exemp / hsn)
   fromTotals(t, o)              totals typed by hand (or read from the PDF) — no invoice list
   pdfLines(pdfjsLib, data)      the text lines of a PDF
   totalsFromPdfLines(lines)     the filed GSTR-1 summary PDF → totals to check and save (best effort: the PDF is
                                 made for people, so every figure is shown to you to confirm before saving)       */
(function (root) {
  'use strict';
  const num = v => { if (typeof v === 'number') return isFinite(v) ? v : 0; const n = Number(String(v == null ? '' : v).replace(/[₹,\s]/g, '').replace(/^\((.*)\)$/, '-$1')); return isFinite(n) ? n : 0; };
  const r2 = n => Math.round((Number(n) || 0) * 100) / 100;
  const norm = s => String(s == null ? '' : s).toLowerCase().replace(/[^a-z0-9%]/g, '');
  const GSTIN_RE = /\b\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]\b/;
  const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

  /* ---------------- JSON / ZIP ---------------- */
  function unwrap(j) {
    if (j && j.data && typeof j.data === 'object' && (j.data.b2b || j.data.b2cs || j.data.hsn || j.data.fp)) j = Object.assign({ gstin: j.gstin, fp: j.fp }, j.data);
    if (j && !j.fp && (j.ret_period || j.rtnprd)) j.fp = j.ret_period || j.rtnprd;
    return j;
  }
  function fromJsonText(text) {
    const j = unwrap(JSON.parse(String(text).replace(/^﻿/, '')));
    if (!j || typeof j !== 'object') throw new Error('not a GSTR-1 JSON');
    return j;
  }
  // A large filed return comes from the portal as several JSON files (one per table, or numbered parts): join them.
  function mergeJsons(list) {
    const out = {};
    list.forEach(j => {
      j = unwrap(j) || {};
      Object.keys(j).forEach(k => {
        const v = j[k];
        if (Array.isArray(v)) out[k] = (out[k] || []).concat(v);
        else if (k === 'hsn' && v && typeof v === 'object') {
          const h = out.hsn = out.hsn || {};
          ['data', 'hsn_b2b', 'hsn_b2c'].forEach(x => { if (Array.isArray(v[x])) h[x] = (h[x] || []).concat(v[x]); });
        } else if (k === 'nil' && v && typeof v === 'object') {
          const n = out.nil = out.nil || {}; n.inv = (n.inv || []).concat(v.inv || []);
        } else if (k === 'doc_issue' && v && typeof v === 'object') {
          const d = out.doc_issue = out.doc_issue || {}; d.doc_det = (d.doc_det || []).concat(v.doc_det || []);
        } else if (out[k] == null) out[k] = v;
      });
    });
    return out;
  }
  async function fromZip(JSZip, data) {
    const zip = await JSZip.loadAsync(data), parts = [], names = [];
    const entries = Object.values(zip.files).filter(f => !f.dir && /\.json$/i.test(f.name)).sort((a, b) => a.name.localeCompare(b.name));
    for (const f of entries) {
      try { parts.push(fromJsonText(await f.async('string'))); names.push(f.name); } catch (e) { /* not a GSTR-1 part */ }
    }
    // a ZIP inside the ZIP (the portal sometimes wraps the parts once more)
    for (const f of Object.values(zip.files).filter(f => !f.dir && /\.zip$/i.test(f.name))) {
      const inner = await fromZip(JSZip, await f.async('uint8array')).catch(() => null);
      if (inner) { parts.push(inner.json); names.push(...inner.files); }
    }
    if (!parts.length) throw new Error('no GSTR-1 JSON file inside the ZIP');
    return { json: mergeJsons(parts), files: names };
  }

  /* ---------------- offline-tool Excel ---------------- */
  const stateOf = pos => { const m = String(pos == null ? '' : pos).match(/^\s*(\d{1,2})/); return m ? m[1].padStart(2, '0') : ''; };
  function excelDate(v) {
    if (typeof v === 'number' && v > 20000) { const d = new Date(Math.round((v - 25569) * 864e5)); return [d.getUTCDate(), d.getUTCMonth() + 1].map(x => String(x).padStart(2, '0')).join('-') + '-' + d.getUTCFullYear(); }
    const s = String(v == null ? '' : v).trim();
    let m = s.match(/^(\d{1,2})[-/ ]([A-Za-z]{3,})[-/ ](\d{2,4})$/);
    if (m) { const mi = MONTHS.findIndex(x => x.startsWith(m[2].toLowerCase().slice(0, 3))); const y = m[3].length === 2 ? '20' + m[3] : m[3]; return m[1].padStart(2, '0') + '-' + String(mi + 1).padStart(2, '0') + '-' + y; }
    m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/);
    if (m) return m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0') + '-' + (m[3].length === 2 ? '20' + m[3] : m[3]);
    m = s.match(/^(\d{4})-(\d{2})-(\d{2})/); if (m) return m[3] + '-' + m[2] + '-' + m[1];
    return s;
  }
  // column name → pattern on the normalised header text
  const COLS = {
    gstin: /^gstinuinofrecipient|^gstinofrecipient|^gstinuin|^recipientgstin|^gstin$/, inum: /^invoicenumber|^invoiceno/, idt: /^invoicedate/, val: /^invoicevalue/,
    pos: /^placeofsupply/, rchrg: /^reversecharge/, diff: /^applicable%oftaxrate|^applicable%/, typ: /^invoicetype/, rt: /^rate$|^rate%$|^taxrate$/,
    txval: /^taxablevalue/, cess: /^cessamount|^cess$/, b2csType: /^type$/, nnum: /^notenumber|^noterefundvouchernumber|^debitnotecreditnotenumber|^invoiceadvancereceiptnumber/,
    ndt: /^notedate|^noterefundvoucherdate|^debitnotecreditnotedate|^invoiceadvancereceiptdate/, ntty: /^notetype|^documenttype/, nsply: /^notesupplytype/, nval: /^notevalue|^noterefundvouchervalue/,
    urType: /^urtype/, expType: /^exporttype/, desc: /^description/, nil: /^nilratedsupplies/, expt: /^exempted/, ngst: /^nongstsupplies/,
    hsn: /^hsn$|^hsnsac$|^hsncode$/, uqc: /^uqc/, qty: /^totalquantity/, iamt: /^integratedtaxamount|^integratedtax$/, camt: /^centraltaxamount|^centraltax$/,
    samt: /^stateuttaxamount|^stateuttax$/, csamt: /^cessamount|^cess$/,
    etin: /^gstinofecommerceoperator|^ecommerceoperatorgstin/, suppval: /^netvalueofsupplies/, nature: /^natureofsupply/
  };
  function sheetRows(XLSX, ws, mustHave) {
    const grid = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '', raw: true });
    for (let r = 0; r < Math.min(grid.length, 12); r++) {
      const heads = grid[r].map(norm);
      if (!mustHave.every(k => heads.some(h => COLS[k].test(h)))) continue;
      const idx = {}; Object.keys(COLS).forEach(k => { const i = heads.findIndex(h => COLS[k].test(h)); if (i >= 0) idx[k] = i; });
      return grid.slice(r + 1).filter(row => row.some(c => String(c).trim() !== '')).map(row => {
        const o = {}; Object.keys(idx).forEach(k => { o[k] = row[idx[k]]; }); return o;
      });
    }
    return null;
  }
  const findSheet = (wb, re) => wb.SheetNames.find(n => re.test(String(n).toLowerCase().replace(/\s/g, '')));
  function taxSplit(txval, rt, diff, inter, cess) {
    const t = r2(num(txval) * num(rt) / 100 * (num(diff) ? num(diff) / 100 : 1)), o = { txval: r2(num(txval)), rt: num(rt), csamt: r2(num(cess)) };
    if (inter) { o.iamt = t; o.camt = 0; o.samt = 0; } else { const h = r2(t / 2); o.iamt = 0; o.camt = h; o.samt = r2(t - h); }
    return o;
  }
  const INV_TYP = s => { const x = norm(s); return /sez.*without|sewop/.test(x) ? 'SEWOP' : /sez|sewp/.test(x) ? 'SEWP' : /deemed/.test(x) ? 'DE' : /intrastate.*igst|cbw/.test(x) ? 'CBW' : 'R'; };
  function fromWorkbook(XLSX, wb, o) {
    o = o || {}; const home = String(o.stateCode || (o.gstin || '').slice(0, 2) || ''), J = { gstin: o.gstin || '', fp: o.fp || '' }, used = [];
    const push = (map, key, make) => (map[key] = map[key] || make());
    // B2B (+ SEZ + deemed)
    let n = findSheet(wb, /^b2b(,sez,de)?$|^b2b,sez,de$/), rows = n && sheetRows(XLSX, wb.Sheets[n], ['gstin', 'inum', 'txval']);
    if (rows && rows.length) {
      const byCt = {};
      rows.forEach(x => {
        const ct = String(x.gstin || '').trim().toUpperCase(); if (!ct) return;
        const typ = INV_TYP(x.typ), pos = stateOf(x.pos) || home, inter = typ === 'SEWP' || typ === 'SEWOP' || typ === 'CBW' || pos !== home;
        const s = push(byCt, ct, () => ({ ctin: ct, inv: [], _i: {} }));
        const inv = s._i[x.inum] = s._i[x.inum] || (s.inv.push({ inum: String(x.inum), idt: excelDate(x.idt), val: r2(num(x.val)), pos, rchrg: /^y/i.test(String(x.rchrg)) ? 'Y' : 'N', inv_typ: typ, itms: [] }), s.inv[s.inv.length - 1]);
        const d = taxSplit(x.txval, x.rt, x.diff, inter, x.cess); if (typ === 'SEWOP') { d.iamt = 0; }
        inv.itms.push({ num: inv.itms.length + 1, itm_det: d });
      });
      J.b2b = Object.values(byCt).map(s => { delete s._i; return s; }); used.push(n + ' (' + rows.length + ')');
    }
    // B2C large
    n = findSheet(wb, /^b2cl$/); rows = n && sheetRows(XLSX, wb.Sheets[n], ['inum', 'txval']);
    if (rows && rows.length) {
      const byPos = {};
      rows.forEach(x => {
        const pos = stateOf(x.pos), s = push(byPos, pos, () => ({ pos, inv: [], _i: {} }));
        const inv = s._i[x.inum] = s._i[x.inum] || (s.inv.push({ inum: String(x.inum), idt: excelDate(x.idt), val: r2(num(x.val)), itms: [] }), s.inv[s.inv.length - 1]);
        inv.itms.push({ num: inv.itms.length + 1, itm_det: taxSplit(x.txval, x.rt, x.diff, true, x.cess) });
      });
      J.b2cl = Object.values(byPos).map(s => { delete s._i; return s; }); used.push(n + ' (' + rows.length + ')');
    }
    // B2C others
    n = findSheet(wb, /^b2cs$/); rows = n && sheetRows(XLSX, wb.Sheets[n], ['pos', 'txval']);
    if (rows && rows.length) {
      J.b2cs = rows.map(x => { const pos = stateOf(x.pos) || home, inter = pos !== home; return Object.assign({ sply_ty: inter ? 'INTER' : 'INTRA', pos, typ: /^e$/i.test(String(x.b2csType).trim()) ? 'E' : 'OE' }, taxSplit(x.txval, x.rt, x.diff, inter, x.cess)); });
      used.push(n + ' (' + rows.length + ')');
    }
    // exports
    n = findSheet(wb, /^exp$/); rows = n && sheetRows(XLSX, wb.Sheets[n], ['inum', 'txval']);
    if (rows && rows.length) {
      const byT = {};
      rows.forEach(x => {
        const t = /wo/i.test(String(x.expType)) ? 'WOPAY' : 'WPAY', s = push(byT, t, () => ({ exp_typ: t, inv: [], _i: {} }));
        const inv = s._i[x.inum] = s._i[x.inum] || (s.inv.push({ inum: String(x.inum), idt: excelDate(x.idt), val: r2(num(x.val)), itms: [] }), s.inv[s.inv.length - 1]);
        const d = taxSplit(x.txval, x.rt, 0, true, x.cess); if (t === 'WOPAY') d.iamt = 0;
        inv.itms.push({ num: inv.itms.length + 1, itm_det: d });
      });
      J.exp = Object.values(byT).map(s => { delete s._i; return s; }); used.push(n + ' (' + rows.length + ')');
    }
    // credit / debit notes
    const ntty = v => /^d/i.test(String(v).trim()) ? 'D' : 'C';
    n = findSheet(wb, /^cdnr$/); rows = n && sheetRows(XLSX, wb.Sheets[n], ['gstin', 'nnum', 'txval']);
    if (rows && rows.length) {
      const byCt = {};
      rows.forEach(x => {
        const ct = String(x.gstin || '').trim().toUpperCase(), typ = INV_TYP(x.nsply), pos = stateOf(x.pos) || home, inter = typ === 'SEWP' || typ === 'SEWOP' || pos !== home;
        const s = push(byCt, ct, () => ({ ctin: ct, nt: [], _i: {} }));
        const nt = s._i[x.nnum] = s._i[x.nnum] || (s.nt.push({ ntty: ntty(x.ntty), nt_num: String(x.nnum), nt_dt: excelDate(x.ndt), val: r2(num(x.nval)), pos, rchrg: /^y/i.test(String(x.rchrg)) ? 'Y' : 'N', inv_typ: typ, itms: [] }), s.nt[s.nt.length - 1]);
        const d = taxSplit(x.txval, x.rt, x.diff, inter, x.cess); if (typ === 'SEWOP') d.iamt = 0;
        nt.itms.push({ num: nt.itms.length + 1, itm_det: d });
      });
      J.cdnr = Object.values(byCt).map(s => { delete s._i; return s; }); used.push(n + ' (' + rows.length + ')');
    }
    n = findSheet(wb, /^cdnur$/); rows = n && sheetRows(XLSX, wb.Sheets[n], ['nnum', 'txval']);
    if (rows && rows.length) {
      const by = {}, list = [];
      rows.forEach(x => {
        const typ = String(x.urType || 'B2CL').toUpperCase().replace(/\s/g, ''), k = x.nnum;
        const nt = by[k] = by[k] || (list.push({ typ, ntty: ntty(x.ntty), nt_num: String(x.nnum), nt_dt: excelDate(x.ndt), val: r2(num(x.nval)), pos: stateOf(x.pos), itms: [] }), list[list.length - 1]);
        const d = taxSplit(x.txval, x.rt, x.diff, true, x.cess); if (/WOPAY/.test(typ)) d.iamt = 0;
        nt.itms.push({ num: nt.itms.length + 1, itm_det: d });
      });
      J.cdnur = list; used.push(n + ' (' + rows.length + ')');
    }
    // nil / exempt / non-GST
    n = findSheet(wb, /^exemp$|^nil$/); rows = n && sheetRows(XLSX, wb.Sheets[n], ['nil']);
    if (rows && rows.length) {
      const inv = rows.map(x => ({ sply_ty: /inter/i.test(String(x.desc)) ? (/unreg/i.test(String(x.desc)) ? 'INTRB2C' : 'INTRB2B') : (/unreg/i.test(String(x.desc)) ? 'INTRAB2C' : 'INTRAB2B'),
        nil_amt: r2(num(x.nil)), expt_amt: r2(num(x.expt)), ngsup_amt: r2(num(x.ngst)) })).filter(x => x.nil_amt || x.expt_amt || x.ngsup_amt);
      if (inv.length) { J.nil = { inv }; used.push(n + ' (' + inv.length + ')'); }
    }
    // HSN summary (one sheet, or the newer split into B2B and B2C)
    const hsnSheets = wb.SheetNames.filter(s => /^hsn/.test(String(s).toLowerCase().replace(/\s/g, '')));
    const hsn = [];
    hsnSheets.forEach(s => {
      const rs = sheetRows(XLSX, wb.Sheets[s], ['hsn', 'txval']); if (!rs) return;
      rs.forEach(x => { if (!String(x.hsn).trim()) return; hsn.push({ num: hsn.length + 1, hsn_sc: String(x.hsn).trim(), desc: String(x.desc || ''), uqc: String(x.uqc || 'OTH').split('-')[0].trim().toUpperCase() || 'OTH',
        qty: num(x.qty), rt: num(x.rt), txval: r2(num(x.txval)), iamt: r2(num(x.iamt)), camt: r2(num(x.camt)), samt: r2(num(x.samt)), csamt: r2(num(x.csamt)) }); });
      used.push(s + ' (' + rs.length + ')');
    });
    if (hsn.length) J.hsn = { data: hsn };
    // Table 14: supplies through e-commerce operators (sheet "eco") — compared with the operators' TCS figures (check R5)
    n = findSheet(wb, /^eco$/); rows = n && sheetRows(XLSX, wb.Sheets[n], ['etin', 'suppval']);
    if (rows && rows.length) {
      const clt = [], pay = [];
      rows.forEach(x => { const e = String(x.etin || '').trim().toUpperCase(); if (!e) return;
        (/9\s*\(?5/.test(String(x.nature)) ? pay : clt).push({ etin: e, suppval: r2(num(x.suppval)), igst: r2(num(x.iamt)), cgst: r2(num(x.camt)), sgst: r2(num(x.samt)), cess: r2(num(x.csamt)) }); });
      if (clt.length || pay.length) { J.supeco = {}; if (clt.length) J.supeco.clttx = clt; if (pay.length) J.supeco.paytx = pay; used.push(n + ' (' + rows.length + ')'); }
    }
    // sheets this reader does not turn into figures: say so, so nothing is lost silently
    const warn = [];
    [['b2ba', 'b2b'], ['b2cla', 'b2cl'], ['b2csa', 'b2cs'], ['cdnra', 'cdnr'], ['cdnura', 'cdnur'], ['expa', 'exp'], ['ecoa', 'eco']].forEach(([a]) => {
      const nn = findSheet(wb, new RegExp('^' + a + '$')), g = nn && XLSX.utils.sheet_to_json(wb.Sheets[nn], { header: 1, defval: '' }).slice(4).filter(r => r.some(c => String(c).trim() !== ''));
      if (g && g.length) warn.push(`Sheet "${nn}" has ${g.length} amendment row(s) of earlier months. The template gives only the revised figures, so enter the change in GSTR-9 Table 4K/4L (or 10/11) in step 4.`);
    });
    ['at', 'atadj'].forEach(a => {
      const nn = findSheet(wb, new RegExp('^' + a + '$')), g = nn && XLSX.utils.sheet_to_json(wb.Sheets[nn], { header: 1, defval: '' }).slice(4).filter(r => r.some(c => String(c).trim() !== ''));
      if (g && g.length) warn.push(`Sheet "${nn}" has ${g.length} advance row(s). Enter advances on which tax was paid (net of adjustments) in GSTR-9 Table 4F in step 4.`);
    });
    if (!used.length) throw new Error('no GSTR-1 sheets found (expected the offline-tool sheets b2b, b2cs, cdnr, exp, exemp, hsn …)');
    J.__vt_sheets = used; if (warn.length) J.__vt_warnings = warn;
    return J;
  }

  /* ---------------- totals typed by hand ---------------- */
  // t: { b2b:{T,I,C,S,Ce}, b2bRcm:{T}, sezWp:{..}, sezWop:{T}, deemed:{..}, b2c:{..}, expWp:{..}, expWop:{T}, nil:{T}, exempt:{T}, nongst:{T}, cnTax:{..}, dnTax:{..} }, hsn:[{hsn,uqc,qty,rt,T,I,C,S,Ce}]
  const TOTAL_KEYS = ['b2b', 'b2bRcm', 'sezWp', 'sezWop', 'deemed', 'b2c', 'expWp', 'expWop', 'nil', 'exempt', 'nongst', 'cnTax', 'dnTax'];
  const VALUE_ONLY = ['b2bRcm', 'sezWop', 'expWop', 'nil', 'exempt', 'nongst'];
  function fromTotals(t, o) {
    o = o || {}; const tot = {};
    TOTAL_KEYS.forEach(k => {
      const x = t[k] || {}, v = { T: r2(num(x.T)), I: 0, C: 0, S: 0, Ce: 0 };
      if (!VALUE_ONLY.includes(k)) { v.I = r2(num(x.I)); v.C = r2(num(x.C)); v.S = r2(num(x.S)); v.Ce = r2(num(x.Ce)); }
      if (v.T || v.I || v.C || v.S || v.Ce) tot[k] = v;
    });
    const J = { gstin: o.gstin || '', fp: o.fp || '', __vt_totals: tot };
    const hsn = (t.hsn || []).filter(h => String(h.hsn || '').trim() && (num(h.T) || num(h.qty))).map((h, i) => ({ num: i + 1, hsn_sc: String(h.hsn).trim(), desc: String(h.desc || ''),
      uqc: String(h.uqc || 'OTH').toUpperCase(), qty: num(h.qty), rt: num(h.rt), txval: r2(num(h.T)), iamt: r2(num(h.I)), camt: r2(num(h.C)), samt: r2(num(h.S)), csamt: r2(num(h.Ce)) }));
    if (hsn.length) J.hsn = { data: hsn };
    return J;
  }
  // the other way round, to show an uploaded return's figures in the typed form
  function totalsOf(J) {
    const T = (J && J.__vt_totals) || {}, out = {};
    TOTAL_KEYS.forEach(k => { out[k] = Object.assign({ T: 0, I: 0, C: 0, S: 0, Ce: 0 }, T[k] || {}); });
    out.hsn = ((J && J.hsn && J.hsn.data) || []).map(h => ({ hsn: h.hsn_sc, desc: h.desc, uqc: h.uqc, qty: h.qty, rt: h.rt, T: h.txval, I: h.iamt, C: h.camt, S: h.samt, Ce: h.csamt }));
    return out;
  }

  /* ---------------- PDF ---------------- */
  async function pdfLines(pdfjsLib, data, opts) {
    const doc = await pdfjsLib.getDocument(Object.assign({ data: data instanceof Uint8Array ? data : new Uint8Array(data), isEvalSupported: false }, opts || {})).promise, lines = [];
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p), tc = await page.getTextContent(), rows = [];
      tc.items.forEach(it => {
        if (!String(it.str || '').trim()) return;
        const y = it.transform[5], x = it.transform[4];
        let row = rows.find(r => Math.abs(r.y - y) <= 2.5);
        if (!row) { row = { y, items: [] }; rows.push(row); }
        row.items.push({ x, s: it.str });
      });
      rows.sort((a, b) => b.y - a.y).forEach(r => lines.push(r.items.sort((a, b) => a.x - b.x).map(i => i.s.trim()).join('  ').replace(/\s{3,}/g, '  ').trim()));
    }
    return lines;
  }
  const AMT_RE = /-?\(?₹?\s?\d[\d,]*\.\d{1,2}\)?/g;
  const amounts = line => (String(line).match(AMT_RE) || []).map(num);
  // the tables of the filed-GSTR-1 summary PDF and the bucket each one fills
  const SECTIONS = [
    { re: /^4A\b/, key: 'b2b' }, { re: /^4B\b/, key: 'b2bRcm', valueOnly: true }, { re: /^4C\b/, key: 'b2b' },
    { re: /^5A?\b|^5\s*[-–]/, key: 'b2c' }, { re: /^6A\b/, key: 'exp' }, { re: /^6B\b/, key: 'sez' }, { re: /^6C\b/, key: 'deemed' },
    { re: /^7\b/, key: 'b2c' }, { re: /^8\b/, key: 'nil' }, { re: /^9B\b.*unregistered/i, key: 'cdnur' }, { re: /^9B\b/, key: 'cdnr' },
    { re: /^(9A|9C|10|11A|11B)\b/, key: 'amend' }, { re: /^12\b/, key: 'hsn' }, { re: /^13\b/, key: 'docs' }, { re: /^1[4-9]\b/, key: 'other' },
    { re: /^total\s+liability/i, key: 'liability' }
  ];
  function periodOf(lines) {
    const all = lines.join('\n'), fyM = all.match(/financial\s+year\s*:?\s*(20\d{2})\s*[-–]\s*(\d{2,4})/i);
    const tp = all.match(/tax\s+period\s*:?\s*([A-Za-z][A-Za-z0-9 ()\-–]*)/i);
    if (!fyM || !tp) return '';
    const y1 = +fyM[1], words = tp[1].toLowerCase().match(/[a-z]+/g) || [];
    // "April", or a quarter "Apr - Jun" / "Quarter 1 (Apr - Jun)": the return period is the last month named
    const ms = words.map(w => MONTHS.findIndex(m => w.length >= 3 && m.startsWith(w.slice(0, 3)))).filter(i => i >= 0);
    if (!ms.length) return '';
    const mi = ms[ms.length - 1] + 1, y = mi >= 4 ? y1 : y1 + 1;
    return String(mi).padStart(2, '0') + String(y);
  }
  function totalsFromPdfLines(lines) {
    lines = (lines || []).map(s => String(s).replace(/\s+/g, ' ').trim()).filter(Boolean);
    const out = { gstin: '', fp: periodOf(lines), totals: {}, used: [], warnings: [], liability: null };
    const g = lines.join(' ').match(GSTIN_RE); if (g) out.gstin = g[0];
    const T = out.totals, Zt = () => ({ T: 0, I: 0, C: 0, S: 0, Ce: 0 }), addTo = (k, v, valueOnly) => { const t = T[k] = T[k] || Zt(); t.T = r2(t.T + v[0]); if (!valueOnly) { t.I = r2(t.I + v[1]); t.C = r2(t.C + v[2]); t.S = r2(t.S + v[3]); t.Ce = r2(t.Ce + v[4]); } };
    // split into sections
    const secs = []; let cur = null;
    lines.forEach(l => {
      const s = SECTIONS.find(x => x.re.test(l));
      if (s) { cur = { def: s, head: l, rows: [] }; secs.push(cur); return; }
      if (cur) cur.rows.push(l);
    });
    const five = l => { const a = amounts(l); return a.length >= 5 ? a.slice(-5) : null; };
    // the section's own total: a "Net total" line, else a "Total" line, else the sum of its rows that carry five amounts
    function total(rows, filter) {
      const rs = rows.filter(l => (!filter || filter.test(l)) && five(l));
      const net = rs.filter(l => /net\s*total/i.test(l)); if (net.length) return { v: five(net[net.length - 1]), lines: net.slice(-1) };
      const tot = rs.filter(l => /^total\b|\btotal\b/i.test(l)); if (tot.length) return { v: five(tot[tot.length - 1]), lines: tot.slice(-1) };
      if (!rs.length) return null;
      return { v: rs.map(five).reduce((a, b) => a.map((x, i) => r2(x + b[i]))), lines: rs };
    }
    secs.forEach(sec => {
      const k = sec.def.key, rows = [sec.head].concat(sec.rows);
      const note = (key, res) => { if (res) out.used.push({ table: sec.head.slice(0, 70), bucket: key, lines: res.lines }); };
      if (k === 'b2b' || k === 'b2c' || k === 'deemed' || k === 'b2bRcm') { const r = total(rows); if (r) { addTo(k, r.v, sec.def.valueOnly); note(k, r); } }
      else if (k === 'exp' || k === 'sez') {
        const wp = total(rows, k === 'exp' ? /expwp\b|\bwpay\b|with\s+payment/i : /sezwp\b|with\s+payment/i), wop = total(rows, k === 'exp' ? /expwop\b|\bwopay\b|without\s+payment/i : /sezwop\b|without\s+payment/i);
        if (wp || wop) { if (wp) { addTo(k === 'exp' ? 'expWp' : 'sezWp', wp.v); note(k + 'Wp', wp); } if (wop) { addTo(k === 'exp' ? 'expWop' : 'sezWop', wop.v, true); note(k + 'Wop', wop); } }
        else { const r = total(rows); if (r) { const taxed = r.v[1] + r.v[2] + r.v[3] > 0, key = (k === 'exp' ? 'exp' : 'sez') + (taxed ? 'Wp' : 'Wop'); addTo(key, r.v, !taxed); note(key, r); } }
      }
      else if (k === 'cdnr' || k === 'cdnur') {
        const cn = total(rows.filter(l => /credit/i.test(l))), dn = total(rows.filter(l => /debit/i.test(l)));
        if (cn) { addTo('cnTax', cn.v); note('cnTax', cn); } if (dn) { addTo('dnTax', dn.v); note('dnTax', dn); }
        if (!cn && !dn) { const r = total(rows); if (r) { const neg = r.v[0] < 0; addTo(neg ? 'cnTax' : 'dnTax', r.v.map(Math.abs)); note(neg ? 'cnTax' : 'dnTax', r); } }
      }
      else if (k === 'nil') {
        rows.forEach(l => {
          const a = amounts(l); if (!a.length) return;
          if (/nil/i.test(l) && a.length === 1) addTo('nil', [a[0], 0, 0, 0, 0], true);
          else if (/exempt/i.test(l) && a.length === 1) addTo('exempt', [a[0], 0, 0, 0, 0], true);
          else if (/non[\s-]*gst/i.test(l) && a.length === 1) addTo('nongst', [a[0], 0, 0, 0, 0], true);
          else if (/total/i.test(l) && a.length >= 3) { const x = a.slice(-3); addTo('nil', [x[0], 0, 0, 0, 0], true); addTo('exempt', [x[1], 0, 0, 0, 0], true); addTo('nongst', [x[2], 0, 0, 0, 0], true); }
          else return;
          out.used.push({ table: sec.head.slice(0, 70), bucket: 'nil/exempt/non-GST', lines: [l] });
        });
      }
      else if (k === 'amend') { if (rows.some(l => amounts(l).some(x => x))) out.warnings.push('The PDF has amendments (' + sec.head.slice(0, 40) + '). Enter them in GSTR-9 Table 10/11 — they are not added here.'); }
      else if (k === 'liability') { const v = five(sec.head) || (sec.rows[0] && five(sec.rows[0])); if (v) out.liability = { T: v[0], I: v[1], C: v[2], S: v[3], Ce: v[4] }; }
    });
    if (!out.used.length) out.warnings.push('No GSTR-1 tables were recognised in this PDF. Type the totals in by hand.');
    // cross-check against the PDF's own "Total Liability" line
    if (out.liability) {
      const sumTax = k => { const t = T[k] || Zt(); return t.I + t.C + t.S + t.Ce; };
      const ours = r2(['b2b', 'b2c', 'sezWp', 'deemed', 'expWp', 'dnTax'].reduce((a, k) => a + sumTax(k), 0) - sumTax('cnTax'));
      const theirs = r2(out.liability.I + out.liability.C + out.liability.S + out.liability.Ce);
      out.check = { ours, theirs, ok: Math.abs(ours - theirs) <= 1 };
      if (!out.check.ok) out.warnings.push(`Tax read from the tables (₹${ours.toLocaleString('en-IN')}) does not match the PDF's Total Liability (₹${theirs.toLocaleString('en-IN')}). Check the figures before saving.`);
    }
    return out;
  }

  const api = { fromJsonText, mergeJsons, fromZip, fromWorkbook, fromTotals, totalsOf, pdfLines, totalsFromPdfLines, periodOf, excelDate, TOTAL_KEYS, VALUE_ONLY };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.VTG1Import = api;
})(typeof window !== 'undefined' ? window : globalThis);
