// GST state codes: one master list (data/gst-state-codes.json), checked weekly against the official e-way bill page.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), path = require('path');
const S = require('../scripts/update-state-codes.js');
const P = require('./fixtures/state-code-page.js');
const R = p => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const DATA = JSON.parse(R('data/gst-state-codes.json'));

test('reads the official page: every code, two digits, & decoded', () => {
  const rows = S.parseOfficial(P.page(P.ROWS));
  assert.equal(rows.length, 38);
  assert.deepEqual(rows[8], { code: '09', official: 'UTTAR PRADESH' });
  assert.equal(rows.find(r => r.code === '26').official, 'DADRA AND NAGAR HAVELI & DAMAN AND DIU');
  assert.ok(S.looksRight(rows));
  assert.ok(!S.looksRight(S.parseOfficial('<html>Service unavailable</html>')), 'an error page is never trusted');
  assert.ok(!S.looksRight(S.parseOfficial(P.page(P.ROWS.slice(0, 10)))));
});

test('today\'s official list = the site\'s list: no change', () => {
  const { changes } = S.merge(DATA.codes, S.parseOfficial(P.page(P.ROWS)));
  assert.deepEqual(changes, []);
});

test('changes: new code added, missing code kept and reported, spelling vs real rename, local 96 kept', () => {
  const rows = P.ROWS.filter(([c]) => c !== 38).map(([c, n]) => [c, c === 21 ? 'ODISHA' : c === 4 ? 'NEW UT NAME' : n]).concat([[39, 'NEW TERRITORY']]);
  const { codes, changes } = S.merge(DATA.codes, S.parseOfficial(P.page(rows)));
  const by = t => changes.filter(c => c.type === t).map(c => c.code);
  assert.deepEqual([by('added'), by('removed'), by('spelling'), by('rename')], [['39'], ['38'], ['21'], ['04']]);
  const c39 = codes.find(c => c.code === '39'), c21 = codes.find(c => c.code === '21'), c04 = codes.find(c => c.code === '04');
  assert.deepEqual([c39.name, c39.kind], ['New Territory', 'state'], 'a new code below 90 is a state / UT');
  assert.deepEqual([c21.name, c21.official], ['Odisha', 'ODISHA'], 'shown name stays');
  assert.equal(c04.name, 'Chandigarh', 'a rename is only reported — you decide');
  assert.ok(codes.find(c => c.code === '38').removedFromOfficial && codes.find(c => c.code === '96'), 'Ladakh kept (flagged), 96 kept');
  const text = S.summary(changes);
  assert.match(text, /New code 39/); assert.match(text, /Code 38 \(Ladakh\) is no longer on the official page/); assert.match(text, /Code 04 renamed\?/);
  // the generated lists leave out a code that left the official list
  const out = S.render(codes, { states: R('billing/assets/indian-states.js'), autofill: R('js/visutra-autofill.js') });
  assert.doesNotMatch(out.states, /"38"/); assert.match(out.states, /\{code:"39", name:"New Territory"\}/); assert.match(out.autofill, /\["39", "New Territory"\]/);
});

test('the site\'s lists are generated from the master list (nothing edited by hand)', () => {
  const out = S.render(DATA.codes, { states: R('billing/assets/indian-states.js'), autofill: R('js/visutra-autofill.js') });
  assert.equal(out.states, R('billing/assets/indian-states.js'), 'billing/assets/indian-states.js is in step — run the script after editing data/gst-state-codes.json');
  assert.equal(out.autofill, R('js/visutra-autofill.js'), 'js/visutra-autofill.js is in step');
  const ctx = {}; new Function('ctx', R('billing/assets/indian-states.js') + ';ctx.S = INDIAN_STATES;')(ctx);
  assert.equal(ctx.S.length, 36, 'billing: 36 states and UTs');
  assert.ok(ctx.S.every(s => /^\d{2}$/.test(s.code) && +s.code <= 38));
});

test('the workflow runs weekly and opens a pull request only when something changed', () => {
  const y = R('.github/workflows/state-codes.yml');
  assert.match(y, /cron: '17 3 \* \* 1'/); assert.match(y, /workflow_dispatch/);
  assert.match(y, /node scripts\/update-state-codes\.js/);
  assert.match(y, /if: steps\.codes\.outputs\.changed == 'true'/); assert.match(y, /create-pull-request/);
});
