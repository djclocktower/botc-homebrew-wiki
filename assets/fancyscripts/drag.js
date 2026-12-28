/* Fancy Scripts — dragging things around the preview.
 *
 * One pointer handler for every page. Anything the renderers mark with
 * data-fs-drag="<kind>:<id>" can be picked up and moved; a grip marked
 * data-fs-handle="<the same id>" resizes it instead (anywhere on the page:
 * the app draws the corner grips in an overlay, since an <img> holds no
 * children). A resize reports `f`, the pointer's distance from the
 * element's centre over its distance when the drag began, so every corner
 * grows it outward and shrinks it inward. The layer knows nothing about the
 * option model: it reports pointer deltas in SHEET units (dx in % of the
 * sheet's width, dy in % of its height, which is the same thing as em)
 * and lets the app decide what those do to which field.
 *
 * DRAGGING NEVER REBUILDS. The moving node gets a CSS `translate` while
 * the pointer is down; the model is patched live through onMove (so the
 * panel's sliders can follow) and the full re-render happens on release
 * through onCommit. A rebuild mid-drag destroys the element holding the
 * pointer capture — it moved a hair and died, in the first cut.
 *
 * onMove may return a snapped delta ({dx, dy, guideX, guideY}) — the
 * node follows the snapped value and the guides are drawn as thin lines
 * across the sheet for as long as the snap holds. Pointer events only, so
 * mouse and touch are one path. A FINGER HAS TO TAP A THING BEFORE IT CAN
 * DRAG IT: the sheet fills a phone's screen, so a drag that starts on
 * something not selected is a scroll, and moving it there left icons out of
 * place that nobody had meant to touch. The selected thing alone has
 * touch-action: none (fancyscripts.html). A second finger is a pinch:
 * it puts the drag back and starts none of its own. Browser-only.
 */

import { SHEET_W, SHEET_H } from './script.js';

const CLICK_SLOP = 3; // px of movement below which a press is a click
const TAP_SLOP = 10; // the same for a finger, which never lands quite still

export function mountDrag(root, h) {
  let drag = null;
  let tap = null; // a finger down on something not selected yet
  let guideV = null, guideH = null;

  const showGuide = (axis, pct) => {
    let g = axis === 'v' ? guideV : guideH;
    if (pct == null) {
      if (g) { g.remove(); if (axis === 'v') guideV = null; else guideH = null; }
      return;
    }
    if (!g) {
      g = document.createElement('div');
      g.dataset.fsGuide = axis;
      Object.assign(g.style, {
        position: 'absolute', pointerEvents: 'none', zIndex: '50',
        background: 'rgba(200, 40, 60, 0.85)',
      });
      root.append(g);
      if (axis === 'v') guideV = g; else guideH = g;
    }
    if (axis === 'v') Object.assign(g.style, { left: pct + '%', top: '0', width: '2px', height: '100%' });
    else Object.assign(g.style, { top: pct + '%', left: '0', height: '2px', width: '100%' });
  };

  const clearGuides = () => { showGuide('v', null); showGuide('h', null); };

  root.addEventListener('pointerdown', (ev) => {
    if (ev.button != null && ev.button !== 0) return;
    if (ev.isPrimary === false) { tap = null; cancel(); return; }
    const handle = ev.target.closest && ev.target.closest('[data-fs-handle]');
    const node = handle
      ? root.querySelector(`[data-fs-drag="${CSS.escape(handle.dataset.fsHandle)}"]`)
      : (ev.target.closest && ev.target.closest('[data-fs-drag]'));
    if (!node) {
      if (h.onBackground && root.contains(ev.target)) h.onBackground();
      return;
    }
    const id = node.dataset.fsDrag;
    if (ev.pointerType !== 'mouse' && !handle && !node.dataset.fsSelected) {
      tap = { id, node, pointerId: ev.pointerId, sx: ev.clientX, sy: ev.clientY };
      return;
    }
    if (h.onSelect) h.onSelect(id, node);
    const r = node.getBoundingClientRect();
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    drag = {
      node, id, resize: !!handle, cx, cy,
      d0: Math.max(8, Math.hypot(ev.clientX - cx, ev.clientY - cy)),
      sx: ev.clientX, sy: ev.clientY, moved: false, last: { dx: 0, dy: 0 },
      pointerId: ev.pointerId,
    };
    try { root.setPointerCapture(ev.pointerId); } catch { /* not all targets capture */ }
    ev.preventDefault();
  });

  root.addEventListener('pointermove', (ev) => {
    if (!drag || ev.pointerId !== drag.pointerId) return;
    const s = (h.getScale && h.getScale()) || 1;
    const dxPx = (ev.clientX - drag.sx) / s;
    const dyPx = (ev.clientY - drag.sy) / s;
    if (!drag.moved && Math.hypot(ev.clientX - drag.sx, ev.clientY - drag.sy) < CLICK_SLOP) return;
    drag.moved = true;
    let d = { dx: (dxPx / SHEET_W) * 100, dy: (dyPx / SHEET_H) * 100 };
    if (drag.resize) {
      d.f = Math.hypot(ev.clientX - drag.cx, ev.clientY - drag.cy) / drag.d0;
      const r = h.onResize && h.onResize(drag.id, d, false);
      if (r && r.applied) { drag.last = d; return; }
      // no model hook: scale the node visually until release
      drag.last = d;
      return;
    }
    const snapped = h.onMove ? h.onMove(drag.id, d) : null;
    if (snapped && typeof snapped === 'object') {
      if (snapped.dx != null) d.dx = snapped.dx;
      if (snapped.dy != null) d.dy = snapped.dy;
      showGuide('v', snapped.guideX != null ? snapped.guideX : null);
      showGuide('h', snapped.guideY != null ? snapped.guideY : null);
    }
    drag.last = d;
    drag.node.style.translate = `${((d.dx / 100) * SHEET_W).toFixed(2)}px ${((d.dy / 100) * SHEET_H).toFixed(2)}px`;
  });

  /* the drag never happened: the node goes back, and the app is told to put
     its model back too */
  const undo = (d) => {
    d.node.style.translate = '';
    if (h.onCancel) h.onCancel(d.id);
  };
  const cancel = () => {
    if (!drag) return;
    const d = drag;
    drag = null;
    clearGuides();
    try { root.releasePointerCapture(d.pointerId); } catch { /* already released */ }
    undo(d);
  };

  const end = (ev) => {
    if (!drag || (ev && ev.pointerId != null && ev.pointerId !== drag.pointerId)) return;
    const d = drag;
    drag = null;
    clearGuides();
    try { root.releasePointerCapture(d.pointerId); } catch { /* already released */ }
    if (!d.moved) return; // a click: selection only, nothing to commit
    if (ev && ev.type === 'pointercancel') {
      // the browser took the gesture (a touch that became a scroll): put it back
      undo(d);
      return;
    }
    if (d.resize) { if (h.onResize) h.onResize(d.id, d.last, true); return; }
    if (h.onCommit) h.onCommit(d.id, d.last);
  };
  // a finger that lifted where it landed was a tap; the browser sends
  // pointercancel instead when it took the gesture for a scroll
  root.addEventListener('pointerup', (ev) => {
    const t = tap;
    tap = null;
    if (t && ev.pointerId === t.pointerId && Math.hypot(ev.clientX - t.sx, ev.clientY - t.sy) < TAP_SLOP && h.onSelect) h.onSelect(t.id, t.node);
  });
  root.addEventListener('pointercancel', () => { tap = null; });
  root.addEventListener('pointerup', end);
  root.addEventListener('pointercancel', end);
  root.addEventListener('lostpointercapture', (ev) => { if (drag && ev.pointerId === drag.pointerId) end(ev); });

  return {
    cancel() { tap = null; cancel(); },
    dragging() { return !!drag; },
  };
}

/* the app's snap helper: pull a value to the nearest of `targets` when
   inside `tol`, and say which target caught it */
export function snapTo(value, targets, tol) {
  let best = null;
  for (const t of targets) {
    const dist = Math.abs(value - t);
    if (dist <= tol && (best === null || dist < Math.abs(value - best))) best = t;
  }
  return best;
}
