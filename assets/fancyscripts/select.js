/* Fancy Scripts — the selected element: picking it, dragging, resizing,
 * reordering rows and the keyboard. */

import { elGet, elSet, U, SHEET_H, SHEET, SHEET_W, PAGE_EM, clone } from './script.js';
import { set, $, selectedId, options, layouts, derived, lastScale } from './state.js';
import { toast } from './messages.js';
import { placeGrips, currentPage, resizable, requestRender, commit, undo, redo, pushHistory } from './page.js';
import { saveDesign } from './projects.js';
import { syncControls } from './controls.js';
import {
  buildElementPanel, selectableOnPage, findSticker, buildCharPanel, elementPanelBindings, newId,
} from './panels.js';
import { mountDrag, snapTo } from './drag.js';
import { clamp } from './util.js';

let dragStart = null; // model values captured when a drag begins
let layer = null; // the preview's drag layer (drag.js)

/* a second finger is on the page: the drag was the start of a pinch */
export function cancelDrag() { if (layer) layer.cancel(); }

export function setSelected(id) {
  set({ selectedId: id || '' });
  // re-ring the live preview without a rebuild
  const wrap = $('fs-sheet-wrap');
  wrap.querySelectorAll('[data-fs-selected]').forEach((n) => {
    n.style.outline = ''; n.style.outlineOffset = ''; delete n.dataset.fsSelected;
  });
  if (selectedId) {
    const node = wrap.querySelector(`[data-fs-drag="${CSS.escape(selectedId)}"]`);
    if (node) {
      node.style.outline = '2px dashed rgba(91,31,33,0.85)';
      node.style.outlineOffset = '5px';
      node.dataset.fsSelected = '1';
    }
  }
  placeGrips();
  buildElementPanel();
  updateSelectionInfo();
}

export function updateSelectionInfo() {
  const info = $('fs-sel-info');
  if (!info) return;
  if (!selectedId) { info.textContent = ''; return; }
  const p = currentPage();
  const it = selectableOnPage(p).find((x) => x.id === selectedId);
  info.textContent = it ? 'Selected: ' + it.label + (resizable(selectedId) ? '. Drag to move, drag a corner to resize, arrows to nudge.' : '. Drag to move, arrows to nudge.') : '';
}

/* A character's own settings. Reading them makes no entry: an empty one
   would be a change nobody made, an undo step of its own that costs Redo. */
const charOf = (cid) => options.chars[cid] || {};
export const charEdit = (cid) => (options.chars[cid] = options.chars[cid] || {});

/* the size field a corner grip drags, with the range its slider allows */
function sizeModel(id) {
  if (id.startsWith('el:')) {
    const key = id.slice(3);
    return { get: () => elGet(options, key).scale, set: (v) => elSet(options, key, { scale: v }), min: 0.3, max: 2.5 };
  }
  if (id.startsWith('back:')) {
    const t = options.back.texts[Number(id.slice(5))];
    return t ? { get: () => Number(t.size) || 100, set: (v) => { t.size = v; }, min: 12, max: 640 } : null;
  }
  if (id.startsWith('custom:')) {
    const st = findSticker(id);
    if (!st) return null;
    return st.type === 'image'
      ? { get: () => Number(st.w) || 24, set: (v) => { st.w = v; }, min: 2, max: 200 }
      : { get: () => Number(st.size) || 64, set: (v) => { st.size = v; }, min: 8, max: 900 };
  }
  if (id.startsWith('char:')) {
    const cid = id.slice(5);
    return { get: () => Number(charOf(cid).iconScale) || 1, set: (v) => { charEdit(cid).iconScale = v; }, min: 0.5, max: 1.8 };
  }
  return null;
}

/* ── drag wiring ── */
function elementModel(id) {
  // → {getX, getY, setX, setY, snapX (targets in %), snapY} in sheet %
  if (id.startsWith('el:')) {
    const key = id.slice(3);
    return {
      get: () => { const t = elGet(options, key); return { x: t.dx, y: t.dy }; },
      set: (x, y) => elSet(options, key, { dx: x, dy: y }),
      snapX: [0], snapY: [0], guide: false, em: true,
    };
  }
  if (id.startsWith('back:')) {
    const t = options.back.texts[Number(id.slice(5))];
    if (!t) return null;
    return { get: () => ({ x: t.x, y: t.y }), set: (x, y) => { t.x = x; t.y = y; }, snapX: [50], snapY: [50], guide: true };
  }
  if (id.startsWith('custom:')) {
    const st = findSticker(id);
    if (!st) return null;
    return { get: () => ({ x: st.x, y: st.y }), set: (x, y) => { st.x = x; st.y = y; }, snapX: [50], snapY: [50], guide: true };
  }
  if (id.startsWith('char:')) {
    // an icon nudge: the per-character iconDX (% width) / iconDY (em)
    const cid = id.slice(5);
    return {
      get: () => ({ x: Number(charOf(cid).iconDX) || 0, y: Number(charOf(cid).iconDY) || 0 }),
      set: (x, y) => { Object.assign(charEdit(cid), { iconDX: x, iconDY: y }); },
      snapX: [0], snapY: [0], guide: false, em: true,
    };
  }
  if (id.startsWith('crow:') || id.startsWith('nrow:')) {
    // a row: it moves with the pointer and is REORDERED on release
    return { get: () => ({ x: 0, y: 0 }), set: () => {}, snapX: [], snapY: [], guide: false, reorder: true };
  }
  return null;
}

/* ── reordering by drag ──
   A script-sheet row dropped somewhere else in its team takes that slot
   (the whole team is renumbered through options.chars[id].order, which
   deriveScript sorts by); a night-sheet row dropped elsewhere in its list
   rewrites options.night.order[list] as an id sequence, which nightLists
   follows above the file's own. Both work from the layout the page was
   drawn with, so the drop lands where the row was let go. */
function reorderFront(cid, d) {
  const p = currentPage();
  const layout = layouts.front;
  const page = layout.pages[p.index];
  if (!page) return;
  const ed = (em) => em * U * layout.d;
  for (const sec of page.sections) {
    const li = sec.left.findIndex((c) => c.id === cid);
    const ri = sec.right.findIndex((c) => c.id === cid);
    if (li < 0 && ri < 0) continue;
    const inLeft = li >= 0;
    const idx = inLeft ? li : ri;
    const heights = inLeft ? sec.leftHeights : sec.rightHeights;
    const top = inLeft ? sec.topPx : sec.rightTopPx;
    let y0 = top;
    for (let i = 0; i < idx; i++) y0 += ed(heights[i]);
    const cy = y0 + ed(heights[idx]) / 2 + (d.dy / 100) * SHEET_H;
    const cx = ((inLeft ? SHEET.col1IconX : SHEET.col2IconX) + d.dx) / 100 * SHEET_W;
    // the app view is one column, like the classic 'single'
    const single = options.columnLayout === 'single' || layout.style === 'app';
    const toLeft = single || cx < ((SHEET.col1IconX + SHEET.col2IconX) / 2 / 100) * SHEET_W;
    const tHeights = toLeft ? sec.leftHeights : sec.rightHeights;
    const tTop = toLeft ? sec.topPx : sec.rightTopPx;
    const tList = toLeft ? sec.left : sec.right;
    // the slot: how many rows of the target column (the moved one aside)
    // have their centre above the drop point
    let y = tTop, slot = 0;
    for (let i = 0; i < tList.length; i++) {
      const h = ed(tHeights[i]);
      if (tList[i].id !== cid && y + h / 2 < cy) slot++;
      y += h;
    }
    // team-wide order for this page's portion of the team
    const portion = sec.chars.filter((c) => c.id !== cid);
    const insertAt = toLeft ? slot : sec.left.filter((c) => c.id !== cid).length + slot;
    portion.splice(Math.min(insertAt, portion.length), 0, sec.chars.find((c) => c.id === cid));
    // renumber the whole derived list, with this portion in its new order
    const team = derived.characters.filter((c) => c.team === sec.team);
    const start = team.findIndex((c) => c.id === sec.chars[0].id);
    const before = team.slice(0, Math.max(0, start));
    const after = team.slice(Math.max(0, start) + sec.chars.length);
    const newTeam = [...before, ...portion, ...after];
    const others = derived.characters.filter((c) => c.team !== sec.team);
    const all = [...others, ...newTeam];
    // keep every other team where it was; teams are grouped anyway
    all.forEach((c, i) => { charEdit(c.id).order = (i + 1) * 10; });
    if (options.sortMode !== 'script') { options.sortMode = 'script'; syncControls(); toast('Character order set to “As in the script”'); }
    return;
  }
}

function reorderNight(list, rid, d) {
  const p = currentPage();
  const which = p.which === 'both' ? 'both' : p.which;
  const lay = layouts[which];
  if (!lay) return;
  const page = lay.pages[p.index];
  const ed = (em) => em * U * lay.d;
  for (const pc of page.columns) {
    const idx = pc.units.findIndex((u) => u.type === 'row' && u.row.id === rid && u.row.list === list);
    if (idx < 0) continue;
    // where the page drew them: the position the layout recorded (night.js
    // does, spacing and centring included), else the offset, the rows and
    // the space between
    let y = lay.listTop * U + ed(page.offsetEm || 0), y0 = 0, h0 = 0;
    const centres = [];
    pc.units.forEach((u, i) => {
      const top = u.yEm != null ? lay.listTop * U + ed(u.yEm) : y;
      const h = ed(u.hEm);
      if (i === idx) { y0 = top; h0 = h; }
      if (u.type === 'row') centres.push({ id: u.row.id, c: top + h / 2 });
      y += h + ed(page.gapEm || 0);
    });
    const cy = y0 + h0 / 2 + (d.dy / 100) * SHEET_H;
    let slot = 0;
    for (const c of centres) if (c.id !== rid && c.c < cy) slot++;
    // the full sequence of this list (every page), in its current order
    const spec = lay === layouts.both ? layouts.bothSpec : layouts[which + 'Spec'];
    const seq = [];
    spec.columns.forEach((col) => col.blocks.forEach((b) => b.rows.forEach((r) => { if (r.list === list) seq.push(r.id); })));
    // the slot counted within this page's column; pages before it carry
    // their own rows, so offset by how many of the list came earlier
    let offset = 0;
    for (let pi = 0; pi < p.index; pi++) {
      lay.pages[pi].columns.forEach((c2) => c2.units.forEach((u) => { if (u.type === 'row' && u.row.list === list) offset++; }));
    }
    const without = seq.filter((id) => id !== rid);
    without.splice(Math.min(offset + slot, without.length), 0, rid);
    options.night.order = options.night.order || { first: null, other: null };
    options.night.order[list] = without;
    return;
  }
}

export function mountPreviewDrag() {
  const wrap = $('fs-sheet-wrap');
  layer = mountDrag(wrap, {
    getScale: () => lastScale,
    onSelect: (id) => {
      const m = elementModel(id);
      dragStart = m ? { id, ...m.get(), m, was: JSON.stringify(options) } : null;
      if (id.startsWith('char:')) {
        // an icon: the Characters card follows it
        set({ charSel: id.slice(5) });
        buildCharPanel();
        const card = $('fs-chars-box') && $('fs-chars-box').closest('details');
        if (card) card.open = true;
      }
      if (selectedId !== id) setSelected(id);
    },
    onMove: (id, d) => {
      if (!dragStart || dragStart.id !== id) return null;
      const grips = $('fs-sheet-wrap').querySelector('[data-fs-grips]');
      if (grips) grips.remove(); // they come back with the render on release
      const m = dragStart.m;
      // drag.js measures down the page in % of its height; an em offset is
      // the same thing only on a 3:4 page
      const k = m.em ? PAGE_EM / 100 : 1;
      let x = dragStart.x + d.dx;
      let y = dragStart.y + d.dy * k;
      let guideX = null, guideY = null;
      const sx = snapTo(x, m.snapX, 0.7);
      const sy = snapTo(y, m.snapY, 0.7);
      if (sx != null) { x = sx; if (m.guide) guideX = sx; }
      if (sy != null) { y = sy; if (m.guide) guideY = sy; }
      m.set(x, y);
      syncElementPanel();
      return { dx: x - dragStart.x, dy: (y - dragStart.y) / k, guideX, guideY };
    },
    onCancel: () => {
      // the options exactly as they were: setting the old numbers back would
      // leave a new entry behind for something that had none
      const was = dragStart && dragStart.was;
      dragStart = null;
      if (was && was !== JSON.stringify(options)) { set({ options: JSON.parse(was) }); syncControls(); }
      requestRender();
    },
    onCommit: (id, d) => {
      const m = dragStart && dragStart.m;
      dragStart = null;
      if (m && m.reorder) {
        if (id.startsWith('crow:')) reorderFront(id.slice(5), d);
        else { const parts = id.split(':'); reorderNight(parts[1], parts.slice(2).join(':'), d); }
        setSelected('');
      }
      commit();
    },
    onResize: (id, d, done) => {
      // every resizable thing has one size field; f scales what it was at the start
      const z = sizeModel(id);
      if (!z) return null;
      if (!dragStart || dragStart.id !== id || dragStart.size0 == null) dragStart = { ...(dragStart || { id }), size0: z.get() };
      z.set(clamp(dragStart.size0 * (d.f || 1), z.min, z.max));
      syncElementPanel();
      if (done) { dragStart = null; commit(); } else requestRender();
      return { applied: true };
    },
    onBackground: () => { if (selectedId) setSelected(''); },
  });
}

function syncElementPanel() {
  for (const b of elementPanelBindings) { try { b.refresh(); } catch { /* detached */ } }
}

/* keyboard: nudge, delete, undo/redo */
let nudgeTimer = 0;
export function onKey(ev) {
  const tag = (ev.target && ev.target.tagName) || '';
  const typing = /INPUT|TEXTAREA|SELECT/.test(tag) && ev.target.type !== 'range' && ev.target.type !== 'checkbox';
  if (ev.target.closest && ev.target.closest('.fs-cp-pop') && !ev.ctrlKey && !ev.metaKey) return; // the colour picker's own keys
  if ((ev.ctrlKey || ev.metaKey) && !typing) {
    const k = String(ev.key).toLowerCase(); // Shift makes it 'Z'
    if (k === 'z' && !ev.shiftKey) { ev.preventDefault(); undo(); return; }
    if (k === 'y' || (k === 'z' && ev.shiftKey)) { ev.preventDefault(); redo(); return; }
  }
  if ((ev.ctrlKey || ev.metaKey) && ev.key === 's') { ev.preventDefault(); saveDesign(); return; }
  if ((ev.ctrlKey || ev.metaKey) && ev.key === 'd' && !typing && selectedId) {
    if (duplicateSelected()) ev.preventDefault();
    return;
  }
  if (typing || /INPUT|TEXTAREA|SELECT/.test(tag)) return;
  if (!selectedId) return;
  if (ev.key === 'Escape') { setSelected(''); return; }
  const m = elementModel(selectedId);
  if (!m || m.reorder) return;
  const step = ev.shiftKey ? 1 : 0.2;
  const cur = m.get();
  const arrow = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[ev.key];
  if (arrow) {
    ev.preventDefault();
    m.set(cur.x + arrow[0], cur.y + arrow[1]);
    syncElementPanel();
    requestRender();
    clearTimeout(nudgeTimer);
    nudgeTimer = setTimeout(pushHistory, 400);
    return;
  }
  if ((ev.key === 'Delete' || ev.key === 'Backspace') && removeSelected()) ev.preventDefault();
}

/* the selected sticker or cover word, once more just below itself */
export function duplicateSelected() {
  const id = selectedId;
  if (id.startsWith('custom:')) {
    const st = findSticker(id);
    if (!st) return false;
    const copy = { ...clone(st), id: newId(), y: Math.min(95, st.y + 6) };
    options.custom.push(copy);
    setSelected('custom:' + copy.id);
  } else {
    const idx = id.startsWith('back:') ? Number(id.slice(5)) : -1;
    const t = options.back.texts[idx];
    if (!t) return false;
    options.back.texts.splice(idx + 1, 0, { ...clone(t), y: Math.min(95, t.y + 6) });
    setSelected('back:' + (idx + 1));
  }
  commit();
  return true;
}
/* ...or taken away; an element of the page itself can only be hidden */
export function removeSelected() {
  const id = selectedId;
  if (id.startsWith('custom:')) options.custom = options.custom.filter((s) => 'custom:' + s.id !== id);
  else if (id.startsWith('back:')) options.back.texts.splice(Number(id.slice(5)), 1);
  else return false;
  setSelected('');
  commit();
  return true;
}
