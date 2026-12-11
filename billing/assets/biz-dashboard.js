/* VISUTRA — Business Dashboard helpers, shared by the Seller dashboard (app.html → Dashboard, seller-dashboard.js)
   and the Buyer dashboard (buyer/dashboard.html).
     VBD.PERIODS / periodRange(key, today)   "This month", "Last month", "Last 3 months", "This financial year" (Apr–Mar), "All time"
     VBD.inRange(date, range)                 date text 'YYYY-MM-DD' inside the range
     VBD.lastMonths(n, today)                 ['2026-01', … '2026-12'] oldest first
     VBD.sumIn / byMonth / top                totals for tiles, monthly series for graphs, top-N lists
     VBD.profitPct(profit, cost)              profit % ON COST (₹100 cost + ₹50 profit = 50%)
     VBD.css / headerHtml / tilesHtml / periodHtml / listHtml / activityHtml / alertsHtml   the dashboard's look
   Pure functions + HTML strings: no database, no Google, no chart library (graphs come from VPT.barChartSvg). */
(function (root) {
  'use strict';

  const pad = n => String(n).padStart(2, '0');
  const isoOf = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());   // local date, no UTC shift
  const monthOf = d => d.getFullYear() + '-' + pad(d.getMonth() + 1);
  const lastDay = (y, m) => new Date(y, m + 1, 0).getDate();                                 // m: 0-11
  const r2 = n => Math.round((Number(n) || 0) * 100) / 100;
  const num = v => { const n = Number(v); return isFinite(n) ? n : 0; };
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const PERIODS = [['month', 'This month'], ['last-month', 'Last month'], ['3m', 'Last 3 months'], ['fy', 'This financial year'], ['all', 'All time']];

  function periodRange(key, today) {
    const t = today ? new Date(today) : new Date(), y = t.getFullYear(), m = t.getMonth();
    let from, to;
    if (key === 'last-month') { const py = m === 0 ? y - 1 : y, pm = m === 0 ? 11 : m - 1; from = py + '-' + pad(pm + 1) + '-01'; to = py + '-' + pad(pm + 1) + '-' + pad(lastDay(py, pm)); }
    else if (key === '3m') { const s = new Date(y, m - 2, 1); from = isoOf(s); to = y + '-' + pad(m + 1) + '-' + pad(lastDay(y, m)); }
    else if (key === 'fy') { const fy = m >= 3 ? y : y - 1; from = fy + '-04-01'; to = (fy + 1) + '-03-31'; }
    else if (key === 'all') { from = '0000-01-01'; to = '9999-12-31'; }
    else { key = 'month'; from = y + '-' + pad(m + 1) + '-01'; to = y + '-' + pad(m + 1) + '-' + pad(lastDay(y, m)); }
    const label = (PERIODS.find(p => p[0] === key) || PERIODS[0])[1];
    return { key, from, to, label };
  }
  function inRange(date, r) { const d = String(date || '').slice(0, 10); return /^\d{4}-\d{2}-\d{2}$/.test(d) && d >= r.from && d <= r.to; }
  function monthInRange(month, r) { return month + '-31' >= r.from && month + '-01' <= r.to; }
  function lastMonths(n, today) {
    const t = today ? new Date(today) : new Date(), out = [];
    for (let i = n - 1; i >= 0; i--) out.push(monthOf(new Date(t.getFullYear(), t.getMonth() - i, 1)));
    return out;
  }
  const monthShort = m => { const [y, mm] = String(m).split('-').map(Number); return new Date(y, mm - 1, 1).toLocaleDateString('en-IN', { month: 'short', year: '2-digit' }); };

  function sumIn(list, valFn, r) { return r2((list || []).reduce((s, x) => s + (!r || inRange(x.date, r) ? num(valFn(x)) : 0), 0)); }
  function countIn(list, r) { return (list || []).filter(x => !r || inRange(x.date, r)).length; }
  function byMonth(list, valFn, months) {
    const idx = {}; months.forEach((m, i) => { idx[m] = i; });
    const out = months.map(() => 0);
    (list || []).forEach(x => { const i = idx[String(x.date || '').slice(0, 7)]; if (i != null) out[i] += num(valFn(x)); });
    return out.map(r2);
  }
  /* rows: [{ key, value }] summed per key, biggest first */
  function top(list, keyFn, valFn, n) {
    const by = {};
    (list || []).forEach(x => { const k = keyFn(x); if (!k) return; by[k] = (by[k] || 0) + num(valFn(x)); });
    return Object.entries(by).map(([label, value]) => ({ label, value: r2(value) })).filter(x => x.value > 0).sort((a, b) => b.value - a.value).slice(0, n || 5);
  }
  function profitPct(profit, cost) { return num(cost) > 0 ? Math.round(num(profit) / num(cost) * 1000) / 10 : null; }

  const inr = n => (num(n) < 0 ? '−' : '') + '₹' + Math.abs(num(n)).toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
  const inrShort = n => { const a = Math.abs(num(n)), s = num(n) < 0 ? '−' : '';
    if (a >= 1e7) return s + '₹' + (a / 1e7).toFixed(2).replace(/\.?0+$/, '') + ' Cr';
    if (a >= 1e5) return s + '₹' + (a / 1e5).toFixed(2).replace(/\.?0+$/, '') + ' L';
    return inr(n); };

  /* ---------------- look ---------------- */
  function css() {
    if (typeof document === 'undefined' || document.getElementById('vbdCss')) return;
    const st = document.createElement('style'); st.id = 'vbdCss';
    st.textContent = [
      '.vbd-head{display:flex;align-items:center;gap:14px;flex-wrap:wrap}',
      '.vbd-logo{width:54px;height:54px;border-radius:14px;background:linear-gradient(135deg,#FF5A00,#C1440E);color:#fff;display:flex;align-items:center;justify-content:center;font-weight:700;font-size:22px;flex:none}',
      '.vbd-head h2{margin:0 0 2px}',
      '.vbd-head .vbd-meta{font-size:12.5px;color:var(--muted,#6B6255)}',
      '.vbd-head .vbd-edit{margin-left:auto}',
      '.vbd-actions{display:flex;flex-wrap:wrap;gap:8px;margin-top:14px}',
      '.vbd-bar{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:12px}',
      '.vbd-bar h2{margin:0}',
      '.vbd-bar select{padding:6px 10px;border-radius:8px;border:1px solid var(--thread,#E4D8BD);font:inherit;background:#fff}',
      '.vbd-tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(165px,1fr));gap:10px}',
      '.vbd-tile{display:block;border:1px solid var(--thread,#E4D8BD);border-radius:12px;padding:12px 14px;background:#fff;text-decoration:none;color:inherit;cursor:pointer;transition:border-color .15s,box-shadow .15s}',
      '.vbd-tile:hover{border-color:#FF5A00;box-shadow:0 2px 10px rgba(255,90,0,.12)}',
      '.vbd-tile span{display:block;font-family:var(--mono,monospace);font-size:10.5px;text-transform:uppercase;letter-spacing:.03em;color:var(--muted,#6B6255)}',
      '.vbd-tile b{display:block;font-size:20px;margin:4px 0 2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.vbd-tile small{display:block;font-size:11.5px;color:var(--muted,#6B6255)}',
      '.vbd-tile.good b{color:#0E7C6B}.vbd-tile.bad b{color:var(--paprika-dark,#9E3608)}.vbd-tile.warn{background:#FFF7ED;border-color:#E8A32C}',
      '.vbd-two{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:14px}',
      '.vbd-list{list-style:none;margin:0;padding:0}',
      '.vbd-list li{display:flex;justify-content:space-between;gap:10px;padding:8px 2px;border-bottom:1px solid #F1EADB;font-size:13.5px}',
      '.vbd-list li:last-child{border-bottom:0}',
      '.vbd-list li a{color:inherit;text-decoration:none;display:flex;justify-content:space-between;gap:10px;width:100%}',
      '.vbd-list li a:hover .vbd-l{color:#C1440E;text-decoration:underline}',
      '.vbd-l{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.vbd-r{white-space:nowrap;font-weight:600}',
      '.vbd-sub{font-size:11.5px;color:var(--muted,#6B6255);margin-right:6px;font-family:var(--mono,monospace)}',
      '.vbd-alert{display:flex;align-items:center;gap:10px;padding:9px 12px;border-radius:10px;background:#FFF7ED;border:1px solid #E8A32C;margin-bottom:8px;font-size:13.5px}',
      '.vbd-alert a,.vbd-alert button{margin-left:auto}',
      '.vbd-chart{overflow-x:auto;min-width:0}.vbd-chart svg{display:block;width:100%;height:auto}',
      '.vbd-h2sub{font-family:var(--sans,inherit);font-size:13px;font-weight:400;color:var(--muted,#6B6255);margin-left:4px;vertical-align:middle}',
      '.vbd-two>*{min-width:0}',
      '@media(max-width:700px){.vbd-tile b{font-size:17px}.vbd-tiles{grid-template-columns:repeat(2,minmax(0,1fr))}.vbd-two{grid-template-columns:1fr}.vbd-chart svg{min-width:560px}.vbd-head .vbd-edit{margin-left:0}}'
    ].join('\n');
    document.head.appendChild(st);
  }
  // a click target: { href } (a link) or { go } (calls a function name with one safe argument, e.g. activateView('stock'))
  const target = x => x.href ? 'href="' + esc(x.href) + '"' : x.go ? 'href="#" onclick="' + esc(x.go) + ';return false;"' : '';

  function initials(name) {
    const w = String(name || '').trim().split(/\s+/).filter(Boolean);
    return ((w[0] || '?')[0] + (w[1] ? w[1][0] : '')).toUpperCase();
  }
  /* p: users/{uid} document. o: { sideLabel, edit: {href|go} } */
  function headerHtml(p, o) {
    p = p || {}; o = o || {};
    const name = p.businessName || p.legalName || p.fullName || 'Your business';
    const bits = [p.legalName && p.legalName !== name ? p.legalName : '', p.gstin ? 'GSTIN ' + p.gstin : 'No GSTIN', p.state || '', p.phone || ''].filter(Boolean);
    const missing = !(p.businessName || p.legalName) || !p.gstin || !p.address;
    return '<div class="vbd-head"><div class="vbd-logo" aria-hidden="true">' + esc(initials(name)) + '</div>'
      + '<div style="min-width:0"><h2>' + esc(name) + '</h2><div class="vbd-meta">' + esc(o.sideLabel || '') + (o.sideLabel ? ' · ' : '') + esc(bits.join(' · ')) + '</div></div>'
      + '<a class="btn small vbd-edit" ' + target(o.edit || {}) + '>✎ Edit profile</a></div>'
      + (missing ? '<div class="vbd-alert" style="margin:12px 0 0"><span>⚠ Complete your business profile (name, GSTIN, address) — ' + esc(o.missingNote || 'it prints on every invoice') + '.</span><a class="btn small primary" ' + target(o.edit || {}) + '>Complete now</a></div>' : '');
  }
  function actionsHtml(list) { return '<div class="vbd-actions">' + list.map(a => '<a class="btn small' + (a.primary ? ' primary' : '') + '" ' + target(a) + '>' + esc(a.label) + '</a>').join('') + '</div>'; }
  function periodHtml(id, selected, onchange) {
    return '<select id="' + esc(id) + '" aria-label="Period" onchange="' + esc(onchange) + '">' + PERIODS.map(p => '<option value="' + p[0] + '"' + (p[0] === selected ? ' selected' : '') + '>' + p[1] + '</option>').join('') + '</select>';
  }
  /* tiles: [{ label, value (text), note, tone: good|bad|warn, href|go }] */
  function tilesHtml(tiles) {
    return '<div class="vbd-tiles">' + tiles.map(t => '<a class="vbd-tile' + (t.tone ? ' ' + t.tone : '') + '" ' + target(t) + ' data-tile="' + esc(t.key || t.label) + '">'
      + '<span>' + esc(t.label) + '</span><b>' + esc(t.value) + '</b>' + (t.note ? '<small>' + esc(t.note) + '</small>' : '') + '</a>').join('') + '</div>';
  }
  /* rows: [{ label, value(text), href|go }] */
  function listHtml(rows, emptyMsg) {
    if (!rows.length) return '<p class="sub" style="margin:4px 0">' + esc(emptyMsg || 'Nothing yet.') + '</p>';
    return '<ul class="vbd-list">' + rows.map(r => '<li>' + (r.href || r.go ? '<a ' + target(r) + '>' : '') + '<span class="vbd-l">' + esc(r.label) + '</span><span class="vbd-r">' + esc(r.value) + '</span>' + (r.href || r.go ? '</a>' : '') + '</li>').join('') + '</ul>';
  }
  /* rows: [{ date, kind, title, amount, href|go }] newest first */
  function activityHtml(rows, emptyMsg) {
    if (!rows.length) return '<p class="sub" style="margin:4px 0">' + esc(emptyMsg || 'No activity yet.') + '</p>';
    return '<ul class="vbd-list">' + rows.map(r => '<li><a ' + target(r) + '><span class="vbd-l"><span class="vbd-sub">' + esc(r.date || '') + '</span><span class="badge">' + esc(r.kind) + '</span> ' + esc(r.title) + '</span><span class="vbd-r">' + esc(r.amount) + '</span></a></li>').join('') + '</ul>';
  }
  /* alerts: [{ text, action: { label, href|go } }] */
  function alertsHtml(alerts) {
    return alerts.map(a => '<div class="vbd-alert"><span>' + esc(a.text) + '</span>' + (a.action ? '<a class="btn small" ' + target(a.action) + '>' + esc(a.action.label) + '</a>' : '') + '</div>').join('');
  }
  const loadingHtml = () => '<div class="card"><p class="sub" style="margin:0">Loading your business dashboard…</p></div>';
  const errorHtml = (msg, retry) => '<div class="card"><p class="msg error" style="display:block;margin:0 0 10px">Could not load the dashboard' + (msg ? ' (' + esc(msg) + ')' : '') + '.</p><button class="btn small primary" onclick="' + esc(retry) + '">Retry</button></div>';

  const api = { PERIODS, periodRange, inRange, monthInRange, lastMonths, monthShort, sumIn, countIn, byMonth, top, profitPct, inr, inrShort, esc, initials,
    css, headerHtml, actionsHtml, periodHtml, tilesHtml, listHtml, activityHtml, alertsHtml, loadingHtml, errorHtml };
  root.VBD = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
