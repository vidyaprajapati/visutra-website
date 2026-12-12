/* VISUTRA — Pincode & IFSC lookup + form autofill (one file for the whole site).

   On any page:
     <script src="/js/visutra-autofill.js"></script>
     VisutraAutofill.pincode({ pin:'#pincode', area:'#area', city:'#city', state:'#state', stateCode:'#stateCode', tax:'#taxType', msg:'#pinMsg' });
     VisutraAutofill.ifsc({ ifsc:'#ifsc', bank:'#bankName', branch:'#branch', address:'#bankAddress', micr:'#micr', city:'#bankCity', badges:'#ifscBadges', msg:'#ifscMsg' });
     VisutraAutofill.taxType('27')        → 'IGST'  (from Uttar Pradesh, 09; change with setHomeState)
   Every selector is optional — leave out what the form doesn't have. A <select> for state is set by GST state code
   (its option values) or by name; an <input> gets the state name.

   APIs (free, no key): api.postalpincode.in (India Post data) and ifsc.razorpay.com. Both can be slow or down, so:
   8-second timeout, the previous request is cancelled when you type again, answers are cached (memory +
   localStorage, 30 days), and on any failure the fields stay open for typing — nothing is ever blocked.
   API text is only ever put on the page with textContent (never innerHTML).                                         */
(function (root) {
  'use strict';
  const PIN_RE = /^[1-9][0-9]{5}$/, IFSC_RE = /^[A-Z]{4}0[A-Z0-9]{6}$/;
  const PIN_API = 'https://api.postalpincode.in/pincode/', IFSC_API = 'https://ifsc.razorpay.com/';
  const options = { timeout: 8000 }, CACHE_DAYS = 30, LS = 'vtAutofill:';

  // GST state codes (first two digits of a GSTIN), all states and UTs
  /* GST-STATES:BEGIN — generated from data/gst-state-codes.json by scripts/update-state-codes.js; edit that file, not this block */
  const STATES = [
    ["01", "Jammu and Kashmir"], ["02", "Himachal Pradesh"], ["03", "Punjab"], ["04", "Chandigarh"], ["05", "Uttarakhand"], ["06", "Haryana"],
    ["07", "Delhi"], ["08", "Rajasthan"], ["09", "Uttar Pradesh"], ["10", "Bihar"], ["11", "Sikkim"], ["12", "Arunachal Pradesh"],
    ["13", "Nagaland"], ["14", "Manipur"], ["15", "Mizoram"], ["16", "Tripura"], ["17", "Meghalaya"], ["18", "Assam"],
    ["19", "West Bengal"], ["20", "Jharkhand"], ["21", "Odisha"], ["22", "Chhattisgarh"], ["23", "Madhya Pradesh"], ["24", "Gujarat"],
    ["26", "Dadra and Nagar Haveli and Daman and Diu"], ["27", "Maharashtra"], ["29", "Karnataka"], ["30", "Goa"], ["31", "Lakshadweep"], ["32", "Kerala"],
    ["33", "Tamil Nadu"], ["34", "Puducherry"], ["35", "Andaman and Nicobar Islands"], ["36", "Telangana"], ["37", "Andhra Pradesh"], ["38", "Ladakh"],
    ["96", "Other Country (GSTR-1 place of supply)"], ["97", "Other Territory"], ["99", "Other Country (e-way bill)"]
  ];
  /* GST-STATES:END */
  const norm = s => String(s == null ? '' : s).toLowerCase().replace(/&/g, 'and').replace(/[^a-z]/g, '');
  const BY_NAME = {};
  STATES.forEach(([c, n]) => { BY_NAME[norm(n)] = c; });
  // spellings used by India Post data and older lists
  Object.assign(BY_NAME, { chattisgarh: '22', orissa: '21', pondicherry: '34', uttaranchal: '05', dadraandnagarhaveli: '26', damananddiu: '26',
    andamanandnicobar: '35', andamanandnicobarislands: '35', jammuandkashmir: '01', jammukashmir: '01', telengana: '36', newdelhi: '07', nctofdelhi: '07' });
  const stateCodeOf = name => BY_NAME[norm(name)] || '';
  const stateNameOf = code => { const s = STATES.find(x => x[0] === String(code).padStart(2, '0')); return s ? s[1] : ''; };
  let HOME = '09';
  const setHomeState = code => { if (/^\d{2}$/.test(String(code || ''))) HOME = String(code); return HOME; };
  const taxType = (stateCode, home) => !stateCode ? '' : String(stateCode).padStart(2, '0') === String(home || HOME) ? 'CGST+SGST' : 'IGST';

  /* ---------------- cache + fetch ---------------- */
  const mem = new Map();
  function cacheGet(k) {
    if (mem.has(k)) return mem.get(k);
    try {
      const raw = root.localStorage && root.localStorage.getItem(LS + k);
      if (raw) { const o = JSON.parse(raw); if (o && Date.now() - o.t < CACHE_DAYS * 864e5) { mem.set(k, o.v); return o.v; } root.localStorage.removeItem(LS + k); }
    } catch (e) { /* private mode / storage full: memory only */ }
    return undefined;
  }
  function cacheSet(k, v) { mem.set(k, v); try { root.localStorage && root.localStorage.setItem(LS + k, JSON.stringify({ t: Date.now(), v })); } catch (e) {} }
  async function getJson(url, signal) {
    const ctl = new AbortController(); let why = '';
    const t = setTimeout(() => { why = 'timeout'; ctl.abort(); }, options.timeout);
    const onAbort = () => { why = why || 'cancelled'; ctl.abort(); };
    if (signal) { if (signal.aborted) onAbort(); else signal.addEventListener('abort', onAbort); }
    try {
      const r = await root.fetch(url, { signal: ctl.signal, headers: { Accept: 'application/json' } });
      if (r.status === 404) return { status: 404 };
      if (!r.ok) return { status: r.status, error: 'network' };
      return { status: r.status, json: await r.json() };
    } catch (e) { return { error: why || 'network' }; }
    finally { clearTimeout(t); if (signal) signal.removeEventListener('abort', onAbort); }
  }
  const str = v => (v == null ? '' : String(v)).trim();

  /* ---------------- lookups ---------------- */
  // → { ok:true, pin, offices:[{ name, branchType, delivery, block, district, division, region, state, country }], district, state, stateCode }
  //   or { ok:false, reason:'invalid'|'notfound'|'timeout'|'network'|'cancelled' }
  async function lookupPin(pin, opt) {
    pin = str(pin).replace(/\D/g, '');
    if (!PIN_RE.test(pin)) return { ok: false, reason: 'invalid', pin };
    const hit = cacheGet('pin:' + pin); if (hit) return Object.assign({ cached: true }, hit);
    const r = await getJson(PIN_API + pin, opt && opt.signal);
    if (r.error) return { ok: false, reason: r.error, pin };
    const top = Array.isArray(r.json) ? r.json[0] : r.json;
    const list = top && String(top.Status).toLowerCase() === 'success' && Array.isArray(top.PostOffice) ? top.PostOffice : null;
    if (!list || !list.length) return { ok: false, reason: 'notfound', pin };
    const offices = list.map(p => ({ name: str(p.Name), branchType: str(p.BranchType), delivery: str(p.DeliveryStatus), block: str(p.Block), district: str(p.District),
      division: str(p.Division), region: str(p.Region), state: str(p.State), country: str(p.Country) || 'India' }));
    const most = key => { const c = {}; offices.forEach(o => { if (o[key]) c[o[key]] = (c[o[key]] || 0) + 1; }); return Object.keys(c).sort((a, b) => c[b] - c[a])[0] || ''; };
    const state = most('state'), out = { ok: true, pin, offices, district: most('district'), state, stateCode: stateCodeOf(state) };
    cacheSet('pin:' + pin, out);
    return out;
  }
  // → { ok:true, ifsc, bank, branch, address, city, district, state, stateCode, centre, contact, micr, swift, bankCode, upi, neft, rtgs, imps } or { ok:false, reason }
  async function lookupIfsc(code, opt) {
    code = str(code).toUpperCase().replace(/\s/g, '');
    if (!IFSC_RE.test(code)) return { ok: false, reason: 'invalid', ifsc: code };
    const hit = cacheGet('ifsc:' + code); if (hit) return Object.assign({ cached: true }, hit);
    const r = await getJson(IFSC_API + encodeURIComponent(code), opt && opt.signal);
    if (r.status === 404) return { ok: false, reason: 'notfound', ifsc: code };
    if (r.error || !r.json || !r.json.IFSC) return { ok: false, reason: r.error || 'notfound', ifsc: code };
    const j = r.json, yes = v => v === true || /^(true|yes|y)$/i.test(String(v));
    const out = { ok: true, ifsc: str(j.IFSC), bank: str(j.BANK), branch: str(j.BRANCH), address: str(j.ADDRESS), city: str(j.CITY), district: str(j.DISTRICT),
      state: str(j.STATE), stateCode: stateCodeOf(j.STATE), centre: str(j.CENTRE), contact: str(j.CONTACT), micr: str(j.MICR), swift: str(j.SWIFT), bankCode: str(j.BANKCODE),
      upi: yes(j.UPI), neft: yes(j.NEFT), rtgs: yes(j.RTGS), imps: yes(j.IMPS) };
    cacheSet('ifsc:' + code, out);
    return out;
  }
  const REASON = {
    invalid: 'Check the number.', notfound: 'Not found — check the number.',
    timeout: 'The lookup service took too long. Type the details yourself, or try again later.',
    network: 'Could not reach the lookup service. Type the details yourself, or try again later.', cancelled: ''
  };

  // run many lookups, at most `concurrency` at a time (the free APIs are not overloaded)
  async function queue(items, worker, opt) {
    opt = opt || {}; const n = Math.max(1, opt.concurrency || 3), out = new Array(items.length); let next = 0, done = 0;
    async function lane() {
      while (next < items.length) {
        if (opt.signal && opt.signal.aborted) return;
        const i = next++;
        try { out[i] = await worker(items[i], i); } catch (e) { out[i] = { ok: false, reason: 'network' }; }
        done++; if (opt.onProgress) opt.onProgress(done, items.length, out[i], i);
      }
    }
    await Promise.all(Array.from({ length: Math.min(n, items.length) }, lane));
    return out;
  }

  /* ---------------- form binding ---------------- */
  let styled = false;
  function addStyles() {
    if (styled || !root.document) return; styled = true;
    const s = document.createElement('style');
    s.textContent = '.vtaf-msg{font-size:12.5px;margin:4px 0 0;min-height:1em}.vtaf-info{color:#1D4ED8}.vtaf-ok{color:#15803D}.vtaf-err{color:#B91C1C}'
      + '.vtaf-edit{font-size:12px;margin-left:6px;color:#1D4ED8;text-decoration:underline;cursor:pointer;background:none;border:0;padding:0}'
      + '.vtaf-locked{background:#F4F6F8!important;color:#374151}'
      + '.vtaf-badges{display:flex;gap:6px;flex-wrap:wrap;margin-top:6px}.vtaf-badge{font-size:11.5px;font-weight:600;border-radius:999px;padding:2px 9px;border:1px solid}'
      + '.vtaf-badge.on{color:#15803D;border-color:#86EFAC;background:#F0FDF4}.vtaf-badge.off{color:#6B7280;border-color:#D1D5DB;background:#F9FAFB}';
    document.head.appendChild(s);
  }
  const $ = sel => !sel ? null : typeof sel === 'string' ? document.querySelector(sel) : sel;
  function say(el, text, kind) {
    if (!el) return;
    el.textContent = text || '';
    el.classList.add('vtaf-msg'); ['vtaf-info', 'vtaf-ok', 'vtaf-err'].forEach(c => el.classList.remove(c));
    if (text) el.classList.add('vtaf-' + kind);
  }
  function setVal(el, v) {
    if (!el) return;
    if (el.tagName === 'SELECT') {
      const opts = Array.from(el.options), code = stateCodeOf(v) || (/^\d{2}$/.test(v) ? v : '');
      const o = opts.find(x => x.value === v) || (code && opts.find(x => x.value === code)) || opts.find(x => norm(x.textContent) === norm(v));
      if (o) el.value = o.value;
    } else el.value = v;
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }
  // filled fields become read-only, with an "Edit" link next to them
  function lock(el) {
    if (!el) return;
    if (el.tagName === 'SELECT') el.disabled = true; else el.readOnly = true;
    el.classList.add('vtaf-locked'); el.dataset.vtafLocked = '1';
    let a = el.nextElementSibling && el.nextElementSibling.classList && el.nextElementSibling.classList.contains('vtaf-edit') ? el.nextElementSibling : null;
    if (!a) {
      a = document.createElement('button'); a.type = 'button'; a.className = 'vtaf-edit'; a.textContent = 'Edit';
      a.setAttribute('aria-label', 'Edit ' + (el.getAttribute('aria-label') || el.id || 'field'));
      a.addEventListener('click', () => { unlock(el); el.focus(); });
      el.insertAdjacentElement('afterend', a);
    }
    a.hidden = false;
  }
  function unlock(el) {
    if (!el) return;
    if (el.tagName === 'SELECT') el.disabled = false; else el.readOnly = false;
    el.classList.remove('vtaf-locked'); delete el.dataset.vtafLocked;
    const a = el.nextElementSibling; if (a && a.classList && a.classList.contains('vtaf-edit')) a.hidden = true;
  }

  function pincode(cfg) {
    if (!root.document) return null;
    addStyles();
    const pin = $(cfg.pin); if (!pin) return null;
    const F = { area: $(cfg.area), city: $(cfg.city), state: $(cfg.state), stateCode: $(cfg.stateCode), country: $(cfg.country) }, tax = $(cfg.tax), msg = $(cfg.msg);
    pin.setAttribute('inputmode', 'numeric'); pin.setAttribute('maxlength', '6'); pin.setAttribute('autocomplete', 'postal-code');
    if (!pin.getAttribute('pattern')) pin.setAttribute('pattern', '[1-9][0-9]{5}');
    let ctl = null, timer = null, list = null;
    const fields = () => Object.values(F).filter(Boolean);
    if (F.area && F.area.tagName === 'INPUT') {   // several post offices share a pincode: offer them all
      list = document.createElement('datalist'); list.id = (F.area.id || 'vtafArea') + 'Offices'; F.area.setAttribute('list', list.id); F.area.insertAdjacentElement('afterend', list);
    }
    async function run() {
      const v = pin.value;
      if (ctl) ctl.abort();
      if (!PIN_RE.test(v)) { if (v.length === 6) say(msg, 'A pincode has 6 digits and does not start with 0.', 'err'); return; }
      ctl = new AbortController(); const mine = ctl;
      say(msg, 'Looking up pincode ' + v + '…', 'info');
      const r = await lookupPin(v, { signal: mine.signal });
      if (mine !== ctl) return;   // a newer request replaced this one
      if (!r.ok) { fields().forEach(unlock); if (r.reason !== 'cancelled') say(msg, (r.reason === 'notfound' ? 'Pincode ' + v + ' not found. ' : '') + (r.reason === 'notfound' ? 'Check it, or type the city and state yourself.' : REASON[r.reason]), 'err'); if (cfg.onResult) cfg.onResult(r); return; }
      const first = r.offices[0];
      if (list) { list.textContent = ''; r.offices.forEach(o => { const op = document.createElement('option'); op.value = o.name; list.appendChild(op); }); }
      if (F.area) { setVal(F.area, F.area.tagName === 'TEXTAREA' && F.area.value.trim() && !F.area.dataset.vtafLocked ? F.area.value : first.name); if (F.area.tagName !== 'TEXTAREA') lock(F.area); }
      if (F.city) { setVal(F.city, r.district); lock(F.city); }
      if (F.state) { setVal(F.state, F.state.tagName === 'SELECT' ? r.stateCode || r.state : r.state); lock(F.state); }
      if (F.stateCode) { setVal(F.stateCode, r.stateCode); }
      if (F.country) setVal(F.country, first.country || 'India');
      if (tax) tax.textContent = r.stateCode ? taxType(r.stateCode, cfg.home) : '';
      say(msg, r.district + ', ' + r.state + (r.offices.length > 1 ? ' — ' + r.offices.length + ' post offices, pick yours in the area box' : '') + (r.stateCode ? ' · GST state ' + r.stateCode + ' · ' + taxType(r.stateCode, cfg.home) : ''), 'ok');
      if (cfg.onResult) cfg.onResult(r);
    }
    pin.addEventListener('input', () => {
      const clean = pin.value.replace(/\D/g, '').slice(0, 6); if (clean !== pin.value) pin.value = clean;
      clearTimeout(timer);
      if (clean.length < 6) { if (ctl) ctl.abort(); fields().forEach(unlock); say(msg, '', 'info'); if (tax) tax.textContent = ''; return; }
      timer = setTimeout(run, 200);
    });
    return { lookup: run, reset() { if (ctl) ctl.abort(); fields().forEach(unlock); say(msg, '', 'info'); if (tax) tax.textContent = ''; } };
  }

  function ifsc(cfg) {
    if (!root.document) return null;
    addStyles();
    const el = $(cfg.ifsc); if (!el) return null;
    const F = { bank: $(cfg.bank), branch: $(cfg.branch), address: $(cfg.address), micr: $(cfg.micr), city: $(cfg.city), state: $(cfg.state) }, msg = $(cfg.msg), badges = $(cfg.badges);
    el.setAttribute('maxlength', '11'); el.setAttribute('autocomplete', 'off'); el.setAttribute('autocapitalize', 'characters'); el.setAttribute('spellcheck', 'false');
    let ctl = null, timer = null;
    const fields = () => Object.values(F).filter(Boolean);
    function showBadges(r) {
      if (!badges) return; badges.textContent = ''; badges.classList.add('vtaf-badges');
      if (!r) return;
      [['NEFT', r.neft], ['RTGS', r.rtgs], ['IMPS', r.imps], ['UPI', r.upi]].forEach(([k, on]) => {
        const b = document.createElement('span'); b.className = 'vtaf-badge ' + (on ? 'on' : 'off'); b.textContent = (on ? '✓ ' : '✗ ') + k; badges.appendChild(b);
      });
    }
    async function run() {
      const v = el.value;
      if (ctl) ctl.abort();
      if (!IFSC_RE.test(v)) { say(msg, 'IFSC is 11 characters: 4 letters, then 0, then 6 letters or digits (e.g. SBIN0001234).', 'err'); return; }
      ctl = new AbortController(); const mine = ctl;
      say(msg, 'Looking up IFSC ' + v + '…', 'info');
      const r = await lookupIfsc(v, { signal: mine.signal });
      if (mine !== ctl) return;
      if (!r.ok) { fields().forEach(unlock); showBadges(null); if (r.reason !== 'cancelled') say(msg, r.reason === 'notfound' ? 'IFSC ' + v + ' not found. Check it on your cheque book or passbook.' : REASON[r.reason], 'err'); if (cfg.onResult) cfg.onResult(r); return; }
      const map = { bank: r.bank, branch: r.branch, address: r.address, micr: r.micr, city: r.city || r.district, state: r.state };
      Object.keys(F).forEach(k => { if (F[k]) { setVal(F[k], map[k] || ''); lock(F[k]); } });
      showBadges(r);
      say(msg, r.bank + ' — ' + r.branch + (r.city ? ', ' + r.city : ''), 'ok');
      if (cfg.onResult) cfg.onResult(r);
    }
    el.addEventListener('input', () => {
      const clean = el.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 11); if (clean !== el.value) el.value = clean;
      clearTimeout(timer);
      if (clean.length < 11) { if (ctl) ctl.abort(); fields().forEach(unlock); showBadges(null); say(msg, '', 'info'); return; }
      timer = setTimeout(run, 200);
    });
    return { lookup: run, reset() { if (ctl) ctl.abort(); fields().forEach(unlock); showBadges(null); say(msg, '', 'info'); } };
  }

  // XXXXXX1234 — for account numbers shown in lists
  const maskAccount = v => { const s = str(v).replace(/\s/g, ''); return s.length <= 4 ? s : 'X'.repeat(Math.min(8, s.length - 4)) + s.slice(-4); };

  root.VisutraAutofill = { options, pincode, ifsc, taxType, setHomeState, lookupPin, lookupIfsc, queue, stateCodeOf, stateNameOf, maskAccount, STATES, PIN_RE, IFSC_RE, REASON,
    _cacheClear() { mem.clear(); } };
})(typeof window !== 'undefined' ? window : globalThis);
