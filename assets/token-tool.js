/* ============================================================================
   token-tool.js — Token Tool for botchomebrew.wiki (v3: per-token editing)
   The Pyodide renderer lives in a Web Worker (assets/token-worker.js).
   v3 adds: adjustment sliders (icon/name/ability/leaves/flower/reminders),
   editable globally ("All Tokens") or per token, plus count steppers for
   multiples of character and reminder tokens. Defaults are pixel-identical
   to the desktop pipeline.
   ============================================================================ */
(function () {
  'use strict';

  var ROOT = new URL('.', location.href).href;
  var SET_KEY = 'botc_token_set';
  var ADJ_KEY = 'botc_token_adj_v1';
  var PAPER_KEY = 'botc_token_paper';

  /* ---- engine (Web Worker): after the character list, never before it ----
     On a first visit its ~13 MB shared the line with the list, which then took
     half a minute to appear on slow 4G. It starts as soon as the list has
     arrived or failed (see the init at the end), at once when this browser
     already keeps the engine, and after ENGINE_WAIT whatever happened. */
  var ENGINE_WAIT = 15000;
  var ENGINE_KEPT = ROOT + 'assets/pyodide/pyodide.asm.wasm';   // token-worker.js keeps it in Cache Storage
  var worker = new Worker('assets/token-worker.js');
  var engineStarted = false;
  function startEngine() {
    if (engineStarted) return;
    engineStarted = true;
    worker.postMessage({
      type: 'init',
      index: ROOT + 'assets/pyodide/',
      tokBase: ROOT + 'assets/tokens/'
    });
  }
  setTimeout(startEngine, ENGINE_WAIT);
  if (window.caches) caches.match(ENGINE_KEPT).then(function (hit) { if (hit) startEngine(); }).catch(function () {});

  var pyReady = false, engineErr = null;
  /* The engine is ~17 MB on first use. A step that makes no progress for two
     minutes is said out loud, naming the step, instead of "Loading…" forever.
     Loading carries on behind the message and clears it if it finishes. */
  var loadStage = 'Loading…', stallTimer = 0, stalled = false;
  function watchStall() {
    clearTimeout(stallTimer);
    stallTimer = setTimeout(function () {
      if (pyReady || engineErr) return;
      stalled = true;
      showMsg('err', 'The token maker is stuck on "' + esc(loadStage) + '". A slow connection can take a few minutes; if nothing changes, <a href="" onclick="location.reload();return false">reload the page</a>. If it keeps happening, tell DJ which step it stops on.');
    }, 120000);
  }
  watchStall();
  var pending = {}, reqSeq = 0;
  function callWorker(type, msg) {
    return new Promise(function (res, rej) {
      var id = ++reqSeq;
      pending[id] = { res: res, rej: rej };
      msg.type = type; msg.id = id;
      worker.postMessage(msg);
    });
  }
  worker.onmessage = function (e) {
    var m = e.data || {};
    if (m.type === 'status') {
      clearTimeout(stallTimer);
      if (m.state === 'ready') { pyReady = true; if (stalled) clearMsg(); hideLoad(); refreshGenerate(); schedulePreview(); scheduleEditorPreview(); }
      else if (m.state === 'error') { engineErr = m.message; hideLoad(); showMsg('err', 'The token maker failed to load. Try a refresh, or tell DJ. (' + esc(m.message) + ')'); }
      else { loadStage = m.message || loadStage; $('tt-load-text').textContent = loadStage; watchStall(); }
      return;
    }
    var p = pending[m.id]; if (!p) return; delete pending[m.id];
    if (m.type === 'result') p.res(m.res); else p.rej(new Error(m.message || 'Something went wrong.'));
  };
  /* A crashed worker never answers again, so every call still waiting on it
     is failed here — previews and sheets used to sit on "Rendering…" for
     good. pyReady goes false so nothing new is sent into the dead worker. */
  function failPending(message) {
    var ids = Object.keys(pending);
    ids.forEach(function (id) {
      var p = pending[id]; delete pending[id];
      p.rej(new Error(message));
    });
  }
  worker.onerror = function (e) {
    engineErr = (e && e.message) || 'the token maker stopped';
    pyReady = false;
    hideLoad();
    showMsg('err', 'The token maker failed to load. Try a refresh, or tell DJ.');
    failPending('The token maker stopped working. Refresh the page to try again.');
    refreshGenerate();
  };

  /* ---- tiny DOM helpers ---- */
  var $ = function (id) { return document.getElementById(id); };
  function esc(s) { return String(s == null ? '' : s).replace(/[<>&"]/g, function (m) { return ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[m]; }); }

  /* ---- loading bar + messages ---- */
  function showLoad(text) { var el = $('tt-load'); el.classList.remove('done'); $('tt-load-text').textContent = text || 'Loading…'; }
  function hideLoad() { $('tt-load').classList.add('done'); }
  var msgTimer = 0;
  function showMsg(kind, html, tag) {
    var el = $('tt-msg'); el.className = 'tt-msg ' + kind; el.innerHTML = html;
    el.dataset.tag = tag || '';
    // good news does not need to stay on the page
    clearTimeout(msgTimer);
    if (kind === 'ok') msgTimer = setTimeout(clearMsg, 6000);
  }
  function clearMsg() { var el = $('tt-msg'); el.className = 'tt-msg'; el.innerHTML = ''; el.dataset.tag = ''; }

  /* ---- state ---- */
  var charBySlug = Object.create(null), allChars = [], setSlugs = [];
  var officialById = Object.create(null);   // norm(id)/norm(name) -> official role object (from assets/roles.json)
  var TEAMS = [
    ['townsfolk', 'Townsfolk'], ['outsider', 'Outsiders'], ['minion', 'Minions'],
    ['demon', 'Demons'], ['traveller', 'Travellers'], ['fabled', 'Fabled'], ['loric', 'Loric'], ['other', 'Other']
  ];
  var opts = {
    paper: 'A4', format: 'png', layout: 'grid',
    char_margin: 1.05, rem_margin: 1.10, pad_mm: 2,
    dpi: 400, want_char: true, want_rem: true, want_official: true,
    preview_scale: (window.matchMedia && matchMedia('(max-width: 820px)').matches) ? 0.5 : 0.8
  };

  /* Official characters (from imported scripts / roles.json) are printed only
     when the "Print official characters" option is on; homebrew always prints. */
  function isOfficial(sl) { var c = charBySlug[sl]; return !!(c && c.official); }
  function renderSlugs() {
    return opts.want_official ? setSlugs.slice()
                              : setSlugs.filter(function (sl) { return !isOfficial(sl); });
  }

  /* ---- adjustments: defaults -> global -> per-token overrides ---- */
  var ADJ_DEF = {
    bg_scale: 1, bg_dx: 0, bg_dy: 0, bg_rot: 0,
    icon_scale: 1, icon_dx: 0, icon_dy: 0, icon_rot: 0,
    name_size: 1, name_dy: 0, name_dx: 0, name_arc: 1, name_kern: 0,
    abil_size: 1, abil_dy: 0,
    leaves: 'auto', leaf_scale: 1, leaf_dy: 0, leaf_dx: 0, leaf_rot: 0,
    flower: 'auto', flower_scale: 1, flower_dx: 0, flower_dy: 0, flower_rot: 0,
    fn_scale: 1, fn_dx: 0, fn_dy: 0, fn_rot: 0,
    on_scale: 1, on_dx: 0, on_dy: 0, on_rot: 0,
    rem_icon_scale: 1, rem_text_size: 1,
    all_scale: 1
  };
  var adjState = { global: {}, per: {} };   // per[slug] = {adj:{}, count:1, rems:{text:count}}
  function loadAdj() {
    try { var s = JSON.parse(localStorage.getItem(ADJ_KEY)); if (s && typeof s === 'object') adjState = { global: s.global || {}, per: s.per || {} }; } catch (e) {}
  }
  /* The custom style: the reader's own starting point, saved from a token
     they made (or from All Tokens) and kept until they reset it. Layers are
     defaults -> style -> All Tokens -> this token, so every reset steps back
     to the style rather than to the stock look. It holds custom art too:
     a slot's own upload wins, else the style's, else the stock art. */
  var STYLE_KEY = 'botc_token_style_v1';
  var style = { adj: {}, assets: {} };
  function loadStyle() {
    try { var s = JSON.parse(localStorage.getItem(STYLE_KEY)); if (s && typeof s === 'object') style = { adj: s.adj || {}, assets: s.assets || {} }; } catch (e) {}
  }
  function baseVal(k) { return style.adj[k] != null ? style.adj[k] : ADJ_DEF[k]; }
  function globalVal(k) { return adjState.global[k] != null ? adjState.global[k] : baseVal(k); }
  function saveAdj() { try { localStorage.setItem(ADJ_KEY, JSON.stringify(adjState)); } catch (e) {} }
  function perOf(sl) {
    if (!adjState.per[sl]) adjState.per[sl] = { adj: {}, count: 1, rems: {} };
    var p = adjState.per[sl];
    if (!p.adj) p.adj = {}; if (!p.rems) p.rems = {}; if (p.count == null) p.count = 1;
    return p;
  }
  function mergedAdj(sl) {
    var out = {};
    var per = (adjState.per[sl] && adjState.per[sl].adj) || {};
    Object.keys(ADJ_DEF).forEach(function (k) {
      out[k] = (per[k] != null) ? per[k] : globalVal(k);
    });
    // Per-letter kerning (the gear by Kerning) belongs to one name, so it
    // lives on the token beside adj, never in a style or in All Tokens.
    var g = adjState.per[sl] && adjState.per[sl].gaps;
    out.name_gaps = (g && Object.keys(g).length) ? g : null;
    return out;
  }
  function charCount(sl) { var p = adjState.per[sl]; return Math.max(0, Math.min(50, (p && p.count != null) ? p.count : 1)); }
  function remCount(sl, text, def) {
    var p = adjState.per[sl];
    var v = p && p.rems ? p.rems[text] : null;
    return Math.max(0, Math.min(50, v == null ? (def == null ? 1 : def) : v));
  }

  /* Print quantities belong to one job. A character coming into the set, or a
     set being cleared or replaced, starts again from the defaults; its look
     (adjustments, kerning, which icons) is kept. */
  function resetCounts(slugs) {
    slugs.forEach(function (sl) {
      var p = adjState.per[sl];
      if (p) { delete p.count; delete p.rems; }
    });
    saveAdj();
  }

  /* A script's own wording for a wiki character, handed over by the Script
     Builder's "Print tokens" as `overrides`. It is used for this set only:
     never written back to the character, dropped with the character, and
     dropped when the set is cleared or replaced. */
  var OVR_KEY = 'botc_token_ovr_v1';
  var ovrBySlug = Object.create(null);
  var OVR_TEXT = ['name', 'ability', 'firstNightReminder', 'otherNightReminder'];
  var OVR_LIST = ['reminders', 'remindersGlobal'];
  function cleanOverride(o) {
    if (!o || typeof o !== 'object') return null;
    var out = {}, n = 0;
    OVR_TEXT.forEach(function (k) {
      if (typeof o[k] !== 'string' || (k === 'name' && !o[k].trim())) return;
      out[k] = o[k].slice(0, 2000); n++;
    });
    OVR_LIST.forEach(function (k) {
      if (!Array.isArray(o[k])) return;
      out[k] = o[k].filter(function (x) { return typeof x === 'string' && x; })
        .slice(0, 40).map(function (x) { return x.slice(0, 200); });
      n++;
    });
    return n ? out : null;
  }
  function loadOvr() {
    try { var o = JSON.parse(localStorage.getItem(OVR_KEY)); ovrBySlug = Object.assign(Object.create(null), (o && typeof o === 'object') ? o : null); }
    catch (e) { ovrBySlug = Object.create(null); }
  }
  function saveOvr() {
    try {
      if (Object.keys(ovrBySlug).length) localStorage.setItem(OVR_KEY, JSON.stringify(ovrBySlug));
      else localStorage.removeItem(OVR_KEY);
    } catch (e) {}
  }
  function hasOvr(sl) { return !!ovrBySlug[sl]; }
  // The character as this job prints it: the wiki's record, with the script's
  // wording laid over a copy.
  function charOf(sl) {
    var c = charBySlug[sl];
    if (!c || !ovrBySlug[sl]) return c;
    return Object.assign({}, c, ovrBySlug[sl], { scriptVersion: true });
  }

  function loadSet() { try { var s = JSON.parse(localStorage.getItem(SET_KEY)); return Array.isArray(s) ? s : []; } catch (e) { return []; } }
  function saveSet() { try { localStorage.setItem(SET_KEY, JSON.stringify(setSlugs)); } catch (e) {} }
  function artRel(c) { return 'assets/' + (c.art || ('art/' + c.slug + '.png')); }
  function artAbs(c) { return ROOT + artRel(c); }
  /* Lists draw the 192px WebP card thumbnail (~8 KB against the art's
     ~150 KB), the same rule as PageRender.thumbSrc(); the Worker serves the
     original at that address until a thumbnail exists. The Add list holds
     every character on the wiki, and drawing it with full art (and no lazy
     loading) had a phone downloading hundreds of MB alongside the engine. */
  function thumbSrc(c) {
    // the small copy kept here, not the 400px one on the game's own server
    if (c.official && /^off-/.test(c.slug)) return 'assets/icons-sm/' + c.slug.slice(4).replace(/-\d+$/, '') + '.webp';
    if (c.ext) return c.image || 'assets/logo/favicon.png';
    var a = c.art || ('art/' + c.slug + '.png');
    if (/^art\/[^/]+$/.test(a)) return 'assets/thumb/' + a.slice(4) + '.webp' + (c.v ? '?v=' + encodeURIComponent(String(c.v)) : '');
    return artRel(c);
  }
  /* The character's SAVED token — art/{identity}-token.png, written by this
     page's "Save to page" (or uploaded in the character editors). When one
     exists the sheets and the main preview print IT instead of generating a
     token, because its creator fine-tuned it by hand; the per-token editor
     keeps rendering live (ignore_premade) or every slider would be a no-op.
     Wiki characters only — an imported one has no page to have saved from. */
  function premadeUrl(c) {
    return (c && !c.ext && typeof c.token === 'string' && c.token) ? ROOT + 'assets/' + c.token : null;
  }

  /* ---- a character's icons, and which of them get printed ----
     The official schema gives `image` up to three entries, and a traveller's
     are its unaligned, good and evil tokens (see assets/render.js
     artVersions). A traveller therefore needs TWO tokens printed, which is
     what this is for: one payload per version, so the sheet comes out with a
     good Bureaucrat and an evil one.

     The alternate URLs are resolved strictly and never guessed. artRel above
     falls back to 'art/{slug}.png' because that IS the wiki's convention for
     a primary icon; there is no such convention for the others (a legacy row
     keeps its alt at 'art/vampire-good.png'), and a guessed path fails
     SILENTLY — the worker swallows a failed fetch and the Python skips any
     payload whose file is missing, so the reader would get one token and no
     message. No URL, no version. */
  var VERSION_DEFS = [
    { key: 'main', rel: 'art',     abs: 'image',     suffix: '' },
    { key: 'alt',  rel: 'artAlt',  abs: 'imageAlt',  suffix: '-alt' },
    { key: 'alt2', rel: 'artAlt2', abs: 'imageAlt2', suffix: '-alt2' }
  ];
  var VERSION_LABELS_TRAVELLER = ['Unaligned', 'Good', 'Evil'];
  var VERSION_LABELS_OTHER = ['Main', 'Alternate', 'Alternate 2'];
  function isTravellerTeam(t) { return /^travell?er$/i.test(String(t == null ? '' : t)); }

  function charVersions(c) {
    if (!c) return [];
    var arr = Array.isArray(c.image) ? c.image : [];
    var labels = isTravellerTeam(c.team) ? VERSION_LABELS_TRAVELLER : VERSION_LABELS_OTHER;
    var out = [];
    for (var i = 0; i < VERSION_DEFS.length; i++) {
      var d = VERSION_DEFS[i], url = '';
      if (typeof c[d.rel] === 'string' && c[d.rel]) url = ROOT + 'assets/' + c[d.rel];
      else if (typeof c[d.abs] === 'string' && c[d.abs]) url = c[d.abs];
      else if (typeof arr[i] === 'string' && arr[i]) url = arr[i];
      else if (i === 0) url = c.ext ? (c.image || '') : artAbs(c);
      if (!url) continue;
      // The name this version's art is written under in the worker's virtual
      // FS. Distinct per version, and never a slug the set or charBySlug
      // knows about — those are the reader's characters, these are files.
      out.push({ key: d.key, label: labels[i], url: url, fsSlug: c.slug + d.suffix });
    }
    return out;
  }

  /* Whether a version is printed. Tri-state on purpose: `null` means the
     reader has not said, so the default below decides, and turning one off
     stays distinguishable from never having touched it. Same shape as
     remCount above. */
  function versionOn(sl, key, def) {
    var p = adjState.per[sl];
    var v = p && p.vers ? p.vers[key] : null;
    return v == null ? !!def : !!v;
  }
  /* A traveller carrying both alignments defaults to printing those two and
     not the unaligned icon: good and evil are the tokens that go on the
     table. Everyone else defaults to their one primary icon, because an
     "alternate" on a Townsfolk is a flipped-alignment variant nobody asked
     to print a second copy of. */
  function defaultVersionOn(c, key) {
    var keys = {};
    charVersions(c).forEach(function (v) { keys[v.key] = true; });
    if (isTravellerTeam(c.team) && keys.alt && keys.alt2) return key !== 'main';
    return key === 'main';
  }
  function printVersions(sl) {
    var c = charBySlug[sl];
    if (!c) return [];
    return charVersions(c).filter(function (v) {
      return versionOn(sl, v.key, defaultVersionOn(c, v.key));
    });
  }
  // The version a single-token preview shows, and the one that carries the
  // reminder tokens when several are printed.
  function leadVersion(sl) {
    return printVersions(sl)[0] || charVersions(charBySlug[sl])[0] || null;
  }
  function setVersionOn(sl, key, on) {
    var p = perOf(sl);
    if (!p.vers) p.vers = {};
    p.vers[key] = !!on;
    saveAdj();
  }

  /* ---- external (imported-JSON) characters ---- */
  var EXT_KEY = 'botc_token_ext_v1';
  var extArtStatus = Object.create(null);   // slug -> 'ok' | 'failed'
  var TRANSPARENT_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
  function loadExt() {
    try {
      var list = JSON.parse(localStorage.getItem(EXT_KEY)) || [];
      list.forEach(function (c) { if (c && c.slug) { c.ext = true; charBySlug[c.slug] = c; } });
      return list;
    } catch (e) { return []; }
  }
  function saveExt() {
    var list = Object.keys(charBySlug).map(function (k) { return charBySlug[k]; }).filter(function (c) { return c.ext; });
    try { localStorage.setItem(EXT_KEY, JSON.stringify(list)); } catch (e) {}
  }

  /* ---- custom asset slots ---- */
  var ASSET_KEY = 'botc_token_assets_v1';
  var ASSET_SLOTS = [
    ['token_bg', 'Token Background'], ['rem_bg', 'Reminder Background'],
    ['flower', 'Setup Flower'], ['leaves', 'Reminder Leaves'],
    ['fn_leaf', 'First-Night Leaf'], ['on_leaf', 'Other-Nights Leaf']
  ];
  var customAssets = {};   // kind -> b64 (session; persisted when small enough)
  function loadAssets() { try { customAssets = JSON.parse(localStorage.getItem(ASSET_KEY)) || {}; } catch (e) { customAssets = {}; } }
  function saveAssets() {
    try {
      var small = {}, total = 0;
      Object.keys(customAssets).forEach(function (k) {
        if (customAssets[k] === style.assets[k]) return;
        var n = customAssets[k].length;
        if (n < 550000 && total + n < 2200000) { small[k] = customAssets[k]; total += n; }
      });
      localStorage.setItem(ASSET_KEY, JSON.stringify(small));
    } catch (e) {}
  }

  function needOk(r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); }

  /* ---- data load (the engine waits for it) ---- */
  function loadData() {
    var wiki = window.BotcData.json('characters.json?fields=card').then(function (list) {
      allChars = list.filter(function (c) { return c && c.slug && c.ability; });
      allChars.forEach(function (c) { charBySlug[c.slug] = c; });
    });
    // Official BotC roles (bundled) so bare official ids in imported scripts resolve.
    // Non-fatal: if it fails, official ids just stay unrecognised as before.
    // roles.json has no night positions, which are what put the night leaves
    // on a token: night-order.json holds them, by name.
    var official = Promise.all([
      fetch('assets/roles.json').then(needOk),
      fetch('assets/night-order.json').then(needOk).catch(function () { return {}; })
    ]).then(function (got) {
      var roles = got[0], nights = Object.create(null);
      (got[1].characters || []).forEach(function (n) { nights[norm(n.name)] = n; });
      (roles || []).forEach(function (role) {
        if (!role || !role.id) return;
        var n = nights[norm(role.name || role.id)];
        if (n) { role.firstNight = n.firstNight; role.otherNight = n.otherNight; }
        officialById[norm(role.id)] = role;
        if (role.name) officialById[norm(role.name)] = role;
      });
    }).catch(function () {});
    return Promise.all([wiki, official]);
  }

  /* ---- which characters a Print Tokens link means ---- */
  function norm(x) { return String(x || '').toLowerCase().replace(/[^a-z0-9]+/g, ''); }
  function findCollection(list, param) {
    var n = norm(param);
    return list.filter(function (c) { return c.slug === param || c.id === param; })[0] ||
      list.filter(function (c) {
        return n && (norm(c.slug) === n || norm(c.id) === n || norm(c.displayName) === n || (c.match || []).indexOf(n) !== -1);
      })[0] || null;
  }
  // "Standalone" is not a stored collection: everything that names no
  // collection in "Appears in" (all-characters.html's view of the same name).
  function standaloneMembers(list) {
    return allChars.filter(function (c) {
      var a = norm(c.appearsIn);
      return !a || !list.some(function (x) { return (x.match || []).indexOf(a) !== -1; });
    });
  }
  // The names behind some slugs, for a message; the first dozen say enough.
  function nameList(names) {
    return esc(names.slice(0, 12).join(', ')) + (names.length > 12 ? ' and ' + (names.length - 12) + ' more' : '');
  }

  /* The slugs on a script or collection of this wiki. Rejects with the
     sentence to show. */
  function pageSlugs(type, key) {
    if (type === 'script') {
      return fetch('scripts.json').then(needOk).catch(function () { throw new Error('Could not load that script.'); }).then(function (scripts) {
        var sc = scripts.filter(function (x) { return x.slug === key; })[0];
        if (!sc) throw new Error('That script is not published.');
        return sc.characters || [];
      });
    }
    // Who is in a collection is PageRender's answer, the page's own.
    return Promise.all([fetch('collections.json').then(needOk), BotcData.script('render-page.js')])
      .catch(function () { throw new Error('Could not load that collection.'); }).then(function (got) {
        var list = got[0], standalone = norm(key) === 'standalone';
        var coll = standalone ? null : findCollection(list, key);
        if (!coll && !standalone) throw new Error('That collection is not published.');
        var members = coll ? PageRender.resolveCollectionMembers(coll, allChars) : standaloneMembers(list);
        // Added by hand but not in the feed (a draft): reported by name.
        return members.map(function (c) { return c.slug; }).concat(((coll && coll.include) || []).filter(function (sl) {
          return !charBySlug[sl] && !/^off-/.test(sl) && (coll.exclude || []).indexOf(sl) < 0;
        }));
      });
  }
  /* A roster names the game's own characters off-{id}: they come out of the
     bundled official roster, as they do from an imported JSON. */
  function resolveSlugs(incoming) {
    var valid = [], lost = [], used = Object.create(null);
    incoming.forEach(function (sl) {
      sl = String(sl || '');
      var known = charBySlug[sl];
      if (/^off-/.test(sl) && (!known || known.ext) && !used[sl]) {
        var off = officialExt(sl.slice(4), used);
        if (off) { off.slug = sl; used[sl] = true; charBySlug[sl] = known = off; }
      }
      if (known) valid.push(sl); else if (sl) lost.push(sl);
    });
    return { valid: uniq(valid), lost: uniq(lost) };
  }
  var LOST = 'Not in the set, because they are not published or have no ability: ';

  /* ?script / ?collection -> REPLACE the set; ?chars -> ADD to the set
     (or replace it, with &replace=1: the Script Builder's Print tokens) */
  function ingestUrl(session) {
    var q = new URLSearchParams(location.search);
    var hasScript = !!q.get('script'), hasColl = !!q.get('collection');
    var incoming = [], trouble = null, handoffOvr = Object.create(null);
    if (/^s[a-z0-9]+$/.test(q.get('from') || '')) {
      var key = session.key('botc_tokens_' + q.get('from'));
      var handoff = null;
      try { handoff = JSON.parse(localStorage.getItem(key) || 'null'); } catch (e) { handoff = null; }
      if (handoff && typeof handoff === 'object') {
        var parsed = { ext: [] };
        try { parsed = parseScriptJson(JSON.stringify(Array.isArray(handoff.extra) ? handoff.extra : [])); } catch (e) {}
        parsed.ext.forEach(function (c) { if (!charBySlug[c.slug] || charBySlug[c.slug].ext) charBySlug[c.slug] = c; });
        var hs = Array.isArray(handoff.slugs) ? handoff.slugs.filter(function (s) { return typeof s === 'string' && s; }) : [];
        incoming = hs.concat(parsed.ext.map(function (c) { return c.slug; }));
        var ov = handoff.overrides;
        if (ov && typeof ov === 'object') {
          hs.forEach(function (sl) {
            var o = cleanOverride(ov[sl]);
            if (o) handoffOvr[sl] = o;
          });
        }
        q.set('replace', '1');
      } else {
        trouble = 'The Script Builder\u2019s tokens were not found. Open Print tokens again.';
        q.set('replace', '1');
      }
      try { localStorage.removeItem(key); } catch (e) {}
      history.replaceState(null, '', location.pathname);
    }
    if (q.get('chars')) incoming = incoming.concat(q.get('chars').split(',').map(function (x) { return x.trim(); }).filter(Boolean));
    var jobs = [];
    if (hasScript) jobs.push(pageSlugs('script', q.get('script')));
    if (hasColl) jobs.push(pageSlugs('collection', q.get('collection')));
    jobs = jobs.map(function (p) {
      return p.then(function (list) { incoming = incoming.concat(list); }, function (e) { trouble = e.message; });
    });
    // ?edit={identity}: the character editors' "Edit in the Token Tool" door.
    // The card feed holds PUBLISHED characters only, and the page most likely
    // to arrive through this door is a draft fresh out of create.html — so a
    // slug the feed does not carry is asked for directly. /api/page answers
    // for the page's owner, its approved editors and admins (and for anyone
    // once it is published), and resolves an address or an old slug to the
    // identity, which is what the art slots and the save are keyed on.
    var ed = q.get('edit');
    if (ed && !charBySlug[ed]) {
      jobs.push(fetch('api/page?type=character&slug=' + encodeURIComponent(ed), { credentials: 'same-origin' })
        .then(function (r) { return r.json(); })
        .then(function (p) {
          if (!p || p.error || !p.data || !p.slug) return;
          var d = p.data;
          charBySlug[p.slug] = {
            slug: p.slug, name: d.name || p.slug, team: d.team || 'townsfolk',
            ability: d.ability || '',
            art: d.art, image: d.image, artAlt: d.artAlt, imageAlt: d.imageAlt,
            artAlt2: d.artAlt2, imageAlt2: d.imageAlt2, token: d.token,
            setup: !!d.setup,
            firstNight: Number(d.firstNight) || 0, otherNight: Number(d.otherNight) || 0,
            reminders: Array.isArray(d.reminders) ? d.reminders : [],
            remindersGlobal: Array.isArray(d.remindersGlobal) ? d.remindersGlobal : []
          };
          ed = p.slug;
        }).catch(function () {}));
    }
    return Promise.all(jobs).then(function () {
      var r = resolveSlugs(incoming), valid = r.valid, lost = r.lost;
      if (hasScript || hasColl || q.get('replace')) {
        // The reader's own set is only replaced once there is something to
        // put in its place.
        if (!valid.length) {
          showMsg('err', (trouble || 'There is nothing to print there yet.') + ' Your set was left as it was.');
        } else {
          resetCounts(setSlugs.concat(valid));
          setSlugs = valid;
          ovrBySlug = handoffOvr; saveOvr();
          if (lost.length || trouble) showMsg('warn', (trouble ? trouble + ' ' : '') + (lost.length ? LOST + nameList(lost) + '.' : ''));
        }
      } else {
        valid.forEach(function (sl) {
          if (setSlugs.indexOf(sl) < 0) { resetCounts([sl]); setSlugs.push(sl); }
        });
        if (lost.length) showMsg('warn', skippedHTML(lost).trim());
      }
      if (valid.length) saveExt();
      // ADDS to the set (never replaces — the reader may be mid-sheet) and
      // opens the per-token editor once everything is wired.
      if (ed && charBySlug[ed]) {
        if (setSlugs.indexOf(ed) < 0) { resetCounts([ed]); setSlugs.push(ed); }
        pendingEdit = ed;
      } else if (ed) {
        showMsg('err', 'Could not open that character. If it is a draft, log in on the account that made it.');
      }
    });
  }
  var pendingEdit = null;
  function uniq(list) {
    var seen = Object.create(null);
    return list.filter(function (x) { if (seen[x]) return false; seen[x] = 1; return true; });
  }
  // " Not found: a, b, c." for a message (escaped), or nothing.
  function skippedHTML(list) {
    if (!list.length) return '';
    return ' Not found: ' + nameList(list) + '.';
  }

  /* ---- the character panel (the Script Builder's rows) ----
     Built ONCE: 3,700 rows rebuilt per keystroke, or per character added,
     was what made this panel slow. A search hides rows in place, after a
     short pause in the typing, and adding a character repaints one row. */
  function ico(n) { return window.UIIcons ? window.UIIcons.svg(n) : ''; }
  var rowBySlug = Object.create(null);
  /* Only a few hundred rows are ever on the page. All 3,700 kept there made
     the browser re-check every row and every icon on each change, so the
     sliders and the main panel stopped answering on a slower PC (worst in
     Brave, whose ad blocker scans every element as well). A team shows its
     first SIDE_STEP matches and a Show more button; the search runs over
     the characters in memory and redraws the short list. */
  var SIDE_STEP = 50, sideChars = null, sideLimit = Object.create(null), sideFilter = null;
  var sideTwins = Object.create(null);   // folded name -> how many characters have it
  function sideAll() {
    if (sideChars) return sideChars;
    // The game's own characters beside the wiki's, as in the Script Builder.
    // Each is a light row here and becomes a full record when it is added.
    var officials = [], seenRole = Object.create(null), tags = window.OFFICIAL_TAGS || {};
    Object.keys(officialById).forEach(function (k) {
      var role = officialById[k], id = norm(role.id);
      if (seenRole[id]) return;
      seenRole[id] = 1;
      officials.push({
        slug: 'off-' + id, official: true, name: String(role.name || role.id), tags: tags[id] || '',
        ability: String(role.ability || ''), team: normTeam(role.team)
      });
    });
    sideChars = allChars.concat(officials).sort(function (a, b) { return (a.name || '').localeCompare(b.name || ''); });
    sideChars.forEach(function (c) {
      c._q = window.ToolShell.fold(c.name);
      sideTwins[c._q] = (sideTwins[c._q] || 0) + 1;
    });
    return sideChars;
  }
  /* What the panel shows: the filter box, then the search, with the name
     itself and names starting with it first. */
  function sideMatches() {
    var TS = window.ToolShell, q = TS.fold($('sb-filter').value), abil = $('tt-abilities').checked;
    var list = sideFilter ? sideFilter.apply(sideAll()) : sideAll();
    if (!q) return list;
    return list.filter(function (c) {
      if (c._q.indexOf(q) >= 0) return true;
      if (abil && c._qa == null) c._qa = TS.fold(c.ability);
      return abil && c._qa.indexOf(q) >= 0;
    }).map(function (c, i) { return { c: c, i: i, r: Math.min(2, TS.rank(c.name, q)) }; })
      .sort(function (a, b) { return a.r - b.r || a.i - b.i; }).map(function (x) { return x.c; });
  }
  var openRows = Object.create(null); // abilities opened in the panel, kept when the list is drawn again
  function rowHTML(c, TICK, CHEV) {
    var on = setSlugs.indexOf(c.slug) >= 0;
    return '<div class="sbx-add-row' + (openRows[c.slug] ? ' open' : '') + '" data-slug="' + esc(c.slug) + '"><div class="sbx-add-head-row">' +
      '<button type="button" class="sbx-add-item' + (on ? ' on' : '') + '" data-slug="' + esc(c.slug) + '" aria-pressed="' + on + '">' +
        '<img class="sbx-add-thumb" loading="lazy" decoding="async" src="' + esc(thumbSrc(c)) + '" alt="" onerror="this.onerror=null;this.src=\'assets/logo/favicon.png\'">' +
        '<span class="sbx-add-txt"><span class="sbx-add-name">' + esc(c.name) + '</span>' +
          (sideTwins[c._q] > 1 && !c.official && c.creator ? '<span class="sbx-add-by twin">by ' + esc(c.creator) + '</span>' : '') + '</span>' +
        (c.official ? '<span class="sbx-off">official</span>' : '') +
        '<span class="sbx-add-tick" aria-hidden="true">' + TICK + '</span>' +
      '</button>' +
      (c.ability ? '<button type="button" class="sbx-add-chev" aria-label="Show the ability of ' + esc(c.name) + '">' + CHEV + '</button>' : '') +
      '</div>' +
      (c.ability ? '<div class="sbx-add-ab">' + esc(c.ability) + '</div>' : '') +
      '</div>';
  }
  function renderSidebar() {
    var TICK = ico('check'), CHEV = ico('down');
    var hitsAll = sideMatches(), html = '', total = sideAll().length, byTeam = Object.create(null);
    hitsAll.forEach(function (c) {
      var k = TEAMS.some(function (x) { return x[0] === c.team; }) ? c.team : 'other';
      (byTeam[k] = byTeam[k] || []).push(c);
    });
    TEAMS.forEach(function (t) {
      var g = { key: t[0], label: t[1] }, hits = byTeam[t[0]];
      if (!hits) return;
      var lim = sideLimit[g.key] || SIDE_STEP;
      html += '<div class="sbx-add-group"><h3 class="sbx-add-grouphead">' + esc(g.label) +
        ' <span class="sbx-add-groupcount">(' + hits.length + ')</span></h3><div class="sbx-add-rows">';
      for (var i = 0; i < hits.length && i < lim; i++) html += rowHTML(hits[i], TICK, CHEV);
      html += '</div>';
      if (hits.length > lim) {
        html += '<button type="button" class="tt-btn-sm tt-side-more" data-team="' + esc(g.key) + '">Show more (' + (hits.length - lim) + ')</button>';
      }
      html += '</div>';
    });
    var list = $('sb-add-list');
    list.innerHTML = html || '<p class="sbx-note">' + (total ? 'Nothing matches that.' : 'No characters found.') + '</p>';
    rowBySlug = Object.create(null);
    [].slice.call(list.querySelectorAll('.sbx-add-row')).forEach(function (r) { rowBySlug[r.dataset.slug] = r; });
    $('tt-side-count').textContent = hitsAll.length < total ? hitsAll.length + ' of ' + total + ' characters' : total + ' characters';
  }
  function filterSidebar() { sideLimit = Object.create(null); renderSidebar(); }
  function wireFilters() {
    var CF = window.CharFilters, bar = $('sb-filter-bar');
    if (!CF) return;
    sideFilter = CF.mount({
      bar: bar, toggle: $('sb-filter-toggle'), list: sideAll(), label: 'Filters',
      sourceOf: function (c) { return c.official ? 'official' : 'homebrew'; },
      sourceLabels: [['homebrew', 'Homebrew'], ['official', 'Official']],
      defaultSort: 'name', groups: ['team'],
      onChange: filterSidebar
    });
    var reset = bar.querySelector('#fc-reset');
    if (reset) reset.addEventListener('click', function () { $('sb-filter').value = ''; filterSidebar(); });
  }
  function paintSidebarOn() {
    Object.keys(rowBySlug).forEach(function (sl) {
      var b = rowBySlug[sl].firstChild.firstChild, on = setSlugs.indexOf(sl) >= 0;
      if (b.classList.contains('on') !== on) { b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); }
    });
  }
  // On a narrow screen the panel is a drawer (ToolShell.drawer).
  var side = window.ToolShell.drawer({
    side: $('sbx-side'), scrim: $('sbx-scrim'), opener: $('sbx-open'), closer: $('sbx-close'), lock: 'sbx-locked',
    focus: function () { return $('sb-filter'); },
    escape: function () { return !editorSlug && !$('tt-import').classList.contains('open'); }
  });

  function wireSidebar() {
    $('sb-add-list').addEventListener('click', function (e) {
      var more = e.target.closest('.tt-side-more');
      if (more) { sideLimit[more.dataset.team] = (sideLimit[more.dataset.team] || SIDE_STEP) + SIDE_STEP * 4; renderSidebar(); return; }
      var chev = e.target.closest('.sbx-add-chev');
      if (chev) { var orow = chev.closest('.sbx-add-row'); openRows[orow.dataset.slug] = orow.classList.toggle('open'); return; }
      var item = e.target.closest('.sbx-add-item');
      if (!item) return;
      var sl = item.dataset.slug;
      if (setSlugs.indexOf(sl) >= 0) removeSlug(sl); else addSlug(sl);
    });
    var timer = 0;
    $('sb-filter').addEventListener('input', function () { clearTimeout(timer); timer = setTimeout(filterSidebar, 120); });
    $('sb-filter').addEventListener('keydown', function (e) {
      if (e.key !== 'Enter' || e.isComposing) return;
      e.preventDefault();
      clearTimeout(timer); filterSidebar();
      // The name typed, else a name starting with it, else the first row.
      var hits = sideMatches(), q = this.value;
      var first = $('sb-add-list').querySelector('.sbx-add-item');
      var top = q.trim() ? window.ToolShell.best(hits, q, function (c) { return c.name; }) : null;
      var sl = top ? top.slug : first && first.dataset.slug;
      if (sl && setSlugs.indexOf(sl) < 0) addSlug(sl); // Enter adds, never takes off
    });
    $('tt-abilities').addEventListener('change', function () {
      $('sb-add-list').classList.toggle('abil', this.checked);
      filterSidebar();
    });
  }

  /* ---- the tabs ---- */
  var tabs = window.ToolShell.tabs($('tt-tablist'), {
    panels: document.querySelectorAll('.tt-panes .sbx-pane'), select: function (n) { showTab(n); }
  });
  function showTab(name) {
    tabs.show(name);
    $('tt-work').setAttribute('data-tab', name);
    var sc = $('sbx-scroll'); sc.scrollTop = 0;
    // a phone scrolls the document: put the tab strip back where it sticks
    if (getComputedStyle(sc).overflowY === 'visible') {
      var tb = document.querySelector('.topbar');
      var target = sc.offsetTop - (tb ? tb.offsetHeight : 56) - $('tt-tabs').offsetHeight;
      if ((window.pageYOffset || 0) > target) window.scrollTo(0, Math.max(0, target));
    }
    try { localStorage.setItem('botc_token_tab', name); } catch (e) {}
    // measured while its preview was hidden (a narrow screen's Tokens tab), the box is 0 wide
    if (mainGizmo) mainGizmo.sync();
  }
  function wireTabs() {
    var t = null; try { t = localStorage.getItem('botc_token_tab'); } catch (e) {}
    if (tabs.names.indexOf(t) >= 0) showTab(t);
    function syncTop() {
      var tb = document.querySelector('.topbar');
      document.documentElement.style.setProperty('--sbx-top', (tb ? tb.offsetHeight : 56) + 'px');
    }
    syncTop(); window.addEventListener('resize', syncTop);
  }

  /* ---- working set (main column, Script Builder rows + stepper + edit) ---- */
  function addSlug(sl) {
    // an official character picked in the panel gets its record now
    if (!charBySlug[sl] && sl.indexOf('off-') === 0) {
      var rec = officialExt(sl.slice(4), Object.create(null));
      if (rec) { charBySlug[sl] = rec; saveExt(); }
    }
    if (!charBySlug[sl] || setSlugs.indexOf(sl) >= 0) return;
    resetCounts([sl]);
    setSlugs.push(sl); saveSet(); renderAll(); schedulePreview(); refreshGenerate();
    // art hosted elsewhere is fetched into the engine the first time it is needed
    var c = charBySlug[sl];
    if (c.ext && extArtStatus[sl] !== 'ok') fetchExtArt([c]).then(function () { schedulePreview(); });
  }
  function removeSlug(sl) {
    setSlugs = setSlugs.filter(function (x) { return x !== sl; });
    if (ovrBySlug[sl]) { delete ovrBySlug[sl]; saveOvr(); }
    resetCounts([sl]);
    saveSet(); renderAll(); schedulePreview(); refreshGenerate();
  }
  function stepperHTML(cls, sl, val, extra) {
    return '<span class="tt-step ' + cls + '" data-slug="' + esc(sl) + '"' + (extra || '') + '>' +
      '<button type="button" class="tt-step-dn" aria-label="Fewer">&minus;</button>' +
      '<span class="tt-step-val">' + val + '</span>' +
      '<button type="button" class="tt-step-up" aria-label="More">+</button></span>';
  }
  /* Which of a character's icons to print. Only drawn for a character that
     HAS more than one — for a traveller that is its good and evil tokens,
     and both are ticked by default because both go on the table. */
  function versionChipsHTML(c) {
    var vs = charVersions(c);
    if (vs.length < 2) return '';
    return '<span class="tt-vers" role="group" aria-label="Which icons to print">' +
      vs.map(function (v) {
        var on = versionOn(c.slug, v.key, defaultVersionOn(c, v.key));
        return '<button type="button" class="tt-ver' + (on ? ' is-on' : '') +
          '" data-slug="' + esc(c.slug) + '" data-ver="' + esc(v.key) + '"' +
          ' aria-pressed="' + (on ? 'true' : 'false') + '">' + esc(v.label) + '</button>';
      }).join('') + '</span>';
  }

  function renderSet() {
    var box = $('tt-set');
    var chars = setSlugs.map(charOf).filter(Boolean);
    if (!chars.length) {
      box.innerHTML = '<div class="tt-empty"><p>No characters yet.</p>' +
        '<button type="button" class="tt-btn-sm" id="tt-empty-open">Add characters</button> ' +
        '<button type="button" class="tt-btn-sm" id="tt-empty-import">Import a script</button></div>';
      refreshGenerate();
      return;
    }
    var html = '';
    var known = TEAMS.map(function (t) { return t[0]; });
    TEAMS.forEach(function (t) {
      var key = t[0], label = t[1];
      // Other also holds any team this list does not know.
      var group = chars.filter(function (c) { return c.team === key || (key === 'other' && known.indexOf(c.team) < 0); });
      if (!group.length) return;
      html += '<div class="sbx-panel tt-team"><h3 class="tt-team-head">' + esc(label) + ' <span>(' + group.length + ')</span></h3><div class="tt-team-rows">';
      group.forEach(function (c) {
        var edited = adjState.per[c.slug] && Object.keys(adjState.per[c.slug].adj || {}).length > 0;
        var n = charCount(c.slug);
        html += '<div class="tt-item' + (n === 0 ? ' is-zero' : '') + '" data-slug="' + esc(c.slug) + '">' +
          '<img class="tt-item-img" loading="lazy" decoding="async" src="' + esc(thumbSrc(c)) + '" alt="" onerror="this.onerror=null;this.src=\'assets/logo/favicon.png\'">' +
          '<div class="tt-item-txt"><span class="tt-item-name">' + esc(c.name) + (edited ? '<span class="tt-edited-dot" title="Has its own adjustments"></span>' : '') + '</span>' +
          (c.scriptVersion ? '<span class="tt-tag">Script version</span>' : '') +
          '<span class="tt-tag tt-tag-zero">Not printed</span>' +
          '<span class="tt-item-ab">' + esc(c.ability || '') + '</span>' +
          versionChipsHTML(c) + '</div>' +
          '<div class="tt-item-btns">' +
          stepperHTML('tt-step-char', c.slug, n, ' role="group" aria-label="Copies of ' + esc(c.name) + '"') +
          '<button type="button" class="sbx-icon tt-edit-btn" data-slug="' + esc(c.slug) + '" title="Edit this token" aria-label="Edit token">' + ico('pencil') + '</button>' +
          '<button type="button" class="sbx-icon tt-rm" data-slug="' + esc(c.slug) + '" title="Remove" aria-label="Remove">' + ico('close') + '</button>' +
          '</div></div>';
      });
      html += '</div></div>';
    });
    box.innerHTML = html;
    refreshGenerate();
  }
  function renderAll() { renderSet(); paintSidebarOn(); refreshMainTf(); }
  function wireSet() {
    $('tt-set').addEventListener('click', function (e) {
      if (e.target.closest('#tt-empty-open')) { if (side.narrow()) side.open($('sbx-open')); else $('sb-filter').focus(); return; }
      if (e.target.closest('#tt-empty-import')) { openImport(); return; }
      var rm = e.target.closest('.tt-rm');
      if (rm) {
        // The list is drawn again: the focus stays on Remove, one row along.
        var at = [].slice.call($('tt-set').querySelectorAll('.tt-rm')).indexOf(rm);
        removeSlug(rm.dataset.slug);
        var left = $('tt-set').querySelectorAll('.tt-rm');
        var to = left[Math.min(at, left.length - 1)] || $('tt-empty-open');
        if (to) to.focus();
        return;
      }
      var ed = e.target.closest('.tt-edit-btn');
      if (ed) { openEditor(ed.dataset.slug); return; }
      var vr = e.target.closest('.tt-ver');
      if (vr) {
        var von = !vr.classList.contains('is-on');
        setVersionOn(vr.dataset.slug, vr.dataset.ver, von);
        vr.classList.toggle('is-on', von);
        vr.setAttribute('aria-pressed', von ? 'true' : 'false');
        schedulePreview(); refreshGenerate();
        return;
      }
      var up = e.target.closest('.tt-step-up'), dn = e.target.closest('.tt-step-dn');
      if (up || dn) {
        var step = e.target.closest('.tt-step'); var sl = step.dataset.slug;
        var p = perOf(sl);
        p.count = Math.max(0, Math.min(50, charCount(sl) + (up ? 1 : -1)));
        saveAdj();
        step.querySelector('.tt-step-val').textContent = p.count;
        var item = step.closest('.tt-item');
        if (item) item.classList.toggle('is-zero', p.count === 0);
        refreshGenerate();
      }
    });
    $('tt-clear').onclick = function () {
      resetCounts(setSlugs);
      setSlugs = []; ovrBySlug = Object.create(null); saveOvr();
      saveSet(); renderAll(); schedulePreview(); refreshGenerate();
    };
  }

  /* ---- adjustment slider panels (shared builder: global card + per-token editor) ---- */
  var ADJ_FIELDS = [
    // Everything on the token at once: each piece keeps its place and
    // changes size there (the rim pieces stay cut off by the edge), on top of
    // its own Size slider. The background stays put. See web_render.py.
    { section: 'Everything' },
    { k: 'all_scale', label: 'Size', min: 0.5, max: 1.5, step: 0.01, fmt: pctFmt },
    { section: 'Token Background' },
    { k: 'bg_scale', label: 'Size', min: 0.5, max: 1.8, step: 0.02, fmt: pctFmt },
    { k: 'bg_dx', label: 'Position <span class="ico ico-swap" aria-hidden="true"></span>', min: -200, max: 200, step: 2, fmt: pxFmt },
    { k: 'bg_dy', label: 'Position <span class="ico ico-swap-v" aria-hidden="true"></span>', min: -200, max: 200, step: 2, fmt: pxFmt },
    { k: 'bg_rot', label: 'Rotation', min: -180, max: 180, step: 2, fmt: degFmt },
    { section: 'Icon' },
    { k: 'icon_scale', label: 'Size', min: 0.4, max: 1.8, step: 0.02, fmt: pctFmt },
    { k: 'icon_dx', label: 'Position <span class="ico ico-swap" aria-hidden="true"></span>', min: -200, max: 200, step: 2, fmt: pxFmt },
    { k: 'icon_dy', label: 'Position <span class="ico ico-swap-v" aria-hidden="true"></span>', min: -200, max: 200, step: 2, fmt: pxFmt },
    { k: 'icon_rot', label: 'Rotation', min: -180, max: 180, step: 2, fmt: degFmt },
    { section: 'Name' },
    { k: 'name_size', label: 'Size', min: 0.6, max: 1.3, step: 0.02, fmt: pctFmt },
    { k: 'name_dx', label: 'Position <span class="ico ico-swap" aria-hidden="true"></span>', min: -150, max: 150, step: 2, fmt: pxFmt },
    { k: 'name_dy', label: 'Position <span class="ico ico-swap-v" aria-hidden="true"></span>', min: -80, max: 80, step: 2, fmt: pxFmt },
    { k: 'name_arc', label: 'Arc', min: 0.4, max: 2.2, step: 0.02, fmt: pctFmt },
    { k: 'name_kern', label: 'Kerning', min: -0.1, max: 0.3, step: 0.01, fmt: emFmt },
    { section: 'Ability Text' },
    { k: 'abil_size', label: 'Size', min: 0.7, max: 1.3, step: 0.02, fmt: pctFmt },
    { k: 'abil_dy', label: 'Position <span class="ico ico-swap-v" aria-hidden="true"></span>', min: -60, max: 60, step: 2, fmt: pxFmt },
    { section: 'Leaves' },
    { k: 'leaves', label: 'Show', seg: [['auto', 'Auto'], ['off', 'Off']] },
    { k: 'leaf_scale', label: 'Size', min: 0.5, max: 1.6, step: 0.02, fmt: pctFmt },
    { k: 'leaf_dx', label: 'Position <span class="ico ico-swap" aria-hidden="true"></span>', min: -150, max: 150, step: 2, fmt: pxFmt },
    { k: 'leaf_dy', label: 'Position <span class="ico ico-swap-v" aria-hidden="true"></span>', min: -60, max: 120, step: 2, fmt: pxFmt },
    { k: 'leaf_rot', label: 'Rotation', min: -180, max: 180, step: 2, fmt: degFmt },
    { section: 'First-Night Leaf' },
    { k: 'fn_scale', label: 'Size', min: 0.4, max: 1.8, step: 0.02, fmt: pctFmt },
    { k: 'fn_dx', label: 'Position <span class="ico ico-swap" aria-hidden="true"></span>', min: -150, max: 150, step: 2, fmt: pxFmt },
    { k: 'fn_dy', label: 'Position <span class="ico ico-swap-v" aria-hidden="true"></span>', min: -150, max: 150, step: 2, fmt: pxFmt },
    { k: 'fn_rot', label: 'Rotation', min: -180, max: 180, step: 2, fmt: degFmt },
    { section: 'Other-Nights Leaf' },
    { k: 'on_scale', label: 'Size', min: 0.4, max: 1.8, step: 0.02, fmt: pctFmt },
    { k: 'on_dx', label: 'Position <span class="ico ico-swap" aria-hidden="true"></span>', min: -150, max: 150, step: 2, fmt: pxFmt },
    { k: 'on_dy', label: 'Position <span class="ico ico-swap-v" aria-hidden="true"></span>', min: -150, max: 150, step: 2, fmt: pxFmt },
    { k: 'on_rot', label: 'Rotation', min: -180, max: 180, step: 2, fmt: degFmt },
    { section: 'Flower' },
    { k: 'flower', label: 'Show', seg: [['auto', 'Auto'], ['on', 'On'], ['off', 'Off']] },
    { k: 'flower_scale', label: 'Size', min: 0.5, max: 1.6, step: 0.02, fmt: pctFmt },
    { k: 'flower_dx', label: 'Position <span class="ico ico-swap" aria-hidden="true"></span>', min: -200, max: 200, step: 2, fmt: pxFmt },
    { k: 'flower_dy', label: 'Position <span class="ico ico-swap-v" aria-hidden="true"></span>', min: -200, max: 200, step: 2, fmt: pxFmt },
    { k: 'flower_rot', label: 'Rotation', min: -180, max: 180, step: 2, fmt: degFmt },
    { section: 'Reminder Tokens' },
    { k: 'rem_icon_scale', label: 'Icon size', min: 0.5, max: 1.5, step: 0.02, fmt: pctFmt },
    { k: 'rem_text_size', label: 'Text size', min: 0.6, max: 1.2, step: 0.02, fmt: pctFmt }
  ];
  function pctFmt(v) { return Math.round(v * 100) + '%'; }
  function emFmt(v) { return (v > 0 ? '+' : '') + (+v).toFixed(2) + 'em'; }
  function pxFmt(v) { return (v > 0 ? '+' : '') + v + 'px'; }
  function degFmt(v) { return (v > 0 ? '+' : '') + v + '&deg;'; }

  function buildAdjPanel(container, prefix, getVal, setVal) {
    var html = '', sect = '';
    // a slider's spoken name: its group, its label, and which way a Position moves
    var named = function (f) {
      return sect + ' ' + f.label.replace(/<[^>]*ico-swap-v[^>]*><\/span>/, ', up and down').replace(/<[^>]*ico-swap[^>]*><\/span>/, ', left and right').replace(/<[^>]*>/g, '').replace(/\s+,/g, ',').trim();
    };
    ADJ_FIELDS.forEach(function (f, i) {
      if (f.section) { sect = f.section; html += '<h3 class="tt-adj-sect">' + f.section + '</h3>'; return; }
      if (f.seg) {
        html += '<div class="tt-row"><label>' + f.label + '</label><div class="tt-seg tt-seg-sm" id="' + prefix + f.k + '">';
        f.seg.forEach(function (o) {
          html += '<button type="button" data-v="' + o[0] + '">' + o[1] + '</button>';
        });
        html += '</div></div>';
      } else {
        var gear = (f.k === 'name_kern' && prefix === 'ta-')
          ? ' <button type="button" class="tt-gear" id="ta-kern-gear" aria-expanded="false" aria-controls="ta-kern-gaps" title="Space each letter" aria-label="Space each letter">' + ico('gear') + '</button>' : '';
        html += '<div class="tt-row"><label>' + f.label + gear + '</label><div class="tt-range">' +
          '<input type="range" id="' + prefix + f.k + '" aria-label="' + esc(named(f)) + '" min="' + f.min + '" max="' + f.max + '" step="' + f.step + '">' +
          '<output id="' + prefix + f.k + '-out"></output></div></div>';
        if (gear) html += '<div class="tt-kern-gaps" id="ta-kern-gaps" hidden></div>';
      }
    });
    container.innerHTML = html;
    ADJ_FIELDS.forEach(function (f) {
      if (f.section) return;
      if (f.seg) {
        var g = $(prefix + f.k);
        g.querySelectorAll('button').forEach(function (btn) {
          btn.onclick = function () { setVal(f.k, btn.dataset.v); syncAdjPanel(prefix, getVal); };
        });
      } else {
        var r = $(prefix + f.k);
        r.rtFmt = f.fmt; // range-type.js maps a typed number back through it
        r.oninput = function () { $(prefix + f.k + '-out').innerHTML = f.fmt(Number(r.value)); setVal(f.k, Number(r.value)); };
      }
    });
    syncAdjPanel(prefix, getVal);
  }
  function syncAdjPanel(prefix, getVal) {
    ADJ_FIELDS.forEach(function (f) {
      if (f.section) return;
      var v = getVal(f.k);
      if (f.seg) {
        var g = $(prefix + f.k); if (!g) return;
        g.querySelectorAll('button').forEach(function (b) { b.setAttribute('aria-pressed', String(b.dataset.v === String(v))); });
      } else {
        var r = $(prefix + f.k); if (!r) return;
        r.value = v; $(prefix + f.k + '-out').innerHTML = f.fmt(Number(v));
      }
    });
  }

  /* Per-letter kerning: one slider per gap in this token's name, behind the
     gear in the editor's Kerning row. Stored on the token as gaps {index: em}
     (0 is never stored), drawn by gen.render_name on top of Kerning. */
  function renderKernGaps(sl) {
    var box = $('ta-kern-gaps'), gear = $('ta-kern-gear');
    if (!box || !gear) return;
    gear.onclick = function () {
      box.hidden = !box.hidden;
      gear.setAttribute('aria-expanded', String(!box.hidden));
    };
    var nm = stripCreditMarks(charOf(sl).name).toUpperCase();
    var gaps = (adjState.per[sl] && adjState.per[sl].gaps) || {};
    var html = '';
    for (var i = 0; i < nm.length - 1; i++) {
      var pair = (nm[i] === ' ' ? '\u2423' : nm[i]) + (nm[i + 1] === ' ' ? '\u2423' : nm[i + 1]);
      var v = gaps[i] || 0;
      html += '<div class="tt-row"><label>' + esc(pair) + '</label><div class="tt-range">' +
        '<input type="range" data-gap="' + i + '" aria-label="Space after ' + esc(nm[i] === ' ' ? 'the space' : nm[i]) + '" min="-0.3" max="0.5" step="0.01" value="' + v + '">' +
        '<output>' + emFmt(v) + '</output></div></div>';
    }
    box.innerHTML = html ? html + '<button type="button" class="tt-btn-sm" id="ta-kern-gaps-reset">Even out letters</button>'
                         : '<p class="tt-kern-none">This name has no gaps to space.</p>';
    box.querySelectorAll('input[data-gap]').forEach(function (r) {
      r.oninput = function () {
        var p = perOf(sl), v = Number(r.value);
        if (!p.gaps) p.gaps = {};
        if (v === 0) delete p.gaps[r.dataset.gap]; else p.gaps[r.dataset.gap] = v;
        r.nextElementSibling.innerHTML = emFmt(v);
        saveAdj(); scheduleEditorPreview();
        if (setSlugs[0] === sl) schedulePreview();
      };
    });
    var reset = $('ta-kern-gaps-reset');
    if (reset) reset.onclick = function () {
      delete perOf(sl).gaps; saveAdj(); renderKernGaps(sl);
      scheduleEditorPreview(); if (setSlugs[0] === sl) schedulePreview();
    };
  }

  /* global "Adjust All Tokens" card */
  function wireGlobalAdj() {
    buildAdjPanel($('tt-adj-panel'), 'ga-',
      function (k) { return globalVal(k); },
      function (k, v) {
        if (v === baseVal(k)) delete adjState.global[k]; else adjState.global[k] = v;
        saveAdj(); schedulePreview(); if (mainGizmo) mainGizmo.sync();
      });
    $('tt-adj-reset').onclick = function () {
      adjState.global = {}; saveAdj();
      syncAdjPanel('ga-', baseVal);
      schedulePreview(); if (mainGizmo) mainGizmo.sync();
    };
  }

  /* ---- per-token editor modal ---- */
  var editorSlug = null;
  function openEditor(sl) {
    var c = charOf(sl); if (!c) return;
    editorSlug = sl;
    $('tte-title').textContent = c.name + (c.scriptVersion ? ' (script version)' : '');
    $('tte-count-val').textContent = charCount(sl);
    buildAdjPanel($('tte-adj-panel'), 'ta-',
      function (k) { return mergedAdj(sl)[k]; },
      function (k, v) {
        var p = perOf(sl);
        var base = globalVal(k);
        if (v === base) delete p.adj[k]; else p.adj[k] = v;
        saveAdj(); scheduleEditorPreview(); if (editorGizmo) editorGizmo.sync();
        if (setSlugs[0] === sl) schedulePreview();
      });
    renderKernGaps(sl);
    renderEditorRems(sl);
    renderEditorSave(sl);
    $('tte-style-msg').textContent = 'Makes this token’s adjustments, plus your custom art, the starting point for every token.';
    $('tt-editor').classList.add('open');
    document.body.style.overflow = 'hidden';
    $('tte-preview').innerHTML = '<span class="ph">Drawing…</span>';
    if (editorGizmo) editorGizmo.setAsset(null);
    refreshEditorTf();
    scheduleEditorPreview();
  }
  /* "Save to page": the finished token, written onto the character's own wiki
     page — art/{identity}-token.png in R2 plus `token` on the row — so the
     page can show it and every future Token Tool run prints IT instead of
     generating one. Wiki characters only: an imported character has no page.
     The Worker is the enforcer on both calls (uploadSlotDenied / canEditRow);
     this only decides what to ask for. */
  function renderEditorSave(sl) {
    var box = $('tte-save'); if (!box) return;
    var c = charBySlug[sl];
    // A script's own wording is this job's, never the character page's.
    if (!c || c.ext || hasOvr(sl)) { box.style.display = 'none'; return; }
    box.style.display = '';
    $('tte-save-msg').textContent = c.token
      ? 'This character already has a saved token. Saving replaces it.'
      : 'Saves this token to the character’s page. The Token Tool prints it from then on.';
    $('tte-save-go').disabled = false;
    $('tte-save-go').textContent = 'Save to page';
    /* The tick says what the page does NOW: a page whose owner turned the
       token out of the gallery must not have it switched back on just by
       saving a better token. A first token starts ticked, as before. The
       stored answer is read again at save time (page.data) unless the reader
       has touched the box, since the card feed can be a few minutes old. */
    var show = $('tte-save-show');
    show.checked = c.token ? !!c.tokenArt : true;
    show.dataset.touched = '';
  }
  var TOKEN_ORIGIN = 'https://botchomebrew.wiki/assets/';
  function saveEditorToken() {
    var sl = editorSlug; if (!sl) return;
    var c = charBySlug[sl]; if (!c || c.ext || hasOvr(sl)) return;
    // Pressing Save before the engine is up used to do nothing at all.
    if (!pyReady) {
      $('tte-save-msg').textContent = engineErr
        ? 'The token maker failed to load, so nothing can be saved. Try a refresh.'
        : 'The token maker is still loading. Try again in a moment.';
      return;
    }
    var btn = $('tte-save-go'), msg = $('tte-save-msg');
    btn.disabled = true; btn.textContent = 'Saving…';
    msg.textContent = 'Drawing the token at full size…';
    var o = {}; Object.keys(opts).forEach(function (k) { o[k] = opts[k]; });
    o.preview_scale = 1; o.ignore_premade = true;
    var pngB64 = null, key = 'art/' + sl + '-token.png', sentShow = false, before = null, drawn = null;
    callWorker('preview', { payload: payloadFor(sl), opts: o, art: artList([sl]) })
      .then(function (res) {
        if (res.error) throw new Error('This character has no art to make a token from.');
        pngB64 = res.png; drawn = res;
        msg.textContent = 'Uploading…';
        return fetch(ROOT + 'api/page?type=character&slug=' + encodeURIComponent(sl), { credentials: 'same-origin' })
          .then(function (r) { return r.json(); });
      })
      .then(function (page) {
        if (!page || page.error) throw new Error((page && page.error) || 'Could not load that character. Are you logged in?');
        if (!page.canEdit) throw new Error('That character belongs to another account.');
        before = page;
        return fetch(ROOT + 'api/upload', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
          body: JSON.stringify({ key: key, data: 'data:image/png;base64,' + pngB64 })
        }).then(function (r) { return r.json(); }).then(function (up) {
          if (!up || up.error) throw new Error((up && up.error) || 'The upload failed.');
          // The smaller copy the character's page draws. Never waited for.
          BotcData.script('art-thumb.js').then(function () {
            ArtThumb.upload(key, 'data:image/png;base64,' + pngB64, up.etag, { thumb: false });
          }).catch(function () {});
          // Point the row at the slot just written. Everything else on the
          // page goes back unchanged, its published/draft status included —
          // saving a token must never publish a draft.
          var entry = Object.assign({}, page.data, {
            slug: page.slug,
            token: key,
            tokenImage: TOKEN_ORIGIN + key,
            status: page.status
          });
          var show = $('tte-save-show');
          var want = show.dataset.touched ? show.checked
            : (page.data && page.data.token ? !!page.data.tokenArt : show.checked);
          if (want) entry.tokenArt = true; else delete entry.tokenArt;
          sentShow = want;
          return fetch(ROOT + 'api/character', {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
            body: JSON.stringify(entry)
          }).then(function (r) { return r.json(); });
        });
      })
      .then(function (saved) {
        if (!saved || saved.error) throw new Error((saved && saved.error) || 'The character could not be saved.');
        charBySlug[sl].token = key;
        charBySlug[sl].tokenArt = !!sentShow;
        // An editor open on this page in another tab picks the token up
        // rather than saving over it (edit.html listens).
        if (typeof BroadcastChannel === 'function') {
          try {
            var bc = new BroadcastChannel('botc-page-saved');
            bc.postMessage({
              type: 'character', slug: before.slug, baseUpdatedAt: before.updatedAt || null, updatedAt: saved.updatedAt || null,
              token: key, tokenImage: TOKEN_ORIGIN + key, tokenArt: !!sentShow
            });
            bc.close();
          } catch (e) { /* the save itself is done */ }
        }
        // The saved bytes go straight into the worker FS, so this session's
        // previews and sheets print the new token without refetching it.
        callWorker('artBytes', { slug: sl + '-premade', b64: pngB64 }).catch(function () {});
        artChanged();
        btn.disabled = false; btn.textContent = 'Save to page';
        msg.innerHTML = '<span class="ico ico-check" aria-hidden="true"></span> Saved to the character’s page.' +
          noteHTML({ long: drawn.long ? [charBySlug[sl].name] : [], letters: drawn.letters ? [charBySlug[sl].name] : [] });
        schedulePreview();
      })
      .catch(function (e) {
        btn.disabled = false; btn.textContent = 'Save to page';
        msg.innerHTML = '<span class="ico ico-x" aria-hidden="true"></span> ' + esc(e && e.message ? e.message : 'Save failed.');
      });
  }
  function closeEditor() {
    if (editorGizmo) editorGizmo.setAsset(null);
    editorSlug = null;
    $('tt-editor').classList.remove('open');
    document.body.style.overflow = '';
    renderSet();          // refresh count values + edited dots
    schedulePreview();
  }
  function remEntries(c) {
    var seq = (c.reminders || []).concat(c.remindersGlobal || []);
    var map = {}, order = [];
    seq.forEach(function (r) { if (!r) return; if (map[r] == null) { map[r] = 0; order.push(r); } map[r]++; });
    return order.map(function (t) { return { text: t, def: map[t] }; });   // duplicates in the JSON = default count
  }
  function renderEditorRems(sl) {
    var c = charOf(sl);
    var rems = remEntries(c);
    var box = $('tte-rems');
    if (!rems.length) { box.innerHTML = '<p class="tte-none">No reminder tokens for this character.</p>'; return; }
    var html = '';
    rems.forEach(function (r) {
      html += '<div class="tte-rem-row"><span class="tte-rem-text">' + esc(r.text) + '</span>' +
        stepperHTML('tt-step-rem', sl, remCount(sl, r.text, r.def), ' data-rem="' + esc(r.text) + '" data-def="' + r.def + '"') + '</div>';
    });
    box.innerHTML = html;
  }
  function wireEditor() {
    $('tte-close').onclick = closeEditor;
    $('tt-editor').addEventListener('click', function (e) { if (e.target === $('tt-editor')) closeEditor(); });
    $('tte-count').addEventListener('click', function (e) {
      var up = e.target.closest('.tt-step-up'), dn = e.target.closest('.tt-step-dn');
      if (!up && !dn) return;
      var p = perOf(editorSlug);
      p.count = Math.max(0, Math.min(50, charCount(editorSlug) + (up ? 1 : -1)));
      saveAdj(); $('tte-count-val').textContent = p.count;
      refreshGenerate();
    });
    $('tte-rems').addEventListener('click', function (e) {
      var up = e.target.closest('.tt-step-up'), dn = e.target.closest('.tt-step-dn');
      if (!up && !dn) return;
      var step = e.target.closest('.tt-step'); var r = step.dataset.rem;
      var def = Number(step.dataset.def || 1);
      var p = perOf(editorSlug);
      var next = Math.max(0, Math.min(50, remCount(editorSlug, r, def) + (up ? 1 : -1)));
      if (next === def) delete p.rems[r]; else p.rems[r] = next;
      saveAdj(); step.querySelector('.tt-step-val').textContent = next;
      refreshGenerate();
    });
    $('tte-reset').onclick = function () {
      if (!editorSlug) return;
      adjState.per[editorSlug] = { adj: {}, count: 1, rems: {} };
      saveAdj();
      $('tte-count-val').textContent = 1;
      syncAdjPanel('ta-', function (k) { return mergedAdj(editorSlug)[k]; });
      renderKernGaps(editorSlug);
      renderEditorRems(editorSlug);
      scheduleEditorPreview(); if (editorGizmo) editorGizmo.sync();
      refreshGenerate();
    };
    $('tte-save-go').onclick = saveEditorToken;
    $('tte-save-show').onchange = function () { this.dataset.touched = '1'; };
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && editorSlug) closeEditor(); });
  }

  var edPrevTimer = null, edPrevSeq = 0;
  function scheduleEditorPreview() { if (!editorSlug) return; clearTimeout(edPrevTimer); edPrevTimer = setTimeout(liveEditor, sliderWait(liveEditor, 260)); }
  function doEditorPreview() {
    checkStale();
    if (!editorSlug) return;
    var box = $('tte-preview');
    if (!pyReady) { box.innerHTML = '<span class="ph">Preview will appear once loading finishes…</span>'; return; }
    var sl = editorSlug, mySeq = ++edPrevSeq;
    var o = quickOpts();
    o.preview_scale = 0.55;
    // The editor edits the GENERATED token; previewing a saved one here
    // would make every slider a no-op.
    o.ignore_premade = true;
    return callWorker('preview', { payload: payloadFor(sl), opts: o, art: artList([sl]) })
      .then(function (res) {
        function current() { return mySeq === edPrevSeq && editorSlug === sl; }
        if (!current()) return;
        if (res.error) { box.innerHTML = '<span class="ph">No art for this character</span>'; if (editorGizmo) editorGizmo.sync(); return; }
        return showToken(box, res.bytes, current, editorGizmo);
      })
      .catch(function (e) { if (mySeq === edPrevSeq) box.innerHTML = '<span class="ph">Could not show a preview.</span>'; console.error(e); });
  }

  /* ---- interactive transform tool (drag/scale/rotate on the preview) ---- */
  /* Drives the SAME adjustment values as the sliders — dragging the box moves the
     asset (dx/dy), a corner resizes it (scale), the top handle rotates it (rot). */
  var GEO = null, mainGizmo = null, editorGizmo = null;
  var ADJ_RANGE = {};
  ADJ_FIELDS.forEach(function (f) { if (f.k && f.min != null) ADJ_RANGE[f.k] = { min: f.min, max: f.max }; });
  function clampAdj(k, v) { var r = ADJ_RANGE[k]; return r ? Math.max(r.min, Math.min(r.max, v)) : v; }
  var GZ_ASSETS = {
    bg:     { scale: 'bg_scale',     dx: 'bg_dx',     dy: 'bg_dy',     rot: 'bg_rot',     label: 'Background' },
    icon:   { scale: 'icon_scale',   dx: 'icon_dx',   dy: 'icon_dy',   rot: 'icon_rot',   label: 'Icon' },
    leaves: { scale: 'leaf_scale',   dx: 'leaf_dx',   dy: 'leaf_dy',   rot: 'leaf_rot',   label: 'Leaves' },
    flower: { scale: 'flower_scale', dx: 'flower_dx', dy: 'flower_dy', rot: 'flower_rot', label: 'Flower' },
    fn:     { scale: 'fn_scale',     dx: 'fn_dx',     dy: 'fn_dy',     rot: 'fn_rot',     label: '1st-Night Leaf' },
    on:     { scale: 'on_scale',     dx: 'on_dx',     dy: 'on_dy',     rot: 'on_rot',     label: 'Other-Nights Leaf' }
  };
  var GZ_ORDER = ['bg', 'icon', 'leaves', 'flower', 'fn', 'on'];
  function assetPresent(c, key) {
    if (!c) return false;
    if (key === 'bg' || key === 'icon') return true;
    if (key === 'flower') return !!c.setup;
    if (key === 'leaves') return ((c.reminders || []).length + (c.remindersGlobal || []).length) > 0;
    if (key === 'fn') return (Number(c.firstNight) || 0) > 0;
    if (key === 'on') return (Number(c.otherNight) || 0) > 0;
    return false;
  }
  function gzNum(v) { v = Number(v); return isFinite(v) ? v : 0; }

  function createGizmo(previewEl, ctx) {
    var layer = document.createElement('div'); layer.className = 'tt-gz-layer';
    var box = document.createElement('div'); box.className = 'tt-gz-box';
    box.innerHTML =
      '<span class="tt-gz-h tt-gz-c" data-role="scale" data-c="tl"></span>' +
      '<span class="tt-gz-h tt-gz-c" data-role="scale" data-c="tr"></span>' +
      '<span class="tt-gz-h tt-gz-c" data-role="scale" data-c="br"></span>' +
      '<span class="tt-gz-h tt-gz-c" data-role="scale" data-c="bl"></span>' +
      '<span class="tt-gz-rotline"></span>' +
      '<span class="tt-gz-h tt-gz-rot" data-role="rot" title="Rotate"></span>';
    layer.appendChild(box);
    var asset = null, drag = null;

    // token-pixel -> displayed-pixel mapping for the current asset + placement
    function metrics() {
      var img = previewEl.querySelector('img');
      if (!GEO || !asset || !img || !img.width) return null;
      var g = GEO.assets[asset]; if (!g) return null;
      var A = GZ_ASSETS[asset];
      var pr = previewEl.getBoundingClientRect(), ir = img.getBoundingClientRect();
      var sx = ir.width / GEO.canvas[0];                 // frame-space token px -> display px
      var cm = gzNum(opts.char_margin) || 1.05;
      var m = (g.space === 'content') ? sx / cm : sx;    // this asset's plane
      var dx = gzNum(ctx.get(A.dx)), dy = gzNum(ctx.get(A.dy));
      var sc = gzNum(ctx.get(A.scale)), rot = gzNum(ctx.get(A.rot));
      var bx = g.cx + dx, by = g.cy + dy;
      if (g.space === 'content') { bx += GEO.contentRef[0] * (cm - 1); by += GEO.contentRef[1] * (cm - 1); }
      var ox = ir.left - pr.left, oy = ir.top - pr.top;
      // "Everything" resizes each piece where it stands (web_render.py), so
      // the box follows: the icon about its centre, the top leaves from the
      // rim down, and the night leaves and flower about the point where they
      // meet the edge. The background never changes.
      var all = asset === 'bg' ? 1 : (gzNum(ctx.get('all_scale')) || 1);
      var w = g.w * sc, h = g.h * sc;
      if (all !== 1) {
        if (asset === 'leaves') {
          by = (by - h / 2) + h * all / 2;
        } else if (asset === 'fn' || asset === 'on' || asset === 'flower') {
          var D = GEO.disk || [GEO.contentRef[0], GEO.contentRef[1], 437];
          var vx = bx - D[0], vy = by - D[1], len = Math.hypot(vx, vy) || 1;
          var px = D[0] + vx / len * D[2], py = D[1] + vy / len * D[2];
          bx = px + (bx - px) * all; by = py + (by - py) * all;
        }
        w *= all; h *= all;
      }
      return {
        m: m, rot: rot, boxW: w * m, boxH: h * m,
        left: ox + bx * m, top: oy + by * m
      };
    }
    function position() {
      var mt = metrics();
      if (!mt) { box.style.display = 'none'; return; }
      box.style.display = '';
      box.style.width = Math.max(12, mt.boxW) + 'px';
      box.style.height = Math.max(12, mt.boxH) + 'px';
      box.style.left = mt.left + 'px';
      box.style.top = mt.top + 'px';
      box.style.transform = 'translate(-50%,-50%) rotate(' + mt.rot + 'deg)';
    }
    function sync() {
      if (!asset) { if (layer.parentNode) layer.parentNode.removeChild(layer); return; }
      if (getComputedStyle(previewEl).position === 'static') previewEl.style.position = 'relative';
      if (layer.parentNode !== previewEl) previewEl.appendChild(layer);
      var img = previewEl.querySelector('img');
      if (img && !img.width) img.addEventListener('load', position, { once: true });
      position();
    }
    function boxCenter() { var r = box.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }
    function onDown(e) {
      if (!asset) return;
      var mt = metrics(); if (!mt) return;
      e.preventDefault();
      var A = GZ_ASSETS[asset], c = boxCenter();
      drag = {
        role: (e.target.getAttribute && e.target.getAttribute('data-role')) || 'move',
        x0: e.clientX, y0: e.clientY, m: mt.m,
        dx0: gzNum(ctx.get(A.dx)), dy0: gzNum(ctx.get(A.dy)),
        sc0: gzNum(ctx.get(A.scale)), rot0: gzNum(ctx.get(A.rot)),
        cx: c.x, cy: c.y,
        d0: Math.max(8, Math.hypot(e.clientX - c.x, e.clientY - c.y)),
        a0: Math.atan2(e.clientY - c.y, e.clientX - c.x)
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    }
    function onMove(e) {
      if (!drag) return;
      var A = GZ_ASSETS[asset];
      if (drag.role === 'scale') {
        var d = Math.hypot(e.clientX - drag.cx, e.clientY - drag.cy);
        ctx.set(A.scale, clampAdj(A.scale, Math.round(drag.sc0 * (d / drag.d0) * 100) / 100));
      } else if (drag.role === 'rot') {
        var a = Math.atan2(e.clientY - drag.cy, e.clientX - drag.cx);
        var deg = drag.rot0 + (a - drag.a0) * 180 / Math.PI;
        while (deg > 180) deg -= 360; while (deg < -180) deg += 360;
        ctx.set(A.rot, clampAdj(A.rot, Math.round(deg)));
      } else {
        ctx.set(A.dx, clampAdj(A.dx, Math.round(drag.dx0 + (e.clientX - drag.x0) / drag.m)));
        ctx.set(A.dy, clampAdj(A.dy, Math.round(drag.dy0 + (e.clientY - drag.y0) / drag.m)));
      }
      position(); ctx.syncPanel(); ctx.rerender();
    }
    function onUp() {
      drag = null;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      ctx.rerender();
    }
    box.addEventListener('pointerdown', onDown);
    return { setAsset: function (k) { asset = k; sync(); }, getAsset: function () { return asset; }, sync: sync };
  }

  // Live render while dragging: keep at most one render in flight plus one pending,
  // so we update as fast as the worker sustains without ever backing up a queue.
  // Another character does not wait for the last one (its icon may still be downloading).
  function coalesced(run, slug) {
    var job = null;
    function tick() {
      var sl = slug();
      if (job && job.slug === sl) { job.again = true; return; }
      var mine = job = { slug: sl, again: false }, t = performance.now();
      new Promise(function (res) { res(run()); }).catch(function (e) { console.error(e); }).then(function () {
        if (job !== mine) return;
        job = null; tick.ms = performance.now() - t;
        if (mine.again) tick();
      });
    }
    tick.ms = Infinity;             // how long the last one took
    return tick;
  }
  /* How long a slider waits before the token is drawn. Where a token is drawn
     quickly it does not wait, and the token follows the slider; where it is
     slow, drawing every step on the way would only hold up the last one. */
  var LIVE_MS = 150;
  function sliderWait(live, slow) { return live.ms < LIVE_MS ? 0 : slow; }
  var liveMain = coalesced(doPreview, function () { return renderSlugs()[0]; });
  var liveEditor = coalesced(doEditorPreview, function () { return editorSlug; });

  function globalCtx() {
    return {
      get: function (k) { return globalVal(k); },
      set: function (k, v) { if (v === baseVal(k)) delete adjState.global[k]; else adjState.global[k] = v; saveAdj(); },
      syncPanel: function () { syncAdjPanel('ga-', globalVal); },
      rerender: liveMain
    };
  }
  function editorCtx() {
    return {
      get: function (k) { return editorSlug ? mergedAdj(editorSlug)[k] : ADJ_DEF[k]; },
      set: function (k, v) {
        if (!editorSlug) return;
        var p = perOf(editorSlug), base = globalVal(k);
        if (v === base) delete p.adj[k]; else p.adj[k] = v; saveAdj();
      },
      syncPanel: function () { if (editorSlug) syncAdjPanel('ta-', function (k) { return mergedAdj(editorSlug)[k]; }); },
      rerender: liveEditor
    };
  }

  function buildTfBar(barId, gizmo, charFor, note) {
    var bar = $(barId); if (!bar) return;
    var c = charFor();
    var a = gizmo.getAsset();
    if (a && !assetPresent(c, a)) { gizmo.setAsset(null); a = null; }
    var chips = GZ_ORDER.map(function (k) {
      var present = assetPresent(c, k);
      return '<button type="button" class="tt-tf-chip' + (a === k ? ' on' : '') + '" data-asset="' + k + '"' +
        (present ? '' : ' disabled') + '>' + esc(GZ_ASSETS[k].label) + '</button>';
    }).join('');
    bar.innerHTML = '<span class="tt-tf-label">Transform ' + note + ':</span>' + chips +
      (a ? '<span class="tt-tf-hint">Drag to move &middot; corner to resize &middot; top handle to rotate</span>' : '');
  }
  function refreshMainTf() { if (mainGizmo) { buildTfBar('tt-tf-bar', mainGizmo, function () { return charOf(renderSlugs()[0]); }, '(all tokens)'); mainGizmo.sync(); } }
  function refreshEditorTf() { if (editorGizmo) { buildTfBar('tte-tf-bar', editorGizmo, function () { return editorSlug ? charOf(editorSlug) : null; }, '(this token)'); editorGizmo.sync(); } }

  function wireTransform() {
    mainGizmo = createGizmo($('preview'), globalCtx());
    editorGizmo = createGizmo($('tte-preview'), editorCtx());
    function wireBar(barId, gizmo, refresh) {
      var bar = $(barId); if (!bar) return;
      bar.addEventListener('click', function (e) {
        var b = e.target.closest && e.target.closest('.tt-tf-chip');
        if (!b || b.disabled) return;
        var k = b.getAttribute('data-asset');
        gizmo.setAsset(gizmo.getAsset() === k ? null : k);
        refresh();
      });
    }
    wireBar('tt-tf-bar', mainGizmo, refreshMainTf);
    wireBar('tte-tf-bar', editorGizmo, refreshEditorTf);
    refreshMainTf();
    window.addEventListener('resize', function () { if (mainGizmo) mainGizmo.sync(); if (editorGizmo) editorGizmo.sync(); });
    loadGeometry();
  }
  function loadGeometry() {
    return callWorker('geometry', {}).then(function (g) {
      GEO = g; refreshMainTf(); if (editorSlug) refreshEditorTf();
    }).catch(function () {});
  }

  /* ---- custom assets card ---- */
  function fileToB64(file) {
    return new Promise(function (res, rej) {
      var r = new FileReader();
      r.onload = function () { res(String(r.result).split(',', 2)[1]); };
      r.onerror = function () { rej(new Error('the file could not be read')); };
      r.readAsDataURL(file);
    });
  }
  function effAsset(kind) { return customAssets[kind] || style.assets[kind] || null; }
  function assetStatusHTML(kind) {
    return customAssets[kind]
      ? '<span class="tt-asset-on">Custom <span class="ico ico-check" aria-hidden="true"></span></span>'
      : style.assets[kind] ? '<span class="tt-asset-on">Your style</span>'
      : '<span class="tt-asset-off">Default</span>';
  }
  function renderAssets() {
    var html = '';
    ASSET_SLOTS.forEach(function (s) {
      html += '<div class="tt-asset-row" data-kind="' + s[0] + '">' +
        '<label>' + s[1] + '</label>' +
        '<span class="tt-asset-status" id="as-' + s[0] + '">' + assetStatusHTML(s[0]) + '</span>' +
        '<input type="file" accept="image/png,image/jpeg,image/webp" id="af-' + s[0] + '" hidden>' +
        '<button type="button" class="tt-btn-sm tt-asset-up" data-kind="' + s[0] + '">Upload</button>' +
        '<button type="button" class="tt-btn-sm tt-asset-rm" data-kind="' + s[0] + '">Reset</button>' +
        '</div>';
    });
    $('tt-assets-panel').innerHTML = html;
  }
  function applyAsset(kind, b64) {
    return callWorker('asset', { kind: kind, b64: b64 }).then(function () {
      customAssets[kind] = b64; saveAssets(); artChanged();
      $('as-' + kind).innerHTML = assetStatusHTML(kind);
      schedulePreview(); scheduleEditorPreview();
    });
  }
  function wireAssets() {
    renderAssets();
    $('tt-assets-panel').addEventListener('click', function (e) {
      var up = e.target.closest('.tt-asset-up');
      if (up) { $('af-' + up.dataset.kind).click(); return; }
      var rm = e.target.closest('.tt-asset-rm');
      if (rm) {
        var kind = rm.dataset.kind;
        delete customAssets[kind]; saveAssets(); artChanged();
        (style.assets[kind] ? callWorker('asset', { kind: kind, b64: style.assets[kind] })
                            : callWorker('assetClear', { kind: kind })).then(function () {
          $('as-' + kind).innerHTML = assetStatusHTML(kind);
          schedulePreview(); scheduleEditorPreview();
        }).catch(function () {});
      }
    });
    ASSET_SLOTS.forEach(function (s) {
      $('af-' + s[0]).addEventListener('change', function () {
        var f = this.files && this.files[0]; if (!f) return;
        if (f.size > 4 * 1024 * 1024) { showMsg('err', 'That image is over 4&nbsp;MB. Please use a smaller file.'); this.value = ''; return; }
        var kind = s[0], input = this;
        fileToB64(f).then(function (b64) { return applyAsset(kind, b64); })
          .catch(function (e) { showMsg('err', 'Could not apply that image: ' + esc(e.message)); })
          .then(function () { input.value = ''; });
      });
    });
    // re-apply persisted custom assets (queued until the engine is ready)
    ASSET_SLOTS.forEach(function (s) {
      var b64 = effAsset(s[0]);
      if (b64) callWorker('asset', { kind: s[0], b64: b64 }).catch(function () {});
    });
  }

  /* ---- custom style ---- */
  function hasStyle() { return Object.keys(style.adj).length + Object.keys(style.assets).length > 0; }
  function styleSummary() {
    var n = Object.keys(style.adj).length, a = Object.keys(style.assets).length;
    if (!n && !a) return 'No custom style yet. Tokens start from the standard look.';
    return 'Your custom style is on: ' + n + ' adjustment' + (n === 1 ? '' : 's') +
      ' and ' + a + ' piece' + (a === 1 ? '' : 's') + ' of custom art, used on every token you make.';
  }
  function refreshStyleUI(msg) {
    artChanged();
    $('tt-style-msg').textContent = msg || styleSummary();
    $('tt-style-reset').disabled = !hasStyle();
    ASSET_SLOTS.forEach(function (s) { var el = $('as-' + s[0]); if (el) el.innerHTML = assetStatusHTML(s[0]); });
    syncAdjPanel('ga-', globalVal);
    if (editorSlug) syncAdjPanel('ta-', function (k) { return mergedAdj(editorSlug)[k]; });
    schedulePreview(); scheduleEditorPreview();
    if (mainGizmo) mainGizmo.sync(); if (editorGizmo) editorGizmo.sync();
  }
  /* getVal is where the look comes from: one token (the editor) or All
     Tokens. What it saved is folded in so nothing counts twice: All Tokens
     and that token's own adjustments are cleared, and the art moves into the
     style. The worker already draws that art, so it needs telling nothing. */
  function saveStyle(getVal, fromSlug) {
    var next = { adj: {}, assets: {} };
    Object.keys(ADJ_DEF).forEach(function (k) { var v = getVal(k); if (v !== ADJ_DEF[k]) next.adj[k] = v; });
    ASSET_SLOTS.forEach(function (s) { var b = effAsset(s[0]); if (b) next.assets[s[0]] = b; });
    try { localStorage.setItem(STYLE_KEY, JSON.stringify(next)); }
    catch (e) { return 'That style is too big to keep in this browser. Try smaller custom art.'; }
    style = next; customAssets = {}; adjState.global = {};
    if (fromSlug && adjState.per[fromSlug]) adjState.per[fromSlug].adj = {};
    saveAdj(); saveAssets();
    refreshStyleUI('Saved. Every token you make now starts from this style.');
    return '';
  }
  function confirmReplace() {
    return !hasStyle() || confirm('Replace your current custom style with this one?');
  }
  function wireStyle() {
    $('tt-style-save').onclick = function () {
      if (!confirmReplace()) return;
      var err = saveStyle(globalVal, null); if (err) $('tt-style-msg').textContent = err;
    };
    $('tte-style-save').onclick = function () {
      if (!editorSlug || !confirmReplace()) return;
      var sl = editorSlug;
      var err = saveStyle(function (k) { return mergedAdj(sl)[k]; }, sl);
      $('tte-style-msg').textContent = err || 'Saved. Every token you make now starts from this one.';
    };
    $('tt-style-reset').onclick = function () {
      if (!confirm('Remove your custom style? Tokens go back to the standard look.')) return;
      var old = style.assets;
      style = { adj: {}, assets: {} };
      try { localStorage.removeItem(STYLE_KEY); } catch (e) {}
      Object.keys(old).forEach(function (kind) {
        if (!customAssets[kind]) callWorker('assetClear', { kind: kind }).catch(function () {});
      });
      refreshStyleUI('Custom style removed.');
    };
    refreshStyleUI();
  }

  /* ---- import script JSON ---- */
  function normTeam(t) {
    t = String(t || '').toLowerCase();
    if (t === 'traveler') return 'traveller';
    return t;
  }
  // Build an external-character record from a bundled official role, using the
  // official icon URL (role.image) for art. Returns null if the key doesn't
  // match a known official role.
  function officialExt(key, extSlugs) {
    var role = officialById[norm(key)];
    if (!role) return null;
    var base = 'off-' + norm(role.id || role.name), slug = base, n = 2;
    while (extSlugs[slug]) { slug = base + '-' + (n++); }
    extSlugs[slug] = true;
    return {
      slug: slug, ext: true, official: true,
      name: String(role.name), ability: String(role.ability || ''),
      team: normTeam(role.team), setup: !!role.setup,
      firstNight: Number(role.firstNight) || 0, otherNight: Number(role.otherNight) || 0,
      reminders: Array.isArray(role.reminders) ? role.reminders : [],
      remindersGlobal: Array.isArray(role.remindersGlobal) ? role.remindersGlobal : [],
      image: (typeof role.image === 'string' && /^https?:\/\//.test(role.image)) ? role.image : null
    };
  }
  // A short Latin id for text that has no Latin letters, the same every time.
  function textId(s) {
    var h = 5381; s = String(s || 'char');
    for (var i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
    return 'u' + h.toString(36);
  }
  function parseScriptJson(text) {
    var data = JSON.parse(text);
    if (!Array.isArray(data)) throw new Error('it is not a script JSON file.');
    var meta = null, wiki = [], ext = [], official = [], unknown = [];
    var byNorm = Object.create(null), extSlugs = Object.create(null), seen = Object.create(null);
    // A name with no Latin letters folds to nothing: it is its own key.
    function keyOf(x) { return norm(x) || String(x || '').trim().toLowerCase(); }
    allChars.forEach(function (c) { byNorm[keyOf(c.slug)] = c.slug; byNorm[keyOf(c.name)] = c.slug; });
    // The Script Builder signs its exports with a botchomebrew.wiki credits
    // Fabled (buildCreditsFabled in assets/render.js). It is the site crediting
    // the creators, not a character anybody plays, so it never becomes a token.
    var CREDITS_ID = (typeof window !== 'undefined' && window.CREDITS_FABLED_ID) || 'botchomebrewwiki';
    function isCreditsFabled(item) {
      if (typeof item === 'string') return norm(item) === CREDITS_ID;
      if (!item || typeof item !== 'object') return false;
      return norm(item.id) === CREDITS_ID || norm(item.name) === CREDITS_ID;
    }
    data.forEach(function (item) {
      if (item && typeof item === 'object' && item.id === '_meta') { meta = item; return; }
      // Skipped silently — listing it as unknown would be reporting the wiki's
      // own signature back to the reader as a missing character.
      if (isCreditsFabled(item)) return;
      /* A bare id is how the official schema names one of the GAME's
         characters, so the official roster is asked first: a homebrew page
         that happens to share the name (there is more than one) must not
         take its place — the same order as resolveJinxTarget() in render.js
         (CLAUDE.md, gotcha 8). A wiki page is reached by its own identity,
         which no official id shares. */
      if (typeof item === 'string') {
        var offS = officialExt(item, extSlugs);
        if (offS) { official.push(offS); return; }
        if (byNorm[keyOf(item)]) { wiki.push(byNorm[keyOf(item)]); return; }
        unknown.push(item);
        return;
      }
      if (!item || typeof item !== 'object') return;
      // A bare reference ({id:"…"} with no ability of its own) points at an existing
      // wiki/official character, so resolve it to the wiki copy — or, failing that,
      // to a bundled official role. A full object that carries its own ability is a
      // complete definition — use it AS-IS as an external character, even when a wiki
      // character shares its name, so imported characters aren't silently overwritten
      // by a same-named (but different) wiki one.
      if (!item.ability) {
        // The id before the name, and at each step official first (above).
        var offR = officialExt(item.id, extSlugs);
        if (offR) { official.push(offR); return; }
        var hit = byNorm[keyOf(item.id)];
        if (!hit) {
          offR = officialExt(item.name, extSlugs);
          if (offR) { official.push(offR); return; }
          hit = byNorm[keyOf(item.name)];
        }
        if (hit) { wiki.push(hit); return; }
        unknown.push(item.id || item.name || '?'); return;
      }
      if (!item.name) { unknown.push(item.id || '?'); return; }
      /* `image` is the official schema's 1-3 icons — for a traveller its
         unaligned, good and evil tokens. Taking image[0] and dropping the
         rest is how an imported traveller lost the two versions that are
         the point of it being a traveller. */
      var imgs = Array.isArray(item.image) ? item.image : [item.image];
      var img = imgs[0];
      function remoteImg(u) { return (typeof u === 'string' && /^https?:\/\//.test(u)) ? u : null; }
      // The very same entry twice is one character; two that only share an
      // id (or whose ids have no Latin letters) each keep a slug of their own.
      var same = JSON.stringify([item.id, item.name, item.ability, item.team, item.image]);
      if (seen[same]) return;
      seen[same] = true;
      var base = 'ext-' + (norm(item.id || item.name) || textId(item.id || item.name)), slug = base, n = 2;
      while (extSlugs[slug] || (charBySlug[slug] && !charBySlug[slug].ext)) { slug = base + '-' + (n++); }
      extSlugs[slug] = true;
      ext.push({
        slug: slug, ext: true,
        name: String(item.name), ability: String(item.ability),
        team: normTeam(item.team), setup: !!item.setup,
        firstNight: Number(item.firstNight) || 0, otherNight: Number(item.otherNight) || 0,
        reminders: Array.isArray(item.reminders) ? item.reminders : [],
        remindersGlobal: Array.isArray(item.remindersGlobal) ? item.remindersGlobal : [],
        image: remoteImg(img),
        imageAlt: remoteImg(imgs[1]),
        imageAlt2: remoteImg(imgs[2])
      });
    });
    // Official roles resolve through the same external pipeline (art fetched by
    // slug), so merge them into ext for the caller; keep the count separate too.
    return { meta: meta, wiki: wiki, ext: ext.concat(official), official: official, unknown: unknown };
  }
  function fetchExtArt(extList) {
    var withUrl = extList.filter(function (c) { return c.image; });
    var noUrl = extList.filter(function (c) { return !c.image; });
    var placeholderJobs = noUrl.map(function (c) {
      extArtStatus[c.slug] = 'failed';
      return callWorker('artBytes', { slug: c.slug, b64: TRANSPARENT_PNG });
    });
    /* Every version, under the FS name charVersions() will ask for. The
       alternates are deliberately NOT tracked in extArtStatus: that drives
       the "art couldn't be fetched, upload it by hand" list, which is about
       a character having no icon at all. A traveller whose evil art failed
       still has an icon, and offering a second upload box per version would
       make that list unreadable — the version simply prints its primary. */
    var extraJobs = [];
    extList.forEach(function (c) {
      charVersions(c).forEach(function (v) {
        if (v.key === 'main' || !v.url) return;
        extraJobs.push({ slug: v.fsSlug, url: v.url });
      });
    });
    var fetchJob = (withUrl.length || extraJobs.length)
      ? callWorker('fetchArt', { list: withUrl.map(function (c) { return { slug: c.slug, url: c.image }; }).concat(extraJobs) })
      : Promise.resolve({ ok: [], failed: [] });
    return Promise.all([fetchJob, Promise.all(placeholderJobs)]).then(function (r) {
      var res = r[0];
      /* Only a real character slug is tracked and given a blank placeholder.
         A failed ALTERNATE is a different thing: writing a transparent PNG
         for it would print a blank second token, where leaving the file
         absent makes the Python skip that payload and the character comes
         out with the icons that did arrive. charBySlug is the test — an
         alternate's FS name is never a character. */
      (res.ok || []).forEach(function (sl) { if (charBySlug[sl]) extArtStatus[sl] = 'ok'; });
      var failJobs = (res.failed || []).filter(function (sl) { return charBySlug[sl]; })
        .map(function (sl) {
          extArtStatus[sl] = 'failed';
          return callWorker('artBytes', { slug: sl, b64: TRANSPARENT_PNG });
        });
      return Promise.all(failJobs);
    }).then(renderArtWarnings);
  }
  function renderArtWarnings() {
    var failed = setSlugs.filter(function (sl) { return charBySlug[sl] && charBySlug[sl].ext && extArtStatus[sl] === 'failed'; });
    var box = $('tt-art-warn');
    if (!failed.length) { box.style.display = 'none'; box.innerHTML = ''; return; }
    var html = '<p><strong>Art couldn\u2019t be loaded for ' + failed.length + ' character' + (failed.length === 1 ? '' : 's') + '.</strong> ' +
      'Upload art for them, or their tokens print with a blank centre:</p>';
    failed.forEach(function (sl) {
      html += '<div class="tt-warn-row"><span>' + esc(charBySlug[sl].name) + '</span>' +
        '<input type="file" accept="image/png,image/jpeg,image/webp" id="wf-' + esc(sl) + '" hidden>' +
        '<button type="button" class="tt-btn-sm tt-warn-up" data-slug="' + esc(sl) + '">Upload art</button></div>';
    });
    box.innerHTML = html;
    box.style.display = '';
    failed.forEach(function (sl) {
      $('wf-' + sl).addEventListener('change', function () {
        var f = this.files && this.files[0]; if (!f) return;
        fileToB64(f).then(function (b64) {
          return callWorker('artBytes', { slug: sl, b64: b64 });
        }).then(function () {
          extArtStatus[sl] = 'ok'; artChanged();
          renderArtWarnings(); schedulePreview(); scheduleEditorPreview();
        }).catch(function (e) { showMsg('err', 'Upload failed: ' + esc(e.message)); });
      });
    });
    // Assigned, not added: this runs again on every upload.
    box.onclick = function (e) {
      var b = e.target.closest('.tt-warn-up');
      if (b) $('wf-' + b.dataset.slug).click();
    };
  }
  /* ---- import: a page of this wiki, a file, or pasted JSON ---- */
  var wikiPick = null, importFrom = null;
  function openImport() {
    importFrom = document.activeElement;
    $('tt-import').classList.add('open'); document.body.style.overflow = 'hidden';
    $('tt-import-text').value = ''; $('tt-import-file').value = '';
    wikiPick.focus();
  }
  function closeImport() {
    if (!$('tt-import').classList.contains('open')) return;
    $('tt-import').classList.remove('open'); document.body.style.overflow = '';
    var back = importFrom && importFrom.isConnected ? importFrom : $('tt-import-open');
    importFrom = null;
    back.focus();
  }
  // The set becomes these characters.
  function replaceSet(next) {
    resetCounts(setSlugs.concat(next));
    setSlugs = next;
    ovrBySlug = Object.create(null); saveOvr();
    saveExt(); saveSet(); renderAll(); refreshGenerate(); schedulePreview();
    closeImport();
    showTab('set');
  }
  function importPage(p, btn) {
    btn.classList.add('busy');
    pageSlugs(p.type, p.key).then(function (list) {
      btn.classList.remove('busy');
      var r = resolveSlugs(list);
      if (!r.valid.length) { closeImport(); showMsg('err', 'There is nothing to print there yet. Your set was left as it was.'); return; }
      replaceSet(r.valid);
      showMsg(r.lost.length ? 'warn' : 'ok', '\u201C' + esc(p.name) + '\u201D: ' + plural(r.valid.length, 'character', 'characters') + '.' +
        (r.lost.length ? ' ' + LOST + nameList(r.lost) + '.' : ''));
      var ext = r.valid.map(function (sl) { return charBySlug[sl]; }).filter(function (c) { return c.ext && extArtStatus[c.slug] !== 'ok'; });
      if (ext.length) fetchExtArt(ext).then(function () { schedulePreview(); });
    }).catch(function (e) { btn.classList.remove('busy'); closeImport(); showMsg('err', esc(e.message)); });
  }
  function importJSON(text) {
    text = String(text || '').trim();
    if (!text) { $('tt-import-text').focus(); return; }
    var parsed;
    try { parsed = parseScriptJson(text); }
    catch (e) { showMsg('err', 'Could not read that JSON: ' + esc(e.message)); closeImport(); return; }
    // Worked out in full before anything changes: nothing found keeps the
    // set as it is, and a partial file replacing a set asks first.
    var next = uniq(parsed.wiki.concat(parsed.ext.map(function (c) { return c.slug; })));
    var unknown = uniq(parsed.unknown.map(String));
    if (!next.length) {
      closeImport();
      showMsg('err', 'Nothing in that JSON matched a character, so your set was left as it was.' + skippedHTML(unknown));
      return;
    }
    if (unknown.length && setSlugs.length &&
        !confirm('Only ' + next.length + ' of ' + (next.length + unknown.length) + ' characters were found.\n\nNot found: ' +
                 unknown.slice(0, 20).join(', ') + (unknown.length > 20 ? ', \u2026' : '') +
                 '\n\nReplace your current set with the ones that were found?')) {
      return;
    }
    parsed.ext.forEach(function (c) { charBySlug[c.slug] = c; });
    replaceSet(next);
    var bits = [];
    if (parsed.wiki.length) bits.push(parsed.wiki.length + ' from this wiki');
    if (parsed.official.length) bits.push(parsed.official.length + ' official');
    var extCount = parsed.ext.length - parsed.official.length;
    if (extCount > 0) bits.push(extCount + ' external');
    var title = parsed.meta && parsed.meta.name ? ' \u201C' + esc(parsed.meta.name) + '\u201D' : '';
    var msg = 'Imported' + title + ': ' + plural(setSlugs.length, 'character', 'characters') + ' (' + bits.join(', ') + ').';
    showMsg(unknown.length ? 'warn' : 'ok', msg + skippedHTML(unknown));
    fetchExtArt(parsed.ext).then(function () { schedulePreview(); });
  }
  function wireImport() {
    wikiPick = window.ToolShell.wikiPicker($('tt-wiki'), { onPick: importPage });
    $('tt-import-open').onclick = openImport;
    $('tt-import-close').onclick = closeImport;
    $('tt-import').addEventListener('click', function (e) { if (e.target === $('tt-import')) closeImport(); });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && $('tt-import').classList.contains('open')) { e.preventDefault(); closeImport(); }
    });
    $('tt-import-pick').onclick = function () { $('tt-import-file').click(); };
    $('tt-import-file').addEventListener('change', function () {
      var f = this.files && this.files[0]; if (!f) return;
      this.value = '';
      var r = new FileReader();
      r.onload = function () { importJSON(r.result); };
      r.onerror = function () { closeImport(); showMsg('err', 'Could not read that file.'); };
      r.readAsText(f);
    });
    $('tt-import-go').onclick = function () { importJSON($('tt-import-text').value); };
  }

  /* ---- options ---- */
  function wireOptions() {
    function seg(id, key, cast) {
      var g = $(id);
      g.querySelectorAll('button').forEach(function (btn) {
        btn.onclick = function () {
          g.querySelectorAll('button').forEach(function (b) { b.setAttribute('aria-pressed', 'false'); });
          btn.setAttribute('aria-pressed', 'true');
          opts[key] = cast ? cast(btn.dataset.v) : btn.dataset.v;
          schedulePreview();
        };
      });
    }
    seg('opt-paper', 'paper');
    wireCustomPaper();
    seg('opt-format', 'format');
    seg('opt-layout', 'layout');
    seg('opt-dpi', 'dpi', Number);

    /* Custom page size. Typed in mm, cm or inches and handed to Python in
       mm; web_render.py clamps it again, so this is only the reader's side.
       The last size is remembered, the choice of Custom with it. */
    function wireCustomPaper() {
      var row = $('opt-custom-paper'), w = $('opt-paper-w'), h = $('opt-paper-h'),
          unit = $('opt-paper-unit'), note = $('opt-paper-note');
      if (!row) return;
      var PER = { mm: 1, cm: 10, 'in': 25.4 }, MIN = 60, MAX = 432;
      var noteText = note.innerHTML, noteTimer = 0;
      var saved = {};
      try { saved = JSON.parse(localStorage.getItem(PAPER_KEY)) || {}; } catch (e) {}
      if (PER[saved.unit]) unit.value = saved.unit;
      function show(mm) { return String(Math.round(mm / PER[unit.value] * 100) / 100); }
      var wmm = Number(saved.w) > 0 ? Number(saved.w) : 210, hmm = Number(saved.h) > 0 ? Number(saved.h) : 297;
      w.value = show(wmm); h.value = show(hmm);
      function clamp(v) { return Math.min(MAX, Math.max(MIN, v)); }
      // Parse only what was typed: switching the unit re-displays the size
      // rounded, and reading that back would nudge it (297 mm -> 296.93).
      function read(which) {
        var f = PER[unit.value];
        var v = parseFloat(which.value) * f;
        if (v > 0) { if (which === w) wmm = v; else hmm = v; }
        apply(parseFloat(w.value) > 0 && parseFloat(h.value) > 0);
      }
      function apply(ok) {
        var off = ok === false || wmm < MIN || wmm > MAX || hmm < MIN || hmm > MAX;
        // Once the typing pauses: a note redrawn on every digit cuts the
        // box's own undo up digit by digit.
        clearTimeout(noteTimer);
        noteTimer = setTimeout(function () {
          note.classList.toggle('warn', off);
          note.innerHTML = off
            ? 'Sides must be 60&nbsp;mm to 432&nbsp;mm (about 2.4 to 17 inches); printing at ' +
              Math.round(clamp(wmm)) + '&nbsp;&times;&nbsp;' + Math.round(clamp(hmm)) + '&nbsp;mm.'
            : noteText;
        }, 250);
        opts.paper_w_mm = clamp(wmm);
        opts.paper_h_mm = clamp(hmm);
        try { localStorage.setItem(PAPER_KEY, JSON.stringify({ w: wmm, h: hmm, unit: unit.value, custom: opts.paper === 'Custom', paper: opts.paper })); } catch (e) {}
      }
      function sync() { row.hidden = opts.paper !== 'Custom'; }
      var tm = null;
      function changed() { read(this); clearTimeout(tm); tm = setTimeout(schedulePreview, 350); }
      w.oninput = changed; h.oninput = changed;
      unit.onchange = function () { w.value = show(wmm); h.value = show(hmm); apply(); };
      $('opt-paper').querySelectorAll('button').forEach(function (btn) {
        btn.addEventListener('click', function () { sync(); apply(); });
      });
      // the paper picked last time (an older save only says whether it was Custom)
      var last = saved.custom ? 'Custom' : saved.paper === 'Letter' ? 'Letter' : '';
      if (last) {
        var c = $('opt-paper').querySelector('button[data-v="' + last + '"]');
        if (c) c.click();
      }
      apply(); sync();
    }

    function rng(id, outId, key, fmt, toVal) {
      var r = $(id), o = $(outId);
      r.oninput = function () {
        o.innerHTML = fmt(r.value);
        opts[key] = toVal ? toVal(r.value) : Number(r.value);
        schedulePreview();
      };
    }
    rng('opt-cmargin', 'out-cmargin', 'char_margin', function (v) { return v + '%'; }, function (v) { return 1 + Number(v) / 100; });
    rng('opt-rmargin', 'out-rmargin', 'rem_margin', function (v) { return v + '%'; }, function (v) { return 1 + Number(v) / 100; });
    rng('opt-pad', 'out-pad', 'pad_mm', function (v) { return v + '&nbsp;mm'; });

    $('opt-char').onchange = function () { opts.want_char = this.checked; refreshGenerate(); };
    $('opt-rem').onchange = function () { opts.want_rem = this.checked; refreshGenerate(); };
    $('opt-official').onchange = function () { opts.want_official = this.checked; refreshGenerate(); schedulePreview(); };
  }

  /* ---- payloads ---- */
  // Some characters carry a small credit mark in their name (e.g. the ∇ on
  // Academy characters, ♊︎ on the Herbalist). Keep it on the wiki, but strip
  // it from tokens so the name arc stays clean.
  function stripCreditMarks(name) {
    var plain = String(name || '')
      .replace(/[\p{Sm}\p{So}\p{Sk}\uFE00-\uFE0F]/gu, '')
      .replace(/\s+/g, ' ').trim();
    return plain || String(name || '').trim();     // a name that is only a symbol
  }
  /* One printed token. `ver` says which icon (null = the character's first),
     and `o` how many copies and whether this payload carries the reminders. */
  function payloadFor(sl, ver, o) {
    var c = charOf(sl);
    o = o || {};
    var v = ver || leadVersion(sl);
    /* The saved token replaces the LEAD token only (the payload carrying the
       reminders): it is one finished image, and a traveller's extra good/evil
       versions are exactly the tokens it is not. Missing from the worker FS
       (fetch failed) the Python quietly falls back to generating. */
    var pm = (o.rems === false || c.scriptVersion) ? null : premadeUrl(c);
    return {
      _label: c.name + (v && v.key !== 'main' ? ' (' + v.label + ')' : ''),
      _premade: pm ? ('art/' + sl + '-premade.png') : undefined,
      name: stripCreditMarks(c.name), ability: c.ability, team: c.team,
      firstNight: c.firstNight, otherNight: c.otherNight, setup: c.setup,
      reminders: c.reminders || [], remindersGlobal: c.remindersGlobal || [],
      _art: 'art/' + ((v && v.fsSlug) || sl) + '.png',
      /* The alternates inherit the primary's framing. Evil art is often
         drawn to a different crop and would want its own icon_scale/dx/dy,
         but the per-token editor is reached through charBySlug and a version
         is not a character in there — so that is a switch for the editor to
         grow later, not a reason to leave these unadjusted. */
      _adj: mergedAdj(sl),
      _count: o.count == null ? charCount(sl) : o.count,
      // Reminders belong to the character, not to one of its icons: only the
      // lead payload carries them or a traveller would print two of each.
      _rem: (o.rems === false) ? []
        : remEntries(c).map(function (r) { return { text: r.text, count: remCount(sl, r.text, r.def) }; })
    };
  }
  /* Every token this character contributes — one per version being printed.
     A version switched off still leaves its payload in place with zero
     copies when it is the lead, so switching everything off loses the
     character token without also losing its reminder tokens. */
  function payloadsFor(sl) {
    var c = charBySlug[sl];
    if (!c) return [];
    var all = charVersions(c);
    if (all.length < 2) return [payloadFor(sl)];
    var on = printVersions(sl);
    var out = [payloadFor(sl, on[0] || all[0], { count: on.length ? charCount(sl) : 0 })];
    for (var i = 1; i < on.length; i++) out.push(payloadFor(sl, on[i], { rems: false }));
    return out;
  }
  function artList(slugs) {
    var out = [];
    slugs.forEach(function (sl) {
      var c = charBySlug[sl];
      if (!c || c.ext) return;   // ext art lives in the worker FS already
      var vs = printVersions(sl);
      if (!vs.length) vs = charVersions(c).slice(0, 1);
      vs.forEach(function (v) { out.push({ slug: v.fsSlug, url: v.url }); });
      // A script's wording is drawn live: the saved token carries the wiki's.
      var pm = hasOvr(sl) ? null : premadeUrl(c);
      if (pm) out.push({ slug: sl + '-premade', url: pm });
    });
    return out;
  }

  /* ---- preview (debounced, rendered in the worker) ---- */
  /* A preview is looked at and thrown away, so it is sent uncompressed
     (opts.quick). What is kept, saving a token to a page and the sheets,
     never asks for this and gets a proper PNG. */
  function quickOpts() { return Object.assign({}, opts, { quick: true }); }
  /* Puts a finished preview in its box once the browser has it decoded, so
     the token on screen stays until the next can take its place. */
  function showToken(box, bytes, current, gizmo) {
    var img = new Image();
    img.alt = 'token preview';
    img.src = URL.createObjectURL(new Blob([bytes], { type: 'image/png' }));
    function put() {
      if (!current()) { URL.revokeObjectURL(img.src); return; }
      if (box.tokenURL) URL.revokeObjectURL(box.tokenURL);
      box.tokenURL = img.src;
      box.replaceChildren(img);
      if (gizmo) gizmo.sync();
    }
    return img.decode ? img.decode().then(put, put) : put();
  }
  var previewTimer = null, previewSeq = 0;
  // Behind an open token editor the main preview waits, so the editor's own goes first.
  function schedulePreview() { clearTimeout(previewTimer); previewTimer = setTimeout(liveMain, editorSlug ? 280 : sliderWait(liveMain, 280)); }
  function doPreview() {
    checkStale();
    var box = $('preview');
    var slugs = renderSlugs();
    if (!slugs.length) { previewSeq++; box.innerHTML = '<span class="ph">Add a character to preview a token</span>'; if (mainGizmo) mainGizmo.sync(); return; }
    if (!pyReady) { box.innerHTML = '<span class="ph">Preview will appear once loading finishes…</span>'; return; }
    var sl = slugs[0], mySeq = ++previewSeq;
    return callWorker('preview', { payload: payloadFor(sl), opts: quickOpts(), art: artList([sl]) })
      .then(function (res) {
        function current() { return mySeq === previewSeq; } // else a newer preview superseded this one
        if (!current()) return;
        if (res.error) { box.innerHTML = '<span class="ph">No art for ' + esc(charOf(sl).name) + '</span>'; if (mainGizmo) mainGizmo.sync(); return; }
        return showToken(box, res.bytes, current, mainGizmo);
      })
      .catch(function (e) { if (mySeq === previewSeq) box.innerHTML = '<span class="ph">Could not show a preview.</span>'; console.error(e); });
  }

  /* ---- generate ---- */
  /* What a sheet run would print now: the same payloads the run sends. */
  function tally() {
    var ch = 0, rem = 0;
    renderSlugs().forEach(function (sl) {
      payloadsFor(sl).forEach(function (p) {
        ch += p._count || 0;
        (p._rem || []).forEach(function (r) { rem += r.count || 0; });
      });
    });
    return { chars: ch, rems: rem, char: opts.want_char ? ch : 0, rem: opts.want_rem ? rem : 0 };
  }
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many); }
  function refreshGenerate() {
    var t = tally(), total = t.char + t.rem, n = setSlugs.length;
    var head = plural(n, 'character', 'characters');
    if (n) head += ', ' + plural(t.char, 'token', 'tokens') + (t.rem ? ' + ' + plural(t.rem, 'reminder', 'reminders') : '');
    $('tt-count').textContent = head;
    var line = $('tt-will-print'), why = '';
    if (!n) why = 'Add characters to print.';
    else if (!opts.want_char && !opts.want_rem) why = 'Nothing to print: tick a sheet above.';
    else if (!total) why = 'Nothing to print: every copy count is zero.';
    else if (!renderSlugs().length) why = 'Nothing to print: the set is all official characters, which are switched off.';
    if (line) {
      line.classList.toggle('warn', !!why && n > 0);
      line.textContent = why || ('Prints ' + plural(t.char, 'character token', 'character tokens') +
        ' and ' + plural(t.rem, 'reminder token', 'reminder tokens') + '.');
    }
    var btn = $('generate');
    btn.disabled = generating || !(pyReady && total > 0);
    btn.title = why || (total + ' token' + (total === 1 ? '' : 's'));
    checkStale();
  }

  /* A sheet is only shown while it matches what would be printed now: any
     change to the set, a count, an adjustment, the paper or the art takes
     the old one away, so nobody prints a version that is out of date. */
  var outSig = null, artVer = 0, generating = false;
  function jobSig() {
    var slugs = renderSlugs(), payloads = [], art = {};
    slugs.forEach(function (sl) {
      payloads = payloads.concat(payloadsFor(sl));
      if (extArtStatus[sl]) art[sl] = extArtStatus[sl];
    });
    return JSON.stringify([opts, payloads, artList(slugs), art, artVer]);
  }
  function artChanged() { artVer++; checkStale(); }
  function clearOutput(note) {
    $('output').innerHTML = '';
    $('thumbs').innerHTML = '<p class="tt-hint">' + (note || 'Press Generate sheets.') + '</p>';
    if ($('tt-msg').dataset.tag === 'gen') clearMsg();
  }
  function checkStale() {
    if (outSig == null || generating) return;
    if (jobSig() === outSig) return;
    outSig = null;
    clearOutput('Changed since the last sheets. Press Generate sheets again.');
  }
  function showGenLoad() { $('tt-load-gen').classList.remove('done'); }
  function hideGenLoad() { $('tt-load-gen').classList.add('done'); }
  function wireGenerate() {
    $('generate').onclick = function () {
      var slugs = renderSlugs();
      if (!pyReady || !slugs.length || generating) return;
      var t = tally();
      if (!(t.char + t.rem)) { refreshGenerate(); showTab('print'); return; }
      generating = true; outSig = null;
      var btn = this; btn.disabled = true;
      $('output').innerHTML = ''; $('thumbs').innerHTML = ''; clearMsg();
      showTab('print');
      showGenLoad();
      var payloads = [];
      slugs.forEach(function (sl) { payloads = payloads.concat(payloadsFor(sl)); });
      var sig = jobSig();
      callWorker('render', { payloads: payloads, opts: opts, art: artList(slugs) })
        .then(function (res) {
          hideGenLoad();
          var c = (res && res.counts) || { char: 0, rem: 0 }, notes = (res && res.notes) || {};
          var skipped = notes.skipped || [];
          if (!res || !res.files || !res.files.length || !(c.char + c.rem)) {
            clearOutput();
            showMsg('err', 'Nothing was printed.' + (skipped.length ? '' : ' Check the copy counts and which sheets are ticked.') + noteHTML(notes));
            return;
          }
          showOutput(res);
          outSig = sig;
          showMsg(skipped.length ? 'warn' : 'ok', 'Done: ' + plural(c.char, 'character token', 'character tokens') + ' and ' +
            plural(c.rem, 'reminder token', 'reminder tokens') + '.' + noteHTML(notes), 'gen');
        })
        .catch(function (e) { hideGenLoad(); clearOutput(); console.error(e); showMsg('err', 'Could not make the sheets: ' + esc(e.message)); })
        .then(function () { generating = false; refreshGenerate(); });
    };
  }
  /* What came out short of the characters asked for, by name (_build() in
     web_render.py collects it). */
  function noteHTML(notes) {
    var n = notes || {};
    return (n.skipped && n.skipped.length ? '<br>Left out, because the art did not load: ' + nameList(n.skipped) + '.' : '') +
      (n.long && n.long.length ? '<br>Ability too long to fit above the icon: ' + nameList(n.long) + '.' : '') +
      (n.letters && n.letters.length ? '<br>Some letters could not be drawn properly on: ' + nameList(n.letters) + '.' : '');
  }
  function showOutput(res) {
    var out = $('output'), thumbs = $('thumbs');
    res.files.forEach(function (f) {
      var url = 'data:' + f.mime + ';base64,' + f.b64;
      var a = document.createElement('a'); a.href = url; a.download = f.name;
      a.innerHTML = '<span class="ico ico-download" aria-hidden="true"></span> ' + esc(f.name);
      out.appendChild(a);
    });
    (res.thumbs || []).forEach(function (t) {
      var img = document.createElement('img');
      img.src = 'data:image/png;base64,' + t.b64; img.alt = t.name;
      thumbs.appendChild(img);
    });
  }

  /* ---- init ---- */
  showLoad('Loading…');
  var dataLoad = loadData();
  dataLoad.then(startEngine, startEngine);
  Promise.all([dataLoad, window.BotcData.toolSession()]).then(function (loaded) {
    var session = loaded[1];
    SET_KEY = session.key(SET_KEY);
    EXT_KEY = session.key(EXT_KEY);
    STYLE_KEY = session.key(STYLE_KEY);
    ADJ_KEY = session.key(ADJ_KEY);
    ASSET_KEY = session.key(ASSET_KEY);
    loadStyle(); loadAdj(); loadAssets();
    OVR_KEY = session.key(OVR_KEY);
    loadExt(); loadOvr();
    setSlugs = loadSet().filter(function (sl) { return charBySlug[sl]; });
    Object.keys(ovrBySlug).forEach(function (sl) { if (setSlugs.indexOf(sl) < 0) delete ovrBySlug[sl]; });
    return ingestUrl(session);
  }).then(function () {
    if (setSlugs.length) saveSet();       // never an empty set over a saved one
    wireFilters(); renderSidebar(); renderAll(); wireSidebar(); wireTabs(); wireSet(); wireOptions(); wireGenerate();
    wireGlobalAdj(); wireEditor(); wireAssets(); wireStyle(); wireImport(); wireTransform();
    refreshGenerate(); schedulePreview();
    if (pendingEdit) openEditor(pendingEdit);
    var extInSet = setSlugs.map(function (sl) { return charBySlug[sl]; }).filter(function (c) { return c && c.ext; });
    if (extInSet.length) fetchExtArt(extInSet).then(function () { schedulePreview(); });
  }).catch(function (err) {
    console.error(err); hideLoad();
    showMsg('err', 'Could not load character data: ' + esc(err.message));
  });
})();
