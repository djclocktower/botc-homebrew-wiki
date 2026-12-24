/* Fancy Scripts — the inputs every settings card is built from. */

import { normalizeOptions, clone, ART_CHOICES, NO_ART, elSet, elGet, fontFamily, FONTS, pathIn } from './script.js';
import { getPath, setPath, options, uploadedFonts, addFontFile } from './state.js';
import { toast, note } from './messages.js';
import { commit, requestRender, pushHistory } from './page.js';
import { scheduleAutosave } from './sync.js';
import { createColorPicker } from './colorpicker.js';
import { ART } from './elements.js';

/* ── controls ──
   Every control is built from get/set closures so the same builders serve
   the fixed option paths and the per-element/per-character panels. Each
   registers a refresh() in `bindings`; syncControls() pushes state back
   into the inputs (after Reset, undo, loading). */
export const bindings = new Set();
export const pct = (v) => Math.round(v * 100) + '%';
export const signed = (dp, unit) => (v) => (v > 0 ? '+' : '') + Number(v).toFixed(dp) + (unit || '');
export const fmtPx = (v) => Math.round(v) + 'px';
export const fmtDeg = (v) => (v > 0 ? '+' : '') + Math.round(v) + '°';
export const fmtEm = (v) => Number(v).toFixed(2) + 'em';
export const fmtNum = (dp) => (v) => Number(v).toFixed(dp);

export let cardPaths = null; // the option paths a card binds, for its reset button
export function bindPath(path) {
  if (cardPaths) cardPaths.add(path);
  return { get: () => getPath(path), set: (v) => setPath(path, v) };
}

/* a card's "back to the defaults" button: every path the card bound is
   put back to what a fresh design has, nothing else moves */
export function beginCard() { cardPaths = new Set(); }
export function endCard(box, label) {
  const paths = [...(cardPaths || [])];
  cardPaths = null;
  const row = makeRow(box);
  row.style.marginTop = '10px';
  makeButton(row, label || 'Reset this card', () => {
    const fresh = normalizeOptions({});
    for (const path of paths) setPath(path, clone(pathIn(fresh, path)));
    commit();
    syncControls();
    toast('Back to the defaults');
  });
}

export function makeSlider(parent, label, min, max, step, format, b, extra) {
  const row = document.createElement('div');
  row.className = 'fs-slider';
  const head = document.createElement('div');
  head.className = 'fs-slider-head';
  const name = document.createElement('span');
  name.textContent = label;
  const val = document.createElement('span');
  val.className = 'fs-slider-val';
  head.append(name, val);
  const input = document.createElement('input');
  input.type = 'range';
  input.min = min; input.max = max; input.step = step;
  input.rtFmt = format; // range-type.js maps a typed number back through it
  input.setAttribute('aria-label', label);
  const refresh = () => {
    const v = b.get();
    input.value = v == null ? (extra && extra.fallback != null ? extra.fallback : min) : v;
    val.textContent = format(Number(input.value));
  };
  input.addEventListener('input', () => {
    if (extra && extra.onInput) extra.onInput();
    b.set(Number(input.value));
    val.textContent = format(Number(input.value));
    requestRender();
  });
  input.addEventListener('change', () => { pushHistory(); if (extra && extra.onChange) extra.onChange(); });
  // double-click the label to reset
  if (extra && extra.reset != null) {
    head.title = 'Double-click to reset';
    head.style.cursor = 'pointer';
    head.addEventListener('dblclick', () => { b.set(typeof extra.reset === 'function' ? extra.reset() : extra.reset); refresh(); commit(); });
  }
  row.append(head, input);
  parent.append(row);
  const binding = { refresh, el: row };
  bindings.add(binding);
  refresh();
  return binding;
}

export function makeToggle(parent, label, b, extra) {
  const lab = document.createElement('label');
  lab.className = 'fs-toggle';
  const input = document.createElement('input');
  input.type = 'checkbox';
  const refresh = () => {
    input.checked = !!b.get();
    if (extra && extra.disabled) { input.disabled = !!extra.disabled(); lab.classList.toggle('fs-off', input.disabled); }
  };
  input.addEventListener('change', () => {
    b.set(input.checked);
    if (extra && extra.onChange) extra.onChange(input.checked);
    commit();
  });
  const span = document.createElement('span');
  span.textContent = label;
  lab.append(input, span);
  parent.append(lab);
  const binding = { refresh, el: lab };
  bindings.add(binding);
  refresh();
  return binding;
}

/* A picture in a choice grid, fetched when its grid is opened. `loading` goes
   before `src`: a panel is rebuilt as the page opens, and for a picture the
   browser has met before, `src` starts the fetch on the spot (all 47
   decorations, 6 MB). One that failed is asked for again, 3 seconds later and
   then up to a minute apart; in a closed grid the retry waits for it to open. */
export function artThumb(src) {
  const im = document.createElement('img');
  im.loading = 'lazy'; im.decoding = 'async'; im.alt = '';
  let wait = 3000;
  im.addEventListener('error', () => {
    setTimeout(() => { if (im.isConnected) im.src = src; }, wait);
    wait = Math.min(wait * 2, 60000);
  });
  im.src = src;
  return im;
}

/* a row of pictures to pick an element's art from (ART_CHOICES): the
   built-in art, the official decorations in decor/, and for the garland
   none at all. A skull is resized as it is picked so it comes in a little
   under the height of the built-in one (0.85), whatever its shape: the
   pack's skulls carry leaves out to their edges. */
const STOCK_SKULL_RATIO = 336 / 501;
const STOCK_THUMB = {
  skull: ART + 'skull.png', dividers: ART + 'divider-taper.png', garland: ART + 'garland-thumb.webp',
};
export function makeArtPicker(parent, label, key) {
  const choices = ART_CHOICES[key];
  if (cardPaths) { cardPaths.add('el.' + key + '.src'); if (key === 'skull') cardPaths.add('el.skull.scale'); }
  makeLabel(parent, label);
  const grid = document.createElement('div');
  grid.className = 'fs-art-grid';
  const btns = choices.map((c) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'fs-art';
    btn.title = c.label;
    const thumb = c.src === NO_ART ? '' : c.src || (key.startsWith('night') ? '' : STOCK_THUMB[key === 'appGarland' ? 'garland' : key]);
    if (thumb) {
      const im = artThumb(thumb);
      if (key === 'garland' || key === 'appGarland' || key === 'colGarland') im.className = 'fs-art-crop';
      btn.append(im);
    }
    const cap = document.createElement('span');
    cap.textContent = c.label;
    btn.append(cap);
    btn.addEventListener('click', () => {
      const patch = { src: c.src };
      if (key === 'skull') patch.scale = c.ratio ? Math.round(Math.min(1.2, Math.max(0.45, 0.85 * STOCK_SKULL_RATIO / c.ratio)) * 100) / 100 : 1;
      elSet(options, key, patch);
      commit();
      syncControls();
    });
    grid.append(btn);
    return btn;
  });
  parent.append(grid);
  const refresh = () => {
    const cur = elGet(options, key).src;
    choices.forEach((c, i) => btns[i].classList.toggle('on', c.src === cur));
  };
  const binding = { refresh, el: grid };
  bindings.add(binding);
  refresh();
  return binding;
}

export function makeSelect(parent, label, choices, b, extra) {
  const row = document.createElement('div');
  row.className = 'fs-row-between';
  const name = document.createElement('span');
  name.className = 'fs-lab';
  name.textContent = label;
  const sel = document.createElement('select');
  sel.className = 'fs-select';
  sel.setAttribute('aria-label', label);
  sel.style.width = 'auto';
  sel.style.maxWidth = '62%';
  const fill = () => {
    sel.textContent = '';
    for (const [v, text] of (typeof choices === 'function' ? choices() : choices)) {
      const o = document.createElement('option');
      o.value = v; o.textContent = text;
      // a font menu shows each face in itself (where the browser's menu allows)
      if (extra && extra.styleFonts) o.style.fontFamily = fontFamily(v);
      sel.append(o);
    }
  };
  fill();
  const refresh = () => { if (extra && extra.dynamic) fill(); sel.value = String(b.get() == null ? '' : b.get()); };
  sel.addEventListener('change', () => {
    b.set(sel.value);
    if (extra && extra.onChange) extra.onChange(sel.value);
    commit();
  });
  row.append(name, sel);
  parent.append(row);
  const binding = { refresh, el: row, sel };
  bindings.add(binding);
  refresh();
  return binding;
}

export function makeText(parent, label, b, extra) {
  const input = document.createElement(extra && extra.multiline ? 'textarea' : 'input');
  if (!(extra && extra.multiline)) input.type = 'text';
  input.className = 'fs-field';
  input.placeholder = label;
  input.setAttribute('aria-label', label);
  if (extra && extra.multiline) input.rows = extra.rows || 3;
  const refresh = () => { input.value = b.get() == null ? '' : String(b.get()); };
  let timer = null;
  input.addEventListener('input', () => {
    b.set(input.value);
    if (extra && extra.onInput) extra.onInput(input.value);
    requestRender();
    clearTimeout(timer);
    timer = setTimeout(pushHistory, 500);
  });
  parent.append(input);
  const binding = { refresh, el: input };
  bindings.add(binding);
  refresh();
  return binding;
}

export function makeColor(parent, label, b, extra) {
  const row = document.createElement('div');
  row.className = 'fs-color';
  // the fallback may be a function, so a "follow the sheet" swatch shows
  // the sheet's CURRENT colour rather than the one at build time
  const fallback = () => {
    const f = extra && extra.fallback;
    return (typeof f === 'function' ? f() : f) || '#000000';
  };
  const picker = createColorPicker(label, b.get() || fallback(), (hex) => {
    b.set(hex);
    requestRender();
  }, () => pushHistory());
  const span = document.createElement('span');
  span.textContent = label;
  row.append(picker.root, span);
  if (extra && extra.clearable) {
    const x = document.createElement('button');
    x.type = 'button';
    x.className = 'fs-mini';
    x.textContent = '×';
    x.title = 'Use the default colour';
    x.setAttribute('aria-label', label + ': use the default colour');
    x.addEventListener('click', () => { b.set(''); picker.set(fallback()); commit(); });
    row.append(x);
  }
  parent.append(row);
  const refresh = () => { picker.set(String(b.get() || fallback())); };
  const binding = { refresh, el: row };
  bindings.add(binding);
  return binding;
}

export function makeButton(parent, label, fn, cls) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'fs-btn' + (cls ? ' ' + cls : '');
  btn.textContent = label;
  btn.addEventListener('click', fn);
  parent.append(btn);
  return btn;
}

export function makeRow(parent, cls) {
  const row = document.createElement('div');
  row.className = cls || 'fs-btn-row';
  parent.append(row);
  return row;
}

export function makeLabel(parent, text) {
  const s = document.createElement('span');
  s.className = 'fs-lab';
  s.textContent = text;
  parent.append(s);
  return s;
}

export function makeHint(parent, text) {
  const p = document.createElement('p');
  p.className = 'fs-hint';
  p.textContent = text;
  parent.append(p);
  return p;
}

/* a font select with the built-in faces and every uploaded one */
const fontSelects = new Set();
function fontChoices() {
  const out = FONTS.map((f) => [f[0], f[1]]);
  for (const fam of uploadedFonts.keys()) out.push(['upload:' + fam, fam + ' (uploaded)']);
  return out;
}
export function makeFont(parent, label, b) {
  const binding = makeSelect(parent, label, fontChoices, b, { dynamic: true, styleFonts: true });
  fontSelects.add(binding);
  return binding;
}
export function buildFontSelects() {
  for (const bnd of fontSelects) bnd.refresh();
}

/* a font from the upload button, or dropped on the page */
export function useFontFile(file, dataUrl) {
  toast('Font “' + addFontFile(file, dataUrl) + '” added to every font list');
  buildFontSelects();
  scheduleAutosave();
}

/* an upload button: reads the file and hands back a data URL (images are
   shrunk to a sane size first — a 12 MP phone photo is 30 MB of base64) */
export function makeUpload(parent, label, accept, onData, cls) {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = accept;
  input.hidden = true;
  const btn = makeButton(parent, label, () => input.click(), cls);
  parent.append(input);
  input.addEventListener('change', async () => {
    const f = input.files && input.files[0];
    input.value = '';
    if (!f) return;
    try {
      if (accept.startsWith('image')) onData(await readImageFile(f), f);
      else onData(await readAsDataURL(f), f);
    } catch (e) {
      note('Could not read that file.', 'err');
    }
  });
  return btn;
}

export function readAsDataURL(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(new Error('read failed'));
    r.readAsDataURL(file);
  });
}

const UPLOAD_MAX_PX = 2000;
export async function readImageFile(file) {
  const url = await readAsDataURL(file);
  if (/svg/i.test(file.type) || /gif/i.test(file.type)) return url;
  const im = new Image();
  await new Promise((res, rej) => { im.onload = res; im.onerror = rej; im.src = url; });
  const w = im.naturalWidth, h = im.naturalHeight;
  if (!w || !h) return url;
  const k = Math.min(1, UPLOAD_MAX_PX / Math.max(w, h));
  if (k === 1 && file.size < 2.5e6) return url;
  const c = document.createElement('canvas');
  c.width = Math.round(w * k); c.height = Math.round(h * k);
  c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
  const jpeg = /jpe?g/i.test(file.type);
  return c.toDataURL(jpeg ? 'image/jpeg' : 'image/png', 0.9);
}

export function syncControls() {
  for (const b of bindings) { try { b.refresh(); } catch { /* a detached control */ } }
}

/* Rebuild a panel without losing the reader's place in it: the control that
   had the focus is found again by its name (its how-manieth of that name),
   or the panel's first control takes it. */
export function keepingFocus(box, build) {
  const el = document.activeElement;
  const had = box && el && box.contains(el);
  const nameOf = (n) => n.tagName + '|' + (n.getAttribute('aria-label') || (n.closest('label') || n).textContent || '');
  const list = () => [...box.querySelectorAll('button, input:not([hidden]), select, textarea, [tabindex="0"]')];
  const name = had ? nameOf(el) : '';
  const nth = had ? list().filter((n) => nameOf(n) === name).indexOf(el) : 0;
  build();
  if (!had || box.contains(document.activeElement)) return;
  const all = list().filter((n) => n.offsetParent && !n.disabled);
  const to = all.filter((n) => nameOf(n) === name)[nth] || all[0];
  if (to) to.focus({ preventScroll: true });
}
