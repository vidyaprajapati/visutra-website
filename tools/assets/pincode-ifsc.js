/* VISUTRA — Pincode & IFSC Finder (tools/pincode-ifsc.html).
   All lookups go through /js/visutra-autofill.js (window.VisutraAutofill) — the same code the forms use.
   API text reaches the page only through textContent / createElement. Bulk: at most 3 requests at a time.
   Usage is logged to the Supabase table tool_usage (supabase/tool-usage.sql); a failed log never stops the tool. */
(function () {
  'use strict';
  const AF = window.VisutraAutofill;
  const $ = id => document.getElementById(id);
  const MAX_BULK = 500;
  const S = { home: '09', homeName: 'Uttar Pradesh', pinRows: [], ifscRows: [], busy: { pin: false, ifsc: false } };
  window.PI = S;   // for the console and tests

  /* ---------- small DOM helpers (no innerHTML with data) ---------- */
  function el(tag, props, kids) {
    const e = document.createElement(tag);
    Object.entries(props || {}).forEach(([k, v]) => { if (k === 'text') e.textContent = v; else if (k === 'class') e.className = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else e.setAttribute(k, v); });
    (kids || []).forEach(k => k && e.appendChild(typeof k === 'string' ? document.createTextNode(k) : k));
    return e;
  }
  function say(id, text, kind) { const m = $(id); m.textContent = text || ''; m.className = 'pi-msg ' + (kind || ''); }
  function kv(pairs) { const dl = el('dl', { class: 'pi-kv' }); pairs.filter(p => p[1]).forEach(([k, v]) => { dl.appendChild(el('dt', { text: k })); dl.appendChild(el('dd', { text: v })); }); return dl; }
  async function copy(text, btn) {
    let ok = false;
    try { if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(text); ok = true; } } catch (e) {}
    if (!ok) { const t = el('textarea', { readonly: '', style: 'position:fixed;left:-9999px' }); t.value = text; document.body.appendChild(t); t.select(); try { ok = document.execCommand('copy'); } catch (e) {} t.remove(); }
    if (btn) { const old = btn.textContent; btn.textContent = ok ? 'Copied ✓' : 'Copy failed'; setTimeout(() => { btn.textContent = old; }, 1500); }
    return ok;
  }
  S.copy = copy;

  /* ---------- tabs and modes ---------- */
  window.piTab = function (which) {
    ['Pin', 'Ifsc'].forEach(k => { const on = k === which; $('tab' + k).setAttribute('aria-selected', on); $('tab' + k).tabIndex = on ? 0 : -1; $('panel' + k).hidden = !on; });
    try { history.replaceState(null, '', which === 'Ifsc' ? '#ifsc' : '#pincode'); } catch (e) {}
  };
  document.querySelector('.pi-tabs').addEventListener('keydown', e => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    const next = $('tabPin').getAttribute('aria-selected') === 'true' ? 'Ifsc' : 'Pin'; window.piTab(next); $('tab' + next).focus();
  });
  window.piMode = function (kind, mode) {
    $(kind + 'One').hidden = mode !== 'one'; $(kind + 'Bulk').hidden = mode !== 'bulk';
    $(kind + 'ModeOne').setAttribute('aria-pressed', mode === 'one'); $(kind + 'ModeBulk').setAttribute('aria-pressed', mode === 'bulk');
  };

  /* ---------- usage log ---------- */
  async function logUsage(mode, count) {
    try { await firebase.supabase().from('tool_usage').insert({ tool: 'pincode_ifsc', mode, count }); } catch (e) { /* table not created yet, or offline: ignore */ }
  }

  /* ---------- pincode ---------- */
  const taxTag = code => { const t = AF.taxType(code, S.home); return el('span', { class: 'pi-tag' + (t === 'IGST' ? ' igst' : ''), text: 'From ' + S.homeName + ': ' + t }); };
  window.piPinSearch = async function () {
    const v = $('pinInput').value.replace(/\D/g, ''); $('pinInput').value = v;
    $('pinCards').textContent = '';
    if (!AF.PIN_RE.test(v)) { say('pinMsg', 'Enter a 6-digit pincode that does not start with 0.', 'err'); return; }
    say('pinMsg', 'Looking up ' + v + '…', 'info');
    const r = await AF.lookupPin(v);
    if (!r.ok) { say('pinMsg', r.reason === 'notfound' ? 'Pincode ' + v + ' was not found.' : AF.REASON[r.reason], 'err'); return; }
    say('pinMsg', r.offices.length + ' post office' + (r.offices.length > 1 ? 's' : '') + ' · ' + r.district + ', ' + r.state, 'ok');
    r.offices.forEach(o => {
      const code = AF.stateCodeOf(o.state) || r.stateCode, text = [o.name, o.district, o.state].filter(Boolean).join(', ') + ' - ' + r.pin;
      const btn = el('button', { class: 'pi-btn small ghost', type: 'button', text: 'Copy' });
      btn.addEventListener('click', () => copy(text, btn));
      $('pinCards').appendChild(el('article', { class: 'pi-card' }, [
        el('h3', { text: o.name }),
        kv([['Branch type', o.branchType], ['Delivery', o.delivery], ['Block', o.block], ['District', o.district], ['State', o.state], ['GST state code', code || '—']]),
        code ? taxTag(code) : null, btn]));
    });
    logUsage('pincode_single', 1);
  };

  /* ---------- IFSC ---------- */
  window.piIfscSearch = async function () {
    const v = $('ifscInput').value.toUpperCase().replace(/[^A-Z0-9]/g, ''); $('ifscInput').value = v;
    $('ifscCards').textContent = '';
    if (!AF.IFSC_RE.test(v)) { say('ifscMsg', 'IFSC is 11 characters: 4 letters, then 0, then 6 letters or digits (e.g. SBIN0001234).', 'err'); return; }
    say('ifscMsg', 'Looking up ' + v + '…', 'info');
    const r = await AF.lookupIfsc(v);
    if (!r.ok) { say('ifscMsg', r.reason === 'notfound' ? 'IFSC ' + v + ' was not found. Check it on your cheque book or passbook.' : AF.REASON[r.reason], 'err'); return; }
    say('ifscMsg', r.bank + ' — ' + r.branch, 'ok');
    const badges = el('div', { class: 'vtaf-badges' });
    [['NEFT', r.neft], ['RTGS', r.rtgs], ['IMPS', r.imps], ['UPI', r.upi]].forEach(([k, on]) => badges.appendChild(el('span', { class: 'vtaf-badge ' + (on ? 'on' : 'off'), text: (on ? '✓ ' : '✗ ') + k })));
    const text = ['Bank: ' + r.bank, 'Branch: ' + r.branch, 'IFSC: ' + r.ifsc, r.micr ? 'MICR: ' + r.micr : '', 'Address: ' + r.address].filter(Boolean).join('\n');
    const btn = el('button', { class: 'pi-btn small ghost', type: 'button', text: 'Copy bank details' });
    btn.addEventListener('click', () => copy(text, btn));
    $('ifscCards').appendChild(el('article', { class: 'pi-card', style: 'grid-column:1/-1' }, [
      el('h3', { text: r.bank }),
      kv([['IFSC', r.ifsc], ['Branch', r.branch], ['Address', r.address], ['City', r.city], ['District', r.district], ['State', r.state], ['MICR', r.micr], ['Contact', r.contact], ['SWIFT', r.swift]]),
      badges, btn]));
    logUsage('ifsc_single', 1);
  };

  /* ---------- bulk ---------- */
  // only the codes are taken out of what you paste or upload — nothing else from the file is used
  const extract = (kind, text) => {
    const re = kind === 'pin' ? /(?:^|[^0-9])([1-9][0-9]{5})(?![0-9])/g : /(?:^|[^A-Za-z0-9])([A-Za-z]{4}0[A-Za-z0-9]{6})(?![A-Za-z0-9])/g;
    const out = [], seen = new Set(); let m;
    String(text || '').split(/\r?\n/).forEach(line => { re.lastIndex = 0; while ((m = re.exec(line))) { const v = m[1].toUpperCase(); if (!seen.has(v)) { seen.add(v); out.push(v); } } });
    return out;
  };
  S.extract = extract;
  // FileReader works in every browser and Android WebView (Blob.text / arrayBuffer don't in older ones)
  const readAs = (f, binary) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; binary ? r.readAsArrayBuffer(f) : r.readAsText(f); });
  window.piReadFile = async function (kind, input) {
    const f = (input.files || [])[0]; if (!f) return;
    try {
      let text;
      if (/\.(xlsx|xls)$/i.test(f.name)) {
        const wb = XLSX.read(new Uint8Array(await readAs(f, true)), { type: 'array' });
        text = wb.SheetNames.map(n => XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, raw: false, defval: '' }).map(r => r.join(' ')).join('\n')).join('\n');
      } else text = await readAs(f, false);
      const codes = extract(kind, text);
      $(kind + 'BulkText').value = codes.join('\n');
      say(kind + 'BulkMsg', codes.length ? codes.length + ' code(s) found in ' + f.name + '. Press "Look up all".' : 'No ' + (kind === 'pin' ? 'pincodes' : 'IFSC codes') + ' found in ' + f.name + '.', codes.length ? 'info' : 'err');
    } catch (e) { say(kind + 'BulkMsg', 'Could not read ' + f.name + '.', 'err'); }
    input.value = '';
  };
  const PIN_HEAD = ['Pincode', 'Post offices', 'Post office (first)', 'District', 'State', 'GST code', 'Tax type', 'Status'];
  const IFSC_HEAD = ['IFSC', 'Bank', 'Branch', 'City', 'District', 'State', 'MICR', 'NEFT', 'RTGS', 'IMPS', 'UPI', 'Address', 'Status'];
  const yn = v => v ? 'Yes' : 'No';
  const status = r => r.ok ? 'Found' : r.reason === 'notfound' ? 'Not found' : r.reason === 'timeout' ? 'Timed out — try again' : 'Lookup failed — try again';
  function rowOf(kind, code, r) {
    if (kind === 'pin') return r.ok ? [code, r.offices.length, r.offices[0].name, r.district, r.state, r.stateCode, AF.taxType(r.stateCode, S.home), status(r)] : [code, '', '', '', '', '', '', status(r)];
    return r.ok ? [code, r.bank, r.branch, r.city, r.district, r.state, r.micr, yn(r.neft), yn(r.rtgs), yn(r.imps), yn(r.upi), r.address, status(r)] : [code, '', '', '', '', '', '', '', '', '', '', '', status(r)];
  }
  function table(kind, rows) {
    const head = kind === 'pin' ? PIN_HEAD : IFSC_HEAD, t = el('table', { class: 'pi-t' }), tr = el('tr');
    head.forEach(h => tr.appendChild(el('th', { scope: 'col', text: h })));
    t.appendChild(el('thead', {}, [tr]));
    const tb = el('tbody'); rows.forEach(r => { const x = el('tr'); r.forEach((c, i) => x.appendChild(el('td', { text: String(c), class: i === r.length - 1 && c !== 'Found' ? 'bad' : '' }))); tb.appendChild(x); });
    t.appendChild(tb); return t;
  }
  window.piBulk = async function (kind) {
    if (S.busy[kind]) return;
    const codes = extract(kind, $(kind + 'BulkText').value);
    if (!codes.length) { say(kind + 'BulkMsg', 'Paste ' + (kind === 'pin' ? 'pincodes' : 'IFSC codes') + ' (one per line) or upload a file first.', 'err'); return; }
    if (codes.length > MAX_BULK) { say(kind + 'BulkMsg', codes.length + ' codes — please do at most ' + MAX_BULK + ' at a time, so the free service is not overloaded.', 'err'); return; }
    S.busy[kind] = true; $(kind + 'BulkGo').disabled = true; $(kind + 'BulkXl').disabled = true;
    const bar = $(kind + 'Bar'); bar.style.width = '0';
    say(kind + 'BulkMsg', 'Looking up 0 of ' + codes.length + '…', 'info');
    const res = await AF.queue(codes, c => kind === 'pin' ? AF.lookupPin(c) : AF.lookupIfsc(c), { concurrency: 3,
      onProgress(done, total) { bar.style.width = Math.round(done / total * 100) + '%'; say(kind + 'BulkMsg', 'Looking up ' + done + ' of ' + total + '…', 'info'); } });
    const rows = codes.map((c, i) => rowOf(kind, c, res[i] || { ok: false, reason: 'network' }));
    S[kind + 'Rows'] = rows;
    const out = $(kind + 'BulkOut'); out.textContent = ''; out.appendChild(table(kind, rows)); out.hidden = false;
    const found = res.filter(r => r && r.ok).length;
    const retry = res.filter(r => r && !r.ok && r.reason !== 'notfound').length;
    say(kind + 'BulkMsg', found + ' of ' + codes.length + ' found.' + (found < codes.length ? ' The rest are marked in red.' : '') + (retry ? ' ' + retry + ' could not be looked up just now — press "Look up all" again later.' : ''), found ? 'ok' : 'err');
    S.busy[kind] = false; $(kind + 'BulkGo').disabled = false; $(kind + 'BulkXl').disabled = false;
    logUsage(kind === 'pin' ? 'pincode_bulk' : 'ifsc_bulk', codes.length);
  };
  // a cell starting with = + - @ would run as a formula in Excel: keep it as text
  const safeCell = v => typeof v === 'string' && /^[=+\-@\t\r]/.test(v) ? "'" + v : v;
  S.safeCell = safeCell;
  window.piExcel = function (kind) {
    const rows = S[kind + 'Rows']; if (!rows.length) return;
    const aoa = [kind === 'pin' ? PIN_HEAD : IFSC_HEAD].concat(rows.map(r => r.map(safeCell)));
    const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), kind === 'pin' ? 'Pincodes' : 'IFSC');
    XLSX.writeFile(wb, (kind === 'pin' ? 'Pincode' : 'IFSC') + '_lookup_' + new Date().toISOString().slice(0, 10) + '.xlsx');
  };

  /* ---------- GST state table ---------- */
  (function () {
    const t = el('table', { class: 'pi-t' }), tr = el('tr'); ['GST code', 'State / UT'].forEach(h => tr.appendChild(el('th', { scope: 'col', text: h }))); t.appendChild(el('thead', {}, [tr]));
    const tb = el('tbody'); AF.STATES.forEach(([c, n]) => { const x = el('tr'); x.appendChild(el('td', { text: c })); x.appendChild(el('td', { text: n })); tb.appendChild(x); });
    t.appendChild(tb); $('stateTable').appendChild(t);
  })();

  /* ---------- your state (for the tax type) from your Business Profile ---------- */
  function setHome(code) { if (!/^\d{2}$/.test(String(code || ''))) return; S.home = code; S.homeName = AF.stateNameOf(code) || code; AF.setHomeState(code); }
  try {
    firebase.auth().onAuthStateChanged(async user => {
      if (!user) return;
      try { const d = (await db.collection('users').doc(user.uid).get()).data() || {}; setHome(d.stateCode || String(d.gstin || '').slice(0, 2)); } catch (e) {}
    });
  } catch (e) {}
  // live lookup as you type, through the same autofill code
  $('pinInput').addEventListener('input', () => { const v = $('pinInput').value.replace(/\D/g, '').slice(0, 6); $('pinInput').value = v; if (v.length === 6) window.piPinSearch(); });
  $('ifscInput').addEventListener('input', () => { const v = $('ifscInput').value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 11); $('ifscInput').value = v; if (v.length === 11) window.piIfscSearch(); });
  if (location.hash === '#ifsc') window.piTab('Ifsc');
})();
