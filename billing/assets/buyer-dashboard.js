/* VISUTRA — BUYER Business Dashboard (top part of buyer/dashboard.html, the first page of the Buyer section).
   Business header + quick actions, a period summary (purchases, paid to sellers, expenses, dues, pending orders,
   stock alerts), a 12-month graph, top sellers and recent activity. The existing cards on the page (orders to confirm,
   deletion requests, Overview, Dues & Payment History, Recent Orders) stay exactly as they were, below this.
   Reads only Buyer data: users/{uid}, buyerPurchases, buyerPayments, buyerSuppliers, buyerSkuMappings, businessExpenses
   (side buyer), marketplaceOrders where you are the buyer. Graph: VPT.barChartSvg (profit-tools.js). */
let bdPeriod = 'month';
let bdData = null;
let bdLoadToken = 0;

async function loadBuyerBizDashboard(){
  const top = document.getElementById('bdTop'), body = document.getElementById('bdBody');
  if(!top || !body || !currentUser) return;
  VBD.css();
  try{ bdPeriod = localStorage.getItem('vtBuyerDashPeriod') || bdPeriod; }catch(e){}
  if(!bdData) body.innerHTML = VBD.loadingHtml();
  const token = ++bdLoadToken;
  try{
    const me = db.collection('users').doc(currentUser.uid), safe = p => p.catch(() => ({ docs: [] }));
    const [prof, pur, pay, sup, maps, orders, exp] = await Promise.all([
      me.get(),
      me.collection('buyerPurchases').get(),
      me.collection('buyerPayments').get(),
      safe(me.collection('buyerSuppliers').get()),
      safe(me.collection('buyerSkuMappings').get()),
      safe(db.collection('marketplaceOrders').where('buyerUid', '==', currentUser.uid).get()),
      (typeof EXP !== 'undefined' ? EXP.load(db, currentUser.uid) : Promise.resolve([])).catch(() => [])
    ]);
    if(token !== bdLoadToken) return;
    const rows = s => s.docs.map(d => ({ id: d.id, ...d.data() }));
    bdData = {
      profile: (prof && prof.data && prof.data()) || {},
      purchases: rows(pur).filter(x => !x.deleted),
      // payments still waiting for the seller's OK are not counted (same rule as Dues & Payment History)
      payments: rows(pay).filter(x => !x.deleted && x.status !== 'PENDING_SELLER_CONFIRMATION'),
      waitingPayments: rows(pay).filter(x => !x.deleted && x.status === 'PENDING_SELLER_CONFIRMATION'),
      suppliers: rows(sup),
      mappings: rows(maps).filter(m => m.status !== 'INACTIVE'),
      orders: rows(orders),
      expenses: (exp || []).filter(e => !e.deleted && (!e.side || e.side === 'buyer'))
    };
    renderBuyerBizDashboard();
  }catch(err){
    if(token !== bdLoadToken) return;
    console.error('Buyer dashboard failed:', err);
    body.innerHTML = VBD.errorHtml(err && (err.code || err.message), 'loadBuyerBizDashboard()');
  }
}
function bdSetPeriod(v){
  bdPeriod = v;
  try{ localStorage.setItem('vtBuyerDashPeriod', v); }catch(e){}
  renderBuyerBizDashboard();
}

/* Pure numbers — no DOM (tested on its own). */
function buyerDashNumbers(d, period, today){
  const r = VBD.periodRange(period, today);
  const purchased = VBD.sumIn(d.purchases, x => x.grandTotal, r);
  const paid = VBD.sumIn(d.payments, x => x.amount, r);
  const expenses = typeof EXP !== 'undefined'
    ? Object.entries(EXP.monthTotals(d.expenses || [], 'buyer')).reduce((s, [m, t]) => s + (VBD.monthInRange(m, r) ? t.total : 0), 0)
    : VBD.sumIn(d.expenses || [], x => x.amount, r);
  const toPay = Math.round((VBD.sumIn(d.purchases, x => x.grandTotal) - VBD.sumIn(d.payments, x => x.amount)) * 100) / 100;
  const out = (d.mappings || []).filter(m => (Number(m.stock) || 0) <= 0);
  const low = (d.mappings || []).filter(m => (Number(m.stock) || 0) > 0 && (Number(m.reorderLevel) || 0) > 0 && Number(m.stock) <= Number(m.reorderLevel));
  const pendingOrders = (d.orders || []).filter(o => o.status === 'PENDING').length;
  return { range: r, purchased, purchaseCount: VBD.countIn(d.purchases, r), paid, expenses: Math.round(expenses * 100) / 100, toPay,
    waiting: VBD.sumIn(d.waitingPayments || [], x => x.amount), out, low, pendingOrders };
}

function renderBuyerBizDashboard(){
  const top = document.getElementById('bdTop'), body = document.getElementById('bdBody');
  if(!top || !body || !bdData) return;
  const N = buyerDashNumbers(bdData, bdPeriod), inr = VBD.inr;
  const supName = id => { const s = bdData.suppliers.find(x => x.id === id); return s ? s.name : ''; };

  top.innerHTML = VBD.headerHtml(bdData.profile, { sideLabel: 'Buyer', edit: { href: 'profile.html' }, missingNote: 'sellers need it on the invoices they raise to you' })
    + VBD.actionsHtml([
      { label: '＋ Place Order', href: 'place-order.html', primary: true },
      { label: 'Purchase Entry', href: 'purchase-entry.html' },
      { label: 'Payment Entry', href: 'payment-entry.html' },
      { label: 'Stock', href: 'stock.html' },
      { label: 'My Orders', href: 'my-orders.html' }]);

  const tiles = [
    { key: 'purchases', label: 'Purchases', value: inr(N.purchased), note: N.purchaseCount + ' bill' + (N.purchaseCount === 1 ? '' : 's'), href: 'purchase-entry.html' },
    { key: 'paid', label: 'Paid to sellers', value: inr(N.paid), note: N.waiting ? inr(N.waiting) + ' waiting for seller OK' : '', href: 'payment-entry.html' },
    { key: 'expenses', label: 'Business expenses', value: inr(N.expenses), href: '../expenses.html?side=buyer' },
    { key: 'pay', label: 'To pay (all time)', value: inr(N.toPay), tone: N.toPay > 0 ? 'bad' : '', note: 'dues to sellers', href: '#duesCard' },
    { key: 'orders', label: 'Pending orders', value: String(N.pendingOrders), tone: N.pendingOrders ? 'warn' : '', note: 'waiting for sellers', href: 'my-orders.html' },
    { key: 'stock', label: 'Stock alerts', value: String(N.out.length + N.low.length), tone: N.out.length + N.low.length ? 'warn' : 'good', note: N.out.length + ' out · ' + N.low.length + ' low', href: 'stock.html' }
  ];
  const months = VBD.lastMonths(12), labels = months.map(VBD.monthShort);
  const chart = typeof VPT !== 'undefined' ? VPT.barChartSvg({ title: 'Purchases and payments, last 12 months', labels, fmt: VPT.inrShort, height: 250, series: [
    { name: 'Purchases', values: VBD.byMonth(bdData.purchases, x => x.grandTotal, months), color: '#2E4374' },
    { name: 'Paid', values: VBD.byMonth(bdData.payments, x => x.amount, months), color: '#16A34A' }] }) : '';
  const inPeriod = bdData.purchases.filter(x => VBD.inRange(x.date, N.range));
  const topSellers = VBD.top(inPeriod, x => x.supplierName || supName(x.supplierId) || 'Supplier', x => x.grandTotal, 5).map(t => ({ label: t.label, value: inr(t.value) }));

  const act = [];
  bdData.purchases.forEach(x => act.push({ date: x.date, kind: 'Purchase', title: x.supplierName || supName(x.supplierId), amount: inr(x.grandTotal), href: 'purchase-entry.html' }));
  bdData.payments.forEach(x => act.push({ date: x.date, kind: 'Payment', title: x.supplierName || supName(x.supplierId), amount: inr(x.amount), href: 'payment-entry.html' }));
  bdData.orders.forEach(o => { const t = o.createdAt && o.createdAt.toDate ? o.createdAt.toDate() : null;
    act.push({ date: t ? t.toISOString().slice(0, 10) : '', kind: 'Order', title: (o.orderNumber ? o.orderNumber + ' — ' : '') + (o.sellerName || '') + ' · ' + String(o.status || '').toLowerCase().replace(/_/g, ' '), amount: '', href: 'my-orders.html' }); });
  act.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));

  const alerts = [];
  if(N.out.length) alerts.push({ text: `📦 Out of stock: ${N.out.slice(0, 4).map(m => m.productName || m.sku || 'Product').join(', ')}${N.out.length > 4 ? ` +${N.out.length - 4} more` : ''}`, action: { label: 'Open Stock', href: 'stock.html' } });
  if(N.low.length) alerts.push({ text: `⚠ Low stock: ${N.low.slice(0, 4).map(m => m.productName || m.sku || 'Product').join(', ')}${N.low.length > 4 ? ` +${N.low.length - 4} more` : ''}`, action: { label: 'Open Stock', href: 'stock.html' } });

  body.innerHTML = `
    ${alerts.length ? `<div class="card"><h2 style="margin-bottom:10px">Needs your attention</h2>${VBD.alertsHtml(alerts)}</div>` : ''}
    <div class="card">
      <div class="vbd-bar"><h2>Business summary</h2>${VBD.periodHtml('bdPeriod', N.range.key, 'bdSetPeriod(this.value)')}</div>
      ${VBD.tilesHtml(tiles)}
      <p class="sub" style="margin:10px 0 0">Purchases include GST. “To pay” = everything purchased − everything paid (payments still waiting for the seller’s confirmation are not counted yet).</p>
    </div>
    <div class="vbd-two">
      <div class="card"><h2>Last 12 months</h2><div class="vbd-chart" id="bdChart">${chart}</div></div>
      <div class="card"><h2>Top sellers <span class="vbd-h2sub">· ${VBD.esc(N.range.label)}</span></h2>${VBD.listHtml(topSellers, 'No purchases in this period.')}</div>
    </div>
    <div class="card"><h2>Recent activity</h2>${VBD.activityHtml(act.slice(0, 8), 'Nothing yet — place your first order from My Sellers, or add a purchase in Purchase Entry.')}</div>`;
}

if(typeof module !== 'undefined' && module.exports) module.exports = { buyerDashNumbers };
