/* VISUTRA — SELLER Business Dashboard (Billing app → Dashboard). The first page you see when you open the Seller section.
   Shows, for the period you pick: sales, purchases, money received / paid, gross profit + Profit % ON COST, business expenses;
   and always: what customers owe you, what you owe suppliers, low / out-of-stock products, a 12-month graph, top customers
   and products, recent activity and things that need your attention.
   Reads (fresh each time the Dashboard opens): invoices, purchases, sellerMonthlyProfit (e-commerce profit), businessExpenses.
   Uses what billing-app.js already keeps loaded: currentUser, businessData, customersCache, suppliersCache, receiptsCache,
   paymentsCache, productsCache, paymentDeleteRequestsCache, activateView(). Graphs: VPT.barChartSvg (profit-tools.js). */
let sdPeriod = 'month';
let sdData = null;          // { invoices, purchases, ecom, expenses }
let sdLoadToken = 0;

const sdId = v => String(v == null ? '' : v).replace(/[^\w-]/g, '');      // ids put into onclick="" stay harmless

async function loadSellerDashboard(){
  const body = document.getElementById('sdBody');
  if(!body || typeof currentUser === 'undefined' || !currentUser) return;
  VBD.css();
  try{ sdPeriod = localStorage.getItem('vtSellerDashPeriod') || sdPeriod; }catch(e){}
  if(!sdData) body.innerHTML = VBD.loadingHtml();
  const token = ++sdLoadToken;
  try{
    const base = db.collection('users').doc(currentUser.uid);
    const [inv, pur, eco, exp] = await Promise.all([
      base.collection('invoices').get(),
      base.collection('purchases').get(),
      base.collection('sellerMonthlyProfit').get().catch(() => ({ docs: [] })),
      (typeof EXP !== 'undefined' ? EXP.load(db, currentUser.uid) : Promise.resolve([])).catch(() => [])
    ]);
    if(token !== sdLoadToken) return;            // a newer open already started — let that one draw
    sdData = {
      invoices: inv.docs.map(d => ({ id: d.id, ...d.data() })).filter(x => !x.deleted),
      purchases: pur.docs.map(d => ({ id: d.id, ...d.data() })).filter(x => !x.deleted),
      ecom: eco.docs.map(d => ({ id: d.id, ...d.data() })),
      expenses: (exp || []).filter(e => !e.deleted && (!e.side || e.side === 'seller'))
    };
    renderSellerDashboard();
  }catch(err){
    if(token !== sdLoadToken) return;
    console.error('Dashboard failed:', err);
    body.innerHTML = VBD.errorHtml(err && (err.code || err.message), 'loadSellerDashboard()');
  }
}
function sdSetPeriod(v){
  sdPeriod = v;
  try{ localStorage.setItem('vtSellerDashPeriod', v); }catch(e){}
  renderSellerDashboard();
}

/* Pure numbers for the dashboard — no DOM (tested on its own). */
function sellerDashNumbers(d, ctx, period, today){
  const r = VBD.periodRange(period, today);
  const invoices = d.invoices || [], purchases = d.purchases || [];
  const receipts = (ctx.receipts || []).filter(x => !x.deleted), payments = (ctx.payments || []).filter(x => !x.deleted);
  const products = ctx.products || [];

  const sales = VBD.sumIn(invoices, x => x.grandTotal, r);
  const purchased = VBD.sumIn(purchases, x => x.grandTotal, r);
  const received = VBD.sumIn(receipts, x => x.amount, r);
  const paid = VBD.sumIn(payments, x => x.amount, r);
  const expenses = typeof EXP !== 'undefined'
    ? Object.entries(EXP.monthTotals(d.expenses || [], 'seller')).reduce((s, [m, t]) => s + (VBD.monthInRange(m, r) ? t.total : 0), 0)
    : VBD.sumIn(d.expenses || [], x => x.amount, r);

  // gross profit: invoices (sale value ex-GST − cost of goods) + e-commerce months — the same engine as Profit & Graphs
  let profit = null, cost = 0, missingCost = 0;
  if(typeof VPT !== 'undefined'){
    const tl = VPT.costTimeline(purchases);
    const costOf = (pid, date) => { const p = products.find(x => x.id === pid); return VPT.costAt(tl, pid, date, p && p.costPrice); };
    const months = VPT.mergeStreams(VPT.invoiceMonths(invoices, costOf), d.ecom || []).filter(m => VBD.monthInRange(m.month, r));
    profit = Math.round(months.reduce((s, m) => s + (m.profit || 0), 0) * 100) / 100;
    cost = Math.round(months.reduce((s, m) => s + (m.cogs || 0), 0) * 100) / 100;
    missingCost = months.reduce((s, m) => s + (m.missingCostUnits || 0), 0);
  }

  // all time: what customers owe you / what you owe suppliers
  const toReceive = VBD.sumIn(invoices, x => x.grandTotal) - VBD.sumIn(receipts, x => x.amount);
  const toPay = VBD.sumIn(purchases, x => x.grandTotal) - VBD.sumIn(payments, x => x.amount);
  const active = products.filter(p => p.active !== false);
  const out = active.filter(p => (Number(p.stock) || 0) <= 0);
  const low = active.filter(p => (Number(p.stock) || 0) > 0 && (Number(p.reorderLevel) || 0) > 0 && Number(p.stock) <= Number(p.reorderLevel));

  return { range: r, sales, salesCount: VBD.countIn(invoices, r), purchased, purchaseCount: VBD.countIn(purchases, r), received, paid,
    expenses: Math.round(expenses * 100) / 100, profit, cost, profitPct: profit == null ? null : VBD.profitPct(profit, cost), missingCost,
    toReceive: Math.round(toReceive * 100) / 100, toPay: Math.round(toPay * 100) / 100, low, out };
}

function renderSellerDashboard(){
  const body = document.getElementById('sdBody');
  if(!body || !sdData) return;
  const ctx = { receipts: receiptsCache, payments: paymentsCache, products: productsCache };
  const N = sellerDashNumbers(sdData, ctx, sdPeriod);
  const inr = VBD.inr, go = v => "activateView('" + v + "')";
  const custName = id => { const c = customersCache.find(x => x.id === id); return c ? c.name : 'Customer'; };
  const supName = id => { const s = suppliersCache.find(x => x.id === id); return s ? s.name : 'Supplier'; };

  const tiles = [
    { key: 'sales', label: 'Sales', value: inr(N.sales), note: N.salesCount + ' invoice' + (N.salesCount === 1 ? '' : 's'), go: go('invoices') },
    { key: 'purchases', label: 'Purchases', value: inr(N.purchased), note: N.purchaseCount + ' bill' + (N.purchaseCount === 1 ? '' : 's'), go: go('purchases') },
    { key: 'received', label: 'Received from customers', value: inr(N.received), go: go('receipt-entry') },
    { key: 'paid', label: 'Paid to suppliers', value: inr(N.paid), go: go('payment-entry') },
    { key: 'profit', label: 'Gross profit', value: N.profit == null ? '—' : inr(N.profit), tone: N.profit == null ? '' : N.profit < 0 ? 'bad' : 'good',
      note: N.profitPct == null ? (N.profit == null ? 'open Profit & Graphs' : 'add product costs for Profit %') : N.profitPct + '% on cost' + (N.missingCost ? ' · ' + N.missingCost + ' unit(s) without cost' : ''), go: go('profit') },
    { key: 'expenses', label: 'Business expenses', value: inr(N.expenses), note: N.profit == null ? '' : 'net ' + inr(N.profit - N.expenses), href: 'expenses.html?side=seller' },
    { key: 'receive', label: 'To receive (all time)', value: inr(N.toReceive), tone: N.toReceive > 0 ? 'bad' : '', note: 'customers owe you', go: go('customer-dashboard') },
    { key: 'pay', label: 'To pay (all time)', value: inr(N.toPay), tone: N.toPay > 0 ? 'bad' : '', note: 'you owe suppliers', go: go('supplier-dashboard') },
    { key: 'stock', label: 'Stock alerts', value: String(N.out.length + N.low.length), tone: N.out.length + N.low.length ? 'warn' : 'good',
      note: N.out.length + ' out · ' + N.low.length + ' low', go: go('stock') }
  ];

  // 12-month graphs
  const months = VBD.lastMonths(12), labels = months.map(VBD.monthShort);
  const chart1 = typeof VPT !== 'undefined' ? VPT.barChartSvg({ title: 'Sales and purchases, last 12 months', labels, fmt: VPT.inrShort, height: 250, series: [
    { name: 'Sales', values: VBD.byMonth(sdData.invoices, x => x.grandTotal, months), color: '#E0531A' },
    { name: 'Purchases', values: VBD.byMonth(sdData.purchases, x => x.grandTotal, months), color: '#2E4374' }] }) : '';
  const chart2 = typeof VPT !== 'undefined' ? VPT.barChartSvg({ title: 'Money in and out, last 12 months', labels, fmt: VPT.inrShort, height: 250, series: [
    { name: 'Received', values: VBD.byMonth(receiptsCache.filter(x => !x.deleted), x => x.amount, months), color: '#16A34A' },
    { name: 'Paid', values: VBD.byMonth(paymentsCache.filter(x => !x.deleted), x => x.amount, months), color: '#D97706' }] }) : '';

  // top lists for the period
  const inPeriod = sdData.invoices.filter(x => VBD.inRange(x.date, N.range));
  const topCust = VBD.top(inPeriod, x => (x.customer && (x.customer.name || x.customer.legalName)) || '', x => x.grandTotal, 5)
    .map(t => ({ label: t.label, value: inr(t.value) }));
  const lines = []; inPeriod.forEach(inv => (inv.items || []).forEach(li => lines.push(li)));
  const topProd = VBD.top(lines, li => li.name || '', li => li.qty, 5).map(t => ({ label: t.label, value: t.value.toLocaleString('en-IN') + ' sold' }));

  // recent activity
  const act = [];
  sdData.invoices.forEach(x => act.push({ date: x.date, ts: sdTs(x), kind: 'Invoice', title: (x.invoiceNo ? x.invoiceNo + ' — ' : '') + ((x.customer && x.customer.name) || ''), amount: inr(x.grandTotal), href: 'invoice-view.html?id=' + sdId(x.id) }));
  sdData.purchases.forEach(x => act.push({ date: x.date, ts: sdTs(x), kind: 'Purchase', title: x.supplierName || supName(x.supplierId), amount: inr(x.grandTotal), go: go('purchases') }));
  receiptsCache.filter(x => !x.deleted).forEach(x => act.push({ date: x.date, ts: sdTs(x), kind: 'Receipt', title: x.customerName || custName(x.customerId), amount: inr(x.amount), go: go('receipt-entry') }));
  paymentsCache.filter(x => !x.deleted).forEach(x => act.push({ date: x.date, ts: sdTs(x), kind: 'Payment', title: x.supplierName || supName(x.supplierId), amount: inr(x.amount), go: go('payment-entry') }));
  act.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')) || b.ts - a.ts);

  // alerts
  const alerts = [];
  if(N.out.length) alerts.push({ text: `📦 Out of stock: ${N.out.slice(0, 4).map(p => p.name).join(', ')}${N.out.length > 4 ? ` +${N.out.length - 4} more` : ''}`, action: { label: 'Open Stock', go: go('stock') } });
  if(N.low.length) alerts.push({ text: `⚠ Low stock: ${N.low.slice(0, 4).map(p => p.name).join(', ')}${N.low.length > 4 ? ` +${N.low.length - 4} more` : ''}`, action: { label: 'Reorder list', go: go('stock') } });
  const pendDel = (typeof paymentDeleteRequestsCache !== 'undefined' ? paymentDeleteRequestsCache : []).filter(x => x.requestedBy === 'buyer').length;
  const confirmCard = document.getElementById('paymentConfirmCard'), invDelCard = document.getElementById('invoiceDelFromBuyerCard');
  if(confirmCard && !confirmCard.classList.contains('hidden')) alerts.push({ text: '🔔 Buyers recorded payments that wait for your confirmation', action: { label: 'Review', go: go('customer-dashboard') } });
  if(invDelCard && !invDelCard.classList.contains('hidden')) alerts.push({ text: '🔔 A buyer asked to delete an invoice', action: { label: 'Review', go: go('customer-dashboard') } });
  if(pendDel) alerts.push({ text: `🔔 ${pendDel} payment deletion request${pendDel === 1 ? '' : 's'} from buyers`, action: { label: 'Review', go: go('customer-dashboard') } });
  const owing = sdOverdueCustomers(sdData.invoices, receiptsCache.filter(x => !x.deleted), customersCache, 30);
  if(owing.length) alerts.push({ text: `⏰ ${owing.length} customer${owing.length === 1 ? ' owes' : 's owe'} you with no payment for 30+ days: ${owing.slice(0, 3).map(c => c.name + ' ' + inr(c.balance)).join(', ')}`, action: { label: 'Customers', go: go('customer-dashboard') } });

  body.innerHTML = `
    <div class="card">
      ${VBD.headerHtml(businessData, { sideLabel: 'Seller', edit: { go: go('profile') } })}
      ${VBD.actionsHtml([
        { label: '＋ New Invoice', go: go('new-invoice'), primary: true },
        { label: 'Purchase Entry', go: go('purchases') },
        { label: 'Payment Entry', go: go('payment-entry') },
        { label: 'Receipt Entry', go: go('receipt-entry') },
        { label: 'Stock', go: go('stock') },
        { label: 'Profit & Graphs', go: go('profit') }])}
    </div>
    ${alerts.length ? `<div class="card" id="sdAlerts"><h2 style="margin-bottom:10px">Needs your attention</h2>${VBD.alertsHtml(alerts)}</div>` : ''}
    <div class="card">
      <div class="vbd-bar"><h2>Business summary</h2>${VBD.periodHtml('sdPeriod', N.range.key, 'sdSetPeriod(this.value)')}</div>
      ${VBD.tilesHtml(tiles)}
      <p class="sub" style="margin:10px 0 0">Sales and purchases include GST. Gross profit = sale value without GST − cost of the goods (your typed cost, else your average purchase price) + e-commerce profit; Profit % is profit ÷ cost.</p>
    </div>
    <div class="card"><h2>Last 12 months</h2><div class="vbd-two" style="grid-template-columns:repeat(auto-fit,minmax(min(100%,440px),1fr))"><div class="vbd-chart" id="sdChart1">${chart1}</div><div class="vbd-chart" id="sdChart2">${chart2}</div></div></div>
    <div class="vbd-two">
      <div class="card"><h2>Top customers <span class="vbd-h2sub">· ${VBD.esc(N.range.label)}</span></h2>${VBD.listHtml(topCust, 'No sales in this period.')}</div>
      <div class="card"><h2>Top products <span class="vbd-h2sub">· ${VBD.esc(N.range.label)}</span></h2>${VBD.listHtml(topProd, 'No sales in this period.')}</div>
    </div>
    <div class="card"><h2>Recent activity</h2>${VBD.activityHtml(act.slice(0, 8), 'No invoices yet — create your first invoice with “＋ New Invoice”.')}</div>`;
}
function sdTs(x){ const c = x.createdAt; return c && c.toMillis ? c.toMillis() : c && c.seconds ? c.seconds * 1000 : 0; }

/* Customers with money due and no receipt in the last `days` days (or never paid and the oldest invoice is that old). */
function sdOverdueCustomers(invoices, receipts, customers, days, today){
  const t = today ? new Date(today) : new Date();
  const cut = new Date(t.getFullYear(), t.getMonth(), t.getDate() - days);
  const cutIso = cut.getFullYear() + '-' + String(cut.getMonth() + 1).padStart(2, '0') + '-' + String(cut.getDate()).padStart(2, '0');
  const belongs = (inv, c) => inv.customerId ? inv.customerId === c.id : inv.customer && inv.customer.name === c.name && (inv.customer.gstin || '') === (c.gstin || '');
  return (customers || []).map(c => {
    const inv = invoices.filter(i => belongs(i, c)), rec = receipts.filter(x => x.customerId === c.id);
    const balance = Math.round((inv.reduce((s, i) => s + (Number(i.grandTotal) || 0), 0) - rec.reduce((s, x) => s + (Number(x.amount) || 0), 0)) * 100) / 100;
    const lastPay = rec.map(x => x.date || '').sort().pop() || '';
    const firstInv = inv.map(i => i.date || '').filter(Boolean).sort()[0] || '';
    return { id: c.id, name: c.name, balance, overdue: balance > 0.5 && (lastPay ? lastPay < cutIso : firstInv && firstInv < cutIso) };
  }).filter(c => c.overdue).sort((a, b) => b.balance - a.balance);
}

if(typeof module !== 'undefined' && module.exports) module.exports = { sellerDashNumbers, sdOverdueCustomers };
