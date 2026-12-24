/* Fancy Scripts — export: PNG, JPEG, the clipboard, and both PDFs.
 *
 * The export libraries (html-to-image, jspdf — assets/fancyscripts/vendor/)
 * are lazy-loaded on the first export, so an ordinary visit costs nothing. */

import { SHEET_W, SHEET_H, pageStyle, elGet, PAGE_FORMATS, ELEMENT_BY_KEY, proxiedArt } from './script.js';
import { parsed, derived, $, options, pages } from './state.js';
import { alertBar, note, toast, progress } from './messages.js';
import { requestRender, seedBackColor, computeLayouts, renderPageNode, fitPage, currentPage } from './page.js';
import { ribbonReady } from './sheet.js';
import { nightRibbonColor } from './night.js';
import { backCanvas, backReady } from './back.js';
import { clamp, hexToRgb, failedArt, fontsChanged, warmFonts, realProperties } from './util.js';
import { findSticker } from './panels.js';

/* ── export ── */
/* load a vendor script once — `ready` reads the global it defines, which is
   the one signal that cannot lie about whether it already loaded */
function loadScriptOnce(src, ready) {
  if (ready()) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.addEventListener('load', resolve);
    s.addEventListener('error', () => reject(new Error('Could not load ' + src)));
    document.head.append(s);
  });
}

export function exportName(ext, suffix) {
  return ((parsed.meta.name || '').replace(/[\\/:*?"<>|\s.]+/g, '_').replace(/^_+|_+$/g, '') || 'script') + (suffix != null ? suffix : '_script') + '.' + ext;
}

export const EXPORT_BUTTONS = ['fs-export-share', 'fs-export-png', 'fs-export-pdf', 'fs-export-all', 'fs-export-copy'];
export let exporting = false;
export async function withExport(btn, fn) {
  if (exporting || alertBar.blocking) return;
  exporting = true;
  const old = btn.innerHTML;
  btn.textContent = 'Exporting…';
  for (const id of EXPORT_BUTTONS) if ($(id)) $(id).disabled = true;
  skipped.clear();
  if (saidSkipped) { saidSkipped = false; alertBar(''); }
  try {
    await fn();
    if (skipped.size) {
      const text = 'Exported without: ' + [...skipped].slice(0, 6).join(', ') + (skipped.size > 6 ? '…' : '') + '. The picture did not load.';
      // never over a question that is still open
      if ($('fs-alert').hidden) { alertBar(text, [], { err: true }); saidSkipped = true; } else toast(text);
    }
  } catch (e) {
    if (e && e.noPages) {
      // nothing to retry: say what is wrong and show where to fix it
      note(e.message + ' Tick one under Pages in the PDF.', 'err');
      toast(e.message);
      showPdfPages();
      return;
    }
    console.error(e);
    const why = e && e.name === 'SecurityError' ? 'An icon hosted on another site is blocking it.' : 'Try again.';
    note('Export failed. ' + why, 'err');
    toast('Export failed. ' + why); // the note is inside the settings, off screen on a phone
  } finally {
    exporting = false;
    btn.innerHTML = old;
    progress('');
    for (const id of EXPORT_BUTTONS) if ($(id)) $(id).disabled = !!alertBar.blocking;
  }
}

/* What an export drew without, by name: an icon that did not load prints as
   a blank token and a logo as the script's name, and neither shows in the
   preview once the picture has been given up on. */
const skipped = new Set();
let saidSkipped = false; // the bar shows the last export's list
function nameOfPicture(im) {
  const node = im.closest('[data-fs-drag]');
  const id = node ? node.dataset.fsDrag : '';
  const [kind, ...rest] = id.split(':');
  const cid = rest[rest.length - 1];
  if (kind === 'char' || kind === 'crow' || kind === 'nrow') {
    const c = derived.characters.find((x) => x.id === cid);
    return c ? c.name : 'an icon';
  }
  if (kind === 'custom') return (findSticker(id) || {}).name || 'a sticker';
  if (kind === 'el') return ((ELEMENT_BY_KEY.get(cid) || {}).label || 'a picture').toLowerCase();
  return im.alt || 'a picture';
}
function watchPictures(node, p) {
  node.addEventListener('error', (ev) => { if (ev.target.tagName === 'IMG') skipped.add(nameOfPicture(ev.target)); }, true);
  const logo = p.kind !== 'back' && parsed.meta.logo && options.useLogo ? proxiedArt(parsed.meta.logo, options.proxyIcons) : '';
  if (logo && failedArt.has(logo)) skipped.add('the script’s logo');
}

/* Capture grades:
   - 'png'   print PNG at the print scale — lossless, ~30 MB at 3×
   - 'jpeg'  print JPEG at the print scale — the PDF page; the sheet is
             opaque, and jsPDF stores an RGBA PNG this size as ~90 MB of
             raw pixels where the JPEG lands under 10
   - 'share' JPEG at the share scale (1863 px wide, ~1 MB) — crisp on any
             screen and small enough for Discord */
/* Safari on iPhone/iPad refuses a canvas over ~16.7 million pixels and
   hands back a blank image instead of an error; a 3× sheet is 18.5 MP.
   The print scale is capped there so an export from a phone still comes
   out — 2.8× is the most that fits (3477 px wide, still print quality). */
export const IOS = /iP(hone|ad|od)/.test(navigator.userAgent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const IOS_MAX_PX = 16777216;
function printScale() {
  let k = Number(options.exportOpts.printScale) || 3;
  if (IOS) k = Math.min(k, Math.floor(Math.sqrt(IOS_MAX_PX / (SHEET_W * SHEET_H)) * 100) / 100);
  return k;
}

/* Every capture passes includeQueryParams. html-to-image caches each image
   it embeds under its URL WITH THE QUERY STRIPPED, and every off-site image
   here is the same proxy address with a different ?url= — so without it the
   first off-site picture fetched was reused for every other one, and a
   script's logo printed as one of its characters' icons.
   It also copies every computed property onto every node, one at a time, and
   two thirds of those are the wiki's --colour variables (realProperties()). */
function captureOpts(more) {
  return { cacheBust: false, includeQueryParams: true, includeStyleProperties: realProperties(), ...more };
}
async function captureNode(node, kind) {
  await loadScriptOnce('assets/fancyscripts/vendor/html-to-image.min.js', () => window.htmlToImage);
  await document.fonts.ready;
  if (!node) throw new Error('Nothing to export yet.');
  const x = options.exportOpts;
  const q = clamp(Number(x.jpegQuality) || 0.92, 0.5, 1);
  if (kind === 'jpeg') {
    return window.htmlToImage.toJpeg(node, captureOpts({ pixelRatio: printScale(), quality: q }));
  }
  if (kind === 'share') {
    return window.htmlToImage.toJpeg(node, captureOpts({ pixelRatio: x.shareScale || 1.5, quality: Math.min(q, 0.9) }));
  }
  return window.htmlToImage.toPng(node, captureOpts({ pixelRatio: printScale() }));
}

/* Exports render every page OFFSCREEN in a laid-out but invisible holder —
   fitTitle and the drag-free back both need real layout — and wait for
   the page's images (and the back's background pass) before capturing. */
function offscreenHolder() {
  const holder = document.createElement('div');
  Object.assign(holder.style, {
    position: 'fixed', left: '-99999px', top: '0',
    width: SHEET_W + 'px', height: SHEET_H + 'px', overflow: 'hidden',
  });
  document.body.append(holder);
  return holder;
}

function waitBackReady() {
  backCanvas(options.back, requestRender); // kick the pass if it is not cached
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const poll = () => {
      if (backReady(options.back)) return resolve();
      if (Date.now() - t0 > 30000) return reject(new Error('The back cover background timed out.'));
      setTimeout(poll, 120);
    };
    poll();
  });
}

function waitImages(node) {
  const imgs = [...node.querySelectorAll('img')];
  return Promise.all(imgs.map((im) => (im.complete ? Promise.resolve() : new Promise((res) => {
    im.addEventListener('load', res, { once: true });
    im.addEventListener('error', res, { once: true });
    setTimeout(() => { if (!im.complete) skipped.add(nameOfPicture(im)); res(); }, 8000);
  })))).then(() => new Promise((r) => setTimeout(r, 60)));
}

async function withPageNode(p, fn) {
  if (p.kind === 'back') { seedBackColor(); await waitBackReady(); }
  // a page the preview never showed may still be recolouring its ribbon
  if (pageStyle(options, p.kind) === 'app' && options.app.sidebarMode === 'damask') await ribbonReady(options.app.sidebarColor);
  else if (p.kind === 'front' && options.sidebarMode === 'damask') await ribbonReady(options.sidebarColor);
  else if (p.kind === 'night' || p.kind === 'jinx') {
    // a ribbon-style night or jinx page hangs its own ribbon down the right
    const cfg = p.kind === 'night' ? options.night : options.jinxPage;
    if (cfg.style !== 'classic' && cfg.ribbon !== false && options.sidebarMode !== 'flat' && !elGet(options, 'sidebar').src) {
      await ribbonReady(nightRibbonColor(cfg, options));
    }
  }
  const holder = offscreenHolder();
  try {
    computeLayouts();
    const node = renderPageNode(p, { forExport: true });
    watchPictures(node, p);
    holder.append(node);
    fitPage(node, p);
    await waitImages(node);
    fitPage(node, p); // the logo's width is known now
    return await fn(node);
  } finally {
    holder.remove();
    requestRender(); // the preview catches up with what loaded, or failed to, meanwhile
  }
}

/* ── the script's stored images ──
   The sheet, its night pages and its jinx page, each as a picture to read
   and a small one for tiles. WebP where the browser can write it, JPEG where
   it cannot (Safari). The back cover says nothing about the script. */
const SNAP_W = 1500, SNAP_THUMB_W = 480;
function encoded(canvas, q) {
  const webp = canvas.toDataURL('image/webp', q);
  return webp.startsWith('data:image/webp') ? webp : canvas.toDataURL('image/jpeg', q);
}
// Halved step by step: one big reduction drops the thin lines of the text.
function shrunk(canvas, w) {
  let c = canvas;
  while (c.width > w) {
    const nw = Math.max(w, Math.round(c.width / 2));
    const n = document.createElement('canvas');
    n.width = nw; n.height = Math.round(c.height * nw / c.width);
    const x = n.getContext('2d');
    x.imageSmoothingQuality = 'high';
    x.drawImage(c, 0, 0, n.width, n.height);
    c = n;
  }
  return c;
}
export async function snapshotPages() {
  await loadScriptOnce('assets/fancyscripts/vendor/html-to-image.min.js', () => window.htmlToImage);
  await warmFonts();
  await document.fonts.ready;
  fontsChanged();
  computeLayouts();
  skipped.clear();
  const out = [];
  for (const p of pages.filter((x) => x.kind !== 'back').slice(0, 6)) {
    const c = await withPageNode(p, (n) => window.htmlToImage.toCanvas(n, captureOpts({ pixelRatio: SNAP_W / SHEET_W })));
    out.push({ kind: p.kind, label: p.label, data: encoded(c, 0.86), thumb: encoded(shrunk(c, SNAP_THUMB_W), 0.82) });
  }
  return { images: out, skipped: [...skipped] };
}

function dataUrlToBlob(url) {
  const [head, data] = url.split(',');
  const mime = /data:([^;]+)/.exec(head)[1];
  const bin = atob(data);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return new Blob([arr], { type: mime });
}

export function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

function download(dataUrl, name) {
  downloadBlob(dataUrlToBlob(dataUrl), name);
}

function pageSuffix(p) {
  if (p.kind === 'front') return p.of > 1 ? '_sheet' + (p.index + 1) : '_script';
  if (p.kind === 'night') return '_' + (p.which === 'both' ? 'night_order' : p.which === 'first' ? 'first_night' : 'other_nights') + (p.of > 1 ? (p.index + 1) : '');
  if (p.kind === 'jinx') return '_jinxes' + (p.of > 1 ? (p.index + 1) : '');
  return '_back';
}

export async function exportPNG() {
  const p = currentPage();
  const url = await withPageNode(p, (n) => captureNode(n, 'png'));
  download(url, exportName('png', pageSuffix(p)));
}

export async function exportShare() {
  const p = currentPage();
  const url = await withPageNode(p, (n) => captureNode(n, 'share'));
  download(url, exportName('jpg', pageSuffix(p)));
}

/* the share image straight to the clipboard (PNG — the clipboard takes
   no JPEG), for pasting into Discord without a file in between */
export function copyImage() {
  if (!navigator.clipboard || !window.ClipboardItem) return Promise.reject(new Error('This browser cannot copy images.'));
  const p = currentPage();
  // Safari only honours a clipboard write issued INSIDE the click, so the
  // write goes out now with a promise for the bytes; the render happens
  // while the browser waits on it
  const bytes = (async () => {
    await loadScriptOnce('assets/fancyscripts/vendor/html-to-image.min.js', () => window.htmlToImage);
    const url = await withPageNode(p, (n) => window.htmlToImage.toPng(n, captureOpts({ pixelRatio: options.exportOpts.shareScale || 1.5 })));
    return dataUrlToBlob(url);
  })();
  let item;
  try {
    item = new window.ClipboardItem({ 'image/png': bytes });
  } catch {
    // a browser that wants a Blob, not a promise: wait, then write
    return bytes.then((blob) => navigator.clipboard.write([new window.ClipboardItem({ 'image/png': blob })]))
      .then(() => toast('Copied'));
  }
  return navigator.clipboard.write([item]).then(() => toast('Copied'));
}

function exportPages() {
  const x = options.exportOpts.pages;
  const list = pages.filter((p) => (p.kind === 'front' ? x.front !== false : p.kind === 'night' ? x.night !== false
    : p.kind === 'jinx' ? x.jinx !== false : true));
  if (options.exportOpts.duplex) {
    // double-sided printing: the back cover on the reverse of the last
    // script sheet, then the night sheets and the jinx page
    const back = list.filter((p) => p.kind === 'back');
    const fronts = list.filter((p) => p.kind === 'front');
    const rest = list.filter((p) => p.kind !== 'back' && p.kind !== 'front');
    return [...fronts, ...back, ...rest];
  }
  return list;
}

/* the PDF's pages in print order, under the ticks that choose them */
export function paintPdfList() {
  const el = $('fs-pdf-list');
  if (!el) return;
  const list = exportPages();
  const text = list.length ? 'In the PDF, in order: ' + list.map((p) => p.label).join(', ') + '.' : 'No pages are ticked for the PDF.';
  if (el.textContent !== text) el.textContent = text;
  el.classList.toggle('fs-hint-err', !list.length);
}
function noPagesError() {
  const e = new Error('No pages are ticked for the PDF.');
  e.noPages = true;
  return e;
}
/* open the card that holds the PDF's page ticks, and bring them into view */
function showPdfPages() {
  const el = $('fs-pdf-list');
  if (!el) return;
  const card = el.closest('details');
  if (card) { card.hidden = false; card.open = true; }
  if (window.innerWidth <= 900 && $('sbx-open') && !$('sbx-side').classList.contains('on')) $('sbx-open').click();
  requestAnimationFrame(() => el.scrollIntoView({ block: 'center' }));
}

/* every page the tabs show: the PDF's page ticks are the PDF's alone */
export async function exportAll() {
  const list = pages.slice();
  for (let i = 0; i < list.length; i++) {
    progress('Rendering ' + list[i].label + ' (' + (i + 1) + ' of ' + list.length + ')…');
    const url = await withPageNode(list[i], (n) => captureNode(n, 'png'));
    download(url, exportName('png', pageSuffix(list[i])));
    await new Promise((r) => setTimeout(r, 400)); // let the browser start each download
  }
}

/* The sharp PDF: every ticked page drawn as page markup into a print-only
   holder and handed to the browser's print window, whose "Save as PDF"
   keeps the text as text (and the fonts embedded) instead of a picture of
   it. Canvases (the ribbon, the back cover) go in as images, because the
   preview takes its singleton canvases back after each page. */
function frozenCanvases(node) {
  for (const c of [...node.querySelectorAll('canvas')]) {
    let im;
    try {
      im = document.createElement('img');
      im.src = c.toDataURL('image/png');
    } catch {
      im = document.createElement('canvas');
      im.width = c.width; im.height = c.height;
      im.getContext('2d').drawImage(c, 0, 0);
    }
    im.style.cssText = c.style.cssText;
    c.replaceWith(im);
  }
}

/* Gradient lettering (background-clip: text: the swash title, a gradient
   sticker) prints with a hairline box round it in the PDF, so it goes in as
   a picture of itself, laid over the same letters made transparent. An
   inline span captures as nothing, so it is its block wrapper that is
   captured, with the wrapper's other layers (the shadow) hidden meanwhile. */
async function flattenClippedText(node) {
  const spans = [...node.querySelectorAll('span')].filter((sp) => sp.style.backgroundClip === 'text');
  if (!spans.length) return;
  await loadScriptOnce('assets/fancyscripts/vendor/html-to-image.min.js', () => window.htmlToImage);
  for (const sp of spans) {
    const wrap = sp.parentElement;
    if (!wrap) continue;
    const others = [...wrap.children].filter((c) => c !== sp);
    const vis = others.map((c) => c.style.visibility);
    others.forEach((c) => { c.style.visibility = 'hidden'; });
    try {
      const url = await window.htmlToImage.toPng(wrap, captureOpts({ pixelRatio: printScale() }));
      const im = document.createElement('img');
      im.src = url;
      im.alt = '';
      Object.assign(im.style, { position: 'absolute', left: '0', top: '0', width: '100%', height: '100%', zIndex: '2', pointerEvents: 'none' });
      if (getComputedStyle(wrap).position === 'static') wrap.style.position = 'relative';
      wrap.append(im);
      sp.style.setProperty('-webkit-background-clip', 'border-box');
      Object.assign(sp.style, { backgroundClip: 'border-box', background: 'none', color: 'transparent' });
    } catch { /* leave it as it was: a hairline beats a missing title */ }
    others.forEach((c, i) => { c.style.visibility = vis[i]; });
  }
}

function clearPrint() {
  const old = $('fs-print');
  if (old) old.remove();
  const css = $('fs-print-css');
  if (css) css.remove();
}

/* the paper both PDFs print on, and where a page lands on it: it keeps its
   shape and is centred. `k` is pt per sheet px. */
function paper() {
  let fmt = PAGE_FORMATS[options.exportOpts.pageSize] || PAGE_FORMATS.trim;
  // the sheet-size paper is the page's own shape, however long it is
  if (fmt === PAGE_FORMATS.trim) fmt = { w: fmt.w, h: (fmt.w * SHEET_H) / SHEET_W };
  const k = Math.min(fmt.w / SHEET_W, fmt.h / SHEET_H);
  return { fmt, k, x: (fmt.w - SHEET_W * k) / 2, y: (fmt.h - SHEET_H * k) / 2, margin: options.exportOpts.marginColor || '#ffffff' };
}

export async function exportPrint() {
  const { fmt, k, x, y, margin } = paper();
  const list = exportPages();
  if (!list.length) throw noPagesError();
  clearPrint();
  const root = document.createElement('div');
  root.id = 'fs-print';
  for (let i = 0; i < list.length; i++) {
    progress('Laying out ' + list[i].label + ' (' + (i + 1) + ' of ' + list.length + ')…');
    const node = await withPageNode(list[i], async (n) => { await flattenClippedText(n); frozenCanvases(n); n.remove(); return n; });
    // zoom, not a transform: a transform leaves the full-size box in the
    // layout, and the print window then shrinks every page to fit it
    // and the zoom scales the node's own left and top, so they are given before it
    const z = (k * 4) / 3;
    Object.assign(node.style, {
      position: 'absolute', left: x / z + 'pt', top: y / z + 'pt', margin: '0', zoom: String(z),
    });
    const leaf = document.createElement('div');
    leaf.className = 'fs-print-page';
    leaf.style.background = margin;
    leaf.append(node);
    root.append(leaf);
  }
  const css = document.createElement('style');
  css.id = 'fs-print-css';
  css.textContent = `@page { size: ${fmt.w}pt ${fmt.h}pt; margin: 0; }
#fs-print { display: none; }
@media print {
  html, body { margin: 0 !important; padding: 0 !important; background: #ffffff !important; }
  body > *:not(#fs-print) { display: none !important; }
  body::before, body::after, html::before, html::after { display: none !important; }
  #fs-print { display: block; }
  #fs-print, #fs-print * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .fs-print-page { position: relative; width: ${fmt.w}pt; height: ${fmt.h}pt; overflow: hidden; break-after: page; }
  .fs-print-page:last-child { break-after: auto; }
}`;
  document.head.append(css);
  document.body.append(root);
  await waitImages(root);
  await document.fonts.ready;
  progress('');
  window.addEventListener('afterprint', clearPrint, { once: true });
  window.print();
}

export async function exportPDF() {
  await loadScriptOnce('assets/fancyscripts/vendor/jspdf.umd.min.js', () => window.jspdf);
  const { fmt, k, x, y, margin } = paper();
  const list = exportPages();
  if (!list.length) throw noPagesError();
  const pdf = new window.jspdf.jsPDF({ orientation: 'portrait', unit: 'pt', format: [fmt.w, fmt.h] });
  for (let i = 0; i < list.length; i++) {
    progress('Rendering ' + list[i].label + ' (' + (i + 1) + ' of ' + list.length + ')…');
    const img = await withPageNode(list[i], (n) => captureNode(n, 'jpeg'));
    if (i > 0) pdf.addPage([fmt.w, fmt.h], 'portrait');
    if (x > 0.5 || y > 0.5) {
      const rgb = hexToRgb(margin) || [255, 255, 255];
      pdf.setFillColor(rgb[0], rgb[1], rgb[2]);
      pdf.rect(0, 0, fmt.w, fmt.h, 'F');
    }
    pdf.addImage(img, 'JPEG', x, y, SHEET_W * k, SHEET_H * k);
  }
  pdf.save(exportName('pdf', ''));
}
