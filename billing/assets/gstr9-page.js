/* VISUTRA — Annual Return (GSTR-9) page (billing/gstr9.html).
   Wizard: 1 GSTIN + year → 2 your data → 3 portal files (GSTR-1, GSTR-2B, GSTR-3B, TCS) → 4 manual entries
           → 5 reconciliation → 6 GSTR-9 preview → 7 export / mark as final.
   All numbers are worked out by the engine (gstr9-engine.js, window.VTG9); this file loads data, draws the steps
   and saves. Storage (same Supabase table as everything else, only your own account can read/write it):
     users/<uid>/gstr9/<gstin>_<fy>                 the return: GSTR-3B grid, manual entries, TCS, settings, status
     users/<uid>/gstr9Uploads/<gstin>_<fy>_<type>_<period>   each uploaded GSTR-1 / GSTR-2B file (parsed)
     users/<uid>/gstr9Snapshots/<gstin>_<fy>_<time> the locked copy made by "Mark as Final" (can't be changed)
   Reads (never changes): invoices, products, gstImports + gstReturns (GST Online Seller), purchases, suppliers,
   purchaseProducts, buyerPurchases, buyerSuppliers, gstProfiles. */
let currentUser = null;
const G9 = { cfg: null, year: null, format: null, fy: '', gstin: '', profile: {}, gstins: [], ret: null, uploads: [], snapshots: [],
  raw: null, res: null, step: 1, final: false, saveTimer: null, help: {}, tot: null };
window.G9 = G9;   // for the browser console and the tests
const $ = id => document.getElementById(id);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const inr = n => (Number(n) < 0 ? '−' : '') + '₹' + Math.abs(Number(n) || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const amt = n => (Number(n) || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const numIn = v => { const n = parseFloat(String(v == null ? '' : v).replace(/[₹,\s]/g, '')); return isFinite(n) ? n : 0; };
const col = name => db.collection('users').doc(currentUser.uid).collection(name);
const retId = () => G9.gstin + '_' + G9.fy;
function msg(text, ok){ const el = $('g9Msg'); el.textContent = text || ''; el.className = 'msg ' + (ok ? 'ok' : 'error'); }
const STEPS = ['Select GSTIN & year', 'Your data', 'Portal files', 'Manual entries', 'Reconciliation', 'GSTR-9 preview', 'Export / Finalize'];
const BADGE = { ok: ['ok', '✔ matched'], minor: ['warn', '⚠ minor diff'], bad: ['bad', '✖ mismatch'], na: ['off', '— no data'] };
const badge = s => `<span class="badge ${BADGE[s][0]}">${BADGE[s][1]}</span>`;

/* ================= start ================= */
auth.onAuthStateChanged(async user => {
  if(!user){ window.location.href = 'login.html?redirect=' + encodeURIComponent('gstr9.html'); return; }
  const snap = await db.collection('users').doc(user.uid).get();
  if(!snap.exists || !snap.data().profileComplete){ window.location.href = 'complete-profile.html?redirect=' + encodeURIComponent('gstr9.html'); return; }
  currentUser = user; G9.profile = snap.data() || {};
  mountUserMenu('userMenuMount', user, { showBillingLink: true, basePath: '' });
  try{
    G9.cfg = window.VTG9_CONFIG || await fetch('assets/gstr9-config.json', { cache: 'no-cache' }).then(r => r.json());
  }catch(e){ $('g9Body').innerHTML = '<div class="card"><p class="msg error">Could not load the GSTR-9 settings file (assets/gstr9-config.json).</p></div>'; return; }
  // GSTINs: your Business Profile + the ones saved in GST Online Seller
  const g = new Set(); if(G9.profile.gstin) g.add(String(G9.profile.gstin).toUpperCase());
  try{ (await col('gstProfiles').get()).docs.forEach(d => { const x = d.data(); const v = String(x.gstin || d.id || '').toUpperCase(); if(/^\d{2}[A-Z0-9]{13}$/.test(v)) g.add(v); }); }catch(e){}
  G9.gstins = Array.from(g);
  let saved = {}; try{ saved = JSON.parse(localStorage.getItem('vtG9Sel') || '{}'); }catch(e){}
  G9.fy = G9.cfg.years[saved.fy] ? saved.fy : G9.cfg.defaultYear;
  G9.gstin = G9.gstins.includes(saved.gstin) ? saved.gstin : (G9.gstins[0] || '');
  G9.step = 1;
  if(G9.gstin){ await selectReturn(); G9.step = saved.gstin === G9.gstin && saved.step ? saved.step : 2; }
  render();
});

/* ================= load & compute ================= */
async function selectReturn(){
  G9.year = G9.cfg.years[G9.fy]; G9.format = G9.cfg.formats[G9.year.format];
  G9.tot = null; G9.portalChecks = null;
  try{ localStorage.setItem('vtG9Sel', JSON.stringify({ gstin: G9.gstin, fy: G9.fy, step: G9.step })); }catch(e){}
  msg('');
  $('g9Body').innerHTML = '<div class="card"><p class="sub" style="margin:0">Loading your data for ' + esc(G9.gstin) + ' · ' + esc(G9.year.label) + '…</p></div>';
  const r = await col('gstr9').doc(retId()).get();
  G9.ret = Object.assign({ gstin: G9.gstin, fy: G9.fy, status: 'DRAFT', gstr3b: {}, manual: {}, tcs: {}, settings: {} }, r.exists ? r.data() : {});
  ['gstr3b', 'manual', 'tcs', 'settings'].forEach(k => { G9.ret[k] = G9.ret[k] || {}; });
  G9.final = G9.ret.status === 'FINAL';
  const [up, sn] = await Promise.all([
    col('gstr9Uploads').where('gstin', '==', G9.gstin).get().catch(() => ({ docs: [] })),
    col('gstr9Snapshots').where('gstin', '==', G9.gstin).get().catch(() => ({ docs: [] }))
  ]);
  G9.uploads = up.docs.map(d => Object.assign({ id: d.id }, d.data())).filter(u => u.fy === G9.fy);
  G9.snapshots = sn.docs.map(d => Object.assign({ id: d.id }, d.data())).filter(u => u.fy === G9.fy);
  await loadRaw();
  compute();
}
async function loadRaw(){
  const own = String(G9.profile.gstin || '').toUpperCase() === G9.gstin;   // Billing + purchases belong to your Business Profile GSTIN
  const safe = p => p.then(s => s.docs.map(d => Object.assign({ id: d.id }, d.data()))).catch(() => []);
  const [invoices, products, imports, gstReturns, purchases, suppliers, pprods, bpur, bsup] = await Promise.all([
    own ? safe(col('invoices').get()) : [], own ? safe(col('products').get()) : [],
    safe(col('gstImports').where('gstin', '==', G9.gstin).get()), safe(col('gstReturns').get()),
    own ? safe(col('purchases').get()) : [], own ? safe(col('suppliers').get()) : [], own ? safe(col('purchaseProducts').get()) : [],
    own ? safe(col('buyerPurchases').get()) : [], own ? safe(col('buyerSuppliers').get()) : []
  ]);
  G9.raw = { own, invoices, products, imports, gstReturns: gstReturns.filter(r => String(r.gstin || '').toUpperCase() === G9.gstin), purchases, suppliers, pprods, bpur, bsup };
}
function purchaseList(){
  const R = G9.raw, st = G9.gstin.slice(0, 2), out = [];
  const pp = {}; R.pprods.forEach(p => { pp[p.id] = p; });
  const sup = {}; R.suppliers.forEach(s => { sup[s.id] = s; });
  const bs = {}; R.bsup.forEach(s => { bs[s.id] = s; });
  const map = (p, sMap, side) => {
    const s = sMap[p.supplierId] || {}, g = String(p.gstin || s.gstin || '').trim().toUpperCase();
    return { id: side + ':' + p.id, date: p.date, gstin: g, name: p.supplierName || s.name || '', no: p.invoiceNo || '', rchrg: !!p.reverseCharge, itcEligible: p.itcEligible,
      deleted: !!p.deleted, inter: g ? g.slice(0, 2) !== st : false,
      items: (p.items || []).map(li => ({ name: li.name || (pp[li.productId] || {}).name || '', hsn: li.hsn || (pp[li.productId] || {}).hsn || '', unit: li.unit || (pp[li.productId] || {}).unit || 'OTH',
        qty: Number(li.qty) || 0, rate: Number(li.gstRate) || 0, taxable: Number(li.taxable) || 0, cess: Number(li.cess) || 0 })) };
  };
  R.purchases.forEach(p => out.push(map(p, sup, 'billing')));
  if(G9.ret.settings.buyerPurchases !== false) R.bpur.forEach(p => out.push(map(p, bs, 'buyer')));
  return out;
}
function compute(){
  const R = G9.raw, months = VTG9.fyMonths(G9.year), st = G9.gstin.slice(0, 2);
  const hsn = {}; R.products.forEach(p => { hsn[p.id] = p.hsn; });
  const gstr1 = {}, eco = {};
  months.forEach(m => {
    const invs = R.invoices.filter(i => String(i.date || '').slice(0, 7) === m);
    const b = VTG9.booksMonth(VTGst, { invoices: invs, hsnOf: id => hsn[id], imports: R.imports, month: m, gstin: G9.gstin, stateCode: st, ecoGstinOf: e => VTGst.ecoGstin(e, st) });
    gstr1[m] = b.json;
    Object.keys(b.eco).forEach(e => { (eco[e] = eco[e] || {})[m] = b.eco[e]; });
  });
  // TCS: what you typed here, plus the operator figures saved in GST Online Seller → TCS Reconcile
  const tcs = {};
  R.gstReturns.forEach(r => Object.keys(r.portal || {}).forEach(e => Object.keys(r.portal[e] || {}).forEach(m => { (tcs[e] = tcs[e] || {})[m] = { net: r.portal[e][m], from: 'tool' }; })));
  Object.keys(G9.ret.tcs).forEach(e => Object.keys(G9.ret.tcs[e] || {}).forEach(m => {
    const v = G9.ret.tcs[e][m] || {}; if(v.net === '' && v.tax === '') return;
    tcs[e] = tcs[e] || {}; tcs[e][m] = Object.assign({}, tcs[e][m] || {}, v.net !== '' && v.net != null ? { net: numIn(v.net), from: 'you' } : {}, v.tax !== '' && v.tax != null ? { tax: numIn(v.tax) } : {});
    if(v.net === '' || v.net == null){ if(tcs[e][m].from !== 'tool') delete tcs[e][m].net; }
  }));
  G9.books = { gstr1, eco };
  G9.purch = purchaseList();
  const filed = { gstr1: G9.uploads.filter(u => u.type === 'gstr1').map(u => ({ months: u.months, json: u.json, file: u.file })) };
  const twoB = G9.uploads.filter(u => u.type === 'gstr2b').map(u => ({ period: u.period, rows: u.rows || [] }));
  G9.res = VTG9.build({ year: G9.year, format: G9.format, months, gstin: G9.gstin, stateCode: st,
    books: { gstr1, purchases: G9.purch, eco }, filed, gstr3b: G9.ret.gstr3b, twoB, tcs, manual: G9.ret.manual, ecoPan: Object.fromEntries(Object.entries(VTGst.ECO || {}).map(([k, v]) => [k, v.pan])),
    settings: { tolerance: G9.ret.settings.tolerance != null ? G9.ret.settings.tolerance : G9.year.tolerance, minorPct: G9.year.minorPct,
      otherPanTurnover: numIn(G9.ret.settings.otherPanTurnover), quarterly: !!G9.ret.settings.quarterly } });
  G9.tcsMerged = tcs;
  // R8: compared with the GSTR-9 the portal auto-filled from your filed returns (if you uploaded it)
  G9.portal9 = null;
  const sys = G9.uploads.find(u => u.type === 'gstr9sys');
  if(sys && window.VTG9Portal){
    try{
      G9.portal9 = VTG9Portal.fromPortalJson(sys.json, G9.format);
      const r = VTG9Portal.compare(G9.res, G9.portal9, { format: G9.format, tolerance: G9.ret.settings.tolerance != null ? G9.ret.settings.tolerance : G9.year.tolerance, minorPct: G9.year.minorPct });
      G9.res.recon.checks.R8 = r.check; G9.res.mismatches = G9.res.mismatches.concat(r.issues);
    }catch(e){ G9.portal9 = null; }
  }
}
function save(){
  if(G9.final) return;
  clearTimeout(G9.saveTimer);
  G9.saveTimer = setTimeout(async () => {
    try{
      await col('gstr9').doc(retId()).set({ gstin: G9.gstin, fy: G9.fy, status: 'DRAFT', gstr3b: G9.ret.gstr3b, manual: G9.ret.manual, tcs: G9.ret.tcs, settings: G9.ret.settings,
        updatedAt: firebase.firestore.FieldValue.serverTimestamp() }, { merge: true });
      const el = $('g9Saved'); if(el) el.textContent = '✓ Saved ' + new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
    }catch(e){ msg('Could not save: ' + (e.message || e), false); }
  }, 700);
}
function recompute(){ compute(); renderBanner(); renderSteps(); }

/* ================= frame ================= */
function render(){ renderBanner(); renderSteps(); renderStep(); }
function renderBanner(){
  const el = $('g9Banner'); if(!G9.res || !G9.year){ el.innerHTML = ''; return; }
  const a = G9.res.applicability, today = new Date().toISOString().slice(0, 10);
  const days = Math.ceil((new Date(G9.year.dueDate) - new Date(today)) / 864e5);
  el.innerHTML = `
    <div class="g9-note ${a.level === 'optional' ? 'green' : 'blue'}"><b>${esc(a.text)}</b> PAN-level aggregate turnover ${inr(G9.res.turnover.pan)}
      (this GSTIN ${inr(G9.res.turnover.gstin)}${numIn(G9.ret.settings.otherPanTurnover) ? ` + other GSTINs ${inr(G9.ret.settings.otherPanTurnover)}` : ''}).
      Limits: optional up to ${inr(G9.year.optionalUpTo)}, GSTR-9C above ${inr(G9.year.gstr9cAbove)}.</div>
    ${dueNote(days, today)}
    <div class="g9-note">ITC for ${esc(G9.fy)} could only be claimed in GSTR-3B up to <b>${VTG9.fmtDate(G9.year.itcCutoff)}</b> (section 16(4)) — GSTR-9 cannot bring missed ITC back.${G9.year.itcNote ? ' ' + esc(G9.year.itcNote) : ''}
      ${G9.year.gstr9cNote ? `GSTR-9C for this year: ${esc(G9.year.gstr9cNote)}.` : ''}</div>
    ${G9.final ? `<div class="g9-note green"><b>Marked as final</b> on ${esc(stamp(G9.ret.finalizedAt))}. The data is locked — GSTR-9 can't be revised after filing.</div>` : ''}`;
}
function dueNote(days, today){
  const y = G9.year, bar = y.timeBarredAfter, extra = y.dueNote ? ` (${esc(y.dueNote)})` : '';
  if(days >= 0) return `<div class="g9-note">Due date <b>${VTG9.fmtDate(y.dueDate)}</b>${extra} — ${days} day${days === 1 ? '' : 's'} left.</div>`;
  if(bar && today > bar) return `<div class="g9-note red">Due date was <b>${VTG9.fmtDate(y.dueDate)}</b>${extra}. The GST portal no longer accepts GSTR-9 for ${esc(G9.fy)}: returns can't be filed more than 3 years after their due date (section 44, from the Finance Act 2023).
    Use this page to check your old records, or to reply to a notice for this year.</div>`;
  const left = bar ? Math.ceil((new Date(bar) - new Date(today)) / 864e5) : null;
  return `<div class="g9-note ${left != null && left <= 60 ? 'red' : ''}">Due date was <b>${VTG9.fmtDate(y.dueDate)}</b>${extra} — <b>overdue</b> (late fee applies).${bar ? ` If you haven't filed it, the portal accepts it only until <b>${VTG9.fmtDate(bar)}</b> (3 years after the due date)${left != null ? ` — ${left} day${left === 1 ? '' : 's'} left` : ''}.` : ''}</div>`;
}
const stamp = t => { const s = t && (t.toDate ? t.toDate() : t.__ts ? new Date(t.__ts) : new Date(t)); return s && !isNaN(s) ? s.toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : ''; };
function stepState(i){
  if(!G9.res) return '';
  const R = G9.res, has1 = G9.uploads.some(u => u.type === 'gstr1'), has2b = G9.uploads.some(u => u.type === 'gstr2b'), has3b = R.has3b;
  if(i === 1) return G9.gstin ? 'done' : '';
  if(i === 2) return 'done';
  if(i === 3) return has1 && has2b && has3b ? 'done' : 'warn';
  if(i === 4) return Object.keys(G9.ret.manual || {}).length ? 'done' : '';
  if(i === 5) return Object.values(R.recon.checks).some(c => c.status === 'bad') ? 'warn' : 'done';
  if(i === 7) return G9.final ? 'done' : '';
  return '';
}
function renderSteps(){
  $('g9Steps').innerHTML = STEPS.map((s, i) => `<li><button type="button" class="${G9.step === i + 1 ? 'on ' : ''}${stepState(i + 1)}" ${!G9.gstin && i ? 'disabled' : ''} onclick="goStep(${i + 1})" aria-current="${G9.step === i + 1 ? 'step' : 'false'}"><b>${stepState(i + 1) === 'done' && G9.step !== i + 1 ? '✓' : i + 1}</b>${esc(s)}</button></li>`).join('');
}
function goStep(i){ G9.step = i; try{ localStorage.setItem('vtG9Sel', JSON.stringify({ gstin: G9.gstin, fy: G9.fy, step: i })); }catch(e){} renderSteps(); renderStep(); window.scrollTo({ top: $('g9Steps').offsetTop - 70, behavior: 'smooth' }); }
function nav(prev, next){ return `<div class="g9-row" style="justify-content:space-between;margin-top:14px">${prev ? `<button class="btn" onclick="goStep(${prev})">← Back</button>` : '<span></span>'}<span class="sub" id="g9Saved"></span>${next ? `<button class="btn primary" onclick="goStep(${next})">Next: ${esc(STEPS[next - 1])} →</button>` : ''}</div>`; }
function renderStep(){
  const fn = [step1, step2, step3, step4, step5, step6, step7][G9.step - 1] || step1;
  $('g9Body').innerHTML = `<div class="${G9.final ? 'g9-final' : ''}">${fn()}</div>`;
  if(G9.final) $('g9Body').querySelectorAll('input,select,textarea').forEach(e => { if(!e.dataset.keep) e.disabled = true; });
}

/* ================= step 1 ================= */
function step1(){
  const years = Object.keys(G9.cfg.years);
  return `<div class="card"><h2>1 · Select GSTIN and financial year</h2>
    <div class="grid2">
      <div class="field"><label for="g9Gstin">GSTIN</label>
        ${G9.gstins.length ? `<select id="g9Gstin" data-keep="1">${G9.gstins.map(g => `<option ${g === G9.gstin ? 'selected' : ''}>${esc(g)}</option>`).join('')}</select>`
          : `<input id="g9Gstin" data-keep="1" maxlength="15" placeholder="e.g. 09ABCDE1234F1Z5" style="text-transform:uppercase">`}
        <p class="sub" style="margin-top:4px">Billing invoices and purchases are included for your Business Profile GSTIN (${esc(G9.profile.gstin || 'not set')}). Marketplace imports are read for any GSTIN saved in GST Online Seller.</p></div>
      <div class="field"><label for="g9Fy">Financial year</label><select id="g9Fy" data-keep="1">${years.map(y => `<option value="${esc(y)}" ${y === G9.fy ? 'selected' : ''}>${esc(G9.cfg.years[y].label)}</option>`).join('')}</select>
        <p class="sub" style="margin-top:4px">Due date ${VTG9.fmtDate(G9.cfg.years[G9.fy].dueDate)}. Every year from FY 2017-18 is here — for an old year, add the GSTR-1 you filed in step 3 (ZIP, Excel, PDF or typed totals).</p></div>
    </div>
    <button class="btn primary" data-keep="1" onclick="pickReturn()">Open this return</button>
    <div class="g9-note blue" style="margin-top:14px"><b>How it works:</b> your own data is pulled automatically (step 2). Then upload what the GST portal shows (step 3), add the few things only you know (step 4), fix the mismatches the checks find (step 5), and copy the finished tables into the portal (steps 6–7).</div>
  </div>`;
}
async function pickReturn(){
  const g = String($('g9Gstin').value || '').trim().toUpperCase(), fy = $('g9Fy').value;
  if(!/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(g)){ msg('Enter a valid 15-character GSTIN.', false); return; }
  G9.gstin = g; G9.fy = fy; if(!G9.gstins.includes(g)) G9.gstins.push(g);
  try{ await selectReturn(); }catch(e){ msg('Could not load: ' + (e.message || e), false); return; }
  G9.step = 2; render();
}

/* ================= step 2 ================= */
function step2(){
  const R = G9.raw, months = VTG9.fyMonths(G9.year), S = G9.res.summary;
  const invN = R.invoices.filter(i => !i.deleted && i.date >= G9.year.start && i.date <= G9.year.end).length;
  const impMonths = Array.from(new Set(R.imports.filter(i => months.includes(i.month)).map(i => i.month)));
  const pIn = G9.purch.filter(p => !p.deleted && p.date >= G9.year.start && p.date <= G9.year.end);
  const ops = Object.keys(G9.books.eco);
  const rows = months.map(m => {
    const s = VTG9.gstr1Summary(G9.books.gstr1[m]);
    const ecoM = ops.map(e => G9.books.eco[e][m] ? `${e[0] + e.slice(1).toLowerCase()} ${amt(G9.books.eco[e][m])}` : '').filter(Boolean).join(' · ');
    return `<tr><td>${VTG9.monthLabel(m)}</td><td>${amt(s.b2b.T)}</td><td>${amt(s.b2c.T)}</td><td>${amt(s.taxedNet.I + s.taxedNet.C + s.taxedNet.S)}</td><td style="text-align:left;font-size:12px">${esc(ecoM || '—')}</td><td>${amt(G9.purch.filter(p => !p.deleted && String(p.date).slice(0, 7) === m).reduce((a, p) => a + VTG9.taxOf(VTG9.purchaseItc(p, G9.gstin.slice(0, 2))), 0))}</td><td>${G9.res.sources[m] === 'filed' ? '<span class="badge ok">filed GSTR-1</span>' : '<span class="badge off">books</span>'}</td></tr>`;
  }).join('');
  return `<div class="card"><h2>2 · Your data for ${esc(G9.year.label)}</h2>
    <p class="sub">Pulled automatically — nothing is copied or changed. Fix anything wrong at the source (Billing, Purchase Entry or GST Online Seller) and come back.</p>
    ${!R.own ? `<div class="g9-note">This GSTIN is not your Business Profile GSTIN, so Billing invoices and purchases are not included — only marketplace imports saved for it in GST Online Seller.</div>` : ''}
    <div class="g9-kpis">
      <div class="g9-kpi"><span>Billing invoices</span><b>${invN}</b></div>
      <div class="g9-kpi"><span>Marketplace months imported</span><b>${impMonths.length} of 12</b></div>
      <div class="g9-kpi"><span>Purchase entries</span><b>${pIn.length}</b></div>
      <div class="g9-kpi"><span>Outward taxable (Table 4N)</span><b>${inr(G9.res.values['4N'].T)}</b></div>
      <div class="g9-kpi"><span>Total turnover (5N)</span><b>${inr(G9.res.values['5N'].T)}</b></div>
      <div class="g9-kpi"><span>ITC in books</span><b>${inr(VTG9.taxOf(G9.res.itcBooks.elig) + VTG9.taxOf(G9.res.itcBooks.rcmReg) + VTG9.taxOf(G9.res.itcBooks.rcmUnreg))}</b></div>
    </div>
    <div class="g9-scroll"><table class="g9-tbl"><thead><tr><th>Month</th><th>B2B taxable</th><th>B2C taxable</th><th>Tax on sales</th><th style="text-align:left">Marketplace (taxable)</th><th>ITC in purchases</th><th>Part II uses</th></tr></thead><tbody>${rows}</tbody></table></div>
    ${impMonths.length < 12 ? `<div class="g9-note">Marketplace data is missing for ${12 - impMonths.length} month(s). Import the Amazon / Flipkart / Meesho reports in <a href="../tools/gst-seller.html">GST Online Seller</a> (it also checks TCS).</div>` : ''}
    <label style="display:flex;gap:8px;align-items:center;margin-top:12px;font-size:13.5px"><input type="checkbox" ${G9.ret.settings.buyerPurchases !== false ? 'checked' : ''} onchange="G9.ret.settings.buyerPurchases=this.checked;save();recompute();renderStep()"> Include purchases entered in the <b>Buyer</b> section (same GSTIN) for ITC</label>
    ${nav(1, 3)}</div>`;
}

/* ================= step 3 ================= */
function step3(){
  const months = VTG9.fyMonths(G9.year), q = !!G9.ret.settings.quarterly;
  const g1 = G9.uploads.filter(u => u.type === 'gstr1').sort((a, b) => a.months[0].localeCompare(b.months[0]));
  const g2 = G9.uploads.filter(u => u.type === 'gstr2b').sort((a, b) => a.period.localeCompare(b.period));
  const ups = (list, f) => list.length ? `<ul style="margin:8px 0 0;padding-left:18px;font-size:13px">${list.map(u => `<li>${f(u)} — ${esc(u.file || '')} <button class="btn small danger" style="padding:2px 8px" onclick="removeUpload('${esc(u.id)}')">✕</button></li>`).join('')}</ul>` : '<p class="sub" style="margin:6px 0 0">None uploaded yet.</p>';
  const ops = Array.from(new Set(Object.keys(G9.books.eco).concat(Object.keys(G9.ret.tcs || {})).concat(['AMAZON', 'FLIPKART', 'MEESHO']))).filter(e => VTGst.ECO[e]);
  return `<div class="card"><h2>3 · Files from the GST portal</h2>
    <p class="sub">Upload what you actually <b>filed</b>. GSTR-9 on the portal is filled from your filed returns, so these decide Part II, and the checks compare them with your books.</p>
    <label style="display:flex;gap:8px;align-items:center;font-size:13.5px;margin-bottom:6px"><input type="checkbox" ${q ? 'checked' : ''} onchange="G9.ret.settings.quarterly=this.checked;save();recompute();renderStep()"> I file quarterly (QRMP scheme) — GSTR-1 and GSTR-3B per quarter</label>

    <details class="g9-m" open><summary>A · Filed GSTR-1 <span class="badge ${g1Missing().length ? 'warn' : 'ok'}">${g1.length} file(s)</span></summary><div>
      <p class="sub" style="margin-bottom:4px">Any of these works, for this year or an old one — you can pick several files at once:</p>
      <ul class="g9-ways">
        <li><b>ZIP or JSON</b> from the GST portal: Returns Dashboard → pick the year and ${q ? 'quarter' : 'month'} → GSTR-1 tile → <b>PREPARE OFFLINE</b> → Download tab → <b>GENERATE JSON FILE TO DOWNLOAD</b> (ready in about 20 minutes). Best — every invoice is checked.</li>
        <li><b>Excel</b>: the GST Offline Tool workbook (sheets b2b, b2cl, b2cs, cdnr, cdnur, exp, exemp, hsn). Pick the ${q ? 'quarter' : 'month'} first.</li>
        <li><b>PDF</b> of the filed return (GSTR-1 → View → Download PDF). Only totals are read, and you check them before saving.</li>
        <li>No file? <b>Type the totals</b> from the filed return.</li></ul>
      <div class="g9-row"><div class="field"><label for="g9G1Period">${q ? 'Quarter' : 'Month'} (for Excel, PDF and typed totals)</label><select id="g9G1Period">${periodOptions(G9.tot && G9.tot.period)}</select></div>
        <div class="field" style="flex:1"><label for="g9G1File">Filed GSTR-1 file(s) — .zip .json .xlsx .pdf</label><input type="file" id="g9G1File" accept=".json,.zip,.xlsx,.xls,.pdf,application/json,application/zip,application/pdf" multiple onchange="uploadGstr1(this)"></div>
        <button class="btn small" id="g9TypeBtn" onclick="openTotals()">Type totals</button></div>
      <div id="g9TotForm">${G9.tot ? totalsForm() : ''}</div>
      ${ups(g1, u => '<b>' + esc(VTG9.periodLabel(u.months)) + '</b> · ' + esc(SRC[u.source || 'json'] || u.source) + (u.source === 'typed' || u.source === 'pdf' ? ` <button class="btn small" style="padding:2px 8px" onclick="editTotals('${esc(u.id)}')">Edit</button>` : ''))}
      ${g1.length && g1Missing().length ? `<p class="sub" style="margin:6px 0 0">Not added yet: ${g1Missing().map(esc).join(', ')}. Those ${q ? 'quarters' : 'months'} use your books.</p>` : ''}
    </div></details>

    <details class="g9-m" ${g1.length ? '' : 'open'}><summary>B · GSTR-2B <span class="badge ${g2.length ? 'ok' : 'warn'}">${g2.length} of 12 month(s)</span></summary><div>
      <p class="sub">GST portal → Returns → GSTR-2B → Download (JSON or Excel), one file per month. Used for Table 8A and check R4.</p>
      <div class="g9-row"><div class="field"><label for="g92bMonth">Month (for Excel files)</label><select id="g92bMonth">${months.map(m => `<option value="${m}">${VTG9.monthLabel(m)}</option>`).join('')}</select></div>
        <div class="field" style="flex:1"><label for="g92bFile">GSTR-2B file(s)</label><input type="file" id="g92bFile" accept=".json,.xlsx,.xls" multiple onchange="upload2b(this)"></div></div>
      ${ups(g2, u => '<b>' + VTG9.monthLabel(u.period) + '</b> · ' + (u.rows || []).length + ' document(s)')}
    </div></details>

    <details class="g9-m"><summary>C · GSTR-3B figures <span class="badge ${G9.res.has3b ? 'ok' : 'warn'}">${Object.keys(G9.ret.gstr3b).length} ${q ? 'quarter(s)' : 'month(s)'}</span></summary><div>
      <p class="sub">Type the numbers from each filed GSTR-3B (portal → GSTR-3B → View / Download PDF). <b>Fill from books</b> copies what your own data says — then correct it to what you actually filed.</p>
      <div class="g9-row" style="margin-bottom:8px;align-items:flex-end"><button class="btn small" onclick="fill3bAll()">Fill empty ${q ? 'quarters' : 'months'} from books</button>
        <div class="field"><label for="g93bMonth">${q ? 'Quarter' : 'Month'} (if the file doesn't say)</label><select id="g93bMonth">${periodOptions()}</select></div>
        <div class="field" style="flex:1"><label for="g93bFile">Or read a GSTR-3B file — JSON, or the GSTR-3B Excel Utility (.xlsm)</label><input type="file" id="g93bFile" accept=".json,.xlsm,.xlsx,application/json" multiple onchange="upload3b(this)"></div></div>
      <p class="sub" style="margin-top:0">A file fills Tables 3.1, 4 and 5.1 and the tax payable; type how the tax was <b>paid</b> (6.1) from the filed return.</p>
      ${(q ? VTG9.quarters(months).map(x => x[2]) : months).map(m => g3Block(m, q)).join('')}
    </div></details>

    <details class="g9-m"><summary>D · Marketplace TCS (operator figures)</summary><div>
      <p class="sub">The net value each operator reported against your GSTIN (portal → Returns → TCS and TDS credit received), or just the TCS amount — the check works out the value at ${tcsWords()}. Figures you saved in GST Online Seller → TCS Reconcile appear automatically. <b>TCS is a credit, not tax you owe.</b></p>
      <div class="g9-scroll"><table class="g9-tbl"><thead><tr><th>Month</th>${ops.map(e => `<th>${esc(VTGst.ECO[e].name)} net value</th><th>${esc(VTGst.ECO[e].name)} TCS ₹</th>`).join('')}</tr></thead><tbody>
      ${months.map(m => `<tr><td>${VTG9.monthLabel(m)}</td>${ops.map(e => { const v = ((G9.ret.tcs[e] || {})[m]) || {}, t = ((G9.tcsMerged[e] || {})[m]) || {};
        return `<td><input inputmode="decimal" value="${v.net != null && v.net !== '' ? esc(v.net) : (t.from === 'tool' ? esc(t.net) : '')}" placeholder="${t.from === 'tool' ? 'from GST Online Seller' : ''}" aria-label="${esc(e)} ${m} net value" onchange="setTcs('${e}','${m}','net',this.value)"></td><td><input inputmode="decimal" value="${v.tax != null ? esc(v.tax) : ''}" aria-label="${esc(e)} ${m} TCS" onchange="setTcs('${e}','${m}','tax',this.value)"></td>`; }).join('')}</tr>`).join('')}
      </tbody></table></div>
    </div></details>
    <details class="g9-m" ${G9.uploads.some(u => u.type === 'gstr9sys') ? 'open' : ''}><summary>E · GSTR-9 auto-filled by the portal <span class="badge ${G9.portal9 ? 'ok' : 'off'}">${G9.portal9 ? 'uploaded' : 'optional'}</span></summary><div>
      <p class="sub">GST portal → Annual Return → pick ${esc(G9.fy)} → GSTR-9 tile → <b>PREPARE OFFLINE</b> → Download tab → <b>GENERATE JSON FILE TO DOWNLOAD</b> (about 20 minutes; unzip it). The portal fills it from the GSTR-1 and GSTR-3B you filed. Step 5 then compares it with this page, row by row (check R8).</p>
      <input type="file" id="g9SysFile" accept=".json,.zip,application/json,application/zip" onchange="uploadSys9(this)">
      ${G9.portal9 ? `<p class="sub" style="margin:6px 0 0">Uploaded: <b>${esc((G9.uploads.find(u => u.type === 'gstr9sys') || {}).file || '')}</b> — 6A (ITC in GSTR-3B) ${inr(sumTax(G9.portal9.values['6A']))}, 8A (GSTR-2B) ${inr(sumTax(G9.portal9.values['8A']))}. <button class="btn small danger" style="padding:2px 8px" onclick="removeUpload('${esc((G9.uploads.find(u => u.type === 'gstr9sys') || {}).id || '')}')">✕</button></p>` : ''}
    </div></details>

    ${nav(2, 4)}</div>`;
}
const G3F = [
  ['t31a', '3.1(a) Outward taxable (other than zero/nil/exempt)', ['T', 'I', 'C', 'S', 'Ce']],
  ['t31b', '3.1(b) Zero rated (export / SEZ)', ['T', 'I', 'Ce']],
  ['t31c', '3.1(c) Nil rated / exempted', ['T']],
  ['t31d', '3.1(d) Inward supplies liable to reverse charge', ['T', 'I', 'C', 'S', 'Ce']],
  ['t31e', '3.1(e) Non-GST outward', ['T']],
  ['t4a', '4(A) ITC available (total of 4A(1)–(5))', ['I', 'C', 'S', 'Ce']],
  ['t4b', '4(B) ITC reversed', ['I', 'C', 'S', 'Ce']]
];
function tcsWords(){
  const r = (G9.year.tcsRates || []).filter(x => x.from <= G9.year.end);
  if(!r.length) return esc(G9.year.tcsRatePct) + '%';
  return r.map((x, i) => (i ? ', ' : '') + esc(x.pct) + '%' + (i || x.from > G9.year.start ? ' from ' + VTG9.fmtDate(x.from) : '')).join('') + (r[0].from > G9.year.start ? ' (no TCS before that)' : '');
}
function g3Block(m, q){
  const g = G9.ret.gstr3b[m], label = q ? VTG9.periodLabel(VTG9.quarters(VTG9.fyMonths(G9.year)).find(x => x[2] === m)) : VTG9.monthLabel(m);
  const cl = G9.cfg.colLabels, val = (k, c) => g && g[k] && g[k][c] ? g[k][c] : '';
  const inp = (path, v, lbl) => `<input inputmode="decimal" value="${esc(v)}" aria-label="${esc(label + ' ' + lbl)}" onchange="set3b('${m}','${path}',this.value)">`;
  return `<details class="g9-m"><summary>${esc(label)} ${g ? '<span class="badge ok">entered</span>' : '<span class="badge off">empty</span>'}
      <button class="btn small" style="margin-left:auto" onclick="event.preventDefault();fill3b('${m}',${q})">Fill from books</button>${g ? `<button class="btn small danger" onclick="event.preventDefault();clear3b('${m}')">Clear</button>` : ''}</summary><div>
    <div class="g9-scroll"><table class="g9-tbl"><thead><tr><th class="lbl">Table 3.1 / 4</th>${['T', 'I', 'C', 'S', 'Ce'].map(c => `<th>${cl[c]}</th>`).join('')}</tr></thead><tbody>
    ${G3F.map(([k, l, cs]) => `<tr><td class="lbl">${esc(l)}</td>${['T', 'I', 'C', 'S', 'Ce'].map(c => `<td>${cs.includes(c) ? inp(k + '.' + c, val(k, c), l + ' ' + cl[c]) : ''}</td>`).join('')}</tr>`).join('')}
    </tbody></table></div>
    <p class="sub" style="margin:10px 0 4px"><b>6.1 Payment of tax</b> — payable, and how it was paid (ITC of each head, and cash).</p>
    <div class="g9-scroll"><table class="g9-tbl"><thead><tr><th class="lbl">Head</th><th>Tax payable</th><th>Paid: IGST ITC</th><th>Paid: CGST ITC</th><th>Paid: SGST ITC</th><th>Paid: Cess ITC</th><th>Paid in cash</th></tr></thead><tbody>
    ${['igst', 'cgst', 'sgst', 'cess'].map(h => `<tr><td class="lbl">${h.toUpperCase()}</td>${['payable', 'itcI', 'itcC', 'itcS', 'itcCe', 'cash'].map(k => `<td>${inp('pay.' + h + '.' + k, g && g.pay && g.pay[h] && g.pay[h][k] ? g.pay[h][k] : '', h + ' ' + k)}</td>`).join('')}</tr>`).join('')}
    ${['interest', 'latefee'].map(h => `<tr><td class="lbl">${h === 'interest' ? 'Interest' : 'Late fee'}</td><td>${inp('pay.' + h + '.payable', g && g.pay && g.pay[h] ? g.pay[h].payable || '' : '', h + ' payable')}</td><td></td><td></td><td></td><td></td><td>${inp('pay.' + h + '.cash', g && g.pay && g.pay[h] ? g.pay[h].cash || '' : '', h + ' cash')}</td></tr>`).join('')}
    </tbody></table></div></div></details>`;
}
function set3b(m, path, v){
  const g = G9.ret.gstr3b[m] = G9.ret.gstr3b[m] || VTG9.emptyGrid();
  const p = path.split('.'); let o = g; p.slice(0, -1).forEach(k => { o = o[k] = o[k] || {}; }); o[p[p.length - 1]] = numIn(v);
  save(); recompute();
}
function monthsOf3b(m, q){ return q ? VTG9.quarters(VTG9.fyMonths(G9.year)).find(x => x[2] === m) : [m]; }
function fromBooks(m, q){
  const ms = monthsOf3b(m, q), st = G9.gstin.slice(0, 2);
  const gs = ms.map(x => VTG9.gstr3bFromBooks(G9.books.gstr1[x], G9.purch.filter(p => !p.deleted && String(p.date).slice(0, 7) === x), st));
  const out = VTG9.emptyGrid();
  gs.forEach(g => { Object.keys(g).forEach(k => { if(k === 'pay') Object.keys(g.pay).forEach(h => Object.keys(g.pay[h]).forEach(f => { out.pay[h][f] = VTG9.r2(out.pay[h][f] + g.pay[h][f]); }));
    else Object.keys(g[k]).forEach(c => { out[k][c] = VTG9.r2(out[k][c] + g[k][c]); }); }); });
  return out;
}
function fill3b(m, q){ G9.ret.gstr3b[m] = fromBooks(m, q); save(); recompute(); renderStep(); msg('Filled from your books — check it against the GSTR-3B you filed.', true); }
function fill3bAll(){
  const q = !!G9.ret.settings.quarterly, ms = q ? VTG9.quarters(VTG9.fyMonths(G9.year)).map(x => x[2]) : VTG9.fyMonths(G9.year);
  let n = 0; ms.forEach(m => { if(!G9.ret.gstr3b[m]){ G9.ret.gstr3b[m] = fromBooks(m, q); n++; } });
  save(); recompute(); renderStep(); msg(n ? `Filled ${n} empty ${q ? 'quarter' : 'month'}(s) from your books — correct them to what you filed.` : 'Every period already has figures.', true);
}
function clear3b(m){ if(!confirm('Clear the GSTR-3B figures for this period?')) return; delete G9.ret.gstr3b[m]; G9.ret.gstr3b = Object.assign({}, G9.ret.gstr3b); save(); recompute(); renderStep(); }
function setTcs(e, m, k, v){ G9.ret.tcs[e] = G9.ret.tcs[e] || {}; G9.ret.tcs[e][m] = Object.assign({}, G9.ret.tcs[e][m] || {}, { [k]: String(v).trim() === '' ? '' : numIn(v) }); save(); recompute(); }

async function readFile(f, asBinary){
  return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; asBinary ? r.readAsArrayBuffer(f) : r.readAsText(f); });
}
/* ---- filed GSTR-1: JSON / ZIP / Excel / PDF / typed totals ---- */
const SRC = { json: 'JSON', zip: 'ZIP from the portal', excel: 'Excel (offline tool)', pdf: 'PDF — totals', typed: 'typed totals' };
const LIBS = { jszip: ['JSZip', 'https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js'],
  pdfjs: ['pdfjsLib', 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js'] };
function lib(k){   // loaded only when needed
  const [g, src] = LIBS[k];
  if(window[g]) return Promise.resolve(window[g]);
  return new Promise((res, rej) => {
    const el = document.createElement('script'); el.src = src;
    el.onload = () => { const L = window[g]; if(!L) return rej(new Error('could not load ' + k));
      if(k === 'pdfjs'){ L.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js'; L.__vtCdn = true; } res(L); };
    el.onerror = () => rej(new Error('could not load the ' + (k === 'pdfjs' ? 'PDF' : 'ZIP') + ' reader — check your internet connection'));
    document.head.appendChild(el);
  });
}
function periodList(){
  const months = VTG9.fyMonths(G9.year);
  return G9.ret.settings.quarterly ? VTG9.quarters(months).map(x => ({ v: x[x.length - 1], ms: x })) : months.map(m => ({ v: m, ms: [m] }));
}
function periodOptions(sel){ return periodList().map(p => `<option value="${p.v}" ${p.v === sel ? 'selected' : ''}>${esc(VTG9.periodLabel(p.ms))}</option>`).join(''); }
const fpOf = m => m.slice(5, 7) + m.slice(0, 4);
function g1Missing(){
  const have = new Set(); G9.uploads.filter(u => u.type === 'gstr1').forEach(u => (u.months || []).forEach(m => have.add(m)));
  return periodList().filter(p => !p.ms.every(m => have.has(m))).map(p => VTG9.periodLabel(p.ms));
}
async function saveGstr1(j, file, source){
  const q = !!G9.ret.settings.quarterly, months = VTG9.fyMonths(G9.year);
  const fp = j.fp || j.ret_period || j.rtnprd;
  if(!fp) throw new Error('no return period in the file — pick the ' + (q ? 'quarter' : 'month') + ' and try again');
  if(j.gstin && String(j.gstin).toUpperCase() !== G9.gstin) throw new Error(`it is for GSTIN ${j.gstin}, not ${G9.gstin}`);
  const ms = VTG9.monthsOfFp(fp, q).filter(m => months.includes(m));
  if(!ms.length) throw new Error(`it is for ${fp.slice(0, 2)}/${fp.slice(2)}, outside ${G9.year.label} — choose that year in step 1 first`);
  const id = `${G9.gstin}_${G9.fy}_gstr1_${ms[ms.length - 1]}`;
  const doc = { gstin: G9.gstin, fy: G9.fy, type: 'gstr1', source, months: ms, period: ms[ms.length - 1], file, json: Object.assign({}, j, { fp }), uploadedAt: firebase.firestore.FieldValue.serverTimestamp() };
  await col('gstr9Uploads').doc(id).set(doc);
  G9.uploads = G9.uploads.filter(u => u.id !== id).concat([Object.assign({ id }, doc)]);
  return ms;
}
async function uploadGstr1(input){
  const files = Array.from(input.files || []); if(!files.length) return;
  const period = ($('g9G1Period') || {}).value, notes = []; let ok = 0, pdfDone = false;
  for(const f of files){
    const ext = (f.name.match(/\.([a-z0-9]+)$/i) || [])[1] || ''; 
    try{
      if(/^pdf$/i.test(ext)){
        if(pdfDone){ notes.push(`${f.name}: PDFs are read one at a time so you can check each — pick it again after saving this one.`); continue; }
        pdfDone = true;
        const lines = await VTG1Import.pdfLines(await lib('pdfjs'), await readFile(f, true), window.pdfjsLib.__vtCdn ? { standardFontDataUrl: 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/standard_fonts/' } : {});
        const r = VTG1Import.totalsFromPdfLines(lines);
        if(r.gstin && r.gstin !== G9.gstin){ notes.push(`${f.name} is for GSTIN ${r.gstin}, not ${G9.gstin}.`); continue; }
        let per = period;
        if(r.fp){ const ms = VTG9.monthsOfFp(r.fp, !!G9.ret.settings.quarterly); const p = periodList().find(x => x.v === ms[ms.length - 1]); if(p) per = p.v; else { notes.push(`${f.name} is for ${r.fp.slice(0, 2)}/${r.fp.slice(2)}, outside ${G9.year.label} — choose that year in step 1 first.`); continue; } }
        G9.tot = { period: per, src: 'pdf', file: f.name, t: r.totals, hsn: [], warnings: r.warnings, used: r.used, check: r.check, periodFound: !!r.fp };
        continue;
      }
      let j, source;
      if(/^zip$/i.test(ext)){ const z = await VTG1Import.fromZip(await lib('jszip'), await readFile(f, true)); j = z.json; source = 'zip'; }
      else if(/^xlsx?$/i.test(ext)){
        const wb = XLSX.read(new Uint8Array(await readFile(f, true)), { type: 'array' });
        j = VTG1Import.fromWorkbook(XLSX, wb, { gstin: G9.gstin, stateCode: G9.gstin.slice(0, 2), fp: fpOf(period) }); source = 'excel';
      } else { j = VTG1Import.fromJsonText(await readFile(f)); source = 'json'; }
      await saveGstr1(j, f.name, source); ok++;
      (j.__vt_warnings || []).forEach(w => notes.push(`${f.name}: ${w}`));
      if(source !== 'excel' && G9.ret && VTG9.gstr1Summary(j).amendments) notes.push(`${f.name}: has amendments of earlier months — enter the change in GSTR-9 Table 4K/4L (or 10/11) in step 4.`);
    }catch(e){ notes.push(`${f.name}: ${e.message || e}`); }
  }
  input.value = '';
  recompute(); renderStep();
  if(G9.tot && pdfDone) setTimeout(() => { const el = $('g9TotForm'); if(el && el.scrollIntoView) el.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, 50);
  if(notes.length) msg((ok ? `Saved ${ok} GSTR-1 file(s). ` : '') + notes.join(' '), false);
  else if(ok) msg(`Saved ${ok} GSTR-1 file(s).`, true);
  else if(pdfDone) msg('Read the PDF — check the figures below, then Save.', true);
}
const TOT_ROWS = [['b2b', 'B2B — registered buyers (4A, 4C)'], ['b2bRcm', 'B2B — reverse charge (4B)', 1], ['b2c', 'B2C — large and others (5, 7)'],
  ['sezWp', 'SEZ with payment of tax (6B)'], ['sezWop', 'SEZ without payment (6B)', 1], ['deemed', 'Deemed exports (6C)'], ['expWp', 'Exports with payment of tax (6A)'],
  ['expWop', 'Exports without payment (6A)', 1], ['nil', 'Nil rated (8)', 1], ['exempt', 'Exempted (8)', 1], ['nongst', 'Non-GST (8)', 1],
  ['cnTax', 'Credit notes (9B) — as a positive figure'], ['dnTax', 'Debit notes (9B)']];
const TOT_COLS = [['T', 'Taxable value'], ['I', 'IGST'], ['C', 'CGST'], ['S', 'SGST/UT'], ['Ce', 'Cess']];
function openTotals(){
  const per = ($('g9G1Period') || {}).value || periodList()[0].v;
  const have = G9.uploads.find(u => u.type === 'gstr1' && u.period === per);
  if(have && (have.source === 'typed' || have.source === 'pdf')) return editTotals(have.id);
  G9.tot = { period: per, src: 'typed', t: {}, hsn: [] }; renderStep(); setTimeout(() => { const el = $('g9TotForm'); if(el && el.scrollIntoView) el.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, 50);
}
function editTotals(id){
  const u = G9.uploads.find(x => x.id === id); if(!u) return;
  const t = VTG1Import.totalsOf(u.json);
  G9.tot = { period: u.period, src: u.source, file: u.file, t, hsn: t.hsn, editing: id }; renderStep();
}
function totalsForm(){
  const T = G9.tot, f = (k, c) => { const v = ((T.t || {})[k] || {})[c]; return v ? esc(v) : ''; };
  return `<div class="g9-totform">
    <h3 style="margin:0 0 4px;font-size:15px">${T.src === 'pdf' ? 'Figures read from ' + esc(T.file) : 'Totals from the filed GSTR-1'} — ${esc(VTG9.periodLabel((periodList().find(p => p.v === T.period) || { ms: [T.period] }).ms))}</h3>
    ${T.src === 'pdf' ? `<div class="g9-note">${T.periodFound ? '' : '<b>The return period was not found in the PDF</b> — check the ' + (G9.ret.settings.quarterly ? 'quarter' : 'month') + ' below. '}Check every figure against the PDF before saving: the PDF is made to be read by people, so a figure may be missed or land in the wrong row.
      ${T.check ? (T.check.ok ? ` ✔ The tax read here (${inr(T.check.ours)}) matches the PDF's <i>Total Liability</i> line.` : '') : ' The PDF had no <i>Total Liability</i> line to check against.'}</div>` : ''}
    ${(T.warnings || []).map(w => `<div class="g9-note red">${esc(w)}</div>`).join('')}
    <div class="g9-row"><div class="field"><label for="g9TotPeriod">${G9.ret.settings.quarterly ? 'Quarter' : 'Month'}</label><select id="g9TotPeriod" onchange="G9.tot.period=this.value">${periodOptions(T.period)}</select></div></div>
    <div class="g9-scroll"><table class="g9-tbl"><thead><tr><th class="lbl">Table of GSTR-1</th>${TOT_COLS.map(c => `<th>${c[1]} ₹</th>`).join('')}</tr></thead><tbody>
      ${TOT_ROWS.map(([k, label, vOnly]) => `<tr><td class="lbl">${esc(label)}</td>${TOT_COLS.map(([c, cl]) => vOnly && c !== 'T' ? '<td class="sub">—</td>'
        : `<td><input inputmode="decimal" data-k="${k}" data-c="${c}" aria-label="${esc(label)} ${cl}" value="${f(k, c)}" onchange="setTot('${k}','${c}',this.value)"></td>`).join('')}</tr>`).join('')}
    </tbody></table></div>
    <details style="margin-top:8px"><summary style="cursor:pointer;font-size:13px">HSN summary (Table 12) — optional, used for GSTR-9 Table 17 (${(T.hsn || []).length} row(s))</summary>
      <div class="g9-scroll"><table class="g9-tbl"><thead><tr><th>HSN</th><th>UQC</th><th>Qty</th><th>Rate %</th>${TOT_COLS.map(c => `<th>${c[1]}</th>`).join('')}<th></th></tr></thead><tbody>
        ${(T.hsn || []).map((h, i) => `<tr>${['hsn', 'uqc', 'qty', 'rt', 'T', 'I', 'C', 'S', 'Ce'].map(k => `<td><input ${k === 'hsn' || k === 'uqc' ? '' : 'inputmode="decimal"'} aria-label="HSN row ${i + 1} ${k}" value="${h[k] != null && h[k] !== 0 ? esc(h[k]) : ''}" onchange="setTotHsn(${i},'${k}',this.value)"></td>`).join('')}<td><button class="btn small danger" style="padding:2px 8px" onclick="G9.tot.hsn.splice(${i},1);renderStep()">✕</button></td></tr>`).join('')}
      </tbody></table></div>
      <button class="btn small" style="margin-top:6px" onclick="(G9.tot.hsn=G9.tot.hsn||[]).push({uqc:'NOS'});renderStep()">+ Add HSN row</button></details>
    ${(T.used || []).length ? `<details style="margin-top:8px"><summary style="cursor:pointer;font-size:13px">Lines read from the PDF</summary><ul style="font-size:12px;margin:6px 0 0;padding-left:18px">${T.used.map(u => `<li><b>${esc(u.bucket)}</b> ← ${u.lines.map(esc).join(' | ')}</li>`).join('')}</ul></details>` : ''}
    <div class="g9-row" style="margin-top:10px"><button class="btn primary" id="g9TotSave" onclick="saveTotals()">Save GSTR-1 totals</button><button class="btn" onclick="G9.tot=null;renderStep()">Cancel</button></div>
  </div>`;
}
function setTot(k, c, v){ const t = G9.tot.t = G9.tot.t || {}; t[k] = Object.assign({ T: 0, I: 0, C: 0, S: 0, Ce: 0 }, t[k] || {}); t[k][c] = numIn(v); }
function setTotHsn(i, k, v){ const h = G9.tot.hsn[i]; h[k] = (k === 'hsn' || k === 'uqc') ? String(v).trim().toUpperCase() : numIn(v); }
async function saveTotals(){
  const T = G9.tot; if(!T) return;
  const per = ($('g9TotPeriod') || {}).value || T.period;
  const tt = Object.assign({}, T.t, { hsn: T.hsn || [] });
  const empty = !VTG1Import.TOTAL_KEYS.some(k => tt[k] && ['T', 'I', 'C', 'S', 'Ce'].some(c => numIn(tt[k][c])));
  if(empty && !confirm('All the totals are zero. Save it as a nil GSTR-1 for this period?')) return;
  try{
    const j = VTG1Import.fromTotals(tt, { gstin: G9.gstin, fp: fpOf(per) });
    if(T.editing && T.editing !== `${G9.gstin}_${G9.fy}_gstr1_${per}`){ await col('gstr9Uploads').doc(T.editing).delete(); G9.uploads = G9.uploads.filter(u => u.id !== T.editing); }
    await saveGstr1(j, T.file || 'typed totals', T.src === 'pdf' ? 'pdf' : 'typed');
    G9.tot = null; recompute(); renderStep(); msg('Saved the GSTR-1 totals for ' + VTG9.periodLabel((periodList().find(p => p.v === per) || { ms: [per] }).ms) + '.', true);
  }catch(e){ msg('Could not save: ' + (e.message || e), false); }
}
const sumTax = v => (v ? (Number(v.I) || 0) + (Number(v.C) || 0) + (Number(v.S) || 0) + (Number(v.Ce) || 0) : 0);
async function upload3b(input){
  const files = Array.from(input.files || []); if(!files.length) return;
  const notes = []; let ok = 0;
  for(const f of files){
    try{
      const r = /\.json$/i.test(f.name) ? VTG9Portal.gstr3bFromJson(JSON.parse(await readFile(f)))
        : VTG9Portal.gstr3bFromWorkbook(XLSX, XLSX.read(new Uint8Array(await readFile(f, true)), { type: 'array' }));
      if(r.gstin && r.gstin !== G9.gstin){ notes.push(`${f.name} is for GSTIN ${r.gstin}, not ${G9.gstin}.`); continue; }
      let m = r.period || ($('g93bMonth') || {}).value;
      const q = !!G9.ret.settings.quarterly;
      if(q){ const p = VTG9.quarters(VTG9.fyMonths(G9.year)).find(x => x.includes(m)); m = p ? p[p.length - 1] : m; }
      if(!VTG9.fyMonths(G9.year).includes(m)){ notes.push(`${f.name} is for ${m}, outside ${G9.year.label}.`); continue; }
      const old = G9.ret.gstr3b[m];   // keep how tax was paid (6.1) if it was already typed
      if(old && old.pay) Object.keys(r.grid.pay).forEach(h => { ['cash', 'itcI', 'itcC', 'itcS', 'itcCe'].forEach(k => { if(old.pay[h] && old.pay[h][k]) r.grid.pay[h][k] = old.pay[h][k]; }); });
      G9.ret.gstr3b[m] = Object.assign(r.grid, { source: f.name }); ok++;
    }catch(e){ notes.push(`${f.name}: ${e.message || e}`); }
  }
  input.value = '';
  if(ok){ save(); recompute(); }
  renderStep();
  msg((ok ? `Read ${ok} GSTR-3B file(s) — check the figures, and type how tax was paid (6.1). ` : '') + notes.join(' '), !notes.length);
}
async function uploadSys9(input){
  const f = (input.files || [])[0]; if(!f) return;
  try{
    let j;
    if(/\.zip$/i.test(f.name)){
      const z = await (await lib('jszip')).loadAsync(await readFile(f, true));
      const e = Object.values(z.files).find(x => !x.dir && /\.json$/i.test(x.name)); if(!e) throw new Error('no JSON file inside the ZIP');
      j = JSON.parse(await e.async('string'));
    } else j = JSON.parse(await readFile(f));
    const P = VTG9Portal.fromPortalJson(j, G9.format);
    if(P.gstin && P.gstin !== G9.gstin) throw new Error(`it is for GSTIN ${P.gstin}, not ${G9.gstin}`);
    if(P.fy && P.fy !== G9.fy) throw new Error(`it is for FY ${P.fy}, not ${G9.fy} — choose that year in step 1 first`);
    const id = `${G9.gstin}_${G9.fy}_gstr9sys_${G9.fy}`;
    const doc = { gstin: G9.gstin, fy: G9.fy, type: 'gstr9sys', period: G9.fy, months: [], file: f.name, json: j, uploadedAt: firebase.firestore.FieldValue.serverTimestamp() };
    await col('gstr9Uploads').doc(id).set(doc);
    G9.uploads = G9.uploads.filter(u => u.id !== id).concat([Object.assign({ id }, doc)]);
    recompute(); renderStep(); msg('Saved the portal\'s GSTR-9 — see check R8 in step 5.', true);
  }catch(e){ msg(`${f.name}: ${e.message || e}`, false); }
  input.value = '';
}
async function upload2b(input){
  const files = Array.from(input.files || []); if(!files.length) return;
  const months = VTG9.fyMonths(G9.year); let ok = 0;
  for(const f of files){
    try{
      let rows = [], period = $('g92bMonth').value;
      if(/\.json$/i.test(f.name)){
        const j = JSON.parse(await readFile(f)); rows = VTGst.parse2bJson(j);
        const rp = (j.data && (j.data.rtnprd || j.data.ret_period)) || j.rtnprd; if(rp){ const x = VTG9.monthsOfFp(rp, false)[0]; if(x) period = x; }
      } else {
        const wb = XLSX.read(await readFile(f, true), { type: 'array' }); rows = VTGst.parse2bWorkbook(XLSX, wb);
      }
      if(!months.includes(period)){ msg(`${f.name} is for ${period}, outside ${G9.year.label}.`, false); continue; }
      if(!rows.length){ msg(`${f.name}: no invoices found — is it the GSTR-2B JSON/Excel from the portal?`, false); continue; }
      const id = `${G9.gstin}_${G9.fy}_gstr2b_${period}`;
      const doc = { gstin: G9.gstin, fy: G9.fy, type: 'gstr2b', period, months: [period], file: f.name, rows, uploadedAt: firebase.firestore.FieldValue.serverTimestamp() };
      await col('gstr9Uploads').doc(id).set(doc);
      G9.uploads = G9.uploads.filter(u => u.id !== id).concat([Object.assign({ id }, doc)]); ok++;
    }catch(e){ msg(`${f.name}: ${e.message || e}`, false); }
  }
  input.value = '';
  recompute(); renderStep(); if(ok) msg(`Saved ${ok} GSTR-2B file(s).`, true);
}
async function removeUpload(id){
  if(!confirm('Remove this uploaded file?')) return;
  try{ await col('gstr9Uploads').doc(id).delete(); G9.uploads = G9.uploads.filter(u => u.id !== id); recompute(); renderStep(); }
  catch(e){ msg('Could not remove: ' + (e.message || e), false); }
}

/* ================= step 4 ================= */
function step4(){
  const cl = G9.cfg.colLabels, M = G9.ret.manual;
  const helpBtn = (code, h) => h ? `<button type="button" class="g9-help" aria-label="What goes in ${esc(code)}?" onclick="toggleHelp('m${esc(code)}')">?</button><div class="g9-helptext ${G9.help['m' + code] ? 'on' : ''}" id="hm${esc(code)}">${esc(h)}</div>` : '';
  const tables = [];
  G9.format.parts.forEach(p => p.tables.forEach(t => {
    const rows = (t.rows || []).filter(r => r.src === 'manual' || ['6B_CG', '6B_IS'].includes(r.code));
    if(!rows.length) return;
    tables.push(`<details class="g9-m" ${['4', '7'].includes(t.no) ? 'open' : ''}><summary>Table ${esc(t.no)} · ${esc(t.title)}</summary><div>
      <div class="g9-scroll"><table class="g9-tbl"><thead><tr><th>Row</th><th class="lbl">Particulars</th>${t.cols.map(c => `<th>${esc(cl[c] || c)}</th>`).join('')}</tr></thead><tbody>
      ${rows.map(r => `<tr><td>${esc(r.code.replace('_', ' '))}</td><td class="lbl">${esc(r.label)}${helpBtn(r.code, r.help)}</td>${t.cols.map(c => `<td><input inputmode="decimal" value="${M[r.code] && M[r.code][c] ? esc(M[r.code][c]) : ''}" aria-label="${esc(r.code + ' ' + (cl[c] || c))}" onchange="setManual('${r.code}','${c}',this.value)"></td>`).join('')}</tr>`).join('')}
      </tbody></table></div></div></details>`);
  }));
  const t14 = G9.format.parts.flatMap(p => p.tables).find(t => t.kind === 'tax14');
  const t14ov = M.t14 || {};
  return `<div class="card"><h2>4 · Things only you know</h2>
    <p class="sub">Leave a row empty if it doesn't apply — most small sellers only need a few of these. Tap <b>?</b> on a row for a plain explanation.</p>
    <div class="grid3">
      <div class="field"><label for="g9Other">Turnover of your other GSTINs under the same PAN (₹)</label><input id="g9Other" inputmode="decimal" value="${esc(G9.ret.settings.otherPanTurnover || '')}" onchange="G9.ret.settings.otherPanTurnover=numIn(this.value);save();recompute()"><p class="sub" style="margin-top:4px">Decides if GSTR-9 is optional (the limit is per PAN).</p></div>
      <div class="field"><label for="g9Tol">Tolerance for the checks (₹)</label><input id="g9Tol" inputmode="decimal" value="${esc(G9.ret.settings.tolerance != null ? G9.ret.settings.tolerance : G9.year.tolerance)}" onchange="G9.ret.settings.tolerance=numIn(this.value);save();recompute()"><p class="sub" style="margin-top:4px">Differences up to this are treated as matched.</p></div>
    </div>
    ${tables.join('')}
    <details class="g9-m"><summary>Table 14 · ${esc(t14.title)}</summary><div><p class="sub">${esc(t14.help)}</p>
      <div class="g9-scroll"><table class="g9-tbl"><thead><tr><th class="lbl">Head</th><th>Payable</th><th>Paid</th></tr></thead><tbody>
      ${t14.heads.map(h => `<tr><td class="lbl">${esc(h.label)}</td>${['payable', 'paid'].map(k => `<td><input inputmode="decimal" value="${t14ov[h.key] && t14ov[h.key][k] ? esc(t14ov[h.key][k]) : ''}" aria-label="${esc(h.label + ' ' + k)}" onchange="setNested('t14','${h.key}','${k}',this.value)"></td>`).join('')}</tr>`).join('')}
      </tbody></table></div></div></details>
    ${nav(3, 5)}</div>`;
}
function toggleHelp(k){ G9.help[k] = !G9.help[k]; const el = $('h' + k); if(el) el.classList.toggle('on', !!G9.help[k]); }
function setManual(code, c, v){
  const M = G9.ret.manual; M[code] = Object.assign({}, M[code] || {});
  if(String(v).trim() === '') delete M[code][c]; else M[code][c] = numIn(v);
  if(!Object.keys(M[code]).filter(k => k !== 'override').length) delete M[code];
  save(); recompute();
}
function setNested(group, head, k, v){
  const M = G9.ret.manual; M[group] = Object.assign({}, M[group] || {}); M[group][head] = Object.assign({}, M[group][head] || {});
  if(String(v).trim() === '') delete M[group][head][k]; else M[group][head][k] = numIn(v);
  save(); recompute();
}

/* ================= step 5 ================= */
function step5(){
  const C = G9.res.recon.checks, ids = ['R1', 'R2', 'R3', 'R4', 'R5', 'R6', 'R7'].concat(C.R8 ? ['R8'] : []);
  const counts = { ok: 0, minor: 0, bad: 0, na: 0 }; ids.forEach(k => counts[C[k].status]++);
  const card = id => {
    const c = C[id], issues = G9.res.mismatches.filter(i => i.check === id);
    const head = c.perOperator ? '<th>Operator</th>' : '';
    const rows = c.rows.length ? c.rows.map(r => `<tr><td>${esc(r.period)}</td>${c.perOperator ? `<td>${esc(r.op)}</td>` : ''}
        ${c.taxOnly ? '' : `<td>${r.a == null ? '—' : amt(r.a)}</td><td>${r.b == null ? '—' : amt(r.b)}</td>`}
        ${'aTax' in r ? `<td>${r.aTax == null ? '—' : amt(r.aTax)}</td><td>${r.bTax == null ? '—' : amt(r.bTax)}</td>` : ''}
        <td>${badge(r.status)}${r.note ? `<div class="sub" style="font-size:11.5px">${esc(r.note)}</div>` : ''}</td></tr>`).join('')
      : `<tr><td colspan="7" style="text-align:left" class="sub">No data for this check yet.</td></tr>`;
    const hasTax = c.rows.some(r => 'aTax' in r);
    return `<details class="g9-m" ${c.status === 'bad' ? 'open' : ''}><summary><b>${id}</b> ${esc(c.title)} ${badge(c.status)} ${issues.length ? `<span class="sub">${issues.length} item(s)</span>` : ''}</summary><div>
      <div class="g9-scroll" style="max-height:340px"><table class="g9-tbl"><thead><tr><th>Period</th>${head}${c.taxOnly ? '' : `<th>${esc(c.aLabel)}${hasTax ? ' (taxable)' : ''}</th><th>${esc(c.bLabel)}${hasTax ? ' (taxable)' : ''}</th>`}${hasTax ? `<th>${esc(c.aLabel)} (tax)</th><th>${esc(c.bLabel)} (tax)</th>` : ''}<th>Status</th></tr></thead><tbody>${rows}</tbody></table></div>
      ${issues.map(i => `<div class="g9-issue"><span class="badge ${BADGE[i.severity][0]}">${esc(i.period)}</span> <b>${esc(i.ref)}</b> — ${esc(i.detail)}<div class="cause"><b>Likely cause:</b> ${esc(i.cause)}</div><div class="act"><b>What to do:</b> ${esc(i.action)}</div></div>`).join('')}
    </div></details>`;
  };
  return `<div class="card"><h2>5 · Reconciliation</h2>
    <p class="sub">${ids.length === 8 ? 'Eight' : 'Seven'} checks before filing${ids.length === 8 ? '' : ' (an eighth, against the GSTR-9 the portal auto-fills, appears once you upload that file in step 3 E)'}. Tolerance ₹${esc(G9.ret.settings.tolerance != null ? G9.ret.settings.tolerance : G9.year.tolerance)} (change it in step 4). Fix what you can at the source; the rest is explained per item.</p>
    <div class="g9-kpis"><div class="g9-kpi"><span>Matched</span><b style="color:#15803D">${counts.ok}</b></div><div class="g9-kpi"><span>Minor differences</span><b style="color:#A16207">${counts.minor}</b></div><div class="g9-kpi"><span>Mismatches</span><b style="color:#B91C1C">${counts.bad}</b></div><div class="g9-kpi"><span>No data yet</span><b>${counts.na}</b></div></div>
    <div class="g9-note red">ITC for ${esc(G9.fy)} could only be claimed up to <b>${VTG9.fmtDate(G9.year.itcCutoff)}</b> (section 16(4)). Credit missed by then has lapsed — GSTR-9 can only <i>report</i> it (Table 8), not claim it.</div>
    ${ids.map(card).join('')}
    ${nav(4, 6)}</div>`;
}

/* ================= step 6 ================= */
function step6(){
  const cl = G9.cfg.colLabels, out = [];
  G9.format.parts.forEach(p => {
    out.push(`<h3 style="font-family:var(--display);margin:18px 0 6px">Part ${esc(p.part)} — ${esc(p.title)}</h3>`);
    p.tables.forEach(t => out.push(previewTable(t, cl)));
  });
  return `<div class="card"><h2>6 · GSTR-9 preview</h2>
    <p class="sub">Laid out like the portal, with the same row numbers. <span class="g9-src">auto</span> = from your data, <span class="g9-src">you</span> = typed in step 4, <span class="g9-src">total</span> = worked out. Tap <b>?</b> for what goes in a row. To change an automatic figure, type over it — it is then kept as your figure.</p>
    ${out.join('')}${nav(5, 7)}</div>`;
}
function previewTable(t, cl){
  const R = G9.res;
  if(t.kind === 'tax9'){
    const ks = [['payable', 'Tax payable'], ['cash', 'Paid in cash'], ['itcI', 'ITC: Integrated'], ['itcC', 'ITC: Central'], ['itcS', 'ITC: State/UT'], ['itcCe', 'ITC: Cess']];
    return `<p style="margin:12px 0 4px"><b>Table 9</b> · ${esc(t.title)}</p><p class="sub" style="margin:0 0 6px">${esc(t.help)}</p>
      <div class="g9-scroll"><table class="g9-tbl"><thead><tr><th class="lbl">Description</th>${ks.map(k => `<th>${k[1]}</th>`).join('')}</tr></thead><tbody>
      ${t.heads.map(h => `<tr><td class="lbl">${esc(h.label)}</td>${ks.map(([k]) => `<td><input inputmode="decimal" value="${amt(R.t9[h.key][k])}" aria-label="${esc(h.label + ' ' + k)}" onchange="setNested('t9','${h.key}','${k}',this.value);renderStep()"></td>`).join('')}</tr>`).join('')}
      </tbody></table></div>`;
  }
  if(t.kind === 'tax14'){
    return `<p style="margin:12px 0 4px"><b>Table 14</b> · ${esc(t.title)}</p><div class="g9-scroll"><table class="g9-tbl"><thead><tr><th class="lbl">Description</th><th>Payable</th><th>Paid</th></tr></thead><tbody>
      ${t.heads.map(h => `<tr><td class="lbl">${esc(h.label)}</td><td>${amt(R.t14[h.key].payable)}</td><td>${amt(R.t14[h.key].paid)}</td></tr>`).join('')}</tbody></table></div>`;
  }
  if(t.kind === 'hsnOut' || t.kind === 'hsnIn'){
    const list = t.kind === 'hsnOut' ? R.hsnOut : R.hsnIn;
    return `<p style="margin:12px 0 4px"><b>Table ${esc(t.no)}</b> · ${esc(t.title)} <button type="button" class="g9-help" onclick="toggleHelp('t${t.no}')">?</button></p><div class="g9-helptext ${G9.help['t' + t.no] ? 'on' : ''}" id="ht${t.no}">${esc(t.help)}</div>
      <div class="g9-scroll" style="max-height:360px"><table class="g9-tbl"><thead><tr><th>HSN</th><th class="lbl">Description</th><th>UQC</th><th>Qty</th><th>Taxable value</th><th>Rate %</th><th>IGST</th><th>CGST</th><th>SGST</th><th>Cess</th></tr></thead><tbody>
      ${list.length ? list.map(h => `<tr><td>${h.hsn ? esc(h.hsn) : '<span class="badge bad">missing</span>'}</td><td class="lbl">${esc(h.desc || '')}</td><td>${esc(h.uqc)}</td><td>${amt(h.qty)}</td><td>${amt(h.T)}</td><td>${h.rt}</td><td>${amt(h.I)}</td><td>${amt(h.C)}</td><td>${amt(h.S)}</td><td>${amt(h.Ce)}</td></tr>`).join('') : '<tr><td colspan="10" class="sub" style="text-align:left">Nothing to show.</td></tr>'}
      </tbody></table></div>`;
  }
  const tb = R.tables.find(x => x.no === t.no);
  const sumRow = r => r.src === 'sum' || r.src === 'calc';
  const srcTag = r => r.src === 'manual' ? 'you' : r.src === 'auto' ? (r.overridden ? 'you' : 'auto') : 'total';
  const cell = (r, c) => {
    const v = r.vals[c] || 0;
    if(r.src === 'auto') return `<input inputmode="decimal" value="${amt(v)}" aria-label="${esc(r.code + ' ' + (cl[c] || c))}" onchange="overrideAuto('${r.code}','${c}',this.value)">`;
    if(r.src === 'manual') return `<input inputmode="decimal" value="${v ? amt(v) : ''}" aria-label="${esc(r.code + ' ' + (cl[c] || c))}" onchange="setManual('${r.code}','${c}',this.value);renderStep()">`;
    return amt(v);
  };
  const rowCols = r => t.rows.find(x => x.code === r.code).colsFrom ? [t.rows.find(x => x.code === r.code).colsFrom] : t.cols;
  return `<p style="margin:12px 0 4px"><b>Table ${esc(t.no)}</b> · ${esc(t.title)}</p>
    <div class="g9-scroll" style="max-height:none"><table class="g9-tbl"><thead><tr><th>Row</th><th class="lbl">Nature of supplies</th>${t.cols.map(c => `<th>${esc(cl[c] || c)}</th>`).join('')}</tr></thead><tbody>
    ${tb.rows.map(r => `<tr class="${sumRow(r) ? 'sum' : ''}"><td>${esc(r.code.replace('_', ' '))}</td><td class="lbl">${esc(r.label)}<span class="g9-src">${srcTag(r)}</span>${r.help ? `<button type="button" class="g9-help" aria-label="What goes in ${esc(r.code)}?" onclick="toggleHelp('p${esc(r.code)}')">?</button><div class="g9-helptext ${G9.help['p' + r.code] ? 'on' : ''}" id="hp${esc(r.code)}">${esc(r.help)}</div>` : ''}${r.overridden ? ` <button type="button" class="btn small" style="padding:1px 8px" onclick="undoOverride('${r.code}')">use automatic</button>` : ''}</td>
      ${t.cols.map(c => `<td>${rowCols(r).includes(c) ? cell(r, c) : ''}</td>`).join('')}</tr>`).join('')}
    </tbody></table></div>`;
}
function overrideAuto(code, c, v){
  const M = G9.ret.manual, cur = (G9.res.tables.flatMap(t => t.rows).find(r => r.code === code) || {}).vals || {};
  M[code] = Object.assign({}, cur, M[code] && M[code].override ? M[code] : {}, { override: true }); M[code][c] = numIn(v);
  save(); recompute(); renderStep();
}
function undoOverride(code){ delete G9.ret.manual[code]; save(); recompute(); renderStep(); }

/* ================= step 7 ================= */
function step7(){
  const bad = G9.res.mismatches.filter(i => i.severity === 'bad').length;
  return `<div class="card"><h2>7 · Export and finalize</h2>
    <p class="sub">Download the tables to copy into the portal (GST portal → Annual Return → GSTR-9 → Prepare online), or to give your accountant.</p>
    <div class="g9-row"><button class="btn primary" data-keep="1" onclick="exportExcel()">⬇ Excel (all tables + reconciliation)</button><button class="btn" data-keep="1" onclick="exportPdf()">⬇ PDF summary</button></div>
    <h3 style="font-family:var(--display);margin:20px 0 6px">GSTR-9 file for the portal</h3>
    <p class="sub">The same JSON GSTN's GSTR-9 Offline Tool makes. Upload it at GST portal → Annual Return → ${esc(G9.fy)} → GSTR-9 → <b>PREPARE OFFLINE</b> → Upload, then check the preview (<b>PREPARE ONLINE</b>) before filing. Tables 6A, 8A and the "paid" columns of 9 are not in it: the portal fills those from your returns.</p>
    <div class="g9-row"><button class="btn primary" id="g9PortalBtn" onclick="exportPortalJson()">⬇ GSTR-9 JSON for the portal</button></div>
    <div id="g9PortalChecks">${G9.portalChecks ? portalChecksHtml(G9.portalChecks) : ''}</div>
    <h3 style="font-family:var(--display);margin:20px 0 6px">Mark as final</h3>
    ${G9.final ? `<div class="g9-note green">Final since ${esc(stamp(G9.ret.finalizedAt))}. The return and its snapshot are locked.</div>`
      : `<p class="sub">Do this once you have filed GSTR-9 on the portal (it can't be revised after filing). It saves a locked copy of every table and locks this return.${bad ? ` <b style="color:var(--bad)">${bad} mismatch(es) are still open in step 5.</b>` : ''}</p>
         <button class="btn danger" onclick="markFinal()">Mark as Final</button>`}
    ${G9.snapshots.length ? `<h3 style="font-family:var(--display);margin:20px 0 6px">Saved snapshots</h3><ul style="padding-left:18px;font-size:13.5px">${G9.snapshots.map(s => `<li>${esc(stamp(s.createdAt) || s.id)} — <a href="#" data-keep="1" onclick="exportExcel('${esc(s.id)}');return false">Excel of this snapshot</a></li>`).join('')}</ul>` : ''}
    ${nav(6, 0)}</div>`;
}
function portalChecksHtml(c){
  return (c.errors.length ? `<div class="g9-note red"><b>Not made — fix these first</b> (the portal would refuse them):<ul style="margin:6px 0 0;padding-left:18px">${c.errors.map(e => `<li>${esc(e)}</li>`).join('')}</ul></div>` : '')
    + (c.warnings.length ? `<div class="g9-note"><b>Check:</b><ul style="margin:6px 0 0;padding-left:18px">${c.warnings.map(e => `<li>${esc(e)}</li>`).join('')}</ul></div>` : '')
    + (c.done ? `<div class="g9-note green">Saved <b>${esc(c.done)}</b>.</div>` : '');
}
async function exportPortalJson(){
  try{
    const master = window.VTG9_MASTER || (G9.master = G9.master || await fetch('assets/gst-master.json', { cache: 'force-cache' }).then(r => r.json()));
    const o = { year: G9.year, format: G9.format, gstin: G9.gstin, manual: G9.ret.manual, master, panTurnover: G9.res.turnover.pan };
    const c = VTG9Portal.checkPortal(G9.res, o);
    if(!c.errors.length){
      const j = VTG9Portal.toPortalJson(G9.res, o), name = `${G9.gstin}_${VTG9Portal.fpOfYear(G9.year)}_R9_Output.json`;
      const url = URL.createObjectURL(new Blob([JSON.stringify(j)], { type: 'application/json' }));
      const a = document.createElement('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      c.done = name; G9.lastPortalJson = j;
    }
    G9.portalChecks = c; $('g9PortalChecks').innerHTML = portalChecksHtml(c);
  }catch(e){ msg('Could not make the GSTR-9 JSON: ' + (e.message || e), false); }
}
async function markFinal(){
  if(!confirm('Mark GSTR-9 for ' + G9.gstin + ' · ' + G9.year.label + ' as final?\n\nA locked copy of all tables is saved and this return can no longer be changed. Do this only after filing on the GST portal.')) return;
  clearTimeout(G9.saveTimer);
  const id = `${G9.gstin}_${G9.fy}_${Date.now()}`;
  const R = G9.res;
  const snap = { gstin: G9.gstin, fy: G9.fy, tables: R.tables, t9: R.t9, t14: R.t14, hsnOut: R.hsnOut, hsnIn: R.hsnIn, turnover: R.turnover, applicability: R.applicability,
    recon: Object.fromEntries(Object.entries(R.recon.checks).map(([k, c]) => [k, { title: c.title, status: c.status, rows: c.rows }])), mismatches: R.mismatches,
    createdAt: firebase.firestore.FieldValue.serverTimestamp() };
  try{
    await col('gstr9Snapshots').doc(id).set(snap);
    await col('gstr9').doc(retId()).set({ gstin: G9.gstin, fy: G9.fy, gstr3b: G9.ret.gstr3b, manual: G9.ret.manual, tcs: G9.ret.tcs, settings: G9.ret.settings,
      status: 'FINAL', finalSnapshot: id, finalizedAt: firebase.firestore.FieldValue.serverTimestamp() }, { merge: true });
    await selectReturn(); render(); msg('Marked as final. A locked copy was saved.', true);
  }catch(e){ msg('Could not finalize: ' + (e.message || e), false); }
}

/* ================= exports ================= */
function exportData(snapId){
  if(!snapId) return { R: G9.res, when: new Date() };
  const s = G9.snapshots.find(x => x.id === snapId);
  return { R: { tables: s.tables, t9: s.t9, t14: s.t14, hsnOut: s.hsnOut, hsnIn: s.hsnIn, turnover: s.turnover, applicability: s.applicability,
    recon: { checks: s.recon }, mismatches: s.mismatches }, when: stamp(s.createdAt) };
}
function partRows(R, part, cl){
  const rows = [];
  part.tables.forEach(t => {
    rows.push([]); rows.push(['Table ' + t.no, t.title]);
    if(t.kind === 'tax9'){ rows.push(['Row', 'Description', 'Tax payable', 'Paid in cash', 'ITC: Integrated', 'ITC: Central', 'ITC: State/UT', 'ITC: Cess']);
      t.heads.forEach(h => { const x = R.t9[h.key]; rows.push([h.code.replace('_', ' '), h.label, x.payable, x.cash, x.itcI, x.itcC, x.itcS, x.itcCe]); }); return; }
    if(t.kind === 'tax14'){ rows.push(['Row', 'Description', 'Payable', 'Paid']); t.heads.forEach(h => rows.push([h.code.replace('_', ' '), h.label, R.t14[h.key].payable, R.t14[h.key].paid])); return; }
    if(t.kind === 'hsnOut' || t.kind === 'hsnIn'){ rows.push(['HSN', 'Description', 'UQC', 'Total quantity', 'Taxable value', 'Rate %', 'IGST', 'CGST', 'SGST/UTGST', 'Cess']);
      (t.kind === 'hsnOut' ? R.hsnOut : R.hsnIn).forEach(h => rows.push([h.hsn, h.desc, h.uqc, h.qty, h.T, h.rt, h.I, h.C, h.S, h.Ce])); return; }
    const tb = R.tables.find(x => x.no === t.no);
    rows.push(['Row', 'Particulars'].concat(t.cols.map(c => cl[c] || c)));
    tb.rows.forEach(r => rows.push([r.code.replace('_', ' '), r.label].concat(t.cols.map(c => r.vals[c] == null ? '' : r.vals[c]))));
  });
  return rows;
}
function reconRows(R){
  const rows = [['Check', 'Title', 'Period', 'Operator', 'Value A (taxable)', 'Value B (taxable)', 'Tax A', 'Tax B', 'Status']];
  Object.entries(R.recon.checks).forEach(([k, c]) => (c.rows || []).forEach(r => rows.push([k, c.title, r.period, r.op || '', r.a == null ? '' : r.a, r.b == null ? '' : r.b, r.aTax == null ? '' : r.aTax, r.bTax == null ? '' : r.bTax, BADGE[r.status][1]])));
  return rows;
}
function exportExcel(snapId){
  if(typeof XLSX === 'undefined'){ msg('The Excel library did not load — check your internet connection.', false); return; }
  const { R, when } = exportData(snapId), cl = G9.cfg.colLabels, wb = XLSX.utils.book_new();
  const head = [['VISUTRA — GSTR-9 data preparation (not a filed return)'], ['GSTIN', G9.gstin], ['Name', G9.profile.legalName || G9.profile.businessName || ''], ['Financial year', G9.year.label],
    ['Generated', typeof when === 'string' ? when : when.toLocaleString('en-IN')], ['Status', snapId ? 'Final snapshot' : G9.final ? 'Final' : 'Draft'], ['Applicability', R.applicability.text], ['PAN-level turnover', R.turnover.pan], ['This tool prepares data only. File GSTR-9 on gst.gov.in.']];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(head), 'Summary');
  G9.format.parts.forEach(p => {
    const ws = XLSX.utils.aoa_to_sheet([['Part ' + p.part + ' — ' + p.title]].concat(partRows(R, p, cl)));
    ws['!cols'] = [{ wch: 8 }, { wch: 70 }].concat(Array(8).fill({ wch: 16 }));
    XLSX.utils.book_append_sheet(wb, ws, 'Part ' + p.part);
  });
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(reconRows(R)), 'Reconciliation');
  const mm = [['Check', 'Period', 'Reference', 'Detail', 'Likely cause', 'What to do', 'Severity']].concat((R.mismatches || []).map(i => [i.check, i.period, i.ref, i.detail, i.cause, i.action, i.severity === 'bad' ? 'Mismatch' : 'Minor']));
  const ws = XLSX.utils.aoa_to_sheet(mm); ws['!cols'] = [{ wch: 7 }, { wch: 18 }, { wch: 24 }, { wch: 70 }, { wch: 50 }, { wch: 70 }, { wch: 10 }];
  XLSX.utils.book_append_sheet(wb, ws, 'Mismatch List');
  XLSX.writeFile(wb, `GSTR9_${G9.gstin}_${G9.fy}${snapId ? '_final' : ''}.xlsx`);
}
function exportPdf(){
  const J = window.jspdf && window.jspdf.jsPDF;
  if(!J){ msg('The PDF library did not load — check your internet connection.', false); return; }
  const R = G9.res, cl = G9.cfg.colLabels, doc = new J({ orientation: 'landscape', unit: 'pt', format: 'a4' });
  const W = doc.internal.pageSize.getWidth(), name = G9.profile.legalName || G9.profile.businessName || '';
  const header = () => {
    doc.setFillColor(28, 43, 82); doc.rect(0, 0, W, 46, 'F');
    doc.setTextColor(255, 255, 255); doc.setFont('helvetica', 'bold'); doc.setFontSize(15); doc.text('VISUTRA', 28, 29);
    doc.setFont('helvetica', 'normal'); doc.setFontSize(10); doc.text(`GSTR-9 data preparation · ${G9.year.label} · GSTIN ${G9.gstin}`, 112, 29);
    doc.setTextColor(28, 25, 23);
  };
  header();
  doc.setFontSize(11); doc.text(name, 28, 70);
  doc.setFontSize(9); doc.text(`Generated ${new Date().toLocaleString('en-IN')} · ${G9.final ? 'FINAL' : 'DRAFT'} · This tool prepares data only. File GSTR-9 on gst.gov.in.`, 28, 84);
  doc.text(`${R.applicability.text} PAN-level turnover Rs. ${amt(R.turnover.pan)}.`, 28, 98);
  const money = v => v == null || v === '' ? '' : amt(v);
  let y = 112;
  const tbl = (title, head, body) => {
    doc.autoTable({ startY: y, head: [[{ content: title, colSpan: head.length, styles: { fillColor: [224, 83, 26], textColor: 255 } }], head], body,
      styles: { fontSize: 7.5, cellPadding: 3 }, headStyles: { fillColor: [250, 246, 239], textColor: 30 }, columnStyles: { 1: { cellWidth: 260 } }, margin: { left: 28, right: 28, top: 56 },
      didDrawPage: header });
    y = doc.lastAutoTable.finalY + 14;
  };
  G9.format.parts.forEach(p => p.tables.forEach(t => {
    if(t.kind === 'tax9') return tbl('Table 9 · ' + t.title, ['Head', 'Description', 'Payable', 'Cash', 'ITC IGST', 'ITC CGST', 'ITC SGST', 'ITC Cess'], t.heads.map(h => { const x = R.t9[h.key]; return [h.code.replace('_', ' '), h.label, money(x.payable), money(x.cash), money(x.itcI), money(x.itcC), money(x.itcS), money(x.itcCe)]; }));
    if(t.kind === 'tax14') return tbl('Table 14 · ' + t.title, ['Head', 'Description', 'Payable', 'Paid'], t.heads.map(h => [h.code.replace('_', ' '), h.label, money(R.t14[h.key].payable), money(R.t14[h.key].paid)]));
    if(t.kind === 'hsnOut' || t.kind === 'hsnIn') return tbl('Table ' + t.no + ' · ' + t.title, ['HSN', 'Description', 'UQC', 'Qty', 'Taxable', 'Rate', 'IGST', 'CGST', 'SGST', 'Cess'],
      (t.kind === 'hsnOut' ? R.hsnOut : R.hsnIn).map(h => [h.hsn || '(missing)', h.desc || '', h.uqc, money(h.qty), money(h.T), h.rt, money(h.I), money(h.C), money(h.S), money(h.Ce)]));
    const tb = R.tables.find(x => x.no === t.no);
    tbl('Table ' + t.no + ' · ' + t.title, ['Row', 'Particulars'].concat(t.cols.map(c => cl[c] || c)), tb.rows.map(r => [r.code.replace('_', ' '), r.label].concat(t.cols.map(c => money(r.vals[c])))));
  }));
  tbl('Reconciliation', ['Check', 'Title', 'Status'], Object.entries(R.recon.checks).map(([k, c]) => [k, c.title, BADGE[c.status][1].replace(/[✔⚠✖—]\s?/, '')]));
  if(R.mismatches.length) tbl('Mismatch list', ['Check', 'Period / ref', 'Detail', 'What to do'], R.mismatches.map(i => [i.check, i.period + ' · ' + i.ref, i.detail.replace(/₹/g, 'Rs. '), i.action.replace(/₹/g, 'Rs. ')]));
  doc.save(`GSTR9_${G9.gstin}_${G9.fy}.pdf`);
}
