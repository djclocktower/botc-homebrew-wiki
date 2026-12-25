/* ============================================================================
   token-worker.js — Pyodide render engine for the Token Tool, in a Web Worker.
   Keeps the page responsive: all loading + rendering happens off the main
   thread. Boot is parallelized — toolkit files download while Pyodide inits.
   Protocol (postMessage):
     in:  {type:'init', index, tokBase}
     in:  {type:'preview', id, payload, opts, art:[{slug,url}]}
     in:  {type:'render',  id, payloads, opts, art:[{slug,url}]}
     out: {type:'status', state:'loading'|'ready'|'error', message}
     out: {type:'result', id, res} | {type:'fail', id, message}
   A preview asked for with opts.quick answers with res.bytes (an uncompressed
   PNG, an ArrayBuffer) instead of res.png (base64 of a proper one).
   ============================================================================ */
'use strict';

var pyodide = null, ready = false, bootErr = null;
var FSDIR = '/tok';
var artWritten = {};   // slug -> true once written to the FS
var queue = [];        // messages received before the engine is ready

function post(msg, transfer) { self.postMessage(msg, transfer || []); }

var PROXY_FETCH = 'https://botc-wiki-proxy.djclocktower.workers.dev/fetch?url=';

/* Python, numpy and Pillow with every file already compiled: the browser's
   Python keeps nothing between visits, so from source it compiled all of them
   at every opening. Made by migration/make-token-engine.mjs, which writes this
   line too. If it will not start, boot() starts the untouched archives
   beside it instead. */
var COMPILED = 'compiled-ddb0dd7d5c37/';

/* The engine is ~13 MB (Python, numpy, Pillow, the toolkit). Phone Chrome's
   HTTP cache is small and drops files that size quickly, so a phone was
   downloading all of it on every visit: five minutes on a slow connection.
   Cache Storage keeps it until the site's storage is cleared. Every fetch
   in this worker (Pyodide's own included, which is why this replaces
   self.fetch before Pyodide loads) checks it first for the engine's files.
   A pyodide file is keyed without its query (the numpy fallback asks with
   ?r=), a toolkit file by its ?v= version; the manifest and art are never
   kept. Without Cache Storage everything simply goes to the network. */
var ENGINE_CACHE = 'token-engine-v1';
var netFetch = self.fetch.bind(self);
function engineKey(url) {
  var u = new URL(url, self.location.href);
  if (u.origin !== self.location.origin) return null;
  if (u.pathname.indexOf('/assets/pyodide/') === 0) return u.origin + u.pathname;
  if (u.pathname.indexOf('/assets/tokens/') === 0 && /^\?v=/.test(u.search)) return u.origin + u.pathname + u.search;
  return null;
}
function urlOf(input) { return input instanceof Request ? input.url : String(input); }   // Pyodide passes a URL object
function engineFetch(input, init) {
  var key = self.caches && engineKey(urlOf(input));
  if (!key) return netFetch(input, init);
  return caches.open(ENGINE_CACHE).then(function (c) {
    return c.match(key).then(function (hit) {
      // Chrome keeps the engine's machine code only beside the copy in its
      // ordinary cache. Take that one if it is still there; this never
      // goes to the network.
      if (hit && /\.wasm$/.test(key)) {
        return netFetch(key, { cache: 'only-if-cached', mode: 'same-origin' })
          .then(function (r) { return r.ok ? r : hit; }, function () { return hit; });
      }
      if (hit) return hit;
      return netFetch(input, init).then(function (r) {
        if (r.ok) c.put(key, r.clone()).catch(function () {});
        return r;
      });
    });
  }, function () { return netFetch(input, init); });
}
var step = 'Loading…';
function loading(message) {
  step = message;
  if (!ready && !bootErr) post({ type: 'status', state: 'loading', message: message });
}
/* The engine's files are all asked for at once. Left to itself Pyodide asks
   for the wheels only when Python has started. Whoever wants one later gets
   the answer already on its way, or asks again if that one was lost. */
var early = {};
function ahead(url, init) {
  early[url] = engineFetch(url, init).then(function (r) {
    if (!r.ok) throw new Error(url + ' -> ' + r.status);
    if (/\.wasm$/.test(url)) return r;                 // compiled while it arrives
    return r.arrayBuffer().then(function (b) {
      loading(step);                                    // still moving: the page calls a silent step stuck
      return new Response(b, { headers: r.headers });
    });
  });
  early[url].catch(function () {});
  return early[url];
}
self.fetch = function (input, init) {
  var url = urlOf(input), p = early[url];
  if (!p) return engineFetch(input, init);
  delete early[url];
  return p.catch(function () { return engineFetch(input, init); });
};
/* The compiled engine works here, so what it replaced can go. */
function dropOldEngine() {
  if (!self.caches) return;
  caches.open(ENGINE_CACHE).then(function (c) {
    return c.keys().then(function (keys) {
      keys.forEach(function (req) {
        var p = new URL(req.url).pathname;
        if (p.indexOf('/assets/pyodide/') === 0 && !/\.wasm$/.test(p) && p.indexOf('/' + COMPILED) < 0) c.delete(req);
      });
    });
  }).catch(function () {});
}
/* A new toolkit version leaves the old one's files behind; drop them. */
function dropOldToolkit(v) {
  if (!self.caches) return;
  caches.open(ENGINE_CACHE).then(function (c) {
    return c.keys().then(function (keys) {
      keys.forEach(function (req) {
        var u = new URL(req.url);
        if (u.pathname.indexOf('/assets/tokens/') === 0 && u.search !== v) c.delete(req);
      });
    });
  }).catch(function () {});
}

function b64ToU8(b64) {
  var bin = atob(b64), u8 = new Uint8Array(bin.length);
  for (var i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
  return u8;
}
function looksLikeImage(u8) {
  if (u8.length < 12) return false;
  if (u8[0] === 0x89 && u8[1] === 0x50 && u8[2] === 0x4E && u8[3] === 0x47) return true;      // PNG
  if (u8[0] === 0xFF && u8[1] === 0xD8 && u8[2] === 0xFF) return true;                        // JPEG
  if (u8[0] === 0x52 && u8[1] === 0x49 && u8[8] === 0x57 && u8[9] === 0x45) return true;      // WEBP
  if (u8[0] === 0x47 && u8[1] === 0x49 && u8[2] === 0x46 && u8[3] === 0x38) return true;      // GIF
  return false;
}

function fetchBytes(url) {
  return fetch(url).then(function (r) {
    if (!r.ok) throw new Error(url + ' -> ' + r.status);
    return r.arrayBuffer();
  }).then(function (b) { return new Uint8Array(b); });
}

function fsMkdirp(path) {
  var parts = path.split('/'), cur = '';
  for (var i = 0; i < parts.length; i++) {
    if (!parts[i]) continue;
    cur += '/' + parts[i];
    try { pyodide.FS.mkdir(cur); } catch (e) { /* exists */ }
  }
}
function fsWrite(path, u8) {
  var dir = path.substring(0, path.lastIndexOf('/'));
  if (dir) fsMkdirp(dir);
  pyodide.FS.writeFile(path, u8);
}

/* loadPackage only LOGS a failed download, it never rejects, so a phone that
   dropped the numpy wheel went on to "No module named 'numpy'". Check what
   actually loaded. On a miss, fetch the wheel from a NEW address each try:
   the query string skips any copy the browser or Cloudflare kept, and Pyodide
   reads the package name off the #/file.whl fragment, which is never sent.
   A phone on Chrome kept failing numpy with "Failed to fetch" through two
   plain retries of the normal address. */
function loadPackages(index, dir, names) {
  var errs = [];
  function missingOf(list) {
    var have = Object.keys(pyodide.loadedPackages).join(' ').toLowerCase().split(' ');   // keyed 'Pillow'
    return list.filter(function (n) { return have.indexOf(n) < 0; });
  }
  function load(what) {
    return pyodide.loadPackage(what, { errorCallback: function (m) { errs.push(m); } });
  }
  return load(names).then(function () {
    var missing = missingOf(names);
    if (!missing.length) return;
    return fetch(index + dir + 'pyodide-lock.json', { cache: 'no-store' }).then(function (r) { return r.json(); })
      .then(function (lock) {
        var tries = 0;
        function again() {
          tries++;
          errs = [];
          return load(missing.map(function (n) {
            var f = lock.packages[n].file_name;
            return index + f + '?r=' + Date.now() + '#/' + f.split('/').pop();
          })).then(function () {
            missing = missingOf(missing);
            if (!missing.length) return;
            if (tries >= 3) throw new Error('Could not load ' + missing.join(', ') + (errs.length ? ': ' + errs.join(' ') : ''));
            return new Promise(function (res) { setTimeout(res, tries * 2000); }).then(again);
          });
        }
        return again();
      });
  });
}

/* Python with numpy and Pillow, from the compiled folder or, with dir '', the
   untouched archives. */
var engineLost = null;     // rejects the start in progress
/* Pyodide only logs an engine download that broke off, and then waits for good. */
var stream = WebAssembly.instantiateStreaming;
if (stream) WebAssembly.instantiateStreaming = function () {
  return stream.apply(WebAssembly, arguments).catch(function (e) {
    if (engineLost) engineLost(e);
    throw e;
  });
};
function startPython(index, dir) {
  var names = ['numpy', 'pillow'];
  early = {};
  loading('Downloading Python…');
  ahead(index + 'pyodide.asm.wasm');
  ahead(index + dir + 'python_stdlib.zip');
  ahead(index + dir + 'pyodide-lock.json').then(function (r) { return r.clone().json(); }).then(function (lock) {
    names.forEach(function (n) {
      var p = lock.packages[n], bytes = p.sha256.match(/../g).map(function (h) { return parseInt(h, 16); });
      ahead(index + p.file_name, { integrity: 'sha256-' + btoa(String.fromCharCode.apply(null, bytes)) });
    });
  }).catch(function () {});
  return new Promise(function (res, rej) {
    engineLost = rej;
    if (!self.loadPyodide) importScripts(index + 'pyodide.js');
    loadPyodide({ indexURL: index, stdLibURL: index + dir + 'python_stdlib.zip', lockFileURL: index + dir + 'pyodide-lock.json' })
      .then(function (py) {
        pyodide = py;
        loading('Loading numpy and Pillow…');
        return loadPackages(index, dir, names);
      })
      .then(function () { pyodide.runPython('import numpy, PIL.Image, PIL.ImageDraw, PIL.ImageFont, PIL.ImageFilter'); })
      .then(res, rej);
  }).then(function () { engineLost = null; });
}

/* ---- boot: toolkit downloads run in parallel with Pyodide init ---- */
function boot(cfg) {
  loading('Loading…');

  // Kick off ALL toolkit downloads immediately (network runs in parallel
  // with the WASM init below). Files are held in memory until the FS exists.
  var filesP = fetch(cfg.tokBase + 'manifest.json?_=' + Date.now())
    .then(function (r) { if (!r.ok) throw new Error('manifest -> ' + r.status); return r.json(); })
    .then(function (man) {
      var v = man.v ? ('?v=' + encodeURIComponent(man.v)) : '';
      if (v) dropOldToolkit(v);
      return Promise.all(man.files.map(function (rel) {
        return fetchBytes(cfg.tokBase + rel + v).then(function (u8) { return { rel: rel, u8: u8 }; });
      }));
    });

  var pyP = startPython(cfg.index, COMPILED).then(dropOldEngine, function (err) {
    console.error('The compiled engine did not start; trying the original.', err);
    return startPython(cfg.index, '');
  });

  Promise.all([pyP, filesP]).then(function (both) {
    var files = both[1];
    loading('Starting the token maker…');
    try { pyodide.FS.mkdir(FSDIR); } catch (e) {}
    files.forEach(function (f) { fsWrite(FSDIR + '/' + f.rel, f.u8); });
    try { pyodide.FS.mkdir(FSDIR + '/art'); } catch (e) {}
    pyodide.runPython(
      "import os, sys\n" +
      "os.chdir('" + FSDIR + "')\n" +
      "if '" + FSDIR + "' not in sys.path: sys.path.insert(0,'" + FSDIR + "')\n" +
      "import web_render"
    );
    ready = true;
    post({ type: 'status', state: 'ready', message: 'Ready' });
    var q = queue; queue = [];
    q.forEach(handle);
  }).catch(function (err) {
    bootErr = err;
    post({ type: 'status', state: 'error', message: String(err && err.message || err) });
    var q = queue; queue = [];
    q.forEach(function (m) { if (m.id != null) post({ type: 'fail', id: m.id, message: 'Renderer failed to load.' }); });
  });
}

/* ---- art: fetch into the virtual FS (skips slugs already written) ---- */
function ensureArt(list) {
  var todo = (list || []).filter(function (a) { return a && a.slug && !artWritten[a.slug]; });
  return Promise.all(todo.map(function (a) {
    return fetchBytes(a.url).then(function (u8) {
      fsWrite(FSDIR + '/art/' + a.slug + '.png', u8);
      artWritten[a.slug] = true;
    }).catch(function (e) { /* the renderer skips it and names it (notes.skipped) */ });
  }));
}

/* The bytes of the quick preview just drawn, copied out of Python once and
   handed to the page without another copy. */
function takeQuick() {
  var b = pyodide.globals.get('web_render').take_quick(), view = b.getBuffer('u8');
  try { return view.data.slice().buffer; } finally { view.release(); b.destroy(); }
}

function pyCall(fn, argsJson, optsJson) {
  var mod = pyodide.globals.get('web_render');
  var out = mod[fn](argsJson, optsJson);
  return JSON.parse(out);
}

/* Letters none of the token fonts has (Chinese, Japanese, Korean, a symbol)
   are drawn here, with a font the reader's device already has, and handed to
   Python as pictures: see assets/tokens/glyphs.py. A device with no font for
   one draws its "missing" box; that is not handed over, and Python reports
   the character instead. A failure here costs those letters only. */
var GLYPH_REF = 160;                       // REF in glyphs.py
var GLYPH_FONT = { name: '700 160px serif', ability: '160px sans-serif', reminder: '600 160px sans-serif' };
function drawGlyph(ctx, side, c) {
  var o = side / 4, base = side * 5 / 8;   // where the letter starts, and its baseline
  ctx.clearRect(0, 0, side, side);
  ctx.fillText(c, o, base);
  var px = ctx.getImageData(0, 0, side, side).data;
  var x0 = side, y0 = side, x1 = -1, y1 = -1, x, y;
  for (y = 0; y < side; y++) for (x = 0; x < side; x++) {
    if (!px[(y * side + x) * 4 + 3]) continue;
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  var w = Math.max(0, x1 - x0 + 1), h = Math.max(0, y1 - y0 + 1), a = new Uint8Array(w * h);
  for (y = 0; y < h; y++) for (x = 0; x < w; x++) a[y * w + x] = px[((y + y0) * side + x + x0) * 4 + 3];
  return { w: w, h: h, left: w ? x0 - o : 0, top: h ? y0 - base : 0, adv: ctx.measureText(c).width, a: a };
}
function sameGlyph(a, b) {
  return a.w === b.w && a.h === b.h && a.a.every(function (v, i) { return v === b.a[i]; });
}
function supplyGlyphs(payloads) {
  try {
    var items = [];
    (payloads || []).forEach(function (p) {
      items.push({ role: 'name', text: p.name }, { role: 'ability', text: p.ability });
      (p._rem || []).forEach(function (r) { items.push({ role: 'reminder', text: r.text }); });
      if (p._remText) items.push({ role: 'reminder', text: p._remText });
    });
    var mod = pyodide.globals.get('web_render');
    var need = JSON.parse(mod.missing_glyphs(JSON.stringify(items)));
    if (!need.length || typeof OffscreenCanvas === 'undefined') return;
    var side = GLYPH_REF * 3, ctx = new OffscreenCanvas(side, side).getContext('2d', { willReadFrequently: true });
    var list = [], parts = [], size = 0, box = {};
    need.forEach(function (g) {
      ctx.font = GLYPH_FONT[g.role];
      if (!box[g.role]) box[g.role] = drawGlyph(ctx, side, '\u0378');   // no such letter
      var d = drawGlyph(ctx, side, g.c);
      if (sameGlyph(d, box[g.role])) return;
      list.push({ role: g.role, c: g.c, w: d.w, h: d.h, left: d.left, top: d.top, adv: d.adv });
      parts.push(d.a); size += d.a.length;
    });
    var all = new Uint8Array(size), at = 0;
    parts.forEach(function (a) { all.set(a, at); at += a.length; });
    fsWrite(FSDIR + '/_glyphs.bin', all);
    mod.add_glyphs(JSON.stringify(list), FSDIR + '/_glyphs.bin');
  } catch (e) { console.error(e); }
}

/* try direct fetch, then the wiki proxy (if deployed); validate it's a real image */
function fetchExternalArt(url) {
  function attempt(u) {
    return fetch(u).then(function (r) {
      if (!r.ok) throw new Error('http ' + r.status);
      return r.arrayBuffer();
    }).then(function (b) {
      var u8 = new Uint8Array(b);
      if (!looksLikeImage(u8)) throw new Error('not an image');
      return u8;
    });
  }
  return attempt(url).catch(function () {
    return attempt(PROXY_FETCH + encodeURIComponent(url));
  });
}

function handle(m) {
  if (m.type === 'preview') {
    ensureArt(m.art).then(function () {
      try {
        supplyGlyphs([m.payload]);
        var res = pyCall('web_preview', JSON.stringify(m.payload), JSON.stringify(m.opts));
        if (m.opts.quick && !res.error) res.bytes = takeQuick();
        post({ type: 'result', id: m.id, res: res }, res.bytes ? [res.bytes] : []);
      } catch (e) { post({ type: 'fail', id: m.id, message: String(e && e.message || e) }); }
    });
  } else if (m.type === 'render') {
    ensureArt(m.art).then(function () {
      try {
        supplyGlyphs(m.payloads);
        var res = pyCall('web_sheets', JSON.stringify(m.payloads), JSON.stringify(m.opts));
        post({ type: 'result', id: m.id, res: res });
      } catch (e) { post({ type: 'fail', id: m.id, message: String(e && e.message || e) }); }
    });
  } else if (m.type === 'asset') {
    try {
      var pth = FSDIR + '/custom/' + m.kind + '.png';
      fsWrite(pth, b64ToU8(m.b64));
      var mod = pyodide.globals.get('web_render');
      var r = JSON.parse(mod.set_asset(m.kind, pth));
      post({ type: 'result', id: m.id, res: r });
    } catch (e) { post({ type: 'fail', id: m.id, message: String(e && e.message || e) }); }
  } else if (m.type === 'geometry') {
    try {
      var modg = pyodide.globals.get('web_render');
      post({ type: 'result', id: m.id, res: JSON.parse(modg.geometry()) });
    } catch (e) { post({ type: 'fail', id: m.id, message: String(e && e.message || e) }); }
  } else if (m.type === 'assetClear') {
    try {
      var mod2 = pyodide.globals.get('web_render');
      var r2 = JSON.parse(mod2.clear_asset(m.kind));
      post({ type: 'result', id: m.id, res: r2 });
    } catch (e) { post({ type: 'fail', id: m.id, message: String(e && e.message || e) }); }
  } else if (m.type === 'artBytes') {
    try {
      fsWrite(FSDIR + '/art/' + m.slug + '.png', b64ToU8(m.b64));
      artWritten[m.slug] = true;
      post({ type: 'result', id: m.id, res: { ok: true } });
    } catch (e) { post({ type: 'fail', id: m.id, message: String(e && e.message || e) }); }
  } else if (m.type === 'fetchArt') {
    var ok = [], failed = [];
    Promise.all((m.list || []).map(function (a) {
      return fetchExternalArt(a.url).then(function (u8) {
        fsWrite(FSDIR + '/art/' + a.slug + '.png', u8);
        artWritten[a.slug] = true;
        ok.push(a.slug);
      }).catch(function () { failed.push(a.slug); });
    })).then(function () {
      post({ type: 'result', id: m.id, res: { ok: ok, failed: failed } });
    });
  }
}

/* An error Pyodide throws from inside one of its own callbacks rejects a
   promise nobody awaits, and boot() then waits for good: the page sat on
   "Loading…" with no message. Before the engine is ready, any such error is
   the boot failing, so say so. */
self.addEventListener('unhandledrejection', function (e) {
  if (ready || bootErr) return;
  if (engineLost) { engineLost(e.reason); return; }
  bootErr = e.reason || new Error('unknown error');
  post({ type: 'status', state: 'error', message: String(bootErr && bootErr.message || bootErr) });
});

self.onmessage = function (e) {
  var m = e.data || {};
  if (m.type === 'init') { boot(m); return; }
  if (bootErr) { if (m.id != null) post({ type: 'fail', id: m.id, message: 'Renderer failed to load.' }); return; }
  if (!ready) { queue.push(m); return; }
  handle(m);
};
