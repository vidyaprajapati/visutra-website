// PDF Tools engine (tools/assets/pdf-core.js) on real PDFs: page work, password protect/unlock,
// watermark, page numbers, edit/sign item placement (incl. rotated pages), overlay, compare, create, OCR layer.
const { test } = require('node:test');
const assert = require('node:assert/strict');
global.PDFLib = require('@cantoo/pdf-lib');
global.pdfjsLib = require('pdfjs-dist/legacy/build/pdf.js');
const V = require('../tools/assets/pdf-core.js');
const { PDFDocument, StandardFonts, degrees } = global.PDFLib;

async function make(labels, o) {
  o = o || {};
  const d = await PDFDocument.create(), f = await d.embedFont(StandardFonts.Helvetica);
  labels.forEach((t, i) => { const p = d.addPage([400, 600]); p.drawText(t, { x: 50, y: 500, size: 20, font: f }); if (o.rotate && o.rotate[i]) p.setRotation(degrees(o.rotate[i])); });
  return d.save();
}
const texts = async b => (await V.textLines(b)).map(p => p.map(l => l.text).join(' | '));
const load = b => PDFDocument.load(b);

test('merge, split, extract, remove, reorder, rotate keep the right pages', async () => {
  const a = await make(['A1', 'A2']), b = await make(['B1']);
  const m = await V.merge([{ type: 'pdf', bytes: a }, { type: 'pdf', bytes: b }]);
  assert.deepEqual(await texts(m), ['A1', 'A2', 'B1']);
  const s = await V.split(m, { ranges: '1-2, 3' }, 'doc.pdf');
  assert.equal(s.length, 2); assert.match(s[0].name, /^doc_pages?1-2\.pdf$/);
  assert.deepEqual(await texts(s[0].bytes), ['A1', 'A2']);
  assert.deepEqual((await V.split(m, { each: true }, 'doc.pdf')).length, 3);
  assert.deepEqual(await texts(await V.extractPages(m, [2, 0])), ['A1', 'B1']);   // pages keep their order
  assert.deepEqual(await texts(await V.removePages(m, [1])), ['A1', 'B1']);
  assert.deepEqual(await texts(await V.reorder(m, [2, 1, 0])), ['B1', 'A2', 'A1']);
  const r = await load(await V.rotate(m, { 0: 90, 2: 270 }));
  assert.deepEqual(r.getPages().map(p => p.getRotation().angle), [90, 0, 270]);
  await assert.rejects(V.removePages(m, [0, 1, 2]), /every page/);
  assert.deepEqual(V.parseRanges('odd', 5), [0, 2, 4]);
  assert.deepEqual(V.parseRanges('2-', 4), [1, 2, 3]);
  assert.throws(() => V.parseRanges('9', 3), /3/);
});

test('protect asks for the password; unlock needs the right one; a protected PDF is refused by other tools', async () => {
  const a = await make(['Secret page']);
  const p = await V.protect(a, { userPassword: 'visu1234', allowPrint: true });
  assert.equal(V.isEncrypted(p), true);
  await assert.rejects(V.open(p), e => e.code === 'password');
  await assert.rejects(V.merge([{ type: 'pdf', bytes: p }, { type: 'pdf', bytes: a }]), e => e.code === 'password');
  await assert.rejects(V.unlock(p, 'wrong'), /not right/);
  await assert.rejects(V.unlock(p, ''), /password/);
  const u = await V.unlock(p, 'visu1234');
  assert.equal(V.isEncrypted(u), false);
  assert.deepEqual(await texts(u), ['Secret page']);
});

test('watermark and page numbers are written on the pages', async () => {
  const a = await make(['One', 'Two', 'Three']);
  const w = await V.watermark(a, { text: 'CONFIDENTIAL', opacity: 0.2, angle: 45, position: 'center', pages: '2-' });
  const t = await texts(w);
  assert.ok(!t[0].includes('CONFIDENTIAL') && t[1].includes('CONFIDENTIAL') && t[2].includes('CONFIDENTIAL'));
  await assert.rejects(V.watermark(a, { text: 'गोपनीय' }), /picture/);
  const n = await texts(await V.pageNumbers(a, { format: 'Page {n} of {N}', position: 'bottom-center', skipFirst: true }));
  assert.ok(!/Page 1/.test(n[0]) && n[1].includes('Page 2 of 3') && n[2].includes('Page 3 of 3'));
});

test('edit items land where they were placed — upright and rotated pages', async () => {
  const a = await make(['Upright', 'Turned'], { rotate: [0, 90] });
  const out = await V.addItems(a, [{ page: 0, type: 'text', x: 100, y: 200, w: 200, h: 20, text: 'Added here', size: 12 },
    { page: 0, type: 'rect', x: 40, y: 490, w: 120, h: 40, fill: '#FFFFFF' }]);
  const doc = await pdfjsLib.getDocument({ data: new Uint8Array(out), isEvalSupported: false }).promise;
  const items = (await (await doc.getPage(1)).getTextContent()).items.filter(i => i.str === 'Added here');
  assert.equal(items.length, 1);
  assert.ok(Math.abs(items[0].transform[4] - 100) < 1 && items[0].transform[5] > 200 && items[0].transform[5] < 220, 'text sits inside its box');
  assert.equal((await load(out)).getPageCount(), 2);
  await assert.rejects(V.addItems(a, [{ page: 1, type: 'text', x: 1, y: 1, w: 50, h: 20, text: 'x', rotate: 90 }]), /picture/);
  await assert.rejects(V.addItems(a, [{ page: 0, type: 'text', x: 1, y: 1, w: 50, h: 20, text: '₹ 500' }]), /picture/);
  // rotated page: the viewer's box → PDF points through pdf.js, as the page does
  const pg = await doc.getPage(2), vp = pg.getViewport({ scale: 1 });
  assert.equal(vp.rotation, 90);
  const [x, y] = vp.convertToPdfPoint(0, vp.height);   // bottom-left of what the user sees
  assert.ok(x >= 0 && x <= 400 && y >= 0 && y <= 600);
});

test('overlay, compare, create PDF and the OCR text layer', async () => {
  const doc = await make(['Body text']), head = await make(['LETTERHEAD']);
  const o = await texts(await V.overlay(doc, head, { mode: 'background', which: 'all' }));
  assert.ok(o[0].includes('LETTERHEAD') && o[0].includes('Body text'));
  const c = await V.compareText(await make(['Rate is 100 per piece']), await make(['Rate is 120 per piece', 'New page']));
  assert.equal(c.same, false);
  assert.equal(c.pages[0].changed, true);
  assert.ok(c.pages[0].ops.some(x => x.op === '+' && x.t.includes('120')) && c.pages[0].ops.some(x => x.op === '-' && x.t.includes('100')));
  assert.equal(c.pages[1].inA, false);
  const same = await V.compareText(doc, doc); assert.equal(same.same, true);
  const long = Array.from({ length: 120 }, (_, i) => 'Line number ' + (i + 1)).join('\n');
  const cr = await V.textToPdf({ title: 'Price list', text: long, size: 11, pageSize: 'A4' });
  const ct = await texts(cr); assert.ok(ct.length >= 2 && ct[0].includes('Price list') && ct.join(' ').includes('Line number 120'));
  const r = await V.addTextLayer(doc, [{ index: 0, imgW: 800, imgH: 1200, words: [{ text: 'GSTIN', bbox: { x0: 100, y0: 100, x1: 220, y1: 130 } }, { text: 'नमस्ते', bbox: { x0: 300, y0: 100, x1: 400, y1: 130 } }] }]);
  assert.equal(r.placed, 1); assert.equal(r.skipped, 1);
  assert.ok((await texts(r.bytes))[0].includes('GSTIN'));
});

test('images to PDF and the light compress keep a valid PDF', async () => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');
  const p = await V.imagesToPdf([{ bytes: png, type: 'png' }, { bytes: png, type: 'png' }], { pageSize: 'A4', margin: 18 });
  const d = await load(p); assert.equal(d.getPageCount(), 2);
  assert.ok(Math.abs(d.getPage(0).getWidth() - 595.28) < 0.5);
  const big = await make(Array.from({ length: 20 }, (_, i) => 'Page ' + i));
  const small = await V.compressLight(big); assert.equal((await load(small)).getPageCount(), 20);
});
