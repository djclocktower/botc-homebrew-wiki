/* Fancy Scripts — the panels built for what is picked: the Elements card, the
 * Characters card and the Back cover card. */

import {
  ELEMENT_BY_KEY, pageStyle, ELEMENTS, DECOR_STICKERS, newTextElement, elGet, elSet, ART_CHOICES, pageKey,
  STICKER_LAYERS, stickerLayer, newImageElement, TEAM_NAMES, TEAM_ORDER,
} from './script.js';
import { options, $, set, selectedId, parsed, addAsset, charFilter, charSel, derived } from './state.js';
import { toast } from './messages.js';
import { stickersFor, currentPage, commit } from './page.js';
import {
  bindings, makeRow, makeButton, makeUpload, makeLabel, makeHint, makeSlider, signed, pct, fmtDeg, makeToggle,
  makeArtPicker, makeSelect, fmtNum, syncControls, makeText, makeFont, fmtPx, fmtEm, makeColor, bindPath,
  keepingFocus,
} from './controls.js';
import { closePicker } from './colorpicker.js';
import { restackCover } from './cards.js';
import { setSelected, duplicateSelected, removeSelected, charEdit } from './select.js';

/* ── the Elements panel ───────────────────────────────────────────────
   Pick anything on the current page (or tap it on the preview) and move,
   size, turn, fade or hide it; replace a decor image with an upload; add
   free text or images anywhere. The same panel serves the back cover's
   title words, which are text stickers in all but name. */
export function selectableOnPage(p) {
  const list = [];
  if (p.kind === 'back') {
    (options.back.texts || []).forEach((t, i) => list.push({ id: 'back:' + i, label: 'Word: ' + (t.text || '…').slice(0, 16), kind: 'text' }));
    if (options.playerTable) list.push({ id: 'el:backTable', label: 'Player count table', kind: 'block', el: ELEMENT_BY_KEY.get('backTable') });
  } else {
    const style = pageStyle(options, p.kind);
    for (const e of ELEMENTS) {
      if (!e.page.split(' ').includes(p.kind)) continue;
      if (e.only && e.only !== style) continue;
      if (e.which && p.kind === 'night' && e.which !== (p.which === 'other' ? 'other' : 'first')) continue;
      if (p.kind === 'front' && p.index > 0 && ['title', 'author', 'skull', 'fll', 'flr', 'appTitle', 'appAuthor'].includes(e.key)) continue;
      list.push({ id: 'el:' + e.key, label: e.label, kind: e.kind, fixed: e.fixed, el: e });
    }
  }
  for (const st of stickersFor(p)) {
    list.push({ id: 'custom:' + st.id, label: (st.type === 'image' ? 'Image: ' : 'Text: ') + (st.type === 'image' ? (st.name || 'sticker') : (st.text || '…').slice(0, 16)), kind: st.type, sticker: st });
  }
  return list;
}

export function findSticker(id) {
  return (options.custom || []).find((s) => 'custom:' + s.id === id);
}

export let elementPanelBindings = [];
/* The panel lists what is on the page being shown, which only a render
   knows. Built before one (a load, the first visit) it was empty until the
   reader happened to change tabs, so render() builds it again. */
export function buildElementPanel() {
  closePicker();
  const box = $('fs-elements-box');
  if (box) keepingFocus(box, () => fillElementPanel(box));
}
function fillElementPanel(box) {
  for (const b of elementPanelBindings) bindings.delete(b);
  elementPanelBindings = [];
  box.textContent = '';
  const p = currentPage();
  if (!p) { set({ elementPanelStale: true }); return; }
  const list = selectableOnPage(p);

  // the picker
  const sel = document.createElement('select');
  sel.className = 'fs-select';
  sel.setAttribute('aria-label', 'Element');
  const none = document.createElement('option');
  none.value = ''; none.textContent = 'Pick an element (or tap it on the preview)…';
  sel.append(none);
  for (const it of list) {
    const o = document.createElement('option');
    o.value = it.id; o.textContent = it.label;
    sel.append(o);
  }
  sel.value = list.some((it) => it.id === selectedId) ? selectedId : '';
  sel.addEventListener('change', () => { setSelected(sel.value); });
  box.append(sel);

  const addRow = makeRow(box);
  addRow.style.marginTop = '8px';
  makeButton(addRow, '+ Text', () => addSticker('text'));
  makeUpload(addRow, '+ Upload a sticker', 'image/*', (url, file) => addSticker('image', url, file.name));
  makeButton(addRow, '+ Decoration', () => { gallery.hidden = !gallery.hidden; });
  const gallery = document.createElement('div');
  gallery.hidden = true;
  for (const g of DECOR_STICKERS) {
    makeLabel(gallery, g.group);
    const grid = document.createElement('div');
    grid.className = 'fs-art-grid';
    for (const c of g.items) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'fs-art';
      btn.title = c.label;
      const im = document.createElement('img');
      im.src = c.src; im.alt = ''; im.loading = 'lazy'; im.decoding = 'async';
      const cap = document.createElement('span');
      cap.textContent = c.label;
      btn.append(im, cap);
      btn.addEventListener('click', () => addSticker('image', c.src, c.label, true));
      grid.append(btn);
    }
    gallery.append(grid);
  }
  box.append(gallery);
  if (p.kind === 'back') {
    makeButton(addRow, '+ Title word', () => {
      options.back.texts.push(newTextElement({ text: 'Word', x: 50, y: 85, size: 160, font: 'unlovable', fill: '#bea881', strokeW: 1.5, shadowY: 2, shadowBlur: 5 }));
      setSelected('back:' + (options.back.texts.length - 1));
      commit();
    });
  }

  const it = list.find((x) => x.id === selectedId);
  if (!it) {
    if (selectedId.startsWith('char:')) {
      const c = parsed.characters.find((x) => x.id === selectedId.slice(5));
      makeHint(box, 'Icon of ' + (c ? c.name : 'a character') + '. Drag or use the arrow keys to nudge it.');
    } else if (selectedId.startsWith('crow:')) {
      makeHint(box, 'Drag to reorder the team.');
    } else if (selectedId.startsWith('nrow:')) {
      makeHint(box, 'Drag to reorder the night.');
    } else {
      makeHint(box, 'Tap anything on the page to select it.');
    }
    return;
  }
  const tools = makeRow(box);
  tools.style.margin = '10px 0 4px';
  const track = (bnd) => { elementPanelBindings.push(bnd); return bnd; };

  if (it.id.startsWith('el:')) {
    const key = it.id.slice(3);
    const t = () => elGet(options, key);
    const w = (patch) => elSet(options, key, patch);
    if (!it.fixed) {
      track(makeSlider(box, 'Horizontal', -60, 60, 0.1, signed(1, '%'), { get: () => t().dx, set: (v) => w({ dx: v }) }, { reset: 0 }));
      track(makeSlider(box, 'Vertical', -60, 60, 0.1, signed(1, '%'), { get: () => t().dy, set: (v) => w({ dy: v }) }, { reset: 0 }));
    } else if (['labels', 'dividers', 'appLabels', 'appDividers'].includes(key)) {
      track(makeSlider(box, 'Horizontal', -10, 10, 0.1, signed(1, '%'), { get: () => t().dx, set: (v) => w({ dx: v }) }, { reset: 0 }));
      track(makeSlider(box, 'Vertical', -10, 10, 0.1, signed(1, '%'), { get: () => t().dy, set: (v) => w({ dy: v }) }, { reset: 0 }));
    }
    if (key !== 'sidebar' && key !== 'appSidebar') track(makeSlider(box, 'Size', 0.3, 2.5, 0.01, pct, { get: () => t().scale, set: (v) => w({ scale: v }) }, { reset: 1 }));
    if (!it.fixed && it.kind !== 'block') track(makeSlider(box, 'Rotation', -180, 180, 1, fmtDeg, { get: () => t().rot, set: (v) => w({ rot: v }) }, { reset: 0 }));
    track(makeSlider(box, 'Opacity', 0, 1, 0.01, pct, { get: () => t().opacity, set: (v) => w({ opacity: v }) }, { reset: 1 }));
    track(makeToggle(box, 'Hidden', { get: () => t().hidden, set: (v) => w({ hidden: v }) }));
    const isTitle = key === 'title' || key === 'appTitle';
    // the app view's decor slots have no art of their own until one is added
    const emptySlot = ['appGarland', 'nightDecorFirst', 'nightDecorOther'].includes(key);
    if (ART_CHOICES[key]) track(makeArtPicker(box, 'Art', key));
    if (it.kind === 'image' || isTitle) {
      const up = makeRow(box);
      makeUpload(up, isTitle ? 'Use an image as the title' : emptySlot ? 'Add an image' : 'Replace with your own image', 'image/*',
        (url) => { w({ src: addAsset(url) }); commit(); });
      makeButton(up, isTitle ? 'Text title' : emptySlot ? 'Remove the image' : 'Built-in art', () => { w({ src: '' }); commit(); });
    }
    makeButton(tools, 'Reset this element', () => { if (options.el) delete options.el[key]; commit(); buildElementPanel(); });
  } else if (it.id.startsWith('back:')) {
    const idx = Number(it.id.slice(5));
    const get = () => options.back.texts[idx];
    textStickerControls(box, get, track);
    makeButton(tools, 'Remove word', removeSelected);
    makeButton(tools, 'Duplicate', duplicateSelected);
  } else {
    const st = it.sticker;
    const get = () => findSticker(it.id);
    const pageChoices = [[pageKey(p), 'This page only'], [p.kind, 'Every ' + (p.kind === 'front' ? 'script sheet' : p.kind === 'night' ? 'night sheet' : p.kind + ' page')], ['all', 'All pages']];
    track(makeSelect(box, 'Shown on', pageChoices, { get: () => get().page || pageKey(p), set: (v) => { get().page = v; } }));
    track(makeSelect(box, 'Layer', STICKER_LAYERS, { get: () => stickerLayer(get()), set: (v) => { get().layer = v; delete get().behind; } }));
    if (st.type === 'image') {
      track(makeSlider(box, 'Horizontal', -10, 110, 0.1, (v) => v.toFixed(1) + '%', { get: () => get().x, set: (v) => { get().x = v; } }, { reset: 50 }));
      track(makeSlider(box, 'Vertical', -10, 110, 0.1, (v) => v.toFixed(1) + '%', { get: () => get().y, set: (v) => { get().y = v; } }, { reset: 50 }));
      track(makeSlider(box, 'Width', 2, 120, 0.5, (v) => v.toFixed(1) + '%', { get: () => get().w, set: (v) => { get().w = v; } }, { reset: 24 }));
      track(makeSlider(box, 'Rotation', -180, 180, 1, fmtDeg, { get: () => get().rotate, set: (v) => { get().rotate = v; } }, { reset: 0 }));
      track(makeSlider(box, 'Opacity', 0, 1, 0.01, pct, { get: () => get().opacity, set: (v) => { get().opacity = v; } }, { reset: 1 }));
      track(makeSlider(box, 'Shadow', 0, 3, 0.05, fmtNum(2), { get: () => get().shadow, set: (v) => { get().shadow = v; } }, { reset: 0 }));
      track(makeSlider(box, 'Rounded corners', 0, 50, 1, (v) => v + '%', { get: () => get().round, set: (v) => { get().round = v; } }, { reset: 0 }));
      track(makeToggle(box, 'Lock in place (no dragging)', { get: () => get().locked, set: (v) => { get().locked = v; } }));
      track(makeToggle(box, 'Flip horizontally', { get: () => get().flip, set: (v) => { get().flip = v; } }));
      track(makeSelect(box, 'Blend', [['normal', 'Normal'], ['multiply', 'Multiply (ink on paper)']], { get: () => get().blend || 'normal', set: (v) => { get().blend = v; } }));
      const up = makeRow(box);
      makeUpload(up, 'Replace image', 'image/*', (url) => { get().src = addAsset(url); commit(); });
    } else {
      textStickerControls(box, get, track);
    }
    makeButton(tools, 'Remove', removeSelected);
    makeButton(tools, 'Duplicate', duplicateSelected);
    const al = makeRow(box);
    al.style.marginTop = '8px';
    makeButton(al, 'Centre across', () => { get().x = 50; commit(); syncControls(); });
    makeButton(al, 'Centre down', () => { get().y = 50; commit(); syncControls(); });
    const swap = (dir) => {
      // step past the stickers in other layers: swapping with one of those changes nothing on screen
      const list = options.custom;
      const i = list.indexOf(get());
      let j = i + dir;
      while (j >= 0 && j < list.length && stickerLayer(list[j]) !== stickerLayer(list[i])) j += dir;
      if (i < 0 || j < 0 || j >= list.length) return;
      [options.custom[i], options.custom[j]] = [options.custom[j], options.custom[i]];
      commit();
    };
    makeButton(al, 'Bring forward', () => swap(1));
    makeButton(al, 'Send back', () => swap(-1));
    if (st.type === 'image') {
      makeButton(al, 'Fill the page', () => { Object.assign(get(), { x: 50, y: 50, w: 100, rotate: 0 }); commit(); syncControls(); });
    }
  }
}

function textStickerControls(box, get, track) {
  track(makeText(box, 'Text (Enter for a new line)', { get: () => get().text, set: (v) => { get().text = v; } }, { multiline: true, rows: 2 }));
  track(makeFont(box, 'Font', { get: () => get().font, set: (v) => { get().font = v; } }));
  track(makeSlider(box, 'Horizontal', -10, 110, 0.1, (v) => v.toFixed(1) + '%', { get: () => get().x, set: (v) => { get().x = v; } }, { reset: 50 }));
  track(makeSlider(box, 'Vertical', -10, 110, 0.1, (v) => v.toFixed(1) + '%', { get: () => get().y, set: (v) => { get().y = v; } }, { reset: 50 }));
  track(makeSlider(box, 'Size', 12, 640, 1, fmtPx, { get: () => get().size, set: (v) => { get().size = v; } }, { reset: 120 }));
  track(makeSlider(box, 'Rotation', -180, 180, 1, fmtDeg, { get: () => get().rotate || 0, set: (v) => { get().rotate = v; } }, { reset: 0 }));
  track(makeSlider(box, 'Letter spacing', -0.1, 0.5, 0.01, fmtEm, { get: () => get().spacing || 0, set: (v) => { get().spacing = v; } }, { reset: 0 }));
  track(makeSlider(box, 'Line spacing', 0.7, 2, 0.02, fmtNum(2), { get: () => get().lineHeight || 1, set: (v) => { get().lineHeight = v; } }, { reset: 1 }));
  track(makeSlider(box, 'Opacity', 0, 1, 0.01, pct, { get: () => get().opacity == null ? 1 : get().opacity, set: (v) => { get().opacity = v; } }, { reset: 1 }));
  track(makeSelect(box, 'Anchor', [['center', 'Centre'], ['left', 'Left'], ['right', 'Right']], { get: () => get().align || 'center', set: (v) => { get().align = v; } }));
  track(makeToggle(box, 'Lock in place (no dragging)', { get: () => get().locked, set: (v) => { get().locked = v; } }));
  track(makeSelect(box, 'Blend', [['normal', 'Normal'], ['multiply', 'Multiply (ink on paper)']], { get: () => get().blend || 'normal', set: (v) => { get().blend = v; } }));
  track(makeSlider(box, 'Stroke width', 0, 8, 0.25, (v) => Number(v).toFixed(2) + 'px', { get: () => get().strokeW || 0, set: (v) => { get().strokeW = v; } }, { reset: 0 }));
  track(makeSlider(box, 'Shadow across', -25, 25, 1, fmtPx, { get: () => get().shadowX || 0, set: (v) => { get().shadowX = v; } }, { reset: 0 }));
  track(makeSlider(box, 'Shadow down', -25, 25, 1, fmtPx, { get: () => get().shadowY || 0, set: (v) => { get().shadowY = v; } }, { reset: 0 }));
  track(makeSlider(box, 'Shadow blur', 0, 50, 1, fmtPx, { get: () => get().shadowBlur || 0, set: (v) => { get().shadowBlur = v; } }, { reset: 0 }));
  track(makeToggle(box, 'Gradient fill', { get: () => get().fillGrad, set: (v) => { get().fillGrad = v; } }, { onChange: () => buildElementPanel() }));
  if (get().fillGrad) {
    track(makeSlider(box, 'Fill gradient angle', 0, 360, 5, fmtDeg, { get: () => get().gradAngle ?? 180, set: (v) => { get().gradAngle = v; } }, { reset: 180 }));
  }
  const colors = makeRow(box, 'fs-colors');
  track(makeColor(colors, 'Fill', { get: () => get().fill, set: (v) => { get().fill = v; } }));
  if (get().fillGrad) track(makeColor(colors, 'Fill 2', { get: () => get().fill2 || '#e8d9a0', set: (v) => { get().fill2 = v; } }));
  track(makeColor(colors, 'Stroke', { get: () => get().strokeColor || '#000000', set: (v) => { get().strokeColor = v; } }));
  track(makeColor(colors, 'Shadow', { get: () => get().shadowColor || '#000000', set: (v) => { get().shadowColor = v; } }));
}

export function newId() { return Math.random().toString(36).slice(2, 9); }

export function addSticker(type, url, name, builtIn) {
  const p = currentPage();
  const dark = p.kind === 'back';
  let st;
  if (type === 'image') {
    // a decoration from the pack is referenced by its path, an upload is stored
    st = newImageElement({ id: newId(), page: pageKey(p), src: builtIn ? url : addAsset(url), name: (name || 'image').slice(0, 20), x: 50, y: 50, w: 24 });
  } else {
    st = newTextElement({
      id: newId(), page: pageKey(p), text: 'Your text', x: 50, y: p.kind === 'back' ? 80 : 50, size: 64,
      font: dark ? 'unlovable' : 'goudy', fill: dark ? '#bea881' : '#2b2b2b',
      strokeW: dark ? 1.5 : 0, shadowY: dark ? 2 : 0, shadowBlur: dark ? 5 : 0, blend: dark ? 'normal' : 'multiply',
    });
  }
  options.custom.push(st);
  setSelected('custom:' + st.id);
  commit();
}

/* ── the Characters panel ─────────────────────────────────────────────── */
let charPanelBindings = [];
export function buildCharPanel() {
  closePicker();
  const box = $('fs-chars-box');
  if (box) keepingFocus(box, () => fillCharPanel(box));
}
function fillCharPanel(box) {
  for (const b of charPanelBindings) bindings.delete(b);
  charPanelBindings = [];
  box.textContent = '';
  const chars = parsed.characters;
  if (!chars.length) { makeHint(box, 'Load a script first.'); return; }
  // a long roster gets a filter box over the list
  if (chars.length > 12) {
    const filter = document.createElement('input');
    filter.type = 'search';
    filter.className = 'fs-field';
    filter.placeholder = 'Find a character…';
    filter.setAttribute('aria-label', 'Find a character');
    filter.value = charFilter;
    filter.addEventListener('input', () => {
      set({ charFilter: filter.value });
      fillCharSelect();
    });
    box.append(filter);
  }
  const sel = document.createElement('select');
  sel.className = 'fs-select';
  sel.style.marginTop = '6px';
  sel.setAttribute('aria-label', 'Character');
  const fillCharSelect = () => {
    sel.textContent = '';
    const none = document.createElement('option');
    none.value = ''; none.textContent = 'Pick a character…';
    sel.append(none);
    // no search box on a short roster, so no search either
    const q = chars.length > 12 ? charFilter.trim().toLowerCase() : '';
    for (const c of chars) {
      const ov = options.chars[c.id] || {};
      const shown = (ov.name || c.name);
      if (q && !(shown.toLowerCase().includes(q) || c.id.includes(q))) continue;
      const o = document.createElement('option');
      o.value = c.id;
      o.textContent = (ov.hidden ? '(hidden) ' : '') + shown + ' (' + TEAM_NAMES[ov.team || c.team] + ')';
      sel.append(o);
    }
    sel.value = chars.some((c) => c.id === charSel) ? charSel : '';
  };
  fillCharSelect();
  sel.addEventListener('change', () => {
    set({ charSel: sel.value });
    buildCharPanel();
    // the character's icon lights up on the sheet, where its row is
    if (charSel && currentPage().kind === 'front') setSelected('char:' + charSel);
  });
  box.append(sel);
  const c = chars.find((x) => x.id === charSel);
  const track = (bnd) => { charPanelBindings.push(bnd); return bnd; };
  const bulk = makeRow(box);
  bulk.style.marginTop = '8px';
  makeButton(bulk, 'Show all', () => { set({ charFilter: '' }); for (const k of Object.keys(options.chars)) delete options.chars[k].hidden; commit(); buildCharPanel(); });
  makeButton(bulk, 'Clear all edits', () => { options.chars = {}; commit(); buildCharPanel(); });
  if (!c) {
    makeHint(box, 'Pick a character to change it.');
    return;
  }
  const ov = () => charEdit(c.id);
  const g = (k, d) => (options.chars[c.id] && options.chars[c.id][k] != null ? options.chars[c.id][k] : d);
  track(makeToggle(box, 'Hide from every page', { get: () => g('hidden', false), set: (v) => { ov().hidden = v; } }, { onChange: () => buildCharPanel() }));
  track(makeText(box, 'Name (blank = ' + c.name + ')', { get: () => g('name', ''), set: (v) => { ov().name = v; } }));
  track(makeText(box, 'Ability (blank = the script’s)', { get: () => g('ability', ''), set: (v) => { ov().ability = v; } }, { multiline: true, rows: 3 }));
  track(makeSelect(box, 'Team', [['', 'As in the script (' + TEAM_NAMES[c.team] + ')'], ...TEAM_ORDER.map((t) => [t, TEAM_NAMES[t]])],
    { get: () => g('team', ''), set: (v) => { ov().team = v; } }, { onChange: () => buildCharPanel() }));
  const colors = makeRow(box, 'fs-colors');
  track(makeColor(colors, 'Name colour', { get: () => g('color', ''), set: (v) => { ov().color = v; } }, { clearable: true, fallback: '#0d6c97' }));
  const icon = makeRow(box);
  icon.style.marginTop = '8px';
  makeUpload(icon, 'Upload an icon', 'image/*', (url) => { ov().icon = addAsset(url); commit(); });
  makeButton(icon, 'Original icon', () => { delete ov().icon; commit(); });
  track(makeSlider(box, 'Icon size', 0.5, 1.8, 0.01, pct, { get: () => g('iconScale', 1), set: (v) => { ov().iconScale = v; } }, { reset: 1 }));
  track(makeSlider(box, 'Icon left / right', -4, 4, 0.05, signed(2, '%'), { get: () => g('iconDX', 0), set: (v) => { ov().iconDX = v; } }, { reset: 0 }));
  track(makeSlider(box, 'Icon up / down', -3, 3, 0.05, signed(2), { get: () => g('iconDY', 0), set: (v) => { ov().iconDY = v; } }, { reset: 0 }));
  // marks: another character's icon beside this one's name, with a note
  makeLabel(box, 'Marks');
  const others = chars.filter((x) => x.id !== c.id).map((x) => [x.id, (options.chars[x.id] && options.chars[x.id].name) || x.name]);
  const marks = () => (Array.isArray(ov().marks) ? ov().marks : (ov().marks = []));
  const markAt = (i) => g('marks', [])[i] || {};
  g('marks', []).forEach((m, i) => {
    track(makeSelect(box, 'Mark ' + (i + 1), others, { get: () => markAt(i).id, set: (v) => { marks()[i].id = v; } }));
    track(makeText(box, 'Note (optional)', { get: () => markAt(i).note || '', set: (v) => { marks()[i].note = v; } }));
    const r = makeRow(box);
    makeButton(r, 'Remove mark', () => { marks().splice(i, 1); commit(); buildCharPanel(); });
  });
  if (others.length) {
    const add = makeRow(box);
    makeButton(add, '+ Add a mark', () => { marks().push({ id: others[0][0], note: '' }); commit(); buildCharPanel(); });
  }
  const order = makeRow(box);
  order.style.marginTop = '8px';
  makeButton(order, 'Move up', () => moveChar(c.id, -1));
  makeButton(order, 'Move down', () => moveChar(c.id, 1));
  makeLabel(box, 'Night order (blank = the script’s)');
  track(makeText(box, 'First night position (0 = does not wake), now ' + (c.firstNight || 0), { get: () => g('firstNight', ''), set: (v) => { ov().firstNight = v; } }));
  track(makeText(box, 'First night reminder', { get: () => g('firstNightReminder', ''), set: (v) => { ov().firstNightReminder = v; } }, { multiline: true, rows: 2 }));
  track(makeText(box, 'Other nights position, now ' + (c.otherNight || 0), { get: () => g('otherNight', ''), set: (v) => { ov().otherNight = v; } }));
  track(makeText(box, 'Other nights reminder', { get: () => g('otherNightReminder', ''), set: (v) => { ov().otherNightReminder = v; } }, { multiline: true, rows: 2 }));
  makeHint(box, 'Reminders take *INFO TOKEN* for bold caps and :reminder: for a token dot, like the official text.');
}

/* move a character one step within its team (a hand-arranged order is
   kept as `order` numbers on every character, so it survives a sort) */
function moveChar(id, dir) {
  const list = derived.characters.filter((c) => c.team === (derived.characters.find((x) => x.id === id) || {}).team);
  const idx = list.findIndex((c) => c.id === id);
  if (idx < 0) return;
  const j = idx + dir;
  if (j < 0 || j >= list.length) return;
  // number everyone by their current derived order, then swap the two
  derived.characters.forEach((c, i) => { charEdit(c.id).order = (i + 1) * 10; });
  const a = options.chars[list[idx].id].order, b = options.chars[list[j].id].order;
  options.chars[list[idx].id].order = b;
  options.chars[list[j].id].order = a;
  // a hand-arranged order only shows under the script's own order
  if (options.sortMode !== 'script') { options.sortMode = 'script'; syncControls(); toast('Character order set to “As in the script”'); }
  commit();
}

/* ── the Back cover panel ─────────────────────────────────────────────── */
let backBindings = [];
export function buildBackPanel() {
  const box = $('fs-back-box');
  if (box) keepingFocus(box, () => fillBackPanel(box));
}
function fillBackPanel(box) {
  for (const b of backBindings) bindings.delete(b);
  backBindings = [];
  box.textContent = '';
  const b = options.back;
  const track = (bnd) => { backBindings.push(bnd); return bnd; };
  track(makeSelect(box, 'Background', [['pattern', 'Damask pattern'], ['plain', 'Plain colour'], ['custom', 'Your own image']],
    bindPath('back.bgMode'), { onChange: () => buildBackPanel() }));
  const colorRow = makeRow(box, 'fs-colors');
  track(makeColor(colorRow, 'Colour', bindPath('back.bgColor')));
  track(makeToggle(box, 'Gradient', bindPath('back.bgGradient'), { onChange: () => buildBackPanel() }));
  if (b.bgGradient) {
    const r = makeRow(box, 'fs-colors');
    track(makeColor(r, 'Colour 2', bindPath('back.bgColor2')));
    track(makeSlider(box, 'Gradient angle', 0, 360, 5, fmtDeg, bindPath('back.bgGradAngle'), { reset: 180 }));
  }
  if ((b.bgMode || 'pattern') === 'pattern') {
    track(makeSlider(box, 'Brightness', 0.4, 1.8, 0.02, pct, bindPath('back.brightness'), { reset: 1 }));
    track(makeSlider(box, 'Saturation', 0, 2, 0.02, pct, bindPath('back.saturation'), { reset: 1 }));
    track(makeSlider(box, 'Border shading', 0, 2, 0.02, pct, bindPath('back.shading'), { reset: 1 }));
    track(makeSlider(box, 'Pattern strength', 0, 5, 0.05, pct, bindPath('back.patStrength'), { reset: 1 }));
    track(makeSlider(box, 'Pattern size', 0.4, 3, 0.02, pct, bindPath('back.patScale'), { reset: 1 }));
    track(makeSlider(box, 'Pattern rotation', -180, 180, 1, fmtDeg, bindPath('back.patRot'), { reset: 0 }));
  }
  if (b.bgMode === 'custom') {
    const up = makeRow(box);
    makeUpload(up, 'Upload background image', 'image/*', (url) => { options.back.bgSrc = addAsset(url); commit(); });
  }
  track(makeToggle(box, 'Player count table', bindPath('playerTable'), { onChange: () => buildBackPanel() }));
  if (options.playerTable) track(makeColor(makeRow(box, 'fs-colors'), 'Table colour', bindPath('back.tableColor')));
  // the title words' look, set on every word at once (each word can still
  // be changed on its own from the Elements card)
  makeLabel(box, 'Title words');
  const words = () => options.back.texts || [];
  const all = (k, d) => ({
    get: () => (words()[0] && words()[0][k] != null ? words()[0][k] : d),
    set: (v) => { for (const t of words()) t[k] = v; },
  });
  track(makeFont(box, 'Font', all('font', 'unlovable')));
  const wc = makeRow(box, 'fs-colors');
  track(makeColor(wc, 'Colour', { get: all('fill', '#bea881').get, set: (v) => { for (const t of words()) { t.fill = v; t.fillGrad = false; } } }));
  track(makeColor(wc, 'Stroke', all('strokeColor', '#000000')));
  track(makeColor(wc, 'Shadow', all('shadowColor', '#000000')));
  track(makeSlider(box, 'Stroke width', 0, 8, 0.25, (v) => Number(v).toFixed(2) + 'px', all('strokeW', 0), { reset: 1.5 }));
  track(makeSlider(box, 'Shadow across', -25, 25, 1, fmtPx, all('shadowX', 0), { reset: 0 }));
  track(makeSlider(box, 'Shadow down', -25, 25, 1, fmtPx, all('shadowY', 0), { reset: 2 }));
  track(makeSlider(box, 'Shadow blur', 0, 50, 1, fmtPx, all('shadowBlur', 0), { reset: 4 }));
  const row = makeRow(box);
  row.style.marginTop = '10px';
  makeButton(row, 'Re-stack the title words', () => {
    restackCover();
    setSelected(options.back.texts.length ? 'back:0' : '');
    commit();
  });
}
