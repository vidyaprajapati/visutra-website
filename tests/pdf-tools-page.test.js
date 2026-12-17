// PDF Tools page (tools/pdf-tools.html): the 24-tool hub, search, every tool screen opens,
// and real runs of Merge, Split, Protect and Create PDF in the page, with the usage log.
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const { reset, pool } = require('./lib/fakesb');
const { loadPage, sleep, closeAll, A } = require('./lib/sbload');
const C = require('@cantoo/pdf-lib');
after(async () => { closeAll(); await pool.end(); });

// pdf-lib from Node, made to accept the page's (jsdom) byte arrays
const toNode = b => b && typeof b === 'object' && 'byteLength' in b ? Uint8Array.from(b) : b;
const arr = x => Array.isArray(x) ? Array.from(x) : x;
const wrap = d => { const ap = d.addPage.bind(d), cp = d.copyPages.bind(d), ep = d.embedPdf.bind(d), pn = d.embedPng.bind(d), jp = d.embedJpg.bind(d);
  d.addPage = x => ap(arr(x)); d.copyPages = (s, i) => cp(s, arr(i)); d.embedPdf = (s, i) => ep(s, arr(i)); d.embedPng = b => pn(toNode(b)); d.embedJpg = b => jp(toNode(b)); return d; };
const LIB = Object.assign({}, C, { PDFDocument: { create: async (...a) => wrap(await C.PDFDocument.create(...a)), load: async (b, o) => wrap(await C.PDFDocument.load(toNode(b), o)) } });
const opts = { before: w => { w.PDFLib = LIB; w.TextDecoder = TextDecoder; w.TextEncoder = TextEncoder; w.__dl = []; w.HTMLAnchorElement.prototype.click = function () { w.__dl.push(this.getAttribute('download')); }; } };
const ALL = ['merge', 'split', 'compress', 'edit', 'sign', 'converter', 'img2pdf', 'pdf2img', 'extractimg', 'protect', 'unlock', 'rotate', 'remove', 'extract', 'rearrange', 'webpage', 'ocr', 'watermark', 'numbers', 'overlay', 'compare', 'weboptimize', 'redact', 'create'];

async function pdf(labels) { const d = await C.PDFDocument.create(), f = await d.embedFont(C.StandardFonts.Helvetica); labels.forEach(t => d.addPage([300, 400]).drawText(t, { x: 20, y: 300, size: 14, font: f })); return d.save(); }
function give(w, input, files) { Object.defineProperty(input, 'files', { value: files, configurable: true }); input.dispatchEvent(new w.Event('change')); }
const file = (w, bytes, name) => new w.File([bytes], name, { type: 'application/pdf' });
const bytesOf = w => new Promise(res => { const r = new w.FileReader(); r.onload = () => res(new Uint8Array(r.result)); r.readAsArrayBuffer(w.PT.lastDownload.blob); });
async function until(fn, ms = 4000) { const t = Date.now(); while (Date.now() - t < ms) { const v = fn(); if (v) return v; await sleep(40); } return fn(); }

test('hub: all 24 tools in groups with their own icons; search narrows the list', async () => {
  await reset();
  const { w, $ } = loadPage('tools/pdf-tools.html', A, opts);
  const cards = [...w.document.querySelectorAll('.pt-card')];
  assert.equal(cards.length, 24);
  assert.deepEqual(cards.map(c => c.dataset.tool).sort(), ALL.slice().sort());
  assert.equal(w.document.querySelectorAll('.pt-card svg').length, 24);
  assert.equal(w.document.querySelectorAll('[data-icon]').length, 0);
  assert.deepEqual(Object.keys(w.PT.TOOLS).sort(), ALL.slice().sort());
  const s = $('ptSearch'); s.value = 'sign'; s.dispatchEvent(new w.Event('input'));
  assert.deepEqual(cards.filter(c => !c.hidden).map(c => c.dataset.tool), ['sign']);
  assert.equal([...w.document.querySelectorAll('.pt-group')].filter(g => !g.hidden).length, 1);
  assert.doesNotMatch(w.document.documentElement.outerHTML, /adsbygoogle|googlesyndication|fonts\.googleapis|gstatic/);
});

test('every tool screen opens from its link and goes back to the hub', async () => {
  const { w, $ } = loadPage('tools/pdf-tools.html', A, opts);
  for (const id of ALL) {
    w.location.hash = id; await sleep(5);
    assert.equal($('ptWork').hidden, false, id);
    assert.equal($('ptHome').hidden, true, id);
    assert.equal($('ptTitle').textContent, w.PT.TOOLS[id].name);
    assert.ok($('ptRun') || id === 'webpage', id + ' has a run button');
  }
  w.PT.home(); await sleep(5);
  assert.equal($('ptHome').hidden, false);
});

test('merge two PDFs in the page: one joined download, usage logged', async () => {
  await reset(); await pool.query('truncate public.tool_usage');
  await pool.query('insert into auth.users(id, email) values ($1, $2) on conflict (id) do nothing', [A.uid, A.email]);
  const { w, $ } = loadPage('tools/pdf-tools.html', A, opts);
  w.location.hash = 'merge'; await sleep(10);
  $('ptRun').click(); await until(() => /two/.test($('ptMsg').textContent));
  assert.match($('ptMsg').textContent, /at least two/);
  give(w, $('ptFile'), [file(w, await pdf(['A1', 'A2']), 'bill.pdf'), file(w, await pdf(['B1']), 'b.pdf')]);
  await until(() => w.document.querySelectorAll('.pt-files li').length === 2);
  $('ptRun').click();
  await until(() => w.__dl.length);
  assert.deepEqual(w.__dl, ['bill_merged.pdf']);
  const out = await C.PDFDocument.load(await bytesOf(w));
  assert.equal(out.getPageCount(), 3);
  await sleep(300); const rows = (await pool.query('select tool, mode from public.tool_usage')).rows;
  assert.deepEqual(rows.map(r => [r.tool, r.mode]), [['pdf_tools', 'merge']]);
});

test('split by ranges gives a ZIP; protect checks the passwords and makes a locked PDF', async () => {
  const { w, $ } = loadPage('tools/pdf-tools.html', A, Object.assign({}, opts, { before: x => { opts.before(x); x.JSZip = require('jszip'); } }));
  w.location.hash = 'split'; await sleep(10);
  give(w, $('ptFile'), [file(w, await pdf(['1', '2', '3', '4']), 'doc.pdf')]);
  await until(() => /4 pages/.test($('ptBody').textContent));
  $('ptRanges').value = '1-2, 3-'; $('ptRun').click();
  await until(() => w.__dl.length);
  assert.deepEqual(w.__dl, ['doc_split.zip']);
  assert.equal(w.document.querySelectorAll('#ptResult .row').length, 2);

  w.location.hash = 'protect'; await sleep(10); w.__dl.length = 0;
  give(w, $('ptFile'), [file(w, await pdf(['Secret']), 'rate.pdf')]);
  await until(() => w.document.querySelector('.pt-files'));
  $('ptPw1').value = 'visu1234'; $('ptPw2').value = 'visu12'; $('ptRun').click();
  await until(() => /do not match/.test($('ptMsg').textContent));
  $('ptPw2').value = 'visu1234'; $('ptRun').click();
  await until(() => w.__dl.length);
  assert.deepEqual(w.__dl, ['rate_protected.pdf']);
  assert.equal($('ptPw1').value, '', 'the password is cleared from the form');
  const bytes = await bytesOf(w);
  assert.equal(w.VTPdf.isEncrypted(bytes), true);

  // the locked PDF is refused by another tool with a clear message
  w.location.hash = 'rotate'; await sleep(10);
  give(w, $('ptFile'), [file(w, bytes, 'rate_protected.pdf')]);
  await until(() => /Unlock it first/.test($('ptMsg').textContent));
  assert.match($('ptMsg').textContent, /Unlock it first/);
});

test('create PDF from typed text', async () => {
  const { w, $ } = loadPage('tools/pdf-tools.html', A, opts);
  w.location.hash = 'create'; await sleep(10);
  $('ptCrTitle').value = 'Price list'; $('ptCrText').value = 'Washing machine cover 299\nFridge cover 249';
  $('ptRun').click(); await until(() => w.__dl.length);
  assert.deepEqual(w.__dl, ['Price list.pdf']);
  const d = await C.PDFDocument.load(await bytesOf(w));
  assert.equal(d.getPageCount(), 1);
});
