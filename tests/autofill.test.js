// /js/visutra-autofill.js — pincode & IFSC lookups and form autofill, with a fake network (no real API calls).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), path = require('path');
const { JSDOM } = require('jsdom');
const SRC = fs.readFileSync(path.join(__dirname, '..', 'js', 'visutra-autofill.js'), 'utf8');
const F = require('./fixtures/pincode-ifsc-data.js');

// a page with the script, and fetch answered from the fixtures (or by `handler`)
function page(html, handler) {
  const dom = new JSDOM('<!doctype html><html><head></head><body>' + (html || '') + '</body></html>', { runScripts: 'outside-only', url: 'https://visutra.in/' });
  const w = dom.window, calls = [];
  w.fetch = (url, opt) => { calls.push(url); return (handler || F.fakeFetch)(url, opt, w); };
  w.eval(SRC);
  return { w, AF: w.VisutraAutofill, calls, $: s => w.document.querySelector(s) };
}
const tick = (ms) => new Promise(r => setTimeout(r, ms || 0));
const type = (w, el, v) => { el.value = v; el.dispatchEvent(new w.Event('input', { bubbles: true })); };

test('pincode lookup: every post office, district, state and GST state code; bad ones never call the API', async () => {
  const { AF, calls } = page();
  const r = await AF.lookupPin('201206');
  assert.equal(r.ok, true);
  assert.deepEqual([r.district, r.state, r.stateCode, r.offices.length, r.offices[0].name], ['Ghaziabad', 'Uttar Pradesh', '09', 3, 'Muradnagar']);
  assert.deepEqual((await AF.lookupPin('110001')).stateCode, '07');
  assert.equal((await AF.lookupPin('999999')).reason, 'notfound', 'Status: Error → not found');
  for (const bad of ['012345', '20120', '2012066', 'abcdef']) assert.equal((await AF.lookupPin(bad)).reason, 'invalid', bad);
  assert.equal(calls.filter(u => /012345|20120$|abcdef/.test(u)).length, 0);
  assert.equal((await AF.lookupPin('490001')).stateCode, '22', "India Post's \"Chattisgarh\" spelling");
});

test('IFSC lookup: bank, branch, MICR and payment modes; format checked first; 404 = not found', async () => {
  const { AF, calls } = page();
  const r = await AF.lookupIfsc(' hdfc0000001 ');
  assert.deepEqual([r.ok, r.bank, r.branch, r.micr, r.neft, r.rtgs, r.imps, r.upi, r.stateCode], [true, 'HDFC Bank', 'SANDOZ HOUSE', '400240002', true, true, true, false, '27']);
  assert.equal((await AF.lookupIfsc('SBIN0000000')).reason, 'notfound');
  for (const bad of ['SBIN1001234', 'SBI0001234', 'SBIN000123', '1234SBIN000']) assert.equal((await AF.lookupIfsc(bad)).reason, 'invalid', bad);
  assert.ok(!calls.some(u => /SBIN1001234|SBI0001234/.test(u)));
});

test('cache: memory + localStorage, 30 days; a failing service never throws', async () => {
  const p = page();
  await p.AF.lookupPin('201206'); await p.AF.lookupPin('201206');
  assert.equal(p.calls.length, 1, 'second time from memory');
  const stored = JSON.parse(p.w.localStorage.getItem('vtAutofill:pin:201206'));
  assert.equal(stored.v.district, 'Ghaziabad');
  p.AF._cacheClear(); await p.AF.lookupPin('201206'); assert.equal(p.calls.length, 1, 'then from localStorage');
  stored.t = Date.now() - 31 * 864e5; p.w.localStorage.setItem('vtAutofill:pin:201206', JSON.stringify(stored)); p.AF._cacheClear();
  await p.AF.lookupPin('201206'); assert.equal(p.calls.length, 2, 'expired after 30 days');
  const down = page('', () => Promise.reject(new TypeError('Failed to fetch')));
  assert.equal((await down.AF.lookupPin('201206')).reason, 'network');
  const slow = page('', (u, opt) => new Promise((res, rej) => opt.signal.addEventListener('abort', () => rej(new Error('aborted')))));
  slow.AF.options.timeout = 50;
  assert.equal((await slow.AF.lookupIfsc('HDFC0000001')).reason, 'timeout');
  const e500 = page('', () => Promise.resolve({ ok: false, status: 503, json: async () => ({}) }));
  assert.equal((await e500.AF.lookupPin('201206')).reason, 'network');
});

test('tax type from your state: CGST+SGST inside, IGST outside; home state can be changed', () => {
  const { AF } = page();
  assert.deepEqual([AF.taxType('09'), AF.taxType('27'), AF.taxType(''), AF.taxType('27', '27')], ['CGST+SGST', 'IGST', '', 'CGST+SGST']);
  AF.setHomeState('07'); assert.equal(AF.taxType('09'), 'IGST'); assert.equal(AF.taxType('07'), 'CGST+SGST');
  assert.equal(AF.STATES.length, 39); assert.equal(AF.stateNameOf('38'), 'Ladakh'); assert.equal(AF.stateNameOf('99'), 'Other Country (e-way bill)');
  assert.deepEqual([AF.maskAccount('50100123456789'), AF.maskAccount('1234')], ['XXXXXXXX6789', '1234']);
});

test('pincode form: fills city + state (a <select> by GST code), locks them with an Edit link, offers every post office', async () => {
  const { w, AF, $ } = page(`<input id="pin"><input id="area"><input id="city"><select id="state"><option value=""></option><option value="09">Uttar Pradesh</option><option value="07">Delhi</option></select>
    <input id="code"><b id="tax"></b><p id="msg"></p>`);
  AF.pincode({ pin: '#pin', area: '#area', city: '#city', state: '#state', stateCode: '#code', tax: '#tax', msg: '#msg' });
  assert.equal($('#pin').getAttribute('inputmode'), 'numeric');
  type(w, $('#pin'), '20 12-06x'); await tick(260);
  assert.equal($('#pin').value, '201206', 'digits only');
  assert.deepEqual([$('#area').value, $('#city').value, $('#state').value, $('#code').value, $('#tax').textContent], ['Muradnagar', 'Ghaziabad', '09', '09', 'CGST+SGST']);
  assert.ok($('#city').readOnly && $('#state').disabled, 'locked');
  assert.match($('#msg').textContent, /Ghaziabad, Uttar Pradesh — 3 post offices/); assert.ok($('#msg').classList.contains('vtaf-ok'));
  assert.deepEqual([...w.document.querySelectorAll('#areaOffices option')].map(o => o.value), ['Muradnagar', 'Ukhlarsi', 'Duhai']);
  const edit = $('#city').nextElementSibling; assert.equal(edit.textContent, 'Edit');
  edit.click(); assert.equal($('#city').readOnly, false); assert.equal(edit.hidden, true);
  type(w, $('#pin'), '2012'); assert.equal($('#state').disabled, false, 'typing a new pincode unlocks');
});

test('pincode form: API down → fields stay open, a clear red message, nothing blocked', async () => {
  const { w, AF, $ } = page('<input id="pin"><input id="city"><input id="state"><p id="msg"></p>', () => Promise.reject(new TypeError('Failed to fetch')));
  AF.pincode({ pin: '#pin', city: '#city', state: '#state', msg: '#msg' });
  type(w, $('#pin'), '201206'); await tick(260);
  assert.equal($('#city').readOnly, false);
  assert.match($('#msg').textContent, /Could not reach the lookup service\. Type the details yourself/); assert.ok($('#msg').classList.contains('vtaf-err'));
  type(w, $('#pin'), '999999'); await tick(5);
});

test('typing again cancels the request in flight; only the last answer is used', async () => {
  const pending = [];
  const { w, AF, $ } = page('<input id="pin"><input id="city"><p id="msg"></p>', (url, opt, win) => new Promise((res, rej) => {
    pending.push({ url, res: () => F.fakeFetch(url).then(res), aborted: () => opt.signal.aborted }); opt.signal.addEventListener('abort', () => rej(new Error('abort')));
  }));
  AF.pincode({ pin: '#pin', city: '#city', msg: '#msg' });
  type(w, $('#pin'), '201206'); await tick(230);
  type(w, $('#pin'), '110001'); await tick(230);
  assert.equal(pending.length, 2); assert.equal(pending[0].aborted(), true, 'first request cancelled');
  pending[1].res(); await tick(20);
  assert.equal($('#city').value, 'Central Delhi');
});

test('IFSC form: fills bank, branch, address, MICR, shows NEFT/RTGS/IMPS/UPI badges', async () => {
  const { w, AF, $ } = page('<input id="ifsc"><input id="bank"><input id="branch"><textarea id="addr"></textarea><input id="micr"><div id="badges"></div><p id="msg"></p>');
  AF.ifsc({ ifsc: '#ifsc', bank: '#bank', branch: '#branch', address: '#addr', micr: '#micr', badges: '#badges', msg: '#msg' });
  type(w, $('#ifsc'), 'hdfc 0000001'); await tick(260);
  assert.equal($('#ifsc').value, 'HDFC0000001');
  assert.deepEqual([$('#bank').value, $('#branch').value, $('#micr').value], ['HDFC Bank', 'SANDOZ HOUSE', '400240002']);
  assert.ok($('#addr').value.startsWith('SANDOZ HOUSE, DR ANNIE BESANT ROAD'));
  assert.deepEqual([...$('#badges').children].map(b => b.textContent + ':' + b.className), ['✓ NEFT:vtaf-badge on', '✓ RTGS:vtaf-badge on', '✓ IMPS:vtaf-badge on', '✗ UPI:vtaf-badge off']);
  type(w, $('#ifsc'), 'SBIN0000000'); await tick(260);
  assert.match($('#msg').textContent, /IFSC SBIN0000000 not found/); assert.equal($('#bank').readOnly, false);
});

test('API text is never treated as HTML', async () => {
  const evil = '<img src=x onerror="window.__xss=1">';
  const { w, AF, $ } = page('<input id="pin"><input id="area"><input id="city"><p id="msg"></p>', () => Promise.resolve({ ok: true, status: 200,
    json: async () => [{ Status: 'Success', PostOffice: [{ Name: evil, District: evil, State: 'Uttar Pradesh', BranchType: 'S', DeliveryStatus: 'Delivery' }] }] }));
  AF.pincode({ pin: '#pin', area: '#area', city: '#city', msg: '#msg' });
  type(w, $('#pin'), '201206'); await tick(260);
  assert.equal($('#city').value, evil);
  assert.equal(w.document.querySelectorAll('img').length, 0);
  assert.ok($('#msg').textContent.includes('<img'));
  assert.equal(w.__xss, undefined);
});

test('queue: never more than 3 requests at a time, results in order, progress reported', async () => {
  const { AF } = page();
  let live = 0, peak = 0; const seen = [];
  const out = await AF.queue([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], async n => { live++; peak = Math.max(peak, live); await tick(5 + (n % 3) * 4); live--; return n * 2; },
    { concurrency: 3, onProgress: (d, t) => seen.push(d + '/' + t) });
  assert.equal(peak, 3);
  assert.deepEqual(Array.from(out), [2, 4, 6, 8, 10, 12, 14, 16, 18, 20]);
  assert.equal(seen[seen.length - 1], '10/10');
});
