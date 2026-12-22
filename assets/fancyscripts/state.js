/* Fancy Scripts — what every part of the page shares.
 *
 * The open script, the options, the selection and the page being shown,
 * plus the uploaded images and fonts. State is the truth and the DOM is a
 * view of it. Everything reads these names as plain imports; only set()
 * writes them (an import cannot be assigned to).
 *
 * Uploaded files live in the ASSET STORE (a Map of id → data URL) and are
 * referenced from the options as 'asset:<id>', so an undo snapshot is a
 * few KB of JSON rather than a megabyte of PNG; the design file and the
 * autosave carry the store alongside.
 */

import { normalizeOptions, pathIn } from './script.js';
import { requestRender } from './page.js';
import { setAssetResolver } from './elements.js';
import { fontsChanged } from './util.js';
import { designOutbox } from './pending.js';

export const $ = (id) => document.getElementById(id);

/* ── state ── */
export let session = null; // who is signed in, and this account's storage keys
export let outbox = null;
export let options = normalizeOptions({});
export let rawJson = null;
export let sourceLabel = '';
export let scriptKey = '';
export let parsed = { meta: { name: 'Untitled Script', author: '' }, characters: [], warnings: [] };
export let derived = parsed;
export let currentKey = 'front:0'; // which page the preview shows
export let pages = [];
export let layouts = {};
export let selectedId = ''; // the selected draggable ('el:title', 'custom:x', 'back:2')
export let lastScale = 1; // preview scale, for mapping drag pointer px to sheet px
export let zoom = 'fit'; // 'fit' | number
export let charSel = ''; // the character the Characters panel edits
export let charFilter = ''; // the Characters card's search text
export let booted = false;
export let hasWork = false; // the open project holds edits worth keeping
export let backColorSeeded = false; // see seedBackColor()
export let elementPanelStale = true; // see buildElementPanel()

export function set(p) {
  if ('options' in p) options = p.options;
  if ('rawJson' in p) rawJson = p.rawJson;
  if ('sourceLabel' in p) sourceLabel = p.sourceLabel;
  if ('scriptKey' in p) scriptKey = p.scriptKey;
  if ('parsed' in p) parsed = p.parsed;
  if ('derived' in p) derived = p.derived;
  if ('currentKey' in p) currentKey = p.currentKey;
  if ('pages' in p) pages = p.pages;
  if ('layouts' in p) layouts = p.layouts;
  if ('selectedId' in p) selectedId = p.selectedId;
  if ('lastScale' in p) lastScale = p.lastScale;
  if ('zoom' in p) zoom = p.zoom;
  if ('charSel' in p) charSel = p.charSel;
  if ('charFilter' in p) charFilter = p.charFilter;
  if ('backColorSeeded' in p) backColorSeeded = p.backColorSeeded;
  if ('booted' in p) booted = p.booted;
  if ('hasWork' in p) hasWork = p.hasWork;
  if ('elementPanelStale' in p) elementPanelStale = p.elementPanelStale;
}

/* ?snap=1 in a frame of this site (assets/script-image.js): the page draws a
   wiki script's stored images and does nothing else. It opens the design
   saved with the script, or the default one, and never the reader's own; it
   reads and keeps nothing of theirs. */
export const SNAP = (() => {
  try { return new URLSearchParams(location.search).has('snap') && window.parent !== window && !!window.parent.location.origin; } catch { return false; }
})();
export async function openSession() {
  session = await window.BotcData.toolSession();
  outbox = await designOutbox(session.owner).catch(() => null);
}
export const writeHeaders = () => ({ 'Content-Type': 'application/json', 'X-Tool-Owner': session.owner });

/* a key or a name cut to length, never in the middle of an emoji: the half
   left behind cannot be put in an address */
export const cutText = (s, n) => s.slice(0, n).replace(/[\uD800-\uDBFF]$/, '');

/* the asset store */
export const assets = new Map();
let assetSeq = 1;
export function addAsset(dataUrl) {
  const id = 'a' + (assetSeq++).toString(36) + Math.random().toString(36).slice(2, 6);
  assets.set(id, dataUrl);
  return 'asset:' + id;
}
export function resolveAsset(ref) {
  const s = String(ref || '');
  return s.startsWith('asset:') ? (assets.get(s.slice(6)) || '') : s;
}
setAssetResolver(resolveAsset);

/* uploaded fonts: family → data URL (registered as @font-face rules in a
   <style>, which is what lets html-to-image embed them in an export —
   a FontFace object added by script is invisible to it) */
export const uploadedFonts = new Map();
/* A design can come from anywhere (a file, or one saved with a published
   script and shown to every reader), and both of these end up inside CSS:
   only a plain base64 data: URL and a plain family name are let through. */
const DATA_URL = /^data:[\w.+\/-]*;base64,[A-Za-z0-9+\/=]+$/;
export const isDataUrl = (v, kind) => typeof v === 'string' && DATA_URL.test(v) && (!kind || v.startsWith('data:' + kind));
export function clearFonts() {
  uploadedFonts.clear();
  for (const tag of document.querySelectorAll('style[data-fs-font]')) tag.remove();
}
/* a font file the reader picked: named after the file, in every font list */
export function addFontFile(file, dataUrl) {
  const family = file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').replace(/[^\w \-]/g, '').trim() || 'Uploaded font';
  registerFont(family, dataUrl);
  return family;
}
export function registerFont(family, dataUrl) {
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

/* ── option paths ── */
export const getPath = (path) => pathIn(options, path);
export function setPath(path, value) {
  const keys = path.split('.');
  let o = options;
  for (let i = 0; i < keys.length - 1; i++) {
    if (o[keys[i]] == null || typeof o[keys[i]] !== 'object') o[keys[i]] = {};
    o = o[keys[i]];
  }
  o[keys[keys.length - 1]] = value;
}
