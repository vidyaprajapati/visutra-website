const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const { seed, read, list, reset, pool } = require('./lib/fakesb');
const { loadPage, sleep, closeAll, A } = require('./lib/sbload');
after(async () => { closeAll(); await pool.end(); });

test('Product Master: variant from Purchase Products, SKU from Order Sheet, and both are mapped back on save', async () => {
  await reset();
  const U = 'users/' + A.uid;
  await seed(U, { businessName: 'VISUTRA', gstin: '09BVHPP4321G1ZJ', stateCode: '09', profileComplete: true, roles: { seller: true } });
  await seed(U + '/products/p0', { name: 'Washing Machine Cover', groupName: 'Washing Machine Cover', variant: '', sku: 'FA1-6', hsn: '63079090', unit: 'PCS', price: 200, gstRate: 5, stock: 3, active: true });
  await seed(U + '/purchaseProducts/pp9', { name: '9kg Washing Machine Cover', unit: 'PCS', hsn: '63079090' });
  await seed(U + '/orderItems/oi9', { sku: 'FA1-9', name: '9kg', group: 'Washing Machine Cover', unit: 'ROLL', gstRate: 5 });
  await seed(U + '/orderItems/oi6', { sku: 'FA1-6', name: '6kg', group: 'Washing Machine Cover', unit: 'ROLL', gstRate: 5 });   // already used by product p0 -> must not be offered
  const { w, $ } = loadPage('billing/app.html', A); await sleep(2200);
  const skuOpts = Array.from($('pSkuSel').options).map(o => o.textContent);
  assert.ok(skuOpts.some(t => t.startsWith('FA1-9')), 'unused Order Sheet SKU offered');
  assert.ok(!skuOpts.some(t => t.startsWith('FA1-6')), 'SKU already used by a product is not offered');
  assert.ok(Array.from($('pVariantSel').options).some(o => o.textContent.startsWith('9kg Washing Machine Cover')));
  $('pGroupSel').value = 'Washing Machine Cover'; w.eval('onProductPick()');
  $('pVariantSel').value = 'pp9'; w.eval('onProductVariantPick()');
  assert.equal($('pVariant').value, '9kg');                      // product name stripped from the purchase product name
  $('pSkuSel').value = 'oi9'; w.eval('onProductSkuPick()');
  assert.equal($('pSku').value, 'FA1-9');
  assert.equal($('pName').value, 'Washing Machine Cover 9kg');
  $('pPriceIncl').value = '210'; w.eval('updateProductExclusivePreview()');
  await w.eval('saveProduct()'); await sleep(600);
  const prods = (await list(U + '/products')).filter(p => p.data.sku === 'FA1-9');
  assert.equal(prods.length, 1);
  assert.equal(prods[0].data.variant, '9kg');
  const pid = prods[0].path.split('/').pop();
  assert.equal((await read(U + '/orderItems/oi9')).masterId, pid, 'Order Sheet SKU now points to the product');
  assert.equal((await read(U + '/purchaseProducts/pp9')).linkedProductId, pid, 'Purchase Product linked to the product');
});
