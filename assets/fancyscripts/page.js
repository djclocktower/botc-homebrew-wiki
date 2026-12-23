/* Fancy Scripts — the preview: undo and redo, the render loop, the page tabs,
 * the corner grips, and the zoom.
 *
 * render() rebuilds the current page from scratch (a full build is a few
 * milliseconds, cheap enough to run per input event behind one rAF).
 * Dragging is the one exception and patches the live node until release
 * (see drag.js). */

import {
  normalizeOptions, parseScript, withBootlegger, stickerOnPage, setPageRatio, deriveScript, pageStyle, pageList,
  pageKey, lookPath, DEFAULT_BACK, SHEET_W, SHEET_H, pathIn,
} from './script.js';
import {
  options, set, $, rawJson, parsed, resolveAsset, layouts, derived, pages, currentKey, selectedId,
  elementPanelStale, lastScale, getPath, setPath, backColorSeeded, zoom,
} from './state.js';
import { toast, note, showWarnings } from './messages.js';
import { scheduleAutosave, cloudDirty } from './sync.js';
import { syncControls, cardPaths } from './controls.js';
import { closePicker } from './colorpicker.js';
import { setBarTitle, showSolvedDensity, paintCoverNote } from './cards.js';
import { buildElementPanel, buildCharPanel, buildBackPanel } from './panels.js';
import { updateSelectionInfo } from './select.js';
import { paintPdfList } from './export.js';
import { layoutSheet, renderSheetPage, fitTitle } from './sheet.js';
import { layoutList, buildJinxSpec, buildNightSpec, renderListPage, fitListPage } from './night.js';
import { layoutAppSheet, layoutAppList, renderAppSheetPage, renderAppListPage } from './appview.js';
import { layoutColumnsSheet, renderColumnsSheetPage } from './columns.js';
import { renderBack, backReady } from './back.js';
import { setHiresIcons, clamp } from './util.js';

/* ── history (undo / redo) ── */
export const history = { stack: [], idx: -1, max: 80 };
let lastSnapshot = '';
function snapshot() { return JSON.stringify(options); }
export function pushHistory() {
  const s = snapshot();
  if (s === lastSnapshot) return;
  history.stack = history.stack.slice(0, history.idx + 1);
  history.stack.push(s);
  if (history.stack.length > history.max) history.stack.shift();
  history.idx = history.stack.length - 1;
  lastSnapshot = s;
  updateHistoryButtons();
  scheduleAutosave();
  if (history.stack.length > 1) { set({ hasWork: true }); cloudDirty(); } // the first step is the load itself, not an edit
}
/* a load: its first step is the design as it opened */
export function resetHistory() {
  history.stack = []; history.idx = -1; lastSnapshot = '';
  pushHistory();
}
function restoreSnapshot(s) {
  set({ options: normalizeOptions(JSON.parse(s)) });
  afterOptionsReplaced();
  lastSnapshot = snapshot(); // as the options stand now, so undo() sees nothing waiting
}
export function undo() {
  closePicker();
  pushHistory(); // an edit still waiting on its timer (typing, an arrow nudge) is a step of its own
  if (history.idx <= 0) return;
  history.idx--;
  restoreSnapshot(history.stack[history.idx]);
  updateHistoryButtons();
  scheduleAutosave();
  cloudDirty();
  toast('Undone');
}
export function redo() {
  closePicker();
  pushHistory();
  if (history.idx >= history.stack.length - 1) return;
  history.idx++;
  restoreSnapshot(history.stack[history.idx]);
  updateHistoryButtons();
  scheduleAutosave();
  cloudDirty();
  toast('Redone');
}
function updateHistoryButtons() {
  if ($('fs-undo')) $('fs-undo').disabled = history.idx <= 0;
  if ($('fs-redo')) $('fs-redo').disabled = history.idx >= history.stack.length - 1;
}

/* everything that has to happen when `options` is swapped wholesale
   (undo, a preset, a loaded design, a restored autosave) */
export function afterOptionsReplaced() {
  // the Bootlegger tick changes the roster, so an undo or a loaded design
  // has to read the script again
  reparse();
  syncControls();
  buildElementPanel();
  buildCharPanel();
  buildBackPanel();
  requestRender();
  scheduleAutosave();
}

/* a discrete change that should be undoable */
export function commit() {
  pushHistory();
  requestRender();
}

/* ── render loop (one rAF, coalescing) ── */
let renderQueued = false;
export function requestRender() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => {
    renderQueued = false;
    render();
  });
}

export function reparse() {
  if (rawJson == null) return false;
  try {
    set({ parsed: parseScript(withBootlegger(rawJson, options.bootlegger), options.proxyIcons) });
    note('');
    showWarnings(parsed.warnings);
    setBarTitle();
    return true;
  } catch (e) {
    note(e && e.message ? e.message : 'Could not parse that JSON.', 'err');
    return false;
  }
}

/* stickers for a page, and the drag id of the selection if it is one */
export function stickersFor(p) {
  return (options.custom || []).filter((st) => stickerOnPage(st, p));
}

/* layouts are recomputed per render; the ones the tabs need for page
   counts are kept from the same pass */
export function computeLayouts() {
  setPageRatio(options.pageRatio);
  set({ derived: deriveScript(parsed, options, resolveAsset) });
  set({ layouts: {} });
  const frontStyle = pageStyle(options, 'front');
  layouts.front = frontStyle === 'app' ? layoutAppSheet(derived, options, requestRender)
    : frontStyle === 'columns' ? layoutColumnsSheet(derived, options, requestRender)
    : layoutSheet(derived, options, requestRender);
  // the night sheets have a style of their own; the jinx page is classic
  const nightLayout = (spec) => (pageStyle(options, 'night') === 'app'
    ? layoutAppList(spec, options, requestRender)
    : layoutList(spec, options, requestRender));
  const counts = { front: layouts.front.pages.length };
  if (options.jinxPage.enabled) {
    layouts.jinxSpec = buildJinxSpec(derived, options);
    layouts.jinx = layoutList(layouts.jinxSpec, options, requestRender);
    counts.jinx = layouts.jinxSpec.empty ? 0 : layouts.jinx.pages.length;
    counts.jinxTitle = layouts.jinxSpec.title;
  }
  // a ticked jinx page with nothing to show has no tab, so the tick says why
  if ($('fs-jinx-empty')) $('fs-jinx-empty').hidden = !(options.jinxPage.enabled && layouts.jinxSpec && layouts.jinxSpec.empty);
  const ni = options.night;
  const both = ni.combined && ni.first && ni.other; // one page for two nights; one night ticked is one night
  if (both) {
    layouts.bothSpec = buildNightSpec(derived, options, 'both');
    layouts.both = nightLayout(layouts.bothSpec);
    // Two columns never run onto a second page, so a long night shrinks
    // until it cannot be read: each night then gets its own page instead.
    if (layouts.bothSpec.cfg.fit !== false && layouts.both.d < NIGHT_SPLIT_BELOW) counts.split = true;
    else counts.both = 1;
  }
  if (!both || counts.split) {
    if (ni.first || counts.split) {
      layouts.firstSpec = buildNightSpec(derived, options, 'first');
      layouts.first = nightLayout(layouts.firstSpec);
      counts.first = layouts.first.pages.length;
    }
    if (ni.other || counts.split) {
      layouts.otherSpec = buildNightSpec(derived, options, 'other');
      layouts.other = nightLayout(layouts.otherSpec);
      counts.other = layouts.other.pages.length;
    }
  }
  set({ pages: pageList(options, counts) });
}

const NIGHT_SPLIT_BELOW = 0.6;
export function currentPage() {
  return pages.find((p) => pageKey(p) === currentKey) || pages[0];
}

/* build one page's element. `ctx.forExport` renders without selection */
export function renderPageNode(p, ctx) {
  ctx = { requestRender, selected: ctx && ctx.forExport ? '' : selectedId, stickers: stickersFor(p), ...(ctx || {}) };
  // The preview draws the 192px twin of each wiki icon; an export, which
  // withPageNode renders offscreen and waits on, draws the originals.
  setHiresIcons(!!ctx.forExport);
  try {
    if (p.kind === 'front') {
      if (layouts.front.style === 'app') return renderAppSheetPage(derived, options, layouts.front, p.index, ctx);
      if (layouts.front.style === 'columns') return renderColumnsSheetPage(derived, options, layouts.front, p.index, ctx);
      return renderSheetPage(derived, options, layouts.front, p.index, ctx);
    }
    if (p.kind === 'jinx') return renderListPage(derived, layouts.jinxSpec, options, layouts.jinx, p.index, ctx);
    if (p.kind === 'night') {
      const lay = layouts[p.which], spec = layouts[p.which + 'Spec'];
      return lay.style === 'app'
        ? renderAppListPage(derived, spec, options, lay, p.index, ctx)
        : renderListPage(derived, spec, options, lay, p.index, ctx);
    }
    return renderBack(derived, options, requestRender, { selected: ctx.selected, stickers: ctx.stickers, forExport: ctx.forExport });
  } finally {
    setHiresIcons(false);
  }
}

/* the steps that need a page in the document: the classic title's width
   and the decor that hugs it, a long script name on a night page */
export function fitPage(node, p) {
  if (p.kind === 'front') { if (!layouts.front.style) fitTitle(node, options); }
  else if (p.kind !== 'back' && pageStyle(options, p.kind) !== 'app') fitListPage(node);
}

let lastTabsSig = '';
let backBuildToast = false;
export function render() {
  computeLayouts();
  if (!pages.some((p) => pageKey(p) === currentKey)) {
    // the page being shown went away (a night sheet unticked, a script
    // that now fits one sheet): fall back and rebuild the panel for it
    set({ currentKey: pageKey(pages[0]), selectedId: '', elementPanelStale: true });
  }
  if (elementPanelStale) { set({ elementPanelStale: false }); buildElementPanel(); }
  const sig = pages.map((p) => pageKey(p) + '=' + p.label).join('|') + '#' + currentKey +
    '#' + pageStyle(options, 'front') + pageStyle(options, 'night');
  if (sig !== lastTabsSig) { buildTabs(); lastTabsSig = sig; showCardsFor(currentPage().kind); }
  const p = currentPage();
  if (p.kind === 'back') {
    seedBackColor();
    if (!backReady(options.back) && !backBuildToast) {
      backBuildToast = true;
      toast('Building the back cover pattern…');
    } else if (backReady(options.back)) backBuildToast = false;
  }
  const wrap = $('fs-sheet-wrap');
  wrap.textContent = '';
  const node = renderPageNode(p, {});
  wrap.append(node);
  fitPage(node, p);
  showSolvedDensity(node, p);
  fitPreview();
  updateSelectionInfo();
  paintPdfList();
  paintCoverNote();
  placeGrips();
  // pictures and fonts can still change the selected element's box
  requestAnimationFrame(placeGrips);
  clearTimeout(gripTimer);
  gripTimer = setTimeout(placeGrips, 400);
}

/* ── corner grips ──
   Four handles round the selected element, in an overlay inside the
   preview (an <img> element cannot hold children). drag.js finds the
   element by the id each grip carries. Rows only reorder and the ribbon
   art has no size, so neither gets them. */
export function resizable(id) {
  return /^(el|back|custom|char):/.test(id || '') && id !== 'el:sidebar' && id !== 'el:appSidebar';
}
let gripTimer = 0;
export function placeGrips() {
  const wrap = $('fs-sheet-wrap');
  let box = wrap.querySelector('[data-fs-grips]');
  const node = resizable(selectedId) && wrap.querySelector(`[data-fs-drag="${CSS.escape(selectedId)}"]`);
  if (!node) { if (box) box.remove(); return; }
  if (!box) {
    box = document.createElement('div');
    box.dataset.fsGrips = '1';
    Object.assign(box.style, { position: 'absolute', left: '0', top: '0', width: '0', height: '0', zIndex: '60' });
    wrap.append(box);
  }
  const s = lastScale || 1;
  const w = wrap.getBoundingClientRect(), r = node.getBoundingClientRect();
  if (!r.width && !r.height) { box.remove(); return; }
  const x0 = (r.left - w.left) / s, y0 = (r.top - w.top) / s, x1 = (r.right - w.left) / s, y1 = (r.bottom - w.top) / s;
  const size = 18 / s; // the same size on screen at any zoom
  box.textContent = '';
  for (const [x, y, cur] of [[x0, y0, 'nwse'], [x1, y0, 'nesw'], [x0, y1, 'nesw'], [x1, y1, 'nwse']]) {
    const g = document.createElement('div');
    g.dataset.fsHandle = selectedId;
    Object.assign(g.style, {
      position: 'absolute', left: (x - size / 2) + 'px', top: (y - size / 2) + 'px',
      width: size + 'px', height: size + 'px', boxSizing: 'border-box',
      background: '#f3e9d2', border: (2 / s) + 'px solid #5b1f21', cursor: cur + '-resize', touchAction: 'none',
    });
    box.append(g);
  }
}

/* ── tabs ── */
function buildTabs() {
  const box = $('fs-tabs');
  const had = box.contains(document.activeElement);
  box.textContent = '';
  for (const p of pages) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'sbx-tab' + (pageKey(p) === currentKey ? ' on' : '');
    b.textContent = p.label;
    b.setAttribute('role', 'tab');
    b.setAttribute('aria-selected', pageKey(p) === currentKey ? 'true' : 'false');
    b.addEventListener('click', () => {
      set({ currentKey: pageKey(p), selectedId: '' });
      buildElementPanel();
      requestRender();
    });
    box.append(b);
  }
  if (had) { const cur = box.querySelector('.on'); if (cur) cur.focus({ preventScroll: true }); }
}

/* control cards carry data-fs-for="front|night|jinx|back|all", and a card
   that belongs to one style of its page data-fs-style="classic|app" */
let shownKind = 'front';
function showCardsFor(kind) {
  shownKind = kind;
  const style = pageStyle(options, kind);
  document.querySelectorAll('.fs-card[data-fs-for]').forEach((card) => {
    const f = card.dataset.fsFor.split(' ');
    const want = card.dataset.fsStyle;
    card.hidden = !(f.includes('all') || f.includes(kind)) || (!!want && want !== style);
  });
  refreshStyleGroups();
  // the look controls edit whichever style is showing: read them again
  syncControls();
}

/* inside a card, the controls that only mean something in some styles of a
   page sit in a group that shows only on that page, in those styles
   (`style` is one name or a list) */
const styleGroups = [];
export function styleGroup(parent, page, style) {
  const g = document.createElement('div');
  g.className = 'fs-style-group';
  parent.append(g);
  styleGroups.push({ el: g, page, styles: [].concat(style) });
  return g;
}
function refreshStyleGroups() {
  for (const g of styleGroups) g.el.hidden = shownKind !== g.page || !g.styles.includes(pageStyle(options, g.page));
}
export const ALL_STYLES = ['classic', 'app', 'columns'];

/* One set of controls for every script sheet style: a look setting (fonts,
   inks, the ribbon, the paper, spacing) is stored per style (lookPath), and
   the control edits the style the script sheet is drawn in. On the night,
   jinx and back pages it edits the classic keys those pages follow. */
export function lookStyle() { return shownKind === 'front' ? pageStyle(options, 'front') : 'classic'; }
export function bindLook(key) {
  if (cardPaths) for (const st of ALL_STYLES) cardPaths.add(lookPath(st, key));
  return { get: () => getPath(lookPath(lookStyle(), key)), set: (v) => setPath(lookPath(lookStyle(), key), v) };
}
// the fresh-design value of a look setting, for a slider's double-click reset
let freshOptions = null;
export function lookDefault(key) {
  if (!freshOptions) freshOptions = normalizeOptions({});
  return () => pathIn(freshOptions, lookPath(lookStyle(), key));
}
export const lookValue = (key) => getPath(lookPath(lookStyle(), key));

/* switching a page's style: the cards, the groups and the element list
   all change with it */
export function styleChanged() {
  set({ selectedId: '' });
  showCardsFor(currentPage() ? currentPage().kind : 'front');
  buildElementPanel();
}

/* One-time colour handoff: the first time the back cover is actually shown
   (tabbing over — or a PDF export rendering it unseen), its background
   colour is copied from the sidebar ribbon so the two sides match. Once
   only: later sidebar changes never overwrite the back colour again.
   Looking at a page is not an edit, so the undo steps take the colour with
   them rather than gaining one, which would drop whatever Redo held. */
const wantsSeed = (o) => !!o.sidebarColor && o.sidebarColor !== o.back.bgColor && o.back.bgColor === DEFAULT_BACK.bgColor;
/* the back cover as it would be shown, for building its pattern ahead */
export const seededBack = () => (!backColorSeeded && wantsSeed(options) ? { ...options.back, bgColor: options.sidebarColor } : options.back);

export function seedBackColor() {
  if (backColorSeeded) return;
  set({ backColorSeeded: true });
  if (!wantsSeed(options)) return;
  options.back.bgColor = options.sidebarColor;
  const seed = (s) => {
    const o = s ? JSON.parse(s) : null;
    if (!o || !wantsSeed(o)) return s;
    o.back.bgColor = o.sidebarColor;
    return JSON.stringify(o);
  };
  history.stack = history.stack.map(seed);
  lastSnapshot = seed(lastSnapshot);
  buildBackPanel(); // the picker has to show the colour it now holds
}

/* ── preview scale + zoom ── */
export function fitPreview() {
  const box = $('fs-preview');
  const outer = $('fs-scale-box');
  const wrap = $('fs-sheet-wrap');
  let fitScale = Math.min(1, (box.clientWidth - 12) / SHEET_W);
  // on a desktop the preview scrolls in its own pane (the builder's frame),
  // so "fit" is the whole page in that pane under the zoom bar
  const pane = $('fs-scroll');
  if (window.innerWidth > 900 && pane) {
    const maxH = Math.max(320, pane.clientHeight - (box.offsetTop - pane.offsetTop) - 52);
    fitScale = Math.min(fitScale, maxH / SHEET_H);
  } else if (pane && document.documentElement.classList.contains('fs-split')) {
    // a phone with the settings open: the whole page in the top half
    fitScale = Math.min(fitScale, Math.max(80, pane.clientHeight - 16) / SHEET_H);
  } else {
    const top = box.getBoundingClientRect().top + window.scrollY;
    fitScale = Math.min(fitScale, Math.max(80, window.innerHeight - top - 14) / SHEET_H);
  }
  const scale = zoom === 'fit' ? fitScale : clamp(Number(zoom), 0.1, 3);
  set({ lastScale: scale });
  outer.style.width = SHEET_W * scale + 'px';
  outer.style.height = SHEET_H * scale + 'px';
  wrap.style.transform = 'scale(' + scale + ')';
  const zv = $('fs-zoom-val');
  if (zv) zv.textContent = (zoom === 'fit' ? 'fit · ' : '') + Math.round(scale * 100) + '%';
}

export function setZoom(z) {
  set({ zoom: z });
  fitPreview();
}
