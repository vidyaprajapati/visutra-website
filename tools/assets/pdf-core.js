/* VISUTRA PDF Tools — the PDF work itself, on bytes (Uint8Array in, Uint8Array out).
   Everything runs in the browser: files never leave the device.
   Needs: PDFLib (@cantoo/pdf-lib — pdf-lib with password support) and, for reading / rendering, pdfjsLib.
   The page (pdf-tools.js) does the screens, canvas work and downloads; this file is also run by the tests in Node. */
(function (root) {
  'use strict';
  const L = () => { const P = root.PDFLib; if (!P) throw new Error('PDF library not loaded'); return P; };
  const num = v => { const n = Number(v); return isFinite(n) ? n : 0; };
  const PAGE = { A4: [595.28, 841.89], Letter: [612, 792], Legal: [612, 1008], A5: [419.53, 595.28] };

  /* ---------- open / save ---------- */
  // A PDF with a password to open can't be worked on until it is unlocked; one with only an owner password
  // (no password to open, but "no editing") is opened as it is.
  async function open(bytes, opt) {
    const { PDFDocument } = L();
    if (isEncrypted(bytes)) {   // password to open → refuse; owner-only ("no editing") → open with the empty password
      try { return await PDFDocument.load(bytes, Object.assign({ password: '', updateMetadata: false }, opt || {})); }
      catch (e) { const err = new Error('This PDF is protected with a password. Unlock it first (Unlock PDF).'); err.code = 'password'; throw err; }
    }
    try { return await PDFDocument.load(bytes, Object.assign({ updateMetadata: false }, opt || {})); }
    catch (e) {
      const m = String(e && e.message || e);
      if (/password/i.test(m)) { const err = new Error('This PDF is protected with a password. Unlock it first (Unlock PDF).'); err.code = 'password'; throw err; }
      if (/encrypt/i.test(m)) return PDFDocument.load(bytes, Object.assign({ ignoreEncryption: true, updateMetadata: false }, opt || {}));
      const err = new Error('This file could not be read as a PDF.'); err.code = 'bad'; throw err;
    }
  }
  const save = (doc, opt) => doc.save(Object.assign({ useObjectStreams: true }, opt || {}));
  async function fresh(src, indices) {   // a new PDF with these pages of src (in this order)
    const { PDFDocument } = L(), out = await PDFDocument.create();
    const pages = await out.copyPages(src, indices || src.getPageIndices());
    pages.forEach(p => out.addPage(p));
    return out;
  }
  async function pageCount(bytes) { return (await open(bytes)).getPageCount(); }

  /* ---------- page ranges: "1-3, 5, 8-", "odd", "even", "last" → 0-based indices ---------- */
  function parseRanges(text, total) {
    const out = [], s = String(text || '').toLowerCase().replace(/\s+/g, '');
    if (!s || s === 'all') return Array.from({ length: total }, (_, i) => i);
    s.split(/[,;]/).filter(Boolean).forEach(part => {
      if (part === 'odd' || part === 'even') { for (let i = part === 'odd' ? 0 : 1; i < total; i += 2) out.push(i); return; }
      const m = part.replace(/last/g, String(total)).match(/^(\d+)?(-)?(\d+)?$/);
      if (!m || (!m[1] && !m[3])) throw new Error('Page range "' + part + '" is not valid. Use e.g. 1-3, 5, 8-');
      const a = m[1] ? +m[1] : 1, b = m[2] ? (m[3] ? +m[3] : total) : a;
      if (a < 1 || b < 1 || a > total || b > total) throw new Error('Page ' + Math.max(a, b) + ' does not exist — this PDF has ' + total + ' page' + (total === 1 ? '' : 's') + '.');
      for (let i = Math.min(a, b); i <= Math.max(a, b); i++) out.push(i - 1);
    });
    return out;
  }
  const uniq = a => [...new Set(a)];

  /* ---------- merge (PDFs and images) ---------- */
  async function merge(files) {   // files: [{ bytes, type: 'pdf'|'jpg'|'png', name }]
    const { PDFDocument } = L(), out = await PDFDocument.create();
    for (const f of files) {
      if (f.type === 'pdf') {
        const src = await open(f.bytes).catch(e => { e.message = (f.name ? f.name + ': ' : '') + e.message; throw e; });
        (await out.copyPages(src, src.getPageIndices())).forEach(p => out.addPage(p));
      } else await addImagePage(out, f, { pageSize: 'A4', margin: 24 });
    }
    if (!out.getPageCount()) throw new Error('Add at least one file.');
    return save(out);
  }

  /* ---------- split ---------- */
  // mode: { ranges:'1-3,4-6' } → one file per group | { every: n } | { each: true } | { pick:'1,3,5' } → one file
  async function split(bytes, mode, baseName) {
    const src = await open(bytes), total = src.getPageCount(), base = (baseName || 'document').replace(/\.pdf$/i, ''), out = [];
    let groups;
    if (mode.each) groups = Array.from({ length: total }, (_, i) => [i]);
    else if (mode.every) { const n = Math.max(1, Math.floor(num(mode.every))); groups = []; for (let i = 0; i < total; i += n) groups.push(Array.from({ length: Math.min(n, total - i) }, (_, k) => i + k)); }
    else groups = String(mode.ranges || '').split(/[,;]/).filter(s => s.trim()).map(r => parseRanges(r, total));
    if (!groups.length) throw new Error('Type the page ranges, e.g. 1-3, 4-6');
    for (const g of groups) {
      const d = await fresh(src, g), a = g[0] + 1, b = g[g.length - 1] + 1;
      out.push({ name: `${base}_${a === b ? 'page' + a : 'pages' + a + '-' + b}.pdf`, bytes: await save(d) });
    }
    return out;
  }

  /* ---------- pages: select / remove / reorder / rotate ---------- */
  async function extractPages(bytes, indices) {
    const src = await open(bytes); const ix = uniq(indices).filter(i => i >= 0 && i < src.getPageCount());
    if (!ix.length) throw new Error('Pick at least one page.');
    return save(await fresh(src, ix.sort((a, b) => a - b)));
  }
  async function removePages(bytes, indices) {
    const src = await open(bytes), drop = new Set(indices), keep = src.getPageIndices().filter(i => !drop.has(i));
    if (!keep.length) throw new Error('You can\'t remove every page.');
    if (keep.length === src.getPageCount()) throw new Error('Pick the pages to remove.');
    return save(await fresh(src, keep));
  }
  async function reorder(bytes, order) {
    const src = await open(bytes), n = src.getPageCount();
    if (order.length !== n || uniq(order).length !== n || order.some(i => i < 0 || i >= n)) throw new Error('The new order must use every page once.');
    return save(await fresh(src, order));
  }
  // turns: { pageIndex: degrees } added to each page's current rotation (90 = clockwise)
  async function rotate(bytes, turns) {
    const { degrees } = L(), doc = await open(bytes);
    doc.getPages().forEach((p, i) => { const t = num(turns[i]); if (t % 360) p.setRotation(degrees(((p.getRotation().angle + t) % 360 + 360) % 360)); });
    return save(doc);
  }

  /* ---------- images → PDF ---------- */
  async function addImagePage(doc, img, o) {
    const im = img.type === 'png' ? await doc.embedPng(img.bytes) : await doc.embedJpg(img.bytes);
    o = o || {}; const margin = num(o.margin);
    let w, h;
    if (o.pageSize === 'fit' || !PAGE[o.pageSize]) { w = im.width + 2 * margin; h = im.height + 2 * margin; }
    else {
      [w, h] = PAGE[o.pageSize];
      const land = o.orientation === 'landscape' || (o.orientation !== 'portrait' && im.width > im.height);
      if (land) [w, h] = [h, w];
    }
    const page = doc.addPage([w, h]), s = Math.min((w - 2 * margin) / im.width, (h - 2 * margin) / im.height, o.pageSize === 'fit' ? 1 : Infinity);
    const dw = im.width * s, dh = im.height * s;
    page.drawImage(im, { x: (w - dw) / 2, y: (h - dh) / 2, width: dw, height: dh });
    return page;
  }
  async function imagesToPdf(images, o) {
    const { PDFDocument } = L(), doc = await PDFDocument.create();
    for (const img of images) await addImagePage(doc, img, o);
    if (!doc.getPageCount()) throw new Error('Add at least one image.');
    return save(doc);
  }

  /* ---------- protect / unlock ---------- */
  async function protect(bytes, o) {
    if (!o.userPassword) throw new Error('Type a password.');
    const doc = await open(bytes), copy = await fresh(doc);
    copy.encrypt({ userPassword: String(o.userPassword), ownerPassword: String(o.ownerPassword || o.userPassword + '#owner' + Math.random().toString(36).slice(2)),
      permissions: { printing: o.allowPrint === false ? false : 'highResolution', modifying: !!o.allowModify, copying: !!o.allowCopy, annotating: !!o.allowModify, fillingForms: true, contentAccessibility: true, documentAssembly: !!o.allowModify } });
    return copy.save({ useObjectStreams: false });
  }
  async function unlock(bytes, password) {
    const { PDFDocument } = L();
    let src;
    try { src = await PDFDocument.load(bytes, { password: String(password || ''), updateMetadata: false }); }
    catch (e) {
      const m = String(e && e.message || e);
      if (/password/i.test(m)) { const err = new Error(password ? 'That password is not right.' : 'This PDF needs its password to open — type it.'); err.code = 'password'; throw err; }
      const err = new Error('This file could not be read as a PDF.'); err.code = 'bad'; throw err;
    }
    return save(await fresh(src));   // a fresh copy carries no password at all
  }
  function isEncrypted(bytes) {   // the trailer (end of the file, or the start for linearized files) names an /Encrypt dictionary
    const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes), dec = new TextDecoder('latin1');
    return /\/Encrypt\s/.test(dec.decode(b.subarray(Math.max(0, b.length - 8192))) + ' ' + dec.decode(b.subarray(0, Math.min(b.length, 8192))));
  }

  /* ---------- stamps: watermark, page numbers, edits, signatures ---------- */
  const rgbOf = hex => { const m = String(hex || '#000000').replace('#', '').match(/^([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i) || [0, '00', '00', '00']; return L().rgb(parseInt(m[1], 16) / 255, parseInt(m[2], 16) / 255, parseInt(m[3], 16) / 255); };
  // the built-in PDF fonts know only Western letters; anything else (₹, Hindi …) the page sends as a picture (imageBytes)
  const standardOk = s => /^[\x20-\x7E\u00A0-\u00FF\u2013\u2014\u2018\u2019\u201C\u201D\u2022\u2026\u20AC]*$/.test(String(s || ''));
  async function font(doc, name) { const { StandardFonts } = L(); return doc.embedFont(StandardFonts[name] || StandardFonts.Helvetica); }

  async function watermark(bytes, o) {
    const { degrees } = L(), doc = await open(bytes), pages = doc.getPages();
    const pick = new Set(parseRanges(o.pages || 'all', pages.length)), opacity = Math.min(1, Math.max(0.03, num(o.opacity) || 0.2));
    const f = o.imageBytes ? null : await font(doc, 'HelveticaBold');
    if (!o.imageBytes && !standardOk(o.text)) throw new Error('This text needs to be sent as a picture.');
    if (!o.imageBytes && !String(o.text || '').trim()) throw new Error('Type the watermark text.');
    const img = o.imageBytes ? (o.imageType === 'png' ? await doc.embedPng(o.imageBytes) : await doc.embedJpg(o.imageBytes)) : null;
    pages.forEach((p, i) => {
      if (!pick.has(i)) return;
      const { width: W, height: H } = p.getSize(), ang = num(o.angle), size = num(o.size) || Math.round(Math.min(W, H) / 9);
      const draw = (cx, cy) => {
        if (img) {
          const k = (num(o.scale) || 40) / 100 * Math.min(W, H) / Math.max(img.width, img.height), w = img.width * k, h = img.height * k;
          const r = ang * Math.PI / 180, x = cx - (w / 2 * Math.cos(r) - h / 2 * Math.sin(r)), y = cy - (w / 2 * Math.sin(r) + h / 2 * Math.cos(r));
          p.drawImage(img, { x, y, width: w, height: h, rotate: degrees(ang), opacity });
        } else {
          const tw = f.widthOfTextAtSize(o.text, size), r = ang * Math.PI / 180;
          const x = cx - (tw / 2 * Math.cos(r) - size / 3 * Math.sin(r)), y = cy - (tw / 2 * Math.sin(r) + size / 3 * Math.cos(r));
          p.drawText(o.text, { x, y, size, font: f, color: rgbOf(o.color || '#C1401F'), rotate: degrees(ang), opacity });
        }
      };
      if (o.position === 'tile') { for (let y = H * 0.15; y < H; y += H / 3) for (let x = W * 0.25; x < W; x += W / 2) draw(x, y); }
      else {
        const P = { center: [W / 2, H / 2], top: [W / 2, H * 0.88], bottom: [W / 2, H * 0.12] }[o.position || 'center'] || [W / 2, H / 2];
        draw(P[0], P[1]);
      }
    });
    return save(doc);
  }

  async function pageNumbers(bytes, o) {
    const doc = await open(bytes), pages = doc.getPages(), f = await font(doc, 'Helvetica');
    const total = pages.length, start = Math.floor(num(o.start)) || 1, size = num(o.size) || 10, margin = num(o.margin) || 24;
    const pick = new Set(parseRanges(o.pages || 'all', total)), fmt = o.format || 'Page {n} of {N}';
    if (!standardOk(fmt)) throw new Error('Use Western letters and digits in the page number format.');
    // page k of the file is number k (+ start - 1); "skip the first page" just leaves the cover unnumbered
    const Ntot = total + start - 1;
    pages.forEach((p, i) => {
      if (!pick.has(i) || (o.skipFirst && i === 0)) return;
      const { width: W, height: H } = p.getSize(), txt = fmt.replace(/\{n\}/g, String(i + start)).replace(/\{N\}/g, String(Ntot)), tw = f.widthOfTextAtSize(txt, size);
      const pos = o.position || 'bottom-center', y = /^top/.test(pos) ? H - margin - size : margin;
      const x = /left$/.test(pos) ? margin : /right$/.test(pos) ? W - margin - tw : (W - tw) / 2;
      p.drawText(txt, { x, y, size, font: f, color: rgbOf(o.color || '#333333') });
    });
    return save(doc);
  }

  // items: [{ page, type:'text'|'image'|'rect', x, y, w, h, rotate, text, size, color, fill, bold, imageBytes, imageType, opacity }]
  // x, y = the box's corner nearest the PDF origin, in PDF points (bottom-left, the page's own unrotated space — the page
  // gets these from pdf.js viewport.convertToPdfPoint); rotate = the page's rotation, so pictures stand upright on turned pages.
  async function addItems(bytes, items) {
    const { degrees } = L(), doc = await open(bytes), pages = doc.getPages(), fonts = {}, imgs = new Map();
    for (const it of items) {
      const p = pages[it.page]; if (!p) continue;
      const op = it.opacity == null ? 1 : num(it.opacity), x = num(it.x), y = num(it.y), w = num(it.w), h = num(it.h);
      if (it.type === 'rect') p.drawRectangle({ x, y, width: w, height: h, color: rgbOf(it.fill || '#FFFFFF'), opacity: op, borderWidth: 0 });
      else if (it.type === 'image') {
        let im = imgs.get(it.imageBytes);
        if (!im) { im = it.imageType === 'png' ? await doc.embedPng(it.imageBytes) : await doc.embedJpg(it.imageBytes); imgs.set(it.imageBytes, im); }
        p.drawImage(im, { x, y, width: w, height: h, rotate: degrees(num(it.rotate)), opacity: op });
      } else if (it.type === 'text') {
        if (!standardOk(it.text) || num(it.rotate) % 360) throw new Error('This text needs to be sent as a picture.');
        const fn = it.bold ? 'HelveticaBold' : 'Helvetica', f = fonts[fn] = fonts[fn] || await font(doc, fn), size = num(it.size) || 12, top = y + h;
        String(it.text).split('\n').forEach((line, k) => p.drawText(line, { x, y: top - size * (k + 1) * 1.2 + size * 0.25, size, font: f, color: rgbOf(it.color || '#000000'), opacity: op }));
      }
    }
    return save(doc);
  }

  /* ---------- overlay: letterhead / stamp PDF on every page ---------- */
  // mode 'foreground' (on top) or 'background' (underneath); which 'all' | 'first' | 'repeat' (overlay page k on page k, cycling)
  async function overlay(bytes, overBytes, o) {
    const { PDFDocument } = L(), base = await open(bytes), over = await open(overBytes), oc = over.getPageCount(), mode = o.mode || 'background', which = o.which || 'all';
    const out = await PDFDocument.create();
    const basePages = await out.embedPdf(base, base.getPageIndices()), overPages = await out.embedPdf(over, over.getPageIndices());
    base.getPages().forEach((bp, i) => {
      const { width: W, height: H } = bp.getSize(), page = out.addPage([W, H]);
      const ov = which === 'first' ? (i === 0 ? overPages[0] : null) : which === 'repeat' ? overPages[i % oc] : overPages[0];
      const drawOver = () => { if (ov) { const k = Math.min(W / ov.width, H / ov.height); page.drawPage(ov, { x: (W - ov.width * k) / 2, y: (H - ov.height * k) / 2, width: ov.width * k, height: ov.height * k }); } };
      if (mode === 'background') drawOver();
      page.drawPage(basePages[i], { x: 0, y: 0, width: W, height: H });
      if (mode !== 'background') drawOver();
    });
    return save(out);
  }

  /* ---------- pages replaced by pictures (redact, strong compress, flatten) ---------- */
  // images: { pageIndex: { bytes (JPEG), w, h } } — the page keeps its size; its text and drawings are gone
  async function replacePagesWithImages(bytes, images) {
    const { PDFDocument } = L(), src = await open(bytes), out = await PDFDocument.create();
    const keep = await out.copyPages(src, src.getPageIndices());
    for (let i = 0; i < keep.length; i++) {
      const im = images[i];
      if (!im) { out.addPage(keep[i]); continue; }
      const sp = src.getPage(i), { width: W, height: H } = sp.getSize(), rot = sp.getRotation().angle % 180 !== 0;
      const pw = rot ? H : W, ph = rot ? W : H, emb = await out.embedJpg(im.bytes), page = out.addPage([pw, ph]);
      page.drawImage(emb, { x: 0, y: 0, width: pw, height: ph });
    }
    return save(out);
  }

  /* ---------- compress ---------- */
  // light: the same PDF written compactly, unused parts and metadata dropped
  async function compressLight(bytes) {
    const doc = await open(bytes);
    try { doc.setProducer('VISUTRA PDF Tools'); doc.setCreator('VISUTRA PDF Tools'); doc.setKeywords([]); doc.setSubject(''); } catch (e) {}
    const out = await fresh(doc);
    return save(out);
  }
  // medium: every JPEG photo inside re-saved smaller by `encode` (the page does that with a canvas) — text stays text
  // encode(jpegBytes, width, height) → Promise<{ bytes, width, height } | null>
  async function recompressImages(bytes, encode) {
    const { PDFName, PDFRawStream, PDFNumber } = L(), doc = await open(bytes), ctx = doc.context;
    let done = 0, saved = 0;
    for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
      if (!(obj instanceof PDFRawStream)) continue;
      const d = obj.dict;
      if (String(d.get(PDFName.of('Subtype'))) !== '/Image') continue;
      const filter = String(d.get(PDFName.of('Filter')) || ''), cs = String(d.get(PDFName.of('ColorSpace')) || '');
      if (!/DCTDecode/.test(filter) || /\[/.test(filter)) continue;            // only plain JPEG photos
      if (cs && cs !== '/DeviceRGB' && cs !== '/DeviceGray') continue;      // CMYK / indexed: leave alone
      if (d.get(PDFName.of('Decode')) || d.get(PDFName.of('Mask'))) continue;
      const w = num(d.get(PDFName.of('Width')) && d.get(PDFName.of('Width')).asNumber ? d.get(PDFName.of('Width')).asNumber() : 0);
      const h = num(d.get(PDFName.of('Height')) && d.get(PDFName.of('Height')).asNumber ? d.get(PDFName.of('Height')).asNumber() : 0);
      const r = await encode(obj.contents, w, h).catch(() => null);
      if (!r || !r.bytes || r.bytes.length >= obj.contents.length * 0.95) continue;
      const nd = d.clone(ctx);
      nd.set(PDFName.of('Width'), PDFNumber.of(r.width)); nd.set(PDFName.of('Height'), PDFNumber.of(r.height));
      nd.set(PDFName.of('ColorSpace'), PDFName.of(r.gray ? 'DeviceGray' : 'DeviceRGB')); nd.set(PDFName.of('BitsPerComponent'), PDFNumber.of(8));
      nd.delete(PDFName.of('DecodeParms')); nd.set(PDFName.of('Length'), PDFNumber.of(r.bytes.length));
      ctx.assign(ref, PDFRawStream.of(nd, r.bytes));
      done++; saved += obj.contents.length - r.bytes.length;
    }
    return { bytes: await save(doc), images: done, saved };
  }

  /* ---------- reading with pdf.js ---------- */
  const PJS = () => { const p = root.pdfjsLib; if (!p) throw new Error('PDF reader not loaded'); return p; };
  async function pdfjsOpen(bytes, password) {
    try { return await PJS().getDocument({ data: new Uint8Array(bytes), password: password || undefined, isEvalSupported: false }).promise; }
    catch (e) { if (e && e.name === 'PasswordException') { const err = new Error('This PDF is protected with a password. Unlock it first (Unlock PDF).'); err.code = 'password'; throw err; } throw new Error('This file could not be read as a PDF.'); }
  }
  // text of every page, as lines (items on the same baseline joined; a wide gap = a tab, for tables)
  async function textLines(bytes) {
    const doc = await pdfjsOpen(bytes), pages = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const tc = await (await doc.getPage(n)).getTextContent(), rows = [];
      tc.items.forEach(it => {
        if (!it.str || !it.str.trim()) return;
        const y = Math.round(it.transform[5]), x = it.transform[4], w = it.width || 0;
        let row = rows.find(r => Math.abs(r.y - y) <= 2);
        if (!row) { row = { y, items: [] }; rows.push(row); }
        row.items.push({ x, w, s: it.str, h: Math.abs(it.transform[3]) || 10 });
      });
      pages.push(rows.sort((a, b) => b.y - a.y).map(r => {
        const its = r.items.sort((a, b) => a.x - b.x); let line = '', cells = [], cell = '', lastEnd = null;
        its.forEach(it => {
          const gap = lastEnd == null ? 0 : it.x - lastEnd;
          if (lastEnd != null && gap > it.h * 1.6) { cells.push(cell.trim()); cell = ''; line += '\t'; }
          else if (lastEnd != null && gap > it.h * 0.15 && !/\s$/.test(cell)) { cell += ' '; line += ' '; }
          cell += it.s; line += it.s; lastEnd = it.x + it.w;
        });
        cells.push(cell.trim());
        return { text: line.replace(/[ ]+/g, ' ').trim(), cells };
      }));
    }
    return pages;
  }

  /* ---------- compare: word-level differences, page by page ---------- */
  function diffWords(a, b) {
    const A = String(a || '').split(/\s+/).filter(Boolean), B = String(b || '').split(/\s+/).filter(Boolean);
    if (A.length * B.length > 4e6) return [{ op: A.join(' ') === B.join(' ') ? '=' : '~', a: A.join(' '), b: B.join(' ') }];
    const n = A.length, m = B.length, T = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) T[i][j] = A[i] === B[j] ? T[i + 1][j + 1] + 1 : Math.max(T[i + 1][j], T[i][j + 1]);
    const out = [], push = (op, w) => { const l = out[out.length - 1]; if (l && l.op === op) l.t += ' ' + w; else out.push({ op, t: w }); };
    let i = 0, j = 0;
    while (i < n && j < m) { if (A[i] === B[j]) { push('=', A[i]); i++; j++; } else if (T[i + 1][j] >= T[i][j + 1]) { push('-', A[i]); i++; } else { push('+', B[j]); j++; } }
    while (i < n) push('-', A[i++]); while (j < m) push('+', B[j++]);
    return out;
  }
  async function compareText(aBytes, bBytes) {
    const [A, B] = await Promise.all([textLines(aBytes), textLines(bBytes)]), pages = [], n = Math.max(A.length, B.length);
    for (let i = 0; i < n; i++) {
      const ta = (A[i] || []).map(l => l.text).join(' '), tb = (B[i] || []).map(l => l.text).join(' ');
      const ops = diffWords(ta, tb), changed = ops.some(o => o.op !== '=');
      pages.push({ page: i + 1, inA: i < A.length, inB: i < B.length, changed, ops, added: ops.filter(o => o.op === '+').reduce((s, o) => s + o.t.split(' ').length, 0), removed: ops.filter(o => o.op === '-').reduce((s, o) => s + o.t.split(' ').length, 0) });
    }
    return { pagesA: A.length, pagesB: B.length, pages, same: pages.every(p => !p.changed) && A.length === B.length };
  }

  /* ---------- OCR: an invisible text layer over scanned pages (searchable / copyable) ---------- */
  // pages: [{ index, imgW, imgH, words: [{ text, bbox: { x0, y0, x1, y1 } }] }] — bbox in the scanned image's pixels
  async function addTextLayer(bytes, pages) {
    const doc = await open(bytes), f = await font(doc, 'Helvetica'), all = doc.getPages();
    let placed = 0, skipped = 0;
    pages.forEach(pg => {
      const p = all[pg.index]; if (!p) return;
      const { width: W, height: H } = p.getSize(), sx = W / pg.imgW, sy = H / pg.imgH;
      (pg.words || []).forEach(w => {
        const t = String(w.text || '').trim(); if (!t) return;
        if (!standardOk(t)) { skipped++; return; }                          // the built-in font can't carry other scripts
        const bw = (w.bbox.x1 - w.bbox.x0) * sx, bh = (w.bbox.y1 - w.bbox.y0) * sy; if (bw <= 0 || bh <= 0) return;
        let size = bh * 0.9; const tw = f.widthOfTextAtSize(t, size); if (tw > 0) size = Math.max(1, Math.min(size * bw / tw, bh * 1.4));
        p.drawText(t, { x: w.bbox.x0 * sx, y: H - w.bbox.y1 * sy + bh * 0.15, size, font: f, opacity: 0 });
        placed++;
      });
    });
    return { bytes: await save(doc), placed, skipped };
  }

  /* ---------- create a PDF from text ---------- */
  async function textToPdf(o) {
    const { PDFDocument } = L(), doc = await PDFDocument.create(), f = await font(doc, 'Helvetica'), fb = await font(doc, 'HelveticaBold');
    const [W0, H0] = PAGE[o.pageSize] || PAGE.A4, [W, H] = o.orientation === 'landscape' ? [H0, W0] : [W0, H0];
    const size = num(o.size) || 11, margin = num(o.margin) || 50, lh = size * 1.4, maxW = W - 2 * margin;
    if (!standardOk(o.title) || !standardOk(String(o.text || '').replace(/\n/g, ' '))) throw new Error('This text needs to be sent as pictures.');
    let page = doc.addPage([W, H]), y = H - margin;
    const newPage = () => { page = doc.addPage([W, H]); y = H - margin; };
    const line = (s, ff, sz) => { if (y - sz < margin) newPage(); page.drawText(s, { x: margin, y: y - sz, size: sz, font: ff }); y -= sz * 1.4; };
    const wrap = (s, ff, sz) => { const words = s.split(/(\s+)/); let cur = ''; words.forEach(w => { const t = cur + w; if (ff.widthOfTextAtSize(t.trimEnd(), sz) > maxW && cur.trim()) { line(cur.trimEnd(), ff, sz); cur = w.trimStart(); } else cur = t; }); line(cur.trimEnd(), ff, sz); };
    if (o.title && o.title.trim()) { wrap(o.title.trim(), fb, size * 1.7); y -= lh * 0.4; }
    String(o.text || '').replace(/\t/g, '    ').split('\n').forEach(par => { if (!par.trim()) { y -= lh * 0.6; if (y < margin) newPage(); } else wrap(par, f, size); });
    return save(doc);
  }

  const api = { open, save, fresh, pageCount, parseRanges, merge, split, extractPages, removePages, reorder, rotate, imagesToPdf, addImagePage, protect, unlock, isEncrypted,
    watermark, pageNumbers, addItems, overlay, replacePagesWithImages, compressLight, recompressImages, pdfjsOpen, textLines, diffWords, compareText, addTextLayer, textToPdf,
    standardOk, PAGE };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.VTPdf = api;
})(typeof window !== 'undefined' ? window : globalThis);
