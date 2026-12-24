/* Fancy Scripts — shared helpers for the page renderers.
 *
 * DOM builders, colour math and the word-wrap measurer that sheet.js,
 * night.js, back.js and elements.js all need. Browser-only (canvas + DOM);
 * script.js stays pure and imports nothing from here.
 */

import { previewIcon, PLACEHOLDER_ICON } from './script.js';

export const px = (v) => v + 'px';
export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/* The density at which a measured layout fills its room. `ratioAt(d)` is
   room ÷ the height the content needs when drawn at density d. Rows re-wrap
   as the type shrinks, so that height is a step function of d and a few
   rounds of d = ratio can stop on the wrong side of a step — on a long
   two-column night sheet they stopped at a density that needed 94 em of an
   86 em page, and the list ran off the bottom. So the rounds are followed by
   a check: while it does not fit (ratio < d), step down. */
export function solveFit(ratioAt, lo, hi) {
  let fit = 1;
  for (let i = 0; i < 4; i++) {
    const f = clamp(ratioAt(fit), lo, hi);
    if (Math.abs(f - fit) < 0.002) { fit = f; break; }
    fit = f;
  }
  for (let i = 0; i < 60 && fit > lo && ratioAt(fit) < fit - 1e-6; i++) fit = Math.max(lo, fit * 0.98);
  return fit;
}

/* Which copy of a wiki icon the renderers draw: the 192px twin for the
   preview, the original for an export (app.js flips this around
   renderPageNode when ctx.forExport). See previewIcon in script.js. */
let hiresIcons = false;
export function setHiresIcons(on) { hiresIcons = !!on; }
export function drawIcon(url) { return hiresIcons ? url : previewIcon(url); }

/* tiny element builder: tag, style object, then children (nodes/strings) */
export function el(tag, style, ...children) {
  const n = document.createElement(tag);
  if (style) Object.assign(n.style, style);
  for (const c of children) {
    if (c == null) continue;
    n.append(c);
  }
  return n;
}

export function img(src, style, alt) {
  const n = document.createElement('img');
  n.src = src;
  n.alt = alt || '';
  n.draggable = false;
  n.decoding = 'async';
  if (style) Object.assign(n.style, style);
  return n;
}

/* an icon <img> that falls back to the placeholder when its art 404s.
   Decoded synchronously: the preview rebuilds these nodes on every change
   and an async decode paints them blank for a frame or two first. */
export function iconImg(src, style, alt) {
  const n = img(src, style, alt);
  n.crossOrigin = 'anonymous';
  n.decoding = 'sync';
  n.addEventListener('error', () => {
    if (n.src !== PLACEHOLDER_ICON) n.src = PLACEHOLDER_ICON;
  });
  return n;
}

/* The names of every real CSS property, for a capture: the browser's own list
   without the --variables, which are inherited by every element and are
   already worked into the real properties' computed values. Read off the
   browser, never kept by hand, so a renderer may use any property it likes.
   undefined (the library's own full list) if the browser lists none. */
export function realProperties(style = getComputedStyle(document.documentElement)) {
  const names = Array.from(style).filter((name) => !name.startsWith('--'));
  return names.length ? names : undefined;
}

/* logos and title images that failed to load (a dead _meta.logo URL): the
   pages draw the script's name instead, and an export says so */
export const failedArt = new Set();

/* ── colour ──────────────────────────────────────────────────────────── */
export function hexToRgb(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function rgbToHex(r, g, b) {
  const to = (v) => Math.round(clamp(v, 0, 255)).toString(16).padStart(2, '0');
  return '#' + to(r) + to(g) + to(b);
}

/* hex → {h (deg), s, l} */
export function rgbToHsv(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let h = 0;
  if (d) {
    h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h *= 60;
  }
  return { h, s: mx ? d / mx : 0, v: mx };
}
export function hsvToRgb(h, s, v) {
  h = ((h % 360) + 360) % 360;
  const c = v * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = v - c;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x]
    : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return [(r + m) * 255, (g + m) * 255, (b + m) * 255];
}

export function hexHsl(hex) {
  const rgb = hexToRgb(hex);
  if (!rgb) return null;
  const r = rgb[0] / 255, g = rgb[1] / 255, b = rgb[2] / 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
  const l = (mx + mn) / 2;
  const d = mx - mn;
  let h = 0, s = 0;
  if (d) {
    s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
    h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h *= 60;
  }
  return { h, s, l };
}

export function hslToHex(h, s, l) {
  h = (((h % 360) + 360) % 360) / 360;
  s = clamp(s, 0, 1); l = clamp(l, 0, 1);
  const chan = (p, q, t) => {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  let r, g, b;
  if (!s) r = g = b = l;
  else {
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    r = chan(p, q, h + 1 / 3);
    g = chan(p, q, h);
    b = chan(p, q, h - 1 / 3);
  }
  return rgbToHex(r * 255, g * 255, b * 255);
}

/* HSL lightness shift for building embossed title gradients from any colour */
export function shade(hex, dl) {
  const c = hexHsl(hex);
  if (!c) return hex;
  return hslToHex(c.h, c.s, c.l + dl);
}

/* is this colour dark enough that light text should sit on it? */
export function isDark(hex) {
  const rgb = hexToRgb(hex);
  if (!rgb) return true;
  return (0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) / 255 < 0.55;
}

/* ── text measurement ──────────────────────────────────────────────────
   Word-wrap line counts are computed with canvas measureText in the real
   fonts, which is what lets the layout know a row's height before it is
   drawn. Memoised: a slider drag re-measures the same 25 abilities sixty
   times a second otherwise, and measureText is the one cost in a render
   that scales with the script. The cache is dropped when the fonts
   arrive (fontsChanged()), since every width moves then. */
let measureCtx = null;
let wrapCache = new Map();
const WRAP_CACHE_MAX = 6000;

function ctx2d() {
  if (!measureCtx) measureCtx = document.createElement('canvas').getContext('2d');
  return measureCtx;
}

/* every face the sheets measure with */
export function warmFonts() {
  return Promise.all(['LHF Unlovable', 'Dumbledor', 'Goudy Old Style', 'Trade Gothic', 'Trade Gothic Bold Condensed', 'OptimusPrinceps']
    .map((f) => document.fonts.load(`16px "${f}"`).catch(() => {})));
}
export function fontsChanged() {
  wrapCache = new Map();
  widthCache = new Map();
}

let widthCache = new Map();
export function textWidth(text, font) {
  const key = font + '' + text;
  let w = widthCache.get(key);
  if (w == null) {
    const c = ctx2d();
    if (!c) return text.length * 8;
    c.font = font;
    w = c.measureText(text).width;
    if (widthCache.size > WRAP_CACHE_MAX * 4) widthCache = new Map();
    widthCache.set(key, w);
  }
  return w;
}

/* Where a word may break besides its spaces: between Chinese, Japanese and
   Korean characters, which are written without any. A browser wraps them
   one character at a time, so the counters below must too, or a row is
   sized for one line and drawn on five. */
const CJK = '\\u2E80-\\u9FFF\\uAC00-\\uD7AF\\uF900-\\uFAFF\\uFF00-\\uFFEF';
const CJK_ANY = new RegExp('[' + CJK + ']');
const CJK_PIECES = new RegExp('[' + CJK + ']|[^' + CJK + ']+', 'g');
export function breakPieces(word) {
  return CJK_ANY.test(word) ? word.match(CJK_PIECES) : [word];
}

/* how many lines `text` takes at `maxW` px in `font` (a CSS font shorthand) */
export function wrappedLineCount(text, font, maxW) {
  if (!text || !text.trim()) return 1;
  // a line break typed into the text is kept (the sheet draws it pre-line)
  if (text.includes('\n')) return text.split('\n').reduce((n, part) => n + wrappedLineCount(part, font, maxW), 0);
  const key = font + '' + Math.round(maxW) + '' + text;
  const hit = wrapCache.get(key);
  if (hit != null) return hit;
  const words = text.split(/\s+/).filter(Boolean);
  let lines = 1;
  let line = '';
  for (const word of words) {
    const pieces = breakPieces(word);
    for (let i = 0; i < pieces.length; i++) {
      const w = pieces[i];
      const trial = line ? line + (i ? '' : ' ') + w : w;
      if (line && textWidth(trial, font) > maxW) {
        lines++;
        line = w;
      } else {
        line = trial;
      }
      // alone on its line and still too wide (a link, a run of letters
      // with no space): it breaks inside itself, as the sheet draws it
      if (line === w) {
        const ww = textWidth(w, font);
        if (ww > maxW) {
          const extra = Math.ceil(ww / maxW) - 1;
          lines += extra;
          line = w.slice(Math.floor(w.length * extra * maxW / ww));
        }
      }
    }
  }
  if (wrapCache.size > WRAP_CACHE_MAX) wrapCache = new Map();
  wrapCache.set(key, lines);
  return lines;
}

/* the same for text made of runs in different fonts — the night sheet's
   reminders mix Trade Gothic with bold info tokens. `runs` is [{s, font}]
   (a run may hold several words); a run may also carry `ls`, a letter
   spacing in px (canvas measureText knows nothing of CSS letter-spacing),
   or be a fixed-width box `{w}` that is never split (a reminder dot drawn
   as a circle rather than a glyph). `restW` is the width of every line
   after the first, when a hanging indent makes it narrower. */
export function wrappedRunLineCount(runs, maxW, baseFont, restW) {
  const rest = restW == null ? maxW : restW;
  const key = runs.map((r) => (r.w != null ? '#' + r.w.toFixed(2) : r.font + '' + (r.ls || 0) + '' + r.s)).join('') +
    '' + Math.round(maxW) + '' + Math.round(rest);
  const hit = wrapCache.get(key);
  if (hit != null) return hit;
  const space = textWidth(' ', baseFont);
  let lines = 1;
  let x = 0;
  let pendingSpace = false;
  const place = (w) => {
    const need = (pendingSpace && x > 0 ? space : 0) + w;
    if (x > 0 && x + need > (lines === 1 ? maxW : rest)) {
      lines++;
      x = w;
    } else {
      x += need;
    }
    // wider than a whole line by itself: it breaks inside itself
    const full = lines === 1 ? maxW : rest;
    if (x === w && w > full && rest > 0) {
      const extra = Math.ceil((w - full) / rest);
      lines += extra;
      x = Math.max(0, w - full - (extra - 1) * rest);
    }
    pendingSpace = false;
  };
  for (const r of runs) {
    if (r.w != null) { place(r.w); continue; }
    const parts = r.s.split(/(\s+)/);
    for (const p of parts) {
      if (!p) continue;
      if (/^\s+$/.test(p)) { pendingSpace = true; continue; }
      for (const q of breakPieces(p)) place(textWidth(q, r.font) + (r.ls || 0) * q.length);
    }
  }
  if (wrapCache.size > WRAP_CACHE_MAX) wrapCache = new Map();
  wrapCache.set(key, lines);
  return lines;
}

/* ── icon ink normalization ─────────────────────────────────────────────
   Source icon files have wildly inconsistent transparent padding (official
   and homebrew alike). Measure each icon's alpha bounding box once and
   scale/recentre so every icon's INK occupies the same visual size. */
export const ICON_IDENTITY = { s: 1, dx: 0, dy: 0 };
const iconInkCache = new Map();
const iconInkPending = new Set();

/* Keyed by the preview twin whichever copy is drawn: the ink's bounding box
   is the same fraction of either, and measuring the twin means an export
   never waits on, or disagrees with, a measurement of the original. */
export function iconFit(url) {
  return iconInkCache.get(previewIcon(url)) || ICON_IDENTITY;
}

function measureInk(image) {
  const nw = image.naturalWidth, nh = image.naturalHeight;
  if (!nw || !nh) return ICON_IDENTITY;
  const w = Math.max(8, Math.min(nw, 140));
  const h = Math.max(8, Math.min(nh, 140));
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  if (!ctx) return ICON_IDENTITY;
  ctx.drawImage(image, 0, 0, w, h);
  const d = ctx.getImageData(0, 0, w, h).data;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      if (d[(y * w + x) * 4 + 3] > 26) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
  if (x1 < 0) return ICON_IDENTITY;
  const maxDim = Math.max(nw, nh);
  const rw = nw / maxDim, rh = nh / maxDim; // object-fit: contain content box
  const fx = ((x1 - x0 + 1) / w) * rw;
  const fy = ((y1 - y0 + 1) / h) * rh;
  const span = Math.max(fx, fy);
  const s = clamp(0.88 / span, 0.85, 1.35);
  const cx = ((x0 + x1 + 1) / 2 / w - 0.5) * rw;
  const cy = ((y0 + y1 + 1) / 2 / h - 0.5) * rh;
  return { s, dx: -cx * s, dy: -cy * s };
}

/* measurements land one per image load, each a frame apart, and a page
   rebuilt twenty times in a row re-creates twenty sets of <img> nodes
   (which then have to decode again — the blank flash). So the re-render
   is asked for ONCE, shortly after the last measurement of a burst. */
let inkNotifyTimer = null;
export function normalizeIcons(urls, requestRender) {
  for (const raw of urls) {
    const u = previewIcon(raw);
    if (!u || iconInkCache.has(u) || iconInkPending.has(u)) continue;
    iconInkPending.add(u);
    const image = new Image();
    image.crossOrigin = 'anonymous';
    const done = (fit) => {
      iconInkPending.delete(u);
      iconInkCache.set(u, fit);
      if (requestRender) {
        clearTimeout(inkNotifyTimer);
        inkNotifyTimer = setTimeout(requestRender, iconInkPending.size ? 80 : 0);
      }
    };
    image.onload = () => {
      try { done(measureInk(image)); } catch { done(ICON_IDENTITY); }
    };
    image.onerror = () => done(ICON_IDENTITY);
    image.src = u;
  }
}

export const inkTransform = (f) =>
  `translate(${(f.dx * 100).toFixed(2)}%, ${(f.dy * 100).toFixed(2)}%) scale(${f.s.toFixed(3)})`;

/* the CSS filter for an icon: its drop shadow at `strength` and the chosen
   effect. Returned as one string so every icon on every page agrees. */
export function iconFilter(effect, strength, ed) {
  const f = [];
  if (effect === 'grayscale') f.push('grayscale(1)');
  else if (effect === 'sepia') f.push('sepia(0.75) saturate(0.9)');
  else if (effect === 'engraved') f.push('grayscale(1) contrast(1.35) brightness(0.92)');
  else if (effect === 'vivid') f.push('saturate(1.35) contrast(1.08)');
  if (strength > 0) {
    const a = clamp(0.42 * strength, 0, 0.9);
    f.push(`drop-shadow(${ed(0.05)}px ${ed(0.13 * strength)}px ${ed(0.2 * strength)}px rgba(32, 20, 8, ${a.toFixed(2)}))`);
  }
  return f.join(' ') || 'none';
}

/* ── logos, trimmed to their ink ────────────────────────────────────────
   A script's logo often sits in a big transparent margin, so it drew small
   in its box and the skull and flourishes, placed against the box, stood
   off from the picture. trimmedArt(url) hands back the URL as given the
   first time, crops the margin off a copy once the image has loaded, and
   asks for one re-render (onArtTrimmed) to draw the copy. An image that
   cannot be read (a tainted canvas) or has no margin is drawn as it is. */
const trimCache = new Map();
const trimAspect = new Map(); // width / height, under the URL and the trimmed copy
let trimNotify = null;
export function artAspectOf(url) { return trimAspect.get(url) || 0; }
export function onArtTrimmed(fn) { trimNotify = fn; }
export function trimmedArt(url) {
  if (!url || /^data:image\/svg/.test(url)) return url;
  const got = trimCache.get(url);
  if (got !== undefined) return got || url;
  trimCache.set(url, '');
  const image = new Image();
  image.crossOrigin = 'anonymous';
  image.onload = () => {
    let out = '';
    try { out = trimImage(image); } catch { out = ''; }
    trimCache.set(url, out);
    if (out) {
      const probe = new Image();
      probe.onload = () => {
        const a = probe.naturalWidth / probe.naturalHeight;
        trimAspect.set(url, a); trimAspect.set(out, a);
        if (trimNotify) trimNotify();
      };
      probe.src = out;
      return;
    }
    if (image.naturalHeight) trimAspect.set(url, image.naturalWidth / image.naturalHeight);
  };
  image.src = url;
  return url;
}

function trimImage(image) {
  const nw = image.naturalWidth, nh = image.naturalHeight;
  if (!nw || !nh) return '';
  // find the ink on a small copy, then crop the full-size one
  const k = Math.min(1, 300 / Math.max(nw, nh));
  const w = Math.max(1, Math.round(nw * k)), h = Math.max(1, Math.round(nh * k));
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(image, 0, 0, w, h);
  const d = g.getImageData(0, 0, w, h).data;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      if (d[(y * w + x) * 4 + 3] > 16) {
        if (x < x0) x0 = x; if (x > x1) x1 = x;
        if (y < y0) y0 = y; if (y > y1) y1 = y;
      }
  if (x1 < 0) return '';
  // one sample of slack each way, so a soft edge is not cut
  x0 = Math.max(0, x0 - 1); y0 = Math.max(0, y0 - 1); x1 = Math.min(w - 1, x1 + 1); y1 = Math.min(h - 1, y1 + 1);
  if ((x1 - x0 + 1) * (y1 - y0 + 1) > w * h * 0.94) return '';
  const sx = (x0 / w) * nw, sy = (y0 / h) * nh, sw = ((x1 - x0 + 1) / w) * nw, sh = ((y1 - y0 + 1) / h) * nh;
  const s = Math.min(1, 1600 / Math.max(sw, sh));
  const out = document.createElement('canvas');
  out.width = Math.max(1, Math.round(sw * s)); out.height = Math.max(1, Math.round(sh * s));
  out.getContext('2d').drawImage(image, sx, sy, sw, sh, 0, 0, out.width, out.height);
  return out.toDataURL('image/png');
}

/* the ink of one line of text, swashes included, in px from the left of
   its advance box: {left, right, width}. A swash font's tails reach well
   past the advance box, which is all a DOM box ever measures. */
export function textInk(text, font) {
  const c = ctx2d();
  if (!c) return null;
  c.font = font;
  const m = c.measureText(text);
  const left = -(m.actualBoundingBoxLeft || 0), right = m.actualBoundingBoxRight || m.width;
  return { left, right, width: m.width };
}
