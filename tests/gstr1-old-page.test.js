// The GSTR-9 page with old filed GSTR-1 data, on a real database: pick an old year, bring in each month's filed
// GSTR-1 as a portal ZIP, an offline-tool Excel, the summary PDF (checked, then saved) and typed totals; edit; time-bar banners.
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const { seed, read, reset, pool } = require('./lib/fakesb');
const { loadPage, sleep, closeAll, A } = require('./lib/sbload');
const XLSX = require('xlsx');
const JSZip = require('jszip');
const { jsPDF } = require('jspdf');
const pdfjsLib = require('pdfjs-dist/legacy/build/pdf.js');
const CFG = require('../billing/assets/gstr9-config.json');
const O = require('./fixtures/gstr1-old-samples.js');
after(async () => { closeAll(); await pool.end(); });

const U = 'users/' + A.uid, GSTIN = O.GSTIN;
async function world() {
  await reset();
  await seed(U, { profileComplete: true, gstin: GSTIN, stateCode: '09', state: 'Uttar Pradesh', legalName: 'Visu Trader', businessName: 'VISUTRA', roles: { seller: true } });
}
const opts = { before: w => { w.VTG9_CONFIG = CFG; w.JSZip = JSZip; w.pdfjsLib = pdfjsLib; } };
const file = (w, name, bytes, type) => new w.File([bytes], name, { type: type || 'application/octet-stream' });
async function openYear(fy) {
  const pg = loadPage('billing/gstr9.html', A, opts);
  await sleep(1800);
  pg.w.goStep(1); pg.$('g9Fy').value = fy; await pg.w.pickReturn(); pg.w.goStep(3);   // the way you pick it in step 1
  return pg;
}
const upId = m => U + '/gstr9Uploads/' + GSTIN + '_2024-25_gstr1_' + m;

test('FY 2024-25: ZIP, Excel, PDF and typed totals each become that month\'s filed GSTR-1', async () => {
  await world();
  const pg = await openYear('2024-25'), w = pg.w;
  const body = () => pg.$('g9Body').textContent;
  assert.match(pg.$('g9Banner').textContent, /Due date was 31 Dec 2025.*overdue.*only until 31 Dec 2028/s);
  assert.match(body(), /value at 1%, 0\.5% from 10 Jul 2024/, 'the TCS rates of the year');
  assert.match(body(), /ZIP or JSON.*Excel.*PDF.*Type the totals/s);

  // April: portal ZIP
  await w.uploadGstr1({ files: [file(w, 'returns_042024_R1.zip', await O.zipApr(JSZip), 'application/zip')], value: '' });
  let up = await read(upId('2024-04'));
  assert.deepEqual([up.source, up.months, up.json.b2b.length, up.json.hsn.data.length], ['zip', ['2024-04'], 2, 2]);
  assert.match(pg.$('g9Msg').textContent, /Saved 1 GSTR-1 file/);

  // May: offline-tool Excel — the month comes from the picker
  pg.$('g9G1Period').value = '2024-05';
  const xl = XLSX.write(O.workbookMay(XLSX), { type: 'array', bookType: 'xlsx' });
  await w.uploadGstr1({ files: [file(w, 'GSTR1_May.xlsx', new Uint8Array(xl))], value: '' });
  up = await read(upId('2024-05'));
  assert.deepEqual([up.source, up.json.fp, up.json.b2cl.length], ['excel', '052024', 1]);

  // June: the PDF is read into the form, nothing saved until you press Save
  await w.uploadGstr1({ files: [file(w, 'GSTR1_Jun.pdf', O.pdfJun(jsPDF), 'application/pdf')], value: '' });
  await sleep(100);
  assert.ok(!(await read(upId('2024-06'))), 'not saved yet');
  assert.match(pg.$('g9TotForm').textContent, /Figures read from GSTR1_Jun\.pdf — Jun 2024/);
  assert.match(pg.$('g9TotForm').textContent, /matches the PDF's Total Liability/);
  assert.match(pg.$('g9TotForm').textContent, /amendments \(9A/);
  const inp = (k, c) => pg.$('g9TotForm').querySelector(`input[data-k="${k}"][data-c="${c}"]`);
  assert.deepEqual([inp('b2b', 'T').value, inp('b2c', 'C').value, inp('cnTax', 'T').value], ['30000', '1250', '2000']);
  w.setTot('exempt', 'T', '450');   // you correct a figure (the input's onchange)
  await w.saveTotals();
  up = await read(upId('2024-06'));
  assert.deepEqual([up.source, up.file, up.json.__vt_totals.b2b.T, up.json.__vt_totals.exempt.T], ['pdf', 'GSTR1_Jun.pdf', 30000, 450]);
  assert.equal(pg.$('g9TotForm').textContent, '', 'form closed');

  // July: typed by hand
  pg.$('g9G1Period').value = '2024-07';
  w.openTotals();
  assert.match(pg.$('g9TotForm').textContent, /Totals from the filed GSTR-1 — Jul 2024/);
  Object.entries({ 'b2b|T': 12000, 'b2b|C': 300, 'b2b|S': 300, 'b2c|T': 70000, 'b2c|C': 1750, 'b2c|S': 1750 }).forEach(([k, v]) => {
    const [a, c] = k.split('|'); w.setTot(a, c, String(v));
  });
  await w.saveTotals();
  up = await read(upId('2024-07'));
  assert.deepEqual([up.source, up.json.__vt_totals.b2c.T, up.json.fp], ['typed', 70000, '072024']);

  // Part II follows what was filed; R1 says there are no books for these months (you weren't on VISUTRA yet)
  const v = w.G9.res.values;
  assert.equal(v['4B'].T, 15000 + 20000 + 30000 + 12000, 'B2B: Apr ZIP + May Excel + Jun PDF + Jul typed');
  assert.equal(v['4A'].T, 40000 + 360000 + 60000 + 70000);
  const r1 = w.G9.res.recon.checks.R1.rows;
  assert.ok(r1.filter(r => ['Apr 2024', 'May 2024', 'Jun 2024', 'Jul 2024'].includes(r.period)).every(r => r.status === 'na' && /No books/.test(r.note)));
  assert.match(body(), /Not added yet: Aug 2024, .*Mar 2025/);
  assert.match(body(), /Jun 2024<\/b>|Jun 2024 · PDF — totals/);

  // Edit the typed July totals: the form comes back filled; moving it to August replaces the July entry
  const jul = w.G9.uploads.find(u => u.period === '2024-07');
  w.editTotals(jul.id);
  assert.equal(inp('b2c', 'T').value, '70000');
  pg.$('g9TotPeriod').value = '2024-08';
  await w.saveTotals();
  assert.ok(!(await read(upId('2024-07'))));
  assert.equal((await read(upId('2024-08'))).json.__vt_totals.b2c.T, 70000);
});

test('the wrong year or GSTIN is refused with a clear message', async () => {
  await world();
  const pg = await openYear('2024-25'), w = pg.w;
  const other = Object.assign({}, O.aprB2b, { gstin: '27AAAAA0000A1Z5' });
  await w.uploadGstr1({ files: [file(w, 'x.json', JSON.stringify(other), 'application/json')], value: '' });
  assert.match(pg.$('g9Msg').textContent, /is for GSTIN 27AAAAA0000A1Z5/);
  await w.uploadGstr1({ files: [file(w, 'y.json', JSON.stringify(Object.assign({}, O.aprB2b, { fp: '042025' })), 'application/json')], value: '' });
  assert.match(pg.$('g9Msg').textContent, /outside FY 2024-25.*choose that year in step 1 first/);
  const pdf = O.pdfJun(jsPDF, O.PDF_JUN.map(l => l.replace('Financial year 2024-25', 'Financial year 2023-24')));
  await w.uploadGstr1({ files: [file(w, 'old.pdf', pdf, 'application/pdf')], value: '' });
  assert.match(pg.$('g9Msg').textContent, /old\.pdf is for 06\/2023, outside FY 2024-25/);
  assert.equal(w.G9.tot, null);
});

test('old years: time-barred banner, old layout, 9 months in FY 2017-18', async () => {
  await world();
  let pg = await openYear('2020-21');
  assert.match(pg.$('g9Banner').textContent, /no longer accepts GSTR-9 for 2020-21.*3 years after their due date/s);
  pg.w.goStep(6);
  assert.doesNotMatch(pg.$('g9Body').textContent, /\b6A1\b|\b8H1\b/);
  pg = await openYear('2017-18');
  assert.equal(pg.w.G9.res.recon.checks.R1.rows.length, 9);
  assert.match(pg.$('g9Body').textContent, /no TCS before that|Quarter|Jul 2017/);
});
