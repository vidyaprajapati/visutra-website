/* VISUTRA — shared label stock rules.
   ONE place for every stock effect of a shipping label, used by:
     tools/label-cropper.html          (Seller + Buyer printing, returns, settings)
     billing/app.html → billing-app.js (Sell via Label, Unmapped Label SKUs)
     billing/buyer/label-order.html    (Upload Shipping Labels)
     billing/buyer/buyer-sku-master.html (size stock edits → history)
   Needs the Firebase compat globals `db` and `firebase`, plus labelKey()/
   packingKey() from label-sku-extract.js.

   An "item" is one product line on one shipping label:
     { marketplace, sku, qty, key, packKey }
   key     = labelKey()   — one per product line per shipment
   packKey = packingKey() — one per shipment

   Rules (identical everywhere):
     PRODUCT stock  — once per item, ever (reprints never deduct again).
     PACKING        — ONE packet per label (shipment), first time only.
     LABEL sticker  — every physical print (the caller decides how many).
     Every packing/label size change is logged to sizeStockMovements. */
(function(global){
  const FV = () => firebase.firestore.FieldValue;
  const u = uid => db.collection('users').doc(uid);
  const today = () => new Date().toISOString().slice(0, 10);

  async function logSize(uid, col, sizeId, sizeName, qty, type, note){
    if(!qty) return;
    try{
      await u(uid).collection('sizeStockMovements').add({
        kind: col === 'buyerLabelSizes' ? 'label' : 'packing',
        sizeId, sizeName: sizeName || '', qty, type: type || '', note: note || '',
        date: today(), createdAt: FV().serverTimestamp()
      });
    }catch(err){ console.error('Size stock history write failed:', err); }
  }

  /* +qty adds, -qty deducts. Always logged. */
  async function adjustSize(uid, col, sizeId, qty, opts){
    if(!sizeId || !qty) return false;
    opts = opts || {};
    try{
      await u(uid).collection(col).doc(sizeId).update({ stock: FV().increment(qty), updatedAt: FV().serverTimestamp() });
    }catch(err){
      console.error(`${col}/${sizeId} stock update failed:`, err);
      return false;
    }
    await logSize(uid, col, sizeId, opts.sizeName, qty, opts.type, opts.note);
    return true;
  }

  /* Every "count once" below runs in a Firestore TRANSACTION: the marker
     check and the stock change commit together or not at all. If two
     devices process the same label at the same moment, Firestore retries
     the loser, which then sees the marker and returns 'already' — so the
     same label can never be deducted twice. */

  /* Seller product (users/{uid}/products) — once per item. */
  async function sellerProductOnce(uid, item, product, source){
    const marker = u(uid).collection('processedSellerLabels').doc(item.key);
    const movement = u(uid).collection('stockMovements').doc();
    return db.runTransaction(async tx => {
      if((await tx.get(marker)).exists) return 'already';
      tx.update(u(uid).collection('products').doc(product.id), { stock: FV().increment(-item.qty) });
      tx.set(movement, {
        type: 'sale-out', productId: product.id, productName: product.name, qty: -item.qty, date: today(),
        note: `Label printed — ${item.marketplace} ${item.sku}`, createdAt: FV().serverTimestamp()
      });
      tx.set(marker, {
        marketplace: item.marketplace, sku: item.sku, qty: item.qty, productId: product.id,
        source: source || '', processedAt: FV().serverTimestamp()
      });
      return 'deducted';
    });
  }

  /* Buyer product (users/{uid}/buyerSkuMappings) — once per item. */
  async function buyerProductOnce(uid, item, mapping, source){
    const marker = u(uid).collection('buyerProcessedLabels').doc(item.key);
    const movement = u(uid).collection('buyerStockMovements').doc();
    return db.runTransaction(async tx => {
      if((await tx.get(marker)).exists) return 'already';
      tx.update(u(uid).collection('buyerSkuMappings').doc(mapping.id), { stock: FV().increment(-item.qty), updatedAt: FV().serverTimestamp() });
      tx.set(movement, {
        type: 'sale-out', mappingId: mapping.id, productName: mapping.productName, qty: -item.qty, date: today(),
        note: `Label printed — ${item.marketplace} ${item.sku}`, createdAt: FV().serverTimestamp()
      });
      tx.set(marker, {
        marketplace: item.marketplace, sku: item.sku, qty: item.qty, mappingId: mapping.id,
        source: source || '', processedAt: FV().serverTimestamp()
      });
      return 'deducted';
    });
  }

  async function packingDone(uid, packKey){
    return (await u(uid).collection('packagingConsumedLabels').doc(packKey).get()).exists;
  }
  /* One packet per label, first time only. Returns true if deducted now. */
  async function packingOnce(uid, item, packagingSizeId, sizeName, note){
    if(!packagingSizeId || !item.packKey) return false;
    const marker = u(uid).collection('packagingConsumedLabels').doc(item.packKey);
    const sizeRef = u(uid).collection('buyerPackagingSizes').doc(packagingSizeId);
    const done = await db.runTransaction(async tx => {
      if((await tx.get(marker)).exists) return false;
      tx.set(marker, { marketplace: item.marketplace, sku: item.sku, packagingSizeId, consumedAt: FV().serverTimestamp() });
      tx.update(sizeRef, { stock: FV().increment(-1), updatedAt: FV().serverTimestamp() });
      return true;
    });
    if(done) await logSize(uid, 'buyerPackagingSizes', packagingSizeId, sizeName, -1, 'print', note || `${item.marketplace} ${item.sku}`);
    return done;
  }

  /* ---------- Unmapped-label queues ----------
     Seller: users/{uid}/sellerUnmappedLabelSkus  (shown in Billing → Stock Management)
     Buyer : users/{uid}/buyerUnmappedLabelSkus   (settled when the SKU is added to a
             buyer product — in Label Cropper's Buyer Stock box or Buyer SKU Master) */
  const SELLER_Q = 'sellerUnmappedLabelSkus', BUYER_Q = 'buyerUnmappedLabelSkus';
  function queueDocId(sku){ return 'sku_' + hashText(String(sku).trim().toLowerCase()); }
  async function queueUnmapped(uid, items, labelDone, source, col){
    col = col || SELLER_Q;
    const bySku = {};
    items.forEach(it => { const k = it.sku.trim().toLowerCase(); (bySku[k] = bySku[k] || []).push(it); });
    for(const k of Object.keys(bySku)){
      const first = bySku[k][0];
      const ref = u(uid).collection(col).doc(queueDocId(first.sku));
      try{
        await db.runTransaction(async tx => {
          const snap = await tx.get(ref);
          const data = snap.exists ? snap.data() : { sku: first.sku, marketplace: first.marketplace, firstSeen: today(), pending: {} };
          data.pending = data.pending || {};
          bySku[k].forEach(it => {
            const cur = data.pending[it.key];
            if(cur){ if(labelDone) cur.labelDone = true; }
            else data.pending[it.key] = { key: it.key, packKey: it.packKey, marketplace: it.marketplace, sku: it.sku, qty: it.qty, labelDone: !!labelDone, printedAt: today() };
          });
          const list = Object.values(data.pending);
          data.labelCount = list.length;
          data.unitCount = list.reduce((a, x) => a + (x.qty || 0), 0);
          data.marketplaces = [...new Set(list.map(x => x.marketplace))];
          data.lastSeen = today();
          data.status = 'UNMAPPED';
          data.source = source || data.source || '';
          data.updatedAt = FV().serverTimestamp();
          tx.set(ref, data);
        });
      }catch(err){ console.error('Could not queue unmapped SKU ' + first.sku + ':', err); }
    }
  }
  /* Deducts everything queued under one doc for `product`, then deletes it.
     pkg = the product's buyerProductPackaging assignment (or null),
     sizeName(col, id) = display name lookup for history notes. */
  /* opts.col = which queue (default Seller); opts.buyerMapping = the buyer
     product to deduct instead of a Seller product. */
  async function settleQueued(uid, docId, product, pkg, sizeName, opts){
    opts = opts || {};
    const ref = u(uid).collection(opts.col || SELLER_Q).doc(docId);
    const snap = await ref.get();
    const out = { labels: 0, units: 0, already: 0, packing: 0, stickers: 0 };
    if(!snap.exists) return out;
    const pending = Object.values(snap.data().pending || {}).map(p => ({
      ...p, key: p.key || p.sellerHash, packKey: p.packKey || p.packHash   // older queue entries
    }));
    const stickersBySize = {};   // label size → shipment labels (each label's own platform)
    for(const it of pending){
      const r = opts.buyerMapping
        ? await buyerProductOnce(uid, it, opts.buyerMapping, 'queue')
        : await sellerProductOnce(uid, it, product, 'queue');
      if(r === 'deducted'){ out.labels++; out.units += it.qty; } else out.already++;
      const ip = pkgForPlatform(pkg, it.marketplace);   // sizes for THIS label's platform
      if(ip && ip.packagingSizeId && await packingOnce(uid, it, ip.packagingSizeId, sizeName('buyerPackagingSizes', ip.packagingSizeId), `Catch-up — ${it.marketplace} ${it.sku}`)) out.packing++;
      if(ip && ip.labelSizeId && !it.labelDone) (stickersBySize[ip.labelSizeId] = stickersBySize[ip.labelSizeId] || new Set()).add(it.packKey || it.key);
    }
    out.stickers = 0;
    for(const sizeId of Object.keys(stickersBySize)){
      const n = stickersBySize[sizeId].size;
      await adjustSize(uid, 'buyerLabelSizes', sizeId, -n, { sizeName: sizeName('buyerLabelSizes', sizeId), type: 'catch-up', note: `${product.name} — labels printed while unmapped` });
      out.stickers += n;
    }
    await ref.delete();
    return out;
  }

  /* ---------- Returns (seller) — once per item ---------- */
  async function sellerReturnOnce(uid, item, product){
    const marker = u(uid).collection('sellerReturnedLabels').doc(item.key);
    const soldRef = u(uid).collection('processedSellerLabels').doc(item.key);
    const movement = u(uid).collection('stockMovements').doc();
    return db.runTransaction(async tx => {
      if((await tx.get(marker)).exists) return 'already';
      const wasSold = (await tx.get(soldRef)).exists;
      tx.update(u(uid).collection('products').doc(product.id), { stock: FV().increment(item.qty) });
      tx.set(movement, {
        type: 'return-in', productId: product.id, productName: product.name, qty: item.qty, date: today(),
        note: `Return — ${item.marketplace} ${item.sku}${wasSold ? '' : ' (no matching sale on record)'}`, createdAt: FV().serverTimestamp()
      });
      tx.set(marker, { marketplace: item.marketplace, sku: item.sku, qty: item.qty, productId: product.id, wasSold, returnedAt: FV().serverTimestamp() });
      return wasSold ? 'returned' : 'returned-unsold';
    });
  }

  /* ---------- Speed: run async work N at a time (#11) ----------
     Label files with hundreds of labels were processed one Firestore call
     after another. Each once-only step is its own transaction that only
     READS its own marker (stock is changed with an increment, never read),
     so they don't block each other and can safely run in parallel. */
  async function mapLimit(list, limit, fn){
    const out = new Array(list.length);
    let next = 0;
    async function worker(){
      while(next < list.length){ const i = next++; out[i] = await fn(list[i], i); }
    }
    await Promise.all(Array.from({ length: Math.min(limit, list.length) }, worker));
    return out;
  }

  /* ---------- Undo last print (#8) ----------
     A print records exactly what it changed in users/{uid}/printLog:
       product: [{ side:'seller'|'buyer', key, id, name, qty }]
       packing: [{ packKey, sizeId, sizeName }]
       labels:  [{ sizeId, sizeName, qty }]
       queued:  [{ col, sku, key }]      (unmapped labels added to a list)
     Undo reverses each one — removing its "already counted" marker too, so a
     corrected reprint is counted fresh. Each product/packing reversal is its
     own transaction and only happens if the marker is still there, so undo
     can never add stock back twice. */
  async function savePrintRecord(uid, rec){
    const ref = u(uid).collection('printLog').doc();
    await ref.set({ ...rec, undone: false, createdAt: FV().serverTimestamp(), date: today() });
    return ref.id;
  }
  async function lastPrintRecord(uid){
    const snap = await u(uid).collection('printLog').orderBy('createdAt', 'desc').limit(1).get();
    if(!snap.docs.length) return null;
    const d = snap.docs[0];
    return { id: d.id, ...d.data() };
  }
  async function undoPrint(uid, recId){
    const recRef = u(uid).collection('printLog').doc(recId);
    const rec = (await recRef.get()).data();
    if(!rec || rec.undone) return null;
    const out = { units: 0, packing: 0, labels: 0 };
    for(const p of rec.product || []){
      const markerCol = p.side === 'buyer' ? 'buyerProcessedLabels' : 'processedSellerLabels';
      const stockRef = p.side === 'buyer' ? u(uid).collection('buyerSkuMappings').doc(p.id) : u(uid).collection('products').doc(p.id);
      const movRef = u(uid).collection(p.side === 'buyer' ? 'buyerStockMovements' : 'stockMovements').doc();
      const marker = u(uid).collection(markerCol).doc(p.key);
      const did = await db.runTransaction(async tx => {
        if(!(await tx.get(marker)).exists) return false;
        tx.delete(marker);
        tx.update(stockRef, { stock: FV().increment(p.qty) });
        tx.set(movRef, p.side === 'buyer'
          ? { type: 'undo-print', mappingId: p.id, productName: p.name, qty: p.qty, date: today(), note: 'Undo last print', createdAt: FV().serverTimestamp() }
          : { type: 'undo-print', productId: p.id, productName: p.name, qty: p.qty, date: today(), note: 'Undo last print', createdAt: FV().serverTimestamp() });
        return true;
      });
      if(did) out.units += p.qty;
    }
    for(const k of rec.packing || []){
      const marker = u(uid).collection('packagingConsumedLabels').doc(k.packKey);
      const did = await db.runTransaction(async tx => {
        if(!(await tx.get(marker)).exists) return false;
        tx.delete(marker);
        tx.update(u(uid).collection('buyerPackagingSizes').doc(k.sizeId), { stock: FV().increment(1) });
        return true;
      });
      if(did){ out.packing++; await logSize(uid, 'buyerPackagingSizes', k.sizeId, k.sizeName, 1, 'undo', 'Undo last print'); }
    }
    for(const l of rec.labels || []){
      if(await adjustSize(uid, 'buyerLabelSizes', l.sizeId, l.qty, { sizeName: l.sizeName, type: 'undo', note: 'Undo last print' })) out.labels += l.qty;
    }
    for(const q of rec.queued || []){
      const ref = u(uid).collection(q.col).doc(queueDocId(q.sku));
      try{
        await db.runTransaction(async tx => {
          const snap = await tx.get(ref);
          if(!snap.exists) return;
          const data = snap.data();
          if(!data.pending || !data.pending[q.key]) return;
          delete data.pending[q.key];
          const list = Object.values(data.pending);
          if(!list.length){ tx.delete(ref); return; }
          data.labelCount = list.length;
          data.unitCount = list.reduce((a, x) => a + (x.qty || 0), 0);
          tx.set(ref, data);
        });
      }catch(err){ console.error('Undo: could not remove queued label', err); }
    }
    await recRef.set({ undone: true, undoneAt: FV().serverTimestamp() }, { merge: true });
    return out;
  }

  /* ---------- Monthly Reconciliation ↔ labels & returns (#9) ----------
     A marketplace report row carries the ORDER ID, so it gets the same
     shipment key a printed label gets (labelKey). Then:
       delivered row → skipped if that shipment was already deducted
                       (label printed / earlier upload); else deducted + marked.
       return row    → skipped only if that return was already added back
                       (Returns box / earlier upload); else added back + marked.
     Re-uploading the same report therefore changes nothing the second time.
     rows: [{ marketplace, sku, orderId, qty, isReturn }]  side: 'seller'|'buyer'
     Adds to each row: key (null = no order ID → old behaviour) and
     status: sales 'new' | 'already'; returns 'addback' | 'netted' | 'already'. */
  /* How a marketplace report status counts (Meesho "Reason for Credit
     Entry", Flipkart "Order Status"):
       CANCELLED                        → 'cancel' (counts 0)
       anything with RTO / RETURN       → 'return' (e.g. RTO_DELIVERED is a return,
                                           even though it says "delivered")
       DELIVERED / EXCHANGED            → 'sold'   (e.g. DOOR_STEP_EXCHANGED)
       LOST / MISSING / DAMAGED         → 'sold'   (the parcel is gone — never added back to stock)
       any other non-empty status       → 'return' (RTO_LOCKED …)
       empty                            → null     (row ignored) */
  function reconStatusKind(status){
    const s = String(status == null ? '' : status).trim().toUpperCase();
    if(!s) return null;
    if(/CANCEL/.test(s)) return 'cancel';
    if(/RTO|RETURN/.test(s)) return 'return';
    if(/DELIVER|EXCHANGE/.test(s)) return 'sold';
    // LOST / missing / damaged in transit: the parcel is NOT coming back to your shelf, so it must
    // never be added back to stock — it stays a sale (stock out); any compensation shows in the money.
    if(/LOST|MISSING|DAMAG|STOLEN|UNTRACE/.test(s)) return 'sold';
    return 'return';
  }
  /* Which kind of return a returned row is (only called for rows reconStatusKind() calls 'return'):
       'rto'    — never delivered: RTO / courier return / undelivered / rejected at the door
       'return' — delivered, then sent back by the customer (customer return)
     extra = an optional "Return Type" column (Flipkart: courier_return / customer_return). */
  function reconReturnType(status, extra){
    const s = (String(status == null ? '' : status) + ' ' + String(extra == null ? '' : extra)).toUpperCase();
    if(/CUSTOMER[_ ]?RETURN/.test(s)) return 'return';
    if(/RTO|COURIER[_ ]?RETURN|UNDELIVER|NOT[_ ]?DELIVER|REJECT/.test(s)) return 'rto';
    return 'return';
  }
  /* One order can appear on several rows of a Meesho payment file (e.g. an
     advance "Shipped" payment row and a later "Return" adjustment row, or a
     "Return" row plus a blank-status row). Counting each row would count
     one parcel twice — so rows are collapsed to ONE per (order ID + SKU),
     keeping the most final status:
       RTO / RETURN  >  CANCELLED  >  DELIVERED / EXCHANGED  >  other  >  blank */
  function reconStatusRank(status){
    const s = String(status == null ? '' : status).trim().toUpperCase();
    if(!s) return 0;
    if(/RTO|RETURN/.test(s)) return 5;
    if(/CANCEL/.test(s)) return 4;
    if(/DELIVER|EXCHANGE/.test(s)) return 3;
    return 2;
  }
  function collapseReconRows(rows, orderIdx, statusIdx, skuIdx){
    if(orderIdx == null || orderIdx < 0) return rows;
    const best = new Map(), out = [];
    rows.forEach(row => {
      const id = String(row[orderIdx] ?? '').trim();
      if(!id){ out.push(row); return; }
      const k = id + '|' + String(row[skuIdx] ?? '').trim().toLowerCase();
      const cur = best.get(k);
      if(!cur || reconStatusRank(row[statusIdx]) > reconStatusRank(cur[statusIdx])) best.set(k, row);
    });
    return out.concat([...best.values()]);
  }
  function reconCols(side){
    return side === 'buyer'
      ? { sold: 'buyerProcessedLabels', ret: 'buyerReturnedLabels' }
      : { sold: 'processedSellerLabels', ret: 'sellerReturnedLabels' };
  }
  async function linkReconRows(uid, side, rows){
    const cols = reconCols(side);
    rows.forEach(r => {
      const id = r.orderId ? shipmentIdFromText(String(r.orderId), r.marketplace) : null;
      r.key = id ? labelKey(r.marketplace, r.sku, String(r.orderId)) : null;
    });
    const linked = rows.filter(r => r.key);
    const soldKeys = [...new Set(linked.map(r => r.key))];
    const soldExists = {}, retExists = {};
    if(typeof db.getAll === 'function'){
      // Bulk read — a few requests for thousands of orders.
      const soldSnaps = await db.getAll(soldKeys.map(k => u(uid).collection(cols.sold).doc(k)));
      const retSnaps = await db.getAll(soldKeys.map(k => u(uid).collection(cols.ret).doc(k)));
      soldKeys.forEach((k, i) => { soldExists[k] = soldSnaps[i].exists; retExists[k] = retSnaps[i].exists; });
    } else {
      await mapLimit(soldKeys, 12, async k => {
        soldExists[k] = (await u(uid).collection(cols.sold).doc(k).get()).exists;
        retExists[k] = (await u(uid).collection(cols.ret).doc(k).get()).exists;
      });
    }
    // Sales: 'new' (deduct now) or 'already' (deducted before / listed twice).
    // Returns — Total orders − Returns = Actual sales:
    //   'already' — this return was added back before
    //   'addback' — the order WAS deducted when it left (label printed, an
    //               earlier upload, or a sale row in this same file), so the
    //               item physically came back: add it to stock again
    //   'netted'  — the order was never deducted: it went out and came back,
    //               so no stock change; it only reduces "actual sales"
    const seen = new Set(), soldNow = new Set();
    linked.filter(r => !r.isReturn).forEach(r => {
      if(soldExists[r.key] || seen.has('S|' + r.key)) r.status = 'already';
      else { r.status = 'new'; seen.add('S|' + r.key); soldNow.add(r.key); }
    });
    linked.filter(r => r.isReturn).forEach(r => {
      if(retExists[r.key] || seen.has('R|' + r.key)) { r.status = 'already'; return; }
      seen.add('R|' + r.key);
      r.status = (soldExists[r.key] || soldNow.has(r.key)) ? 'addback' : 'netted';
    });
    return rows;
  }
  /* Writes the markers for rows applied as 'new' (so a later label print,
     Returns box or re-upload sees them). targetId = productId / mappingId. */
  async function markReconRows(uid, side, rows, targetId, source){
    const cols = reconCols(side);
    const todo = rows.filter(r => r.key && (r.status === 'new' || r.status === 'addback' || r.status === 'netted'));
    for(let i = 0; i < todo.length; i += 400){
      const batch = db.batch();
      todo.slice(i, i + 400).forEach(r => {
        batch.set(u(uid).collection(r.isReturn ? cols.ret : cols.sold).doc(r.key), {
          marketplace: r.marketplace, sku: r.sku, qty: r.qty, [side === 'buyer' ? 'mappingId' : 'productId']: targetId,
          source: source || 'reconciliation', processedAt: FV().serverTimestamp()
        }, { merge: true });
      });
      await batch.commit();
    }
  }

  /* ---------- Monthly reconciliation aggregator (Seller + Buyer pages) ----------
     Your method: TOTAL ORDERS − RETURNS = ACTUAL SALES, and stock goes down by
     actual sales. Per report SKU:
       orders      every non-cancelled order row in the file
       returns     returned / RTO rows in the file
       actualSales orders − returns
       soldAlready actual sales already deducted before (labels, earlier upload)
       stockOut    actual sales to deduct NOW   (soldQty)
       addBack     returns of orders deducted when they left → back into stock (returnedQty)
       netted      returns of orders never deducted → no stock change
       netChange   addBack − stockOut  (what the stock actually changes by)
     Rows with an order ID are matched to earlier labels/uploads (linkReconRows);
     rows without one: sale = deduct, return = netted. */
  function reconAggregator(){
    const agg = new Map(), held = [];
    // One entry per platform + SKU: the same code can be a different product
    // on another platform.
    const entry = (raw, mk) => {
      const k = (mk || '') + '|' + String(raw).toLowerCase();
      if(!agg.has(k)) agg.set(k, { displayKey: raw, marketplace: mk || '', orders: 0, returns: 0, soldAlready: 0, retAlready: 0, stockOut: 0, addBack: 0, netted: 0, nettedNoKey: 0, forcedAdd: 0, cancelled: 0, linkedRows: [], rows: [] });
      return agg.get(k);
    };
    return {
      // money (optional): { settle, gst } — what the marketplace paid for this order line, and its GST %
      sold(raw, qty, mk, orderId, money){
        if(!raw) return;
        if(orderId && mk) held.push({ marketplace: mk, sku: raw, orderId, qty, isReturn: false, money: money || null });
        else { const e = entry(raw, mk); e.orders += qty; e.stockOut += qty; }
      },
      ret(raw, qty, mk, orderId, money, retType){
        if(!raw) return;
        if(orderId && mk) held.push({ marketplace: mk, sku: raw, orderId, qty, isReturn: true, retType: retType || 'return', money: money || null });
        else { const e = entry(raw, mk); e.orders += qty; e.returns += qty; e.nettedNoKey += qty; }
      },
      cancel(raw, qty, mk){ if(raw) entry(raw, mk).cancelled += qty; },
      // opts.addAllReturns: every Return / RTO unit goes back into stock — even when this system never
      // deducted that order (default off = the old rule: only orders that were deducted come back).
      // Safe to repeat: a return already added (marker) is never added twice.
      async finish(uid, side, opts){
        const addAll = !!(opts && opts.addAllReturns);
        if(held.length){
          await linkReconRows(uid, side, held);
          held.forEach(r => {
            const e = entry(r.sku, r.marketplace);
            e.orders += r.qty;
            if(!r.isReturn){
              if(r.status === 'already') e.soldAlready += r.qty;
              else { e.stockOut += r.qty; if(r.key) e.linkedRows.push(r); }
            } else {
              e.returns += r.qty;
              if(r.status === 'already') e.retAlready += r.qty;
              else if(r.status === 'addback'){ e.addBack += r.qty; e.linkedRows.push(r); }
              else if(addAll){ r.status = 'addback'; r.forced = true; e.addBack += r.qty; e.forcedAdd += r.qty; if(r.key) e.linkedRows.push(r); }
              else { e.netted += r.qty; if(r.key) e.linkedRows.push(r); }
            }
            // every order line with an order ID is kept for the profit calculation
            if(r.key) e.rows.push({ key: r.key, marketplace: r.marketplace, sku: r.sku, orderId: r.orderId, qty: r.qty, isReturn: r.isReturn, retType: r.isReturn ? (r.retType || 'return') : '', status: r.status, money: r.money });
          });
        }
        // returns / RTO rows with no order ID can't be matched to an earlier deduction
        agg.forEach(e => { if(addAll){ e.addBack += e.nettedNoKey; e.forcedAdd += e.nettedNoKey; } else e.netted += e.nettedNoKey; });
        return [...agg.values()].map(e => ({
          rawKey: String(e.displayKey).toLowerCase(), marketplace: e.marketplace, displayKey: e.displayKey, orders: e.orders, returns: e.returns, actualSales: e.orders - e.returns,
          soldAlready: e.soldAlready, retAlready: e.retAlready, netted: e.netted, cancelledQty: e.cancelled,
          soldQty: e.stockOut, returnedQty: e.addBack, alreadyQty: e.soldAlready + e.retAlready,
          netChange: e.addBack - e.stockOut, linkedRows: e.linkedRows, forcedAdd: e.forcedAdd, rows: e.rows
        })).filter(r => r.orders || r.cancelledQty).sort((a, b) => b.orders - a.orders);
      }
    };
  }


  /* ---------- Monthly profit (from the reconciliation upload) ----------
     Per order line:  profit = revenue − cost of goods
       revenue  what the marketplace paid for the order (its "settlement" amount — already net of
                commission, shipping, fees, returns), with the GST removed (÷ (1 + GST%)) because
                that GST is collected for the government, not earned. Turn the removal off to see cash.
       cost     units sold × cost per unit (ex-GST: the GST you paid the seller comes back as input credit).
       return / RTO  the settlement is usually a deduction (negative) → it lowers profit; the goods are
                back on your shelf, so the cost already charged when it was sold is given back (credited).
       RETURN CHARGES  what a returned order cost you: the revenue lost on it after any earlier sale of the same
                order is set against it (so the return of an order sold last month shows only the fees, not
                the sale being reversed). Positive number = money lost. Kept per order, month, product, state.
     One record per order line per month (users/{uid}/buyerProfitOrders/{month}_{orderKey}) plus a marker per
     order (…ProfitCosted/{orderKey}: sold / returned once, ever) — so uploading the same report again, or an
     order that shows up in two months' files, is never counted twice. The month totals
     (…MonthlyProfit/{month}) are always rebuilt from the order records. */
  const PCOL = side => side === 'buyer'
    ? { rows: 'buyerProfitOrders', mark: 'buyerProfitCosted', months: 'buyerMonthlyProfit' }
    : { rows: 'sellerProfitOrders', mark: 'sellerProfitCosted', months: 'sellerMonthlyProfit' };
  const r2 = n => Math.round((Number(n) || 0) * 100) / 100;
  async function bulkGet(refs){
    if(!refs.length) return [];
    if(typeof db.getAll === 'function') return db.getAll(refs);
    const out = new Array(refs.length);
    await mapLimit(refs.map((r, i) => i), 12, async i => { out[i] = await refs[i].get(); });
    return out;
  }
  /* Totals per month / product / platform / state. returnUnits = ALL returned units; split into
     custReturnUnits (customer returns), rtoUnits (RTO) and unknownReturnUnits (recorded before the type was kept). */
  const blankTotals = () => ({ soldUnits: 0, returnUnits: 0, custReturnUnits: 0, rtoUnits: 0, unknownReturnUnits: 0,
    revenue: 0, cogs: 0, profit: 0, returnCharges: 0, custReturnCharges: 0, rtoCharges: 0, unknownReturnCharges: 0 });
  function addLine(x, r){
    const ch = r.returnCharge || 0;
    if(r.kind === 'sold') x.soldUnits += r.qty;
    else {
      x.returnUnits += r.qty;
      if(r.retType === 'rto'){ x.rtoUnits += r.qty; x.rtoCharges += ch; }
      else if(r.retType === 'return'){ x.custReturnUnits += r.qty; x.custReturnCharges += ch; }
      else { x.unknownReturnUnits += r.qty; x.unknownReturnCharges += ch; }
    }
    x.revenue += r.revenue; x.cogs += r.cogs; x.profit += r.profit; x.returnCharges += ch;
  }
  // lines: [{ key, qty, isReturn, retType ('rto' | 'return'), settle, gstRate, mappingId, productName, marketplace, sku, orderId, costUnit }]
  // opts : { removeGst (default true), defaultGst (default 5) }   — read-only: nothing is written here.
  async function computeProfit(uid, side, month, lines, opts){
    opts = opts || {};
    const c = PCOL(side), gstOn = opts.removeGst !== false, defG = Number.isFinite(opts.defaultGst) ? opts.defaultGst : 5;
    const keyed = (lines || []).filter(l => l.key);
    const money = keyed.filter(l => l.settle != null && isFinite(l.settle));
    const noMoney = keyed.length - money.length;
    const ids = money.map(l => month + '_' + l.key);
    const uniqKeys = [...new Set(money.map(l => l.key))];
    const [docSnaps, markSnaps] = await Promise.all([
      bulkGet(ids.map(id => u(uid).collection(c.rows).doc(id))),
      bulkGet(uniqKeys.map(k => u(uid).collection(c.mark).doc(k)))
    ]);
    const mark = {};                                           // in-memory view of the markers, updated as lines are taken
    uniqKeys.forEach((k, i) => { mark[k] = markSnaps[i].exists ? JSON.parse(JSON.stringify(markSnaps[i].data())) : {}; });
    const rows = [], touched = {}, patch = []; let already = 0;
    // sold rows first so a return of the same order in the same file sees its cost
    const order = money.map((l, i) => i).sort((a, b) => (money[a].isReturn ? 1 : 0) - (money[b].isReturn ? 1 : 0));
    order.forEach(i => {
      const l = money[i], id = ids[i], m = mark[l.key];
      if(docSnaps[i].exists) {
        already++;
        // recorded before return types were kept → fill in RTO / customer return now (nothing else changes)
        const old = docSnaps[i].data();
        if(l.isReturn && l.retType && old.kind === 'return' && !old.retType) patch.push({ id, month, retType: l.retType });
        return;
      }
      const g = Number.isFinite(l.gstRate) && l.gstRate >= 0 ? l.gstRate : defG;
      const revenue = r2(gstOn ? l.settle / (1 + g / 100) : l.settle);
      let cogs = 0, returnCharge = 0;
      if(!l.isReturn){
        if(m.sold){ already++; return; }                       // this order was already counted (this or another month)
        cogs = r2((l.costUnit || 0) * l.qty);
        m.sold = { month, cogs, qty: l.qty, mappingId: l.mappingId || null, revenue };
      } else {
        if(m.ret){ already++; return; }
        if(m.sold && m.sold.qty){ cogs = -r2(m.sold.cogs * Math.min(1, l.qty / m.sold.qty)); }   // goods are back → cost given back
        returnCharge = r2(Math.max(0, -(revenue + ((m.sold && m.sold.revenue) || 0))));          // the revenue actually lost on this order
        m.ret = { month, qty: l.qty };
      }
      touched[l.key] = true;
      rows.push({ id, month, key: l.key, marketplace: l.marketplace || '', sku: l.sku || '', orderId: l.orderId || '', mappingId: l.mappingId || '',
        productName: l.productName || '', qty: l.qty, kind: l.isReturn ? 'return' : 'sold', retType: l.isReturn ? (l.retType || '') : '', settle: r2(l.settle), gstRate: g, gstRemoved: gstOn,
        state: l.state || '', revenue, costUnit: r2(l.costUnit || 0), cogs, returnCharge, profit: r2(revenue - cogs) });
    });
    const T = blankTotals();
    rows.forEach(r => addLine(T, r));
    Object.keys(T).forEach(k => { T[k] = r2(T[k]); });
    return { rows, already, noMoney, patch, totals: T, markers: Object.keys(touched).map(k => ({ key: k, data: mark[k] })) };
  }
  async function rebuildMonth(uid, side, month){
    const c = PCOL(side);
    const snap = await u(uid).collection(c.rows).where('month', '==', month).get();
    const blank = blankTotals;
    const M = Object.assign({ month, orderLines: 0, byProduct: {}, byPlatform: {}, byState: {} }, blank());
    snap.docs.forEach(d => {
      const r = d.data();
      M.orderLines++;
      const pk = r.mappingId || ('n_' + String(r.productName || r.sku).toLowerCase().replace(/[^a-z0-9]+/g, '_'));
      const P = M.byProduct[pk] = M.byProduct[pk] || Object.assign({ name: r.productName || r.sku }, blank());
      const K = M.byPlatform[r.marketplace || 'OTHER'] = M.byPlatform[r.marketplace || 'OTHER'] || blank();
      const sk = r.state || 'Unknown';
      const S = M.byState[sk] = M.byState[sk] || blank();
      [M, P, K, S].forEach(x => addLine(x, r));
    });
    const fin = x => { ['revenue', 'cogs', 'profit', 'returnCharges', 'custReturnCharges', 'rtoCharges', 'unknownReturnCharges'].forEach(k => { x[k] = r2(x[k]); }); x.margin = x.revenue > 0 ? Math.round(x.profit / x.revenue * 1000) / 10 : 0; };
    fin(M); Object.values(M.byProduct).forEach(fin); Object.values(M.byPlatform).forEach(fin); Object.values(M.byState).forEach(fin);
    M.updatedAt = FV().serverTimestamp();
    await u(uid).collection(c.months).doc(month).set(M);
    return M;
  }
  /* Fills in the customer STATE on profit records that were saved without one (e.g. a payment file was
     uploaded first, the Orders report that carries "Customer State" later). Matched by order key through the
     order markers; only records with NO state yet are touched. pairs: [{ key, state }] */
  async function enrichStates(uid, side, pairs){
    const c = PCOL(side), want = {};
    (pairs || []).forEach(p => { if(p.key && p.state) want[p.key] = p.state; });
    const keys = Object.keys(want);
    if(!keys.length) return { updated: 0, months: [] };
    const markSnaps = await bulkGet(keys.map(k => u(uid).collection(c.mark).doc(k)));
    const refs = [];
    keys.forEach((k, i) => {
      if(!markSnaps[i].exists) return;
      const m = markSnaps[i].data(), months = new Set([m.sold && m.sold.month, m.ret && m.ret.month].filter(Boolean));
      months.forEach(mo => refs.push({ key: k, month: mo, ref: u(uid).collection(c.rows).doc(mo + '_' + k) }));
    });
    const snaps = await bulkGet(refs.map(r => r.ref));
    const todo = refs.filter((r, i) => snaps[i].exists && !snaps[i].data().state);
    for(let i = 0; i < todo.length; i += 400){
      const batch = db.batch();
      todo.slice(i, i + 400).forEach(r => batch.update(r.ref, { state: want[r.key] }));
      await batch.commit();
    }
    const months = [...new Set(todo.map(r => r.month))];
    for(const mo of months) await rebuildMonth(uid, side, mo);
    return { updated: todo.length, months };
  }
  // Computes, writes the order records + markers, rebuilds the month totals.
  async function recordProfit(uid, side, month, lines, opts){
    const c = PCOL(side), res = await computeProfit(uid, side, month, lines, opts);
    for(let i = 0; i < res.rows.length; i += 200){
      const batch = db.batch();
      res.rows.slice(i, i + 200).forEach(r => {
        const { id, ...data } = r;
        batch.set(u(uid).collection(c.rows).doc(id), { ...data, createdAt: FV().serverTimestamp() });
      });
      await batch.commit();
    }
    for(let i = 0; i < res.markers.length; i += 400){
      const batch = db.batch();
      res.markers.slice(i, i + 400).forEach(m => batch.set(u(uid).collection(c.mark).doc(m.key), m.data, { merge: true }));
      await batch.commit();
    }
    for(let i = 0; i < res.patch.length; i += 400){
      const batch = db.batch();
      res.patch.slice(i, i + 400).forEach(p => batch.update(u(uid).collection(c.rows).doc(p.id), { retType: p.retType }));
      await batch.commit();
    }
    const months = new Set(res.patch.map(p => p.month));
    if(res.rows.length) months.add(month);
    let month$ = null;
    for(const mo of months){ const M = await rebuildMonth(uid, side, mo); if(mo === month) month$ = M; }
    return { ...res, month: month$, typed: res.patch.length };
  }
  /* Cost per unit (ex-GST) of each stock product, best source first:
       manual   — costPrice typed on the product (Buyer SKU Master / the reconciliation table)
       purchases— weighted average of what you were invoiced (your auto-created purchases)
       catalogue— the seller's current price for the product you buy from them
       missing  — none of the above → 0, flagged so you can type it
     mappings: [{ id, costPrice, linkType, sellerId, productId }] */
  async function unitCosts(uid, mappings){
    const out = {}, sum = {};
    try{
      const snap = await u(uid).collection('buyerPurchases').get();
      snap.docs.forEach(d => (d.data().items || []).forEach(it => {
        const id = it.linkedSkuMappingId; if(!id) return;
        const qty = Number(it.qty) || 0; if(qty <= 0) return;
        const taxable = it.taxable != null && Number(it.taxable) > 0 ? Number(it.taxable) : qty * (Number(it.rate) || 0);
        const a = sum[id] = sum[id] || { t: 0, q: 0 }; a.t += taxable; a.q += qty;
      }));
    }catch(e){ console.warn('purchase history unavailable for cost', e); }
    for(const m of mappings){
      if(Number(m.costPrice) > 0){ out[m.id] = { cost: r2(m.costPrice), source: 'manual' }; continue; }
      if(sum[m.id] && sum[m.id].q > 0 && sum[m.id].t > 0){ out[m.id] = { cost: r2(sum[m.id].t / sum[m.id].q), source: 'purchases' }; continue; }
      if(m.linkType !== 'OWN' && m.sellerId && m.productId){
        try{
          const ps = await db.collection('users').doc(m.sellerId).collection('products').doc(m.productId).get();
          if(ps.exists && Number(ps.data().price) > 0){ out[m.id] = { cost: r2(ps.data().price), source: 'catalogue' }; continue; }
        }catch(e){ /* not visible to this buyer */ }
      }
      out[m.id] = { cost: 0, source: 'missing' };
    }
    return out;
  }

  /* ---------- Captured order → customer state ----------
     While labels are read / printed, the customer's STATE is read off each label (extractCustomerState) and kept as one
     small record per ORDER: users/{uid}/{buyer|seller}OrderCaptures/{packKey} = { marketplace, orderId, state, stateCode, pin, month }.
     Payment reports carry no customer state, so when one is uploaded the profit engine looks the state up here
     (state-wise selling / returns / profit). These records are only a staging area: "Clear captured orders" deletes them
     to free database space, and everything already worked out — month totals, state-wise figures — stays, because it is
     stored separately in …MonthlyProfit. items: [{ marketplace, packKey, orderId?, text?, cap? }] */
  const CAPCOL = side => (side === 'buyer' ? 'buyerOrderCaptures' : 'sellerOrderCaptures');
  async function captureOrders(uid, side, items){
    const by = new Map();
    (items || []).forEach(it => {
      if(!it || !it.packKey || by.has(it.packKey)) return;
      const cap = it.cap || (it.text && typeof extractCustomerState === 'function' ? extractCustomerState(it.text) : null);
      if(!cap || !cap.state) return;                                            // no state read → nothing worth storing
      const orderId = it.orderId || (it.text && typeof shipmentIdFromText === 'function' ? shipmentIdFromText(it.text, it.marketplace) : '') || '';
      by.set(it.packKey, { marketplace: it.marketplace || '', orderId, state: cap.state, stateCode: cap.stateCode || '', pin: cap.pin || '' });
    });
    const keys = [...by.keys()];
    if(!keys.length) return { written: 0, known: 0 };
    const col = u(uid).collection(CAPCOL(side)), snaps = await bulkGet(keys.map(k => col.doc(k)));
    const fresh = keys.filter((k, i) => !(snaps[i].exists && snaps[i].data().state === by.get(k).state));
    const month = new Date().toISOString().slice(0, 7);
    for(let i = 0; i < fresh.length; i += 400){
      const batch = db.batch();
      fresh.slice(i, i + 400).forEach(k => batch.set(col.doc(k), Object.assign({ month, createdAt: FV().serverTimestamp() }, by.get(k))));
      await batch.commit();
    }
    return { written: fresh.length, known: keys.length - fresh.length };
  }
  // orders: [{ marketplace, orderId }] → { packKey: { state, stateCode } } for the ones that were captured
  async function capturedStates(uid, side, orders){
    const keys = [...new Set((orders || []).filter(o => o && o.orderId).map(o => packingKey(o.marketplace, String(o.orderId))))];
    if(!keys.length) return {};
    const col = u(uid).collection(CAPCOL(side)), snaps = await bulkGet(keys.map(k => col.doc(k))), out = {};
    keys.forEach((k, i) => { if(snaps[i].exists){ const d = snaps[i].data(); out[k] = { state: d.state, stateCode: d.stateCode || '' }; } });
    return out;
  }
  // Fills `state` on every item that has none, from the captured labels. items: [{ marketplace | platform, orderId, state }] (mutated).
  async function applyCapturedStates(uid, side, items){
    const caps = await capturedStates(uid, side, (items || []).filter(x => !x.state).map(x => ({ marketplace: x.marketplace || x.platform, orderId: x.orderId })));
    let filled = 0;
    (items || []).forEach(x => {
      if(x.state || !x.orderId) return;
      const c = caps[packingKey(x.marketplace || x.platform, String(x.orderId))];
      if(c && c.state){ x.state = c.state; filled++; }
    });
    return filled;
  }
  // how many captured orders are stored (stops counting at `max` so a huge pile never makes the page slow)
  async function captureCount(uid, side, max){
    max = max || 1000;
    const snap = await u(uid).collection(CAPCOL(side)).limit(max + 1).get();
    return { n: Math.min(snap.docs.length, max), more: snap.docs.length > max };
  }
  // Deletes captured orders (all, or only those captured BEFORE opts.beforeMonth 'YYYY-MM'). Month totals are never touched.
  async function clearCaptures(uid, side, opts){
    opts = opts || {};
    const col = u(uid).collection(CAPCOL(side));
    let deleted = 0;
    for(let round = 0; round < 500; round++){
      const q = opts.beforeMonth ? col.where('month', '<', opts.beforeMonth).limit(400) : col.limit(400);
      const snap = await q.get();
      if(!snap.docs.length) break;
      const batch = db.batch();
      snap.docs.forEach(d => batch.delete(col.doc(d.id)));
      await batch.commit();
      deleted += snap.docs.length;
    }
    return { deleted };
  }

  /* ---------- Reorder suggestions (#7) ----------
     From the last `days` days of movements: average sold per day, days of
     stock left, and how many to order to cover `coverDays` more days.
     items: [{ id, name, stock }]   sold: { id: qtySoldInWindow } */
  function reorderRows(items, sold, days, coverDays){
    return items.map(it => {
      const perDay = (sold[it.id] || 0) / days;
      const stock = it.stock || 0;
      const daysLeft = perDay > 0 ? stock / perDay : Infinity;
      const orderQty = perDay > 0 ? Math.max(0, Math.ceil(perDay * coverDays - stock)) : 0;
      const status = perDay <= 0 ? 'no-sales' : daysLeft < 7 ? 'now' : daysLeft < 14 ? 'soon' : 'ok';
      return { ...it, soldWindow: sold[it.id] || 0, perDay, daysLeft, orderQty, status };
    }).filter(r => r.perDay > 0)
      .sort((a, b) => a.daysLeft - b.daysLeft);
  }
  function daysAgo(n){ const d = new Date(); d.setDate(d.getDate() - n); return d.toISOString().slice(0, 10); }
  /* Units used per item over the last `days` days, from a movement log.
     col: stockMovements | buyerStockMovements | sizeStockMovements
     idField: productId | mappingId | sizeId
     Counts sales/prints as usage and subtracts undone prints. */
  async function usagePerItem(uid, col, idField, days){
    const USE = { 'sale-out': 1, 'print': 1, 'reprint': 1, 'sell-via-label': 1, 'catch-up': 1, 'undo-print': 1, 'undo': 1 };
    const snap = await u(uid).collection(col).where('date', '>=', daysAgo(days)).get();
    const used = {};
    snap.docs.forEach(d => {
      const m = d.data();
      if(!USE[m.type] || !m[idField]) return;
      used[m[idField]] = (used[m[idField]] || 0) - (Number(m.qty) || 0); // sales are negative, undo positive
    });
    Object.keys(used).forEach(k => { if(used[k] < 0) used[k] = 0; });
    return used;
  }
  /* Shared table body for every "Reorder suggestions" card. */
  function reorderTableHtml(rows, esc, coverDays){
    if(!rows.length) return '<tr><td colspan="7" style="color:var(--muted)">No sales in this period yet — suggestions appear once items start selling.</td></tr>';
    const badge = st => st === 'now' ? '<span class="badge" style="background:#FBE4DE;color:#9E3608">Order now</span>'
      : st === 'soon' ? '<span class="badge" style="background:#FFF1D6;color:#8A5A00">Soon</span>'
      : '<span class="badge" style="background:#D6EFE7;color:#0A5C4F">OK</span>';
    return rows.map(r => `<tr>
      <td>${esc(r.name)}</td><td>${r.stock || 0}</td><td>${r.soldWindow}</td>
      <td>${r.perDay >= 10 ? Math.round(r.perDay) : r.perDay.toFixed(1)}</td>
      <td>${isFinite(r.daysLeft) ? (r.daysLeft < 1 ? '< 1' : Math.floor(r.daysLeft)) : '—'}</td>
      <td><b>${r.orderQty || '—'}</b>${r.orderQty ? ` <span style="color:var(--muted);font-size:11px">(${coverDays} days)</span>` : ''}</td>
      <td>${badge(r.status)}</td></tr>`).join('');
  }

  /* Packing / label size can differ per platform (e.g. Meesho = small bag +
     3×5 label, Flipkart = 10×12 bag + 4×6 label). The packaging record keeps
     a default (packagingSizeId / labelSizeId) plus byPlatform.{MEESHO|…}
     overrides; this returns the sizes to use for one marketplace. */
  function pkgForPlatform(pkg, marketplace){
    if(!pkg) return null;
    const o = (pkg.byPlatform && marketplace && pkg.byPlatform[String(marketplace).toUpperCase()]) || {};
    return Object.assign({}, pkg, {
      packagingSizeId: o.packagingSizeId !== undefined && o.packagingSizeId !== null ? o.packagingSizeId : pkg.packagingSizeId,
      labelSizeId: o.labelSizeId !== undefined && o.labelSizeId !== null ? o.labelSizeId : pkg.labelSizeId,
      fromPlatform: { packaging: o.packagingSizeId != null, label: o.labelSizeId != null }
    });
  }

  global.VLS = { pkgForPlatform, reconAggregator, reconStatusKind, reconReturnType, reconStatusRank, collapseReconRows, SELLER_Q, BUYER_Q, today, mapLimit, savePrintRecord, lastPrintRecord, undoPrint, linkReconRows, markReconRows, reorderRows, daysAgo, usagePerItem, reorderTableHtml, logSize, adjustSize, sellerProductOnce, buyerProductOnce, packingDone, packingOnce, queueDocId, queueUnmapped, settleQueued, sellerReturnOnce, computeProfit, recordProfit, rebuildMonth, enrichStates, unitCosts, captureOrders, capturedStates, applyCapturedStates, captureCount, clearCaptures };
})(window);
