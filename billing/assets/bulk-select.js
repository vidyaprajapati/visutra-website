/* =====================================================================
   VISUTRA — Select rows + "Select all" + bulk buttons for any list
   ---------------------------------------------------------------------
   Adds a checkbox to every row that has an action button (Approve,
   Reject, Delete, Restore, Remove…), a "Select all" box, and buttons
   like "Approve selected (3)".

   A bulk button does NOT have its own logic: for every selected row it
   runs exactly what that row's own button runs (its onclick). So every
   rule the single button has — GST-filed locks, buyer approval for
   linked invoices, stock reversal, Recycle Bin — still applies.

   During a bulk run:
     • you confirm ONCE up front (the per-row "Are you sure?" is skipped),
     • a question that needs typing (e.g. a reason) is asked ONCE and the
       same answer is used for every selected row,
     • messages the rows would have popped up are collected and shown
       together at the end.

   Lists are configured in LISTS below by the id of their <tbody> / list
   container; anything not on this page is simply ignored. Lists keep
   working when they are redrawn (a MutationObserver re-adds the boxes).
   ===================================================================== */
(function (global) {
  'use strict';

  // which buttons count as which action (matched on the button's text)
  const ACTIONS = {
    approve: { re: /^[^a-z]*(approve|accept)\b/i, label: 'Approve', past: 'approved', style: 'primary' },
    reject:  { re: /^[^a-z]*reject\b/i, label: 'Reject', past: 'rejected', style: 'danger' },
    delete:  { re: /^[^a-z]*(delete|request deletion)\b/i, label: 'Delete', past: 'deleted', style: 'danger' },
    restore: { re: /^[^a-z]*restore\b/i, label: 'Restore', past: 'restored', style: 'primary' },
    remove:  { re: /^[^a-z]*remove\b/i, label: 'Remove', past: 'removed', style: 'danger' }
  };

  // id of the list container → what it holds and which bulk buttons it gets
  const LISTS = {
    // ---------- Seller (billing/app.html) ----------
    paymentConfirmTable:       { noun: 'payment', actions: ['approve', 'reject'] },
    paymentDeleteTable:        { noun: 'request', actions: ['approve', 'reject'] },
    invoiceDelFromBuyerTable:  { noun: 'request', actions: ['approve', 'reject'] },
    invoicesTable:             { noun: 'invoice', actions: ['delete', 'approve', 'reject'] },
    customersTable:            { noun: 'customer', actions: ['delete'] },
    suppliersTable:            { noun: 'supplier', actions: ['delete'] },
    productsTable:             { noun: 'product', actions: ['delete'] },
    purchaseProductsTable:     { noun: 'purchase product', actions: ['delete'] },
    skuMappingsTable:          { noun: 'SKU mapping', actions: ['delete'] },
    purchasesTable:            { noun: 'purchase', actions: ['delete'] },
    receiptsEntryTable:        { noun: 'receipt', actions: ['delete'] },
    paymentsEntryTable:        { noun: 'payment', actions: ['delete'] },
    trashInvoicesTable:        { noun: 'invoice', actions: ['restore'] },
    trashPaymentsTable:        { noun: 'payment', actions: ['restore'] },
    trashPurchasesTable:       { noun: 'purchase', actions: ['restore'] },
    // ---------- Buyer ----------
    orderConfirmTable:         { noun: 'order', actions: ['approve', 'reject'] },
    deleteRequestsTable:       { noun: 'request', actions: ['approve', 'reject'] },
    payDeleteRequestsTable:    { noun: 'request', actions: ['approve', 'reject'] },
    mappingsTable:             { noun: 'SKU mapping', actions: ['delete'] },
    packagingTable:            { noun: 'packaging item', actions: ['delete'] },
    packagingSizesTable:       { noun: 'packaging size', actions: ['delete'] },
    labelSizesTable:           { noun: 'label size', actions: ['delete'] },
    offPlatformTable:          { noun: 'seller', actions: ['delete'] },
    sellersTable:              { noun: 'seller', actions: ['remove'] },
    paymentsTable:             { noun: 'payment', actions: ['delete'] },
    registerTable:             { noun: 'purchase', actions: ['delete'] },
    // ---------- Both sides ----------
    exBody:                    { noun: 'expense', actions: ['delete'] },
    cList:                     { noun: 'product', actions: ['delete'], item: '.os-item' },
    // ---------- Admin ----------
    apList:                    { noun: 'account', actions: ['approve', 'reject'], item: '.ap-card' }
  };

  const MIN_ROWS = 2;   // the bar appears once a list has at least this many actionable rows

  /* ---------- styles (self-contained) ---------- */
  function addStyles() {
    if (document.getElementById('vtb-style')) return;
    const st = document.createElement('style');
    st.id = 'vtb-style';
    st.textContent = `
.vtb-bar{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin:0 0 10px;padding:8px 12px;border:1.5px dashed var(--thread,#E4D8BD);border-radius:10px;background:var(--head-bg,#FBF7F0);font-size:13px}
.vtb-bar[hidden]{display:none}
.vtb-bar .vtb-all{display:inline-flex;align-items:center;gap:7px;font-weight:600;cursor:pointer;user-select:none;margin:0;text-transform:none;letter-spacing:0;font-family:inherit;font-size:13px;color:inherit}
.vtb-bar .vtb-count{color:var(--muted,#6F665A);margin-right:auto}
.vtb-bar .vtb-msg{flex-basis:100%;font-size:12.5px;color:var(--muted,#6F665A)}
.vtb-bar .vtb-msg.ok{color:var(--ok,#1E7A46)}
.vtb-bar .vtb-msg.err{color:var(--bad,#B42318)}
.vtb-bar button[disabled]{opacity:.45;cursor:not-allowed}
.vtb-cell{display:inline-flex;vertical-align:middle;margin-right:9px}
input.vtb-box,input.vtb-allbox{width:17px!important;height:17px!important;min-width:0!important;margin:0;cursor:pointer;accent-color:var(--paprika,#C1440E)}
.vtb-sel{background:#FFF4E5!important}
.vtb-cardbox{display:flex;align-items:flex-start;padding:2px 10px 0 0}
`;
    document.head.appendChild(st);
  }

  /* ---------- helpers ---------- */
  const txt = el => (el.textContent || '').replace(/\s+/g, ' ').trim();
  const visible = el => !el.hidden && el.style.display !== 'none' && !el.closest('[hidden]') &&
    !(el.closest('tr') && el.closest('tr').style.display === 'none');
  function actionButtons(item, cfg) {
    const out = {};
    item.querySelectorAll('button').forEach(b => {
      if (b.disabled || b.classList.contains('vtb-btn') || !b.getAttribute('onclick')) return;
      const t = txt(b);
      for (const a of cfg.actions) if (!out[a] && ACTIONS[a].re.test(t)) { out[a] = b; break; }
    });
    return out;
  }
  // run a button's onclick code the same way the browser would, but get its promise back
  function runOnclick(code) {
    let fn;
    try { fn = new Function('return (' + code + ');'); }
    catch (e) { fn = new Function(code); }   // statements like "a=1;render()"
    return fn.call(global);
  }

  /* ---------- one list ---------- */
  function attach(container, cfg) {
    if (container.__vtb) return container.__vtb;
    addStyles();
    const isTable = container.tagName === 'TBODY' || container.tagName === 'TABLE';
    const itemSel = cfg.item || (isTable ? 'tr' : ':scope > *');
    const table = isTable ? container.closest('table') : null;
    const anchor = table ? (table.closest('.vt-table-wrap, .table-wrap, [style*="overflow"]') || table) : container;

    const bar = document.createElement('div');
    bar.className = 'vtb-bar';
    bar.hidden = true;
    bar.innerHTML = `<label class="vtb-all"><input type="checkbox" class="vtb-allbox"> Select all</label>
      <span class="vtb-count">0 selected</span>` +
      cfg.actions.map(a => `<button type="button" class="btn small ${ACTIONS[a].style} vtb-btn" data-vtb="${a}" disabled>${ACTIONS[a].label} selected</button>`).join('') +
      `<button type="button" class="btn small vtb-clear" disabled>Clear</button><div class="vtb-msg"></div>`;
    anchor.parentNode.insertBefore(bar, anchor);

    const S = { container, cfg, bar, busy: false, selected: new Set() };
    container.__vtb = S;
    const items = () => Array.from(container.querySelectorAll(itemSel)).filter(el => el.parentNode && (isTable ? el.parentNode === container || el.closest('tbody') === container : true));
    // the row / card a checkbox belongs to (direct child of the container, or the configured item)
    const itemOf = el => { if (cfg.item) return el.closest(cfg.item); let x = el; while (x && x.parentNode !== container) x = x.parentNode; return x; };
    const keyOf = (item, btns) => { const b = btns[cfg.actions.find(a => btns[a])]; return b ? b.getAttribute('onclick') : null; };

    /* The checkbox goes INSIDE the first cell of each row (and of the header row) — never as an
       extra column — so "Sort by", the Excel export and anything else that counts columns by
       position keeps working exactly as before. */
    function decorate() {
      if (S.busy) return;
      let actionable = 0;
      if (table && table.tHead && table.tHead.rows[0] && table.tHead.rows[0].cells[0] && !table.tHead.querySelector('.vtb-head')) {
        const span = document.createElement('span'); span.className = 'vtb-cell vtb-head';
        span.innerHTML = '<input type="checkbox" class="vtb-allbox" title="Select all">';
        const th = table.tHead.rows[0].cells[0];
        th.insertBefore(span, th.firstChild);
      }
      const live = new Set();
      items().forEach(item => {
        const had = item.querySelector('input.vtb-box');
        if (had) { live.add(had.dataset.key); actionable++; return; }
        const btns = actionButtons(item, cfg), key = keyOf(item, btns);
        if (!key) return;
        const span = document.createElement(isTable ? 'span' : 'label');
        span.className = isTable ? 'vtb-cell' : 'vtb-cardbox';
        span.innerHTML = '<input type="checkbox" class="vtb-box" title="Select">';
        if (isTable) { const td = item.cells[0]; if (!td) return; td.insertBefore(span, td.firstChild); }
        else item.insertBefore(span, item.firstChild);
        const box = span.querySelector('input');
        box.dataset.key = key;
        box.checked = S.selected.has(key);
        item.classList.toggle('vtb-sel', box.checked);
        live.add(key); actionable++;
      });
      // forget selections whose rows are gone
      S.selected.forEach(k => { if (!live.has(k)) S.selected.delete(k); });
      bar.hidden = actionable < MIN_ROWS;
      const hide = actionable < MIN_ROWS;
      (table || container).querySelectorAll('.vtb-cell, .vtb-cardbox').forEach(c => { c.style.display = hide ? 'none' : ''; });
      refresh();
    }

    function boxes(onlyVisible) {
      return Array.from(container.querySelectorAll('input.vtb-box')).filter(b => !onlyVisible || visible(itemOf(b) || b));
    }
    function refresh() {
      const all = boxes(true), n = S.selected.size;
      const allOn = all.length > 0 && all.every(b => S.selected.has(b.dataset.key));
      document.querySelectorAll('input.vtb-allbox').forEach(cb => {
        if (cb.closest('.vtb-bar') === bar || (table && table.contains(cb))) { cb.checked = allOn; cb.indeterminate = n > 0 && !allOn; cb.disabled = S.busy; }
      });
      bar.querySelector('.vtb-count').textContent = n ? `${n} selected` : 'None selected';
      cfg.actions.forEach(a => {
        const b = bar.querySelector(`[data-vtb="${a}"]`);
        const k = rowsFor(a).length;
        b.textContent = `${ACTIONS[a].label} selected${k ? ` (${k})` : ''}`;
        b.disabled = S.busy || !k;
      });
      bar.querySelector('.vtb-clear').disabled = S.busy || !n;
    }
    // selected rows that have this action's button right now
    function rowsFor(a) {
      const out = [];
      boxes(false).forEach(box => {
        if (!S.selected.has(box.dataset.key)) return;
        const item = itemOf(box);
        const b = item && actionButtons(item, cfg)[a];
        if (b) out.push({ code: b.getAttribute('onclick'), item });
      });
      return out;
    }
    function selectAll(on) {
      boxes(true).forEach(b => { if (on) S.selected.add(b.dataset.key); else S.selected.delete(b.dataset.key); b.checked = on; itemOf(b).classList.toggle('vtb-sel', on); });
      refresh();
    }
    function msg(text, kind) { const m = bar.querySelector('.vtb-msg'); m.textContent = text || ''; m.className = 'vtb-msg' + (kind ? ' ' + kind : ''); }

    async function run(a) {
      const rows = rowsFor(a); if (!rows.length || S.busy) return;
      const A = ACTIONS[a], n = rows.length, noun = cfg.noun + (n === 1 ? '' : 's');
      const realConfirm = global.confirm, realAlert = global.alert, realPrompt = global.prompt;
      if (!realConfirm.call(global, `${A.label} ${n} selected ${noun}?\n\nEach one is done exactly as if you pressed "${A.label}" on it, one after another. You won't be asked again for each one.`)) return;
      S.busy = true; refresh(); msg(`Working… 0 of ${n}`);
      const notes = [], errors = [];
      let promptAnswer, asked = false, stopped = false;
      global.confirm = () => true;
      global.alert = m => { notes.push(String(m)); };
      global.prompt = (q, d) => {
        if (!asked) { asked = true; promptAnswer = realPrompt.call(global, `${q}\n\n(This answer is used for all ${n} selected.)`, d); }
        if (promptAnswer === null) stopped = true;
        return promptAnswer;
      };
      let done = 0;
      try {
        for (const r of rows) {
          if (stopped) break;
          try { await runOnclick(r.code); done++; }
          catch (e) { errors.push(e && e.message ? e.message : String(e)); }
          msg(`Working… ${done + errors.length} of ${n}`);
        }
      } finally {
        global.confirm = realConfirm; global.alert = realAlert; global.prompt = realPrompt;
        S.busy = false; S.selected.clear();
        boxes(false).forEach(x => { x.checked = false; const it = itemOf(x); if (it) it.classList.remove('vtb-sel'); });
      }
      decorate();
      const uniq = Array.from(new Set(notes.concat(errors)));
      const head = stopped ? `Stopped — ${done} of ${n} ${A.past}.` : `${done} of ${n} ${A.past}.`;
      msg(head + (uniq.length ? ` ${uniq.length} message(s) below.` : ''), errors.length || stopped ? 'err' : 'ok');
      if (uniq.length) realAlert.call(global, head + '\n\n' + uniq.slice(0, 15).map(t => '• ' + t).join('\n') + (uniq.length > 15 ? `\n…and ${uniq.length - 15} more` : ''));
      setTimeout(() => { if (!S.busy) msg(''); }, 9000);
    }

    // events
    bar.addEventListener('change', e => { if (e.target.classList.contains('vtb-allbox')) selectAll(e.target.checked); });
    bar.addEventListener('click', e => {
      const b = e.target.closest('button'); if (!b || b.disabled) return;
      if (b.classList.contains('vtb-clear')) { S.selected.clear(); boxes(false).forEach(x => { x.checked = false; itemOf(x).classList.remove('vtb-sel'); }); refresh(); }
      else if (b.dataset.vtb) run(b.dataset.vtb);
    });
    (table || container).addEventListener('change', e => {
      const t = e.target;
      if (t.classList.contains('vtb-allbox')) return selectAll(t.checked);
      if (!t.classList.contains('vtb-box')) return;
      if (t.checked) S.selected.add(t.dataset.key); else S.selected.delete(t.dataset.key);
      itemOf(t).classList.toggle('vtb-sel', t.checked);
      refresh();
    });
    new MutationObserver(() => decorate()).observe(container, { childList: true });
    decorate();
    return S;
  }

  function init(root) {
    Object.keys(LISTS).forEach(id => {
      const el = (root || document).getElementById ? (root || document).getElementById(id) : document.getElementById(id);
      if (el) attach(el, LISTS[id]);
    });
  }
  global.VTBulk = { attach, init, LISTS, ACTIONS };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => init()); else init();
})(window);
