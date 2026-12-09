const test = require('node:test'), assert = require('node:assert');
const fs = require('fs'), path = require('path');
const { JSDOM } = require('jsdom');
function setup(side){
  const html = fs.readFileSync(path.join(__dirname, '..', 'billing', 'order-sheet.html'), 'utf8');
  const inline = html.match(/<script>\n([\s\S]*?)<\/script>/)[1].replace(/auth\.onAuthStateChanged[\s\S]*$/, '');
  const body = html.match(/<body[^>]*>([\s\S]*?)<script src="https:\/\/cdn/)[1];
  const dom = new JSDOM('<body>' + body + '</body>', { runScripts: 'outside-only', url: 'https://visutra.in/billing/order-sheet.html?side=' + side });
  const w = dom.window, store = {}, log = []; w.Element.prototype.scrollIntoView = function(){};
  const inc = n => ({ __inc: n });
  function ref(p){
    return { async get(){ const v = store[p]; return { exists: !!v, id: p.split('/').pop(), data: () => v }; },
      async set(d, o){ store[p] = Object.assign((o && o.merge && store[p]) || {}, d); log.push(['set', p, d]); },
      async update(d){ const cur = store[p] || {}; Object.keys(d).forEach(k => { cur[k] = d[k] && d[k].__inc !== undefined ? (cur[k] || 0) + d[k].__inc : d[k]; }); store[p] = cur; log.push(['update', p, d]); },
      collection(n){ return coll(p + '/' + n); }, doc(id){ return ref(p + '/' + id); } };
  }
  let n = 0;
  function coll(p){ return { doc: id => ref(p + '/' + id), async add(d){ const id = 'n' + (++n); store[p + '/' + id] = d; log.push(['add', p + '/' + id, d]); return { id }; },
    async get(){ const docs = Object.keys(store).filter(k => k.startsWith(p + '/') && !k.slice(p.length + 1).includes('/')).map(k => ({ id: k.split('/').pop(), data: () => store[k] })); return { docs }; } }; }
  w.db = { collection: c => ({ doc: id => ref(c + '/' + id) }) };
  w.firebase = { firestore: { FieldValue: { serverTimestamp: () => 'TS', increment: inc } } };
  w.eval(inline.replace(/\blet (items|recips|osHist|cart|photo|linkOpts|currentUser|me|SIDE|TAB|recvId)\b/g, 'var $1').replace(/\bconst (\$|esc|col)\b/g, 'var $1'));
  return { w, store, log };
}
test('seller: receiving part of an order makes a purchase, raises linked stock, leaves shortfall', async () => {
  const { w, store, log } = setup('seller');
  w.eval("currentUser = { uid: 'U' }; SIDE = 'seller';");
  store['users/U/suppliers/S1'] = { name: 'Sup One' };
  store['users/U/products/P1'] = { stock: 5 };
  w.eval("linkOpts = [{ id: 'PP1', name: 'Cover', hsn: '6307', linkedProductId: 'P1' }];");
  store['users/U/orderSheets/H1'] = { orderNo: 'OS-1', recipientKey: 'S:S1', recipientName: 'Sup One', received: {}, lines: [{ sku: 'A', name: 'Cover', unit: 'PCS', qty: 10, link: 'PP1', rate: 100, gstRate: 18, priceMode: 'incl' }, { sku: 'B', name: 'Bag', unit: 'PCS', qty: 4, link: '', rate: 0, gstRate: 0, priceMode: 'incl' }] };
  w.eval("osHist = [{ id: 'H1', orderNo: 'OS-1', recipientKey: 'S:S1', recipientName: 'Sup One', received: {}, lines: " + JSON.stringify(store['users/U/orderSheets/H1'].lines) + " }];");
  w.eval("osLoad = async function(){}; osRenderHist = function(){}; showMsg = function(t){ window.__m = t; };");
  w.eval("osReceiveOpen('H1')");
  w.document.getElementById('rv-q0').value = '6';       // only 6 of 10 arrived
  w.document.getElementById('rv-c1').checked = false;   // B not delivered
  await w.eval("osReceiveSave()");
  const pur = Object.keys(store).find(k => k.startsWith('users/U/purchases/'));
  assert.ok(pur, 'purchase created');
  assert.strictEqual(store[pur].items.length, 1);
  assert.strictEqual(store[pur].items[0].qty, 6);
  assert.strictEqual(Math.round(store[pur].grandTotal), 600);            // 6 x 100 incl GST
  assert.strictEqual(Math.round(store[pur].gstTotal * 100) / 100, 91.53); // 600 - 600/1.18
  assert.strictEqual(store['users/U/products/P1'].stock, 11);             // 5 + 6
  assert.ok(Object.keys(store).some(k => k.startsWith('users/U/stockMovements/')));
  const h = store['users/U/orderSheets/H1'];
  assert.strictEqual(h.received.A, 6); assert.strictEqual(h.status, 'PARTIAL');
  assert.deepStrictEqual(Array.from(w.eval("osShort({lines:[{sku:'A',qty:10},{sku:'B',qty:4}],received:{A:6}})").map(x => x.sku + x.short)), ['A4', 'B4']);
});
test('buyer: receive writes buyerPurchases + buyerSkuMappings stock; complete order => RECEIVED', async () => {
  const { w, store } = setup('buyer');
  w.eval("currentUser = { uid: 'B' }; SIDE = 'buyer';");
  store['users/B/buyerSuppliers/S9'] = { name: 'Seller X' };
  store['users/B/buyerSkuMappings/M1'] = { stock: 2, productName: 'Cover' };
  const lines = [{ sku: 'A', name: 'Cover', unit: 'PCS', qty: 3, link: 'M1', rate: 50, gstRate: 12, priceMode: 'excl' }];
  store['users/B/orderSheets/H2'] = { orderNo: 'OS-2', recipientKey: 'S:S9', recipientName: 'Seller X', received: {}, lines };
  w.eval("osHist = [{ id: 'H2', orderNo: 'OS-2', recipientKey: 'S:S9', recipientName: 'Seller X', received: {}, lines: " + JSON.stringify(lines) + " }];");
  w.eval("osLoad = async function(){}; osRenderHist = function(){}; showMsg = function(){};");
  w.eval("osReceiveOpen('H2')");
  await w.eval("osReceiveSave()");
  const pur = Object.keys(store).find(k => k.startsWith('users/B/buyerPurchases/'));
  assert.strictEqual(store[pur].items[0].linkedSkuMappingId, 'M1');
  assert.strictEqual(Math.round(store[pur].grandTotal * 100) / 100, 168);   // 3*50*1.12
  assert.strictEqual(store['users/B/buyerSkuMappings/M1'].stock, 5);
  assert.strictEqual(store['users/B/orderSheets/H2'].status, 'RECEIVED');
});
test('usual items are listed first and last quantities can be filled', () => {
  const { w } = setup('seller');
  w.eval("items = [{id:'a',sku:'A1',name:'Rare',unit:'PCS'},{id:'b',sku:'B1',name:'Usual',unit:'PCS',orderCount:5,lastQty:40},{id:'c',sku:'C1',name:'Often',unit:'PCS',orderCount:2,lastQty:10}]; showMsg = function(){};");
  w.eval('osRenderPick()');
  const skus = Array.from(w.document.querySelectorAll('#osPick .sku')).map(e => e.textContent.trim().split(' ')[0]);
  assert.deepStrictEqual(skus, ['B1', 'C1', 'A1']);
  w.eval('osFillUsual()');
  assert.strictEqual(w.document.getElementById('q-b').value, '40');
  assert.match(w.document.querySelector('#osPick .os-item').textContent, /PCS/);
  assert.strictEqual(w.document.querySelectorAll('#osPick input[list]').length, 0);
  assert.strictEqual(w.document.getElementById('q-a'), null);   // only the selected items are listed now
  w.document.getElementById('osAll').checked = true; w.eval('osRenderPick()');
  assert.strictEqual(w.document.getElementById('q-a').value, '');
  assert.match(w.document.getElementById('osSel').textContent, /2 items · total qty 50/);
});
test('buyer order for a linked seller is placed only for items linked to that seller\'s SKU', async () => {
  const { w } = setup('buyer');
  let captured = null;
  w.eval("currentUser = { uid: 'B', email: 'b@x.in' }; SIDE = 'buyer'; me = { businessName: 'Buyer Co', stateCode: '09', state: 'UP' }; showMsg = function(){};");
  w.db = { collection: () => ({ doc: () => ({ id: 'abcdef123456' }) }) };
  w.vtPlaceOrMergeOrder = async (uid, ref, data) => { captured = data; return { orderId: ref.id, orderNumber: data.orderNumber, merged: false, items: data.items }; };
  w.eval("linkOpts = [{id:'m1', sellerId:'SEL', productId:'PR1', sellerSku:'WM-7', sellerProductName:'Cover 7kg'},{id:'m2', sellerId:'OTHER', productId:'PR2', sellerSku:'X'},{id:'m3', ownLink:true, sellerId:'B', productId:'own_1'}];");
  w.document.getElementById('osNote').value = 'urgent';
  const lines = [{ itemId: 'i1', link: 'm1', name: 'Cover 7kg', unit: 'PCS', qty: 10 }, { itemId: 'i2', link: 'm2', name: 'Other', unit: 'PCS', qty: 5 }, { itemId: 'i3', link: 'm3', name: 'Own', unit: 'PCS', qty: 1 }, { itemId: 'i4', link: '', name: 'Unlinked', unit: 'PCS', qty: 2 }];
  const r = await w.osPlaceRealOrder({ key: 'L:SEL', name: 'Seller' }, lines, 'OS-9');
  assert.strictEqual(r.ids.size, 1); assert.ok(r.ids.has('i1')); assert.strictEqual(r.skipped, 3);
  assert.strictEqual(captured.sellerUid, 'SEL');
  assert.deepStrictEqual(JSON.parse(JSON.stringify(captured.items)), [{ productId: 'PR1', productName: 'Cover 7kg', sellerSku: 'WM-7', unit: 'PCS', qty: 10 }]);
  assert.match(captured.note, /urgent/);
});
test('lines placed in the seller portal are not receivable by hand (no double stock)', () => {
  const { w } = setup('buyer');
  const h = { lines: [{ sku: 'A', qty: 5, placed: true }, { sku: 'B', qty: 3 }], received: {} };
  assert.deepStrictEqual(Array.from(w.osShort(h).map(x => x.sku)), ['B']);
  assert.strictEqual(w.osStatus({ lines: [{ sku: 'A', qty: 5, placed: true }], received: {} })[0], "In seller's portal");
});

test('quick add: product -> SKU -> qty puts the item in the order', () => {
  const { w } = setup('seller');
  w.eval("items = [{id:'a',sku:'BSP-1',name:'Bed sheet 60x90',group:'Bed sheet',unit:'PCS'},{id:'b',sku:'BSP-2',name:'Bed sheet 72x95',group:'Bed sheet',unit:'PCS'},{id:'c',sku:'T1',name:'Towel',unit:'PCS'}]; showMsg = function(){};");
  w.eval('osQuickFill()');
  const prods = Array.from(w.document.querySelectorAll('#qProd option')).map(o => o.value);
  assert.deepStrictEqual(prods, ['', 'Bed sheet', 'Towel']);
  w.document.getElementById('qProd').value = 'Bed sheet'; w.eval('osQuickProd()');
  assert.strictEqual(w.document.querySelectorAll('#qSku option').length, 3);   // placeholder + 2 SKUs
  w.document.getElementById('qSku').value = 'b'; w.document.getElementById('qQty').value = '25';
  w.eval('osQuickAdd()');
  assert.strictEqual(w.eval('cart.b'), 25);
  assert.strictEqual(w.document.querySelectorAll('#osPick .os-item').length, 1);
});
test('My products form: product list comes from the master, SKU dropdown follows, name/variant fills itself', () => {
  const { w } = setup('seller');
  w.eval("showMsg = function(){}; items = []; linkOpts = [{id:'PP1', name:'Bedsheet Printed', linkedProductId:'P2'}];");
  w.eval("stockProds = { P1: { name:'Bed sheet Printed 60x90', groupName:'Bed sheet Printed', variant:'60x90', sku:'BSP-1', unit:'pc', gstRate:5 }, P2: { name:'Bed sheet Printed 72x95', groupName:'Bed sheet Printed', variant:'72x95', sku:'BSP-2', unit:'pc', gstRate:5 }, P3: { name:'Towel', sku:'T-1', unit:'pc', gstRate:12 } };");
  w.eval("osFillGroupSel('')");
  const prods = Array.from(w.document.querySelectorAll('#cGroupSel option')).map(o => o.value);
  assert.deepStrictEqual(prods, ['', 'Bed sheet Printed', 'Towel', '__new']);
  w.document.getElementById('cGroupSel').value = 'Bed sheet Printed'; w.eval('osGroupPick()');
  assert.strictEqual(w.document.getElementById('cSkuSelWrap').style.display, 'block');
  assert.strictEqual(w.document.querySelectorAll('#cSkuSel option').length, 3);          // placeholder + 2 SKUs
  w.document.getElementById('cSkuSel').value = '1'; w.eval('osSkuPick()');               // BSP-2
  assert.strictEqual(w.document.getElementById('cSku').value, 'BSP-2');
  assert.strictEqual(w.document.getElementById('cName').value, '72x95');
  assert.strictEqual(w.document.getElementById('cUnit').value, 'PC');
  assert.strictEqual(w.document.getElementById('cGst').value, '5');
});

test('master sync: master edits show in order items; saving an item writes back to the Product Master', async () => {
  const { w } = setup('seller');
  w.eval("showMsg = function(){}; confirm = function(){ return true; };");
  w.eval("stockProds = { P1: { name:'Bed sheet 60x90', groupName:'Bed sheet', variant:'60x90', sku:'BSP-9' } };");
  w.eval("items = [{ id:'I1', masterId:'P1', sku:'OLD', name:'old', group:'x' }]; osOverlayMaster();");
  assert.strictEqual(w.eval('items[0].sku'), 'BSP-9');
  assert.strictEqual(w.eval('items[0].name'), '60x90');
  assert.strictEqual(w.eval('items[0].group'), 'Bed sheet');
  w.eval("var __w = null; col = function(n){ return { doc: function(id){ return { set: async function(d){ __w = { n, id, d }; } }; }, add: async function(){ } }; };");
  w.document.getElementById('cMaster').value = 'P1';
  w.document.getElementById('cSku').value = 'BSP-10';
  w.document.getElementById('cName').value = '72x95';
  w.eval("osFillGroupSel('Bed sheet')");
  w.document.getElementById('cGroup').value = 'Bed sheet';
  await w.eval('osSaveProduct()');
  const wr = w.eval('__w');
  assert.ok(wr && wr.n === 'products' && wr.id === 'P1', 'write-back to products');
  assert.strictEqual(wr.d.sku, 'BSP-10');
  assert.strictEqual(wr.d.variant, '72x95');
  assert.strictEqual(wr.d.name, 'Bed sheet 72x95');
});

test('one photo can serve many SKUs: stored once, others reference it', async () => {
  const { w } = setup('seller');
  w.eval("showMsg = function(){}; confirm = function(){ return false; }; linkOpts = []; stockProds = {};");
  w.eval("items = [{ id:'A', sku:'BS-1', name:'60x90', group:'Bed sheet', imageData:'data:image/jpeg;base64,AAA', imgW:10, imgH:10 }, { id:'B', sku:'BS-2', name:'72x95', group:'Bed sheet', imageData:'', imageRef:'A' }]; osResolveImages();");
  assert.strictEqual(w.eval('items[1].imageData'), 'data:image/jpeg;base64,AAA');   // B shows A's photo
  assert.strictEqual(w.eval('items[1]._ownImg'), false);
  w.eval("osResetForm(); osFillGroupSel('Bed sheet')");
  w.document.getElementById('cGroupSel').value = 'Bed sheet'; w.eval('osGroupPick()');
  assert.strictEqual(w.document.getElementById('cPhotoSame').value, 'A');            // sibling photo suggested
  w.document.getElementById('cSku').value = 'BS-3'; w.document.getElementById('cName').value = '90x100';
  w.eval("var __w = null; col = function(n){ return { doc: function(){ return { set: async function(){} }; }, add: async function(d){ __w = d; } }; }; osLoad = async function(){};");
  await w.eval('osSaveProduct()');
  const d = w.eval('__w');
  assert.strictEqual(d.imageData, '');       // no second copy stored
  assert.strictEqual(d.imageRef, 'A');
});

test('AI fill from photo fills only empty fields and never saves', async () => {
  const { w } = setup('seller');
  w.eval("showMsg = function(){}; linkOpts = []; stockProds = { P1: { name:'Washing Machine Cover 7kg', groupName:'Washing Machine Cover', variant:'7kg', sku:'W-7' } }; items = [];");
  w.eval("osResetForm(); osFillGroupSel('')");
  w.eval("window.vtAI = { norm: function(s){ return String(s).toLowerCase().trim(); }, run: async function(){ return { usedToday: 1, limit: 30, data: { product:'Washing Machine Cover', variant:'Top load 7 kg - Blue', colour:'Blue', description:'Blue printed cover', unit:'pcs' } }; } }; photo = { data: 'data:image/jpeg;base64,AAAA', w: 1, h: 1 };");
  w.document.getElementById('cName').value = '';
  await w.eval('osAiFill()');
  assert.strictEqual(w.document.getElementById('cGroupSel').value, 'Washing Machine Cover');   // matched an existing product
  assert.strictEqual(w.document.getElementById('cName').value, '7kg');   // picking the product auto-filled its master SKU; AI does not overwrite
  assert.strictEqual(w.document.getElementById('cDesc').value, 'Blue printed cover');
  assert.strictEqual(w.document.getElementById('cColour').value, 'Blue');
  assert.strictEqual(w.document.getElementById('cUnit').value, 'PCS');
  w.document.getElementById('cName').value = 'My own name'; w.document.getElementById('cColour').value = 'Red';
  await w.eval('osAiFill()');
  assert.strictEqual(w.document.getElementById('cColour').value, 'Red');   // typed colour not overwritten
  assert.strictEqual(w.document.getElementById('cName').value, 'My own name');                 // not overwritten
});

test('WhatsApp group: the group option sends no number and tells the app to open WhatsApp\'s chooser', async () => {
  const { w } = setup('seller');
  w.eval("showMsg = function(){};");
  w.document.getElementById('osPhone').value = '9876543210';
  const cb = w.document.getElementById('osGroup'); cb.checked = true; w.eval('osGroupToggle()');
  assert.strictEqual(w.document.getElementById('osPhone').disabled, true);
  assert.strictEqual(w.document.getElementById('osPhone').value, '');
  cb.checked = false; w.eval('osGroupToggle()');
  assert.strictEqual(w.document.getElementById('osPhone').disabled, false);
});

test('Unit is a real dropdown; code that sets the value keeps it in sync; Other lets you type', () => {
  const { w } = setup('seller');
  const sel = w.document.getElementById('cUnitSel'), inp = w.document.getElementById('cUnit');
  assert.ok(Array.from(sel.options).length >= 10);
  inp.value = 'ROLL'; assert.strictEqual(sel.value, 'ROLL'); assert.strictEqual(inp.style.display, 'none');
  inp.value = 'SHEET'; assert.strictEqual(sel.value, '__other'); assert.notStrictEqual(inp.style.display, 'none');
  sel.value = 'KG'; w.eval('osUnitPick()'); assert.strictEqual(inp.value, 'KG'); assert.strictEqual(inp.style.display, 'none');
  sel.value = '__other'; w.eval('osUnitPick()'); assert.notStrictEqual(inp.style.display, 'none');
});

test('choosing a product pre-selects its first SKU not yet added and lists the added ones', () => {
  const { w } = setup('seller');
  w.eval("showMsg = function(){}; linkOpts = []; stockProds = { A: { name:'Cover 6kg', groupName:'Cover', variant:'6kg', sku:'C-6', unit:'pc', gstRate:5 }, B: { name:'Cover 9kg', groupName:'Cover', variant:'9kg', sku:'C-9', unit:'pc', gstRate:5 } }; items = [{ id:'I1', sku:'C-6', name:'6kg', group:'Cover' }];");
  w.eval("osResetForm(); osFillGroupSel('')");
  w.document.getElementById('cGroupSel').value = 'Cover'; w.eval('osGroupPick()');
  assert.strictEqual(w.document.getElementById('cSku').value, 'C-9');
  assert.strictEqual(w.document.getElementById('cName').value, '9kg');
  assert.strictEqual(w.document.getElementById('cMaster').value, 'B');
  assert.match(w.document.getElementById('cGroupInfo').textContent, /C-6/);
});

test('an Order Sheet SKU that is not in the Product Master is added there (or linked) and mapped', async () => {
  const { w } = setup('seller');
  w.eval("showMsg = function(){}; confirm = function(){ return true; }; linkOpts = []; osLoad = async function(){};");
  w.eval("stockProds = { P1: { name:'Bedsheet 72x95', sku:'', groupName:'', variant:'' }, P2: { name:'Fridge Top', sku:'FT-1' } };");
  w.eval("var __adds = [], __sets = []; col = function(n){ return { doc: function(id){ return { set: async function(d){ __sets.push({ n, id, d }); } }; }, add: async function(d){ __adds.push({ n, d }); return { id: 'NEW' + __adds.length }; } }; };");
  // 1) same SKU already in master -> linked, nothing created
  let r = await w.eval("osEnsureMaster({ sku:'ft-1', name:'Fridge Top', group:'Fridge Top' }, {})");
  assert.deepStrictEqual([r.id, r.how], ['P2', 'linked']);
  // 2) master product without SKU and same name -> SKU set on it
  r = await w.eval("osEnsureMaster({ sku:'BS-72', name:'72x95', group:'Bedsheet' }, {})");
  assert.deepStrictEqual([r.id, r.how], ['P1', 'sku-set']);
  assert.strictEqual(w.eval('__sets[0].d.sku'), 'BS-72');
  // 3) unknown SKU -> created in products with the Product Master shape
  r = await w.eval("osEnsureMaster({ sku:'FA46-6', name:'6kg Top Load', group:'Washing Machine Cover', unit:'ROLL', gstRate:5 }, {})");
  assert.strictEqual(r.how, 'created');
  const d = w.eval('__adds[0].d');
  assert.deepStrictEqual([d.sku, d.groupName, d.variant, d.name, d.unit, d.stock, d.price, d.active, d.buyerVisibility], ['FA46-6', 'Washing Machine Cover', '6kg Top Load', 'Washing Machine Cover 6kg Top Load', 'ROLL', 0, 0, true, false]);
  // no duplicated words when variant already starts with the product name
  assert.strictEqual(w.eval("osJoinName('Washing Machine Cover', 'Washing Machine Cover')"), 'Washing Machine Cover');
  // 4) Map all: every unmapped item gets a masterId
  w.eval("items = [{ id:'I1', sku:'ZZ-1', name:'Zed', group:'Zed' }, { id:'I2', sku:'FT-1', name:'Fridge Top', group:'Fridge Top', masterId:'P2' }]; $ = id => document.getElementById(id);");
  await w.eval('osMapAll()');
  assert.ok(w.eval("items[0].masterId"));
});
