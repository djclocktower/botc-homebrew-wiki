/* Fancy Scripts — the page controller.
 *
 * Owns everything around the pages: loading a script (a published wiki
 * script, an uploaded/pasted JSON, a sample), the option controls, the
 * page tabs, the scaled preview with its drag layer, undo/redo, autosave,
 * design files, uploads (images, fonts, per-character icons) and the
 * PNG/JPEG/PDF export. The pages themselves are sheet.js (the script
 * sheet), night.js (night order + jinx pages) and back.js (the back
 * cover); parsing, the option model and geometry are script.js.
 *
 * State is the truth and the DOM is a view of it: every control writes
 * into `options` and asks for a render, and render() rebuilds the current
 * page from scratch (a full build is a few milliseconds — cheap enough to
 * run per input event behind one rAF). Dragging is the one exception and
 * patches the live node until release (see drag.js).
 *
 * Uploaded files live in the ASSET STORE (a Map of id → data URL) and are
 * referenced from the options as 'asset:<id>', so an undo snapshot is a
 * few KB of JSON rather than a megabyte of PNG; the design file and the
 * autosave carry the store alongside.
 *
 * The export libraries (html-to-image, jspdf — assets/fancyscripts/vendor/)
 * are lazy-loaded on the first export, so an ordinary visit costs nothing.
 */

import {
  DEFAULT_OPTIONS, DEFAULT_BACK, DEFAULT_NIGHT, DEFAULT_JINX, DEFAULT_BG, PAGE_FORMATS, SHEET, SHEET_W, SHEET_H, U,
  PAGE_EM, PAGE_SHAPES, setPageRatio,
  FONTS, PRESETS, ELEMENTS, ELEMENT_BY_KEY, EL_DEFAULT, TEAM_ORDER, TEAM_NAMES,
  parseScript, setOfficialRoster, setSaoCompare, seedBackTexts, deriveScript, normalizeOptions, deepMerge, clone,
  withBootlegger,
  pageList, pageKey, stickerOnPage, elGet, elSet, newTextElement, newImageElement, fontLabel, fontFamily,
  pageStyle, balancedTeam, lookPath, ART_CHOICES, DECOR_STICKERS, NO_ART, STICKER_LAYERS, stickerLayer,
} from './script.js';
import { layoutSheet, renderSheetPage, fitTitle, ribbonReady } from './sheet.js';
import { buildNightSpec, buildJinxSpec, layoutList, renderListPage, fitListPage, nightRibbonColor } from './night.js';
import { layoutAppSheet, renderAppSheetPage, layoutAppList, renderAppListPage } from './appview.js';
import { layoutColumnsSheet, renderColumnsSheetPage } from './columns.js';
import { renderBack, backCanvas, backReady } from './back.js';
import { setAssetResolver, ART } from './elements.js';
import { mountDrag, snapTo } from './drag.js';
import { fontsChanged, hexToRgb, rgbToHex, hslToHex, clamp, setHiresIcons, onArtTrimmed } from './util.js';
import { pixelWorkerActive } from './jobs.js';
import { designOutbox } from './pending.js';

const session = await window.BotcData.toolSession();
const writeHeaders = { 'Content-Type': 'application/json', 'X-Tool-Owner': session.owner };
const outbox = await designOutbox(session.owner).catch(() => null);

const $ = (id) => document.getElementById(id);

/* ── state ── */
let options = normalizeOptions({});
let rawJson = null;
let sourceLabel = '';
let scriptKey = '';
let parsed = { meta: { name: 'Untitled Script', author: '' }, characters: [], warnings: [] };
let derived = parsed;
let currentKey = 'front:0'; // which page the preview shows
let pages = [];
let selectedId = ''; // the selected draggable ('el:title', 'custom:x', 'back:2')
let lastScale = 1; // preview scale, for mapping drag pointer px to sheet px
let zoom = 'fit'; // 'fit' | number
let charSel = ''; // the character the Characters panel edits
let charFilter = ''; // the Characters card's search text
let dragStart = null; // model values captured when a drag begins

/* the asset store */
const assets = new Map();
let assetSeq = 1;
function addAsset(dataUrl) {
  const id = 'a' + (assetSeq++).toString(36) + Math.random().toString(36).slice(2, 6);
  assets.set(id, dataUrl);
  return 'asset:' + id;
}
function resolveAsset(ref) {
  const s = String(ref || '');
  return s.startsWith('asset:') ? (assets.get(s.slice(6)) || '') : s;
}
setAssetResolver(resolveAsset);

/* uploaded fonts: family → data URL (registered as @font-face rules in a
   <style>, which is what lets html-to-image embed them in an export —
   a FontFace object added by script is invisible to it) */
const uploadedFonts = new Map();
/* A design can come from anywhere (a file, or one saved with a published
   script and shown to every reader), and both of these end up inside CSS:
   only a plain base64 data: URL and a plain family name are let through. */
const DATA_URL = /^data:[\w.+\/-]*;base64,[A-Za-z0-9+\/=]+$/;
const isDataUrl = (v, kind) => typeof v === 'string' && DATA_URL.test(v) && (!kind || v.startsWith('data:' + kind));
function clearFonts() {
  uploadedFonts.clear();
  for (const tag of document.querySelectorAll('style[data-fs-font]')) tag.remove();
}
function registerFont(family, dataUrl) {
  if (!/^[\w \-]{1,60}$/.test(family) || !isDataUrl(dataUrl)) return;
  if (uploadedFonts.get(family) === dataUrl) return;
  for (const tag of document.querySelectorAll('style[data-fs-font]')) {
    if (tag.dataset.fsFont === family) tag.remove();
  }
  uploadedFonts.set(family, dataUrl);
  const st = document.createElement('style');
  st.dataset.fsFont = family;
  st.textContent = `@font-face { font-family: "${family.replace(/["\\]/g, '')}"; src: url("${dataUrl}"); font-display: block; }`;
  document.head.append(st);
  document.fonts.load(`16px "${family}"`).then(() => { fontsChanged(); requestRender(); }).catch(() => {});
}

/* ── what a first visit shows before a script is picked ── */
const SAMPLE_TROUBLE_BREWING = [
  { id: '_meta', name: 'Trouble Brewing', author: 'The Pandemonium Institute' },
  'washerwoman', 'librarian', 'investigator', 'chef', 'empath', 'fortuneteller',
  'undertaker', 'monk', 'ravenkeeper', 'virgin', 'slayer', 'soldier', 'mayor',
  'butler', 'drunk', 'recluse', 'saint',
  'poisoner', 'spy', 'scarletwoman', 'baron', 'imp',
];

/* ── messages ── */
function note(text, kind) {
  const box = $('fs-note');
  box.textContent = text || '';
  box.className = 'fs-note' + (kind ? ' fs-note-' + kind : '');
  box.hidden = !text;
}

function showWarnings(list) {
  const box = $('fs-warnings');
  box.textContent = '';
  box.hidden = !list.length;
  for (const w of list) {
    const p = document.createElement('p');
    p.textContent = w;
    box.append(p);
  }
}

function toast(text) {
  const t = $('fs-toast');
  if (!t) return;
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { t.hidden = true; }, 2200);
}

/* ── option paths ── */
function getPath(path) {
  return path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), options);
}
function setPath(path, value) {
  const keys = path.split('.');
  let o = options;
  for (let i = 0; i < keys.length - 1; i++) {
    if (o[keys[i]] == null || typeof o[keys[i]] !== 'object') o[keys[i]] = {};
    o = o[keys[i]];
  }
  o[keys[keys.length - 1]] = value;
}

/* ── history (undo / redo) ── */
const history = { stack: [], idx: -1, max: 80 };
let lastSnapshot = '';
function snapshot() { return JSON.stringify(options); }
function pushHistory() {
  const s = snapshot();
  if (s === lastSnapshot) return;
  history.stack = history.stack.slice(0, history.idx + 1);
  history.stack.push(s);
  if (history.stack.length > history.max) history.stack.shift();
  history.idx = history.stack.length - 1;
  lastSnapshot = s;
  updateHistoryButtons();
  scheduleAutosave();
  if (history.stack.length > 1) { hasWork = true; cloudDirty(); } // the first step is the load itself, not an edit
}
function restoreSnapshot(s) {
  options = normalizeOptions(JSON.parse(s));
  afterOptionsReplaced();
  lastSnapshot = snapshot(); // as the options stand now, so undo() sees nothing waiting
}
function undo() {
  pushHistory(); // an edit still waiting on its timer (typing, an arrow nudge) is a step of its own
  if (history.idx <= 0) return;
  history.idx--;
  restoreSnapshot(history.stack[history.idx]);
  updateHistoryButtons();
  scheduleAutosave();
  cloudDirty();
  toast('Undone');
}
function redo() {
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
function afterOptionsReplaced() {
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
function commit() {
  pushHistory();
  requestRender();
}

/* ── render loop (one rAF, coalescing) ── */
let renderQueued = false;
function requestRender() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => {
    renderQueued = false;
    render();
  });
}

function reparse() {
  if (rawJson == null) return false;
  try {
    parsed = parseScript(withBootlegger(rawJson, options.bootlegger), options.proxyIcons);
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
function stickersFor(p) {
  return (options.custom || []).filter((st) => stickerOnPage(st, p));
}

/* layouts are recomputed per render; the ones the tabs need for page
   counts are kept from the same pass */
let layouts = {};
function computeLayouts() {
  setPageRatio(options.pageRatio);
  derived = deriveScript(parsed, options, resolveAsset);
  layouts = {};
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
  pages = pageList(options, counts);
}

const NIGHT_SPLIT_BELOW = 0.6;
function currentPage() {
  return pages.find((p) => pageKey(p) === currentKey) || pages[0];
}

/* build one page's element. `ctx.forExport` renders without selection */
function renderPageNode(p, ctx) {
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
function fitPage(node, p) {
  if (p.kind === 'front') { if (!layouts.front.style) fitTitle(node, options); }
  else if (p.kind !== 'back' && pageStyle(options, p.kind) !== 'app') fitListPage(node);
}

let lastTabsSig = '';
let backBuildToast = false;
function render() {
  computeLayouts();
  if (!pages.some((p) => pageKey(p) === currentKey)) {
    // the page being shown went away (a night sheet unticked, a script
    // that now fits one sheet): fall back and rebuild the panel for it
    currentKey = pageKey(pages[0]);
    selectedId = '';
    elementPanelStale = true;
  }
  if (elementPanelStale) { elementPanelStale = false; buildElementPanel(); }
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
function resizable(id) {
  return /^(el|back|custom|char):/.test(id || '') && id !== 'el:sidebar' && id !== 'el:appSidebar';
}
let gripTimer = 0;
function placeGrips() {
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
  box.textContent = '';
  for (const p of pages) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'sbx-tab' + (pageKey(p) === currentKey ? ' on' : '');
    b.textContent = p.label;
    b.setAttribute('role', 'tab');
    b.setAttribute('aria-selected', pageKey(p) === currentKey ? 'true' : 'false');
    b.addEventListener('click', () => {
      currentKey = pageKey(p);
      selectedId = '';
      buildElementPanel();
      requestRender();
    });
    box.append(b);
  }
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
function styleGroup(parent, page, style) {
  const g = document.createElement('div');
  g.className = 'fs-style-group';
  parent.append(g);
  styleGroups.push({ el: g, page, styles: [].concat(style) });
  return g;
}
function refreshStyleGroups() {
  for (const g of styleGroups) g.el.hidden = shownKind !== g.page || !g.styles.includes(pageStyle(options, g.page));
}
const ALL_STYLES = ['classic', 'app', 'columns'];

/* One set of controls for every script sheet style: a look setting (fonts,
   inks, the ribbon, the paper, spacing) is stored per style (lookPath), and
   the control edits the style the script sheet is drawn in. On the night,
   jinx and back pages it edits the classic keys those pages follow. */
function lookStyle() { return shownKind === 'front' ? pageStyle(options, 'front') : 'classic'; }
function bindLook(key) {
  if (cardPaths) for (const st of ALL_STYLES) cardPaths.add(lookPath(st, key));
  return { get: () => getPath(lookPath(lookStyle(), key)), set: (v) => setPath(lookPath(lookStyle(), key), v) };
}
// the fresh-design value of a look setting, for a slider's double-click reset
let freshOptions = null;
function lookDefault(key) {
  if (!freshOptions) freshOptions = normalizeOptions({});
  return () => lookPath(lookStyle(), key).split('.').reduce((o, k) => (o == null ? undefined : o[k]), freshOptions);
}
const lookValue = (key) => getPath(lookPath(lookStyle(), key));

/* switching a page's style: the cards, the groups and the element list
   all change with it */
function styleChanged() {
  selectedId = '';
  showCardsFor(currentPage() ? currentPage().kind : 'front');
  buildElementPanel();
}

/* One-time colour handoff: the first time the back cover is actually shown
   (tabbing over — or a PDF export rendering it unseen), its background
   colour is copied from the sidebar ribbon so the two sides match. Once
   only: later sidebar changes never overwrite the back colour again. */
let backColorSeeded = false;
function seedBackColor() {
  if (backColorSeeded) return;
  backColorSeeded = true;
  if (options.sidebarColor && options.sidebarColor !== options.back.bgColor && options.back.bgColor === DEFAULT_BACK.bgColor) {
    options.back.bgColor = options.sidebarColor;
    buildBackPanel(); // the picker has to show the colour it now holds
  }
}

/* ── preview scale + zoom ── */
function fitPreview() {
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
  lastScale = scale;
  outer.style.width = SHEET_W * scale + 'px';
  outer.style.height = SHEET_H * scale + 'px';
  wrap.style.transform = 'scale(' + scale + ')';
  const zv = $('fs-zoom-val');
  if (zv) zv.textContent = (zoom === 'fit' ? 'fit · ' : '') + Math.round(scale * 100) + '%';
}

function setZoom(z) {
  zoom = z;
  fitPreview();
}

/* ── loading scripts ── */
function keyFor(json, slug) {
  if (slug) return 'wiki:' + slug;
  const meta = Array.isArray(json) && json.find((e) => e && e.id === '_meta');
  return 'name:' + ((meta && meta.name) || 'untitled');
}

/* ── telling projects apart ──
   An upload is keyed by its name, and two unrelated files can share one
   ("Game Night"). The same name with a different roster is a different
   project and gets a key of its own, so neither replaces the other. */
function idsOf(j) {
  return new Set((Array.isArray(j) ? j : []).map((e) => (typeof e === 'string' ? e : e && e.id))
    .filter((x) => x && String(x).toLowerCase() !== '_meta').map((x) => String(x).toLowerCase()));
}
function related(a, b) {
  const x = idsOf(a), y = idsOf(b);
  return !!x.size && [...x].filter((i) => y.has(i)).length * 2 >= x.size;
}
function projectKey(json) {
  const key = keyFor(json, '');
  const isIt = (k) => k === key || String(k || '').startsWith(key.slice(0, 96) + '#');
  const known = [];
  if (rawJson != null && isIt(scriptKey)) known.push({ key: scriptKey, script: rawJson });
  for (const d of readRecent()) if (isIt(d.key)) known.push({ key: d.key, script: d.design && d.design.script });
  const same = known.find((k) => related(json, k.script));
  if (same) return { key: same.key };
  const saved = cloud.list.find((d) => d.key === key);
  if (known.length || saved) return { key: key.slice(0, 96) + '#' + Date.now().toString(36), saved: saved ? key : '' };
  return { key };
}

/* ── the designs this browser was working on ──
   One autosave slot meant that loading another script replaced a guest's
   only copy of the last one. The project being left is kept here, a few of
   them, and offered back: after the switch, and when its script is loaded
   again. */
const RECENT_KEY = session.key('botc_fancy_recent');
const RECENT_MAX = 4;
let hasWork = false;  // the open project holds edits worth keeping
let lastLeft = null;  // the project the last switch left: { key, name }
function readRecent() {
  try {
    const a = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
    return Array.isArray(a) ? a.filter((d) => d && d.key && d.design && d.design.script) : [];
  } catch { return []; }
}
function writeRecent(list) {
  list = list.slice(0, RECENT_MAX);
  // over quota: the oldest goes first
  for (; ; list = list.slice(0, -1)) {
    try { localStorage.setItem(RECENT_KEY, JSON.stringify(list)); return list.length > 0; } catch { if (!list.length) return false; }
  }
}
function keepRecent(key, name, design) {
  // uploads can run to megabytes, and the autosave needs the room more
  if (JSON.stringify(design).length > 400000) design = { ...design, assets: {}, fonts: {} };
  return writeRecent([{ key, name, at: Date.now(), design }].concat(readRecent().filter((d) => d.key !== key)));
}
function stashCurrent() {
  if (rawJson == null || !hasWork) return;
  const design = designObject(true);
  design.resume = { key: cloudKey(), at: cloud.base };
  const name = designName();
  if (keepRecent(scriptKey, name, design)) lastLeft = { key: scriptKey, name };
}
function openRecent(key) {
  const d = readRecent().find((x) => x.key === key);
  if (!d) { toast('That design is no longer kept in this browser.'); return; }
  loadDesign(d.design);
  if (scriptKey !== d.design.key && scriptKey !== key) return;
  const r = d.design.resume;
  if (r) { cloud.open = r.key && r.key !== scriptKey.slice(0, 120) ? r.key : ''; cloud.base = r.at || ''; paintCloud(); }
  hasWork = true;
  writeRecent(readRecent().filter((x) => x.key !== key));
}

/* A message over the page with its own actions (the settings note is off
   screen on a phone). `blocking` holds the export buttons until it is
   answered. */
function alertBar(text, actions, opts) {
  const box = $('fs-alert');
  if (!box) return;
  alertBar.blocking = !!(text && opts && opts.blocking);
  box.textContent = '';
  box.hidden = !text;
  box.className = 'fs-alert' + (opts && opts.err ? ' fs-alert-err' : '');
  for (const id of EXPORT_BUTTONS) if ($(id)) $(id).disabled = alertBar.blocking || exporting;
  if (text) {
    const span = document.createElement('span');
    span.textContent = text;
    box.append(span);
    const all = (actions || []).concat(alertBar.blocking ? [] : [['Dismiss', () => {}]]);
    for (const [label, fn] of all) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'sbx-b';
      b.textContent = label;
      b.addEventListener('click', () => { alertBar(''); fn(); });
      box.append(b);
    }
  }
  fitPreview();
}

/* what a load has to tell the reader, and what it can give back */
function afterLoad(info) {
  if (alertBar.blocking && !alertBar.loading) { lastLeft = null; return; } // a question is still open
  const text = [], actions = [];
  const left = lastLeft && lastLeft.key !== scriptKey ? lastLeft : null;
  lastLeft = null;
  if (info.carried && info.carried.length) {
    const n = info.carried.length;
    text.push((n === 1 ? 'The text or sticker you added' : 'The ' + n + ' texts and stickers you added') +
      (left ? ' stayed with “' + left.name + '”.' : ' stayed with the last sheet.'));
    actions.push(['Bring ' + (n === 1 ? 'it' : 'them') + ' over', () => {
      options.custom = (options.custom || []).concat(clone(info.carried));
      commit(); buildElementPanel();
    }]);
  }
  if (parsed.unknown && parsed.unknown.length) {
    text.push('Not known characters: ' + parsed.unknown.slice(0, 6).join(', ') + (parsed.unknown.length > 6 ? '…' : '') + '.');
  }
  if (info.saved) {
    text.push('“' + designName() + '” is already in your designs. This one is kept apart.');
    actions.push(['Use the saved design', () => openCloudDesign(info.saved, false, true)]);
  } else if (info.earlier) {
    text.push('This browser kept an earlier design for this script.');
    actions.push(['Restore it', () => openRecent(scriptKey)]);
  }
  if (left) actions.push(['Back to “' + left.name + '”', () => openRecent(left.key)]);
  if (!text.length && !actions.length) { alertBar(''); return; }
  if (!text.length) text.push('Now showing “' + designName() + '”.');
  alertBar(text.join(' '), actions);
}

let booted = false;
let offerEarlier = false; // set for one load that opens a page's saved design over the reader's own
let loadEpoch = 0; // moved by every load, so an answer for a project the reader has left is dropped
function loadJson(json, label, slug, keepDesign, builderKey) {
  if (!keepDesign) cloudLeave();
  const prev = { rawJson, sourceLabel, scriptKey, bootlegger: options.bootlegger };
  const forced = /^builder:[a-z0-9_-]{1,40}$/i.test(builderKey) ||
    (!slug && keepDesign && typeof builderKey === 'string' && builderKey.startsWith(keyFor(json, '').slice(0, 96) + '#'));
  // an upload or a paste: is it the project already here, or another of the same name?
  const fresh = !forced && !slug && !keepDesign && booted ? projectKey(json) : null;
  const earlier = (!keepDesign || offerEarlier) && readRecent().some((d) => d.key === (fresh ? fresh.key : forced ? builderKey : keyFor(json, slug)));
  rawJson = json;
  sourceLabel = label || '';
  scriptKey = forced ? builderKey : fresh ? fresh.key : keyFor(json, slug);
  if (!slug && $('fs-wiki-script')) $('fs-wiki-script').value = '';
  /* The Bootlegger tick answers for the script in front of it, so a fresh
     load starts it at whether THIS file carries the Fabled already — and it
     has to be settled before the parse, which is what applies it. A design
     being restored keeps its own answer. */
  if (!keepDesign) options.bootlegger = false; // off by default, even when the file carries it
  if (!reparse()) {
    // not a script: keep what was loaded, the error note says why
    rawJson = prev.rawJson; sourceLabel = prev.sourceLabel; scriptKey = prev.scriptKey;
    options.bootlegger = prev.bootlegger;
    lastLeft = null;
    return false;
  }
  loadEpoch++;
  hasWork = !!keepDesign;
  let carried = [];
  if (!keepDesign) {
    // what was added to the last sheet by hand belongs to that project: a
    // note written for one group must not ride along onto another script
    carried = booted ? (options.custom || []) : [];
    options.custom = [];
    if (uploadedFonts.size) { clearFonts(); buildFontSelects(); }
    // a fresh script gets fresh overrides — the old title would stick otherwise
    options.titleOverride = '';
    options.authorOverride = '';
    options.chars = {};
    options.night.order = { first: null, other: null }; // ids belong to the old script
    options.back.texts = seedBackTexts(parsed.meta.name);
    backColorSeeded = false;
  }
  selectedId = '';
  charSel = '';
  charFilter = ''; // a search typed for the last roster would hide this one
  elementPanelStale = true;
  cloud.active = null;
  cloud.open = '';
  cloud.base = '';
  history.stack = []; history.idx = -1; lastSnapshot = '';
  pushHistory();
  syncControls();
  buildCharPanel();
  buildBackPanel();
  buildElementPanel();
  requestRender();
  showWikiSave();
  paintCloud();
  if (label) note('Loaded ' + label + '.', 'ok');
  offerEarlier = false;
  if (booted) afterLoad({ carried, earlier, saved: fresh && fresh.saved });
  // an upload goes to the account like any other design, without waiting for a first edit
  if (booted && fresh && !fresh.saved) cloudDirty();
  return true;
}

function loadFile(file) {
  const reader = new FileReader();
  reader.onload = () => {
    let json;
    try { json = JSON.parse(String(reader.result)); }
    catch { note('That file is not valid JSON.', 'err'); return; }
    try {
      if (json && json.app === 'fancyscripts' && json.options) { loadDesign(json); if (rawJson === json.script) cloudDirty(); }
      else loadJson(json, file.name);
    } catch (e) {
      console.error(e);
      note('That file could not be loaded.', 'err');
    }
  };
  reader.readAsText(file);
}

/* a published script (type 'script', by slug) or collection (type
   'collection', by its kebab id) — both come through /api/page-json, the
   same export their Download JSON buttons save */
/* The design saved with the wiki page that is open, if any: what the page's
   "Fancy Sheet" button opens with, and what Save design writes. */
let wikiSaved = { key: '', type: '', slug: '', canSave: false, at: '' };

let wikiLoadSeq = 0;
async function loadWikiScript(slug, keepDesign, type) {
  const t = type === 'collection' ? 'collection' : 'script';
  const seq = ++wikiLoadSeq; // a slower answer for a script picked earlier is dropped
  if (!keepDesign) cloudLeave();
  const epoch = loadEpoch;   // and so is one that arrives after a file, a paste or a design was loaded
  note('Loading ' + t + '…');
  loadWikiScript.failed = null;
  try {
    const q = '?type=' + t + '&slug=' + encodeURIComponent(slug);
    const [r, saved] = await Promise.all([
      fetch('/api/page-json' + q),
      fetch('/api/fancy-design' + q).then((x) => (x.ok ? x.json() : null)).catch(() => null),
    ]);
    if (!r.ok) throw new Error('Could not load that ' + t + ' (HTTP ' + r.status + ').');
    const json = await r.json();
    if (seq !== wikiLoadSeq || epoch !== loadEpoch) return false;
    const key = 'wiki:' + (t === 'collection' ? 'c:' : '') + slug;
    wikiSaved = { key, type: t, slug, canSave: !!(saved && saved.canSave), at: (saved && saved.design && saved.savedAt) || '' };
    // The page's saved design, unless this browser is already working on it
    // (an autosave made from that same saved version).
    const auto = readAutosave();
    const mine = keepDesign && auto && auto.key === key && (auto.serverAt || '') === wikiSaved.at;
    let fromSaved = false;
    if (saved && saved.design && !mine) { applyDesignData(saved.design); keepDesign = true; fromSaved = true; offerEarlier = booted; }
    loadJson(json, 'the ' + t + ' from this wiki', (t === 'collection' ? 'c:' : '') + slug, keepDesign);
    if (fromSaved) { buildFontSelects(); note('Opened with the design saved to this ' + t + '.', 'ok'); }
    showWikiSave();
    return fromSaved;
  } catch (e) {
    if (seq !== wikiLoadSeq || epoch !== loadEpoch) return false;
    note(e && e.message ? e.message : 'Could not load that ' + t + '.', 'err');
    if (booted) toast('Could not load that ' + t + '.');
    // the picker must not go on naming a script that is not the one shown
    if ($('fs-wiki-script') && !scriptKey.startsWith('wiki:')) $('fs-wiki-script').value = '';
    loadWikiScript.failed = { slug, type: t, message: e && e.message };
  }
  showWikiSave();
  return false;
}

function showWikiSave() {
  const box = $('fs-wiki-save');
  if (!box) return;
  const on = wikiSaved.canSave && wikiSaved.key === scriptKey;
  box.hidden = !on;
  if (!on) return;
  $('fs-wiki-save-btn').textContent = 'Save design to this ' + wikiSaved.type;
  $('fs-wiki-unsave-btn').hidden = !wikiSaved.at;
}

async function saveToWiki(remove) {
  const body = remove ? { type: wikiSaved.type, slug: wikiSaved.slug, remove: true }
    : { type: wikiSaved.type, slug: wikiSaved.slug, design: designObject(false) };
  if (!remove) {
    // everyone who opens the page's sheet gets these: read them back first
    const added = (options.custom || []).map((s) => (s.type === 'image' ? 'image: ' + (s.name || 'sticker') : '“' + String(s.text || '').slice(0, 80) + '”'));
    if (added.length && !confirm('This design is public. It includes what you added to the sheet:\n\n' + added.join('\n') + '\n\nSave it?')) return;
    const fonts = Object.keys(body.design.fonts);
    if (fonts.length && !confirm('Share these font files with everyone who opens the design?\n' + fonts.join(', '))) return;
  }
  const r = await fetch('/api/fancy-design', {
    method: 'POST', headers: writeHeaders, body: JSON.stringify(body),
  });
  const out = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(out.error || 'Could not save (HTTP ' + r.status + ').');
  wikiSaved.at = remove ? '' : out.savedAt || '';
  autosave();
  showWikiSave();
  toast(remove ? 'Saved design removed' : 'Saved. The ' + wikiSaved.type + '\'s Fancy Sheet button opens this design.');
}

/* the picker: every published script and collection on the wiki, by name */
async function fillScriptPicker(preselect) {
  const sel = $('fs-wiki-script');
  const group = (label) => {
    const g = document.createElement('optgroup');
    g.label = label;
    sel.append(g);
    return g;
  };
  try {
    const [scripts, colls] = await Promise.all([
      fetch('/scripts.json').then((r) => r.json()).catch(() => []),
      fetch('/collections.json').then((r) => r.json()).catch(() => []),
    ]);
    scripts.sort((a, b) => String(a.name || a.slug).localeCompare(String(b.name || b.slug)));
    const gs = group('Scripts');
    for (const s of scripts) {
      if (!s.slug) continue;
      const o = document.createElement('option');
      o.value = 'script:' + s.slug;
      o.textContent = (s.name || s.slug) + (s.author ? ' by ' + s.author : '');
      gs.append(o);
    }
    colls.sort((a, b) => String(a.displayName || a.id).localeCompare(String(b.displayName || b.id)));
    const gc = group('Collections');
    for (const c of colls) {
      const key = c.id || c.slug;
      if (!key) continue;
      const o = document.createElement('option');
      o.value = 'collection:' + key;
      o.textContent = (c.displayName || key) + (c.author ? ' by ' + c.author : '');
      gc.append(o);
    }
    if (preselect) sel.value = preselect;
  } catch {
    // the picker is a convenience; upload/paste still work without it
  }
}

/* ── autosave ── */
const AUTOSAVE_KEY = session.key('botc_fancy_v2');
let autosaveTimer = null;
let autosavePending = false;
function scheduleAutosave() {
  clearTimeout(autosaveTimer);
  autosavePending = true;
  autosaveTimer = setTimeout(autosave, 900);
}
// an edit made just before leaving (a reload, switching apps on a phone) is kept
const flushAutosave = () => { if (autosavePending) { clearTimeout(autosaveTimer); autosave(); } cloudPush(true); };
window.addEventListener('pagehide', flushAutosave);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushAutosave(); });
function designObject(includeScript) {
  // only the uploads this design still uses: a replaced or removed one
  // stays in memory for Undo, but is not written out again
  const fontRefs = new Set();
  const used = JSON.stringify(options, (key, value) => {
    if (/font/i.test(key) && typeof value === 'string' && value.startsWith('upload:')) {
      fontRefs.add(value.slice(7));
    }
    return value;
  });
  const o = { v: 2, app: 'fancyscripts', key: scriptKey, options,
    assets: Object.fromEntries([...assets].filter(([id]) => used.includes('asset:' + id))),
    fonts: Object.fromEntries([...uploadedFonts].filter(([family]) => includeScript || fontRefs.has(family))) };
  if (wikiSaved.key && wikiSaved.key === scriptKey) o.serverAt = wikiSaved.at;
  if (includeScript) { o.script = rawJson; o.sourceLabel = sourceLabel; }
  return o;
}
let autosaveWarned = false;
function autosave() {
  autosavePending = false;
  if (rawJson == null) return;
  const full = designObject(true);
  full.resume = { key: cloudKey(), at: cloud.base, rev: cloud.active && cloud.active.rev };
  if (cloud.active) stageSave(full);
  try {
    localStorage.setItem(AUTOSAVE_KEY, JSON.stringify(full));
  } catch {
    // over quota (uploads are big): keep the design without the files
    try {
      const slim = { ...full, assets: {}, fonts: {} };
      localStorage.setItem(AUTOSAVE_KEY, JSON.stringify(slim));
      if (!autosaveWarned) { autosaveWarned = true; toast('Uploads are too large to keep in this browser. Save a design file to keep them.'); }
    } catch { /* storage unavailable — nothing to do */ }
  }
}
function readAutosave() {
  try {
    const raw = localStorage.getItem(AUTOSAVE_KEY);
    if (!raw) return null;
    const d = JSON.parse(raw);
    return d && d.app === 'fancyscripts' ? d : null;
  } catch { return null; }
}
// Keep the version this tab actually read. A later stamp from a different
// tab is not permission to overwrite that tab's work.
const cloud = { on: false, list: [], timer: 0, chain: Promise.resolve(), full: false,
  open: '', base: '', active: null, pending: new Map(), sending: new Set(), warned: false };
function cloudKey() { return cloud.open || scriptKey.slice(0, 120); }
function cloudLeave() { stashCurrent(); cloudPush(); }
function designName() {
  return String((options.titleOverride || '').trim() || (parsed && parsed.meta && parsed.meta.name) || 'Untitled');
}
function revisionId() {
  return crypto.getRandomValues(new Uint32Array(4)).join('-');
}
function cloudDirty() {
  if (rawJson == null) return;
  const key = cloudKey();
  const slot = cloud.active ? cloud.active.slot : revisionId();
  cloud.active = { key, slot, rev: revisionId(), base: cloud.base };
  cloud.full = false;
  paintCloud();
  clearTimeout(cloud.timer);
  if (session.owner) cloud.timer = setTimeout(cloudPush, 15000);
}
function stageSave(full) {
  if (!session.owner || !cloud.active) return;
  const item = cloud.active;
  if (item.design) return;
  const entry = cloud.list.find(d => d.key === item.key);
  item.name = cloud.open && entry ? entry.name : designName();
  const { resume, ...design } = full;
  item.design = JSON.stringify(design);
  cloud.pending.set(item.slot, item);
  if (outbox) outbox.put(item).catch(() => {
    if (!cloud.warned) { cloud.warned = true; toast('Save a design file to keep your changes.'); }
  });
}
let retryTimer, retries = 0;
function retryLater() {
  if (retryTimer || retries >= 4) return;
  retryTimer = setTimeout(retryPending, 20000 * ++retries);
}
function queueSave(item, leaving) {
  if (!cloud.on || cloud.sending.has(item.rev)) return;
  cloud.sending.add(item.rev);
  cloud.chain = cloud.chain.then(async () => {
    const { key, name, slot, rev, base } = item;
    if (cloud.pending.get(slot) !== item) return;
    const body = JSON.stringify({ key, name, base }).slice(0, -1) + ',"design":' + item.design + '}';
    let r, j;
    try {
      r = await fetch('/api/my-designs', { method: 'POST', headers: writeHeaders, body,
        keepalive: leaving === true && new Blob([body]).size < 60000 });
      j = await r.json();
    } catch { retryLater(); return; }
    if (!r.ok || !j.at) {
      if (r.status >= 500 || r.status === 429) retryLater();
      if (r.status === 401 || j.accountChanged) cloud.on = false;
      if (r.status === 413) toast('This design is too large to keep on your account. It is still kept in this browser.');
      if (j.full && cloudKey() === key) { cloud.full = true; toast(j.error); }
      return;
    }
    retries = 0;
    const next = cloud.pending.get(slot);
    if (next === item) cloud.pending.delete(slot);
    else if (next) next.base = j.at;
    if (cloud.active && cloud.active.slot === slot) {
      cloud.base = j.at;
      if (cloud.active.rev === rev) cloud.active = null;
      else cloud.active.base = j.at;
      const saved = readAutosave();
      if (saved && saved.resume && saved.resume.rev === rev) {
        saved.resume = { key, at: j.at };
        try { localStorage.setItem(AUTOSAVE_KEY, JSON.stringify(saved)); } catch { /* quota */ }
      }
    }
    if (outbox) await outbox.acknowledge(item, j.at);
    cloud.list = [{ key, name: j.name || name, at: j.at }].concat(cloud.list.filter(d => d.key !== key));
    if (j.copy) {
      toast('Saved. The version from your other device is kept as "' + j.copy + '".');
      cloudList();
    }
  }).catch(() => {}).finally(() => { cloud.sending.delete(item.rev); paintCloud(); });
}
function cloudPush(leaving) {
  clearTimeout(cloud.timer);
  if (cloud.active && rawJson != null) {
    if (!cloud.active.design) autosave();
    if (cloud.active.design) queueSave(cloud.active, leaving);
  }
  return cloud.chain;
}
async function cloudList() {
  try {
    const r = await fetch('/api/my-designs');
    if (!r.ok) return null;
    const j = await r.json();
    if (String(j.owner) !== session.owner) { location.reload(); return null; }
    cloud.list = Array.isArray(j.designs) ? j.designs : [];
    paintCloud();
    return j;
  } catch { return null; }
}
/* Open one of the account's designs. `auto` is the page doing it by itself
   on load, which never replaces a design somebody has started changing. */
async function openCloudDesign(key, auto, keepRoster) {
  const before = rawJson;
  let j = null;
  try {
    const r = await fetch('/api/my-designs?key=' + encodeURIComponent(key));
    if (r.ok) j = await r.json();
  } catch { j = null; }
  if (!j || !j.design) { if (!auto) toast('Could not open that design.'); paintCloud(); return; }
  if (String(j.owner) !== session.owner || before !== rawJson) return;
  if (auto && (history.stack.length > 1 || cloud.active)) return;
  const d = j.design;
  // the page's owner has saved a design since this one was made: theirs is shown
  if (auto && wikiSaved.key === d.key && wikiSaved.at && (d.serverAt || '') !== wikiSaved.at) return;
  if (keepRoster) {
    d.script = rawJson; d.key = scriptKey; d.sourceLabel = sourceLabel;
  }
  loadDesign(d);
  cloud.base = j.at;
  cloud.open = key !== scriptKey.slice(0, 120) ? key : '';
  scheduleAutosave();
  paintCloud();
  if (auto) toast('Opened your saved design');
}
async function cloudDelete() {
  const key = $('fs-cloud-sel').value;
  const entry = cloud.list.find((d) => d.key === key);
  if (!entry || !confirm('Delete "' + entry.name + '" from your account?')) return;
  try {
    clearTimeout(cloud.timer);
    await cloud.chain;
    const r = await fetch('/api/my-designs', { method: 'POST', headers: writeHeaders, body: JSON.stringify({ remove: key }) });
    if (!r.ok) throw new Error();
  } catch { toast('Could not delete that design.'); return; }
  cloud.list = cloud.list.filter((d) => d.key !== key);
  cloud.full = false;
  if (cloudKey() === key) { cloud.active = null; cloud.base = ''; }
  for (const [slot, item] of cloud.pending) {
    if (item.key !== key) continue;
    cloud.pending.delete(slot);
    if (outbox) await outbox.acknowledge(item);
  }
  scheduleAutosave();
  paintCloud();
  toast('Deleted');
}
function paintCloud() {
  const row = $('fs-cloud');
  if (!row) return;
  row.hidden = !cloud.on || !cloud.list.length;
  const unsaved = cloud.on && !cloud.active && !cloud.base && !cloud.full && rawJson != null;
  $('fs-save-hint').textContent = cloud.full ? 'Your account is full. Delete a design to keep more.'
    : cloud.on && cloud.active ? 'Saving to your account…'
    : cloud.on && cloud.base ? 'Kept on your account.'
    : unsaved ? 'Autosaved in this browser only.' : 'Autosaved in this browser.';
  if ($('fs-cloud-save')) $('fs-cloud-save').hidden = !unsaved;
  const sel = $('fs-cloud-sel'), key = cloudKey();
  sel.textContent = '';
  sel.append(new Option('Open a design…', ''));
  // two designs of one name are told apart by when they were saved
  const twice = (name) => cloud.list.filter((d) => d.name === name).length > 1;
  const when = (at) => { const t = new Date(at); return isNaN(t) ? '' : ' (' + t.toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) + ', ' + t.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) + ')'; };
  for (const d of cloud.list) sel.append(new Option(d.name + (twice(d.name) ? when(d.at) : ''), d.key));
  sel.value = cloud.list.some((d) => d.key === key) ? key : '';
  $('fs-cloud-del').disabled = !sel.value;
}
/* Once the page is up: read the account's designs and settle which one
   should be open. `plain` is a visit with no script asked for; `hadLocal`
   says this browser had an autosave to open. */
async function cloudStart(plain, saved) {
  const initial = rawJson;
  const resume = saved && saved.resume;
  if (resume && saved.key === scriptKey) {
    cloud.open = resume.key && resume.key !== scriptKey.slice(0, 120) ? resume.key : '';
    cloud.base = resume.at || '';
  }
  if (!session.owner) return;
  const previous = outbox ? await outbox.list().catch(() => []) : [];
  for (const item of previous) {
    if (!cloud.pending.has(item.slot)) cloud.pending.set(item.slot, item);
    if (initial === rawJson && !cloud.active && resume && resume.rev === item.rev && item.key === cloudKey()) {
      cloud.active = item;
      // The outbox has the uploads even if only a slim autosave fitted.
      if (plain) { applyDesignData(JSON.parse(item.design)); buildFontSelects(); afterOptionsReplaced(); }
    }
  }
  if (initial === rawJson && !cloud.active && resume && resume.rev && saved.key === scriptKey && plain) cloudDirty();
  const j = await cloudList();
  if (!j) { retryLater(); return; }
  cloud.on = true;
  for (const item of cloud.pending.values()) queueSave(item);
  paintCloud();
  if (initial !== rawJson || cloud.active) { cloudPush(); return; }
  const key = cloudKey();
  const remote = cloud.list.find(d => d.key === key);
  if (remote && remote.at !== cloud.base) openCloudDesign(key, true, !plain);
  else if (!remote && plain && !saved && cloud.list.length) openCloudDesign(cloud.list[0].key, true);
}
async function retryPending() {
  clearTimeout(retryTimer);
  retryTimer = null;
  if (!session.owner) return;
  if (!await cloudList()) { retryLater(); return; }
  cloud.on = true;
  for (const item of cloud.pending.values()) queueSave(item);
  cloudPush();
}
window.addEventListener('online', retryPending);

/* ── design files ── */
function applyDesignData(d) {
  clearFonts();
  assets.clear();
  for (const [k, v] of Object.entries(d.assets || {})) if (isDataUrl(v, 'image/')) assets.set(k, v);
  for (const [fam, url] of Object.entries(d.fonts || {})) registerFont(fam, url);
  options = normalizeOptions(d.options || {});
}
function loadDesign(d) {
  cloudLeave(); // the design being left is kept in this browser, and goes to the account
  const before = { options, assets: [...assets], fonts: [...uploadedFonts] };
  applyDesignData(d);
  if (d.script) {
    if (!loadJson(d.script, d.sourceLabel || 'the design file', d.key && d.key.startsWith('wiki:') ? d.key.slice(5) : '', true, d.key)) {
      // its script could not be read: nothing changes, and the note says why
      options = before.options;
      clearFonts();
      for (const [family, data] of before.fonts) registerFont(family, data);
      assets.clear();
      for (const [k, v] of before.assets) assets.set(k, v);
      return;
    }
  } else {
    afterOptionsReplaced();
  }
  buildFontSelects();
  note('Design loaded.', 'ok');
}
function saveDesign() {
  const d = designObject(true);
  const blob = new Blob([JSON.stringify(d)], { type: 'application/json' });
  downloadBlob(blob, exportName('fancy.json', ''));
  toast('Design saved');
}

/* ── controls ──
   Every control is built from get/set closures so the same builders serve
   the fixed option paths and the per-element/per-character panels. Each
   registers a refresh() in `bindings`; syncControls() pushes state back
   into the inputs (after Reset, undo, loading). */
const bindings = new Set();
const pct = (v) => Math.round(v * 100) + '%';
const signed = (dp, unit) => (v) => (v > 0 ? '+' : '') + Number(v).toFixed(dp) + (unit || '');
const fmtPx = (v) => Math.round(v) + 'px';
const fmtDeg = (v) => (v > 0 ? '+' : '') + Math.round(v) + '°';
const fmtEm = (v) => Number(v).toFixed(2) + 'em';
const fmtNum = (dp) => (v) => Number(v).toFixed(dp);

let cardPaths = null; // the option paths a card binds, for its reset button
function bindPath(path) {
  if (cardPaths) cardPaths.add(path);
  return { get: () => getPath(path), set: (v) => setPath(path, v) };
}

/* a card's "back to the defaults" button: every path the card bound is
   put back to what a fresh design has, nothing else moves */
function beginCard() { cardPaths = new Set(); }
function endCard(box, label) {
  const paths = [...(cardPaths || [])];
  cardPaths = null;
  const row = makeRow(box);
  row.style.marginTop = '10px';
  makeButton(row, label || 'Reset this card', () => {
    const fresh = normalizeOptions({});
    for (const path of paths) setPath(path, clone(path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), fresh)));
    commit();
    syncControls();
    toast('Back to the defaults');
  });
}

function makeSlider(parent, label, min, max, step, format, b, extra) {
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

function makeToggle(parent, label, b, extra) {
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

/* a row of pictures to pick an element's art from (ART_CHOICES): the
   built-in art, the official decorations in decor/, and for the garland
   none at all. A skull is resized as it is picked so it comes in a little
   under the height of the built-in one (0.85), whatever its shape: the
   pack's skulls carry leaves out to their edges. */
const STOCK_SKULL_RATIO = 336 / 501;
const STOCK_THUMB = {
  skull: ART + 'skull.png', dividers: ART + 'divider-taper.png', garland: ART + 'garland-thumb.webp',
};
function makeArtPicker(parent, label, key) {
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
      const im = document.createElement('img');
      im.src = thumb; im.alt = ''; im.loading = 'lazy'; im.decoding = 'async';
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

function makeSelect(parent, label, choices, b, extra) {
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

function makeText(parent, label, b, extra) {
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

function makeColor(parent, label, b, extra) {
  const row = document.createElement('div');
  row.className = 'fs-color';
  // the fallback may be a function, so a "follow the sheet" swatch shows
  // the sheet's CURRENT colour rather than the one at build time
  const fallback = () => {
    const f = extra && extra.fallback;
    return (typeof f === 'function' ? f() : f) || '#000000';
  };
  const picker = createColorPicker(b.get() || fallback(), (hex) => {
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
    x.addEventListener('click', () => { b.set(''); picker.set(fallback()); commit(); });
    row.append(x);
  }
  parent.append(row);
  const refresh = () => { picker.set(String(b.get() || fallback())); };
  const binding = { refresh, el: row };
  bindings.add(binding);
  return binding;
}

function makeButton(parent, label, fn, cls) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'fs-btn' + (cls ? ' ' + cls : '');
  btn.textContent = label;
  btn.addEventListener('click', fn);
  parent.append(btn);
  return btn;
}

function makeRow(parent, cls) {
  const row = document.createElement('div');
  row.className = cls || 'fs-btn-row';
  parent.append(row);
  return row;
}

function makeLabel(parent, text) {
  const s = document.createElement('span');
  s.className = 'fs-lab';
  s.textContent = text;
  parent.append(s);
  return s;
}

function makeHint(parent, text) {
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
function makeFont(parent, label, b) {
  const binding = makeSelect(parent, label, fontChoices, b, { dynamic: true, styleFonts: true });
  fontSelects.add(binding);
  return binding;
}
function buildFontSelects() {
  for (const bnd of fontSelects) bnd.refresh();
}

/* an upload button: reads the file and hands back a data URL (images are
   shrunk to a sane size first — a 12 MP phone photo is 30 MB of base64) */
function makeUpload(parent, label, accept, onData, cls) {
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

function readAsDataURL(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(new Error('read failed'));
    r.readAsDataURL(file);
  });
}

const UPLOAD_MAX_PX = 2000;
async function readImageFile(file) {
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

function syncControls() {
  for (const b of bindings) { try { b.refresh(); } catch { /* a detached control */ } }
}

/* ── colour picker ──────────────────────────────────────────────────────
   Hand-rolled: a saturation/value square, a hue slider and a hex box in a
   little popover. Exists because <input type="color"> on Android Chrome is
   a grid of ~20 preset swatches with no free choice at all — the one place
   the owner actually reviews from. */
function rgbToHsv(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let h = 0;
  if (d) {
    h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h *= 60;
  }
  return { h, s: mx ? d / mx : 0, v: mx };
}
function hsvToRgb(h, s, v) {
  h = ((h % 360) + 360) % 360;
  const c = v * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = v - c;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x]
    : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return [(r + m) * 255, (g + m) * 255, (b + m) * 255];
}

const RECENT_COLORS = [];
function rememberColor(hex) {
  const i = RECENT_COLORS.indexOf(hex);
  if (i >= 0) RECENT_COLORS.splice(i, 1);
  RECENT_COLORS.unshift(hex);
  if (RECENT_COLORS.length > 10) RECENT_COLORS.pop();
}

let openPickerClose = null; // at most one popover open at a time

function createColorPicker(initial, onChange, onDone) {
  const root = document.createElement('div');
  root.className = 'fs-cp';
  const swatch = document.createElement('button');
  swatch.type = 'button';
  swatch.className = 'fs-cp-swatch';
  swatch.setAttribute('aria-label', 'Pick a colour');
  const pop = document.createElement('div');
  pop.className = 'fs-cp-pop';
  pop.hidden = true;
  const sv = document.createElement('div');
  sv.className = 'fs-cp-sv';
  const dot = document.createElement('div');
  dot.className = 'fs-cp-dot';
  sv.append(dot);
  const hue = document.createElement('input');
  hue.type = 'range';
  hue.className = 'fs-cp-hue';
  hue.min = 0; hue.max = 360; hue.step = 1;
  const row = document.createElement('div');
  row.className = 'fs-cp-row';
  const hex = document.createElement('input');
  hex.type = 'text';
  hex.className = 'fs-cp-hex';
  hex.spellcheck = false;
  hex.autocapitalize = 'off';
  const done = document.createElement('button');
  done.type = 'button';
  done.className = 'fs-cp-done';
  done.textContent = 'Done';
  row.append(hex, done);
  const recent = document.createElement('div');
  recent.className = 'fs-cp-recent';
  pop.append(sv, hue, row, recent);
  root.append(swatch, pop);

  const state = rgbToHsv(...(hexToRgb(initial) || [16, 16, 46]));

  const current = () => rgbToHex(...hsvToRgb(state.h, state.s, state.v));
  const paint = (skipHex) => {
    const c = current();
    swatch.style.background = c;
    sv.style.backgroundColor = 'hsl(' + Math.round(state.h) + ', 100%, 50%)';
    dot.style.left = (state.s * 100) + '%';
    dot.style.top = ((1 - state.v) * 100) + '%';
    hue.value = state.h;
    if (!skipHex) hex.value = c;
  };
  const paintRecent = () => {
    recent.textContent = '';
    for (const c of RECENT_COLORS) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'fs-cp-chip';
      b.style.background = c;
      b.title = c;
      b.addEventListener('click', () => {
        Object.assign(state, rgbToHsv(...hexToRgb(c)));
        emit();
      });
      recent.append(b);
    }
  };
  const emit = (skipHex) => { paint(skipHex); onChange(current()); };

  const svPick = (ev) => {
    const r = sv.getBoundingClientRect();
    state.s = Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width));
    state.v = Math.min(1, Math.max(0, 1 - (ev.clientY - r.top) / r.height));
    emit();
  };
  sv.addEventListener('pointerdown', (ev) => {
    ev.preventDefault();
    sv.setPointerCapture(ev.pointerId);
    svPick(ev);
  });
  sv.addEventListener('pointermove', (ev) => {
    if (sv.hasPointerCapture(ev.pointerId)) svPick(ev);
  });
  sv.addEventListener('pointerup', () => { if (onDone) onDone(); });
  hue.addEventListener('input', () => {
    state.h = Number(hue.value);
    emit();
  });
  hue.addEventListener('change', () => { if (onDone) onDone(); });
  hex.addEventListener('input', () => {
    const rgb = hexToRgb(hex.value);
    if (rgb) {
      Object.assign(state, rgbToHsv(...rgb));
      emit(true); // keep the half-typed text as the user wrote it
    }
  });
  hex.addEventListener('change', () => { if (onDone) onDone(); });

  const close = () => {
    pop.hidden = true;
    document.removeEventListener('pointerdown', onOutside, true);
    if (openPickerClose === close) openPickerClose = null;
    rememberColor(current());
    if (onDone) onDone();
  };
  const onOutside = (ev) => { if (!root.contains(ev.target)) close(); };
  swatch.addEventListener('click', () => {
    if (!pop.hidden) return close();
    if (openPickerClose) openPickerClose();
    openPickerClose = close;
    paint();
    paintRecent();
    pop.hidden = false;
    // keep the popover on screen for swatches near the right edge
    pop.style.left = '0';
    pop.style.right = 'auto';
    const pr = pop.getBoundingClientRect();
    if (pr.right > document.documentElement.clientWidth - 4) {
      pop.style.left = 'auto';
      pop.style.right = '0';
    }
    document.addEventListener('pointerdown', onOutside, true);
  });
  done.addEventListener('click', close);

  paint();
  return {
    root,
    set(hexValue) {
      const rgb = hexToRgb(hexValue);
      if (rgb) Object.assign(state, rgbToHsv(...rgb));
      paint();
    },
  };
}

/* while auto-fit is on, the density slider tracks the density it solved
   for — so the thumb is honest, and dragging it takes over from there */
let densityBinding = null;
let nightDensityBinding = null;
let jinxDensityBinding = null;
function showSolvedDensity(node, p) {
  const solved = Number(node.dataset.fsDensity);
  if (!solved) return;
  const show = (bnd, on) => {
    if (!bnd || !on) return;
    const input = bnd.el.querySelector('input');
    const val = bnd.el.querySelector('.fs-slider-val');
    input.value = solved;
    val.textContent = 'auto · ' + pct(solved);
  };
  if (p.kind === 'front') show(densityBinding, options.fitToContent);
  if (p.kind === 'night') show(nightDensityBinding, options.night.fit !== false);
  if (p.kind === 'jinx') show(jinxDensityBinding, options.jinxPage.fit !== false);
}

/* ── the fixed cards ─────────────────────────────────────────────────── */
/* under the script picker, where it is seen first: the Bootlegger changes
   the roster, so the script is read again (as the icon proxy toggle does) */
function buildScriptOpts() {
  const box = $('fs-script-opts');
  makeToggle(box, 'Bootlegger', bindPath('bootlegger'), {
    onChange: () => { reparse(); buildCharPanel(); requestRender(); },
  });
}

function buildPagesCard() {
  const box = $('fs-pages-box');
  const styles = [['classic', 'Printed sheet'], ['app', 'App view'], ['columns', 'Night columns']];
  makeSelect(box, 'Script sheet style', styles, bindPath('sheetStyle'), { onChange: styleChanged });
  makeSelect(box, 'Night sheet style', [['ribbon', 'Ribbon'], ['classic', 'Printed sheet'], ['app', 'App view']],
    bindPath('night.style'), { onChange: styleChanged });
  // each tick decides whether its night is printed; sharing a page is only
  // a layout, offered while both are
  makeToggle(box, 'First Night sheet', bindPath('night.first'), { onChange: () => syncControls() });
  makeToggle(box, 'Other Nights sheet', bindPath('night.other'), { onChange: () => syncControls() });
  makeToggle(box, 'Both nights on one page (two columns)', bindPath('night.combined'), {
    disabled: () => !(options.night.first && options.night.other),
  });
  makeToggle(box, 'Jinxes & bootlegger rules page', bindPath('jinxPage.enabled'));
  const jinxEmpty = makeHint(box, 'This script has no jinxes or Bootlegger rules.');
  jinxEmpty.id = 'fs-jinx-empty';
  jinxEmpty.hidden = true;
  makeSelect(box, 'Page shape', PAGE_SHAPES.map(([, label], i) => [String(i), label]), {
    get: () => {
      const r = Number(options.pageRatio) || SHEET.ratio;
      let best = 0;
      PAGE_SHAPES.forEach(([v], i) => { if (Math.abs(v - r) < Math.abs(PAGE_SHAPES[best][0] - r)) best = i; });
      return String(best);
    },
    set: (v) => {
      const shape = PAGE_SHAPES[Number(v)];
      options.pageRatio = shape[0];
      // a shape that is a paper size fills that paper in the PDF
      if (shape[2]) { options.exportOpts.pageSize = shape[2]; syncControls(); }
    },
  });
  makeToggle(box, 'Back cover', { get: () => options.exportOpts.pages.back, set: (v) => { options.exportOpts.pages.back = v; options.includeBackCover = v; } });

  makeLabel(box, 'Look');
  const row = makeRow(box, 'fs-row-between');
  const sel = document.createElement('select');
  sel.className = 'fs-select';
  for (const p of PRESETS) {
    const o = document.createElement('option');
    o.value = p.key; o.textContent = p.name;
    sel.append(o);
  }
  row.append(sel);
  makeButton(row, 'Apply', () => applyPreset(sel.value));
  makeButton(row, 'Shuffle', shuffleColors);

  makeLabel(box, 'Design');
  const r2 = makeRow(box);
  makeButton(r2, 'Save design file', saveDesign);
  makeUpload(r2, 'Load design file', '.json,application/json', (_, file) => loadFile(file));
  makeButton(r2, 'Reset everything', () => {
    if (!confirm('Reset every setting for this script?')) return;
    options = normalizeOptions({});
    options.back.texts = seedBackTexts(parsed.meta.name);
    backColorSeeded = false;
    commit();
    afterOptionsReplaced();
    buildFontSelects();
  });
  const wrap = document.createElement('div');
  wrap.id = 'fs-cloud';
  wrap.hidden = true;
  box.append(wrap);
  makeLabel(wrap, 'My designs');
  const mine = makeRow(wrap);
  mine.style.flexWrap = 'nowrap';
  const pick = document.createElement('select');
  pick.className = 'fs-select';
  pick.id = 'fs-cloud-sel';
  pick.style.flex = '1';
  pick.style.minWidth = '0';
  pick.setAttribute('aria-label', 'My designs');
  pick.addEventListener('change', () => { if (pick.value) openCloudDesign(pick.value, false); });
  mine.append(pick);
  makeButton(mine, 'Delete', cloudDelete).id = 'fs-cloud-del';
  makeHint(box, 'Autosaved in this browser.').id = 'fs-save-hint';
  const keep = makeButton(makeRow(box), 'Save to my designs', () => { cloudDirty(); cloudPush(); });
  keep.id = 'fs-cloud-save';
  keep.hidden = true;
  paintCloud();
}

/* a random colour family: one hue for the ribbon, title and back cover,
   with the good/evil inks nudged to sit well beside it */
function shuffleColors() {
  const h = Math.floor(Math.random() * 360);
  const s2 = 0.45 + Math.random() * 0.35;
  options.sidebarColor = hslToHex(h, s2, 0.13 + Math.random() * 0.12);
  options.titleColor = hslToHex(h, Math.min(0.8, s2 + 0.1), 0.1 + Math.random() * 0.08);
  options.titleStyle = 'emboss';
  options.back.bgColor = hslToHex((h + (Math.random() < 0.5 ? 0 : 180)) % 360, s2, 0.22 + Math.random() * 0.12);
  backColorSeeded = true;
  commit();
  afterOptionsReplaced();
  toast('New colours. Undo to go back');
}

function applyPreset(key) {
  const p = PRESETS.find((x) => x.key === key);
  if (!p) return;
  options = normalizeOptions(deepMerge(options, p.patch));
  if (p.patch.back && p.patch.back.bgColor) backColorSeeded = true;
  commit();
  afterOptionsReplaced();
  toast(p.name + ' applied');
}

function buildTitleCard() {
  const box = $('fs-title-box');
  beginCard();
  const title = bindPath('titleOverride');
  makeText(box, 'Title (blank = the script’s own)', {
    get: title.get,
    set: (v) => { const was = coverTitle(); title.set(v); followCoverTitle(was); },
  });
  // shown while the back cover carries other words than the title
  const cn = makeHint(box, '');
  cn.id = 'fs-cover-note';
  cn.hidden = true;
  cn.append(document.createTextNode(''), ' ');
  const cb = document.createElement('button');
  cb.type = 'button';
  cb.className = 'fs-linkish';
  cb.textContent = 'Update it';
  cb.addEventListener('click', () => { restackCover(); commit(); });
  cn.append(cb);
  bindings.add({ refresh: paintCoverNote, el: cn });
  makeText(box, 'Author (blank = the script’s own)', bindPath('authorOverride'));
  makeText(box, 'Credit prefix (“by ”)', bindPath('authorPrefix'));
  makeToggle(box, 'Show the title band (title, author, skull, flourishes)', bindPath('showHeader'));
  makeToggle(box, 'Use the script’s logo image as the title', bindPath('useLogo'));
  makeToggle(box, 'Author credit under the title', bindPath('showAuthor'));
  makeToggle(box, 'Skull', bindLook('showSkull'));
  makeToggle(box, 'Flourishes', bindLook('showFlourishes'));
  makeArtPicker(box, 'Skull art', 'skull');
  makeColor(makeRow(box, 'fs-colors'), 'Title colour', bindLook('titleColor'));
  makeFont(box, 'Title font', bindLook('fontTitle'));
  const tc = styleGroup(box, 'front', 'classic');
  makeToggle(tc, 'Slide the skull and flourishes in to meet a short title', bindPath('hugDecor'));
  makeToggle(tc, 'Move the title and skull to the left', bindPath('titleLeft'));
  // a top corner: any character with its ability, and the Bootlegger rules
  makeSelect(box, 'Character at the top', () => [['', 'None'],
    ...(derived ? derived.characters : []).map((c) => [c.id, c.name])], bindPath('topChar'), { dynamic: true });
  makeSelect(box, 'Its corner', [['right', 'Top right'], ['left', 'Top left']], bindPath('topCharSide'));
  if (cardPaths) cardPaths.add('el.topChar');
  makeSlider(box, 'Character size', 0.5, 2, 0.05, pct,
    { get: () => elGet(options, 'topChar').scale, set: (v) => elSet(options, 'topChar', { scale: v }) }, { reset: 1 });
  makeToggle(box, 'Bootlegger rules in the top right', bindPath('bootRulesTop'));
  makeSelect(box, 'Icon beside the rules', [['bootlegger', 'Bootlegger'], ['djinn', 'Djinn'], ['none', 'No icon']],
    bindPath('bootRulesIcon'));
  if (cardPaths) cardPaths.add('el.bootRules');
  makeSlider(box, 'Rules size', 0.5, 2, 0.05, pct,
    { get: () => elGet(options, 'bootRules').scale, set: (v) => elSet(options, 'bootRules', { scale: v }) }, { reset: 1 });
  makeFont(box, 'Rules font', bindPath('bootRulesFont'));
  makeColor(makeRow(box, 'fs-colors'), 'Rules colour', bindPath('bootRulesColor'));
  makeArtPicker(tc, 'Section dividers', 'dividers');
  makeArtPicker(tc, 'Garland at the foot', 'garland');
  makeSelect(tc, 'Title style', [['classic', 'Classic (indigo emboss)'], ['emboss', 'Emboss from the title colour'],
    ['gradient', 'Two-colour gradient'], ['flat', 'Flat colour']], bindPath('titleStyle'));
  const colors = makeRow(tc, 'fs-colors');
  makeColor(colors, 'Gradient 2nd', bindPath('titleColor2'));
  makeColor(colors, 'Bronze offset', bindPath('titleShadowColor'));
  makeSlider(tc, 'Offset shadow strength', 0, 3, 0.05, fmtNum(2), bindPath('titleShadow'), { reset: 1 });
  makeArtPicker(styleGroup(box, 'front', 'app'), 'Garland at the foot', 'appGarland');
  makeArtPicker(styleGroup(box, 'front', 'columns'), 'Garland at the foot', 'colGarland');
  makeText(box, 'Footnote text (blank = “*Not the first night”)', bindPath('footnoteText'));
  endCard(box);
}

function buildLayoutCard() {
  const box = $('fs-layout-box');
  beginCard();
  makeSelect(box, 'Character order', [['script', 'As in the script'], ['official', 'Official style'],
    ['sao', 'Steven Approved Order'], ['alpha', 'Alphabetical']], bindPath('sortMode'));
  makeSelect(styleGroup(box, 'front', 'classic'), 'Columns', [['even', 'Two, even (official)'], ['shared', 'Two, classic (col 2 under the title)'], ['single', 'One wide column']],
    bindPath('columnLayout'));
  makeSelect(styleGroup(box, 'front', 'classic'), 'Split each team', [['count', 'Half and half'], ['balance', 'Balance by text length']],
    bindPath('columnSplit'));
  const appG = styleGroup(box, 'front', 'app');
  makeSlider(appG, 'Move the ability toward the icons', -10, 6, 0.1, signed(1, '%'), bindPath('app.textShift'), { reset: 0 });
  makeToggle(appG, 'Coloured bar beside the ability', bindPath('app.showBars'));
  makeSlider(appG, 'Bar width', 0.5, 3, 0.05, pct, bindPath('app.barWidth'), { reset: 1 });
  const colG = styleGroup(box, 'front', 'columns');
  makeSelect(colG, 'Reading order', [['across', 'Across, row by row'], ['down', 'Down, column by column']], bindPath('colOrder'))
    .el.title = 'How each team flows into its columns. Character order (SAO and the rest) follows it.';
  if (cardPaths) cardPaths.add('colBalance'); // so "Reset this card" puts the ticks back too
  makeLabel(colG, 'Balance the columns');
  makeHint(colG, 'Every column of a ticked team ends on the same line.');
  const balRow = makeRow(colG, 'fs-colors');
  for (const team of TEAM_ORDER) {
    makeToggle(balRow, TEAM_NAMES[team], {
      get: () => balancedTeam(options, team),
      set: (on) => {
        // a design saved with one switch for the whole sheet stored `true`
        const was = options.colBalance;
        const map = {};
        for (const t of TEAM_ORDER) map[t] = was === true || !!(was && was[t]);
        map[team] = on;
        options.colBalance = map;
      },
    });
  }
  makeLabel(colG, 'Team sizes');
  for (const team of TEAM_ORDER) {
    makeSlider(colG, TEAM_NAMES[team], 0.5, 1.6, 0.01, pct, bindPath('colTeamSize.' + team), { reset: 1 });
  }
  makeToggle(box, 'Auto-fit text to fill the page', bindPath('fitToContent'), { onChange: () => syncControls() });
  makeToggle(box, 'Jinx icons beside names', bindPath('showJinxes'));
  makeToggle(box, 'Jinx rules under the characters', bindPath('jinxText'));
  makeToggle(box, 'Colour good and evil words', bindPath('colorKeywords'));
  makeToggle(box, '“*Not the first night” footnote', bindPath('showFootnote'));
  makeToggle(box, 'Team labels', bindPath('showLabels'));
  const lc = styleGroup(box, 'front', 'classic');
  makeSelect(lc, 'Team labels as', [['ribbon', 'Ribbon labels (official)'], ['heading', 'Headings over each team'], ['both', 'Both']], bindPath('labelStyle'));
  // where the team labels sit (the same offsets as the Elements card)
  if (cardPaths) cardPaths.add('el.labels');
  const lab = (k) => ({ get: () => elGet(options, 'labels')[k], set: (v) => elSet(options, 'labels', { [k]: v }) });
  makeSlider(lc, 'Move team labels left / right', -3, 3, 0.05, signed(2, '%'), lab('dx'), { reset: 0 });
  makeSlider(lc, 'Move team labels up / down', -5, 5, 0.05, signed(2), lab('dy'), { reset: 0 });
  makeToggle(box, 'Character counts in the team labels', bindPath('labelCounts'));
  makeToggle(box, 'Section dividers', bindLook('showDividers'));
  makeToggle(box, 'Even out icon sizes (ink normalisation)', bindPath('normalizeIcons'));
  makeToggle(box, 'Route off-site icons through a proxy (safer export)', bindPath('proxyIcons'), { onChange: () => reparse() });
  densityBinding = makeSlider(box, 'Text density', 0.5, 1.5, 0.01, pct, bindPath('density'), {
    // touching the density slider IS choosing manual density — a disabled
    // slider just read as broken, so auto-fit unticks itself instead
    onInput: () => { if (options.fitToContent) { options.fitToContent = false; syncControls(); } },
    reset: 1,
  });
  makeSlider(box, 'Space between characters', 0.5, 3, 0.05, pct, bindLook('rowGap'), { reset: 1 });
  makeSlider(box, 'Icon size', 0.6, 1.6, 0.01, pct, bindPath('iconSize'), { reset: 1 });
  makeSlider(box, 'Move every icon left / right', -5, 5, 0.05, signed(2, '%'), bindPath('iconShiftX'), { reset: 0 });
  makeSlider(box, 'Move every icon up / down', -3, 3, 0.05, signed(2), bindPath('iconShiftY'), { reset: 0 });
  makeSlider(box, 'Text size', 0.7, 1.4, 0.01, pct, bindPath('textSize'), { reset: 1 });
  makeSlider(box, 'Name size', 0.6, 1.5, 0.01, pct, bindPath('nameSize'), { reset: 1 });
  makeSlider(box, 'Jinx icon size', 0.5, 2, 0.01, pct, bindPath('jinxIconSize'), { reset: 1 });
  makeSlider(box, 'Ability line spacing', 0.8, 1.5, 0.01, pct, bindPath('abilityLine'), { reset: 1 });
  makeSlider(box, 'Name letter spacing', -0.05, 0.2, 0.005, fmtEm, bindLook('nameSpacing'), { reset: lookDefault('nameSpacing') });
  makeSlider(styleGroup(box, 'front', 'classic'), 'Column text width', 0.7, 1.15, 0.01, pct, bindPath('columnWidth'), { reset: 1 });
  makeSlider(box, 'Team label size', 0.5, 1.6, 0.01, pct, bindPath('labelSize'), { reset: 1 });
  makeSlider(box, 'Team label spacing', -0.3, 0.3, 0.01, fmtEm, bindLook('labelSpacing'), { reset: lookDefault('labelSpacing') });
  makeSlider(box, 'Divider strength', 0, 1.5, 0.01, pct, bindLook('dividerOpacity'), { reset: 1 });
  makeSlider(box, 'Icon shadow', 0, 2, 0.05, fmtNum(2), bindPath('iconShadow'), { reset: 1 });
  makeSelect(box, 'Icon effect', [['none', 'None'], ['vivid', 'Vivid'], ['sepia', 'Sepia'], ['grayscale', 'Grayscale'],
    ['engraved', 'Engraved (ink)']], bindPath('iconEffect'));
  makeSelect(box, 'Name style', [['normal', 'As written'], ['smallcaps', 'Small caps'], ['upper', 'CAPITALS']], bindLook('nameCase'));
  makeSelect(styleGroup(box, 'front', ['classic', 'columns']), 'Ability alignment', [['left', 'Left'], ['center', 'Centred'], ['justify', 'Justified']],
    bindLook('abilityAlign'));
  makeSelect(box, 'Setup notes [+2 Outsiders]', [['plain', 'Plain'], ['italic', 'Italic'], ['bold', 'Bold'], ['muted', 'Muted']], bindPath('bracketStyle'));
  makeLabel(box, 'Hide a whole team');
  const hide = makeRow(box, 'fs-colors');
  for (const t of TEAM_ORDER) makeToggle(hide, TEAM_NAMES[t], bindPath('hideTeams.' + t));
  makeLabel(box, 'Team labels (blank = the official wording)');
  for (const t of TEAM_ORDER) makeText(box, TEAM_NAMES[t], bindPath('teamLabels.' + t));
  endCard(box);
}

function buildColorsCard() {
  const box = $('fs-colors-box');
  beginCard();
  const main = makeRow(box, 'fs-colors');
  makeColor(main, 'Good names', bindLook('goodColor'));
  makeColor(main, 'Evil names', bindLook('evilColor'));
  makeColor(main, 'Travellers / Loric', bindLook('neutralColor'));
  const fg = styleGroup(box, 'front', ALL_STYLES);
  const cc = makeRow(fg, 'fs-colors');
  makeColor(cc, 'Ability text', bindLook('inkColor'));
  makeColor(cc, 'Author', bindLook('authorColor'));
  makeColor(cc, 'Ribbon labels', bindLook('labelColor'));
  makeColor(cc, 'Footnote', bindLook('footnoteColor'));
  makeColor(makeRow(styleGroup(box, 'front', ['classic', 'columns']), 'fs-colors'), 'Team headings', bindPath('headingColor'),
    { clearable: true, fallback: () => (pageStyle(options, 'front') === 'columns' ? '#0064ac' : options.goodColor) });
  makeLabel(box, 'Per team (× = follow good/evil)');
  const teams = makeRow(box, 'fs-colors');
  for (const t of TEAM_ORDER) {
    makeColor(teams, TEAM_NAMES[t], bindLook('teamColors.' + t),
      { clearable: true, fallback: () => lookValue(t === 'minion' || t === 'demon' ? 'evilColor' : t === 'townsfolk' || t === 'outsider' ? 'goodColor' : 'neutralColor') });
  }
  const rb = styleGroup(box, 'front', ALL_STYLES);
  makeLabel(rb, 'Sidebar ribbon');
  makeSelect(rb, 'Ribbon', [['damask', 'Damask art (tinted)'], ['flat', 'Flat colour'], ['none', 'No ribbon']], bindLook('sidebarMode'));
  const sb = makeRow(rb, 'fs-colors');
  makeColor(sb, 'Ribbon colour', bindLook('sidebarColor'));
  makeSlider(styleGroup(rb, 'front', 'classic'), 'Ribbon shading', 0, 1, 0.01, pct, bindPath('sidebarShade'), { reset: 0 });
  makeSlider(rb, 'Pattern strength', 0, 1, 0.01, pct, bindLook('sidebarContrast'), { reset: 1 });
  makeSlider(styleGroup(rb, 'front', ['classic', 'columns']), 'Ribbon width', 0.6, 1.4, 0.01, pct, bindLook('sidebarWidth'), { reset: 1 });
  makeToggle(styleGroup(rb, 'front', 'classic'), 'Gold edge beside the ribbon', bindPath('ribbonEdge'));
  // the app view's ribbon art is an element of its own
  const ribbonKey = () => (pageStyle(options, 'front') === 'app' ? 'appSidebar' : 'sidebar');
  const up = makeRow(rb);
  makeUpload(up, 'Upload ribbon art', 'image/*', (url) => { elSet(options, ribbonKey(), { src: addAsset(url) }); commit(); });
  makeButton(up, 'Built-in art', () => { elSet(options, ribbonKey(), { src: '' }); commit(); });
  endCard(box);
}

function buildFontsCard() {
  const box = $('fs-fonts-box');
  beginCard();
  const fc = styleGroup(box, 'front', ALL_STYLES);
  makeFont(fc, 'Character names', bindLook('fontName'));
  makeFont(fc, 'Ability text', bindLook('fontAbility'));
  makeFont(fc, 'Team labels', bindLook('fontLabel'));
  makeFont(fc, 'Author credit', bindLook('fontAuthor'));
  makeFont(fc, 'Footnote', bindLook('fontFootnote'));
  makeLabel(box, 'Your own font');
  const row = makeRow(box);
  makeUpload(row, 'Upload a font (.ttf / .otf / .woff2)', '.ttf,.otf,.woff,.woff2,font/*', (url, file) => {
    const fam = file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').replace(/[^\w \-]/g, '').trim() || 'Uploaded font';
    registerFont(fam, url);
    buildFontSelects();
    toast('Font “' + fam + '” added to every font list');
    scheduleAutosave();
  });
  endCard(box);
}

function bgControls(box, path, page) {
  // `path` may be 'look': the script sheet's paper, per style
  const look = path === 'look';
  const at = (sub) => (look ? lookPath(lookStyle(), 'bg.' + sub) : path + '.' + sub);
  const bind = (sub) => (look ? bindLook('bg.' + sub) : bindPath(path + '.' + sub));
  makeSelect(box, 'Background', page === 'front'
    ? [['parchment', 'Aged parchment (with garland)'], ['light', 'Light parchment'], ['plain', 'Plain colour'], ['custom', 'Your own image'], ['script', 'The script’s own background image']]
    : [['parchment', 'Aged parchment'], ['light', 'Light parchment'], ['plain', 'Plain colour'], ['custom', 'Your own image'], ['script', 'The script’s own background image']],
  bind('mode'));
  const row = makeRow(box, 'fs-colors');
  makeColor(row, 'Paper colour', bind('color'));
  const up = makeRow(box);
  makeUpload(up, 'Upload background', 'image/*', (url) => { setPath(at('src'), addAsset(url)); setPath(at('mode'), 'custom'); commit(); syncControls(); });
  makeSelect(box, 'Fit', [['cover', 'Fill the page'], ['contain', 'Fit inside'], ['stretch', 'Stretch']], bind('fit'));
  makeSlider(box, 'Brightness', 0.5, 1.5, 0.01, pct, bind('brightness'), { reset: 1 });
  makeSlider(box, 'Contrast', 0.5, 1.6, 0.01, pct, bind('contrast'), { reset: 1 });
  makeSlider(box, 'Saturation', 0, 2, 0.01, pct, bind('saturate'), { reset: 1 });
  makeSlider(box, 'Sepia', 0, 1, 0.01, pct, bind('sepia'), { reset: 0 });
  makeSlider(box, 'Hue shift', -180, 180, 1, fmtDeg, bind('hue'), { reset: 0 });
  makeSlider(box, 'Vignette', 0, 1, 0.01, pct, bind('vignette'), { reset: 0 });
}

function buildBgCard() {
  beginCard();
  bgControls($('fs-bg-box'), 'look', 'front');
  endCard($('fs-bg-box'));
}

function buildNightCard() {
  const box = $('fs-night-box');
  beginCard();
  makeText(box, 'First night title', bindPath('night.titleFirst'));
  makeText(box, 'Other nights title', bindPath('night.titleOther'));
  const nr = styleGroup(box, 'night', 'classic');
  makeToggle(nr, 'Ribbon down the right edge (ribbon style)', bindPath('night.ribbon'));
  makeToggle(nr, 'Indent the second line of a reminder (ribbon style)', bindPath('night.hang'));
  makeToggle(box, 'Split one night over two columns', bindPath('night.twoColumns'));
  makeToggle(box, 'Dusk, Minion Info, Demon Info and Dawn', bindPath('night.showMeta'));
  const stepRow = makeRow(box, 'fs-colors');
  for (const [k, label] of [['dusk', 'Hide Dusk'], ['minioninfo', 'Hide Minion Info'], ['demoninfo', 'Hide Demon Info'], ['dawn', 'Hide Dawn']]) {
    makeToggle(stepRow, label, bindPath('night.hideSteps.' + k));
  }
  const nc = styleGroup(box, 'night', 'classic');
  makeToggle(nc, 'Hairline under every step', bindPath('night.rowLines'));
  makeToggle(nc, 'Faint band behind every other step', bindPath('night.zebra'));
  const na = styleGroup(box, 'night', 'app');
  makeToggle(na, 'Page title (First Night, Other Nights)', bindPath('night.appTitle'));
  makeToggle(box, 'Reminder text under each name', bindPath('night.showReminders'));
  makeToggle(box, 'Follow the script’s own night order when the file has one', bindPath('night.useScriptOrder'));
  const ord = makeRow(box);
  makeButton(ord, 'Reset the night order', () => { options.night.order = { first: null, other: null }; commit(); toast('Night order reset'); });
  makeHint(box, 'Drag a step on the sheet to reorder it.');
  makeToggle(box, 'Number the steps', bindPath('night.numbered'));
  makeToggle(box, 'Script logo', bindPath('night.showLogo'));
  makeToggle(box, 'Script name when there is no logo', bindPath('night.showName'));
  makeToggle(box, 'Auto-fit the list to the page', bindPath('night.fit'), { onChange: () => syncControls() });
  nightDensityBinding = makeSlider(box, 'List density', 0.5, 1.5, 0.01, pct, bindPath('night.density'), {
    onInput: () => { if (options.night.fit !== false) { options.night.fit = false; syncControls(); } }, reset: 1,
  });
  makeSlider(box, 'Smallest auto-fit before a second page', 0.4, 1, 0.01, pct, bindPath('night.minFit'), { reset: 0.68 });
  makeSlider(box, 'Icon size', 0.6, 1.6, 0.01, pct, bindPath('night.iconSize'), { reset: 1 });
  makeSlider(box, 'Name size', 0.6, 1.5, 0.01, pct, bindPath('night.nameSize'), { reset: 1 });
  makeSlider(box, 'Reminder text size', 0.7, 1.4, 0.01, pct, bindPath('night.textSize'), { reset: 1 });
  makeSlider(box, 'Space between steps', 0, 2.5, 0.05, fmtNum(2), bindPath('night.rowGap'), { reset: 1 });
  makeSlider(box, 'Icon shadow', 0, 2, 0.05, fmtNum(2), bindPath('night.iconShadow'), { reset: 1 });
  makeSlider(box, 'Move every icon left / right', -5, 5, 0.05, signed(2, '%'), bindPath('night.iconShiftX'), { reset: 0 });
  makeSlider(box, 'Move every icon up / down', -3, 3, 0.05, signed(2), bindPath('night.iconShiftY'), { reset: 0 });
  makeSelect(box, 'Reminder token mark', [['dot', 'Dot'], ['token', 'Little token with the icon'], ['none', 'None']], bindPath('night.dotStyle'));
  makeSelect(box, 'Info tokens (YOU ARE)', [['caps', 'Bold condensed caps'], ['bold', 'Bold'], ['plain', 'Plain']], bindPath('night.tokenStyle'));
  makeLabel(box, 'Colours (× = follow the sheet)');
  const colors = makeRow(box, 'fs-colors');
  makeColor(colors, 'Good names', bindPath('night.goodColor'), { clearable: true, fallback: () => options.goodColor });
  makeColor(colors, 'Evil names', bindPath('night.evilColor'), { clearable: true, fallback: () => options.evilColor });
  makeColor(colors, 'Travellers / Fabled', bindPath('night.neutralColor'), { clearable: true, fallback: () => options.neutralColor });
  makeColor(colors, 'Dusk / Info / Dawn', bindPath('night.metaColor'), { clearable: true, fallback: () => (options.night.style === 'classic' ? '#1c1c1c' : '#8a7b58') });
  makeColor(colors, 'Reminder text', bindPath('night.textColor'));
  makeColor(colors, 'Page title', bindPath('night.titleColor'));
  const nrc = makeRow(styleGroup(box, 'night', 'classic'), 'fs-colors');
  makeColor(nrc, 'Reminder dots', bindPath('night.dotColor'));
  makeColor(nrc, 'Ribbon', bindPath('night.ribbonColor'), { clearable: true, fallback: () => options.sidebarColor });
  makeLabel(box, 'Fonts');
  const nfo = styleGroup(box, 'night', 'classic');
  makeFont(nfo, 'Page title', bindPath('night.fontTitle'));
  makeFont(nfo, 'Names', bindPath('night.fontName'));
  makeFont(nfo, 'Reminder text', bindPath('night.fontText'));
  makeFont(box, 'Info tokens', bindPath('night.fontToken'));
  makeLabel(box, 'Step icons (upload your own)');
  const steps = makeRow(box);
  for (const [k, label] of [['dusk', 'Dusk'], ['minion', 'Minion Info'], ['demon', 'Demon Info'], ['dawn', 'Dawn']]) {
    makeUpload(steps, label, 'image/*', (url) => { options.night.stepIcons[k] = addAsset(url); commit(); });
  }
  makeButton(steps, 'Built-in icons', () => { options.night.stepIcons = { dusk: '', minion: '', demon: '', dawn: '' }; commit(); });
  const nb = styleGroup(box, 'night', 'classic');
  makeLabel(nb, 'Background');
  bgControls(nb, 'night.bg', 'list');
  makeHint(styleGroup(box, 'night', 'app'), 'Ribbon, fonts and paper: App view card.');
  endCard(box);
}

/* the app view's own look, for whichever pages use it */
function buildAppCard() {
  const box = $('fs-app-box');
  beginCard();
  makeLabel(box, 'Night sheet rows');
  makeSlider(box, 'Space between steps', 0.5, 3, 0.05, pct, bindPath('app.nightRowGap'), { reset: 1 });
  makeSlider(box, 'Move the reminder toward the icons', -10, 6, 0.1, signed(1, '%'), bindPath('app.nightTextShift'), { reset: 0 });
  makeSelect(box, 'Ribbon', [['damask', 'Damask art (tinted)'], ['flat', 'Flat colour'], ['none', 'No ribbon']], bindPath('app.sidebarMode'));
  const rc = makeRow(box, 'fs-colors');
  makeColor(rc, 'Ribbon colour', bindPath('app.sidebarColor'));
  makeColor(rc, 'Team names', bindPath('app.labelColor'));
  const up = makeRow(box);
  makeUpload(up, 'Upload ribbon art', 'image/*', (url) => { elSet(options, 'appSidebar', { src: addAsset(url) }); commit(); });
  makeButton(up, 'Built-in art', () => { elSet(options, 'appSidebar', { src: '' }); commit(); });
  makeLabel(box, 'Colours');
  const cc = makeRow(box, 'fs-colors');
  makeColor(cc, 'Ability text', bindPath('app.inkColor'));
  makeColor(cc, 'Title', bindPath('app.titleColor'));
  makeColor(cc, 'Author', bindPath('app.authorColor'));
  makeColor(cc, 'Footnote', bindPath('app.footnoteColor'));
  makeLabel(box, 'Fonts');
  makeFont(box, 'Names', bindPath('app.fontName'));
  makeFont(box, 'Ability and reminder text', bindPath('app.fontText'));
  makeFont(box, 'Team names', bindPath('app.fontLabel'));
  makeSlider(box, 'Team name spacing', -0.1, 0.3, 0.01, fmtEm, bindPath('app.labelSpacing'), { reset: 0.04 });
  makeLabel(box, 'Bars');
  makeToggle(box, 'Coloured bar beside the reminder', bindPath('app.showBars'));
  makeSlider(box, 'Bar width', 0.5, 3, 0.05, pct, bindPath('app.barWidth'), { reset: 1 });
  makeArtPicker(box, 'Corner art, first night', 'nightDecorFirst');
  makeArtPicker(box, 'Corner art, other nights', 'nightDecorOther');
  makeLabel(box, 'Your own art');
  const art = makeRow(box);
  for (const [key, label] of [['nightDecorFirst', 'Corner, first night'], ['nightDecorOther', 'Corner, other nights']]) {
    makeUpload(art, label, 'image/*', (url) => { elSet(options, key, { src: addAsset(url) }); commit(); buildElementPanel(); });
  }
  makeButton(art, 'Remove them', () => {
    for (const key of ['nightDecorFirst', 'nightDecorOther']) elSet(options, key, { src: '' });
    commit();
  });
  makeLabel(box, 'Paper');
  bgControls(box, 'app.bg', 'front');
  endCard(box);
}

function buildJinxCard() {
  const box = $('fs-jinx-box');
  beginCard();
  makeSelect(box, 'Page style', [['ribbon', 'Ribbon (like the night sheets)'], ['classic', 'Classic (title at the top)']], bindPath('jinxPage.style'));
  makeText(box, 'Page title (blank = automatic)', bindPath('jinxPage.title'));
  makeToggle(box, 'Ribbon down the right edge (ribbon style)', bindPath('jinxPage.ribbon'));
  makeToggle(box, 'Bootlegger rules from the script (_meta.bootlegger)', bindPath('jinxPage.showHouseRules'));
  makeToggle(box, 'Travellers, Fabled and Loric on this page', bindPath('jinxPage.extraTeams'));
  makeText(box, 'Bootlegger rules heading', bindPath('jinxPage.houseTitle'));
  makeText(box, 'Notes heading', bindPath('jinxPage.notesTitle'));
  makeText(box, 'Notes, printed under the jinxes (blank line = new paragraph)', bindPath('jinxPage.notes'), { multiline: true, rows: 4 });
  makeToggle(box, 'Script logo', bindPath('jinxPage.showLogo'));
  makeToggle(box, 'Script name when there is no logo', bindPath('jinxPage.showName'));
  makeToggle(box, 'Auto-fit the list to the page', bindPath('jinxPage.fit'), { onChange: () => syncControls() });
  jinxDensityBinding = makeSlider(box, 'List density', 0.5, 1.5, 0.01, pct, bindPath('jinxPage.density'), {
    onInput: () => { if (options.jinxPage.fit !== false) { options.jinxPage.fit = false; syncControls(); } }, reset: 1,
  });
  makeSlider(box, 'Icon size', 0.6, 1.6, 0.01, pct, bindPath('jinxPage.iconSize'), { reset: 1 });
  makeSlider(box, 'Name size', 0.6, 1.5, 0.01, pct, bindPath('jinxPage.nameSize'), { reset: 1 });
  makeSlider(box, 'Text size', 0.7, 1.4, 0.01, pct, bindPath('jinxPage.textSize'), { reset: 1 });
  makeSlider(box, 'Move every icon left / right', -5, 5, 0.05, signed(2, '%'), bindPath('jinxPage.iconShiftX'), { reset: 0 });
  makeSlider(box, 'Move every icon up / down', -3, 3, 0.05, signed(2), bindPath('jinxPage.iconShiftY'), { reset: 0 });
  const colors = makeRow(box, 'fs-colors');
  makeColor(colors, 'Text', bindPath('jinxPage.textColor'));
  makeColor(colors, 'Page title', bindPath('jinxPage.titleColor'));
  makeColor(colors, 'Ribbon', bindPath('jinxPage.ribbonColor'), { clearable: true, fallback: () => options.sidebarColor });
  makeFont(box, 'Page title font', bindPath('jinxPage.fontTitle'));
  makeFont(box, 'Names', bindPath('jinxPage.fontName'));
  makeFont(box, 'Text', bindPath('jinxPage.fontText'));
  makeLabel(box, 'Background');
  bgControls(box, 'jinxPage.bg', 'list');
  endCard(box);
}

function buildExportCard() {
  const box = $('fs-export-box');
  beginCard();
  makeSelect(box, 'PDF', [['print', 'Sharp text, through the print window'], ['image', 'Pictures, downloads straight away']],
    bindPath('exportOpts.pdfMode'));
  const paper = bindPath('exportOpts.pageSize');
  makeSelect(box, 'PDF page size', Object.entries(PAGE_FORMATS).map(([k, v]) => [k, v.label]), {
    get: paper.get,
    set: (v) => {
      paper.set(v);
      // a paper takes the page shape that fills it, or the sheet is centred with paper showing round it
      const f = PAGE_FORMATS[v], shape = v !== 'trim' && f && PAGE_SHAPES.find(([r]) => Math.abs(r - f.h / f.w) < 0.005);
      if (shape) { options.pageRatio = shape[0]; syncControls(); }
    },
  });
  const row = makeRow(box, 'fs-colors');
  makeColor(row, 'Paper around the sheet', bindPath('exportOpts.marginColor'));
  makeSelect(box, 'Print resolution', [['2', '2× (2484 px wide)'], ['3', '3× (3726 px wide, print)'], ['4', '4× (4968 px, large files)']],
    { get: () => String(options.exportOpts.printScale), set: (v) => { options.exportOpts.printScale = Number(v); } });
  makeSelect(box, 'Share image size', [['1', '1× (1242 px)'], ['1.5', '1.5× (1863 px)'], ['2', '2× (2484 px)']],
    { get: () => String(options.exportOpts.shareScale), set: (v) => { options.exportOpts.shareScale = Number(v); } });
  makeSlider(box, 'JPEG quality', 0.6, 1, 0.01, pct, bindPath('exportOpts.jpegQuality'), { reset: 0.92 });
  if (IOS) makeHint(box, 'On iPhone and iPad the print resolution is capped at 2.8×. Safari returns a blank image above that.');
  makeLabel(box, 'Pages in the PDF');
  makeToggle(box, 'Script sheet(s)', bindPath('exportOpts.pages.front'));
  makeToggle(box, 'Night order sheets', bindPath('exportOpts.pages.night'));
  makeToggle(box, 'Jinx page', bindPath('exportOpts.pages.jinx'));
  makeToggle(box, 'Back cover right after the script sheet (double-sided printing)', bindPath('exportOpts.duplex'));
  makeHint(box, '').id = 'fs-pdf-list';
  endCard(box);
}

/* ── the Elements panel ───────────────────────────────────────────────
   Pick anything on the current page (or tap it on the preview) and move,
   size, turn, fade or hide it; replace a decor image with an upload; add
   free text or images anywhere. The same panel serves the back cover's
   title words, which are text stickers in all but name. */
function selectableOnPage(p) {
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

function findSticker(id) {
  return (options.custom || []).find((s) => 'custom:' + s.id === id);
}

let elementPanelBindings = [];
/* The panel lists what is on the page being shown, which only a render
   knows. Built before one (a load, the first visit) it was empty until the
   reader happened to change tabs, so render() builds it again. */
let elementPanelStale = true;
function buildElementPanel() {
  if (openPickerClose) openPickerClose();
  const box = $('fs-elements-box');
  if (!box) return;
  for (const b of elementPanelBindings) bindings.delete(b);
  elementPanelBindings = [];
  box.textContent = '';
  const p = currentPage();
  if (!p) { elementPanelStale = true; return; }
  const list = selectableOnPage(p);

  // the picker
  const sel = document.createElement('select');
  sel.className = 'fs-select';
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
  const b = { get: null, set: null };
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
    makeButton(tools, 'Remove word', () => {
      options.back.texts.splice(idx, 1);
      setSelected('');
      commit();
    });
    makeButton(tools, 'Duplicate', () => {
      options.back.texts.splice(idx + 1, 0, { ...clone(get()), y: Math.min(95, get().y + 6) });
      setSelected('back:' + (idx + 1));
      commit();
    });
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
    makeButton(tools, 'Remove', () => {
      options.custom = options.custom.filter((s) => s !== get());
      setSelected('');
      commit();
    });
    makeButton(tools, 'Duplicate', () => {
      const copy = { ...clone(get()), id: newId(), y: Math.min(95, get().y + 6) };
      options.custom.push(copy);
      setSelected('custom:' + copy.id);
      commit();
    });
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

function newId() { return Math.random().toString(36).slice(2, 9); }

function addSticker(type, url, name, builtIn) {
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

function setSelected(id) {
  selectedId = id || '';
  // re-ring the live preview without a rebuild
  const wrap = $('fs-sheet-wrap');
  wrap.querySelectorAll('[data-fs-selected]').forEach((n) => {
    n.style.outline = ''; n.style.outlineOffset = ''; delete n.dataset.fsSelected;
    n.querySelectorAll('[data-fs-handle]').forEach((g) => { g.style.display = 'none'; });
  });
  if (selectedId) {
    const node = wrap.querySelector(`[data-fs-drag="${CSS.escape(selectedId)}"]`);
    if (node) {
      node.style.outline = '2px dashed rgba(91,31,33,0.85)';
      node.style.outlineOffset = '5px';
      node.dataset.fsSelected = '1';
      node.querySelectorAll('[data-fs-handle]').forEach((g) => { g.style.display = 'block'; });
    }
  }
  placeGrips();
  buildElementPanel();
  updateSelectionInfo();
}

function updateSelectionInfo() {
  const info = $('fs-sel-info');
  if (!info) return;
  if (!selectedId) { info.textContent = ''; return; }
  const p = currentPage();
  const it = selectableOnPage(p).find((x) => x.id === selectedId);
  info.textContent = it ? 'Selected: ' + it.label + (resizable(selectedId) ? '. Drag to move, drag a corner to resize, arrows to nudge.' : '. Drag to move, arrows to nudge.') : '';
}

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
    const ov = () => (options.chars[cid] = options.chars[cid] || {});
    return { get: () => Number(ov().iconScale) || 1, set: (v) => { ov().iconScale = v; }, min: 0.5, max: 1.8 };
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
    const ov = () => (options.chars[cid] = options.chars[cid] || {});
    return {
      get: () => ({ x: Number(ov().iconDX) || 0, y: Number(ov().iconDY) || 0 }),
      set: (x, y) => { ov().iconDX = x; ov().iconDY = y; },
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
    all.forEach((c, i) => { options.chars[c.id] = options.chars[c.id] || {}; options.chars[c.id].order = (i + 1) * 10; });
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

function mountPreviewDrag() {
  const wrap = $('fs-sheet-wrap');
  mountDrag(wrap, {
    getScale: () => lastScale,
    onSelect: (id) => {
      const m = elementModel(id);
      dragStart = m ? { id, ...m.get(), m } : null;
      if (id.startsWith('char:')) {
        // an icon: the Characters card follows it
        charSel = id.slice(5);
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
      if (dragStart && dragStart.m && !dragStart.m.reorder && dragStart.x != null) dragStart.m.set(dragStart.x, dragStart.y);
      if (dragStart && dragStart.size0 != null) { const z = sizeModel(dragStart.id); if (z) z.set(dragStart.size0); }
      dragStart = null;
      syncElementPanel();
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
function onKey(ev) {
  const tag = (ev.target && ev.target.tagName) || '';
  const typing = /INPUT|TEXTAREA|SELECT/.test(tag) && ev.target.type !== 'range' && ev.target.type !== 'checkbox';
  if ((ev.ctrlKey || ev.metaKey) && !typing) {
    const k = String(ev.key).toLowerCase(); // Shift makes it 'Z'
    if (k === 'z' && !ev.shiftKey) { ev.preventDefault(); undo(); return; }
    if (k === 'y' || (k === 'z' && ev.shiftKey)) { ev.preventDefault(); redo(); return; }
  }
  if ((ev.ctrlKey || ev.metaKey) && ev.key === 's') { ev.preventDefault(); saveDesign(); return; }
  if ((ev.ctrlKey || ev.metaKey) && ev.key === 'd' && !typing && selectedId) {
    if (selectedId.startsWith('custom:')) {
      const st = findSticker(selectedId);
      if (st) {
        ev.preventDefault();
        const copy = { ...clone(st), id: newId(), y: Math.min(95, st.y + 6) };
        options.custom.push(copy);
        setSelected('custom:' + copy.id);
        commit();
      }
    } else if (selectedId.startsWith('back:')) {
      ev.preventDefault();
      const idx = Number(selectedId.slice(5));
      const t = options.back.texts[idx];
      if (t) {
        options.back.texts.splice(idx + 1, 0, { ...clone(t), y: Math.min(95, t.y + 6) });
        setSelected('back:' + (idx + 1));
        commit();
      }
    }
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
  if (ev.key === 'Delete' || ev.key === 'Backspace') {
    if (selectedId.startsWith('custom:')) options.custom = options.custom.filter((s) => 'custom:' + s.id !== selectedId);
    else if (selectedId.startsWith('back:')) options.back.texts.splice(Number(selectedId.slice(5)), 1);
    else return;
    setSelected('');
  } else return;
  ev.preventDefault();
  syncElementPanel();
  commit();
}

/* ── the Characters panel ─────────────────────────────────────────────── */
let charPanelBindings = [];
function buildCharPanel() {
  if (openPickerClose) openPickerClose();
  const box = $('fs-chars-box');
  if (!box) return;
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
    filter.value = charFilter;
    filter.addEventListener('input', () => {
      charFilter = filter.value;
      fillCharSelect();
    });
    box.append(filter);
  }
  const sel = document.createElement('select');
  sel.className = 'fs-select';
  sel.style.marginTop = '6px';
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
    charSel = sel.value;
    buildCharPanel();
    // the character's icon lights up on the sheet, where its row is
    if (charSel && currentPage().kind === 'front') setSelected('char:' + charSel);
  });
  box.append(sel);
  const c = chars.find((x) => x.id === charSel);
  const track = (bnd) => { charPanelBindings.push(bnd); return bnd; };
  const bulk = makeRow(box);
  bulk.style.marginTop = '8px';
  makeButton(bulk, 'Show all', () => { charFilter = ''; for (const k of Object.keys(options.chars)) delete options.chars[k].hidden; commit(); buildCharPanel(); });
  makeButton(bulk, 'Clear all edits', () => { options.chars = {}; commit(); buildCharPanel(); });
  if (!c) {
    makeHint(box, 'Pick a character to change it.');
    return;
  }
  const ov = () => (options.chars[c.id] = options.chars[c.id] || {});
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
  const marks = () => (ov().marks = Array.isArray(ov().marks) ? ov().marks : []);
  g('marks', []).forEach((m, i) => {
    track(makeSelect(box, 'Mark ' + (i + 1), others, { get: () => marks()[i].id, set: (v) => { marks()[i].id = v; } }));
    track(makeText(box, 'Note (optional)', { get: () => marks()[i].note || '', set: (v) => { marks()[i].note = v; } }));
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
  derived.characters.forEach((c, i) => { options.chars[c.id] = options.chars[c.id] || {}; options.chars[c.id].order = (i + 1) * 10; });
  const a = options.chars[list[idx].id].order, b = options.chars[list[j].id].order;
  options.chars[list[idx].id].order = b;
  options.chars[list[j].id].order = a;
  // a hand-arranged order only shows under the script's own order
  if (options.sortMode !== 'script') { options.sortMode = 'script'; syncControls(); toast('Character order set to “As in the script”'); }
  commit();
}

/* ── the Back cover panel ─────────────────────────────────────────────── */
let backBindings = [];
function buildBackPanel() {
  const box = $('fs-back-box');
  if (!box) return;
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

/* ── the back cover's title words ──
   They are seeded from the title once, then belong to the cover. A cover
   nobody has arranged follows a retitle; one that was arranged is left
   alone, and the Title card says the two sides differ. */
function coverTitle() {
  return (options.titleOverride || '').trim() || (parsed && parsed.meta && parsed.meta.name) || 'Untitled';
}
const coverWords = (texts) => (texts || []).map((t) => String(t.text || '')).join(' ');
function coverUntouched(title) {
  const seed = seedBackTexts(title), now = options.back.texts || [];
  return seed.length === now.length && seed.every((s, i) =>
    ['text', 'x', 'y', 'size', 'rotate'].every((k) => s[k] === now[i][k]));
}
function restackCover() {
  // a re-stack keeps the words' look
  const keep = {};
  const first = (options.back.texts || [])[0];
  if (first) for (const k of ['font', 'fill', 'fillGrad', 'fill2', 'gradAngle', 'strokeW', 'strokeColor', 'shadowX', 'shadowY', 'shadowBlur', 'shadowColor']) if (first[k] != null) keep[k] = first[k];
  options.back.texts = seedBackTexts(coverTitle()).map((t) => Object.assign(t, keep));
  if (selectedId.startsWith('back:')) selectedId = '';
  paintCoverNote();
}
function followCoverTitle(was) {
  if (coverTitle() !== was && coverUntouched(was)) restackCover();
  paintCoverNote();
}
function paintCoverNote() {
  const el = $('fs-cover-note');
  if (!el || !parsed) return;
  const words = coverWords(options.back.texts);
  const differs = !!(options.exportOpts.pages.back && words && words !== coverWords(seedBackTexts(coverTitle())));
  el.hidden = !differs;
  const text = differs ? 'The back cover says “' + words + '”.' : '';
  // a text node's data: replacing nodes would end the title box's undo step
  if (el.firstChild.data !== text) el.firstChild.data = text;
  setBarTitle();
}
function setBarTitle() {
  const bt = $('fs-bar-title');
  if (!bt) return;
  const text = parsed ? coverTitle() : 'Fancy Scripts';
  if (!bt.firstChild) bt.append(document.createTextNode(text));
  else if (bt.firstChild.data !== text) bt.firstChild.data = text;
}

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

function exportName(ext, suffix) {
  return ((parsed.meta.name || '').replace(/[\\/:*?"<>|\s.]+/g, '_').replace(/^_+|_+$/g, '') || 'script') + (suffix != null ? suffix : '_script') + '.' + ext;
}

const EXPORT_BUTTONS = ['fs-export-share', 'fs-export-png', 'fs-export-pdf', 'fs-export-all', 'fs-export-copy'];
let exporting = false;
function progress(text) {
  const p = $('fs-progress');
  if (!p) return;
  p.textContent = text || '';
  p.hidden = !text;
}
async function withExport(btn, fn) {
  if (exporting || alertBar.blocking) return;
  exporting = true;
  const old = btn.innerHTML;
  btn.textContent = 'Exporting…';
  for (const id of EXPORT_BUTTONS) if ($(id)) $(id).disabled = true;
  try {
    await fn();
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
const IOS = /iP(hone|ad|od)/.test(navigator.userAgent) ||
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
   script's logo printed as one of its characters' icons. */
async function captureNode(node, kind) {
  await loadScriptOnce('assets/fancyscripts/vendor/html-to-image.min.js', () => window.htmlToImage);
  await document.fonts.ready;
  if (!node) throw new Error('Nothing to export yet.');
  const x = options.exportOpts;
  const q = clamp(Number(x.jpegQuality) || 0.92, 0.5, 1);
  if (kind === 'jpeg') {
    return window.htmlToImage.toJpeg(node, { pixelRatio: printScale(), cacheBust: false, includeQueryParams: true, quality: q });
  }
  if (kind === 'share') {
    return window.htmlToImage.toJpeg(node, { pixelRatio: x.shareScale || 1.5, cacheBust: false, includeQueryParams: true, quality: Math.min(q, 0.9) });
  }
  return window.htmlToImage.toPng(node, { pixelRatio: printScale(), cacheBust: false, includeQueryParams: true });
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
    setTimeout(res, 8000);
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
    holder.append(node);
    fitPage(node, p);
    await waitImages(node);
    fitPage(node, p); // the logo's width is known now
    return await fn(node);
  } finally {
    holder.remove();
    requestRender(); // hand the singleton canvases back to the preview
  }
}

function dataUrlToBlob(url) {
  const [head, data] = url.split(',');
  const mime = /data:([^;]+)/.exec(head)[1];
  const bin = atob(data);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return new Blob([arr], { type: mime });
}

function downloadBlob(blob, name) {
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

async function exportPNG() {
  const p = currentPage();
  const url = await withPageNode(p, (n) => captureNode(n, 'png'));
  download(url, exportName('png', pageSuffix(p)));
}

async function exportShare() {
  const p = currentPage();
  const url = await withPageNode(p, (n) => captureNode(n, 'share'));
  download(url, exportName('jpg', pageSuffix(p)));
}

/* the share image straight to the clipboard (PNG — the clipboard takes
   no JPEG), for pasting into Discord without a file in between */
function copyImage() {
  if (!navigator.clipboard || !window.ClipboardItem) return Promise.reject(new Error('This browser cannot copy images.'));
  const p = currentPage();
  // Safari only honours a clipboard write issued INSIDE the click, so the
  // write goes out now with a promise for the bytes; the render happens
  // while the browser waits on it
  const bytes = (async () => {
    await loadScriptOnce('assets/fancyscripts/vendor/html-to-image.min.js', () => window.htmlToImage);
    const url = await withPageNode(p, (n) => window.htmlToImage.toPng(n, { pixelRatio: options.exportOpts.shareScale || 1.5, cacheBust: false, includeQueryParams: true }));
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
function paintPdfList() {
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
async function exportAll() {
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
      const url = await window.htmlToImage.toPng(wrap, { pixelRatio: printScale(), cacheBust: false, includeQueryParams: true });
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

async function exportPrint() {
  let fmt = PAGE_FORMATS[options.exportOpts.pageSize] || PAGE_FORMATS.trim;
  if (fmt === PAGE_FORMATS.trim) fmt = { w: fmt.w, h: (fmt.w * SHEET_H) / SHEET_W };
  const list = exportPages();
  if (!list.length) throw noPagesError();
  clearPrint();
  const k = Math.min(fmt.w / SHEET_W, fmt.h / SHEET_H); // pt per sheet px
  const x = (fmt.w - SHEET_W * k) / 2, y = (fmt.h - SHEET_H * k) / 2;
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
    leaf.style.background = options.exportOpts.marginColor || '#ffffff';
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

async function exportPDF() {
  await loadScriptOnce('assets/fancyscripts/vendor/jspdf.umd.min.js', () => window.jspdf);
  let fmt = PAGE_FORMATS[options.exportOpts.pageSize] || PAGE_FORMATS.trim;
  // the sheet-size paper is the page's own shape, however long it is
  if (fmt === PAGE_FORMATS.trim) fmt = { w: fmt.w, h: (fmt.w * SHEET_H) / SHEET_W };
  const list = exportPages();
  if (!list.length) throw noPagesError();
  const pdf = new window.jspdf.jsPDF({ orientation: 'portrait', unit: 'pt', format: [fmt.w, fmt.h] });
  // the sheet keeps its aspect and centres on the paper
  const k = Math.min(fmt.w / SHEET_W, fmt.h / SHEET_H);
  const w = SHEET_W * k, h = SHEET_H * k;
  const x = (fmt.w - w) / 2, y = (fmt.h - h) / 2;
  const margin = options.exportOpts.marginColor || '#ffffff';
  for (let i = 0; i < list.length; i++) {
    progress('Rendering ' + list[i].label + ' (' + (i + 1) + ' of ' + list.length + ')…');
    const img = await withPageNode(list[i], (n) => captureNode(n, 'jpeg'));
    if (i > 0) pdf.addPage([fmt.w, fmt.h], 'portrait');
    if (x > 0.5 || y > 0.5) {
      const rgb = hexToRgb(margin) || [255, 255, 255];
      pdf.setFillColor(rgb[0], rgb[1], rgb[2]);
      pdf.rect(0, 0, fmt.w, fmt.h, 'F');
    }
    pdf.addImage(img, 'JPEG', x, y, w, h);
  }
  pdf.save(exportName('pdf', ''));
}

/* ── boot ── */
async function boot() {
  onArtTrimmed(requestRender);
  buildScriptOpts();
  buildPagesCard();
  buildTitleCard();
  buildLayoutCard();
  buildColorsCard();
  buildFontsCard();
  buildBgCard();
  buildNightCard();
  buildAppCard();
  buildJinxCard();
  buildExportCard();
  buildBackPanel();
  buildCharPanel();
  buildElementPanel();
  syncControls();
  mountPreviewDrag();
  document.addEventListener('keydown', onKey);

  // the official roster: roles.json + this tool's jinx map + the night
  // positions, handed to the engine
  try {
    const [roles, jinxes, night] = await Promise.all([
      fetch('assets/roles.json').then((r) => r.json()),
      fetch('assets/fancyscripts/official-jinxes.json').then((r) => r.json()),
      fetch('assets/night-order.json').then((r) => r.json()),
    ]);
    setOfficialRoster(roles, jinxes, night);
  } catch {
    note('Could not load the official roster. Official ids will show as plain text.', 'err');
  }
  if (window.saoCompare) setSaoCompare(window.saoCompare);

  // wire the static inputs
  $('fs-file').addEventListener('change', (e) => {
    const f = e.target.files && e.target.files[0];
    if (f) loadFile(f);
    e.target.value = '';
  });
  $('fs-upload-btn').addEventListener('click', () => $('fs-file').click());
  $('fs-paste-toggle').addEventListener('click', () => {
    const box = $('fs-paste-box');
    box.hidden = !box.hidden;
    $('fs-paste-toggle').textContent = box.hidden ? '…or paste JSON directly' : 'Hide the paste box';
  });
  $('fs-paste-load').addEventListener('click', () => {
    try {
      loadJson(JSON.parse($('fs-paste-text').value), 'the pasted JSON');
      $('fs-paste-box').hidden = true;
      $('fs-paste-toggle').textContent = '…or paste JSON directly';
    } catch {
      note('Pasted text is not valid JSON.', 'err');
    }
  });
  const wikiSaveClick = (remove) => async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try { await saveToWiki(remove); } catch (err) { note(err.message, 'err'); } finally { btn.disabled = false; }
  };
  $('fs-wiki-save-btn').addEventListener('click', wikiSaveClick(false));
  $('fs-wiki-unsave-btn').addEventListener('click', (e) => {
    if (confirm('Remove the design saved to this ' + wikiSaved.type + '?')) wikiSaveClick(true)(e);
  });
  $('fs-wiki-script').addEventListener('change', (e) => {
    const v = e.target.value;
    if (!v) return;
    const i = v.indexOf(':');
    loadWikiScript(v.slice(i + 1), false, v.slice(0, i));
  });

  $('fs-export-share').addEventListener('click', (e) => withExport(e.currentTarget, exportShare));
  // The way back: the roster goes to the Script Builder the same way it
  // came (localStorage, read once), so the characters can be changed there
  // and the sheet re-pressed.
  $('fs-to-builder').addEventListener('click', () => {
    if (rawJson == null) { note('Load a script first.', 'err'); return; }
    // with the Bootlegger if it is ticked: it is on the roster the reader is
    // looking at, and a round trip that quietly dropped it would come back
    // with the box unticked
    toBuilder(false);
  });
  $('fs-to-builder-copy').addEventListener('click', () => toBuilder(true));
  $('fs-export-png').addEventListener('click', (e) => withExport(e.currentTarget, exportPNG));
  $('fs-export-pdf').addEventListener('click', (e) => withExport(e.currentTarget,
    options.exportOpts.pdfMode === 'image' ? exportPDF : exportPrint));
  $('fs-export-all').addEventListener('click', (e) => withExport(e.currentTarget, exportAll));
  $('fs-export-copy').addEventListener('click', (e) => withExport(e.currentTarget, async () => {
    try { await copyImage(); } catch (err) { note((err && err.message) || 'Could not copy.', 'err'); }
  }));
  $('fs-undo').addEventListener('click', undo);
  $('fs-redo').addEventListener('click', redo);
  $('fs-zoom-in').addEventListener('click', () => setZoom(Math.min(3, (zoom === 'fit' ? lastScale : zoom) * 1.25)));
  $('fs-zoom-out').addEventListener('click', () => setZoom(Math.max(0.15, (zoom === 'fit' ? lastScale : zoom) / 1.25)));
  $('fs-zoom-fit').addEventListener('click', () => setZoom('fit'));
  $('fs-zoom-width').addEventListener('click', () => setZoom(Math.min(1, ($('fs-preview').clientWidth - 12) / SHEET_W)));
  // ctrl+wheel and pinch zoom the preview
  $('fs-preview').addEventListener('wheel', (ev) => {
    if (!ev.ctrlKey && !ev.metaKey) return;
    ev.preventDefault();
    const cur = zoom === 'fit' ? lastScale : zoom;
    setZoom(clamp(cur * (ev.deltaY < 0 ? 1.1 : 0.9), 0.15, 3));
  }, { passive: false });
  let pinch = null;
  $('fs-preview').addEventListener('touchstart', (ev) => {
    if (ev.touches.length === 2) pinch = { d: Math.hypot(ev.touches[0].clientX - ev.touches[1].clientX, ev.touches[0].clientY - ev.touches[1].clientY), z: zoom === 'fit' ? lastScale : zoom };
  }, { passive: true });
  $('fs-preview').addEventListener('touchmove', (ev) => {
    if (!pinch || ev.touches.length !== 2) return;
    const d = Math.hypot(ev.touches[0].clientX - ev.touches[1].clientX, ev.touches[0].clientY - ev.touches[1].clientY);
    setZoom(clamp(pinch.z * (d / pinch.d), 0.15, 3));
  }, { passive: true });
  $('fs-preview').addEventListener('touchend', () => { pinch = null; }, { passive: true });

  new ResizeObserver(fitPreview).observe($('fs-preview'));
  if ($('fs-scroll')) new ResizeObserver(fitPreview).observe($('fs-scroll'));

  // the settings drawer on a phone (the builder's: .sbx-side.on + the scrim)
  // a closed drawer is off screen: it is taken out of the Tab order too
  const drawerInert = () => { $('sbx-side').inert = window.innerWidth <= 900 && !$('sbx-side').classList.contains('on'); };
  const side = (on) => {
    const was = $('sbx-side').classList.contains('on');
    $('sbx-side').classList.toggle('on', on);
    $('sbx-scrim').classList.toggle('on', on);
    document.documentElement.classList.toggle('sbx-locked', on);
    // on a phone the page moves above the settings sheet (fancyscripts.html)
    split(on && window.innerWidth <= 900);
    drawerInert();
    if (window.innerWidth > 900 || on === was) return;
    if (on) $('sbx-close').focus(); else $('sbx-open').focus();
  };
  drawerInert();
  document.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Escape' || window.innerWidth > 900 || !$('sbx-side').classList.contains('on')) return;
    if (document.querySelector('dialog[open]')) return;
    side(false);
  });
  // In the split the preview covers the bar, so the page tabs and undo/redo
  // move to a strip between the page and the sheet, and back again after.
  const split = (on) => {
    document.documentElement.classList.toggle('fs-split', on);
    const bar = $('fs-splitbar');
    bar.hidden = !on;
    const zb = document.querySelector('.fs-zoombar');
    // the zoom buttons ride on the page's corner: the fitted page is too
    // small to judge a fine change by
    if (on) { bar.append($('fs-tabs'), $('fs-undo'), $('fs-redo')); $('fs-scroll').append(zb); }
    else if (bar.firstChild) {
      document.querySelector('.fs-tabrow').prepend($('fs-tabs'));
      document.querySelector('.fs-tabrow').append(zb);
      document.querySelector('.sbx-bar .sbx-acts').prepend($('fs-undo'), $('fs-redo'));
    }
    fitPreview();
  };
  // the bar's More menu (the builder's .sbx-menu)
  const menu = (on) => { $('fs-more-menu').classList.toggle('on', on); $('fs-more').setAttribute('aria-expanded', String(on)); };
  $('fs-more').addEventListener('click', (e) => { e.stopPropagation(); menu(!$('fs-more-menu').classList.contains('on')); });
  document.addEventListener('click', () => menu(false));
  $('sbx-open').addEventListener('click', () => side(true));
  $('sbx-close').addEventListener('click', () => side(false));
  $('sbx-scrim').addEventListener('click', () => side(false));
  window.addEventListener('resize', () => {
    split(window.innerWidth <= 900 && $('sbx-side').classList.contains('on'));
    drawerInert();
  });

  // drop a file anywhere: a script or design JSON loads, an image becomes
  // a sticker on the page being shown, a font joins the font menus
  document.addEventListener('dragover', (ev) => { ev.preventDefault(); });
  document.addEventListener('drop', async (ev) => {
    ev.preventDefault();
    const f = ev.dataTransfer && ev.dataTransfer.files && ev.dataTransfer.files[0];
    if (!f) return;
    try {
      if (/json$/i.test(f.name) || /json/i.test(f.type)) loadFile(f);
      else if (/^image\//.test(f.type)) addSticker('image', await readImageFile(f), f.name);
      else if (/\.(ttf|otf|woff2?)$/i.test(f.name) || /font/i.test(f.type)) {
        const fam = f.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').replace(/[^\w \-]/g, '').trim() || 'Uploaded font';
        registerFont(fam, await readAsDataURL(f));
        buildFontSelects();
        toast('Font “' + fam + '” added to every font list');
        scheduleAutosave();
      } else note('Drop a script or design .json, an image, or a font file.', 'err');
    } catch { note('Could not read that file.', 'err'); }
  });
  // double-click a text sticker or a back-cover word to edit its words
  $('fs-sheet-wrap').addEventListener('dblclick', (ev) => {
    const node = ev.target.closest && ev.target.closest('[data-fs-drag]');
    if (!node) return;
    const id = node.dataset.fsDrag;
    if (!(id.startsWith('back:') || (id.startsWith('custom:') && findSticker(id) && findSticker(id).type === 'text'))) return;
    setSelected(id);
    const card = $('fs-elements-box').closest('details');
    if (card) card.open = true;
    const field = $('fs-elements-box').querySelector('textarea');
    if (field) { field.focus(); field.select(); field.scrollIntoView({ block: 'center', behavior: 'smooth' }); }
  });
  // wraps and the title width both change once the real fonts arrive
  document.fonts.ready.then(() => { fontsChanged(); reparse(); requestRender(); });
  // and warm the sheet's faces so the first render already measures right.
  // OptimusPrinceps is the night columns style's names and headings: missed
  // here, it arrived after fonts.ready and every name stayed measured in the
  // narrower fallback, so a name sized to fit ran past its column. Once they
  // are all in, the widths are measured again.
  Promise.all(['LHF Unlovable', 'Dumbledor', 'Goudy Old Style', 'Trade Gothic', 'Trade Gothic Bold Condensed', 'OptimusPrinceps']
    .map((f) => document.fonts.load(`16px "${f}"`).catch(() => {})))
    .then(() => { fontsChanged(); requestRender(); });

  // ?s={slug} / ?c={id} deep links — the "Fancy Sheet" buttons on /s/ and
  // /collection/ pages — and ?from=builder, the Script Builder's hand-off
  // (the roster waits in localStorage, written by script.html)
  const params = new URLSearchParams(location.search);
  const slug = params.get('s');
  const coll = params.get('c');
  const wikiKey = slug ? 'wiki:' + slug : coll ? 'wiki:c:' + coll : '';
  fillScriptPicker(slug ? 'script:' + slug : coll ? 'collection:' + coll : '');
  const saved = readAutosave();
  let incoming = null;
  if (params.get('from') === 'builder') {
    try {
      const raw = localStorage.getItem(session.key('botc_fancy_incoming'));
      if (raw) { incoming = JSON.parse(raw); localStorage.removeItem(session.key('botc_fancy_incoming')); }
    } catch { incoming = null; }
  }
  if (incoming) {
    const builderKey = incoming.id && Array.isArray(incoming.script) ? 'builder:' + incoming.id : '';
    if (builderKey) incoming = incoming.script;
    // Older handoffs without a library ID need the name and roster check.
    const same = !!(saved && (builderKey ? saved.key === builderKey :
      saved.key === keyFor(incoming, '') && related(incoming, saved.script)));
    // the sheet made for this script: the autosave, or one kept from an earlier visit
    const kept = !same && builderKey && readRecent().find((d) => d.key === builderKey);
    const mine = same ? saved : kept ? kept.design : null;
    if (mine) applyDesignData(mine);
    loadJson(incoming, 'your Script Builder roster', '', !!mine, builderKey);
    if (mine) buildFontSelects();
  } else if (wikiKey) {
    const same = !!(saved && saved.key === wikiKey);
    const type = slug ? 'script' : 'collection';
    if (same) applyDesignData(saved);
    const fromSaved = await loadWikiScript(slug || coll, same, type);
    if (rawJson != null) {
      if (same && !fromSaved) { buildFontSelects(); toast('Your last design for this ' + type + ' is back'); }
    } else {
      /* The link's script did not load. Never the sample dressed as the
         answer: say which script failed, and hold the export buttons until
         the reader has chosen what to do. */
      const offline = same && saved.script;
      if (offline) { loadJson(saved.script, '', wikiKey.slice(5), true); buildFontSelects(); }
      else { options = normalizeOptions({}); loadJson(SAMPLE_TROUBLE_BREWING); }
      const failed = () => alertBar('Could not load “' + (slug || coll) + '” from the wiki. ' +
        (offline ? 'This is the copy kept in this browser.' : 'This is the Trouble Brewing sample, not that ' + type + '.'),
        [['Retry', async () => {
          alertBar('Loading…', [], { blocking: true });
          alertBar.loading = true;
          await loadWikiScript(slug || coll, !!offline, type);
          alertBar.loading = false;
          if (loadWikiScript.failed) failed(); else if (alertBar.blocking) alertBar('');
        }], [offline ? 'Use this copy' : 'Use the sample', () => {}]], { blocking: true, err: true });
      failed();
    }
  } else if (saved && saved.script) {
    applyDesignData(saved);
    loadJson(saved.script, saved.sourceLabel || 'your last session', saved.key && saved.key.startsWith('wiki:') ? saved.key.slice(5) : '', true, saved.key);
    buildFontSelects();
    note('Restored your last design. Pick a script to start fresh.', 'ok');
  }
  if (rawJson == null) loadJson(SAMPLE_TROUBLE_BREWING);
  // the autosave held another project than the one this visit opened: it is
  // kept, not replaced
  if (saved && saved.script && saved.key && saved.key !== scriptKey) {
    const meta = Array.isArray(saved.script) && saved.script.find((e) => e && e.id === '_meta');
    keepRecent(saved.key, String((saved.options && saved.options.titleOverride) || (meta && meta.name) || 'Untitled'), saved);
  }
  booted = true;
  cloudStart(!incoming && !wikiKey, saved);

  // the back cover's pattern is a 1.4 MB tile plus a worker pass; fetch
  // and build it once the page is idle, so the first tab switch (and the
  // PDF, which always needs it) does not wait on it
  setTimeout(() => {
    // not on a metered or data-saving connection: the tab fetches it when opened
    const conn = navigator.connection || {};
    if (conn.saveData || /2g/.test(conn.effectiveType || '')) return;
    const warm = () => { if (options.exportOpts.pages.back) { seedBackColor(); backCanvas(options.back, requestRender); } };
    if (window.requestIdleCallback) window.requestIdleCallback(warm, { timeout: 4000 }); else warm();
  }, 3500);
}

/* The way back to the Script Builder. The roster goes as it was loaded, with
   the id of the builder script it came from, so the builder reopens that
   script instead of making a second one; `copy` sends no id, which makes a
   new script there. What was changed on the sheet stays on the sheet, and
   the reader is told so before leaving. */
function toBuilder(copy) {
  if (rawJson == null) { note('Load a script first.', 'err'); return; }
  const edits = [];
  if ((options.titleOverride || '').trim() || (options.authorOverride || '').trim()) edits.push('the title');
  const ch = Object.values(options.chars || {});
  if (ch.some((c) => c && c.hidden)) edits.push('hidden characters');
  if (ch.some((c) => c && (c.name || c.ability || c.team))) edits.push('renamed or reworded characters');
  if (edits.length && !confirm('Changed here and kept on this sheet only: ' + edits.join(', ') + '.\n\nThe Script Builder gets the script as it was loaded.')) return;
  const id = !copy && scriptKey.startsWith('builder:') ? scriptKey.slice(8) : null;
  try {
    localStorage.setItem(session.key('botc_builder_incoming'),
      JSON.stringify({ v: 2, id, script: withBootlegger(rawJson, options.bootlegger) }));
  } catch { note('Could not open the Script Builder. The browser blocked storage.', 'err'); return; }
  autosave(); // this sheet is what the builder's Fancy Scripts button comes back to
  window.open('script?from=fancy', '_blank');
}

/* a small handle for the console and the render harness: read or patch
   the options, load a script, jump to a page, select an element */
window.FancyScripts = {
  options: () => options,
  patch(p) { options = normalizeOptions(deepMerge(options, p)); pushHistory(); afterOptionsReplaced(); },
  load: (json, label) => loadJson(json, label),
  page(key) { currentKey = key; selectedId = ''; requestRender(); },
  pages: () => pages.map(pageKey),
  select: (id) => setSelected(id),
  render: () => render(),
  derived: () => derived,
  layouts: () => layouts,
  workerActive: () => pixelWorkerActive(),
};

boot();
