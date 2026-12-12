// VISUTRA — shared account/profile dropdown menu, plus site-wide navigation.
// Used on the billing dashboard, account settings page, buyer/seller pages,
// and (via auth-guard.js) on every free tool page, so the navigation
// experience is consistent everywhere it's called from a single place.
//
// opts:
//   showBillingLink (bool) — show a "My Billing Account" link
//   basePath (string)      — relative path prefix to the billing/ folder
//                             ('' when already inside billing/, '../' when
//                             inside billing/buyer/ or billing/seller/,
//                             '../billing/' when called from a tools/ page)
/* 🔔 Approvals bar — shown at the top of every Billing / Buyer page when
   someone is waiting for YOU: a seller asking to delete an invoice or a
   payment, a buyer asking you to confirm or delete a payment. */
async function vtLoadApprovalBar(user, base) {
  if (typeof db === 'undefined' || !user) return;
  const q = async (col, field, extra) => {
    try {
      const snap = await db.collection(col).where(field, '==', user.uid).where('status', '==', 'PENDING').get();
      return snap.docs.map(d => d.data()).filter(extra || (() => true));
    } catch (e) { return []; }
  };
  const fromSeller = r => (r.requestedBy || 'seller') === 'seller', fromBuyer = r => r.requestedBy === 'buyer';
  const [invDelForBuyer, invDelForSeller, payDelForBuyer, payConfirm, payDelForSeller, notes] = await Promise.all([
    q('invoiceDeleteRequests', 'buyerUid', fromSeller),
    q('invoiceDeleteRequests', 'sellerUid', fromBuyer),
    q('paymentDeleteRequests', 'buyerUid', fromSeller),
    q('paymentConfirmations', 'sellerUid'),
    q('paymentDeleteRequests', 'sellerUid', fromBuyer),
    db.collection('users').doc(user.uid).collection('notifications').where('read', '==', false).get()
      .then(s => s.docs.map(d => ({ id: d.id, ...d.data() }))).catch(() => [])
  ]);
  // label orders from an earlier day that were never sent (Label-Based Auto Order)
  let oldDrafts = [];
  try {
    const d = new Date(), today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const ds = await db.collection('users').doc(user.uid).collection('labelOrderDrafts').get();
    oldDrafts = ds.docs.map(x => x.data()).filter(x => x.date && x.date < today);
  } catch (e) {}
  // admins: new sign-ups waiting for approval (0 for everyone else)
  let pendingSignups = 0;
  try { const r = await firebase.supabase().rpc('vt_pending_signups'); pendingSignups = (r && !r.error && r.data) || 0; } catch (e) {}
  const parts = [], buyerCount = invDelForBuyer.length + payDelForBuyer.length, sellerCount = invDelForSeller.length + payConfirm.length + payDelForSeller.length;
  if (pendingSignups) parts.push(`${pendingSignups} new sign-up(s) waiting for approval`);
  if (oldDrafts.length) parts.push(`${oldDrafts.length} label order(s) not sent yet (from ${[...new Set(oldDrafts.map(x => x.date))].sort().join(', ')})`);
  if (invDelForBuyer.length) parts.push(`${invDelForBuyer.length} invoice deletion request(s) from sellers`);
  if (payDelForBuyer.length) parts.push(`${payDelForBuyer.length} payment deletion request(s) from sellers`);
  if (invDelForSeller.length) parts.push(`${invDelForSeller.length} invoice deletion request(s) from buyers`);
  if (payConfirm.length) parts.push(`${payConfirm.length} payment(s) from buyers to confirm`);
  if (payDelForSeller.length) parts.push(`${payDelForSeller.length} payment deletion request(s) from buyers`);
  notes.sort((a, b) => String(b.createdAt && b.createdAt.toMillis ? b.createdAt.toMillis() : '').localeCompare(String(a.createdAt && a.createdAt.toMillis ? a.createdAt.toMillis() : '')));
  let bar = document.getElementById('vtApprovalBar');
  if (!parts.length && !notes.length) { if (bar) bar.remove(); return; }
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'vtApprovalBar';
    bar.style.cssText = 'background:#FFF4E5;border-bottom:1.5px solid #F2B266;color:#7A3E00;padding:9px 18px;font-size:14px;position:relative;z-index:35';
    const top = document.querySelector('.topbar');
    if (top && top.parentNode) top.parentNode.insertBefore(bar, top.nextSibling); else document.body.prepend(bar);
  }
  const esc = t => String(t == null ? '' : t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const links = vtApprovalLinks(vtCurrentSide(), { pendingSignups, drafts: oldDrafts.length, buyerCount, sellerCount }, base);
  bar.innerHTML =
    (parts.length ? `<div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap"><b>🔔 Waiting for your approval:</b> <span>${parts.join(' · ')}</span> ${links.join(' ')}</div>` : '') +
    notes.slice(0, 6).map(n => `<div class="vt-note" style="display:flex;gap:10px;align-items:center;margin-top:${parts.length ? 6 : 0}px"><span>${esc(n.text)}</span>
      <button class="btn small" data-note="${esc(n.id)}" onclick="vtDismissNote(this)">Dismiss</button></div>`).join('') +
    (notes.length > 1 ? `<div style="margin-top:6px"><button class="btn small" onclick="vtDismissAllNotes()">Dismiss all ${notes.length}</button></div>` : '');
  window.__vtBarArgs = [user, base];
}
/* Buttons for the approval bar. Inside the Buyer section nothing leads into the Seller section
   (and the other way round): the other side's waiting items are only MENTIONED, and the
   Buyer / Seller pills at the top are the one deliberate way to switch. Neutral pages
   (account, portal, free tools) get every button. */
function vtApprovalLinks(side, c, base) {
  const btn = (href, text) => `<a class="btn small primary" href="${base}${href}">${text}</a>`;
  const note = text => `<span style="font-size:12.5px;opacity:.85">${text}</span>`;
  const out = [];
  if (c.pendingSignups) out.push(btn('admin-approvals.html', 'Review sign-ups'));
  const buyerItems = (c.drafts || 0) + (c.buyerCount || 0);
  if (side !== 'seller') {
    if (c.drafts) out.push(btn('buyer/label-order.html', 'Send label order'));
    if (c.buyerCount) out.push(btn('buyer/dashboard.html', 'Review as buyer'));
  } else if (buyerItems) out.push(note('(' + buyerItems + ' on your Buyer side — switch with the Buyer button at the top)'));
  if (side !== 'buyer') { if (c.sellerCount) out.push(btn('app.html#customer-dashboard', 'Review as seller')); }
  else if (c.sellerCount) out.push(note('(' + c.sellerCount + ' on your Seller side — switch with the Seller button at the top)'));
  return out;
}
async function vtDismissNote(btn) {
  const user = (window.__vtBarArgs || [])[0];
  if (!user) return;
  try { await db.collection('users').doc(user.uid).collection('notifications').doc(btn.dataset.note).update({ read: true }); } catch (e) {}
  vtLoadApprovalBar.apply(null, window.__vtBarArgs);
}
async function vtDismissAllNotes() {
  const user = (window.__vtBarArgs || [])[0];
  if (!user) return;
  try {
    const snap = await db.collection('users').doc(user.uid).collection('notifications').where('read', '==', false).get();
    const batch = db.batch(); snap.docs.forEach(d => batch.update(d.ref, { read: true })); await batch.commit();
  } catch (e) {}
  vtLoadApprovalBar.apply(null, window.__vtBarArgs);
}
function mountUserMenu(mountId, user, opts) {
  opts = opts || {};
  const base = opts.basePath || '';
  setTimeout(() => { vtLoadApprovalBar(user, base); }, 0);
  const siteRoot = base + '../'; // site root relative to wherever this page lives
  const mount = document.getElementById(mountId);
  if (!mount) return;

  const label = user.displayName || user.email || 'Account';
  const initial = (label[0] || '?').toUpperCase();

  const itemStyle = 'display:block;padding:10px 14px;font-size:13px;color:#1F1B16;text-decoration:none;white-space:nowrap';
  const dropdownStyle = 'display:none;position:absolute;left:0;top:calc(100% + 6px);background:#fff;color:#1F1B16;border:1px solid #E4D8BD;border-radius:10px;min-width:210px;box-shadow:0 8px 24px rgba(0,0,0,0.15);z-index:10000;overflow:hidden';
  const pillBtnStyle = 'background:transparent;border:1px solid currentColor;border-radius:20px;color:inherit;cursor:pointer;font-size:12px;padding:6px 12px;font-family:inherit';
  // A crisp inline house outline, sized to sit centered in the 32x32 button —
  // replaces the old Unicode "⌂" glyph, which rendered at an inconsistent
  // size/weight depending on the visitor's OS font and looked out of place
  // next to the pill buttons beside it.
  const homeIconSvg = '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 11.5 12 4l9 7.5"/><path d="M5.5 9.5V20h13V9.5"/><path d="M9.5 20v-6h5v6"/></svg>';

  // Highlights whichever of Buyer/Seller matches the page currently open, so
  // it's clear at a glance which "side" of the account you're looking at —
  // every billing/buyer/*.html page is Buyer, everything else under
  // billing/ (app.html, seller/*.html, account.html, portal.html) is Seller,
  // since none of those pages are usable without seller/business-side data
  // even when a buyer relationship is also involved.
  const isBuyerPage = vtCurrentSide() === 'buyer';
  // Section separation: inside the Buyer section nothing links into the
  // Seller section and vice versa — the Buyer / Seller pills below are the
  // one deliberate way to switch. Neutral pages (account, portal, free tools)
  // show both.
  const side = vtCurrentSide();
  const activePillStyle = `${pillBtnStyle};background:var(--ink,#1F1B16);color:#fff;border-color:var(--ink,#1F1B16)`;

  mount.innerHTML = `
    <div style="display:flex;align-items:center;gap:8px;font-family:system-ui,sans-serif">
      <a href="${siteRoot}index.html" title="Home" style="display:flex;align-items:center;justify-content:center;width:32px;height:32px;border-radius:8px;color:inherit;text-decoration:none">${homeIconSvg}</a>

      <a href="${base}buyer/dashboard.html" class="topbar-role-link" style="${isBuyerPage ? activePillStyle : pillBtnStyle};text-decoration:none;display:inline-block">Buyer</a>
      <a href="${base}app.html" class="topbar-role-link" style="${isBuyerPage ? pillBtnStyle : activePillStyle};text-decoration:none;display:inline-block">Seller</a>

      <div style="position:relative;display:inline-block">
        <button id="vtUserMenuBtn" style="display:flex;align-items:center;gap:8px;background:transparent;border:none;color:inherit;cursor:pointer;font-size:13px;padding:4px 8px;border-radius:8px;font-family:inherit">
          <span style="width:26px;height:26px;border-radius:50%;background:#C1440E;color:#fff;display:flex;align-items:center;justify-content:center;font-weight:700;font-size:12px;flex:none">${initial}</span>
          <span>${escapeHtmlUM(label)}</span>
          <span style="font-size:10px">&#9662;</span>
        </button>
        <div id="vtUserMenuDropdown" style="${dropdownStyle};left:auto;right:0">
          <div style="padding:10px 14px;font-size:11.5px;color:#6B6255;border-bottom:1px solid #E4D8BD;word-break:break-all">${escapeHtmlUM(user.email || '')}</div>
          ${side === 'buyer' ? `<a href="${base}buyer/profile.html" style="${itemStyle}">Business Profile</a>` : side === 'seller' ? `<a href="${base}app.html#profile" style="${itemStyle}">Business Profile</a>` : ''}
          <a href="${base}account.html" style="${itemStyle}">Login &amp; Password (My Account)</a>
          ${opts.showBillingLink && side === 'seller' ? `<a href="${base}app.html" style="${itemStyle}">My Billing Account</a>` : ''}
          ${side === 'buyer' ? `<a href="${base}buyer/dashboard.html" style="${itemStyle}">Buyer Dashboard</a>` : ''}
          <a href="${base}portal.html" style="${itemStyle}">Business Portal (Buyer/Seller)</a>
          <a href="#" id="vtLogoutLinkUM" style="${itemStyle};color:#9E3608;border-top:1px solid #E4D8BD">Log out</a>
        </div>
      </div>
    </div>
  `;

  wireDropdown('vtUserMenuBtn', 'vtUserMenuDropdown');
  document.addEventListener('click', closeAllVtDropdowns);

  document.getElementById('vtLogoutLinkUM').addEventListener('click', function (e) {
    e.preventDefault();
    firebase.auth().signOut().then(function () { window.location.href = base + 'login.html'; });
  });

  mountSiteDrawer(mount, base, siteRoot);
  vtMountBuyerMainMenu(mount, base);
  vtMountToolsBar(mount, siteRoot);
}

// The Buyer domain's own pages (its equivalent of the Seller side's big
// app.html sidebar). One list, used by every buyer/*.html page, so adding or
// renaming a section only needs to happen here. Dashboard is the Buyer
// landing page (what the topbar "Buyer" link opens directly, now that it's
// no longer a dropdown). Stock and GSTR-1 are native buyer/*.html pages —
// they read the same underlying products/purchases data as the Seller side
// (it's the same business account's one inventory), but render inside the
// Buyer's own topbar/sidebar rather than opening the Seller app screen.
const VT_BUYER_NAV = [
  { view: 'dashboard', href: 'buyer/dashboard.html', label: 'Dashboard' },
  { view: 'my-sellers', href: 'buyer/my-sellers.html', label: 'My Sellers' },
  { view: 'place-order', href: 'buyer/place-order.html', label: 'Place Order' },
  { view: 'order-sheet', href: 'order-sheet.html?side=buyer', label: 'Order Sheet (PDF with photos)' },
  { view: 'label-order', href: 'buyer/label-order.html', label: 'Label-Based Auto Order' },
  { view: 'buyer-sku-master', href: 'buyer/buyer-sku-master.html', label: 'Buyer SKU Master' },
  { view: 'my-orders', href: 'buyer/my-orders.html', label: 'My Orders' },
  { view: 'purchase-entry', href: 'buyer/purchase-entry.html', label: 'Purchase Entry' },
  { view: 'payment-entry', href: 'buyer/payment-entry.html', label: 'Payment Entry' },
  { view: 'buyer-stock', href: 'buyer/stock.html', label: 'Stock' },
  { view: 'expenses', href: 'expenses.html?side=buyer', label: 'Business Expenses' },
  { view: 'buyer-gstr1', href: 'buyer/purchases-gstr.html', label: 'GST &amp; ITC' },
  { view: 'price-setup', href: 'price-setup.html?side=buyer', label: 'Marketplace Price Setup' },
  { section: 'Profile' },
  { view: 'buyer-profile', href: 'buyer/profile.html', label: 'Business Profile' }
];
// Renders the persistent left sidebar for a buyer page — the same always-
// visible-on-the-left treatment the Seller side's app.html sidebar uses,
// instead of requiring the "Buyer ▾" topbar dropdown to move between
// sections while already inside the buyer area. Call after mountUserMenu()
// with the current page's view id (matching VT_BUYER_NAV) and the same
// basePath passed to mountUserMenu.
/* ---------------- Seller left menu, for Seller pages OUTSIDE the Billing app ----------------
   Same items, order and headings as the menu inside billing/app.html (a test checks they stay
   identical). Sections of the Billing app open with app.html#<section>. */
const VT_SELLER_NAV = [
  { key: 'dashboard', href: 'app.html#dashboard', label: 'Dashboard' },
  { key: 'order-receive', href: 'seller/order-receive.html', label: 'Order Receive' },
  { divider: true },
  { section: 'GST Billing' },
  { key: 'customers', href: 'app.html#customers', label: 'Customers' },
  { key: 'new-invoice', href: 'app.html#new-invoice', label: 'New Invoice' },
  { key: 'invoices', href: 'app.html#invoices', label: 'Invoice History' },
  { key: 'receipt-entry', href: 'app.html#receipt-entry', label: 'Receipt Entry' },
  { key: 'customer-dashboard', href: 'app.html#customer-dashboard', label: 'Customer Dashboard' },
  { section: 'Purchase Entry' },
  { key: 'suppliers', href: 'app.html#suppliers', label: 'Suppliers' },
  { key: 'purchases', href: 'app.html#purchases', label: 'Purchases' },
  { key: 'payment-entry', href: 'app.html#payment-entry', label: 'Payment Entry' },
  { key: 'supplier-dashboard', href: 'app.html#supplier-dashboard', label: 'Supplier Dashboard' },
  { section: 'Stock' },
  { key: 'stock', href: 'app.html#stock', label: 'Stock Management' },
  { key: 'products', href: 'app.html#products', label: 'Products' },
  { key: 'purchase-products', href: 'app.html#purchase-products', label: 'Purchase Products' },
  { key: 'order-sheet', href: 'order-sheet.html?side=seller', label: 'Order Sheet (PDF with photos)' },
  { section: 'Profit' },
  { key: 'profit', href: 'app.html#profit', label: 'Profit &amp; Graphs' },
  { key: 'expenses', href: 'expenses.html?side=seller', label: 'Business Expenses' },
  { key: 'price-setup', href: 'price-setup.html?side=seller', label: 'Marketplace Price Setup' },
  { section: 'GST Filing' },
  { key: 'gstr1', href: 'app.html#gstr1', label: 'GSTR-1 Filing (Sales &amp; Purchases)' },
  { key: 'gstr9', href: 'gstr9.html', label: 'Annual Return (GSTR-9)' },
  { section: 'Profile' },
  { key: 'profile', href: 'app.html#profile', label: 'Business Profile' },
  { key: 'trash', href: 'app.html#trash', label: 'Recycle Bin' }
];
// basePath = path from the current page to the billing/ folder ('' or '../')
function renderSellerSidebar(activeKey, basePath, mountEl) {
  const mount = mountEl || document.getElementById('sellerSidebarMount');
  if (!mount) return;
  const base = basePath || '';
  mount.innerHTML = VT_SELLER_NAV.map(function (item) {
    if (item.divider) return '<div class="sidebar-divider"></div>';
    if (item.section) return '<div class="sidebar-section-label">' + item.section + '</div>';
    return '<a href="' + base + item.href + '" class="nav-link' + (item.key === activeKey ? ' active' : '') + '">' + item.label + '</a>';
  }).join('');
}

/* A page that opens OUTSIDE the Billing app (Order Sheet, Expenses, Order Receive…) asks for the
   left menu with  <body data-side-menu="seller|buyer|auto" data-side-active="<key>" data-side-base="../">.
   "auto" = Buyer menu for ?side=buyer, else Seller. The menu goes into the page's .shell (made a
   normal two-column layout), so every section stays one click away. */
function vtAutoSideMenu() {
  const body = document.body;
  const want = body && body.getAttribute('data-side-menu');
  if (!want) return;
  const side = want === 'auto' ? (new URLSearchParams(location.search).get('side') === 'buyer' ? 'buyer' : 'seller') : want;
  const base = body.getAttribute('data-side-base') || '';
  const active = body.getAttribute('data-side-active') || '';
  const shell = document.querySelector('.shell');
  if (!shell) return;
  shell.style.display = ''; shell.style.maxWidth = ''; shell.style.margin = '';   // two columns again
  let sb = shell.querySelector(':scope > .sidebar');
  if (!sb) { sb = document.createElement('div'); sb.className = 'sidebar'; shell.insertBefore(sb, shell.firstChild); }
  if (side === 'buyer') { sb.id = 'buyerSidebarMount'; renderBuyerSidebar(active, base); }
  else { sb.id = 'sellerSidebarMount'; renderSellerSidebar(active, base, sb); }
}
if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', vtAutoSideMenu); else vtAutoSideMenu();
}

function renderBuyerSidebar(activeView, basePath) {
  const mount = document.getElementById('buyerSidebarMount');
  if (!mount) return;
  const base = basePath || '';
  mount.innerHTML = VT_BUYER_NAV.map(function (item) {
    if (item.section) return '<div class="sidebar-section-label">' + item.section + '</div>';
    const active = item.view === activeView ? ' active' : '';
    return '<a href="' + base + item.href + '" class="nav-link' + active + '">' + item.label + '</a>';
  }).join('');

  // Safety net: previously, an order accepted through the normal Place Order
  // flow only turned into a Purchase Entry + stock-in if the buyer happened
  // to open My Orders (the only page that ran the sweep below). Every
  // buyer/*.html page calls renderBuyerSidebar(), so hooking it in here means
  // it catches up no matter which buyer page you land on after an
  // acceptance — Dashboard, Stock, wherever — not just My Orders.
  if (typeof auth !== 'undefined' && auth && auth.currentUser) {
    runBuyerStockSweepOnce(auth.currentUser.uid);
    vtAutoCombineOrdersOnce(auth.currentUser.uid, base);
  }
}

/* ONE pending order per seller, without anyone having to remember: whenever a buyer page opens, any
   extra still-pending orders to the same seller are folded into the oldest one (so the seller makes ONE
   invoice for them). Runs once per page load; harmless when there is nothing to combine. */
let _vtCombineRan = false;
function vtAutoCombineOrdersOnce(uid, base) {
  if (_vtCombineRan) return;
  _vtCombineRan = true;
  const run = function () {
    if (typeof vtMergeExistingPendingOrders !== 'function') return;
    vtMergeExistingPendingOrders(uid).catch(function (e) { console.warn('Combining pending orders failed:', e); });
  };
  if (typeof vtMergeExistingPendingOrders === 'function') { run(); return; }
  const sc = document.createElement('script');
  sc.src = (base || '') + 'assets/order-merge.js';
  sc.onload = run;
  document.head.appendChild(sc);
}

/* ---------------- Site-wide buyer stock sweep ----------------
   IMPORTANT: buyer-side stock is intentionally its OWN number, separate
   from the seller/Billing side's Products.stock — see BUYER-STOCK-REDESIGN.md
   for why. This sweep never reads or writes users/{uid}/products or
   users/{uid}/stockMovements (the seller/Billing inventory) — only
   users/{uid}/buyerSkuMappings (each doc IS a Buyer SKU Master product,
   with its own stock/reorderLevel fields) and users/{uid}/buyerStockMovements
   (a buyer-only movement log).

   Ported from my-orders.html's onload sweep + ensureBuyerPurchaseForOrder
   (that page still has its own copy, which still runs too — this is a
   second safety net, not a replacement, so nothing there needs to change).
   Finds ACCEPTED orders with no buyerPurchaseId yet and, for each one,
   creates the matching Purchase Entry (for GSTR/accounting — unaffected by
   this redesign) and, for any item that matches an ACTIVE Buyer SKU Master
   mapping for that seller, bumps that mapping's own stock. Items with no
   matching mapping are left alone and flagged — map them in Buyer SKU
   Master first, then stock will track from then on. Runs at most once per
   page load (see the _vtStockSweepRan guard). */
let _vtStockSweepRan = false;
function runBuyerStockSweepOnce(uid) {
  if (_vtStockSweepRan) return;
  _vtStockSweepRan = true;
  vtBuyerStockSweep(uid).catch(function (err) {
    console.error('Buyer stock sweep failed:', err);
  });
}

async function vtBuyerStockSweep(uid) {
  const [ordersSnap, mapSnap] = await Promise.all([
    db.collection('marketplaceOrders').where('buyerUid', '==', uid).where('status', '==', 'ACCEPTED').get(),
    db.collection('users').doc(uid).collection('buyerSkuMappings').where('status', '==', 'ACTIVE').get()
  ]);
  const skuMappings = mapSnap.docs.map(function (d) { return Object.assign({ id: d.id }, d.data()); });
  const pending = ordersSnap.docs
    .map(function (d) { return Object.assign({ id: d.id }, d.data()); })
    .filter(function (o) { return !o.buyerPurchaseId; });
  if (!pending.length) return;

  const flagged = [];
  for (const order of pending) {
    try {
      const { unmappedNames } = await vtEnsureBuyerPurchaseForOrder(uid, order, skuMappings);
      if (unmappedNames.length) flagged.push({ order, unmappedNames });
    } catch (err) {
      console.error('Buyer stock sweep: could not process order', order.id, err);
    }
  }
  if (flagged.length) vtShowUnmappedStockBanner(flagged);
}

// Finds the Buyer SKU Master mapping for this exact seller + their product —
// this is the ONLY thing that decides whether an order item's stock is
// trackable, replacing the old "match by product name" logic entirely.
function vtFindSkuMapping(skuMappings, sellerUid, sellerProductId) {
  return skuMappings.find(function (m) { return m.sellerId === sellerUid && m.productId === sellerProductId; }) || null;
}

/* The seller's INVOICE date for an order — used for the buyer's purchase,
   stock movement and GST/ITC (not the date it was accepted or confirmed).
   Older orders don't carry it: it's read from the invoice the seller shared. */
async function vtInvoiceDateForOrder(order) {
  if (order.invoiceDate) return String(order.invoiceDate).slice(0, 10);
  if (order.invoiceId) {
    try { const s = await db.collection('public_invoices').doc(order.invoiceId).get(); if (s.exists && s.data().date) return String(s.data().date).slice(0, 10); } catch (e) {}
  }
  return order.acceptedAt && order.acceptedAt.toDate ? order.acceptedAt.toDate().toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10);
}
async function vtEnsureBuyerPurchaseForOrder(uid, order, skuMappings) {
  /* ONCE per order, whatever runs it (the background check on every page, the
     Dashboard, My Orders' live update — possibly at the same moment): the
     purchase has a FIXED id per order, and claiming the order, creating the
     purchase, adding stock and logging the movement happen in ONE
     all-or-nothing step. A second attempt finds it already done (or is
     refused by the database and re-checks) — so stock is never added twice.
     (Before, each copy added stock first and marked the order last, so two
     running together both added it: −49 + 49 + 49 = 49.) */
  if (!skuMappings) {
    const ms = await db.collection('users').doc(uid).collection('buyerSkuMappings').get();
    skuMappings = ms.docs.map(d => ({ id: d.id, ...d.data() }));
  }
  const supplierId = await vtEnsureSupplierForSeller(uid, order.sellerUid, order.sellerName);
  const items = [];
  const stockIns = []; // {mappingId, productName, qty} — applied to buyerSkuMappings, never to products
  const unmappedNames = []; // items with no Buyer SKU Master mapping yet — stock can't attach for these

  for (const item of order.items) {
    const purchaseProductId = await vtEnsurePurchaseProduct(uid, order.sellerUid, item);
    const mapping = vtFindSkuMapping(skuMappings, order.sellerUid, item.productId);
    items.push({
      productId: purchaseProductId, name: item.productName, unit: item.unit || 'PCS', hsn: item.hsn || '',
      qty: item.qty, rate: item.rate || 0, gstRate: item.gstRate || 0,
      taxable: item.taxable || 0, gstAmt: item.gstAmt || 0, total: item.total || 0,
      priceMode: 'excl', linkedSkuMappingId: mapping ? mapping.id : null
    });
    if (mapping) stockIns.push({ mappingId: mapping.id, productName: mapping.productName || item.productName, qty: item.qty });
    else unmappedNames.push(item.productName);
  }

  const summary = order.invoiceSummary || {};
  const invoiceDate = await vtInvoiceDateForOrder(order);
  const purchaseData = {
    supplierId, supplierName: order.sellerName,
    date: invoiceDate, invoiceDate,   // the bill's date → stock month + GST/ITC
    items,
    subtotal: summary.subtotal || 0,
    gstTotal: (summary.cgst || 0) + (summary.sgst || 0) + (summary.igst || 0),
    grandTotal: summary.grandTotal || 0,
    orderId: order.id, orderNumber: order.orderNumber, invoiceId: order.invoiceId, invoiceNo: order.invoiceNo,
    autoCreatedFromOrder: true,
    createdAt: firebase.firestore.FieldValue.serverTimestamp()
  };
  const orderRef = db.collection('marketplaceOrders').doc(order.id);
  const purRef = db.collection('users').doc(uid).collection('buyerPurchases').doc('ord-' + order.id);
  const created = await db.runTransaction(async tx => {
    const os = await tx.get(orderRef);
    const ps = await tx.get(purRef);
    if (!os.exists) return false;
    const o = os.data();
    if (o.status !== 'ACCEPTED' || o.buyerPurchaseId || ps.exists) return false;   // already done elsewhere
    tx.set(purRef, purchaseData);
    for (const st of stockIns) {
      tx.update(db.collection('users').doc(uid).collection('buyerSkuMappings').doc(st.mappingId), {
        stock: firebase.firestore.FieldValue.increment(st.qty),
        updatedAt: firebase.firestore.FieldValue.serverTimestamp()
      });
      tx.set(db.collection('users').doc(uid).collection('buyerStockMovements').doc(), {
        type: 'purchase-in', mappingId: st.mappingId, productName: st.productName, qty: st.qty, date: purchaseData.date,
        note: 'Purchase from ' + order.sellerName + ' (order ' + (order.orderNumber || '') + ')',
        orderId: order.id, createdAt: firebase.firestore.FieldValue.serverTimestamp()
      });
    }
    tx.update(orderRef, { buyerPurchaseId: purRef.id, buyerPurchaseCreatedAt: firebase.firestore.FieldValue.serverTimestamp() });
    return true;
  });
  return { unmappedNames: created ? unmappedNames : [], created };
}

/* GST details of a linked partner (seller ↔ buyer) — GSTIN, state, address. */
async function vtPartyProfile(partnerUid) {
  try {
    if (!partnerUid || !firebase.supabase) return null;
    const { data } = await firebase.supabase().rpc('vt_party_profile', { p_uid: partnerUid });
    return data || null;
  } catch (e) { return null; }
}
/* The buyer's supplier record for a VISUTRA seller — WITH the seller's GSTIN
   and state, so purchases from them count for ITC and match GSTR-2B. Fills
   them in on older records that were created without. */
async function vtEnsureSupplierForSeller(uid, sellerUid, sellerName) {
  const col = db.collection('users').doc(uid).collection('buyerSuppliers');
  const snap = await col.where('sellerUid', '==', sellerUid).limit(1).get();
  if (!snap.empty) {
    const d = snap.docs[0].data();
    if (!d.gstin || !d.stateCode) {
      const prof = await vtPartyProfile(sellerUid);
      if (prof && prof.gstin) await col.doc(snap.docs[0].id).set({ gstin: prof.gstin, stateCode: prof.stateCode, state: d.state || prof.state, address: d.address || prof.address }, { merge: true });
    }
    return snap.docs[0].id;
  }
  const prof = (await vtPartyProfile(sellerUid)) || {};
  const ref = await col.add({
    name: sellerName || prof.businessName || 'Seller', sellerUid, gstin: prof.gstin || '', address: prof.address || '',
    stateCode: prof.stateCode || '', state: prof.state || '', email: prof.email || '', phone: '',
    autoCreatedFromOrder: true
  });
  return ref.id;
}

// Purchase Product record for GSTR/accounting purposes only — no longer
// carries any link into users/{uid}/products (that field is gone; stock
// tracking now happens entirely through buyerSkuMappings, looked up
// separately in vtEnsureBuyerPurchaseForOrder above).
async function vtEnsurePurchaseProduct(uid, sellerUid, item) {
  const snap = await db.collection('users').doc(uid).collection('purchaseProducts')
    .where('sellerUid', '==', sellerUid).where('sellerProductId', '==', item.productId).limit(1).get();
  if (!snap.empty) return snap.docs[0].id;
  const ref = await db.collection('users').doc(uid).collection('purchaseProducts').add({
    name: item.productName, hsn: item.hsn || '', unit: item.unit || 'PCS',
    sellerUid, sellerProductId: item.productId, autoCreatedFromOrder: true
  });
  return ref.id;
}

// Small dismissible corner banner telling the buyer which items didn't have
// a Buyer SKU Master mapping yet, so their stock couldn't be tracked.
function vtShowUnmappedStockBanner(flagged) {
  const lines = flagged.map(function (f) {
    return (f.order.orderNumber || f.order.id) + ' (' + (f.order.sellerName || 'seller') + '): ' + f.unmappedNames.join(', ');
  });
  console.warn('Stock not tracked for these items — add a Buyer SKU Master mapping for each seller+product first:\n' + lines.join('\n'));

  const bar = document.createElement('div');
  bar.style.cssText = 'position:fixed;bottom:16px;right:16px;max-width:360px;background:#FFF4E5;border:1px solid #E4B36B;color:#5A3B00;padding:12px 14px;border-radius:10px;font:13px/1.4 system-ui,sans-serif;box-shadow:0 8px 24px rgba(0,0,0,0.15);z-index:20001';
  bar.innerHTML = '<b>Stock not tracked for some items:</b><br>' + lines.map(escapeHtmlUM).join('<br>') +
    '<br><span style="color:#8A6A2E">Add a mapping for these in Buyer SKU Master so stock tracks next time.</span>' +
    '<br><button style="margin-top:8px;font:12px system-ui,sans-serif;padding:4px 10px;border-radius:6px;border:1px solid #5A3B00;background:transparent;color:#5A3B00;cursor:pointer" onclick="this.parentNode.remove()">Dismiss</button>';
  document.body.appendChild(bar);
}

function wireDropdown(btnId, dropdownId) {
  const btn = document.getElementById(btnId);
  const dropdown = document.getElementById(dropdownId);
  if (!btn || !dropdown) return;
  btn.addEventListener('click', function (e) {
    e.stopPropagation();
    const isOpen = dropdown.style.display === 'block';
    closeAllVtDropdowns();
    dropdown.style.display = isOpen ? 'none' : 'block';
  });
}
function closeAllVtDropdowns() {
  ['vtUserMenuDropdown'].forEach(function (id) {
    const el = document.getElementById(id);
    if (el) el.style.display = 'none';
  });
}

/* Hamburger (☰) button on the left of the topbar, opening a full-site
   navigation drawer — every section of the buyer/seller system plus the
   main marketing site, reachable from any page without going back through
   the portal first. Skips silently (no error) on any page whose topbar
   doesn't use the standard .topbar/.brand markup, since a handful of free
   tool pages have their own header layout. */
/* 'buyer' for billing/buyer/*, 'both' for neutral pages (account, portal,
   login, the free tools), 'seller' for everything else under billing/. */
// Pages both sides open with ?side=buyer / ?side=seller (Order Sheet, Expenses, Price Setup):
// they belong to whichever side opened them, so nothing on them leads into the other section.
const VT_SHARED_PAGES = /\/(order-sheet|expenses|price-setup)\.html$/;
function vtCurrentSide() {
  const path = window.location.pathname;
  if (path.includes('/buyer/')) return 'buyer';
  if (VT_SHARED_PAGES.test(path)) return new URLSearchParams(window.location.search).get('side') === 'buyer' ? 'buyer' : 'seller';
  if (path.includes('/tools/')) return 'both';
  if (/\/(account|portal|login|complete-profile)\.html$/.test(path)) return 'both';
  return 'seller';
}
/* Buyer main menu — the same row of buttons the Seller Billing app has at the top (GST Billing ·
   Purchase Entry · Payment Entry · Stock), for the Buyer section: Purchase Entry · Payment Entry ·
   Stock. Shown on every Buyer page (and the shared pages opened from the Buyer menu); the page you
   are on is highlighted. A page's own top button that repeats one of these is removed (no doubles). */
const VT_BUYER_MAIN = ['purchase-entry', 'payment-entry', 'buyer-stock'];
function vtMountBuyerMainMenu(mount, base) {
  if (vtCurrentSide() !== 'buyer') return;
  const right = mount.closest('.topbar-right') || mount.parentNode;
  if (!right || right.querySelector('.topbar-switch')) return;
  const here = window.location.pathname;
  const items = VT_BUYER_MAIN.map(v => VT_BUYER_NAV.find(n => n.view === v)).filter(Boolean);
  const box = document.createElement('div');
  box.className = 'topbar-switch vt-buyer-main';
  box.innerHTML = items.map(n => {
    const on = here.endsWith('/billing/' + n.href);
    return '<a class="btn small' + (on ? ' primary' : '') + '" href="' + base + n.href + '"' + (on ? ' aria-current="page"' : '') + '>' + n.label + '</a>';
  }).join('');
  // drop the page's own button for the same page
  const targets = items.map(n => new URL(base + n.href, window.location.href).pathname);
  right.querySelectorAll(':scope > a.btn').forEach(a => {
    try { if (targets.includes(new URL(a.getAttribute('href'), window.location.href).pathname)) a.remove(); } catch (e) {}
  });
  if (!document.getElementById('vtBuyerMainCss')) {
    const st = document.createElement('style'); st.id = 'vtBuyerMainCss';
    // stays visible on phones too (the page's own duplicate buttons were removed above)
    st.textContent = '.topbar-switch.vt-buyer-main{display:flex;gap:6px;flex-wrap:wrap}' +
      '@media(max-width:700px){.topbar-switch.vt-buyer-main{display:flex}.vt-buyer-main .btn{padding:5px 8px;font-size:12px}}';
    document.head.appendChild(st);
  }
  right.insertBefore(box, right.firstChild);
}
function mountSiteDrawer(mount, base, siteRoot) {
  const side = vtCurrentSide();
  if (document.getElementById('vtSiteDrawer')) return; // already mounted (e.g. re-render)
  const topbar = mount.closest('.topbar');
  if (!topbar) return;

  const sectionStyle = 'padding:16px 18px 6px;font-family:var(--font-mono,monospace);font-size:11px;text-transform:uppercase;letter-spacing:.06em;color:#8A8171';
  const itemStyle = 'display:block;padding:9px 18px;font-size:14px;color:#1F1B16;text-decoration:none';

  const hamburgerWrap = document.createElement('button');
  hamburgerWrap.id = 'vtHamburgerBtn';
  hamburgerWrap.title = 'Full site menu';
  hamburgerWrap.style.cssText = 'background:transparent;border:none;font-size:22px;cursor:pointer;color:inherit;padding:4px 12px 4px 0;line-height:1;font-family:inherit';
  hamburgerWrap.innerHTML = '&#9776;';

  const brand = topbar.querySelector('.brand');
  if (brand && brand.parentNode) brand.parentNode.insertBefore(hamburgerWrap, brand);
  else topbar.insertBefore(hamburgerWrap, topbar.firstChild);

  const drawer = document.createElement('div');
  drawer.id = 'vtSiteDrawer';
  drawer.style.cssText = 'display:none;position:fixed;inset:0;z-index:20000;font-family:system-ui,sans-serif';
  drawer.innerHTML = `
    <div id="vtSiteDrawerBackdrop" style="position:absolute;inset:0;background:rgba(20,15,10,0.4)"></div>
    <div style="position:absolute;left:0;top:0;bottom:0;width:290px;max-width:85vw;background:#FBF6EC;color:#1F1B16;box-shadow:6px 0 30px rgba(0,0,0,0.25);overflow-y:auto">
      <div style="display:flex;align-items:center;justify-content:space-between;padding:16px 18px;border-bottom:1px solid #E4D8BD;background:#fff">
        <b style="font-size:15px">VISUTRA</b>
        <button id="vtSiteDrawerClose" style="background:none;border:none;font-size:22px;cursor:pointer;color:inherit;line-height:1">&times;</button>
      </div>
      <div style="padding:6px 0 22px">
        <a href="${siteRoot}index.html" style="${itemStyle}">&#8962;&nbsp;&nbsp;Home</a>
        <a href="${base}account.html" style="${itemStyle}">Profile (My Account)</a>
        <a href="${base}portal.html" style="${itemStyle}">Business Portal</a>

        ${side !== 'seller' ? `<div style="${sectionStyle}">Buyer</div>
        ${VT_BUYER_NAV.filter(function (item) { return item.href; }).map(function (item) { return '<a href="' + base + item.href + '" style="' + itemStyle + '">' + item.label + '</a>'; }).join('')}` : ''}

        ${side !== 'buyer' ? `<div style="${sectionStyle}">Seller</div>
        <a href="${base}app.html?view=dashboard" style="${itemStyle}">Dashboard</a>
        <a href="${base}app.html?view=new-invoice" style="${itemStyle}">GST Billing</a>
        <a href="${base}app.html?view=purchases" style="${itemStyle}">Purchase Entry</a>
        <a href="${base}app.html?view=payment-entry" style="${itemStyle}">Payment Entry</a>
        <a href="${base}app.html?view=stock" style="${itemStyle}">Stock Management</a>
        <a href="${base}app.html?view=gstr1" style="${itemStyle}">GSTR-1 Filing (Sales &amp; Purchases)</a>
        <a href="${base}seller/order-receive.html" style="${itemStyle}">Order Receive</a>` : ''}

        <div style="${sectionStyle}">Site</div>
        <a href="${siteRoot}free-services.html" style="${itemStyle}">Free Services for Sellers</a>
        <a href="${siteRoot}products.html" style="${itemStyle}">Products</a>
        <a href="${siteRoot}bulk-orders.html" style="${itemStyle}">Bulk Orders</a>
        <a href="${siteRoot}about.html" style="${itemStyle}">About</a>
        <a href="${siteRoot}contact.html" style="${itemStyle}">Contact</a>
      </div>
    </div>
  `;
  document.body.appendChild(drawer);

  hamburgerWrap.addEventListener('click', function (e) {
    e.stopPropagation();
    drawer.style.display = 'block';
  });
  document.getElementById('vtSiteDrawerClose').addEventListener('click', function () { drawer.style.display = 'none'; });
  document.getElementById('vtSiteDrawerBackdrop').addEventListener('click', function () { drawer.style.display = 'none'; });
}

/* ---------------- Free tools: one strip at the top of every Buyer + Seller page ---------------- */
const VT_FREE_TOOLS = [
  { href: 'tools/label-studio.html', icon: '🏷️', label: 'Label Studio' },
  { href: 'tools/label-cropper.html', icon: '✂️', label: 'Label Cropper' },
  { href: 'tools/gst-seller.html', icon: '🧾', label: 'GST Return Tool' },
  { href: 'billing/price-setup.html', icon: '💰', label: 'Price Setup' }
];
function vtMountToolsBar(mount, siteRoot) {
  if (document.getElementById('vtToolsBar')) return;
  const topbar = mount.closest('.topbar');
  if (!topbar) return;            // free-tool pages have their own header
  const bar = document.createElement('div');
  bar.id = 'vtToolsBar';
  bar.className = 'vt-webonly';   // hidden inside the app (see app-shell.js)
  bar.style.cssText = 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:7px 24px;background:#FFF4DF;border-bottom:1px solid #E9D9B4;font-family:system-ui,sans-serif;font-size:12.5px;color:#4A3F2E';
  const pill = 'display:inline-flex;align-items:center;gap:5px;padding:4px 11px;border:1px solid #E0C98F;border-radius:999px;background:#fff;color:#1F1B16;text-decoration:none;font-weight:600;white-space:nowrap';
  bar.innerHTML = '<b style="margin-right:2px">🧰 Free tools</b>' +
    VT_FREE_TOOLS.map(function (t) { var side = (t.href.indexOf('price-setup') >= 0 && vtCurrentSide() === 'buyer') ? '?side=buyer' : ''; return '<a href="' + siteRoot + t.href + side + '" style="' + pill + '">' + t.icon + ' ' + t.label + '</a>'; }).join('') +
    '<a href="' + siteRoot + 'tools/tools-home.html" style="color:#9E3608;text-decoration:none;font-weight:600;margin-left:4px">All free tools →</a>';
  topbar.insertAdjacentElement('afterend', bar);
}

function escapeHtmlUM(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}

/* ---- Hide / show the left menu (every page that has one). Always starts OPEN on each page. ---- */
(function () {
  function init() {
    var sb = document.querySelector('.sidebar, .gs-side');
    if (!sb || document.getElementById('vtSideBtn')) return;
    var st = document.createElement('style');
    st.textContent =
      'body.vt-side-off .sidebar,body.vt-side-off .gs-side{display:none !important}body.vt-side-off .gs-wrap{grid-template-columns:minmax(0,1fr) !important}' +
      '#vtSideBtn{position:fixed;top:72px;left:232px;z-index:60;width:22px;height:46px;border:1px solid #E7DCCB;border-left:0;border-radius:0 10px 10px 0;background:#fff;color:#6b5f50;font:700 14px/1 system-ui,sans-serif;cursor:pointer;box-shadow:0 2px 6px rgba(0,0,0,.12);padding:0;transition:left .15s}' +
      '#vtSideBtn:hover{background:#FFF1E8;color:#C2410C}' +
      'body.vt-side-off #vtSideBtn{left:0;width:28px;background:#C2410C;color:#fff;border-color:#C2410C}' +
      '@media(max-width:900px){#vtSideBtn,body.vt-side-off #vtSideBtn{top:auto;bottom:16px;left:12px;width:auto;height:40px;padding:0 14px;border:1px solid #E7DCCB;border-radius:999px;font-size:13px}' +
      'body.vt-side-off #vtSideBtn{background:#C2410C;color:#fff}}' +
      '@media print{#vtSideBtn{display:none !important}}';
    document.head.appendChild(st);
    var b = document.createElement('button');
    b.id = 'vtSideBtn'; b.type = 'button';
    var area = sb.parentElement || document.body;   // the row the menu sits in (stays visible when the menu is hidden)
    // Sit beside the TOP of the menu — below the header AND any bars under it ("Waiting for your
    // approval", Free tools…), which push the menu down. Never above the sticky header.
    function place(narrow) {
      if (narrow) { b.style.top = ''; return; }
      var tb = document.querySelector('.topbar');
      var minTop = (tb ? Math.max(0, tb.getBoundingClientRect().bottom) : 0) + 8;
      b.style.top = Math.max(minTop, Math.round(area.getBoundingClientRect().top) + 14) + 'px';
    }
    function paint() {
      try { paintNow(); } catch (e) { /* page already closed / navigating away */ }
    }
    function paintNow() {
      if (!b.isConnected || !document.body) return;
      var off = document.body.classList.contains('vt-side-off'), narrow = window.matchMedia('(max-width:900px)').matches;
      b.textContent = narrow ? (off ? '☰ Show menu' : '✕ Hide menu') : (off ? '»' : '«');
      b.title = off ? 'Show the menu' : 'Hide the menu (more room)';
      b.style.left = (!off && !narrow) ? Math.round(sb.getBoundingClientRect().right) + 'px' : '';
      place(narrow);
      b.setAttribute('aria-label', b.title); b.setAttribute('aria-expanded', String(!off));
    }
    var queued = false;
    function later() { if (queued) return; queued = true; (window.requestAnimationFrame || setTimeout)(function () { queued = false; paint(); }); }
    b.addEventListener('click', function () { document.body.classList.toggle('vt-side-off'); paint(); });
    window.addEventListener('resize', later);
    window.addEventListener('scroll', later, { passive: true });
    // the approval / Free tools bars arrive a moment after the page loads → follow them
    if (window.ResizeObserver) new ResizeObserver(later).observe(document.body);
    if (window.MutationObserver) new MutationObserver(later).observe(area.parentNode || document.body, { childList: true });
    document.body.appendChild(b); paint(); setTimeout(paint, 400); setTimeout(paint, 1500); window.addEventListener('load', paint);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
