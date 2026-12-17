/* VISUTRA PDF Tools — the screens (tools/pdf-tools.html). The PDF work itself is in pdf-core.js (window.VTPdf).
   Libraries load only when a tool needs them (pdf-lib, pdf.js, JSZip, SheetJS, jsPDF, html2canvas, DOMPurify, mammoth,
   docx, Tesseract.js). Files are read with FileReader and never sent anywhere. Text from files only reaches the page
   through textContent / createElement. Downloads are blob links (android-download.js hands them to the app). */
(function () {
  'use strict';
  const V = window.VTPdf, $ = id => document.getElementById(id);
  const PT = window.PT = { state: null };

  /* ---------------- libraries (overridable for tests: window.PT_LIBS = { name: url }) ---------------- */
  const CDN = {
    pdflib: ['PDFLib', 'https://cdn.jsdelivr.net/npm/@cantoo/pdf-lib@2.11.1/dist/pdf-lib.min.js'],
    pdfjs: ['pdfjsLib', 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js'],
    jszip: ['JSZip', 'https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js'],
    xlsx: ['XLSX', 'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js'],
    jspdf: ['jspdf', 'https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js'],
    autotable: ['__autotable', 'https://cdnjs.cloudflare.com/ajax/libs/jspdf-autotable/3.8.2/jspdf.plugin.autotable.min.js'],
    html2canvas: ['html2canvas', 'https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js'],
    purify: ['DOMPurify', 'https://cdnjs.cloudflare.com/ajax/libs/dompurify/3.1.6/purify.min.js'],
    mammoth: ['mammoth', 'https://cdn.jsdelivr.net/npm/mammoth@1.11.0/mammoth.browser.min.js'],
    docx: ['docx', 'https://cdn.jsdelivr.net/npm/docx@9.5.1/dist/index.iife.js'],
    tesseract: ['Tesseract', 'https://cdn.jsdelivr.net/npm/tesseract.js@7.0.0/dist/tesseract.min.js']
  };
  const PDFJS_WORKER = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
  const loading = {};
  function script(src) {
    return new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('Could not load a part of the tool — check your internet connection and try again.')); document.head.appendChild(s); });
  }
  async function need(...names) {
    for (const n of names) {
      const [g, url] = CDN[n], src = (window.PT_LIBS && window.PT_LIBS[n]) || url;
      if (n === 'autotable' ? (window.jspdf && window.jspdf.jsPDF && window.jspdf.jsPDF.API && window.jspdf.jsPDF.API.autoTable) : window[g]) continue;
      if (n === 'autotable') await need('jspdf');
      loading[n] = loading[n] || script(src);
      await loading[n];
      if (n === 'pdfjs' && window.pdfjsLib && window.pdfjsLib.GlobalWorkerOptions && !window.pdfjsLib.GlobalWorkerOptions.workerSrc) window.pdfjsLib.GlobalWorkerOptions.workerSrc = (window.PT_LIBS && window.PT_LIBS.pdfjsWorker) || PDFJS_WORKER;
    }
  }

  /* ---------------- small helpers ---------------- */
  function el(tag, props, kids) {
    const e = document.createElement(tag);
    Object.entries(props || {}).forEach(([k, v]) => {
      if (v == null || v === false) return;
      if (k === 'text') e.textContent = v; else if (k === 'class') e.className = v; else if (k === 'style') e.style.cssText = v;
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (k === 'value') e.value = v; else e.setAttribute(k, v === true ? '' : v);
    });
    [].concat(kids || []).forEach(k => k != null && k !== false && e.appendChild(typeof k === 'string' ? document.createTextNode(k) : k));
    return e;
  }
  const readBytes = f => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(new Uint8Array(r.result)); r.onerror = () => rej(r.error); r.readAsArrayBuffer(f); });
  const readText = f => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = () => rej(r.error); r.readAsText(f); });
  const size = n => n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(0) + ' KB' : (n / 1048576).toFixed(n < 10485760 ? 2 : 1) + ' MB';
  const base = name => String(name || 'document').replace(/\.[^.]+$/, '').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 80) || 'document';
  const kindOf = f => { const n = String(f.name).toLowerCase(), t = String(f.type); return /pdf$/.test(n) || t === 'application/pdf' ? 'pdf' : /\.(jpe?g)$/.test(n) || t === 'image/jpeg' ? 'jpg' : /\.png$/.test(n) || t === 'image/png' ? 'png' : /^image\//.test(t) || /\.(webp|gif|bmp|avif)$/.test(n) ? 'image' : 'other'; };
  const tick = () => new Promise(r => setTimeout(r, 0));
  let msgEl = null, barEl = null;
  function say(text, kind) { if (msgEl) { msgEl.textContent = text || ''; msgEl.className = 'pt-msg ' + (kind || ''); } }
  function progress(f) { if (barEl) { barEl.parentNode.hidden = f == null; barEl.style.width = Math.round((f || 0) * 100) + '%'; } }
  const canvasBlob = (c, type, q) => new Promise(res => c.toBlob(b => res(b), type, q));
  const blobBytes = async b => new Uint8Array(await b.arrayBuffer ? await b.arrayBuffer() : await new Response(b).arrayBuffer());

  function download(name, data, type) {
    const blob = data instanceof Blob ? data : new Blob([data], { type: type || 'application/pdf' });
    const url = URL.createObjectURL(blob), a = el('a', { href: url, download: name });
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 60000);
    PT.lastDownload = { name, size: blob.size, blob };
  }
  async function zipAll(files, zipName) {
    await need('jszip'); const z = new JSZip();
    files.forEach(f => z.file(f.name, f.bytes || f.blob));
    return { name: zipName, blob: await z.generateAsync({ type: 'blob' }) };
  }
  // the result box: one download button per file (+ "all as ZIP" for several); the first file downloads at once
  async function done(files, note, opts) {
    opts = opts || {};
    const box = $('ptResult'); box.textContent = ''; box.hidden = false;
    const list = el('div', { class: 'row' });
    files.forEach(f => list.appendChild(el('button', { class: 'pt-btn small ghost', type: 'button', onclick: () => download(f.name, f.bytes || f.blob, f.type), text: '⬇ ' + f.name + ' (' + size((f.bytes || f.blob).length || (f.bytes || f.blob).size) + ')' })));
    box.appendChild(el('b', { text: files.length === 1 ? 'Done — your file is downloading.' : files.length + ' files ready.' }));
    if (files.length > 1) {
      const z = await zipAll(files, opts.zipName || 'files.zip');
      box.appendChild(el('div', { class: 'row' }, [el('button', { class: 'pt-btn small', type: 'button', onclick: () => download(z.name, z.blob), text: '⬇ All as ZIP (' + size(z.blob.size) + ')' })]));
      if (files.length <= 40) box.appendChild(list);
      if (!opts.noAuto) download(z.name, z.blob);
    } else { box.appendChild(list); if (!opts.noAuto) download(files[0].name, files[0].bytes || files[0].blob, files[0].type); }
    if (note) box.appendChild(el('p', { class: 'pt-note', text: note }));
    say('', ''); progress(null);
    logUsage(PT.state && PT.state.tool, files.length);
  }
  async function logUsage(mode, count) { try { await firebase.supabase().from('tool_usage').insert({ tool: 'pdf_tools', mode: String(mode || ''), count: count || 1 }); } catch (e) {} }

  /* ---------------- pdf.js rendering ---------------- */
  const docs = new WeakMap();
  async function pdfDoc(bytes) {
    await need('pdfjs');
    if (!docs.has(bytes)) docs.set(bytes, V.pdfjsOpen(bytes.slice()));
    return docs.get(bytes);
  }
  async function render(bytes, n, scale, canvas) {
    const page = await (await pdfDoc(bytes)).getPage(n + 1), vp = page.getViewport({ scale });
    const c = canvas || document.createElement('canvas'); c.width = Math.max(1, Math.round(vp.width)); c.height = Math.max(1, Math.round(vp.height));
    const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
    await page.render({ canvasContext: ctx, viewport: vp }).promise;
    return { canvas: c, viewport: vp, page };
  }

  /* ---------------- images: any picture → JPG/PNG bytes pdf-lib can embed ---------------- */
  async function imageBytes(file) {
    const k = kindOf(file), bytes = await readBytes(file);
    if (k === 'jpg' || k === 'png') return { bytes, type: k, name: file.name };
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error(file.name + ': this picture type could not be read.')); i.src = url; });
      const c = el('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight; c.getContext('2d').drawImage(img, 0, 0);
      return { bytes: await blobBytes(await canvasBlob(c, 'image/png')), type: 'png', name: file.name };
    } finally { URL.revokeObjectURL(url); }
  }
  // text in any script (₹, हिन्दी …) as a PNG — the built-in PDF fonts only know Western letters
  async function textPng(text, o) {
    o = o || {}; const px = (o.size || 24) * 4, fam = o.font || "'Inter', 'Noto Sans', 'Nirmala UI', 'Mangal', sans-serif";
    const lines = String(text).split('\n'), c = el('canvas'), ctx = c.getContext('2d');
    ctx.font = (o.bold ? '700 ' : '400 ') + px + 'px ' + fam;
    const w = Math.ceil(Math.max(1, ...lines.map(l => ctx.measureText(l).width))) + px * 0.2, lh = px * 1.25;
    c.width = w; c.height = Math.ceil(lh * lines.length + px * 0.2);
    ctx.font = (o.bold ? '700 ' : '400 ') + px + 'px ' + fam; ctx.fillStyle = o.color || '#000'; ctx.textBaseline = 'top';
    lines.forEach((l, i) => ctx.fillText(l, px * 0.1, px * 0.1 + i * lh));
    return { bytes: await blobBytes(await canvasBlob(c, 'image/png')), type: 'png', w: c.width / 4, h: c.height / 4 };
  }

  /* ---------------- building blocks of the screens ---------------- */
  function field(label, input, cls) { return el('div', { class: 'pt-f' + (cls ? ' ' + cls : '') }, [el('label', { for: input.id, text: label }), input]); }
  function select(id, options, val) { const s = el('select', { id }); options.forEach(([v, t]) => s.appendChild(el('option', { value: v, text: t }))); if (val != null) s.value = val; return s; }
  function seg(id, options, val, onchange) {
    const g = el('div', { class: 'pt-seg', role: 'group', id, 'data-value': val });
    options.forEach(([v, t]) => g.appendChild(el('button', { type: 'button', 'aria-pressed': String(v === val), text: t, onclick: () => { g.dataset.value = v; [...g.children].forEach(b => b.setAttribute('aria-pressed', String(b.textContent === t))); if (onchange) onchange(v); } })));
    return g;
  }
  const segVal = id => $(id).dataset.value;
  function drop(o) {
    const input = el('input', { type: 'file', accept: o.accept, multiple: o.multiple ? true : null, id: o.id || 'ptFile' });
    const zone = el('label', { class: 'pt-drop', for: input.id }, [el('b', { text: o.label || 'Choose a PDF' }), el('p', { text: o.hint || 'or drop it here' }), input]);
    const take = async list => { const files = [...list]; if (!files.length) return; try { await o.onFiles(files); } catch (e) { say(e.message || String(e), 'err'); } };
    input.addEventListener('change', () => { take(input.files); input.value = ''; });
    zone.addEventListener('dragover', e => { e.preventDefault(); zone.classList.add('over'); });
    zone.addEventListener('dragleave', () => zone.classList.remove('over'));
    zone.addEventListener('drop', e => { e.preventDefault(); zone.classList.remove('over'); take(e.dataTransfer.files); });
    return zone;
  }
  // a list of files that can be put in order and removed
  function fileList(arr, onchange) {
    const ul = el('ul', { class: 'pt-files' });
    const draw = () => {
      ul.textContent = '';
      arr.forEach((f, i) => ul.appendChild(el('li', {}, [
        el('span', { class: 'nm', text: (i + 1) + '. ' + f.name }), el('span', { class: 'sz', text: size(f.size) }),
        el('button', { class: 'pt-ibtn', type: 'button', 'aria-label': 'Move up', text: '↑', disabled: i === 0 ? true : null, onclick: () => { [arr[i - 1], arr[i]] = [arr[i], arr[i - 1]]; draw(); onchange && onchange(); } }),
        el('button', { class: 'pt-ibtn', type: 'button', 'aria-label': 'Move down', text: '↓', disabled: i === arr.length - 1 ? true : null, onclick: () => { [arr[i + 1], arr[i]] = [arr[i], arr[i + 1]]; draw(); onchange && onchange(); } }),
        el('button', { class: 'pt-ibtn', type: 'button', 'aria-label': 'Remove ' + f.name, text: '✕', onclick: () => { arr.splice(i, 1); draw(); onchange && onchange(); } })])));
    };
    draw(); return { ul, draw };
  }
  // one PDF, opened and checked (a password-protected PDF is caught here)
  async function onePdf(files) {
    const f = files.find(x => kindOf(x) === 'pdf'); if (!f) throw new Error('Choose a PDF file.');
    const bytes = await readBytes(f);
    if (V.isEncrypted(bytes) && PT.state.tool !== 'unlock') { await need('pdflib'); await V.open(bytes); }
    return { file: f, bytes };
  }
  function runRow(label, fn) {
    const b = el('button', { class: 'pt-btn', type: 'button', id: 'ptRun', text: label });
    b.addEventListener('click', async () => {
      if (b.disabled) return; b.disabled = true; $('ptResult').hidden = true;
      try { say('Working…', 'info'); await tick(); await fn(); } catch (e) { console.error(e); say(e.message || String(e), 'err'); progress(null); }
      finally { b.disabled = false; }
    });
    return el('div', { class: 'pt-run' }, [b]);
  }

  /* ---- page thumbnails: select / delete / rotate / reorder ---- */
  async function thumbs(bytes, mode, holder) {
    const pdf = await pdfDoc(bytes), n = pdf.numPages, wrap = el('div', { class: 'pt-thumbs' }), st = { n, sel: new Set(), turns: {}, order: [...Array(n).keys()] };
    holder.appendChild(wrap);
    const cards = [];
    for (let i = 0; i < n; i++) {
      const c = el('canvas'), card = el('div', { class: 'pt-th', tabindex: '0', role: 'button', 'data-i': i, 'aria-label': 'Page ' + (i + 1) }, [c, el('span', { class: 'n', text: String(i + 1) })]);
      cards.push(card);
      const toggle = () => {
        if (mode === 'rotate') { st.turns[i] = ((st.turns[i] || 0) + 90) % 360; c.style.transform = 'rotate(' + st.turns[i] + 'deg)'; }
        else { st.sel.has(i) ? st.sel.delete(i) : st.sel.add(i); card.classList.toggle(mode === 'delete' ? 'del' : 'sel', st.sel.has(i)); }
        if (st.onchange) st.onchange();
      };
      if (mode !== 'order') { card.addEventListener('click', toggle); card.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } }); }
      wrap.appendChild(card);
    }
    if (mode === 'order') {
      const redraw = () => { st.order.forEach((pi, pos) => { const card = cards[pi]; wrap.appendChild(card); card.querySelector('.n').textContent = (pos + 1) + (pos !== pi ? ' (was ' + (pi + 1) + ')' : ''); }); if (st.onchange) st.onchange(); };
      const move = (pi, d) => { const p = st.order.indexOf(pi), q = p + d; if (q < 0 || q >= n) return; [st.order[p], st.order[q]] = [st.order[q], st.order[p]]; redraw(); };
      st.reverse = () => { st.order.reverse(); redraw(); }; st.reset = () => { st.order = [...Array(n).keys()]; redraw(); };
      cards.forEach((card, pi) => {
        card.draggable = true;
        card.appendChild(el('span', { class: 'mv l' }, [el('button', { type: 'button', 'aria-label': 'Move page ' + (pi + 1) + ' earlier', text: '◀', onclick: e => { e.stopPropagation(); move(pi, -1); } })]));
        card.appendChild(el('span', { class: 'mv r' }, [el('button', { type: 'button', 'aria-label': 'Move page ' + (pi + 1) + ' later', text: '▶', onclick: e => { e.stopPropagation(); move(pi, 1); } })]));
        card.addEventListener('dragstart', e => { st.drag = pi; card.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; try { e.dataTransfer.setData('text/plain', String(pi)); } catch (x) {} });
        card.addEventListener('dragend', () => { card.classList.remove('dragging'); cards.forEach(c => c.classList.remove('over')); });
        card.addEventListener('dragover', e => { e.preventDefault(); card.classList.add('over'); });
        card.addEventListener('dragleave', () => card.classList.remove('over'));
        card.addEventListener('drop', e => { e.preventDefault(); card.classList.remove('over'); const from = st.drag; if (from == null || from === pi) return; st.order.splice(st.order.indexOf(from), 1); st.order.splice(st.order.indexOf(pi) + (st.order.indexOf(from) < 0 ? 0 : 0), 0, from); redraw(); });
      });
    }
    st.rotateAll = d => { for (let i = 0; i < n; i++) { st.turns[i] = (((st.turns[i] || 0) + d) % 360 + 360) % 360; cards[i].querySelector('canvas').style.transform = 'rotate(' + st.turns[i] + 'deg)'; } if (st.onchange) st.onchange(); };
    st.setSel = set => { st.sel = new Set(set); cards.forEach((c, i) => c.classList.toggle(mode === 'delete' ? 'del' : 'sel', st.sel.has(i))); if (st.onchange) st.onchange(); };
    // render small pictures one by one (big files stay responsive)
    (async () => { for (let i = 0; i < n; i++) { if (!wrap.isConnected) return; try { const pg = await pdf.getPage(i + 1), vp0 = pg.getViewport({ scale: 1 }); await render(bytes, i, Math.min(1, 220 / Math.max(vp0.width, vp0.height)), cards[i].querySelector('canvas')); } catch (e) {} } })();
    return st;
  }

  /* ---- page viewer with movable boxes (edit, sign, redact) ---- */
  function viewer(bytes, holder, o) {
    o = o || {};
    const v = { page: 0, n: 1, items: [], scale: 1, sel: null };
    const canvas = el('canvas'), stage = el('div', { class: 'pt-stage' }, [canvas]);
    const label = el('span', { class: 'sz', text: '' });
    const bar = el('div', { class: 'pt-vbar' }, [
      el('button', { class: 'pt-ibtn', type: 'button', 'aria-label': 'Previous page', text: '◀', onclick: () => go(v.page - 1) }), label,
      el('button', { class: 'pt-ibtn', type: 'button', 'aria-label': 'Next page', text: '▶', onclick: () => go(v.page + 1) }),
      o.hint ? el('span', { class: 'pt-note', style: 'margin:0', text: o.hint }) : null]);
    holder.appendChild(el('div', { class: 'pt-viewer' }, [bar, stage]));
    async function go(p) {
      const pdf = await pdfDoc(bytes); v.n = pdf.numPages; if (p < 0 || p >= v.n) return; v.page = p;
      const pg = await pdf.getPage(p + 1), vp1 = pg.getViewport({ scale: 1 }), maxW = Math.min(holder.clientWidth || 800, 900);
      v.vp1 = vp1; v.scale = Math.max(0.3, maxW / vp1.width);
      await render(bytes, p, v.scale * (window.devicePixelRatio > 1 ? 1.5 : 1), canvas);
      canvas.style.width = Math.round(vp1.width * v.scale) + 'px';
      label.textContent = 'Page ' + (p + 1) + ' of ' + v.n;
      draw();
    }
    // items keep their place as fractions of the page as you see it (fx, fy, fw, fh)
    function draw() {
      [...stage.querySelectorAll('.pt-item')].forEach(x => x.remove());
      v.items.filter(it => it.page === v.page).forEach(it => {
        const box = el('div', { class: 'pt-item ' + (it.kind || ''), style: `left:${it.fx * 100}%;top:${it.fy * 100}%;width:${it.fw * 100}%;height:${it.fh * 100}%` });
        if (it.preview) box.appendChild(it.preview());
        const x = el('span', { class: 'x', title: 'Remove', text: '×', onclick: e => { e.stopPropagation(); v.items.splice(v.items.indexOf(it), 1); draw(); if (o.onchange) o.onchange(); } });
        const rs = el('span', { class: 'rs', title: 'Resize' });
        box.append(x, rs);
        dragBox(box, it, false); dragBox(rs, it, true);
        box.addEventListener('pointerdown', () => { v.sel = it; if (o.onselect) o.onselect(it); });
        stage.appendChild(box);
      });
    }
    function dragBox(handle, it, resize) {
      handle.addEventListener('pointerdown', e => {
        e.stopPropagation(); e.preventDefault();
        const r = stage.getBoundingClientRect(), sx = e.clientX, sy = e.clientY, a = { ...it };
        const mv = ev => {
          const dx = (ev.clientX - sx) / r.width, dy = (ev.clientY - sy) / r.height;
          if (resize) { const k = it.keepRatio ? Math.max(dx / a.fw, dy / a.fh) : 0; it.fw = Math.max(0.02, it.keepRatio ? a.fw * (1 + k) : a.fw + dx); it.fh = Math.max(0.01, it.keepRatio ? a.fh * (1 + k) : a.fh + dy); }
          else { it.fx = Math.min(1 - 0.02, Math.max(-it.fw + 0.02, a.fx + dx)); it.fy = Math.min(1 - 0.02, Math.max(-it.fh + 0.02, a.fy + dy)); }
          draw();
        };
        const up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); if (o.onchange) o.onchange(); };
        window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up);
      });
    }
    // a click (place) or a drag (draw a box) on the page
    stage.addEventListener('pointerdown', e => {
      if (e.target !== canvas) return;
      const r = stage.getBoundingClientRect(), fx = (e.clientX - r.left) / r.width, fy = (e.clientY - r.top) / r.height;
      if (o.drawBoxes) {
        e.preventDefault();
        const it = { page: v.page, fx, fy, fw: 0.001, fh: 0.001, kind: 'redact' }; v.items.push(it);
        const mv = ev => { const x2 = (ev.clientX - r.left) / r.width, y2 = (ev.clientY - r.top) / r.height; it.fx = Math.min(fx, x2); it.fy = Math.min(fy, y2); it.fw = Math.abs(x2 - fx); it.fh = Math.abs(y2 - fy); draw(); };
        const up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); if (it.fw < 0.005 || it.fh < 0.004) v.items.splice(v.items.indexOf(it), 1); draw(); if (o.onchange) o.onchange(); };
        window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up);
      } else if (o.onplace) { const it = o.onplace(fx, fy, v.vp1); if (it) { it.page = v.page; v.items.push(it); v.sel = it; draw(); if (o.onchange) o.onchange(); } }
    });
    v.go = go; v.draw = draw;
    go(0);
    return v;
  }
  // a box the viewer kept as fractions → PDF points (pdf.js knows how the page is turned)
  async function boxToPdf(bytes, it) {
    const page = await (await pdfDoc(bytes)).getPage(it.page + 1), vp = page.getViewport({ scale: 1 });
    const vx0 = it.fx * vp.width, vy0 = it.fy * vp.height, vx1 = (it.fx + it.fw) * vp.width, vy1 = (it.fy + it.fh) * vp.height;
    const c = [[vx0, vy1], [vx1, vy1], [vx1, vy0], [vx0, vy0]].map(p => vp.convertToPdfPoint(p[0], p[1]));
    const xs = c.map(p => p[0]), ys = c.map(p => p[1]);
    return { rotate: vp.rotation % 360, anchor: c[0], w: vx1 - vx0, h: vy1 - vy0, box: { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) } };
  }

  /* ---------------- the tools ---------------- */
  const ICON = {
    doc: '<path d="M6 2h9l5 5v15H6z"/><path d="M15 2v5h5"/>',
    merge: '<path d="M4 3h7v8H4zM13 3h7v8h-7z"/><path d="M8 11v3h8v-3M12 14v7M9 18l3 3 3-3"/>', split: '<path d="M6 2h12v8H6zM6 14h12v8H6z"/><path d="M3 12h3M9 12h2M13 12h2M18 12h3"/>',
    compress: '<path d="M6 2h9l5 5v15H6z"/><path d="M10 6v4l2-2 2 2V6M10 14l2 2 2-2M10 18h4"/>', edit: '<path d="M6 2h9l5 5v6"/><path d="M6 2v20h7"/><path d="M14 21l1-4 6-6 3 3-6 6z"/>',
    sign: '<path d="M3 20c3-1 4-6 6-6s1 4 3 4 3-5 5-5 2 3 4 3"/><path d="M3 22h18"/>', converter: '<path d="M4 3h8v8H4zM12 13h8v8h-8z"/><path d="M16 4h3v4M19 4l-4 4M8 20H5v-4M5 20l4-4"/>',
    img2pdf: '<rect x="3" y="4" width="11" height="9" rx="1"/><path d="M3 11l3-3 3 3 2-2 3 3"/><path d="M14 10h4l3 3v8H9v-5"/>', pdf2img: '<path d="M6 2h9l5 5v6"/><path d="M6 2v11"/><rect x="4" y="14" width="10" height="8" rx="1"/><path d="M4 20l3-3 3 3 2-2 2 2"/>',
    extractimg: '<path d="M6 2h9l5 5v15H6z"/><rect x="9" y="9" width="8" height="6"/><path d="M9 14l2-2 2 2 2-2 2 2M13 18v4M11 20l2 2 2-2"/>', protect: '<path d="M6 2h9l5 5v6"/><path d="M6 2v20h6"/><rect x="13" y="16" width="9" height="6" rx="1"/><path d="M15 16v-2a2.5 2.5 0 0 1 5 0v2"/>',
    unlock: '<path d="M6 2h9l5 5v6"/><path d="M6 2v20h6"/><rect x="13" y="16" width="9" height="6" rx="1"/><path d="M15 16v-2a2.5 2.5 0 0 1 5 0"/>', rotate: '<path d="M6 2h9l5 5v6"/><path d="M6 2v20h5"/><path d="M21 17a5 5 0 1 1-2-4M21 12v4h-4"/>',
    remove: '<path d="M6 2h9l5 5v15H6z"/><path d="M10 12l6 6M16 12l-6 6"/>', extract: '<path d="M4 3h9l4 4v8"/><path d="M4 3v18h6"/><path d="M14 13h7v9h-7zM17 16v3"/>',
    rearrange: '<rect x="3" y="3" width="7" height="8"/><rect x="14" y="13" width="7" height="8"/><path d="M14 6h4l-2-2M18 6l-2 2M10 18H6l2 2M6 18l2-2"/>', webpage: '<rect x="2" y="4" width="20" height="14" rx="2"/><path d="M2 8h20M5 6h1M8 6h1"/><path d="M12 11v5M10 14l2 2 2-2"/>',
    ocr: '<path d="M3 7V3h4M17 3h4v4M21 17v4h-4M7 21H3v-4"/><path d="M8 9h8M8 12h8M8 15h5"/>', watermark: '<path d="M6 2h9l5 5v15H6z"/><path d="M8 17l8-8M9 11h0M15 15h0"/>',
    numbers: '<path d="M6 2h9l5 5v15H6z"/><path d="M10 15l2-1v5M10 19h4"/>', overlay: '<rect x="3" y="3" width="13" height="15" rx="1"/><rect x="8" y="7" width="13" height="15" rx="1"/>',
    compare: '<path d="M3 3h7v18H3zM14 3h7v18h-7z"/><path d="M5 8h3M5 12h3M16 8h3M16 12h1M16 16h3"/>', weboptimize: '<path d="M6 2h9l5 5v6"/><path d="M6 2v20h5"/><circle cx="17" cy="17" r="5"/><path d="M12 17h10M17 12c2 2 2 8 0 10M17 12c-2 2-2 8 0 10"/>',
    redact: '<path d="M6 2h9l5 5v15H6z"/><path d="M8 10h8v3H8zM8 16h6v2H8z" fill="currentColor"/>', create: '<path d="M6 2h9l5 5v15H6z"/><path d="M13 11v6M10 14h6"/>'
  };
  const svg = id => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('fill', 'none'); s.setAttribute('stroke', 'currentColor'); s.setAttribute('stroke-width', '1.6'); s.setAttribute('stroke-linecap', 'round'); s.setAttribute('stroke-linejoin', 'round'); s.setAttribute('aria-hidden', 'true'); s.innerHTML = ICON[id] || ICON.doc; return s; };

  const TOOLS = {};
  const tool = (id, name, desc, build) => { TOOLS[id] = { id, name, desc, build }; };
  const pdfDrop = (onFiles, label) => drop({ accept: 'application/pdf,.pdf', label: label || 'Choose a PDF', onFiles });
  const fileLine = (f, extra) => el('ul', { class: 'pt-files' }, [el('li', {}, [el('span', { class: 'nm', text: f.name }), el('span', { class: 'sz', text: size(f.size) + (extra ? ' · ' + extra : '') })])]);

  /* Merge */
  tool('merge', 'Merge PDF', 'Join several PDFs — and photos — into one PDF, in the order you choose.', body => {
    const files = []; const fl = fileList(files);
    body.append(drop({ accept: 'application/pdf,.pdf,image/*', multiple: true, label: 'Choose PDFs and images', hint: 'pick several at once, or drop them here', onFiles: fs => { fs.forEach(f => { if (kindOf(f) !== 'other') files.push(f); else say(f.name + ' is not a PDF or a picture.', 'err'); }); fl.draw(); } }), fl.ul,
      runRow('Merge', async () => {
        if (files.length < 2) throw new Error('Add at least two files.');
        await need('pdflib'); const list = [];
        for (const f of files) list.push(kindOf(f) === 'pdf' ? { type: 'pdf', bytes: await readBytes(f), name: f.name } : await imageBytes(f));
        const out = await V.merge(list);
        await done([{ name: base(files[0].name) + '_merged.pdf', bytes: out }], files.length + ' files joined into one PDF.');
      }));
  });

  /* Split */
  tool('split', 'Split PDF', 'Cut a PDF into smaller PDFs — by page ranges, every few pages, or one file per page.', body => {
    let src = null;
    const how = seg('ptSplitMode', [['ranges', 'By page ranges'], ['every', 'Every N pages'], ['each', 'Every page']], 'ranges', v => { rng.parentNode.hidden = v !== 'ranges'; every.parentNode.hidden = v !== 'every'; });
    const rng = el('input', { type: 'text', id: 'ptRanges', placeholder: 'e.g. 1-3, 4-6, 7-' }), every = el('input', { type: 'number', id: 'ptEvery', min: '1', value: '2' });
    const info = el('div');
    body.append(pdfDrop(async fs => { src = await onePdf(fs); info.replaceChildren(fileLine(src.file, (await V.pageCount(src.bytes)) + ' pages')); }), info,
      el('div', { class: 'pt-opts' }, [el('div', { class: 'pt-f' }, [el('span', { class: 'lb', text: 'How' }), how]), field('Page ranges (one PDF per range)', rng, 'wide'), field('Pages per file', every)]),
      runRow('Split', async () => {
        if (!src) throw new Error('Choose a PDF first.'); await need('pdflib');
        const m = segVal('ptSplitMode'), mode = m === 'each' ? { each: true } : m === 'every' ? { every: every.value } : { ranges: rng.value };
        const out = await V.split(src.bytes, mode, src.file.name);
        await done(out, null, { zipName: base(src.file.name) + '_split.zip' });
      }));
    every.parentNode.hidden = true;
  });

  /* pages: remove / extract / rearrange / rotate */
  function pagesTool(id, name, desc, mode, runLabel, go) {
    tool(id, name, desc, body => {
      let src = null, th = null;
      const holder = el('div'), extra = el('div', { class: 'pt-opts' }), info = el('div');
      body.append(pdfDrop(async fs => {
        src = await onePdf(fs); holder.textContent = ''; info.replaceChildren(fileLine(src.file));
        th = await thumbs(src.bytes, mode, holder); go.setup && go.setup(th, extra, src);
      }), info, extra, holder, runRow(runLabel, async () => { if (!src || !th) throw new Error('Choose a PDF first.'); await need('pdflib'); await go.run(src, th); }));
    });
  }
  const rangeBox = (th, extra, label) => {
    const inp = el('input', { type: 'text', id: 'ptPageList', placeholder: 'e.g. 2, 5-7' });
    inp.addEventListener('change', () => { try { th.setSel(V.parseRanges(inp.value, th.n)); say('', ''); } catch (e) { say(e.message, 'err'); } });
    extra.replaceChildren(field(label + ' — click pages, or type them', inp, 'wide'));
    th.onchange = () => { inp.value = [...th.sel].sort((a, b) => a - b).map(i => i + 1).join(', '); };
  };
  pagesTool('remove', 'Remove PDF pages', 'Click the pages to delete (they turn red), then save the PDF without them.', 'delete', 'Remove pages', {
    setup: (th, extra) => rangeBox(th, extra, 'Pages to remove'),
    run: async (src, th) => { const out = await V.removePages(src.bytes, [...th.sel]); await done([{ name: base(src.file.name) + '_edited.pdf', bytes: out }], th.sel.size + ' page(s) removed, ' + (th.n - th.sel.size) + ' left.'); }
  });
  pagesTool('extract', 'Extract PDF pages', 'Click the pages you want (they turn green) to make a new PDF of just those pages.', 'select', 'Extract pages', {
    setup: (th, extra) => { rangeBox(th, extra, 'Pages to keep'); extra.appendChild(el('label', { class: 'pt-check' }, [el('input', { type: 'checkbox', id: 'ptSeparate' }), 'A separate PDF for each page'])); },
    run: async (src, th) => {
      const ix = [...th.sel].sort((a, b) => a - b); if (!ix.length) throw new Error('Pick at least one page.');
      if ($('ptSeparate').checked) { const out = []; for (const i of ix) out.push({ name: base(src.file.name) + '_page' + (i + 1) + '.pdf', bytes: await V.extractPages(src.bytes, [i]) }); await done(out, null, { zipName: base(src.file.name) + '_pages.zip' }); }
      else await done([{ name: base(src.file.name) + '_extract.pdf', bytes: await V.extractPages(src.bytes, ix) }], ix.length + ' page(s) in the new PDF.');
    }
  });
  pagesTool('rearrange', 'Rearrange PDF pages', 'Drag the pages into a new order (on a phone, use the ◀ ▶ arrows on each page).', 'order', 'Save new order', {
    setup: (th, extra) => extra.replaceChildren(el('button', { class: 'pt-btn small ghost', type: 'button', text: '⇅ Reverse order', onclick: () => th.reverse() }), el('button', { class: 'pt-btn small ghost', type: 'button', text: 'Reset', onclick: () => th.reset() })),
    run: async (src, th) => await done([{ name: base(src.file.name) + '_reordered.pdf', bytes: await V.reorder(src.bytes, th.order) }])
  });
  pagesTool('rotate', 'Rotate PDF pages', 'Click a page to turn it 90° clockwise, or turn them all at once.', 'rotate', 'Save rotation', {
    setup: (th, extra) => extra.replaceChildren(el('button', { class: 'pt-btn small ghost', type: 'button', text: '↺ All left', onclick: () => th.rotateAll(-90) }), el('button', { class: 'pt-btn small ghost', type: 'button', text: '↻ All right', onclick: () => th.rotateAll(90) }), el('button', { class: 'pt-btn small ghost', type: 'button', text: 'Turn all 180°', onclick: () => th.rotateAll(180) })),
    run: async (src, th) => { if (!Object.values(th.turns).some(t => t % 360)) throw new Error('Click the pages to turn first.'); await done([{ name: base(src.file.name) + '_rotated.pdf', bytes: await V.rotate(src.bytes, th.turns) }]); }
  });

  /* Compress + Web optimize */
  async function encoder(maxDim, q) {
    return async (jpeg, w, h) => {
      const bmp = await createImageBitmap(new Blob([jpeg], { type: 'image/jpeg' }));
      const k = Math.min(1, maxDim / Math.max(bmp.width, bmp.height)), c = el('canvas'); c.width = Math.max(1, Math.round(bmp.width * k)); c.height = Math.max(1, Math.round(bmp.height * k));
      c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height); if (bmp.close) bmp.close();
      return { bytes: await blobBytes(await canvasBlob(c, 'image/jpeg', q)), width: c.width, height: c.height };
    };
  }
  async function rasterize(bytes, scale, q) {
    const n = (await pdfDoc(bytes)).numPages, imgs = {};
    for (let i = 0; i < n; i++) { const { canvas } = await render(bytes, i, scale); imgs[i] = { bytes: await blobBytes(await canvasBlob(canvas, 'image/jpeg', q)) }; progress((i + 1) / n); say('Page ' + (i + 1) + ' of ' + n + '…', 'info'); }
    return V.replacePagesWithImages(bytes, imgs);
  }
  function shrinkTool(id, name, desc, levels, def, notes) {
    tool(id, name, desc, body => {
      let src = null; const info = el('div');
      const lv = seg('ptLevel', levels.map(l => [l[0], l[1]]), def, v => { note.textContent = (levels.find(l => l[0] === v) || [])[2] || ''; });
      const note = el('p', { class: 'pt-note', text: (levels.find(l => l[0] === def) || [])[2] });
      body.append(pdfDrop(async fs => { src = await onePdf(fs); info.replaceChildren(fileLine(src.file)); }), info,
        el('div', { class: 'pt-opts' }, [el('div', { class: 'pt-f' }, [el('span', { class: 'lb', text: 'Level' }), lv])]), note,
        runRow(name.split(' ')[0], async () => {
          if (!src) throw new Error('Choose a PDF first.'); await need('pdflib', 'pdfjs');
          const level = segVal('ptLevel'), L = levels.find(l => l[0] === level);
          let out, extra = '';
          if (L[3].raster) out = await rasterize(src.bytes, L[3].raster, L[3].q);
          else if (L[3].images) { say('Making the photos inside smaller…', 'info'); const r = await V.recompressImages(src.bytes, await encoder(L[3].images, L[3].q)); out = await V.compressLight(r.bytes); extra = r.images ? r.images + ' photo(s) made smaller. ' : 'No photos to make smaller. '; }
          else out = await V.compressLight(src.bytes);
          const before = src.bytes.length, after = out.length;
          if (after >= before * 0.98) { say(extra + 'This PDF is already compact — the result was not smaller (' + size(before) + '). ' + (L[3].raster ? '' : 'Try "Strong".'), 'err'); return; }
          await done([{ name: base(src.file.name) + (id === 'weboptimize' ? '_web.pdf' : '_compressed.pdf'), bytes: out }], extra + size(before) + ' → ' + size(after) + ' (' + Math.round((1 - after / before) * 100) + '% smaller).' + (notes ? ' ' + notes : ''));
        }));
    });
  }
  shrinkTool('compress', 'Compress PDF', 'Make a PDF smaller for email, WhatsApp or portals with a size limit.', [
    ['light', 'Light', 'Tidies the file without touching quality. Small savings.', {}],
    ['medium', 'Recommended', 'Makes the photos inside smaller; text stays sharp and selectable.', { images: 1600, q: 0.72 }],
    ['strong', 'Strong', 'Turns every page into a picture: the smallest file, but the text can no longer be selected or searched.', { raster: 1.3, q: 0.6 }]], 'medium');
  shrinkTool('weboptimize', 'Web optimize PDF', 'A lighter copy for putting on a website or sending to read on screen: photos sized for screens, extra data removed.', [
    ['screen', 'Screen', 'Photos sized for screens (up to 1200 px); text stays text.', { images: 1200, q: 0.7 }],
    ['ebook', 'Smaller', 'Photos up to 900 px, a little lower quality.', { images: 900, q: 0.6 }]], 'screen',
    'Note: this makes the file light; it does not "linearize" it (page-by-page loading), which needs server software.');

  /* Images → PDF */
  tool('img2pdf', 'Images to PDF', 'Turn photos (JPG, PNG, WebP …) into a PDF — one picture per page.', body => {
    const files = []; const fl = fileList(files);
    body.append(drop({ accept: 'image/*', multiple: true, label: 'Choose images', hint: 'pick several at once — put them in order below', onFiles: fs => { fs.forEach(f => kindOf(f) === 'pdf' || kindOf(f) === 'other' ? say(f.name + ' is not a picture.', 'err') : files.push(f)); fl.draw(); } }), fl.ul,
      el('div', { class: 'pt-opts' }, [field('Page size', select('ptPage', [['A4', 'A4'], ['Letter', 'Letter'], ['fit', 'Same as the picture']], 'A4')),
        field('Orientation', select('ptOrient', [['auto', 'Automatic'], ['portrait', 'Portrait'], ['landscape', 'Landscape']], 'auto')),
        field('Margin', select('ptMargin', [['0', 'None'], ['18', 'Small'], ['40', 'Big']], '18'))]),
      runRow('Make PDF', async () => {
        if (!files.length) throw new Error('Add at least one picture.'); await need('pdflib');
        const imgs = []; for (const f of files) imgs.push(await imageBytes(f));
        const out = await V.imagesToPdf(imgs, { pageSize: $('ptPage').value, orientation: $('ptOrient').value, margin: +$('ptMargin').value });
        await done([{ name: base(files[0].name) + (files.length > 1 ? '_and_more' : '') + '.pdf', bytes: out }], files.length + ' picture(s), one per page.');
      }));
  });

  /* PDF → Images */
  tool('pdf2img', 'PDF to Images', 'Save each page as a picture.', body => {
    let src = null; const info = el('div');
    body.append(pdfDrop(async fs => { src = await onePdf(fs); info.replaceChildren(fileLine(src.file, (await V.pageCount(src.bytes)) + ' pages')); }), info,
      el('div', { class: 'pt-opts' }, [field('Format', select('ptFmt', [['jpg', 'JPG (smaller)'], ['png', 'PNG (sharp)']], 'jpg')), field('Quality', select('ptDpi', [['1.333', 'Screen — 96 dpi'], ['2.083', 'Print — 150 dpi'], ['4.167', 'High — 300 dpi']], '2.083')),
        field('Pages (empty = all)', el('input', { type: 'text', id: 'ptPages', placeholder: 'e.g. 1-3, 5' }), 'wide')]),
      runRow('Convert', async () => {
        if (!src) throw new Error('Choose a PDF first.'); await need('pdfjs', 'pdflib');
        const n = (await pdfDoc(src.bytes)).numPages, pick = V.parseRanges($('ptPages').value, n), fmt = $('ptFmt').value, scale = +$('ptDpi').value, out = [];
        for (let k = 0; k < pick.length; k++) {
          const { canvas } = await render(src.bytes, pick[k], scale);
          out.push({ name: base(src.file.name) + '_page' + (pick[k] + 1) + '.' + fmt, blob: await canvasBlob(canvas, fmt === 'png' ? 'image/png' : 'image/jpeg', 0.9) });
          canvas.width = canvas.height = 0; progress((k + 1) / pick.length); say('Page ' + (k + 1) + ' of ' + pick.length + '…', 'info');
        }
        await done(out, null, { zipName: base(src.file.name) + '_images.zip' });
      }));
  });

  /* Extract images */
  async function pageImages(bytes, i) {
    const page = await (await pdfDoc(bytes)).getPage(i + 1), ops = await page.getOperatorList(), O = pdfjsLib.OPS, out = [];
    for (let k = 0; k < ops.fnArray.length; k++) {
      const fn = ops.fnArray[k];
      if (fn !== O.paintImageXObject && fn !== O.paintInlineImageXObject && fn !== O.paintJpegXObject) continue;
      let img = ops.argsArray[k][0];
      if (typeof img === 'string') { const store = img.startsWith('g_') ? page.commonObjs : page.objs; img = await new Promise(res => { try { store.get(img, res); } catch (e) { res(null); } }); }
      if (img) out.push(img);
    }
    return out;
  }
  function imageToCanvas(img) {
    const c = el('canvas'), w = img.width, h = img.height; if (!w || !h) return null; c.width = w; c.height = h; const ctx = c.getContext('2d');
    if (img.bitmap) { ctx.drawImage(img.bitmap, 0, 0); return c; }
    if (!img.data) return null;
    const id = ctx.createImageData(w, h), d = img.data, o = id.data;
    if (img.kind === 3 || d.length === w * h * 4) o.set(d.subarray(0, o.length));
    else if (img.kind === 2 || d.length === w * h * 3) { for (let p = 0, q = 0; p < w * h; p++) { o[q++] = d[p * 3]; o[q++] = d[p * 3 + 1]; o[q++] = d[p * 3 + 2]; o[q++] = 255; } }
    else { const rowB = (w + 7) >> 3; for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const bit = (d[y * rowB + (x >> 3)] >> (7 - (x & 7))) & 1, v = bit ? 255 : 0, q = (y * w + x) * 4; o[q] = o[q + 1] = o[q + 2] = v; o[q + 3] = 255; } }
    ctx.putImageData(id, 0, 0); return c;
  }
  tool('extractimg', 'Extract PDF images', 'Save the photos and pictures inside a PDF as separate image files.', body => {
    let src = null; const info = el('div');
    body.append(pdfDrop(async fs => { src = await onePdf(fs); info.replaceChildren(fileLine(src.file)); }), info,
      el('div', { class: 'pt-opts' }, [field('Skip pictures smaller than', select('ptMin', [['16', '16 px (keep almost all)'], ['64', '64 px (skip icons)'], ['200', '200 px (photos only)']], '64'))]),
      runRow('Extract images', async () => {
        if (!src) throw new Error('Choose a PDF first.'); await need('pdfjs');
        const n = (await pdfDoc(src.bytes)).numPages, min = +$('ptMin').value, out = [], seen = new Set();
        for (let i = 0; i < n; i++) {
          const imgs = await pageImages(src.bytes, i); let k = 0;
          for (const img of imgs) {
            if (img.width < min || img.height < min) continue;
            const c = imageToCanvas(img); if (!c) continue;
            // the same picture on many pages (a logo, a letterhead) is saved once: compare a tiny copy of it
            const t = el('canvas'); t.width = t.height = 12; const tx = t.getContext('2d'); tx.drawImage(c, 0, 0, 12, 12);
            const key = img.width + 'x' + img.height + ':' + Array.from(tx.getImageData(0, 0, 12, 12).data, v => v >> 4).join('');
            if (seen.has(key)) continue; seen.add(key);
            out.push({ name: base(src.file.name) + '_p' + (i + 1) + '_img' + (++k) + '.png', blob: await canvasBlob(c, 'image/png') });
          }
          progress((i + 1) / n); say('Page ' + (i + 1) + ' of ' + n + '…', 'info');
        }
        if (!out.length) { progress(null); say('No pictures of that size were found in this PDF. (Pages made of text and drawings have none — use PDF to Images instead.)', 'err'); return; }
        await done(out, out.length + ' picture(s) found.', { zipName: base(src.file.name) + '_images.zip' });
      }));
  });

  /* Protect / Unlock */
  tool('protect', 'Protect PDF', 'Put a password on a PDF. It will ask for the password every time it is opened.', body => {
    let src = null; const info = el('div');
    const p1 = el('input', { type: 'password', id: 'ptPw1', autocomplete: 'new-password' }), p2 = el('input', { type: 'password', id: 'ptPw2', autocomplete: 'new-password' });
    body.append(pdfDrop(async fs => { src = await onePdf(fs); info.replaceChildren(fileLine(src.file)); }), info,
      el('div', { class: 'pt-opts' }, [field('Password', p1), field('Type it again', p2)]),
      el('div', { class: 'pt-opts' }, [el('label', { class: 'pt-check' }, [el('input', { type: 'checkbox', id: 'ptPrint', checked: true }), 'Allow printing']),
        el('label', { class: 'pt-check' }, [el('input', { type: 'checkbox', id: 'ptCopy' }), 'Allow copying text']), el('label', { class: 'pt-check' }, [el('input', { type: 'checkbox', id: 'ptMod' }), 'Allow editing'])]),
      el('p', { class: 'pt-note', text: 'Keep the password safe — nobody, including VISUTRA, can open the file without it. Uses AES encryption.' }),
      runRow('Protect', async () => {
        if (!src) throw new Error('Choose a PDF first.'); if (!p1.value) throw new Error('Type a password.'); if (p1.value.length < 4) throw new Error('Use at least 4 characters.');
        if (p1.value !== p2.value) throw new Error('The two passwords do not match.'); await need('pdflib');
        const out = await V.protect(src.bytes, { userPassword: p1.value, allowPrint: $('ptPrint').checked, allowCopy: $('ptCopy').checked, allowModify: $('ptMod').checked });
        p1.value = p2.value = ''; await done([{ name: base(src.file.name) + '_protected.pdf', bytes: out }], 'The PDF now asks for the password when it is opened.');
      }));
  });
  tool('unlock', 'Unlock PDF', 'Remove the password from a PDF — you need to know the password.', body => {
    let src = null; const info = el('div'), pw = el('input', { type: 'password', id: 'ptPw', autocomplete: 'current-password' });
    body.append(pdfDrop(async fs => { const f = fs.find(x => kindOf(x) === 'pdf'); if (!f) throw new Error('Choose a PDF file.'); src = { file: f, bytes: await readBytes(f) }; info.replaceChildren(fileLine(src.file, V.isEncrypted(src.bytes) ? 'protected' : 'no password found')); if (!V.isEncrypted(src.bytes)) say('This PDF has no password — nothing to unlock.', 'info'); }), info,
      el('div', { class: 'pt-opts' }, [field('Password', pw)]),
      runRow('Unlock', async () => {
        if (!src) throw new Error('Choose a PDF first.'); await need('pdflib');
        const out = await V.unlock(src.bytes, pw.value); pw.value = '';
        await done([{ name: base(src.file.name) + '_unlocked.pdf', bytes: out }], 'This copy opens without a password.');
      }));
  });

  /* Watermark */
  tool('watermark', 'Add watermark', 'Write a word (e.g. CONFIDENTIAL, your brand) or put your logo across the pages.', body => {
    let src = null, logo = null; const info = el('div');
    const kind = seg('ptWmKind', [['text', 'Text'], ['image', 'Logo / image']], 'text', v => { textOpts.hidden = v !== 'text'; imgOpts.hidden = v !== 'image'; });
    const textOpts = el('div', { class: 'pt-opts' }, [field('Text', el('input', { type: 'text', id: 'ptWmText', value: 'CONFIDENTIAL' }), 'wide'), field('Size', select('ptWmSize', [['0', 'Automatic'], ['24', 'Small'], ['48', 'Medium'], ['80', 'Big']], '0')),
      el('div', { class: 'pt-f' }, [el('label', { for: 'ptWmColor', text: 'Colour' }), el('input', { type: 'color', id: 'ptWmColor', value: '#C1401F' })])]);
    const imgOpts = el('div', { class: 'pt-opts', hidden: true }, [el('div', { class: 'pt-f wide' }, [drop({ id: 'ptLogo', accept: 'image/png,image/jpeg,image/webp', label: 'Choose the logo', hint: 'PNG with a transparent background works best', onFiles: async fs => { logo = await imageBytes(fs[0]); $('ptLogoName').textContent = fs[0].name; } }), el('span', { class: 'sz', id: 'ptLogoName' })]),
      field('Size', select('ptWmScale', [['25', 'Small'], ['45', 'Medium'], ['70', 'Big']], '45'))]);
    body.append(pdfDrop(async fs => { src = await onePdf(fs); info.replaceChildren(fileLine(src.file)); }), info,
      el('div', { class: 'pt-opts' }, [el('div', { class: 'pt-f' }, [el('span', { class: 'lb', text: 'Watermark' }), kind])]), textOpts, imgOpts,
      el('div', { class: 'pt-opts' }, [field('Position', select('ptWmPos', [['center', 'Centre'], ['tile', 'Across the page (tiled)'], ['top', 'Top'], ['bottom', 'Bottom']], 'center')),
        field('Angle', select('ptWmAngle', [['45', 'Diagonal'], ['0', 'Straight'], ['-45', 'Diagonal (other way)'], ['90', 'Upright']], '45')),
        field('See-through', select('ptWmOp', [['0.1', 'Very light'], ['0.2', 'Light'], ['0.35', 'Medium'], ['0.6', 'Strong']], '0.2')), field('Pages (empty = all)', el('input', { type: 'text', id: 'ptWmPages', placeholder: 'e.g. 1-3' }))]),
      runRow('Add watermark', async () => {
        if (!src) throw new Error('Choose a PDF first.'); await need('pdflib');
        const o = { position: $('ptWmPos').value, angle: +$('ptWmAngle').value, opacity: +$('ptWmOp').value, pages: $('ptWmPages').value || 'all' };
        if (segVal('ptWmKind') === 'image') { if (!logo) throw new Error('Choose the logo picture.'); Object.assign(o, { imageBytes: logo.bytes, imageType: logo.type, scale: +$('ptWmScale').value }); }
        else {
          const t = $('ptWmText').value.trim(); if (!t) throw new Error('Type the watermark text.');
          if (V.standardOk(t)) Object.assign(o, { text: t, size: +$('ptWmSize').value || 0, color: $('ptWmColor').value });
          else { const p = await textPng(t, { size: 60, bold: true, color: $('ptWmColor').value }); Object.assign(o, { imageBytes: p.bytes, imageType: 'png', scale: Math.min(90, 12 + t.length * 5) }); }
        }
        await done([{ name: base(src.file.name) + '_watermarked.pdf', bytes: await V.watermark(src.bytes, o) }]);
      }));
  });

  /* Page numbers */
  tool('numbers', 'Add page numbers', 'Number the pages — choose the style and where it goes.', body => {
    let src = null; const info = el('div');
    body.append(pdfDrop(async fs => { src = await onePdf(fs); info.replaceChildren(fileLine(src.file)); }), info,
      el('div', { class: 'pt-opts' }, [field('Style', select('ptNumFmt', [['Page {n} of {N}', 'Page 1 of 10'], ['{n}', '1'], ['Page {n}', 'Page 1'], ['{n} / {N}', '1 / 10'], ['- {n} -', '- 1 -']], 'Page {n} of {N}')),
        field('Where', select('ptNumPos', [['bottom-center', 'Bottom centre'], ['bottom-right', 'Bottom right'], ['bottom-left', 'Bottom left'], ['top-center', 'Top centre'], ['top-right', 'Top right'], ['top-left', 'Top left']], 'bottom-center')),
        field('Size', select('ptNumSize', [['8', 'Small'], ['10', 'Normal'], ['13', 'Big']], '10')), field('First number', el('input', { type: 'number', id: 'ptNumStart', value: '1', min: '0' }))]),
      el('div', { class: 'pt-opts' }, [el('label', { class: 'pt-check' }, [el('input', { type: 'checkbox', id: 'ptNumSkip' }), 'No number on the first page (cover)']), field('Pages (empty = all)', el('input', { type: 'text', id: 'ptNumPages', placeholder: 'e.g. 2-' }))]),
      runRow('Add numbers', async () => {
        if (!src) throw new Error('Choose a PDF first.'); await need('pdflib');
        const out = await V.pageNumbers(src.bytes, { format: $('ptNumFmt').value, position: $('ptNumPos').value, size: +$('ptNumSize').value, start: +$('ptNumStart').value, skipFirst: $('ptNumSkip').checked, pages: $('ptNumPages').value || 'all' });
        await done([{ name: base(src.file.name) + '_numbered.pdf', bytes: out }]);
      }));
  });

  /* Overlay */
  tool('overlay', 'PDF Overlay', 'Lay one PDF over another — e.g. put your letterhead or a stamp on every page of a document.', body => {
    let a = null, b = null; const ia = el('div'), ib = el('div');
    body.append(el('div', { class: 'pt-opts' }, [
      el('div', { class: 'pt-f wide' }, [el('span', { class: 'lb', text: '1. Your document' }), drop({ id: 'ptFileA', accept: 'application/pdf,.pdf', label: 'Choose the document', onFiles: async fs => { a = await onePdf(fs); ia.replaceChildren(fileLine(a.file)); } }), ia]),
      el('div', { class: 'pt-f wide' }, [el('span', { class: 'lb', text: '2. Letterhead / stamp PDF' }), drop({ id: 'ptFileB', accept: 'application/pdf,.pdf', label: 'Choose the overlay', onFiles: async fs => { b = await onePdf(fs); ib.replaceChildren(fileLine(b.file)); } }), ib])]),
      el('div', { class: 'pt-opts' }, [field('Overlay goes', select('ptOvMode', [['background', 'Behind the text (letterhead)'], ['foreground', 'On top (stamp)']], 'background')),
        field('On', select('ptOvWhich', [['all', 'Every page (its first page)'], ['first', 'First page only'], ['repeat', 'Page by page (1 on 1, 2 on 2 …)']], 'all'))]),
      runRow('Combine', async () => {
        if (!a || !b) throw new Error('Choose both PDFs.'); await need('pdflib');
        await done([{ name: base(a.file.name) + '_overlay.pdf', bytes: await V.overlay(a.bytes, b.bytes, { mode: $('ptOvMode').value, which: $('ptOvWhich').value }) }]);
      }));
  });

  /* Edit PDF */
  tool('edit', 'Edit PDF', 'Add text, pictures and white-out boxes (to cover something) on any page. Click the page to place, drag to move, pull the corner to resize.', body => {
    let src = null, vw = null, pic = null; const holder = el('div'), info = el('div');
    const mode = seg('ptEdMode', [['text', 'T  Text'], ['rect', '▭  White-out box'], ['image', '🖼  Picture']], 'text', v => { $('ptEdTextRow').hidden = v !== 'text'; $('ptEdImgRow').hidden = v !== 'image'; });
    const txt = el('textarea', { id: 'ptEdText', style: 'min-height:60px', placeholder: 'Type the text, then click the page where it goes' });
    txt.addEventListener('input', () => { if (vw && vw.sel && vw.sel.type === 'text') { vw.sel.text = txt.value; vw.draw(); } });
    const textRow = el('div', { class: 'pt-opts', id: 'ptEdTextRow' }, [field('Text', txt, 'wide'), field('Size', select('ptEdSize', [['9', 'Small'], ['12', 'Normal'], ['16', 'Big'], ['24', 'Heading']], '12')),
      el('div', { class: 'pt-f' }, [el('label', { for: 'ptEdColor', text: 'Colour' }), el('input', { type: 'color', id: 'ptEdColor', value: '#000000' })]), el('label', { class: 'pt-check' }, [el('input', { type: 'checkbox', id: 'ptEdBold' }), 'Bold'])]);
    const imgRow = el('div', { class: 'pt-opts', id: 'ptEdImgRow', hidden: true }, [el('div', { class: 'pt-f wide' }, [drop({ id: 'ptEdPic', accept: 'image/*', label: 'Choose a picture', hint: 'then click the page where it goes', onFiles: async fs => { pic = await imageBytes(fs[0]); pic.url = URL.createObjectURL(fs[0]); say('Now click the page where the picture goes.', 'info'); } })])]);
    body.append(pdfDrop(async fs => {
      src = await onePdf(fs); info.replaceChildren(fileLine(src.file)); holder.textContent = '';
      vw = viewer(src.bytes, holder, {
        hint: 'Click the page to add · drag to move · corner to resize',
        onselect: it => { if (it.type === 'text') txt.value = it.text; },
        onplace: (fx, fy, vp) => {
          const m = segVal('ptEdMode');
          if (m === 'rect') return { type: 'rect', kind: 'rect', fx, fy, fw: 120 / vp.width, fh: 30 / vp.height };
          if (m === 'image') { if (!pic) { say('Choose a picture first.', 'err'); return null; } const r = pic.w && pic.h ? pic.h / pic.w : 0.6; const fw = 160 / vp.width; return { type: 'image', fx, fy, fw, fh: fw * r * vp.width / vp.height, img: pic, keepRatio: true, preview: () => el('img', { src: pic.url, alt: '' }) }; }
          const t = txt.value.trim(); if (!t) { say('Type the text first.', 'err'); return null; }
          const sz = +$('ptEdSize').value, lines = t.split('\n'), w = Math.max(...lines.map(l => l.length)) * sz * 0.55 + 6, h = lines.length * sz * 1.2 + 4;
          const it = { type: 'text', text: t, size: sz, color: $('ptEdColor').value, bold: $('ptEdBold').checked, fx, fy, fw: w / vp.width, fh: h / vp.height };
          it.preview = () => el('div', { class: 'tx', style: `font-size:${it.size * vw.scale}px;color:${it.color};font-weight:${it.bold ? 700 : 400};font-family:Helvetica,Arial,sans-serif`, text: it.text });
          return it;
        }
      });
      PT.viewer = vw;
    }), info, el('div', { class: 'pt-opts' }, [el('div', { class: 'pt-f' }, [el('span', { class: 'lb', text: 'Add' }), mode])]), textRow, imgRow, holder,
      runRow('Save PDF', async () => {
        if (!src || !vw) throw new Error('Choose a PDF first.'); if (!vw.items.length) throw new Error('Add something to a page first.');
        await need('pdflib'); const items = [];
        for (const it of vw.items) {
          const p = await boxToPdf(src.bytes, it);
          if (it.type === 'rect') items.push({ page: it.page, type: 'rect', x: p.box.x, y: p.box.y, w: p.box.w, h: p.box.h, fill: '#FFFFFF' });
          else if (it.type === 'image') items.push({ page: it.page, type: 'image', x: p.anchor[0], y: p.anchor[1], w: p.w, h: p.h, rotate: p.rotate, imageBytes: it.img.bytes, imageType: it.img.type });
          else if (V.standardOk(it.text) && !p.rotate) items.push({ page: it.page, type: 'text', x: p.box.x + 2, y: p.box.y, w: p.box.w, h: p.box.h - 2, text: it.text, size: it.size, color: it.color, bold: it.bold });
          else { const png = await textPng(it.text, { size: it.size, color: it.color, bold: it.bold }); items.push({ page: it.page, type: 'image', x: p.anchor[0], y: p.anchor[1], w: png.w, h: png.h, rotate: p.rotate, imageBytes: png.bytes, imageType: 'png' }); }
        }
        await done([{ name: base(src.file.name) + '_edited.pdf', bytes: await V.addItems(src.bytes, items) }], items.length + ' change(s) saved.');
      }));
  });

  /* Sign PDF */
  tool('sign', 'Sign PDF', 'Draw, type or upload your signature, then click the page where it goes.', body => {
    let src = null, vw = null, sig = null; const holder = el('div'), info = el('div');
    const pad = el('canvas', { class: 'pt-pad', width: '520', height: '170', 'aria-label': 'Draw your signature here' });
    const how = seg('ptSigHow', [['draw', 'Draw'], ['type', 'Type'], ['upload', 'Upload']], 'draw', v => { drawRow.hidden = v !== 'draw'; typeRow.hidden = v !== 'type'; upRow.hidden = v !== 'upload'; sig = null; });
    const ink = select('ptSigInk', [['#0B2A6F', 'Blue ink'], ['#111111', 'Black ink']], '#0B2A6F');
    let drawing = false, last = null, drew = false;
    const ctx = pad.getContext('2d'); ctx.lineWidth = 2.6; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    const pos = e => { const r = pad.getBoundingClientRect(); return [(e.clientX - r.left) * pad.width / r.width, (e.clientY - r.top) * pad.height / r.height]; };
    pad.addEventListener('pointerdown', e => { e.preventDefault(); drawing = true; last = pos(e); pad.setPointerCapture && pad.setPointerCapture(e.pointerId); });
    pad.addEventListener('pointermove', e => { if (!drawing) return; const p = pos(e); ctx.strokeStyle = ink.value; ctx.beginPath(); ctx.moveTo(last[0], last[1]); ctx.lineTo(p[0], p[1]); ctx.stroke(); last = p; drew = true; sig = null; });
    window.addEventListener('pointerup', () => { drawing = false; });
    const drawRow = el('div', { class: 'pt-opts' }, [el('div', { class: 'pt-f wide' }, [el('span', { class: 'lb', text: 'Sign in the box' }), pad]), field('Ink', ink), el('button', { class: 'pt-btn small ghost', type: 'button', text: 'Clear', onclick: () => { ctx.clearRect(0, 0, pad.width, pad.height); drew = false; sig = null; } })]);
    const typed = el('input', { type: 'text', id: 'ptSigName', placeholder: 'Your name' }), style = select('ptSigFont', [["'Segoe Script','Brush Script MT','Lucida Handwriting',cursive", 'Handwriting'], ["Georgia,'Times New Roman',serif", 'Classic'], ["'Inter',Arial,sans-serif", 'Plain']]);
    const typeRow = el('div', { class: 'pt-opts', hidden: true }, [field('Name', typed, 'wide'), field('Style', style)]);
    const upRow = el('div', { class: 'pt-opts', hidden: true }, [el('div', { class: 'pt-f wide' }, [drop({ id: 'ptSigUp', accept: 'image/png,image/jpeg', label: 'Choose a signature picture', hint: 'a PNG with a transparent background looks best', onFiles: async fs => { const p = await imageBytes(fs[0]); const bmp = await createImageBitmap(new Blob([p.bytes])); sig = Object.assign(p, { url: URL.createObjectURL(fs[0]), ratio: bmp.height / bmp.width }); say('Now click the page where it goes.', 'info'); } })])]);
    // the signature as a trimmed PNG
    async function makeSig() {
      if (sig) return sig; const m = segVal('ptSigHow');
      let c;
      if (m === 'draw') { if (!drew) throw new Error('Sign in the box first.'); c = trim(pad); }
      else if (m === 'type') {
        const t = typed.value.trim(); if (!t) throw new Error('Type your name first.');
        c = el('canvas'); const x = c.getContext('2d'), f = '64px ' + style.value; x.font = f; c.width = Math.ceil(x.measureText(t).width) + 24; c.height = 100; x.font = f; x.fillStyle = ink.value; x.textBaseline = 'middle'; x.fillText(t, 12, 52); c = trim(c);
      } else throw new Error('Choose the signature picture first.');
      const blob = await canvasBlob(c, 'image/png');
      sig = { bytes: await blobBytes(blob), type: 'png', url: URL.createObjectURL(blob), ratio: c.height / c.width }; return sig;
    }
    function trim(c) {
      const x = c.getContext('2d'), d = x.getImageData(0, 0, c.width, c.height).data; let a = c.width, b = c.height, r = 0, t = 0;
      for (let y = 0; y < c.height; y++) for (let X = 0; X < c.width; X++) if (d[(y * c.width + X) * 4 + 3] > 10) { a = Math.min(a, X); b = Math.min(b, y); r = Math.max(r, X); t = Math.max(t, y); }
      if (r <= a) return c; const o = el('canvas'); o.width = r - a + 8; o.height = t - b + 8; o.getContext('2d').drawImage(c, a - 4, b - 4, o.width, o.height, 0, 0, o.width, o.height); return o;
    }
    const sigItem = (s, fx, fy, vp) => { const fw = 150 / vp.width; return { type: 'image', fx, fy, fw, fh: fw * s.ratio * vp.width / vp.height, img: s, keepRatio: true, preview: () => el('img', { src: s.url, alt: 'signature' }) }; };
    body.append(pdfDrop(async fs => {
      src = await onePdf(fs); info.replaceChildren(fileLine(src.file)); holder.textContent = '';
      vw = viewer(src.bytes, holder, { hint: 'Click where the signature goes · drag to move · corner to resize',
        onplace: (fx, fy, vp) => { if (!sig) { makeSig().then(s => { const it = sigItem(s, fx, fy, vp); it.page = vw.page; vw.items.push(it); vw.draw(); say('', ''); }).catch(e => say(e.message, 'err')); return null; } return sigItem(sig, fx, fy, vp); } });
      PT.viewer = vw;
    }), info, el('div', { class: 'pt-opts' }, [el('div', { class: 'pt-f' }, [el('span', { class: 'lb', text: 'Signature' }), how])]), drawRow, typeRow, upRow,
      el('div', { class: 'pt-opts' }, [el('label', { class: 'pt-check' }, [el('input', { type: 'checkbox', id: 'ptSigDate' }), "Add today's date under the signature"]),
        el('button', { class: 'pt-btn small ghost', type: 'button', text: 'Same place on every page', onclick: () => { if (!vw || !vw.sel) { say('Place the signature on one page first.', 'err'); return; } const s = vw.sel; for (let p = 0; p < vw.n; p++) if (p !== s.page) vw.items.push(Object.assign({}, s, { page: p })); say('Signature added to all ' + vw.n + ' pages.', 'ok'); } })]),
      holder,
      runRow('Save signed PDF', async () => {
        if (!src || !vw) throw new Error('Choose a PDF first.'); if (!vw.items.length) throw new Error('Click the page where the signature goes.');
        await need('pdflib'); const items = [], dated = $('ptSigDate').checked, today = new Date().toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
        for (const it of vw.items) {
          const p = await boxToPdf(src.bytes, it);
          items.push({ page: it.page, type: 'image', x: p.anchor[0], y: p.anchor[1], w: p.w, h: p.h, rotate: p.rotate, imageBytes: it.img.bytes, imageType: it.img.type });
          if (dated) { const png = await textPng('Date: ' + today, { size: 9, color: '#333' }); const d = await boxToPdf(src.bytes, Object.assign({}, it, { fy: it.fy + it.fh, fh: 0.0001 })); items.push({ page: it.page, type: 'image', x: d.anchor[0], y: d.anchor[1] - (d.rotate ? 0 : png.h + 2), w: png.w, h: png.h, rotate: d.rotate, imageBytes: png.bytes, imageType: 'png' }); }
        }
        await done([{ name: base(src.file.name) + '_signed.pdf', bytes: await V.addItems(src.bytes, items) }], 'Signed on ' + new Set(vw.items.map(i => i.page)).size + ' page(s). This is a picture of your signature (an e-signature), not a digital certificate (DSC).');
      }));
  });

  /* Redact */
  tool('redact', 'Redact PDF', 'Black out private details for good — draw boxes over them, or search for a word, a phone number or an account number.', body => {
    let src = null, vw = null; const holder = el('div'), info = el('div'), find = el('input', { type: 'text', id: 'ptRedFind', placeholder: 'e.g. 9876543210 or a name' });
    body.append(pdfDrop(async fs => { src = await onePdf(fs); info.replaceChildren(fileLine(src.file)); holder.textContent = ''; vw = viewer(src.bytes, holder, { drawBoxes: true, hint: 'Drag on the page to draw a black box' }); PT.viewer = vw; }), info,
      el('div', { class: 'pt-opts' }, [field('Find and black out (all pages)', find, 'wide'), el('button', { class: 'pt-btn small ghost', type: 'button', text: 'Find', onclick: async () => {
        try {
          if (!vw) throw new Error('Choose a PDF first.'); const q = find.value.trim().toLowerCase(); if (!q) throw new Error('Type what to find.');
          const pdf = await pdfDoc(src.bytes); let hits = 0;
          for (let i = 0; i < pdf.numPages; i++) {
            const page = await pdf.getPage(i + 1), vp = page.getViewport({ scale: 1 }), tc = await page.getTextContent();
            tc.items.forEach(it => {
              const s = String(it.str || ''), low = s.toLowerCase(); let at = low.indexOf(q);
              while (at >= 0) {
                const fs = Math.hypot(it.transform[2], it.transform[3]) || 10, cw = (it.width || s.length * fs * 0.5) / Math.max(1, s.length);
                const x0 = it.transform[4] + at * cw, x1 = x0 + q.length * cw, y0 = it.transform[5] - fs * 0.25, y1 = it.transform[5] + fs * 0.95;
                const a = vp.convertToViewportPoint(x0, y1), b = vp.convertToViewportPoint(x1, y0);
                vw.items.push({ page: i, kind: 'redact', fx: Math.min(a[0], b[0]) / vp.width - 0.003, fy: Math.min(a[1], b[1]) / vp.height - 0.002, fw: Math.abs(b[0] - a[0]) / vp.width + 0.006, fh: Math.abs(b[1] - a[1]) / vp.height + 0.004 });
                hits++; at = low.indexOf(q, at + q.length);
              }
            });
          }
          vw.draw(); say(hits ? hits + ' place(s) found and boxed — check them page by page.' : 'Not found as text. (In a scanned PDF, draw the boxes by hand.)', hits ? 'ok' : 'err');
        } catch (e) { say(e.message, 'err'); }
      } })]),
      el('p', { class: 'pt-warn', text: 'Pages with a black box are saved as pictures, so the text under the boxes is really gone. Those pages can no longer be searched or copied; other pages stay as they are.' }), holder,
      runRow('Redact and save', async () => {
        if (!src || !vw) throw new Error('Choose a PDF first.'); if (!vw.items.length) throw new Error('Draw at least one box.');
        await need('pdflib'); const pages = [...new Set(vw.items.map(i => i.page))], imgs = {};
        for (let k = 0; k < pages.length; k++) {
          const p = pages[k], { canvas } = await render(src.bytes, p, 2.4), x = canvas.getContext('2d'); x.fillStyle = '#000';
          vw.items.filter(i => i.page === p).forEach(i => x.fillRect(Math.floor(i.fx * canvas.width), Math.floor(i.fy * canvas.height), Math.ceil(i.fw * canvas.width) + 1, Math.ceil(i.fh * canvas.height) + 1));
          imgs[p] = { bytes: await blobBytes(await canvasBlob(canvas, 'image/jpeg', 0.88)) }; progress((k + 1) / pages.length);
        }
        await done([{ name: base(src.file.name) + '_redacted.pdf', bytes: await V.replacePagesWithImages(src.bytes, imgs) }], vw.items.length + ' box(es) on ' + pages.length + ' page(s) — the text under them is removed.');
      }));
  });

  /* Compare */
  tool('compare', 'Compare PDFs', 'See what changed between two versions of a document — words added and removed, page by page, and pages that look different.', body => {
    let a = null, b = null; const ia = el('div'), ib = el('div'), out = el('div');
    body.append(el('div', { class: 'pt-opts' }, [
      el('div', { class: 'pt-f wide' }, [el('span', { class: 'lb', text: 'Old version' }), drop({ id: 'ptFileA', accept: 'application/pdf,.pdf', label: 'Choose the old PDF', onFiles: async fs => { a = await onePdf(fs); ia.replaceChildren(fileLine(a.file)); } }), ia]),
      el('div', { class: 'pt-f wide' }, [el('span', { class: 'lb', text: 'New version' }), drop({ id: 'ptFileB', accept: 'application/pdf,.pdf', label: 'Choose the new PDF', onFiles: async fs => { b = await onePdf(fs); ib.replaceChildren(fileLine(b.file)); } }), ib])]),
      el('label', { class: 'pt-check', style: 'margin-top:12px' }, [el('input', { type: 'checkbox', id: 'ptVisual', checked: true }), 'Also compare how the pages look (highlights changed areas)']),
      runRow('Compare', async () => {
        if (!a || !b) throw new Error('Choose both PDFs.'); await need('pdfjs'); out.textContent = '';
        const r = await V.compareText(a.bytes, b.bytes), box = el('div', { class: 'pt-diff' });
        box.appendChild(el('b', { text: r.same ? 'The text is the same in both PDFs.' : r.pages.filter(p => p.changed).length + ' page(s) with changed text' + (r.pagesA !== r.pagesB ? ' · pages: ' + r.pagesA + ' → ' + r.pagesB : '') + '.' }));
        r.pages.filter(p => p.changed).forEach(p => {
          box.appendChild(el('h4', { text: 'Page ' + p.page + (!p.inA ? ' (only in new)' : !p.inB ? ' (only in old)' : '') + ' · +' + p.added + ' / −' + p.removed + ' words' }));
          const para = el('p', { style: 'margin:0' }); p.ops.forEach(o => { para.appendChild(o.op === '=' ? document.createTextNode(o.t.length > 300 ? o.t.slice(0, 140) + ' … ' + o.t.slice(-140) : o.t) : el(o.op === '+' ? 'ins' : 'del', { text: o.t })); para.appendChild(document.createTextNode(' ')); }); box.appendChild(para);
        });
        out.appendChild(box);
        if ($('ptVisual').checked) {
          const n = Math.min((await pdfDoc(a.bytes)).numPages, (await pdfDoc(b.bytes)).numPages, 30), vis = el('div', { class: 'pt-diff' }); let diffs = 0;
          vis.appendChild(el('b', { text: 'Pages that look different (changed areas in red):' }));
          for (let i = 0; i < n; i++) {
            const A = (await render(a.bytes, i, 1)).canvas, B = (await render(b.bytes, i, 1)).canvas, w = Math.min(A.width, B.width), h = Math.min(A.height, B.height);
            const da = A.getContext('2d').getImageData(0, 0, w, h).data, bctx = B.getContext('2d'), db = bctx.getImageData(0, 0, w, h); let changed = 0;
            for (let p = 0; p < da.length; p += 4) { if (Math.abs(da[p] - db.data[p]) + Math.abs(da[p + 1] - db.data[p + 1]) + Math.abs(da[p + 2] - db.data[p + 2]) > 90) { db.data[p] = 230; db.data[p + 1] = 30; db.data[p + 2] = 30; changed++; } }
            if (changed > w * h * 0.0005 || A.width !== B.width || A.height !== B.height) { bctx.putImageData(db, 0, 0); B.style.cssText = 'max-width:100%;border:1px solid #ccc;margin:6px 0'; vis.append(el('h4', { text: 'Page ' + (i + 1) }), B); diffs++; }
            progress((i + 1) / n);
          }
          if (!diffs) vis.appendChild(el('p', { text: 'None — the pages look the same.' }));
          out.appendChild(vis);
        }
        progress(null); say(r.same ? 'Done — no text changes.' : 'Done — changes are shown below.', 'ok'); logUsage('compare', 2);
      }), out);
  });

  /* OCR */
  tool('ocr', 'PDF OCR', 'Make a scanned PDF searchable: the text on each page is read and added as an invisible layer, so you can search and copy it. You also get the text as a .txt file.', body => {
    let src = null; const info = el('div');
    body.append(pdfDrop(async fs => { src = await onePdf(fs); info.replaceChildren(fileLine(src.file, (await V.pageCount(src.bytes)) + ' pages')); }), info,
      el('div', { class: 'pt-opts' }, [field('Language', select('ptOcrLang', [['eng', 'English'], ['hin', 'Hindi'], ['eng+hin', 'English + Hindi']], 'eng')), field('Pages (empty = all)', el('input', { type: 'text', id: 'ptOcrPages', placeholder: 'e.g. 1-5' })),
        el('label', { class: 'pt-check' }, [el('input', { type: 'checkbox', id: 'ptOcrSkip', checked: true }), 'Skip pages that already have text'])]),
      el('p', { class: 'pt-note', text: 'The first time, about 10–20 MB of reading data downloads (once; then it is kept by the browser). Each page takes a few seconds. Hindi words go into the .txt file; the searchable layer in the PDF carries English letters and numbers.' }),
      runRow('Read the text', async () => {
        if (!src) throw new Error('Choose a PDF first.'); await need('pdfjs', 'pdflib', 'tesseract');
        const pdf = await pdfDoc(src.bytes), pick = V.parseRanges($('ptOcrPages').value, pdf.numPages), skip = $('ptOcrSkip').checked, pages = [], text = [];
        say('Getting the reader ready…', 'info');
        const worker = await Tesseract.createWorker($('ptOcrLang').value, 1);
        try {
          for (let k = 0; k < pick.length; k++) {
            const i = pick[k], page = await pdf.getPage(i + 1);
            if (skip && (await page.getTextContent()).items.filter(t => String(t.str).trim()).length > 25) { text.push('--- Page ' + (i + 1) + ' (already had text) ---'); continue; }
            say('Reading page ' + (i + 1) + ' (' + (k + 1) + ' of ' + pick.length + ')…', 'info'); progress(k / pick.length);
            const { canvas } = await render(src.bytes, i, 2.2);
            const { data } = await worker.recognize(canvas, {}, { text: true, blocks: true });
            const words = []; (data.blocks || []).forEach(b => (b.paragraphs || []).forEach(p => (p.lines || []).forEach(l => (l.words || []).forEach(w => { if (w.confidence > 30) words.push({ text: w.text, bbox: w.bbox }); }))));
            pages.push({ index: i, imgW: canvas.width, imgH: canvas.height, words }); text.push('--- Page ' + (i + 1) + ' ---\n' + (data.text || '').trim());
            canvas.width = canvas.height = 0;
          }
        } finally { await worker.terminate(); }
        if (!pages.length) { progress(null); say('Every page already has text — nothing to read. (Untick "Skip pages that already have text" to read them anyway.)', 'err'); return; }
        const r = await V.addTextLayer(src.bytes, pages);
        await done([{ name: base(src.file.name) + '_searchable.pdf', bytes: r.bytes }, { name: base(src.file.name) + '_text.txt', blob: new Blob([text.join('\n\n')], { type: 'text/plain;charset=utf-8' }) }],
          pages.length + ' page(s) read, ' + r.placed + ' word(s) made searchable' + (r.skipped ? ' (' + r.skipped + ' non-English words are only in the .txt file)' : '') + '.', { zipName: base(src.file.name) + '_ocr.zip' });
      }));
  });

  /* HTML → PDF (Word, webpage) — rendered as pictures of A4 pages, so any script and layout works */
  async function htmlToPdf(html, name) {
    await need('html2canvas', 'pdflib', 'purify');
    const clean = DOMPurify.sanitize(html, { WHOLE_DOCUMENT: false, FORBID_TAGS: ['script', 'iframe', 'object', 'embed', 'form', 'link', 'meta'], FORBID_ATTR: ['onerror', 'onload'] });
    const page = el('div', { style: 'position:fixed;left:-10000px;top:0;width:794px;padding:56px 60px;background:#fff;color:#111;font:14px/1.55 Georgia,"Noto Serif","Nirmala UI",serif;box-sizing:border-box' });
    page.innerHTML = clean;   // sanitized above; never API text
    page.querySelectorAll('img').forEach(i => { i.style.maxWidth = '100%'; i.style.height = 'auto'; });
    page.querySelectorAll('table').forEach(t => { t.style.borderCollapse = 'collapse'; t.querySelectorAll('td,th').forEach(c => { c.style.border = '1px solid #bbb'; c.style.padding = '4px 6px'; }); });
    document.body.appendChild(page);
    try {
      const canvas = await html2canvas(page, { scale: 2, backgroundColor: '#fff', useCORS: true, logging: false });
      const pageH = Math.round(canvas.width * 297 / 210), imgs = [];
      for (let y = 0; y < canvas.height; y += pageH) {
        const c = el('canvas'); c.width = canvas.width; c.height = pageH; const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
        x.drawImage(canvas, 0, y, canvas.width, Math.min(pageH, canvas.height - y), 0, 0, canvas.width, Math.min(pageH, canvas.height - y));
        imgs.push({ bytes: await blobBytes(await canvasBlob(c, 'image/jpeg', 0.9)), type: 'jpg' });
      }
      return V.imagesToPdf(imgs, { pageSize: 'A4', orientation: 'portrait', margin: 0 });
    } finally { page.remove(); }
  }

  /* Converter */
  tool('converter', 'PDF Converter', 'Change a PDF into Word, Excel or text — or a Word, Excel or text file into a PDF.', body => {
    let src = null; const info = el('div'), note = el('p', { class: 'pt-note' });
    const NOTES = { 'pdf-docx': 'The text of each page comes across as editable paragraphs. Layout, pictures and fonts are not copied — scanned PDFs need PDF OCR first.',
      'pdf-xlsx': 'Each line of text becomes a row; text in columns is split into cells. Works best for simple tables.', 'pdf-txt': 'Plain text of every page.',
      'docx-pdf': 'Word (.docx) → PDF. Simple layouts come out well; complex pages may look different. The PDF is a picture of each page.',
      'xlsx-pdf': 'Excel / CSV → PDF: each sheet as a table.', 'txt-pdf': 'A text file → PDF with selectable text.' };
    const conv = select('ptConv', [['pdf-docx', 'PDF → Word (.docx)'], ['pdf-xlsx', 'PDF → Excel (.xlsx)'], ['pdf-txt', 'PDF → Text (.txt)'], ['docx-pdf', 'Word (.docx) → PDF'], ['xlsx-pdf', 'Excel / CSV → PDF'], ['txt-pdf', 'Text (.txt) → PDF']], 'pdf-docx');
    const zone = el('div');
    const setZone = () => {
      const v = conv.value; note.textContent = NOTES[v]; src = null; info.textContent = '';
      const acc = v.startsWith('pdf-') ? 'application/pdf,.pdf' : v === 'docx-pdf' ? '.docx' : v === 'xlsx-pdf' ? '.xlsx,.xls,.csv' : '.txt,text/plain';
      zone.replaceChildren(drop({ accept: acc, label: v.startsWith('pdf-') ? 'Choose a PDF' : v === 'docx-pdf' ? 'Choose a Word file (.docx)' : v === 'xlsx-pdf' ? 'Choose an Excel or CSV file' : 'Choose a text file', onFiles: async fs => {
        const f = fs[0]; if (v.startsWith('pdf-')) { src = await onePdf(fs); } else { if (v === 'docx-pdf' && !/\.docx$/i.test(f.name)) throw new Error('Choose a .docx file (old .doc files: save them as .docx in Word first).'); src = { file: f, bytes: await readBytes(f) }; }
        info.replaceChildren(fileLine(f));
      } }));
    };
    conv.addEventListener('change', setZone);
    body.append(el('div', { class: 'pt-opts' }, [field('Convert', conv, 'wide')]), note, zone, info,
      runRow('Convert', async () => {
        if (!src) throw new Error('Choose the file first.'); const v = conv.value, nm = base(src.file.name);
        if (v.startsWith('pdf-')) {
          await need('pdfjs'); const pages = await V.textLines(src.bytes);
          if (!pages.some(p => p.length)) throw new Error('This PDF has no text to convert — it is probably scanned. Use PDF OCR first.');
          if (v === 'pdf-txt') return done([{ name: nm + '.txt', blob: new Blob([pages.map((p, i) => '--- Page ' + (i + 1) + ' ---\n' + p.map(l => l.text).join('\n')).join('\n\n')], { type: 'text/plain;charset=utf-8' }) }]);
          if (v === 'pdf-xlsx') {
            await need('xlsx'); const wb = XLSX.utils.book_new(), safe = c => typeof c === 'string' && /^[=+\-@]/.test(c) ? "'" + c : (/^-?\d{1,15}(\.\d+)?$/.test(String(c).replace(/,/g, '')) && String(c).length < 16 ? Number(String(c).replace(/,/g, '')) : c);
            if (pages.length <= 40) pages.forEach((p, i) => XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(p.map(l => l.cells.map(safe))), 'Page ' + (i + 1)));
            else XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Page']].concat(...pages.map((p, i) => p.map(l => [i + 1].concat(l.cells.map(safe)))))), 'PDF');
            return done([{ name: nm + '.xlsx', blob: new Blob([XLSX.write(wb, { type: 'array', bookType: 'xlsx' })], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }) }]);
          }
          await need('docx'); const D = window.docx, kids = [];
          pages.forEach((p, i) => { p.forEach((l, k) => kids.push(new D.Paragraph({ children: [new D.TextRun(l.text.replace(/\t/g, '    '))], pageBreakBefore: i > 0 && k === 0 }))); if (!p.length) kids.push(new D.Paragraph({ children: [], pageBreakBefore: i > 0 })); });
          const blob = await D.Packer.toBlob(new D.Document({ creator: 'VISUTRA PDF Tools', sections: [{ children: kids }] }));
          return done([{ name: nm + '.docx', blob }]);
        }
        if (v === 'docx-pdf') { await need('mammoth'); const r = await mammoth.convertToHtml({ arrayBuffer: src.bytes.buffer.slice(src.bytes.byteOffset, src.bytes.byteOffset + src.bytes.byteLength) }); return done([{ name: nm + '.pdf', bytes: await htmlToPdf(r.value, nm) }]); }
        if (v === 'xlsx-pdf') {
          await need('xlsx', 'autotable'); const wb = XLSX.read(src.bytes, { type: 'array' }), doc = new jspdf.jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' }); let first = true;
          wb.SheetNames.forEach(sn => {
            const rows = XLSX.utils.sheet_to_json(wb.Sheets[sn], { header: 1, defval: '', raw: false }).filter(r => r.some(c => String(c).trim() !== '')); if (!rows.length) return;
            if (!first) doc.addPage(); first = false; doc.setFontSize(12); doc.text(sn, 30, 28);
            doc.autoTable({ head: [rows[0].map(String)], body: rows.slice(1).map(r => r.map(String)), startY: 38, styles: { fontSize: 8, cellPadding: 3 }, headStyles: { fillColor: [23, 36, 54] }, margin: { left: 30, right: 30 } });
          });
          if (first) throw new Error('The sheets are empty.');
          return done([{ name: nm + '.pdf', blob: doc.output('blob') }]);
        }
        const text = new TextDecoder('utf-8').decode(src.bytes); await need('pdflib');
        return done([{ name: nm + '.pdf', bytes: await createPdf({ title: '', text, size: 11, pageSize: 'A4' }) }]);
      }));
    setZone();
  });

  /* Create PDF (any script: Western text stays selectable; other scripts are drawn as pictures) */
  async function createPdf(o) {
    if (V.standardOk(o.title) && V.standardOk(String(o.text || '').replace(/[\n\t]/g, ' '))) return V.textToPdf(o);
    const W = 794, H = 1123, M = 72, size = (o.size || 11) * 1.333, lh = size * 1.5, fam = "'Noto Sans','Nirmala UI','Mangal','Inter',sans-serif", imgs = [];
    let c, x, y;
    const newPage = async () => { if (c) imgs.push({ bytes: await blobBytes(await canvasBlob(c, 'image/jpeg', 0.92)), type: 'jpg' }); c = el('canvas'); c.width = W * 2; c.height = H * 2; x = c.getContext('2d'); x.scale(2, 2); x.fillStyle = '#fff'; x.fillRect(0, 0, W, H); x.fillStyle = '#111'; x.textBaseline = 'top'; y = M; };
    await newPage();
    const put = async (line, f, sz) => { if (y + sz > H - M) await newPage(); x.font = f; x.fillText(line, M, y); y += sz * 1.5; };
    const wrap = async (s, f, sz) => { x.font = f; let cur = ''; for (const w of s.split(/(\s+)/)) { const t = cur + w; if (x.measureText(t.trimEnd()).width > W - 2 * M && cur.trim()) { await put(cur.trimEnd(), f, sz); x.font = f; cur = w.trimStart(); } else cur = t; } await put(cur.trimEnd(), f, sz); };
    if (o.title && o.title.trim()) { await wrap(o.title.trim(), '700 ' + size * 1.7 + 'px ' + fam, size * 1.7); y += lh * 0.4; }
    for (const par of String(o.text || '').split('\n')) { if (!par.trim()) y += lh * 0.6; else await wrap(par, size + 'px ' + fam, size); }
    imgs.push({ bytes: await blobBytes(await canvasBlob(c, 'image/jpeg', 0.92)), type: 'jpg' });
    return V.imagesToPdf(imgs, { pageSize: 'A4', orientation: 'portrait', margin: 0 });
  }
  tool('create', 'Create PDF', 'Type or paste text and get a clean PDF — letters, notes, notices, price lists.', body => {
    body.append(el('div', { class: 'pt-opts' }, [field('Title (optional)', el('input', { type: 'text', id: 'ptCrTitle' }), 'wide')]),
      el('div', { class: 'pt-opts' }, [field('Text', el('textarea', { id: 'ptCrText', style: 'min-height:260px', placeholder: 'Type here. An empty line starts a new paragraph.' }), 'wide')]),
      el('div', { class: 'pt-opts' }, [field('Page', select('ptCrPage', [['A4', 'A4'], ['Letter', 'Letter'], ['A5', 'A5']], 'A4')), field('Text size', select('ptCrSize', [['10', 'Small'], ['11', 'Normal'], ['13', 'Big']], '11')), field('Orientation', select('ptCrOr', [['portrait', 'Portrait'], ['landscape', 'Landscape']], 'portrait'))]),
      el('p', { class: 'pt-note', text: 'English text stays selectable. Text with ₹ or Hindi is drawn as clear pictures of the pages, so every letter shows correctly.' }),
      runRow('Create PDF', async () => {
        const text = $('ptCrText').value, title = $('ptCrTitle').value; if (!text.trim() && !title.trim()) throw new Error('Type some text first.'); await need('pdflib');
        await done([{ name: base(title || 'document') + '.pdf', bytes: await createPdf({ title, text, size: +$('ptCrSize').value, pageSize: $('ptCrPage').value, orientation: $('ptCrOr').value }) }]);
      }));
  });

  /* Webpage → PDF */
  tool('webpage', 'Webpage to PDF', 'Turn a web page into a PDF.', body => {
    const how = seg('ptWebHow', [['url', 'Web address'], ['html', 'HTML file or code']], 'url', v => { urlBox.hidden = v !== 'url'; htmlBox.hidden = v !== 'html'; runBox.hidden = v !== 'html'; });
    const url = el('input', { type: 'text', id: 'ptUrl', placeholder: 'https://…', inputmode: 'url' });
    const urlBox = el('div', {}, [el('div', { class: 'pt-opts' }, [field('Web address', url, 'wide'), el('button', { class: 'pt-btn small', type: 'button', text: 'Open the page', onclick: () => { const u = url.value.trim(); if (!/^https?:\/\/[^\s]+\.[^\s]+/i.test(u)) { say('Type the full web address, starting with https://', 'err'); return; } window.open(u, '_blank', 'noopener'); } })]),
      el('p', { class: 'pt-note', text: 'Websites don\'t let another site read their pages, so this works through your browser\'s own print: open the page, then choose Print → "Save as PDF" (Chrome: ⋮ menu → Print or Ctrl+P · Android: ⋮ → Share → Print · iPhone: Share → Print, then pinch out on the preview → Share). It keeps links and selectable text.' })]);
    let html = '';
    const ta = el('textarea', { id: 'ptHtml', placeholder: '<h1>Hello</h1> …' }), htmlBox = el('div', { hidden: true }, [drop({ id: 'ptHtmlFile', accept: '.html,.htm,text/html', label: 'Choose an HTML file', hint: 'or paste the HTML below', onFiles: async fs => { html = await readText(fs[0]); ta.value = html.slice(0, 200000); } }), el('div', { class: 'pt-opts' }, [field('Or paste HTML', ta, 'wide')])]);
    const runBox = el('div', { hidden: true }, [runRow('Make PDF', async () => { const h = ta.value.trim() || html; if (!h) throw new Error('Choose an HTML file or paste HTML.'); await done([{ name: 'webpage.pdf', bytes: await htmlToPdf(h, 'webpage') }], 'Pictures from other websites may be missing (their sites don\'t allow it).'); })]);
    body.append(el('div', { class: 'pt-opts' }, [el('div', { class: 'pt-f' }, [el('span', { class: 'lb', text: 'From' }), how])]), urlBox, htmlBox, runBox);
  });

  /* ---------------- routing ---------------- */
  function open(id) {
    const t = TOOLS[id]; if (!t) return home(true);
    PT.state = { tool: id }; PT.viewer = null;
    $('ptHome').hidden = true; $('ptWork').hidden = false;
    $('ptTitle').replaceChildren(svg(id), document.createTextNode(t.name)); $('ptDesc').textContent = t.desc;
    const body = $('ptBody'); body.textContent = '';
    t.build(body);
    msgEl = el('p', { class: 'pt-msg', id: 'ptMsg', role: 'status' }); const bar = el('div'); barEl = bar;
    body.append(msgEl, el('div', { class: 'pt-progress', hidden: true }, [bar]), el('div', { class: 'pt-result', id: 'ptResult', hidden: true }));
    document.title = t.name + ' — Free PDF Tools | VISUTRA';
    window.scrollTo(0, 0);
  }
  function home(replace) {
    PT.state = null; $('ptWork').hidden = true; $('ptHome').hidden = false; $('ptBody').textContent = '';
    document.title = 'Free PDF Tools — Merge, Split, Compress, Sign, OCR, Protect | VISUTRA';
    if (location.hash) { if (replace) history.replaceState(null, '', location.pathname); else location.hash = ''; }
  }
  PT.home = () => home(false); PT.open = id => { if (location.hash === '#' + id) open(id); else location.hash = id; };
  window.addEventListener('hashchange', () => { const id = location.hash.slice(1); id ? open(id) : home(true); });
  document.querySelectorAll('[data-icon]').forEach(i => i.replaceWith(svg(i.dataset.icon)));
  $('ptSearch').addEventListener('input', e => {
    const q = e.target.value.trim().toLowerCase();
    document.querySelectorAll('.pt-card').forEach(c => { c.hidden = !!q && !c.textContent.toLowerCase().includes(q); });
    document.querySelectorAll('.pt-group').forEach(g => { g.hidden = ![...g.querySelectorAll('.pt-card')].some(c => !c.hidden); });
  });
  PT.TOOLS = TOOLS; PT.need = need; PT.render = render; PT.boxToPdf = boxToPdf; PT.createPdf = createPdf;
  if (location.hash.slice(1)) open(location.hash.slice(1));
})();
